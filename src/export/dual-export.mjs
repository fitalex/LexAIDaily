#!/usr/bin/env node
/**
 * LexAIDaily 双层差异化一键导出 CLI（LD-G2-05｜Issue #43；LD-G3-01｜Issue #71 扩展）
 *
 * 读取经人工终审的结构化日更数据包（DailyBundle JSON，对齐 #39 Schema）：
 *   1. 先执行 #39 ajv 契约校验、禁用全文字段扫描与严格 fail-closed 白名单 source_id 核对；
 *      若启用 --public 公开导出模式，强制校验生产域名（拒绝 .example / localhost / 非 HTTPS）；
 *   2. 公众号固定栏目（预览层，依 D-030）：直接调用 Gate 1 已验收的
 *      scripts/wechat-prototype/build.mjs（juice@12.2.6），仅渲染 ≤160 字摘要 +
 *      1 句极简实务影响 + 引导「阅读原文」跳 Web 详情页（零 <table>、零 <a href>），
 *      并按 practice_impact_is_ai_draft 动态控制「· AI 初稿」角标；
 *   3. Web V16 富数据包（预览层 + 详情层，依 D-029）：输出可供 Web 站点消费的单日 JSON
 *      与多日 editions-index.json（近 3 日完整日报 + 按周精选归档）；
 *   4. 静态只读终审端点（依 ADR-0004）：输出 api/v1/approved-index.json 与
 *      api/v1/editions/YYYY-MM-DD.json，严格仅包含 review_status === "approved" 的已终审条目。
 *
 * 用法：
 *   node src/export/dual-export.mjs --in <bundle.json> --out-dir <dir> [--public] [--web-base-url <https://...>]
 *   node src/export/dual-export.mjs --in-dir <bundlesDir> --out-dir <dir> [--approved-only] [--public] [--skip-internal] [--web-base-url <https://...>] [--image-base <prefix>]
 */
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { isIP } from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { load as parseYaml } from "js-yaml";
import {
  isDiscoveryOnlyHost,
  scanForbiddenFulltextKeys,
  validateDailyBundle,
  validateSourceIdAgainstWhitelist,
} from "../contracts/validate.mjs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
export const DEFAULT_REPO_ROOT = path.resolve(__dirname, "../..");
const DEFAULT_BUILD_SCRIPT = path.join(
  DEFAULT_REPO_ROOT,
  "scripts",
  "wechat-prototype",
  "build.mjs",
);
const DEFAULT_IMAGE_BASE = "../../design/assets/illustrations";

const CATEGORY_SLUGS = Object.freeze({
  监管与合规: "regulation",
  模型与技术: "models",
  实务与工具: "practice",
  判例与学术: "cases",
  行业与资本: "industry",
});

function loadVisualsManifestForDate(
  date,
  { repoRoot = DEFAULT_REPO_ROOT, visualsDir = null } = {},
) {
  if (!date) return null;
  const dir = visualsDir || path.join(repoRoot, "data", "visuals");
  const filePath = path.join(dir, `${date}.json`);
  if (!existsSync(filePath)) return null;
  try {
    return JSON.parse(readFileSync(filePath, "utf8"));
  } catch {
    return null;
  }
}

function resolveItemIllustrationAsset(
  item,
  visualsManifest,
  { repoRoot = DEFAULT_REPO_ROOT } = {},
) {
  if (!visualsManifest || !visualsManifest.items) return null;
  const entry = visualsManifest.items[item.id];
  if (!entry) return null;
  const slug = CATEGORY_SLUGS[item.category] || "regulation";
  const baselineUrl = `/assets/illustrations/baseline-${slug}-v3.webp`;
  const baselineRel = `design/assets/illustrations/baseline-${slug}-v3.webp`;

  const relPath = typeof entry.image_path === "string" ? entry.image_path.trim() : "";
  const isBaseline = !relPath || path.basename(relPath).startsWith("baseline-") || Boolean(entry.fallback);
  if (!isBaseline && existsSync(path.join(repoRoot, relPath))) {
    return {
      isCustom: true,
      filename: path.basename(relPath),
      webUrl: entry.imageUrl || `/assets/illustrations/${path.basename(relPath)}`,
    };
  }
  return {
    isCustom: false,
    filename: path.basename(baselineRel),
    webUrl: baselineUrl,
  };
}

const FACT_TIER_LABEL = Object.freeze({
  official_data: "官方数据",
  confirmed_fact: "已证实事实",
  market_opinion: "市场观点",
});

const DISALLOWED_PUBLIC_HOSTS = new Set([
  "localhost",
  "127.0.0.1",
  "0.0.0.0",
  "::1",
  "[::1]",
  "example.com",
  "example.org",
  "example.net",
]);

