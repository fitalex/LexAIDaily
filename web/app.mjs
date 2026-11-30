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
  safeExternalHttpsUrl,
} from "./render.mjs";

const ALL_CATEGORIES = ["全部", ...OFFICIAL_CATEGORIES];

const state = {
  index: null,
  editionKey: null,
  category: "全部",
  query: "",
  activeItem: null,
  activeEdition: null,
  bannerMessage: null,
};

let railOffset = 0;
let isHovered = false;
let isDragging = false;
let dragStartX = 0;
let dragStartOffset = 0;
let totalDragDist = 0;
let socialToastTimer = null;
const DRIFT_SPEED = 0.42;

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
  vpDesktop: document.getElementById("vpDesktop"),
  vpMobile: document.getElementById("vpMobile"),
  footerDisclaimer: document.getElementById("footerDisclaimer"),
};

function closeArchivePopover() {
  els.archivePopover?.classList.remove("open");
  els.moreDatesBtn?.classList.remove("open");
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

function setViewport(mode) {
  document.body.classList.toggle("mobile-preview", mode === "mobile");
  els.vpDesktop?.classList.toggle("active", mode === "desktop");
  els.vpMobile?.classList.toggle("active", mode === "mobile");
  railOffset = 0;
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
  if (edition.disclaimer && els.footerDisclaimer) {
    els.footerDisclaimer.textContent = edition.disclaimer;
  }
  renderHeroRail(edition);
  renderControls(edition);
  renderGrid(edition);
}

function openModal(editionKey, itemId, { pushUrl = true } = {}) {
  const edition = state.index?.editions?.[editionKey];
  const item = edition?.items?.find((i) => i.id === itemId);
  if (!edition || !item) return;

  state.activeItem = item;
  state.activeEdition = edition;
  if (els.modalPanel && els.modalBackdrop) {
    els.modalPanel.innerHTML = renderModalHtml(item, edition);
    els.modalBackdrop.classList.add("open");
    document.body.style.overflow = "hidden";
  }
  if (pushUrl) {
    const href = buildDetailHref(editionKey, itemId);
    if (`${window.location.pathname}${window.location.hash}` !== href) {
      window.history.pushState({ editionKey, itemId }, "", href);
    }
  }
}

function closeModal({ pushUrl = true } = {}) {
  state.activeItem = null;
  state.activeEdition = null;
  els.modalBackdrop?.classList.remove("open");
  document.body.style.overflow = "";
  if (pushUrl && state.editionKey) {
    const targetPath = `/d/${encodeURIComponent(state.editionKey)}`;
    if (window.location.pathname !== targetPath || window.location.hash) {
      window.history.pushState({ editionKey: state.editionKey }, "", targetPath);
    }
  }
}

function copyActiveCitation(btn) {
  if (!state.activeItem) return;
  const safeUrl =
    safeExternalHttpsUrl(state.activeItem.sourceUrl) ||
    `https://${state.activeItem.sourceDomain || ""}`;
  const cite = `【LexAIDaily ${state.activeItem.date}｜${state.activeItem.category}】${state.activeItem.title}（${state.activeItem.factLevel || "市场观点"}；一手信源：${safeUrl}）`;
  navigator.clipboard?.writeText(cite).catch(() => {});
  if (btn) {
    btn.textContent = "已复制引用格式 ✓";
    setTimeout(() => {
      btn.textContent = "复制法律人引用格式";
    }, 1800);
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
    if (!isHovered && !isDragging) railOffset += DRIFT_SPEED;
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
  if (els.heroViewport) {
    els.heroViewport.addEventListener("mouseenter", () => {
      isHovered = true;
    });
    els.heroViewport.addEventListener("mouseleave", () => {
      isHovered = false;
      isDragging = false;
      els.heroViewport.classList.remove("dragging");
    });
    els.heroViewport.addEventListener("pointerdown", (e) => {
      isDragging = true;
      dragStartX = e.clientX;
      dragStartOffset = railOffset;
      totalDragDist = 0;
      els.heroViewport.classList.add("dragging");
      els.heroViewport.setPointerCapture?.(e.pointerId);
    });
    els.heroViewport.addEventListener("pointermove", (e) => {
      if (!isDragging) return;
      const dx = e.clientX - dragStartX;
      totalDragDist = Math.abs(dx);
      railOffset = dragStartOffset - dx;
    });
    els.heroViewport.addEventListener("pointerup", (e) => {
      if (!isDragging) return;
      isDragging = false;
      els.heroViewport.classList.remove("dragging");
      els.heroViewport.releasePointerCapture?.(e.pointerId);
    });
  }

  document.addEventListener("click", (e) => {
    const socialLink = e.target.closest("[data-social-toast]");
    if (socialLink) {
      e.preventDefault();
      showSocialToast(socialLink.dataset.socialToast || "");
      return;
    }

    const vpBtn = e.target.closest("[data-viewport]");
    if (vpBtn) {
      setViewport(vpBtn.dataset.viewport);
      return;
    }

    if (e.target.closest("#moreDatesBtn")) {
      e.stopPropagation();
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

    const copyBtn = e.target.closest("[data-copy-citation]");
    if (copyBtn) {
      copyActiveCitation(copyBtn);
      return;
    }

    const card = e.target.closest(".m-card");
    if (card) {
      if (card.dataset.rail === "1" && totalDragDist > 6) {
        e.preventDefault();
        return;
      }
      e.preventDefault();
      openModal(card.dataset.editionKey, card.dataset.itemId, { pushUrl: true });
      return;
    }

    if (!e.target.closest(".edition-nav")) {
      closeArchivePopover();
    }
  });

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      closeModal({ pushUrl: true });
      closeArchivePopover();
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
