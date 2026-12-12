import {
  buildDetailHref,
  parseRoute,
  resolveRouteTarget,
} from "./router.mjs";
import {
  OFFICIAL_CATEGORIES,
  filterEditionItems,
  searchAcrossEditions,
} from "./search.mjs";
import {
  escapeHtml,
  renderCardHtml,
  renderDigestSlotHtml,
  renderEmptyStateHtml,
  renderModalHtml,
  resolveItemIllustration,
  safeExternalHttpsUrl,
} from "./render.mjs";
import {
  applyHighlightsToModal,
  articleHighlightKey,
  collectModalBlockTextMap,
  extractSelectionAnchors,
  loadHighlightsFromStorage,
  mergeBlockHighlights,
  removeHighlightById,
  saveHighlightsToStorage,
} from "./highlights.mjs";

const ALL_CATEGORIES = ["全部", ...OFFICIAL_CATEGORIES];

const state = {
  index: null,
  editionKey: null,
  category: "全部",
  query: "",
  activeItem: null,
  activeEdition: null,
  activeEditionKey: null,
  activeHighlights: [],
  activeShareFile: null,
  activeShareUrl: null,
  bannerMessage: null,
};

const hlUi = {
  toolbar: null,
  mode: null, // "add" | "remove"
  pendingAnchors: [],
  activeMarkId: null,
  copyText: "",
  selectionTimer: null,
};

let railOffset = 0;
let isHovered = false;
let isPointerDown = false;
let isDragging = false;
let hasCapturedPointer = false;
let dragStartX = 0;
let dragStartOffset = 0;
let totalDragDist = 0;
let socialToastTimer = null;
let isRailVisible = true;
let modalReturnFocus = null;
const DRIFT_SPEED = 0.42;
const INTRO_SEEN_KEY = "lexaidaily:intro-seen:v1";

const els = {
  heroViewport: document.getElementById("heroViewport"),
  heroTrack: document.getElementById("heroTrack"),
  catList: document.getElementById("catList"),
  recentDates: document.getElementById("recentDates"),
  moreDatesBtn: document.getElementById("moreDatesBtn"),
  archivePopover: document.getElementById("archivePopover"),
  archiveList: document.getElementById("archiveList"),
  searchInput: document.getElementById("searchInput"),
  searchClear: document.getElementById("searchClear"),
  statusBanner: document.getElementById("statusBanner"),
  broadsheetGrid: document.getElementById("broadsheetGrid"),
  modalBackdrop: document.getElementById("modalBackdrop"),
  modalPanel: document.getElementById("modalPanel"),
  socialToast: document.getElementById("socialToast"),
  coopWrap: document.getElementById("cooperationWrap"),
  coopEntryBtn: document.getElementById("coopEntryBtn"),
  coopPopover: document.getElementById("coopPopover"),
  coopPopTitle: document.getElementById("coopPopTitle"),
  coopPopNote: document.getElementById("coopPopNote"),
  coopPopActions: document.getElementById("coopPopActions"),
};

function getSafeLocalStorage() {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function closeArchivePopover() {
  els.archivePopover?.classList.remove("open");
  els.moreDatesBtn?.classList.remove("open");
}

function closeCoopPopover() {
  if (els.coopPopover) els.coopPopover.hidden = true;
  if (els.coopEntryBtn) els.coopEntryBtn.setAttribute("aria-expanded", "false");
}

function isSafeMailtoEmail(email) {
  return typeof email === "string" && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());
}

function applySiteConfig() {
  const rawEl = document.getElementById("lexaiSiteConfig");
  if (!rawEl) return;
  let cfg;
  try {
    cfg = JSON.parse(rawEl.textContent || "{}");
  } catch {
    return;
  }

  const social = cfg?.social || {};
  for (const key of ["wechat", "video", "xiaohongshu", "douyin"]) {
    const el = document.querySelector(`.social-link[data-social-channel="${key}"]`);
    const entry = social[key];
    if (!el || !entry) continue;
    const safeUrl = safeExternalHttpsUrl(entry.url);
    const label = String(entry.label || el.getAttribute("aria-label") || key);
    if (safeUrl) {
      el.setAttribute("href", safeUrl);
      el.setAttribute("target", "_blank");
      el.setAttribute("rel", "noopener noreferrer");
      el.removeAttribute("data-social-toast");
      el.setAttribute("title", entry.handle ? `${label}：${entry.handle}` : label);
    } else if (entry.handle || entry.hint) {
      const msg = entry.handle ? `${label}：${entry.handle}` : String(entry.hint);
      el.setAttribute("data-social-toast", msg);
      el.setAttribute("title", msg);
    }
  }

  const coop = cfg?.cooperation;
  if (coop && els.coopWrap && els.coopEntryBtn) {
    if (coop.enabled === false) {
      els.coopWrap.hidden = true;
      return;
    }
    els.coopWrap.hidden = false;
    if (coop.label) els.coopEntryBtn.textContent = String(coop.label);
    if (coop.title) {
      els.coopEntryBtn.setAttribute("title", String(coop.title));
      if (els.coopPopTitle) els.coopPopTitle.textContent = String(coop.title);
    }
    if (coop.note && els.coopPopNote) {
      els.coopPopNote.textContent = String(coop.note);
    }

    const safeCoopUrl = safeExternalHttpsUrl(coop.url);
    const safeEmail = isSafeMailtoEmail(coop.email) ? coop.email.trim() : "";

    if (els.coopPopActions) {
      els.coopPopActions.replaceChildren();
      if (safeCoopUrl) {
        const link = document.createElement("a");
        link.className = "coop-pop-link";
        link.href = safeCoopUrl;
        link.target = "_blank";
        link.rel = "noopener noreferrer";
        link.textContent = "前往合作预约 ↗";
        els.coopPopActions.appendChild(link);
      }
      if (safeEmail) {
        const mailLink = document.createElement("a");
        mailLink.className = "coop-pop-link";
        mailLink.href = `mailto:${safeEmail}`;
        mailLink.textContent = `邮件联系：${safeEmail}`;
        els.coopPopActions.appendChild(mailLink);
      }
    }

    if (safeCoopUrl && !safeEmail) {
      els.coopEntryBtn.setAttribute("href", safeCoopUrl);
      els.coopEntryBtn.setAttribute("target", "_blank");
      els.coopEntryBtn.setAttribute("rel", "noopener noreferrer");
    } else {
      els.coopEntryBtn.setAttribute("href", "#cooperation");
      els.coopEntryBtn.removeAttribute("target");
      els.coopEntryBtn.removeAttribute("rel");
    }
  }
}