const DISALLOWED_PUBLIC_SUFFIXES = Object.freeze([
  ".example",
  ".example.com",
  ".example.org",
  ".example.net",
  ".localhost",
  ".local",
  ".test",
  ".invalid",
]);

export function mapFactTierToLabel(factTier) {
  return FACT_TIER_LABEL[factTier] || "市场观点";
}

export function sha256Hex(content) {
  return createHash("sha256").update(content, "utf8").digest("hex");
}

export function validatePublicWebUrl(urlStr, label = "web_detail_url") {
  if (typeof urlStr !== "string" || !urlStr.trim()) {
    return { valid: false, error: `${label} 不能为空` };
  }
  let parsed;
  try {
    parsed = new URL(urlStr.trim());
  } catch {
    return { valid: false, error: `${label} 不是合法 URL：${urlStr}` };
  }
  if (parsed.protocol !== "https:") {
    return { valid: false, error: `${label} 必须使用 https:// 协议：${urlStr}` };
  }
  if (parsed.username || parsed.password) {
    return { valid: false, error: `${label} 禁止包含 userinfo 凭据：${urlStr}` };
  }
  const rawHost = parsed.hostname.toLowerCase();
  if (rawHost.endsWith(".")) {
    return {
      valid: false,
      error: `${label} 禁止使用带末尾点的主机名（${rawHost}）：${urlStr}`,
    };
  }
  const host = rawHost.replace(/\.+$/, "");
  const bareHost =
    host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host;
  if (!bareHost) {
    return { valid: false, error: `${label} 缺少合法主机名：${urlStr}` };
  }
  if (isIP(bareHost) !== 0) {
    return {
      valid: false,
      error: `${label} 禁止使用裸 IP 地址（${bareHost}）：${urlStr}`,
    };
  }
  if (
    DISALLOWED_PUBLIC_HOSTS.has(host) ||
    DISALLOWED_PUBLIC_SUFFIXES.some((suffix) => host.endsWith(suffix))
  ) {
    return {
      valid: false,
      error: `${label} 禁止使用占位或本地主机名（${host}）：${urlStr}`,
    };
  }
  return { valid: true, normalized: parsed.toString() };
}

export function resolveWebDetailUrl(
  bundle,
  { webBaseUrl = null, isPublic = false } = {},
) {
  const date = bundle?.meta?.date;
  const usingBase = typeof webBaseUrl === "string" && webBaseUrl.trim().length > 0;
  let resolved;
  if (usingBase) {
    let parsedBase;
    try {
      parsedBase = new URL(webBaseUrl.trim());
    } catch {
      parsedBase = null;
    }
    if (isPublic && parsedBase && (parsedBase.search || parsedBase.hash)) {
      throw new Error(
        `公开导出模式（--public）拒绝含查询参数或锚点的 webBaseUrl：${webBaseUrl}`,
      );
    }
    const trimmedBase = webBaseUrl.trim().replace(/\/+$/, "");
    resolved = `${trimmedBase}/d/${date}`;
  } else {
    resolved =
      bundle?.meta?.web_detail_url || `https://lexaidaily.example/d/${date}`;
  }

  if (isPublic) {
    const check = validatePublicWebUrl(resolved, `DailyBundle(${date}).web_detail_url`);
    if (!check.valid) {
      throw new Error(`公开导出模式（--public）拒绝该地址：${check.error}`);
    }
    if (!usingBase && date) {
      const normalizedPath = new URL(check.normalized).pathname;
      const exactSegmentRe = new RegExp(`(^|/)${date}($|/)`);
      if (!exactSegmentRe.test(normalizedPath)) {
        throw new Error(
          `公开导出模式（--public）要求 web_detail_url 路径包含期次日期段（/${date}）：${check.normalized}`,
        );
      }
    }
    return check.normalized;
  }
  return resolved;
}

export function loadWhitelistSourceIds(repoRoot = DEFAULT_REPO_ROOT) {
  const ids = new Set();
  for (const file of ["whitelist-cn.yaml", "whitelist-global.yaml"]) {
    const full = path.join(repoRoot, "data", "sources", file);
    if (!existsSync(full)) continue;
    const parsed = parseYaml(readFileSync(full, "utf8"));
    const list = Array.isArray(parsed?.sources) ? parsed.sources : [];
    for (const src of list) {
      if (typeof src?.source_id === "string" && src.source_id.trim()) {
        ids.add(src.source_id.trim());
      }
    }
  }
  return ids;
}

export function isoWeekKey(dateStr) {
  const m = String(dateStr ?? "").match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return "0000-W00";
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  const dayNum = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  const weekNo = Math.ceil(((d - yearStart) / 86400000 + 1) / 7);
  return `${d.getUTCFullYear()}-W${String(weekNo).padStart(2, "0")}`;
}

