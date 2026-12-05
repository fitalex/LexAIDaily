import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { fetchWithRetry } from "../../src/collectors/shared/http.mjs";
import { resolveLlmConfig } from "../../src/pipeline/merge-and-curate/fact-anchor.mjs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
export const DEFAULT_REPO_ROOT = path.resolve(__dirname, "../..");

export const CATEGORY_TO_SLUG = Object.freeze({
  监管与合规: "regulation",
  模型与技术: "models",
  实务与工具: "practice",
  判例与学术: "cases",
  行业与资本: "industry",
});

export const SLUG_TO_CATEGORY = Object.freeze(
  Object.fromEntries(Object.entries(CATEGORY_TO_SLUG).map(([k, v]) => [v, k])),
);

export const OFFICIAL_CATEGORIES = Object.freeze(Object.keys(CATEGORY_TO_SLUG));

export const BANNED_METAPHOR_WORDS = Object.freeze([
  "computer",
  "computers",
  "screen",
  "screens",
  "monitor",
  "monitors",
  "laptop",
  "laptops",
  "phone",
  "phones",
  "smartphone",
  "smartphones",
  "tablet",
  "tablets",
  "circuit",
  "circuits",
  "circuitry",
  "neon",
  "hologram",
  "holograms",
  "holographic",
  "robot",
  "robots",
  "android",
  "cyborg",
  "cyber",
  "cyberpunk",
  "code",
  "watermark",
  "logo",
  "logos",
  "face",
  "faces",
  "portrait",
  "portraits",
  "pastel",
  "oil paint",
  "glowing",
  "text",
  "letter",
  "letters",
  "number",
  "numbers",
  "digit",
  "digits",
]);

const FALLBACK_METAPHORS = Object.freeze({
  regulation: {
    default:
      "grand neoclassical courthouse stone colonnade with fluted marble pillars and sharp sunlit geometric shadows converging overhead beneath a carved cornice",
    technical:
      "monumental stone archival gatehouse framing a precision brass plumb bob and graduated steel ruler resting on stacked sealed linen folios",
  },
  models: {
    default:
      "a faceted crystal optical glass prism refracting crisp light beams on the left panel paired with a vintage brass lens",
    retrieval:
      "wooden library card catalog drawers pulled half open on the left panel beside an antique brass magnifying glass on right",
  },
  practice: {
    default:
      "an open blank unprinted paper notebook, classic fountain pen, blank archival index cards, and steel binder clips arranged on wood",
    workflow:
      "neatly aligned linen docket folders, a solid brass drafting compass, blank cotton rag sheets, and heavy paperweight on oak desk",
  },
  cases: {
    default:
      "a thick blank cloth-bound case folio and minimalist brass balance scale in sharp focus, receding into sunlit library bookshelves",
    evidence:
      "stacked unmarked archival brief volumes beside a brass magnifying glass and wooden gavel resting quietly before shadowed oak bookstacks",
  },
  industry: {
    default:
      "a sleek financial district skyline silhouette of modern stone and glass architectural towers rising cleanly against stark sunlit broadsheet contrast",
    capital:
      "classical vaulted financial exchange colonnade and stepped stone plaza framing balanced architectural silhouettes under crisp horizontal daylight shadows",
  },
});

export function categoryToSlug(category) {
  const slug = CATEGORY_TO_SLUG[String(category || "").trim()];
  if (!slug) {
    throw new Error(
      `未知官方分类 "${category}"，必须为：${OFFICIAL_CATEGORIES.join("、")}`,
    );
  }
  return slug;
}

export function sanitizeItemIdForFilename(itemId) {
  const cleaned = String(itemId || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (!cleaned) {
    throw new Error(`非法 item_id，无法构造文件名：${itemId}`);
  }
  return cleaned;
}

export function dailyIllustrationFilename(date, category, itemId) {
  const d = String(date || "").trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) {
    throw new Error(`非法日期格式（需 YYYY-MM-DD）：${date}`);
  }
  const slug = CATEGORY_TO_SLUG[category] ? CATEGORY_TO_SLUG[category] : categoryToSlug(SLUG_TO_CATEGORY[category] || category);
  const safeId = sanitizeItemIdForFilename(itemId);
  return `${d}-${slug}-${safeId}.webp`;
}

