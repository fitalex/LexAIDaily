#!/usr/bin/env node
/**
 * LexAIDaily 周度深度教程长文初稿生成 CLI（Issue #108｜LD-G4-04）
 *
 * 单产线第一段：WeeklyContentPack → 深度教程长文结构化初稿（人审定稿）
 *   - 衔接 `scripts/export/weekly-notebook-pack.mjs`，复用 7 天滚动窗口与高信噪比筛选口径；
 *   - 输出固定周末 `20:00`（北京时间）档的深度教程长文初稿，严格包含五大结构化板块：
 *     1. 法律实务痛点场景
 *     2. 可复现操作步骤
 *     3. 工具与 Prompt 模板
 *     4. 合规避坑提示
 *     5. 引用出处与一手信源
 *   - 严守 ADR-0002 红线：严禁存取或搬运外部原文全文；
 *   - 默认输出 `status: "draft"`，须经 Human 事实与合规审校并改为 `status: "approved"` 后，
 *     再由第二段 CLI（`tutorial-to-video-script.mjs`）转换为微信视频号口播/分镜脚本。
 */
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  computeWeeklyWindow,
  DEFAULT_REPO_ROOT,
  loadNotebookPicks,
  normalizeSafeSourceUrl,
  selectWeeklyNotebookSources,
} from "./weekly-notebook-pack.mjs";

export const WEEKLY_PUBLISH_SLOT = "周末 20:00（北京时间）";
export const TUTORIAL_SCHEMA_VERSION = "1.0";

export const REQUIRED_TUTORIAL_HEADINGS = Object.freeze([
  "1. 法律实务痛点场景",
  "2. 可复现操作步骤",
  "3. 工具与 Prompt 模板",
  "4. 合规避坑提示",
  "5. 引用出处与一手信源",
]);

const FORBIDDEN_FULLTEXT_FIELDS = new Set([
  "raw_html",
  "full_text",
  "article_body",
  "raw_text",
  "content_html",
  "body_html",
  "fulltext",
]);

const FACT_TIER_LABEL = Object.freeze({
  confirmed_fact: "已证实事实",
  official_data: "官方数据",
  market_opinion: "市场观点",
});

const MAX_SUMMARY_CHARS = 220;
const MAX_COMMENTARY_CHARS = 420;
const MAX_QUOTE_CHARS = 140;

