import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  buildDetailHref,
  isValidCalendarDate,
  parseRoute,
  resolveRouteTarget,
} from "../../web/router.mjs";
import {
  OFFICIAL_CATEGORIES,
  filterEditionItems,
  searchAcrossEditions,
} from "../../web/search.mjs";
import {
  escapeHtml,
  renderCardHtml,
  renderEmptyStateHtml,
  renderModalHtml,
  resolveItemIllustration,
  safeExternalHttpsUrl,
  safeIllustrationUrl,
} from "../../web/render.mjs";
import {
  UTM_MEDIUMS,
  UTM_SOURCES,
  buildChannelShareLinks,
  buildUtmUrl,
  parseUtmParams,
  readCurrentPageUtm,
} from "../../web/utm.mjs";
import {
  HIGHLIGHT_STORAGE_KEY,
  MAX_HIGHLIGHTS_PER_ARTICLE,
  articleHighlightKey,
  buildHighlightAnchor,
  loadHighlightsFromStorage,
  mergeBlockHighlights,
  removeHighlightById,
  resolveAnchorInText,
  saveHighlightsToStorage,
} from "../../web/highlights.mjs";
import { buildWebSite } from "../../scripts/web/build-web.mjs";
import { resolveAndSanitizeWebDataIllustrations } from "../../scripts/web/site-build-config.mjs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, "../..");
const HTTPS = (host, p = "") => `${"https"}://${host}${p}`;
const HTTP = (host, p = "") => `${"http"}://${host}${p}`;

test("路由解析：支持 /d/YYYY-MM-DD#item-id 深链与非法日期优雅兜底", () => {
  assert.equal(isValidCalendarDate("2026-11-26"), true);
  assert.equal(isValidCalendarDate("2026-02-30"), false);

  const deep = parseRoute("/d/2026-11-26", "#item-2026-11-26-01");
  assert.equal(deep.mode, "edition");
  assert.equal(deep.editionKey, "2026-11-26");
  assert.equal(deep.itemId, "item-2026-11-26-01");

  const wk = parseRoute("/d/2026-W48", "#item-2026-11-26-01");
  assert.equal(wk.mode, "edition");
  assert.equal(wk.editionKey, "2026-W48");

  const badDate = parseRoute("/d/2026-02-30", "#item-1");
  assert.equal(badDate.mode, "invalid");

  assert.equal(
    buildDetailHref("2026-11-26", "item-2026-11-26-01"),
    "/d/2026-11-26#item-2026-11-26-01",
  );

  const mockIndex = {
    recent_keys: ["2026-11-26"],
    weekly_archive_keys: [],
    editions: {
      "2026-11-26": {
        date: "2026-11-26",
        items: [{ id: "item-2026-11-26-01", title: "测试条目" }],
      },
    },
  };

  const hit = resolveRouteTarget(mockIndex, deep);
  assert.equal(hit.editionKey, "2026-11-26");
  assert.equal(hit.item?.id, "item-2026-11-26-01");
  assert.equal(hit.notFoundReason, null);

  const missingItem = resolveRouteTarget(
    mockIndex,
    parseRoute("/d/2026-11-26", "#non-existent"),
  );
  assert.equal(missingItem.editionKey, "2026-11-26");
  assert.equal(missingItem.item, null);
  assert.match(missingItem.notFoundReason, /未找到条目/);

  const missingEdition = resolveRouteTarget(
    mockIndex,
    parseRoute("/d/2026-01-01", ""),
  );
  assert.equal(missingEdition.editionKey, "2026-11-26");
  assert.match(missingEdition.notFoundReason, /未找到期次/);
});