function showSocialToast(msg) {
  if (!els.socialToast) return;
  els.socialToast.textContent = msg;
  els.socialToast.classList.add("show");
  clearTimeout(socialToastTimer);
  socialToastTimer = setTimeout(() => {
    els.socialToast?.classList.remove("show");
  }, 1800);
}

function renderBanner(message) {
  if (!els.statusBanner) return;
  if (!message) {
    els.statusBanner.hidden = true;
    els.statusBanner.textContent = "";
    return;
  }
  els.statusBanner.hidden = false;
  els.statusBanner.textContent = message;
}

function renderHeroRail(edition) {
  if (!els.heroTrack || !edition) return;
  const items = Array.isArray(edition.items) ? edition.items : [];
  const singleSetParts = [];
  if (items[0]) {
    singleSetParts.push(
      `<div class="rail-item">${renderCardHtml(items[0], state.editionKey, { indexNum: 0, isRail: true })}</div>`,
    );
  }
  singleSetParts.push(renderDigestSlotHtml(edition));
  items.slice(1).forEach((item, idx) => {
    singleSetParts.push(
      `<div class="rail-item">${renderCardHtml(item, state.editionKey, { indexNum: idx + 1, isRail: true })}</div>`,
    );
  });
  const setHtml = singleSetParts.join("");
  els.heroTrack.innerHTML = setHtml + setHtml;
  railOffset = 0;
}

function renderControls(edition) {
  const items = Array.isArray(edition?.items) ? edition.items : [];
  if (els.catList) {
    els.catList.innerHTML = ALL_CATEGORIES.map((cat) => {
      const count =
        cat === "全部"
          ? items.length
          : items.filter((i) => i.category === cat).length;
      const active = cat === state.category ? " active" : "";
      return `<button type="button" class="cat-btn${active}" data-select-cat="${escapeHtml(cat)}">${escapeHtml(cat)}<span class="cat-num">${count}</span></button>`;
    }).join("");
  }

  const recentKeys = state.index?.recent_keys || [];
  const weeklyKeys = state.index?.weekly_archive_keys || [];
  const editions = state.index?.editions || {};

  if (els.recentDates) {
    els.recentDates.innerHTML = recentKeys
      .map((key) => {
        const ed = editions[key];
        const active = key === state.editionKey && !state.query ? " active" : "";
        return `<button type="button" class="date-pill${active}" data-select-date="${escapeHtml(key)}">${escapeHtml(ed?.label || key)}</button>`;
      })
      .join("");
  }

  const isWeeklySelected = weeklyKeys.includes(state.editionKey) && !state.query;
  if (els.moreDatesBtn) {
    els.moreDatesBtn.hidden = weeklyKeys.length === 0;
    els.moreDatesBtn.classList.toggle("active", isWeeklySelected);
    els.moreDatesBtn.textContent = isWeeklySelected
      ? `${editions[state.editionKey]?.label || state.editionKey} ▾`
      : "历史归档 ▾";
  }

  if (els.archiveList) {
    els.archiveList.innerHTML = weeklyKeys
      .map((wk) => {
        const weekEd = editions[wk];
        const active = wk === state.editionKey ? " active" : "";
        return `<button type="button" class="archive-item${active}" data-select-date="${escapeHtml(wk)}"><span>${escapeHtml(weekEd?.rangeText || wk)}</span><span class="archive-count-tag">精选 ${weekEd?.items?.length || 0} 条</span></button>`;
      })
      .join("");
  }
}

function renderGrid(edition) {
  if (!els.broadsheetGrid) return;
  if (state.query.trim()) {
    const searchRes = searchAcrossEditions(state.index, {
      query: state.query,
      category: state.category,
    });
    renderBanner(
      `跨期检索 “${state.query.trim()}”${state.category !== "全部" ? `（${state.category}）` : ""}：命中 ${searchRes.total} 条情报`,
    );
    if (searchRes.results.length === 0) {
      els.broadsheetGrid.innerHTML = renderEmptyStateHtml(
        "未找到匹配的跨期情报",
        "可尝试缩短关键词、切换分类或清空检索词。",
      );
      return;
    }
    els.broadsheetGrid.innerHTML = searchRes.results
      .map(
        (hit, idx) =>
          `<div class="grid-cell">${renderCardHtml(hit.item, hit.editionKey, {
            indexNum: idx,
            isRail: false,
            showEditionTag: true,
            editionLabel: hit.editionLabel,
          })}</div>`,
      )
      .join("");
    return;
  }

  renderBanner(state.bannerMessage);
  const filtered = filterEditionItems(edition?.items || [], {
    category: state.category,
  });
  if (filtered.length === 0) {
    els.broadsheetGrid.innerHTML = renderEmptyStateHtml(
      "当前筛选条件下暂无情报",
      "可切换其他分类或历史归档期次查看。",
    );
    return;
  }
  els.broadsheetGrid.innerHTML = filtered
    .map(
      (item, idx) =>
        `<div class="grid-cell">${renderCardHtml(item, state.editionKey, {
          indexNum: idx,
          isRail: false,
        })}</div>`,
    )
    .join("");
}