function deriveSourceDomain(item) {
  if (typeof item.source_domain === "string" && item.source_domain.trim()) {
    return item.source_domain.trim();
  }
  try {
    return new URL(item.source_url).hostname;
  } catch {
    return "";
  }
}

function isAllowedPrimarySourceUrl(urlStr) {
  try {
    const u = new URL(urlStr);
    if (u.protocol !== "https:") return false;
    return !isDiscoveryOnlyHost(u.hostname);
  } catch {
    return false;
  }
}

function selectPublishableItems(bundle, { approvedOnly = false } = {}) {
  const items = Array.isArray(bundle?.items) ? bundle.items : [];
  return items.filter((item) => {
    if (item.review_status === "rejected") return false;
    if (approvedOnly && item.review_status !== "approved") return false;
    return true;
  });
}

/**
 * Maps a #39 DailyBundle into the strict preview-only input JSON expected by
 * Gate 1 scripts/wechat-prototype/build.mjs (D-030: <=160 char summary + 1-line impactBrief, zero fulltext).
 */
export function mapBundleToWechatSample(
  bundle,
  {
    approvedOnly = false,
    webBaseUrl = null,
    isPublic = false,
    imageBase = DEFAULT_IMAGE_BASE,
    repoRoot = DEFAULT_REPO_ROOT,
    visualsDir = null,
    visualsManifest = undefined,
  } = {},
) {
  const effectiveApprovedOnly = Boolean(approvedOnly || isPublic);
  const items = selectPublishableItems(bundle, { approvedOnly: effectiveApprovedOnly });
  if (items.length === 0) {
    throw new Error(`DailyBundle (${bundle?.meta?.date || "unknown"}) 无可导出条目`);
  }

  const webDetailUrl = resolveWebDetailUrl(bundle, { webBaseUrl, isPublic });
  const resolvedVisuals =
    visualsManifest !== undefined
      ? visualsManifest
      : loadVisualsManifestForDate(bundle?.meta?.date, { repoRoot, visualsDir });
  const normalizedImageBase = String(imageBase || DEFAULT_IMAGE_BASE).replace(/\/+$/, "");

  return {
    meta: {
      site: bundle.meta.site,
      column: bundle.meta.column,
      issue: bundle.meta.issue,
      date: bundle.meta.date,
      dateLine: bundle.meta.date_line,
      internal: Boolean(bundle.meta.internal),
      ...(bundle.meta.internal_note ? { internalNote: bundle.meta.internal_note } : {}),
      digest: bundle.meta.digest,
      disclaimer: bundle.meta.disclaimer,
      webDetailUrl,
      readOriginalNote:
        "点击左下角「阅读原文」跳转 Web 详情页，查看核心观点论证、原文短引文与法律实务深度评述",
    },
    items: items.map((item, idx) => {
      const resolvedImg = resolveItemIllustrationAsset(item, resolvedVisuals, { repoRoot });
      return {
        num: String(idx + 1).padStart(2, "0"),
        category: item.category,
        factLevel: mapFactTierToLabel(item.fact_tier),
        ...(item.fact_tier_note ? { factLevelNote: item.fact_tier_note } : {}),
        headline: Boolean(item.headline),
        unverified: Boolean(item.unverified),
        impactIsAiDraft: item.practice_impact_is_ai_draft !== false,
        title: item.title,
        summary: item.summary,
        impactBrief: item.practice_impact_brief,
        sourceName: item.source_name,
        sourceDate: item.published_at,
        sourceDomain: deriveSourceDomain(item),
        sourceUrl: item.source_url,
        ...(resolvedImg?.isCustom ? { image: `${normalizedImageBase}/${resolvedImg.filename}` } : {}),
      };
    }),
  };
}

/**
 * Maps a #39 DailyBundle into a V16 Web edition JSON object compatible with
 * design/prototype/index.html cards (preview layer) and detail modal (detail_analysis layer).
 */