test("渲染防 XSS 与 Gate 1 D-019 红线：列表隐去实务影响与外链，弹窗直跳合法 sourceUrl", () => {
  const xssItem = {
    id: "item-xss-01",
    badge: "头条",
    badgeOutline: false,
    category: "监管与合规",
    factLevel: "官方数据",
    sourceName: "网信办<script>alert(1)</script>",
    sourceDomain: "cac.gov.cn",
    sourceUrl: HTTPS("cac.gov.cn", "/2026/notice.html"),
    date: "2026-11-26",
    title: 'AI 法规<img src=x onerror=alert(1)>“测试”',
    summary: "精炼摘要内容，不含脚本注入。",
    practiceImpactBrief: "绝不应出现在列表卡片中的实务影响文本",
    practiceImpactIsAiDraft: true,
    effectiveStatus: "in_force",
    unverified: true,
    unverifiedReason: "待二次核验",
    headline: true,
    detail_analysis: {
      key_points: ["算力跨境审查收紧。新规明确将远程云端训练纳入出口管制。", "核心观点论证二"],
      evidence_quotes: [{ text: "原文短引文片段", locator: "第三条" }],
      legal_commentary: "【AI 初稿】面向律师与法务团队的深度评述内容。本评述为 AI 初稿，仅作实务参考，不构成正式法律意见。",
      ai_draft: true,
    },
  };

  assert.equal(escapeHtml('<script>"&\'</script>'), "&lt;script&gt;&quot;&amp;&#39;&lt;/script&gt;");

  // Web list card: MUST hide practiceImpactBrief & MUST NOT contain external https:// links
  const cardHtml = renderCardHtml(xssItem, "2026-11-26");
  assert.doesNotMatch(cardHtml, /<script>/i);
  assert.doesNotMatch(cardHtml, /<img src=x/i);
  assert.doesNotMatch(cardHtml, /绝不应出现在列表卡片中的实务影响文本/);
  assert.doesNotMatch(cardHtml, /href="https?:\/\//i);
  assert.match(cardHtml, /href="\/d\/2026-11-26#item-xss-01"/);

  // Detail modal: clean NYT editorial paragraphs, auto-bold lead sentence, merged practice impact, stripped inline AI draft boilerplate, highlight blocks & byline counter
  const modalHtml = renderModalHtml(xssItem, { vol: "VOL.01 NO.003" });
  assert.doesNotMatch(modalHtml, /<script>/i);
  assert.match(modalHtml, /<strong class="modal-kp-lead">算力跨境审查收紧。<\/strong>/);
  assert.match(modalHtml, /data-hl-block="summary"/);
  assert.match(modalHtml, /data-hl-block="kp-0"/);
  assert.match(modalHtml, /data-hl-block="kp-1"/);
  assert.match(modalHtml, /data-hl-block="commentary-0"/);
  assert.match(modalHtml, /id="modalHighlightCount"/);
  assert.match(modalHtml, /面向律师与法务团队的深度评述内容/);
  assert.match(modalHtml, /绝不应出现在列表卡片中的实务影响文本/);
  assert.doesNotMatch(modalHtml, /【AI 初稿】/);
  assert.doesNotMatch(modalHtml, /未核实/);
  assert.doesNotMatch(modalHtml, /modal-art-caption/);
  assert.doesNotMatch(modalHtml, /quote-block/);
  assert.doesNotMatch(modalHtml, /impact-box/);
  assert.match(modalHtml, /已生效/);
  assert.match(modalHtml, /插画由 AI 生成/);
  assert.match(modalHtml, /modal-art-credit/);
  assert.match(modalHtml, /href="https:\/\/cac\.gov\.cn\/2026\/notice\.html"/);

  // safeExternalHttpsUrl blocks javascript:, http://, aihot.news.
  assert.equal(safeExternalHttpsUrl("javascript:alert(1)"), null);
  assert.equal(safeExternalHttpsUrl(HTTP("cac.gov.cn", "/1")), null);
  assert.equal(safeExternalHttpsUrl(HTTPS("aihot.news.", "/1")), null);
  assert.equal(
    safeExternalHttpsUrl(HTTPS("cac.gov.cn", "/2026/notice.html")),
    HTTPS("cac.gov.cn", "/2026/notice.html"),
  );

  const emptyHtml = renderEmptyStateHtml("空标题", "空提示");
  assert.match(emptyHtml, /空标题/);
});

test("Gate 1 视觉规范校验：暖纸底色 #D5C5AE、墨黑 #1D1D1B、朱红 #C03F13 与移动端摘要 >= 14px", () => {
  const css = readFileSync(path.join(REPO_ROOT, "web", "styles.css"), "utf8");
  assert.match(css, /--paper-bg:\s*#D5C5AE/i);
  assert.match(css, /--ink:\s*#1D1D1B/i);
  assert.match(css, /--accent:\s*#C03F13/i);

  const mobileBlockMatch = css.match(/@media\s*\(max-width:\s*960px\)\s*\{([\s\S]*)\}/);
  assert.ok(mobileBlockMatch, "styles.css 必须包含移动端媒体查询");
  const summarySizeMatch = mobileBlockMatch[1].match(
    /\.m-card-summary\s*\{[^}]*font-size:\s*([\d.]+)px/,
  );
  assert.ok(summarySizeMatch, "移动端必须显式定义 .m-card-summary font-size");
  assert.ok(
    Number(summarySizeMatch[1]) >= 14,
    `移动端摘要字号必须 >= 14px（当前 ${summarySizeMatch[1]}px）`,
  );
});

test("build:web 确定性离线构建 dist/ 并验证五维筛选、周度归档与跨期检索", () => {
  const outA = mkdtempSync(path.join(os.tmpdir(), "lexai-web-build-a-"));
  const outB = mkdtempSync(path.join(os.tmpdir(), "lexai-web-build-b-"));
  try {
    const resA = buildWebSite({
      inDir: path.join(REPO_ROOT, "data", "bundles"),
      outDir: outA,
      approvedOnly: true,
      webBaseUrl: HTTPS("lexaidaily.pages.dev"),
      repoRoot: REPO_ROOT,
    });
    const resB = buildWebSite({
      inDir: path.join(REPO_ROOT, "data", "bundles"),
      outDir: outB,
      approvedOnly: true,
      webBaseUrl: HTTPS("lexaidaily.pages.dev"),
      repoRoot: REPO_ROOT,
    });

    // Deterministic SHA-256 across 2 builds
    assert.deepEqual(resA.manifest.hashes, resB.manifest.hashes);

    // Root dist/404.html MUST NOT exist (keeps Cloudflare Pages SPA fallback active so /d/* returns HTTP 200)
    assert.equal(
      existsSync(path.join(outA, "404.html")),
      false,
      "dist/ 根目录禁止生成 404.html，避免关闭 Cloudflare Pages /d/* SPA 回退",
    );

    // Required static, scoped 404, data & API files exist
    for (const rel of [
      "index.html",
      "styles.css",
      "app.mjs",
      "router.mjs",
      "search.mjs",
      "render.mjs",
      "highlights.mjs",
      "utm.mjs",
      "site-config.json",
      "_redirects",
      "api/404.html",
      "data/404.html",
      "assets/404.html",
      "data/editions-index.json",
      "data/2026-11-26.json",
      "api/v1/approved-index.json",
      "api/v1/editions/2026-11-26.json",
      "assets/illustrations/baseline-regulation-v3.webp",
      "assets/illustrations/baseline-models-v3.webp",
      "assets/illustrations/baseline-practice-v3.webp",
      "assets/illustrations/baseline-cases-v3.webp",
      "assets/illustrations/baseline-industry-v3.webp",
    ]) {
      assert.ok(existsSync(path.join(outA, rel)), `dist/ 缺少必需产物：${rel}`);
    }

    const redirects = readFileSync(path.join(outA, "_redirects"), "utf8");
    assert.match(redirects, /^\/d\/\*\s+\/index\.html\s+200$/m);
    const builtApp = readFileSync(path.join(outA, "app.mjs"), "utf8");
    assert.match(builtApp, /"\.\/highlights\.mjs\?v=[0-9a-f]{8}"/);

    // Exercise 5-category filter + weekly archive + cross-edition search on built editions-index.json
    const editionsIndex = JSON.parse(
      readFileSync(path.join(outA, "data", "editions-index.json"), "utf8"),
    );
    assert.ok(
      editionsIndex.recent_keys.length >= 1 && editionsIndex.recent_keys.length <= 3,
      `recent_keys 数量应为 1..3（当前 ${editionsIndex.recent_keys.length}）`,
    );
    assert.ok(editionsIndex.weekly_archive_keys.length >= 1);

    const latestKey = editionsIndex.recent_keys[0];
    const latestItems = editionsIndex.editions[latestKey].items;
    assert.ok(latestItems.length > 0);
    for (const item of latestItems) {
      assert.match(item.sourceUrl, /^https:\/\//);
    }

    // 5-category filter
    let sumFiltered = 0;
    for (const cat of OFFICIAL_CATEGORIES) {
      sumFiltered += filterEditionItems(latestItems, { category: cat }).length;
    }
    assert.equal(sumFiltered, latestItems.length);

    // Cross-edition keyword search
    const kw = latestItems[0].title.slice(0, 4);
    const found = searchAcrossEditions(editionsIndex, { query: kw });
    assert.ok(found.total >= 1);
    assert.ok(found.results.some((r) => r.item.id === latestItems[0].id));
  } finally {
    rmSync(outA, { recursive: true, force: true });
    rmSync(outB, { recursive: true, force: true });
  }
});

test("划词高亮核心逻辑：锚点构造、重叠合并、上下文漂移回退、50 条上限与 localStorage 异常降级", () => {
  const para = "算力跨境审查收紧。新规明确将远程云端训练纳入出口管制，要求企业在开展跨境训练前完成合规评估。";

  // 1. Anchor creation trims whitespace and rejects empty selections
  assert.equal(buildHighlightAnchor({ blockId: "kp-0", blockText: para, start: 5, end: 5 }), null);
  assert.equal(buildHighlightAnchor({ blockId: "kp-0", blockText: "   ", start: 0, end: 3 }), null);
  const a1 = buildHighlightAnchor({ blockId: "kp-0", blockText: para, start: 9, end: 21 });
  assert.equal(a1.quote, "新规明确将远程云端训练纳");
  assert.equal(a1.prefix, "算力跨境审查收紧。");

  // 2. Overlapping & adjacent highlights merge into one flat continuous anchor
  const a2 = buildHighlightAnchor({ blockId: "kp-0", blockText: para, start: 18, end: 26 });
  const mergedOverlap = mergeBlockHighlights([a1], [a2], { blockTextMap: { "kp-0": para } });
  assert.equal(mergedOverlap.length, 1);
  assert.equal(mergedOverlap[0].start, 9);
  assert.equal(mergedOverlap[0].end, 26);
  assert.equal(mergedOverlap[0].quote, "新规明确将远程云端训练纳入出口管制");

  const a3 = buildHighlightAnchor({ blockId: "kp-0", blockText: para, start: 26, end: 31 });
  const mergedAdjacent = mergeBlockHighlights(mergedOverlap, [a3], { blockTextMap: { "kp-0": para } });
  assert.equal(mergedAdjacent.length, 1);
  assert.equal(mergedAdjacent[0].end, 31);

  // 3. Context-scored fallback resolves drifted offsets after minor editorial copy edits
  const editedPara = `【修订】${para}`;
  const resolved = resolveAnchorInText(mergedOverlap[0], editedPara);
  assert.deepEqual(resolved, { start: 13, end: 30 });

  // Disambiguates repeated phrase using prefix/suffix context
  const repeated = "监管要求合规评估，并且企业需定期复核合规评估结果。";
  const secondOcc = buildHighlightAnchor({ blockId: "kp-1", blockText: repeated, start: 18, end: 22 });
  const driftedRepeated = `前缀变动。${repeated}`;
  const resolvedSecond = resolveAnchorInText(secondOcc, driftedRepeated);
  assert.equal(driftedRepeated.slice(resolvedSecond.start, resolvedSecond.end), "合规评估");
  assert.equal(resolvedSecond.start, 23);

  // Unmatched anchor returns null cleanly
  assert.equal(resolveAnchorInText(mergedOverlap[0], "完全替换为无关段落文本"), null);

  // 4. Remove by id & per-article 50 cap
  const afterRemove = removeHighlightById(mergedAdjacent, mergedAdjacent[0].id);
  assert.equal(afterRemove.length, 0);

  const many = Array.from({ length: 65 }, (_, i) => ({
    id: `hl-kp-${i}-0-2`,
    blockId: `kp-${i}`,
    start: 0,
    end: 2,
    quote: "条款",
    prefix: "",
    suffix: "",
  }));
  assert.equal(mergeBlockHighlights([], many).length, MAX_HIGHLIGHTS_PER_ARTICLE);

  // 5. Storage roundtrip + graceful degradation on QuotaExceededError / corrupt JSON
  const mem = new Map();
  const mockStorage = {
    getItem: (k) => (mem.has(k) ? mem.get(k) : null),
    setItem: (k, v) => mem.set(k, String(v)),
  };
  const key = articleHighlightKey("2026-11-29", "item-01");
  assert.equal(saveHighlightsToStorage(mockStorage, key, mergedOverlap), true);
  const loaded = loadHighlightsFromStorage(mockStorage, key);
  assert.equal(loaded.length, 1);
  assert.equal(loaded[0].quote, mergedOverlap[0].quote);

  mem.set(HIGHLIGHT_STORAGE_KEY, "{corrupt-json");
  assert.deepEqual(loadHighlightsFromStorage(mockStorage, key), []);

  const quotaStorage = {
    getItem: () => null,
    setItem: () => {
      throw new Error("QuotaExceededError");
    },
  };
  assert.equal(saveHighlightsToStorage(quotaStorage, key, mergedOverlap), false);
});

test("LD-G4-03 (1): v3.0 配图容器规范、D-014 标识、有图/无图回退与 XSS 防护", () => {
  const css = readFileSync(path.join(REPO_ROOT, "web", "styles.css"), "utf8");
  assert.match(css, /\.m-card-art-frame\s*\{[^}]*aspect-ratio:\s*16\s*\/\s*7/);
  assert.match(css, /\.m-card-art-frame\s*\{[^}]*border:\s*1px solid #1D1D1B/i);
  assert.match(css, /\.m-card-art-frame\s*\{[^}]*border-radius:\s*0/);
  assert.match(css, /\.m-card-art-img\s*\{[^}]*object-fit:\s*cover/);
  assert.match(css, /\.modal-art\s*\{[^}]*aspect-ratio:\s*16\s*\/\s*7/);
  assert.match(css, /\.modal-art\s*\{[^}]*border:\s*1px solid #1D1D1B/i);
  assert.match(css, /\.modal-art\s*\{[^}]*border-radius:\s*0/);

  const baseItem = {
    id: "item-v3-01",
    category: "模型与技术",
    sourceName: "Anthropic",
    sourceUrl: HTTPS("anthropic.com", "/news/test"),
    date: "2026-12-05",
    title: "有配图与无图回退测试条目",
    summary: "测试单条 v3.0 配图渲染及周度清理后的自动回退表现。",
    practiceImpactBrief: "关注配图渲染规范与零 404 回退行为。",
    detail_analysis: {
      key_points: ["核心观点论证测试段落。"],
      evidence_quotes: [{ text: "引文测试内容" }],
      legal_commentary: "实务评述正文内容测试。",
      ai_draft: true,
    },
  };

  // 1. Custom per-item v3.0 illustration
  const withImage = {
    ...baseItem,
    imageUrl: "/assets/illustrations/2026-12-05-models-item-v3-01.webp",
  };
  const customArt = resolveItemIllustration(withImage);
  assert.equal(customArt.src, "/assets/illustrations/2026-12-05-models-item-v3-01.webp");
  assert.equal(customArt.fallbackSrc, "/assets/illustrations/baseline-models-v3.webp");
  assert.equal(customArt.isCustom, true);
  assert.equal(customArt.isTextOnly, false);

  const customCard = renderCardHtml(withImage, "2026-12-05");
  assert.match(customCard, /src="\/assets\/illustrations\/2026-12-05-models-item-v3-01\.webp"/);
  assert.match(customCard, /data-fallback-src="\/assets\/illustrations\/baseline-models-v3\.webp"/);

  const customModal = renderModalHtml(withImage, { vol: "VOL.01 NO.010" });
  assert.match(customModal, /src="\/assets\/illustrations\/2026-12-05-models-item-v3-01\.webp"/);
  assert.match(customModal, /插画由 AI 生成/);

  // 2. Missing imageUrl -> automatic fallback to baseline-{category_slug}-v3.webp
  const noImageArt = resolveItemIllustration(baseItem);
  assert.equal(noImageArt.src, "/assets/illustrations/baseline-models-v3.webp");
  assert.equal(noImageArt.isCustom, false);
  assert.equal(noImageArt.isTextOnly, false);
  const fallbackCard = renderCardHtml(baseItem, "2026-12-05");
  assert.match(fallbackCard, /src="\/assets\/illustrations\/baseline-models-v3\.webp"/);

  // 3. Explicit pure-newspaper text-only fallback
  const textOnlyCard = renderCardHtml(baseItem, "2026-12-05", {
    imageFallback: "text-only",
  });
  assert.match(textOnlyCard, /m-card--text-only/);
  assert.doesNotMatch(textOnlyCard, /<img\b/i);
  const textOnlyModal = renderModalHtml(
    { ...baseItem, imageMode: "text-only" },
    { vol: "VOL.01 NO.010" },
  );
  assert.doesNotMatch(textOnlyModal, /m-card-art-img/);
  assert.doesNotMatch(textOnlyModal, /modal-art-wrap/);
  assert.doesNotMatch(textOnlyModal, /modal-art-credit/);

  // 4. Rejects malicious / traversal / http imageUrl values
  assert.equal(safeIllustrationUrl("javascript:alert(1)"), null);
  assert.equal(safeIllustrationUrl("/assets/illustrations/../../secret.webp"), null);
  assert.equal(safeIllustrationUrl(HTTP("example.com", "/a.webp")), null);
  assert.equal(
    safeIllustrationUrl("/assets/illustrations/2026-12-05-models-item-v3-01.webp"),
    "/assets/illustrations/2026-12-05-models-item-v3-01.webp",
  );
  const xssArt = resolveItemIllustration({ ...baseItem, imageUrl: "javascript:alert(1)" });
  assert.equal(xssArt.src, "/assets/illustrations/baseline-models-v3.webp");
});

test("LD-G4-03 (2): 顶栏 G3-O3 社媒矩阵/合作入口、Cloudflare Web Analytics 零 Cookie 注入与 D-033/路由红线", () => {
  // Confirm zero cookie operations across all web/*.mjs modules
  for (const file of readdirSync(path.join(REPO_ROOT, "web")).filter((f) => f.endsWith(".mjs"))) {
    const src = readFileSync(path.join(REPO_ROOT, "web", file), "utf8");
    assert.doesNotMatch(src, /document\.cookie/, `web/${file} 严禁读写 Cookie`);
  }

  // Confirm Xiaohongshu 3:4 share card keeps zero QR code and uses resolveItemIllustration
  const appSrc = readFileSync(path.join(REPO_ROOT, "web", "app.mjs"), "utf8");
  assert.match(appSrc, /const W = 1080;\s*const H = 1440;/);
  assert.match(appSrc, /resolveItemIllustration\(item\)/);
  assert.doesNotMatch(appSrc, /qrcode|QRCode|扫码/i, "小红书 3:4 分享卡片严禁包含二维码");

  const tmpRoot = mkdtempSync(path.join(os.tmpdir(), "lexai-g4-03-build-"));
  try {
    // Build A: default unconfigured (gracefully skips CF beacon, keeps matrix & cooperation entry)
    const distDefault = path.join(tmpRoot, "dist-default");
    const resDefault = buildWebSite({
      inDir: path.join(REPO_ROOT, "data", "bundles"),
      outDir: distDefault,
      approvedOnly: true,
      webBaseUrl: HTTPS("lexaidaily.pages.dev"),
      repoRoot: REPO_ROOT,
    });
    assert.equal(resDefault.manifest.analytics_enabled, false);
    assert.equal(existsSync(path.join(distDefault, "404.html")), false, "禁止生成 dist/404.html");
    assert.equal(existsSync(path.join(distDefault, "api", "404.html")), true);
    assert.equal(existsSync(path.join(distDefault, "data", "404.html")), true);
    assert.equal(existsSync(path.join(distDefault, "assets", "404.html")), true);

    const defaultHtml = readFileSync(path.join(distDefault, "index.html"), "utf8");
    assert.doesNotMatch(defaultHtml, /cloudflareinsights\.com\/beacon\.min\.js/);
    assert.doesNotMatch(defaultHtml, /data-cf-beacon/);
    assert.doesNotMatch(defaultHtml, /viewport-mini|vp-btn|mobile-preview/);

    // Footer redline: colophon contains ONLY "LEXAI DAILY© 2026"
    const footerMatch = defaultHtml.match(/<footer class="colophon">([\s\S]*?)<\/footer>/);
    assert.ok(footerMatch, "必须保留 footer.colophon");
    const footerText = footerMatch[1].replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim();
    assert.equal(footerText, "LEXAI DAILY© 2026");

    // All 4 social channels + GitHub + cooperation entry present
    for (const ch of ["wechat", "video", "xiaohongshu", "douyin", "github"]) {
      assert.match(defaultHtml, new RegExp(`data-social-channel="${ch}"`));
    }
    assert.match(defaultHtml, /id="coopEntryBtn"[^>]*>内训·合作<\/a>/);

    // Build B: configured env vars (CF Web Analytics + social URLs + cooperation URL/email)
    const distConfigured = path.join(tmpRoot, "dist-configured");
    const fakeToken = "0123456789abcdef0123456789abcdef";
    const resConfigured = buildWebSite({
      inDir: path.join(REPO_ROOT, "data", "bundles"),
      outDir: distConfigured,
      approvedOnly: true,
      webBaseUrl: HTTPS("lexaidaily.pages.dev"),
      env: {
        LEXAI_CF_ANALYTICS_TOKEN: fakeToken,
        LEXAI_SOCIAL_WECHAT_URL: HTTPS("mp.weixin.qq.com", "/s/lexai-wechat"),
        LEXAI_SOCIAL_VIDEO_URL: HTTPS("channels.weixin.qq.com", "/lexai-video"),
        LEXAI_SOCIAL_XHS_URL: HTTPS("www.xiaohongshu.com", "/user/profile/lexai"),
        LEXAI_SOCIAL_DOUYIN_URL: HTTPS("www.douyin.com", "/user/lexai"),
        LEXAI_COOPERATION_URL: HTTPS("cal.example.org", "/lexai-advisory"),
        LEXAI_COOPERATION_EMAIL: "advisory@lexaidaily.example",
      },
      repoRoot: REPO_ROOT,
    });
    assert.equal(resConfigured.manifest.analytics_enabled, true);
    const cfgHtml = readFileSync(path.join(distConfigured, "index.html"), "utf8");
    assert.match(
      cfgHtml,
      new RegExp(
        `<script defer src="https://static\\.cloudflareinsights\\.com/beacon\\.min\\.js" data-cf-beacon='\\{"token":"${fakeToken}","spa":true\\}'></script>`,
      ),
    );
    assert.match(cfgHtml, /href="https:\/\/mp\.weixin\.qq\.com\/s\/lexai-wechat"/);
    assert.match(cfgHtml, /href="https:\/\/channels\.weixin\.qq\.com\/lexai-video"/);
    assert.match(cfgHtml, /href="https:\/\/www\.xiaohongshu\.com\/user\/profile\/lexai"/);
    assert.match(cfgHtml, /href="https:\/\/www\.douyin\.com\/user\/lexai"/);
    assert.match(cfgHtml, /href="https:\/\/cal\.example\.org\/lexai-advisory"/);
    assert.match(cfgHtml, /href="mailto:advisory@lexaidaily\.example"/);

    // Public site-config.json never leaks analytics token
    const emittedCfg = readFileSync(path.join(distConfigured, "site-config.json"), "utf8");
    assert.equal(emittedCfg.includes(fakeToken), false);

    // CLI invocation with env vars verifies build:web CLI token & matrix injection
    const distCli = path.join(tmpRoot, "dist-cli");
    execFileSync(
      process.execPath,
      [
        path.join(REPO_ROOT, "scripts", "web", "build-web.mjs"),
        "--in-dir",
        path.join(REPO_ROOT, "data", "bundles"),
        "--out-dir",
        distCli,
        "--approved-only",
        "--web-base-url",
        HTTPS("lexaidaily.pages.dev"),
      ],
      {
        cwd: REPO_ROOT,
        env: {
          ...process.env,
          LEXAI_CF_ANALYTICS_TOKEN: fakeToken,
          LEXAI_SOCIAL_VIDEO_URL: HTTPS("channels.weixin.qq.com", "/cli-video"),
        },
        encoding: "utf8",
      },
    );
    const cliHtml = readFileSync(path.join(distCli, "index.html"), "utf8");
    assert.match(cliHtml, new RegExp(fakeToken));
    assert.match(cliHtml, /href="https:\/\/channels\.weixin\.qq\.com\/cli-video"/);
    assert.equal(existsSync(path.join(distCli, "404.html")), false);

    // Reject malformed CF analytics token and non-HTTPS social URLs fail-closed
    assert.throws(
      () =>
        buildWebSite({
          inDir: path.join(REPO_ROOT, "data", "bundles"),
          outDir: path.join(tmpRoot, "dist-bad-token"),
          cfAnalyticsToken: "<script>alert(1)</script>",
          repoRoot: REPO_ROOT,
        }),
      /Token 格式非法/,
    );
    assert.throws(
      () =>
        buildWebSite({
          inDir: path.join(REPO_ROOT, "data", "bundles"),
          outDir: path.join(tmpRoot, "dist-bad-social"),
          env: { LEXAI_SOCIAL_XHS_URL: "javascript:alert(1)" },
          repoRoot: REPO_ROOT,
        }),
      /必须使用 https:\/\//,
    );
  } finally {
    rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test("LD-G4-03 (3): 构建期自动绑定单条配图并在 LD-G4-02 周度清理后优雅回退 baseline（零 404）", () => {
  const tmpRoot = mkdtempSync(path.join(os.tmpdir(), "lexai-g4-03-pruning-"));
  try {
    // Stage minimal repo clone in tmpRoot to simulate LD-G4-02 adding & pruning item WebPs
    const fakeRepo = path.join(tmpRoot, "repo");
    const webDir = path.join(fakeRepo, "web");
    const sourcesDir = path.join(fakeRepo, "data", "sources");
    const illusDir = path.join(fakeRepo, "design", "assets", "illustrations");
    const bundlesDir = path.join(fakeRepo, "data", "bundles");
    mkdirSync(webDir, { recursive: true });
    mkdirSync(sourcesDir, { recursive: true });
    mkdirSync(illusDir, { recursive: true });
    mkdirSync(bundlesDir, { recursive: true });

    for (const f of readdirSync(path.join(REPO_ROOT, "web"))) {
      writeFileSync(path.join(webDir, f), readFileSync(path.join(REPO_ROOT, "web", f)));
    }
    for (const f of ["whitelist-cn.yaml", "whitelist-global.yaml"]) {
      writeFileSync(
        path.join(sourcesDir, f),
        readFileSync(path.join(REPO_ROOT, "data", "sources", f)),
      );
    }
    for (const f of readdirSync(path.join(REPO_ROOT, "design", "assets", "illustrations"))) {
      writeFileSync(
        path.join(illusDir, f),
        readFileSync(path.join(REPO_ROOT, "design", "assets", "illustrations", f)),
      );
    }
    writeFileSync(
      path.join(bundlesDir, "2026-11-29.json"),
      readFileSync(path.join(REPO_ROOT, "data", "bundles", "2026-11-29.json")),
    );

    // 1. Simulate LD-G4-02 Task A creating custom per-item illustration for headline item prod-20261129-01
    const customWebpName = "2026-11-29-practice-prod-20261129-01.webp";
    writeFileSync(path.join(illusDir, customWebpName), Buffer.from("RIFFWEBPTEST"));

    const distWithCustom = path.join(tmpRoot, "dist-with-custom");
    const res1 = buildWebSite({
      inDir: bundlesDir,
      outDir: distWithCustom,
      isPublic: true,
      webBaseUrl: HTTPS("lexaidaily.pages.dev"),
      repoRoot: fakeRepo,
    });
    assert.ok(res1.manifest.illustrations.includes(customWebpName));
    assert.ok(res1.manifest.illustration_stats.custom_bound >= 1);
    assert.equal(existsSync(path.join(distWithCustom, "assets", "illustrations", customWebpName)), true);

    const builtIndex1 = JSON.parse(
      readFileSync(path.join(distWithCustom, "data", "editions-index.json"), "utf8"),
    );
    const dailyItem1 = builtIndex1.editions["2026-11-29"].items.find(
      (i) => i.id === "prod-20261129-01",
    );
    assert.equal(dailyItem1.imageUrl, `/assets/illustrations/${customWebpName}`);
    const weeklyItem1 = builtIndex1.editions["2026-W48"].items.find(
      (i) => i.id === "prod-20261129-01",
    );
    assert.equal(weeklyItem1.imageUrl, `/assets/illustrations/${customWebpName}`);

    // 2. Simulate LD-G4-02 weekly pruning removing the custom WebP file
    rmSync(path.join(illusDir, customWebpName));
    const distAfterPrune = path.join(tmpRoot, "dist-after-prune");
    const res2 = buildWebSite({
      inDir: bundlesDir,
      outDir: distAfterPrune,
      isPublic: true,
      webBaseUrl: HTTPS("lexaidaily.pages.dev"),
      repoRoot: fakeRepo,
    });
    assert.equal(res2.manifest.illustrations.includes(customWebpName), false);
    const builtIndex2 = JSON.parse(
      readFileSync(path.join(distAfterPrune, "data", "editions-index.json"), "utf8"),
    );
    const prunedItem = builtIndex2.editions["2026-11-29"].items.find(
      (i) => i.id === "prod-20261129-01",
    );
    assert.equal(prunedItem.imageUrl, undefined);
    assert.equal(
      resolveItemIllustration(prunedItem).src,
      "/assets/illustrations/baseline-practice-v3.webp",
    );

    // 3. Also test dangling imageUrl sanitization when a JSON still references a deleted file
    const danglingDataDir = path.join(tmpRoot, "dangling-data");
    mkdirSync(danglingDataDir, { recursive: true });
    writeFileSync(
      path.join(danglingDataDir, "2026-11-29.json"),
      JSON.stringify({
        date: "2026-11-29",
        items: [
          {
            id: "prod-20261129-01",
            category: "实务与工具",
            imageUrl: `/assets/illustrations/${customWebpName}`,
          },
        ],
      }),
    );
    writeFileSync(
      path.join(danglingDataDir, "editions-index.json"),
      JSON.stringify({
        recent_keys: ["2026-11-29"],
        weekly_archive_keys: [],
        editions: {
          "2026-11-29": {
            date: "2026-11-29",
            isWeekly: false,
            items: [
              {
                id: "prod-20261129-01",
                category: "实务与工具",
                imageUrl: `/assets/illustrations/${customWebpName}`,
              },
            ],
          },
        },
      }),
    );
    const repairRes = resolveAndSanitizeWebDataIllustrations({
      dataDir: danglingDataDir,
      dataFiles: ["2026-11-29.json", "editions-index.json"],
      copiedIllustrations: ["baseline-practice-v3.webp"],
    });
    assert.equal(repairRes.pruned_fallbacks, 2);
    const repairedIndex = JSON.parse(
      readFileSync(path.join(danglingDataDir, "editions-index.json"), "utf8"),
    );
    assert.equal(
      repairedIndex.editions["2026-11-29"].items[0].imageUrl,
      "/assets/illustrations/baseline-practice-v3.webp",
    );
  } finally {
    rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test("LD-G4-03 (4): 统一 UTM 渠道工具函数（wechat|video|xhs|douyin × daily|weekly|bio + 锚点保留）", () => {
  assert.deepEqual(UTM_SOURCES, ["wechat", "video", "xhs", "douyin"]);
  assert.deepEqual(UTM_MEDIUMS, ["daily", "weekly", "bio"]);

  // Preserves #item-id hash strictly AFTER query parameters
  const full = buildUtmUrl(HTTPS("lexaidaily.pages.dev", "/d/2026-11-29#prod-20261129-01"), {
    source: "wechat",
    medium: "daily",
    campaign: "2026-11-29",
    content: "prod-20261129-01",
  });
  assert.equal(
    full,
    `${HTTPS("lexaidaily.pages.dev", "/d/2026-11-29")}?utm_source=wechat&utm_medium=daily&utm_campaign=2026-11-29&utm_content=prod-20261129-01#prod-20261129-01`,
  );

  // Relative path preserves relative format
  const rel = buildUtmUrl("/d/2026-W48#item-01", {
    source: "xhs",
    medium: "weekly",
    campaign: "2026-W48",
  });
  assert.equal(rel, "/d/2026-W48?utm_source=xhs&utm_medium=weekly&utm_campaign=2026-W48#item-01");

  const parsed = parseUtmParams(full);
  assert.deepEqual(parsed, {
    utm_source: "wechat",
    utm_medium: "daily",
    utm_campaign: "2026-11-29",
    utm_content: "prod-20261129-01",
    utm_term: null,
    isValidSource: true,
    isValidMedium: true,
  });

  const fromLoc = readCurrentPageUtm({ search: "?utm_source=video&utm_medium=bio" });
  assert.equal(fromLoc.utm_source, "video");
  assert.equal(fromLoc.utm_medium, "bio");
  assert.equal(fromLoc.isValidSource, true);
  assert.equal(fromLoc.isValidMedium, true);

  const matrix = buildChannelShareLinks(HTTPS("lexaidaily.pages.dev", "/d/2026-12-05"), {
    medium: "daily",
    campaign: "2026-12-05",
  });
  assert.deepEqual(Object.keys(matrix), ["wechat", "video", "xhs", "douyin"]);
  assert.match(matrix.douyin.url, /utm_source=douyin&utm_medium=daily/);

  // Rejects invalid sources, mediums & unsafe URLs
  assert.throws(
    () => buildUtmUrl(HTTPS("lexaidaily.pages.dev", "/"), { source: "weibo", medium: "daily" }),
    /无效 utm_source/,
  );
  assert.throws(
    () => buildUtmUrl(HTTPS("lexaidaily.pages.dev", "/"), { source: "xhs", medium: "ads" }),
    /无效 utm_medium/,
  );
  assert.throws(
    () => buildUtmUrl("javascript:alert(1)", { source: "wechat", medium: "daily" }),
    /https:\/\//,
  );
  assert.throws(
    () => buildUtmUrl(HTTP("lexaidaily.pages.dev", "/"), { source: "wechat", medium: "daily" }),
    /https:\/\//,
  );
});
