/**
 * LD-G4-09 (ADR-0009): Tiered Legal-AI relevance filter.
 *
 * Tier 1 — Pure Legal-AI dedicated sources (exempt after navigation/boilerplate URL filtering):
 *   e.g. eu-ai-office, legal_ai_vendor blogs (Harvey, Legora, TR Legal, PKULaw MCP, Tongyi Farui),
 *   dedicated LegalTech media (artificial-lawyer, lawsites-blog), and tracked model release notes.
 *
 * Tier 2 — General Legal / Regulatory / Court sources (`LEGAL_DOMAIN_REQUIRING_AI_SOURCE_IDS`):
 *   Already legal in nature (law firms, courts, broad regulators), so generic legal words ("法律", "合规")
 *   do NOT prove AI relevance. Must match >= 1 explicit AI / LLM / algorithm / automated-workflow token,
 *   with explicit guard against insurance "Additional Insured (the AI endorsement)" false positives.
 *
 * Tier 3 — General Tech / Media / Academic CS sources (`NOISY_GENERAL_SOURCE_IDS`):
 *   Already tech/AI in nature, so must match >= 1 Legal or Practical Legal-Workflow token.
 */

export const NOISY_GENERAL_SOURCE_IDS = Object.freeze([
  "openai-news-rss",
  "anthropic-news",
  "ms-copilot-blog",
  "stanford-hai-news",
  "arxiv-cs-ai-rss",
  "cn-sspai-home",
  "cn-ruanyifeng-blog",
  "aihot-news-discovery",
  "fxembed-x-radar",
]);

export const LEGAL_DOMAIN_REQUIRING_AI_SOURCE_IDS = Object.freeze([
  "cn-spc-fabu",
  "cn-cac-wxzw",
  "cn-kwm-cli",
  "cn-junhe-reviews",
  "cn-hankun-insights",
  "uk-ico-news",
  "us-courtlistener",
  "thomson-reuters-institute",
]);

const LEGAL_AND_WORKFLOW_KEYWORDS = Object.freeze([
  "法律",
  "律师",
  "法务",
  "合规",
  "司法",
  "法院",
  "裁判",
  "判例",
  "合同",
  "监管",
  "立法",
  "法案",
  "条例",
  "隐私",
  "数据安全",
  "知识产权",
  "版权",
  "著作权",
  "取证",
  "证据",
  "审查",
  "尽调",
  "文书",
  "工作流",
  "效率",
  "ocr",
  "pdf",
  "长文档",
  "知识库",
  "mcp",
  "agent",
  "rag",
  "legal",
  "lawyer",
  "law firm",
  "attorney",
  "counsel",
  "compliance",
  "regulation",
  "regulatory",
  "court",
  "litigation",
  "contract",
  "statute",
  "legislation",
  "ai act",
  "copyright",
  "privacy",
  "governance",
  "enterprise",
  "workflow",
  "document",
  "reasoning",
  "deep research",
  "policy",
]);

const AI_TECH_SUBSTRING_KEYWORDS = Object.freeze([
  "人工智能",
  "大模型",
  "生成式",
  "算法",
  "智能体",
  "机器学习",
  "深度学习",
  "神经网络",
  "自然语言处理",
  "大语言模型",
  "深度合成",
  "算力",
  "多模态",
  "提示词",
  "向量数据库",
  "知识图谱",
  "数字身份",
  "自动驾驶",
  "机器人",
  "幻觉",
  "artificial intelligence",
  "generative ai",
  "genai",
  "large language model",
  "machine learning",
  "deep learning",
  "neural network",
  "chatgpt",
  "openai",
  "anthropic",
  "claude",
  "deepseek",
  "copilot",
  "gemini",
  "cocounsel",
  "harvey",
  "legora",
  "agentic",
  "ai-generated",
  "ai-assisted",
  "ai-plagiarized",
  "deepfake",
  "hallucination",
  "automated decision",
  "algorithmic",
]);

const AI_TECH_WORD_PATTERNS = Object.freeze([
  { label: "ai", re: /\bai\b/i },
  { label: "aigc", re: /\baigc\b/i },
  { label: "llm", re: /\bllms?\b/i },
  { label: "gpt", re: /\bgpt(?:-[0-9a-z.]+)?\b/i },
  { label: "rag", re: /\brag\b/i },
  { label: "mcp", re: /\bmcp\b/i },
  { label: "ocr", re: /\bocr\b/i },
  { label: "nlp", re: /\bnlp\b/i },
  { label: ".ai-tool", re: /\b[a-z0-9-]{2,}\.ai\b/i },
]);

/**
 * Masks insurance-law "Additional Insured" ("the AI endorsement" / "AI coverage" / "named as an AI")
 * phrases so bare `\bAI\b` matching does not misclassify construction/casualty insurance disputes.
 */
function stripInsuranceAdditionalInsuredPhrases(text) {
  const lower = String(text ?? "").toLowerCase();
  const hasAdditionalInsuredContext =
    /additional\s+insureds?/.test(lower) || /\bai\s+endorsements?\b/.test(lower);
  if (!hasAdditionalInsuredContext) {
    return lower;
  }
  return lower
    .replace(/additional\s+insureds?\s*\(\s*(?:["“”']?the\s+)?ai["“”']?\s*\)/gi, " ")
    .replace(/\b(?:the\s+|an\s+)?ai\s+endorsements?\b/gi, " ")
    .replace(/\b(?:the\s+|an\s+)?ai\s+(?:coverage|clause|provision|status|obligation)s?\b/gi, " ")
    .replace(/\bas\s+an\s+ai\b/gi, " ");
}

export function shouldFilterGeneralSource(sourceId, extraSources = []) {
  return (
    NOISY_GENERAL_SOURCE_IDS.includes(sourceId) ||
    extraSources.includes(sourceId)
  );
}

export function shouldRequireAiSignalForLegalSource(sourceId, sourceType = "") {
  if (LEGAL_DOMAIN_REQUIRING_AI_SOURCE_IDS.includes(sourceId)) {
    return true;
  }
  return sourceType === "law_firm_practice" || sourceType === "court_judiciary";
}

export function evaluateAiSignal({ title = "", text = "" } = {}) {
  const rawHaystack = `${title}\n${String(text ?? "").slice(0, 3000)}`;
  const cleanedHaystack = stripInsuranceAdditionalInsuredPhrases(rawHaystack);
  const matched = [];

  for (const kw of AI_TECH_SUBSTRING_KEYWORDS) {
    if (cleanedHaystack.includes(kw)) {
      matched.push(kw);
    }
  }
  for (const { label, re } of AI_TECH_WORD_PATTERNS) {
    if (re.test(cleanedHaystack)) {
      matched.push(label);
    }
  }

  return {
    kept: matched.length > 0,
    matchedKeywords: matched,
  };
}

export function evaluateLegalRelevance({
  sourceId,
  sourceType = "",
  title = "",
  text = "",
} = {}) {
  if (shouldRequireAiSignalForLegalSource(sourceId, sourceType)) {
    return evaluateAiSignal({ title, text });
  }

  if (!shouldFilterGeneralSource(sourceId)) {
    return { kept: true, matchedKeywords: [] };
  }

  const haystack = `${title}\n${String(text ?? "").slice(0, 2000)}`.toLowerCase();
  const matched = [];
  for (const kw of LEGAL_AND_WORKFLOW_KEYWORDS) {
    if (haystack.includes(kw)) {
      matched.push(kw);
    }
  }
  return {
    kept: matched.length > 0,
    matchedKeywords: matched,
  };
}