export function mapBundleToWebEdition(
  bundle,
  {
    approvedOnly = false,
    dayLabel = "",
    webBaseUrl = null,
    isPublic = false,
    repoRoot = DEFAULT_REPO_ROOT,
    visualsDir = null,
    visualsManifest = undefined,
  } = {},
) {
  const effectiveApprovedOnly = Boolean(approvedOnly || isPublic);
  const items = selectPublishableItems(bundle, { approvedOnly: effectiveApprovedOnly });
  if (items.length === 0) {
    throw new Error(`DailyBundle (${bundle?.meta?.date || "unknown"}) 无可导出条目`);
  }

  const issueNum = (bundle.meta.issue || "").replace(/[^\d]/g, "") || "001";
  const mmdd = String(bundle.meta.date || "").slice(5);
  const webDetailUrl = resolveWebDetailUrl(bundle, { webBaseUrl, isPublic });
  const resolvedVisuals =
    visualsManifest !== undefined
      ? visualsManifest
      : loadVisualsManifestForDate(bundle?.meta?.date, { repoRoot, visualsDir });

  return {
    schema_version: bundle.schema_version || "1.0",
    date: bundle.meta.date,
    vol: `VOL.01 NO.${issueNum.padStart(3, "0")}`,
    label: dayLabel || mmdd,
    dateLine: bundle.meta.date_line,
    isWeekly: false,
    internal: Boolean(bundle.meta.internal),
    ...(bundle.meta.internal_note ? { internalNote: bundle.meta.internal_note } : {}),
    digest: bundle.meta.digest,
    disclaimer: bundle.meta.disclaimer,
    webDetailUrl,
    generatedAt: bundle.meta.generated_at,
    items: items.map((item, idx) => {
      const badge = item.headline ? "头条" : item.unverified ? "未核实" : "";
      const resolvedImg = resolveItemIllustrationAsset(item, resolvedVisuals, { repoRoot });
      return {
        id: item.id,
        seq: String(idx + 1).padStart(2, "0"),
        badge,
        badgeOutline: !item.headline && Boolean(item.unverified),
        category: item.category,
        factLevel: mapFactTierToLabel(item.fact_tier),
        factTier: item.fact_tier,
        ...(item.fact_tier_note ? { factTierNote: item.fact_tier_note } : {}),
        placeholder: false,
        region: item.region,
        sourceId: item.source_id,
        sourceName: item.source_name,
        sourceDomain: deriveSourceDomain(item),
        sourceUrl: item.source_url,
        date: item.published_at,
        title: item.title,
        summary: item.summary,
        practiceImpactBrief: item.practice_impact_brief,
        practiceImpactIsAiDraft: Boolean(item.practice_impact_is_ai_draft),
        impact: [item.practice_impact_brief],
        highRiskLegal: Boolean(item.high_risk_legal),
        ...(item.effective_status ? { effectiveStatus: item.effective_status } : {}),
        unverified: Boolean(item.unverified),
        ...(item.unverified_reason ? { unverifiedReason: item.unverified_reason } : {}),
        headline: Boolean(item.headline),
        reviewStatus: item.review_status,
        ...(resolvedImg?.webUrl ? { imageUrl: resolvedImg.webUrl } : {}),
        detail_analysis: {
          key_points: [...item.detail_analysis.key_points],
          evidence_quotes: item.detail_analysis.evidence_quotes.map((q) => ({
            text: q.text,
            ...(q.locator ? { locator: q.locator } : {}),
          })),
          legal_commentary: item.detail_analysis.legal_commentary,
          ai_draft: Boolean(item.detail_analysis.ai_draft),
        },
      };
    }),
  };
}

/**
 * Builds the multi-day V16 Web index obeying D-029:
 * - Up to 3 most recent full daily editions
 * - Weekly curated archives (ISO week) retaining headline or high_risk_legal items
 */
export function buildWebEditionsIndex(
  bundles,
  {
    approvedOnly = false,
    webBaseUrl = null,
    isPublic = false,
    repoRoot = DEFAULT_REPO_ROOT,
    visualsDir = null,
  } = {},
) {
  const sorted = [...bundles].sort((a, b) =>
    String(b.meta.date).localeCompare(String(a.meta.date)),
  );
  const recentBundles = sorted.slice(0, 3);
  const editions = {};
  const recentKeys = [];

  const recentLabels = ["今日", "昨日", "前日"];
  recentBundles.forEach((bundle, idx) => {
    const mmdd = String(bundle.meta.date).slice(5);
    const label = `${mmdd} ${recentLabels[idx] || ""}`.trim();
    editions[bundle.meta.date] = mapBundleToWebEdition(bundle, {
      approvedOnly,
      dayLabel: label,
      webBaseUrl,
      isPublic,
      repoRoot,
      visualsDir,
    });
    recentKeys.push(bundle.meta.date);
  });

  const weeklyMap = new Map();
  for (const bundle of sorted) {
    const wk = isoWeekKey(bundle.meta.date);
    if (!weeklyMap.has(wk)) {
      weeklyMap.set(wk, { dates: [], items: [] });
    }
    const bucket = weeklyMap.get(wk);
    bucket.dates.push(bundle.meta.date);
    const webEd = mapBundleToWebEdition(bundle, {
      approvedOnly,
      webBaseUrl,
      isPublic,
      repoRoot,
      visualsDir,
    });
    const curated = webEd.items.filter((it) => it.headline || it.highRiskLegal);
    for (const it of curated) {
      bucket.items.push({
        ...it,
        badge: "周度精选",
        badgeOutline: false,
      });
    }
  }

  const weeklyArchiveKeys = [];
  for (const [wk, bucket] of weeklyMap.entries()) {
    if (bucket.items.length === 0) continue;
    const datesAsc = [...bucket.dates].sort();
    const rangeStart = datesAsc[0].slice(5).replace("-", "/");
    const rangeEnd = datesAsc[datesAsc.length - 1].slice(5).replace("-", "/");
    const wkShort = wk.split("-")[1] || wk;
    weeklyArchiveKeys.push(wk);
    editions[wk] = {
      schema_version: "1.0",
      date: wk,
      vol: `WEEKLY ${wk}`,
      label: `${wkShort} 精选`,
      rangeText: `${wk} · ${rangeStart}–${rangeEnd}`,
      isWeekly: true,
      digest: `${wkShort} 周度精选归档：收录本周 ${bucket.items.length} 条头条与高风险合规重点情报，供律师与法务团队按周回溯。`,
      items: bucket.items,
    };
  }

  return {
    schema_version: "1.0",
    recent_keys: recentKeys,
    weekly_archive_keys: weeklyArchiveKeys,
    editions,
  };
}

