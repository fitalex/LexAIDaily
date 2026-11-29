#!/usr/bin/env node
/**
 * LexAIDaily Skill 零依赖只读查询脚本（LD-G3-04｜Issue #73）
 *
 * 仅消费静态只读终审端点：
 *   - /api/v1/approved-index.json
 *   - /api/v1/editions/YYYY-MM-DD.json
 *
 * 硬红线（fail-closed）：
 *   1. 拒绝 approved_only !== true 的载荷；
 *   2. 拒绝任何 review_status !== "approved"（含 pending_review / rejected）或缺少合法 id / 五大分类 / detail_analysis 的条目；
 *   3. 拒绝任何含 7 个禁用全文字段（归一化匹配）的载荷；
 *   4. 拒绝非 https://、私网/回环/元数据/裸 IP/末尾点/discovery_only（aihot.news）的 --base-url、source_url 与 web_item_url；
 *   5. 远程 fetch 强制 redirect: "error"、校验 Content-Type 与响应体上限（5MB），禁止跨 host 重定向 SSRF；
 *   6. 本地模式使用 realpath 校验符号链接逃逸，仅允许读取普通文件；
 *   7. Markdown 输出对不可信文本做安全转义，完整透传 source_url、web_item_url、AI 初稿与 unverified 标识。
 *
 * 零外部 npm 依赖，仅使用 Node.js >=22 内置模块与原生 fetch。
 */
import { existsSync, lstatSync, readFileSync, realpathSync } from "node:fs";
import { isIP } from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);

export const OFFICIAL_CATEGORIES = Object.freeze([
  "监管与合规",
  "模型与技术",
  "实务与工具",
  "判例与学术",
  "行业与资本",
]);

export const FORBIDDEN_FULLTEXT_KEYS = Object.freeze([
  "raw_text",
  "full_text",
  "html_content",
  "body_html",
  "raw_html",
  "full_content",
  "article_body",
]);

const NORMALIZED_FORBIDDEN_KEYS = new Set(
  FORBIDDEN_FULLTEXT_KEYS.map((k) => k.toLowerCase().replace(/[_-]/g, "")),
);

const DISCOVERY_ONLY_DOMAINS = Object.freeze(["aihot.news"]);

const DISALLOWED_PUBLIC_HOSTS = new Set([
  "localhost",
  "metadata",
  "metadata.google.internal",
  "example.com",
  "example.org",
  "example.net",
]);

const DISALLOWED_PUBLIC_SUFFIXES = Object.freeze([
  ".localhost",
  ".local",
  ".internal",
  ".corp",
  ".lan",
  ".home.arpa",
  ".test",
  ".invalid",
  ".example",
  ".example.com",
  ".example.org",
  ".example.net",
  ".nip.io",
  ".sslip.io",
  ".xip.io",
]);

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const EDITION_ENDPOINT_RE = /^\/api\/v1\/editions\/(\d{4}-\d{2}-\d{2})\.json$/;
const MAX_RESPONSE_BYTES = 5 * 1024 * 1024; // 5 MiB

const FACT_TIER_LABEL = Object.freeze({
  official_data: "官方数据",
  confirmed_fact: "已证实事实",
  market_opinion: "市场观点",
});

export function scanForbiddenFulltextKeys(value, currentPath = "$", hits = []) {
  if (Array.isArray(value)) {
    value.forEach((item, idx) => {
      scanForbiddenFulltextKeys(item, `${currentPath}[${idx}]`, hits);
    });
    return hits;
  }
  if (value !== null && typeof value === "object") {
    for (const [key, val] of Object.entries(value)) {
      const nextPath = `${currentPath}.${key}`;
      const normalized = key.toLowerCase().replace(/[_-]/g, "");
      if (NORMALIZED_FORBIDDEN_KEYS.has(normalized)) {
        hits.push({ path: nextPath, key });
      }
      scanForbiddenFulltextKeys(val, nextPath, hits);
    }
  }
  return hits;
}