function todayShanghaiDate() {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

function clampText(text, maxChars) {
  const cleaned = String(text || "")
    .replace(/\r\n/g, "\n")
    .replace(/[ \t]+/g, " ")
    .trim();
  if (!cleaned) return "";
  if (cleaned.length <= maxChars) return cleaned;
  return `${cleaned.slice(0, maxChars - 1).trim()}…`;
}

function sanitizeKeyPoints(keyPoints) {
  if (!Array.isArray(keyPoints)) return [];
  return keyPoints
    .map((kp) => clampText(kp, 200))
    .filter(Boolean)
    .slice(0, 3);
}

function sanitizeEvidenceQuotes(quotes) {
  if (!Array.isArray(quotes)) return [];
  const out = [];
  for (const q of quotes.slice(0, 3)) {
    const text = clampText(q?.text, MAX_QUOTE_CHARS);
    if (!text) continue;
    out.push({
      text,
      locator: clampText(q?.locator, 60),
    });
  }
  return out;
}

/**
 * 递归检查输入对象中是否残留禁止的原文全文字段，若存在则返回命中的键名列表。
 */
export function detectForbiddenFullTextFields(obj, prefix = "") {
  const found = [];
  if (!obj || typeof obj !== "object") return found;
  if (Array.isArray(obj)) {
    obj.forEach((entry, idx) => {
      found.push(...detectForbiddenFullTextFields(entry, `${prefix}[${idx}]`));
    });
    return found;
  }
  for (const [k, v] of Object.entries(obj)) {
    const lower = k.toLowerCase();
    const fieldPath = prefix ? `${prefix}.${k}` : k;
    if (FORBIDDEN_FULLTEXT_FIELDS.has(lower) && String(v || "").trim().length > 0) {
      found.push(fieldPath);
    } else if (v && typeof v === "object") {
      found.push(...detectForbiddenFullTextFields(v, fieldPath));
    }
  }
  return found;
}

/**
 * 从目录加载公开已终审期次 JSON（跳过 internal 内部样稿与非 JSON 文件）。
 */
export function loadEditionsFromDir(inDir) {
  if (!inDir || !existsSync(inDir)) return [];
  const files = readdirSync(inDir)
    .filter((f) => f.endsWith(".json") && /^\d{4}-\d{2}-\d{2}\.json$/.test(f))
    .sort();
  const editions = [];
  for (const file of files) {
    const full = path.join(inDir, file);
    const parsed = JSON.parse(readFileSync(full, "utf8"));
    if (parsed?.meta?.internal === true || parsed?.internal === true) continue;
    editions.push(parsed);
  }
  return editions;
}

/**
 * 基于既有 `weekly-notebook-pack.mjs` 构建结构化 `WeeklyContentPack`（仅含摘要与元数据，零原文全文）。
 */
export function buildWeeklyContentPack({
  editions = [],
  picks = null,
  anchorDate = todayShanghaiDate(),
  weekKey: explicitWeekKey = null,
  startDate: explicitStart = null,
  endDate: explicitEnd = null,
} = {}) {
  const win =
    explicitWeekKey && explicitStart && explicitEnd
      ? {
          weekKey: explicitWeekKey,
          startDate: explicitStart,
          endDate: explicitEnd,
          notebookTitle: `LexAIDaily ${explicitWeekKey} 深度选题素材库`,
        }
      : computeWeeklyWindow(anchorDate);

  const notebookSelection = selectWeeklyNotebookSources({
    editions,
    picks,
    weekKey: win.weekKey,
    startDate: win.startDate,
    endDate: win.endDate,
  });

  // Index approved items by itemId and normalized URL to attach safe metadata only.
  const itemById = new Map();
  const itemByUrl = new Map();
  for (const ed of Array.isArray(editions) ? editions : []) {
    if (ed?.meta?.internal === true || ed?.internal === true) continue;
    const edDate = String(ed?.date || ed?.meta?.date || "").trim();
    if (edDate < win.startDate || edDate > win.endDate) continue;
    for (const item of Array.isArray(ed?.items) ? ed.items : []) {
      if (!item || typeof item !== "object") continue;
      if (item.review_status && item.review_status !== "approved") continue;
      const safeUrl = normalizeSafeSourceUrl(item.source_url || item.sourceUrl);
      if (!safeUrl) continue;
      const cleanRecord = {
        id: String(item.id || "").trim() || null,
        title: clampText(item.title, 120) || "未命名条目",
        category: clampText(item.category, 40) || "实务与工具",
        edition_date: edDate,
        source_name: clampText(item.source_name || item.sourceName, 60) || "一手信源",
        source_url: safeUrl,
        fact_tier: FACT_TIER_LABEL[item.fact_tier] ? item.fact_tier : "market_opinion",
        fact_tier_label: FACT_TIER_LABEL[item.fact_tier] || "市场观点",
        unverified: Boolean(item.unverified),
        summary: clampText(item.summary, MAX_SUMMARY_CHARS),
        key_points: sanitizeKeyPoints(item?.detail_analysis?.key_points),
        evidence_quotes: sanitizeEvidenceQuotes(item?.detail_analysis?.evidence_quotes),
        legal_commentary: clampText(
          item?.detail_analysis?.legal_commentary,
          MAX_COMMENTARY_CHARS,
        ),
      };
      if (cleanRecord.id && !itemById.has(cleanRecord.id)) {
        itemById.set(cleanRecord.id, cleanRecord);
      }
      if (!itemByUrl.has(safeUrl)) {
        itemByUrl.set(safeUrl, cleanRecord);
      }
    }
  }

  const items = notebookSelection.sources.map((src) => {
    const matched =
      (src.itemId && itemById.get(src.itemId)) || itemByUrl.get(src.url) || null;
    if (matched) {
      return {
        ...matched,
        display_name: src.displayName,
        selection_reason: src.reason,
      };
    }
    return {
      id: src.itemId || null,
      title: clampText(
        src.displayName.replace(/^\[[^\]]+\]\s*/, ""),
        120,
      ) || src.url,
      category: "外链加餐",
      edition_date: src.editionDate || win.endDate,
      source_name: new URL(src.url).hostname,
      source_url: src.url,
      fact_tier: "market_opinion",
      fact_tier_label: "市场观点",
      unverified: true,
      summary: "",
      key_points: [],
      evidence_quotes: [],
      legal_commentary: "",
      display_name: src.displayName,
      selection_reason: src.reason,
    };
  });

  return {
    schema_version: TUTORIAL_SCHEMA_VERSION,
    artifact_type: "weekly_content_pack",
    week_key: win.weekKey,
    notebook_title: notebookSelection.notebookTitle,
    publish_slot: WEEKLY_PUBLISH_SLOT,
    window: {
      start_date: win.startDate,
      end_date: win.endDate,
    },
    source_count: items.length,
    rejected_urls: notebookSelection.rejectedUrls,
    items,
  };
}

