/**
 * LexAIDaily 静态站深链路由解析（LD-G3-02｜Issue #72）
 * 支持路径：
 *   - /                       -> 最新一期日报
 *   - /d/YYYY-MM-DD           -> 指定日期日报
 *   - /d/YYYY-MM-DD#item-id   -> 指定日期日报并直接展开条目详情弹窗
 *   - /d/YYYY-Www#item-id     -> 指定周度精选归档与条目详情弹窗
 */

const DAILY_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const ISO_WEEK_RE = /^(\d{4})-W(0[1-9]|[1-4]\d|5[0-3])$/;

export function isValidCalendarDate(dateStr) {
  const m = String(dateStr ?? "").match(DAILY_DATE_RE);
  if (!m) return false;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const d = new Date(Date.UTC(year, month - 1, day));
  return (
    d.getUTCFullYear() === year &&
    d.getUTCMonth() === month - 1 &&
    d.getUTCDate() === day
  );
}

export function isValidEditionKey(key) {
  return isValidCalendarDate(key) || ISO_WEEK_RE.test(String(key ?? ""));
}

export function parseRoute(pathname = "/", hash = "") {
  const cleanPath = String(pathname || "/").replace(/\/+$/, "") || "/";
  const rawHash = String(hash || "").replace(/^#/, "").trim();
  let itemId = null;
  if (rawHash) {
    try {
      itemId = decodeURIComponent(rawHash);
    } catch {
      itemId = rawHash;
    }
  }

  if (cleanPath === "/" || cleanPath === "/index.html") {
    return { mode: "home", editionKey: null, itemId, rawPath: cleanPath };
  }

  const m = cleanPath.match(/^\/d\/([^/]+)$/);
  if (!m) {
    return {
      mode: "invalid",
      editionKey: null,
      itemId,
      rawPath: cleanPath,
      reason: `无法识别的访问路径：${cleanPath}`,
    };
  }

  let editionKey;
  try {
    editionKey = decodeURIComponent(m[1]);
  } catch {
    editionKey = m[1];
  }

  if (!isValidEditionKey(editionKey)) {
    return {
      mode: "invalid",
      editionKey,
      itemId,
      rawPath: cleanPath,
      reason: `无效期次日期或周次格式：${editionKey}`,
    };
  }

  return { mode: "edition", editionKey, itemId, rawPath: cleanPath };
}

export function buildDetailHref(editionKey, itemId = null) {
  if (!editionKey) return "/";
  const base = `/d/${encodeURIComponent(editionKey)}`;
  return itemId ? `${base}#${encodeURIComponent(itemId)}` : base;
}

export function resolveRouteTarget(editionsIndex, route) {
  const editions = editionsIndex?.editions || {};
  const recentKeys = Array.isArray(editionsIndex?.recent_keys)
    ? editionsIndex.recent_keys
    : [];
  const defaultKey = recentKeys[0] || Object.keys(editions)[0] || null;

  if (!defaultKey) {
    return {
      editionKey: null,
      edition: null,
      item: null,
      notFoundReason: "当前暂无已发布的终审日报数据。",
    };
  }

  if (!route || route.mode === "home") {
    const edition = editions[defaultKey];
    const item = route?.itemId
      ? (edition?.items || []).find((i) => i.id === route.itemId) || null
      : null;
    return {
      editionKey: defaultKey,
      edition,
      item,
      notFoundReason:
        route?.itemId && !item
          ? `未在最新一期（${defaultKey}）中找到条目「${route.itemId}」，已为您展示当期全部情报。`
          : null,
    };
  }

  if (route.mode === "invalid") {
    return {
      editionKey: defaultKey,
      edition: editions[defaultKey],
      item: null,
      notFoundReason: `${route.reason || "链接格式无效"}，已为您切换至最新一期（${defaultKey}）。`,
    };
  }

  const targetEdition = editions[route.editionKey];
  if (!targetEdition) {
    return {
      editionKey: defaultKey,
      edition: editions[defaultKey],
      item: null,
      notFoundReason: `未找到期次「${route.editionKey}」，已为您切换至最新一期（${defaultKey}）。`,
    };
  }

  if (!route.itemId) {
    return {
      editionKey: route.editionKey,
      edition: targetEdition,
      item: null,
      notFoundReason: null,
    };
  }

  const matchedItem = (targetEdition.items || []).find(
    (i) => i.id === route.itemId,
  );
  if (!matchedItem) {
    return {
      editionKey: route.editionKey,
      edition: targetEdition,
      item: null,
      notFoundReason: `在 ${route.editionKey} 期中未找到条目「${route.itemId}」，已为您展示当期完整列表。`,
    };
  }

  return {
    editionKey: route.editionKey,
    edition: targetEdition,
    item: matchedItem,
    notFoundReason: null,
  };
}
