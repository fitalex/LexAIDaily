import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { load as loadYaml } from "js-yaml";
import {
  loadJsonSafe,
  normalizePublishedAt,
  saveJsonSafe,
} from "./adapters-l1.mjs";
import {
  decodeResponseBuffer,
  extractArticleFromHtml,
  extractPublishedDateFromHtml,
  stripHtmlToPlainText,
} from "./extractor.mjs";
import { fetchWithRetry } from "./http.mjs";
import { evaluateLegalRelevance } from "./noise-filter.mjs";
import { isDiscoveryOnlyUrl, normalizeCandidateUrl } from "./url-and-domain.mjs";

export const DEFAULT_FXEMBED_API_BASE = "https://api.fxtwitter.com";

const X_STATUS_URL_RE =
  /^https?:\/\/(?:www\.|mobile\.)?(?:x\.com|twitter\.com|fxtwitter\.com|fixupx\.com|vxtwitter\.com)\/([A-Za-z0-9_]{1,32})\/status\/(\d{5,25})(?:[/?#]|$)/i;

const EXCLUDED_EXTERNAL_DOMAINS = Object.freeze([
  "x.com",
  "twitter.com",
  "t.co",
  "fxtwitter.com",
  "fixupx.com",
  "vxtwitter.com",
  "pic.x.com",
  "pic.twitter.com",
  "bsky.app",
  "fxbsky.app",
  "localhost",
  "127.0.0.1",
  "0.0.0.0",
]);

const URL_IN_TEXT_RE = /https?:\/\/[^\s<>()[\]"'）】，。、；]+/gi;
const MIN_POST_TEXT_CHARS = 60;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function resolveFxEmbedApiBase(env = process.env) {
  const raw = String(env?.FXEMBED_API_BASE_URL ?? "").trim();
  if (!raw) return DEFAULT_FXEMBED_API_BASE;
  try {
    const parsed = new URL(raw);
    const isHttps = parsed.protocol === "https:";
    const isLocalHttp =
      parsed.protocol === "http:" &&
      (parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1");
    if (!isHttps && !isLocalHttp) return DEFAULT_FXEMBED_API_BASE;
    return parsed.toString().replace(/\/+$/, "");
  } catch {
    return DEFAULT_FXEMBED_API_BASE;
  }
}

export function parseXStatusUrl(urlString) {
  if (typeof urlString !== "string" || !urlString.trim()) return null;
  const match = urlString.trim().match(X_STATUS_URL_RE);
  if (!match) return null;
  const handle = match[1];
  const statusId = match[2];
  return {
    handle,
    statusId,
    canonicalUrl: `https://x.com/${handle}/status/${statusId}`,
  };
}

function isExcludedExternalUrl(urlStr) {
  try {
    const parsed = new URL(urlStr);
    if (parsed.protocol !== "https:") return true;
    const host = parsed.hostname.toLowerCase();
    if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(host) || host.includes(":")) return true;
    if (isDiscoveryOnlyUrl(urlStr)) return true;
    return EXCLUDED_EXTERNAL_DOMAINS.some(
      (d) => host === d || host.endsWith(`.${d}`),
    );
  } catch {
    return true;
  }
}

export function extractExternalPrimaryUrl(statuses = []) {
  const list = Array.isArray(statuses) ? statuses : [statuses];
  const candidates = [];

  for (const st of list) {
    if (!st || typeof st !== "object") continue;
    if (typeof st?.article?.url === "string") {
      candidates.push(st.article.url);
    }
    const facets = Array.isArray(st?.raw_text?.facets) ? st.raw_text.facets : [];
    for (const facet of facets) {
      if (facet?.type === "url") {
        if (typeof facet.replacement === "string") candidates.push(facet.replacement);
        if (typeof facet.original === "string") candidates.push(facet.original);
      }
    }
    const text = String(st?.text ?? "");
    const matches = text.match(URL_IN_TEXT_RE);
    if (matches) candidates.push(...matches);
  }

  for (const raw of candidates) {
    const cleaned = String(raw ?? "").trim().replace(/[),.;:!?]+$/, "");
    if (!/^https?:\/\//i.test(cleaned)) continue;
    const normalized = normalizeCandidateUrl(cleaned);
    if (!normalized) continue;
    if (!isExcludedExternalUrl(normalized)) {
      return normalized;
    }
  }
  return null;
}

export function isPureRepost(statusObj) {
  if (!statusObj || typeof statusObj !== "object") return false;
  if (statusObj.reposting || statusObj.retweeted_status || statusObj.is_retweet === true) {
    return true;
  }
  const text = String(statusObj.text ?? "").trim();
  return /^RT\s+@[A-Za-z0-9_]+:/i.test(text);
}

function formatSingleStatusText(st) {
  if (!st || typeof st !== "object") return "";
  const parts = [];
  if (st.article?.title) {
    parts.push(`[X Article] ${stripHtmlToPlainText(st.article.title)}`);
  }
  if (st.article?.preview_text) {
    parts.push(stripHtmlToPlainText(st.article.preview_text));
  }
  const body = stripHtmlToPlainText(String(st.text ?? "")).trim();
  if (body) parts.push(body);
  if (st.quote && st.quote.type !== "tombstone" && st.quote.text) {
    const qHandle = st.quote.author?.screen_name ? `@${st.quote.author.screen_name}` : "quoted";
    parts.push(`[Quote ${qHandle}]: ${stripHtmlToPlainText(st.quote.text)}`);
  }
  return parts.join("\n").trim();
}

export function normalizeThreadEntry(entry) {
  if (!entry || typeof entry !== "object") return null;

  let statuses = [];
  if (entry.type === "thread") {
    if (Array.isArray(entry.statuses)) {
      statuses = entry.statuses.filter((s) => s && s.type !== "tombstone");
    } else if (Array.isArray(entry.thread)) {
      statuses = entry.thread.filter((s) => s && s.type !== "tombstone");
    } else if (entry.status && typeof entry.status === "object") {
      statuses = [entry.status];
    }
  } else if (entry.type === "status" || entry.id || entry.text) {
    statuses = [entry];
  }

  if (statuses.length === 0) return null;
  const lead = statuses[0];
  if (!lead || lead.type === "tombstone") return null;

  const authorHandle = String(lead.author?.screen_name ?? "").trim();
  const authorName = String(lead.author?.name ?? authorHandle ?? "X").trim();
  const statusId = String(lead.id ?? "").trim();
  const rawUrl =
    String(lead.url ?? "").trim() ||
    (authorHandle && statusId ? `https://x.com/${authorHandle}/status/${statusId}` : "");
  const parsedUrl = parseXStatusUrl(rawUrl);
  const canonicalUrl = parsedUrl?.canonicalUrl || normalizeCandidateUrl(rawUrl);
  if (!canonicalUrl) return null;

  const combinedText = statuses
    .map((s) => formatSingleStatusText(s))
    .filter(Boolean)
    .join("\n\n");

  const createdTimestamp = Number(lead.created_timestamp);
  const publishedAtRaw =
    Number.isFinite(createdTimestamp) && createdTimestamp > 0
      ? new Date(createdTimestamp < 1e12 ? createdTimestamp * 1000 : createdTimestamp).toISOString()
      : lead.created_at || null;

  const articleTitle = lead.article?.title ? stripHtmlToPlainText(lead.article.title) : "";
  const firstLine = combinedText
    .split(/\r?\n/)
    .map((l) => l.replace(/https?:\/\/\S+/gi, "").trim())
    .find((l) => l.length >= 6);
  const derivedTitle = articleTitle || (firstLine ? firstLine.slice(0, 110) : `@${authorHandle} post`);

  return {
    id: statusId || canonicalUrl,
    canonicalUrl,
    authorHandle: authorHandle || parsedUrl?.handle || "unknown",
    authorName,
    title: derivedTitle,
    text: combinedText,
    publishedAtRaw,
    createdTimestamp: Number.isFinite(createdTimestamp) ? createdTimestamp : null,
    externalUrl: extractExternalPrimaryUrl(statuses),
    hasArticle: Boolean(lead.article?.title),
    isPureRepost: isPureRepost(lead),
    isReply: Boolean(lead.replying_to && lead.replying_to !== authorHandle),
    statusCount: statuses.length,
  };
}

function buildCompactTitle(authorHandle, text, fallbackTitle) {
  const cleaned = stripHtmlToPlainText(fallbackTitle || text)
    .replace(/https?:\/\/\S+/gi, "")
    .replace(/\s+/g, " ")
    .trim();
  if (cleaned.length >= 8) {
    return cleaned.slice(0, 110);
  }
  return `X/@${authorHandle} 动态更新`;
}

/**
 * Role B: Shared X Thread Enricher for notion-grok-radar and L3_MANUAL_INBOX.
 * Calls FxEmbed /2/thread/{id} (fallback /2/status/{id}) to unroll full thread text into .cache/raw/.
 * Always fails open (returns null on error) so it never blocks caller pipelines.
 */
export async function enrichXStatusUrl(urlString, ctx = {}) {
  const parsed = parseXStatusUrl(urlString);
  if (!parsed) return null;

  const apiBase = resolveFxEmbedApiBase(ctx.env ?? process.env);
  const endpoints = [
    `${apiBase}/2/thread/${encodeURIComponent(parsed.statusId)}`,
    `${apiBase}/2/status/${encodeURIComponent(parsed.statusId)}`,
  ];

  for (const endpoint of endpoints) {
    try {
      const res = await fetchWithRetry(endpoint, {
        fetchImpl: ctx.fetchImpl,
        timeoutMs: ctx.timeoutMs ?? 12000,
        retries: 0,
        backoffBaseMs: ctx.backoffBaseMs ?? 200,
        useEnvProxy: ctx.useEnvProxy,
        env: ctx.env,
        headers: { Accept: "application/json" },
      });
      if (!res.ok) continue;
      const body = decodeResponseBuffer(res.buffer, res.contentType);
      const data = JSON.parse(body);
      if (data?.code && data.code !== 200) continue;

      let normalized = null;
      if (Array.isArray(data?.thread) && data.thread.length > 0) {
        normalized = normalizeThreadEntry({ type: "thread", thread: data.thread });
      } else if (Array.isArray(data?.statuses) && data.statuses.length > 0) {
        normalized = normalizeThreadEntry({ type: "thread", statuses: data.statuses });
      } else if (data?.status && typeof data.status === "object") {
        normalized = normalizeThreadEntry(data.status);
      } else if (data?.tweet && typeof data.tweet === "object") {
        normalized = normalizeThreadEntry(data.tweet);
      }
      if (!normalized || !normalized.text) continue;

      return {
        statusId: parsed.statusId,
        canonicalUrl: normalized.canonicalUrl || parsed.canonicalUrl,
        authorHandle: normalized.authorHandle || parsed.handle,
        authorName: normalized.authorName,
        title: normalized.title,
        text: normalized.text,
        publishedAtRaw: normalized.publishedAtRaw,
        externalUrl: normalized.externalUrl,
        statusCount: normalized.statusCount,
      };
    } catch {
      // Try next endpoint or fail open
    }
  }
  return null;
}

export function loadFxEmbedHandles(handlesPath) {
  if (!handlesPath || !existsSync(handlesPath)) {
    return { valid: false, handles: [], errors: [`Handles config not found: ${handlesPath}`] };
  }
  try {
    const parsed = loadYaml(readFileSync(handlesPath, "utf8"));
    const handles = Array.isArray(parsed?.handles) ? parsed.handles : [];
    const errors = [];
    for (const [idx, row] of handles.entries()) {
      if (!row || typeof row !== "object") {
        errors.push(`handles[${idx}] must be an object`);
        continue;
      }
      if (typeof row.handle !== "string" || !/^[A-Za-z0-9_]{1,32}$/.test(row.handle)) {
        errors.push(`handles[${idx}] has invalid handle "${row.handle}"`);
      }
      if (!["legal_ai_dedicated", "general_ai"].includes(row.noise_profile)) {
        errors.push(`handles[${idx}] (${row.handle}) has invalid noise_profile "${row.noise_profile}"`);
      }
      if (!["active", "paused"].includes(row.status)) {
        errors.push(`handles[${idx}] (${row.handle}) has invalid status "${row.status}"`);
      }
    }
    return { valid: errors.length === 0, handles, errors };
  } catch (err) {
    return {
      valid: false,
      handles: [],
      errors: [`Failed to parse handles YAML: ${String(err?.message ?? err)}`],
    };
  }
}

async function tryTraceExternalArticle(externalUrl, ctx) {
  if (!externalUrl || ctx.traceExternalLinks === false) return null;
  try {
    const res = await fetchWithRetry(externalUrl, {
      fetchImpl: ctx.fetchImpl,
      timeoutMs: ctx.timeoutMs ?? 12000,
      retries: 1,
      backoffBaseMs: ctx.backoffBaseMs ?? 300,
      useEnvProxy: ctx.useEnvProxy,
      env: ctx.env,
    });
    if (!res.ok) return null;
    const finalUrl = normalizeCandidateUrl(res.finalUrl || externalUrl);
    if (!finalUrl || isExcludedExternalUrl(finalUrl)) return null;
    const html = decodeResponseBuffer(res.buffer, res.contentType);
    if (/just a moment\.\.\.|bot verification|verifying you are human/i.test(html.slice(0, 2000))) {
      return null;
    }
    const extracted = extractArticleFromHtml(html, finalUrl);
    if (!extracted.textContent || extracted.textContent.length < 120) return null;
    const htmlDate = extractPublishedDateFromHtml(html);
    return {
      finalUrl,
      title: extracted.title && extracted.title !== "Untitled" ? extracted.title : "",
      text: extracted.textContent,
      htmlDate,
    };
  } catch {
    return null;
  }
}

/**
 * Role A: Scheduled Curated X Account Radar via FxEmbed JSON API v2.
 * - Reads curated handle list from data/sources/fxembed-x-handles.yaml
 * - Uses groupthreads=1 and per-handle `since` timestamps (204 short-circuit)
 * - Isolates per-handle 404/500 faults without breaking the global track
 * - Applies strict noise gate (no replies/reposts/<60c one-liners + noise-filter for general_ai)
 * - Hybrid provenance: traces non-social primary URL when fetchable, else keeps x.com permalink
 */
export async function fetchFxEmbedXRadarSource(source, ctx = {}) {
  const repoRoot = ctx.repoRoot ?? process.cwd();
  const handlesPath =
    ctx.fxembedHandlesPath ??
    path.join(repoRoot, "data", "sources", "fxembed-x-handles.yaml");
  const loaded = loadFxEmbedHandles(handlesPath);
  if (!loaded.valid) {
    return {
      items: [],
      status: "degraded",
      error_message: loaded.errors.join("; ").slice(0, 280),
    };
  }

  const activeHandles = loaded.handles.filter((h) => h.status === "active");
  if (activeHandles.length === 0) {
    return {
      items: [],
      status: "skipped",
      error_message: "No active handles configured in fxembed-x-handles.yaml",
    };
  }

  const env = ctx.env ?? process.env;
  const apiBase = resolveFxEmbedApiBase(env);
  const stateFile = ctx.cacheDir ? path.join(ctx.cacheDir, ".fxembed-state.json") : null;
  const state = loadJsonSafe(stateFile, { handles: {} });
  if (!state.handles || typeof state.handles !== "object") {
    state.handles = {};
  }

  const pacingMs =
    typeof ctx.fxembedDelayMs === "number"
      ? ctx.fxembedDelayMs
      : typeof ctx.perSourceDelayMs === "number"
        ? Math.max(ctx.perSourceDelayMs, 0)
        : 800;
  const maxItemsPerHandle = ctx.maxItemsPerHandle ?? 5;
  const maxTotalItems = ctx.maxItemsPerSource ?? 12;
  const nowIso = ctx.nowIso || new Date().toISOString();

  const items = [];
  const handleFailures = [];
  let succeededHandles = 0;
  let lastHttpStatus = 200;

  for (const [idx, handleCfg] of activeHandles.entries()) {
    if (items.length >= maxTotalItems) break;
    if (idx > 0 && pacingMs > 0) await sleep(pacingMs);

    const targetId = handleCfg.user_id ? `id:${handleCfg.user_id}` : handleCfg.handle;
    const prevSince = Number(state.handles[handleCfg.handle]?.last_timestamp);
    const params = new URLSearchParams({
      count: "15",
      groupthreads: "1",
    });
    if (Number.isFinite(prevSince) && prevSince > 0) {
      params.set("since", String(Math.floor(prevSince)));
    }

    const endpoint = `${apiBase}/2/profile/${encodeURIComponent(targetId)}/statuses?${params.toString()}`;
    let res;
    try {
      res = await fetchWithRetry(endpoint, {
        fetchImpl: ctx.fetchImpl,
        timeoutMs: ctx.timeoutMs ?? 15000,
        retries: 1,
        backoffBaseMs: ctx.backoffBaseMs ?? 400,
        useEnvProxy: ctx.useEnvProxy,
        env,
        headers: { Accept: "application/json" },
      });
    } catch (err) {
      handleFailures.push(`@${handleCfg.handle}: ${String(err?.message ?? err).slice(0, 60)}`);
      continue;
    }

    lastHttpStatus = res.status;

    if (res.status === 204) {
      succeededHandles += 1;
      continue;
    }

    if (!res.ok) {
      handleFailures.push(`@${handleCfg.handle}: HTTP ${res.status}`);
      continue;
    }

    let payload;
    try {
      payload = JSON.parse(decodeResponseBuffer(res.buffer, res.contentType));
    } catch {
      handleFailures.push(`@${handleCfg.handle}: invalid JSON`);
      continue;
    }

    if (payload?.code && payload.code !== 200) {
      handleFailures.push(`@${handleCfg.handle}: API code ${payload.code}`);
      continue;
    }

    succeededHandles += 1;
    const results = Array.isArray(payload?.results) ? payload.results : [];
    let maxTsSeen = Number.isFinite(prevSince) ? prevSince : 0;
    let handleKept = 0;

    for (const rawEntry of results) {
      if (handleKept >= maxItemsPerHandle || items.length >= maxTotalItems) break;
      const entry = normalizeThreadEntry(rawEntry);
      if (!entry) continue;

      if (entry.createdTimestamp && entry.createdTimestamp > maxTsSeen) {
        maxTsSeen = entry.createdTimestamp;
      }

      // Noise Gate 1: exclude pure reposts and replies
      if (entry.isPureRepost || entry.isReply) continue;

      // Noise Gate 2: drop short one-liners without external URL or X Article
      if (entry.text.length < MIN_POST_TEXT_CHARS && !entry.externalUrl && !entry.hasArticle) {
        continue;
      }

      // Noise Gate 3: general_ai accounts must pass legal-AI relevance filter
      if (handleCfg.noise_profile === "general_ai") {
        const rel = evaluateLegalRelevance({
          sourceId: source.source_id || "fxembed-x-radar",
          sourceType: source.source_type,
          title: entry.title,
          text: entry.text,
        });
        if (!rel.kept) continue;
      }

      // Hybrid Provenance Trace
      const traced = await tryTraceExternalArticle(entry.externalUrl, ctx);
      const finalUrl = traced?.finalUrl || entry.canonicalUrl;
      const finalTitle = buildCompactTitle(
        entry.authorHandle,
        entry.text,
        traced?.title || entry.title,
      );
      const finalRawText = traced
        ? `${traced.text}\n\n[X/@${entry.authorHandle}]: ${entry.text}`.slice(0, 6000)
        : entry.text.slice(0, 4000);
      const pub = normalizePublishedAt(traced?.htmlDate || entry.publishedAtRaw, nowIso);

      items.push({
        guid: `fxembed-x:${entry.id}`,
        source_id: source.source_id,
        discovered_via: source.source_id,
        origin_source_name: traced
          ? `${handleCfg.name} (via X/@${entry.authorHandle})`
          : `X/@${entry.authorHandle} (${handleCfg.name})`,
        region: source.region || "global",
        layer: "L1_PUBLIC",
        source_url: finalUrl,
        title: finalTitle,
        published_at: pub.value,
        published_date_inferred: pub.inferred,
        category_override: handleCfg.default_category || source.default_categories?.[0] || "实务与工具",
        raw_text: finalRawText,
      });
      handleKept += 1;
    }

    if (maxTsSeen > 0) {
      state.handles[handleCfg.handle] = {
        last_timestamp: maxTsSeen,
        updated_at: nowIso,
      };
    }
  }

  saveJsonSafe(stateFile, state);

  const status = succeededHandles > 0 ? "ok" : "degraded";
  return {
    items,
    status,
    http_status: lastHttpStatus,
    ...(handleFailures.length > 0
      ? {
          error_message: `${handleFailures.length}/${activeHandles.length} handle(s) failed: ${handleFailures.join("; ")}`.slice(
            0,
            280,
          ),
        }
      : {}),
  };
}