export function isDiscoveryOnlyHost(hostname) {
  const lower = String(hostname ?? "").toLowerCase().replace(/\.+$/, "");
  if (!lower) return false;
  return DISCOVERY_ONLY_DOMAINS.some(
    (domain) => lower === domain || lower.endsWith(`.${domain}`),
  );
}

function validatePublicHostname(rawHost, label) {
  const lower = String(rawHost ?? "").toLowerCase();
  if (!lower) {
    return { valid: false, error: `${label} 缺少合法主机名` };
  }
  if (lower.endsWith(".")) {
    return { valid: false, error: `${label} 禁止使用带末尾点的主机名（${lower}）` };
  }
  const bareHost =
    lower.startsWith("[") && lower.endsWith("]") ? lower.slice(1, -1) : lower;
  if (!bareHost) {
    return { valid: false, error: `${label} 缺少合法主机名` };
  }
  if (isIP(bareHost) !== 0) {
    return { valid: false, error: `${label} 禁止使用裸 IP 地址（${bareHost}）` };
  }
  if (!bareHost.includes(".")) {
    return { valid: false, error: `${label} 禁止使用单标签内网主机名（${bareHost}）` };
  }
  if (
    DISALLOWED_PUBLIC_HOSTS.has(bareHost) ||
    DISALLOWED_PUBLIC_SUFFIXES.some((suffix) => bareHost.endsWith(suffix))
  ) {
    return { valid: false, error: `${label} 禁止使用本地/内网/占位或元数据主机名（${bareHost}）` };
  }
  if (isDiscoveryOnlyHost(bareHost)) {
    return { valid: false, error: `${label} 禁止指向 discovery_only 聚合域名（${bareHost}）` };
  }
  return { valid: true, host: bareHost };
}

export function validatePrimarySourceUrl(urlStr) {
  if (typeof urlStr !== "string" || !urlStr.trim()) {
    return { valid: false, error: "source_url 不能为空" };
  }
  let parsed;
  try {
    parsed = new URL(urlStr.trim());
  } catch {
    return { valid: false, error: `source_url 不是合法 URL：${urlStr}` };
  }
  if (parsed.protocol !== "https:") {
    return { valid: false, error: `source_url 必须使用 https:// 协议：${urlStr}` };
  }
  if (parsed.username || parsed.password) {
    return { valid: false, error: `source_url 禁止包含 userinfo 凭据：${urlStr}` };
  }
  if (isDiscoveryOnlyHost(parsed.hostname)) {
    return {
      valid: false,
      error: `source_url 禁止指向 discovery_only 聚合域名（${parsed.hostname}）：${urlStr}`,
    };
  }
  return { valid: true, normalized: parsed.toString() };
}

export function validateWebItemUrl(urlStr) {
  if (typeof urlStr !== "string" || !urlStr.trim()) {
    return { valid: false, error: "web_item_url 不能为空" };
  }
  let parsed;
  try {
    parsed = new URL(urlStr.trim());
  } catch {
    return { valid: false, error: `web_item_url 不是合法 URL：${urlStr}` };
  }
  if (parsed.protocol !== "https:") {
    return { valid: false, error: `web_item_url 仅允许 https:// 协议：${urlStr}` };
  }
  if (parsed.username || parsed.password) {
    return { valid: false, error: `web_item_url 禁止包含 userinfo 凭据：${urlStr}` };
  }
  const hostCheck = validatePublicHostname(parsed.hostname, "web_item_url");
  if (!hostCheck.valid) {
    return { valid: false, error: `${hostCheck.error}：${urlStr}` };
  }
  return { valid: true, normalized: parsed.toString() };
}