function normalizePackInput(rawPack) {
  if (!rawPack || typeof rawPack !== "object") {
    throw new Error("WeeklyContentPack 输入必须为有效 JSON 对象");
  }
  const forbidden = detectForbiddenFullTextFields(rawPack);
  if (forbidden.length > 0) {
    throw new Error(
      `违反 ADR-0002 红线：WeeklyContentPack 包含禁止的原文全文字段 (${forbidden.join(", ")})`,
    );
  }

  const weekKey = String(rawPack.week_key || rawPack.weekKey || "").trim();
  if (!/^\d{4}-W\d{2}$/.test(weekKey)) {
    throw new Error(`WeeklyContentPack 缺少合法 week_key（需 YYYY-Www）：${weekKey}`);
  }
  const startDate = String(
    rawPack?.window?.start_date || rawPack?.window?.startDate || "",
  ).trim();
  const endDate = String(
    rawPack?.window?.end_date || rawPack?.window?.endDate || "",
  ).trim();
  const notebookTitle = String(
    rawPack.notebook_title ||
      rawPack.notebookTitle ||
      `LexAIDaily ${weekKey} 深度选题素材库`,
  ).trim();

  const rawItems = Array.isArray(rawPack.items)
    ? rawPack.items
    : Array.isArray(rawPack.sources)
      ? rawPack.sources
      : [];

  const sanitizedItems = [];
  const seenUrls = new Set();
  for (const entry of rawItems) {
    const safeUrl = normalizeSafeSourceUrl(entry?.source_url || entry?.url);
    if (!safeUrl || seenUrls.has(safeUrl)) continue;
    seenUrls.add(safeUrl);
    sanitizedItems.push({
      id: entry?.id || entry?.itemId || null,
      title:
        clampText(
          entry?.title ||
            String(entry?.displayName || entry?.display_name || "").replace(/^\[[^\]]+\]\s*/, ""),
          120,
        ) || safeUrl,
      category: clampText(entry?.category, 40) || "实务与工具",
      edition_date: String(entry?.edition_date || entry?.editionDate || endDate || "").trim(),
      source_name: clampText(entry?.source_name || entry?.sourceName, 60) || new URL(safeUrl).hostname,
      source_url: safeUrl,
      fact_tier: FACT_TIER_LABEL[entry?.fact_tier] ? entry.fact_tier : "market_opinion",
      fact_tier_label:
        FACT_TIER_LABEL[entry?.fact_tier] ||
        String(entry?.fact_tier_label || "市场观点"),
      unverified: Boolean(entry?.unverified),
      summary: clampText(entry?.summary, MAX_SUMMARY_CHARS),
      key_points: sanitizeKeyPoints(entry?.key_points || entry?.detail_analysis?.key_points),
      evidence_quotes: sanitizeEvidenceQuotes(
        entry?.evidence_quotes || entry?.detail_analysis?.evidence_quotes,
      ),
      legal_commentary: clampText(
        entry?.legal_commentary || entry?.detail_analysis?.legal_commentary,
        MAX_COMMENTARY_CHARS,
      ),
      selection_reason: String(entry?.selection_reason || entry?.reason || "headline"),
    });
  }

  if (sanitizedItems.length === 0) {
    throw new Error(`WeeklyContentPack（${weekKey}）无有效一手合规素材，无法生成深度教程初稿`);
  }

  return {
    week_key: weekKey,
    notebook_title: notebookTitle,
    publish_slot: String(rawPack.publish_slot || WEEKLY_PUBLISH_SLOT).trim(),
    window: { start_date: startDate, end_date: endDate },
    items: sanitizedItems,
  };
}

