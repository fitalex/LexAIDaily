#!/usr/bin/env node
/**
 * LexAIDaily Task A（07:35 CST）— 每日 v3.0 配图、900×383 公众号封面与 3 个爆款标题 CLI（LD-G4-02）
 *
 * 用法：
 *   node scripts/ops/daily-visuals.mjs --date YYYY-MM-DD [--dry-run] [--offline]
 *   node scripts/ops/daily-visuals.mjs --date YYYY-MM-DD --pre-generated-dir /tmp/raw --push --comment-pr
 *   node scripts/ops/daily-visuals.mjs --date YYYY-MM-DD --prepare-prompts
 */
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { getLocalDateString } from "../../src/collectors/shared/adapters-ext.mjs";
import { fetchWithRetry } from "../../src/collectors/shared/http.mjs";
import { resolveLlmConfig } from "../../src/pipeline/merge-and-curate/fact-anchor.mjs";
import { upsertDailyAssetRecords } from "./assets-ledger.mjs";
import {
  assembleV3Prompt,
  baselineRelativePath,
  baselineWebUrl,
  categoryToSlug,
  dailyCoverRelativePath,
  dailyCoverWebUrl,
  dailyIllustrationRelativePath,
  dailyIllustrationWebUrl,
  DEFAULT_REPO_ROOT,
  generateSubjectMetaphor,
  loadIllustrationSpecV3,
  OFFICIAL_CATEGORIES,
} from "./illustration-v3.mjs";
import {
  inspectJpeg,
  inspectWebp,
  processArticleIllustration,
  processWechatCover,
} from "./image-processor.mjs";

const __filename = fileURLToPath(import.meta.url);
const MAX_WECHAT_TITLE_CHARS = 32;

function defaultExec(cmd, args, opts = {}) {
  return execFileSync(cmd, args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    ...opts,
  });
}

function readJsonIfExists(filePath) {
  if (!existsSync(filePath)) return null;
  return JSON.parse(readFileSync(filePath, "utf8"));
}