/**
 * Builds static read-only approved-only API v1 payloads (ADR-0004 / LD-G3-01):
 * - api/v1/approved-index.json
 * - api/v1/editions/YYYY-MM-DD.json
 * Strictly filters review_status === "approved", preserves primary source_url & AI draft flags,
 * and rejects any forbidden fulltext keys (fail-closed).
 */
export function buildApprovedApiPayloads(
  bundles,
  { webBaseUrl = null, isPublic = false } = {},
) {
  const sorted = [...bundles].sort((a, b) =>
    String(b.meta.date).localeCompare(String(a.meta.date)),
  );

  const editionsByDate = {};
  const editionSummaries = [];
  const weeklyMap = new Map();

  for (const bundle of sorted) {
    const approvedItems = (Array.isArray(bundle?.items) ? bundle.items : []).filter(
      (item) => item?.review_status === "approved",
    );
    if (approvedItems.length === 0) continue;

    const date = bundle.meta.date;
    const webDetailUrl = resolveWebDetailUrl(bundle, { webBaseUrl, isPublic });

    const mappedItems = approvedItems.map((item) => {
      if (item.review_status !== "approved") {
        throw new Error(`静态终审端点拒绝非 approved 条目：${item.id}`);
      }
      if (!isAllowedPrimarySourceUrl(item.source_url)) {
        throw new Error(`静态终审端点拒绝非法一手原链：${item.id} -> ${item.source_url}`);
      }
      return {
        id: item.id,
        category: item.category,
        region: item.region,
        source_id: item.source_id,
        source_name: item.source_name,
        source_domain: deriveSourceDomain(item),
        source_url: item.source_url,
        published_at: item.published_at,
        title: item.title,
        summary: item.summary,
        practice_impact_brief: item.practice_impact_brief,
        practice_impact_is_ai_draft: Boolean(item.practice_impact_is_ai_draft),
        fact_tier: item.fact_tier,
        ...(item.fact_tier_note ? { fact_tier_note: item.fact_tier_note } : {}),
        unverified: Boolean(item.unverified),
        ...(item.unverified_reason ? { unverified_reason: item.unverified_reason } : {}),
        high_risk_legal: Boolean(item.high_risk_legal),
        ...(item.effective_status ? { effective_status: item.effective_status } : {}),
        headline: Boolean(item.headline),
        review_status: "approved",
        web_item_url: `${webDetailUrl}#${item.id}`,
        detail_analysis: {
          key_points: item.detail_analysis.key_points,
          evidence_quotes: item.detail_analysis.evidence_quotes,
          legal_commentary: item.detail_analysis.legal_commentary,
          ai_draft: Boolean(item.detail_analysis.ai_draft),
        },
      };
    });

    const editionPayload = {
      schema_version: "1.0",
      api_version: "v1",
      approved_only: true,
      date,
      issue: bundle.meta.issue,
      date_line: bundle.meta.date_line,
      digest: bundle.meta.digest,
      disclaimer: bundle.meta.disclaimer,
      web_detail_url: webDetailUrl,
      generated_at: bundle.meta.generated_at,
      item_count: mappedItems.length,
      items: mappedItems,
    };

    if (scanForbiddenFulltextKeys(editionPayload).length > 0) {
      throw new Error(`静态终审端点 (${date}) 检测到禁用全文字段`);
    }

    editionsByDate[date] = editionPayload;
    editionSummaries.push({
      date,
      issue: bundle.meta.issue,
      date_line: bundle.meta.date_line,
      item_count: mappedItems.length,
      categories: [...new Set(mappedItems.map((i) => i.category))],
      web_detail_url: webDetailUrl,
      endpoint: `/api/v1/editions/${date}.json`,
    });

    const wk = isoWeekKey(date);
    if (!weeklyMap.has(wk)) {
      weeklyMap.set(wk, { dates: [], items: [] });
    }
    const bucket = weeklyMap.get(wk);
    bucket.dates.push(date);
    for (const it of mappedItems) {
      if (it.headline || it.high_risk_legal) {
        bucket.items.push(it);
      }
    }
  }

  const weeklyArchives = {};
  const weeklyArchiveKeys = [];
  for (const [wk, bucket] of weeklyMap.entries()) {
    if (bucket.items.length === 0) continue;
    const datesAsc = [...bucket.dates].sort();
    weeklyArchiveKeys.push(wk);
    weeklyArchives[wk] = {
      week: wk,
      date_range: [datesAsc[0], datesAsc[datesAsc.length - 1]],
      item_count: bucket.items.length,
      items: bucket.items,
    };
  }

  const approvedIndex = {
    schema_version: "1.0",
    api_version: "v1",
    approved_only: true,
    recent_keys: editionSummaries.slice(0, 3).map((e) => e.date),
    weekly_archive_keys: weeklyArchiveKeys,
    editions: editionSummaries,
    weekly_archives: weeklyArchives,
  };

  if (scanForbiddenFulltextKeys(approvedIndex).length > 0) {
    throw new Error("静态终审索引 api/v1/approved-index.json 检测到禁用全文字段");
  }

  return { approvedIndex, editionsByDate };
}