function renderAll() {
  const edition = state.index?.editions?.[state.editionKey];
  if (!edition) {
    els.broadsheetGrid.innerHTML = renderEmptyStateHtml(
      "暂无可展示期次",
      "请稍后刷新重试。",
    );
    return;
  }
  renderHeroRail(edition);
  renderControls(edition);
  renderGrid(edition);
}

/* ========== 详情页划词高亮交互与浮条管理（V1 本机存储） ========== */

function ensureHighlightToolbar() {
  if (hlUi.toolbar) return hlUi.toolbar;
  const bar = document.createElement("div");
  bar.id = "hlToolbar";
  bar.className = "hl-toolbar";
  bar.setAttribute("role", "toolbar");
  bar.setAttribute("aria-label", "划词操作");
  bar.hidden = true;

  const primaryBtn = document.createElement("button");
  primaryBtn.type = "button";
  primaryBtn.className = "hl-toolbar-btn hl-toolbar-primary";
  primaryBtn.dataset.hlAction = "primary";

  const sep = document.createElement("span");
  sep.className = "hl-toolbar-sep";
  sep.setAttribute("aria-hidden", "true");

  const copyBtn = document.createElement("button");
  copyBtn.type = "button";
  copyBtn.className = "hl-toolbar-btn";
  copyBtn.dataset.hlAction = "copy";
  copyBtn.textContent = "复制";

  bar.append(primaryBtn, sep, copyBtn);
  bar.addEventListener("pointerdown", (e) => {
    // Keep current text selection intact until click handler executes
    e.preventDefault();
  });
  document.body.appendChild(bar);
  hlUi.toolbar = bar;
  return bar;
}

function clearActiveMarkStyle() {
  if (!els.modalPanel) return;
  for (const el of els.modalPanel.querySelectorAll("mark.modal-hl-mark.is-active")) {
    el.classList.remove("is-active");
  }
}

function hideHighlightToolbar() {
  clearTimeout(hlUi.selectionTimer);
  hlUi.mode = null;
  hlUi.pendingAnchors = [];
  hlUi.activeMarkId = null;
  hlUi.copyText = "";
  clearActiveMarkStyle();
  if (hlUi.toolbar) {
    hlUi.toolbar.hidden = true;
    hlUi.toolbar.classList.remove("is-docked");
  }
}

function isTouchDockViewport() {
  return (
    window.innerWidth <= 960 ||
    Boolean(window.matchMedia && window.matchMedia("(pointer: coarse)").matches)
  );
}

function showHighlightToolbar({ mode, rect, copyText, anchors = [], markId = null }) {
  const bar = ensureHighlightToolbar();
  hlUi.mode = mode;
  hlUi.pendingAnchors = anchors;
  hlUi.activeMarkId = markId;
  hlUi.copyText = copyText || "";

  const primaryBtn = bar.querySelector('[data-hl-action="primary"]');
  if (primaryBtn) {
    primaryBtn.textContent = mode === "remove" ? "取消划线" : "划线";
  }

  bar.hidden = false;

  // Mobile / coarse pointer: dock cleanly at bottom safe area to avoid native iOS/WeChat selection menu
  if (isTouchDockViewport()) {
    bar.classList.add("is-docked");
    bar.style.left = "";
    bar.style.top = "";
    return;
  }

  bar.classList.remove("is-docked");
  const barRect = bar.getBoundingClientRect();
  const margin = 10;
  const targetCenterX = rect.left + rect.width / 2;
  const clampedLeft = Math.max(
    margin,
    Math.min(window.innerWidth - barRect.width - margin, targetCenterX - barRect.width / 2),
  );
  let top = rect.top - barRect.height - 10;
  if (top < margin) {
    top = rect.bottom + 10;
  }
  bar.style.left = `${Math.round(clampedLeft)}px`;
  bar.style.top = `${Math.round(top)}px`;
}

function updateHighlightCounter(renderedCount) {
  const countEl = document.getElementById("modalHighlightCount");
  if (!countEl) return;
  if (renderedCount > 0) {
    countEl.textContent = ` · 已划线 ${renderedCount} 处`;
    countEl.hidden = false;
  } else {
    countEl.textContent = "";
    countEl.hidden = true;
  }
}

function syncModalHighlights() {
  if (!els.modalPanel || !state.activeItem) return;
  const renderedCount = applyHighlightsToModal(els.modalPanel, state.activeHighlights);
  updateHighlightCounter(renderedCount);
}

function persistActiveHighlights() {
  if (!state.activeItem || !state.activeEditionKey) return;
  const key = articleHighlightKey(state.activeEditionKey, state.activeItem.id);
  saveHighlightsToStorage(getSafeLocalStorage(), key, state.activeHighlights);
}

function evaluateModalSelection() {
  if (!state.activeItem || !els.modalPanel || !els.modalBackdrop?.classList.contains("open")) {
    hideHighlightToolbar();
    return;
  }
  const sel = window.getSelection?.();
  if (!sel || sel.rangeCount === 0 || sel.isCollapsed) {
    if (hlUi.mode === "add") hideHighlightToolbar();
    return;
  }
  const anchors = extractSelectionAnchors(sel, els.modalPanel);
  if (anchors.length === 0) {
    if (hlUi.mode === "add") hideHighlightToolbar();
    return;
  }
  const rect = sel.getRangeAt(0).getBoundingClientRect();
  if (!rect || (rect.width === 0 && rect.height === 0)) return;
  const copyText = anchors.map((a) => a.quote).join("\n");
  clearActiveMarkStyle();
  showHighlightToolbar({
    mode: "add",
    rect,
    copyText,
    anchors,
  });
}

