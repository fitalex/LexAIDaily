/**
 * LexAIDaily V16 复古报刊防 XSS 静态渲染模块（LD-G3-02 / LD-G3-05 V16 视觉对齐）
 *
 * 严格遵循 Gate 1 V16 / D-019 / ADR-0002 红线：
 *   1. Web 列表与流动卡片严格 1:1 遵循 V16 .m-card 视觉，严禁展示实务影响与外部一手链接；
 *   2. 详情弹窗延续 V16 NYT 报刊文字排版风格，无冗余灰底框与重复免责声明；
 *   3. 所有文本插值统一经过 escapeHtml，严禁拼接 sourceDomain 伪造外链。
 */
import { buildDetailHref } from "./router.mjs";

export const CATEGORY_SLUG_MAP = Object.freeze({
  监管与合规: "regulation",
  模型与技术: "models",
  实务与工具: "practice",
  判例与学术: "cases",
  行业与资本: "industry",
});

export const CATEGORY_ILLUSTRATIONS = Object.freeze({
  监管与合规: "/assets/illustrations/baseline-regulation-v3.webp",
  模型与技术: "/assets/illustrations/baseline-models-v3.webp",
  实务与工具: "/assets/illustrations/baseline-practice-v3.webp",
  判例与学术: "/assets/illustrations/baseline-cases-v3.webp",
  行业与资本: "/assets/illustrations/baseline-industry-v3.webp",
});

const EFFECTIVE_STATUS_LABEL = Object.freeze({
  draft: "草案",
  proposed: "拟议",
  enacted: "已颁布",
  in_force: "已生效",
  repealed: "已废止",
  unknown: "效力待核",
});

