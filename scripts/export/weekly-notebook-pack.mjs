#!/usr/bin/env node
/**
 * LexAIDaily 周度深度选题素材库（Gemini Notebook）筛选与幂等打包模块（Issue #49｜ADR-0006）
 *
 * 核心规则：
 *   1. 按周分册：标准名称 `LexAIDaily YYYY-Www 深度选题素材库`；
 *   2. 7 天滚动窗口（上周六至本周五，Asia/Shanghai），适配每周五 22:00（北京时间）自动同步；
 *   3. 高信噪比入选口径：窗口内全部公开已终审且 `headline === true` 的人工头条，
 *      叠加 `data/notebook-picks.json` 中该周登记的 `item_ids` 与 `extra_urls`（零 Schema 改动）；
 *   4. 默认仅产出合法一手 HTTPS 链接供 Gemini Notebook `webContent.url` 批量写入，
 *      同时为每条准备符合 ADR-0002 的摘要评述兜底 Markdown（仅在单条 URL 抓取失败时回退补传）。
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
export const DEFAULT_REPO_ROOT = path.resolve(__dirname, "../..");

const FACT_TIER_LABEL = Object.freeze({
  confirmed_fact: "已证实事实",
  official_data: "官方数据",
  market_opinion: "市场观点",
});

function parseDateParts(dateStr) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateStr || "").trim());
  if (!m) throw new Error(`无效日期格式（需 YYYY-MM-DD）：${dateStr}`);
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (
    dt.getUTCFullYear() !== y ||
    dt.getUTCMonth() !== mo - 1 ||
    dt.getUTCDate() !== d
  ) {
    throw new Error(`非法日历日期：${dateStr}`);
  }
  return dt;
}

function formatUtcDate(dt) {
  const y = dt.getUTCFullYear();
  const m = String(dt.getUTCMonth() + 1).padStart(2, "0");
  const d = String(dt.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function addDays(dt, days) {
  return new Date(dt.getTime() + days * 86400000);
}

export function getIsoWeekKey(dateStr) {
  const dt = parseDateParts(dateStr);
  const dayNum = dt.getUTCDay() || 7; // Mon=1 .. Sun=7
  const thursday = addDays(dt, 4 - dayNum);
  const yearStart = new Date(Date.UTC(thursday.getUTCFullYear(), 0, 1));
  const weekNo = Math.ceil(((thursday - yearStart) / 86400000 + 1) / 7);
  return `${thursday.getUTCFullYear()}-W${String(weekNo).padStart(2, "0")}`;
}

/**
 * 以基准日（默认当天北京时间）计算所属「上周六至本周五」7 天滚动窗口。
 * 若基准日为周六（6）或周日（0），归入下一个周五结项的新周窗口；
 * 若基准日为周一至周五（1..5），归入本周五结项的当前周窗口。
 */
export function computeWeeklyWindow(anchorDateStr) {
  const dt = parseDateParts(anchorDateStr);
  const dow = dt.getUTCDay(); // 0=Sun, 1=Mon, ..., 5=Fri, 6=Sat
  const daysUntilFriday = (5 - dow + 7) % 7;
  const friday = addDays(dt, daysUntilFriday);
  const saturday = addDays(friday, -6);
  const startDate = formatUtcDate(saturday);
  const endDate = formatUtcDate(friday);
  const weekKey = getIsoWeekKey(endDate);
  return {
    weekKey,
    startDate,
    endDate,
    notebookTitle: `LexAIDaily ${weekKey} 深度选题素材库`,
  };
}

/**
 * 校验并标准化一手外部 HTTPS URL，拦截 http://、javascript:、localhost 及 discovery_only 聚合域名。
 */
export function normalizeSafeSourceUrl(rawUrl) {
  if (typeof rawUrl !== "string") return null;
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  try {
    const u = new URL(trimmed);
    if (u.protocol !== "https:") return null;
    const host = u.hostname.toLowerCase().replace(/\.+$/, "");
    if (
      !host ||
      host === "localhost" ||
      host === "127.0.0.1" ||
      host === "aihot.news" ||
      host.endsWith(".aihot.news")
    ) {
      return null;
    }
    u.hash = "";
    return u.toString();
  } catch {
    return null;
  }
}

/**
 * 生成单条情报的 ADR-0002 合规兜底 Markdown（仅在 Gemini Notebook 抓取一手 URL 失败时补传）。
 */
export function buildFallbackMarkdown(item, editionDate = "") {
  const title = String(item?.title || "未命名条目").trim();
  const date = String(item?.date || item?.published_at || editionDate || "").trim();
  const category = String(item?.category || "未分类").trim();
  const sourceName = String(item?.source_name || item?.sourceName || "").trim();
  const sourceUrl = normalizeSafeSourceUrl(item?.source_url || item?.sourceUrl) || "";
  const factLabel =
    FACT_TIER_LABEL[item?.fact_tier] ||
    String(item?.factLevel || item?.fact_tier || "市场观点");
  const da = item?.detail_analysis || {};

  const lines = [
    `# ${title}`,
    "",
    `- **日期**：${date}`,
    `- **分类**：${category}`,
    `- **事实层级**：${factLabel}${item?.unverified ? "（待进一步核实）" : ""}`,
    `- **一手信源**：${sourceName}${sourceUrl ? ` (${sourceUrl})` : ""}`,
    "",
    "## 摘要",
    String(item?.summary || "").trim(),
  ];

  if (Array.isArray(da.key_points) && da.key_points.length > 0) {
    lines.push("", "## 核心要点");
    for (const kp of da.key_points) {
      const text = String(kp || "").trim();
      if (text) lines.push(`- ${text}`);
    }
  }

  if (Array.isArray(da.evidence_quotes) && da.evidence_quotes.length > 0) {
    lines.push("", "## 原文短引文");
    for (const q of da.evidence_quotes) {
      const text = String(q?.text || "").trim();
      if (!text) continue;
      const loc = q?.locator ? `（${String(q.locator).trim()}）` : "";
      lines.push(`> ${text}${loc}`);
    }
  }

  const commentary = String(da.legal_commentary || "").trim();
  if (commentary) {
    lines.push("", "## 法律实务评述（AI 初稿，仅供选题参考）", commentary);
  }

  lines.push(
    "",
    "---",
    "注：本文件仅在原始链接无法被 Notebook 自动抓取时作为合规摘要兜底，不含外部原文全文。",
  );

  return `${lines.join("\n")}\n`;
}