function handleHighlightToolbarAction(action) {
  if (action === "copy") {
    const text = hlUi.copyText;
    if (text && navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(text).catch(() => {});
    }
    window.getSelection?.()?.removeAllRanges();
    hideHighlightToolbar();
    return;
  }

  if (action === "primary") {
    if (hlUi.mode === "add" && hlUi.pendingAnchors.length > 0 && els.modalPanel) {
      const blockTextMap = collectModalBlockTextMap(els.modalPanel);
      state.activeHighlights = mergeBlockHighlights(
        state.activeHighlights,
        hlUi.pendingAnchors,
        { blockTextMap },
      );
      persistActiveHighlights();
      window.getSelection?.()?.removeAllRanges();
      hideHighlightToolbar();
      syncModalHighlights();
      return;
    }

    if (hlUi.mode === "remove" && hlUi.activeMarkId) {
      state.activeHighlights = removeHighlightById(state.activeHighlights, hlUi.activeMarkId);
      persistActiveHighlights();
      hideHighlightToolbar();
      syncModalHighlights();
    }
  }
}

function revokeActiveShareUrl() {
  if (state.activeShareUrl) {
    URL.revokeObjectURL(state.activeShareUrl);
    state.activeShareUrl = null;
  }
  state.activeShareFile = null;
}

function openModal(editionKey, itemId, { pushUrl = true } = {}) {
  const edition = state.index?.editions?.[editionKey];
  const item = edition?.items?.find((i) => i.id === itemId);
  if (!edition || !item) return;

  revokeActiveShareUrl();
  hideHighlightToolbar();
  state.activeItem = item;
  state.activeEdition = edition;
  state.activeEditionKey = editionKey;
  state.activeHighlights = loadHighlightsFromStorage(
    getSafeLocalStorage(),
    articleHighlightKey(editionKey, item.id),
  );

  if (els.modalPanel && els.modalBackdrop) {
    const wasOpen = els.modalBackdrop.classList.contains("open");
    if (!wasOpen) modalReturnFocus = document.activeElement;
    els.modalPanel.innerHTML = renderModalHtml(item, edition);
    els.modalPanel.scrollTop = 0;
    els.modalBackdrop.classList.add("open");
    document.body.style.overflow = "hidden";
    syncModalHighlights();
    els.modalPanel
      .querySelector("[data-modal-close]")
      ?.focus({ preventScroll: true });
  }
  if (pushUrl) {
    const href = buildDetailHref(editionKey, itemId);
    if (`${window.location.pathname}${window.location.hash}` !== href) {
      window.history.pushState({ editionKey, itemId }, "", href);
    }
  }
}

function closeModal({ pushUrl = true } = {}) {
  revokeActiveShareUrl();
  hideHighlightToolbar();
  state.activeItem = null;
  state.activeEdition = null;
  state.activeEditionKey = null;
  state.activeHighlights = [];
  const wasOpen = els.modalBackdrop?.classList.contains("open");
  els.modalBackdrop?.classList.remove("open");
  document.body.style.overflow = "";
  if (wasOpen && modalReturnFocus && document.contains(modalReturnFocus)) {
    modalReturnFocus.focus?.({ preventScroll: true });
  }
  modalReturnFocus = null;
  if (pushUrl && state.editionKey) {
    const targetPath = `/d/${encodeURIComponent(state.editionKey)}`;
    if (window.location.pathname !== targetPath || window.location.hash) {
      window.history.pushState({ editionKey: state.editionKey }, "", targetPath);
    }
  }
}

function wrapCanvasText(ctx, text, maxWidth, maxLines = 8) {
  const raw = String(text || "").replace(/\s+/g, " ").trim();
  if (!raw) return [];
  const lines = [];
  let current = "";
  for (const ch of Array.from(raw)) {
    const candidate = current + ch;
    if (ctx.measureText(candidate).width > maxWidth && current) {
      lines.push(current.trim());
      current = ch === " " ? "" : ch;
      if (lines.length >= maxLines) {
        const last = lines[lines.length - 1];
        lines[lines.length - 1] = `${last.slice(0, Math.max(0, last.length - 1))}…`;
        return lines;
      }
    } else {
      current = candidate;
    }
  }
  if (current.trim()) lines.push(current.trim());
  return lines;
}

