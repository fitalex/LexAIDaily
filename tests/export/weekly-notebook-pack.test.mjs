import test from "node:test";
import assert from "node:assert/strict";

import {
  buildFallbackMarkdown,
  computeWeeklyWindow,
  diffAgainstExistingSources,
  normalizeSafeSourceUrl,
  selectWeeklyNotebookSources,
} from "../../scripts/export/weekly-notebook-pack.mjs";

const HTTPS = (host, p = "") => `${"https"}://${host}${p}`;

test("computeWeeklyWindow: 按上周六至本周五计算 7 天滚动窗口与 ISO 周分册名", () => {
  const fri = computeWeeklyWindow("2026-12-04");
  assert.equal(fri.startDate, "2026-11-28");
  assert.equal(fri.endDate, "2026-12-04");
  assert.equal(fri.weekKey, "2026-W49");
  assert.equal(fri.notebookTitle, "LexAIDaily 2026-W49 深度选题素材库");

  const sun = computeWeeklyWindow("2026-11-29");
  assert.equal(sun.startDate, "2026-11-28");
  assert.equal(sun.endDate, "2026-12-04");
  assert.equal(sun.weekKey, "2026-W49");

  const prevFri = computeWeeklyWindow("2026-11-27");
  assert.equal(prevFri.startDate, "2026-11-21");
  assert.equal(prevFri.endDate, "2026-11-27");
  assert.equal(prevFri.weekKey, "2026-W48");
});

test("selectWeeklyNotebookSources: 仅收录 headline=true + 人工加餐清单，拦截内部样稿/未终审/聚合域并 URL 去重", () => {
  const editions = [
    {
      date: "2026-11-28",
      meta: { date: "2026-11-28", internal: true },
      items: [
        {
          id: "item-internal",
          title: "内部测试样稿",
          headline: true,
          review_status: "approved",
          source_url: HTTPS("example.org", "/internal"),
        },
      ],
    },
    {
      date: "2026-11-29",
      items: [
        {
          id: "item-headline-1",
          title: "重磅：AI 立法最新进展",
          category: "监管与合规",
          headline: true,
          review_status: "approved",
          fact_tier: "confirmed_fact",
          source_name: "官方机构",
          source_url: HTTPS("cac.gov.cn", "/2026/rule.html#section1"),
          summary: "摘要内容",
          detail_analysis: {
            key_points: ["核心要点一。具体论证内容。"],
            evidence_quotes: [{ text: "原文短引文", locator: "第一条" }],
            legal_commentary: "深度实务评述内容。",
          },
        },
        {
          id: "item-interesting-2",
          title: "有趣但非头条的法律科技案例",
          category: "实务与工具",
          headline: false,
          review_status: "approved",
          source_name: "律所博客",
          source_url: HTTPS("law.example.com", "/interesting-case"),
          summary: "有趣案例摘要",
        },
        {
          id: "item-regular-3",
          title: "常规快讯（未勾选头条也未加餐）",
          headline: false,
          review_status: "approved",
          source_url: HTTPS("law.example.com", "/regular"),
        },
        {
          id: "item-pending-4",
          title: "未终审条目",
          headline: true,
          review_status: "pending_review",
          source_url: HTTPS("law.example.com", "/pending"),
        },
        {
          id: "item-aihot-5",
          title: "非法聚合站链接",
          headline: true,
          review_status: "approved",
          source_url: HTTPS("aihot.news", "/bad"),
        },
      ],
    },
  ];

  const picks = {
    schema_version: "1.0",
    weeks: {
      "2026-W49": {
        item_ids: ["item-interesting-2"],
        extra_urls: [
          { title: "重复链接应自动去重", url: HTTPS("cac.gov.cn", "/2026/rule.html") },
          { title: "外部深度长文参考", url: HTTPS("stanford.edu", "/ai-law-report") },
          { title: "不安全协议应拦截", url: "javascript:alert(1)" },
        ],
      },
    },
  };

  const pack = selectWeeklyNotebookSources({
    editions,
    picks,
    weekKey: "2026-W49",
    startDate: "2026-11-28",
    endDate: "2026-12-04",
  });

  assert.equal(pack.sources.length, 3);
  assert.deepEqual(
    pack.sources.map((s) => s.url),
    [
      HTTPS("cac.gov.cn", "/2026/rule.html"),
      HTTPS("law.example.com", "/interesting-case"),
      HTTPS("stanford.edu", "/ai-law-report"),
    ],
  );
  assert.equal(pack.sources[0].reason, "headline");
  assert.equal(pack.sources[1].reason, "pick");
  assert.equal(pack.sources[2].reason, "extra_url");
  assert.equal(pack.rejectedUrls.length, 2);

  const fb = buildFallbackMarkdown(editions[1].items[0], "2026-11-29");
  assert.match(fb, /https:\/\/cac\.gov\.cn\/2026\/rule\.html/);
  assert.match(fb, /核心要点一/);
  assert.match(fb, /不含外部原文全文/);

  const diff = diffAgainstExistingSources(pack.sources, [
    { url: HTTPS("cac.gov.cn", "/2026/rule.html#other") },
    { display_name: pack.sources[1].displayName },
  ]);
  assert.equal(diff.skipped.length, 2);
  assert.equal(diff.toAdd.length, 1);
  assert.equal(diff.toAdd[0].url, HTTPS("stanford.edu", "/ai-law-report"));
});

test("normalizeSafeSourceUrl: 仅允许合法公开 https:// 外链", () => {
  assert.equal(normalizeSafeSourceUrl("http://example.com/a"), null);
  assert.equal(normalizeSafeSourceUrl("https://localhost/a"), null);
  assert.equal(normalizeSafeSourceUrl("https://sub.aihot.news/a"), null);
  assert.equal(
    normalizeSafeSourceUrl("https://example.com/a#frag"),
    "https://example.com/a",
  );
});
