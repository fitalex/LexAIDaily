/**
 * LexAIDaily 五大分类筛选与跨期关键词检索（LD-G3-02｜Issue #72）
 */

export const OFFICIAL_CATEGORIES = Object.freeze([
  "监管与合规",
  "模型与技术",
  "实务与工具",
  "判例与学术",
  "行业与资本",
]);

export function filterEditionItems(items, { category = "全部" } = {}) {
  const list = Array.isArray(items) ? items : [];
  if (!category || category === "全部") return list;
  return list.filter((item) => item?.category === category);
}

function itemMatchesQuery(item, qLower) {
  const hay = [
    item?.title,
    item?.summary,
    item?.sourceName,
    item?.category,
    item?.practiceImpactBrief,
    ...(item?.detail_analysis?.key_points || []),
    item?.detail_analysis?.legal_commentary || "",
  ]
    .filter(Boolean)
    .join("\n")
    .toLowerCase();
  return hay.includes(qLower);
}

/**
 * 跨期关键词检索：依次覆盖近 3 日完整日报与按 ISO 周精选归档，
 * 按 item.id 去重（优先保留单日完整期次，确保深链指向具体发布日期）。
 */
export function searchAcrossEditions(
  editionsIndex,
  { query = "", category = "全部" } = {},
) {
  const trimmed = String(query ?? "").trim();
  if (!trimmed) {
    return { query: "", total: 0, results: [] };
  }
  const qLower = trimmed.toLowerCase();
  const editions = editionsIndex?.editions || {};
  const recentKeys = Array.isArray(editionsIndex?.recent_keys)
    ? editionsIndex.recent_keys
    : [];
  const weeklyKeys = Array.isArray(editionsIndex?.weekly_archive_keys)
    ? editionsIndex.weekly_archive_keys
    : [];

  const orderedKeys = [...recentKeys, ...weeklyKeys];
  const seenIds = new Set();
  const results = [];

  for (const key of orderedKeys) {
    const ed = editions[key];
    if (!ed || !Array.isArray(ed.items)) continue;
    for (const item of ed.items) {
      if (!item || seenIds.has(item.id)) continue;
      if (category && category !== "全部" && item.category !== category) continue;
      if (!itemMatchesQuery(item, qLower)) continue;
      seenIds.add(item.id);
      results.push({
        editionKey: key,
        editionLabel: ed.label || key,
        isWeekly: Boolean(ed.isWeekly),
        item,
      });
    }
  }

  return { query: trimmed, total: results.length, results };
}
