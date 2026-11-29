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
  renderEmptyStateHtml,
  renderModalHtml,
} from "./render.mjs";

const state = {
  index: null,
  editionKey: null,
  category: "全部",
  query: "",
  activeItem: null,
  bannerMessage: null,
};

const els = {
  volLine: document.getElementById("vol-line"),
  dateLine: document.getElementById("date-line"),
  editionControls: document.getElementById("edition-controls"),
  digestBox: document.getElementById("edition-digest"),
  categoryBar: document.getElementById("category-bar"),
  searchInput: document.getElementById("search-input"),
  searchClear: document.getElementById("search-clear"),
  statusBanner: document.getElementById("status-banner"),
  newsGrid: document.getElementById("news-grid"),
  modalBackdrop: document.getElementById("modal-backdrop"),
  modalPanel: document.getElementById("modal-panel"),
  footerDisclaimer: document.getElementById("footer-disclaimer"),
};

function renderHeaderControls() {
  const recentKeys = state.index?.recent_keys || [];
  const weeklyKeys = state.index?.weekly_archive_keys || [];
  const editions = state.index?.editions || {};

  const recentBtns = recentKeys
    .map((key) => {
      const ed = editions[key];
      const active = state.editionKey === key && !state.query ? " active" : "";
      return `<button type="button" class="edition-btn${active}" data-switch-edition="${escapeHtml(key)}">${escapeHtml(ed?.label || key)}</button>`;
    })
    .join("");

  const weeklyMenu =
    weeklyKeys.length > 0
      ? `<div class="archive-wrap">
          <button type="button" class="archive-trigger${weeklyKeys.includes(state.editionKey) && !state.query ? " active" : ""}" id="archive-trigger" aria-expanded="false">历史周度精选 ▾</button>
          <div class="archive-popover" id="archive-popover" hidden>
            ${weeklyKeys
              .map((wk) => {
                const ed = editions[wk];
                const active = state.editionKey === wk ? " active" : "";
                return `<button type="button" class="archive-item-btn${active}" data-switch-edition="${escapeHtml(wk)}">
                  <span>${escapeHtml(ed?.label || wk)}</span>
                  <span class="archive-range">${escapeHtml(ed?.rangeText || wk)}</span>
                </button>`;
              })
              .join("")}
          </div>
        </div>`
      : "";

  els.editionControls.innerHTML = `${recentBtns}${weeklyMenu}`;

  const trigger = document.getElementById("archive-trigger");
  const popover = document.getElementById("archive-popover");
  if (trigger && popover) {
    trigger.addEventListener("click", (e) => {
      e.stopPropagation();
      const willOpen = popover.hidden;
      popover.hidden = !willOpen;
      trigger.setAttribute("aria-expanded", String(willOpen));
    });
  }
}

function renderCategoryBar() {
  const cats = ["全部", ...OFFICIAL_CATEGORIES];
  els.categoryBar.innerHTML = cats
    .map(
      (cat) =>
        `<button type="button" class="cat-btn${state.category === cat ? " active" : ""}" data-category="${escapeHtml(cat)}">${escapeHtml(cat)}</button>`,
    )
    .join("");
}

function renderBanner() {
  if (!state.bannerMessage) {
    els.statusBanner.hidden = true;
    els.statusBanner.innerHTML = "";
    return;
  }
  els.statusBanner.hidden = false;
  els.statusBanner.innerHTML = `
    <span>${escapeHtml(state.bannerMessage)}</span>
    <button type="button" class="status-banner-btn" id="dismiss-banner">知道了</button>
  `;
  const btn = document.getElementById("dismiss-banner");
  if (btn) {
    btn.addEventListener("click", () => {
      state.bannerMessage = null;
      renderBanner();
    });
  }
}

function renderGrid() {
  const currentEdition = state.index?.editions?.[state.editionKey] || null;

  if (currentEdition) {
    els.volLine.textContent = currentEdition.vol || "LEXAIDAILY";
    els.dateLine.textContent =
      currentEdition.dateLine || currentEdition.rangeText || currentEdition.date;
    els.digestBox.textContent = currentEdition.digest || "";
    els.digestBox.hidden = !currentEdition.digest;
    if (currentEdition.disclaimer) {
      els.footerDisclaimer.textContent = currentEdition.disclaimer;
    }
  }

  if (state.query) {
    const { total, results } = searchAcrossEditions(state.index, {
      query: state.query,
      category: state.category,
    });
    els.digestBox.hidden = false;
    els.digestBox.textContent = `跨期检索「${state.query}」${state.category !== "全部" ? ` · 分类：${state.category}` : ""}：共命中 ${total} 条已终审情报。`;
    if (results.length === 0) {
      els.newsGrid.innerHTML = renderEmptyStateHtml(
        "未找到匹配的已终审情报",
        "请尝试更换关键词，或切换至「全部」分类浏览近 3 日日报与周度精选。",
      );
      return;
    }
    els.newsGrid.innerHTML = results
      .map((r) =>
        renderCardHtml(r.item, r.editionKey, {
          showEditionTag: true,
          editionLabel: r.editionLabel,
        }),
      )
      .join("");
    return;
  }

  if (!currentEdition) {
    els.newsGrid.innerHTML = renderEmptyStateHtml(
      "暂无可展示的日报数据",
      "请稍后刷新重试，或检查静态数据包是否已发布。",
    );
    return;
  }

  const filtered = filterEditionItems(currentEdition.items, {
    category: state.category,
  });
  if (filtered.length === 0) {
    els.newsGrid.innerHTML = renderEmptyStateHtml(
      `本期「${state.category}」暂无条目`,
      "可切换其他分类或查看历史周度精选归档。",
    );
    return;
  }

  els.newsGrid.innerHTML = filtered
    .map((item) => renderCardHtml(item, state.editionKey))
    .join("");
}