/**
 * 筛选窗口内应进入周度 Notebook 的全部来源，按标准化 URL 去重。
 */
export function selectWeeklyNotebookSources({
  editions = [],
  picks = null,
  weekKey,
  startDate,
  endDate,
} = {}) {
  const weekPick = picks?.weeks?.[weekKey] || {};
  const extraIds = new Set(
    Array.isArray(weekPick.item_ids)
      ? weekPick.item_ids.map((id) => String(id || "").trim()).filter(Boolean)
      : [],
  );

  const seenUrls = new Set();
  const sources = [];
  const rejectedUrls = [];

  const sortedEditions = (Array.isArray(editions) ? editions : [])
    .filter((ed) => {
      const d = String(ed?.date || ed?.meta?.date || "").trim();
      if (!d) return false;
      if (ed?.meta?.internal === true || ed?.internal === true) return false;
      if (startDate && d < startDate) return false;
      if (endDate && d > endDate) return false;
      return true;
    })
    .sort((a, b) =>
      String(a?.date || a?.meta?.date || "").localeCompare(
        String(b?.date || b?.meta?.date || ""),
      ),
    );

  for (const ed of sortedEditions) {
    const edDate = String(ed?.date || ed?.meta?.date || "").trim();
    const items = Array.isArray(ed?.items) ? ed.items : [];
    for (const item of items) {
      if (!item || typeof item !== "object") continue;
      // Enforce approved-only when review_status is present (API v1 items are already approved)
      if (item.review_status && item.review_status !== "approved") continue;

      const isHeadline = item.headline === true;
      const isPicked = extraIds.has(String(item.id || "").trim());
      if (!isHeadline && !isPicked) continue;

      const rawUrl = item.source_url || item.sourceUrl;
      const safeUrl = normalizeSafeSourceUrl(rawUrl);
      if (!safeUrl) {
        rejectedUrls.push({ id: item.id || null, url: rawUrl || null });
        continue;
      }
      if (seenUrls.has(safeUrl)) continue;
      seenUrls.add(safeUrl);

      const tag = isHeadline ? "头条" : "加餐";
      const displayName = `[${edDate}｜${tag}] ${String(item.title || "").trim()}`.slice(0, 120);
      sources.push({
        displayName,
        url: safeUrl,
        itemId: item.id || null,
        editionDate: edDate,
        reason: isHeadline && isPicked ? "headline+pick" : isHeadline ? "headline" : "pick",
        fallbackMarkdown: buildFallbackMarkdown(item, edDate),
      });
    }
  }

  // Merge manual extra_urls from data/notebook-picks.json
  const extraUrls = Array.isArray(weekPick.extra_urls) ? weekPick.extra_urls : [];
  for (const entry of extraUrls) {
    const rawUrl = typeof entry === "string" ? entry : entry?.url;
    const safeUrl = normalizeSafeSourceUrl(rawUrl);
    if (!safeUrl) {
      rejectedUrls.push({ id: null, url: rawUrl || null });
      continue;
    }
    if (seenUrls.has(safeUrl)) continue;
    seenUrls.add(safeUrl);
    const rawTitle =
      typeof entry === "object" && entry?.title
        ? String(entry.title).trim()
        : safeUrl;
    sources.push({
      displayName: `[${weekKey}｜外链加餐] ${rawTitle}`.slice(0, 120),
      url: safeUrl,
      itemId: null,
      editionDate: endDate || "",
      reason: "extra_url",
      fallbackMarkdown: null,
    });
  }

  return {
    weekKey,
    notebookTitle: `LexAIDaily ${weekKey} 深度选题素材库`,
    window: { startDate, endDate },
    sources,
    rejectedUrls,
  };
}

/**
 * 与目标 Notebook 已有来源做幂等差集计算，跳过已存在的标准化 URL 或同名兜底源。
 */
export function diffAgainstExistingSources(plannedSources = [], existingSources = []) {
  const existingUrls = new Set();
  const existingNames = new Set();

  for (const src of Array.isArray(existingSources) ? existingSources : []) {
    const url =
      normalizeSafeSourceUrl(src?.url || src?.webContent?.url || src?.source_url);
    if (url) existingUrls.add(url);
    const name = String(src?.displayName || src?.display_name || src?.title || "").trim();
    if (name) existingNames.add(name);
  }

  const toAdd = [];
  const skipped = [];
  for (const plan of Array.isArray(plannedSources) ? plannedSources : []) {
    const safeUrl = normalizeSafeSourceUrl(plan?.url);
    const name = String(plan?.displayName || "").trim();
    if ((safeUrl && existingUrls.has(safeUrl)) || (name && existingNames.has(name))) {
      skipped.push(plan);
    } else {
      toAdd.push(plan);
    }
  }
  return { toAdd, skipped };
}

export function loadNotebookPicks(picksPath = path.join(DEFAULT_REPO_ROOT, "data", "notebook-picks.json")) {
  try {
    return JSON.parse(readFileSync(picksPath, "utf8"));
  } catch {
    return { schema_version: "1.0", weeks: {} };
  }
}