function deriveDefaultTopic(pack) {
  const lead = pack.items[0];
  const categories = [...new Set(pack.items.map((it) => it.category).filter(Boolean))];
  const focus = categories.slice(0, 2).join("与") || "法律 AI 实务";
  const shortLead = lead.title.replace(/^重磅[：:]\s*/, "").slice(0, 28);
  return `${pack.week_key} 法律 AI 实务深度教程：从「${shortLead}」落地${focus}工作流`;
}

function buildPainPointsSection(pack) {
  const categories = [...new Set(pack.items.map((it) => it.category).filter(Boolean))];
  const lines = [
    `本周（${pack.window.start_date || "本周窗口"} 至 ${pack.window.end_date || "本周五"}）围绕 **${categories.join("、")}** 精选了 ${pack.items.length} 条一手素材。执业律师与企业法务在引入相关 AI 能力时，通常卡在以下实务痛点：`,
    "",
  ];

  pack.items.slice(0, 3).forEach((item, idx) => {
    const brief =
      item.summary ||
      item.key_points[0] ||
      `围绕「${item.title}」的实务落地仍缺乏标准核验动作。`;
    lines.push(
      `- **场景 ${idx + 1}（${item.category}｜${item.title}）**：${brief}`,
    );
  });

  lines.push(
    "- **共性瓶颈**：信息碎片化导致「看懂趋势但不会复用」，且直接把业务材料丢进通用模型易触发保密与法条幻觉风险。",
  );
  return lines.join("\n");
}

function buildReproducibleStepsSection(pack) {
  const primary = pack.items[0];
  const secondary = pack.items[1] || primary;
  const steps = [
    `1. **素材脱敏与事实定界**：打开本周「${pack.notebook_title}」，先核对《${primary.title}》的一手信源与适用法域，将待处理的客户名称、案号、金额替换为占位符（如 \`[甲方]\`、\`[标的额]\`）。`,
    `2. **结构化输入与规则拆解**：将脱敏后的业务场景与本周核心要点输入下方 Prompt 模板，要求模型逐条输出「适用前提、排查动作、证据/合同抓手」，严禁要求模型直接出具最终法律意见。`,
    `3. **交叉对照一手出处**：针对模型输出的每条结论，逐一对照「${primary.source_name}」${secondary !== primary ? `与「${secondary.source_name}」` : ""}原始页面核验条款号、生效日期与适用范围。`,
    `4. **沉淀团队可复用清单**：将经人工复核通过的检查项与修改意见沉淀为律所/法务部内部 SOP 模板，供同类案件或合同审查直接复用。`,
  ];
  return steps.join("\n");
}

function buildToolAndPromptSection(pack) {
  const lead = pack.items[0];
  const contextBullets = pack.items
    .slice(0, 3)
    .map((it) => `- ${it.title}（${it.source_name}，${it.fact_tier_label}）`)
    .join("\n");

  return [
    "- **推荐工具组合**：Gemini Notebook（汇总本周一手链接作为受控资料库） + 具备长上下文检索能力的对话模型 + 本地脱敏模板。",
    "- **适用对象**：执业律师、企业法务及合规顾问（处理前须完成客户信息脱敏）。",
    "",
    "```text",
    "角色：你是一名严谨的法律实务研究助理，仅依据我提供的已核实素材与脱敏案情输出分析。",
    `任务背景：结合本周重点议题《${lead.title}》，针对以下脱敏业务场景输出可执行的实务排查清单。`,
    "已核实参考素材范围：",
    contextBullets,
    "输出要求：",
    "1. 先用 3 句话概括核心实务影响与适用边界；",
    "2. 按「风险点 / 核查动作 / 对应合同或合规条款抓手」输出 3–5 条可执行清单；",
    "3. 凡涉及法条、监管口径或数据，必须标注对应参考素材名称；未在素材中出现的规则必须明确写「待人工核实」，禁止编造。",
    "待分析脱敏场景：[在此粘贴脱敏后的业务背景与争议焦点]",
    "```",
  ].join("\n");
}

