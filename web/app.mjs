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

/* ========== 零依赖 ISO/IEC 18004 QR Code (Byte Mode, ECC Level L, V1-V6) ========== */
const QR_GF_EXP = new Uint8Array(512);
const QR_GF_LOG = new Uint8Array(256);
{
  let x = 1;
  for (let i = 0; i < 255; i += 1) {
    QR_GF_EXP[i] = x;
    QR_GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i += 1) QR_GF_EXP[i] = QR_GF_EXP[i - 255];
}

function qrGfMul(a, b) {
  if (a === 0 || b === 0) return 0;
  return QR_GF_EXP[QR_GF_LOG[a] + QR_GF_LOG[b]];
}

function qrRsCompute(data, ecCount) {
  let gen = [1];
  for (let i = 0; i < ecCount; i += 1) {
    const next = new Array(gen.length + 1).fill(0);
    const factor = QR_GF_EXP[i];
    for (let j = 0; j < gen.length; j += 1) {
      next[j] ^= gen[j];
      next[j + 1] ^= qrGfMul(gen[j], factor);
    }
    gen = next;
  }
  const rem = new Uint8Array(ecCount);
  for (const b of data) {
    const factor = b ^ rem[0];
    rem.copyWithin(0, 1);
    rem[ecCount - 1] = 0;
    if (factor !== 0) {
      for (let j = 0; j < ecCount; j += 1) {
        rem[j] ^= qrGfMul(gen[j + 1], factor);
      }
    }
  }
  return rem;
}

// Level L specs for Versions 1..6 (max 134 bytes — covers all LexAIDaily deep links)
const QR_VERSIONS_L = [
  null,
  { size: 21, totalData: 19, ecPerBlock: 7, blocks: 1, align: [] },
  { size: 25, totalData: 34, ecPerBlock: 10, blocks: 1, align: [6, 18] },
  { size: 29, totalData: 55, ecPerBlock: 15, blocks: 1, align: [6, 22] },
  { size: 33, totalData: 80, ecPerBlock: 20, blocks: 1, align: [6, 26] },
  { size: 37, totalData: 108, ecPerBlock: 26, blocks: 1, align: [6, 30] },
  { size: 41, totalData: 136, ecPerBlock: 18, blocks: 2, align: [6, 34] },
];

