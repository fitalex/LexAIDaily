#!/usr/bin/env node
/**
 * LexAIDaily 独立公众号封面生成 CLI（cover-v1｜经济学人式强视觉隐喻 + 左文右图报刊版）
 *
 * 用法：
 *   npm run cover:generate -- --date 2026-12-14 --title "你的选定标题"
 *   npm run cover:generate -- --date 2026-12-14 --hook "第一行大字|第二行大字" --reuse-bg
 *   npm run cover:generate -- --date 2026-12-14 --title "你的选定标题" --raw-bg /tmp/bg.png
 *   npm run cover:generate -- --date 2026-12-14 --title "你的选定标题" --prepare-prompt
 */
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { getLocalDateString } from "../../src/collectors/shared/adapters-ext.mjs";
import { fetchWithRetry } from "../../src/collectors/shared/http.mjs";
import { resolveLlmConfig } from "../../src/pipeline/merge-and-curate/fact-anchor.mjs";
import { upsertDailyAssetRecords } from "./assets-ledger.mjs";
import {
  BASELINE_ILLUSTRATION_FILENAME_RE,
  baselineRelativePath,
  categoryToSlug,
  createHybridIllustrationFallbackPicker,
  DATED_ILLUSTRATION_FILENAME_RE,
  dailyCoverRelativePath,
  dailyCoverWebUrl,
  DEFAULT_REPO_ROOT,
  shiftDateString,
} from "./illustration-v3.mjs";
import { inspectJpeg, processWechatCover } from "./image-processor.mjs";
import { loadLocalEnv } from "./wechat-draft.mjs";

const __filename = fileURLToPath(import.meta.url);
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export const COVER_STYLE_VERSION = "cover-v1";
export const COVER_WIDTH = 900;
export const COVER_HEIGHT = 383;
const RENDER_SCALE = 2; // 1800x766 Retina render -> crisp 900x383 JPEG

const COVER_BANNED_RE =
  /\b(text|letters?|words?|numbers?|digits?|typography|caption|headline|watermark|logo|logos|human\s+face|faces|portrait|portraits|real\s+person)\b/i;

const CHROME_CANDIDATES = [
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
  "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
  "google-chrome",
  "chromium",
  "chromium-browser",
];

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

