/**
 * LexAIDaily 详情阅读页划词高亮与文本锚点模块（V1 纯前端本机版｜ADR-0005）
 *
 * 设计红线：
 *   1. 零外部依赖、零后端请求、零 innerHTML 拼接（严格通过 Text 节点切分 + createElement('mark') 防 XSS）；
 *   2. 文本锚点（blockId + start/end + quote + 前后 12 字 prefix/suffix）与 DOM 解耦，天然兼容未来全站聚合升级；
 *   3. 重叠或相邻选区自动合并为单条连续划线，DOM 永不嵌套 <mark>；
 *   4. 无痕模式 / localStorage 配额满时静默降级为内存会话态，绝不抛未捕获异常。
 */

export const HIGHLIGHT_STORAGE_KEY = "lexaidaily:highlights:v1";
export const MAX_HIGHLIGHTS_PER_ARTICLE = 50;
export const CONTEXT_CHARS = 12;

export function articleHighlightKey(editionKey, itemId) {
  return `${String(editionKey || "").trim()}::${String(itemId || "").trim()}`;
}

export function buildHighlightAnchor({ blockId, blockText, start, end }) {
  const bid = String(blockId || "").trim();
  const text = String(blockText ?? "");
  if (!bid || !text) return null;

  let s = Math.max(0, Math.min(text.length, Math.floor(Number(start))));
  let e = Math.max(0, Math.min(text.length, Math.floor(Number(end))));
  if (!Number.isFinite(s) || !Number.isFinite(e) || s >= e) return null;

  // Trim leading/trailing whitespace so accidental space drags stay clean
  while (s < e && /\s/.test(text[s])) s += 1;
  while (e > s && /\s/.test(text[e - 1])) e -= 1;
  if (s >= e) return null;

  const quote = text.slice(s, e);
  const prefix = text.slice(Math.max(0, s - CONTEXT_CHARS), s);
  const suffix = text.slice(e, Math.min(text.length, e + CONTEXT_CHARS));

  return {
    id: `hl-${bid}-${s}-${e}`,
    blockId: bid,
    start: s,
    end: e,
    quote,
    prefix,
    suffix,
  };
}

function commonSuffixLen(a, b) {
  let i = a.length - 1;
  let j = b.length - 1;
  let count = 0;
  while (i >= 0 && j >= 0 && a[i] === b[j]) {
    count += 1;
    i -= 1;
    j -= 1;
  }
  return count;
}

function commonPrefixLen(a, b) {
  const len = Math.min(a.length, b.length);
  let count = 0;
  while (count < len && a[count] === b[count]) count += 1;
  return count;
}

/**
 * 在段落纯文本中定位文本锚点：
 *   1. 优先校验 (start, end) 处原文是否与 quote 完全一致；
 *   2. 若因正文微调发生偏移漂移，则按 quote 出现位置结合前后 12 字上下文评分回退定位；
 *   3. 无法唯一定位时返回 null，调用方静默跳过渲染。
 */
export function resolveAnchorInText(anchor, blockText) {
  if (!anchor || typeof anchor.quote !== "string" || !anchor.quote) return null;
  const text = String(blockText ?? "");
  if (!text) return null;

  const { start, end, quote, prefix = "", suffix = "" } = anchor;
  if (
    Number.isInteger(start) &&
    Number.isInteger(end) &&
    start >= 0 &&
    end > start &&
    end <= text.length &&
    text.slice(start, end) === quote
  ) {
    return { start, end };
  }

  // Context-scored fallback for drifted offsets
  const matches = [];
  let idx = text.indexOf(quote);
  while (idx !== -1) {
    matches.push(idx);
    idx = text.indexOf(quote, idx + 1);
  }
  if (matches.length === 0) return null;
  if (matches.length === 1) {
    return { start: matches[0], end: matches[0] + quote.length };
  }

  let bestIdx = -1;
  let bestScore = -1;
  let tie = false;
  for (const pos of matches) {
    const left = text.slice(Math.max(0, pos - CONTEXT_CHARS), pos);
    const right = text.slice(pos + quote.length, pos + quote.length + CONTEXT_CHARS);
    const score =
      commonSuffixLen(left, String(prefix || "")) +
      commonPrefixLen(right, String(suffix || ""));
    if (score > bestScore) {
      bestScore = score;
      bestIdx = pos;
      tie = false;
    } else if (score === bestScore) {
      tie = true;
    }
  }
  if (bestIdx === -1 || (tie && bestScore === 0)) return null;
  return { start: bestIdx, end: bestIdx + quote.length };
}

