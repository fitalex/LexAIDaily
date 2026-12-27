import { enrichXStatusUrl, parseXStatusUrl } from "./adapters-fxembed.mjs";
import { normalizePublishedAt } from "./adapters-l1.mjs";
import { stripHtmlToPlainText } from "./extractor.mjs";
import { fetchWithRetry } from "./http.mjs";
import { isDiscoveryOnlyUrl, normalizeCandidateUrl } from "./url-and-domain.mjs";

const NOTION_API_BASE = "https://api.notion.com/v1";
const NOTION_API_VERSION = "2022-06-28";

const ALLOWED_INTAKE_STATUSES = new Set([
  "💡 灵感库",
  "📝 选题库",
  "✍️ 制作中",
  "👀 待审核",
]);

const HIGH_PRIORITY_VALUES = new Set(["🔴 高", "🟡 中"]);
const PRIORITY_OVERRIDE_COLUMNS = new Set(["法务SKills", "行业资讯", "案例拆解"]);

const FORBIDDEN_ORIGIN_DOMAINS = Object.freeze([
  "notion.so",
  "notion.site",
  "notion.com",
  "localhost",
  "127.0.0.1",
  "0.0.0.0",
]);

const URL_EXTRACT_RE = /https?:\/\/[^\s<>()[\]"'）】，。、；]+/gi;

function isForbiddenOriginHost(urlStr) {
  try {
    const parsed = new URL(urlStr);
    if (parsed.protocol !== "https:") return true;
    const host = parsed.hostname.toLowerCase();
    if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(host) || host.includes(":")) return true;
    return FORBIDDEN_ORIGIN_DOMAINS.some((d) => host === d || host.endsWith(`.${d}`));
  } catch {
    return true;
  }
}

function richTextToPlain(richTextArr) {
  if (!Array.isArray(richTextArr)) return "";
  return richTextArr
    .map((item) => String(item?.plain_text ?? item?.text?.content ?? ""))
    .join("")
    .trim();
}

function extractUrlsFromRichText(richTextArr) {
  const urls = [];
  if (!Array.isArray(richTextArr)) return urls;
  for (const seg of richTextArr) {
    if (typeof seg?.href === "string" && seg.href.trim()) {
      urls.push(seg.href.trim());
    }
    if (typeof seg?.text?.link?.url === "string" && seg.text.link.url.trim()) {
      urls.push(seg.text.link.url.trim());
    }
    const text = String(seg?.plain_text ?? seg?.text?.content ?? "");
    const matches = text.match(URL_EXTRACT_RE);
    if (matches) {
      urls.push(...matches);
    }
  }
  return urls;
}

export function extractPageProperties(page) {
  const props = page?.properties && typeof page.properties === "object" ? page.properties : {};
  let title = "";
  let status = "";
  let priority = "";
  let hook = "";
  let contentUrl = "";
  const columns = [];
  const tags = [];

  for (const [key, val] of Object.entries(props)) {
    if (!val || typeof val !== "object") continue;
    if (val.type === "title") {
      title = richTextToPlain(val.title);
    } else if (key === "状态") {
      status = String(val.select?.name ?? val.status?.name ?? "").trim();
    } else if (key === "优先级") {
      priority = String(val.select?.name ?? "").trim();
    } else if (key === "核心钩子/卖点") {
      hook = richTextToPlain(val.rich_text);
    } else if (key === "内容链接") {
      contentUrl = String(val.url ?? richTextToPlain(val.rich_text) ?? "").trim();
    } else if (key === "内容栏目" && Array.isArray(val.multi_select)) {
      for (const opt of val.multi_select) {
        if (opt?.name) columns.push(String(opt.name).trim());
      }
    } else if (key === "关键词/标签" && Array.isArray(val.multi_select)) {
      for (const opt of val.multi_select) {
        if (opt?.name) tags.push(String(opt.name).trim());
      }
    }
  }

  return {
    title,
    status,
    priority,
    hook,
    contentUrl,
    columns,
    tags,
    createdTime: String(page?.created_time ?? ""),
  };
}

/**
 * Extracts structured sections and external primary URLs from Notion block children.
 * Ignores prompt helper sections (`【下一步`) so LLM prompt templates never leak into summaries.
 */