function buildQrMatrix(text) {
  const bytes = new TextEncoder().encode(String(text || ""));
  let ver = 1;
  while (ver < QR_VERSIONS_L.length && bytes.length + 2 > QR_VERSIONS_L[ver].totalData) {
    ver += 1;
  }
  if (ver >= QR_VERSIONS_L.length) return null;
  const spec = QR_VERSIONS_L[ver];

  // Bitstream: mode 0100 (byte), 8-bit length, payload, terminator, pad bytes
  const bits = [];
  const pushBits = (val, len) => {
    for (let i = len - 1; i >= 0; i -= 1) bits.push((val >>> i) & 1);
  };
  pushBits(0b0100, 4);
  pushBits(bytes.length, 8);
  for (const b of bytes) pushBits(b, 8);
  const maxBits = spec.totalData * 8;
  for (let i = 0; i < 4 && bits.length < maxBits; i += 1) bits.push(0);
  while (bits.length % 8 !== 0) bits.push(0);
  const padBytes = [0xec, 0x11];
  let padIdx = 0;
  while (bits.length < maxBits) {
    pushBits(padBytes[padIdx % 2], 8);
    padIdx += 1;
  }

  const dataBytes = new Uint8Array(spec.totalData);
  for (let i = 0; i < spec.totalData; i += 1) {
    let val = 0;
    for (let b = 0; b < 8; b += 1) val = (val << 1) | bits[i * 8 + b];
    dataBytes[i] = val;
  }

  // Split into blocks (all V1..V6 Level L have equal-size blocks)
  const blockSize = spec.totalData / spec.blocks;
  const dataBlocks = [];
  const ecBlocks = [];
  for (let i = 0; i < spec.blocks; i += 1) {
    const blk = dataBytes.subarray(i * blockSize, (i + 1) * blockSize);
    dataBlocks.push(blk);
    ecBlocks.push(qrRsCompute(blk, spec.ecPerBlock));
  }

  const codewords = [];
  for (let i = 0; i < blockSize; i += 1) {
    for (const blk of dataBlocks) codewords.push(blk[i]);
  }
  for (let i = 0; i < spec.ecPerBlock; i += 1) {
    for (const ec of ecBlocks) codewords.push(ec[i]);
  }

  const N = spec.size;
  const grid = Array.from({ length: N }, () => new Int8Array(N)); // 0=empty, 1=dark, -1=light
  const isFunc = Array.from({ length: N }, () => new Uint8Array(N));
  const setMod = (r, c, dark, fn = true) => {
    if (r < 0 || c < 0 || r >= N || c >= N) return;
    grid[r][c] = dark ? 1 : -1;
    if (fn) isFunc[r][c] = 1;
  };

  // Finder patterns + separators
  const drawFinder = (r0, c0) => {
    for (let r = -1; r <= 7; r += 1) {
      for (let c = -1; c <= 7; c += 1) {
        const rr = r0 + r;
        const cc = c0 + c;
        if (rr < 0 || cc < 0 || rr >= N || cc >= N) continue;
        const inOuter = r >= 0 && r <= 6 && c >= 0 && c <= 6;
        const dark =
          inOuter &&
          (r === 0 || r === 6 || c === 0 || c === 6 || (r >= 2 && r <= 4 && c >= 2 && c <= 4));
        setMod(rr, cc, dark, true);
      }
    }
  };
  drawFinder(0, 0);
  drawFinder(0, N - 7);
  drawFinder(N - 7, 0);

  // Alignment patterns
  for (const ar of spec.align) {
    for (const ac of spec.align) {
      if (isFunc[ar][ac]) continue;
      for (let r = -2; r <= 2; r += 1) {
        for (let c = -2; c <= 2; c += 1) {
          const dark = Math.max(Math.abs(r), Math.abs(c)) !== 1;
          setMod(ar + r, ac + c, dark, true);
        }
      }
    }
  }

  // Timing patterns & dark module
  for (let i = 8; i < N - 8; i += 1) {
    if (!isFunc[6][i]) setMod(6, i, i % 2 === 0, true);
    if (!isFunc[i][6]) setMod(i, 6, i % 2 === 0, true);
  }
  setMod(N - 8, 8, true, true);

  // Reserve format info areas
  for (let i = 0; i <= 8; i += 1) {
    if (i !== 6) {
      isFunc[8][i] = 1;
      isFunc[i][8] = 1;
    }
  }
  for (let i = 0; i < 8; i += 1) {
    isFunc[8][N - 1 - i] = 1;
    if (i < 7) isFunc[N - 1 - i][8] = 1;
  }

  // Place data bits (zigzag) + mask 0 ((r + c) % 2 === 0)
  let bitIdx = 0;
  const totalBits = codewords.length * 8;
  for (let right = N - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    const upward = ((N - 1 - right) >> 1) % 2 === 0;
    for (let step = 0; step < N; step += 1) {
      const r = upward ? N - 1 - step : step;
      for (let j = 0; j < 2; j += 1) {
        const c = right - j;
        if (isFunc[r][c]) continue;
        let bit = 0;
        if (bitIdx < totalBits) {
          bit = (codewords[bitIdx >> 3] >>> (7 - (bitIdx & 7))) & 1;
          bitIdx += 1;
        }
        if ((r + c) % 2 === 0) bit ^= 1;
        grid[r][c] = bit ? 1 : -1;
      }
    }
  }

  // Format bits for ECC Level L (01) + Mask 0 (000) -> 0b01000 -> BCH + XOR 0x5412 = 0x77C4
  const fmt = 0x77c4;
  for (let i = 0; i < 15; i += 1) {
    const dark = ((fmt >>> i) & 1) === 1;
    // Around top-left finder
    if (i < 6) grid[i][8] = dark ? 1 : -1;
    else if (i < 8) grid[i + 1][8] = dark ? 1 : -1;
    else grid[N - 15 + i][8] = dark ? 1 : -1;

    if (i < 8) grid[8][N - 1 - i] = dark ? 1 : -1;
    else if (i < 9) grid[8][15 - i] = dark ? 1 : -1;
    else grid[8][14 - i] = dark ? 1 : -1;
  }

  return grid;
}

function drawQrOnCanvas(ctx, text, x, y, boxSize) {
  const grid = buildQrMatrix(text);
  if (!grid) return false;
  const N = grid.length;
  const quiet = 2;
  const cell = Math.floor(boxSize / (N + quiet * 2));
  const actual = cell * (N + quiet * 2);
  const ox = x + Math.floor((boxSize - actual) / 2);
  const oy = y + Math.floor((boxSize - actual) / 2);

  ctx.fillStyle = "#EBE2D4";
  ctx.fillRect(ox, oy, actual, actual);
  ctx.strokeStyle = "#1D1D1B";
  ctx.lineWidth = 1.5;
  ctx.strokeRect(ox, oy, actual, actual);

  ctx.fillStyle = "#1D1D1B";
  for (let r = 0; r < N; r += 1) {
    for (let c = 0; c < N; c += 1) {
      if (grid[r][c] === 1) {
        ctx.fillRect(ox + (c + quiet) * cell, oy + (r + quiet) * cell, cell, cell);
      }
    }
  }
  return true;
}