export function escapeHtml(input) {
  return String(input ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * 仅允许安全公开的 https:// 外链，拒绝 javascript: / data: / http: 及聚合站域名。
 */
export function safeExternalHttpsUrl(rawUrl) {
  if (typeof rawUrl !== "string") return null;
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  try {
    const u = new URL(trimmed);
    if (u.protocol !== "https:") return null;
    const host = u.hostname.toLowerCase().replace(/\.+$/, "");
    if (!host || host === "localhost" || host === "aihot.news" || host.endsWith(".aihot.news")) {
      return null;
    }
    return u.toString();
  } catch {
    return null;
  }
}

const LOCAL_ILLUSTRATION_PATH_RE =
  /^\/assets\/illustrations\/[a-zA-Z0-9._-]+\.(?:webp|jpe?g|png)$/i;

/**
 * 仅允许本站 /assets/illustrations/* 安全静态路径或合法 https:// 外链，
 * 拦截 ../ 路径穿越、javascript:、data:、http:// 与聚合站域名。
 */
export function safeIllustrationUrl(rawUrl) {
  if (typeof rawUrl !== "string") return null;
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.includes("..")) return null;
  if (LOCAL_ILLUSTRATION_PATH_RE.test(trimmed)) {
    return trimmed;
  }
  return safeExternalHttpsUrl(trimmed);
}

export function getIllustrationForCategory(category) {
  return (
    CATEGORY_ILLUSTRATIONS[category] ||
    CATEGORY_ILLUSTRATIONS.监管与合规
  );
}

/**
 * 解析单条资讯配图（v3.0）：
 *   1. 若显式指定 text-only 模式（noIllustration / imageFallback === "text-only" / imageUrl === false），
 *      返回纯报刊文字排版标记（isTextOnly: true）；
 *   2. 若存在合法 imageUrl（或 image），优先渲染单条配图并携带分类 baselineSrc 作为兜底；
 *   3. 无 imageUrl 或被周度清理移除时，自动回退对应分类 baseline-{category_slug}-v3.webp（零 404）。
 */
export function resolveItemIllustration(
  item,
  { imageFallback = "baseline" } = {},
) {
  const baselineSrc = getIllustrationForCategory(item?.category);
  const explicitTextOnly =
    imageFallback === "text-only" ||
    item?.imageFallback === "text-only" ||
    item?.imageMode === "text-only" ||
    item?.imageUrl === false ||
    item?.noIllustration === true;

  if (explicitTextOnly) {
    return {
      src: null,
      fallbackSrc: null,
      isCustom: false,
      isTextOnly: true,
    };
  }

  const rawCandidate = item?.imageUrl ?? item?.image ?? null;
  const safeCustom = safeIllustrationUrl(rawCandidate);
  if (safeCustom) {
    return {
      src: safeCustom,
      fallbackSrc: baselineSrc,
      isCustom: safeCustom !== baselineSrc,
      isTextOnly: false,
    };
  }

  if (imageFallback === "none") {
    return {
      src: null,
      fallbackSrc: null,
      isCustom: false,
      isTextOnly: true,
    };
  }

  return {
    src: baselineSrc,
    fallbackSrc: baselineSrc,
    isCustom: false,
    isTextOnly: false,
  };
}

/**
 * V16 复古报刊卡片（D-019 红线：仅版画插画、编号、分类、角标、标题与摘要；
 * 零实务影响段落、零外部 https:// 链接；支持 v3.0 单条配图与无图回退）。
 */
export function renderCardHtml(
  item,
  editionKey,
  {
    indexNum = 0,
    isRail = false,
    showEditionTag = false,
    editionLabel = "",
    imageFallback = "baseline",
  } = {},
) {
  const detailHref = buildDetailHref(editionKey, item.id);
  const art = resolveItemIllustration(item, { imageFallback });
  const seq = item.seq || String(indexNum + 1).padStart(2, "0");
  const badgeHtml = item.badge
    ? `<span class="m-badge${item.badgeOutline ? " outline" : ""}">${escapeHtml(item.badge)}</span>`
    : "";
  const editionTagHtml =
    showEditionTag && editionLabel
      ? `<span class="m-edition-tag">${escapeHtml(editionLabel)}</span>`
      : "";
  const artFrameHtml = art.isTextOnly
    ? ""
    : `
      <div class="m-card-art-frame">
        <img class="m-card-art-img" src="${escapeHtml(art.src)}" data-fallback-src="${escapeHtml(art.fallbackSrc)}" alt="${escapeHtml(item.category)}主题插画（AI 生成）" loading="lazy" draggable="false" />
        <span class="m-card-art-credit">插画由 AI 生成</span>
      </div>`;
  const cardClasses = art.isTextOnly ? "m-card m-card--text-only" : "m-card";

  return `
    <article class="${cardClasses}" data-edition-key="${escapeHtml(editionKey)}" data-item-id="${escapeHtml(item.id)}" data-rail="${isRail ? "1" : "0"}" tabindex="0" role="button" aria-label="查看详情：${escapeHtml(item.title)}">${artFrameHtml}
      <div class="m-card-kicker">
        <div class="m-kicker-left">
          <span class="m-kicker-num">NO.${escapeHtml(seq)}</span>
          <span>·</span>
          <span class="m-kicker-cat">${escapeHtml(item.category)}</span>
          ${badgeHtml}
          ${editionTagHtml}
        </div>
      </div>
      <h3 class="m-card-title">
        <a class="m-card-title-link" href="${escapeHtml(detailHref)}" data-edition-key="${escapeHtml(editionKey)}" data-item-id="${escapeHtml(item.id)}">${escapeHtml(item.title)}</a>
      </h3>
      <p class="m-card-summary">${escapeHtml(item.summary)}</p>
    </article>
  `.trim();
}

export function renderDigestSlotHtml(edition) {
  const heading = edition?.isWeekly ? "本周精选" : "今日综述";
  return `
    <div class="rail-item digest-rail-card">
      <div class="digest-kicker-row">
        <div class="digest-kicker">${escapeHtml(heading)}</div>
        <span class="digest-draft-tag">AI 初稿</span>
      </div>
      <p class="digest-text">${escapeHtml(edition?.digest || "")}</p>
      <div class="digest-tip"><strong>TIP!</strong><span class="digest-tip-pointer">悬停暂停流动 · </span>左右拖拽或点击卡片查看详情</div>
    </div>
  `.trim();
}

/**
 * 将纯文本核心观点段首的 4–16 字结论短句（以「。」结尾）安全渲染为加粗扫读锚点。
 */
export function renderKeyPointHtml(rawText, index = 0) {
  const text = String(rawText || "").trim();
  const blockAttr = ` data-hl-block="kp-${index}"`;
  const idx = text.indexOf("。");
  if (idx >= 4 && idx <= 16 && idx < text.length - 1) {
    const lead = text.slice(0, idx + 1);
    const rest = text.slice(idx + 1).trimStart();
    return `<p class="modal-kp-para"${blockAttr}><strong class="modal-kp-lead">${escapeHtml(lead)}</strong>${escapeHtml(rest)}</p>`;
  }
  return `<p class="modal-kp-para"${blockAttr}>${escapeHtml(text)}</p>`;
}

/**
 * 剥离历史或模型正文里硬嵌的「【AI 初稿】」开头与免责声明结尾，仅保留纯净实务评述。
 */
export function cleanCommentaryForDisplay(rawText) {
  let text = String(rawText || "").trim();
  text = text.replace(/^【\s*AI\s*初稿\s*】[：:\s]*/u, "");
  text = text.replace(
    /[。；;\s]*(?:本评述|以上评述|本文评述)为\s*AI\s*初稿[^。]*不构成(?:正式|个案)?法律意见[。.]?\s*$/u,
    "",
  );
  return text.trim();
}

/**
 * V16 NYT 报刊风格详情阅读弹窗：
 *   1. 报眉（右侧集成简洁分享图标 + 叉号关闭图标）+ 标题 + 一手信源电头栏；
 *   2. 16:7 版画插画（1px solid #1D1D1B 直角黑框 + D-014「插画由 AI 生成」说明；无图模式平滑退化为纯报刊排版）；
 *   3. 不在网站展示未核实提示框（仅留存数据层供人工审校）；
 *   4. 摘要导语；
 *   5. 无外框/无分割线，直接按核心观点自然分段（段首短句自动加粗，原文引文融入段落不单列）；
 *   6. 将实务影响合并至纯净实务评述段；
 *   7. 底部极简菱形分隔符与唯一低调合规底注。
 */
export function renderModalHtml(
  item,
  edition,
  { imageFallback = "baseline" } = {},
) {
  const safeUrl = safeExternalHttpsUrl(item.sourceUrl);
  const da = item.detail_analysis || {};
  const art = resolveItemIllustration(item, { imageFallback });
  const volPrefix =
    edition?.vol && String(edition.vol).startsWith("VOL.")
      ? String(edition.vol).split(" ")[0]
      : edition?.vol || "LEXAI";
  const seq = item.seq || "01";
  const badgeHtml = item.badge
    ? `<span class="m-badge${item.badgeOutline ? " outline" : ""}">${escapeHtml(item.badge)}</span>`
    : "";

  const statusText = item.effectiveStatus
    ? ` · 效力：${escapeHtml(EFFECTIVE_STATUS_LABEL[item.effectiveStatus] || item.effectiveStatus)}`
    : "";

  const bylineSourceHtml = safeUrl
    ? `<a class="modal-source-link" href="${escapeHtml(safeUrl)}" target="_blank" rel="noopener noreferrer">${escapeHtml(item.sourceName)} ↗</a>`
    : `<span>${escapeHtml(item.sourceName)}</span>`;

  const keyPointsHtml =
    Array.isArray(da.key_points) && da.key_points.length > 0
      ? da.key_points
          .map((kp, idx) => renderKeyPointHtml(kp, idx))
          .join("\n    ")
      : "";

  const cleanCommentary = cleanCommentaryForDisplay(da.legal_commentary || "");
  const impactBrief = String(item.practiceImpactBrief || "").trim();
  const shouldPrependImpact =
    impactBrief && !cleanCommentary.includes(impactBrief.replace(/[。.]$/, ""));

  let commentaryHtml = "";
  if (shouldPrependImpact && cleanCommentary) {
    const lead = /[。！？.!?]$/.test(impactBrief) ? impactBrief : `${impactBrief}。`;
    commentaryHtml = `<p class="modal-commentary-para" data-hl-block="commentary-0"><strong class="modal-impact-lead">${escapeHtml(lead)}</strong>${escapeHtml(cleanCommentary)}</p>`;
  } else if (cleanCommentary) {
    commentaryHtml = `<p class="modal-commentary-para" data-hl-block="commentary-0">${escapeHtml(cleanCommentary)}</p>`;
  } else if (impactBrief) {
    commentaryHtml = `<p class="modal-commentary-para" data-hl-block="commentary-0">${escapeHtml(impactBrief)}</p>`;
  }

  const modalArtHtml = art.isTextOnly
    ? ""
    : `
    <div class="modal-art-wrap">
      <div class="modal-art">
        <img class="m-card-art-img" src="${escapeHtml(art.src)}" data-fallback-src="${escapeHtml(art.fallbackSrc)}" alt="${escapeHtml(item.category)}主题插画（AI 生成）" loading="lazy" />
      </div>
      <div class="modal-art-credit">插画由 AI 生成</div>
    </div>`;

  return `
    <div class="modal-folio">
      <div class="modal-folio-vol">
        <span>${escapeHtml(volPrefix)} -NO.${escapeHtml(seq)}-<span class="modal-folio-cat">${escapeHtml(item.category)}</span></span>
        ${badgeHtml}
      </div>
      <div class="modal-folio-brand">LEXAI DAILY</div>
      <div class="modal-folio-right">
        <button type="button" class="modal-icon-btn" id="modalShareBtn" data-generate-share-card title="生成分享图片卡片" aria-label="生成分享图片卡片">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M4 12v7a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-7"/>
            <polyline points="16 6 12 2 8 6"/>
            <line x1="12" y1="2" x2="12" y2="15"/>
          </svg>
        </button>
        <button type="button" class="modal-icon-btn" data-modal-close title="关闭详情" aria-label="关闭详情">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true">
            <line x1="6" y1="6" x2="18" y2="18"/>
            <line x1="18" y1="6" x2="6" y2="18"/>
          </svg>
        </button>
      </div>
    </div>
    <div class="modal-double-rule" aria-hidden="true"></div>

    <div class="share-card-preview" id="shareCardPreview" hidden>
      <div class="share-card-head">
        <span class="share-card-status" id="shareCardStatus">分享卡片已生成（手机端可长按保存，桌面端可点击下方下载）</span>
        <button type="button" class="share-card-close" data-close-share-preview aria-label="收起分享卡片">收起</button>
      </div>
      <div class="share-card-frame">
        <img id="shareCardImg" class="share-card-img" alt="LexAIDaily 分享图片卡片" />
      </div>
      <div class="share-card-tools">
        <a id="shareCardDownload" class="btn-outline share-tool-btn" download="lexaidaily-share-card.png">下载 PNG 卡片</a>
        <button type="button" class="btn-outline share-tool-btn" id="shareCardSystemBtn" data-system-share hidden>系统分享</button>
      </div>
    </div>

    <h2 class="modal-title" id="modalTitle">${escapeHtml(item.title)}</h2>
    <div class="modal-byline">信源 ${bylineSourceHtml} · ${escapeHtml(item.date)} · ${escapeHtml(item.factLevel || "市场观点")}${statusText}<span class="modal-hl-count" id="modalHighlightCount" hidden></span></div>

    ${modalArtHtml}

    <p class="modal-summary" data-hl-block="summary">${escapeHtml(item.summary)}</p>

    <div class="modal-article-body">
      ${keyPointsHtml}
      ${commentaryHtml}
    </div>

    <div class="modal-ornament" aria-hidden="true">— ◆ —</div>

    <p class="modal-note">合规提示：本站所有情报均源自一手公开信源并保留原文直链；标有「AI 初稿」之实务影响与深度评述仅供初步研判，不构成正式法律意见。</p>
  `.trim();
}

export function renderEmptyStateHtml(title, hint) {
  return `
    <div class="empty-msg">
      <strong>${escapeHtml(title)}</strong><br />
      <span>${escapeHtml(hint)}</span>
    </div>
  `.trim();
}