function loadImage(src) {
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

/**
 * 小红书 3:4 运营级复古欧陆报纸剪报分享卡片（1080 × 1440px，零外部依赖）：
 *   - 100% 延续 V16 复古欧陆报纸剪报质感（暖新闻纸 + 纸粒 + 墨黑双细框 + 墨黑反白报头）；
 *   - 放大标题（58px/52px）与摘要（38px/35px/32px）字号，无二维码，极简单行底栏；
 *   - 标题+朱红短线+摘要区块在主图与底栏之间做视觉黄金比例垂直居中，避免头重脚轻或底部空洞。
 */
async function renderShareCardBlob(item, edition, editionKey) {
  if (document.fonts?.ready) {
    await Promise.race([
      document.fonts.ready,
      new Promise((r) => setTimeout(r, 400)),
    ]);
  }

  const W = 1080;
  const H = 1440;
  const PAD = 76;
  const CONTENT_W = W - PAD * 2;
  const art = resolveItemIllustration(item);
  let coverImg = null;
  if (!art.isTextOnly && art.src) {
    coverImg = await loadImage(art.src);
    if (!coverImg && art.fallbackSrc && art.fallbackSrc !== art.src) {
      coverImg = await loadImage(art.fallbackSrc);
    }
  }

  const canvas = document.createElement("canvas");
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext("2d");

  // 1. 欧陆暖新闻纸底色 + 哑光纸粒 + 墨黑双细框
  ctx.fillStyle = "#D5C5AE";
  ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = "rgba(29, 29, 27, 0.025)";
  for (let i = 0; i < 1800; i += 1) {
    ctx.fillRect((i * 7919) % W, (i * 6271) % H, 2, 2);
  }
  ctx.strokeStyle = "#1D1D1B";
  ctx.lineWidth = 2.5;
  ctx.strokeRect(28, 28, W - 56, H - 56);
  ctx.lineWidth = 1;
  ctx.strokeRect(36, 36, W - 72, H - 72);

  let y = PAD;

  // 2. 顶部墨黑反白报头带
  const mastheadH = 106;
  ctx.fillStyle = "#1D1D1B";
  ctx.fillRect(PAD, y, CONTENT_W, mastheadH);
  ctx.fillStyle = "#D5C5AE";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.font = '900 62px "Bodoni Moda", Georgia, "Times New Roman", serif';
  ctx.fillText("LEXAI DAILY", W / 2, y + 44);
  ctx.font = '500 18px "Noto Serif SC", "Songti SC", serif';
  ctx.fillText("法 律 人 的  AI  情 报 雷 达", W / 2, y + 86);
  y += mastheadH + 16;

  // 3. 期号分类电头 + 报刊厚薄双线
  const volPrefix =
    edition?.vol && String(edition.vol).startsWith("VOL.")
      ? String(edition.vol).split(" ")[0]
      : edition?.vol || "LEXAI";
  const seq = item.seq || "01";
  ctx.textAlign = "left";
  ctx.textBaseline = "alphabetic";
  ctx.fillStyle = "#1D1D1B";
  ctx.font = '600 22px "JetBrains Mono", "Noto Sans SC", monospace';
  const folioLeft = `${volPrefix} · NO.${seq} · ${item.category}`;
  ctx.fillText(folioLeft, PAD, y + 24);

  if (item.badge) {
    const leftW = ctx.measureText(folioLeft).width;
    const bx = PAD + leftW + 14;
    ctx.font = '600 18px "Noto Sans SC", sans-serif';
    const bw = ctx.measureText(item.badge).width + 22;
    ctx.fillStyle = "#C03F13";
    ctx.fillRect(bx, y + 1, bw, 30);
    ctx.fillStyle = "#F4ECE0";
    ctx.fillText(item.badge, bx + 11, y + 22);
  }

  ctx.textAlign = "right";
  ctx.fillStyle = "#524D46";
  ctx.font = '500 22px "JetBrains Mono", monospace';
  ctx.fillText(String(item.date || editionKey || ""), W - PAD, y + 24);

  ctx.strokeStyle = "#1D1D1B";
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(PAD, y + 40);
  ctx.lineTo(W - PAD, y + 40);
  ctx.stroke();
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(PAD, y + 45);
  ctx.lineTo(W - PAD, y + 45);
  ctx.stroke();
  y += 64;

  // 4. 全宽 16:7 复古版画插画（零角标遮挡）
  if (coverImg) {
    const artH = 388;
    ctx.save();
    ctx.beginPath();
    ctx.rect(PAD, y, CONTENT_W, artH);
    ctx.clip();
    const imgRatio = coverImg.width / coverImg.height;
    const boxRatio = CONTENT_W / artH;
    let drawW = CONTENT_W;
    let drawH = artH;
    let drawX = PAD;
    let drawY = y;
    if (imgRatio > boxRatio) {
      drawW = artH * imgRatio;
      drawX = PAD - (drawW - CONTENT_W) / 2;
    } else {
      drawH = CONTENT_W / imgRatio;
      drawY = y - (drawH - artH) / 2;
    }
    ctx.drawImage(coverImg, drawX, drawY, drawW, drawH);
    ctx.restore();

    ctx.strokeStyle = "#1D1D1B";
    ctx.lineWidth = 1.5;
    ctx.strokeRect(PAD, y, CONTENT_W, artH);
    y += artH;
  }

  // 5. 预测量大标题 + 朱红发丝线 + 摘要总高度，并在主图与底栏之间做黄金比例垂直协调排版
  const footerTop = H - PAD - 78;
  const zoneTop = y + 36;
  const zoneBottom = footerTop - 32;
  const zoneH = zoneBottom - zoneTop;

  const rawTitle = String(item.title || "").trim();
  const titleSize = rawTitle.length > 24 ? 52 : 58;
  const titleLineH = titleSize === 58 ? 76 : 68;
  ctx.font = `700 ${titleSize}px "Noto Serif SC", "Songti SC", Georgia, serif`;
  const titleLines = wrapCanvasText(ctx, rawTitle, CONTENT_W, 3);
  const titleBlockH = titleLines.length * titleLineH;
  const dividerBlockH = 54;

  // 摘要优先 38px 大字号，按可用空间阶梯自适应（38 -> 35 -> 32）确保 100% 完整不截断
  const availForSummary = zoneH - titleBlockH - dividerBlockH;
  const summaryCandidates = [
    { size: 38, lineH: 64 },
    { size: 35, lineH: 58 },
    { size: 32, lineH: 52 },
  ];
  let chosenSum = summaryCandidates[summaryCandidates.length - 1];
  let summaryLines = [];
  for (const cand of summaryCandidates) {
    ctx.font = `500 ${cand.size}px "Noto Serif SC", "Songti SC", Georgia, serif`;
    const testLines = wrapCanvasText(ctx, item.summary, CONTENT_W, 10);
    if (testLines.length * cand.lineH <= availForSummary) {
      chosenSum = cand;
      summaryLines = testLines;
      break;
    }
    summaryLines = testLines;
  }
  const maxFitLines = Math.max(3, Math.floor(availForSummary / chosenSum.lineH));
  if (summaryLines.length > maxFitLines) {
    ctx.font = `500 ${chosenSum.size}px "Noto Serif SC", "Songti SC", Georgia, serif`;
    summaryLines = wrapCanvasText(ctx, item.summary, CONTENT_W, maxFitLines);
  }

  const totalTextH = titleBlockH + dividerBlockH + summaryLines.length * chosenSum.lineH;
  const extraSpace = Math.max(0, zoneH - totalTextH);
  let ty = zoneTop + Math.round(extraSpace * 0.36);

  // 绘制大标题
  ctx.textAlign = "left";
  ctx.fillStyle = "#1D1D1B";
  ctx.font = `700 ${titleSize}px "Noto Serif SC", "Songti SC", Georgia, serif`;
  for (const line of titleLines) {
    ctx.fillText(line, PAD, ty + titleSize * 0.88);
    ty += titleLineH;
  }

  // 朱红短发丝线锚点
  ty += 20;
  ctx.fillStyle = "#C03F13";
  ctx.fillRect(PAD, ty, 76, 4);
  ty += 34;

  // 绘制大号纯净摘要正文
  ctx.fillStyle = "#2A2825";
  ctx.font = `500 ${chosenSum.size}px "Noto Serif SC", "Songti SC", Georgia, serif`;
  for (const line of summaryLines) {
    ctx.fillText(line, PAD, ty + chosenSum.size * 0.9);
    ty += chosenSum.lineH;
  }

  // 6. 极简单行底栏（无二维码：左信源 + 右 LEXAI DAILY© 2026）
  ctx.strokeStyle = "#1D1D1B";
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(PAD, footerTop);
  ctx.lineTo(W - PAD, footerTop);
  ctx.stroke();

  const footerBaseline = footerTop + 52;
  ctx.textAlign = "left";
  ctx.fillStyle = "#524D46";
  ctx.font = '500 23px "Noto Sans SC", sans-serif';
  const sourceLines = wrapCanvasText(ctx, `信源：${item.sourceName || ""}`, CONTENT_W - 340, 1);
  if (sourceLines[0]) ctx.fillText(sourceLines[0], PAD, footerBaseline);

  ctx.textAlign = "right";
  ctx.fillStyle = "#1D1D1B";
  ctx.font = '800 28px "Bodoni Moda", Georgia, "Times New Roman", serif';
  ctx.fillText("LEXAI DAILY© 2026", W - PAD, footerBaseline);

  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (!blob) reject(new Error("生成 PNG 失败"));
        else resolve(blob);
      },
      "image/png",
      0.95,
    );
  });
}

