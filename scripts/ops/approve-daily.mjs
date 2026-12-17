#!/usr/bin/env node
/**
 * LD-G4-09 (ADR-0009): 一键从精选初稿包（curated-draft.json）勾选生成正式公开日更数据包 CLI。
 *
 * 用法：
 *   npm run daily:approve -- --date 2026-12-10 --pick 1,2,4,6,8 --headline 1 [--confirm-impact] [--dry-run]
 *
 * 核心约束：
 *   - 保持选中条目原始 `cand-*` ID 不变，自动与 07:35 `data/visuals/YYYY-MM-DD.json` 预生成配图 1:1 绑定；
 *   - 若补选了 #11–#30 超出预配图范围的条目，自动在 `data/visuals/YYYY-MM-DD.json`（若存在）补齐栏目基线图回退记录（零等待、零 404）；
 *   - 严守 AGENTS.md 10.8：默认保持 `practice_impact_is_ai_draft: true` 与 `detail_analysis.ai_draft: true`；
 *     仅当显式传入 `--confirm-impact`（或 `--confirm-detail`）时才对应置为 `false`；
 *   - 写盘前执行 `daily-bundle` Schema 校验与白名单 `source_id` 门禁。
 */

import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { load as parseYaml } from "js-yaml";
import { getLocalDateString } from "../../src/collectors/shared/adapters-ext.mjs";
import {
  validateDailyBundle,
  validateSourceIdAgainstWhitelist,
} from "../../src/contracts/validate.mjs";
import {
  categoryToSlug,
  createHybridIllustrationFallbackPicker,
  DEFAULT_REPO_ROOT,
} from "./illustration-v3.mjs";

const __filename = fileURLToPath(import.meta.url);
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const WEEKDAY_ZH = Object.freeze(["星期日", "星期一", "星期二", "星期三", "星期四", "星期五", "星期六"]);

const PUBLIC_DISCLAIMER =
  "本刊为 LexAIDaily 每日法律 AI 实务雷达正式公开版。标有「AI 初稿」之实务影响与深度评述仅供法律从业者初步研判，不构成正式法律意见；法规效力与日期请以一手原始出处为准。";

function writeJsonAtomic(filePath, data) {
  const dir = path.dirname(filePath);
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  const tmpPath = `${filePath}.tmp-${process.pid}-${Date.now()}`;
  writeFileSync(tmpPath, `${JSON.stringify(data, null, 2)}\n`, "utf8");
  renameSync(tmpPath, filePath);
}

function loadWhitelistSourceIds(repoRoot) {
  const ids = new Set();
  for (const fname of ["whitelist-cn.yaml", "whitelist-global.yaml"]) {
    const fp = path.join(repoRoot, "data", "sources", fname);
    if (!existsSync(fp)) continue;
    const parsed = parseYaml(readFileSync(fp, "utf8"));
    for (const src of Array.isArray(parsed?.sources) ? parsed.sources : []) {
      if (typeof src?.source_id === "string" && src.source_id.trim()) {
        ids.add(src.source_id.trim());
      }
    }
  }
  return ids;
}

export function formatWeekdayZh(dateStr) {
  const dt = new Date(`${dateStr}T00:00:00Z`);
  if (Number.isNaN(dt.getTime())) return "星期一";
  return WEEKDAY_ZH[dt.getUTCDay()];
}

export function resolveNextPublicIssueLabel(bundlesDir, targetDate) {
  let maxIssueNum = 0;
  if (bundlesDir && existsSync(bundlesDir)) {
    for (const file of readdirSync(bundlesDir).sort()) {
      if (!/^\d{4}-\d{2}-\d{2}\.json$/.test(file)) continue;
      const d = file.slice(0, 10);
      try {
        const parsed = JSON.parse(readFileSync(path.join(bundlesDir, file), "utf8"));
        if (parsed?.meta?.internal !== false) continue;
        // Reuse existing issue label if re-approving the exact same date
        if (d === targetDate && typeof parsed?.meta?.issue === "string" && parsed.meta.issue.trim()) {
          return parsed.meta.issue.trim();
        }
        if (d < targetDate) {
          const m = String(parsed?.meta?.issue || "").match(/(\d+)/);
          if (m) {
            const num = Number.parseInt(m[1], 10);
            if (Number.isFinite(num) && num > maxIssueNum) maxIssueNum = num;
          }
        }
      } catch {
        // Ignore malformed files
      }
    }
  }
  return `第 ${String(maxIssueNum + 1).padStart(3, "0")} 期`;
}