function assertWechatHtmlCompliance(html) {
  const checks = [
    ["<a href>", /<a\b[^>]*\bhref\s*=/i],
    ["<table>", /<table[\s>]/i],
    ["<style>", /<style[\s>]/i],
    ["<script>", /<script[\s>]/i],
    ["class=", /\sclass\s*=/i],
  ];
  for (const [label, re] of checks) {
    if (re.test(html)) {
      throw new Error(`导出公众号 HTML 违反 Gate 1 规范，包含禁用内容：${label}`);
    }
  }
  if (!/background-color:\s*#FFFFFF/i.test(html)) {
    throw new Error("导出公众号 HTML 缺失纯白纸面主底色 #FFFFFF");
  }
}

function validateBundleOrThrow(bundle, sourceLabel, whitelistIds) {
  if (!whitelistIds || whitelistIds.size === 0) {
    throw new Error("白名单文件缺失或为空，拒绝导出（fail-closed）");
  }
  const schemaRes = validateDailyBundle(bundle);
  if (!schemaRes.valid) {
    const summary = schemaRes.errors
      .slice(0, 5)
      .map((e) => `${e.instancePath}: ${e.message}`)
      .join("; ");
    throw new Error(`DailyBundle (${sourceLabel}) 未通过 #39 Schema 校验：${summary}`);
  }
  const forbidden = scanForbiddenFulltextKeys(bundle);
  if (forbidden.length > 0) {
    throw new Error(
      `DailyBundle (${sourceLabel}) 含禁用全文字段：${forbidden.map((h) => h.path).join(", ")}`,
    );
  }
  const wlRes = validateSourceIdAgainstWhitelist(bundle, whitelistIds);
  if (!wlRes.valid) {
    throw new Error(
      `DailyBundle (${sourceLabel}) 含未注册白名单 source_id：${wlRes.errors.map((e) => e.message).join("; ")}`,
    );
  }
  for (const item of Array.isArray(bundle?.items) ? bundle.items : []) {
    if (typeof item?.source_domain === "string" && item.source_domain.trim()) {
      let urlHost;
      try {
        urlHost = new URL(item.source_url).hostname.toLowerCase().replace(/\.+$/, "");
      } catch {
        throw new Error(`DailyBundle (${sourceLabel}) 条目 ${item.id} 含非法 source_url`);
      }
      const domHost = item.source_domain.trim().toLowerCase().replace(/\.+$/, "");
      if (urlHost.replace(/^www\./, "") !== domHost.replace(/^www\./, "")) {
        throw new Error(
          `DailyBundle (${sourceLabel}) 条目 ${item.id} source_domain (${item.source_domain}) 与 source_url 主机名 (${urlHost}) 不一致`,
        );
      }
    }
  }
}

