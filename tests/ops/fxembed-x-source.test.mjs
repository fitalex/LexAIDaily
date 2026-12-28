import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  DEFAULT_FXEMBED_API_BASE,
  enrichXStatusUrl,
  extractExternalPrimaryUrl,
  fetchFxEmbedXRadarSource,
  loadFxEmbedHandles,
  normalizeThreadEntry,
  parseXStatusUrl,
  resolveFxEmbedApiBase,
} from "../../src/collectors/shared/adapters-fxembed.mjs";
import { fetchLayer3ManualAndMonid } from "../../src/collectors/shared/adapters-ext.mjs";
import { fetchNotionGrokSource } from "../../src/collectors/shared/adapters-notion.mjs";
import { runRegionalCollector } from "../../src/collectors/shared/collector-runner.mjs";
import { validateBySchemaName } from "../../src/contracts/validate.mjs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, "../..");

const FX_SOURCE = {
  source_id: "fxembed-x-radar",
  region: "global",
  name: "FxEmbed X 精选账号雷达（ADR-0010）",
  source_type: "authoritative_media",
  fetch_mode: "json_api",
  entry_url: "https://api.fxtwitter.com/2/openapi.json",
  expected_domain: "api.fxtwitter.com",
  authority_tier: "T3",
  high_risk_default: false,
  discovery_only: false,
  status: "active",
};

test("ADR-0010 (1): parseXStatusUrl、resolveFxEmbedApiBase 与仓库内 fxembed-x-handles.yaml 校验", () => {
  assert.deepEqual(parseXStatusUrl("https://x.com/AnthropicAI/status/2135847190467641383?s=20"), {
    handle: "AnthropicAI",
    statusId: "2135847190467641383",
    canonicalUrl: "https://x.com/AnthropicAI/status/2135847190467641383",
  });
  assert.deepEqual(parseXStatusUrl("https://fixupx.com/OpenAI/status/1999999999999999999"), {
    handle: "OpenAI",
    statusId: "1999999999999999999",
    canonicalUrl: "https://x.com/OpenAI/status/1999999999999999999",
  });
  assert.equal(parseXStatusUrl("https://www.anthropic.com/news/claude"), null);

  assert.equal(resolveFxEmbedApiBase({}), DEFAULT_FXEMBED_API_BASE);
  assert.equal(
    resolveFxEmbedApiBase({ FXEMBED_API_BASE_URL: "https://fx.lexaidaily.workers.dev/" }),
    "https://fx.lexaidaily.workers.dev",
  );
  assert.equal(
    resolveFxEmbedApiBase({ FXEMBED_API_BASE_URL: "http://insecure.example.com" }),
    DEFAULT_FXEMBED_API_BASE,
  );

  const loaded = loadFxEmbedHandles(path.join(REPO_ROOT, "data/sources/fxembed-x-handles.yaml"));
  assert.equal(loaded.valid, true, JSON.stringify(loaded.errors));
  assert.equal(loaded.handles.length, 8);
  assert.ok(loaded.handles.filter((h) => h.status === "active").length >= 3);
});

