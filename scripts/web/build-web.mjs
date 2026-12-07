#!/usr/bin/env node
/**
 * LexAIDaily 零构建静态站构建脚本（LD-G3-02｜Issue #72）
 *
 * 确定性汇总以下产物至输出目录（默认 dist/）：
 *   1. web/* 静态源码（index.html, styles.css, app.mjs, router.mjs, search.mjs, render.mjs, highlights.mjs, _redirects）
 *      注：根目录不输出 404.html，以保留 Cloudflare Pages 原生 SPA 回退（使 /d/* 返回 HTTP 200）；
 *      改为将 web/404.html 复制到 api/、data/、assets/ 子目录，确保缺失 API/数据/静态资源返回真实 HTTP 404。
 *   2. design/assets/illustrations/baseline-*-v3.webp 五类主题插画 -> dist/assets/illustrations/
 *   3. 基于 data/bundles/*.json 经 exportDualLayer 导出的 Web 数据包 -> dist/data/
 *   4. 基于 exportDualLayer 导出的静态只读终审端点 -> dist/api/v1/
 *   5. dist/build-manifest.json（含关键产物 SHA-256，支持确定性复现校验）
 *
 * 用法：
 *   node scripts/web/build-web.mjs [--in-dir data/bundles] [--out-dir dist] [--approved-only] [--public] [--skip-internal] [--web-base-url https://...]
 */
import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { exportDualLayer } from "../../src/export/dual-export.mjs";
import {
  hydrateIndexHtml,
  resolveAndSanitizeWebDataIllustrations,
  resolveCfAnalyticsToken,
  resolveSiteConfig,
} from "./site-build-config.mjs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
export const DEFAULT_REPO_ROOT = path.resolve(__dirname, "../..");

const STATIC_WEB_FILES = Object.freeze([
  "index.html",
  "styles.css",
  "app.mjs",
  "router.mjs",
  "search.mjs",
  "render.mjs",
  "highlights.mjs",
  "utm.mjs",
  "site-config.json",
  "_redirects",
]);

const SCOPED_404_DIRS = Object.freeze(["api", "data", "assets"]);

function sha256File(filePath) {
  return createHash("sha256").update(readFileSync(filePath)).digest("hex");
}

function copyDirJsonFiles(srcDir, dstDir) {
  mkdirSync(dstDir, { recursive: true });
  const copied = [];
  for (const name of readdirSync(srcDir).sort()) {
    if (!name.endsWith(".json")) continue;
    const src = path.join(srcDir, name);
    const dst = path.join(dstDir, name);
    copyFileSync(src, dst);
    copied.push(name);
  }
  return copied;
}

const PROTECTED_REPO_DIRS = new Set([
  ".git",
  ".github",
  "data",
  "design",
  "docs",
  "prompts",
  "schemas",
  "scripts",
  "skills",
  "src",
  "tests",
  "web",
]);

export function assertSafeOutDir(absOutDir, repoRoot = DEFAULT_REPO_ROOT) {
  const resolvedOut = path.resolve(absOutDir);
  const resolvedRoot = path.resolve(repoRoot);
  if (resolvedOut === path.parse(resolvedOut).root) {
    throw new Error(`拒绝使用文件系统根目录作为 --out-dir：${resolvedOut}`);
  }
  if (resolvedOut === resolvedRoot) {
    throw new Error(`拒绝使用仓库根目录作为 --out-dir：${resolvedOut}`);
  }
  if (resolvedRoot.startsWith(`${resolvedOut}${path.sep}`)) {
    throw new Error(`拒绝使用仓库祖先目录作为 --out-dir：${resolvedOut}`);
  }
  if (resolvedOut.startsWith(`${resolvedRoot}${path.sep}`)) {
    const rel = path.relative(resolvedRoot, resolvedOut);
    const topDir = rel.split(path.sep)[0];
    if (PROTECTED_REPO_DIRS.has(topDir)) {
      throw new Error(`拒绝覆盖仓库受保护源码/数据目录（${topDir}）：${resolvedOut}`);
    }
  }
  if (existsSync(resolvedOut)) {
    const lst = lstatSync(resolvedOut);
    if (lst.isFile() || lst.isSymbolicLink()) {
      throw new Error(`拒绝覆盖既有文件或符号链接：${resolvedOut}`);
    }
  }
}

