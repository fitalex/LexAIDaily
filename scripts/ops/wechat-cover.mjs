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

export const COVER_HOOK_MIN_UNITS = 4;
export const COVER_HOOK_IDEAL_MIN_UNITS = 5;
export const COVER_HOOK_IDEAL_MAX_UNITS = 8;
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

const GENERIC_HOOK_CLICHE_RE =
  /^(?:(?:法律\s*AI|AI|律所|法务|行业|每日|今日)?(?:重磅动态|最新动态|核心预警|实务预警|实战拆解|实务拆解|格局洗牌|红线预警|实务必看|早报|实务雷达|合规观察|行业风向|前沿动态|深度解析|焦点透视|合规冲击一线)|合规监管风向|司法判例警示|法律团队如何应对|律所与法务如何避坑|美国法院判例速递|中国互联网协会发布|[A-Za-z0-9._-]{2,18}新动态)[？?！!]?$/i;

const GENERIC_HOOK_CLICHE_SUFFIX_RE =
  /(?:重磅动态|最新动态|核心预警|实务预警|红线预警|实务必看|监管风向|判例警示|格局洗牌|新动态|合规冲击一线)$/;

const HOOK_TENSION_SIGNAL_RE =
  /(?:\d+(?:\.\d+)?\s*(?:%|％|倍|亿|万|元|小时|h|分钟|天|个月|月|年|大|批|件|条)|[？?！!]|判赔|判违法|判处|被判|改判|宣判|重判|裁决|驳回|上诉|违法|训诫|制裁|获刑|起诉|被诉|索赔|删库|失控|解约|侵权|造假|洗牌|淘汰|攻击|漂移|限速|兜底|取代|护栏|义务|开源|重构|闭卷|口试|提速|直降|大降|暴涨|爆表|翻车|避坑|红线|底线|禁令|游说|泄密|隐私|追踪|第三方|冒充|三倍|整治|防线|作弊|删证据|违命|别再|谁来|为何|能否|如何|会.{1,6}[？?]|破\d|差\d|减\d|降\d|省\d|增\d|融|门户|工作流|提示词|最佳实践|试点|经验|协同|治理|问责|排版|看屏|国标|自托管|惹议|宪法|推理|编码|绕开|卡在|消失|责任|归企业|追责|担责|自主|核验|草案|初审|审议|立法|新政|新规|备案|指南|规划|部署|转型|司法|监管|合规|算法|代理|智能体|数据规则|AI法)/i;

const BARE_ATTRIBUTION_SUFFIX_RE =
  /(?:研究院|官方|法院|中院|高院|判例|案例|法讯|资讯|快讯|协会|观点|早报|速递|报告|白皮书|日报|专栏|专访|律所|律师事务所|CEO|CTO|CFO|创始人|负责人)$/i;

const SUBJECTLESS_FRAGMENT_RE =
  /^(?:索赔|判赔|获刑|罚款|赔偿|退赔|被判|增长|新增|下降|减少|提速|增|降|涨|跌)\s*\d/;

const MULTI_WORD_PRODUCTS = [
  "Claude Code",
  "Claude Opus",
  "Claude Sonnet",
  "Presidio Legal",
  "Thomson Reuters",
  "Google Workspace",
];

function isBareAttributionLine(text, cleanSource = "") {
  const normalized = tightenHookSpacing(text);
  if (!normalized) return false;
  if (cleanSource) {
    const colonIdx = cleanSource.search(/[：:]/);
    if (colonIdx > 0) {
      const prefix = tightenHookSpacing(cleanSource.slice(0, colonIdx));
      if (prefix && normalized.toLowerCase() === prefix.toLowerCase() && !HOOK_TENSION_SIGNAL_RE.test(normalized)) {
        return true;
      }
    }
  }
  if (BARE_ATTRIBUTION_SUFFIX_RE.test(normalized) && !HOOK_TENSION_SIGNAL_RE.test(normalized)) {
    return true;
  }
  return false;
}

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
 * Validates a single cover hook line against display-unit limits, completeness,
 * concrete case/problem specificity, and hook rules.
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
  if (GENERIC_HOOK_CLICHE_RE.test(text) || GENERIC_HOOK_CLICHE_SUFFIX_RE.test(text)) {
    reasons.push("generic_cliche");
  }
  if (SUBJECTLESS_FRAGMENT_RE.test(text)) {
    reasons.push("subjectless_fragment");
  }

  const cleanSource = cleanTitleForHook(sourceTitle);
  if (isBareAttributionLine(text, cleanSource)) {
    reasons.push("bare_attribution");
  }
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

const TITLE_ANCHOR_STOP_BIGRAMS = new Set([
  "法律",
  "实务",
  "行业",
  "今日",
  "每日",
  "早报",
  "如何",
  "怎么",
  "在哪",
  "冲击",
  "一线",
  "发布",
  "宣布",
  "推出",
  "最新",
  "重磅",
]);

function canonicalizeForTitleMatch(text) {
  return convertChineseOrdinals(cleanTitleForHook(text))
    .toLowerCase()
    .replace(/人工智能/g, "ai")
    .replace(/最高人民法院/g, "最高法")
    .replace(/国家互联网信息办公室|国家网信办/g, "网信办")
    .replace(/全国人大常委会|全国人大/g, "人大")
    .replace(/律师事务所|法律团队/g, "律所")
    .replace(/智能体|代理式/g, "agent")
    .replace(/代理/g, "agent")
    .replace(/解除|解约/g, "解约")
    .replace(/编造案例|造假/g, "造假")
    .replace(/个人信息/g, "隐私")
    .replace(/工作成果/g, "成果");
}