export function exportDualLayer({
  bundlePaths = [],
  outDir,
  imageBase = DEFAULT_IMAGE_BASE,
  approvedOnly = false,
  isPublic = false,
  skipInternal = false,
  webBaseUrl = null,
  emitApi = true,
  repoRoot = DEFAULT_REPO_ROOT,
  buildScriptPath = DEFAULT_BUILD_SCRIPT,
  visualsDir = null,
} = {}) {
  if (!Array.isArray(bundlePaths) || bundlePaths.length === 0) {
    throw new Error("必须至少提供一个 DailyBundle JSON 输入路径");
  }
  if (!outDir) {
    throw new Error("必须指定 --out-dir 输出目录");
  }

  const whitelistIds = loadWhitelistSourceIds(repoRoot);
  if (whitelistIds.size === 0) {
    throw new Error("白名单文件缺失或为空，拒绝导出（fail-closed）");
  }
  const loadedBundles = [];
  for (const p of bundlePaths) {
    const abs = path.resolve(p);
    const raw = readFileSync(abs, "utf8");
    const parsed = JSON.parse(raw);
    validateBundleOrThrow(parsed, abs, whitelistIds);
    // Pre-check internal flag, publishable items and public URL gate before creating any output directories (R1-S3-1)
    if (parsed?.meta?.internal === true) {
      if (skipInternal) {
        continue;
      }
      if (isPublic) {
        throw new Error(
          `公开导出模式（--public）拒绝导出内部样稿（meta.internal=true）：${parsed?.meta?.date || abs}`,
        );
      }
    }
    const effectiveApprovedOnly = Boolean(approvedOnly || isPublic);
    const publishable = selectPublishableItems(parsed, {
      approvedOnly: effectiveApprovedOnly,
    });
    if (publishable.length === 0) {
      throw new Error(`DailyBundle (${parsed?.meta?.date || abs}) 无可导出条目`);
    }
    resolveWebDetailUrl(parsed, { webBaseUrl, isPublic });
    loadedBundles.push({ path: abs, bundle: parsed });
  }
  if (loadedBundles.length === 0) {
    throw new Error(
      "过滤内部样稿（--skip-internal）后无可导出的公开 DailyBundle（fail-closed）",
    );
  }

  const absOutDir = path.resolve(outDir);
  const wechatOutDir = path.join(absOutDir, "wechat");
  const webOutDir = path.join(absOutDir, "web");
  mkdirSync(wechatOutDir, { recursive: true });
  mkdirSync(webOutDir, { recursive: true });

  const tmpDir = mkdtempSync(path.join(os.tmpdir(), "lexai-dual-export-"));
  const exportedEditions = [];

  try {
    for (const { bundle } of loadedBundles) {
      const date = bundle.meta.date;
      const wechatSample = mapBundleToWechatSample(bundle, {
        approvedOnly,
        webBaseUrl,
        isPublic,
        imageBase,
        repoRoot,
        visualsDir,
      });
      const tmpWechatJson = path.join(tmpDir, `${date}-wechat-input.json`);
      const wechatHtmlPath = path.join(wechatOutDir, `${date}.html`);
      writeFileSync(tmpWechatJson, `${JSON.stringify(wechatSample, null, 2)}\n`, "utf8");

      execFileSync(
        process.execPath,
        [
          buildScriptPath,
          "--in",
          tmpWechatJson,
          "--out",
          wechatHtmlPath,
          "--image-base",
          imageBase,
        ],
        { cwd: repoRoot, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
      );

      const wechatHtml = readFileSync(wechatHtmlPath, "utf8");
      assertWechatHtmlCompliance(wechatHtml);

      const webEdition = mapBundleToWebEdition(bundle, {
        approvedOnly,
        webBaseUrl,
        isPublic,
        repoRoot,
        visualsDir,
      });
      if (scanForbiddenFulltextKeys(webEdition).length > 0) {
        throw new Error(`Web 导出产物 (${date}) 检测到禁用全文字段`);
      }
      const webJsonStr = `${JSON.stringify(webEdition, null, 2)}\n`;
      const webJsonPath = path.join(webOutDir, `${date}.json`);
      writeFileSync(webJsonPath, webJsonStr, "utf8");

      exportedEditions.push({
        date,
        issue: bundle.meta.issue,
        itemCount: webEdition.items.length,
        wechatHtml: path.relative(absOutDir, wechatHtmlPath),
        wechatSha256: sha256Hex(wechatHtml),
        webJson: path.relative(absOutDir, webJsonPath),
        webSha256: sha256Hex(webJsonStr),
      });
    }
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }

  const indexObj = buildWebEditionsIndex(
    loadedBundles.map((x) => x.bundle),
    { approvedOnly, webBaseUrl, isPublic, repoRoot, visualsDir },
  );
  if (scanForbiddenFulltextKeys(indexObj).length > 0) {
    throw new Error("Web editions-index.json 检测到禁用全文字段");
  }
  const indexJsonStr = `${JSON.stringify(indexObj, null, 2)}\n`;
  const indexJsonPath = path.join(webOutDir, "editions-index.json");
  writeFileSync(indexJsonPath, indexJsonStr, "utf8");

  let apiIndexPath = null;
  let apiIndexSha256 = null;
  if (emitApi) {
    const apiV1Dir = path.join(absOutDir, "api", "v1");
    const apiEditionsDir = path.join(apiV1Dir, "editions");
    mkdirSync(apiEditionsDir, { recursive: true });
    const { approvedIndex, editionsByDate } = buildApprovedApiPayloads(
      loadedBundles.map((x) => x.bundle),
      { webBaseUrl, isPublic },
    );
    for (const [date, payload] of Object.entries(editionsByDate)) {
      writeFileSync(
        path.join(apiEditionsDir, `${date}.json`),
        `${JSON.stringify(payload, null, 2)}\n`,
        "utf8",
      );
    }
    const apiIndexStr = `${JSON.stringify(approvedIndex, null, 2)}\n`;
    apiIndexPath = path.join(apiV1Dir, "approved-index.json");
    writeFileSync(apiIndexPath, apiIndexStr, "utf8");
    apiIndexSha256 = sha256Hex(apiIndexStr);
  }

  const manifest = {
    schema_version: "1.0",
    editions: exportedEditions.sort((a, b) => a.date.localeCompare(b.date)),
    webIndex: path.relative(absOutDir, indexJsonPath),
    webIndexSha256: sha256Hex(indexJsonStr),
    ...(apiIndexPath
      ? {
          apiIndex: path.relative(absOutDir, apiIndexPath),
          apiIndexSha256,
        }
      : {}),
  };
  const manifestPath = path.join(absOutDir, "manifest.json");
  writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");

  return {
    manifest,
    manifestPath,
    indexJsonPath,
    apiIndexPath,
    editions: exportedEditions,
  };
}

export function parseCliArgs(argv) {
  const args = {
    in: null,
    inDir: null,
    outDir: null,
    imageBase: DEFAULT_IMAGE_BASE,
    approvedOnly: false,
    isPublic: false,
    skipInternal: false,
    webBaseUrl: null,
    help: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === "--help" || token === "-h") {
      args.help = true;
    } else if (token === "--approved-only") {
      args.approvedOnly = true;
    } else if (token === "--public") {
      args.isPublic = true;
    } else if (token === "--skip-internal") {
      args.skipInternal = true;
    } else if (
      token === "--in" ||
      token === "--in-dir" ||
      token === "--out-dir" ||
      token === "--image-base" ||
      token === "--web-base-url"
    ) {
      const val = argv[(i += 1)];
      if (!val || val.startsWith("--")) {
        throw new Error(`参数 ${token} 缺少取值`);
      }
      if (token === "--in") args.in = val;
      if (token === "--in-dir") args.inDir = val;
      if (token === "--out-dir") args.outDir = val;
      if (token === "--image-base") args.imageBase = val;
      if (token === "--web-base-url") args.webBaseUrl = val;
    } else {
      throw new Error(`未知参数：${token}`);
    }
  }
  return args;
}