export function validateBaseUrl(baseUrl) {
  if (typeof baseUrl !== "string" || !baseUrl.trim()) {
    throw new Error("必须提供 --base-url（或环境变量 LEXAI_API_BASE_URL）或 --local-dir");
  }
  let parsed;
  try {
    parsed = new URL(baseUrl.trim());
  } catch {
    throw new Error(`--base-url 不是合法 URL：${baseUrl}`);
  }
  if (parsed.protocol !== "https:") {
    throw new Error(`--base-url 仅允许 https:// 协议：${baseUrl}`);
  }
  if (parsed.username || parsed.password) {
    throw new Error(`--base-url 禁止包含 userinfo 凭据：${baseUrl}`);
  }
  if (parsed.search || parsed.hash) {
    throw new Error(`--base-url 禁止包含查询参数或锚点：${baseUrl}`);
  }
  const hostCheck = validatePublicHostname(parsed.hostname, "--base-url");
  if (!hostCheck.valid) {
    throw new Error(`${hostCheck.error}：${baseUrl}`);
  }
  return parsed.toString().replace(/\/+$/, "");
}

export function assertApprovedPayloadEnvelope(payload, label) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    throw new Error(`${label} 必须是 JSON 对象`);
  }
  const forbidden = scanForbiddenFulltextKeys(payload);
  if (forbidden.length > 0) {
    throw new Error(
      `${label} 检测到禁用全文字段（fail-closed）：${forbidden.map((h) => h.path).join(", ")}`,
    );
  }
  if (payload.approved_only !== true) {
    throw new Error(`${label} 缺少 approved_only: true 标识，拒绝读取（fail-closed）`);
  }
}

export function validateAndNormalizeItem(item, contextLabel = "item") {
  if (!item || typeof item !== "object" || Array.isArray(item)) {
    throw new Error(`${contextLabel} 必须是对象`);
  }
  if (item.review_status !== "approved") {
    throw new Error(
      `${contextLabel} (${item.id || "unknown"}) 状态为 "${item.review_status}"，非 approved，拒绝透出（fail-closed）`,
    );
  }
  const id = typeof item.id === "string" ? item.id.trim() : "";
  if (!id) {
    throw new Error(`${contextLabel} 缺少非空 id（fail-closed）`);
  }
  const category = typeof item.category === "string" ? item.category.trim() : "";
  if (!OFFICIAL_CATEGORIES.includes(category)) {
    throw new Error(
      `${contextLabel} (${id}) 含非法分类 "${item.category}"（fail-closed）`,
    );
  }
  const urlCheck = validatePrimarySourceUrl(item.source_url);
  if (!urlCheck.valid) {
    throw new Error(`${contextLabel} (${id}) 非法一手原链：${urlCheck.error}`);
  }

  let normalizedWebItemUrl = null;
  if (item.web_item_url !== undefined && item.web_item_url !== null && item.web_item_url !== "") {
    const webUrlCheck = validateWebItemUrl(item.web_item_url);
    if (!webUrlCheck.valid) {
      throw new Error(`${contextLabel} (${id}) 非法 web_item_url：${webUrlCheck.error}`);
    }
    normalizedWebItemUrl = webUrlCheck.normalized;
  }

  if (
    !item.detail_analysis ||
    typeof item.detail_analysis !== "object" ||
    Array.isArray(item.detail_analysis) ||
    !Array.isArray(item.detail_analysis.key_points)
  ) {
    throw new Error(`${contextLabel} (${id}) 缺少合法 detail_analysis 对象（fail-closed）`);
  }

  const detail = {
    key_points: item.detail_analysis.key_points.map((p) => String(p ?? "")),
    evidence_quotes: Array.isArray(item.detail_analysis.evidence_quotes)
      ? item.detail_analysis.evidence_quotes.map((q) => ({
          text: String(q?.text ?? ""),
          ...(q?.locator ? { locator: String(q.locator) } : {}),
        }))
      : [],
    legal_commentary: String(item.detail_analysis.legal_commentary ?? ""),
    ai_draft: item.detail_analysis.ai_draft !== false,
  };

  return {
    id,
    category,
    region: String(item.region ?? ""),
    source_id: String(item.source_id ?? ""),
    source_name: String(item.source_name ?? ""),
    source_domain: String(item.source_domain ?? ""),
    source_url: urlCheck.normalized,
    published_at: String(item.published_at ?? ""),
    title: String(item.title ?? ""),
    summary: String(item.summary ?? ""),
    practice_impact_brief: String(item.practice_impact_brief ?? ""),
    practice_impact_is_ai_draft: item.practice_impact_is_ai_draft !== false,
    fact_tier: String(item.fact_tier ?? "market_opinion"),
    fact_tier_label: FACT_TIER_LABEL[item.fact_tier] || "市场观点",
    ...(item.fact_tier_note ? { fact_tier_note: String(item.fact_tier_note) } : {}),
    unverified: Boolean(item.unverified),
    ...(item.unverified_reason ? { unverified_reason: String(item.unverified_reason) } : {}),
    high_risk_legal: Boolean(item.high_risk_legal),
    ...(item.effective_status ? { effective_status: String(item.effective_status) } : {}),
    headline: Boolean(item.headline),
    review_status: "approved",
    ...(normalizedWebItemUrl ? { web_item_url: normalizedWebItemUrl } : {}),
    detail_analysis: detail,
  };
}