function writeJsonAtomic(filePath, data) {
  mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.tmp-${process.pid}-${Date.now()}`;
  writeFileSync(tmpPath, `${JSON.stringify(data, null, 2)}\n`, "utf8");
  renameSync(tmpPath, filePath);
}

function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * Estimates visual width in CJK-character units (CJK char = 1.0, ASCII char = 0.56).
 */
export function measureDisplayUnits(text) {
  let units = 0;
  for (const ch of [...String(text || "")]) {
    units += /[\u0000-\u00ff]/.test(ch) ? 0.56 : 1;
  }
  return units;
}

function cleanTitleForHook(rawTitle) {
  return String(rawTitle || "")
    .replace(/^\s*\d{1,2}[-./月]\d{1,2}日?\s*(?:法律\s*AI\s*早报|早报)\s*[｜|：:]\s*/i, "")
    .replace(/^\s*(?:法律\s*AI\s*(?:早报|实务雷达))\s*[｜|：:]\s*/i, "")
    .replace(/[《》「」『』“”"']/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function trimDisplayUnits(text, maxUnits = 8.5) {
  const chars = [...String(text || "").trim()];
  let out = "";
  let units = 0;
  for (const ch of chars) {
    const w = /[\u0000-\u00ff]/.test(ch) ? 0.56 : 1;
    if (units + w > maxUnits) break;
    out += ch;
    units += w;
  }
  return out
    .replace(/[，,、；;：:的的地得与和及在向将把对为以并或\s]+$/g, "")
    .trim();
}

/**
 * Parses an explicit `--hook` override ("行1|行2" or "行1\n行2") into 1-2 clean lines.
 */
export function parseHookOverride(rawHook) {
  const raw = String(rawHook || "").trim();
  if (!raw) return null;
  const parts = raw
    .split(/[|｜\n/]/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (parts.length === 0) return null;
  if (parts.length === 1) {
    const single = parts[0];
    if (measureDisplayUnits(single) <= 8) return [single];
    const chars = [...single];
    const mid = Math.ceil(chars.length / 2);
    return [chars.slice(0, mid).join("").trim(), chars.slice(mid).join("").trim()].filter(Boolean);
  }
  return [parts[0], parts[1]];
}

function compressHookClause(rawClause, maxUnits = 8.4) {
  let text = String(rawClause || "").trim();
  if (!text) return "";
  if (measureDisplayUnits(text) <= maxUnits) return text;

  // Compact verbose filler words while keeping clean separation between Latin/number tokens
  text = text
    .replace(/\s+/g, " ")
    .replace(/^(?:新增|推出|发布|宣布|指出|称|重磅|最新|今日)/g, "")
    .replace(/(?:再引警觉|受关注|引热议|引关注|敲响警钟|发布|上线|推出)$/g, "")
    .replace(/\b(?:Astra|Pro|Ultra|Preview|Agent|Agents)\b/gi, " ")
    .replace(/\s+/g, " ")
    .replace(/([\u4e00-\u9fff])\s+([\u4e00-\u9fff])/g, "$1$2")
    .replace(/([A-Za-z0-9])\s+([\u4e00-\u9fff])/g, "$1$2")
    .replace(/([\u4e00-\u9fff])\s+([A-Za-z0-9])/g, "$1$2")
    .trim();

  if (measureDisplayUnits(text) <= maxUnits) return text;

  // Compact common long legal/AI phrases without chopping mid-word
  const compactPairs = [
    [/无视["“]?代码冻结["”]?指令/g, "无视冻结"],
    [/无视冻结指令/g, "无视冻结"],
    [/持久推理模式/g, "持久推理"],
    [/(\d+)\s*小时持久推理/g, "$1h推理"],
    [/(\d+)\s*小时/g, "$1h"],
    [/律师保密特权/g, "保密特权"],
    [/自然语言约束/g, "提示词约束"],
    [/人工智能/g, "AI"],
  ];
  for (const [re, rep] of compactPairs) {
    text = text.replace(re, rep);
    if (measureDisplayUnits(text) <= maxUnits) return text;
  }

  return trimDisplayUnits(text, maxUnits);
}

/**
 * Deterministically extracts a punchy 2-line Chinese visual hook (4-8 CJK units per line)
 * from a full WeChat title when LLM is offline or unavailable.
 */
export function buildDeterministicHookLines(title) {
  const clean = cleanTitleForHook(title);
  if (!clean) return ["法律AI早报", "今日核心预警"];

  // Split by strong clause delimiters first
  const segments = clean
    .split(/[；;｜|？?！!：:，,]/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 2);

  if (segments.length >= 2) {
    const s1 = segments[0];
    // Prefer a high-tension second segment if available
    const tensionRe =
      /(风险|红线|预警|失控|删库|越权|裁员|罚款|处罚|禁令|败诉|判赔|侵权|沙盒|合规|对齐|革命|重构|剧变|缩减|失效|避坑|应对)/;
    const bestSecond =
      segments.slice(1).find((s) => tensionRe.test(s) && measureDisplayUnits(s) <= 14) ||
      segments.slice(1).find((s) => tensionRe.test(s)) ||
      segments[1];

    const line1 = compressHookClause(s1, 8.6);
    let line2 = compressHookClause(bestSecond, 8.6);
    if (!line2 || line2 === line1) {
      line2 = "律所实务预警";
    }
    if (line1 && line2) return [line1, line2];
  }

  // Single clause fallback: compress then split cleanly in half
  const trimmed = compressHookClause(clean, 15.5);
  const chars = [...trimmed];
  if (chars.length <= 7) {
    return [trimmed, "法律AI实务预警"];
  }
  const mid = Math.ceil(chars.length / 2);
  return [
    chars.slice(0, mid).join("").trim(),
    chars.slice(mid).join("").trim(),
  ].filter(Boolean);
}

/**
 * Picks a bold, immediately readable Economist-style right-side conceptual metaphor
 * tailored to the title's core tension.
 */
export function buildDeterministicCoverMetaphor(title, category = "") {
  const text = `${title || ""} ${category || ""}`;

  if (/(删库|失控|越权|翻车|失效|漏洞|泄密|冻结|警觉|警示|红线|对齐)/.test(text)) {
    return "a dramatic brass balance scale tipping sharply as a luminous vermilion-red crystalline warning prism cracks through dark obsidian glass on the right side, casting warm golden light beams across dark architectural columns";
  }
  if (/(沙盒|监管|合规|立法|新规|处罚|罚款|禁令|反垄断|治理)/.test(text)) {
    return "a monumental sculpted marble courthouse pillar encircled by a razor-sharp glowing vermilion-red geometric containment ring and brass caliper on the right side, dramatic chiaroscuro rim lighting";
  }
  if (/(判决|诉讼|法院|判例|败诉|侵权|特权|证据|学术)/.test(text)) {
    return "an oversized carved ivory and dark ebony judicial gavel suspended mid-strike above a fractured glowing vermilion crystal seal on the right side, spotlighted against deep theatrical shadow";
  }
  if (/(GPT|Claude|Gemini|模型|推理|Agent|多模态|算力|开源|架构)/i.test(text)) {
    return "an intricate monumental brass-and-ivory astrolabe clockwork core splitting a sharp vermilion-red laser-like ribbon of light through dark monolithic stone blocks on the right side, bold editorial chiaroscuro";
  }
  if (/(律所|合伙人|裁员|缩减|融资|并购|资本|商业|估值|成本|行业)/.test(text)) {
    return "a towering minimalist glass-and-stone skyscraper silhouette fracturing diagonally along a vivid vermilion-red fault line with warm golden interior light spilling out on the right side";
  }
  return "a dramatic sculptural brass balance scale and monumental marble legal codex illuminated by a single sharp vermilion-red beam of light on the right side against deep theatrical charcoal shadow";
}

export function sanitizeCoverMetaphor(raw, fallback) {
  let text = String(raw || "")
    .replace(/[\r\n\t]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!text || /[^\x20-\x7e]/.test(text) || COVER_BANNED_RE.test(text)) {
    return fallback;
  }
  const words = text.split(/\s+/).filter(Boolean);
  if (words.length < 10 || words.length > 55) {
    return fallback;
  }
  return text;
}

/**
 * Assembles the cover-v1 Economist-style conceptual editorial background prompt.
 * Left 42% is intentionally dark atmospheric negative space for crisp Chinese typography overlay;
 * Right 58% holds the bold, unmistakable conceptual metaphor.
 */
export function assembleCoverPrompt(visualMetaphor) {
  return [
    "Ultra-wide 21:9 high-impact conceptual editorial cover illustration in the iconic style of The Economist and New Yorker feature art.",
    "Strict asymmetric composition: keep the left 42% of the frame as clean, deep charcoal-black (#161614) atmospheric negative space smoothly fading into shadow for editorial typography placement; place the bold, high-contrast focal subject strictly on the right 58% of the frame.",
    `Focal conceptual scene on the right: ${visualMetaphor}.`,
    "Color palette strictly locked to deep theatrical charcoal (#161614), dramatic vermilion-red (#C03F13) as the bold focal tension accent, and warm ivory (#F2EADF) with brushed antique gold (#D8B26E) sculptural highlights.",
    "Crisp modern editorial screenprint and sculptural chiaroscuro lighting, bold unmistakable silhouettes readable even at small mobile thumbnail size, museum-grade magazine art direction, zero murky low-contrast halftone, zero generic stock photo look, zero cheap cyberpunk neon.",
    "Strictly no text, no letters, no numbers, no logos, no human faces, no portraits, no watermarks, no borders or frames.",
  ].join(" ");
}

/**
 * Translates the user's selected WeChat title into:
 *   1. 2-line punchy Chinese hook (`hook_lines`)
 *   2. Bold right-side conceptual metaphor (`visual_metaphor`)
 *   3. Full English image generation prompt (`prompt`)
 */
export async function planCoverCreative({
  title,
  category = "",
  summary = "",
  hookOverride = null,
  offline = false,
  env = process.env,
  fetchImpl = globalThis.fetch,
  creativePlanner = null,
  timeoutMs = 15000,
} = {}) {
  const cleanTitle = String(title || "").trim();
  const explicitHook = parseHookOverride(hookOverride);
  const fallbackHook = explicitHook || buildDeterministicHookLines(cleanTitle);
  const fallbackMetaphor = buildDeterministicCoverMetaphor(cleanTitle, category);

  if (typeof creativePlanner === "function") {
    const custom = await creativePlanner({ title: cleanTitle, category, summary });
    const hookLines =
      explicitHook ||
      (Array.isArray(custom?.hook_lines) && custom.hook_lines.length >= 1
        ? custom.hook_lines.slice(0, 2).map((s) => String(s).trim()).filter(Boolean)
        : fallbackHook);
    const metaphor = sanitizeCoverMetaphor(custom?.visual_metaphor, fallbackMetaphor);
    return {
      source: "custom",
      hookLines,
      visualMetaphor: metaphor,
      prompt: assembleCoverPrompt(metaphor),
    };
  }

  const llm = resolveLlmConfig(env);
  if (!offline && llm.apiKey && typeof fetchImpl === "function" && cleanTitle) {
    try {
      const res = await fetchWithRetry(`${llm.apiBase}/chat/completions`, {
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
              content: [
                "你是《经济学人》风格的头部法律科技媒体视觉总监，负责把微信公众号选定标题转化为高点击率的封面创意方案。",
                "请输出严格 JSON：{\"hook_lines\":[\"行1\",\"行2\"],\"visual_metaphor\":\"...\"}。",
                "规则：",
                "1. hook_lines：恰好 2 行中文短钩子，每行 4-7 个汉字宽度（可含紧凑型号/数字如 GPT-6.3、24小时），总长度短促有力、制造冲突或点出核心利益，严禁空泛套话、严禁截断词语。",
                "2. visual_metaphor：18-40 个英文词，描述放在画面右侧 58% 的单个高辨识度《经济学人》式概念视觉隐喻（如倾斜的天平、裂开的红印、被红线切割的法典/石柱、精密黄铜钟表核心等），一眼能传达标题冲突；严禁出现任何文字、字母、数字、真实人脸、机构 Logo、手机电脑屏幕或廉价霓虹。",
              ].join("\n"),
            },
            {
              role: "user",
              content: `选定公众号标题：${cleanTitle}\n栏目分类：${category || "法律AI实务"}\n补充摘要：${String(summary || "").slice(0, 180)}`,
            },
          ],
        }),
        fetchImpl,
        timeoutMs,
        retries: 1,
        useEnvProxy: true,
        env,
      });
      if (res.ok) {
        const data =
          typeof res.json === "function"
            ? await res.json()
            : JSON.parse(Buffer.from(res.buffer || []).toString("utf8"));
        const raw = data?.choices?.[0]?.message?.content || "";
        const parsed = JSON.parse(raw);
        const llmHooks = Array.isArray(parsed?.hook_lines)
          ? parsed.hook_lines
              .slice(0, 2)
              .map((s) => String(s || "").trim())
              .filter(Boolean)
          : [];
        const hookLines = explicitHook || (llmHooks.length >= 1 ? llmHooks : fallbackHook);
        const metaphor = sanitizeCoverMetaphor(parsed?.visual_metaphor, fallbackMetaphor);
        return {
          source: "llm",
          hookLines,
          visualMetaphor: metaphor,
          prompt: assembleCoverPrompt(metaphor),
        };
      }
    } catch {
      // Fall back cleanly to deterministic planner
    }
  }

  return {
    source: "deterministic",
    hookLines: fallbackHook,
    visualMetaphor: fallbackMetaphor,
    prompt: assembleCoverPrompt(fallbackMetaphor),
  };
}

/**
 * Generates raw AI background image via Gemini Image API when GEMINI_API_KEY is available.
 */
async function defaultGeminiCoverImageGenerator({
  prompt,
  rawOutPath,
  env = process.env,
  fetchImpl = globalThis.fetch,
  timeoutMs = 35000,
} = {}) {
  const apiKey = env?.GEMINI_API_KEY;
  if (!apiKey || typeof fetchImpl !== "function") {
    return null;
  }
  const model = env?.GEMINI_IMAGE_MODEL || "gemini-2.5-flash-image";
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
  const res = await fetchWithRetry(url, {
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
    fetchImpl,
    timeoutMs,
    retries: 1,
    useEnvProxy: true,
    env,
  });
  if (!res.ok) {
    throw new Error(`Gemini cover image API HTTP ${res.status}`);
  }
  const json =
    typeof res.json === "function"
      ? await res.json()
      : JSON.parse(Buffer.from(res.buffer || []).toString("utf8"));
  const parts = json?.candidates?.[0]?.content?.parts || [];
  const inline = parts.find((p) => p?.inlineData?.data);
  if (!inline) {
    throw new Error("Gemini cover image API 未返回图像数据");
  }
  const buf = Buffer.from(inline.inlineData.data, "base64");
  const mime = String(inline.inlineData.mimeType || "image/png");
  const ext = mime.includes("webp") ? ".webp" : mime.includes("jpeg") ? ".jpg" : ".png";
  const out = `${rawOutPath}${ext}`;
  writeFileSync(out, buf);
  return { rawPath: out, tool: `Gemini (${model})` };
}

export function detectChromeBinary(execImpl = defaultExec) {
  for (const candidate of CHROME_CANDIDATES) {
    if (candidate.startsWith("/")) {
      if (existsSync(candidate)) return candidate;
    } else {
      try {
        const resolved = execImpl("which", [candidate]).trim();
        if (resolved) return resolved;
      } catch {
        // continue
      }
    }
  }
  return null;
}

export function formatCoverBadgeText({ date = "", issue = "", brandLabel = "LexAIDaily" } = {}) {
  const mmdd = /^\d{4}-\d{2}-\d{2}$/.test(String(date || "").trim())
    ? String(date).trim().slice(5)
    : "";
  const compactIssue = String(issue || "").replace(/\s+/g, "").trim();
  if (mmdd && compactIssue) return `${brandLabel}·${mmdd}-${compactIssue}`;
  if (mmdd) return `${brandLabel}·${mmdd}`;
  if (compactIssue) return `${brandLabel}·${compactIssue}`;
  return brandLabel;
}

/**
 * Builds the 2x Retina (1800x766) HTML/CSS editorial cover template:
 * Left ~58%: deep charcoal gradient scrim + vermilion `LexAIDaily·MM-DD-第NNN期` badge + 2-line bold Chinese hook.
 * Right ~42%+: full-bleed Economist-style AI conceptual illustration.
 */
export function buildCoverCompositeHtml({
  bgFileUrl,
  date,
  issue = "",
  hookLines = [],
  brandLabel = "LexAIDaily",
  subtitleLabel = "法律AI实务雷达",
}) {
  const badgeText = formatCoverBadgeText({ date, issue, brandLabel });
  const line1 = String(hookLines[0] || "法律AI早报").trim();
  const line2 = String(hookLines[1] || "").trim();

  const maxUnits = Math.max(
    measureDisplayUnits(line1),
    line2 ? measureDisplayUnits(line2) : 0,
  );
  // Dynamic hero font size on 1800x766 canvas (+15% scaled for maximum mobile feed legibility)
  let fontSizePx = 140;
  if (maxUnits > 8.5) fontSizePx = 106;
  else if (maxUnits > 7.2) fontSizePx = 120;
  else if (maxUnits > 6.0) fontSizePx = 131;

  const width = COVER_WIDTH * RENDER_SCALE;
  const height = COVER_HEIGHT * RENDER_SCALE;

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body {
    width: ${width}px;
    height: ${height}px;
    overflow: hidden;
    background: #161614;
    font-family: "PingFang SC", "Hiragino Sans GB", "Noto Sans CJK SC", "Source Han Sans SC", "STHeiti", "Microsoft YaHei", sans-serif;
    -webkit-font-smoothing: antialiased;
  }
  .canvas {
    position: relative;
    width: ${width}px;
    height: ${height}px;
    background: #161614;
    overflow: hidden;
  }
  .bg-img {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    object-fit: cover;
    object-position: right center;
  }
  .scrim {
    position: absolute;
    inset: 0;
    background: linear-gradient(
      90deg,
      rgba(22, 22, 20, 0.98) 0%,
      rgba(22, 22, 20, 0.94) 35%,
      rgba(22, 22, 20, 0.80) 49%,
      rgba(22, 22, 20, 0.24) 68%,
      rgba(22, 22, 20, 0.0) 84%
    );
  }
  .vignette {
    position: absolute;
    inset: 0;
    background: radial-gradient(ellipse at 76% 50%, rgba(22,22,20,0) 35%, rgba(14,14,12,0.34) 100%);
  }
  .top-rule {
    position: absolute;
    top: 0;
    left: 0;
    right: 0;
    height: 8px;
    background: linear-gradient(90deg, #C03F13 0%, #C03F13 48%, rgba(192, 63, 19, 0.28) 100%);
  }
  .left-panel {
    position: absolute;
    top: 0;
    left: 0;
    width: 60%;
    height: 100%;
    padding: 64px 44px 58px 72px;
    display: flex;
    flex-direction: column;
    justify-content: space-between;
  }
  .badge-row {
    display: flex;
    align-items: center;
    gap: 18px;
  }
  .badge {
    display: inline-flex;
    align-items: center;
    background: #C03F13;
    color: #F6F0E6;
    font-size: 32px;
    font-weight: 800;
    letter-spacing: 0.06em;
    padding: 12px 24px;
    line-height: 1;
    white-space: nowrap;
  }
  .hook-wrap {
    display: flex;
    align-items: stretch;
    gap: 28px;
    margin: 10px 0;
  }
  .accent-bar {
    width: 12px;
    flex: 0 0 12px;
    background: #C03F13;
    border-radius: 2px;
  }
  .hook-lines {
    display: flex;
    flex-direction: column;
    gap: 22px;
    justify-content: center;
  }
  .hook-line {
    font-size: ${fontSizePx}px;
    font-weight: 800;
    line-height: 1.12;
    letter-spacing: -0.015em;
    color: #F6F0E6;
    text-shadow: 0 6px 28px rgba(0, 0, 0, 0.65);
    white-space: nowrap;
  }
  .hook-line.line-2 {
    color: #F0D9B5;
  }
  .footer-row {
    display: flex;
    align-items: center;
    gap: 18px;
  }
  .footer-line {
    width: 52px;
    height: 3px;
    background: rgba(216, 178, 110, 0.72);
  }
  .footer-text {
    color: rgba(242, 234, 223, 0.78);
    font-size: 29px;
    font-weight: 500;
    letter-spacing: 0.14em;
  }
</style>
</head>
<body>
  <div class="canvas">
    ${bgFileUrl ? `<img class="bg-img" src="${escapeHtml(bgFileUrl)}" alt="" />` : ""}
    <div class="scrim"></div>
    <div class="vignette"></div>
    <div class="top-rule"></div>
    <div class="left-panel">
      <div class="badge-row">
        <span class="badge">${escapeHtml(badgeText)}</span>
      </div>
      <div class="hook-wrap">
        <div class="accent-bar"></div>
        <div class="hook-lines">
          <div class="hook-line line-1">${escapeHtml(line1)}</div>
          ${line2 ? `<div class="hook-line line-2">${escapeHtml(line2)}</div>` : ""}
        </div>
      </div>
      <div class="footer-row">
        <span class="footer-line"></span>
        <span class="footer-text">${escapeHtml(subtitleLabel)}</span>
      </div>
    </div>
  </div>
</body>
</html>`;
}