function runCli() {
  const args = parseCliArgs(process.argv.slice(2));
  if (args.help) {
    console.log(
      "用法：node src/export/dual-export.mjs (--in <bundle.json> | --in-dir <dir>) --out-dir <dir> [--approved-only] [--public] [--skip-internal] [--web-base-url <https://...>] [--image-base <prefix>]",
    );
    return;
  }
  const bundlePaths = [];
  if (args.in) {
    bundlePaths.push(path.resolve(process.cwd(), args.in));
  }
  if (args.inDir) {
    const dir = path.resolve(process.cwd(), args.inDir);
    const files = readdirSync(dir)
      .filter((f) => /^\d{4}-\d{2}-\d{2}\.json$/.test(f))
      .sort();
    for (const f of files) {
      bundlePaths.push(path.join(dir, f));
    }
  }
  if (bundlePaths.length === 0 || !args.outDir) {
    throw new Error("必须指定 --in 或 --in-dir，以及 --out-dir");
  }

  const effectiveWebBaseUrl =
    args.webBaseUrl || (args.isPublic ? process.env.LEXAI_WEB_BASE_URL || null : null);

  const res = exportDualLayer({
    bundlePaths,
    outDir: path.resolve(process.cwd(), args.outDir),
    imageBase: args.imageBase,
    approvedOnly: args.approvedOnly,
    isPublic: args.isPublic,
    skipInternal: args.skipInternal,
    webBaseUrl: effectiveWebBaseUrl,
  });

  console.log(
    `[export:dual] exported=${res.editions.length} editions | webIndexSha256=${res.manifest.webIndexSha256.slice(0, 12)} | apiIndexSha256=${(res.manifest.apiIndexSha256 || "").slice(0, 12)} | manifest=${res.manifestPath}`,
  );
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  try {
    runCli();
  } catch (err) {
    console.error(`[export:dual] 失败：${err.message}`);
    process.exit(1);
  }
}