function truncateWechatTitle(rawTitle, maxChars = MAX_WECHAT_TITLE_CHARS) {
  const cleaned = String(rawTitle || "")
    .replace(/[\r\n\t]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const chars = [...cleaned];
  if (chars.length <= maxChars) return cleaned;
  return `${chars.slice(0, maxChars - 1).join("").trim()}…`;
}

function cleanHeadlineSubject(title) {
  return String(title || "")
    .replace(/\s*[-–—|｜]\s*中华人民共和国最高人民法院.*$/g, "")
    .replace(/\s*[-–—|｜].*$/g, "")
    .replace(/[《》「」【】“”"']/g, "")
    .trim();
}

/**
 * Selects up to `maxItems` items for daily illustration generation (default Top-10 per ADR-0009).
 * Priority:
 *   1. Approved/explicit `data/bundles/YYYY-MM-DD.json` (`meta.internal === false` or explicit `bundlePath`);
 *   2. Stage-2 `data/candidates/YYYY-MM-DD/curated-draft.json` (preserving rank order #1..#10 and `cand-*` IDs);
 *   3. Fallback raw `data/candidates/YYYY-MM-DD/{cn,global}.json`.
 */
export function selectItemsForDailyVisuals({
  repoRoot = DEFAULT_REPO_ROOT,
  date,
  bundlePath = null,
  maxItems = 10,
} = {}) {
  const candDir = path.join(repoRoot, "data", "candidates", date);
  const curatedDraftPath = path.join(candDir, "curated-draft.json");
  const resolvedBundlePath = bundlePath
    ? path.resolve(repoRoot, bundlePath)
    : path.join(repoRoot, "data", "bundles", `${date}.json`);
  const bundle = readJsonIfExists(resolvedBundlePath);
  const hasCuratedDraft = existsSync(curatedDraftPath);

  if (
    bundle &&
    Array.isArray(bundle.items) &&
    bundle.items.length > 0 &&
    (Boolean(bundlePath) || bundle.meta?.internal === false || !hasCuratedDraft)
  ) {
    const publishable = bundle.items.filter((it) => it?.review_status !== "rejected");
    return {
      sourceKind: "bundle",
      sourcePath: resolvedBundlePath,
      bundle,
      items: publishable.slice(0, maxItems > 0 ? maxItems : publishable.length),
    };
  }

  const curatedDraft = readJsonIfExists(curatedDraftPath);
  if (curatedDraft && Array.isArray(curatedDraft.items) && curatedDraft.items.length > 0) {
    const draftPublishable = curatedDraft.items.filter((it) => it?.review_status !== "rejected");
    return {
      sourceKind: "curated-draft",
      sourcePath: curatedDraftPath,
      bundle: curatedDraft,
      items: draftPublishable.slice(0, maxItems > 0 ? maxItems : draftPublishable.length),
    };
  }
  const cn = readJsonIfExists(path.join(candDir, "cn.json")) || [];
  const globalItems = readJsonIfExists(path.join(candDir, "global.json")) || [];
  const topicPool = readJsonIfExists(path.join(repoRoot, "data", "topic-pool", `${date}.json`));

  const topicIds = new Set();
  for (const t of Array.isArray(topicPool?.topics) ? topicPool.topics : []) {
    for (const cid of Array.isArray(t?.candidate_ids) ? t.candidate_ids : []) {
      topicIds.add(cid);
    }
  }

  const allCandidates = [...globalItems, ...cn].filter(
    (it) => it && typeof it === "object" && it.review_status !== "rejected",
  );
  if (allCandidates.length === 0) {
    throw new Error(`未找到日期 ${date} 的数据包或候选池（${resolvedBundlePath} / ${candDir}）`);
  }

  const seenUrls = new Set();
  const deduped = [];
  for (const item of allCandidates) {
    const url = String(item.source_url || "").trim();
    if (url && seenUrls.has(url)) continue;
    if (url) seenUrls.add(url);
    deduped.push(item);
  }

  const scoreItem = (item) => {
    let score = 0;
    if (item.headline) score += 100;
    if (item.high_risk_legal) score += 25;
    if (topicIds.has(item.id)) score += 20;
    if (item.fact_tier === "official_data" || item.fact_tier === "confirmed_fact") score += 10;
    if (String(item.published_at || "").startsWith(date)) score += 12;
    if (/(开庭与庭审直播|诉讼文书样式|首页|登录)/.test(String(item.title || ""))) score -= 40;
    return score;
  };

  const ranked = [...deduped].sort((a, b) => {
    const diff = scoreItem(b) - scoreItem(a);
    if (diff !== 0) return diff;
    return String(b.published_at || "").localeCompare(String(a.published_at || ""));
  });

  // Ensure category & track diversity up to maxItems
  const picked = [];
  const pickedIds = new Set();
  for (const cat of OFFICIAL_CATEGORIES) {
    if (picked.length >= maxItems) break;
    const match = ranked.find((it) => it.category === cat && !pickedIds.has(it.id));
    if (match) {
      picked.push(match);
      pickedIds.add(match.id);
    }
  }
  for (const it of ranked) {
    if (picked.length >= maxItems) break;
    if (!pickedIds.has(it.id)) {
      picked.push(it);
      pickedIds.add(it.id);
    }
  }

  return {
    sourceKind: "candidates",
    sourcePath: candDir,
    bundle: null,
    items: picked,
  };
}

function sliceCleanSubject(text, maxChars) {
  const chars = [...String(text || "")];
  if (chars.length <= maxChars) return chars.join("").trim();
  const sliced = chars.slice(0, maxChars).join("");
  // Avoid cutting an English/ASCII identifier mid-word when followed by ASCII letters/digits
  if (/[A-Za-z0-9]$/.test(sliced) && /^[A-Za-z0-9]/.test(chars[maxChars] || "")) {
    const trimmed = sliced.replace(/[A-Za-z0-9_-]+$/, "").trim();
    if ([...trimmed].length >= 4) return trimmed;
  }
  return sliced.trim();
}

export function buildDeterministicViralTitles({ date, items = [], leadItem = null } = {}) {
  const lead = leadItem || items.find((i) => i?.headline) || items[0] || {};
  const leadSubject = cleanHeadlineSubject(lead.title || "法律AI早报");
  const shortLead = sliceCleanSubject(leadSubject, 16);
  const mmdd = String(date || "").slice(5);
  const count = items.length || 1;
  const regItem = items.find((i) => i?.category === "监管与合规" || i?.high_risk_legal) || lead;
  const regShort = sliceCleanSubject(cleanHeadlineSubject(regItem.title || "AI合规新规"), 14);

  const candidates = [
    {
      rank: 1,
      recommended: true,
      angle: "实务痛点/头条聚焦（推荐首选）",
      title: truncateWechatTitle(`${shortLead}：律所法务必看${count}条情报`),
    },
    {
      rank: 2,
      recommended: false,
      angle: "监管合规/风险红线",
      title: truncateWechatTitle(`${mmdd}法律AI早报｜${regShort}等${count}则`),
    },
    {
      rank: 3,
      recommended: false,
      angle: "一线实务/行业风向",
      title: truncateWechatTitle(`法律AI实务雷达：${shortLead}引关注`),
    },
  ];

  // Ensure all 3 titles are unique and <= 32 chars
  const seen = new Set();
  return candidates.map((c, idx) => {
    let t = truncateWechatTitle(c.title, MAX_WECHAT_TITLE_CHARS);
    if (seen.has(t)) {
      t = truncateWechatTitle(`${t.slice(0, 26)}（${idx + 1}）`, MAX_WECHAT_TITLE_CHARS);
    }
    seen.add(t);
    return { ...c, title: t };
  });
}

export async function generateViralTitles({
  date,
  items = [],
  leadItem = null,
  offline = false,
  env = process.env,
  fetchImpl = globalThis.fetch,
  titleGenerator = null,
  timeoutMs = 15000,
} = {}) {
  if (typeof titleGenerator === "function") {
    const custom = await titleGenerator({ date, items, leadItem });
    if (Array.isArray(custom) && custom.length === 3) {
      return custom.map((entry, idx) => ({
        rank: idx + 1,
        recommended: idx === 0 ? entry.recommended !== false : Boolean(entry.recommended),
        angle: String(entry.angle || `角度 ${idx + 1}`),
        title: truncateWechatTitle(entry.title, MAX_WECHAT_TITLE_CHARS),
      }));
    }
  }

  const llm = resolveLlmConfig(env);
  if (!offline && llm.apiKey && typeof fetchImpl === "function" && items.length > 0) {
    try {
      const lead = leadItem || items.find((i) => i?.headline) || items[0];
      const briefList = items
        .slice(0, 5)
        .map((it, idx) => `${idx + 1}. [${it.category}] ${it.title}`)
        .join("\n");
      const res = await fetchWithRetry(
        `${llm.apiBase}/chat/completions`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${llm.apiKey}`,
          },
          body: JSON.stringify({
            model: llm.model,
            temperature: 0.5,
            response_format: { type: "json_object" },
            messages: [
              {
                role: "system",
                content:
                  "你是法律AI媒体主编。基于给定当日新闻生成3个公众号爆款标题备选，严禁编造事实、严禁夸张造谣，每条严格不超过32个汉字/字符。输出JSON：{\"titles\":[{\"angle\":\"...\",\"title\":\"...\"}]}，第1条为推荐首选。",
              },
              {
                role: "user",
                content: `日期：${date}\n头条：${lead?.title || ""}\n重点条目：\n${briefList}`,
              },
            ],
          }),
        },
        { fetchImpl, timeoutMs, retries: 1 },
      );
      if (res.ok) {
        const data = await res.json();
        const raw = data?.choices?.[0]?.message?.content || "";
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed?.titles) && parsed.titles.length >= 3) {
          return parsed.titles.slice(0, 3).map((entry, idx) => ({
            rank: idx + 1,
            recommended: idx === 0,
            angle: String(entry.angle || (idx === 0 ? "推荐首选" : `备选 ${idx + 1}`)),
            title: truncateWechatTitle(entry.title, MAX_WECHAT_TITLE_CHARS),
          }));
        }
      }
    } catch {
      // Fall back to deterministic title synthesis
    }
  }

  return buildDeterministicViralTitles({ date, items, leadItem });
}

function findPreGeneratedFile(dir, key) {
  if (!dir || !existsSync(dir)) return null;
  for (const ext of [".png", ".jpg", ".jpeg", ".webp"]) {
    const candidate = path.join(dir, `${key}${ext}`);
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

async function defaultGeminiImageGenerator({
  prompt,
  item,
  rawOutPath,
  env = process.env,
  fetchImpl = globalThis.fetch,
  timeoutMs = 30000,
} = {}) {
  const apiKey = env?.GEMINI_API_KEY;
  if (!apiKey || typeof fetchImpl !== "function") {
    return null;
  }
  const model = env?.GEMINI_IMAGE_MODEL || "gemini-2.5-flash-image";
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
  const res = await fetchWithRetry(
    url,
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-goog-api-key": apiKey,
      },
      body: JSON.stringify({
        contents: [{ parts: [{ text: prompt }] }],
        generationConfig: {
          responseModalities: ["IMAGE"],
          imageConfig: { aspectRatio: "21:9" },
        },
      }),
    },
    { fetchImpl, timeoutMs, retries: 1 },
  );
  if (!res.ok) {
    throw new Error(`Gemini image API HTTP ${res.status}`);
  }
  const json = await res.json();
  const parts = json?.candidates?.[0]?.content?.parts || [];
  const inline = parts.find((p) => p?.inlineData?.data);
  if (!inline) {
    throw new Error(`Gemini image API 未返回图像数据（${item?.id}）`);
  }
  const buf = Buffer.from(inline.inlineData.data, "base64");
  const mime = String(inline.inlineData.mimeType || "image/png");
  const ext = mime.includes("webp") ? ".webp" : mime.includes("jpeg") ? ".jpg" : ".png";
  const out = `${rawOutPath}${ext}`;
  writeFileSync(out, buf);
  return { rawPath: out, tool: `Gemini (${model})` };
}

export async function prepareDailyVisualPrompts({
  repoRoot = DEFAULT_REPO_ROOT,
  date,
  bundlePath = null,
  maxItems = 10,
  offline = false,
  env = process.env,
  fetchImpl = globalThis.fetch,
  metaphorTranslator = null,
} = {}) {
  const spec = loadIllustrationSpecV3(repoRoot);
  const selected = selectItemsForDailyVisuals({ repoRoot, date, bundlePath, maxItems });
  const planned = [];

  for (const item of selected.items) {
    const slug = categoryToSlug(item.category);
    const meta = await generateSubjectMetaphor(item, {
      offline,
      env,
      fetchImpl,
      metaphorTranslator,
    });
    const assembled = assembleV3Prompt(spec, {
      category: item.category,
      subjectMetaphor: meta.subjectMetaphor,
    });
    planned.push({
      item_id: item.id,
      title: item.title,
      category: item.category,
      category_slug: slug,
      headline: Boolean(item.headline),
      output_filename: path.basename(dailyIllustrationRelativePath(date, item.category, item.id)),
      output_path: dailyIllustrationRelativePath(date, item.category, item.id),
      baseline_path: baselineRelativePath(item.category),
      subject_metaphor: assembled.subjectMetaphor,
      metaphor_source: meta.source,
      prompt: assembled.prompt,
    });
  }

  return {
    date,
    sourceKind: selected.sourceKind,
    specVersion: spec.version,
    items: planned,
    selectedItems: selected.items,
  };
}

export async function runDailyVisuals({
  repoRoot = DEFAULT_REPO_ROOT,
  date = getLocalDateString(new Date().toISOString(), "Asia/Shanghai"),
  bundlePath = null,
  maxItems = 10,
  offline = false,
  dryRun = false,
  preGeneratedDir = null,
  coverInput = null,
  imageProvider = "auto",
  imageGenerator = null,
  imageProcessor = null,
  metaphorTranslator = null,
  titleGenerator = null,
  env = process.env,
  fetchImpl = globalThis.fetch,
  nowIso = new Date().toISOString(),
} = {}) {
  const plan = await prepareDailyVisualPrompts({
    repoRoot,
    date,
    bundlePath,
    maxItems,
    offline,
    env,
    fetchImpl,
    metaphorTranslator,
  });

  const processArtFn = imageProcessor?.processArticleIllustration || processArticleIllustration;
  const processCoverFn = imageProcessor?.processWechatCover || processWechatCover;
  const inspectWebpFn = imageProcessor?.inspectWebp || inspectWebp;
  const inspectJpegFn = imageProcessor?.inspectJpeg || inspectJpeg;

  const tmpRawDir = mkdtempSync(path.join(os.tmpdir(), "lexai-visuals-raw-"));
  const itemsManifest = {};
  const assetRecordsToRegister = [];

  try {
    for (let idx = 0; idx < plan.items.length; idx += 1) {
      const plannedItem = plan.items[idx];
      const rawItem = plan.selectedItems[idx];
      const relPath = plannedItem.output_path;
      const absOutPath = path.join(repoRoot, relPath);
      const baseRel = baselineRelativePath(plannedItem.category);
      const baseWeb = baselineWebUrl(plannedItem.category);

      let fallback = false;
      let fallbackReason = null;
      let toolLabel = null;
      let width = 1584;
      let height = 672;
      let bytes = 0;

      if (dryRun) {
        const preFile = findPreGeneratedFile(preGeneratedDir, plannedItem.item_id);
        fallback = !preFile && (imageProvider === "none" || offline || (!env?.GEMINI_API_KEY && typeof imageGenerator !== "function"));
        fallbackReason = fallback ? "dry_run_no_raw_image" : null;
        toolLabel = preFile ? "Pre-generated (dry-run)" : "Dry-run plan";
      } else {
        try {
          let rawInputPath = findPreGeneratedFile(preGeneratedDir, plannedItem.item_id);
          if (rawInputPath) {
            toolLabel = "Antigravity Nano Banana / Pre-generated + WebP 21:9";
          } else if (typeof imageGenerator === "function") {
            const gen = await imageGenerator({
              item: rawItem,
              planned: plannedItem,
              prompt: plannedItem.prompt,
              rawOutPath: path.join(tmpRawDir, plannedItem.item_id),
            });
            if (gen?.rawPath && existsSync(gen.rawPath)) {
              rawInputPath = gen.rawPath;
              toolLabel = gen.tool || "Injected ImageGenerator + WebP 21:9";
            } else if (gen?.outputPath && existsSync(gen.outputPath)) {
              // Generator already produced final WebP at gen.outputPath
              const meta = inspectWebpFn(gen.outputPath);
              if (meta.bytes > 120_000) {
                throw new Error(`生成图片超过 120 KB 上限：${meta.bytes} B`);
              }
              mkdirSync(path.dirname(absOutPath), { recursive: true });
              if (path.resolve(gen.outputPath) !== path.resolve(absOutPath)) {
                writeFileSync(absOutPath, readFileSync(gen.outputPath));
              }
              width = meta.width;
              height = meta.height;
              bytes = meta.bytes;
              toolLabel = gen.tool || "Injected ImageGenerator";
              rawInputPath = null; // Already finalized
            }
          } else if (!offline && imageProvider !== "none" && env?.GEMINI_API_KEY) {
            const gen = await defaultGeminiImageGenerator({
              prompt: plannedItem.prompt,
              item: rawItem,
              rawOutPath: path.join(tmpRawDir, plannedItem.item_id),
              env,
              fetchImpl,
            });
            if (gen?.rawPath) {
              rawInputPath = gen.rawPath;
              toolLabel = gen.tool;
            }
          }

          if (rawInputPath) {
            const processed = processArtFn({
              inputPath: rawInputPath,
              outputPath: absOutPath,
              width: 1584,
              height: 672,
              maxBytes: 120_000,
            });
            width = processed.width;
            height = processed.height;
            bytes = processed.bytes;
          } else if (!bytes) {
            // No image generated -> fallback to category baseline
            fallback = true;
            fallbackReason = "image_generator_unavailable_or_failed";
          }
        } catch (err) {
          fallback = true;
          fallbackReason = String(err?.message || err);
        }
      }

      if (fallback) {
        const absBaseline = path.join(repoRoot, baseRel);
        const baselineBytes = existsSync(absBaseline) ? statSync(absBaseline).size : 0;
        itemsManifest[plannedItem.item_id] = {
          item_id: plannedItem.item_id,
          category: plannedItem.category,
          category_slug: plannedItem.category_slug,
          image_path: baseRel,
          imageUrl: baseWeb,
          fallback: true,
          ...(fallbackReason ? { fallback_reason: fallbackReason } : {}),
          width: 1584,
          height: 672,
          bytes: baselineBytes,
          subject_metaphor: plannedItem.subject_metaphor,
          prompt: plannedItem.prompt,
          tool: "baseline-v3-fallback",
        };
      } else {
        const finalWebUrl = dailyIllustrationWebUrl(date, plannedItem.category, plannedItem.item_id);
        itemsManifest[plannedItem.item_id] = {
          item_id: plannedItem.item_id,
          category: plannedItem.category,
          category_slug: plannedItem.category_slug,
          image_path: relPath,
          imageUrl: finalWebUrl,
          fallback: false,
          width,
          height,
          bytes,
          subject_metaphor: plannedItem.subject_metaphor,
          prompt: plannedItem.prompt,
          tool: toolLabel || "Antigravity v3.0 配图管线",
        };
        if (!dryRun) {
          assetRecordsToRegister.push({
            path: relPath,
            category: plannedItem.category,
            categorySlug: plannedItem.category_slug,
            width,
            height,
            bytes,
            tool: toolLabel || "Antigravity v3.0 配图管线",
            date,
            prompt: plannedItem.prompt,
            kind: "illustration",
          });
        }
      }
    }

    // Lead item & 900x383 WeChat Cover
    const leadRaw = plan.selectedItems.find((it) => it?.headline) || plan.selectedItems[0];
    const leadEntry = itemsManifest[leadRaw.id];
    const coverRelPath = dailyCoverRelativePath(date);
    const absCoverPath = path.join(repoRoot, coverRelPath);
    let coverFallback = false;
    let coverBytes = 0;
    let coverNote = null;

    if (!dryRun) {
      const preCover =
        (coverInput && existsSync(coverInput) ? path.resolve(coverInput) : null) ||
        findPreGeneratedFile(preGeneratedDir, "cover") ||
        findPreGeneratedFile(preGeneratedDir, "wechat-cover");
      const leadSource = preCover || path.join(repoRoot, leadEntry.image_path);
      try {
        const processedCover = processCoverFn({
          inputPath: leadSource,
          outputPath: absCoverPath,
          width: 900,
          height: 383,
        });
        const verified = inspectJpegFn(processedCover.outputPath || absCoverPath);
        coverBytes = verified.bytes;
        coverFallback = Boolean(!preCover && leadEntry.fallback);
        assetRecordsToRegister.push({
          path: coverRelPath,
          category: leadRaw.category,
          categorySlug: categoryToSlug(leadRaw.category),
          width: 900,
          height: 383,
          aspect: "2.35:1 公众号封面",
          bytes: coverBytes,
          tool: preCover ? "Antigravity Nano Banana / 900×383 Cover" : `Derived from ${path.basename(leadSource)} (900×383 JPEG)`,
          date,
          prompt: leadEntry.prompt,
          kind: "cover",
        });
      } catch (err) {
        coverFallback = true;
        coverNote = String(err?.message || err);
      }
    }

    const titleCandidates = await generateViralTitles({
      date,
      items: plan.selectedItems,
      leadItem: leadRaw,
      offline,
      env,
      fetchImpl,
      titleGenerator,
    });

    const manifest = {
      schema_version: "1.0",
      date,
      generated_at: nowIso,
      spec_version: "v3.0",
      source_kind: plan.sourceKind,
      cover: {
        path: coverRelPath,
        imageUrl: dailyCoverWebUrl(date),
        width: 900,
        height: 383,
        format: "jpg",
        bytes: coverBytes,
        lead_item_id: leadRaw.id,
        fallback: coverFallback,
        ...(coverNote ? { note: coverNote } : {}),
      },
      title_candidates: titleCandidates,
      selected_title: titleCandidates[0]?.title || "",
      items: itemsManifest,
    };

    const manifestRelPath = `data/visuals/${date}.json`;
    const absManifestPath = path.join(repoRoot, manifestRelPath);
    let ledgerResult = { changed: false, added: 0, updated: 0, totalDailyRecords: 0 };

    if (!dryRun) {
      mkdirSync(path.dirname(absManifestPath), { recursive: true });
      writeFileSync(absManifestPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
      if (assetRecordsToRegister.length > 0) {
        ledgerResult = upsertDailyAssetRecords(repoRoot, assetRecordsToRegister, {
          dryRun: false,
        });
      }
    } else {
      ledgerResult = upsertDailyAssetRecords(repoRoot, assetRecordsToRegister, {
        dryRun: true,
      });
    }

    return {
      date,
      dryRun,
      manifestPath: absManifestPath,
      manifestRelPath,
      manifest,
      ledgerResult,
    };
  } finally {
    rmSync(tmpRawDir, { recursive: true, force: true });
  }
}

export function formatDraftPrPreviewComment(result, { repoSlug = "fitalex/LexAIDaily", branchName = null } = {}) {
  const { date, manifest } = result;
  const branch = branchName || `daily/candidates-${date}`;
  const rawBase = `https://raw.githubusercontent.com/${repoSlug}/${encodeURIComponent(branch)}`;
  const lines = [
    `## 🎨 LexAIDaily 每日图文加工预览（${date} · v3.0 规范）`,
    "",
    `> 由 Antigravity \`07:35 CST\` 自动图文流水线生成（严格遵守 \`design/illustration-spec.md\` v3.0 与 D-014 溯源登记）。`,
    "",
    "### 1. 公众号爆款标题备选（≤ 32 字）",
    "",
  ];

  for (const t of manifest.title_candidates || []) {
    const tag = t.recommended ? " ⭐ **推荐首选**" : "";
    lines.push(`${t.rank}. \`${t.title}\`（${t.angle}${tag}）`);
  }

  lines.push(
    "",
    "### 2. 公众号封面图（`900×383` / 2.35:1）",
    "",
    `- 路径：\`${manifest.cover.path}\`（主推头条：\`${manifest.cover.lead_item_id}\`${manifest.cover.fallback ? " · 基于基准图衍生" : ""}）`,
    `- 预览链接：[查看封面图](${rawBase}/${manifest.cover.path})`,
    "",
    "### 3. 单条资讯 v3.0 配图明细（21:9 WebP ≤ 120 KB）",
    "",
    "| 条目 ID | 分类 | 状态 | 文件路径 | 体积 | 实体隐喻（`SUBJECT_METAPHOR`） |",
    "|---|---|---|---|---|---|",
  );

  for (const entry of Object.values(manifest.items || {})) {
    const status = entry.fallback ? "回退基准图" : "✅ 已生成";
    const kb = entry.bytes ? `${(entry.bytes / 1024).toFixed(1)} KB` : "-";
    lines.push(
      `| \`${entry.item_id}\` | ${entry.category} | ${status} | \`${entry.image_path}\` | ${kb} | ${entry.subject_metaphor} |`,
    );
  }

  lines.push(
    "",
    "### 4. 人工终审下一步（07:40–08:05 CST）",
    `- [ ] 如需修改选定标题，请更新 \`data/visuals/${date}.json\` 中的 \`selected_title\``,
    `- [ ] 审校定稿 \`data/bundles/${date}.json\`（\`review_status: "approved"\`、\`meta.internal: false\`）`,
    "- [ ] 确认 CI 全绿后点击 **Merge to `main`**，本地 `08:10` 定时任务将自动写入公众号草稿箱",
  );
  return lines.join("\n");
}

export function pushVisualsToDraftPr({
  repoRoot = DEFAULT_REPO_ROOT,
  date,
  branchName = `daily/candidates-${date}`,
  prNumber = null,
  commentBody = "",
  commentPr = false,
  execImpl = defaultExec,
} = {}) {
  if (branchName === "main" || branchName === "master") {
    throw new Error(`红线拦截：Task A 禁止直接向受保护分支 ${branchName} 提交或推送`);
  }
  const currentBranch = execImpl("git", ["branch", "--show-current"], { cwd: repoRoot }).trim();
  if (currentBranch !== branchName) {
    throw new Error(`当前分支为 ${currentBranch}，与目标 Draft PR 分支 ${branchName} 不一致`);
  }

  const pathsToStage = [
    "design/assets/illustrations",
    "design/assets/covers",
    "design/ASSETS.md",
    `data/visuals/${date}.json`,
  ].filter((p) => existsSync(path.join(repoRoot, p)));

  if (pathsToStage.length > 0) {
    execImpl("git", ["add", ...pathsToStage], { cwd: repoRoot });
  }
  const stagedDiff = execImpl("git", ["diff", "--cached", "--name-only"], { cwd: repoRoot }).trim();
  let committed = false;
  if (stagedDiff) {
    execImpl("git", ["commit", "-m", `chore(visuals): add v3.0 visuals, cover and titles for ${date}`], {
      cwd: repoRoot,
    });
    execImpl("git", ["push", "origin", branchName], { cwd: repoRoot });
    committed = true;
  }

  let commented = false;
  if (commentPr && commentBody) {
    let targetPr = prNumber;
    if (!targetPr) {
      const prListRaw = execImpl(
        "gh",
        ["pr", "list", "--head", branchName, "--state", "open", "--json", "number"],
        { cwd: repoRoot },
      );
      const prs = JSON.parse(prListRaw);
      if (Array.isArray(prs) && prs[0]?.number) {
        targetPr = String(prs[0].number);
      }
    }
    if (targetPr) {
      execImpl("gh", ["pr", "comment", String(targetPr), "--body", commentBody], {
        cwd: repoRoot,
      });
      commented = true;
    }
  }

  return { branchName, committed, commented };
}

export function parseCliArgs(argv) {
  const args = {
    date: null,
    bundle: null,
    maxItems: 10,
    preGeneratedDir: null,
    coverInput: null,
    imageProvider: "auto",
    preparePrompts: false,
    dryRun: false,
    offline: false,
    push: false,
    commentPr: false,
    branch: null,
    pr: null,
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
    else if (key === "--bundle") args.bundle = readVal();
    else if (key === "--max-items") args.maxItems = Number(readVal());
    else if (key === "--pre-generated-dir") args.preGeneratedDir = readVal();
    else if (key === "--cover-input") args.coverInput = readVal();
    else if (key === "--image-provider") args.imageProvider = readVal();
    else if (key === "--branch") args.branch = readVal();
    else if (key === "--pr") args.pr = readVal();
    else if (key === "--prepare-prompts") args.preparePrompts = true;
    else if (key === "--dry-run") args.dryRun = true;
    else if (key === "--offline") args.offline = true;
    else if (key === "--push") args.push = true;
    else if (key === "--comment-pr") args.commentPr = true;
    else if (key === "--json") args.json = true;
    else throw new Error(`未知参数：${token}`);
  }
  return args;
}

async function runCli() {
  const args = parseCliArgs(process.argv.slice(2));
  if (args.help) {
    console.log(
      "用法：node scripts/ops/daily-visuals.mjs [--date YYYY-MM-DD] [--bundle <path>] [--max-items 10] [--pre-generated-dir <dir>] [--cover-input <path>] [--prepare-prompts] [--dry-run] [--offline] [--push] [--comment-pr] [--json]",
    );
    return;
  }
  const date = args.date || getLocalDateString(new Date().toISOString(), "Asia/Shanghai");

  if (args.preparePrompts) {
    const plan = await prepareDailyVisualPrompts({
      repoRoot: DEFAULT_REPO_ROOT,
      date,
      bundlePath: args.bundle,
      maxItems: args.maxItems,
      offline: args.offline,
    });
    console.log(JSON.stringify({ date: plan.date, sourceKind: plan.sourceKind, items: plan.items }, null, 2));
    return;
  }

  const res = await runDailyVisuals({
    repoRoot: DEFAULT_REPO_ROOT,
    date,
    bundlePath: args.bundle,
    maxItems: args.maxItems,
    offline: args.offline,
    dryRun: args.dryRun,
    preGeneratedDir: args.preGeneratedDir,
    coverInput: args.coverInput,
    imageProvider: args.imageProvider,
  });

  let gitRes = null;
  if (args.push && !args.dryRun) {
    const commentBody = formatDraftPrPreviewComment(res, {
      branchName: args.branch || `daily/candidates-${date}`,
    });
    gitRes = pushVisualsToDraftPr({
      repoRoot: DEFAULT_REPO_ROOT,
      date,
      branchName: args.branch || `daily/candidates-${date}`,
      prNumber: args.pr,
      commentBody,
      commentPr: args.commentPr,
    });
  }

  if (args.json) {
    console.log(JSON.stringify({ ...res, git: gitRes }, null, 2));
  } else {
    const itemCount = Object.keys(res.manifest.items).length;
    const fallbackCount = Object.values(res.manifest.items).filter((i) => i.fallback).length;
    console.log(
      `[visuals:daily] date=${date} dryRun=${res.dryRun} items=${itemCount} fallback=${fallbackCount} selectedTitle="${res.manifest.selected_title}"`,
    );
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  runCli().catch((err) => {
    console.error(`[visuals:daily] 失败：${err.message}`);
    process.exit(1);
  });
}