export function baselineIllustrationFilename(category) {
  const slug = SLUG_TO_CATEGORY[category] ? category : categoryToSlug(category);
  return `baseline-${slug}-v3.webp`;
}

export function baselineRelativePath(category) {
  return `design/assets/illustrations/${baselineIllustrationFilename(category)}`;
}

export function baselineWebUrl(category) {
  return `/assets/illustrations/${baselineIllustrationFilename(category)}`;
}

export function dailyIllustrationRelativePath(date, category, itemId) {
  return `design/assets/illustrations/${dailyIllustrationFilename(date, category, itemId)}`;
}

export function dailyIllustrationWebUrl(date, category, itemId) {
  return `/assets/illustrations/${dailyIllustrationFilename(date, category, itemId)}`;
}

export function dailyCoverFilename(date) {
  const d = String(date || "").trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) {
    throw new Error(`非法日期格式（需 YYYY-MM-DD）：${date}`);
  }
  return `${d}-wechat-cover.jpg`;
}

export function dailyCoverRelativePath(date) {
  return `design/assets/covers/${dailyCoverFilename(date)}`;
}

export function dailyCoverWebUrl(date) {
  return `/assets/covers/${dailyCoverFilename(date)}`;
}

function extractBacktickedEnglish(cell) {
  const matches = [...String(cell || "").matchAll(/`([^`]+)`/g)].map((m) =>
    m[1].trim(),
  );
  return matches.find((m) => /[A-Za-z]/.test(m)) || "";
}

/**
 * Parses `design/illustration-spec.md` (v3.0) directly from the repository so
 * the 5 official category layouts, vermilion accents, and fixed English base prompt
 * are never duplicated or drifted.
 */
export function parseIllustrationSpecV3(specMarkdown) {
  const text = String(specMarkdown || "").replace(/\r\n/g, "\n");
  if (!text.includes("v3.0")) {
    throw new Error("illustration-spec.md 缺少 v3.0 版本标识");
  }

  const categories = {};
  for (const line of text.split("\n")) {
    if (!line.trim().startsWith("|")) continue;
    const cells = line
      .split("|")
      .slice(1, -1)
      .map((c) => c.trim());
    if (cells.length < 4) continue;
    const catName = cells[0].replace(/\*\*/g, "").trim();
    if (!CATEGORY_TO_SLUG[catName]) continue;

    const slug = cells[1].replace(/`/g, "").trim();
    if (slug !== CATEGORY_TO_SLUG[catName]) {
      throw new Error(
        `illustration-spec.md 分类 "${catName}" 的 slug "${slug}" 与预期 "${CATEGORY_TO_SLUG[catName]}" 不一致`,
      );
    }
    const compositionLayout = extractBacktickedEnglish(cells[2]);
    const vermilionAccent = extractBacktickedEnglish(cells[3]);
    if (!compositionLayout || !vermilionAccent) {
      throw new Error(
        `illustration-spec.md 分类 "${catName}" 缺少英文构图或朱红点睛模板`,
      );
    }
    categories[catName] = {
      category: catName,
      slug,
      compositionLayout,
      vermilionAccent,
      metaphorGuide: cells[4] || "",
    };
  }

  for (const requiredCat of OFFICIAL_CATEGORIES) {
    if (!categories[requiredCat]) {
      throw new Error(
        `illustration-spec.md 缺少官方分类原型定义：${requiredCat}`,
      );
    }
  }

  const promptMatch = text.match(
    /```text\n([\s\S]*?\{COMPOSITION_LAYOUT\}[\s\S]*?\{SUBJECT_METAPHOR\}[\s\S]*?\{VERMILION_ACCENT\}[\s\S]*?)\n```/,
  );
  if (!promptMatch) {
    throw new Error(
      "illustration-spec.md 缺少含 {COMPOSITION_LAYOUT} / {SUBJECT_METAPHOR} / {VERMILION_ACCENT} 的 v3.0 固定英文底座",
    );
  }
  const basePromptTemplate = promptMatch[1].trim();
  for (const requiredToken of ["#D5C5AE", "#1D1D1B", "21:9"]) {
    if (!basePromptTemplate.includes(requiredToken)) {
      throw new Error(
        `illustration-spec.md v3.0 英文底座缺少关键规范标记：${requiredToken}`,
      );
    }
  }
  for (const catSpec of Object.values(categories)) {
    if (!catSpec.vermilionAccent.includes("#C03F13")) {
      throw new Error(
        `illustration-spec.md 分类 "${catSpec.category}" 的朱红点睛模板缺少 #C03F13`,
      );
    }
  }

  return {
    version: "v3.0",
    categories,
    basePromptTemplate,
  };
}