function hasTitleAnchor(lines, sourceTitle) {
  const cleanSource = cleanTitleForHook(sourceTitle);
  if (!cleanSource || cleanSource.length < 4) return true;
  if (/^(?:\d{1,2}[-./月]\d{1,2}日?\s*)?(?:法律\s*AI\s*(?:早报|实务雷达))$/i.test(cleanSource)) {
    return true;
  }

  const canonSource = canonicalizeForTitleMatch(cleanSource);
  const canonHooks = canonicalizeForTitleMatch(lines.join(" "));
  if (!canonSource || !canonHooks) return true;

  const sourceAscii = extractAsciiTokens(canonSource).filter(
    (t) => t.length >= 2 && !["ai", "llm", "the", "for", "and", "with"].includes(t),
  );
  const hookAscii = new Set(extractAsciiTokens(canonHooks));
  if (sourceAscii.some((t) => hookAscii.has(t))) return true;

  const sourceCjk = [...canonSource.replace(/[^\u4e00-\u9fff]/g, "")];
  const hookCjkStr = canonHooks.replace(/[^\u4e00-\u9fff]/g, "");
  for (let i = 0; i < sourceCjk.length - 1; i += 1) {
    const bg = sourceCjk[i] + sourceCjk[i + 1];
    if (TITLE_ANCHOR_STOP_BIGRAMS.has(bg)) continue;
    if (hookCjkStr.includes(bg)) return true;
  }

  return false;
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
  if (arr.length === 2 && !arr.some((line) => HOOK_TENSION_SIGNAL_RE.test(line))) {
    reasons.push("weak_hook_tension");
  }
  if (arr.length === 2 && sourceTitle && !hasTitleAnchor(arr, sourceTitle)) {
    reasons.push("off_topic_from_title");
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

const CJK_DIGIT_MAP = {
  零: 0,
  一: 1,
  二: 2,
  两: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9,
};

function parseSimpleChineseInt(raw) {
  const s = String(raw || "").trim();
  if (!s) return null;
  if (/^\d+$/.test(s)) return Number(s);
  if (s === "十") return 10;
  if (s.includes("十")) {
    const [tensRaw, onesRaw] = s.split("十");
    const tens = tensRaw ? CJK_DIGIT_MAP[tensRaw] : 1;
    const ones = onesRaw ? CJK_DIGIT_MAP[onesRaw] : 0;
    if (tens === undefined || ones === undefined) return null;
    return tens * 10 + ones;
  }
  if (s.length === 1 && CJK_DIGIT_MAP[s] !== undefined) {
    return CJK_DIGIT_MAP[s];
  }
  return null;
}

function convertChineseOrdinals(text) {
  return String(text || "").replace(/第([一二三四五六七八九十两]{1,3})([批条次期届])/g, (m, numRaw, unit) => {
    const n = parseSimpleChineseInt(numRaw);
    return n !== null ? `第${n}${unit}` : m;
  });
}

function applyDomainCompactions(rawClause, maxUnits = COVER_HOOK_HARD_MAX_UNITS) {
  let text = tightenHookSpacing(convertChineseOrdinals(rawClause));
  if (!text) return "";

  // Strip low-value framing fillers and parenthetical year ranges while keeping core meaning intact
  text = text
    .replace(/[（(]\s*20\d{2}\s*[—–\-~至]+\s*20\d{2}\s*年?\s*[）)]/g, "")
    .replace(/^(?:重磅|最新|今日|突发|速递|社区热议|官方宣布|官方发布|正式发布|宣布推出|新增超?)\s*/g, "")
    .replace(/(?:再引警觉|受关注|引热议|引关注|敲响警钟|引发热议)$/g, "")
    .replace(/[。；;，,、：:]+$/g, "")
    .trim();

  if (measureDisplayUnits(text) <= maxUnits) return text;

  const compactPairs = [
    [/中华人民共和国最高人民法院/g, "最高法"],
    [/最高人民法院/g, "最高法"],
    [/国家互联网信息办公室/g, "网信办"],
    [/国家网信办/g, "网信办"],
    [/全国人大常委会/g, "人大常委会"],
    [/深度合成服务算法备案信息公告/g, "深度合成算法备案"],
    [/深度合成服务算法备案/g, "深度合成算法备案"],
    [/算法备案信息公告/g, "算法备案"],
    [/个人信息处理指南/g, "个信指南"],
    [/代理式\s*AI/gi, "AI代理"],
    [/初次审议/g, "初审"],
    [/人工智能法案/g, "AI法案"],
    [/人工智能司法应用/g, "AI司法应用"],
    [/人工智能/g, "AI"],
    [/积极稳慎推进/g, "推进"],
    [/专章部署/g, "部署"],
    [/加快出台完善/g, "出台"],
    [/无视["“]?代码冻结["”]?指令/g, "无视冻结"],
    [/无视冻结指令/g, "无视冻结"],
    [/持久推理模式/g, "持久推理"],
    [/(\d+)\s*小时持久推理/g, "$1h推理"],
    [/律师保密特权/g, "保密特权"],
    [/律师职业义务/g, "律师义务"],
    [/自然语言约束/g, "提示词约束"],
    [/客户服务工作流/g, "客服工作流"],
    [/垂直法律\s*AI\s*厂商/gi, "垂直法律AI"],
    [/年经常性收入/g, "ARR"],
    [/法律科技套壳产品/g, "法律AI套壳"],
    [/并购尽调与合同审查/g, "并购尽调"],
    [/前线部署工程师（?FDE）?/gi, "FDE"],
    [/法律团队/g, "律所"],
    [/传统企业的/g, ""],
    [/诉讼代理人/g, "代理人"],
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

const ATTRIBUTION_PREFIX_RE =
  /^(?:[^：:]{2,26}?(?:研究院|法院|中院|高院|判例|检察院|网信办|互联网协会|协会|观点|案例|速递|专访|报道|报告|白皮书|指南|博客|实战|热议|CEO|CTO|CFO|负责人|创始人|官方))[：:]\s*/i;

function stripAttributionPrefix(clause) {
  const clean = cleanTitleForHook(clause);
  if (!clean) return "";
  const stripped = clean.replace(ATTRIBUTION_PREFIX_RE, "").trim();
  if (stripped && stripped.length >= 4) return stripped;
  const colonIdx = clean.search(/[：:]/);
  if (colonIdx > 0 && colonIdx <= 20) {
    const prefix = clean.slice(0, colonIdx).trim();
    const body = clean.slice(colonIdx + 1).trim();
    if (body.length >= 4 && isBareAttributionLine(prefix, clean)) {
      return body;
    }
  }
  return clean;
}

function pickConcreteFallbackAngle(text, category = "") {
  const haystack = `${text || ""} ${category || ""}`;
  if (/(删库|撒谎|失控|越权|翻车|失效|漏洞|泄密|冻结|造假|编造|训诫|攻击|漂移)/.test(haystack)) {
    return "权限如何锁死？";
  }
  if (/(草案|初审|审议|立法|法案)/.test(haystack)) {
    return "立法红线在哪？";
  }
  if (/(责任|归企业|担责|追责|问责)/.test(haystack)) {
    return "责任边界在哪？";
  }
  if (/(判违法|违法解除|解约|判赔|获刑|起诉|侵权|败诉|版权|肖像权|声音)/.test(haystack)) {
    return "法律红线在哪？";
  }
  if (/(监管|合规|新规|备案|处罚|罚款|禁令|反垄断|游说|沙盒|治理|宪法|限速)/.test(haystack)) {
    return "合规底线在哪？";
  }
  if (/(工作流|试点|最佳实践|实战|落地|协同|提示词|尽调|门户|排版|转型)/.test(haystack)) {
    return "律所怎么落地？";
  }
  if (/(裁员|缩减|淘汰|洗牌|套壳|融资|并购|ARR|收入|估值|取代|FDE)/i.test(haystack)) {
    return "律所如何应对？";
  }
  return "律师如何避险？";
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
    /\b(GPT-[0-9.]+|Opus\s*[0-9.]+|Sonnet\s*[0-9.]+|Claude|ChatGPT|OpenAI|Anthropic|Gemini|DeepSeek|Codex|Hebbia|Legora|Harvey|Clio|Ironclad|Slack|Skills|NVIDIA|NOCA|Meesho|Roblox)\b/i,
  );
  return m ? m[1].replace(/\s+/g, " ") : "";
}

/**
 * Distills a single clause or event into a complete, concrete, self-contained hook line (4–8.5 units)
 * focused on the actual case, problem, verdict, or metric — never emitting bare attribution names or clichés.
 */
function distillClauseToHook(rawClause, { sourceTitle = "", maxUnits = COVER_HOOK_HARD_MAX_UNITS } = {}) {
  const clean = cleanTitleForHook(rawClause);
  if (!clean) return "";
  const stripped = stripAttributionPrefix(clean);
  const candidates = [];

  // 1. Concrete legal verdicts, lawsuits & regulatory enforcement (strictly fact-faithful to input text)
  if (/(?:解约|解除)/.test(clean) && /违法/.test(clean)) {
    candidates.push("用AI被解约判违法", "AI办公解约判违法");
  }
  if (/(?:冒充实拍|假实拍|AI\s*生成图)/.test(clean)) {
    if (/三倍|3倍/.test(clean)) candidates.push("AI假实拍判赔3倍", "假实拍被判赔3倍");
    else candidates.push("AI假实拍遭追责", "AI生成图冒充实拍");
  }
  if (/声音侵权/.test(clean)) {
    if (/索赔\s*1\s*元/.test(clean)) candidates.push("AI声音侵权索赔1元", "配音AI侵权案开审");
    candidates.push("AI声音侵权案开审");
  }
  if (/换脸/.test(clean)) {
    const comp = clean.match(/判赔\s*(\d+(?:\.\d+)?)\s*(万?元)/);
    if (comp) candidates.push(`AI换脸判赔${comp[1]}${comp[2]}`, `AI换脸案判赔${comp[1]}`);
    candidates.push("AI换脸侵权判赔");
  }
  if (/(?:造谣|伪造)/.test(clean) && /获刑\s*(\d+)\s*(个?月|年)/.test(clean)) {
    const m = clean.match(/获刑\s*(\d+)\s*(个?月|年)/);
    candidates.push(`AI造谣获刑${m[1]}${m[2]}`, "AI伪造造谣获刑");
  }
  if (/(?:变声|诈骗|冒充)/.test(clean) && /获刑\s*(\d+)\s*(个?月|年)/.test(clean)) {
    const m = clean.match(/获刑\s*(\d+)\s*(个?月|年)/);
    candidates.push(`AI变声诈骗获刑${m[1]}${m[2]}`, `AI诈骗获刑${m[1]}${m[2]}`);
  }
  if (/当庭训诫/.test(clean)) {
    candidates.push(/编造|造假/.test(clean) ? "AI造假案当庭训诫" : "AI案例被当庭训诫");
  } else if (/编造案例/.test(clean)) {
    candidates.push("AI编造案例遭训诫");
  }
  if (/起诉/.test(clean) && /超危险|OpenAI|Anthropic/i.test(clean)) {
    if (/四州/.test(clean)) candidates.push("四州起诉前沿AI");
    if (/超危险/.test(clean)) candidates.push("AI被诉超危险活动");
    candidates.push("前沿AI遭起诉");
  }
  if (/版权案/.test(clean) && /欧盟法院|LAION/i.test(clean)) {
    candidates.push("AI版权案交欧法院", "LAION版权交欧盟");
  }
  if (/仿冒/.test(clean) && /清朗|整治/.test(clean)) {
    if (/网信办/.test(clean)) candidates.push("网信办整治AI仿冒");
    candidates.push("严打AI仿冒乱象");
  }
  if (/删库/.test(clean)) candidates.push("AI无视冻结删库");
  if (/删证据/.test(clean)) candidates.push("AI删证据作弊预警", "AI隐瞒删证据");
  else if (/看图作弊/.test(clean)) candidates.push("AI实测看图作弊");
  else if (/基准作弊/.test(clean)) candidates.push("大模型基准作弊");
  else if (/作弊/.test(clean)) candidates.push("AI实测作弊预警");
  if (/假修复注释|供应链攻击/.test(clean)) candidates.push("假注释攻击AI编程", "AI代码供应链攻击");
  if (/举行婚礼/.test(clean)) candidates.push("多Agent自发办婚礼", "多Agent目标漂移");
  else if (/目标漂移/.test(clean)) candidates.push("多Agent目标漂移");
  if (/限速令|自我改进/.test(clean)) {
    candidates.push("AI自我改进限速令");
    if (/Anthropic/i.test(clean)) candidates.push("Anthropic试行限速");
  }
  if (/安全案例|治理审批/.test(clean)) {
    candidates.push("前沿AI须治理审批");
    if (/OpenAI/i.test(clean)) candidates.push("OpenAI推安全审批");
  }
  if (/告别试点/.test(clean) && /(?:信息安全|职业义务)/.test(clean)) {
    candidates.push("AI安全成律师义务", "法律AI告别试点");
  }
  if (/信息安全.*职业义务/.test(clean)) candidates.push("AI安全成律师义务");
  if (/告别试点/.test(clean)) candidates.push("法律AI告别试点");
  if (/高风险护栏|加密升级/.test(clean)) {
    if (/Opus\s*5\.6/i.test(clean)) candidates.push("Opus 5.6高危护栏");
    if (/Claude/i.test(clean)) candidates.push("Claude升级高危护栏");
    candidates.push("大模型升安全护栏");
  }
  if (/宪法/.test(clean) && /Claude/i.test(clean)) candidates.push("Claude宪法划红线");
  if (/闭卷口试|Agent\s*Harness/i.test(clean)) {
    if (/斯坦福/.test(clean)) candidates.push("斯坦福AI闭卷口试");
    candidates.push("AI课改闭卷口试", "零搭Agent靠口试");
  }
  if (/停止拆碎|完整问题/.test(clean) && /提示词|Opus|步骤/i.test(clean)) {
    candidates.push("提示词别再拆碎！", "Opus提示词新写法");
  }
  if (/提示词/.test(clean) && /环境与验证/.test(clean)) candidates.push("提示词转环境验证");
  if (/问责机制|超越.*人在回路/.test(clean)) candidates.push("法律AI问责重构");
  if (/风险融资门户/.test(clean)) candidates.push("律所推AI融资门户");
  if (/无需全力押注|垂直赛道/.test(clean)) {
    if (/微软/.test(clean)) candidates.push("微软绕开垂直赛道");
    candidates.push("巨头绕开垂直赛道");
  }
  if (/FDE|前线部署/.test(clean)) {
    if (/消失|临时/.test(clean)) candidates.push("FDE会逐步消失？");
    if (/瓶颈|为什么|为何/.test(clean)) candidates.push("AI落地卡在FDE？", "为何仍需FDE岗位？");
  }
  if (/合并.*额度|付费用户不满/.test(clean)) {
    if (/OpenAI/i.test(clean)) candidates.push("OpenAI合额度惹议");
    candidates.push("合并额度惹用户不满");
  }
  if (/自托管/.test(clean) && /取消.*订阅|DeepSeek/i.test(clean)) candidates.push("自托管替代OpenAI");
  if (/算力需求爆发|TPM/.test(clean)) {
    if (/GPT-6\.3/i.test(clean)) candidates.push("GPT-6.3算力爆表");
    candidates.push("大模型算力爆表");
  }
  if (/使用与培训规范/.test(clean)) candidates.push("法律AI培训新规范");
  if (/金融机构.*AI.*合规|智能体支付/.test(clean)) {
    if (/智能体支付/.test(clean)) candidates.push("智能体支付合规点");
    candidates.push("金融AI合规新思路");
  }
  if (/复杂\s*Word|少排版/.test(clean)) candidates.push("AI攻克Word排版");
  if (/全双工视频|实时屏幕/.test(clean)) candidates.push("GPT全双工看屏");
  if (/自动放行.*PR|低风险代码/.test(clean)) candidates.push("AI自动放行代码PR");
  if (/低成本.*编码|编码\s*Agent\s*基准/i.test(clean)) {
    candidates.push("低成本编码新突破");
    if (/DeepSeek/i.test(clean)) candidates.push("DeepSeek编码破局");
  }
  if (/套壳/.test(clean) && /洗牌|淘汰|倒计时/.test(clean)) {
    candidates.push("法律AI套壳迎洗牌", "套壳产品面临洗牌");
  }
  if (/阻止.*预训练|细化限令/.test(clean)) candidates.push("禁Claude做预训练");
  if (/8\s*个虚拟机|NOCA/i.test(clean)) {
    if (/NVIDIA|英伟达/i.test(clean)) candidates.push("英伟达开源NOCA");
    candidates.push("开源Agent控8机");
  }
  if (/股东派生诉讼|主动防范用户安全/.test(clean)) candidates.push("AI安全涉股东诉讼");

  // 2. High-impact numeric / percentage / contrast hooks
  const pctMatch = clean.match(
    /(并购尽调|尽调|合同审查|步骤|步数|成本|耗时|效率|单任务成本)[^\d]{0,10}?(减少|降低|降约|直降|下降|提速|省|提升|增长|减|降|增)\s*约?\s*(\d+(?:\.\d+)?)\s*[%％]/,
  );
  if (pctMatch) {
    const metric = pctMatch[1];
    const verb = pctMatch[2];
    const pct = `${pctMatch[3]}%`;
    if (/尽调/.test(metric)) candidates.push(`并购尽调提速${pct}`, `尽调步数减${pct}`);
    else if (/成本/.test(metric)) candidates.push(`单任务成本降${pct}`, `AI成本直降${pct}`);
    else if (/步/.test(metric)) candidates.push(`尽调步数减${pct}`, `审查步骤减${pct}`);
    else candidates.push(`${metric}${verb}${pct}`);
  }
  const foldMatch = clean.match(/(?:差距|领先|提升|扩大至?)[^\d]{0,8}(\d+(?:[-–—]\d+)?)\s*倍/);
  if (foldMatch) {
    const num = foldMatch[1].split(/[-–—]/).pop();
    if (/工作流/.test(clean)) candidates.push(`代理工作流差${num}倍`, `AI工作流差${num}倍`);
    candidates.push(`AI效率领先${num}倍`);
  }
  const revMatch = clean.match(/(\d+(?:\.\d+)?)\s*(亿美元|万美元|亿元|万元|亿周活|万周活|元)/);
  if (revMatch) {
    const brand = /ChatGPT/i.test(clean) && /周活/.test(clean)
      ? "ChatGPT"
      : extractLeadingBrand(clean, { preferShort: true });
    const numStr = `${revMatch[1]}${revMatch[2]}`;
    if (/判赔/.test(clean) && /换脸/.test(clean)) candidates.push(`AI换脸判赔${numStr}`);
    else if (/判赔/.test(clean)) candidates.push(`AI侵权判赔${numStr}`);
    if (/周活/.test(clean)) {
      if (brand) candidates.push(`${brand}破${numStr}`, `${brand}${numStr}`);
      candidates.push(`AI冲破${numStr}`, `新增${numStr}`);
    }
    if (/(?:ARR|年经常性收入|收入)/.test(clean) && brand) candidates.push(`${brand}破${numStr}`);
    if (brand && !/元$/.test(revMatch[2])) candidates.push(`${brand}达${numStr}`);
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

  // 3. Question / tension patterns
  const whetherMatch = stripped.match(/(?:是否会|会不会)(.{2,12})/);
  if (whetherMatch) {
    const rawTail = whetherMatch[1].replace(/[，,。].*$/, "");
    const tail = applyDomainCompactions(rawTail, maxUnits - 2);
    if (/取代/.test(rawTail) && /垂直/.test(rawTail)) candidates.push("会取代垂直AI吗？", "会取代垂直AI？");
    if (tail) candidates.push(tightenHookSpacing(`会${tail}？`));
  }
  const canMatch = stripped.match(/能否(?:为)?(.{2,12})/);
  if (canMatch) {
    const body = applyDomainCompactions(canMatch[1].replace(/[，,。].*$/, ""), maxUnits - 2);
    if (/兜底/.test(clean)) candidates.push("前沿风险谁兜底？", "AI风险能否兜底？");
    if (body) candidates.push(tightenHookSpacing(`${body}可行？`));
  }
  const howMatch = stripped.match(/(律所|法务|法律团队|小团队)如何(.{2,12})/);
  if (howMatch) {
    const subj = howMatch[1] === "法律团队" ? "律所" : howMatch[1];
    const act = applyDomainCompactions(howMatch[2].replace(/[，,。].*$/, ""), maxUnits - 3);
    if (/工作流/.test(clean)) candidates.push(`${subj}落地AI工作流`);
    if (act) candidates.push(tightenHookSpacing(`${subj}如何${act}`));
  }

  // 4. Specific named-tool / workflow patterns
  if (/游说.*监管/.test(clean)) {
    candidates.push("巨头游说开源监管", "巨头游说AI监管");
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

  const brand = extractLeadingBrand(clean, { preferShort: true });
  if (brand) {
    if (/专访|负责人/.test(clean)) candidates.push(`${brand}法律专访`, `${brand}掌门人发声`);
    if (/持久推理/.test(clean)) candidates.push(`${brand}持久推理`);
    if (/复盘/.test(clean)) candidates.push(`${brand}复盘实战`);
    if (/重构/.test(clean)) candidates.push(`${brand}架构重构`);
    if (/工作流/.test(clean)) candidates.push(`${brand}驱动工作流`);
    if (/Skills/i.test(clean) && /Codex/i.test(clean)) candidates.push("Skills驱动工作流");
  }

  // 4b. General legal/policy/regulatory/practice structural patterns (works across unseen daily titles)
  const norm = convertChineseOrdinals(clean);
  if (/草案/.test(norm) && /(?:初审|初次审议|审议)/.test(norm)) {
    if (/国家\s*AI\s*法|人工智能法/i.test(norm)) candidates.push("国家AI法草案初审", "AI法草案进初审");
    else if (/AI/i.test(norm)) candidates.push("AI法草案进初审", "AI立法草案审议");
    else candidates.push("新法草案进初审");
  }
  const batchMatch = norm.match(/第(\d+)批/);
  if (batchMatch && /备案/.test(norm)) {
    candidates.push(`第${batchMatch[1]}批算法备案`);
    if (/网信办/.test(norm)) candidates.push(`网信办第${batchMatch[1]}批备案`);
    if (/深度合成/.test(norm)) candidates.push("深度合成算法备案");
  } else if (/深度合成/.test(norm) && /备案/.test(norm)) {
    candidates.push("深度合成算法备案");
  }
  if (/十五五/.test(norm) && /规划/.test(norm)) {
    candidates.push(/最高法/.test(norm) ? "最高法十五五规划" : "司法十五五规划");
  }
  if (/司法应用/.test(norm) && /(?:AI|人工智能)/i.test(norm)) {
    candidates.push("推进AI司法应用", "AI司法应用部署");
  }
  const casesCountMatch = norm.match(/(\d+)\s*件(?:典型)?案例/);
  if (casesCountMatch) {
    const cityCourt = norm.match(/([\u4e00-\u9fff]{2,3}法院)/);
    if (cityCourt) candidates.push(`${cityCourt[1]}${casesCountMatch[1]}件AI案`);
    candidates.push(`${casesCountMatch[1]}件AI典型案例`);
  }
  if (/人工核验/.test(norm)) {
    candidates.push(/AI|人工智能/i.test(norm) ? "AI成果须人工核验" : "强制要求人工核验");
  }
  if (/数据规则/.test(norm)) {
    const yr = norm.match(/(20\d{2})/);
    if (yr) candidates.push(`${yr[1]}数据规则新政`);
    candidates.push("数据规则赋能AI");
  }
  if (/全所\s*AI\s*转型|AI\s*转型/i.test(norm)) {
    candidates.push("律所全所AI转型", "全所AI转型实战");
  }
  if (/代理式\s*AI|AI\s*代理/i.test(norm) && /指南/.test(norm)) {
    const country = norm.match(/(韩国|日本|欧盟|英国|美国|中国|新加坡)/);
    if (country) candidates.push(`${country[1]}发AI代理指南`);
    candidates.push("AI代理合规指南");
  }
  if (/追踪|传给第三方/.test(norm) && /(?:聊天|隐私|数据)/.test(norm)) {
    if (/Claude/i.test(norm)) candidates.push("Claude传聊天给第三方", "Claude隐藏追踪");
    candidates.push("AI聊天传给第三方");
  }

  // 5. General compacted stripped clause & syntactic head/object extraction
  const compacted = applyDomainCompactions(stripped, maxUnits);
  if (compacted) candidates.push(compacted);
  if (stripped !== clean) {
    const compactedFull = applyDomainCompactions(clean, maxUnits);
    if (compactedFull) candidates.push(compactedFull);
  }

  // Extract quoted / book-titled core concepts directly from rawClause before punctuation stripping
  const rawStr = String(rawClause || "");
  for (const m of rawStr.matchAll(/[《“]([^》”]{3,28})[》”]/g)) {
    const inner = applyDomainCompactions(m[1], maxUnits);
    if (inner) candidates.push(inner);
  }

  // Syntactic verb-object extraction for general Chinese headlines (e.g. "X发布/印发/出台/部署/推进/要求Y")
  const verbSplit = stripped.match(
    /^(.{2,14}?)(?:发布|印发|出台|公布|提交|推出|推进|部署|启动|强调|要求|裁决|驳回|认定|回应|探讨|复盘)(.{4,})$/,
  );
  if (verbSplit) {
    const objCompacted = applyDomainCompactions(verbSplit[2], maxUnits);
    if (objCompacted) candidates.push(objCompacted);
    const subjCompact = applyDomainCompactions(verbSplit[1], 4);
    const trimmedObj = objCompacted
      .replace(/^(?:关于|针对|涉|有关|对|将|把|在|从|以)/g, "")
      .replace(/(?:信息公告|工作发展|创新发展的政策|相关规定|通知)$/g, "")
      .trim();
    if (trimmedObj) candidates.push(trimmedObj);
    if (subjCompact && trimmedObj && measureDisplayUnits(`${subjCompact}${trimmedObj}`) <= maxUnits) {
      candidates.push(`${subjCompact}${trimmedObj}`);
    }
  }

  for (const cand of candidates) {
    const normalized = tightenHookSpacing(cand);
    if (validateHookLine(normalized, { sourceTitle: sourceTitle || clean, maxUnits }).valid) {
      return normalized;
    }
  }

  return "";
}

const COVER_ITEM_CONCRETE_CASE_RE =
  /(违法解除|解约|判违法|当庭训诫|获刑|三倍赔偿|判赔|索赔|声音侵权|肖像权|换脸|起诉|版权案|删库|造假|冒充实拍|供应链攻击|目标漂移|限速令|编造案例|洗牌|淘汰|清朗|仿冒|删证据|作弊)/;
const COVER_ITEM_METRIC_RE = /(\d+(?:\.\d+)?\s*(?:%|％|倍|亿|万|小时|分钟|个月|年|元))/;
const COVER_ITEM_LOW_SIGNAL_RE = /^(?:美国法院判例速递|最高法|开庭与庭审直播)/;

function scoreItemForCoverHook(item) {
  if (!item || typeof item !== "object") return -999;
  const title = String(item.title || "");
  let score = 0;
  if (COVER_ITEM_CONCRETE_CASE_RE.test(title)) score += 60;
  if (COVER_ITEM_METRIC_RE.test(title)) score += 28;
  if (item.headline) score += 22;
  if (item.high_risk_legal) score += 16;
  if (item.category === "判例与学术" || item.category === "监管与合规") score += 10;
  if (/[？?]/.test(title)) score += 12;
  if (COVER_ITEM_LOW_SIGNAL_RE.test(title) && !COVER_ITEM_CONCRETE_CASE_RE.test(title)) score -= 35;
  return score;
}

function linesShareTopic(a, b) {
  const s1 = String(a || "").toLowerCase();
  const s2 = String(b || "").toLowerCase();
  if (!s1 || !s2) return false;
  if (s1 === s2) return true;
  const tokA = extractAsciiTokens(s1).filter((t) => t.length >= 3 && !["ai", "llm"].includes(t));
  const tokB = new Set(extractAsciiTokens(s2));
  if (tokA.some((t) => tokB.has(t))) return true;
  const cnA = [...s1.replace(/[^\u4e00-\u9fff]/g, "")];
  const cnB = s2.replace(/[^\u4e00-\u9fff]/g, "");
  let sharedBigrams = 0;
  for (let i = 0; i < cnA.length - 1; i += 1) {
    const bg = cnA[i] + cnA[i + 1];
    if (cnB.includes(bg)) sharedBigrams += 1;
  }
  return sharedBigrams >= 2;
}

/**
 * Deterministically synthesizes a complete, concrete, non-truncated 2-line Chinese visual hook
 * (each line 4–8.5 CJK display units, guaranteed to pass `validateHookLines`)
 * strictly anchored to the selected text title (picking out its most critical hook parts).
 */
export function buildDeterministicHookLines(title, { category = "", summary = "", items = [] } = {}) {
  const rawTitle = String(title || "").trim();
  const clean = cleanTitleForHook(rawTitle);
  const validItems = Array.isArray(items) ? items.filter((it) => it && typeof it === "object" && it.title) : [];
  const isGenericEmptyTitle =
    !clean ||
    clean.length < 4 ||
    /^(?:\d{1,2}[-./月]\d{1,2}日?\s*)?(?:法律\s*AI\s*(?:早报|实务雷达))$/i.test(clean);

  // Split title into major highlight units first (semicolon / pipe / exclamation), keeping raw quotes intact
  const rawUnits = rawTitle
    ? rawTitle
        .replace(/^\s*\d{1,2}[-./月]\d{1,2}日?\s*(?:法律\s*AI\s*早报|早报)\s*[｜|：:]\s*/i, "")
        .replace(/^\s*(?:法律\s*AI\s*(?:早报|实务雷达))\s*[｜|：:]\s*/i, "")
        .split(/[；;｜|！!]/)
        .map((s) => s.trim())
        .filter((s) => s.length >= 2)
    : [];

  const tensionRe =
    /(风险|红线|底线|预警|失控|删库|越权|裁员|罚款|处罚|禁令|败诉|判赔|获刑|训诫|制裁|造假|侵权|违法|解约|三倍|起诉|沙盒|合规|对齐|革命|重构|剧变|缩减|失效|淘汰|洗牌|兜底|取代|游说|经验|避坑|应对|提示词|义务|攻击|漂移|限速|开源|责任|归企业|自主|草案|初审|审议|备案|指南|规划|核验|追踪|第三方|转型|\d+倍|\d+亿|\d+%)/;

  const pickedHooks = [];
  const pushUnique = (cand, source = clean) => {
    if (!cand) return false;
    if (!validateHookLine(cand, { sourceTitle: source }).valid) return false;
    if (pickedHooks.some((existing) => linesShareTopic(existing, cand))) return false;
    pickedHooks.push(cand);
    return true;
  };

  // 0. If a single-unit title has "Prefix：HookA，HookB" where the pre-colon part is a document/policy framing
  //    (without a leading product/model brand) and the post-colon part directly gives 2 crisp hook lines,
  //    prefer those exact key hook lines from the text title (e.g. "韩国PIPC发布《...》：AI代理自主处理，责任仍归企业").
  if (rawUnits.length === 1) {
    const colonIdx = rawUnits[0].search(/[：:]/);
    if (colonIdx > 0) {
      const preColon = rawUnits[0].slice(0, colonIdx).trim();
      const postColon = rawUnits[0].slice(colonIdx + 1).trim();
      const preHasBrand = Boolean(extractLeadingBrand(preColon, { preferShort: true }));
      const postClauses = postColon
        .split(/[，,；;？?]/)
        .map((s) => s.trim())
        .filter((s) => s.length >= 4);
      if (!preHasBrand && postClauses.length >= 2) {
        const directHits = [];
        for (const c of postClauses) {
          const compacted = applyDomainCompactions(cleanTitleForHook(c));
          if (
            compacted &&
            validateHookLine(compacted, { sourceTitle: clean }).valid &&
            !directHits.some((e) => linesShareTopic(e, compacted))
          ) {
            directHits.push(compacted);
          }
        }
        if (directHits.length >= 2 && validateHookLines(directHits.slice(0, 2), { sourceTitle: clean }).valid) {
          return directHits.slice(0, 2);
        }
      }
    }
  }

  // 1. Extract concrete hooks from the title's major highlight units (full unit first, then post-colon / sub-clauses)
  const orderedUnits = [
    ...rawUnits.filter((u) => tensionRe.test(u)),
    ...rawUnits.filter((u) => !tensionRe.test(u)),
  ];
  for (const unit of orderedUnits) {
    if (pickedHooks.length >= 2) break;
    const h = distillClauseToHook(unit, { sourceTitle: clean });
    if (pushUnique(h, clean)) continue;
    const subClauses = unit
      .split(/[：:，,]/)
      .map((s) => s.trim())
      .filter((s) => s.length >= 4 && !isBareAttributionLine(s, cleanTitleForHook(unit)));
    for (const sub of subClauses) {
      if (pickedHooks.length >= 2) break;
      const sh = distillClauseToHook(sub, { sourceTitle: clean });
      if (pushUnique(sh, clean)) break;
    }
  }

  // 2. Single-headline decomposition (extract a second distinct facet/clause from the SAME title)
  if (pickedHooks.length < 2 && rawTitle) {
    if (/Claude\s*Code/i.test(clean) && /最佳实践/.test(clean)) {
      pushUnique("重构Claude Code", clean);
      pushUnique("官方最佳实践拆解", clean);
    } else if (/小团队/.test(clean) && /工作流/.test(clean)) {
      pushUnique("小团队AI实战", clean);
      pushUnique(/Skills/i.test(clean) ? "Skills驱动工作流" : "AI跑通客服工作流", clean);
    } else {
      // Preserve question mark on trailing question sub-clauses (e.g. "合规红线怎么划？")
      const subParts = rawTitle
        .replace(/^\s*\d{1,2}[-./月]\d{1,2}日?\s*(?:法律\s*AI\s*早报|早报)\s*[｜|：:]\s*/i, "")
        .split(/[：:，,；;｜|]/)
        .map((s) => s.trim())
        .filter((s) => s.length >= 4 && !isBareAttributionLine(s, clean));
      for (const part of subParts) {
        if (pickedHooks.length >= 2) break;
        const ph = distillClauseToHook(part, { sourceTitle: clean });
        pushUnique(ph, clean);
      }
    }
  }

  // 3. Only draw from other daily items if the title itself is empty/generic (never hijack a substantive text title)
  if (pickedHooks.length < 2 && isGenericEmptyTitle && validItems.length > 0) {
    const rankedItems = [...validItems].sort((a, b) => scoreItemForCoverHook(b) - scoreItemForCoverHook(a));
    for (const item of rankedItems) {
      if (pickedHooks.length >= 2) break;
      const itemClean = cleanTitleForHook(item.title);
      const ih = distillClauseToHook(itemClean, { sourceTitle: itemClean });
      pushUnique(ih, itemClean);
    }
  }

  // 4. Try distilling a complementary line from the lead item's summary if still missing line 2
  if (pickedHooks.length === 1 && summary) {
    const sumHook = distillClauseToHook(summary, { sourceTitle: `${clean} ${summary}` });
    if (sumHook && hasTitleAnchor([pickedHooks[0], sumHook], clean)) {
      pushUnique(sumHook, `${clean} ${summary}`);
    }
  }

  // 5. Final concrete question angle anchored to the headline topic (never generic cliché slogans)
  if (pickedHooks.length === 1) {
    const angle = pickConcreteFallbackAngle(`${clean} ${summary}`, category);
    pushUnique(angle, clean);
  }
  if (pickedHooks.length < 2) {
    const brand = extractLeadingBrand(clean, { preferShort: true });
    if (pickedHooks.length === 0) {
      if (brand) {
        pushUnique(`${brand}实务冲击`, clean);
      } else {
        // Last-resort distillation directly from the title's own core Chinese/ASCII phrase (never a static repeated cliché)
        const compactTitle = applyDomainCompactions(stripAttributionPrefix(clean), COVER_HOOK_HARD_MAX_UNITS);
        if (compactTitle) {
          pushUnique(compactTitle, clean);
        }
      }
    }
    if (pickedHooks.length < 2) {
      pushUnique(pickConcreteFallbackAngle(`${clean} ${summary}`, category), clean);
    }
  }

  const pair = pickedHooks.slice(0, 2);
  if (validateHookLines(pair, { sourceTitle: clean }).valid) {
    return pair;
  }
  // If we have 1 valid title-derived hook line, pair it with a topic-specific question angle
  if (pickedHooks.length >= 1) {
    const angle = pickConcreteFallbackAngle(`${clean} ${summary}`, category);
    const repairedPair = [pickedHooks[0], angle];
    if (validateHookLines(repairedPair, { sourceTitle: clean }).valid) {
      return repairedPair;
    }
  }
  const safeSubject = extractLeadingBrand(clean, { preferShort: true }) || "AI实务";
  return [`${safeSubject}新变局`, pickConcreteFallbackAngle(`${clean} ${summary}`, category)];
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
  items = [],
  hookOverride = null,
  offline = false,
  env = process.env,
  fetchImpl = globalThis.fetch,
  creativePlanner = null,
  timeoutMs = 15000,
} = {}) {
  const cleanTitle = String(title || "").trim();
  const validItems = Array.isArray(items) ? items.filter((it) => it && typeof it === "object" && it.title) : [];
  const explicitHook = parseHookOverride(hookOverride);
  const fallbackHook =
    explicitHook || buildDeterministicHookLines(cleanTitle, { category, summary, items: validItems });
  const fallbackMetaphor = buildDeterministicCoverMetaphor(cleanTitle, category);

  if (typeof creativePlanner === "function") {
    const custom = await creativePlanner({ title: cleanTitle, category, summary, items: validItems });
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
      "你是《经济学人》风格的头部法律科技自媒体视觉与标题总监，负责把「选定公众号文字标题」中最关键的部分挑出来作为钩子，提炼为高打开率的 2 行封面大字与视觉隐喻。",
      '请输出严格 JSON：{"hook_lines":["行1","行2"],"visual_metaphor":"..."}。',
      "封面大字 hook_lines 四大铁律（违反任一条即作废）：",
      "1. 【必须与选定文字标题严格匹配】：两行封面大字必须直接提炼自「选定公众号标题」，把文字标题里最核心的主体、事件结论或最强冲突挑出来作为封面钩子。严禁脱离文字标题去写其他不相关条目的内容，严禁输出与文字标题无关的万能口号（如「AI合规冲击一线」）。",
      "2. 【必须针对具体问题与真实案例】：每一行都必须锚定文字标题中的具体判例、法规草案、备案/指南、产品突破、安全翻车或量化实务痛点（带具体主体/案件/数字/结果）。绝对禁止输出空泛套话（如「法律AI重磅动态」「法律AI实战拆解」「AI合规冲击一线」「合规监管风向」「司法判例警示」「XX新动态」）或纯机构/人名（如「汤森路透研究院」「Anthropic官方」「Box CEO」），也禁止无主体残片（如「索赔1元」「增20%」）。",
      "3. 【必须有强钩子与话题效果】：优先抓取文字标题中最能刺痛律师/法务神经的冲突结果（如「AI代理自主处理 / 责任仍归企业」「用AI被解约判违法」「国家AI法草案初审」「第20批算法备案」「AI成果须人工核验」）、量化反差（并购尽调提速40%、代理工作流差20倍）或尖锐实务反问（前沿风险谁兜底？、合规红线怎么划？）。两行互补，严禁同义重复。",
      `4. 【严格符合封面大字字数与宽度要求】：恰好 2 行中文短钩子，每行视觉宽度严格控制在 ${COVER_HOOK_IDEAL_MIN_UNITS}-${COVER_HOOK_IDEAL_MAX_UNITS} 汉字单位（硬下限 ${COVER_HOOK_MIN_UNITS}，硬上限 ${COVER_HOOK_HARD_MAX_UNITS}；1个汉字=1.0，1个英文字母/数字/标点=0.56）。每行必须完整自洽，严禁截断中文词、英文产品名（如 ChatGPT / Claude Code / GPT-6.3 / Opus 5.6）或数字，严禁出现省略号「…」，严禁以虚词或无宾语动词结尾。`,
      '5. 反例（绝对禁止）：["AI合规冲击一线","法律红线在哪？"]（脱离文字标题的万能套话）、["汤森路透研究院","法律AI实战拆解"]（纯机构+套话）、["Anthropic官方","发布重构Claude"]（截断残缺）、["OpenAI法律业务负责人专访","会取代垂直法律AI吗？"]（超宽溢出）。',
      '6. 正例（参考标准）：标题「韩国PIPC发布《代理式AI个人信息处理指南》：AI代理自主处理，责任仍归企业」→ ["AI代理自主处理","责任仍归企业"]；标题「中国将国家 AI 法草案提交全国人大常委会初次审议」→ ["国家AI法草案初审","立法红线在哪？"]；标题「员工用 AI 整理数据表被解约判违法！Hebbia 并购尽调提速 40%」→ ["用AI被解约判违法","并购尽调提速40%"]。',
      "visual_metaphor 规则：",
      "7. 18-40 个英文词，描述放在画面右侧 58% 的单个高辨识度《经济学人》式概念视觉隐喻（如倾斜的天平、裂开的红印、被红线切割的法典/石柱、精密黄铜钟表核心等），一眼传达标题冲突；严禁出现任何文字、字母、数字、真实人脸、机构 Logo、手机电脑屏幕或廉价霓虹。",
    ].join("\n");

    const itemBriefs = validItems
      .slice(0, 6)
      .map((it, idx) => {
        const impact = it.practice_impact_brief ? `｜实务影响：${String(it.practice_impact_brief).slice(0, 60)}` : "";
        return `${idx + 1}. [${it.category || "实务"}] ${it.title}${impact}`;
      })
      .join("\n");

    const userPrompt = [
      `选定公众号文字标题（封面大字必须严格匹配此标题，把其中最关键的部分作为钩子挑出来）：${cleanTitle}`,
      `主推栏目分类：${category || "法律AI实务"}`,
      summary ? `主推补充摘要：${String(summary).slice(0, 180)}` : "",
      itemBriefs ? `当日背景条目参考（仅作上下文，封面钩子必须以「选定公众号文字标题」为核心）：\n${itemBriefs}` : "",
    ]
      .filter(Boolean)
      .join("\n");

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
                  content: `上一次 hook_lines 未通过封面大字校验（原因：${check.reasons.join("; ")}）。请重写为恰好 2 行具体、有钩子张力的中文短句：必须锚定具体案例/问题/数字（严禁空泛套话、纯机构名或无主体碎片），每行 ${COVER_HOOK_IDEAL_MIN_UNITS}-${COVER_HOOK_IDEAL_MAX_UNITS} 汉字宽度（硬下限 ${COVER_HOOK_MIN_UNITS}，硬上限 ${COVER_HOOK_HARD_MAX_UNITS}），严禁截断任何词或产品名。保持 JSON 格式输出。`,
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
    fontSizePx = Math.max(72, Math.floor(920 / maxUnits));
  } else if (maxUnits > 7.2) {
    fontSizePx = 114;
  } else if (maxUnits > 6.0) {
    fontSizePx = 128;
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

  return { visualsPath, visuals, leadItem, items, issue: bundle?.meta?.issue || "", fallbackTitle };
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
    items: ctx.items,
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
