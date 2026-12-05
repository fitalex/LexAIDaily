#!/usr/bin/env node
/**
 * LexAIDaily Task B（08:10 CST）— 微信公众号草稿箱本机一键推送 CLI（LD-G4-02｜ADR-0007）
 *
 * 严格红线：
 *   1. 纯 Node 内置 fetch 调用 stable_token → material/add_material（→ 可选 media/uploadimg）→ draft/add；
 *   2. 严禁调用任何群发/发布接口（freepublish/*、message/mass/* 等）；
 *   3. 含本地分支落后防呆、main 已合并校验与 .local/wechat-draft-locks/ 幂等锁；
 *   4. AppID/AppSecret 尚未开通前支持 --dry-run（或 --allow-missing-creds-dry-run）完整校验。
 *
 * 用法：
 *   npm run wechat:draft -- --date=YYYY-MM-DD [--dry-run]
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { getLocalDateString } from "../../src/collectors/shared/adapters-ext.mjs";
import { exportDualLayer } from "../../src/export/dual-export.mjs";
import { baselineRelativePath, DEFAULT_REPO_ROOT } from "./illustration-v3.mjs";
import { convertToJpegForWechat, processWechatCover } from "./image-processor.mjs";

const __filename = fileURLToPath(import.meta.url);
const DEFAULT_WECHAT_API_ORIGIN = "https://api.weixin.qq.com";
const DEFAULT_WEB_BASE_URL = "https://lexaidaily.pages.dev";
const DEFAULT_AUTHOR = "LexAIDaily";

const ALLOWED_WECHAT_PATHS = new Set([
  "/cgi-bin/stable_token",
  "/cgi-bin/material/add_material",
  "/cgi-bin/media/uploadimg",
  "/cgi-bin/draft/add",
]);

const FORBIDDEN_WECHAT_PATH_RE =
  /(?:freepublish|message\/mass|\/mass\/send|\/mass\/sendall|\/mass\/preview|\/draft\/publish)/i;

function defaultExec(cmd, args, opts = {}) {
  return execFileSync(cmd, args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    ...opts,
  });
}

function sha256Text(text) {
  return createHash("sha256").update(String(text || ""), "utf8").digest("hex");
}

/**
 * Loads key=value pairs from `.env.local` / `.env` into a shallow copy of env
 * without overwriting already-exported process environment variables.
 */