export function loadIllustrationSpecV3(repoRoot = DEFAULT_REPO_ROOT) {
  const specPath = path.join(repoRoot, "design", "illustration-spec.md");
  const raw = readFileSync(specPath, "utf8");
  return parseIllustrationSpecV3(raw);
}

export function countEnglishWords(text) {
  return String(text || "")
    .trim()
    .split(/\s+/)
    .filter(Boolean).length;
}

export function validateSubjectMetaphor(metaphor) {
  const cleaned = String(metaphor || "")
    .replace(/\s+/g, " ")
    .trim();
  const errors = [];
  if (!cleaned) {
    return { valid: false, wordCount: 0, errors: ["subject_metaphor 不能为空"], cleaned };
  }
  if (/[{}]/.test(cleaned)) {
    errors.push("subject_metaphor 禁止包含花括号占位符");
  }
  if (/[^\x20-\x7E]/.test(cleaned)) {
    errors.push("subject_metaphor 必须为纯英文 ASCII 描述");
  }
  const wordCount = countEnglishWords(cleaned);
  if (wordCount < 15 || wordCount > 28) {
    errors.push(
      `subject_metaphor 词数须在 15–28 英文词之间（当前 ${wordCount} 词）`,
    );
  }
  const lower = cleaned.toLowerCase();
  for (const banned of BANNED_METAPHOR_WORDS) {
    const escaped = banned.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const re = new RegExp(`\\b${escaped}\\b`, "i");
    if (re.test(lower)) {
      errors.push(`subject_metaphor 命中禁用视觉词：${banned}`);
    }
  }
  return {
    valid: errors.length === 0,
    wordCount,
    errors,
    cleaned,
  };
}

export function buildDeterministicSubjectMetaphor(item) {
  const slug = categoryToSlug(item?.category || "监管与合规");
  const combinedText = `${item?.title || ""} ${item?.summary || ""}`.toLowerCase();

  if (slug === "regulation") {
    if (/(数据|跨境|芯片|算力|privacy|data|border|chip|export|standard)/.test(combinedText)) {
      return FALLBACK_METAPHORS.regulation.technical;
    }
    return FALLBACK_METAPHORS.regulation.default;
  }
  if (slug === "models") {
    if (/(检索|rag|数据库|向量|记忆|catalog|retrieval|search|archive|benchmark)/.test(combinedText)) {
      return FALLBACK_METAPHORS.models.retrieval;
    }
    return FALLBACK_METAPHORS.models.default;
  }
  if (slug === "practice") {
    if (/(诉讼|合规|审查|取证|流程|audit|workflow|compliance|litigation|docket)/.test(combinedText)) {
      return FALLBACK_METAPHORS.practice.workflow;
    }
    return FALLBACK_METAPHORS.practice.default;
  }
  if (slug === "cases") {
    if (/(证据|惩戒|判例|法院|court|evidence|discipline|brief|trial)/.test(combinedText)) {
      return FALLBACK_METAPHORS.cases.evidence;
    }
    return FALLBACK_METAPHORS.cases.default;
  }
  if (/(融资|并购|上市|投资|估值|series|funding|acquisition|capital|market)/.test(combinedText)) {
    return FALLBACK_METAPHORS.industry.capital;
  }
  return FALLBACK_METAPHORS.industry.default;
}

