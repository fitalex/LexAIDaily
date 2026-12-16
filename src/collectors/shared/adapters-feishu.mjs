import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { normalizePublishedAt } from "./adapters-l1.mjs";
import { stripHtmlToPlainText } from "./extractor.mjs";
import { fetchWithRetry } from "./http.mjs";
import { isDiscoveryOnlyUrl, normalizeCandidateUrl } from "./url-and-domain.mjs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DEFAULT_INTAKE_PATH = path.resolve(
  __dirname,
  "../../../data/sources/feishu-doubao-intake.json",
);
const FEISHU_API_BASE = "https://open.feishu.cn/open-apis";

const FORBIDDEN_ORIGIN_DOMAINS = Object.freeze([
  "feishu.cn",
  "larksuite.com",
  "larkoffice.com",
  "doubao.com",
  "notion.so",
  "notion.site",
  "notion.com",
  "localhost",
  "127.0.0.1",
  "0.0.0.0",
]);

const SKIPPED_STATUS_VALUES = new Set([
  "忽略",
  "已忽略",
  "跳过",
  "已跳过",
  "已归档",
  "已废弃",
  "已发布",
  "无效",
  "skip",
  "ignored",
  "archived",
  "rejected",
  "published",
]);

const OFFICIAL_CATEGORIES = new Set([
  "监管与合规",
  "模型与技术",
  "实务与工具",
  "判例与学术",
  "行业与资本",
]);

const TITLE_KEYS = ["标题", "资讯标题", "文章标题", "事件标题", "案例名称", "名称", "title", "Title"];
const URL_KEYS = [
  "原始链接",
  "原文链接",
  "原始来源链接",
  "原始出处",
  "信源链接",
  "来源链接",
  "原文URL",
  "链接",
  "source_url",
  "url",
  "URL",
];
const SUMMARY_KEYS = [
  "摘要",
  "核心摘要",
  "内容摘要",
  "争议要点",
  "要点",
  "核心要点",
  "详情",
  "正文摘要",
  "summary",
  "content",
];
const IMPACT_KEYS = [
  "实务影响",
  "法律实务影响",
  "普法提醒",
  "规则依据",
  "切入角度",
  "点评",
  "备注",
  "impact",
  "note",
];
const ORIGIN_NAME_KEYS = [
  "来源",
  "来源备注",
  "信源",
  "信息来源",
  "原始来源",
  "媒体",
  "发布机构",
  "source",
  "origin",
];
const DATE_KEYS = [
  "发布日期",
  "发布时间",
  "资讯日期",
  "日期",
  "采集日期",
  "采集时间",
  "创建时间",
  "published_at",
  "date",
];
const CATEGORY_KEYS = ["分类", "栏目", "类别", "标签", "category", "tags"];
const STATUS_KEYS = ["状态", "审核状态", "处理状态", "status"];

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

export function selectFeishuExternalOriginUrl(candidates) {
  for (const raw of candidates) {
    if (!raw || typeof raw !== "string") continue;
    const cleaned = raw.trim().replace(/[.,;:!?。，；：！？）》】]+$/g, "");
    if (!cleaned) continue;
    if (isForbiddenOriginHost(cleaned)) continue;
    const normalized = normalizeCandidateUrl(cleaned);
    if (!normalized) continue;
    if (isForbiddenOriginHost(normalized)) continue;
    if (isDiscoveryOnlyUrl(normalized)) continue;
    return normalized;
  }
  return null;
}

/**
 * Convert any Feishu Bitable cell value (string, rich-text segment array,
 * hyperlink object `{ text, link }`, multi-select array, number, etc.) into
 * plain text.
 */
export function feishuFieldToPlainText(value) {
  if (value == null) return "";
  if (typeof value === "string") return value.trim();
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (Array.isArray(value)) {
    return value
      .map((item) => feishuFieldToPlainText(item))
      .filter(Boolean)
      .join(" ")
      .trim();
  }
  if (typeof value === "object") {
    if (typeof value.text === "string" && value.text.trim()) {
      return value.text.trim();
    }
    if (typeof value.name === "string" && value.name.trim()) {
      return value.name.trim();
    }
    if (typeof value.link === "string" && value.link.trim()) {
      return value.link.trim();
    }
    if (Array.isArray(value.value)) {
      return feishuFieldToPlainText(value.value);
    }
  }
  return "";
}

/**
 * Extract all candidate URLs from a Feishu Bitable cell value.
 * Prefers explicit `link` properties on hyperlink / rich-text objects, then
 * falls back to regex URL matches in plain text.
 */