async function handleGenerateShareCard(btn) {
  if (!state.activeItem || !state.activeEdition) return;
  const preview = document.getElementById("shareCardPreview");
  const imgEl = document.getElementById("shareCardImg");
  const downloadEl = document.getElementById("shareCardDownload");
  const statusEl = document.getElementById("shareCardStatus");
  const systemBtn = document.getElementById("shareCardSystemBtn");

  if (btn) btn.disabled = true;
  if (statusEl) statusEl.textContent = "正在生成复古报纸分享卡片…";
  if (preview) preview.hidden = false;

  try {
    const seq = state.activeItem.seq || "01";
    const filename = `lexaidaily-${state.activeItem.date || state.editionKey}-no${seq}.png`;
    const blob = await renderShareCardBlob(
      state.activeItem,
      state.activeEdition,
      state.editionKey,
    );
    revokeActiveShareUrl();
    const url = URL.createObjectURL(blob);
    state.activeShareUrl = url;
    state.activeShareFile = new File([blob], filename, { type: "image/png" });

    if (imgEl) imgEl.src = url;
    if (downloadEl) {
      downloadEl.href = url;
      downloadEl.setAttribute("download", filename);
    }
    if (statusEl) {
      statusEl.textContent = "分享卡片已生成（手机端可长按保存，桌面端可点击下方下载）";
    }
    if (systemBtn) {
      const canNativeShare = Boolean(
        navigator.share &&
          navigator.canShare &&
          navigator.canShare({ files: [state.activeShareFile] }),
      );
      systemBtn.hidden = !canNativeShare;
    }
    if (preview) {
      preview.hidden = false;
      preview.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }
  } catch (err) {
    if (statusEl) {
      statusEl.textContent = `生成分享卡片失败：${err?.message || err}`;
    }
    if (preview) preview.hidden = false;
  } finally {
    if (btn) btn.disabled = false;
  }
}

async function handleSystemShare() {
  if (!state.activeShareFile || !navigator.share) return;
  try {
    await navigator.share({
      title: `LexAIDaily｜${state.activeItem?.title || "法律 AI 情报"}`,
      files: [state.activeShareFile],
    });
  } catch {
    // User cancelled share sheet; ignore silently
  }
}

function applyCurrentRoute({ pushUrl = false } = {}) {
  const route = parseRoute(window.location.pathname, window.location.hash);
  const resolved = resolveRouteTarget(state.index, route);
  state.editionKey = resolved.editionKey;
  state.bannerMessage = resolved.notFoundReason || null;
  renderAll();
  if (resolved.item) {
    openModal(resolved.editionKey, resolved.item.id, { pushUrl });
  } else {
    closeModal({ pushUrl: false });
  }
}

function tickRail() {
  const track = els.heroTrack;
  if (
    track &&
    track.scrollWidth > 0 &&
    !document.body.classList.contains("intro-playing")
  ) {
    const half = track.scrollWidth / 2;
    if (!isHovered && !isDragging && isRailVisible) railOffset += DRIFT_SPEED;
    if (railOffset >= half) railOffset -= half;
    if (railOffset < 0) railOffset += half;
    track.style.transform = `translate3d(${-railOffset}px, 0, 0)`;
  }
  requestAnimationFrame(tickRail);
}