export async function generateSubjectMetaphor(
  item,
  {
    offline = false,
    env = process.env,
    fetchImpl = globalThis.fetch,
    metaphorTranslator = null,
    timeoutMs = 15000,
  } = {},
) {
  if (typeof metaphorTranslator === "function") {
    const custom = await metaphorTranslator(item);
    const check = validateSubjectMetaphor(custom);
    if (check.valid) {
      return { subjectMetaphor: check.cleaned, source: "custom", wordCount: check.wordCount };
    }
  }

  const llm = resolveLlmConfig(env);
  if (!offline && llm.apiKey && typeof fetchImpl === "function") {
    try {
      const systemPrompt = [
        "You translate a Legal AI news item into a concrete, tactile physical/architectural metaphor for a vintage European newspaper halftone illustration.",
        "Requirements:",
        "- Output ONLY one English noun phrase between 15 and 28 words.",
        "- Use physical objects, architecture, paper, brass instruments, glass optics, books, scales, or cityscapes.",
        "- Strictly NO screens, laptops, phones, robots, glowing circuits, neon, sci-fi, human faces, logos, text, letters, numbers, or watermarks.",
      ].join("\n");
      const userPrompt = `Category: ${item?.category || ""}\nTitle: ${item?.title || ""}\nSummary: ${item?.summary || ""}`;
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
            temperature: 0.4,
            max_tokens: 90,
            messages: [
              { role: "system", content: systemPrompt },
              { role: "user", content: userPrompt },
            ],
          }),
        },
        { fetchImpl, timeoutMs, retries: 1 },
      );
      if (res.ok) {
        const data = await res.json();
        const candidate = String(data?.choices?.[0]?.message?.content || "")
          .replace(/^["'`]+|["'`]+$/g, "")
          .replace(/\.$/, "")
          .trim();
        const check = validateSubjectMetaphor(candidate);
        if (check.valid) {
          return {
            subjectMetaphor: check.cleaned,
            source: `llm:${llm.provider}`,
            wordCount: check.wordCount,
          };
        }
      }
    } catch {
      // Fall back to deterministic rule-based metaphor below
    }
  }

  const fallback = buildDeterministicSubjectMetaphor(item);
  const check = validateSubjectMetaphor(fallback);
  if (!check.valid) {
    throw new Error(`内置隐喻模板校验失败：${check.errors.join("; ")}`);
  }
  return {
    subjectMetaphor: check.cleaned,
    source: "deterministic-fallback",
    wordCount: check.wordCount,
  };
}

export function assembleV3Prompt(spec, { category, subjectMetaphor }) {
  const catSpec = spec?.categories?.[category];
  if (!catSpec) {
    throw new Error(`v3.0 规范中不存在分类：${category}`);
  }
  const metaphorCheck = validateSubjectMetaphor(subjectMetaphor);
  if (!metaphorCheck.valid) {
    throw new Error(
      `SUBJECT_METAPHOR 不符合 v3.0 规范：${metaphorCheck.errors.join("; ")}`,
    );
  }

  const prompt = spec.basePromptTemplate
    .replaceAll("{COMPOSITION_LAYOUT}", catSpec.compositionLayout)
    .replaceAll("{SUBJECT_METAPHOR}", metaphorCheck.cleaned)
    .replaceAll("{VERMILION_ACCENT}", catSpec.vermilionAccent);

  if (/\{[A-Z_]+\}/.test(prompt)) {
    throw new Error("assembleV3Prompt 存在未替换的占位符");
  }

  return {
    category: catSpec.category,
    slug: catSpec.slug,
    compositionLayout: catSpec.compositionLayout,
    vermilionAccent: catSpec.vermilionAccent,
    subjectMetaphor: metaphorCheck.cleaned,
    prompt,
  };
}