function buildComplianceSection(pack) {
  const unverifiedItems = pack.items.filter((it) => it.unverified);
  const lines = [
    "- **严守保密与脱敏红线**：禁止向未签署数据零留存协议的公共模型上传客户真实姓名、商业秘密、未公开证据或完整卷宗。",
    "- **事实与效力前置核验**：AI 生成的规则解读与实务评述仅为初稿，所有法条引用、生效状态与裁判口径均须回查文末一手官方链接并由执业律师终审把关。",
    "- **严禁全文搬运与版权侵权**：本文及后续视频脚本仅保留结构化摘要与必要短引文，禁止复制搬运外部媒体或律所原文全文。",
  ];
  if (unverifiedItems.length > 0) {
    lines.push(
      `- **本周待核实条目提醒**：以下条目当前标记为 \`unverified: true\`，人工审校定稿前须重点复核一手原文：${unverifiedItems.map((it) => `《${it.title}》`).join("、")}。`,
    );
  }
  return lines.join("\n");
}

function buildCitationsSection(pack) {
  return pack.items
    .map((it) => {
      const datePart = it.edition_date ? `${it.edition_date}｜` : "";
      const unverifiedTag = it.unverified ? "｜待核实" : "";
      return `- [${it.title}](${it.source_url}) — ${it.source_name}（${datePart}${it.fact_tier_label}${unverifiedTag}）`;
    })
    .join("\n");
}

/**
 * 将 `WeeklyContentPack` 渲染为结构化深度教程长文初稿（Markdown + 元数据）。
 */
export function generateTutorialDraft(rawPack, options = {}) {
  const pack = normalizePackInput(rawPack);
  const topic = clampText(options.topic, 120) || deriveDefaultTopic(pack);
  const publishSlot = clampText(options.publishSlot, 60) || pack.publish_slot || WEEKLY_PUBLISH_SLOT;
  const itemIds = pack.items.map((it) => it.id).filter(Boolean);

  const frontmatterLines = [
    "---",
    `schema_version: ${JSON.stringify(TUTORIAL_SCHEMA_VERSION)}`,
    `artifact_type: "weekly_tutorial_article"`,
    `week_key: ${JSON.stringify(pack.week_key)}`,
    `window_start: ${JSON.stringify(pack.window.start_date)}`,
    `window_end: ${JSON.stringify(pack.window.end_date)}`,
    `publish_slot: ${JSON.stringify(publishSlot)}`,
    `status: "draft"`,
    `topic: ${JSON.stringify(topic)}`,
    `notebook_title: ${JSON.stringify(pack.notebook_title)}`,
    `source_count: ${pack.items.length}`,
    `source_item_ids: ${JSON.stringify(itemIds)}`,
    "---",
  ];

  const bodyLines = [
    `# ${topic}`,
    "",
    `> **生产阶段**：周度单产线第 1 段（深度教程长文初稿）｜**目标发布档期**：${publishSlot}｜**审校状态**：\`draft\`（请 Human 完成事实与合规终审并将 Frontmatter 改为 \`status: "approved"\` 后，再执行视频号脚本转换）。`,
    "",
    `## ${REQUIRED_TUTORIAL_HEADINGS[0]}`,
    "",
    buildPainPointsSection(pack),
    "",
    `## ${REQUIRED_TUTORIAL_HEADINGS[1]}`,
    "",
    buildReproducibleStepsSection(pack),
    "",
    `## ${REQUIRED_TUTORIAL_HEADINGS[2]}`,
    "",
    buildToolAndPromptSection(pack),
    "",
    `## ${REQUIRED_TUTORIAL_HEADINGS[3]}`,
    "",
    buildComplianceSection(pack),
    "",
    `## ${REQUIRED_TUTORIAL_HEADINGS[4]}`,
    "",
    buildCitationsSection(pack),
    "",
    "---",
    "注：本教程初稿基于 LexAIDaily 周度精选一手链接与结构化摘要生成，不含外部原文全文；所有结论须经 Human 终审定稿。",
    "",
  ];

  const markdown = `${frontmatterLines.join("\n")}\n\n${bodyLines.join("\n")}`;
  return {
    meta: {
      schema_version: TUTORIAL_SCHEMA_VERSION,
      artifact_type: "weekly_tutorial_article",
      week_key: pack.week_key,
      window_start: pack.window.start_date,
      window_end: pack.window.end_date,
      publish_slot: publishSlot,
      status: "draft",
      topic,
      notebook_title: pack.notebook_title,
      source_count: pack.items.length,
      source_item_ids: itemIds,
    },
    markdown,
  };
}