export function extractUrlsFromFeishuValue(value) {
  const urls = [];
  if (value == null) return urls;
  if (typeof value === "string") {
    const matches = value.match(URL_EXTRACT_RE);
    if (matches) urls.push(...matches);
    return urls;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      urls.push(...extractUrlsFromFeishuValue(item));
    }
    return urls;
  }
  if (typeof value === "object") {
    if (typeof value.link === "string" && value.link.trim()) {
      urls.push(value.link.trim());
    }
    if (typeof value.url === "string" && value.url.trim()) {
      urls.push(value.url.trim());
    }
    if (typeof value.text === "string") {
      const matches = value.text.match(URL_EXTRACT_RE);
      if (matches) urls.push(...matches);
    }
    if (Array.isArray(value.value)) {
      urls.push(...extractUrlsFromFeishuValue(value.value));
    }
  }
  return urls;
}

function pickFieldValue(fields, candidateKeys) {
  if (!fields || typeof fields !== "object") return undefined;
  for (const key of candidateKeys) {
    if (Object.prototype.hasOwnProperty.call(fields, key) && fields[key] != null) {
      const val = fields[key];
      if (typeof val === "string" && !val.trim()) continue;
      if (Array.isArray(val) && val.length === 0) continue;
      return val;
    }
  }
  return undefined;
}

