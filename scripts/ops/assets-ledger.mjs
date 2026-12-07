import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const START_MARKER = "<!-- DAILY_ASSETS_START -->";
const END_MARKER = "<!-- DAILY_ASSETS_END -->";
const SECTION_HEADING = "## 三、Gate 4 每日自动配图与封面溯源台账（D-014）";

const ENTRY_START_PREFIX = "<!-- ASSET_ENTRY_START:";
const ENTRY_END_PREFIX = "<!-- ASSET_ENTRY_END:";

function formatBytesDisplay(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return "未知";
  return `${(bytes / 1024).toFixed(2)} KiB (${bytes.toLocaleString("en-US")} bytes)`;
}

function renderAssetEntryBlock(rec) {
  const relPath = String(rec.path || "").trim();
  const resolution =
    rec.width && rec.height ? `${rec.width} × ${rec.height}` : rec.resolution || "1584 × 672";
  const aspect = rec.aspect || (rec.kind === "cover" ? "2.35:1 公众号封面" : "21:9 超宽构图");
  const lines = [
    `${ENTRY_START_PREFIX}${relPath} -->`,
    `#### \`${relPath}\``,
    `- **文件路径**：\`${relPath}\``,
    `- **所属分类**：${rec.category}（\`${rec.categorySlug}\`）`,
    `- **分辨率与比例**：${resolution}（${aspect}）`,
    `- **文件大小**：${formatBytesDisplay(rec.bytes)}`,
    `- **生成与后处理工具**：${rec.tool || "Antigravity v3.0 配图管线"}`,
    `- **生成日期**：${rec.date}`,
    `- **授权状态**：${rec.license || "AI 生成原创（根据 D-014 授权，标注「AI 生成」）"}`,
    `- **完整英文 Prompt**：`,
    "  ```text",
    `  ${String(rec.prompt || "").trim()}`,
    "  ```",
    `${ENTRY_END_PREFIX}${relPath} -->`,
  ];
  return lines.join("\n");
}

function parseEntryMap(sectionBody) {
  const entries = new Map();
  const re = /<!-- ASSET_ENTRY_START:([^>]+?) -->[\s\S]*?<!-- ASSET_ENTRY_END:\1 -->/g;
  for (const match of String(sectionBody || "").matchAll(re)) {
    const key = match[1].trim();
    entries.set(key, match[0]);
  }
  return entries;
}

function renderManagedSection(entryMap, { lastPrunedAt = null } = {}) {
  const keys = [...entryMap.keys()].sort();
  const headerLines = [
    SECTION_HEADING,
    "",
    "> 本节由 `LD-G4-02` 自动配图与周度清理管线按 D-014 自动维护；未入选周度精选的非精选历史配图在每周五清理后同步移除，对应条目回退指向 `baseline-{category_slug}-v3.webp`，确保零 404 裂图。",
  ];
  if (lastPrunedAt) {
    headerLines.push(`> 最近一次周度清理：\`${lastPrunedAt}\`｜当前留存每日配图/封面数：${keys.length}`);
  } else {
    headerLines.push(`> 当前留存每日配图/封面数：${keys.length}`);
  }
  const body = keys.length > 0 ? keys.map((k) => entryMap.get(k)).join("\n\n") : "_当前暂无留存的每日生成配图（均使用分类基准图或已归档清理）。_";
  return [
    START_MARKER,
    ...headerLines,
    "",
    body,
    END_MARKER,
  ].join("\n");
}

