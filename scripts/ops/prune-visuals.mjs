#!/usr/bin/env node
/**
 * LexAIDaily 周度非精选配图清理 CLI（每周五 22:30 CST｜LD-G4-02｜ADR-0007）
 *
 * 读取 data/notebook-picks.json 精选白名单：
 *   1. 保留每周精选沉淀资讯的配图及 5 张 baseline-{category_slug}-v3.webp 基准图；
 *   2. 删除其余非精选历史资讯配图；
 *   3. 同步将 data/visuals/*.json 中对应条目的 imageUrl 清理或回退指向 baseline-{category_slug}-v3.webp，
 *      并同步更新 design/ASSETS.md 台账（零 404 裂图、防止 Git 仓库膨胀）。
 *
 * 用法：
 *   npm run visuals:prune -- [--dry-run] [--up-to-window] [--date YYYY-MM-DD] [--fallback-mode baseline|clear]
 */
import {
  existsSync,
  readdirSync,
  readFileSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { getLocalDateString } from "../../src/collectors/shared/adapters-ext.mjs";
import { computeWeeklyWindow } from "../export/weekly-notebook-pack.mjs";
import { removeAssetRecordsByPaths } from "./assets-ledger.mjs";
import {
  baselineRelativePath,
  baselineWebUrl,
  CATEGORY_TO_SLUG,
  DEFAULT_REPO_ROOT,
  sanitizeItemIdForFilename,
  shiftDateString,
  SLUG_TO_CATEGORY,
} from "./illustration-v3.mjs";

const __filename = fileURLToPath(import.meta.url);
const DATED_ILLUSTRATION_RE =
  /^(\d{4}-\d{2}-\d{2})-(regulation|models|practice|cases|industry)-(.+)\.webp$/;
const BASELINE_FILE_RE = /^baseline-(regulation|models|practice|cases|industry)-v3\.webp$/;

/**
 * Loads curated allowlist item IDs from `data/notebook-picks.json` (and optionally
 * `headline === true` items from approved non-internal bundles when `includeHeadlines` is enabled).
 */
export function loadRetentionAllowlist({
  repoRoot = DEFAULT_REPO_ROOT,
  picksPath = null,
  bundlesDir = null,
  includeHeadlines = false,
  weekKey = null,
} = {}) {
  const resolvedPicksPath = picksPath || path.join(repoRoot, "data", "notebook-picks.json");
  const rawPicks = existsSync(resolvedPicksPath)
    ? JSON.parse(readFileSync(resolvedPicksPath, "utf8"))
    : { weeks: {} };

  const allowedIds = new Set();
  const normalizedAllowedIds = new Set();
  const addId = (rawId) => {
    const id = String(rawId || "").trim();
    if (!id) return;
    allowedIds.add(id);
    try {
      normalizedAllowedIds.add(sanitizeItemIdForFilename(id));
    } catch {
      // ignore empty sanitized id
    }
  };

  if (Array.isArray(rawPicks?.item_ids)) {
    rawPicks.item_ids.forEach(addId);
  }
  const weeks = rawPicks?.weeks && typeof rawPicks.weeks === "object" ? rawPicks.weeks : {};
  for (const [wk, entry] of Object.entries(weeks)) {
    if (weekKey && wk !== weekKey) continue;
    if (Array.isArray(entry?.item_ids)) {
      entry.item_ids.forEach(addId);
    }
  }

  if (includeHeadlines) {
    const resolvedBundlesDir = bundlesDir || path.join(repoRoot, "data", "bundles");
    if (existsSync(resolvedBundlesDir)) {
      for (const file of readdirSync(resolvedBundlesDir).filter((f) => /^\d{4}-\d{2}-\d{2}\.json$/.test(f))) {
        const bundle = JSON.parse(readFileSync(path.join(resolvedBundlesDir, file), "utf8"));
        if (bundle?.meta?.internal === true) continue;
        for (const item of Array.isArray(bundle?.items) ? bundle.items : []) {
          if (item?.review_status === "approved" && item?.headline === true) {
            addId(item.id);
          }
        }
      }
    }
  }

  return {
    picksPath: resolvedPicksPath,
    allowedIds,
    normalizedAllowedIds,
  };
}

function isAllowedIllustration(itemId, allowlist) {
  if (allowlist.allowedIds.has(itemId)) return true;
  try {
    return allowlist.normalizedAllowedIds.has(sanitizeItemIdForFilename(itemId));
  } catch {
    return false;
  }
}

export function pruneNonCuratedVisuals({
  repoRoot = DEFAULT_REPO_ROOT,
  picksPath = null,
  illustrationsDir = null,
  visualsDir = null,
  bundlesDir = null,
  assetsFilePath = null,
  includeHeadlines = false,
  beforeDate = null,
  fallbackMode = "baseline",
  dryRun = false,
  nowIso = new Date().toISOString(),
} = {}) {
  if (fallbackMode !== "baseline" && fallbackMode !== "clear") {
    throw new Error(`非法 fallbackMode "${fallbackMode}"，必须为 baseline 或 clear`);
  }

  const effectiveIllusDir =
    illustrationsDir || path.join(repoRoot, "design", "assets", "illustrations");
  const effectiveVisualsDir = visualsDir || path.join(repoRoot, "data", "visuals");

  const allowlist = loadRetentionAllowlist({
    repoRoot,
    picksPath,
    bundlesDir,
    includeHeadlines,
  });

  const keptBaselines = [];
  const keptCurated = [];
  const keptOutOfWindow = [];
  const deletedFiles = [];

  // Pre-scan data/visuals/*.json so historical files hybrid-reused by a curated pick
  // or by an out-of-window recent edition (> beforeDate) are never deleted out from under them.
  const referencedByCuratedFiles = new Set();
  const referencedByOutOfWindowFiles = new Set();
  if (existsSync(effectiveVisualsDir)) {
    const manifestFiles = readdirSync(effectiveVisualsDir)
      .filter((f) => /^\d{4}-\d{2}-\d{2}\.json$/.test(f))
      .sort();
    for (const mf of manifestFiles) {
      try {
        const manifest = JSON.parse(readFileSync(path.join(effectiveVisualsDir, mf), "utf8"));
        const manifestDate = String(manifest?.date || mf.slice(0, 10)).trim();
        const isManifestOutOfWindow = Boolean(beforeDate && manifestDate > beforeDate);
        for (const [manifestItemId, entry] of Object.entries(manifest?.items || {})) {
          if (!entry || typeof entry !== "object") continue;
          const imgPath = typeof entry.image_path === "string" ? entry.image_path.replace(/\\/g, "/") : "";
          const imgFile = imgPath
            ? path.basename(imgPath)
            : typeof entry.imageUrl === "string"
              ? path.basename(entry.imageUrl)
              : "";
          if (!imgFile || BASELINE_FILE_RE.test(imgFile)) continue;
          if (isManifestOutOfWindow) {
            referencedByOutOfWindowFiles.add(imgFile);
          }
          if (isAllowedIllustration(manifestItemId, allowlist)) {
            referencedByCuratedFiles.add(imgFile);
          }
        }
      } catch {
        // Ignore malformed manifest during pre-scan
      }
    }
  }

  if (existsSync(effectiveIllusDir)) {
    const files = readdirSync(effectiveIllusDir).filter((f) => f.endsWith(".webp")).sort();
    for (const filename of files) {
      const absFile = path.join(effectiveIllusDir, filename);
      const relPath = path.relative(repoRoot, absFile).replace(/\\/g, "/");

      if (BASELINE_FILE_RE.test(filename)) {
        keptBaselines.push(relPath);
        continue;
      }

      const match = DATED_ILLUSTRATION_RE.exec(filename);
      if (!match) {
        // Unknown non-dated file is preserved safely
        keptOutOfWindow.push(relPath);
        continue;
      }

      const [, fileDate, , itemId] = match;
      if ((beforeDate && fileDate > beforeDate) || referencedByOutOfWindowFiles.has(filename)) {
        keptOutOfWindow.push(relPath);
        continue;
      }

      if (isAllowedIllustration(itemId, allowlist) || referencedByCuratedFiles.has(filename)) {
        keptCurated.push({ path: relPath, filename, date: fileDate, itemId });
        continue;
      }

      deletedFiles.push({ path: relPath, absPath: absFile, filename, date: fileDate, itemId });
      if (!dryRun) {
        unlinkSync(absFile);
      }
    }
  }

  const deletedRelSet = new Set(deletedFiles.map((d) => d.path));
  const deletedNameSet = new Set(deletedFiles.map((d) => d.filename));
  const updatedManifests = [];

  if (existsSync(effectiveVisualsDir)) {
    const manifestFiles = readdirSync(effectiveVisualsDir)
      .filter((f) => /^\d{4}-\d{2}-\d{2}\.json$/.test(f))
      .sort();

    for (const mf of manifestFiles) {
      const mfAbs = path.join(effectiveVisualsDir, mf);
      const manifest = JSON.parse(readFileSync(mfAbs, "utf8"));
      let modified = false;
      const updatedItems = [];

      if (manifest?.items && typeof manifest.items === "object") {
        for (const [itemId, entry] of Object.entries(manifest.items)) {
          if (!entry || typeof entry !== "object") continue;
          const imgPath = typeof entry.image_path === "string" ? entry.image_path.replace(/\\/g, "/") : "";
          const imgFile = imgPath ? path.basename(imgPath) : "";
          const urlFile = typeof entry.imageUrl === "string" ? path.basename(entry.imageUrl) : "";

          const isBaselineRef =
            BASELINE_FILE_RE.test(imgFile) || BASELINE_FILE_RE.test(urlFile);
          if (isBaselineRef) continue;

          const pointsToDeleted =
            deletedRelSet.has(imgPath) ||
            deletedNameSet.has(imgFile) ||
            deletedNameSet.has(urlFile);
          const pointsToMissingFile =
            imgFile &&
            !existsSync(path.join(effectiveIllusDir, imgFile)) &&
            !isAllowedIllustration(itemId, allowlist);

          if (pointsToDeleted || pointsToMissingFile) {
            const categoryName =
              SLUG_TO_CATEGORY[entry.category_slug] || entry.category || "监管与合规";
            const slug = CATEGORY_TO_SLUG[categoryName] || "regulation";
            if (fallbackMode === "clear") {
              entry.image_path = null;
              entry.imageUrl = null;
            } else {
              entry.image_path = baselineRelativePath(categoryName);
              entry.imageUrl = baselineWebUrl(categoryName);
            }
            entry.fallback = true;
            entry.category_slug = slug;
            entry.pruned_at = nowIso;
            entry.pruned_reason = "not_in_notebook_picks";
            modified = true;
            updatedItems.push(itemId);
          }
        }
      }

      if (modified) {
        if (!dryRun) {
          writeFileSync(mfAbs, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
        }
        updatedManifests.push({
          manifest: path.relative(repoRoot, mfAbs).replace(/\\/g, "/"),
          updatedItems,
        });
      }
    }
  }

  const ledgerResult = removeAssetRecordsByPaths(
    repoRoot,
    deletedFiles.map((d) => d.path),
    {
      dryRun,
      prunedAt: nowIso,
      assetsFilePath,
    },
  );

  return {
    dryRun,
    beforeDate: beforeDate || null,
    fallbackMode,
    includeHeadlines,
    allowlistCount: allowlist.allowedIds.size,
    keptBaselines,
    keptCurated,
    keptOutOfWindow,
    deletedFiles: deletedFiles.map(({ path: p, filename, date, itemId }) => ({
      path: p,
      filename,
      date,
      itemId,
    })),
    updatedManifests,
    ledgerResult,
  };
}

export function parseCliArgs(argv) {
  const args = {
    date: null,
    beforeDate: null,
    upToWindow: false,
    keepRecentDays: 2,
    includeHeadlines: false,
    fallbackMode: "baseline",
    dryRun: false,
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
    else if (key === "--before-date") args.beforeDate = readVal();
    else if (key === "--keep-recent-days") {
      const n = Number(readVal());
      if (!Number.isInteger(n) || n < 0) {
        throw new Error("--keep-recent-days 必须为非负整数");
      }
      args.keepRecentDays = n;
    }
    else if (key === "--fallback-mode") args.fallbackMode = readVal();
    else if (key === "--up-to-window") args.upToWindow = true;
    else if (key === "--include-headlines") args.includeHeadlines = true;
    else if (key === "--dry-run") args.dryRun = true;
    else if (key === "--json") args.json = true;
    else throw new Error(`未知参数：${token}`);
  }
  return args;
}

export function resolveUpToWindowBeforeDate(anchorDateStr, keepRecentDays = 2) {
  const windowEnd = computeWeeklyWindow(anchorDateStr).endDate;
  const keepDays = Math.max(0, Math.floor(Number(keepRecentDays ?? 2)));
  return keepDays > 0 ? shiftDateString(windowEnd, -keepDays) : windowEnd;
}

function runCli() {
  const args = parseCliArgs(process.argv.slice(2));
  if (args.help) {
    console.log(
      "用法：npm run visuals:prune -- [--dry-run] [--up-to-window] [--keep-recent-days 2] [--date YYYY-MM-DD] [--before-date YYYY-MM-DD] [--include-headlines] [--fallback-mode baseline|clear] [--json]",
    );
    return;
  }

  let effectiveBeforeDate = args.beforeDate;
  if (!effectiveBeforeDate && args.upToWindow) {
    const anchor = args.date || getLocalDateString(new Date().toISOString(), "Asia/Shanghai");
    effectiveBeforeDate = resolveUpToWindowBeforeDate(anchor, args.keepRecentDays);
  }

  const res = pruneNonCuratedVisuals({
    repoRoot: DEFAULT_REPO_ROOT,
    beforeDate: effectiveBeforeDate,
    includeHeadlines: args.includeHeadlines,
    fallbackMode: args.fallbackMode,
    dryRun: args.dryRun,
  });

  if (args.json) {
    console.log(JSON.stringify(res, null, 2));
  } else {
    console.log(
      `[visuals:prune] dryRun=${res.dryRun} baselines=${res.keptBaselines.length} curatedKept=${res.keptCurated.length} deleted=${res.deletedFiles.length} updatedManifests=${res.updatedManifests.length} ledgerRemoved=${res.ledgerResult.removed.length}`,
    );
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  try {
    runCli();
  } catch (err) {
    console.error(`[visuals:prune] 失败：${err.message}`);
    process.exit(1);
  }
}