export function parseNotionBlocks(blocks = []) {
  const sections = {
    summary: [],
    viewpoints: [],
    origin: [],
    angle: [],
    other: [],
  };
  const originUrls = [];
  const fallbackUrls = [];
  let currentSection = "other";
  let ignoreSection = false;

  for (const block of Array.isArray(blocks) ? blocks : []) {
    const type = block?.type;
    if (!type) continue;
    const payload = block[type];
    const richText = Array.isArray(payload?.rich_text) ? payload.rich_text : [];
    const text = richTextToPlain(richText);
    const urls = extractUrlsFromRichText(richText);

    if (type === "heading_1" || type === "heading_2" || type === "heading_3") {
      if (text.includes("下一步") || text.toLowerCase().includes("prompt")) {
        ignoreSection = true;
        currentSection = "ignored";
      } else if (text.includes("热点摘要") || text.includes("摘要")) {
        ignoreSection = false;
        currentSection = "summary";
      } else if (text.includes("核心观点") || text.includes("争论")) {
        ignoreSection = false;
        currentSection = "viewpoints";
      } else if (text.includes("原始出处") || text.includes("出处") || text.includes("来源")) {
        ignoreSection = false;
        currentSection = "origin";
      } else if (text.includes("切入角度") || text.includes("法务视角")) {
        ignoreSection = false;
        currentSection = "angle";
      } else {
        ignoreSection = false;
        currentSection = "other";
      }
      continue;
    }

    if (ignoreSection) continue;

    if (currentSection === "origin") {
      originUrls.push(...urls);
      if (text) sections.origin.push(text);
    } else {
      fallbackUrls.push(...urls);
      if (text && sections[currentSection]) {
        sections[currentSection].push(text);
      }
    }
  }

  return { sections, originUrls, fallbackUrls };
}

/**
 * Enforces ADR-0002 & provenance redline: selects first valid external HTTPS URL,
 * strictly rejecting Notion private links, localhost, IPs, and discovery-only aggregators.
 */
export function selectExternalOriginUrl(candidates = []) {
  for (const raw of candidates) {
    if (typeof raw !== "string" || !raw.trim()) continue;
    const cleaned = raw.trim().replace(/[),.;:!?]+$/, "");
    if (!/^https:\/\//i.test(cleaned)) continue;
    const normalized = normalizeCandidateUrl(cleaned);
    if (!normalized) continue;
    if (isForbiddenOriginHost(normalized) || isDiscoveryOnlyUrl(normalized)) continue;
    return normalized;
  }
  return null;
}

export function mapNotionCategory({ title = "", hook = "", columns = [], tags = [], rawText = "" }) {
  const haystack = `${title}\n${hook}\n${columns.join(" ")}\n${tags.join(" ")}\n${rawText.slice(0, 400)}`.toLowerCase();
  if (/监管|合规|立法|法案|处罚|数据泄露|隐私|安全预防|ai act|copyright|版权|侵权|法务视角/.test(haystack)) {
    return "监管与合规";
  }
  if (/判例|诉讼|法院|判决|论文|benchmark|研究|实证|arxiv|academic/.test(haystack)) {
    return "判例与学术";
  }
  if (/融资|并购|估值|协议|套利|市场|商业|收入|ceo|营收|资本/.test(haystack)) {
    return "行业与资本";
  }
  if (/模型|gpt|claude|gemini|grok\s*\d|deepseek|开源权重|推理|架构|harness/.test(haystack)) {
    return "模型与技术";
  }
  return "实务与工具";
}

function cleanGrokTitle(rawTitle) {
  return stripHtmlToPlainText(String(rawTitle ?? ""))
    .replace(/^🤖\s*/u, "")
    .trim();
}

function isWithinMaxAge(createdTime, nowIso, maxAgeDays) {
  if (!Number.isFinite(maxAgeDays) || maxAgeDays < 0) return true;
  const createdMs = Date.parse(createdTime);
  const nowMs = Date.parse(nowIso);
  if (Number.isNaN(createdMs) || Number.isNaN(nowMs)) return true;
  const ageDays = (nowMs - createdMs) / 86_400_000;
  return ageDays <= maxAgeDays + 0.5;
}

function extractOriginAuthor(originLines = [], originUrl = "") {
  const joined = originLines.join(" ");
  const handleMatch = joined.match(/@([a-zA-Z0-9_]{2,32})/);
  if (handleMatch) {
    return `X/@${handleMatch[1]} (Notion Grok 雷达)`;
  }
  try {
    const host = new URL(originUrl).hostname.replace(/^www\./, "");
    return `${host} (Notion Grok 雷达)`;
  } catch {
    return "Notion Grok 雷达";
  }
}

