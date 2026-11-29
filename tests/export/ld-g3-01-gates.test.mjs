import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { runRegionalCollector } from "../../src/collectors/shared/collector-runner.mjs";
import { scanForbiddenFulltextKeys } from "../../src/contracts/validate.mjs";
import {
  buildApprovedApiPayloads,
  DEFAULT_REPO_ROOT,
  exportDualLayer,
  parseCliArgs,
  validatePublicWebUrl,
} from "../../src/export/dual-export.mjs";
import { resolveEnableDiscoverySources } from "../../src/pipeline/daily.mjs";

const BUNDLES_DIR = path.join(DEFAULT_REPO_ROOT, "data", "bundles");
const H = (host, p = "") => `${"https"}://${host}${p}`;
const P = (proto, host, p = "") => `${proto}://${host}${p}`;

test("LD-G3-01 (O1): ADR-0002, gate2-data-contract-v1.md and types.d.ts align with Option B", () => {
  const adr0002 = readFileSync(
    path.join(DEFAULT_REPO_ROOT, "docs/adr/0002-fact-tier-and-no-fulltext.md"),
    "utf8",
  );
  assert.match(adr0002, /1–3 段/);
  assert.match(adr0002, /≤600 字/);

  const contractDoc = readFileSync(
    path.join(DEFAULT_REPO_ROOT, "docs/contracts/gate2-data-contract-v1.md"),
    "utf8",
  );
  assert.match(contractDoc, /`key_points`：1–3 段/);
  assert.match(contractDoc, /合计 ≤600 字/);

  const typesDts = readFileSync(
    path.join(DEFAULT_REPO_ROOT, "src/contracts/types.d.ts"),
    "utf8",
  );
  assert.match(typesDts, /detail_analysis\?:\s*DetailAnalysis;/);
  assert.match(typesDts, /export interface DailyBundleItem extends CandidateItem/);
});

test("LD-G3-01 (O2): 2026-11-26 item 5 hostname consistency & --public fail-closed URL gate", () => {
  const b26 = JSON.parse(readFileSync(path.join(BUNDLES_DIR, "2026-11-26.json"), "utf8"));
  const item5 = b26.items.find((i) => i.id === "trial-20261126-05");
  assert.ok(item5);
  assert.equal(item5.source_domain, new URL(item5.source_url).hostname);
  assert.equal(item5.source_domain, "junhe.com");

  const prodBase = H("lexaidaily.pages.dev");
  for (const badUrl of [
    H("lexaidaily.example", "/d/2026-11-26"),
    H("localhost", "/d/2026-11-26"),
    H("127.0.0.1", "/d/2026-11-26"),
    P("http", "lexaidaily.pages.dev", "/d/2026-11-26"),
    H("dev.local", "/d/2026-11-26"),
    H("staging.test", "/d/2026-11-26"),
  ]) {
    assert.equal(validatePublicWebUrl(badUrl).valid, false, `Should reject ${badUrl}`);
  }
  assert.equal(validatePublicWebUrl(`${prodBase}/d/2026-11-26`).valid, true);

  const tmpDir = mkdtempSync(path.join(os.tmpdir(), "lexai-g3-01-public-"));
  try {
    const badOut = path.join(tmpDir, "must-not-exist");
    assert.throws(
      () =>
        exportDualLayer({
          bundlePaths: [path.join(BUNDLES_DIR, "2026-11-26.json")],
          outDir: badOut,
          isPublic: true,
        }),
      /公开导出模式/,
    );
    assert.equal(existsSync(badOut), false, "Fail-closed public export must not leave empty dirs");

    const okOut = path.join(tmpDir, "public-ok");
    const res = exportDualLayer({
      bundlePaths: [path.join(BUNDLES_DIR, "2026-11-26.json")],
      outDir: okOut,
      isPublic: true,
      webBaseUrl: `${prodBase}/`,
    });
    const web26 = JSON.parse(readFileSync(path.join(okOut, "web/2026-11-26.json"), "utf8"));
    assert.equal(web26.webDetailUrl, `${prodBase}/d/2026-11-26`);

    const api26 = JSON.parse(readFileSync(path.join(okOut, "api/v1/editions/2026-11-26.json"), "utf8"));
    assert.equal(api26.web_detail_url, `${prodBase}/d/2026-11-26`);
    assert.equal(
      api26.items[0].web_item_url,
      `${prodBase}/d/2026-11-26#${api26.items[0].id}`,
    );
    assert.ok(res.apiIndexPath && existsSync(res.apiIndexPath));
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }

  const parsed = parseCliArgs([
    "--in-dir",
    "data/bundles",
    "--out-dir",
    "dist",
    "--public",
    "--web-base-url",
    prodBase,
  ]);
  assert.equal(parsed.isPublic, true);
  assert.equal(parsed.webBaseUrl, prodBase);
});