function runSmoothNewspaperIntro(skipForDeepLink) {
  const cleanup = () => {
    document.body.classList.remove("intro-playing", "intro-ready");
  };
  if (
    skipForDeepLink ||
    (window.matchMedia &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches) ||
    !Element.prototype.animate
  ) {
    cleanup();
    return;
  }

  // 开屏仪式每个浏览会话仅播放一次，回访/刷新直接进入阅读
  let storage = null;
  try {
    storage = window.sessionStorage;
  } catch {
    storage = null;
  }
  try {
    if (storage?.getItem(INTRO_SEEN_KEY) === "1") {
      cleanup();
      return;
    }
    storage?.setItem(INTRO_SEEN_KEY, "1");
  } catch {
    // sessionStorage 不可用（隐私模式/配额）时照常播放
  }

  const stage = document.getElementById("stageWrapper");
  if (!stage) {
    cleanup();
    return;
  }
  const isNarrow = window.innerWidth <= 960;
  const baseScale = isNarrow ? 0.54 : 0.4;
  const breathScale = isNarrow ? 0.56 : 0.415;
  const startY = isNarrow ? "88vh" : "94vh";
  const midY = isNarrow ? "-2vh" : "-3vh";
  const peakY = isNarrow ? "-3vh" : "-4.2vh";

  const waitFonts =
    document.fonts && document.fonts.ready
      ? Promise.race([
          document.fonts.ready,
          new Promise((r) => setTimeout(r, 180)),
        ])
      : Promise.resolve();

  waitFonts.then(() => {
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        document.body.classList.remove("intro-ready");
        const anim = stage.animate(
          [
            {
              offset: 0,
              transform: `translate3d(0, ${startY}, 0) scale(${baseScale}) rotate(0deg)`,
              easing: "cubic-bezier(0.16, 1, 0.3, 1)",
            },
            {
              offset: 0.38,
              transform: `translate3d(0, ${midY}, 0) scale(${baseScale}) rotate(0deg)`,
              easing: "cubic-bezier(0.45, 0, 0.55, 1)",
            },
            {
              offset: 0.52,
              transform: `translate3d(0, ${peakY}, 0) scale(${breathScale}) rotate(0deg)`,
              easing: "cubic-bezier(0.77, 0, 0.175, 1)",
            },
            {
              offset: 1,
              transform: "translate3d(0, 0, 0) scale(1) rotate(-360deg)",
            },
          ],
          { duration: 4000, fill: "forwards" },
        );
        anim.finished
          .then(() => {
            anim.cancel();
            cleanup();
          })
          .catch(cleanup);
      });
    });
  });
}