/**
 * 解析深度教程长文 Markdown（Frontmatter + 五大必填结构化板块 + 一手引用），
 * 供第二段视频号脚本转换 CLI 与契约单测复用。
 */
export function parseTutorialMarkdown(markdown) {
  const raw = String(markdown || "").replace(/\r\n/g, "\n");
  const fmMatch = /^---\n([\s\S]*?)\n---\n/.exec(raw);
  if (!fmMatch) {
    throw new Error("深度教程长文缺少合法 YAML Frontmatter（--- ... ---）");
  }

  const frontmatter = {};
  for (const line of fmMatch[1].split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const colonIdx = trimmed.indexOf(":");
    if (colonIdx <= 0) continue;
    const key = trimmed.slice(0, colonIdx).trim();
    const rawVal = trimmed.slice(colonIdx + 1).trim();
    try {
      frontmatter[key] = JSON.parse(rawVal);
    } catch {
      frontmatter[key] = rawVal.replace(/^["']|["']$/g, "");
    }
  }

  const body = raw.slice(fmMatch[0].length);
  const titleMatch = /^#\s+(.+)$/m.exec(body);
  const title = titleMatch ? titleMatch[1].trim() : String(frontmatter.topic || "").trim();

  // Split by level-2 headings `## ...`
  const sectionRegex = /^##\s+(.+)$/gm;
  const matches = [...body.matchAll(sectionRegex)];
  const sections = {};
  for (let i = 0; i < matches.length; i += 1) {
    const heading = matches[i][1].trim();
    const start = matches[i].index + matches[i][0].length;
    const end = i + 1 < matches.length ? matches[i + 1].index : body.length;
    sections[heading] = body.slice(start, end).trim();
  }

  for (const reqHeading of REQUIRED_TUTORIAL_HEADINGS) {
    if (!sections[reqHeading] || sections[reqHeading].length === 0) {
      throw new Error(`深度教程长文缺少必填板块：## ${reqHeading}`);
    }
  }

  const extractBullets = (text) =>
    text
      .split("\n")
      .map((l) => l.trim())
      .filter((l) => /^[-*]\s+/.test(l))
      .map((l) => l.replace(/^[-*]\s+/, "").trim());

  const extractSteps = (text) =>
    text
      .split("\n")
      .map((l) => l.trim())
      .filter((l) => /^\d+\.\s+/.test(l))
      .map((l) => l.replace(/^\d+\.\s+/, "").trim());

  const promptSection = sections[REQUIRED_TUTORIAL_HEADINGS[2]];
  const codeBlockMatch = /```[a-zA-Z0-9_-]*\n([\s\S]*?)```/.exec(promptSection);
  const promptTemplate = codeBlockMatch ? codeBlockMatch[1].trim() : "";

  const citationsSection = sections[REQUIRED_TUTORIAL_HEADINGS[4]];
  const citations = [];
  const rejectedCitationUrls = [];
  const linkRegex = /\[([^\]]+)\]\(([^)]+)\)/g;
  for (const line of citationsSection.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("-") && !trimmed.startsWith("*")) continue;
    const m = linkRegex.exec(trimmed);
    linkRegex.lastIndex = 0;
    if (!m) continue;
    const citeTitle = m[1].trim();
    const rawUrl = m[2].trim();
    const safeUrl = normalizeSafeSourceUrl(rawUrl);
    if (!safeUrl) {
      rejectedCitationUrls.push(rawUrl);
      continue;
    }
    citations.push({
      title: citeTitle,
      url: safeUrl,
      raw_line: trimmed.replace(/^[-*]\s+/, ""),
    });
  }

  if (rejectedCitationUrls.length > 0) {
    throw new Error(
      `深度教程长文包含不合法或禁止的引用链接：${rejectedCitationUrls.join(", ")}`,
    );
  }
  if (citations.length === 0) {
    throw new Error("深度教程长文「5. 引用出处与一手信源」至少须包含 1 条合法一手 HTTPS 链接");
  }

  return {
    frontmatter,
    title,
    sections,
    pain_points: extractBullets(sections[REQUIRED_TUTORIAL_HEADINGS[0]]),
    steps: extractSteps(sections[REQUIRED_TUTORIAL_HEADINGS[1]]),
    prompt_template: promptTemplate,
    compliance_notes: extractBullets(sections[REQUIRED_TUTORIAL_HEADINGS[3]]),
    citations,
  };
}

