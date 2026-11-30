/**
 * LexAIDaily V16 复古报刊防 XSS 静态渲染模块（LD-G3-02 / LD-G3-05 V16 视觉对齐）
 *
 * 严格遵循 Gate 1 V16 / D-019 / ADR-0002 红线：
 *   1. Web 列表与流动卡片严格 1:1 遵循 V16 .m-card 视觉，严禁展示实务影响与外部一手链接；
 *   2. 详情弹窗延续 V16 NYT 报刊文字排版风格，完整呈现 Option B detail_analysis
 *      （key_points + evidence_quotes + legal_commentary）、实务影响（动态「AI 初稿」角标）、
 *      unverified/effectiveStatus 与真实 sourceUrl 直跳；
 *   3. 所有文本插值统一经过 escapeHtml，严禁拼接 sourceDomain 伪造外链。
 */
import { buildDetailHref } from "./router.mjs";

export const CATEGORY_ILLUSTRATIONS = Object.freeze({
  监管与合规: "/assets/illustrations/baseline-regulation-v3.webp",
  模型与技术: "/assets/illustrations/baseline-models-v3.webp",
  实务与工具: "/assets/illustrations/baseline-practice-v3.webp",
  判例与学术: "/assets/illustrations/baseline-cases-v3.webp",
  行业与资本: "/assets/illustrations/baseline-industry-v3.webp",
});

const CATEGORY_SLUG_MAP = Object.freeze({
  监管与合规: "regulation",
  模型与技术: "models",
  实务与工具: "practice",
  判例与学术: "cases",
  行业与资本: "industry",
});

const EFFECTIVE_STATUS_LABEL = Object.freeze({
  draft: "草案",
  proposed: "拟议",
  enacted: "已颁布",
  in_force: "已生效",
  amended: "已修订",
  superseded: "已被替代",
  repealed: "已废止",
  guidance: "指导意见",
  not_applicable: "不适用",
});

const DISCOVERY_ONLY_DOMAINS = Object.freeze(["aihot.news"]);

