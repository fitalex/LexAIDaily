import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

import {
  FEED_ONLY_NO_HTML_BACKFILL_SOURCE_IDS,
  fetchRssOrAtomSource,
} from "../../src/collectors/shared/adapters-l1.mjs";
import { runRegionalCollector } from "../../src/collectors/shared/collector-runner.mjs";
import { validateBySchemaName } from "../../src/contracts/validate.mjs";

const ALT_SOURCE = {
  source_id: "ai-lawsuit-tracker-rulings",
  region: "global",
  name: "AI Lawsuit Tracker（全球 AI 诉讼裁决与和解）",
  source_type: "authoritative_media",
  language: "en",
  jurisdiction: "GLOBAL",
  default_categories: ["判例与学术", "监管与合规"],
  fetch_mode: "rss",
  entry_url: "https://ailawsuittracker.com/rulings.xml",
  expected_domain: "ailawsuittracker.com",
  authority_tier: "T3",
  high_risk_default: true,
  discovery_only: false,
  status: "active",
  verified_at: "2026-12-23",
  verification_note: "Unit test fixture for AI Lawsuit Tracker rulings RSS",
};

function makeXmlRes(xml, url) {
  const buf = Buffer.from(xml, "utf8");
  return {
    status: 200,
    ok: true,
    url,
    headers: {
      get: (k) =>
        String(k).toLowerCase() === "content-type"
          ? "application/rss+xml; charset=utf-8"
          : null,
    },
    async arrayBuffer() {
      return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
    },
  };
}

test("ai-lawsuit-tracker-rulings (1): never backfills case HTML pages even when RSS description < 300 chars", async () => {
  assert.equal(
    FEED_ONLY_NO_HTML_BACKFILL_SOURCE_IDS.has("ai-lawsuit-tracker-rulings"),
    true,
  );

  const shortRss = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0">
  <channel>
    <title>AI Lawsuit Tracker — Rulings &amp; Settlements</title>
    <link>https://ailawsuittracker.com/rulings/</link>
    <item>
      <title>Thomson Reuters v. Ross Intelligence</title>
      <link>https://ailawsuittracker.com/cases/thomson-reuters-v-ross-intelligence/</link>
      <guid isPermaLink="true">https://ailawsuittracker.com/cases/thomson-reuters-v-ross-intelligence/</guid>
      <pubDate>Thu, 17 Dec 2026 00:00:00 GMT</pubDate>
      <description>Short ruling summary under 300 chars. Court: 3d Cir. Status: Decided.</description>
    </item>
  </channel>
</rss>`;

  const requestedUrls = [];
  const mockFetch = async (url) => {
    requestedUrls.push(String(url));
    if (String(url) === "https://ailawsuittracker.com/rulings.xml") {
      return makeXmlRes(shortRss, String(url));
    }
    throw new Error(`Unexpected HTML backfill request: ${url}`);
  };

  const res = await fetchRssOrAtomSource(ALT_SOURCE, {
    fetchImpl: mockFetch,
    nowIso: "2026-12-23T08:00:00.000Z",
    fetchArticleBodyForFeeds: true,
    maxItemsPerSource: 5,
    timeoutMs: 5000,
    retries: 0,
    backoffBaseMs: 0,
    useEnvProxy: false,
  });

  assert.equal(res.status, "ok");
  assert.equal(res.items.length, 1);
  assert.deepEqual(requestedUrls, ["https://ailawsuittracker.com/rulings.xml"]);
  assert.equal(
    res.items[0].source_url,
    "https://ailawsuittracker.com/cases/thomson-reuters-v-ross-intelligence",
  );
  assert.equal(res.items[0].published_at, "2026-12-17");
});

test("ai-lawsuit-tracker-rulings (2): sets high_risk_legal=true and effective_status=not_applicable even when ruling mentions proposed/amended pleadings", async () => {
  const tmpDir = path.join(
    process.cwd(),
    ".cache",
    `test-alt-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
  );
  mkdirSync(tmpDir, { recursive: true });
  const wlPath = path.join(tmpDir, "whitelist-global.yaml");
  const cacheDir = path.join(tmpDir, "raw");
  const outDir = path.join(tmpDir, "candidates", "2026-12-23");
  const bundlesDir = path.join(tmpDir, "bundles");
  mkdirSync(bundlesDir, { recursive: true });

  writeFileSync(
    wlPath,
    `schema_version: "1.0"
region: global
updated_at: "2026-12-23"
description: "Test whitelist for ai-lawsuit-tracker-rulings"
sources:
  - source_id: ai-lawsuit-tracker-rulings
    region: global
    name: AI Lawsuit Tracker（全球 AI 诉讼裁决与和解）
    source_type: authoritative_media
    language: en
    jurisdiction: GLOBAL
    default_categories:
      - 判例与学术
      - 监管与合规
    fetch_mode: rss
    entry_url: https://ailawsuittracker.com/rulings.xml
    expected_domain: ailawsuittracker.com
    authority_tier: T3
    high_risk_default: true
    discovery_only: false
    status: active
    verified_at: "2026-12-23"
    verification_note: "Unit test fixture for AI Lawsuit Tracker rulings RSS"
`,
    "utf8",
  );

  const rssWithLegalTerms = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0">
  <channel>
    <title>AI Lawsuit Tracker — Rulings &amp; Settlements</title>
    <link>https://ailawsuittracker.com/rulings/</link>
    <item>
      <title>Authors v. Example AI (Amended Class Ruling)</title>
      <link>https://ailawsuittracker.com/cases/authors-v-example-ai/</link>
      <guid isPermaLink="true">https://ailawsuittracker.com/cases/authors-v-example-ai/</guid>
      <pubDate>Sun, 20 Dec 2026 00:00:00 GMT</pubDate>
      <description>Plaintiffs representing a proposed class filed an amended complaint alleging copyright infringement in LLM training. Court: N.D. Cal. Status: Decided — partial summary judgment granted.</description>
    </item>
  </channel>
</rss>`;

  const requestedUrls = [];
  const mockFetch = async (url) => {
    requestedUrls.push(String(url));
    return makeXmlRes(rssWithLegalTerms, String(url));
  };

  try {
    const { candidates, rejectedItems } = await runRegionalCollector({
      region: "global",
      repoRoot: tmpDir,
      nowIso: "2026-12-23T08:00:00.000Z",
      date: "2026-12-23",
      cacheDir,
      outputDir: outDir,
      bundlesDir,
      whitelistPath: wlPath,
      manualInboxPath: path.join(tmpDir, "missing-manual-inbox.yaml"),
      fetchImpl: mockFetch,
      timeoutMs: 5000,
      retries: 0,
      backoffBaseMs: 0,
      useEnvProxy: false,
      writeOutput: false,
    });

    assert.equal(rejectedItems.length, 0, JSON.stringify(rejectedItems));
    assert.equal(candidates.length, 1);
    assert.deepEqual(requestedUrls, ["https://ailawsuittracker.com/rulings.xml"]);

    const c = candidates[0];
    assert.equal(c.source_id, "ai-lawsuit-tracker-rulings");
    assert.equal(c.category, "判例与学术");
    assert.equal(c.fact_tier, "market_opinion");
    assert.equal(c.unverified, true);
    assert.equal(c.high_risk_legal, true);
    assert.equal(c.effective_status, "not_applicable");
    assert.equal(c.needs_human_check, false);

    const schemaRes = validateBySchemaName("candidate-item", c);
    assert.equal(schemaRes.valid, true, JSON.stringify(schemaRes.errors));
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});