function resolveLocalApiRoot(localDir) {
  const abs = path.resolve(localDir);
  const direct = path.join(abs, "approved-index.json");
  if (existsSync(direct)) return realpathSync(abs);
  const nested = path.join(abs, "api", "v1", "approved-index.json");
  if (existsSync(nested)) return realpathSync(path.join(abs, "api", "v1"));
  throw new Error(
    `本地目录未找到 approved-index.json（已检查 ${abs} 与 ${path.join(abs, "api", "v1")}）`,
  );
}

function readSafeLocalJson(apiRoot, relPath) {
  const joined = path.resolve(apiRoot, relPath);
  if (joined !== apiRoot && !joined.startsWith(`${apiRoot}${path.sep}`)) {
    throw new Error(`路径越界被拒绝：${relPath}`);
  }
  if (!existsSync(joined)) {
    throw new Error(`静态只读端点不存在：${relPath}`);
  }
  const lst = lstatSync(joined);
  if (lst.isSymbolicLink() || !lst.isFile()) {
    throw new Error(`本地模式拒绝符号链接或非普通文件：${relPath}`);
  }
  const realTarget = realpathSync(joined);
  if (!realTarget.startsWith(`${apiRoot}${path.sep}`)) {
    throw new Error(`符号链接路径逃逸被拒绝：${relPath}`);
  }
  if (lst.size > MAX_RESPONSE_BYTES) {
    throw new Error(`本地文件体积超出上限（${MAX_RESPONSE_BYTES} 字节）：${relPath}`);
  }
  return JSON.parse(readFileSync(realTarget, "utf8"));
}