test("ADR-0010 (2): extractExternalPrimaryUrl 过滤社交/短链/discovery 域名，normalizeThreadEntry 合并长串 Thread", () => {
  const ext = extractExternalPrimaryUrl([
    {
      text: "Check out our legal workflow post https://t.co/abc123",
      raw_text: {
        facets: [
          { type: "url", original: "https://t.co/social", replacement: "https://x.com/foo/status/123" },
          { type: "url", original: "https://t.co/disc", replacement: "https://aihot.news/items/999" },
          {
            type: "url",
            original: "https://t.co/abc123",
            replacement: "https://www.anthropic.com/news/claude-for-legal?utm_source=x",
          },
        ],
      },
    },
  ]);
  assert.equal(ext, "https://www.anthropic.com/news/claude-for-legal");

  const thread = normalizeThreadEntry({
    type: "thread",
    statuses: [
      {
        type: "status",
        id: "2135847190467641383",
        url: "https://x.com/AnthropicAI/status/2135847190467641383",
        text: "1/ Today we are releasing new legal contract review capabilities for enterprise counsel.",
        created_timestamp: 1798320000,
        author: { screen_name: "AnthropicAI", name: "Anthropic" },
      },
      {
        type: "status",
        id: "2135847190467641384",
        url: "https://x.com/AnthropicAI/status/2135847190467641384",
        text: "2/ Law firms can now verify citations across 500-page merger agreements with zero hallucination benchmarks.",
        created_timestamp: 1798320060,
        author: { screen_name: "AnthropicAI", name: "Anthropic" },
      },
    ],
  });
  assert.equal(thread.statusCount, 2);
  assert.ok(thread.text.includes("1/ Today we are releasing"));
  assert.ok(thread.text.includes("2/ Law firms can now verify"));
});