function extractKeyPointTakeaways(item, maxItems = 2) {
  const kps = Array.isArray(item?.detail_analysis?.key_points)
    ? item.detail_analysis.key_points
    : [];
  const out = [];
  for (const kp of kps) {
    if (out.length >= maxItems) break;
    const text = String(kp || "").trim();
    if (!text) continue;
    const idx = text.indexOf("。");
    if (idx >= 4 && idx <= 28) {
      out.push(text.slice(0, idx + 1));
    } else {
      out.push(text.length > 28 ? `${text.slice(0, 27)}…` : text);
    }
  }
  return out;
}

function wrapCanvasText(ctx, text, maxWidth, maxLines = 6) {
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
 * 3:4 竖版 V16 复古欧陆报纸剪报分享卡片（1080 × 1440px，零外部依赖）：
 *   1. 暖纸底 #D5C5AE + 纸粒纹理 + 墨黑双细框 + 墨黑反白 LEXAI DAILY 报头；
 *   2. 期号/分类/朱红角标 + 16:7 复古版画（无冗余角标）；
 *   3. 大标题 + 精简导语（summary）+ 2 条核心观点速览首句 + 一句话加粗实务金句（朱红细竖线）；
 *   4. 极简双栏底栏：左侧信源/日期与 LEXAI DAILY© 2026，右侧原生墨黑二维码扫码直达详情页。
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
  const PAD = 64;
  const CONTENT_W = W - PAD * 2;
  const coverSrc = getIllustrationForCategory(item.category);
  const coverImg = await loadImage(coverSrc);

  const canvas = document.createElement("canvas");
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext("2d");

  // 1. Warm newsprint paper background + subtle grain + double ink border
  ctx.fillStyle = "#D5C5AE";
  ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = "rgba(29, 29, 27, 0.025)";
  for (let i = 0; i < 1800; i += 1) {
    ctx.fillRect((i * 7919) % W, (i * 6271) % H, 2, 2);
  }
  ctx.strokeStyle = "#1D1D1B";
  ctx.lineWidth = 3;
  ctx.strokeRect(26, 26, W - 52, H - 52);
  ctx.lineWidth = 1;
  ctx.strokeRect(34, 34, W - 68, H - 68);

  let y = PAD;

  // 2. Black masthead band
  const mastheadH = 126;
  ctx.fillStyle = "#1D1D1B";
  ctx.fillRect(PAD, y, CONTENT_W, mastheadH);
  ctx.fillStyle = "#D5C5AE";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.font = '900 68px "Bodoni Moda", Georgia, "Times New Roman", serif';
  ctx.fillText("LEXAI DAILY", W / 2, y + 52);
  ctx.font = '500 20px "Noto Serif SC", "Songti SC", serif';
  ctx.fillText("法 律 人 的  AI  情 报 雷 达", W / 2, y + 100);
  y += mastheadH + 16;

  // 3. Folio metadata line
  const volPrefix =
    edition?.vol && String(edition.vol).startsWith("VOL.")
      ? String(edition.vol).split(" ")[0]
      : edition?.vol || "LEXAI";
  const seq = item.seq || "01";
  ctx.textAlign = "left";
  ctx.textBaseline = "alphabetic";
  ctx.fillStyle = "#1D1D1B";
  ctx.font = '600 20px "JetBrains Mono", "Noto Sans SC", monospace';
  const folioLeft = `${volPrefix} · NO.${seq} · ${item.category}`;
  ctx.fillText(folioLeft, PAD, y + 24);

  if (item.badge) {
    const leftW = ctx.measureText(folioLeft).width;
    const bx = PAD + leftW + 14;
    ctx.font = '600 17px "Noto Sans SC", sans-serif';
    const bw = ctx.measureText(item.badge).width + 20;
    ctx.fillStyle = "#C03F13";
    ctx.fillRect(bx, y + 2, bw, 28);
    ctx.fillStyle = "#F4ECE0";
    ctx.fillText(item.badge, bx + 10, y + 22);
  }

  ctx.textAlign = "right";
  ctx.fillStyle = "#524D46";
  ctx.font = '500 20px "JetBrains Mono", monospace';
  ctx.fillText(String(item.date || editionKey || ""), W - PAD, y + 24);

  ctx.strokeStyle = "#1D1D1B";
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(PAD, y + 40);
  ctx.lineTo(W - PAD, y + 40);
  ctx.stroke();
  y += 56;

  // 4. Clean 16:7 vintage illustration (no text overlay)
  if (coverImg) {
    const artH = 310;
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
    y += artH + 34;
  }

  // 5. Headline (max 3 lines)
  ctx.textAlign = "left";
  ctx.fillStyle = "#1D1D1B";
  ctx.font = '700 40px "Noto Serif SC", "Songti SC", Georgia, serif';
  const titleLines = wrapCanvasText(ctx, item.title, CONTENT_W, 3);
  for (const line of titleLines) {
    ctx.fillText(line, PAD, y + 36);
    y += 54;
  }
  y += 14;

  // 6. Event dateline summary (max 3 lines)
  ctx.fillStyle = "#2A2825";
  ctx.font = '500 25px "Noto Serif SC", "Songti SC", Georgia, serif';
  const summaryLines = wrapCanvasText(ctx, item.summary, CONTENT_W, 3);
  for (const line of summaryLines) {
    ctx.fillText(line, PAD, y + 26);
    y += 40;
  }
  y += 22;

  // 7. Quick takeaways from key_points lead sentences (up to 2)
  const takeaways = extractKeyPointTakeaways(item, 2);
  if (takeaways.length > 0) {
    ctx.font = '600 23px "Noto Sans SC", -apple-system, sans-serif';
    for (const tk of takeaways) {
      ctx.fillStyle = "#C03F13";
      ctx.fillText("▪", PAD, y + 24);
      ctx.fillStyle = "#1D1D1B";
      const tkLines = wrapCanvasText(ctx, tk, CONTENT_W - 30, 1);
      if (tkLines[0]) ctx.fillText(tkLines[0], PAD + 26, y + 24);
      y += 38;
    }
    y += 16;
  }

  // 8. One-sentence bold practice punchline (vermilion left hairline, zero heavy gray box)
  const punchline = String(item.practiceImpactBrief || "").trim();
  if (punchline) {
    ctx.font = '700 25px "Noto Serif SC", "Songti SC", Georgia, serif';
    const pLines = wrapCanvasText(ctx, punchline, CONTENT_W - 28, 2);
    const pBlockH = pLines.length * 40 + 6;
    ctx.fillStyle = "#C03F13";
    ctx.fillRect(PAD, y + 4, 5, pBlockH - 6);
    ctx.fillStyle = "#1D1D1B";
    let py = y + 32;
    for (const line of pLines) {
      ctx.fillText(line, PAD + 22, py);
      py += 40;
    }
  }

  // 9. Minimal 2-column footer: left colophon + right native QR code
  const footerTop = H - PAD - 196;
  ctx.strokeStyle = "#1D1D1B";
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(PAD, footerTop);
  ctx.lineTo(W - PAD, footerTop);
  ctx.stroke();

  // Left: Source & LEXAI DAILY© 2026
  const sharePageUrl = `${window.location.origin}${buildDetailHref(editionKey, item.id)}`;
  ctx.textAlign = "left";
  ctx.fillStyle = "#524D46";
  ctx.font = '500 21px "Noto Sans SC", sans-serif';
  const sourceLine = `信源：${item.sourceName || ""} · ${item.date || editionKey || ""}`;
  const srcLines = wrapCanvasText(ctx, sourceLine, CONTENT_W - 220, 2);
  let sy = footerTop + 58;
  for (const sl of srcLines) {
    ctx.fillText(sl, PAD, sy);
    sy += 34;
  }

  ctx.fillStyle = "#1D1D1B";
  ctx.font = '800 30px "Bodoni Moda", Georgia, "Times New Roman", serif';
  ctx.fillText("LEXAI DAILY© 2026", PAD, H - PAD - 22);

  // Right: Native QR code + 6-char caption
  const qrSize = 148;
  const qrX = W - PAD - qrSize;
  const qrY = footerTop + 16;
  drawQrOnCanvas(ctx, sharePageUrl, qrX, qrY, qrSize);
  ctx.textAlign = "center";
  ctx.fillStyle = "#524D46";
  ctx.font = '500 17px "Noto Sans SC", sans-serif';
  ctx.fillText("扫码阅读深度评述", qrX + qrSize / 2, qrY + qrSize + 24);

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