test("LD-G3-01 (O3): WeChat headline AI-draft badge dynamically follows practice_impact_is_ai_draft", () => {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), "lexai-g3-01-o3-"));
  try {
    exportDualLayer({
      bundlePaths: [path.join(BUNDLES_DIR, "2026-11-24.json")],
      outDir: tmpDir,
    });
    const html24 = readFileSync(path.join(tmpDir, "wechat/2026-11-24.html"), "utf8");
    const draftImpactMatches = html24.match(/实务影响<span[^>]*>\s*·?\s*AI 初稿<\/span>/g) || [];
    const plainImpactMatches = html24.match(/实务影响<\/p>/g) || [];
    assert.equal(draftImpactMatches.length, 7);
    assert.equal(plainImpactMatches.length, 1);
    assert.equal(/<a\b[^>]*href\s*=/i.test(html24), false);
    assert.equal(/<table[\s>]/i.test(html24), false);
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("LD-G3-01 (AIHOT Gate): discovery_api source is skipped by default in production pipeline and enabled only explicitly", async () => {
  assert.equal(resolveEnableDiscoverySources({}, {}), false);
  assert.equal(resolveEnableDiscoverySources({}, { LEXAI_ENABLE_AIHOT_DISCOVERY: "false" }), false);
  assert.equal(resolveEnableDiscoverySources({}, { LEXAI_ENABLE_AIHOT_DISCOVERY: "true" }), true);
  assert.equal(resolveEnableDiscoverySources({ enableDiscoverySources: true }, {}), true);

  const tmpDir = mkdtempSync(path.join(os.tmpdir(), "lexai-g3-01-aihot-"));
  try {
    const wlPath = path.join(tmpDir, "whitelist-cn.yaml");
    writeFileSync(
      wlPath,
      [
        'schema_version: "1.0"',
        'region: "cn"',
        "sources:",
        "  - source_id: aihot-news-discovery",
        '    name: "AIHOT"',
        '    region: "cn"',
        "    default_categories:",
        '      - "模型与技术"',
        '    source_type: "authoritative_media"',
        '    authority_tier: "T3"',
        '    fetch_mode: "discovery_api"',
        `    entry_url: "${H("aihot.news", "/api/v1/items")}"`,
        '    expected_domain: "aihot.news"',
        "    discovery_only: true",
        "    high_risk_default: false",
        '    status: "active"',
        '    verified_at: "2026-11-28"',
        '    verification_note: "Gate 3 门禁隔离单元测试夹具"',
        '    compliance_redline: "仅取 links.original，须书面许可"',
      ].join("\n"),
      "utf8",
    );

    let fetchCalled = false;
    const res = await runRegionalCollector({
      region: "cn",
      date: "2026-11-28",
      nowIso: "2026-11-28T09:00:00Z",
      repoRoot: tmpDir,
      cacheDir: path.join(tmpDir, "cache"),
      outputDir: path.join(tmpDir, "out"),
      whitelistPath: wlPath,
      enableDiscoverySources: false,
      fetchImpl: async () => {
        fetchCalled = true;
        throw new Error("Should not fetch aihot when disabled");
      },
    });
    assert.equal(fetchCalled, false);
    assert.equal(res.candidates.length, 0);
    assert.equal(res.meta.source_results[0].source_id, "aihot-news-discovery");
    assert.equal(res.meta.source_results[0].status, "skipped");
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("LD-G3-01 (Approved API): static /api/v1/ strictly exposes only approved items with primary HTTPS URLs and zero fulltext", () => {
  const b24 = JSON.parse(readFileSync(path.join(BUNDLES_DIR, "2026-11-24.json"), "utf8"));
  const mixed = structuredClone(b24);
  mixed.items[1].review_status = "pending_review";
  mixed.items[2].review_status = "rejected";

  const allPending = structuredClone(b24);
  allPending.meta.date = "2026-11-23";
  for (const it of allPending.items) {
    it.review_status = "pending_review";
  }

  const { approvedIndex, editionsByDate } = buildApprovedApiPayloads([mixed, allPending], {
    webBaseUrl: H("lexaidaily.pages.dev"),
    isPublic: true,
  });

  assert.equal(approvedIndex.approved_only, true);
  assert.deepEqual(approvedIndex.recent_keys, ["2026-11-24"]);
  assert.equal(editionsByDate["2026-11-23"], undefined, "Pending-only edition must be excluded");
  assert.equal(editionsByDate["2026-11-24"].items.length, 6);
  for (const it of editionsByDate["2026-11-24"].items) {
    assert.equal(it.review_status, "approved");
    assert.ok(it.source_url.startsWith("https://"));
    assert.equal(it.source_url.includes("aihot.news"), false);
  }
  assert.deepEqual(scanForbiddenFulltextKeys(approvedIndex), []);
  assert.deepEqual(scanForbiddenFulltextKeys(editionsByDate), []);
});
