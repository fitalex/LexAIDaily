import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { getLocalDateString } from "../../collectors/shared/adapters-ext.mjs";
import {
  getDefaultCacheDir,
  loadRawCacheIndex,
} from "../../collectors/shared/cache.mjs";
import { normalizeCandidateUrl } from "../../collectors/shared/url-and-domain.mjs";
import { validateBySchemaName } from "../../contracts/validate.mjs";
import { deduplicateCrossTrack } from "./dedup.mjs";
import { runStage1WithLlm, runStage2DualLayer } from "./fact-anchor.mjs";
import {
  buildWechatTopicPool,
  isInferredPublishDate,
  renderTopicPoolMarkdown,
} from "./topic-pool.mjs";

function readJsonSafe(filePath) {
  if (!existsSync(filePath)) return { data: null, corrupted: false };
  try {
    return { data: JSON.parse(readFileSync(filePath, "utf8")), corrupted: false };
  } catch {
    return { data: null, corrupted: true };
  }
}

function writeFileAtomic(filePath, content) {
  const dir = path.dirname(filePath);
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  const tmpPath = `${filePath}.tmp-${process.pid}-${Date.now()}`;
  writeFileSync(tmpPath, content, "utf8");
  renameSync(tmpPath, filePath);
}

export function computeCalendarAgeDays(targetDateStr, publishedAtStr) {
  const targetMs = Date.parse(`${String(targetDateStr ?? "").slice(0, 10)}T00:00:00Z`);
  const rawPub = String(publishedAtStr ?? "").trim();
  const normalizedPub = /^\d{4}-\d{2}$/.test(rawPub) ? `${rawPub}-01` : rawPub.slice(0, 10);
  const pubMs = Date.parse(`${normalizedPub}T00:00:00Z`);
  if (Number.isNaN(targetMs) || Number.isNaN(pubMs)) return null;
  return Math.floor((targetMs - pubMs) / 86_400_000);
}

export function loadHistoricalSeenUrls({
  bundlesDir,
  candidatesRootDir,
  currentDate,
  lookbackDays = 14,
} = {}) {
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
      if (currentDate && d >= currentDate) continue;
      const parsed = readJsonSafe(path.join(bundlesDir, file)).data;
      for (const it of Array.isArray(parsed?.items) ? parsed.items : []) {
        addUrl(it?.source_url);
      }
    }
  }

  if (candidatesRootDir && existsSync(candidatesRootDir)) {
    for (const entry of readdirSync(candidatesRootDir)) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(entry)) continue;
      if (currentDate && entry >= currentDate) continue;
      if (currentDate && Number.isFinite(lookbackDays)) {
        const age = computeCalendarAgeDays(currentDate, entry);
        if (age !== null && age > lookbackDays) continue;
      }
      for (const trackFile of ["cn.json", "global.json"]) {
        const arr = readJsonSafe(path.join(candidatesRootDir, entry, trackFile)).data;
        for (const it of Array.isArray(arr) ? arr : []) {
          addUrl(it?.source_url);
        }
      }
    }
  }

  return seen;
}

/**
 * LD-G4-09 (ADR-0009): Selects balanced CN/Global clusters for LLM Stage 1/2 curation.
 * Verified-date items always take priority over inferred-date (`unverified_reason` placeholder) items,
 * and inferred-date backfill is strictly capped at `maxInferredBackfill` (default 4).
 */