export function createApiClient({
  baseUrl = null,
  localDir = null,
  fetchImpl = globalThis.fetch,
  timeoutMs = 10000,
  maxBytes = MAX_RESPONSE_BYTES,
} = {}) {
  if (localDir) {
    const apiRoot = resolveLocalApiRoot(localDir);
    return {
      mode: "local",
      source: apiRoot,
      async getApprovedIndex() {
        const data = readSafeLocalJson(apiRoot, "approved-index.json");
        assertApprovedPayloadEnvelope(data, "api/v1/approved-index.json");
        validateWeeklyArchives(data);
        return data;
      },
      async getEdition(date) {
        if (!DATE_RE.test(String(date ?? ""))) {
          throw new Error(`非法日期格式（要求 YYYY-MM-DD）：${date}`);
        }
        const data = readSafeLocalJson(apiRoot, path.join("editions", `${date}.json`));
        assertApprovedPayloadEnvelope(data, `api/v1/editions/${date}.json`);
        const items = (Array.isArray(data.items) ? data.items : []).map((it) =>
          validateAndNormalizeItem(it, `edition(${date})`),
        );
        return { ...data, items };
      },
    };
  }

  const normalizedBase = validateBaseUrl(baseUrl);
  if (typeof fetchImpl !== "function") {
    throw new Error("当前运行环境缺少原生 fetch");
  }

  const fetchJson = async (endpointPath, label) => {
    const url = `${normalizedBase}${endpointPath}`;
    let res;
    try {
      res = await fetchImpl(url, {
        method: "GET",
        headers: { Accept: "application/json" },
        redirect: "error",
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      throw new Error(`请求 ${label} 失败（网络、超时或重定向被拦截）：${err?.message || err}`);
    }
    if (res.status >= 300 && res.status < 400) {
      throw new Error(`请求 ${label} 触发重定向（HTTP ${res.status}），已拦截（fail-closed）`);
    }
    if (!res.ok) {
      throw new Error(`请求 ${label} 返回 HTTP ${res.status}`);
    }
    const contentType = res.headers?.get?.("content-type");
    if (contentType && !/\bjson\b/i.test(contentType)) {
      throw new Error(`请求 ${label} 返回非 JSON Content-Type：${contentType}`);
    }
    const contentLength = res.headers?.get?.("content-length");
    if (contentLength && Number(contentLength) > maxBytes) {
      throw new Error(`请求 ${label} 响应体超出上限（${maxBytes} 字节）`);
    }
    let data;
    try {
      if (typeof res.text === "function") {
        const rawText = await res.text();
        if (Buffer.byteLength(rawText, "utf8") > maxBytes) {
          throw new Error(`响应体超出上限（${maxBytes} 字节）`);
        }
        data = JSON.parse(rawText);
      } else {
        data = await res.json();
      }
    } catch (err) {
      throw new Error(`解析 ${label} JSON 失败：${err?.message || err}`);
    }
    return data;
  };

  return {
    mode: "remote",
    source: normalizedBase,
    async getApprovedIndex() {
      const data = await fetchJson("/api/v1/approved-index.json", "api/v1/approved-index.json");
      assertApprovedPayloadEnvelope(data, "api/v1/approved-index.json");
      if (Array.isArray(data.editions)) {
        for (const ed of data.editions) {
          if (ed?.endpoint && !EDITION_ENDPOINT_RE.test(String(ed.endpoint))) {
            throw new Error(`索引中含非法端点路径（fail-closed）：${ed.endpoint}`);
          }
        }
      }
      validateWeeklyArchives(data);
      return data;
    },
    async getEdition(date) {
      if (!DATE_RE.test(String(date ?? ""))) {
        throw new Error(`非法日期格式（要求 YYYY-MM-DD）：${date}`);
      }
      const endpoint = `/api/v1/editions/${date}.json`;
      const data = await fetchJson(endpoint, `api/v1/editions/${date}.json`);
      assertApprovedPayloadEnvelope(data, `api/v1/editions/${date}.json`);
      const items = (Array.isArray(data.items) ? data.items : []).map((it) =>
        validateAndNormalizeItem(it, `edition(${date})`),
      );
      return { ...data, items };
    },
  };
}

function validateWeeklyArchives(indexData) {
  if (!indexData.weekly_archives || typeof indexData.weekly_archives !== "object") {
    return;
  }
  for (const [wk, bucket] of Object.entries(indexData.weekly_archives)) {
    if (!Array.isArray(bucket?.items)) continue;
    bucket.items = bucket.items.map((it) =>
      validateAndNormalizeItem(it, `weekly_archive(${wk})`),
    );
  }
}

async function collectScopedItems(client, { scope = "all", date = null } = {}) {
  const index = await client.getApprovedIndex();
  const seen = new Set();
  const collected = [];

  if (date) {
    const ed = await client.getEdition(date);
    for (const item of ed.items) {
      if (!seen.has(item.id)) {
        seen.add(item.id);
        collected.push({ edition_date: ed.date, source_scope: "daily", item });
      }
    }
    return { index, entries: collected };
  }

  const includeRecent = scope === "recent" || scope === "all";
  const includeWeekly = scope === "weekly" || scope === "all";

  if (includeRecent) {
    const recentKeys = Array.isArray(index.recent_keys) && index.recent_keys.length > 0
      ? index.recent_keys
      : (Array.isArray(index.editions) ? index.editions.slice(0, 3).map((e) => e.date) : []);
    for (const d of recentKeys) {
      const ed = await client.getEdition(d);
      for (const item of ed.items) {
        if (!seen.has(item.id)) {
          seen.add(item.id);
          collected.push({ edition_date: ed.date, source_scope: "daily", item });
        }
      }
    }
  }

  if (includeWeekly && index.weekly_archives && typeof index.weekly_archives === "object") {
    const wkKeys = Array.isArray(index.weekly_archive_keys)
      ? index.weekly_archive_keys
      : Object.keys(index.weekly_archives);
    for (const wk of wkKeys) {
      const bucket = index.weekly_archives[wk];
      const items = Array.isArray(bucket?.items) ? bucket.items : [];
      for (const item of items) {
        if (!seen.has(item.id)) {
          seen.add(item.id);
          collected.push({ edition_date: wk, source_scope: "weekly", item });
        }
      }
    }
  }

  return { index, entries: collected };
}

export async function queryLatest(client) {
  const index = await client.getApprovedIndex();
  const latestDate =
    (Array.isArray(index.recent_keys) && index.recent_keys[0]) ||
    (Array.isArray(index.editions) && index.editions[0]?.date);
  if (!latestDate) {
    throw new Error("approved-index.json 中暂无可用已终审期次");
  }
  const edition = await client.getEdition(latestDate);
  return {
    command: "latest",
    approved_only: true,
    date: edition.date,
    issue: edition.issue,
    date_line: edition.date_line,
    digest: edition.digest,
    disclaimer: edition.disclaimer,
    web_detail_url: edition.web_detail_url,
    item_count: edition.items.length,
    items: edition.items,
  };
}

export async function queryEdition(client, date) {
  const edition = await client.getEdition(date);
  return {
    command: "edition",
    approved_only: true,
    date: edition.date,
    issue: edition.issue,
    date_line: edition.date_line,
    digest: edition.digest,
    disclaimer: edition.disclaimer,
    web_detail_url: edition.web_detail_url,
    item_count: edition.items.length,
    items: edition.items,
  };
}

export async function queryByCategory(client, { category, scope = "all", date = null }) {
  if (!OFFICIAL_CATEGORIES.includes(category)) {
    throw new Error(
      `未知分类 "${category}"。合法五大分类为：${OFFICIAL_CATEGORIES.join(" / ")}`,
    );
  }
  const { entries } = await collectScopedItems(client, { scope, date });
  const matched = entries
    .filter((e) => e.item.category === category)
    .map((e) => ({ edition_date: e.edition_date, source_scope: e.source_scope, ...e.item }));
  return {
    command: "filter",
    approved_only: true,
    category,
    scope: date ? `edition:${date}` : scope,
    item_count: matched.length,
    items: matched,
  };
}

export async function searchApprovedItems(client, { query, scope = "all", date = null }) {
  const q = String(query ?? "").trim();
  if (!q) {
    throw new Error("search 命令必须提供非空 --q 关键词");
  }
  const qLower = q.toLowerCase();
  const { entries } = await collectScopedItems(client, { scope, date });
  const matched = entries
    .filter(({ item }) => {
      const hay = [
        item.title,
        item.summary,
        item.source_name,
        item.category,
        item.practice_impact_brief,
        ...(item.detail_analysis?.key_points || []),
        item.detail_analysis?.legal_commentary || "",
      ]
        .join("\n")
        .toLowerCase();
      return hay.includes(qLower);
    })
    .map((e) => ({ edition_date: e.edition_date, source_scope: e.source_scope, ...e.item }));

  return {
    command: "search",
    approved_only: true,
    query: q,
    scope: date ? `edition:${date}` : scope,
    item_count: matched.length,
    items: matched,
  };
}

export async function queryItemById(client, { id, date = null }) {
  const targetId = String(id ?? "").trim();
  if (!targetId) {
    throw new Error("item 命令必须提供非空 --id 条目编号");
  }
  const { entries } = await collectScopedItems(client, { scope: "all", date });
  const found = entries.find((e) => e.item.id === targetId);
  if (!found) {
    throw new Error(`未在已终审内容中找到条目 ID：${targetId}`);
  }
  return {
    command: "item",
    approved_only: true,
    edition_date: found.edition_date,
    source_scope: found.source_scope,
    item: found.item,
  };
}

export function escapeMarkdownInline(str) {
  return String(str ?? "")
    .replaceAll("\\", "\\\\")
    .replace(/[\r\n]+/g, " ")
    .replaceAll("`", "\\`")
    .replaceAll("*", "\\*")
    .replaceAll("_", "\\_")
    .replaceAll("[", "\\[")
    .replaceAll("]", "\\]")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll("#", "\\#");
}

function formatItemMarkdown(item, includeDetail = false) {
  const flags = [];
  if (item.headline) flags.push("头条");
  flags.push(escapeMarkdownInline(item.category));
  flags.push(escapeMarkdownInline(item.fact_tier_label || FACT_TIER_LABEL[item.fact_tier] || "市场观点"));
  if (item.practice_impact_is_ai_draft || item.detail_analysis?.ai_draft) {
    flags.push("AI 初稿");
  }
  if (item.unverified) {
    flags.push("未核实");
  }
  if (item.effective_status) {
    flags.push(`效力状态：${escapeMarkdownInline(item.effective_status)}`);
  }

  const lines = [
    `### ${escapeMarkdownInline(item.title)}`,
    `- **标识**：${flags.join(" · ")}`,
    `- **摘要**：${escapeMarkdownInline(item.summary)}`,
    `- **实务影响${item.practice_impact_is_ai_draft ? "（AI 初稿）" : ""}**：${escapeMarkdownInline(item.practice_impact_brief)}`,
    `- **一手信源**：[${escapeMarkdownInline(item.source_name)}](${item.source_url})（${escapeMarkdownInline(item.published_at)}）`,
  ];
  if (item.unverified && item.unverified_reason) {
    lines.push(`- **未核实说明**：${escapeMarkdownInline(item.unverified_reason)}`);
  }
  if (item.web_item_url) {
    lines.push(`- **Web 详情页**：<${item.web_item_url}>`);
  }
  if (includeDetail && item.detail_analysis) {
    const da = item.detail_analysis;
    lines.push("");
    lines.push(`#### 深度解析${da.ai_draft ? "（AI 初稿）" : ""}`);
    if (da.key_points?.length) {
      lines.push("**核心观点**：");
      for (const kp of da.key_points) {
        lines.push(`- ${escapeMarkdownInline(kp)}`);
      }
    }
    if (da.evidence_quotes?.length) {
      lines.push("**原文短引文**：");
      for (const q of da.evidence_quotes) {
        lines.push(
          `> ${escapeMarkdownInline(q.text)}${q.locator ? ` —— ${escapeMarkdownInline(q.locator)}` : ""}`,
        );
      }
    }
    if (da.legal_commentary) {
      lines.push(`**法律实务评述**：${escapeMarkdownInline(da.legal_commentary)}`);
    }
  }
  return lines.join("\n");
}

export function formatMarkdownOutput(result) {
  if (result.command === "item") {
    return formatItemMarkdown(result.item, true);
  }
  const headerLines = [];
  if (result.command === "latest" || result.command === "edition") {
    headerLines.push(
      `## LexAIDaily ${escapeMarkdownInline(result.date)}（${escapeMarkdownInline(result.issue)}）`,
    );
    if (result.digest) headerLines.push(escapeMarkdownInline(result.digest));
  } else if (result.command === "filter") {
    headerLines.push(
      `## LexAIDaily 分类筛选：${escapeMarkdownInline(result.category)}（共 ${result.item_count} 条）`,
    );
  } else if (result.command === "search") {
    headerLines.push(
      `## LexAIDaily 关键词检索：“${escapeMarkdownInline(result.query)}”（共 ${result.item_count} 条）`,
    );
  }

  const items = Array.isArray(result.items) ? result.items : [];
  if (items.length === 0) {
    headerLines.push("\n暂无匹配的已终审条目。");
    return headerLines.join("\n");
  }

  const body = items.map((it) => formatItemMarkdown(it, false)).join("\n\n");
  return `${headerLines.join("\n")}\n\n${body}`;
}

export function parseCliArgs(argv) {
  const args = {
    command: null,
    baseUrl: process.env.LEXAI_API_BASE_URL || null,
    localDir: null,
    date: null,
    category: null,
    q: null,
    id: null,
    scope: "all",
    format: "json",
    timeoutMs: 10000,
    help: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === "--help" || token === "-h") {
      args.help = true;
    } else if (!token.startsWith("--") && !args.command) {
      args.command = token;
    } else if (
      token === "--base-url" ||
      token === "--local-dir" ||
      token === "--date" ||
      token === "--category" ||
      token === "--q" ||
      token === "--id" ||
      token === "--scope" ||
      token === "--format" ||
      token === "--timeout-ms"
    ) {
      const val = argv[(i += 1)];
      if (!val || val.startsWith("--")) {
        throw new Error(`参数 ${token} 缺少取值`);
      }
      if (token === "--base-url") args.baseUrl = val;
      if (token === "--local-dir") args.localDir = val;
      if (token === "--date") args.date = val;
      if (token === "--category") args.category = val;
      if (token === "--q") args.q = val;
      if (token === "--id") args.id = val;
      if (token === "--scope") args.scope = val;
      if (token === "--format") args.format = val;
      if (token === "--timeout-ms") {
        const n = Number(val);
        if (!Number.isFinite(n) || n <= 0) {
          throw new Error(`--timeout-ms 必须为正整数：${val}`);
        }
        args.timeoutMs = n;
      }
    } else {
      throw new Error(`未知参数：${token}`);
    }
  }

  if (!["recent", "weekly", "all"].includes(args.scope)) {
    throw new Error(`--scope 必须为 recent / weekly / all：${args.scope}`);
  }
  if (!["json", "markdown"].includes(args.format)) {
    throw new Error(`--format 必须为 json / markdown：${args.format}`);
  }
  return args;
}

async function runCli() {
  const args = parseCliArgs(process.argv.slice(2));
  if (args.help || !args.command) {
    console.log(
      [
        "用法：node skills/lexaidaily/scripts/query.mjs <command> [options]",
        "Commands:",
        "  latest                                  获取最新一期已终审日报",
        "  edition --date YYYY-MM-DD               获取指定日期已终审日报",
        "  filter  --category <五大分类>           按五大分类筛选（可选 --scope recent|weekly|all --date）",
        "  search  --q <关键词>                    跨近 3 日与按周精选检索（可选 --scope recent|weekly|all）",
        "  item    --id <条目ID>                   获取单条一手信源溯源与深度评述",
        "Options:",
        "  --base-url <https://...>                官方生产/预发站点根地址（默认读取 LEXAI_API_BASE_URL；禁私网/回环/重定向）",
        "  --local-dir <dir>                       离线模式：本地 api/v1 或 dist 目录（禁符号链接逃逸）",
        "  --format <json|markdown>                输出格式（默认 json）",
        "  --timeout-ms <ms>                       HTTP 请求超时毫秒（默认 10000）",
      ].join("\n"),
    );
    return;
  }

  const client = createApiClient({
    baseUrl: args.baseUrl,
    localDir: args.localDir,
    timeoutMs: args.timeoutMs,
  });

  let result;
  if (args.command === "latest") {
    result = await queryLatest(client);
  } else if (args.command === "edition") {
    result = await queryEdition(client, args.date);
  } else if (args.command === "filter") {
    result = await queryByCategory(client, {
      category: args.category,
      scope: args.scope,
      date: args.date,
    });
  } else if (args.command === "search") {
    result = await searchApprovedItems(client, {
      query: args.q,
      scope: args.scope,
      date: args.date,
    });
  } else if (args.command === "item") {
    result = await queryItemById(client, { id: args.id, date: args.date });
  } else {
    throw new Error(`未知子命令：${args.command}`);
  }

  if (args.format === "markdown") {
    console.log(formatMarkdownOutput(result));
  } else {
    console.log(JSON.stringify(result, null, 2));
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  runCli().catch((err) => {
    console.error(`[lexaidaily-skill] 失败：${err.message}`);
    process.exit(1);
  });
}
