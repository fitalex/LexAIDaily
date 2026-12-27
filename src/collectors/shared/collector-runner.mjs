import {
   existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { validateBySchemaName } from "../../contracts/validate.mjs";
import { loadAndValidateWhitelist } from "../../sources/validate-whitelist.mjs";
import {
  fetchAihotDiscoverySource,
  fetchFeishuDoubaoSource,
  fetchFxEmbedXRadarSource,
  fetchLayer3ManualAndMonid,
  fetchNotionGrokSource,
  fetchRssOrAtomSource,
  fetchStaticHtmlSource,
  fetchWeMpRssBridge,
} from "./adapters.mjs";
import { getLocalDateString } from "./adapters-ext.mjs";
import {
  CACHE_TTL_DAYS,
  getDefaultCacheDir,
  loadRawCacheIndex,
  pruneExpiredCache,
  sha256Text,
  writeRawCache,
} from "./cache.mjs";
import { stripHtmlToPlainText } from "./extractor.mjs";
import { extractDomain, normalizeCandidateUrl } from "./url-and-domain.mjs";

const OFFICIAL_HIGH_RISK_DOMAINS = Object.freeze([
  "court.gov.cn",
  "cac.gov.cn",
  "gov.cn",
  "ec.europa.eu",
  "ico.org.uk",
  "courtlistener.com",
  "eur-lex.europa.eu",
  "congress.gov",
]);

function writeJsonAtomic(filePath, data) {
  const dir = path.dirname(filePath);
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  const tmpPath = `${filePath}.tmp-${process.pid}-${Date.now()}`;
  writeFileSync(tmpPath, `${JSON.stringify(data, null, 2)}\n`, "utf8");
  renameSync(tmpPath, filePath);
}

function clampString(str, minLen, maxLen, padSuffix = "。") {
  let out = stripHtmlToPlainText(str).replace(/\s+/g, " ").trim();
  if (out.length > maxLen) {
    out = out.slice(0, maxLen).trim();
  }
  while (out.length < minLen) {
    out = `${out}${padSuffix}`;
  }
  return out;
}

function buildInitialSummary(title, rawText) {
  const cleanText = stripHtmlToPlainText(rawText).replace(/\s+/g, " ").trim();
  const candidate = cleanText.length >= 24 ? cleanText.slice(0, 156) : `${title}：${cleanText}`;
  return clampString(candidate, 20, 160, "，详见一手原始信源。");
}

function buildInitialPracticeImpact(category) {
  const map = {
    "监管与合规": "法律团队需核对新规适用范围与生效节点，更新内部 AI 合规清单。",
    "模型与技术": "法务与律所可评估该底座在长文档审阅与检索中的实务提效价值。",
    "实务与工具": "可参考该工具工作流优化合同审查、法律研究或知识库搭建流程。",
    "判例与学术": "诉讼与合规律师应关注裁判尺度及实证结论对办案策略的提示。",
    "行业与资本": "关注头部法律科技产品演进与律所采购趋势，辅助工具选型决策。",
  };
  return clampString(map[category] || map["实务与工具"], 10, 60);
}

function isOfficialHighRiskDomain(domain) {
  const lower = String(domain ?? "").toLowerCase();
  return OFFICIAL_HIGH_RISK_DOMAINS.some((d) => lower === d || lower.endsWith(`.${d}`));
}

/**
 * SP04: Maps source_type & origin domain to accurate fact_tier and unverified status.
 * Law firm columns & legal AI vendors default to market_opinion + unverified=true.
 */
function resolveFactTierAndRisk({ srcMeta, raw, domain }) {
  if (raw.discovered_via) {
    const officialOrigin = isOfficialHighRiskDomain(domain);
    return {
      fact_tier: officialOrigin ? "confirmed_fact" : "market_opinion",
      unverified: true, // Discovery-traced items conservatively require verification
      high_risk_legal: officialOrigin,
      source_name: clampString(raw.origin_source_name || domain || raw.source_id, 2, 120, ""),
    };
  }

  const sType = srcMeta?.source_type;
  let factTier = "market_opinion";
  let unverified = true;

  if (sType === "legislation_regulator" || sType === "court_judiciary") {
    factTier = srcMeta.authority_tier === "T1" ? "confirmed_fact" : "official_data";
    unverified = false;
  } else if (sType === "official_tech_blog") {
    factTier = "official_data";
    unverified = false;
  } else {
    // R2-SP06: academic_paper (preprints/research news), law_firm_practice, legal_ai_vendor, authoritative_media, L2/L3
    factTier = "market_opinion";
    unverified = true;
  }

  return {
    fact_tier: factTier,
    unverified,
    high_risk_legal: Boolean(srcMeta?.high_risk_default),
    source_name: clampString(srcMeta?.name || domain || raw.source_id, 2, 120, ""),
  };
}

const LITIGATION_TRACKER_SOURCE_IDS = Object.freeze(
  new Set(["ai-lawsuit-tracker-rulings"]),
);

/**
 * SP05: Infers effective_status conservatively without blindly marking court rulings as "guidance".
 */
function inferEffectiveStatus({ srcMeta, title = "", rawText = "" }) {
  if (
    srcMeta?.source_type === "court_judiciary" ||
    LITIGATION_TRACKER_SOURCE_IDS.has(srcMeta?.source_id)
  ) {
    return { status: "not_applicable", uncertain: false };
  }
  const sample = `${title}\n${rawText.slice(0, 600)}`.toLowerCase();
  if (/征求意见|草案|draft|proposed/.test(sample)) return { status: "draft", uncertain: false };
  if (/废止|repealed/.test(sample)) return { status: "repealed", uncertain: false };
  if (/修订|amended/.test(sample)) return { status: "amended", uncertain: false };
  if (/生效|施行|in force|enacted/.test(sample)) return { status: "in_force", uncertain: false };
  if (/指引|指南|指导意见|guidance|code of practice/.test(sample)) {
    return { status: "guidance", uncertain: false };
  }
  return { status: "not_applicable", uncertain: true };
}

function makeCandidateId(region, sourceId, url) {
  const hash = sha256Text(url).slice(0, 10);
  const safeSource = String(sourceId ?? "src")
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, "-")
    .slice(0, 32);
  return `${region}-${safeSource}-${hash}`;
}

