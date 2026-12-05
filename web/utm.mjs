/**
 * LexAIDaily 零 Cookie 跨端渠道 UTM 参数工具（ADR-0008 / LD-G4-03）
 *
 * 统一规范：
 *   - utm_source: wechat | video | xhs | douyin
 *   - utm_medium: daily | weekly | bio
 *   - 可选参数：utm_campaign（期号/周次）、utm_content（条目 ID 或位置）、utm_term
 *
 * 兼容 Browser ESM 与 Node.js（零外部依赖、零 Cookie、严格保留 /d/YYYY-MM-DD#item-id 锚点）。
 */

export const UTM_SOURCES = Object.freeze(["wechat", "video", "xhs", "douyin"]);
export const UTM_MEDIUMS = Object.freeze(["daily", "weekly", "bio"]);

export const UTM_CHANNEL_LABELS = Object.freeze({
  wechat: "微信公众号",
  video: "微信视频号",
  xhs: "小红书",
  douyin: "抖音",
});

const UTM_SOURCE_SET = new Set(UTM_SOURCES);
const UTM_MEDIUM_SET = new Set(UTM_MEDIUMS);
const DUMMY_ORIGIN = "https://lexaidaily.local";

function cleanOptString(value, maxLen = 120) {
  if (value === undefined || value === null) return "";
  const trimmed = String(value).trim();
  if (!trimmed) return "";
  if (trimmed.length > maxLen) {
    throw new Error(`UTM 参数长度超限（最大 ${maxLen} 字符）：${trimmed.slice(0, 24)}…`);
  }
  return trimmed;
}

function parseTargetUrl(targetUrl, baseUrl = "") {
  if (typeof targetUrl !== "string" || !targetUrl.trim()) {
    throw new Error("目标链接不能为空");
  }
  const raw = targetUrl.trim();
  if (raw.startsWith("//")) {
    throw new Error(`拒绝协议相对链接：${raw}`);
  }

  const isRelative = raw.startsWith("/");
  if (isRelative) {
    const resolvedBase = typeof baseUrl === "string" ? baseUrl.trim() : "";
    if (resolvedBase) {
      const baseParsed = new URL(resolvedBase);
      if (baseParsed.protocol !== "https:") {
        throw new Error(`baseUrl 必须使用 https:// 协议：${resolvedBase}`);
      }
      if (baseParsed.username || baseParsed.password) {
        throw new Error(`baseUrl 禁止包含凭据：${resolvedBase}`);
      }
      return { url: new URL(raw, baseParsed), returnRelative: false };
    }
    return { url: new URL(raw, DUMMY_ORIGIN), returnRelative: true };
  }

  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error(`非法目标 URL：${raw}`);
  }
  if (parsed.protocol !== "https:") {
    throw new Error(`目标 URL 必须使用 https:// 协议：${raw}`);
  }
  if (parsed.username || parsed.password) {
    throw new Error(`目标 URL 禁止包含凭据：${raw}`);
  }
  return { url: parsed, returnRelative: false };
}

/**
 * 为目标链接写入标准化 UTM 参数，保证查询参数严格位于 #hash 锚点之前。
 */
export function buildUtmUrl(
  targetUrl,
  { source, medium, campaign = "", content = "", term = "", baseUrl = "" } = {},
) {
  const normSource = String(source ?? "").trim().toLowerCase();
  if (!UTM_SOURCE_SET.has(normSource)) {
    throw new Error(
      `无效 utm_source「${source}」，仅允许：${UTM_SOURCES.join(" | ")}`,
    );
  }

  const normMedium = String(medium ?? "").trim().toLowerCase();
  if (!UTM_MEDIUM_SET.has(normMedium)) {
    throw new Error(
      `无效 utm_medium「${medium}」，仅允许：${UTM_MEDIUMS.join(" | ")}`,
    );
  }

  const { url, returnRelative } = parseTargetUrl(targetUrl, baseUrl);
  url.searchParams.set("utm_source", normSource);
  url.searchParams.set("utm_medium", normMedium);

  const cleanCampaign = cleanOptString(campaign);
  const cleanContent = cleanOptString(content);
  const cleanTerm = cleanOptString(term);

  if (cleanCampaign) url.searchParams.set("utm_campaign", cleanCampaign);
  else url.searchParams.delete("utm_campaign");

  if (cleanContent) url.searchParams.set("utm_content", cleanContent);
  else url.searchParams.delete("utm_content");

  if (cleanTerm) url.searchParams.set("utm_term", cleanTerm);
  else url.searchParams.delete("utm_term");

  if (returnRelative) {
    return `${url.pathname}${url.search}${url.hash}`;
  }
  return url.toString();
}

/**
 * 解析 URL 或查询串中的标准化 UTM 参数（只读、零 Cookie）。
 */
export function parseUtmParams(input = "") {
  let search = "";
  const raw = String(input ?? "").trim();
  if (raw) {
    if (raw.startsWith("?")) {
      search = raw;
    } else {
      try {
        const parsed = raw.startsWith("/")
          ? new URL(raw, DUMMY_ORIGIN)
          : new URL(raw);
        search = parsed.search;
      } catch {
        search = raw.includes("utm_") ? `?${raw.replace(/^\?/, "")}` : "";
      }
    }
  }

  const params = new URLSearchParams(search);
  const getVal = (key) => {
    const v = params.get(key);
    return v && v.trim() ? v.trim() : null;
  };

  const utmSource = getVal("utm_source");
  const utmMedium = getVal("utm_medium");

  return {
    utm_source: utmSource,
    utm_medium: utmMedium,
    utm_campaign: getVal("utm_campaign"),
    utm_content: getVal("utm_content"),
    utm_term: getVal("utm_term"),
    isValidSource: Boolean(utmSource && UTM_SOURCE_SET.has(utmSource.toLowerCase())),
    isValidMedium: Boolean(utmMedium && UTM_MEDIUM_SET.has(utmMedium.toLowerCase())),
  };
}

/**
 * 批量生成四大渠道（wechat / video / xhs / douyin）的标准化归因链接。
 */
export function buildChannelShareLinks(
  targetUrl,
  { medium = "daily", campaign = "", content = "", baseUrl = "" } = {},
) {
  const result = {};
  for (const source of UTM_SOURCES) {
    result[source] = {
      source,
      label: UTM_CHANNEL_LABELS[source],
      url: buildUtmUrl(targetUrl, {
        source,
        medium,
        campaign,
        content,
        baseUrl,
      }),
    };
  }
  return result;
}

/**
 * 读取当前浏览页 URL 查询参数中的 UTM 信息（零 Cookie / 零持久化）。
 */
export function readCurrentPageUtm(loc = globalThis.location) {
  return parseUtmParams(loc?.search || "");
}
