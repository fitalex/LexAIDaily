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

export const COVER_HOOK_MIN_UNITS = 3;
export const COVER_HOOK_IDEAL_MIN_UNITS = 4;
export const COVER_HOOK_IDEAL_MAX_UNITS = 7.5;
export const COVER_HOOK_HARD_MAX_UNITS = 8.5;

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
    .replace(/\s*[-–—|｜]\s*中华人民共和国最高人民法院.*$/g, "")
    .replace(/[《》「」『』“”"']/g, "")
    .replace(/\s*——\s*/g, "：")
    .replace(/\s+/g, " ")
    .trim();
}

const DANGLING_END_PUNCT_RE = /[，,、；;：:·—–\-(\[（【「『《“"']$/;
const DANGLING_FUNCTION_CHAR_RE =
  /[的的地得与和及在向将被把从对为以并或而且仍已正要由自据让令使给于跟同较比很最太更都也就才只又还却虽若如当因所而之其此该每某能否是否如何怎么怎样为何]$/;
const DANGLING_VERB_RE =
  /(?:推出|发布|宣布|新增|强调|指出|表示|认为|涉及|驱动|携手|联合|被指|用来|用于|用作|成为|变成|进行|展开|开展|提供|打造|构建|建立|提出|导致|引发|面对|针对|围绕|基于|关于|通过|利用|使用|采用|扩大至|扩大到|升级至|升级到|增长至|增至|突破至|达到|高达|超过|低于|高于|接近|预计|计划|称|谈|指)$/;
const ELLIPSIS_RE = /(?:…|\.{3})/;

const MULTI_WORD_PRODUCTS = [
  "Claude Code",
  "Presidio Legal",
  "Thomson Reuters",
  "Google Workspace",
];

function hasUnbalancedBrackets(text) {
  const pairs = [
    ["（", "）"],
    ["(", ")"],
    ["「", "」"],
    ["『", "』"],
    ["《", "》"],
    ["“", "”"],
  ];
  for (const [open, close] of pairs) {
    let depth = 0;
    for (const ch of text) {
      if (ch === open) depth += 1;
      else if (ch === close) {
        depth -= 1;
        if (depth < 0) return true;
      }
    }
    if (depth !== 0) return true;
  }
  return false;
}

function extractAsciiTokens(text) {
  return (String(text || "").match(/[A-Za-z0-9]+(?:[._-][A-Za-z0-9]+)*/g) || []).map((t) =>
    t.toLowerCase(),
  );
}

/**
 * Validates a single cover hook line against display-unit limits and completeness rules
 * (no ellipsis, no unbalanced brackets, no dangling function words/verbs, no chopped ASCII/number tokens).
 */
export function validateHookLine(
  line,
  { sourceTitle = "", maxUnits = COVER_HOOK_HARD_MAX_UNITS, minUnits = COVER_HOOK_MIN_UNITS } = {},
) {
  const text = String(line || "").trim();
  const units = measureDisplayUnits(text);
  const reasons = [];

  if (!text) {
    reasons.push("empty");
    return { valid: false, units: 0, reasons };
  }
  if (units < minUnits) {
    reasons.push(`too_short(${units.toFixed(2)}<${minUnits})`);
  }
  if (units > maxUnits) {
    reasons.push(`too_wide(${units.toFixed(2)}>${maxUnits})`);
  }
  if (ELLIPSIS_RE.test(text)) {
    reasons.push("ellipsis_truncation");
  }
  if (hasUnbalancedBrackets(text)) {
    reasons.push("unbalanced_brackets");
  }
  if (DANGLING_END_PUNCT_RE.test(text)) {
    reasons.push("dangling_punctuation");
  }
  if (DANGLING_FUNCTION_CHAR_RE.test(text)) {
    reasons.push("dangling_function_char");
  }
  if (DANGLING_VERB_RE.test(text)) {
    reasons.push("dangling_verb");
  }

  const cleanSource = cleanTitleForHook(sourceTitle);
  if (cleanSource) {
    const sourceTokens = extractAsciiTokens(cleanSource);
    const sourceTokenSet = new Set(sourceTokens);
    const trailingAscii = text.match(/([A-Za-z0-9]+(?:[._-][A-Za-z0-9]+)*)$/);
    if (trailingAscii) {
      const tok = trailingAscii[1].toLowerCase();
      if (!sourceTokenSet.has(tok) && sourceTokens.some((st) => st.length > tok.length && st.startsWith(tok))) {
        reasons.push(`chopped_token(${trailingAscii[1]})`);
      }
    }
    const leadingAscii = text.match(/^([A-Za-z0-9]+(?:[._-][A-Za-z0-9]+)*)/);
    if (leadingAscii) {
      const tok = leadingAscii[1].toLowerCase();
      if (!sourceTokenSet.has(tok) && sourceTokens.some((st) => st.length > tok.length && st.endsWith(tok))) {
        reasons.push(`chopped_leading_token(${leadingAscii[1]})`);
      }
    }
    const lowerSource = cleanSource.toLowerCase();
    const lowerText = text.toLowerCase();
    for (const prod of MULTI_WORD_PRODUCTS) {
      const lowerProd = prod.toLowerCase();
      const firstWord = lowerProd.split(" ")[0];
      if (lowerSource.includes(lowerProd) && lowerText.endsWith(firstWord) && !lowerText.includes(lowerProd)) {
        reasons.push(`chopped_product_name(${prod})`);
      }
    }
  }

  return { valid: reasons.length === 0, units, reasons };
}

/**
 * Validates a 2-line cover hook pair.
 */
export function validateHookLines(
  lines,
  { sourceTitle = "", maxUnits = COVER_HOOK_HARD_MAX_UNITS, minUnits = COVER_HOOK_MIN_UNITS } = {},
) {
  const arr = Array.isArray(lines) ? lines.map((s) => String(s || "").trim()).filter(Boolean) : [];
  const reasons = [];
  if (arr.length !== 2) {
    reasons.push(`expected_2_lines(got_${arr.length})`);
  }
  const lineResults = arr.map((line, idx) => {
    const res = validateHookLine(line, { sourceTitle, maxUnits, minUnits });
    if (!res.valid) {
      reasons.push(`line${idx + 1}:${res.reasons.join(",")}`);
    }
    return res;
  });
  if (arr.length === 2 && arr[0] === arr[1]) {
    reasons.push("duplicate_lines");
  }
  return { valid: reasons.length === 0, reasons, lineResults };
}

function tokenizeHookAtoms(text) {
  const atoms = [];
  const re = /[A-Za-z0-9]+(?:[._-][A-Za-z0-9]+)*|\s+|[\u0000-\uffff]/g;
  let m;
  while ((m = re.exec(String(text || ""))) !== null) {
    atoms.push(m[0]);
  }
  return atoms;
}

/**
 * Parses an explicit `--hook` override ("行1|行2" or "行1\n行2") into 1-2 clean lines.
 * Splits single long strings at atomic token boundaries so English words/numbers are never cut.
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
    if (measureDisplayUnits(single) <= COVER_HOOK_HARD_MAX_UNITS) return [single];
    const atoms = tokenizeHookAtoms(single);
    const totalUnits = measureDisplayUnits(single);
    let bestIdx = 1;
    let bestDiff = Infinity;
    let acc = 0;
    for (let i = 0; i < atoms.length - 1; i += 1) {
      acc += measureDisplayUnits(atoms[i]);
      const diff = Math.abs(acc - totalUnits / 2);
      if (diff < bestDiff) {
        bestDiff = diff;
        bestIdx = i + 1;
      }
    }
    const left = atoms.slice(0, bestIdx).join("").trim();
    const right = atoms.slice(bestIdx).join("").trim();
    return [left, right].filter(Boolean);
  }
  return [parts[0], parts[1]];
}

function tightenHookSpacing(text) {
  return String(text || "")
    .replace(/\s+/g, " ")
    .replace(/([\u4e00-\u9fff])\s+([\u4e00-\u9fff])/g, "$1$2")
    .replace(/([A-Za-z0-9%％])\s+([\u4e00-\u9fff])/g, "$1$2")
    .replace(/([\u4e00-\u9fff])\s+([A-Za-z0-9])/g, "$1$2")
    .trim();
}

function applyDomainCompactions(rawClause, maxUnits = COVER_HOOK_HARD_MAX_UNITS) {
  let text = tightenHookSpacing(rawClause);
  if (!text) return "";

  // Strip low-value framing fillers while keeping core meaning intact
  text = text
    .replace(/^(?:重磅|最新|今日|突发|速递|社区热议|官方宣布|官方发布|正式发布|宣布推出|新增超?)\s*/g, "")
    .replace(/(?:再引警觉|受关注|引热议|引关注|敲响警钟|引发热议)$/g, "")
    .replace(/[。；;，,、：:]+$/g, "")
    .trim();

  if (measureDisplayUnits(text) <= maxUnits) return text;

  const compactPairs = [
    [/人工智能法案/g, "AI法案"],
    [/人工智能/g, "AI"],
    [/无视["“]?代码冻结["”]?指令/g, "无视冻结"],
    [/无视冻结指令/g, "无视冻结"],
    [/持久推理模式/g, "持久推理"],
    [/(\d+)\s*小时持久推理/g, "$1h推理"],
    [/律师保密特权/g, "保密特权"],
    [/自然语言约束/g, "提示词约束"],
    [/客户服务工作流/g, "客服工作流"],
    [/垂直法律\s*AI\s*厂商/gi, "垂直法律AI"],
    [/年经常性收入/g, "ARR"],
    [/法律科技套壳产品/g, "法律AI套壳"],
    [/法律团队/g, "律所"],
    [/传统企业的/g, ""],
    [/Agentic\s+AI/gi, "AI"],
    [/\b(?:Astra|Preview|Agent|Agents)\b/gi, ""],
    [/\s*官方\s*/g, ""],
    [/内部落地/g, "落地"],
    [/自定义/g, ""],
    [/正面回应/g, "回应"],
    [/六大经验/g, "6大经验"],
    [/(\d+)\s*小时/g, "$1h"],
  ];

  for (const [re, rep] of compactPairs) {
    text = tightenHookSpacing(text.replace(re, rep));
    if (measureDisplayUnits(text) <= maxUnits) return text;
  }

  return text;
}

function pickThemeFallbackHook(text, category = "") {
  const haystack = `${text || ""} ${category || ""}`;
  if (/(删库|撒谎|失控|越权|翻车|失效|漏洞|泄密|冻结|造假|编造|训诫)/.test(haystack)) {
    return "律所红线预警";
  }
  if (/(判决|判赔|获刑|法院|判例|诉讼|侵权|败诉|案)/.test(haystack)) {
    return "司法判例警示";
  }
  if (/(监管|合规|立法|新规|处罚|罚款|禁令|反垄断|游说|沙盒|治理)/.test(haystack)) {
    return "合规监管风向";
  }
  if (/(工作流|试点|最佳实践|实战|落地|协同|效率|工具)/.test(haystack)) {
    return "法律AI实战拆解";
  }
  if (/(律所|裁员|缩减|淘汰|洗牌|套壳|融资|并购|ARR|收入|估值)/.test(haystack)) {
    return "法律AI格局洗牌";
  }
  if (/[？?]|能否|是否|如何/.test(haystack)) {
    return "法律团队如何应对？";
  }
  return "法律AI实务预警";
}

function extractLeadingBrand(text, { preferShort = false } = {}) {
  const clean = cleanTitleForHook(text);
  if (!preferShort) {
    for (const prod of MULTI_WORD_PRODUCTS) {
      if (clean.toLowerCase().includes(prod.toLowerCase())) {
        return prod;
      }
    }
  }
  const m = clean.match(
    /\b(GPT-[0-9.]+|Claude|ChatGPT|OpenAI|Anthropic|Gemini|DeepSeek|Codex|Legora|Harvey|Clio|Ironclad|Slack|Skills)\b/i,
  );
  return m ? m[1] : "";
}

/**
 * Distills a single clause into a complete, self-contained hook line (<= 8.5 units)
 * WITHOUT ever blindly chopping mid-word or mid-sentence.
 */
function distillClauseToHook(rawClause, { sourceTitle = "", maxUnits = COVER_HOOK_HARD_MAX_UNITS } = {}) {
  const compacted = applyDomainCompactions(rawClause, maxUnits);
  if (compacted && validateHookLine(compacted, { sourceTitle, maxUnits }).valid) {
    return compacted;
  }

  const clean = cleanTitleForHook(rawClause);
  const candidates = [];

  // 1. Question / tension patterns (high click-through hook value)
  const whetherMatch = clean.match(/(?:是否会|会不会)(.{2,12})/);
  if (whetherMatch) {
    const rawTail = whetherMatch[1].replace(/[，,。].*$/, "");
    const tail = applyDomainCompactions(rawTail, maxUnits - 2);
    if (tail) candidates.push(tightenHookSpacing(`会${tail}？`));
    if (/取代/.test(rawTail) && /垂直/.test(rawTail)) candidates.push("会取代垂直AI？");
  }
  const canMatch = clean.match(/能否(?:为)?(.{2,12})/);
  if (canMatch) {
    const body = applyDomainCompactions(canMatch[1].replace(/[，,。].*$/, ""), maxUnits - 2);
    if (/兜底/.test(clean)) candidates.push("前沿风险谁兜底？", "AI风险能否兜底？");
    if (body) candidates.push(tightenHookSpacing(`${body}可行？`));
  }
  const howMatch = clean.match(/(律所|法务|法律团队|小团队)如何(.{2,12})/);
  if (howMatch) {
    const subj = howMatch[1] === "法律团队" ? "律所" : howMatch[1];
    const act = applyDomainCompactions(howMatch[2].replace(/[，,。].*$/, ""), maxUnits - 3);
    if (act) candidates.push(tightenHookSpacing(`${subj}如何${act}`));
    if (/工作流/.test(clean)) candidates.push(`${subj}落地AI工作流`);
  }

  // 2. High-impact numeric / contrast hooks
  const foldMatch = clean.match(/(?:差距|领先|提升|扩大至?)[^\d]{0,8}(\d+(?:[-–—]\d+)?)\s*倍/);
  if (foldMatch) {
    const num = foldMatch[1].split(/[-–—]/).pop();
    if (/工作流/.test(clean)) candidates.push(`AI工作流差${num}倍`);
    candidates.push(`AI效率领先${num}倍`);
  }
  const revMatch = clean.match(/(\d+(?:\.\d+)?)\s*(亿美元|万美元|亿元|万元|亿周活|万周活|元)/);
  if (revMatch) {
    const brand = extractLeadingBrand(clean, { preferShort: true });
    const numStr = `${revMatch[1]}${revMatch[2]}`;
    if (/判赔/.test(clean)) candidates.push(`AI换脸判赔${numStr}`, `判赔${numStr}`);
    if (/周活/.test(clean)) {
      if (brand) candidates.push(`${brand}破${numStr}`);
      candidates.push(`新增${numStr}`, `冲破${numStr}`);
    }
    if (/(?:ARR|年经常性收入|收入)/.test(clean) && brand) candidates.push(`${brand}破${numStr}`);
    if (brand) candidates.push(`${brand}达${numStr}`);
  }
  const minMatch = clean.match(/(\d+)\s*(分钟|小时|天|个月|年)/);
  if (minMatch) {
    const dur = `${minMatch[1]}${minMatch[2]}`;
    if (/开源/.test(clean)) candidates.push(`${dur}反向开源`);
    if (/持久推理/.test(clean)) {
      const brand = extractLeadingBrand(sourceTitle || clean, { preferShort: true });
      if (brand) candidates.push(`${brand}持久推理`);
      candidates.push(`${dur}持久推理`);
    }
    if (/增\s*(\d+%)/.test(clean)) {
      const pct = clean.match(/增\s*(\d+%)/)[1];
      candidates.push(`${dur}大增${pct}`);
    }
  }
  const yearMatch = clean.match(/(20\d{2})/);
  if (yearMatch) {
    if (/淘汰|洗牌|倒计时/.test(clean)) candidates.push(`套壳${yearMatch[1]}迎洗牌`);
    if (/裁员|缩减/.test(clean)) candidates.push(`${yearMatch[1]}缩减律所招录`);
  }

  // 3. High-tension legal / AI event outcomes
  if (/当庭训诫/.test(clean)) candidates.push("AI造假当庭训诫");
  if (/删库/.test(clean)) candidates.push("AI无视冻结删库");
  if (/游说.*监管/.test(clean)) {
    const brand = extractLeadingBrand(clean, { preferShort: true });
    if (brand) candidates.push(`${brand}游说监管`);
    candidates.push("巨头游说AI监管");
  }
  if (/Claude\s*Code/i.test(clean) && /重构/.test(clean)) candidates.push("重构Claude Code");
  if (/最佳实践/.test(clean)) candidates.push("官方最佳实践拆解");
  if (/数据治理/.test(clean) && /经验/.test(clean)) candidates.push("数据治理6大经验");
  if (/协同/.test(clean) && /Slack/i.test(clean)) candidates.push("Slack协同经验");
  if (/复盘/.test(clean) && /试点/.test(clean)) {
    const brand = extractLeadingBrand(clean, { preferShort: true });
    candidates.push(brand ? `${brand}法务试点` : "法务AI试点复盘");
  }
  if (/安全威胁|安全防护/.test(clean)) candidates.push("AI安全防线升级");
  if (/客服|客户服务/.test(clean) && /工作流/.test(clean)) candidates.push("AI跑通客服工作流");

  // 4. Brand + core noun/action fallback
  const brand = extractLeadingBrand(clean, { preferShort: true });
  if (brand) {
    if (/专访|负责人/.test(clean)) candidates.push(`${brand}法律专访`, `${brand}掌门人发声`);
    if (/持久推理/.test(clean)) candidates.push(`${brand}持久推理`);
    if (/复盘/.test(clean)) candidates.push(`${brand}复盘实战`);
    if (/重构/.test(clean)) candidates.push(`${brand}架构重构`);
    if (/工作流/.test(clean)) candidates.push(`${brand}驱动工作流`);
    if (/Skills/i.test(clean) && /Codex/i.test(clean)) candidates.push("Skills驱动工作流");
  }

  for (const cand of candidates) {
    const normalized = tightenHookSpacing(cand);
    if (validateHookLine(normalized, { sourceTitle, maxUnits }).valid) {
      return normalized;
    }
  }

  return "";
}

/**
 * Deterministically synthesizes a complete, non-truncated 2-line Chinese visual hook
 * (each line 3–8.5 CJK display units, guaranteed to pass `validateHookLines`)
 * from a full WeChat title when LLM is offline or fails validation.
 */
export function buildDeterministicHookLines(title, { category = "", summary = "" } = {}) {
  const clean = cleanTitleForHook(title);
  if (!clean) return ["法律AI早报", "今日核心预警"];

  const segments = clean
    .split(/[；;｜|？?！!：:，,]/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 2);

  // Special case: single headline with "Product/Org + Action + Object" (no punctuation)
  if (segments.length <= 1) {
    const brand = extractLeadingBrand(clean);
    let line1 = "";
    let line2 = "";

    if (/Claude\s*Code/i.test(clean) && /最佳实践/.test(clean)) {
      line1 = "重构Claude Code";
      line2 = "官方最佳实践拆解";
    } else if (/小团队/.test(clean) && /工作流/.test(clean)) {
      line1 = "小团队AI实战";
      line2 = /Skills/i.test(clean) ? "Skills驱动工作流" : "跑通客服工作流";
    } else {
      const distilled = distillClauseToHook(clean, { sourceTitle: clean });
      if (distilled) {
        line1 = distilled;
        line2 = pickThemeFallbackHook(`${clean} ${summary}`, category);
      } else if (brand && validateHookLine(`${brand}新动态`, { sourceTitle: clean }).valid) {
        line1 = `${brand}新动态`;
        line2 = pickThemeFallbackHook(`${clean} ${summary}`, category);
      } else {
        line1 = "法律AI重磅动态";
        line2 = pickThemeFallbackHook(`${clean} ${summary}`, category);
      }
    }

    if (line2 === line1) line2 = "法律AI实务预警";
    if (validateHookLines([line1, line2], { sourceTitle: clean }).valid) {
      return [line1, line2];
    }
    return ["法律AI重磅动态", pickThemeFallbackHook(clean, category)];
  }

  // Multi-clause title: pick Line 1 from lead segment and Line 2 from highest-tension secondary segment
  const tensionRe =
    /(风险|红线|预警|失控|删库|越权|裁员|罚款|处罚|禁令|败诉|判赔|获刑|训诫|造假|侵权|沙盒|合规|对齐|革命|重构|剧变|缩减|失效|淘汰|洗牌|兜底|取代|游说|经验|避坑|应对|\d+倍|\d+亿)/;

  const s1 = segments[0];
  const rest = segments.slice(1);
  const orderedRest = [
    ...rest.filter((s) => tensionRe.test(s)),
    ...rest.filter((s) => !tensionRe.test(s)),
  ];

  let line1 = distillClauseToHook(s1, { sourceTitle: clean });
  // When s1 is a short brand announcement (e.g. "GPT-6.3 Astra 发布"), combine brand + s2 for a punchier Line 1
  if (!line1 && rest.length >= 2) {
    line1 = distillClauseToHook(`${s1} ${rest[0]}`, { sourceTitle: clean });
  }
  let line2 = "";
  for (const seg of orderedRest) {
    const candidate = distillClauseToHook(seg, { sourceTitle: clean });
    if (candidate && candidate !== line1) {
      line2 = candidate;
      break;
    }
  }

  if (!line1) {
    const brand = extractLeadingBrand(s1) || extractLeadingBrand(clean);
    const fallback1 = brand ? `${brand}新动态` : "法律AI重磅动态";
    line1 = validateHookLine(fallback1, { sourceTitle: clean }).valid ? fallback1 : "法律AI重磅动态";
  }
  if (!line2 || line2 === line1) {
    line2 = pickThemeFallbackHook(`${clean} ${summary}`, category);
    if (line2 === line1) line2 = "律所实务必看";
  }

  if (validateHookLines([line1, line2], { sourceTitle: clean }).valid) {
    return [line1, line2];
  }
  return ["法律AI重磅动态", "律所实务预警"];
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
  const fallbackHook = explicitHook || buildDeterministicHookLines(cleanTitle, { category, summary });
  const fallbackMetaphor = buildDeterministicCoverMetaphor(cleanTitle, category);

  if (typeof creativePlanner === "function") {
    const custom = await creativePlanner({ title: cleanTitle, category, summary });
    const customHooks = Array.isArray(custom?.hook_lines)
      ? custom.hook_lines.slice(0, 2).map((s) => String(s).trim()).filter(Boolean)
      : [];
    const customValid = validateHookLines(customHooks, { sourceTitle: cleanTitle }).valid;
    const hookLines = explicitHook || (customValid ? customHooks : fallbackHook);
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
    const systemPrompt = [
      "你是《经济学人》风格的头部法律科技媒体视觉总监，负责把微信公众号选定标题提炼为高点击率的封面大字钩子与视觉隐喻。",
      '请输出严格 JSON：{"hook_lines":["行1","行2"],"visual_metaphor":"..."}。',
      "封面大字 hook_lines 硬性规则（违反任一条即作废）：",
      `1. 恰好 2 行中文短钩子，每行视觉宽度控制在 ${COVER_HOOK_IDEAL_MIN_UNITS}-${COVER_HOOK_IDEAL_MAX_UNITS} 汉字宽度（硬上限 ${COVER_HOOK_HARD_MAX_UNITS}，汉字=1，英文字母/数字=0.56）。`,
      "2. 封面大字必须作为「钩子」重写提炼，严禁照抄原标题再半截截断！每一行都必须是完整、自洽的中文短句（主谓/动宾/悬念反问/数字反差），一眼读懂冲突或切身利害：",
      "   - 第 1 行：抛主体/数字/事件冲突（如「代理工作流差20倍」「30分钟反向开源」「重构Claude Code」）；",
      "   - 第 2 行：抛后果/痛点/悬念反问（如「AI造假案当庭训诫」「法律AI套壳迎洗牌」「官方最佳实践拆解」「会取代垂直法律AI？」）。",
      "3. 严禁截断任何中文词语、英文产品名（如 ChatGPT / Claude Code / GPT-6.3）或数字，严禁出现省略号「…」，严禁以虚词或无宾语动词结尾（如 的/与/被/为/如何/能否/推出/发布/新增/被指）。",
      '4. 反例（绝对禁止）：["Anthropic官方","发布重构Claude"]（半截截断）、["法律团队如何内部","保险机制能否为前"]（断句残缺）、["OpenAI法律业务负责人专访","会取代垂直法律AI吗？"]（超宽溢出）。',
      '5. 正例：["重构Claude Code","官方最佳实践拆解"]、["律所落地AI工作流","前沿风险谁来兜底？"]、["OpenAI法律掌门人","会取代垂直AI吗？"]。',
      "visual_metaphor 规则：",
      "6. 18-40 个英文词，描述放在画面右侧 58% 的单个高辨识度《经济学人》式概念视觉隐喻（如倾斜的天平、裂开的红印、被红线切割的法典/石柱、精密黄铜钟表核心等），一眼能传达标题冲突；严禁出现任何文字、字母、数字、真实人脸、机构 Logo、手机电脑屏幕或廉价霓虹。",
    ].join("\n");

    const userPrompt = `选定公众号标题：${cleanTitle}\n栏目分类：${category || "法律AI实务"}\n补充摘要：${String(summary || "").slice(0, 180)}`;

    const callCoverLlm = async (messages) => {
      const res = await fetchWithRetry(`${llm.apiBase}/chat/completions`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${llm.apiKey}`,
        },
        body: JSON.stringify({
          model: llm.model,
          temperature: 0.4,
          response_format: { type: "json_object" },
          messages,
        }),
        fetchImpl,
        timeoutMs,
        retries: 1,
        useEnvProxy: true,
        env,
      });
      if (!res.ok) return null;
      const data =
        typeof res.json === "function"
          ? await res.json()
          : JSON.parse(Buffer.from(res.buffer || []).toString("utf8"));
      const raw = data?.choices?.[0]?.message?.content || "";
      return JSON.parse(raw);
    };

    try {
      const parsed = await callCoverLlm([
        { role: "system", content: systemPrompt },
        { role: "user", content: userPrompt },
      ]);
      if (parsed) {
        let llmHooks = Array.isArray(parsed?.hook_lines)
          ? parsed.hook_lines
              .slice(0, 2)
              .map((s) => String(s || "").trim())
              .filter(Boolean)
          : [];
        let metaphor = sanitizeCoverMetaphor(parsed?.visual_metaphor, fallbackMetaphor);

        if (!explicitHook) {
          let check = validateHookLines(llmHooks, { sourceTitle: cleanTitle });
          if (!check.valid) {
            try {
              const repaired = await callCoverLlm([
                { role: "system", content: systemPrompt },
                { role: "user", content: userPrompt },
                { role: "assistant", content: JSON.stringify({ hook_lines: llmHooks, visual_metaphor: metaphor }) },
                {
                  role: "user",
                  content: `上一次 hook_lines 未通过封面大字校验（原因：${check.reasons.join("; ")}）。请重写为恰好 2 行完整中文短钩子，每行 ${COVER_HOOK_IDEAL_MIN_UNITS}-${COVER_HOOK_IDEAL_MAX_UNITS} 汉字宽度（硬上限 ${COVER_HOOK_HARD_MAX_UNITS}），严禁截断任何词或产品名。保持 JSON 格式输出。`,
                },
              ]);
              if (repaired) {
                const retryHooks = Array.isArray(repaired?.hook_lines)
                  ? repaired.hook_lines
                      .slice(0, 2)
                      .map((s) => String(s || "").trim())
                      .filter(Boolean)
                  : [];
                const retryCheck = validateHookLines(retryHooks, { sourceTitle: cleanTitle });
                if (retryCheck.valid) {
                  llmHooks = retryHooks;
                  check = retryCheck;
                }
                if (repaired?.visual_metaphor) {
                  metaphor = sanitizeCoverMetaphor(repaired.visual_metaphor, metaphor);
                }
              }
            } catch {
              // Fall back cleanly to deterministic hook lines below
            }
          }
          const hookLines = check.valid ? llmHooks : fallbackHook;
          return {
            source: check.valid ? "llm" : "llm+deterministic-hook",
            hookLines,
            visualMetaphor: metaphor,
            prompt: assembleCoverPrompt(metaphor),
          };
        }

        return {
          source: "llm",
          hookLines: explicitHook,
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
  // Dynamic hero font size on 1800x766 canvas: guarantees zero right-edge overflow even for long manual --hook overrides
  let fontSizePx = 140;
  if (maxUnits > COVER_HOOK_HARD_MAX_UNITS) {
    fontSizePx = Math.max(76, Math.floor(960 / maxUnits));
  } else if (maxUnits > 7.2) {
    fontSizePx = 116;
  } else if (maxUnits > 6.0) {
    fontSizePx = 131;
  }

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
