/**
 * LexAIDaily 静态站构建配置、Cloudflare Web Analytics 零 Cookie 注入与配图回退修复（LD-G4-03）
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const SOCIAL_KEYS = Object.freeze(["wechat", "video", "xiaohongshu", "douyin"]);

const CATEGORY_SLUG_MAP = Object.freeze({
  监管与合规: "regulation",
  模型与技术: "models",
  实务与工具: "practice",
  判例与学术: "cases",
  行业与资本: "industry",
});

const VALID_CF_TOKEN_RE = /^[a-zA-Z0-9_-]{8,128}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const DEFAULT_SITE_CONFIG = Object.freeze({
  schema_version: "1.0",
  social: {
    wechat: { label: "微信公众号", url: "", handle: "", hint: "微信公众号链接待配置" },
    video: { label: "微信视频号", url: "", handle: "", hint: "微信视频号主页待配置" },
    xiaohongshu: { label: "小红书", url: "", handle: "", hint: "小红书主页链接待配置" },
    douyin: { label: "抖音", url: "", handle: "", hint: "抖音主页链接待配置" },
  },
  cooperation: {
    enabled: true,
    label: "内训·合作",
    title: "律所 AI 内训 / 咨询合作",
    url: "",
    email: "",
    note: "面向律所与企业法务提供 AI 工作流内训与合规咨询，联系入口待配置。",
  },
});

function escapeHtmlAttr(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function escapeHtmlText(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

export function safeJsonForScriptTag(obj) {
  return JSON.stringify(obj)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

export function validateOptionalHttpsUrl(rawUrl, label) {
  if (rawUrl === undefined || rawUrl === null) return "";
  const trimmed = String(rawUrl).trim();
  if (!trimmed) return "";
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(`${label} 不是合法 URL：${trimmed}`);
  }
  if (parsed.protocol !== "https:") {
    throw new Error(`${label} 必须使用 https:// 协议：${trimmed}`);
  }
  if (parsed.username || parsed.password) {
    throw new Error(`${label} 禁止包含凭据：${trimmed}`);
  }
  const host = parsed.hostname.toLowerCase().replace(/\.+$/, "");
  if (!host || host === "localhost" || host === "aihot.news" || host.endsWith(".aihot.news")) {
    throw new Error(`${label} 禁止使用本地或受限域名：${host}`);
  }
  return parsed.toString();
}

export function validateCfAnalyticsToken(rawToken) {
  if (rawToken === undefined || rawToken === null) return null;
  const trimmed = String(rawToken).trim();
  if (!trimmed) return null;
  if (!VALID_CF_TOKEN_RE.test(trimmed)) {
    throw new Error(
      "Cloudflare Web Analytics Token 格式非法（仅允许 8–128 位字母、数字、下划线或连字符）",
    );
  }
  return trimmed;
}

export function resolveSiteConfig({
  webSrcDir,
  siteConfigPath = null,
  siteConfig = null,
  env = {},
} = {}) {
  const merged = structuredClone(DEFAULT_SITE_CONFIG);
  let loadedToken = null;

  const cfgPath = siteConfigPath
    ? path.resolve(siteConfigPath)
    : webSrcDir
      ? path.join(webSrcDir, "site-config.json")
      : null;

  const mergeLayer = (layer) => {
    if (!layer || typeof layer !== "object") return;
    if (layer.analytics && typeof layer.analytics === "object" && layer.analytics.token !== undefined) {
      loadedToken = String(layer.analytics.token ?? "").trim();
    }
    if (layer.social && typeof layer.social === "object") {
      for (const key of SOCIAL_KEYS) {
        const src = layer.social[key];
        if (!src || typeof src !== "object") continue;
        if (src.label !== undefined) merged.social[key].label = String(src.label).trim() || merged.social[key].label;
        if (src.url !== undefined) merged.social[key].url = String(src.url ?? "").trim();
        if (src.handle !== undefined) merged.social[key].handle = String(src.handle ?? "").trim();
        if (src.hint !== undefined) merged.social[key].hint = String(src.hint ?? "").trim();
      }
    }
    if (layer.cooperation && typeof layer.cooperation === "object") {
      const c = layer.cooperation;
      if (typeof c.enabled === "boolean") merged.cooperation.enabled = c.enabled;
      if (c.label !== undefined) merged.cooperation.label = String(c.label).trim() || merged.cooperation.label;
      if (c.title !== undefined) merged.cooperation.title = String(c.title).trim() || merged.cooperation.title;
      if (c.url !== undefined) merged.cooperation.url = String(c.url ?? "").trim();
      if (c.email !== undefined) merged.cooperation.email = String(c.email ?? "").trim();
      if (c.note !== undefined) merged.cooperation.note = String(c.note ?? "").trim();
    }
  };

  if (cfgPath && existsSync(cfgPath)) {
    mergeLayer(JSON.parse(readFileSync(cfgPath, "utf8")));
  }

  if (env && typeof env.LEXAI_SITE_CONFIG_JSON === "string" && env.LEXAI_SITE_CONFIG_JSON.trim()) {
    mergeLayer(JSON.parse(env.LEXAI_SITE_CONFIG_JSON));
  }

  if (siteConfig) {
    mergeLayer(siteConfig);
  }

  const envSocialMap = {
    wechat: ["LEXAI_SOCIAL_WECHAT_URL", "LEXAI_SOCIAL_WECHAT_HANDLE"],
    video: ["LEXAI_SOCIAL_VIDEO_URL", "LEXAI_SOCIAL_VIDEO_HANDLE"],
    xiaohongshu: ["LEXAI_SOCIAL_XHS_URL", "LEXAI_SOCIAL_XHS_HANDLE"],
    douyin: ["LEXAI_SOCIAL_DOUYIN_URL", "LEXAI_SOCIAL_DOUYIN_HANDLE"],
  };
  for (const [key, [urlEnv, handleEnv]] of Object.entries(envSocialMap)) {
    if (typeof env?.[urlEnv] === "string" && env[urlEnv].trim()) {
      merged.social[key].url = env[urlEnv].trim();
    }
    if (typeof env?.[handleEnv] === "string" && env[handleEnv].trim()) {
      merged.social[key].handle = env[handleEnv].trim();
    }
  }

  if (typeof env?.LEXAI_COOPERATION_ENABLED === "string" && env.LEXAI_COOPERATION_ENABLED.trim()) {
    const flag = env.LEXAI_COOPERATION_ENABLED.trim().toLowerCase();
    if (flag === "false" || flag === "0") merged.cooperation.enabled = false;
    else if (flag === "true" || flag === "1") merged.cooperation.enabled = true;
  }
  if (typeof env?.LEXAI_COOPERATION_URL === "string" && env.LEXAI_COOPERATION_URL.trim()) {
    merged.cooperation.url = env.LEXAI_COOPERATION_URL.trim();
  }
  if (typeof env?.LEXAI_COOPERATION_EMAIL === "string" && env.LEXAI_COOPERATION_EMAIL.trim()) {
    merged.cooperation.email = env.LEXAI_COOPERATION_EMAIL.trim();
  }
  if (typeof env?.LEXAI_COOPERATION_NOTE === "string" && env.LEXAI_COOPERATION_NOTE.trim()) {
    merged.cooperation.note = env.LEXAI_COOPERATION_NOTE.trim();
  }
  if (typeof env?.LEXAI_COOPERATION_LABEL === "string" && env.LEXAI_COOPERATION_LABEL.trim()) {
    merged.cooperation.label = env.LEXAI_COOPERATION_LABEL.trim();
  }
  if (typeof env?.LEXAI_COOPERATION_TITLE === "string" && env.LEXAI_COOPERATION_TITLE.trim()) {
    merged.cooperation.title = env.LEXAI_COOPERATION_TITLE.trim();
  }

  for (const key of SOCIAL_KEYS) {
    merged.social[key].url = validateOptionalHttpsUrl(
      merged.social[key].url,
      `social.${key}.url`,
    );
  }
  merged.cooperation.url = validateOptionalHttpsUrl(
    merged.cooperation.url,
    "cooperation.url",
  );
  if (merged.cooperation.email && !EMAIL_RE.test(merged.cooperation.email)) {
    throw new Error(`cooperation.email 格式非法：${merged.cooperation.email}`);
  }

  Object.defineProperty(merged, "_analyticsToken", {
    value: loadedToken,
    enumerable: false,
  });

  return merged;
}

export function resolveCfAnalyticsToken({
  cfAnalyticsToken = null,
  siteConfig = null,
  env = {},
} = {}) {
  const candidate =
    cfAnalyticsToken ??
    siteConfig?.analytics?.token ??
    siteConfig?._analyticsToken ??
    env?.LEXAI_CF_ANALYTICS_TOKEN ??
    env?.CF_WEB_ANALYTICS_TOKEN ??
    null;
  return validateCfAnalyticsToken(candidate);
}

export function buildCfBeaconScriptTag(token) {
  const cleanToken = validateCfAnalyticsToken(token);
  if (!cleanToken) return "";
  const payload = JSON.stringify({ token: cleanToken, spa: true });
  return `  <script defer src="https://static.cloudflareinsights.com/beacon.min.js" data-cf-beacon='${payload}'></script>\n`;
}

function hydrateSocialLinkTag(html, channel, entry) {
  const re = new RegExp(
    `(<a\\b[^>]*data-social-channel="${channel}"[^>]*>)`,
    "i",
  );
  return html.replace(re, (openTag) => {
    let next = openTag;
    const label = entry.label || channel;
    if (entry.url) {
      next = next
        .replace(/\bhref="[^"]*"/i, `href="${escapeHtmlAttr(entry.url)}"`)
        .replace(/\s*data-social-toast="[^"]*"/gi, "");
      if (!/\btarget="/i.test(next)) {
        next = next.replace(/>$/, ` target="_blank" rel="noopener noreferrer">`);
      }
      const titleText = entry.handle ? `${label}：${entry.handle}` : label;
      next = next.replace(/\btitle="[^"]*"/i, `title="${escapeHtmlAttr(titleText)}"`);
    } else if (entry.handle || entry.hint) {
      const msg = entry.handle ? `${label}：${entry.handle}` : entry.hint;
      next = next
        .replace(/\bdata-social-toast="[^"]*"/i, `data-social-toast="${escapeHtmlAttr(msg)}"`)
        .replace(/\btitle="[^"]*"/i, `title="${escapeHtmlAttr(msg)}"`);
    }
    return next;
  });
}

export function hydrateIndexHtml({
  html,
  cssVer,
  appVer,
  siteConfig,
  cfAnalyticsToken = null,
}) {
  let out = String(html)
    .replace(`href="/styles.css"`, `href="/styles.css?v=${cssVer}"`)
    .replace(`src="/app.mjs"`, `src="/app.mjs?v=${appVer}"`);

  if (siteConfig) {
    for (const key of SOCIAL_KEYS) {
      const entry = siteConfig.social?.[key];
      if (entry) {
        out = hydrateSocialLinkTag(out, key, entry);
      }
    }

    const coop = siteConfig.cooperation || {};
    if (coop.enabled === false) {
      out = out.replace(
        /<div class="cooperation-wrap" id="cooperationWrap">/i,
        `<div class="cooperation-wrap" id="cooperationWrap" hidden>`,
      );
    } else {
      if (coop.label) {
        out = out.replace(
          /(<a\b[^>]*id="coopEntryBtn"[^>]*>)[^<]*(<\/a>)/i,
          `$1${escapeHtmlText(coop.label)}$2`,
        );
      }
      if (coop.url && !coop.email) {
        out = out.replace(/(<a\b[^>]*id="coopEntryBtn"[^>]*>)/i, (tag) =>
          tag
            .replace(/\bhref="[^"]*"/i, `href="${escapeHtmlAttr(coop.url)}"`)
            .replace(/>$/, ` target="_blank" rel="noopener noreferrer">`),
        );
      }
      if (coop.title) {
        out = out.replace(
          /(<span id="coopPopTitle">)[^<]*(<\/span>)/i,
          `$1${escapeHtmlText(coop.title)}$2`,
        );
      }
      if (coop.note) {
        out = out.replace(
          /(<p class="coop-pop-note" id="coopPopNote">)[^<]*(<\/p>)/i,
          `$1${escapeHtmlText(coop.note)}$2`,
        );
      }
      const actionLinks = [];
      if (coop.url) {
        actionLinks.push(
          `<a class="coop-pop-link" href="${escapeHtmlAttr(coop.url)}" target="_blank" rel="noopener noreferrer">前往合作预约 ↗</a>`,
        );
      }
      if (coop.email) {
        actionLinks.push(
          `<a class="coop-pop-link" href="mailto:${escapeHtmlAttr(coop.email)}">邮件联系：${escapeHtmlText(coop.email)}</a>`,
        );
      }
      if (actionLinks.length > 0) {
        out = out.replace(
          /(<div class="coop-pop-actions" id="coopPopActions">)[^<]*(<\/div>)/i,
          `$1${actionLinks.join("")}$2`,
        );
      }
    }

    const publicPayload = {
      schema_version: "1.0",
      social: siteConfig.social,
      cooperation: siteConfig.cooperation,
    };
    const configScript = `  <script id="lexaiSiteConfig" type="application/json">${safeJsonForScriptTag(publicPayload)}</script>\n`;
    out = out.replace(
      /(  <script type="module" src="\/app\.mjs)/,
      `${configScript}$1`,
    );
  }

  const beaconTag = buildCfBeaconScriptTag(cfAnalyticsToken);
  if (beaconTag) {
    out = out.replace("</head>", `${beaconTag}</head>`);
  }

  return out;
}

const IMAGE_EXTENSIONS = [".webp", ".jpg", ".jpeg"];

function findPerItemIllustrationFile(copiedSet, datePrefix, slug, itemId) {
  if (!datePrefix || !slug || !itemId) return null;
  for (const ext of IMAGE_EXTENSIONS) {
    const candidate = `${datePrefix}-${slug}-${itemId}${ext}`;
    if (copiedSet.has(candidate)) return candidate;
  }
  return null;
}

function findAnyDateItemIllustrationFile(copiedSet, slug, itemId) {
  if (!slug || !itemId) return null;
  const suffix = `-${slug}-${itemId}`;
  for (const file of [...copiedSet].sort()) {
    for (const ext of IMAGE_EXTENSIONS) {
      if (file.endsWith(`${suffix}${ext}`) && /^\d{4}-\d{2}-\d{2}-/.test(file)) {
        return file;
      }
    }
  }
  return null;
}

function resolveEditionItemsIllustrations(
  items,
  { editionDate, isWeekly, copiedSet, itemImageById },
) {
  let customBound = 0;
  let repairedMissing = 0;
  let changed = false;

  for (const item of Array.isArray(items) ? items : []) {
    if (!item || typeof item !== "object") continue;
    const slug = CATEGORY_SLUG_MAP[item.category] || "regulation";
    const baselineUrl = `/assets/illustrations/baseline-${slug}-v3.webp`;

    if (typeof item.imageUrl === "string" && item.imageUrl.trim()) {
      const trimmed = item.imageUrl.trim();
      if (trimmed.startsWith("/assets/illustrations/")) {
        const base = path.posix.basename(trimmed);
        if (!copiedSet.has(base)) {
          item.imageUrl = baselineUrl;
          repairedMissing += 1;
          changed = true;
        } else if (trimmed !== baselineUrl && item.id) {
          itemImageById.set(item.id, trimmed);
        }
      }
      continue;
    }

    let matchedFile = null;
    if (!isWeekly) {
      matchedFile =
        findPerItemIllustrationFile(copiedSet, editionDate, slug, item.id) ||
        findPerItemIllustrationFile(copiedSet, item.date, slug, item.id);
    } else if (item.id && itemImageById.has(item.id)) {
      item.imageUrl = itemImageById.get(item.id);
      customBound += 1;
      changed = true;
      continue;
    } else {
      matchedFile = findAnyDateItemIllustrationFile(copiedSet, slug, item.id);
    }

    if (matchedFile) {
      const url = `/assets/illustrations/${matchedFile}`;
      item.imageUrl = url;
      if (item.id) itemImageById.set(item.id, url);
      customBound += 1;
      changed = true;
    }
  }

  return { customBound, repairedMissing, changed };
}

/**
 * 构建期解析并校准 dist/data/*.json 与 dist/data/editions-index.json 配图引用：
 *   - 发现 design/assets/illustrations/YYYY-MM-DD-{slug}-{item_id}.webp 时自动绑定 item.imageUrl；
 *   - 若历史配图已被 LD-G4-02 周度清理移除但 JSON 仍残留失效路径，自动回退至 baseline-{slug}-v3.webp，保证零 404。
 */