/**
 * 合并同一段落内重叠或首尾相邻的划线区间（next.start <= cur.end），
 * 并在 blockTextMap 可用时重算 quote/prefix/suffix/id，保证 DOM 扁平且不超过单篇上限。
 */
export function mergeBlockHighlights(
  existingList = [],
  incomingList = [],
  { blockTextMap = null, maxTotal = MAX_HIGHLIGHTS_PER_ARTICLE } = {},
) {
  const combined = [...(Array.isArray(existingList) ? existingList : []), ...(Array.isArray(incomingList) ? incomingList : [])];
  const byBlock = new Map();
  const blockOrder = [];

  for (const item of combined) {
    if (!item || typeof item.blockId !== "string" || !item.blockId) continue;
    if (!Number.isInteger(item.start) || !Number.isInteger(item.end) || item.start >= item.end) {
      continue;
    }
    if (!byBlock.has(item.blockId)) {
      byBlock.set(item.blockId, []);
      blockOrder.push(item.blockId);
    }
    byBlock.get(item.blockId).push(item);
  }

  const mergedAll = [];
  for (const blockId of blockOrder) {
    const list = byBlock
      .get(blockId)
      .slice()
      .sort((a, b) => a.start - b.start || a.end - b.end);

    const blockText =
      blockTextMap && typeof blockTextMap.get === "function"
        ? blockTextMap.get(blockId)
        : blockTextMap && typeof blockTextMap === "object"
          ? blockTextMap[blockId]
          : null;

    const merged = [];
    for (const cur of list) {
      const prev = merged[merged.length - 1];
      if (prev && cur.start <= prev.end) {
        const nextEnd = Math.max(prev.end, cur.end);
        if (typeof blockText === "string" && blockText.length >= nextEnd) {
          const rebuilt = buildHighlightAnchor({
            blockId,
            blockText,
            start: prev.start,
            end: nextEnd,
          });
          if (rebuilt) merged[merged.length - 1] = rebuilt;
        } else {
          // Best-effort text stitching when blockText is not provided
          const extraOffset = Math.max(0, prev.end - cur.start);
          const mergedQuote =
            nextEnd === prev.end
              ? prev.quote
              : `${prev.quote}${String(cur.quote || "").slice(extraOffset)}`;
          merged[merged.length - 1] = {
            id: `hl-${blockId}-${prev.start}-${nextEnd}`,
            blockId,
            start: prev.start,
            end: nextEnd,
            quote: mergedQuote,
            prefix: prev.prefix || "",
            suffix: nextEnd === prev.end ? prev.suffix || "" : cur.suffix || "",
          };
        }
      } else {
        const normalized =
          typeof blockText === "string" && blockText.length >= cur.end
            ? buildHighlightAnchor({
                blockId,
                blockText,
                start: cur.start,
                end: cur.end,
              })
            : {
                id: cur.id || `hl-${blockId}-${cur.start}-${cur.end}`,
                blockId,
                start: cur.start,
                end: cur.end,
                quote: String(cur.quote || ""),
                prefix: String(cur.prefix || ""),
                suffix: String(cur.suffix || ""),
              };
        if (normalized) merged.push(normalized);
      }
    }
    mergedAll.push(...merged);
  }

  return mergedAll.slice(0, maxTotal);
}

export function removeHighlightById(list = [], highlightId) {
  if (!Array.isArray(list) || !highlightId) return Array.isArray(list) ? list.slice() : [];
  return list.filter((h) => h && h.id !== highlightId);
}