export function parsePickSelectors(rawSelector) {
  const tokens = String(rawSelector ?? "")
    .split(",")
    .map((t) => t.trim())
    .filter(Boolean);
  const selectors = [];
  for (const tok of tokens) {
    const rangeMatch = tok.match(/^(\d+)-(\d+)$/);
    if (rangeMatch) {
      const start = Number.parseInt(rangeMatch[1], 10);
      const end = Number.parseInt(rangeMatch[2], 10);
      if (start < 1 || end < start || end - start > 50) {
        throw new Error(`非法序号区间：${tok}`);
      }
      for (let n = start; n <= end; n += 1) {
        selectors.push({ kind: "index", value: n });
      }
    } else if (/^\d+$/.test(tok)) {
      const idx = Number.parseInt(tok, 10);
      if (idx < 1) throw new Error(`序号必须从 1 开始：${tok}`);
      selectors.push({ kind: "index", value: idx });
    } else {
      selectors.push({ kind: "id", value: tok });
    }
  }
  return selectors;
}

function resolveSelectorToItem(selector, draftItems) {
  if (selector.kind === "index") {
    const item = draftItems[selector.value - 1];
    if (!item) {
      throw new Error(`序号 #${selector.value} 超出精选初稿条目范围（共 ${draftItems.length} 条）`);
    }
    return item;
  }
  const item = draftItems.find((it) => it.id === selector.value);
  if (!item) {
    throw new Error(`精选初稿中未找到条目 ID：${selector.value}`);
  }
  return item;
}

export function buildPublicDigest(items) {
  const lead = items.find((it) => it.headline) || items[0];
  const leadTitle = String(lead?.title || "").replace(/[。；，]+$/g, "").slice(0, 42);
  const others = items
    .filter((it) => it.id !== lead?.id)
    .slice(0, 3)
    .map((it) => String(it.title || "").replace(/[。；，]+$/g, "").slice(0, 26));

  let digest =
    others.length > 0
      ? `本期聚焦${leadTitle}，同步收录${others.join("、")}等 ${items.length} 条经核验法律 AI 实务动态。`
      : `本期聚焦${leadTitle}，收录 ${items.length} 条经核验法律 AI 实务与合规动态。`;

  if (digest.length > 240) {
    digest = `${digest.slice(0, 237)}...`;
  }
  if (digest.length < 20) {
    digest = `${digest}详见各条一手原始出处。`;
  }
  return digest;
}