export function escapeHtml(str) {
  return String(str ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export function safeExternalHttpsUrl(urlStr) {
  if (typeof urlStr !== "string" || !urlStr.trim()) return null;
  let parsed;
  try {
    parsed = new URL(urlStr.trim());
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:") return null;
  if (parsed.username || parsed.password) return null;
  const host = parsed.hostname.toLowerCase().replace(/\.+$/, "");
  if (
    DISCOVERY_ONLY_DOMAINS.some((d) => host === d || host.endsWith(`.${d}`))
  ) {
    return null;
  }
  return parsed.toString();
}

export function getIllustrationForCategory(category) {
  return (
    CATEGORY_ILLUSTRATIONS[category] ||
    "/assets/illustrations/baseline-regulation-v3.webp"
  );
}

/**
 * V16 复古报刊卡片（D-019 红线：仅版画插画、编号、分类、角标、标题与摘要；
 * 零实务影响段落、零外部 https:// 链接）。
 */
export function renderCardHtml(
  item,
  editionKey,
  { indexNum = 0, isRail = false, showEditionTag = false, editionLabel = "" } = {},
) {
  const detailHref = buildDetailHref(editionKey, item.id);
  const coverSrc = getIllustrationForCategory(item.category);
  const seq = item.seq || String(indexNum + 1).padStart(2, "0");
  const badgeHtml = item.badge
    ? `<span class="m-badge${item.badgeOutline ? " outline" : ""}">${escapeHtml(item.badge)}</span>`
    : "";
  const editionTagHtml =
    showEditionTag && editionLabel
      ? `<span class="m-edition-tag">${escapeHtml(editionLabel)}</span>`
      : "";

  return `
    <article class="m-card" data-edition-key="${escapeHtml(editionKey)}" data-item-id="${escapeHtml(item.id)}" data-rail="${isRail ? "1" : "0"}" tabindex="0" role="button" aria-label="查看详情：${escapeHtml(item.title)}">
      <div class="m-card-art-frame">
        <img class="m-card-art-img" src="${escapeHtml(coverSrc)}" alt="${escapeHtml(item.category)}主题插画（AI 生成）" loading="lazy" draggable="false" />
        <span class="m-card-art-credit">插画由 AI 生成</span>
      </div>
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
      <div class="digest-tip"><strong>TIP!</strong>悬停暂停流动 · 左右拖拽或点击卡片查看详情</div>
    </div>
  `.trim();
}

/**
 * V16 NYT 报刊风格详情阅读弹窗（Option B detail_analysis + 实务影响 + 一键分享图片卡片）。
 */
export function renderModalHtml(item, edition) {
  const safeUrl = safeExternalHttpsUrl(item.sourceUrl);
  const impactIsAiDraft = item.practiceImpactIsAiDraft !== false;
  const da = item.detail_analysis || {};
  const detailIsAiDraft = da.ai_draft !== false;
  const slug = CATEGORY_SLUG_MAP[item.category] || "regulation";
  const coverSrc = getIllustrationForCategory(item.category);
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

  const unverifiedHtml = item.unverified
    ? `<div class="unverified-box"><strong>未核实</strong>${escapeHtml(item.unverifiedReason || "该条信息尚待进一步一手核验，请以原始信源为准。")}</div>`
    : "";

  const keyPointsHtml =
    Array.isArray(da.key_points) && da.key_points.length > 0
      ? `<ul class="key-points-list">${da.key_points.map((kp) => `<li>${escapeHtml(kp)}</li>`).join("")}</ul>`
      : "";

  const quotesHtml =
    Array.isArray(da.evidence_quotes) && da.evidence_quotes.length > 0
      ? da.evidence_quotes
          .map(
            (q) => `<blockquote class="quote-block">${escapeHtml(q.text)}${
              q.locator
                ? `<span class="quote-locator">—— ${escapeHtml(q.locator)}</span>`
                : ""
            }</blockquote>`,
          )
          .join("")
      : "";

  const commentaryHtml = da.legal_commentary
    ? `<p class="commentary-text">${escapeHtml(da.legal_commentary)}</p>`
    : "";

  return `
    <div class="modal-folio">
      <div class="modal-folio-vol">
        <span>${escapeHtml(volPrefix)} -NO.${escapeHtml(seq)}-<span class="modal-folio-cat">${escapeHtml(item.category)}</span></span>
        ${badgeHtml}
      </div>
      <div class="modal-folio-brand">LEXAI DAILY</div>
      <div class="modal-folio-right">
        <button type="button" class="modal-close" data-modal-close aria-label="关闭详情">ESC / 关闭</button>
      </div>
    </div>
    <div class="modal-double-rule" aria-hidden="true"></div>

    <h2 class="modal-title" id="modalTitle">${escapeHtml(item.title)}</h2>
    <div class="modal-byline">信源 ${bylineSourceHtml} · ${escapeHtml(item.date)} · ${escapeHtml(item.factLevel || "市场观点")}${statusText}</div>

    <div class="modal-art-wrap">
      <div class="modal-art">
        <img class="m-card-art-img" src="${escapeHtml(coverSrc)}" alt="${escapeHtml(item.category)}主题插画（AI 生成）" loading="lazy" />
      </div>
      <div class="modal-art-caption">${escapeHtml(item.category)}主题版画 · baseline-${escapeHtml(slug)}-v3.webp · 插画由 AI 生成</div>
    </div>

    ${unverifiedHtml}

    <p class="modal-summary">${escapeHtml(item.summary)}</p>

    <div class="impact-box">
      <div class="impact-head">
        <h4>实务影响锚点（执业律师与企业法务视角）</h4>
        ${impactIsAiDraft ? `<span class="draft-inline">· AI 初稿</span>` : ""}
      </div>
      <ul class="impact-list">
        <li>${escapeHtml(item.practiceImpactBrief || "")}</li>
      </ul>
    </div>

    <div class="detail-analysis-box">
      <div class="impact-head">
        <h4>核心观点与法律实务深度评述</h4>
        ${detailIsAiDraft ? `<span class="draft-inline">· AI 初稿</span>` : ""}
      </div>
      ${keyPointsHtml}
      ${quotesHtml}
      ${commentaryHtml}
    </div>

    <div class="modal-ornament" aria-hidden="true">— ◆ —</div>

    <div class="modal-actions">
      <button type="button" class="primary-share-btn" id="modalShareBtn" data-generate-share-card>一键分享 · 生成分享图片卡片</button>
    </div>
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