export function selectClustersForCuration(
  dedupedClusters,
  { maxLlmItems = 30, maxInferredBackfill = 4 } = {},
) {
  const byDateDesc = (a, b) =>
    String(b.item.published_at || "").localeCompare(String(a.item.published_at || ""));

  const pickBalanced = (clusters, limit) => {
    if (!Number.isFinite(limit) || limit <= 0 || clusters.length === 0) return [];
    if (clusters.length <= limit) {
      return [...clusters].sort((a, b) => {
        const diff = byDateDesc(a, b);
        if (diff !== 0) return diff;
        return String(a.item.id || "").localeCompare(String(b.item.id || ""));
      });
    }
    const cnList = clusters.filter((c) => c.item.region === "cn").sort(byDateDesc);
    const glList = clusters.filter((c) => c.item.region !== "cn").sort(byDateDesc);
    const half = Math.ceil(limit / 2);
    const takeCn = cnList.slice(0, half);
    const takeGl = glList.slice(0, limit - takeCn.length);
    const remaining = limit - takeCn.length - takeGl.length;
    const backfill =
      remaining > 0
        ? [
            ...cnList.slice(takeCn.length, takeCn.length + remaining),
            ...glList.slice(takeGl.length, glList.length + remaining),
          ].slice(0, remaining)
        : [];
    return [...takeGl, ...takeCn, ...backfill].slice(0, limit);
  };

  const cap = Number.isFinite(maxLlmItems) && maxLlmItems > 0 ? maxLlmItems : dedupedClusters.length;
  const verified = dedupedClusters.filter((c) => !isInferredPublishDate(c.item));
  const inferred = dedupedClusters.filter((c) => isInferredPublishDate(c.item));

  const pickedVerified = pickBalanced(verified, cap);
  const remainingSlots = Math.max(0, cap - pickedVerified.length);
  const inferredLimit = Number.isFinite(maxInferredBackfill)
    ? Math.min(remainingSlots, Math.max(0, maxInferredBackfill))
    : remainingSlots;
  const pickedInferred = pickBalanced(inferred, inferredLimit);

  return [...pickedVerified, ...pickedInferred];
}

export function renderReviewNotesMarkdown({ date, nowIso, curatedClusters, degraded }) {
  const historyFiltered = degraded?.historyDedupedCount ?? 0;
  const staleFiltered = degraded?.staleFilteredCount ?? 0;
  const reasonEntries = Object.entries(degraded?.llmFallbackReasons || {});
  const reasonSummary = reasonEntries
    .map(([reason, count]) => `${reason}×${count}`)
    .join(", ");
  const lines = [
    `# LexAIDaily 人工审校诊断简报（${date}）`,
    "",
    `- 生成时间：\`${nowIso}\``,
    `- 汇流条目数：${curatedClusters.length}｜跨日去重剔除：${historyFiltered} 条｜超期旧闻剔除：${staleFiltered} 条｜LLM 降级：${degraded.llmFallbackCount} 条｜Schema 校验重试：${degraded.llmRetryCount} 次｜缓存缺失：${degraded.cacheMissingIds.length} 条`,
    ...(degraded.llmFallbackCount > 0 && reasonSummary
      ? [`- ⚠️ LLM 降级原因汇总：\`${reasonSummary}\`（请核查 GitHub Actions Secrets 密钥/余额/模型配置）`]
      : []),
    `- 一键定稿示例：\`npm run daily:approve -- --date ${date} --pick 1,2,3,4,5,6 --headline 1\``,
    "",
    "| # | 条目 ID | 栏目 | 发布日 | 标题 | Stage1 模板/模式 | Stage2 模板/重试/降级 | 数字/日期忠实度 | 需人工复核 |",
    "|---|---|---|---|---|---|---|---|---|",
  ];

  curatedClusters.forEach((c, index) => {
    const titleShort = String(c.item.title).replace(/\|/g, "｜").slice(0, 32);
    const pubLabel = isInferredPublishDate(c.item)
      ? `${c.item.published_at}(推断)`
      : c.item.published_at;
    const s1Ver = c.stage1Meta?.version || "1.0.0";
    const s1Mode = `v${s1Ver} / ${c.stage1Meta?.mode || "deterministic"}${c.stage1Meta?.usedFallback ? "(fallback)" : ""}`;
    const s2Info = `v${c.promptMeta?.version || "1.0.0"} / retry=${c.promptMeta?.retryCount ?? 0} / fb=${Boolean(c.promptMeta?.usedFallback)}`;
    const faithInfo = c.faithfulness?.faithful
      ? "通过"
      : `告警：未命中 [${(c.faithfulness?.missingTokens ?? []).join(", ")}]`;
    const checkFlag = c.item.needs_human_check ? "**是**" : "否";
    lines.push(
      `| ${index + 1} | \`${c.item.id}\` | ${c.item.category} | ${pubLabel} | ${titleShort} | ${s1Mode} | ${s2Info} | ${faithInfo} | ${checkFlag} |`,
    );
  });

  lines.push("");
  return `${lines.join("\n")}\n`;
}