export function approveDailyEdition({
  repoRoot = DEFAULT_REPO_ROOT,
  date = getLocalDateString(new Date().toISOString(), "Asia/Shanghai"),
  draftPath = null,
  outBundlePath = null,
  visualsDir = null,
  pick,
  headline = null,
  issue = null,
  digest = null,
  webBaseUrl = null,
  confirmImpact = false,
  confirmDetail = false,
  dryRun = false,
  nowIso = new Date().toISOString(),
  env = process.env,
} = {}) {
  if (!DATE_RE.test(String(date || ""))) {
    throw new Error(`非法日期格式（要求 YYYY-MM-DD）：${date}`);
  }
  const selectors = parsePickSelectors(pick);
  if (selectors.length === 0) {
    throw new Error("必须通过 --pick 指定至少 1 条入选序号或条目 ID（如 --pick 1,2,4,6）");
  }

  const resolvedDraftPath = draftPath
    ? path.resolve(repoRoot, draftPath)
    : path.join(repoRoot, "data", "candidates", date, "curated-draft.json");
  if (!existsSync(resolvedDraftPath)) {
    throw new Error(`未找到精选初稿包：${resolvedDraftPath}`);
  }

  const draftBundle = JSON.parse(readFileSync(resolvedDraftPath, "utf8"));
  const draftItems = Array.isArray(draftBundle?.items) ? draftBundle.items : [];
  if (draftItems.length === 0) {
    throw new Error(`精选初稿包为空：${resolvedDraftPath}`);
  }

  const pickedItemsRaw = [];
  const seenIds = new Set();
  for (const sel of selectors) {
    const target = resolveSelectorToItem(sel, draftItems);
    if (!seenIds.has(target.id)) {
      seenIds.add(target.id);
      pickedItemsRaw.push(target);
    }
  }

  const headlineIds = new Set();
  if (headline) {
    for (const sel of parsePickSelectors(headline)) {
      const target = resolveSelectorToItem(sel, draftItems);
      if (!seenIds.has(target.id)) {
        throw new Error(`--headline 指定的条目（${target.id}）不在 --pick 勾选集合内`);
      }
      headlineIds.add(target.id);
    }
  } else {
    headlineIds.add(pickedItemsRaw[0].id);
  }

  const approvedItems = pickedItemsRaw.map((raw) => {
    const cloned = structuredClone(raw);
    cloned.review_status = "approved";
    cloned.headline = headlineIds.has(cloned.id);
    // AGENTS.md 10.8: Preserve AI draft flags by default unless Human explicitly confirms
    cloned.practice_impact_is_ai_draft = confirmImpact ? false : true;
    if (cloned.detail_analysis && typeof cloned.detail_analysis === "object") {
      cloned.detail_analysis.ai_draft = confirmDetail ? false : true;
    }
    return cloned;
  });

  const bundlesDir = outBundlePath
    ? path.dirname(path.resolve(repoRoot, outBundlePath))
    : path.join(repoRoot, "data", "bundles");
  const resolvedOutPath = outBundlePath
    ? path.resolve(repoRoot, outBundlePath)
    : path.join(bundlesDir, `${date}.json`);

  const resolvedIssue = issue ? String(issue).trim() : resolveNextPublicIssueLabel(bundlesDir, date);
  const resolvedBaseUrl = String(
    webBaseUrl || env?.LEXAI_WEB_BASE_URL || "https://lexaidaily.pages.dev",
  ).replace(/\/+$/, "");
  const resolvedDigest = digest ? String(digest).trim() : buildPublicDigest(approvedItems);

  const publicBundle = {
    schema_version: "1.0",
    meta: {
      site: "The Legal AI Daily",
      column: "每日固定栏目",
      issue: resolvedIssue,
      date,
      date_line: `${date} · ${formatWeekdayZh(date)} · ${resolvedIssue}`,
      internal: false,
      digest: resolvedDigest,
      disclaimer: PUBLIC_DISCLAIMER,
      web_detail_url: `${resolvedBaseUrl}/d/${date}`,
      generated_at: nowIso,
    },
    items: approvedItems,
  };

  const schemaRes = validateDailyBundle(publicBundle);
  if (!schemaRes.valid) {
    throw new Error(`定稿数据包未通过 daily-bundle 契约校验：${JSON.stringify(schemaRes.errors)}`);
  }
  const allowedSourceIds = loadWhitelistSourceIds(repoRoot);
  if (allowedSourceIds.size > 0) {
    const wlRes = validateSourceIdAgainstWhitelist(publicBundle, allowedSourceIds);
    if (!wlRes.valid) {
      throw new Error(`定稿数据包存在非白名单 source_id：${JSON.stringify(wlRes.errors)}`);
    }
  }

  // Wave 2 A1 + Hybrid 2-Day Fallback: Backfill items outside Top-10 using unused D-1/D-2 same-category WebPs first, then baseline-{slug}-v3.webp
  const resolvedVisualsDir = visualsDir
    ? path.resolve(repoRoot, visualsDir)
    : path.join(repoRoot, "data", "visuals");
  const visualsManifestPath = path.join(resolvedVisualsDir, `${date}.json`);
  const baselineBackfilledIds = [];

  if (existsSync(visualsManifestPath)) {
    const visualsManifest = JSON.parse(readFileSync(visualsManifestPath, "utf8"));
    visualsManifest.items = visualsManifest.items || {};
    const existingUsedPaths = Object.values(visualsManifest.items)
      .map((entry) => entry?.image_path || entry?.imageUrl || "")
      .filter(Boolean);
    const fallbackPicker = createHybridIllustrationFallbackPicker({
      repoRoot,
      date,
      lookbackDays: 2,
      initiallyUsedPaths: existingUsedPaths,
    });
    for (const item of approvedItems) {
      if (!visualsManifest.items[item.id]) {
        baselineBackfilledIds.push(item.id);
        const picked = fallbackPicker.pickFallback(item.category);
        visualsManifest.items[item.id] = {
          item_id: item.id,
          title: item.title,
          category: item.category,
          category_slug: categoryToSlug(item.category),
          fallback: true,
          fallback_tier: picked.fallback_tier,
          ...(picked.reused_from_date ? { reused_from_date: picked.reused_from_date } : {}),
          fallback_reason: picked.reused_from_date
            ? `Picked outside 07:35 Top-10 pre-generation; hybrid-reused from ${picked.reused_from_date}`
            : "Picked outside 07:35 Top-10 pre-generation; bound to v3.0 category baseline",
          image_path: picked.image_path,
          imageUrl: picked.imageUrl,
          width: picked.width,
          height: picked.height,
          bytes: picked.bytes,
          tool: picked.tool,
        };
      }
    }
    if (!dryRun && baselineBackfilledIds.length > 0) {
      writeJsonAtomic(visualsManifestPath, visualsManifest);
    }
  }

  if (!dryRun) {
    writeJsonAtomic(resolvedOutPath, publicBundle);
  }

  return {
    date,
    issue: resolvedIssue,
    outBundlePath: resolvedOutPath,
    pickedCount: approvedItems.length,
    pickedIds: approvedItems.map((it) => it.id),
    headlineIds: [...headlineIds],
    baselineBackfilledIds,
    confirmImpact,
    confirmDetail,
    dryRun,
    bundle: publicBundle,
  };
}