function parseFeishuDateValue(rawDate, fallbackMs) {
  if (typeof rawDate === "number" && Number.isFinite(rawDate) && rawDate > 0) {
    const ms = rawDate < 1e12 ? rawDate * 1000 : rawDate;
    const d = new Date(ms);
    if (!Number.isNaN(d.getTime())) return d.toISOString();
  }
  if (typeof rawDate === "string" && rawDate.trim()) {
    const trimmed = rawDate.trim();
    if (/^\d{10,13}$/.test(trimmed)) {
      const num = Number(trimmed);
      const ms = trimmed.length === 10 ? num * 1000 : num;
      const d = new Date(ms);
      if (!Number.isNaN(d.getTime())) return d.toISOString();
    }
    const normalized = trimmed.replace(/\//g, "-");
    const d = new Date(normalized);
    if (!Number.isNaN(d.getTime())) return d.toISOString();
  }
  if (Array.isArray(rawDate) || (rawDate && typeof rawDate === "object")) {
    const plain = feishuFieldToPlainText(rawDate);
    if (plain) return parseFeishuDateValue(plain, null);
  }
  if (typeof fallbackMs === "number" && Number.isFinite(fallbackMs) && fallbackMs > 0) {
    const ms = fallbackMs < 1e12 ? fallbackMs * 1000 : fallbackMs;
    const d = new Date(ms);
    if (!Number.isNaN(d.getTime())) return d.toISOString();
  }
  return null;
}

export function extractFeishuRecordFields(record) {
  const fields = record?.fields && typeof record.fields === "object" ? record.fields : {};

  const title = feishuFieldToPlainText(pickFieldValue(fields, TITLE_KEYS));
  const summary = feishuFieldToPlainText(pickFieldValue(fields, SUMMARY_KEYS));
  const impact = feishuFieldToPlainText(pickFieldValue(fields, IMPACT_KEYS));
  const originName = feishuFieldToPlainText(pickFieldValue(fields, ORIGIN_NAME_KEYS));
  const status = feishuFieldToPlainText(pickFieldValue(fields, STATUS_KEYS));

  const categoryRaw = pickFieldValue(fields, CATEGORY_KEYS);
  const categories = Array.isArray(categoryRaw)
    ? categoryRaw.map((c) => feishuFieldToPlainText(c)).filter(Boolean)
    : feishuFieldToPlainText(categoryRaw)
        .split(/[,，、/|]/)
        .map((s) => s.trim())
        .filter(Boolean);

  const primaryUrls = extractUrlsFromFeishuValue(pickFieldValue(fields, URL_KEYS));
  const fallbackUrls = [
    ...extractUrlsFromFeishuValue(pickFieldValue(fields, SUMMARY_KEYS)),
    ...extractUrlsFromFeishuValue(pickFieldValue(fields, IMPACT_KEYS)),
  ];

  const publishedIso = parseFeishuDateValue(
    pickFieldValue(fields, DATE_KEYS),
    record?.created_time ?? record?.last_modified_time ?? null,
  );

  return {
    recordId: String(record?.record_id ?? ""),
    title,
    summary,
    impact,
    originName,
    status,
    categories,
    primaryUrls,
    fallbackUrls,
    publishedIso,
  };
}

export function mapFeishuCategory({ title = "", categories = [], rawText = "" }) {
  for (const cat of categories) {
    if (OFFICIAL_CATEGORIES.has(cat)) {
      return cat;
    }
  }
  const haystack = `${title} ${categories.join(" ")} ${rawText}`.toLowerCase();

  if (
    /(合规|监管|立法|条例|办法|法案|隐私|泄露|侵权|版权|网信办|工信部|司法部|最高法|处罚|备案|数据安全|gdpr|ai act)/i.test(
      haystack,
    )
  ) {
    return "监管与合规";
  }
  if (/(判例|判决|裁定|诉讼|起诉|法院|学术|论文|实证|arxiv|stanford|裁判)/i.test(haystack)) {
    return "判例与学术";
  }
  if (/(融资|估值|并购|收购|ipo|营收|商业化|投资|财报|市场规模)/i.test(haystack)) {
    return "行业与资本";
  }
  if (
    /(律所|法务|律师|合同|尽调|检索|skill|工作流|workflow|mcp|插件|自动化|提效|工具|法宝|通义法睿|harvey|legora|cocounsel|办公|飞书)/i.test(
      haystack,
    )
  ) {
    return "实务与工具";
  }
  if (/(模型|llm|agent|推理|开源|架构|微调|多模态|token|上下文|豆包|deepseek|claude|gpt|gemini)/i.test(haystack)) {
    return "模型与技术";
  }
  return "实务与工具";
}

function isWithinMaxAge(isoString, nowIso, maxAgeDays) {
  if (!isoString) return true;
  const createdMs = Date.parse(isoString);
  const nowMs = Date.parse(nowIso);
  if (Number.isNaN(createdMs) || Number.isNaN(nowMs)) return true;
  const ageMs = nowMs - createdMs;
  if (ageMs < -86_400_000) return false;
  return ageMs <= maxAgeDays * 86_400_000;
}

function resolveOriginSourceName(originName, originUrl) {
  if (originName) return originName.slice(0, 80);
  try {
    return new URL(originUrl).hostname.replace(/^www\./, "");
  } catch {
    return "豆包小豆飞书雷达";
  }
}

export async function fetchFeishuTenantAccessToken(appId, appSecret, ctx = {}) {
  const res = await fetchWithRetry(`${FEISHU_API_BASE}/auth/v3/tenant_access_token/internal`, {
    fetchImpl: ctx.fetchImpl,
    method: "POST",
    timeoutMs: ctx.timeoutMs ?? 15000,
    retries: ctx.retries ?? 1,
    backoffBaseMs: ctx.backoffBaseMs ?? 300,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
    },
    body: JSON.stringify({
      app_id: appId,
      app_secret: appSecret,
    }),
  });

  if (!res.ok) {
    return {
      ok: false,
      httpStatus: res.status,
      error: `Feishu auth failed (HTTP ${res.status})`,
    };
  }

  let data;
  try {
    data = JSON.parse(new TextDecoder("utf-8").decode(res.buffer));
  } catch {
    return {
      ok: false,
      httpStatus: res.status,
      error: "Feishu auth returned invalid JSON",
    };
  }

  if (data?.code !== 0 || !data?.tenant_access_token) {
    return {
      ok: false,
      httpStatus: res.status,
      error: `Feishu auth API error (code=${data?.code ?? "unknown"}: ${String(data?.msg ?? "").slice(0, 120)})`,
    };
  }

  return {
    ok: true,
    token: String(data.tenant_access_token),
    httpStatus: res.status,
  };
}