function openModal(editionKey, itemId, { pushHistory = true } = {}) {
  const ed = state.index?.editions?.[editionKey];
  const item = (ed?.items || []).find((i) => i.id === itemId);
  if (!ed || !item) return;

  state.activeItem = { editionKey, item };
  els.modalPanel.innerHTML = renderModalHtml(item, ed);
  els.modalBackdrop.hidden = false;
  document.body.style.overflow = "hidden";

  if (pushHistory) {
    const nextUrl = buildDetailHref(editionKey, item.id);
    if (`${window.location.pathname}${window.location.hash}` !== nextUrl) {
      window.history.pushState({ editionKey, itemId: item.id }, "", nextUrl);
    }
  }
}

function closeModal({ pushHistory = true } = {}) {
  if (!state.activeItem && els.modalBackdrop.hidden) return;
  const edKey = state.activeItem?.editionKey || state.editionKey;
  state.activeItem = null;
  els.modalBackdrop.hidden = true;
  document.body.style.overflow = "";

  if (pushHistory && edKey) {
    const nextUrl = buildDetailHref(edKey, null);
    if (`${window.location.pathname}${window.location.hash}` !== nextUrl) {
      window.history.pushState({ editionKey: edKey, itemId: null }, "", nextUrl);
    }
  }
}

function syncFromLocation({ replaceInvalid = false } = {}) {
  const route = parseRoute(window.location.pathname, window.location.hash);
  const resolved = resolveRouteTarget(state.index, route);
  state.editionKey = resolved.editionKey;
  state.bannerMessage = resolved.notFoundReason;

  renderHeaderControls();
  renderCategoryBar();
  renderBanner();
  renderGrid();

  if (resolved.item) {
    openModal(resolved.editionKey, resolved.item.id, { pushHistory: false });
  } else {
    closeModal({ pushHistory: false });
    if (replaceInvalid && resolved.notFoundReason && resolved.editionKey) {
      window.history.replaceState(
        { editionKey: resolved.editionKey, itemId: null },
        "",
        buildDetailHref(resolved.editionKey, null),
      );
    }
  }
}

function bindEvents() {
  document.addEventListener("click", (e) => {
    const popover = document.getElementById("archive-popover");
    if (popover && !popover.hidden && !e.target.closest(".archive-wrap")) {
      popover.hidden = true;
    }

    const switchBtn = e.target.closest("[data-switch-edition]");
    if (switchBtn) {
      const nextKey = switchBtn.getAttribute("data-switch-edition");
      state.editionKey = nextKey;
      state.query = "";
      state.bannerMessage = null;
      els.searchInput.value = "";
      els.searchClear.hidden = true;
      window.history.pushState(
        { editionKey: nextKey, itemId: null },
        "",
        buildDetailHref(nextKey, null),
      );
      renderHeaderControls();
      renderBanner();
      renderGrid();
      return;
    }

    const catBtn = e.target.closest("[data-category]");
    if (catBtn) {
      state.category = catBtn.getAttribute("data-category") || "全部";
      renderCategoryBar();
      renderGrid();
      return;
    }

    if (e.target.closest("[data-modal-close]") || e.target === els.modalBackdrop) {
      closeModal({ pushHistory: true });
      return;
    }

    const card = e.target.closest("[data-item-id]");
    if (card) {
      e.preventDefault();
      const edKey = card.getAttribute("data-edition-key") || state.editionKey;
      const itemId = card.getAttribute("data-item-id");
      openModal(edKey, itemId, { pushHistory: true });
    }
  });

  els.newsGrid.addEventListener("keydown", (e) => {
    if (e.key !== "Enter" && e.key !== " ") return;
    const card = e.target.closest(".news-card[data-item-id]");
    if (!card) return;
    e.preventDefault();
    openModal(
      card.getAttribute("data-edition-key") || state.editionKey,
      card.getAttribute("data-item-id"),
      { pushHistory: true },
    );
  });

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") closeModal({ pushHistory: true });
  });

  els.searchInput.addEventListener("input", () => {
    state.query = els.searchInput.value.trim();
    els.searchClear.hidden = !state.query;
    renderHeaderControls();
    renderGrid();
  });

  els.searchClear.addEventListener("click", () => {
    state.query = "";
    els.searchInput.value = "";
    els.searchClear.hidden = true;
    renderHeaderControls();
    renderGrid();
  });

  window.addEventListener("popstate", () => syncFromLocation());
  window.addEventListener("hashchange", () => syncFromLocation());
}

async function boot() {
  bindEvents();
  try {
    const res = await fetch("/data/editions-index.json", {
      headers: { Accept: "application/json" },
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    state.index = await res.json();
    syncFromLocation({ replaceInvalid: false });
  } catch (err) {
    els.newsGrid.innerHTML = renderEmptyStateHtml(
      "日报数据加载失败",
      `无法读取 /data/editions-index.json（${err?.message || "网络异常"}），请稍后刷新重试。`,
    );
  }
}

boot();