export function buildWebSite({
  inDir = path.join(DEFAULT_REPO_ROOT, "data", "bundles"),
  outDir = path.join(DEFAULT_REPO_ROOT, "dist"),
  approvedOnly = false,
  isPublic = false,
  skipInternal = false,
  webBaseUrl = null,
  cfAnalyticsToken = null,
  siteConfigPath = null,
  siteConfig = null,
  env = {},
  repoRoot = DEFAULT_REPO_ROOT,
} = {}) {
  const absInDir = path.resolve(inDir);
  const absOutDir = path.resolve(outDir);
  assertSafeOutDir(absOutDir, repoRoot);
  const webSrcDir = path.join(repoRoot, "web");
  const assetsSrcDir = path.join(repoRoot, "design", "assets", "illustrations");

  const resolvedSiteConfig = resolveSiteConfig({
    webSrcDir,
    siteConfigPath,
    siteConfig,
    env,
  });
  const resolvedCfToken = resolveCfAnalyticsToken({
    cfAnalyticsToken,
    siteConfig: siteConfig || resolvedSiteConfig,
    env,
  });

  if (!existsSync(absInDir)) {
    throw new Error(`数据包输入目录不存在：${absInDir}`);
  }
  const bundleFiles = readdirSync(absInDir)
    .filter((f) => /^\d{4}-\d{2}-\d{2}\.json$/.test(f))
    .sort()
    .map((f) => path.join(absInDir, f));
  if (bundleFiles.length === 0) {
    throw new Error(`目录 ${absInDir} 中未找到 YYYY-MM-DD.json 日更数据包`);
  }

  // Stage exportDualLayer into an isolated temp directory first (fail-closed before touching outDir)
  const stageDir = mkdtempSync(path.join(os.tmpdir(), "lexai-build-web-"));
  try {
    const exportRes = exportDualLayer({
      bundlePaths: bundleFiles,
      outDir: stageDir,
      approvedOnly: Boolean(approvedOnly || isPublic),
      isPublic,
      skipInternal,
      webBaseUrl,
      emitApi: true,
      repoRoot,
    });

    // Clean and rebuild output directory deterministically
    rmSync(absOutDir, { recursive: true, force: true });
    mkdirSync(absOutDir, { recursive: true });

    // 1. Copy static web files (intentionally omitting root 404.html so Cloudflare Pages SPA fallback serves /d/* with HTTP 200)
    for (const file of STATIC_WEB_FILES) {
      const src = path.join(webSrcDir, file);
      if (!existsSync(src)) {
        throw new Error(`缺少静态站源文件：${src}`);
      }
      copyFileSync(src, path.join(absOutDir, file));
    }

    // 1b. Deterministic content-hash cache busting for CSS & ESM modules (prevents stale browser/WeChat/CDN mismatch)
    const cssVer = sha256File(path.join(absOutDir, "styles.css")).slice(0, 8);
    const routerVer = sha256File(path.join(absOutDir, "router.mjs")).slice(0, 8);
    const searchVer = sha256File(path.join(absOutDir, "search.mjs")).slice(0, 8);
    const renderVer = sha256File(path.join(absOutDir, "render.mjs")).slice(0, 8);
    const highlightsVer = sha256File(path.join(absOutDir, "highlights.mjs")).slice(0, 8);

    const outRenderPath = path.join(absOutDir, "render.mjs");
    writeFileSync(
      outRenderPath,
      readFileSync(outRenderPath, "utf8").replaceAll(`"./router.mjs"`, `"./router.mjs?v=${routerVer}"`),
      "utf8",
    );
    const outAppPath = path.join(absOutDir, "app.mjs");
    writeFileSync(
      outAppPath,
      readFileSync(outAppPath, "utf8")
        .replaceAll(`"./router.mjs"`, `"./router.mjs?v=${routerVer}"`)
        .replaceAll(`"./search.mjs"`, `"./search.mjs?v=${searchVer}"`)
        .replaceAll(`"./render.mjs"`, `"./render.mjs?v=${renderVer}"`)
        .replaceAll(`"./highlights.mjs"`, `"./highlights.mjs?v=${highlightsVer}"`),
      "utf8",
    );
    const appVer = sha256File(outAppPath).slice(0, 8);
    const outSiteConfigPath = path.join(absOutDir, "site-config.json");
    writeFileSync(
      outSiteConfigPath,
      `${JSON.stringify(resolvedSiteConfig, null, 2)}\n`,
      "utf8",
    );
    const outIndexPath = path.join(absOutDir, "index.html");
    writeFileSync(
      outIndexPath,
      hydrateIndexHtml({
        html: readFileSync(outIndexPath, "utf8"),
        cssVer,
        appVer,
        siteConfig: resolvedSiteConfig,
        cfAnalyticsToken: resolvedCfToken,
      }),
      "utf8",
    );

    // 2. Copy WebP/JPG illustrations
    const dstIllusDir = path.join(absOutDir, "assets", "illustrations");
    mkdirSync(dstIllusDir, { recursive: true });
    const illustrationFiles = readdirSync(assetsSrcDir)
      .filter((f) => /\.(webp|jpe?g)$/i.test(f))
      .sort();
    for (const file of illustrationFiles) {
      copyFileSync(path.join(assetsSrcDir, file), path.join(dstIllusDir, file));
    }

    // 3. Copy Web JSON data -> dist/data/ & resolve/prune v3.0 item illustrations (zero 404)
    const dstDataDir = path.join(absOutDir, "data");
    const dataFiles = copyDirJsonFiles(
      path.join(stageDir, "web"),
      dstDataDir,
    );
    const illustrationStats = resolveAndSanitizeWebDataIllustrations({
      dataDir: dstDataDir,
      dataFiles,
      copiedIllustrations: illustrationFiles,
    });

    // 4. Copy static read-only approved API v1 -> dist/api/v1/
    const apiV1Out = path.join(absOutDir, "api", "v1");
    mkdirSync(apiV1Out, { recursive: true });
    copyFileSync(
      path.join(stageDir, "api", "v1", "approved-index.json"),
      path.join(apiV1Out, "approved-index.json"),
    );
    const apiEditions = copyDirJsonFiles(
      path.join(stageDir, "api", "v1", "editions"),
      path.join(apiV1Out, "editions"),
    );

    // 4b. Place scoped 404.html under api/, data/, assets/ per Cloudflare Pages Serving Pages docs
    // so missing API/data/asset requests return real HTTP 404 without disabling root SPA fallback for /d/*.
    const src404 = path.join(webSrcDir, "404.html");
    if (!existsSync(src404)) {
      throw new Error(`缺少自定义 404 页面源文件：${src404}`);
    }
    const scoped404Files = [];
    for (const subDir of SCOPED_404_DIRS) {
      const dstSubDir = path.join(absOutDir, subDir);
      mkdirSync(dstSubDir, { recursive: true });
      copyFileSync(src404, path.join(dstSubDir, "404.html"));
      scoped404Files.push(`${subDir}/404.html`);
    }

    const manifest = {
      schema_version: "1.0",
      public_mode: Boolean(isPublic),
      approved_only: Boolean(approvedOnly || isPublic),
      analytics_enabled: Boolean(resolvedCfToken),
      editions_count: exportRes.editions.length,
      static_files: [...STATIC_WEB_FILES],
      scoped_404_files: scoped404Files,
      illustrations: illustrationFiles,
      illustration_stats: illustrationStats,
      data_files: dataFiles,
      api_editions: apiEditions,
      hashes: {
        indexHtmlSha256: sha256File(path.join(absOutDir, "index.html")),
        stylesCssSha256: sha256File(path.join(absOutDir, "styles.css")),
        editionsIndexSha256: sha256File(path.join(absOutDir, "data", "editions-index.json")),
        approvedIndexSha256: sha256File(path.join(apiV1Out, "approved-index.json")),
      },
    };
    const manifestPath = path.join(absOutDir, "build-manifest.json");
    writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");

    return { outDir: absOutDir, manifest, manifestPath };
  } finally {
    rmSync(stageDir, { recursive: true, force: true });
  }
}