test("ADR-0010 (3): Role A 强去噪、混合溯源、单账号 500 故障隔离与 since 204 增量缓存", async () => {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), "fxembed-test-"));
  const handlesPath = path.join(tmpDir, "handles.yaml");
  const cacheDir = path.join(tmpDir, "cache");

  writeFileSync(
    handlesPath,
    `schema_version: "1.0"
handles:
  - handle: AnthropicAI
    user_id: "1353836358901501952"
    name: Anthropic
    noise_profile: general_ai
    default_category: 实务与工具
    status: active
  - handle: FlakyVendor
    name: Flaky Legal AI
    noise_profile: legal_ai_dedicated
    default_category: 实务与工具
    status: active
  - handle: PausedAcct
    name: Paused Account
    noise_profile: legal_ai_dedicated
    default_category: 实务与工具
    status: paused
`,
    "utf8",
  );

  const requestedUrls = [];
  let secondRun = false;

  const mockFetch = async (url) => {
    const u = String(url);
    requestedUrls.push(u);

    if (u.includes("/2/profile/id%3A1353836358901501952/statuses")) {
      if (secondRun && u.includes("since=1798320000")) {
        return new Response(null, { status: 204 });
      }
      return new Response(
        JSON.stringify({
          code: 200,
          results: [
            // 1. Pure repost -> dropped
            {
              type: "status",
              id: "1001",
              url: "https://x.com/AnthropicAI/status/1001",
              text: "RT @someone: Legal AI is transforming contract review across law firms.",
              reposting: { id: "999" },
              created_timestamp: 1798319000,
              author: { screen_name: "AnthropicAI", name: "Anthropic" },
            },
            // 2. Short one-liner -> dropped
            {
              type: "status",
              id: "1002",
              url: "https://x.com/AnthropicAI/status/1002",
              text: "Excited for tomorrow!",
              created_timestamp: 1798319100,
              author: { screen_name: "AnthropicAI", name: "Anthropic" },
            },
            // 3. Off-topic general_ai post -> dropped by noise-filter
            {
              type: "status",
              id: "1003",
              url: "https://x.com/AnthropicAI/status/1003",
              text: "We partnered with a pure mathematics team to formalize quantum topology theorems in Lean with zero mention of business or industry.",
              created_timestamp: 1798319200,
              author: { screen_name: "AnthropicAI", name: "Anthropic" },
            },
            // 4. Legal AI post WITH fetchable external primary URL -> hybrid traced!
            {
              type: "status",
              id: "1004",
              url: "https://x.com/AnthropicAI/status/1004",
              text: "Introducing Claude Legal Workflow for contract review and compliance teams across global law firms. https://t.co/legal1",
              raw_text: {
                facets: [
                  {
                    type: "url",
                    original: "https://t.co/legal1",
                    replacement: "https://www.anthropic.com/news/claude-legal-workflow",
                  },
                ],
              },
              created_timestamp: 1798320000,
              author: { screen_name: "AnthropicAI", name: "Anthropic" },
            },
            // 5. Legal AI thread WITHOUT external URL -> keeps x.com permalink!
            {
              type: "thread",
              statuses: [
                {
                  type: "status",
                  id: "1005",
                  url: "https://x.com/AnthropicAI/status/1005",
                  text: "1/ Here is how enterprise legal teams deploy Claude for regulatory compliance audits and redline comparison.",
                  created_timestamp: 1798319900,
                  author: { screen_name: "AnthropicAI", name: "Anthropic" },
                },
                {
                  type: "status",
                  id: "1006",
                  url: "https://x.com/AnthropicAI/status/1006",
                  text: "2/ Every citation is anchored to clause-level contract evidence with mandatory attorney sign-off.",
                  created_timestamp: 1798319950,
                  author: { screen_name: "AnthropicAI", name: "Anthropic" },
                },
              ],
            },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }

    if (u.includes("/2/profile/FlakyVendor/statuses")) {
      return new Response(JSON.stringify({ code: 500, results: [] }), {
        status: 500,
        headers: { "content-type": "application/json" },
      });
    }

    if (u === "https://www.anthropic.com/news/claude-legal-workflow") {
      return new Response(
        `<html><head><title>Claude Legal Workflow Launch</title><meta property="article:published_time" content="2026-12-27T08:00:00Z"/></head><body><main><article><h1>Claude Legal Workflow Launch</h1><p>${"Enterprise legal teams and law firms can now automate contract review, regulatory compliance verification, and clause-level evidence extraction. ".repeat(4)}</p></article></main></body></html>`,
        { status: 200, headers: { "content-type": "text/html" } },
      );
    }

    return new Response("Not Found", { status: 404 });
  };

  try {
    const res1 = await fetchFxEmbedXRadarSource(FX_SOURCE, {
      fxembedHandlesPath: handlesPath,
      cacheDir,
      fetchImpl: mockFetch,
      fxembedDelayMs: 0,
      backoffBaseMs: 0,
      nowIso: "2026-12-27T14:00:00.000Z",
    });

    // Fault isolation: 1 handle ok + 1 handle 500 -> overall status "ok" with warning
    assert.equal(res1.status, "ok");
    assert.match(res1.error_message || "", /1\/2 handle\(s\) failed: @FlakyVendor: HTTP 500/);
    // Paused account was never requested
    assert.equal(requestedUrls.some((u) => u.includes("PausedAcct")), false);

    // Exactly 2 items kept (1 hybrid-traced external URL + 1 pure X thread)
    assert.equal(res1.items.length, 2);
    const tracedItem = res1.items.find((i) => i.source_url.includes("anthropic.com"));
    const xItem = res1.items.find((i) => i.source_url.includes("x.com/AnthropicAI/status/1005"));
    assert.ok(tracedItem, "expected hybrid-traced external article item");
    assert.equal(tracedItem.source_url, "https://www.anthropic.com/news/claude-legal-workflow");
    assert.equal(tracedItem.discovered_via, "fxembed-x-radar");
    assert.ok(tracedItem.raw_text.includes("automate contract review"));

    assert.ok(xItem, "expected pure X thread item");
    assert.equal(xItem.source_url, "https://x.com/AnthropicAI/status/1005");
    assert.ok(xItem.raw_text.includes("2/ Every citation is anchored"));

    // State persisted with max timestamp 1798320000
    const state = JSON.parse(readFileSync(path.join(cacheDir, ".fxembed-state.json"), "utf8"));
    assert.equal(state.handles.AnthropicAI.last_timestamp, 1798320000);

    // Second run uses `since=1798320000` and handles HTTP 204 cleanly
    secondRun = true;
    const res2 = await fetchFxEmbedXRadarSource(FX_SOURCE, {
      fxembedHandlesPath: handlesPath,
      cacheDir,
      fetchImpl: mockFetch,
      fxembedDelayMs: 0,
      backoffBaseMs: 0,
      nowIso: "2026-12-27T15:00:00.000Z",
    });
    assert.equal(res2.status, "ok");
    assert.equal(res2.items.length, 0);
    assert.ok(requestedUrls.some((u) => u.includes("since=1798320000")));
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("ADR-0010 (4): Role B X 串文展开器接入 notion-grok-radar 与 L3_MANUAL_INBOX", async () => {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), "fxembed-roleb-"));
  const inboxPath = path.join(tmpDir, "manual-inbox.yaml");
  writeFileSync(
    inboxPath,
    `items:
  - url: https://x.com/wilming/status/2131129163897786647
    region: global
`,
    "utf8",
  );

  const mockFetch = async (url) => {
    const u = String(url);
    if (u.includes("/2/thread/2131129163897786647")) {
      return new Response(
        JSON.stringify({
          code: 200,
          thread: [
            {
              type: "status",
              id: "2131129163897786647",
              url: "https://x.com/wilming/status/2131129163897786647",
              text: "Thread part 1: EU border control AI audit reveals critical GDPR compliance gaps.",
              created_timestamp: 1798320000,
              author: { screen_name: "wilming", name: "Wilming" },
            },
            {
              type: "status",
              id: "2131129163897786648",
              url: "https://x.com/wilming/status/2131129163897786648",
              text: "Thread part 2: Regulators ordered immediate vendor security review under EU AI Act.",
              created_timestamp: 1798320060,
              author: { screen_name: "wilming", name: "Wilming" },
            },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    if (u.includes("/databases/db-1/query")) {
      return new Response(
        JSON.stringify({
          results: [
            {
              id: "p1",
              created_time: "2026-12-27T08:00:00.000Z",
              properties: {
                文章草稿: { type: "title", title: [{ plain_text: "🤖 欧盟边检 AI 合规审计风波" }] },
                状态: { type: "select", select: { name: "💡 灵感库" } },
                优先级: { type: "select", select: { name: "🔴 高" } },
                内容链接: { type: "url", url: "https://x.com/wilming/status/2131129163897786647" },
              },
            },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    if (u.includes("/blocks/p1/children")) {
      return new Response(JSON.stringify({ results: [] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    return new Response("Not Found", { status: 404 });
  };

  try {
    // Direct Role B enricher
    const enriched = await enrichXStatusUrl("https://x.com/wilming/status/2131129163897786647", {
      fetchImpl: mockFetch,
    });
    assert.ok(enriched);
    assert.equal(enriched.statusCount, 2);
    assert.ok(enriched.text.includes("Thread part 2: Regulators ordered"));

    // Notion Grok integration appends enriched thread text
    const notionRes = await fetchNotionGrokSource(
      { source_id: "notion-grok-radar", region: "global" },
      {
        env: { NOTION_API_KEY: "test_key", NOTION_DATABASE_ID: "db-1" },
        fetchImpl: mockFetch,
        nowIso: "2026-12-27T14:00:00.000Z",
      },
    );
    assert.equal(notionRes.items.length, 1);
    assert.ok(notionRes.items[0].raw_text.includes("Thread part 2: Regulators ordered"));

    // L3_MANUAL_INBOX extracts X thread directly via FxEmbed
    const l3Res = await fetchLayer3ManualAndMonid({
      region: "global",
      manualInboxPath: inboxPath,
      fetchImpl: mockFetch,
      nowIso: "2026-12-27T14:00:00.000Z",
    });
    assert.equal(l3Res.items.length, 1);
    assert.ok(l3Res.items[0].raw_text.includes("Thread part 1: EU border control"));
    assert.ok(l3Res.items[0].raw_text.includes("Thread part 2: Regulators ordered"));
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("ADR-0010 (5): runRegionalCollector 集成验证 schema 合规、零全文外泄与官方高风险自动提级", async () => {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), "fxembed-runner-"));
  const sourcesDir = path.join(tmpDir, "data", "sources");
  mkdirSync(sourcesDir, { recursive: true });
  const whitelistPath = path.join(sourcesDir, "whitelist-global.yaml");
  const handlesPath = path.join(sourcesDir, "fxembed-x-handles.yaml");
  const cacheDir = path.join(tmpDir, "cache");

  writeFileSync(
    whitelistPath,
    `schema_version: "1.0"
region: global
updated_at: "2026-12-27"
description: "Test global whitelist"
sources:
  - source_id: fxembed-x-radar
    region: global
    name: FxEmbed X 精选账号雷达
    source_type: authoritative_media
    language: en
    jurisdiction: GLOBAL
    default_categories:
      - 实务与工具
    fetch_mode: json_api
    entry_url: https://api.fxtwitter.com/2/openapi.json
    expected_domain: api.fxtwitter.com
    authority_tier: T3
    high_risk_default: false
    discovery_only: false
    status: active
    verified_at: "2026-12-27"
    verification_note: "Test FxEmbed integration"
`,
    "utf8",
  );

  writeFileSync(
    handlesPath,
    `schema_version: "1.0"
handles:
  - handle: LegalWatch
    name: Legal Watch
    noise_profile: legal_ai_dedicated
    default_category: 监管与合规
    status: active
`,
    "utf8",
  );

  const mockFetch = async (url) => {
    const u = String(url);
    if (u.includes("/2/profile/LegalWatch/statuses")) {
      return new Response(
        JSON.stringify({
          code: 200,
          results: [
            {
              type: "status",
              id: "3001",
              url: "https://x.com/LegalWatch/status/3001",
              text: "The EU AI Office just published binding GPAI compliance guidance for enterprise legal deployments. https://t.co/euai",
              raw_text: {
                facets: [
                  {
                    type: "url",
                    original: "https://t.co/euai",
                    replacement: "https://digital-strategy.ec.europa.eu/en/news/gpai-guidance",
                  },
                ],
              },
              created_timestamp: 1798320000,
              author: { screen_name: "LegalWatch", name: "Legal Watch" },
            },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    if (u === "https://digital-strategy.ec.europa.eu/en/news/gpai-guidance") {
      return new Response(
        `<html><head><title>EU AI Office GPAI Guidance</title><meta property="article:published_time" content="2026-12-27T09:00:00Z"/></head><body><main><article><h1>EU AI Office GPAI Guidance</h1><p>${"Official European Commission guidance on GPAI compliance obligations and legal risk governance for AI providers. ".repeat(4)}</p></article></main></body></html>`,
        { status: 200, headers: { "content-type": "text/html" } },
      );
    }
    return new Response("Not Found", { status: 404 });
  };

  try {
    const { candidates, meta } = await runRegionalCollector({
      region: "global",
      repoRoot: tmpDir,
      whitelistPath,
      cacheDir,
      manualInboxPath: path.join(tmpDir, "no-inbox.yaml"),
      fetchImpl: mockFetch,
      backoffBaseMs: 0,
      nowIso: "2026-12-27T14:00:00.000Z",
      date: "2026-12-27",
      writeOutput: false,
      env: { FXEMBED_API_BASE_URL: "https://api.fxtwitter.com" },
    });

    assert.equal(meta.status, "success");
    assert.equal(candidates.length, 1);
    const cand = candidates[0];
    assert.equal(cand.source_id, "fxembed-x-radar");
    assert.equal(cand.discovered_via, "fxembed-x-radar");
    assert.equal(cand.source_url, "https://digital-strategy.ec.europa.eu/en/news/gpai-guidance");
    assert.equal(cand.fact_tier, "confirmed_fact");
    assert.equal(cand.high_risk_legal, true);
    assert.equal(cand.unverified, true);
    assert.equal("raw_text" in cand, false, "public candidate must never leak raw_text");

    const check = validateBySchemaName("candidate-item", cand);
    assert.equal(check.valid, true, JSON.stringify(check.errors));
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});
