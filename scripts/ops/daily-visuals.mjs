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
  categoryToSlug,
  collectRecentReusableIllustrations,
  createHybridIllustrationFallbackPicker,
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
import {
  cacheCoverBg,
  COVER_STYLE_VERSION,
  planCoverCreative,
  renderWechatCoverComposite,
  resolveRecentCachedCoverBg,
} from "./wechat-cover.mjs";

const __filename = fileURLToPath(import.meta.url);
export const MAX_WECHAT_TITLE_CHARS = 60;
const IDEAL_WECHAT_TITLE_MIN_CHARS = 24;
const IDEAL_WECHAT_TITLE_MAX_CHARS = 54;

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
    // Only strip trailing media/source suffixes separated by spaces or pipe, preserving in-word hyphens like "GPT-6.3"
    .replace(/\s+[-–—]\s+[^-–—]{2,24}$/g, "")
    .replace(/\s*[|｜]\s*[^|｜]{2,20}$/g, "")
    .replace(/[\r\n\t]+/g, " ")
    .replace(/\s+/g, " ")
    .replace(/[。；，、,;:：]+$/g, "")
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

  // Ensure category & track diversity up to maxItems (0 or negative selects all ranked candidates)
  const effectiveMax = maxItems > 0 ? maxItems : ranked.length;
  const picked = [];
  const pickedIds = new Set();
  for (const cat of OFFICIAL_CATEGORIES) {
    if (picked.length >= effectiveMax) break;
    const match = ranked.find((it) => it.category === cat && !pickedIds.has(it.id));
    if (match) {
      picked.push(match);
      pickedIds.add(match.id);
    }
  }
  for (const it of ranked) {
    if (picked.length >= effectiveMax) break;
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

function stripUnbalancedBrackets(text) {
  let out = String(text || "").trim();
  const pairs = [
    ["「", "」"],
    ["『", "』"],
    ["《", "》"],
    ["“", "”"],
    ["（", "）"],
    ["(", ")"],
  ];
  for (const [open, close] of pairs) {
    const lastOpen = out.lastIndexOf(open);
    const lastClose = out.lastIndexOf(close);
    if (lastOpen !== -1 && lastOpen > lastClose) {
      out = out.slice(0, lastOpen).trim();
    }
  }
  return out.replace(/[，,、；;：:\s]+$/g, "").trim();
}

const TRAILING_DANGLING_CHARS = /[的的地得与和及在向将被把从对为以并或而且仍已正要将：:，,、；;\s]+$/g;
const TRAILING_DANGLING_VERBS =
  /(?:推出|发布|宣布|新增|强调|指出|表示|认为|涉及|驱动|携手|联合|被指|扩大至|扩大到|升级至|升级到|增长至|增至|突破至|达到|高达|超过|计划|拟)$/;

function stripDanglingTail(text) {
  return stripUnbalancedBrackets(String(text || "").trim())
    .replace(TRAILING_DANGLING_CHARS, "")
    .replace(TRAILING_DANGLING_VERBS, "")
    .replace(TRAILING_DANGLING_CHARS, "")
    .trim();
}

function endsWithIncompleteTail(text) {
  const s = String(text || "").trim();
  if (!s) return true;
  return TRAILING_DANGLING_CHARS.test(s) || TRAILING_DANGLING_VERBS.test(s);
}

/**
 * Extracts a naturally complete clause (whole title, comma/semicolon clause, or post-colon claim)
 * within `maxChars`. Returns null when no complete clause fits without mid-sentence chopping.
 */
function extractCompleteClauseOrNull(rawTitle, maxChars) {
  const clean = cleanHeadlineSubject(rawTitle);
  if (!clean) return null;
  if ([...clean].length <= maxChars && !endsWithIncompleteTail(clean)) return clean;

  const fullClauses = clean
    .split(/(?<=[，,；;])/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (fullClauses.length >= 2) {
    let acc = "";
    for (const part of fullClauses) {
      const next = `${acc}${part}`;
      if ([...next].length <= maxChars) {
        acc = next;
      } else {
        break;
      }
    }
    const candidate = stripUnbalancedBrackets(acc);
    if (
      [...candidate].length >= Math.min(12, Math.floor(maxChars * 0.5)) &&
      !/[：:]$/.test(candidate) &&
      !endsWithIncompleteTail(candidate)
    ) {
      return candidate;
    }
  }

  const colonIdx = clean.search(/[：:]/);
  if (colonIdx > 0 && colonIdx <= 48) {
    const prefix = clean.slice(0, colonIdx).trim();
    const body = clean.slice(colonIdx + 1).trim();
    if (body) {
      const bodyClauses = body
        .split(/(?<=[，,；;])/)
        .map((s) => s.trim())
        .filter(Boolean);
      const firstBody = stripUnbalancedBrackets(bodyClauses[0] || body);

      const withPrefix = `${prefix}：${firstBody}`;
      if ([...withPrefix].length <= maxChars && !endsWithIncompleteTail(withPrefix)) {
        return withPrefix;
      }
      if ([...body].length <= maxChars && !endsWithIncompleteTail(body)) return body;
      if (
        [...firstBody].length <= maxChars &&
        [...firstBody].length >= 10 &&
        !endsWithIncompleteTail(firstBody)
      ) {
        return firstBody;
      }
    }
  }

  return null;
}

function sliceCleanSubject(text, maxChars) {
  const chars = [...String(text || "").trim()];
  if (chars.length <= maxChars) return stripUnbalancedBrackets(chars.join("").trim());
  const sliced = chars.slice(0, maxChars).join("");
  // Avoid cutting an English/ASCII identifier or number/unit mid-token
  if (/[A-Za-z0-9.%$]$/.test(sliced) && /^[A-Za-z0-9.%％]/.test(chars[maxChars] || "")) {
    const trimmed = sliced.replace(/[A-Za-z0-9._$%-]+$/, "").trim();
    if ([...trimmed].length >= 4) return stripDanglingTail(trimmed);
  }
  return stripDanglingTail(sliced);
}

/**
 * Extract a complete, self-contained clause within `maxChars` without chopping mid-phrase.
 * Prefers full title -> complete comma/semicolon clauses -> body after colon (dropping verbose
 * publisher/report prefixes when space is tight) -> clean fallback slice.
 */
function extractHookClause(rawTitle, maxChars) {
  const clean = cleanHeadlineSubject(rawTitle);
  if (!clean) return "";
  if ([...clean].length <= maxChars) return clean;

  // 1. Try accumulating complete clauses from the full title (split on comma / semicolon)
  const fullClauses = clean
    .split(/(?<=[，,；;])/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (fullClauses.length >= 2) {
    let acc = "";
    for (const part of fullClauses) {
      const next = `${acc}${part}`;
      if ([...next].length <= maxChars) {
        acc = next;
      } else {
        break;
      }
    }
    const candidate = stripUnbalancedBrackets(acc);
    if ([...candidate].length >= Math.min(14, Math.floor(maxChars * 0.55)) && !/[：:]$/.test(candidate)) {
      return candidate;
    }
  }

  // 2. If there is a "Speaker/Report/CaseName：Core Claim" structure, try keeping "prefix：first body clause"
  //    or dropping a verbose prefix so the core claim itself stays 100% intact.
  const colonIdx = clean.search(/[：:]/);
  if (colonIdx > 0 && colonIdx <= 48) {
    const prefix = clean.slice(0, colonIdx).trim();
    const body = clean.slice(colonIdx + 1).trim();
    if (body) {
      const bodyClauses = body
        .split(/(?<=[，,；;])/)
        .map((s) => s.trim())
        .filter(Boolean);
      const firstBody = stripUnbalancedBrackets(bodyClauses[0] || body);

      // Try prefix + firstBody when both fit completely
      const withPrefix = `${prefix}：${firstBody}`;
      if ([...withPrefix].length <= maxChars) {
        return withPrefix;
      }

      // If prefix is verbose (e.g. "Citi 与 Hildebrandt 报告" / "Thomson Reuters 研究院"),
      // returning the complete core claim from `body` is far punchier than a chopped sentence.
      if ([...body].length <= maxChars) return body;
      if ([...firstBody].length <= maxChars && [...firstBody].length >= 10) {
        return firstBody;
      }
      return sliceCleanSubject(body, maxChars);
    }
  }

  return sliceCleanSubject(clean, maxChars);
}

function extractEntitySignature(title) {
  const clean = cleanHeadlineSubject(title);
  const latinTokens = (clean.match(/[A-Za-z][A-Za-z0-9.-]{2,}/g) || []).map((t) =>
    t.toLowerCase(),
  );
  return new Set(latinTokens);
}

function sharesMajorEntity(a, b) {
  const sigA = extractEntitySignature(a?.title || "");
  const sigB = extractEntitySignature(b?.title || "");
  if (sigA.size === 0 || sigB.size === 0) return false;
  for (const tok of sigA) {
    if (sigB.has(tok) && !["ai", "llm", "agent", "agents", "ceo", "llp"].includes(tok)) {
      return true;
    }
  }
  return false;
}

const HOOK_STRONG_PATTERN =
  /(删库|撒谎|失控|越权|失效|缩减|裁员|消失|罚款|处罚|禁令|败诉|判赔|侵权|泄密|冻结|翻车|违约)/;
const HOOK_RISK_PATTERN =
  /(删库|撒谎|失控|越权|失效|罚款|处罚|禁令|诉讼|侵权|违约|风险|红线|警觉|警示|冻结|安全沙盒|泄漏|合规审查|反垄断|监管|立法|判决|新规)/;
const HOOK_NUMBER_PATTERN = /(\d+(?:\.\d+)?\s*(?:小时|天|年|%|％|美元|万|亿|家|条|倍|KB|KiB|GB)|20\d{2})/;

function scoreHookCandidate(item, lead) {
  if (!item || item === lead || (lead?.id && item.id && item.id === lead.id)) return -999;
  const text = `${item.title || ""} ${item.summary || ""}`;
  let score = 0;
  if (HOOK_RISK_PATTERN.test(item.title || "") && HOOK_STRONG_PATTERN.test(item.title || "")) {
    score += 54;
  } else if (HOOK_STRONG_PATTERN.test(item.title || "")) {
    score += 44;
  } else if (HOOK_RISK_PATTERN.test(item.title || "")) {
    score += 24;
  } else if (HOOK_RISK_PATTERN.test(text)) {
    score += 12;
  }
  if (HOOK_NUMBER_PATTERN.test(item.title || "")) score += 18;
  if (item.high_risk_legal) score += 20;
  if (item.category === "监管与合规") score += 10;
  if (item.category === "实务与工具") score += 10;
  if (item.category === "行业与律所" || item.category === "商业与律所") score += 10;
  // Prefer pairing the lead with a distinct topic/entity for higher curiosity & breadth
  if (sharesMajorEntity(item, lead)) score -= 24;
  return score;
}

function buildRiskPainTitle(item, fallbackLead) {
  const target = item || fallbackLead || {};
  const clean = cleanHeadlineSubject(target.title || "法律AI实务合规动态");
  const isRisky = HOOK_RISK_PATTERN.test(clean) || Boolean(target.high_risk_legal);
  const alreadyQuestion = /[？?]$/.test(clean);
  if (alreadyQuestion) {
    return extractHookClause(clean, MAX_WECHAT_TITLE_CHARS);
  }
  const hookSuffix = isRisky
    ? "，律所与法务如何避坑？"
    : "，法律团队该如何应对？";

  if ([...clean].length + [...hookSuffix].length <= MAX_WECHAT_TITLE_CHARS) {
    return `${clean}${hookSuffix}`;
  }
  const core = extractHookClause(clean, MAX_WECHAT_TITLE_CHARS - [...hookSuffix].length);
  if ([...core].length >= 16) {
    return `${core}${hookSuffix}`;
  }
  return extractHookClause(clean, MAX_WECHAT_TITLE_CHARS);
}

function combineTwoHighlights(leadClean, secondTitle, sep = "｜") {
  const secondClean = cleanHeadlineSubject(secondTitle || "");
  if (!secondClean) return extractHookClause(leadClean, MAX_WECHAT_TITLE_CHARS);
  if ([...leadClean].length + [...secondClean].length + 1 <= MAX_WECHAT_TITLE_CHARS) {
    return `${leadClean}${sep}${secondClean}`;
  }
  // 1. Prefer keeping the complete lead intact if a complete clause from second fits in the remaining budget
  if ([...leadClean].length <= 42) {
    const remainForSec = MAX_WECHAT_TITLE_CHARS - [...leadClean].length - 1;
    const secComplete = extractCompleteClauseOrNull(secondClean, remainForSec);
    if (secComplete && [...leadClean].length + [...secComplete].length + 1 <= MAX_WECHAT_TITLE_CHARS) {
      return `${leadClean}${sep}${secComplete}`;
    }
  }
  // 2. Otherwise combine two naturally complete clauses (never hard-slicing mid-sentence)
  const leadComplete = extractCompleteClauseOrNull(leadClean, 36);
  if (leadComplete) {
    const remainBudget = MAX_WECHAT_TITLE_CHARS - [...leadComplete].length - 1;
    const secComplete = remainBudget >= 10 ? extractCompleteClauseOrNull(secondClean, remainBudget) : null;
    if (secComplete && [...leadComplete].length + [...secComplete].length + 1 <= MAX_WECHAT_TITLE_CHARS) {
      return `${leadComplete}${sep}${secComplete}`;
    }
  }
  // 3. Fall back to the complete lead headline rather than emitting a chopped half-sentence
  return extractHookClause(leadClean, MAX_WECHAT_TITLE_CHARS);
}

export function buildDeterministicViralTitles({ date, items = [], leadItem = null } = {}) {
  const lead = leadItem || items.find((i) => i?.headline) || items[0] || {};
  const leadClean = cleanHeadlineSubject(lead.title || "法律AI实务早报");
  const mmdd = String(date || "").slice(5);

  const others = items.filter((it) => it && it !== lead && (!lead?.id || it.id !== lead.id));
  const rankedSecondary = [...others].sort(
    (a, b) => scoreHookCandidate(b, lead) - scoreHookCandidate(a, lead),
  );
  const secondary = rankedSecondary[0] || null;
  const tertiary =
    rankedSecondary.find((it) => it !== secondary && !sharesMajorEntity(it, secondary)) ||
    rankedSecondary[1] ||
    null;

  // 1. 推荐首选：围绕 1-2 则最具张力的重点信息做双焦点组合（头条 + 最强钩子次重点）
  let title1;
  if (secondary) {
    title1 = truncateWechatTitle(
      combineTwoHighlights(leadClean, secondary.title || "", "；"),
      MAX_WECHAT_TITLE_CHARS,
    );
  } else {
    title1 = truncateWechatTitle(
      [...leadClean].length <= 42 && mmdd ? `${leadClean}｜${mmdd}法律AI早报` : leadClean,
      MAX_WECHAT_TITLE_CHARS,
    );
  }

  // 2. 风险警示 / 痛点冲击：聚焦最具合规/翻车/治理警示价值的单则重点
  const riskTarget =
    rankedSecondary.find(
      (it) => HOOK_RISK_PATTERN.test(it.title || "") || it.high_risk_legal || it.category === "监管与合规",
    ) ||
    secondary ||
    lead;
  const title2 = truncateWechatTitle(buildRiskPainTitle(riskTarget, lead), MAX_WECHAT_TITLE_CHARS);

  // 3. 头条深挖 / 行业风向：保留头条完整核心，或与第 3 则实务/架构重点形成对照
  let title3;
  if (tertiary) {
    title3 = truncateWechatTitle(
      combineTwoHighlights(leadClean, tertiary.title || "", "｜"),
      MAX_WECHAT_TITLE_CHARS,
    );
  } else {
    const prefix = mmdd ? `${mmdd}法律AI早报｜` : "法律AI早报｜";
    const body = extractHookClause(leadClean, MAX_WECHAT_TITLE_CHARS - [...prefix].length);
    title3 = truncateWechatTitle(`${prefix}${body}`, MAX_WECHAT_TITLE_CHARS);
  }

  const candidates = [
    {
      rank: 1,
      recommended: true,
      angle: "双重点钩子/头条＋高热警示（推荐首选）",
      title: title1,
    },
    {
      rank: 2,
      recommended: false,
      angle: "风险警示/实务痛点切入",
      title: title2,
    },
    {
      rank: 3,
      recommended: false,
      angle: "头条深挖/行业实务对照",
      title: title3,
    },
  ];

  // Ensure all 3 titles are unique and <= MAX_WECHAT_TITLE_CHARS
  const seen = new Set();
  return candidates.map((c, idx) => {
    let t = truncateWechatTitle(c.title, MAX_WECHAT_TITLE_CHARS);
    if (seen.has(t)) {
      const prefix = mmdd ? `${mmdd}早报｜` : "";
      const alt = prefix && !t.startsWith(prefix)
        ? `${prefix}${t}`
        : `${sliceCleanSubject(t, MAX_WECHAT_TITLE_CHARS - 4)}（${idx + 1}）`;
      t = truncateWechatTitle(alt, MAX_WECHAT_TITLE_CHARS);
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
        .slice(0, 6)
        .map((it, idx) => {
          const sum = it.summary ? `｜摘要：${sliceCleanSubject(it.summary, 110)}` : "";
          const impact = it.practice_impact_brief
            ? `｜实务影响：${sliceCleanSubject(it.practice_impact_brief, 70)}`
            : "";
          return `${idx + 1}. [${it.category}] ${it.title}${sum}${impact}`;
        })
        .join("\n");
      const res = await fetchWithRetry(`${llm.apiBase}/chat/completions`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${llm.apiKey}`,
        },
        body: JSON.stringify({
          model: llm.model,
          temperature: 0.6,
          response_format: { type: "json_object" },
          messages: [
            {
              role: "system",
              content: [
                "你是头部法律AI自媒体主编，擅长为律所合伙人、律师与企业法务撰写高打开率的微信公众号标题。",
                "请基于当日日报内容生成 3 个差异化的公众号标题备选，严格遵守以下规则：",
                `1. 聚焦 1-2 则最具冲击力或实务价值的重点信息展开，绝不强行概括全部条目；严禁使用“律所法务必看X条情报”“XX等X则”“XX引关注”等空洞八股套话。`,
                `2. 字数控制在 ${IDEAL_WECHAT_TITLE_MIN_CHARS}-${IDEAL_WECHAT_TITLE_MAX_CHARS} 个字符（硬上限 ${MAX_WECHAT_TITLE_CHARS} 字符），表达完整通顺，绝不半截截断型号、人名或动词。`,
                "3. 善用自媒体标题钩子：具体数字/结果反差、痛点与翻车警示、双重点张力组合、反常识观点或实务追问，让法律从业者一眼看到切身利害。",
                "4. 3 条备选须覆盖 3 种不同角度：第1条（推荐首选）用“双重点组合/头条＋高热反差”；第2条用“风险警示/痛点冲击”；第3条用“一线实务洞察/行业趋势”。",
                "5. 事实红线：所有产品型号、数字、主体与事件必须严格来自给定条目，严禁编造事实、严禁UC震惊体或夸大造谣。",
                '输出严格JSON：{"titles":[{"angle":"...","title":"..."}]}，第1条为推荐首选。',
              ].join("\n"),
            },
            {
              role: "user",
              content: `日期：${date}\n主推头条：${lead?.title || ""}\n当日重点条目（共 ${items.length} 条，以下列出前 ${Math.min(items.length, 6)} 条）：\n${briefList}`,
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

function isQuotaExhaustedError(err) {
  const msg = String(err?.message || err || "");
  return /\bHTTP\s*(?:429|402)\b|resource_exhausted|quota|rate[\s_-]*limit|insufficient[\s_-]*(?:quota|credits|balance)/i.test(
    msg,
  );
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
    throw new Error(`Gemini image API HTTP ${res.status}`);
  }
  const json =
    typeof res.json === "function"
      ? await res.json()
      : JSON.parse(Buffer.from(res.buffer || []).toString("utf8"));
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

  const leadRaw = selected.items.find((it) => it?.headline) || selected.items[0];
  const titleCandidates = await generateViralTitles({
    date,
    items: selected.items,
    leadItem: leadRaw,
    offline,
    env,
    fetchImpl,
  });
  const recommendedTitle = titleCandidates[0]?.title || leadRaw?.title || "";
  const coverPlan = await planCoverCreative({
    title: recommendedTitle,
    category: leadRaw?.category || "",
    summary: leadRaw?.summary || "",
    offline,
    env,
    fetchImpl,
  });

  const reusablePool = collectRecentReusableIllustrations({
    repoRoot,
    date,
    lookbackDays: 2,
  });

  return {
    date,
    sourceKind: selected.sourceKind,
    specVersion: spec.version,
    issue: selected.bundle?.meta?.issue || "",
    items: planned,
    selectedItems: selected.items,
    titleCandidates,
    reusablePool: {
      recent_dates: reusablePool.recentDates,
      total_count: reusablePool.totalCount,
      counts_by_slug: reusablePool.countsBySlug,
    },
    cover: {
      style_version: COVER_STYLE_VERSION,
      title: recommendedTitle,
      hook_lines: coverPlan.hookLines,
      visual_metaphor: coverPlan.visualMetaphor,
      prompt: coverPlan.prompt,
      output_filename: "cover.png",
    },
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
  const fallbackPicker = createHybridIllustrationFallbackPicker({
    repoRoot,
    date,
    lookbackDays: 2,
  });
  let geminiQuotaCircuitOpen = false;

  try {
    for (let idx = 0; idx < plan.items.length; idx += 1) {
      const plannedItem = plan.items[idx];
      const rawItem = plan.selectedItems[idx];
      const relPath = plannedItem.output_path;
      const absOutPath = path.join(repoRoot, relPath);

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
          } else if (geminiQuotaCircuitOpen) {
            fallback = true;
            fallbackReason = "gemini_quota_exhausted";
          } else if (!offline && imageProvider !== "none" && env?.GEMINI_API_KEY) {
            try {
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
            } catch (genErr) {
              if (isQuotaExhaustedError(genErr)) {
                geminiQuotaCircuitOpen = true;
              }
              throw genErr;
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
          } else if (!bytes && !fallback && existsSync(absOutPath)) {
            // Idempotently preserve an already-generated WebP for this exact (date, item_id)
            const existingMeta = inspectWebpFn(absOutPath);
            width = existingMeta.width;
            height = existingMeta.height;
            bytes = existingMeta.bytes;
            toolLabel = "Antigravity Nano Banana / Pre-generated + WebP 21:9";
          } else if (!bytes) {
            // Quota insufficient or no generator -> hybrid 2-day reuse first, then built-in baseline
            fallback = true;
            fallbackReason = fallbackReason || "image_generator_unavailable_or_failed";
          }
        } catch (err) {
          fallback = true;
          fallbackReason = String(err?.message || err);
        }
      }

      if (fallback) {
        const picked = fallbackPicker.pickFallback(plannedItem.category);
        itemsManifest[plannedItem.item_id] = {
          item_id: plannedItem.item_id,
          category: plannedItem.category,
          category_slug: plannedItem.category_slug,
          image_path: picked.image_path,
          imageUrl: picked.imageUrl,
          fallback: true,
          fallback_tier: picked.fallback_tier,
          ...(picked.reused_from_date ? { reused_from_date: picked.reused_from_date } : {}),
          ...(fallbackReason ? { fallback_reason: fallbackReason } : {}),
          width: picked.width,
          height: picked.height,
          bytes: picked.bytes,
          subject_metaphor: plannedItem.subject_metaphor,
          prompt: plannedItem.prompt,
          tool: picked.tool,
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

    // Generate 3 viral titles first so the WeChat cover (cover-v1) binds to candidate #1
    const leadRaw = plan.selectedItems.find((it) => it?.headline) || plan.selectedItems[0];
    const leadEntry = itemsManifest[leadRaw.id];
    const titleCandidates = titleGenerator
      ? await generateViralTitles({
          date,
          items: plan.selectedItems,
          leadItem: leadRaw,
          offline,
          env,
          fetchImpl,
          titleGenerator,
        })
      : plan.titleCandidates ||
        (await generateViralTitles({
          date,
          items: plan.selectedItems,
          leadItem: leadRaw,
          offline,
          env,
          fetchImpl,
        }));
    const selectedTitle = titleCandidates[0]?.title || leadRaw?.title || "";
    const coverCreative =
      plan.cover && plan.cover.title === selectedTitle
        ? {
            hookLines: plan.cover.hook_lines,
            visualMetaphor: plan.cover.visual_metaphor,
            prompt: plan.cover.prompt,
          }
        : await planCoverCreative({
            title: selectedTitle,
            category: leadRaw?.category || "",
            summary: leadRaw?.summary || "",
            offline,
            env,
            fetchImpl,
          });

    // 900x383 WeChat Cover (cover-v1: Economist-style visual metaphor + left-text/right-visual overlay)
    const coverRelPath = dailyCoverRelativePath(date);
    const absCoverPath = path.join(repoRoot, coverRelPath);
    let coverFallback = false;
    let coverReusedFromDate = null;
    let coverBytes = 0;
    let coverNote = null;
    let coverComposited = false;
    let coverRenderer = null;

    if (!dryRun) {
      const preCover =
        (coverInput && existsSync(coverInput) ? path.resolve(coverInput) : null) ||
        findPreGeneratedFile(preGeneratedDir, "cover") ||
        findPreGeneratedFile(preGeneratedDir, "wechat-cover");
      let leadSource = null;
      if (preCover) {
        cacheCoverBg(repoRoot, date, preCover);
        leadSource = preCover;
      } else if (!leadEntry.fallback) {
        leadSource = path.join(repoRoot, leadEntry.image_path);
      } else {
        const recentCachedCover = resolveRecentCachedCoverBg(repoRoot, date, { lookbackDays: 2 });
        if (recentCachedCover) {
          leadSource = recentCachedCover.bgPath;
          coverReusedFromDate = recentCachedCover.date;
        } else if (leadEntry.reused_from_date) {
          leadSource = path.join(repoRoot, leadEntry.image_path);
          coverReusedFromDate = leadEntry.reused_from_date;
        } else {
          const coverPicked = fallbackPicker.pickAnyCategoryFallback(leadRaw.category);
          leadSource = path.join(repoRoot, coverPicked.image_path);
          coverReusedFromDate = coverPicked.reused_from_date || null;
        }
      }
      try {
        const renderedCover = renderWechatCoverComposite({
          bgPath: leadSource,
          outputPath: absCoverPath,
          date,
          issue: plan.issue || "",
          hookLines: coverCreative.hookLines,
          imageProcessor: imageProcessor ? { processWechatCover: processCoverFn } : null,
        });
        const verified = inspectJpegFn(renderedCover.outputPath || absCoverPath);
        coverBytes = verified.bytes;
        coverComposited = Boolean(renderedCover.composited);
        coverRenderer = renderedCover.renderer || null;
        coverFallback = Boolean(!preCover && (leadEntry.fallback || coverReusedFromDate));
        assetRecordsToRegister.push({
          path: coverRelPath,
          category: leadRaw.category,
          categorySlug: categoryToSlug(leadRaw.category),
          width: 900,
          height: 383,
          aspect: "2.35:1 公众号封面",
          bytes: coverBytes,
          tool: preCover
            ? "Antigravity Nano Banana / 900×383 cover-v1"
            : `cover-v1 Overlay on ${path.basename(leadSource)}${coverReusedFromDate ? ` (reused ${coverReusedFromDate})` : ""} (900×383 JPEG)`,
          date,
          prompt: coverCreative.prompt,
          kind: "cover",
        });
      } catch (err) {
        coverFallback = true;
        coverNote = String(err?.message || err);
      }
    }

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
        style_version: COVER_STYLE_VERSION,
        title_used: selectedTitle,
        hook_lines: coverCreative.hookLines,
        visual_metaphor: coverCreative.visualMetaphor,
        prompt: coverCreative.prompt,
        composited: coverComposited,
        ...(coverReusedFromDate ? { reused_from_date: coverReusedFromDate } : {}),
        ...(coverRenderer ? { renderer: coverRenderer } : {}),
        ...(coverNote ? { note: coverNote } : {}),
      },
      title_candidates: titleCandidates,
      selected_title: selectedTitle,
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
    `### 1. 公众号爆款标题备选（≤ ${MAX_WECHAT_TITLE_CHARS} 字）`,
    "",
  ];

  for (const t of manifest.title_candidates || []) {
    const tag = t.recommended ? " ⭐ **推荐首选**" : "";
    lines.push(`${t.rank}. \`${t.title}\`（${t.angle}${tag}）`);
  }

  lines.push(
    "",
    "### 2. 公众号封面图（`900×383` / 2.35:1 · `cover-v1` 左文右图报刊版）",
    "",
    `- 路径：\`${manifest.cover.path}\`（主推头条：\`${manifest.cover.lead_item_id}\`${
      manifest.cover.reused_from_date
        ? ` · 复用 ${manifest.cover.reused_from_date} 底图衍生`
        : manifest.cover.fallback
          ? " · 基于基准图衍生"
          : ""
    }）`,
    ...(Array.isArray(manifest.cover.hook_lines) && manifest.cover.hook_lines.length > 0
      ? [`- 封面钩子大字：\`${manifest.cover.hook_lines.join(" / ")}\``]
      : []),
    `- 预览链接：[查看封面图](${rawBase}/${manifest.cover.path})`,
    `- 改标题后单独重生成封面：\`npm run cover:generate -- --date ${date} --title "<你的选定标题>"\``,
    "",
    "### 3. 单条资讯 v3.0 配图明细（21:9 WebP ≤ 120 KB）",
    "",
    "| 条目 ID | 分类 | 状态 | 文件路径 | 体积 | 实体隐喻（`SUBJECT_METAPHOR`） |",
    "|---|---|---|---|---|---|",
  );

  for (const entry of Object.values(manifest.items || {})) {
    const status = !entry.fallback
      ? "✅ 已生成"
      : entry.reused_from_date
        ? `♻️ 复用 ${entry.reused_from_date}`
        : "回退基准图";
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
    console.log(
      JSON.stringify(
        {
          date: plan.date,
          sourceKind: plan.sourceKind,
          reusablePool: plan.reusablePool,
          items: plan.items,
          titleCandidates: plan.titleCandidates,
          cover: plan.cover,
        },
        null,
        2,
      ),
    );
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
    const itemEntries = Object.values(res.manifest.items);
    const itemCount = itemEntries.length;
    const reusedCount = itemEntries.filter((i) => i.fallback && i.reused_from_date).length;
    const fallbackCount = itemEntries.filter((i) => i.fallback).length;
    console.log(
      `[visuals:daily] date=${date} dryRun=${res.dryRun} items=${itemCount} reused=${reusedCount} fallback=${fallbackCount} selectedTitle="${res.manifest.selected_title}"`,
    );
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  runCli().catch((err) => {
    console.error(`[visuals:daily] 失败：${err.message}`);
    process.exit(1);
  });
}