export function parseCliArgs(argv) {
  const args = {
    inDir: null,
    outDir: null,
    approvedOnly: false,
    isPublic: false,
    skipInternal: false,
    webBaseUrl: null,
    cfAnalyticsToken: null,
    siteConfigPath: null,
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
      token === "--in-dir" ||
      token === "--out-dir" ||
      token === "--web-base-url" ||
      token === "--cf-analytics-token" ||
      token === "--site-config"
    ) {
      const val = argv[(i += 1)];
      if (!val || val.startsWith("--")) {
        throw new Error(`参数 ${token} 缺少取值`);
      }
      if (token === "--in-dir") args.inDir = val;
      if (token === "--out-dir") args.outDir = val;
      if (token === "--web-base-url") args.webBaseUrl = val;
      if (token === "--cf-analytics-token") args.cfAnalyticsToken = val;
      if (token === "--site-config") args.siteConfigPath = val;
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
      "用法：node scripts/web/build-web.mjs [--in-dir data/bundles] [--out-dir dist] [--approved-only] [--public] [--skip-internal] [--web-base-url https://...] [--cf-analytics-token <token>] [--site-config <path>]",
    );
    return;
  }
  const effectiveWebBaseUrl =
    args.webBaseUrl || (args.isPublic ? process.env.LEXAI_WEB_BASE_URL || null : null);
  const res = buildWebSite({
    inDir: args.inDir
      ? path.resolve(process.cwd(), args.inDir)
      : path.join(DEFAULT_REPO_ROOT, "data", "bundles"),
    outDir: args.outDir
      ? path.resolve(process.cwd(), args.outDir)
      : path.join(DEFAULT_REPO_ROOT, "dist"),
    approvedOnly: args.approvedOnly,
    isPublic: args.isPublic,
    skipInternal: args.skipInternal,
    webBaseUrl: effectiveWebBaseUrl,
    cfAnalyticsToken: args.cfAnalyticsToken,
    siteConfigPath: args.siteConfigPath
      ? path.resolve(process.cwd(), args.siteConfigPath)
      : null,
    env: process.env,
  });
  console.log(
    `[build:web] built=${res.outDir} | editions=${res.manifest.editions_count} | analytics=${res.manifest.analytics_enabled} | editionsIndexSha256=${res.manifest.hashes.editionsIndexSha256.slice(0, 12)} | approvedIndexSha256=${res.manifest.hashes.approvedIndexSha256.slice(0, 12)}`,
  );
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  try {
    runCli();
  } catch (err) {
    console.error(`[build:web] 失败：${err.message}`);
    process.exit(1);
  }
}