export function loadFeishuIntakeItems(source, ctx = {}) {
  const intakePath =
    ctx.feishuIntakePath !== undefined ? ctx.feishuIntakePath : DEFAULT_INTAKE_PATH;
  if (!intakePath || !existsSync(intakePath)) {
    return [];
  }

  let parsed;
  try {
    parsed = JSON.parse(readFileSync(intakePath, "utf8"));
  } catch {
    return [];
  }

  const stored = Array.isArray(parsed?.items) ? parsed.items : [];
  const nowIso = ctx.nowIso || new Date().toISOString();
  const maxAgeDays = ctx.maxAgeDays ?? 7;
  const maxItems = ctx.maxItemsPerSource ?? 15;
  const items = [];

  for (const entry of stored) {
    if (items.length >= maxItems) break;
    if (!entry || typeof entry !== "object") continue;
    const originUrl = selectFeishuExternalOriginUrl([entry.source_url]);
    if (!originUrl) continue;
    const title = stripHtmlToPlainText(String(entry.title ?? "")).replace(/\s+/g, " ").trim();
    if (!title) continue;
    const tsRef = entry.published_at || entry.received_at || null;
    if (!isWithinMaxAge(tsRef, nowIso, maxAgeDays)) continue;

    const rawTextParts = [entry.summary, entry.impact]
      .map((s) => stripHtmlToPlainText(String(s ?? "")))
      .filter(Boolean);
    const rawText = rawTextParts.join("\n").slice(0, 1800) || title;
    const pub = normalizePublishedAt(tsRef, nowIso);
    const category = mapFeishuCategory({
      title,
      categories: entry.category ? [String(entry.category)] : [],
      rawText,
    });

    items.push({
      guid: String(entry.id || `feishu-auto:${originUrl}`),
      source_id: source.source_id,
      discovered_via: source.source_id,
      origin_source_name: resolveOriginSourceName(String(entry.origin_name ?? ""), originUrl),
      region: source.region || "cn",
      layer: "L1_PUBLIC",
      source_url: originUrl,
      title,
      published_at: pub.value,
      published_date_inferred:
        typeof entry.published_date_inferred === "boolean"
          ? entry.published_date_inferred
          : pub.inferred,
      category_override: category,
      raw_text: rawText,
    });
  }

  return items;
}