function calendarAgeDays(targetDateStr, publishedAtStr) {
  const targetMs = Date.parse(`${String(targetDateStr).slice(0, 10)}T00:00:00Z`);
  const rawPub = String(publishedAtStr ?? "").trim();
  const normalizedPub = /^\d{4}-\d{2}$/.test(rawPub) ? `${rawPub}-01` : rawPub.slice(0, 10);
  const pubMs = Date.parse(`${normalizedPub}T00:00:00Z`);
  if (Number.isNaN(targetMs) || Number.isNaN(pubMs)) return null;
  return Math.floor((targetMs - pubMs) / 86_400_000);
}

function collectHistoricalSeenUrlsForCollector({
  outputDir,
  bundlesDir,
  currentDate,
  lookbackDays = 14,
}) {
  const seen = new Set();
  const addUrl = (u) => {
    if (typeof u !== "string" || !u.trim()) return;
    seen.add(u.trim());
    const norm = normalizeCandidateUrl(u.trim());
    if (norm) seen.add(norm);
  };

  if (bundlesDir && existsSync(bundlesDir)) {
    for (const file of readdirSync(bundlesDir)) {
      if (!/^\d{4}-\d{2}-\d{2}\.json$/.test(file)) continue;
      const d = file.slice(0, 10);
      if (d >= currentDate) continue;
      try {
        const parsed = JSON.parse(readFileSync(path.join(bundlesDir, file), "utf8"));
        for (const it of Array.isArray(parsed?.items) ? parsed.items : []) {
          addUrl(it?.source_url);
        }
      } catch {
        // Ignore unreadable historical bundle
      }
    }
  }

  const candidatesRoot = outputDir ? path.dirname(outputDir) : null;
  if (candidatesRoot && existsSync(candidatesRoot)) {
    for (const entry of readdirSync(candidatesRoot)) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(entry)) continue;
      if (entry >= currentDate) continue;
      const age = calendarAgeDays(currentDate, entry);
      if (age !== null && age > lookbackDays) continue;
      for (const trackFile of ["cn.json", "global.json"]) {
        const fp = path.join(candidatesRoot, entry, trackFile);
        if (!existsSync(fp)) continue;
        try {
          const arr = JSON.parse(readFileSync(fp, "utf8"));
          for (const it of Array.isArray(arr) ? arr : []) {
            addUrl(it?.source_url);
          }
        } catch {
          // Ignore unreadable historical candidates
        }
      }
    }
  }

  return seen;
}

