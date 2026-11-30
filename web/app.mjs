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
  getIllustrationForCategory,
  renderCardHtml,
  renderDigestSlotHtml,
  renderEmptyStateHtml,
  renderModalHtml,
} from "./render.mjs";

const ALL_CATEGORIES = ["全部", ...OFFICIAL_CATEGORIES];

const state = {
  index: null,
  editionKey: null,
  category: "全部",
  query: "",
  activeItem: null,
  activeEdition: null,
  activeShareFile: null,
  activeShareUrl: null,
  bannerMessage: null,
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
  revokeActiveShareUrl();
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

function wrapCanvasText(ctx, text, maxWidth, maxLines = 12) {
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

async function renderShareCardBlob(item, edition, editionKey) {
  if (document.fonts?.ready) {
    await Promise.race([
      document.fonts.ready,
      new Promise((r) => setTimeout(r, 400)),
    ]);
  }

  const W = 1080;
  const PAD = 68;
  const CONTENT_W = W - PAD * 2;
  const coverSrc = getIllustrationForCategory(item.category);
  const coverImg = await loadImage(coverSrc);

  // Measure dynamic text heights on a scratch canvas
  const measureCanvas = document.createElement("canvas");
  const mctx = measureCanvas.getContext("2d");

  const titleFont = '700 44px "Noto Serif SC", "Songti SC", Georgia, serif';
  const summaryFont = '500 28px "Noto Serif SC", "Songti SC", Georgia, serif';
  const impactFont = '400 25px "Noto Sans SC", -apple-system, BlinkMacSystemFont, sans-serif';

  mctx.font = titleFont;
  const titleLines = wrapCanvasText(mctx, item.title, CONTENT_W, 4);
  mctx.font = summaryFont;
  const summaryLines = wrapCanvasText(mctx, item.summary, CONTENT_W, 8);
  mctx.font = impactFont;
  const impactLines = wrapCanvasText(
    mctx,
    item.practiceImpactBrief || "",
    CONTENT_W - 44,
    5,
  );

  const mastheadH = 148;
  const folioH = 66;
  const artH = coverImg ? 340 : 0;
  const artGap = coverImg ? 42 : 12;
  const titleH = titleLines.length * 60 + 20;
  const summaryH = summaryLines.length * 46 + 34;
  const impactBoxH = impactLines.length > 0 ? 68 + impactLines.length * 38 + 26 : 0;
  const impactGap = impactBoxH > 0 ? 34 : 0;
  const footerH = 156;
  const totalH = Math.max(
    1180,
    PAD + mastheadH + folioH + artH + artGap + titleH + summaryH + impactBoxH + impactGap + footerH + PAD,
  );

  const canvas = document.createElement("canvas");
  canvas.width = W;
  canvas.height = totalH;
  const ctx = canvas.getContext("2d");

  // 1. Warm newsprint paper background + subtle grain
  ctx.fillStyle = "#D5C5AE";
  ctx.fillRect(0, 0, W, totalH);
  ctx.fillStyle = "rgba(29, 29, 27, 0.025)";
  for (let i = 0; i < 1600; i += 1) {
    const gx = ((i * 7919) % W);
    const gy = ((i * 6271) % totalH);
    ctx.fillRect(gx, gy, 2, 2);
  }

  // Outer double hairline border
  ctx.strokeStyle = "#1D1D1B";
  ctx.lineWidth = 3;
  ctx.strokeRect(28, 28, W - 56, totalH - 56);
  ctx.lineWidth = 1;
  ctx.strokeRect(36, 36, W - 72, totalH - 72);

  let y = PAD;

  // 2. Black masthead band
  ctx.fillStyle = "#1D1D1B";
  ctx.fillRect(PAD, y, CONTENT_W, mastheadH);
  ctx.fillStyle = "#D5C5AE";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.font = '900 76px "Bodoni Moda", Georgia, "Times New Roman", serif';
  ctx.fillText("LEXAI DAILY", W / 2, y + 62);
  ctx.font = '500 22px "Noto Serif SC", "Songti SC", serif';
  ctx.fillText("法 律 人 的  AI  情 报 雷 达", W / 2, y + 118);
  y += mastheadH + 18;

  // 3. Folio row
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
  ctx.fillText(folioLeft, PAD, y + 28);

  if (item.badge) {
    const leftW = ctx.measureText(folioLeft).width;
    const bx = PAD + leftW + 16;
    ctx.font = '600 18px "Noto Sans SC", sans-serif';
    const bw = ctx.measureText(item.badge).width + 22;
    ctx.fillStyle = "#C03F13";
    ctx.fillRect(bx, y + 5, bw, 30);
    ctx.fillStyle = "#F4ECE0";
    ctx.fillText(item.badge, bx + 11, y + 26);
  }

  ctx.textAlign = "right";
  ctx.fillStyle = "#5B5347";
  ctx.font = '500 21px "JetBrains Mono", monospace';
  ctx.fillText(String(item.date || editionKey || ""), W - PAD, y + 28);

  ctx.strokeStyle = "#1D1D1B";
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(PAD, y + 46);
  ctx.lineTo(W - PAD, y + 46);
  ctx.stroke();
  y += folioH;

  // 4. Category illustration (same-origin)
  if (coverImg) {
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

    // Subtle AI caption tag
    ctx.fillStyle = "rgba(29, 29, 27, 0.72)";
    ctx.fillRect(W - PAD - 152, y + artH - 34, 144, 26);
    ctx.fillStyle = "#E4DACB";
    ctx.textAlign = "center";
    ctx.font = '500 15px "Noto Sans SC", sans-serif';
    ctx.fillText("插画由 AI 生成", W - PAD - 80, y + artH - 16);
    y += artH + artGap;
  } else {
    y += artGap;
  }

  // 5. Headline
  ctx.textAlign = "left";
  ctx.fillStyle = "#1D1D1B";
  ctx.font = titleFont;
  for (const line of titleLines) {
    ctx.fillText(line, PAD, y + 42);
    y += 60;
  }
  y += 20;

  // 6. Summary
  ctx.fillStyle = "#2E2B26";
  ctx.font = summaryFont;
  for (const line of summaryLines) {
    ctx.fillText(line, PAD, y + 30);
    y += 46;
  }
  y += 34;

  // 7. Practice impact callout box
  if (impactLines.length > 0) {
    ctx.fillStyle = "rgba(244, 236, 224, 0.62)";
    ctx.fillRect(PAD, y, CONTENT_W, impactBoxH);
    ctx.fillStyle = "#C03F13";
    ctx.fillRect(PAD, y, 8, impactBoxH);
    ctx.strokeStyle = "rgba(29, 29, 27, 0.25)";
    ctx.lineWidth = 1;
    ctx.strokeRect(PAD, y, CONTENT_W, impactBoxH);

    ctx.fillStyle = "#1D1D1B";
    ctx.font = '700 22px "Noto Sans SC", sans-serif';
    ctx.fillText("实务影响锚点", PAD + 26, y + 40);
    if (item.practiceImpactIsAiDraft !== false) {
      ctx.fillStyle = "#C03F13";
      ctx.font = '600 18px "Noto Sans SC", sans-serif';
      ctx.fillText("· AI 初稿", PAD + 170, y + 40);
    }

    ctx.fillStyle = "#2E2B26";
    ctx.font = impactFont;
    let iy = y + 80;
    for (const line of impactLines) {
      ctx.fillText(line, PAD + 26, iy);
      iy += 38;
    }
    y += impactBoxH + impactGap;
  }

  // 8. Footer attribution & deep link
  const footY = totalH - PAD - footerH + 14;
  ctx.strokeStyle = "#1D1D1B";
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(PAD, footY);
  ctx.lineTo(W - PAD, footY);
  ctx.stroke();

  ctx.textAlign = "left";
  ctx.fillStyle = "#1D1D1B";
  ctx.font = '600 21px "Noto Sans SC", sans-serif';
  ctx.fillText(
    `信源：${item.sourceName || ""} · ${item.factLevel || "市场观点"}`,
    PAD,
    footY + 42,
  );

  const sharePageUrl = `${window.location.origin}${buildDetailHref(editionKey, item.id)}`;
  ctx.fillStyle = "#5B5347";
  ctx.font = '400 19px "JetBrains Mono", monospace';
  ctx.fillText(sharePageUrl, PAD, footY + 78);

  ctx.fillStyle = "#6B6255";
  ctx.font = '400 17px "Noto Sans SC", sans-serif';
  ctx.fillText(
    "LEXAI DAILY© 2026 · 标有「AI 初稿」之评述仅供初步研判，不构成正式法律意见",
    PAD,
    footY + 118,
  );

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

  const origText = btn?.textContent || "一键分享 · 生成分享图片卡片";
  if (btn) {
    btn.disabled = true;
    btn.textContent = "正在生成复古报纸分享卡片…";
  }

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
    if (btn) btn.textContent = "重新生成分享图片卡片";
  } catch (err) {
    if (statusEl) {
      statusEl.textContent = `生成分享卡片失败：${err?.message || err}`;
    }
    if (preview) preview.hidden = false;
    if (btn) btn.textContent = origText;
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

  document.addEventListener("click", (e) => {
    const socialLink = e.target.closest("[data-social-toast]");
    if (socialLink) {
      e.preventDefault();
      showSocialToast(socialLink.dataset.socialToast || "");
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
