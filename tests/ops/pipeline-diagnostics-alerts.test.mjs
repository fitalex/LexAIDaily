import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { runStage1WithLlm, runStage2DualLayer } from "../../src/pipeline/merge-and-curate/fact-anchor.mjs";
import { renderReviewNotesMarkdown } from "../../src/pipeline/merge-and-curate/index.mjs";
import { fetchRssOrAtomSource } from "../../src/collectors/shared/adapters-l1.mjs";
import { collectCandidateStats, renderAlertEmail } from "../../scripts/ops/notify-daily-pr.mjs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, "../..");

const SAMPLE_CANDIDATE = {
  id: "global-openai-news-rss-test000001",
  region: "global",
  source_id: "openai-news-rss",
  source_name: "OpenAI News",
  source_domain: "openai.com",
  source_url: "https://openai.com/index/test-legal-ai-update/",
  published_at: "2026-12-12",
  collected_at: "2026-12-12T00:00:00.000Z",
  category: "模型与技术",
  title: "OpenAI launches legal workflow model update",
  summary: "OpenAI announced a new model update targeting enterprise legal document review and compliance workflows.",
  practice_impact_brief: "法务与律所可评估该底座在长文档审阅与合规检索中的实务提效价值。",
  practice_impact_is_ai_draft: true,
  fact_tier: "official_data",
  unverified: false,
  needs_human_check: false,
  high_risk_legal: false,
  headline: false,
  review_status: "pending_review",
};

test("LLM 降级诊断：HTTP 402/401 错误记录非敏感 fallbackReason 并输出到 review.md", async () => {
  const mockFetch402 = async () =>
    new Response(JSON.stringify({ error: { message: "Insufficient Balance" } }), {
      status: 402,
      headers: { "content-type": "application/json" },
    });

  const env = { DEEPSEEK_API_KEY: "sk-test-dummy-key-never-logged" };
  const rawText =
    "OpenAI announced a new model update on 2026-12-12 targeting enterprise legal document review and compliance workflows.";

  const { stage1, stage1Meta } = await runStage1WithLlm({
    candidate: SAMPLE_CANDIDATE,
    rawText,
    offline: false,
    env,
    fetchImpl: mockFetch402,
  });

  assert.equal(stage1Meta.usedFallback, true);
  assert.equal(stage1Meta.fallbackReason, "http_402");

  const { promptMeta } = await runStage2DualLayer({
    candidate: SAMPLE_CANDIDATE,
    stage1,
    rawText,
    offline: false,
    env,
    fetchImpl: mockFetch402,
  });

  assert.equal(promptMeta.usedFallback, true);
  assert.equal(promptMeta.fallbackReason, "http_402");

  const md = renderReviewNotesMarkdown({
    date: "2026-12-12",
    nowIso: "2026-12-12T00:17:00Z",
    curatedClusters: [
      {
        item: SAMPLE_CANDIDATE,
        stage1Meta,
        promptMeta,
        faithfulness: { faithful: true, missingTokens: [] },
      },
    ],
    degraded: {
      llmFallbackCount: 1,
      llmFallbackReasons: { http_402: 1 },
      llmRetryCount: 0,
      cacheMissingIds: [],
      historyDedupedCount: 0,
      staleFilteredCount: 0,
    },
  });

  assert.match(md, /LLM 降级原因汇总：`http_402×1`/);
  assert.doesNotMatch(md, /sk-test-dummy-key-never-logged/);
});

test("Tier 2/3 过滤源扩大扫描窗口：前 maxItems 条未命中关键词时继续扫描后续条目", async () => {
  const entries = [];
  for (let i = 1; i <= 5; i += 1) {
    entries.push(`
      <item>
        <title>General astronomy update ${i}</title>
        <link>https://arxiv.org/abs/2612.0000${i}</link>
        <pubDate>Fri, 11 Dec 2026 08:00:00 GMT</pubDate>
        <description>Pure astrophysics star formation observation in deep space.</description>
      </item>
    `);
  }
  entries.push(`
    <item>
      <title>Legal Contract Compliance Benchmark for LLMs</title>
      <link>https://arxiv.org/abs/2612.00099</link>
      <pubDate>Fri, 11 Dec 2026 09:00:00 GMT</pubDate>
      <description>We evaluate contract review, litigation discovery, and statutory compliance workflows across large language models.</description>
    </item>
  `);
  const rssXml = `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel><title>arXiv</title>${entries.join("")}</channel></rss>`;

  const mockFetch = async () =>
    new Response(rssXml, {
      status: 200,
      headers: { "content-type": "application/rss+xml; charset=utf-8" },
    });

  const res = await fetchRssOrAtomSource(
    {
      source_id: "arxiv-cs-ai-rss",
      region: "global",
      source_type: "academic_paper",
      entry_url: "https://arxiv.org/rss/cs.AI",
      expected_domain: "arxiv.org",
    },
    {
      fetchImpl: mockFetch,
      maxItemsPerSource: 3,
      fetchArticleBodyForFeeds: false,
      nowIso: "2026-12-12T00:00:00Z",
      timeoutMs: 5000,
      retries: 0,
    },
  );

  assert.equal(res.status, "ok");
  assert.equal(res.items.length, 1);
  assert.equal(res.items[0].source_url, "https://arxiv.org/abs/2612.00099");
});

test("早间邮件告警：读取 2026-12-12 断粮与 100% LLM 降级数据并触发 [⚠️告警]", () => {
  const stats = collectCandidateStats({
    repoRoot: REPO_ROOT,
    date: "2026-12-12",
  });

  assert.equal(stats.cnCount, 0);
  assert.equal(stats.llmFallbackCount, 4);
  assert.ok(stats.failedSources.includes("cn-ruanyifeng-blog"));

  const email = renderAlertEmail({
    date: "2026-12-12",
    prUrl: "https://github.com/fitalex/LexAIDaily/pull/130",
    prNumber: "130",
    stats,
    nowIso: "2026-12-12T06:05:00+08:00",
  });

  assert.match(email.subject, /^\[⚠️告警\]\[LexAIDaily 待审提醒\]/);
  assert.match(email.text, /⚠️ 管线健康告警/);
  assert.match(email.text, /国内 CN 轨候选为 0 条/);
  assert.match(email.text, /云端 LLM 降级偏高/);
  assert.match(email.text, /cn-ruanyifeng-blog/);
});