function bindEvents() {
  if (els.heroViewport && typeof IntersectionObserver === "function") {
    // 首屏横轨滚出视口后暂停漂移，减少无效合成与耗电
    new IntersectionObserver((entries) => {
      for (const entry of entries) isRailVisible = entry.isIntersecting;
    }).observe(els.heroViewport);
  }
  if (els.heroViewport) {
    const finishPointer = (e) => {
      if (!isPointerDown) return;
      isPointerDown = false;
      isDragging = false;
      els.heroViewport.classList.remove("dragging");
      if (hasCapturedPointer) {
        els.heroViewport.releasePointerCapture?.(e.pointerId);
        hasCapturedPointer = false;
      }
    };

    els.heroViewport.addEventListener("mouseenter", () => {
      isHovered = true;
    });
    els.heroViewport.addEventListener("mouseleave", () => {
      isHovered = false;
      if (!hasCapturedPointer) {
        isPointerDown = false;
        isDragging = false;
        els.heroViewport.classList.remove("dragging");
      }
    });
    els.heroViewport.addEventListener("pointerdown", (e) => {
      if (e.button !== 0 && e.pointerType === "mouse") return;
      isPointerDown = true;
      isDragging = false;
      hasCapturedPointer = false;
      dragStartX = e.clientX;
      dragStartOffset = railOffset;
      totalDragDist = 0;
    });
    els.heroViewport.addEventListener("pointermove", (e) => {
      if (!isPointerDown) return;
      const dx = e.clientX - dragStartX;
      totalDragDist = Math.max(totalDragDist, Math.abs(dx));
      if (!isDragging && totalDragDist > 6) {
        isDragging = true;
        els.heroViewport.classList.add("dragging");
        els.heroViewport.setPointerCapture?.(e.pointerId);
        hasCapturedPointer = true;
      }
      if (isDragging) {
        railOffset = dragStartOffset - dx;
      }
    });
    els.heroViewport.addEventListener("pointerup", finishPointer);
    els.heroViewport.addEventListener("pointercancel", finishPointer);
  }

  // Highlight selection listeners (desktop mouseup/keyup + mobile debounced selectionchange)
  if (els.modalPanel) {
    els.modalPanel.addEventListener("mouseup", () => {
      clearTimeout(hlUi.selectionTimer);
      hlUi.selectionTimer = setTimeout(evaluateModalSelection, 40);
    });
    els.modalPanel.addEventListener("keyup", () => {
      clearTimeout(hlUi.selectionTimer);
      hlUi.selectionTimer = setTimeout(evaluateModalSelection, 40);
    });
    els.modalPanel.addEventListener("scroll", () => {
      if (!isTouchDockViewport()) hideHighlightToolbar();
    });
  }

  document.addEventListener("selectionchange", () => {
    if (!state.activeItem || !els.modalBackdrop?.classList.contains("open")) return;
    clearTimeout(hlUi.selectionTimer);
    hlUi.selectionTimer = setTimeout(evaluateModalSelection, 180);
  });

  document.addEventListener("click", (e) => {
    const hlBtn = e.target.closest("[data-hl-action]");
    if (hlBtn) {
      e.stopPropagation();
      handleHighlightToolbarAction(hlBtn.dataset.hlAction);
      return;
    }

    const markEl = e.target.closest("mark.modal-hl-mark");
    if (markEl && els.modalPanel?.contains(markEl)) {
      const sel = window.getSelection?.();
      if (!sel || sel.isCollapsed) {
        const hlId = markEl.dataset.hlId;
        if (hlId) {
          clearActiveMarkStyle();
          for (const piece of els.modalPanel.querySelectorAll("mark.modal-hl-mark")) {
            if (piece.dataset.hlId === hlId) piece.classList.add("is-active");
          }
          const matched = state.activeHighlights.find((h) => h.id === hlId);
          showHighlightToolbar({
            mode: "remove",
            rect: markEl.getBoundingClientRect(),
            copyText: matched?.quote || markEl.textContent || "",
            markId: hlId,
          });
          return;
        }
      }
    } else if (hlUi.mode === "remove" && !e.target.closest("#hlToolbar")) {
      hideHighlightToolbar();
    }

    const socialLink = e.target.closest("[data-social-toast]");
    if (socialLink) {
      e.preventDefault();
      showSocialToast(socialLink.dataset.socialToast || "");
      return;
    }

    const coopBtn = e.target.closest("[data-cooperation-entry]");
    if (coopBtn) {
      const href = coopBtn.getAttribute("href") || "";
      if (href.startsWith("#")) {
        e.preventDefault();
        e.stopPropagation();
        closeArchivePopover();
        if (els.coopPopover) {
          const nextOpen = els.coopPopover.hidden;
          els.coopPopover.hidden = !nextOpen;
          coopBtn.setAttribute("aria-expanded", nextOpen ? "true" : "false");
        }
      }
      return;
    }

    if (e.target.closest("[data-close-coop]")) {
      closeCoopPopover();
      return;
    }

    if (e.target.closest("#moreDatesBtn")) {
      e.stopPropagation();
      closeCoopPopover();
      const next = !els.archivePopover?.classList.contains("open");
      els.archivePopover?.classList.toggle("open", next);
      els.moreDatesBtn?.classList.toggle("open", next);
      return;
    }

    const catBtn = e.target.closest("[data-select-cat]");
    if (catBtn) {
      state.category = catBtn.dataset.selectCat || "全部";
      renderAll();
      return;
    }

    const dateBtn = e.target.closest("[data-select-date]");
    if (dateBtn) {
      const nextKey = dateBtn.dataset.selectDate;
      if (nextKey && state.index?.editions?.[nextKey]) {
        state.editionKey = nextKey;
        state.category = "全部";
        state.query = "";
        state.bannerMessage = null;
        if (els.searchInput) els.searchInput.value = "";
        if (els.searchClear) els.searchClear.hidden = true;
        closeArchivePopover();
        window.history.pushState({ editionKey: nextKey }, "", `/d/${encodeURIComponent(nextKey)}`);
        renderAll();
      }
      return;
    }

    if (e.target.closest("[data-modal-close]") || e.target === els.modalBackdrop) {
      closeModal({ pushUrl: true });
      return;
    }

    const shareBtn = e.target.closest("[data-generate-share-card]");
    if (shareBtn) {
      handleGenerateShareCard(shareBtn);
      return;
    }

    if (e.target.closest("[data-system-share]")) {
      handleSystemShare();
      return;
    }

    if (e.target.closest("[data-close-share-preview]")) {
      const preview = document.getElementById("shareCardPreview");
      if (preview) preview.hidden = true;
      return;
    }

    const card = e.target.closest(".m-card");
    if (card) {
      if (card.dataset.rail === "1" && totalDragDist > 6) {
        e.preventDefault();
        totalDragDist = 0;
        return;
      }
      e.preventDefault();
      totalDragDist = 0;
      openModal(card.dataset.editionKey, card.dataset.itemId, { pushUrl: true });
      return;
    }

    if (!e.target.closest(".edition-nav")) {
      closeArchivePopover();
    }
    if (!e.target.closest(".cooperation-wrap")) {
      closeCoopPopover();
    }
  });

  // Capture-phase fallback for any illustration load error -> category baseline -> pure typographic card
  document.addEventListener(
    "error",
    (e) => {
      const img = e.target;
      if (!img || img.tagName !== "IMG" || !img.classList?.contains("m-card-art-img")) {
        return;
      }
      const fallbackSrc = img.dataset.fallbackSrc;
      if (
        fallbackSrc &&
        !img.dataset.fallbackTried &&
        img.getAttribute("src") !== fallbackSrc
      ) {
        img.dataset.fallbackTried = "1";
        img.src = fallbackSrc;
        return;
      }
      const card = img.closest(".m-card");
      const cardFrame = img.closest(".m-card-art-frame");
      if (cardFrame) cardFrame.classList.add("is-text-only");
      if (card) card.classList.add("m-card--text-only");
      const modalWrap = img.closest(".modal-art-wrap");
      if (modalWrap) modalWrap.classList.add("is-text-only");
    },
    true,
  );

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      closeModal({ pushUrl: true });
      closeArchivePopover();
      closeCoopPopover();
    } else if (e.key === "Enter" && e.target.classList?.contains("m-card")) {
      openModal(e.target.dataset.editionKey, e.target.dataset.itemId, { pushUrl: true });
    }
  });

  if (els.searchInput) {
    els.searchInput.addEventListener("input", () => {
      state.query = els.searchInput.value;
      if (els.searchClear) els.searchClear.hidden = !state.query.trim();
      const edition = state.index?.editions?.[state.editionKey];
      renderControls(edition);
      renderGrid(edition);
    });
  }

  if (els.searchClear) {
    els.searchClear.addEventListener("click", () => {
      state.query = "";
      if (els.searchInput) els.searchInput.value = "";
      els.searchClear.hidden = true;
      const edition = state.index?.editions?.[state.editionKey];
      renderControls(edition);
      renderGrid(edition);
    });
  }

  window.addEventListener("popstate", () => applyCurrentRoute({ pushUrl: false }));
  window.addEventListener("hashchange", () => applyCurrentRoute({ pushUrl: false }));
}

async function bootstrap() {
  applySiteConfig();
  bindEvents();
  const initialRoute = parseRoute(window.location.pathname, window.location.hash);
  const isDeepLink = Boolean(initialRoute.itemId);

  try {
    const res = await fetch("/data/editions-index.json", { cache: "no-cache" });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    state.index = await res.json();
    applyCurrentRoute({ pushUrl: false });
    requestAnimationFrame(tickRail);
    runSmoothNewspaperIntro(isDeepLink);
  } catch (err) {
    document.body.classList.remove("intro-playing", "intro-ready");
    els.broadsheetGrid.innerHTML = renderEmptyStateHtml(
      "加载日报数据失败",
      `无法读取 /data/editions-index.json（${err?.message || err}），请稍后刷新重试。`,
    );
  }
}

bootstrap();
