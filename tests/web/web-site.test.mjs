import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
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
  safeExternalHttpsUrl,
} from "../../web/render.mjs";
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