function parseCliArgs(argv) {
  const args = {
    pack: null,
    inDir: path.join(DEFAULT_REPO_ROOT, "data", "bundles"),
    picks: path.join(DEFAULT_REPO_ROOT, "data", "notebook-picks.json"),
    date: todayShanghaiDate(),
    topic: "",
    publishSlot: WEEKLY_PUBLISH_SLOT,
    outDir: "",
    dryRun: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    if (flag === "--pack") args.pack = argv[++i];
    else if (flag === "--in-dir") args.inDir = argv[++i];
    else if (flag === "--picks") args.picks = argv[++i];
    else if (flag === "--date") args.date = argv[++i];
    else if (flag === "--topic") args.topic = argv[++i];
    else if (flag === "--publish-slot") args.publishSlot = argv[++i];
    else if (flag === "--out-dir") args.outDir = argv[++i];
    else if (flag === "--dry-run") args.dryRun = true;
    else if (flag === "--help" || flag === "-h") {
      args.help = true;
    } else {
      throw new Error(`未知参数：${flag}`);
    }
  }
  return args;
}

export function runTutorialDraftCli(argv = process.argv.slice(2)) {
  const args = parseCliArgs(argv);
  if (args.help) {
    return {
      help: true,
      usage:
        "用法: node scripts/export/weekly-tutorial-draft.mjs [--pack <pack.json> | --in-dir <bundlesDir> --picks <picks.json> --date YYYY-MM-DD] [--topic <标题>] [--out-dir <dir>] [--dry-run]",
    };
  }

  const pack = args.pack
    ? JSON.parse(readFileSync(path.resolve(args.pack), "utf8"))
    : buildWeeklyContentPack({
        editions: loadEditionsFromDir(path.resolve(args.inDir)),
        picks: loadNotebookPicks(path.resolve(args.picks)),
        anchorDate: args.date,
      });

  const draft = generateTutorialDraft(pack, {
    topic: args.topic,
    publishSlot: args.publishSlot,
  });

  // Self-verify parsed contract before writing.
  parseTutorialMarkdown(draft.markdown);

  let writtenFiles = [];
  if (args.outDir && !args.dryRun) {
    const absOut = path.resolve(args.outDir);
    mkdirSync(absOut, { recursive: true });
    const packPath = path.join(absOut, `weekly-content-pack-${draft.meta.week_key}.json`);
    const mdPath = path.join(absOut, `weekly-tutorial-${draft.meta.week_key}.md`);
    writeFileSync(packPath, `${JSON.stringify(pack, null, 2)}\n`, "utf8");
    writeFileSync(mdPath, draft.markdown, "utf8");
    writtenFiles = [packPath, mdPath];
  }

  return {
    ok: true,
    dry_run: args.dryRun,
    week_key: draft.meta.week_key,
    status: draft.meta.status,
    publish_slot: draft.meta.publish_slot,
    source_count: draft.meta.source_count,
    written_files: writtenFiles,
    markdown: args.outDir && !args.dryRun ? undefined : draft.markdown,
  };
}

const isDirectRun =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isDirectRun) {
  try {
    const res = runTutorialDraftCli();
    if (res.help) {
      console.log(res.usage);
      process.exit(0);
    }
    console.log(JSON.stringify(res, null, 2));
  } catch (err) {
    console.error(`[weekly-tutorial-draft] 错误: ${err.message}`);
    process.exit(1);
  }
}