/**
 * Composites the raw AI background + programmatic Chinese typography into an exact 900x383 JPEG.
 * Uses local headless Chrome (2x Retina) + ffmpeg/sips/Pillow downsample; falls back to crop-only
 * if Chrome is unavailable in headless CI environments.
 */
export function renderWechatCoverComposite({
  bgPath,
  outputPath,
  date,
  issue = "",
  hookLines = [],
  execImpl = defaultExec,
  chromePath = null,
  imageProcessor = null,
} = {}) {
  mkdirSync(path.dirname(outputPath), { recursive: true });
  const resolvedChrome = chromePath || detectChromeBinary(execImpl);
  const processCoverFn = imageProcessor?.processWechatCover || processWechatCover;

  if (!resolvedChrome) {
    if (!bgPath || !existsSync(bgPath)) {
      throw new Error("未检测到 Chrome 且缺少底图文件，无法渲染封面");
    }
    const cropped = processCoverFn({
      inputPath: bgPath,
      outputPath,
      width: COVER_WIDTH,
      height: COVER_HEIGHT,
    });
    return {
      ...cropped,
      composited: false,
      renderer: "fallback-crop-only",
    };
  }

  const tmpDir = mkdtempSync(path.join(os.tmpdir(), "lexai-cover-render-"));
  try {
    const htmlPath = path.join(tmpDir, "cover.html");
    const rawPngPath = path.join(tmpDir, "cover-2x.png");
    const bgFileUrl = bgPath && existsSync(bgPath) ? pathToFileURL(path.resolve(bgPath)).href : "";
    const html = buildCoverCompositeHtml({ bgFileUrl, date, issue, hookLines });
    writeFileSync(htmlPath, html, "utf8");

    const w = COVER_WIDTH * RENDER_SCALE;
    const h = COVER_HEIGHT * RENDER_SCALE;
    execImpl(resolvedChrome, [
      "--headless=new",
      "--disable-gpu",
      "--no-sandbox",
      "--hide-scrollbars",
      "--force-device-scale-factor=1",
      `--window-size=${w},${h}`,
      `--screenshot=${rawPngPath}`,
      pathToFileURL(htmlPath).href,
    ]);

    if (!existsSync(rawPngPath)) {
      throw new Error("Chrome 无头渲染未生成 PNG 截图");
    }

    const processed = processCoverFn({
      inputPath: rawPngPath,
      outputPath,
      width: COVER_WIDTH,
      height: COVER_HEIGHT,
    });
    const verified = inspectJpeg(processed.outputPath || outputPath);
    return {
      outputPath: processed.outputPath || outputPath,
      width: verified.width,
      height: verified.height,
      bytes: verified.bytes,
      composited: true,
      renderer: `chrome-headless-2x+${processed.engine || "jpeg"}`,
    };
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
}

export function resolveCachedCoverBgPath(repoRoot, date) {
  const dir = path.join(repoRoot, ".local", "cover-bg");
  if (!existsSync(dir)) return null;
  for (const ext of [".png", ".jpg", ".jpeg", ".webp"]) {
    const p = path.join(dir, `${date}-bg${ext}`);
    if (existsSync(p)) return p;
  }
  return null;
}

export function resolveRecentCachedCoverBg(repoRoot, date, { lookbackDays = 2 } = {}) {
  const days = Math.max(0, Math.floor(Number(lookbackDays ?? 2)));
  const candidates = [];
  for (let offset = 1; offset <= days; offset += 1) {
    const d = shiftDateString(date, -offset);
    const p = resolveCachedCoverBgPath(repoRoot, d);
    if (p) {
      const sortKey = createHash("sha256").update(`${date}:cover-bg:${d}`, "utf8").digest("hex");
      candidates.push({ date: d, bgPath: p, sortKey });
    }
  }
  if (candidates.length === 0) return null;
  candidates.sort((a, b) => a.sortKey.localeCompare(b.sortKey));
  return { date: candidates[0].date, bgPath: candidates[0].bgPath };
}

export function cacheCoverBg(repoRoot, date, srcPath) {
  if (!srcPath || !existsSync(srcPath)) return null;
  const dir = path.join(repoRoot, ".local", "cover-bg");
  mkdirSync(dir, { recursive: true });
  const ext = path.extname(srcPath).toLowerCase() || ".png";
  const dest = path.join(dir, `${date}-bg${ext}`);
  if (path.resolve(srcPath) !== path.resolve(dest)) {
    copyFileSync(srcPath, dest);
  }
  return dest;
}

function loadContextForDate(repoRoot, date) {
  const visualsPath = path.join(repoRoot, "data", "visuals", `${date}.json`);
  const bundlePath = path.join(repoRoot, "data", "bundles", `${date}.json`);
  const draftPath = path.join(repoRoot, "data", "candidates", date, "curated-draft.json");

  const visuals = readJsonIfExists(visualsPath);
  const bundle = readJsonIfExists(bundlePath) || readJsonIfExists(draftPath);
  const items = Array.isArray(bundle?.items) ? bundle.items : [];
  const leadItem = items.find((it) => it?.headline) || items[0] || null;

  const fallbackTitle =
    visuals?.selected_title ||
    visuals?.title_candidates?.find((c) => c.recommended)?.title ||
    visuals?.title_candidates?.[0]?.title ||
    leadItem?.title ||
    `${date.slice(5)} 法律AI早报`;

  return { visualsPath, visuals, leadItem, issue: bundle?.meta?.issue || "", fallbackTitle };
}

/**
 * Standalone cover generation orchestrator:
 *   1. Resolves selected title (CLI `--title` > `data/visuals/YYYY-MM-DD.json#selected_title` > lead item).
 *   2. Plans 2-line Chinese hook + Economist-style right-side metaphor prompt.
 *   3. Acquires background (`--raw-bg` > `--reuse-bg` cache > injected/Gemini generator > baseline fallback).
 *   4. Composites 900x383 JPEG cover with crisp typography overlay.
 *   5. Updates `data/visuals/YYYY-MM-DD.json` & `design/ASSETS.md`.
 */
export async function generateWechatCoverForTitle({
  repoRoot = DEFAULT_REPO_ROOT,
  date = getLocalDateString(new Date().toISOString(), "Asia/Shanghai"),
  title = null,
  issue = null,
  hook = null,
  rawBg = null,
  reuseBg = false,
  offline = false,
  dryRun = false,
  imageProvider = "auto",
  imageGenerator = null,
  creativePlanner = null,
  compositeRenderer = null,
  imageProcessor = null,
  env = null,
  fetchImpl = globalThis.fetch,
  execImpl = defaultExec,
  nowIso = new Date().toISOString(),
} = {}) {
  if (!DATE_RE.test(String(date || ""))) {
    throw new Error(`非法日期格式（要求 YYYY-MM-DD）：${date}`);
  }

  const resolvedEnv = env || loadLocalEnv(repoRoot, process.env);
  const ctx = loadContextForDate(repoRoot, date);
  const resolvedTitle = String(title || ctx.fallbackTitle || "").trim();
  const resolvedIssue = String(issue || ctx.issue || "").trim();
  if (!resolvedTitle) {
    throw new Error(`无法确定 ${date} 的封面标题，请通过 --title 指定`);
  }

  const plan = await planCoverCreative({
    title: resolvedTitle,
    category: ctx.leadItem?.category || "",
    summary: ctx.leadItem?.summary || "",
    hookOverride: hook,
    offline,
    env: resolvedEnv,
    fetchImpl,
    creativePlanner,
  });

  const coverRelPath = dailyCoverRelativePath(date);
  const absCoverPath = path.join(repoRoot, coverRelPath);

  if (dryRun) {
    return {
      date,
      dryRun: true,
      styleVersion: COVER_STYLE_VERSION,
      title: resolvedTitle,
      hookLines: plan.hookLines,
      visualMetaphor: plan.visualMetaphor,
      prompt: plan.prompt,
      planSource: plan.source,
      coverPath: coverRelPath,
      cachedBgPath: resolveCachedCoverBgPath(repoRoot, date),
    };
  }

  const tmpDir = mkdtempSync(path.join(os.tmpdir(), "lexai-cover-gen-"));
  try {
    let bgPath = null;
    let bgSource = null;
    let fallback = false;
    let note = null;

    if (rawBg) {
      const absRaw = path.resolve(rawBg);
      if (!existsSync(absRaw)) {
        throw new Error(`指定的 --raw-bg 文件不存在：${absRaw}`);
      }
      bgPath = cacheCoverBg(repoRoot, date, absRaw) || absRaw;
      bgSource = "Antigravity Nano Banana / Pre-generated + cover-v1 Overlay";
    } else if (reuseBg) {
      const cached = resolveCachedCoverBgPath(repoRoot, date);
      if (cached) {
        bgPath = cached;
        bgSource = "Cached cover-v1 BG + Re-rendered Overlay";
      } else {
        note = "reuse_bg_cache_miss_fallback";
      }
    }

    if (!bgPath && typeof imageGenerator === "function") {
      const gen = await imageGenerator({
        date,
        title: resolvedTitle,
        hookLines: plan.hookLines,
        prompt: plan.prompt,
        rawOutPath: path.join(tmpDir, `${date}-cover-bg`),
      });
      if (gen?.rawPath && existsSync(gen.rawPath)) {
        bgPath = cacheCoverBg(repoRoot, date, gen.rawPath) || gen.rawPath;
        bgSource = `${gen.tool || "Injected CoverGenerator"} + cover-v1 Overlay`;
      }
    } else if (!bgPath && !offline && imageProvider !== "none" && resolvedEnv?.GEMINI_API_KEY) {
      try {
        const gen = await defaultGeminiCoverImageGenerator({
          prompt: plan.prompt,
          rawOutPath: path.join(tmpDir, `${date}-cover-bg`),
          env: resolvedEnv,
          fetchImpl,
        });
        if (gen?.rawPath && existsSync(gen.rawPath)) {
          bgPath = cacheCoverBg(repoRoot, date, gen.rawPath) || gen.rawPath;
          bgSource = `${gen.tool} + cover-v1 Overlay`;
        }
      } catch (err) {
        note = `gemini_cover_failed: ${err?.message || err}`;
      }
    }

    let reusedFromDate = null;
    if (!bgPath) {
      // Hybrid fallback when quota is insufficient:
      //   1. Non-baseline illustration already bound to today's lead item;
      //   2. Recent 2-day raw cover-v1 background cached in .local/cover-bg/{D-1,D-2}-bg.*;
      //   3. Recent 2-day v3.0 illustration from design/assets/illustrations/;
      //   4. Built-in baseline-{category_slug}-v3.webp.
      const leadCat = ctx.leadItem?.category || "模型与技术";
      const leadId = ctx.leadItem?.id || ctx.visuals?.cover?.lead_item_id || null;
      const leadManifestEntry = leadId ? ctx.visuals?.items?.[leadId] : null;
      const leadRel = typeof leadManifestEntry?.image_path === "string" ? leadManifestEntry.image_path.trim() : "";
      const leadBase = leadRel ? path.basename(leadRel) : "";
      const leadAbs = leadRel ? path.join(repoRoot, leadRel) : null;

      if (leadAbs && existsSync(leadAbs) && !BASELINE_ILLUSTRATION_FILENAME_RE.test(leadBase)) {
        bgPath = leadAbs;
        fallback = Boolean(leadManifestEntry?.fallback);
        const m = DATED_ILLUSTRATION_FILENAME_RE.exec(leadBase);
        reusedFromDate = leadManifestEntry?.reused_from_date || (m && m[1] !== date ? m[1] : null);
        bgSource = `cover-v1 Overlay on ${leadBase}${reusedFromDate ? ` (reused ${reusedFromDate})` : ""}`;
        if (!note && fallback) note = reusedFromDate ? `hybrid_reuse_${reusedFromDate}` : "lead_item_bg";
      } else {
        const recentCachedBg = resolveRecentCachedCoverBg(repoRoot, date, { lookbackDays: 2 });
        if (recentCachedBg) {
          bgPath = recentCachedBg.bgPath;
          fallback = true;
          reusedFromDate = recentCachedBg.date;
          bgSource = `cover-v1 Overlay on cached ${path.basename(bgPath)} (reused ${reusedFromDate})`;
          note = note ? `${note};hybrid_reuse_cover_bg_${reusedFromDate}` : `hybrid_reuse_cover_bg_${reusedFromDate}`;
        } else {
          const picker = createHybridIllustrationFallbackPicker({ repoRoot, date, lookbackDays: 2 });
          const picked = picker.pickAnyCategoryFallback(leadCat);
          const pickedAbs = path.join(repoRoot, picked.image_path);
          bgPath = existsSync(pickedAbs) ? pickedAbs : null;
          fallback = true;
          reusedFromDate = picked.reused_from_date || null;
          bgSource = bgPath
            ? `cover-v1 Overlay on ${path.basename(bgPath)}${reusedFromDate ? ` (reused ${reusedFromDate})` : " (fallback)"}`
            : "cover-v1 Dark Editorial Typography Card";
          if (!note) {
            note = reusedFromDate ? `hybrid_reuse_${reusedFromDate}` : "no_raw_bg_fallback";
          }
        }
      }
    }

    const renderFn = compositeRenderer || renderWechatCoverComposite;
    const rendered = await renderFn({
      bgPath,
      outputPath: absCoverPath,
      date,
      issue: resolvedIssue,
      hookLines: plan.hookLines,
      execImpl,
      imageProcessor,
    });

    const verified = inspectJpeg(rendered.outputPath || absCoverPath);
    const coverEntry = {
      path: coverRelPath,
      imageUrl: dailyCoverWebUrl(date),
      width: verified.width,
      height: verified.height,
      format: "jpg",
      bytes: verified.bytes,
      lead_item_id: ctx.leadItem?.id || ctx.visuals?.cover?.lead_item_id || null,
      fallback,
      style_version: COVER_STYLE_VERSION,
      title_used: resolvedTitle,
      hook_lines: plan.hookLines,
      visual_metaphor: plan.visualMetaphor,
      prompt: plan.prompt,
      composited: Boolean(rendered.composited),
      renderer: rendered.renderer || "unknown",
      ...(reusedFromDate ? { reused_from_date: reusedFromDate } : {}),
      ...(note ? { note } : {}),
    };

    const nextVisuals = ctx.visuals
      ? {
          ...ctx.visuals,
          selected_title: title ? resolvedTitle : ctx.visuals.selected_title || resolvedTitle,
          cover: coverEntry,
        }
      : {
          schema_version: "1.0",
          date,
          generated_at: nowIso,
          spec_version: "v3.0",
          source_kind: "cover-standalone",
          cover: coverEntry,
          title_candidates: [
            { rank: 1, recommended: true, angle: "选定标题", title: resolvedTitle },
          ],
          selected_title: resolvedTitle,
          items: {},
        };

    writeJsonAtomic(ctx.visualsPath, nextVisuals);

    const leadCategory = ctx.leadItem?.category || "模型与技术";
    const ledgerResult = upsertDailyAssetRecords(
      repoRoot,
      [
        {
          path: coverRelPath,
          category: leadCategory,
          categorySlug: categoryToSlug(leadCategory),
          width: verified.width,
          height: verified.height,
          aspect: "2.35:1 公众号封面",
          bytes: verified.bytes,
          tool: bgSource,
          date,
          prompt: plan.prompt,
          kind: "cover",
        },
      ],
      { dryRun: false },
    );

    return {
      date,
      dryRun: false,
      styleVersion: COVER_STYLE_VERSION,
      title: resolvedTitle,
      hookLines: plan.hookLines,
      visualMetaphor: plan.visualMetaphor,
      prompt: plan.prompt,
      planSource: plan.source,
      coverPath: coverRelPath,
      absCoverPath,
      width: verified.width,
      height: verified.height,
      bytes: verified.bytes,
      fallback,
      ...(reusedFromDate ? { reusedFromDate } : {}),
      composited: Boolean(rendered.composited),
      renderer: rendered.renderer,
      visualsPath: ctx.visualsPath,
      ledgerResult,
    };
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
}

export function parseCliArgs(argv = []) {
  const args = {
    date: null,
    title: null,
    issue: null,
    hook: null,
    rawBg: null,
    reuseBg: false,
    preparePrompt: false,
    imageProvider: "auto",
    offline: false,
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
    else if (key === "--title") args.title = readVal();
    else if (key === "--issue") args.issue = readVal();
    else if (key === "--hook") args.hook = readVal();
    else if (key === "--raw-bg") args.rawBg = readVal();
    else if (key === "--image-provider") args.imageProvider = readVal();
    else if (key === "--reuse-bg") args.reuseBg = true;
    else if (key === "--prepare-prompt") args.preparePrompt = true;
    else if (key === "--offline") args.offline = true;
    else if (key === "--dry-run") args.dryRun = true;
    else if (key === "--json") args.json = true;
    else throw new Error(`未知参数：${token}`);
  }
  return args;
}

async function runCli() {
  const args = parseCliArgs(process.argv.slice(2));
  if (args.help) {
    console.log(
      [
        "用法：npm run cover:generate -- [--date YYYY-MM-DD] [--title <选定标题>] [--hook '第一行|第二行'] [--raw-bg <底图路径>] [--reuse-bg] [--prepare-prompt] [--offline] [--dry-run] [--json]",
        "",
        "说明：",
        "  - 默认读取 data/visuals/YYYY-MM-DD.json 中的 selected_title；传入 --title 时会同步更新 selected_title。",
        "  - 传入 --hook '行1|行2' --reuse-bg 可跳过 AI 生图，秒级重渲染封面大字。",
        "  - 传入 --prepare-prompt 仅输出 cover-v1 英文底图 Prompt 与提炼好的 2 行大字钩子（供外部生图工具调用）。",
      ].join("\n"),
    );
    return;
  }

  const date = args.date || getLocalDateString(new Date().toISOString(), "Asia/Shanghai");

  if (args.preparePrompt) {
    const plan = await generateWechatCoverForTitle({
      repoRoot: DEFAULT_REPO_ROOT,
      date,
      title: args.title,
      hook: args.hook,
      offline: args.offline,
      dryRun: true,
    });
    console.log(JSON.stringify(plan, null, 2));
    return;
  }

  const res = await generateWechatCoverForTitle({
    repoRoot: DEFAULT_REPO_ROOT,
    date,
    title: args.title,
    issue: args.issue,
    hook: args.hook,
    rawBg: args.rawBg,
    reuseBg: args.reuseBg,
    offline: args.offline,
    dryRun: args.dryRun,
    imageProvider: args.imageProvider,
  });

  if (args.json) {
    console.log(JSON.stringify(res, null, 2));
  } else {
    console.log(
      `[cover:generate] date=${res.date} style=${res.styleVersion} hook="${res.hookLines.join(" / ")}" composited=${res.composited} bytes=${res.bytes || 0} out=${res.coverPath}`,
    );
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  runCli().catch((err) => {
    console.error(`[cover:generate] FAILED: ${err?.message || err}`);
    process.exit(1);
  });
}