export async function runCuratePipeline({
  repoRoot = process.cwd(),
  nowIso = new Date().toISOString(),
  env = process.env,
  date = getLocalDateString(nowIso, env?.TZ || "Asia/Shanghai"),
  candidatesDir = path.join(repoRoot, "data", "candidates", date),
  cacheDir = getDefaultCacheDir(repoRoot),
  bundlesDir = path.join(repoRoot, "data", "bundles"),
  topicPoolDir = path.join(repoRoot, "data", "topic-pool"),
  offline = false,
  fetchImpl = globalThis.fetch,
  writeOutput = true,
  llmConcurrency = 5,
  maxLlmItems = 30,
  maxInferredBackfill = 4,
  maxAgeDays = null,
  historyLookbackDays = 14,
  verbose = false,
} = {}) {
  const cnRead = readJsonSafe(path.join(candidatesDir, "cn.json"));
  const glRead = readJsonSafe(path.join(candidatesDir, "global.json"));
  const cnMeta = readJsonSafe(path.join(candidatesDir, "cn-meta.json")).data;
  const globalMeta = readJsonSafe(path.join(candidatesDir, "global-meta.json")).data;

  const missingTracks = [];
  if (!Array.isArray(cnRead.data)) {
    missingTracks.push(cnRead.corrupted ? "cn(corrupted)" : "cn");
  }
  if (!Array.isArray(glRead.data)) {
    missingTracks.push(glRead.corrupted ? "global(corrupted)" : "global");
  }

  const failedSources = [];
  for (const meta of [cnMeta, globalMeta]) {
    if (meta && Array.isArray(meta.source_results)) {
      for (const r of meta.source_results) {
        if (r.status === "error" || r.status === "degraded") {
          failedSources.push(`${r.source_id}(${r.status})`);
        }
      }
    }
  }

  const combined = [
    ...(Array.isArray(glRead.data) ? glRead.data : []),
    ...(Array.isArray(cnRead.data) ? cnRead.data : []),
  ];

  // LD-G4-09 (ADR-0009): Defense-in-depth cross-day Git history dedup + 7-day freshness filter
  const historicalSeenUrls = loadHistoricalSeenUrls({
    bundlesDir,
    candidatesRootDir: path.dirname(candidatesDir),
    currentDate: date,
    lookbackDays: historyLookbackDays,
  });

  let historyDedupedCount = 0;
  let staleFilteredCount = 0;
  const freshItems = [];
  for (const item of combined) {
    if (!item || typeof item !== "object") continue;
    const rawUrl = String(item.source_url ?? "").trim();
    const normUrl = rawUrl ? normalizeCandidateUrl(rawUrl) || rawUrl : "";
    if ((rawUrl && historicalSeenUrls.has(rawUrl)) || (normUrl && historicalSeenUrls.has(normUrl))) {
      historyDedupedCount += 1;
      continue;
    }
    if (!isInferredPublishDate(item) && Number.isFinite(maxAgeDays) && maxAgeDays >= 0) {
      const ageDays = computeCalendarAgeDays(date, item.published_at);
      if (ageDays !== null && ageDays > maxAgeDays) {
        staleFilteredCount += 1;
        continue;
      }
    }
    freshItems.push(item);
  }

  const dedupedClusters = deduplicateCrossTrack(freshItems);
  const selectedClusters = selectClustersForCuration(dedupedClusters, {
    maxLlmItems,
    maxInferredBackfill,
  });

  if (verbose) {
    console.log(
      `[curate] deduped=${dedupedClusters.length} selected=${selectedClusters.length} historySkipped=${historyDedupedCount} staleSkipped=${staleFilteredCount} llmConcurrency=${llmConcurrency}`,
    );
  }

  const { byUrl } = loadRawCacheIndex(cacheDir);
  const curatedSlots = new Array(selectedClusters.length);
  const cacheMissingIds = [];
  let llmFallbackCount = 0;
  const llmFallbackReasons = {};
  let llmRetryCount = 0;
  let completedCount = 0;

  const workers = Math.max(1, Math.min(llmConcurrency, selectedClusters.length || 1));
  let cursor = 0;

  async function curateWorker() {
    while (cursor < selectedClusters.length) {
      const idx = cursor;
      cursor += 1;
      const cluster = selectedClusters[idx];
      const cacheRec = byUrl.get(cluster.item.source_url);
      const cacheMissing = !cacheRec || !cacheRec.raw_text;
      if (cacheMissing) {
        cacheMissingIds.push(cluster.item.id);
      }
      const rawText = cacheRec?.raw_text || `${cluster.item.title}\n${cluster.item.summary}`;
      const { stage1, stage1Meta } = await runStage1WithLlm({
        candidate: cluster.item,
        rawText,
        offline,
        env,
        fetchImpl,
      });
      const { item, faithfulness, promptMeta } = await runStage2DualLayer({
        candidate: cluster.item,
        stage1,
        rawText,
        offline,
        env,
        fetchImpl,
      });

      if (stage1Meta.usedFallback || promptMeta.usedFallback) {
        llmFallbackCount += 1;
        const reasonTag = promptMeta.fallbackReason || stage1Meta.fallbackReason || "unknown";
        llmFallbackReasons[reasonTag] = (llmFallbackReasons[reasonTag] || 0) + 1;
      }
      llmRetryCount += promptMeta.retryCount;

      if (cacheMissing) {
        item.needs_human_check = true;
      }

      const itemCheck = validateBySchemaName("candidate-item", item);
      if (!itemCheck.valid) {
        throw new Error(
          `Curated item schema invalid (${item.id}): ${JSON.stringify(itemCheck.errors)}`,
        );
      }

      curatedSlots[idx] = {
        ...cluster,
        item,
        faithfulness,
        stage1Meta,
        promptMeta,
        cache_missing: cacheMissing,
        heat_score: cacheRec?.heat_score ?? null,
        is_long_regulation: stage1.is_long_regulation,
      };
      completedCount += 1;
      if (verbose && (completedCount % 5 === 0 || completedCount === selectedClusters.length)) {
        console.log(`[curate] progress=${completedCount}/${selectedClusters.length}`);
      }
    }
  }

  await Promise.all(Array.from({ length: workers }, () => curateWorker()));
  const curatedClusters = curatedSlots.filter(Boolean);

  const topicPool = buildWechatTopicPool({ curatedClusters, nowIso });
  const topicCheck = validateBySchemaName("wechat-topic-pool", topicPool);
  if (!topicCheck.valid) {
    throw new Error(`WechatTopicPool schema invalid: ${JSON.stringify(topicCheck.errors)}`);
  }

  const degradedParts = [];
  if (missingTracks.length > 0) degradedParts.push(`缺失轨=${missingTracks.join(",")}`);
  if (failedSources.length > 0) degradedParts.push(`异常源=${failedSources.slice(0, 5).join(",")}`);
  if (cacheMissingIds.length > 0) degradedParts.push(`缓存缺失=${cacheMissingIds.length}条`);
  if (llmFallbackCount > 0) degradedParts.push(`LLM降级=${llmFallbackCount}条`);
  if (llmRetryCount > 0) degradedParts.push(`校验重试=${llmRetryCount}次`);
  const degradedNote = degradedParts.length > 0 ? `（降级提示：${degradedParts.join("；")}）` : "";

  const digestRaw = `LexAIDaily ${date} 法律 AI 实务雷达：共汇流 ${curatedClusters.length} 条一手候选，${topicPool.topics.length} 条入深度选题池。${degradedNote}`;
  const digest = digestRaw.slice(0, 240);

  let bundle = null;
  if (curatedClusters.length > 0) {
    bundle = {
      schema_version: "1.0",
      meta: {
        site: "LexAIDaily",
        column: "法律 AI 每日实务雷达",
        issue: `Issue-${date}`,
        date,
        date_line: `${date} · 双轨汇流 AI 初稿`,
        internal: true,
        internal_note: "Gate 2 自动汇流初稿，未经人工终审不得对外发布",
        digest: digest.length >= 20 ? digest : `${digest} 仅供内部审校参考。`,
        disclaimer:
          "本简报摘要与实务评述均为 AI 初稿，仅作法律从业者信息参考，不构成正式法律意见；请以一手原始出处为准。",
        generated_at: nowIso,
      },
      items: curatedClusters.map((c) => c.item),
    };

    const bundleCheck = validateBySchemaName("daily-bundle", bundle);
    if (!bundleCheck.valid) {
      throw new Error(`DailyBundle schema invalid: ${JSON.stringify(bundleCheck.errors)}`);
    }
  }

  const degraded = {
    missingTracks,
    failedSources,
    cacheMissingIds,
    llmFallbackCount,
    llmFallbackReasons,
    llmRetryCount,
    historyDedupedCount,
    staleFilteredCount,
  };

  const reviewNotesMd = renderReviewNotesMarkdown({
    date,
    nowIso,
    curatedClusters,
    degraded,
  });

  const curatedDraftPath = path.join(candidatesDir, "curated-draft.json");
  const candidateReviewMdPath = path.join(candidatesDir, "review.md");

  if (writeOutput) {
    if (bundle) {
      writeFileAtomic(
        path.join(bundlesDir, `${date}.json`),
        `${JSON.stringify(bundle, null, 2)}\n`,
      );
      writeFileAtomic(
        path.join(bundlesDir, `${date}-review.md`),
        reviewNotesMd,
      );
      // LD-G4-09: Persist Stage-2 curated draft directly under data/candidates/YYYY-MM-DD/ so Draft PR retains all 30 detail_analysis entries
      writeFileAtomic(curatedDraftPath, `${JSON.stringify(bundle, null, 2)}\n`);
    }
    writeFileAtomic(candidateReviewMdPath, reviewNotesMd);
    writeFileAtomic(
      path.join(topicPoolDir, `${date}.json`),
      `${JSON.stringify(topicPool, null, 2)}\n`,
    );
    writeFileAtomic(
      path.join(topicPoolDir, `${date}.md`),
      renderTopicPoolMarkdown(topicPool),
    );
  }

  return {
    bundle,
    curatedDraftPath: bundle ? curatedDraftPath : null,
    candidateReviewMdPath,
    topicPool,
    curatedClusters,
    reviewNotesMd,
    degraded,
  };
}

const isCli =
  process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];

if (isCli) {
  const dateArgIdx = process.argv.indexOf("--date");
  const date = dateArgIdx >= 0 ? process.argv[dateArgIdx + 1] : undefined;
  const offline = process.argv.includes("--offline");
  runCuratePipeline({ ...(date ? { date } : {}), offline })
    .then(({ bundle, topicPool, degraded }) => {
      const reasons = Object.entries(degraded.llmFallbackReasons || {})
        .map(([k, v]) => `${k}x${v}`)
        .join(",") || "none";
      console.log(
        `[curate] items=${bundle?.items.length ?? 0} topics=${topicPool.topics.length} historySkipped=${degraded.historyDedupedCount} staleSkipped=${degraded.staleFilteredCount} missingTracks=${degraded.missingTracks.join(",") || "none"} cacheMissing=${degraded.cacheMissingIds.length} llmFallback=${degraded.llmFallbackCount} llmFallbackReasons=${reasons} llmRetry=${degraded.llmRetryCount}`,
      );
    })
    .catch((err) => {
      console.error(`[curate] FAILED: ${err.message}`);
      process.exitCode = 1;
    });
}