function isValidStoredAnchor(item) {
  return (
    item &&
    typeof item === "object" &&
    typeof item.id === "string" &&
    typeof item.blockId === "string" &&
    item.blockId.length > 0 &&
    Number.isInteger(item.start) &&
    Number.isInteger(item.end) &&
    item.start >= 0 &&
    item.end > item.start &&
    typeof item.quote === "string" &&
    item.quote.length > 0
  );
}

export function loadHighlightsFromStorage(storage, articleKey) {
  if (!storage || !articleKey) return [];
  try {
    const raw = storage.getItem(HIGHLIGHT_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    const list = parsed?.articles?.[articleKey];
    if (!Array.isArray(list)) return [];
    return list.filter(isValidStoredAnchor).slice(0, MAX_HIGHLIGHTS_PER_ARTICLE);
  } catch {
    return [];
  }
}

export function saveHighlightsToStorage(storage, articleKey, list) {
  if (!storage || !articleKey) return false;
  try {
    let store = { version: 1, articles: {} };
    const raw = storage.getItem(HIGHLIGHT_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object" && parsed.articles && typeof parsed.articles === "object") {
        store = { version: 1, articles: { ...parsed.articles } };
      }
    }
    const cleanList = (Array.isArray(list) ? list : [])
      .filter(isValidStoredAnchor)
      .slice(0, MAX_HIGHLIGHTS_PER_ARTICLE);

    if (cleanList.length === 0) {
      delete store.articles[articleKey];
    } else {
      store.articles[articleKey] = cleanList;
    }
    storage.setItem(HIGHLIGHT_STORAGE_KEY, JSON.stringify(store));
    return true;
  } catch {
    return false;
  }
}

/* ========== DOM 层：安全文本节点切分包裹与跨段落选区提取（零 innerHTML） ========== */

function collectTextNodes(rootEl) {
  const nodes = [];
  const doc = rootEl.ownerDocument;
  const walker = doc.createTreeWalker(rootEl, NodeFilter.SHOW_TEXT);
  let node = walker.nextNode();
  while (node) {
    if (node.nodeValue && node.nodeValue.length > 0) {
      nodes.push(node);
    }
    node = walker.nextNode();
  }
  return nodes;
}

export function clearHighlightsInModal(modalEl) {
  if (!modalEl) return;
  const marks = modalEl.querySelectorAll("mark.modal-hl-mark");
  const touchedParents = new Set();
  for (const mark of marks) {
    const parent = mark.parentNode;
    if (!parent) continue;
    while (mark.firstChild) {
      parent.insertBefore(mark.firstChild, mark);
    }
    parent.removeChild(mark);
    const block = parent.closest?.("[data-hl-block]") || parent;
    touchedParents.add(block);
  }
  for (const el of touchedParents) {
    el.normalize?.();
  }
}

function wrapRangeInBlock(blockEl, start, end, highlightId) {
  const doc = blockEl.ownerDocument;
  const textNodes = collectTextNodes(blockEl);
  let cursor = 0;
  const slices = [];

  for (const node of textNodes) {
    const len = node.nodeValue.length;
    const nodeStart = cursor;
    const nodeEnd = cursor + len;
    cursor = nodeEnd;

    if (nodeEnd <= start || nodeStart >= end) continue;
    const localStart = Math.max(0, start - nodeStart);
    const localEnd = Math.min(len, end - nodeStart);
    if (localStart < localEnd) {
      slices.push({ node, localStart, localEnd });
    }
  }

  for (const { node, localStart, localEnd } of slices) {
    let targetNode = node;
    if (localEnd < targetNode.nodeValue.length) {
      targetNode.splitText(localEnd);
    }
    if (localStart > 0) {
      targetNode = targetNode.splitText(localStart);
    }
    const mark = doc.createElement("mark");
    mark.className = "modal-hl-mark";
    mark.dataset.hlId = highlightId;
    targetNode.parentNode.insertBefore(mark, targetNode);
    mark.appendChild(targetNode);
  }
}

/**
 * 将有效划线渲染至详情页弹窗中，返回实际成功渲染的唯一划线数量。
 */