export function resolveAndSanitizeWebDataIllustrations({
  dataDir,
  dataFiles = [],
  copiedIllustrations = [],
}) {
  const copiedSet = new Set(copiedIllustrations);
  const itemImageById = new Map();
  let customBound = 0;
  let repairedMissing = 0;

  const dailyFiles = dataFiles
    .filter((f) => /^\d{4}-\d{2}-\d{2}\.json$/.test(f))
    .sort();

  for (const file of dailyFiles) {
    const fullPath = path.join(dataDir, file);
    const parsed = JSON.parse(readFileSync(fullPath, "utf8"));
    const res = resolveEditionItemsIllustrations(parsed.items, {
      editionDate: parsed.date || file.replace(/\.json$/, ""),
      isWeekly: false,
      copiedSet,
      itemImageById,
    });
    customBound += res.customBound;
    repairedMissing += res.repairedMissing;
    if (res.changed) {
      writeFileSync(fullPath, `${JSON.stringify(parsed, null, 2)}\n`, "utf8");
    }
  }

  const indexPath = path.join(dataDir, "editions-index.json");
  if (existsSync(indexPath)) {
    const indexParsed = JSON.parse(readFileSync(indexPath, "utf8"));
    let indexChanged = false;
    const editions = indexParsed?.editions || {};
    const orderedKeys = [
      ...(Array.isArray(indexParsed?.recent_keys) ? indexParsed.recent_keys : []),
      ...(Array.isArray(indexParsed?.weekly_archive_keys) ? indexParsed.weekly_archive_keys : []),
    ];
    for (const k of Object.keys(editions)) {
      if (!orderedKeys.includes(k)) orderedKeys.push(k);
    }

    for (const key of orderedKeys) {
      const ed = editions[key];
      if (!ed || !Array.isArray(ed.items)) continue;
      const res = resolveEditionItemsIllustrations(ed.items, {
        editionDate: ed.date || key,
        isWeekly: Boolean(ed.isWeekly),
        copiedSet,
        itemImageById,
      });
      customBound += res.customBound;
      repairedMissing += res.repairedMissing;
      if (res.changed) indexChanged = true;
    }

    if (indexChanged) {
      writeFileSync(indexPath, `${JSON.stringify(indexParsed, null, 2)}\n`, "utf8");
    }
  }

  return {
    custom_bound: customBound,
    pruned_fallbacks: repairedMissing,
  };
}