export function parseCliArgs(argv = []) {
  const args = {
    date: "",
    pick: "",
    headline: "",
    issue: "",
    digest: "",
    webBaseUrl: "",
    draftPath: "",
    outBundlePath: "",
    confirmImpact: false,
    confirmDetail: false,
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
      const v = valFromEq === null ? argv[++i] : valFromEq;
      if (!v || v.startsWith("--")) throw new Error(`参数 ${key} 缺少取值`);
      return v;
    };

    if (key === "--date") args.date = readVal();
    else if (key === "--pick") args.pick = readVal();
    else if (key === "--headline") args.headline = readVal();
    else if (key === "--issue") args.issue = readVal();
    else if (key === "--digest") args.digest = readVal();
    else if (key === "--web-base-url") args.webBaseUrl = readVal();
    else if (key === "--in") args.draftPath = readVal();
    else if (key === "--out") args.outBundlePath = readVal();
    else if (key === "--confirm-impact") args.confirmImpact = true;
    else if (key === "--confirm-detail") args.confirmDetail = true;
    else if (key === "--dry-run") args.dryRun = true;
    else if (key === "--json") args.json = true;
    else throw new Error(`未知参数：${token}`);
  }
  return args;
}

function runCli() {
  const args = parseCliArgs(process.argv.slice(2));
  if (args.help) {
    console.log(
      "用法：npm run daily:approve -- --date YYYY-MM-DD --pick 1,2,4,6 [--headline 1] [--confirm-impact] [--confirm-detail] [--issue '第 002 期'] [--digest '...'] [--web-base-url https://...] [--in <curated-draft.json>] [--out <bundle.json>] [--dry-run] [--json]",
    );
    return;
  }

  const res = approveDailyEdition({
    date: args.date || getLocalDateString(new Date().toISOString(), "Asia/Shanghai"),
    pick: args.pick,
    headline: args.headline || null,
    issue: args.issue || null,
    digest: args.digest || null,
    webBaseUrl: args.webBaseUrl || null,
    draftPath: args.draftPath || null,
    outBundlePath: args.outBundlePath || null,
    confirmImpact: args.confirmImpact,
    confirmDetail: args.confirmDetail,
    dryRun: args.dryRun,
  });

  if (args.json) {
    console.log(JSON.stringify(res, null, 2));
  } else {
    console.log(
      `[daily:approve] ${res.dryRun ? "(dry-run) " : ""}date=${res.date} issue="${res.issue}" picked=${res.pickedCount} headline=${res.headlineIds.join(",")} baseline_backfill=${res.baselineBackfilledIds.length} out=${res.outBundlePath}`,
    );
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  try {
    runCli();
  } catch (err) {
    console.error(`[daily:approve] FAILED: ${err?.message || err}`);
    process.exit(1);
  }
}