export async function fetchFeishuDoubaoSource(source, ctx = {}) {
  const env = ctx.env || process.env;
  const appId = String(env?.FEISHU_APP_ID ?? "").trim();
  const appSecret = String(env?.FEISHU_APP_SECRET ?? "").trim();
  const appToken = String(env?.FEISHU_BITABLE_APP_TOKEN ?? "").trim();
  const tableId = String(env?.FEISHU_BITABLE_TABLE_ID ?? "").trim();
  const viewId = String(env?.FEISHU_BITABLE_VIEW_ID ?? "").trim();

  const intakeItems = loadFeishuIntakeItems(source, ctx);
  const hasOpenApiCreds = Boolean(appId && appSecret && appToken && tableId);

  if (!hasOpenApiCreds) {
    if (intakeItems.length > 0) {
      return {
        items: intakeItems,
        status: "ok",
      };
    }
    return {
      items: [],
      status: "skipped",
      error_message:
        "No Feishu Automation intake items and FEISHU_APP_ID / FEISHU_APP_SECRET / FEISHU_BITABLE_APP_TOKEN / FEISHU_BITABLE_TABLE_ID not configured",
    };
  }

  if (ctx.offline) {
    if (intakeItems.length > 0) {
      return {
        items: intakeItems,
        status: "ok",
      };
    }
    return {
      items: [],
      status: "skipped",
      error_message: "Offline mode skips live Feishu Bitable API",
    };
  }

  let auth;
  try {
    auth = await fetchFeishuTenantAccessToken(appId, appSecret, ctx);
  } catch (err) {
    if (intakeItems.length > 0) {
      return {
        items: intakeItems,
        status: "ok",
        error_message: `Using ${intakeItems.length} Automation intake item(s); Feishu Open API unreachable`,
      };
    }
    return {
      items: [],
      status: "degraded",
      error_message: `Feishu auth unreachable: ${String(err?.message ?? err).slice(0, 200)}`,
    };
  }

  if (!auth.ok) {
    if (intakeItems.length > 0) {
      return {
        items: intakeItems,
        status: "ok",
        http_status: auth.httpStatus,
        error_message: `Using ${intakeItems.length} Automation intake item(s); ${auth.error}`,
      };
    }
    return {
      items: [],
      status: "degraded",
      http_status: auth.httpStatus,
      error_message: auth.error,
    };
  }

  const nowIso = ctx.nowIso || new Date().toISOString();
  const maxAgeDays = ctx.maxAgeDays ?? 7;
  const maxItems = ctx.maxItemsPerSource ?? 15;
  const maxPages = 2;

  const allRecords = [];
  let pageToken = "";
  let lastHttpStatus = auth.httpStatus;

  for (let page = 0; page < maxPages; page += 1) {
    const bodyObj = {
      page_size: 50,
      ...(viewId ? { view_id: viewId } : {}),
      ...(pageToken ? { page_token: pageToken } : {}),
    };

    let searchRes;
    try {
      searchRes = await fetchWithRetry(
        `${FEISHU_API_BASE}/bitable/v1/apps/${encodeURIComponent(appToken)}/tables/${encodeURIComponent(tableId)}/records/search`,
        {
          fetchImpl: ctx.fetchImpl,
          method: "POST",
          timeoutMs: ctx.timeoutMs ?? 15000,
          retries: ctx.retries ?? 1,
          backoffBaseMs: ctx.backoffBaseMs ?? 300,
          headers: {
            Authorization: `Bearer ${auth.token}`,
            "Content-Type": "application/json; charset=utf-8",
          },
          body: JSON.stringify(bodyObj),
        },
      );
    } catch (err) {
      return {
        items: [],
        status: "degraded",
        error_message: `Feishu Bitable API unreachable: ${String(err?.message ?? err).slice(0, 200)}`,
      };
    }

    lastHttpStatus = searchRes.status;
    if (!searchRes.ok) {
      return {
        items: [],
        status: "degraded",
        http_status: searchRes.status,
        error_message: `Feishu Bitable records search failed (HTTP ${searchRes.status})`,
      };
    }

    let searchData;
    try {
      searchData = JSON.parse(new TextDecoder("utf-8").decode(searchRes.buffer));
    } catch {
      return {
        items: [],
        status: "degraded",
        http_status: searchRes.status,
        error_message: "Feishu Bitable records search returned invalid JSON",
      };
    }

    if (searchData?.code !== 0) {
      return {
        items: [],
        status: "degraded",
        http_status: searchRes.status,
        error_message: `Feishu Bitable API error (code=${searchData?.code ?? "unknown"}: ${String(searchData?.msg ?? "").slice(0, 120)})`,
      };
    }

    const pageItems = Array.isArray(searchData?.data?.items) ? searchData.data.items : [];
    allRecords.push(...pageItems);

    if (!searchData?.data?.has_more || !searchData?.data?.page_token) {
      break;
    }
    pageToken = String(searchData.data.page_token);
  }

  const parsedRecords = allRecords.map((rec) => extractFeishuRecordFields(rec));

  // Sort newest first in memory so we do not depend on a hard-coded Bitable sort column name
  parsedRecords.sort((a, b) => {
    const ta = a.publishedIso ? Date.parse(a.publishedIso) : 0;
    const tb = b.publishedIso ? Date.parse(b.publishedIso) : 0;
    return tb - ta;
  });

  const items = [];
  let skippedNoOriginUrl = 0;

  for (const rec of parsedRecords) {
    if (items.length >= maxItems) break;
    if (!rec.title) continue;
    if (rec.status && SKIPPED_STATUS_VALUES.has(rec.status.toLowerCase())) continue;
    if (!isWithinMaxAge(rec.publishedIso, nowIso, maxAgeDays)) continue;

    const originUrl = selectFeishuExternalOriginUrl([
      ...rec.primaryUrls,
      ...rec.fallbackUrls,
    ]);

    if (!originUrl) {
      skippedNoOriginUrl += 1;
      continue;
    }

    const cleanTitle = stripHtmlToPlainText(rec.title).replace(/\s+/g, " ").trim();
    const rawTextParts = [rec.summary, rec.impact]
      .map((s) => stripHtmlToPlainText(s))
      .filter(Boolean);
    const rawText = rawTextParts.join("\n").slice(0, 1800) || cleanTitle;

    const pub = normalizePublishedAt(rec.publishedIso, nowIso);
    const category = mapFeishuCategory({
      title: cleanTitle,
      categories: rec.categories,
      rawText,
    });

    items.push({
      guid: `feishu-doubao:${rec.recordId || originUrl}`,
      source_id: source.source_id,
      discovered_via: source.source_id,
      origin_source_name: resolveOriginSourceName(rec.originName, originUrl),
      region: source.region || "cn",
      layer: "L1_PUBLIC",
      source_url: originUrl,
      title: cleanTitle,
      published_at: pub.value,
      published_date_inferred: pub.inferred,
      category_override: category,
      raw_text: rawText,
    });
  }

  const mergedByUrl = new Map();
  for (const item of [...intakeItems, ...items]) {
    if (!mergedByUrl.has(item.source_url)) {
      mergedByUrl.set(item.source_url, item);
    }
  }
  const mergedItems = Array.from(mergedByUrl.values()).slice(0, maxItems);

  return {
    items: mergedItems,
    status: "ok",
    http_status: lastHttpStatus,
    ...(skippedNoOriginUrl > 0
      ? {
          error_message: `${skippedNoOriginUrl} Feishu Doubao item(s) skipped due to missing external https:// origin URL`,
        }
      : {}),
  };
}