export function loadLocalEnv(repoRoot = DEFAULT_REPO_ROOT, baseEnv = process.env) {
  const merged = { ...baseEnv };
  for (const filename of [".env.local", ".env"]) {
    const filePath = path.join(repoRoot, filename);
    if (!existsSync(filePath)) continue;
    const raw = readFileSync(filePath, "utf8");
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const eq = trimmed.indexOf("=");
      if (eq <= 0) continue;
      const k = trimmed.slice(0, eq).trim();
      const v = trimmed
        .slice(eq + 1)
        .trim()
        .replace(/^["']|["']$/g, "");
      if (!(k in merged) || !merged[k]) {
        merged[k] = v;
      }
    }
  }
  return merged;
}

export function redactSecrets(input, secrets = []) {
  let out = String(input ?? "");
  for (const s of secrets) {
    if (typeof s === "string" && s.length >= 4) {
      out = out.split(s).join("[REDACTED]");
    }
  }
  return out;
}

/**
 * Hard security guardrail: only allows stable_token, material/add_material, media/uploadimg, and draft/add.
 * Explicitly rejects any mass-publish or freepublish endpoint before any HTTP call occurs.
 */
export function assertAllowedWechatEndpoint(urlStr, { allowedOrigin = DEFAULT_WECHAT_API_ORIGIN } = {}) {
  let parsed;
  try {
    parsed = new URL(String(urlStr || ""));
  } catch {
    throw new Error(`非法微信 API URL：${urlStr}`);
  }
  const expectedOrigin = new URL(allowedOrigin).origin;
  if (parsed.origin !== expectedOrigin) {
    throw new Error(`拒绝访问非预期微信 API 域名：${parsed.origin}（期望 ${expectedOrigin}）`);
  }
  if (FORBIDDEN_WECHAT_PATH_RE.test(parsed.pathname)) {
    throw new Error(
      `红线拦截：严禁调用任何公众号群发或发布接口（${parsed.pathname}）`,
    );
  }
  if (!ALLOWED_WECHAT_PATHS.has(parsed.pathname)) {
    throw new Error(`拒绝未授权的微信 API 路径：${parsed.pathname}`);
  }
  return parsed.toString();
}

function truncateChars(text, maxChars, { ellipsis = "…" } = {}) {
  const cleaned = String(text || "")
    .replace(/[\r\n\t]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const chars = [...cleaned];
  if (chars.length <= maxChars) return cleaned;
  return `${chars.slice(0, Math.max(1, maxChars - ellipsis.length)).join("").trim()}${ellipsis}`;
}

export function extractWechatBodyHtml(fullHtml) {
  const raw = String(fullHtml || "");
  const bodyMatch = raw.match(/<body\b[^>]*>([\s\S]*?)<\/body>/i);
  const inner = (bodyMatch ? bodyMatch[1] : raw)
    .replace(/>\s+</g, "><")
    .trim();
  return inner;
}

export function stripHtmlToText(html) {
  return String(html || "")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Checks local git branch synchronization against `origin/main` and verifies whether
 * `data/bundles/${date}.json` is merged into `main`.
 */
export function checkBranchMergeStatus({
  repoRoot = DEFAULT_REPO_ROOT,
  date,
  skipGitCheck = false,
  autoPull = false,
  allowUnmerged = false,
  fetchOrigin = true,
  execImpl = defaultExec,
} = {}) {
  const bundleRelPath = `data/bundles/${date}.json`;
  const bundleAbsPath = path.join(repoRoot, bundleRelPath);

  if (skipGitCheck) {
    if (!existsSync(bundleAbsPath)) {
      return {
        ready: false,
        status: "pending_merge",
        reason: `未找到期次数据包：${bundleRelPath}`,
        bundleAbsPath,
      };
    }
    return { ready: true, status: "ready", bundleAbsPath, branch: "skipped-git-check" };
  }

  const branch = execImpl("git", ["branch", "--show-current"], { cwd: repoRoot }).trim();
  if (fetchOrigin) {
    execImpl("git", ["fetch", "origin", "main"], { cwd: repoRoot });
  }

  let behindCount = 0;
  try {
    const behindRaw = execImpl("git", ["rev-list", "--count", "HEAD..origin/main"], {
      cwd: repoRoot,
    }).trim();
    behindCount = Number(behindRaw) || 0;
  } catch {
    behindCount = 0;
  }

  if (behindCount > 0) {
    if (autoPull && branch === "main") {
      const dirty = execImpl("git", ["status", "--porcelain"], { cwd: repoRoot }).trim();
      if (dirty) {
        throw new Error(
          `本地工作区存在未提交改动且落后 origin/main ${behindCount} 个提交，拒绝自动 pull`,
        );
      }
      execImpl("git", ["pull", "--ff-only", "origin", "main"], { cwd: repoRoot });
    } else {
      throw new Error(
        `本地分支（${branch || "detached"}）落后 origin/main ${behindCount} 个提交，请先执行 git pull --ff-only origin main`,
      );
    }
  }

  if (!allowUnmerged) {
    let inOriginMain = false;
    try {
      const lsOut = execImpl("git", ["ls-tree", "-r", "--name-only", "origin/main", "--", bundleRelPath], {
        cwd: repoRoot,
      }).trim();
      inOriginMain = lsOut === bundleRelPath;
    } catch {
      inOriginMain = false;
    }
    if (!inOriginMain) {
      return {
        ready: false,
        status: "pending_merge",
        reason: `${date} 尚未合并进 origin/main（等待 Human 审校合并）`,
        branch,
        bundleAbsPath,
      };
    }
  }

  if (!existsSync(bundleAbsPath)) {
    return {
      ready: false,
      status: "pending_merge",
      reason: `本地缺少数据包 ${bundleRelPath}`,
      branch,
      bundleAbsPath,
    };
  }

  return { ready: true, status: "ready", branch, bundleAbsPath };
}

function acquireLockFile(lockPath, { nowMs = Date.now(), staleMs = 15 * 60 * 1000 } = {}) {
  mkdirSync(path.dirname(lockPath), { recursive: true });
  const payload = JSON.stringify({ pid: process.pid, acquiredAt: new Date(nowMs).toISOString() });
  try {
    writeFileSync(lockPath, payload, { flag: "wx", encoding: "utf8" });
    return () => {
      try {
        unlinkSync(lockPath);
      } catch {
        // ignore already removed
      }
    };
  } catch (err) {
    if (err?.code === "EEXIST") {
      try {
        const st = statSync(lockPath);
        if (nowMs - st.mtimeMs > staleMs) {
          unlinkSync(lockPath);
          writeFileSync(lockPath, payload, { flag: "wx", encoding: "utf8" });
          return () => {
            try {
              unlinkSync(lockPath);
            } catch {
              // ignore
            }
          };
        }
      } catch {
        // ignore stat race
      }
      throw new Error(`检测到正在执行的草稿推送锁（${lockPath}），跳过并发执行`);
    }
    throw err;
  }
}

export function createWechatClient({
  fetchImpl = globalThis.fetch,
  apiOrigin = DEFAULT_WECHAT_API_ORIGIN,
  timeoutMs = 20000,
  secrets = [],
} = {}) {
  if (typeof fetchImpl !== "function") {
    throw new Error("缺少可用的 fetch 实现");
  }

  async function safeWechatFetch(pathname, init = {}) {
    const fullUrl = assertAllowedWechatEndpoint(`${apiOrigin.replace(/\/+$/, "")}${pathname}`, {
      allowedOrigin: apiOrigin,
    });
    const res = await fetchImpl(fullUrl, {
      ...init,
      redirect: "error",
      signal: AbortSignal.timeout(timeoutMs),
    });
    const text = await res.text();
    let json;
    try {
      json = JSON.parse(text);
    } catch {
      throw new Error(
        `微信 API (${pathname}) 返回非 JSON 响应（HTTP ${res.status}）：${redactSecrets(text.slice(0, 200), secrets)}`,
      );
    }
    if (!res.ok) {
      throw new Error(
        `微信 API (${pathname}) HTTP ${res.status}：${redactSecrets(JSON.stringify(json), secrets)}`,
      );
    }
    if (typeof json?.errcode === "number" && json.errcode !== 0) {
      throw new Error(
        `微信 API (${pathname}) 业务错误 errcode=${json.errcode}: ${redactSecrets(json.errmsg || "", secrets)}`,
      );
    }
    return json;
  }

  return {
    async getStableToken({ appid, secret, forceRefresh = false }) {
      const data = await safeWechatFetch("/cgi-bin/stable_token", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          grant_type: "client_credential",
          appid,
          secret,
          force_refresh: Boolean(forceRefresh),
        }),
      });
      if (!data?.access_token) {
        throw new Error("微信 stable_token 响应缺少 access_token");
      }
      secrets.push(data.access_token);
      return data;
    },

    async uploadPermanentImage({ accessToken, filePath, filename = "cover.jpg", mimeType = "image/jpeg" }) {
      const buf = readFileSync(filePath);
      const form = new FormData();
      form.append("media", new Blob([buf], { type: mimeType }), filename);
      const qs = new URLSearchParams({ access_token: accessToken, type: "image" });
      const data = await safeWechatFetch(`/cgi-bin/material/add_material?${qs.toString()}`, {
        method: "POST",
        body: form,
      });
      if (!data?.media_id) {
        throw new Error("微信 material/add_material 响应缺少 media_id");
      }
      return data;
    },

    async uploadArticleImage({ accessToken, filePath, filename = "illustration.jpg", mimeType = "image/jpeg" }) {
      const buf = readFileSync(filePath);
      const form = new FormData();
      form.append("media", new Blob([buf], { type: mimeType }), filename);
      const qs = new URLSearchParams({ access_token: accessToken });
      const data = await safeWechatFetch(`/cgi-bin/media/uploadimg?${qs.toString()}`, {
        method: "POST",
        body: form,
      });
      if (!data?.url) {
        throw new Error("微信 media/uploadimg 响应缺少 url");
      }
      return data;
    },

    async addDraft({ accessToken, article }) {
      const qs = new URLSearchParams({ access_token: accessToken });
      const data = await safeWechatFetch(`/cgi-bin/draft/add?${qs.toString()}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ articles: [article] }),
      });
      if (!data?.media_id) {
        throw new Error("微信 draft/add 响应缺少 media_id");
      }
      return data;
    },
  };
}

function resolveLocalImageSrc(src, { repoRoot, htmlDir }) {
  const cleanSrc = String(src || "").trim();
  if (!cleanSrc || /^https?:\/\//i.test(cleanSrc) || /^data:/i.test(cleanSrc)) {
    return null;
  }
  if (cleanSrc.startsWith("/assets/")) {
    const p = path.join(repoRoot, "design", cleanSrc.slice(1));
    return existsSync(p) ? p : null;
  }
  const fromHtml = path.resolve(htmlDir, cleanSrc);
  if (existsSync(fromHtml)) return fromHtml;
  const fromIllus = path.join(repoRoot, "design", "assets", "illustrations", path.basename(cleanSrc));
  if (existsSync(fromIllus)) return fromIllus;
  return null;
}

function prepareCoverFileForUpload({ repoRoot, date, bundle, visuals, tmpDir, imageProcessor }) {
  const visualsCover = visuals?.cover?.path ? path.join(repoRoot, visuals.cover.path) : null;
  const defaultCover = path.join(repoRoot, "design", "assets", "covers", `${date}-wechat-cover.jpg`);
  const existingCover =
    (visualsCover && existsSync(visualsCover) && visualsCover) ||
    (existsSync(defaultCover) && defaultCover) ||
    null;

  if (existingCover) {
    const ext = path.extname(existingCover).toLowerCase();
    if (ext === ".jpg" || ext === ".jpeg" || ext === ".png") {
      return {
        coverPath: existingCover,
        mimeType: ext === ".png" ? "image/png" : "image/jpeg",
        filename: path.basename(existingCover),
        derivedFromBaseline: Boolean(visuals?.cover?.fallback),
      };
    }
    const convFn = imageProcessor?.convertToJpegForWechat || convertToJpegForWechat;
    const outJpg = path.join(tmpDir, `${date}-wechat-cover.jpg`);
    convFn({ inputPath: existingCover, outputPath: outJpg });
    return {
      coverPath: outJpg,
      mimeType: "image/jpeg",
      filename: `${date}-wechat-cover.jpg`,
      derivedFromBaseline: Boolean(visuals?.cover?.fallback),
    };
  }

  // Fallback: derive 900x383 JPEG cover from lead item's category baseline v3.0 WebP
  const lead = bundle.items.find((it) => it?.headline) || bundle.items[0];
  const baseAbs = path.join(repoRoot, baselineRelativePath(lead.category));
  if (!existsSync(baseAbs)) {
    throw new Error(`缺少封面图且未找到分类基准图：${baseAbs}`);
  }
  const derivedPath = path.join(tmpDir, `${date}-wechat-cover.jpg`);
  const coverFn = imageProcessor?.processWechatCover || processWechatCover;
  try {
    coverFn({ inputPath: baseAbs, outputPath: derivedPath, width: 900, height: 383 });
    return {
      coverPath: derivedPath,
      mimeType: "image/jpeg",
      filename: `${date}-wechat-cover.jpg`,
      derivedFromBaseline: true,
    };
  } catch (err) {
    // Allow dry-run without local Pillow/ffmpeg while reporting fallback metadata
    return {
      coverPath: baseAbs,
      mimeType: "image/webp",
      filename: path.basename(baseAbs),
      derivedFromBaseline: true,
      needsConversion: true,
      conversionWarning: String(err?.message || err),
    };
  }
}

export async function runWechatDraftSync({
  repoRoot = DEFAULT_REPO_ROOT,
  date = getLocalDateString(new Date().toISOString(), "Asia/Shanghai"),
  title = null,
  author = DEFAULT_AUTHOR,
  dryRun = false,
  allowMissingCredsDryRun = false,
  skipGitCheck = false,
  autoPull = false,
  allowUnmerged = false,
  force = false,
  fetchOrigin = true,
  uploadBodyImages = true,
  webBaseUrl = DEFAULT_WEB_BASE_URL,
  apiOrigin = DEFAULT_WECHAT_API_ORIGIN,
  lockDir = null,
  visualsDir = null,
  env = null,
  fetchImpl = globalThis.fetch,
  execImpl = defaultExec,
  imageProcessor = null,
  nowIso = new Date().toISOString(),
} = {}) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date || ""))) {
    throw new Error(`非法日期格式（要求 YYYY-MM-DD）：${date}`);
  }

  const resolvedEnv = env || loadLocalEnv(repoRoot, process.env);
  const effectiveLockDir = lockDir || path.join(repoRoot, ".local", "wechat-draft-locks");
  const effectiveVisualsDir = visualsDir || path.join(repoRoot, "data", "visuals");

  const branchCheck = checkBranchMergeStatus({
    repoRoot,
    date,
    skipGitCheck,
    autoPull,
    allowUnmerged,
    fetchOrigin,
    execImpl,
  });
  if (!branchCheck.ready) {
    return {
      status: branchCheck.status,
      date,
      reason: branchCheck.reason,
      dryRun: Boolean(dryRun),
      apiCalls: [],
    };
  }

  const appid = String(resolvedEnv.WECHAT_APPID || "").trim();
  const secret = String(resolvedEnv.WECHAT_APPSECRET || "").trim();
  let effectiveDryRun = Boolean(dryRun);
  let dryRunReason = dryRun ? "explicit_flag" : null;

  if (!effectiveDryRun && (!appid || !secret)) {
    if (allowMissingCredsDryRun) {
      effectiveDryRun = true;
      dryRunReason = "missing_wechat_credentials_auto_dry_run";
    } else {
      throw new Error(
        "缺少微信公众号凭据 WECHAT_APPID 或 WECHAT_APPSECRET（凭据未开通前请使用 --dry-run，或参考 docs/ops/WECHAT_DRAFT_AUTOMATION.md 配置）",
      );
    }
  }

  const receiptPath = path.join(effectiveLockDir, `${date}.pushed.json`);
  if (!effectiveDryRun && !force && existsSync(receiptPath)) {
    const receipt = JSON.parse(readFileSync(receiptPath, "utf8"));
    return {
      status: "already_pushed",
      date,
      dryRun: false,
      receipt,
      receiptPath,
      apiCalls: [],
    };
  }

  const lockPath = path.join(effectiveLockDir, `${date}.lock`);
  const releaseLock = effectiveDryRun ? () => {} : acquireLockFile(lockPath);
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), "lexai-wx-draft-"));

  try {
    const bundleRaw = readFileSync(branchCheck.bundleAbsPath, "utf8");
    const bundle = JSON.parse(bundleRaw);
    const bundleSha256 = sha256Text(bundleRaw);

    const visualsPath = path.join(effectiveVisualsDir, `${date}.json`);
    const visuals = existsSync(visualsPath)
      ? JSON.parse(readFileSync(visualsPath, "utf8"))
      : null;

    const exportOutDir = path.join(tmpDir, "export");
    const exportRes = exportDualLayer({
      bundlePaths: [branchCheck.bundleAbsPath],
      outDir: exportOutDir,
      approvedOnly: true,
      isPublic: true,
      webBaseUrl,
      emitApi: false,
      repoRoot,
      visualsDir: effectiveVisualsDir,
    });

    const wechatHtmlPath = path.join(exportOutDir, exportRes.editions[0].wechatHtml);
    const fullWechatHtml = readFileSync(wechatHtmlPath, "utf8");
    let contentHtml = extractWechatBodyHtml(fullWechatHtml);
    const plainChars = stripHtmlToText(contentHtml).length;
    if (plainChars >= 20_000) {
      throw new Error(`公众号正文纯文本字符数（${plainChars}）超出 20,000 上限`);
    }

    const leadItem = bundle.items.find((it) => it?.headline) || bundle.items[0];
    const resolvedTitle = truncateChars(
      title ||
        visuals?.selected_title ||
        visuals?.title_candidates?.find((c) => c.recommended)?.title ||
        visuals?.title_candidates?.[0]?.title ||
        `${date.slice(5)} 法律AI早报｜${leadItem.title}`,
      32,
    );
    const resolvedAuthor = truncateChars(author || DEFAULT_AUTHOR, 16, { ellipsis: "" });
    const resolvedDigest = truncateChars(bundle.meta.digest, 120);
    const contentSourceUrl = `${webBaseUrl.replace(/\/+$/, "")}/d/${date}`;

    const coverInfo = prepareCoverFileForUpload({
      repoRoot,
      date,
      bundle,
      visuals,
      tmpDir,
      imageProcessor,
    });

    const imgSrcMatches = [...contentHtml.matchAll(/<img\b[^>]*\bsrc="([^"]+)"[^>]*>/gi)].map(
      (m) => m[1],
    );
    const uniqueLocalImages = [];
    const seenSrc = new Set();
    for (const src of imgSrcMatches) {
      if (seenSrc.has(src)) continue;
      seenSrc.add(src);
      const localAbs = resolveLocalImageSrc(src, {
        repoRoot,
        htmlDir: path.dirname(wechatHtmlPath),
      });
      if (!localAbs) {
        throw new Error(`公众号正文包含无法在本地解析的图片路径（防裂图门禁）：${src}`);
      }
      uniqueLocalImages.push({ src, localAbs });
    }

    if (effectiveDryRun) {
      const dryPayload = {
        articles: [
          {
            title: resolvedTitle,
            author: resolvedAuthor,
            digest: resolvedDigest,
            content: contentHtml,
            content_source_url: contentSourceUrl,
            thumb_media_id: "<DRY_RUN_THUMB_MEDIA_ID>",
            need_open_comment: 0,
            only_fans_can_comment: 0,
          },
        ],
      };
      if (Buffer.byteLength(dryPayload.articles[0].content, "utf8") >= 1_000_000) {
        throw new Error("公众号正文 HTML 体积超过 1MB 上限");
      }
      return {
        status: "dry_run_ready",
        date,
        dryRun: true,
        dryRunReason,
        bundleSha256,
        cover: {
          filename: coverInfo.filename,
          mimeType: coverInfo.mimeType,
          derivedFromBaseline: coverInfo.derivedFromBaseline,
          ...(coverInfo.needsConversion ? { needsConversion: true } : {}),
        },
        bodyImagesCount: uniqueLocalImages.length,
        plaintextChars: plainChars,
        htmlBytes: Buffer.byteLength(contentHtml, "utf8"),
        payloadPreview: {
          ...dryPayload.articles[0],
          content: `[HTML ${contentHtml.length} chars / ${plainChars} visible chars]`,
        },
        payload: dryPayload,
        apiCalls: [],
      };
    }

    if (coverInfo.needsConversion) {
      throw new Error(
        `封面图需要转换为 JPEG 但本地缺少转换工具：${coverInfo.conversionWarning || coverInfo.coverPath}`,
      );
    }

    const secrets = [appid, secret];
    const apiCalls = [];
    const trackedFetch = async (url, init) => {
      apiCalls.push({ url: String(url).split("?")[0], method: init?.method || "GET" });
      return fetchImpl(url, init);
    };

    const client = createWechatClient({
      fetchImpl: trackedFetch,
      apiOrigin,
      secrets,
    });

    const tokenRes = await client.getStableToken({ appid, secret, forceRefresh: false });
    const accessToken = tokenRes.access_token;

    const coverRes = await client.uploadPermanentImage({
      accessToken,
      filePath: coverInfo.coverPath,
      filename: coverInfo.filename,
      mimeType: coverInfo.mimeType,
    });

    if (uploadBodyImages && uniqueLocalImages.length > 0) {
      const convFn = imageProcessor?.convertToJpegForWechat || convertToJpegForWechat;
      for (let i = 0; i < uniqueLocalImages.length; i += 1) {
        const entry = uniqueLocalImages[i];
        const jpgOut = path.join(tmpDir, `body-${i}-${path.basename(entry.localAbs, path.extname(entry.localAbs))}.jpg`);
        convFn({ inputPath: entry.localAbs, outputPath: jpgOut });
        const upRes = await client.uploadArticleImage({
          accessToken,
          filePath: jpgOut,
          filename: path.basename(jpgOut),
          mimeType: "image/jpeg",
        });
        contentHtml = contentHtml.split(`src="${entry.src}"`).join(`src="${upRes.url}"`);
      }
    }

    if (Buffer.byteLength(contentHtml, "utf8") >= 1_000_000) {
      throw new Error("公众号正文 HTML 体积超过 1MB 上限");
    }

    const article = {
      title: resolvedTitle,
      author: resolvedAuthor,
      digest: resolvedDigest,
      content: contentHtml,
      content_source_url: contentSourceUrl,
      thumb_media_id: coverRes.media_id,
      need_open_comment: 0,
      only_fans_can_comment: 0,
    };
    const draftRes = await client.addDraft({ accessToken, article });

    const receipt = {
      schema_version: "1.0",
      date,
      bundleSha256,
      title: resolvedTitle,
      author: resolvedAuthor,
      contentSourceUrl,
      thumbMediaId: coverRes.media_id,
      draftMediaId: draftRes.media_id,
      pushedAt: nowIso,
      dryRun: false,
    };
    mkdirSync(path.dirname(receiptPath), { recursive: true });
    writeFileSync(receiptPath, `${JSON.stringify(receipt, null, 2)}\n`, "utf8");

    return {
      status: "pushed",
      date,
      dryRun: false,
      receipt,
      receiptPath,
      apiCalls,
    };
  } finally {
    releaseLock();
    rmSync(tmpDir, { recursive: true, force: true });
  }
}

export function parseCliArgs(argv) {
  const args = {
    date: null,
    title: null,
    author: DEFAULT_AUTHOR,
    dryRun: false,
    allowMissingCredsDryRun: false,
    skipGitCheck: false,
    autoPull: false,
    allowUnmerged: false,
    force: false,
    noUploadBodyImages: false,
    webBaseUrl: DEFAULT_WEB_BASE_URL,
    json: false,
    help: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === "--help" || token === "-h") {
      args.help = true;
      continue;
    }
    const eq = token.indexOf("=");
    const key = eq === -1 ? token : token.slice(0, eq);
    const valFromEq = eq === -1 ? null : token.slice(eq + 1);
    const readVal = () => {
      const v = valFromEq === null ? argv[(i += 1)] : valFromEq;
      if (!v || v.startsWith("--")) throw new Error(`参数 ${key} 缺少取值`);
      return v;
    };

    if (key === "--date") args.date = readVal();
    else if (key === "--title") args.title = readVal();
    else if (key === "--author") args.author = readVal();
    else if (key === "--web-base-url") args.webBaseUrl = readVal();
    else if (key === "--dry-run") args.dryRun = true;
    else if (key === "--allow-missing-creds-dry-run") args.allowMissingCredsDryRun = true;
    else if (key === "--skip-git-check") args.skipGitCheck = true;
    else if (key === "--auto-pull") args.autoPull = true;
    else if (key === "--allow-unmerged") args.allowUnmerged = true;
    else if (key === "--force") args.force = true;
    else if (key === "--no-upload-body-images") args.noUploadBodyImages = true;
    else if (key === "--json") args.json = true;
    else throw new Error(`未知参数：${token}`);
  }
  return args;
}

async function runCli() {
  const args = parseCliArgs(process.argv.slice(2));
  if (args.help) {
    console.log(
      "用法：npm run wechat:draft -- --date=YYYY-MM-DD [--dry-run] [--allow-missing-creds-dry-run] [--auto-pull] [--skip-git-check] [--allow-unmerged] [--force] [--title <标题>] [--web-base-url <https://...>] [--json]",
    );
    return;
  }
  const date = args.date || getLocalDateString(new Date().toISOString(), "Asia/Shanghai");
  const res = await runWechatDraftSync({
    repoRoot: DEFAULT_REPO_ROOT,
    date,
    title: args.title,
    author: args.author,
    dryRun: args.dryRun,
    allowMissingCredsDryRun: args.allowMissingCredsDryRun,
    skipGitCheck: args.skipGitCheck,
    autoPull: args.autoPull,
    allowUnmerged: args.allowUnmerged,
    force: args.force,
    uploadBodyImages: !args.noUploadBodyImages,
    webBaseUrl: args.webBaseUrl,
  });

  if (args.json) {
    const safeOut = { ...res };
    if (safeOut.payload) {
      delete safeOut.payload; // Avoid dumping 40KB HTML twice when --json is passed
    }
    console.log(JSON.stringify(safeOut, null, 2));
  } else if (res.status === "pushed") {
    console.log(
      `[wechat:draft] status=pushed date=${res.date} draftMediaId=${res.receipt.draftMediaId} title="${res.receipt.title}"`,
    );
  } else if (res.status === "dry_run_ready") {
    console.log(
      `[wechat:draft] status=dry_run_ready date=${res.date} reason=${res.dryRunReason} title="${res.payloadPreview.title}" cover=${res.cover.filename} htmlBytes=${res.htmlBytes}`,
    );
  } else if (res.status === "already_pushed") {
    console.log(
      `[wechat:draft] status=already_pushed date=${res.date} draftMediaId=${res.receipt?.draftMediaId || "-"}`,
    );
  } else {
    console.log(`[wechat:draft] status=${res.status} date=${res.date} reason=${res.reason || ""}`);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  runCli().catch((err) => {
    console.error(`[wechat:draft] 失败：${err.message}`);
    process.exit(1);
  });
}