export async function runRegionalCollector({
  region,
  repoRoot = process.cwd(),
  nowIso = new Date().toISOString(),
  env = process.env,
  date = getLocalDateString(nowIso, env?.TZ || "Asia/Shanghai"),
  cacheDir = getDefaultCacheDir(repoRoot),
  outputDir = path.join(repoRoot, "data", "candidates", date),
  bundlesDir = null,
  whitelistPath = path.join(repoRoot, "data", "sources", `whitelist-${region}.yaml`),
  manualInboxPath = path.join(repoRoot, ".local", "manual-inbox.yaml"),
  fetchImpl = globalThis.fetch,
  timeoutMs = 15000,
  retries = 2,
  backoffBaseMs = 300,
  perSourceDelayMs = 0,
  maxItemsPerSource = 8,
  maxAihotTrace = 6,
  maxAgeDays = 7,
  historyLookbackDays = 14,
  fetchArticleBodyForFeeds = true,
  useEnvProxy = region === "global",
  enableDiscoverySources = false,
  sourceConcurrency = 4,
  writeOutput = true,
} = {}) {
  if (region !== "cn" && region !== "global") {
    throw new Error(`Invalid region: ${region}`);
  }

  const startedAt = nowIso;
  const prunedCount = pruneExpiredCache({
    cacheDir,
    nowMs: Date.parse(nowIso) || Date.now(),
    ttlDays: CACHE_TTL_DAYS,
  });
  const priorCacheIndex = loadRawCacheIndex(cacheDir);
  const resolvedBundlesDir = bundlesDir || path.resolve(outputDir, "../../bundles");
  const historicalSeenUrls = collectHistoricalSeenUrlsForCollector({
    outputDir,
    bundlesDir: resolvedBundlesDir,
    currentDate: date,
    lookbackDays: historyLookbackDays,
  });

  const { config, valid, errors } = loadAndValidateWhitelist(whitelistPath, region);
  if (!valid) {
    throw new Error(`Invalid whitelist (${whitelistPath}): ${errors.join("; ")}`);
  }

  const ctx = {
    region,
    repoRoot,
    cacheDir,
    manualInboxPath,
    fetchImpl,
    env,
    nowIso,
    timeoutMs,
    retries,
    backoffBaseMs,
    perSourceDelayMs,
    maxItemsPerSource,
    maxAihotTrace,
    maxAgeDays,
    fetchArticleBodyForFeeds,
    useEnvProxy,
  };

  const sourceResults = [];
  const rawCollected = [];
  const sourceById = new Map(config.sources.map((s) => [s.source_id, s]));

  const workerCount = Math.max(1, Math.min(sourceConcurrency, config.sources.length || 1));
  const perSourceOutputs = new Array(config.sources.length);
  let nextIdx = 0;

  async function runSourceWorker() {
    while (nextIdx < config.sources.length) {
      const idx = nextIdx;
      nextIdx += 1;
      const source = config.sources[idx];
      const isDiscoverySource =
        source.discovery_only === true ||
        source.fetch_mode === "discovery_api" ||
        source.source_id === "aihot-news-discovery";
      if (isDiscoverySource && !enableDiscoverySources) {
        perSourceOutputs[idx] = {
          items: [],
          result: {
            source_id: source.source_id,
            status: "skipped",
            items_count: 0,
            error_message:
              "Skipped by default in public production pipeline until written permission is confirmed (enableDiscoverySources=false).",
          },
        };
        continue;
      }
      if (source.status !== "active") {
        perSourceOutputs[idx] = {
          items: [],
          result: {
            source_id: source.source_id,
            status: "skipped",
            items_count: 0,
          },
        };
        continue;
      }

      try {
        let res;
        if (source.fetch_mode === "rss" || source.fetch_mode === "atom") {
          res = await fetchRssOrAtomSource(source, ctx);
        } else if (source.fetch_mode === "discovery_api") {
          res = await fetchAihotDiscoverySource(source, ctx);
        } else if (source.fetch_mode === "json_api" && source.source_id === "notion-grok-radar") {
          res = await fetchNotionGrokSource(source, ctx);
        } else if (source.fetch_mode === "json_api" && source.source_id === "feishu-doubao-radar") {
          res = await fetchFeishuDoubaoSource(source, ctx);
        } else if (source.fetch_mode === "json_api" && source.source_id === "fxembed-x-radar") {
          res = await fetchFxEmbedXRadarSource(source, ctx);
        } else {
          res = await fetchStaticHtmlSource(source, ctx);
        }
        perSourceOutputs[idx] = {
          items: res.items,
          result: {
            source_id: source.source_id,
            status: res.status,
            items_count: res.items.length,
            ...(typeof res.http_status === "number" ? { http_status: res.http_status } : {}),
            ...(res.error_message ? { error_message: res.error_message.slice(0, 300) } : {}),
          },
        };
      } catch (err) {
        perSourceOutputs[idx] = {
          items: [],
          result: {
            source_id: source.source_id,
            status: "error",
            items_count: 0,
            error_message: String(err?.message ?? err).slice(0, 300),
          },
        };
      }
    }
  }

  await Promise.all(Array.from({ length: workerCount }, () => runSourceWorker()));
  for (const out of perSourceOutputs) {
    if (!out) continue;
    rawCollected.push(...out.items);
    sourceResults.push(out.result);
  }

  if (region === "cn") {
    const l2 = await fetchWeMpRssBridge(ctx);
    rawCollected.push(...l2.items);
    sourceResults.push(...l2.sourceResults);
  }

  const l3 = await fetchLayer3ManualAndMonid(ctx);
  rawCollected.push(...l3.items);
  sourceResults.push(...l3.sourceResults);

  const seenUrls = new Set();
  const candidates = [];
  const rejectedItems = [];
  let dedupedCount = 0;
  const tz = env?.TZ || "Asia/Shanghai";

  for (const raw of rawCollected) {
    const normUrl = normalizeCandidateUrl(raw.source_url) || raw.source_url;
    if (seenUrls.has(raw.source_url) || seenUrls.has(normUrl)) {
      dedupedCount += 1;
      continue;
    }

    const priorCacheRec =
      priorCacheIndex.byUrl.get(raw.source_url) || priorCacheIndex.byUrl.get(normUrl);
    const priorTimestamp = priorCacheRec?.cached_at || priorCacheRec?.collected_at;
    const priorCacheDate = priorTimestamp
      ? getLocalDateString(priorTimestamp, tz)
      : null;
    if (
      historicalSeenUrls.has(raw.source_url) ||
      historicalSeenUrls.has(normUrl) ||
      (priorCacheDate && priorCacheDate < date)
    ) {
      seenUrls.add(raw.source_url);
      seenUrls.add(normUrl);
      dedupedCount += 1;
      continue;
    }

    if (!raw.published_date_inferred && Number.isFinite(maxAgeDays) && maxAgeDays >= 0) {
      const ageDays = calendarAgeDays(date, raw.published_at);
      if (ageDays !== null && ageDays > maxAgeDays) {
        seenUrls.add(raw.source_url);
        seenUrls.add(normUrl);
        continue;
      }
    }

    seenUrls.add(raw.source_url);
    seenUrls.add(normUrl);

    const cleanRawText = stripHtmlToPlainText(raw.raw_text);
    writeRawCache({ cacheDir, item: { ...raw, raw_text: cleanRawText }, nowIso });

    const srcMeta = sourceById.get(raw.source_id);
    const domain = extractDomain(raw.source_url);
    const category = raw.category_override || srcMeta?.default_categories?.[0] || "实务与工具";
    const resolved = resolveFactTierAndRisk({ srcMeta, raw, domain });
    const eff = resolved.high_risk_legal
      ? inferEffectiveStatus({ srcMeta, title: raw.title, rawText: cleanRawText })
      : { status: undefined, uncertain: false };

    const needsHumanCheck = Boolean(raw.published_date_inferred || eff.uncertain);
    const unverifiedReason = raw.published_date_inferred
      ? "一手页面未检测到明确发布日期，published_at 暂以采集日期占位，人工终审前须核对原页时间。"
      : undefined;

    const candidate = {
      id: makeCandidateId(region, raw.source_id, raw.source_url),
      region,
      source_id: raw.source_id,
      ...(raw.discovered_via ? { discovered_via: raw.discovered_via } : {}),
      source_name: resolved.source_name,
      source_domain: domain,
      source_url: raw.source_url,
      published_at: raw.published_at,
      collected_at: nowIso,
      category,
      title: clampString(raw.title, 6, 120, "（待核）"),
      summary: buildInitialSummary(raw.title, cleanRawText),
      practice_impact_brief: buildInitialPracticeImpact(category),
      practice_impact_is_ai_draft: true,
      fact_tier: resolved.fact_tier,
      unverified: Boolean(resolved.unverified || raw.published_date_inferred),
      ...(unverifiedReason ? { unverified_reason: unverifiedReason } : {}),
      needs_human_check: needsHumanCheck,
      high_risk_legal: resolved.high_risk_legal,
      ...(resolved.high_risk_legal ? { effective_status: eff.status } : {}),
      headline: false,
      review_status: "pending_review",
    };

    // ST04: Isolate single-item schema failure instead of aborting entire regional track
    const check = validateBySchemaName("candidate-item", candidate);
    if (!check.valid) {
      rejectedItems.push({
        id: candidate.id,
        source_id: candidate.source_id,
        errors: JSON.stringify(check.errors),
      });
      const sr = sourceResults.find((r) => r.source_id === candidate.source_id);
      if (sr) {
        sr.status = "degraded";
        sr.error_message = `Item schema rejected (${candidate.id}): ${JSON.stringify(check.errors).slice(0, 220)}`;
      }
      continue;
    }
    candidates.push(candidate);
  }

  const finishedAt = new Date().toISOString();
  const attempted = sourceResults.filter((r) => r.status !== "skipped").length;
  const succeeded = sourceResults.filter((r) => r.status === "ok").length;
  const failed = sourceResults.filter((r) => r.status === "error" || r.status === "degraded").length;
  const runStatus =
    attempted === 0
      ? "success"
      : succeeded === attempted
        ? "success"
        : succeeded > 0
          ? "partial"
          : "failed";

  const meta = {
    schema_version: "1.0",
    run_id: `collect-${region}-${date.replace(/-/g, "")}-${sha256Text(startedAt).slice(0, 6)}`,
    region,
    started_at: startedAt,
    finished_at: finishedAt,
    status: runStatus,
    sources_attempted: attempted,
    sources_succeeded: succeeded,
    sources_failed: failed,
    items_fetched: rawCollected.length,
    items_deduped: dedupedCount,
    cache_ttl_days: CACHE_TTL_DAYS,
    cache_pruned_count: prunedCount,
    source_results: sourceResults,
  };

  const metaCheck = validateBySchemaName("collect-meta", meta);
  if (!metaCheck.valid) {
    throw new Error(`CollectMeta schema validation failed: ${JSON.stringify(metaCheck.errors)}`);
  }

  if (writeOutput) {
    writeJsonAtomic(path.join(outputDir, `${region}.json`), candidates);
    writeJsonAtomic(path.join(outputDir, `${region}-meta.json`), meta);
  }

  return { candidates, meta, rejectedItems };
}