export async function fetchNotionGrokSource(source, ctx = {}) {
  const env = ctx.env ?? process.env;
  const apiKey = String(env?.NOTION_API_KEY ?? "").trim();
  const databaseId = String(env?.NOTION_DATABASE_ID ?? "").trim();

  if (!apiKey || !databaseId) {
    return {
      items: [],
      status: "skipped",
      error_message:
        "Skipped: NOTION_API_KEY or NOTION_DATABASE_ID not configured in environment.",
    };
  }

  const maxAgeDays = ctx.maxAgeDays ?? 7;
  const maxItems = Math.max(
    1,
    Math.min(
      12,
      Number.parseInt(String(env?.NOTION_GROK_MAX_ITEMS ?? ""), 10) || ctx.maxItemsPerSource || 8,
    ),
  );
  const nowIso = ctx.nowIso || new Date().toISOString();
  const headers = {
    Authorization: ["Bearer", apiKey].join(" "),
    "Notion-Version": NOTION_API_VERSION,
    "Content-Type": "application/json",
  };

  let queryRes;
  try {
    queryRes = await fetchWithRetry(`${NOTION_API_BASE}/databases/${encodeURIComponent(databaseId)}/query`, {
      fetchImpl: ctx.fetchImpl,
      method: "POST",
      timeoutMs: ctx.timeoutMs ?? 15000,
      retries: 1,
      backoffBaseMs: ctx.backoffBaseMs ?? 300,
      headers,
      body: JSON.stringify({
        page_size: 30,
        sorts: [{ timestamp: "created_time", direction: "descending" }],
      }),
    });
  } catch (err) {
    return {
      items: [],
      status: "degraded",
      error_message: `Notion API unreachable: ${String(err?.message ?? err).slice(0, 200)}`,
    };
  }

  if (!queryRes.ok) {
    return {
      items: [],
      status: "degraded",
      http_status: queryRes.status,
      error_message: `Notion database query failed (HTTP ${queryRes.status})`,
    };
  }

  let queryData;
  try {
    queryData = JSON.parse(new TextDecoder("utf-8").decode(queryRes.buffer));
  } catch {
    return {
      items: [],
      status: "degraded",
      http_status: queryRes.status,
      error_message: "Notion database query returned invalid JSON",
    };
  }

  const pages = Array.isArray(queryData?.results) ? queryData.results : [];
  const items = [];
  let skippedNoOriginUrl = 0;

  for (const page of pages) {
    if (items.length >= maxItems) break;
    const props = extractPageProperties(page);
    if (!props.title || !props.title.startsWith("🤖")) continue;
    if (!isWithinMaxAge(props.createdTime, nowIso, maxAgeDays)) continue;
    if (props.status && !ALLOWED_INTAKE_STATUSES.has(props.status)) continue;

    const hasPriority = !props.priority || HIGH_PRIORITY_VALUES.has(props.priority);
    const hasOverrideColumn = props.columns.some((c) => PRIORITY_OVERRIDE_COLUMNS.has(c));
    if (!hasPriority && !hasOverrideColumn) continue;

    let blocks = [];
    try {
      const blocksRes = await fetchWithRetry(
        `${NOTION_API_BASE}/blocks/${encodeURIComponent(page.id)}/children?page_size=50`,
        {
          fetchImpl: ctx.fetchImpl,
          method: "GET",
          timeoutMs: ctx.timeoutMs ?? 15000,
          retries: 1,
          backoffBaseMs: ctx.backoffBaseMs ?? 300,
          headers,
        },
      );
      if (blocksRes.ok) {
        const blocksJson = JSON.parse(new TextDecoder("utf-8").decode(blocksRes.buffer));
        blocks = Array.isArray(blocksJson?.results) ? blocksJson.results : [];
      }
    } catch {
      // Fall back to property-only URL extraction below
    }

    const parsedBlocks = parseNotionBlocks(blocks);
    const originUrl = selectExternalOriginUrl([
      ...parsedBlocks.originUrls,
      props.contentUrl,
      ...parsedBlocks.fallbackUrls,
    ]);

    if (!originUrl) {
      skippedNoOriginUrl += 1;
      continue;
    }

    const cleanTitle = cleanGrokTitle(props.title);
    const rawTextParts = [
      props.hook,
      ...parsedBlocks.sections.summary,
      ...parsedBlocks.sections.viewpoints,
      ...parsedBlocks.sections.angle,
    ]
      .map((s) => stripHtmlToPlainText(s))
      .filter(Boolean);
    let rawText = rawTextParts.join("\n").slice(0, 1800) || cleanTitle;

    // ADR-0010 Role B: Enrich x.com/twitter.com status URLs with full unrolled thread text
    if (ctx.enableFxEmbedEnrich !== false && parseXStatusUrl(originUrl)) {
      const enriched = await enrichXStatusUrl(originUrl, ctx);
      if (enriched?.text) {
        rawText = `${rawText}\n\n[X/@${enriched.authorHandle} Thread]:\n${enriched.text}`.slice(0, 4000);
      }
    }

    const pub = normalizePublishedAt(props.createdTime, nowIso);
    const category = mapNotionCategory({
      title: cleanTitle,
      hook: props.hook,
      columns: props.columns,
      tags: props.tags,
      rawText,
    });

    items.push({
      guid: `notion-grok:${page.id}`,
      source_id: source.source_id,
      discovered_via: source.source_id,
      origin_source_name: extractOriginAuthor(parsedBlocks.sections.origin, originUrl),
      region: source.region || "global",
      layer: "L1_PUBLIC",
      source_url: originUrl,
      title: cleanTitle,
      published_at: pub.value,
      published_date_inferred: pub.inferred,
      category_override: category,
      raw_text: rawText,
    });
  }

  return {
    items,
    status: "ok",
    http_status: queryRes.status,
    ...(skippedNoOriginUrl > 0
      ? {
          error_message: `${skippedNoOriginUrl} Notion Grok item(s) skipped due to missing external https:// origin URL`,
        }
      : {}),
  };
}