function splitAssetsMarkdown(raw) {
  const text = String(raw || "").replace(/\r\n/g, "\n");
  const startIdx = text.indexOf(START_MARKER);
  const endIdx = text.indexOf(END_MARKER);
  if (startIdx >= 0 && endIdx > startIdx) {
    const prefix = text.slice(0, startIdx).trimEnd();
    const managed = text.slice(startIdx, endIdx + END_MARKER.length);
    const suffix = text.slice(endIdx + END_MARKER.length).trimStart();
    const prunedMatch = managed.match(/最近一次周度清理：`([^`]+)`/);
    return {
      prefix,
      suffix,
      entryMap: parseEntryMap(managed),
      lastPrunedAt: prunedMatch ? prunedMatch[1] : null,
    };
  }
  return {
    prefix: text.trimEnd(),
    suffix: "",
    entryMap: new Map(),
    lastPrunedAt: null,
  };
}

function stripTrailingHorizontalRules(text) {
  let trimmed = String(text || "").trimEnd();
  while (/(?:^|\n)---\s*$/.test(trimmed)) {
    trimmed = trimmed.replace(/(?:^|\n)---\s*$/, "").trimEnd();
  }
  return trimmed;
}

function assembleAssetsDocument(prefix, managedSection, suffix) {
  const cleanPrefix = stripTrailingHorizontalRules(prefix);
  const parts = cleanPrefix
    ? [cleanPrefix, "", "---", "", managedSection]
    : [managedSection];
  if (suffix) parts.push("", suffix);
  return `${parts.join("\n").replace(/\n{3,}/g, "\n\n").trimEnd()}\n`;
}

/**
 * Idempotently records newly generated illustrations/covers into `design/ASSETS.md` per D-014.
 */
export function upsertDailyAssetRecords(
  repoRoot,
  records = [],
  { dryRun = false, assetsFilePath = null } = {},
) {
  const targetPath = assetsFilePath || path.join(repoRoot, "design", "ASSETS.md");
  const raw = existsSync(targetPath)
    ? readFileSync(targetPath, "utf8")
    : "# 图像生成与设计素材登记表（ASSETS.md）\n";
  const parsed = splitAssetsMarkdown(raw);
  let added = 0;
  let updated = 0;

  for (const rec of records) {
    if (!rec?.path) continue;
    const key = String(rec.path).trim();
    const block = renderAssetEntryBlock(rec);
    const prev = parsed.entryMap.get(key);
    if (!prev) {
      added += 1;
      parsed.entryMap.set(key, block);
    } else if (prev !== block) {
      updated += 1;
      parsed.entryMap.set(key, block);
    }
  }

  const nextSection = renderManagedSection(parsed.entryMap, {
    lastPrunedAt: parsed.lastPrunedAt,
  });
  const nextDoc = assembleAssetsDocument(parsed.prefix, nextSection, parsed.suffix);

  const changed = nextDoc !== raw.replace(/\r\n/g, "\n");
  if (!dryRun && changed) {
    writeFileSync(targetPath, nextDoc, "utf8");
  }
  return {
    assetsFilePath: targetPath,
    added,
    updated,
    totalDailyRecords: parsed.entryMap.size,
    changed,
  };
}

/**
 * Removes pruned image paths from `design/ASSETS.md` so no deleted/404 paths remain listed.
 */
export function removeAssetRecordsByPaths(
  repoRoot,
  deletedPaths = [],
  { dryRun = false, prunedAt = new Date().toISOString(), assetsFilePath = null } = {},
) {
  const targetPath = assetsFilePath || path.join(repoRoot, "design", "ASSETS.md");
  if (!existsSync(targetPath)) {
    return { assetsFilePath: targetPath, removed: [], totalDailyRecords: 0, changed: false };
  }
  const raw = readFileSync(targetPath, "utf8");
  if (!raw.includes(START_MARKER)) {
    return { assetsFilePath: targetPath, removed: [], totalDailyRecords: 0, changed: false };
  }
  const parsed = splitAssetsMarkdown(raw);
  const deleteSet = new Set(
    (Array.isArray(deletedPaths) ? deletedPaths : []).map((p) => String(p || "").replace(/\\/g, "/").trim()),
  );

  const removed = [];
  for (const key of [...parsed.entryMap.keys()]) {
    const normKey = key.replace(/\\/g, "/");
    if (deleteSet.has(normKey) || deleteSet.has(path.basename(normKey))) {
      parsed.entryMap.delete(key);
      removed.push(key);
    }
  }

  const nextSection = renderManagedSection(parsed.entryMap, {
    lastPrunedAt: removed.length > 0 ? prunedAt : parsed.lastPrunedAt,
  });
  const nextDoc = assembleAssetsDocument(parsed.prefix, nextSection, parsed.suffix);

  const changed = nextDoc !== raw.replace(/\r\n/g, "\n");
  if (!dryRun && changed) {
    writeFileSync(targetPath, nextDoc, "utf8");
  }
  return {
    assetsFilePath: targetPath,
    removed,
    totalDailyRecords: parsed.entryMap.size,
    changed,
  };
}