export function applyHighlightsToModal(modalEl, highlights = []) {
  if (!modalEl) return 0;
  clearHighlightsInModal(modalEl);

  const blocks = new Map();
  for (const el of modalEl.querySelectorAll("[data-hl-block]")) {
    const bid = el.getAttribute("data-hl-block");
    if (bid) blocks.set(bid, el);
  }

  const resolvedByBlock = new Map();
  let renderedCount = 0;

  for (const anchor of Array.isArray(highlights) ? highlights : []) {
    const blockEl = blocks.get(anchor?.blockId);
    if (!blockEl) continue;
    const blockText = blockEl.textContent || "";
    const pos = resolveAnchorInText(anchor, blockText);
    if (!pos) continue;

    if (!resolvedByBlock.has(anchor.blockId)) {
      resolvedByBlock.set(anchor.blockId, []);
    }
    resolvedByBlock.get(anchor.blockId).push({
      id: anchor.id,
      start: pos.start,
      end: pos.end,
    });
  }

  for (const [blockId, ranges] of resolvedByBlock.entries()) {
    const blockEl = blocks.get(blockId);
    // Sort ascending & deduplicate any overlapping resolved ranges defensively
    ranges.sort((a, b) => a.start - b.start || a.end - b.end);
    const nonOverlapping = [];
    for (const r of ranges) {
      const prev = nonOverlapping[nonOverlapping.length - 1];
      if (prev && r.start < prev.end) continue;
      nonOverlapping.push(r);
    }
    // Apply right-to-left so earlier text offsets remain invariant
    for (let i = nonOverlapping.length - 1; i >= 0; i -= 1) {
      wrapRangeInBlock(blockEl, nonOverlapping[i].start, nonOverlapping[i].end, nonOverlapping[i].id);
      renderedCount += 1;
    }
  }

  return renderedCount;
}

/**
 * 从当前浏览器 Selection 中提取所有落入合法 [data-hl-block] 段落的划线锚点（自动支持跨段拆分）。
 */
export function extractSelectionAnchors(selection, modalEl) {
  if (!selection || selection.rangeCount === 0 || selection.isCollapsed || !modalEl) {
    return [];
  }
  const range = selection.getRangeAt(0);
  if (range.collapsed) return [];

  const anchors = [];
  const doc = modalEl.ownerDocument;
  const blockEls = modalEl.querySelectorAll("[data-hl-block]");

  for (const blockEl of blockEls) {
    let intersects = false;
    try {
      intersects = range.intersectsNode(blockEl);
    } catch {
      intersects = false;
    }
    if (!intersects) continue;

    const blockId = blockEl.getAttribute("data-hl-block");
    const blockText = blockEl.textContent || "";
    if (!blockId || !blockText) continue;

    // Clamp range strictly to this block's boundaries
    const blockRange = doc.createRange();
    blockRange.selectNodeContents(blockEl);

    if (range.compareBoundaryPoints(Range.START_TO_START, blockRange) > 0) {
      blockRange.setStart(range.startContainer, range.startOffset);
    }
    if (range.compareBoundaryPoints(Range.END_TO_END, blockRange) < 0) {
      blockRange.setEnd(range.endContainer, range.endOffset);
    }
    if (blockRange.collapsed) continue;

    const preRange = doc.createRange();
    preRange.selectNodeContents(blockEl);
    preRange.setEnd(blockRange.startContainer, blockRange.startOffset);
    const start = preRange.toString().length;
    const selectedLen = blockRange.toString().length;
    const end = start + selectedLen;

    const anchor = buildHighlightAnchor({ blockId, blockText, start, end });
    if (anchor) anchors.push(anchor);
  }

  return anchors;
}

export function collectModalBlockTextMap(modalEl) {
  const map = new Map();
  if (!modalEl) return map;
  for (const el of modalEl.querySelectorAll("[data-hl-block]")) {
    const bid = el.getAttribute("data-hl-block");
    if (bid) map.set(bid, el.textContent || "");
  }
  return map;
}
