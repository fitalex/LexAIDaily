import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { runCnCollector } from "../../src/collectors/cn/index.mjs";
import { runRegionalCollector } from "../../src/collectors/shared/collector-runner.mjs";
import {
  isDiscoveryOnlyHost,
  scanForbiddenFulltextKeys,
  validateDailyBundle,
} from "../../src/contracts/validate.mjs";
import {
  buildApprovedApiPayloads,
  DEFAULT_REPO_ROOT,
  exportDualLayer,
  mapBundleToWechatSample,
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
  assert.match(contractDoc, /validateBySchemaName/);

  const typesDts = readFileSync(
    path.join(DEFAULT_REPO_ROOT, "src/contracts/types.d.ts"),
    "utf8",
  );
  assert.match(typesDts, /detail_analysis\?:\s*DetailAnalysis;/);
  assert.match(typesDts, /export interface DailyBundleItem extends CandidateItem/);
});

test("LD-G3-01 (O2 / S1-1 / S2-3 / S2-4 / S3-2 / S3-5): hostname consistency, adversarial --public URL gate, internal rejection & approved-only enforcement", () => {
  const b26 = JSON.parse(readFileSync(path.join(BUNDLES_DIR, "2026-11-26.json"), "utf8"));
  const item5 = b26.items.find((i) => i.id === "trial-20261126-05");
  assert.ok(item5);
  assert.equal(item5.source_domain, new URL(item5.source_url).hostname);
  assert.equal(item5.source_domain, "junhe.com");

  const prodBase = H("lexaidaily.pages.dev");
  // S1-1 & S3-3/S3-5 adversarial URL rejections
  for (const badUrl of [
    H("lexaidaily.example", "/d/2026-11-26"),
    H("lexaidaily.example.", "/d/2026-11-26"),
    H("lexaidaily.example%2e", "/d/2026-11-26"),
    H("localhost", "/d/2026-11-26"),
    H("localhost.", "/d/2026-11-26"),
    H("127.0.0.1", "/d/2026-11-26"),
    H("127.1", "/d/2026-11-26"),
    H("[::1]", "/d/2026-11-26"),
    H("[::ffff:127.0.0.1]", "/d/2026-11-26"),
    H("10.0.0.5", "/d/2026-11-26"),
    H("192.168.1.1", "/d/2026-11-26"),
    H("169.254.169.254", "/d/2026-11-26"),
    P("http", "lexaidaily.pages.dev", "/d/2026-11-26"),
    H("dev.local", "/d/2026-11-26"),
    H("dev.local.", "/d/2026-11-26"),
    H("staging.test", "/d/2026-11-26"),
    H("staging.test.", "/d/2026-11-26"),
    `${"https"}://user:pass@lexaidaily.pages.dev/d/2026-11-26`,
  ]) {
    assert.equal(validatePublicWebUrl(badUrl).valid, false, `Should reject ${badUrl}`);
  }
  assert.equal(validatePublicWebUrl(`${prodBase}/d/2026-11-26`).valid, true);

  const tmpDir = mkdtempSync(path.join(os.tmpdir(), "lexai-g3-01-public-"));
  try {
    // S2-4: --public rejects meta.internal=true and leaves zero empty dirs
    const internalOut = path.join(tmpDir, "internal-must-not-exist");
    assert.throws(
      () =>
        exportDualLayer({
          bundlePaths: [path.join(BUNDLES_DIR, "2026-11-26.json")],
          outDir: internalOut,
          isPublic: true,
          webBaseUrl: prodBase,
        }),
      /meta\.internal=true/,
    );
    assert.equal(existsSync(internalOut), false, "Rejected internal bundle must not create dirs");

    // Prepare a public-eligible clone (internal: false)
    const pubBundle = structuredClone(b26);
    pubBundle.meta.internal = false;
    delete pubBundle.meta.internal_note;
    const pubBundlePath = path.join(tmpDir, "2026-11-26-pub.json");
    writeFileSync(pubBundlePath, JSON.stringify(pubBundle, null, 2), "utf8");

    // S1-1: trailing-dot .example. rejected fail-closed with zero empty dirs
    const badOut = path.join(tmpDir, "must-not-exist");
    assert.throws(
      () =>
        exportDualLayer({
          bundlePaths: [pubBundlePath],
          outDir: badOut,
          isPublic: true,
          webBaseUrl: H("lexaidaily.example."),
        }),
      /公开导出模式/,
    );
    assert.equal(existsSync(badOut), false, "Fail-closed public export must not leave empty dirs");

    // S3-5: --public without webBaseUrl rejects meta.web_detail_url missing meta.date
    const badDateUrlBundle = structuredClone(pubBundle);
    badDateUrlBundle.meta.web_detail_url = `${prodBase}/d/wrong-date`;
    const badDatePath = path.join(tmpDir, "bad-date-url.json");
    writeFileSync(badDatePath, JSON.stringify(badDateUrlBundle, null, 2), "utf8");
    const badDateOut = path.join(tmpDir, "bad-date-out");
    assert.throws(
      () =>
        exportDualLayer({
          bundlePaths: [badDatePath],
          outDir: badDateOut,
          isPublic: true,
        }),
      /路径包含期次日期/,
    );
    assert.equal(existsSync(badDateOut), false);

    // S3-2: mismatched source_domain vs source_url host rejected fail-closed
    const badDomainBundle = structuredClone(pubBundle);
    badDomainBundle.items[0].source_domain = "www.cac.gov.cn";
    const badDomainPath = path.join(tmpDir, "bad-domain.json");
    writeFileSync(badDomainPath, JSON.stringify(badDomainBundle, null, 2), "utf8");
    const badDomainOut = path.join(tmpDir, "bad-domain-out");
    assert.throws(
      () =>
        exportDualLayer({
          bundlePaths: [badDomainPath],
          outDir: badDomainOut,
        }),
      /source_domain.*不一致/,
    );
    assert.equal(existsSync(badDomainOut), false);

    // S2-3: --public implies approvedOnly=true across web/, wechat/ and api/v1/
    const mixedPub = structuredClone(pubBundle);
    mixedPub.items[1].review_status = "pending_review";
    mixedPub.items[1].headline = false;
    mixedPub.items[1].practice_impact_is_ai_draft = true;
    mixedPub.items[1].detail_analysis.ai_draft = true;
    mixedPub.items[2].review_status = "rejected";
    const mixedPubPath = path.join(tmpDir, "mixed-pub.json");
    writeFileSync(mixedPubPath, JSON.stringify(mixedPub, null, 2), "utf8");

    const okOut = path.join(tmpDir, "public-ok");
    const res = exportDualLayer({
      bundlePaths: [mixedPubPath],
      outDir: okOut,
      isPublic: true,
      webBaseUrl: `${prodBase}/`,
    });
    const web26 = JSON.parse(readFileSync(path.join(okOut, "web/2026-11-26.json"), "utf8"));
    assert.equal(web26.webDetailUrl, `${prodBase}/d/2026-11-26`);
    assert.equal(web26.items.length, 6, "--public must exclude pending_review and rejected from web/");
    assert.equal(
      web26.items.every((it) => it.reviewStatus === "approved"),
      true,
    );

    const api26 = JSON.parse(readFileSync(path.join(okOut, "api/v1/editions/2026-11-26.json"), "utf8"));
    assert.equal(api26.web_detail_url, `${prodBase}/d/2026-11-26`);
    assert.equal(api26.items.length, 6);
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

test("LD-G3-01 (O3 & S3-1): WeChat headline AI-draft badge dynamically follows practice_impact_is_ai_draft and defaults conservatively when omitted", () => {
  const b24 = JSON.parse(readFileSync(path.join(BUNDLES_DIR, "2026-11-24.json"), "utf8"));
  const omittedFlagBundle = structuredClone(b24);
  delete omittedFlagBundle.items[0].practice_impact_is_ai_draft;
  const sample = mapBundleToWechatSample(omittedFlagBundle);
  assert.equal(sample.items[0].impactIsAiDraft, true, "Missing flag must conservatively default to true");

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

test("LD-G3-01 (S2-2 AIHOT Gate): discovery_api source is fail-closed by default in runner, cn collector & pipeline, and enabled only explicitly", async () => {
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

    // Direct call WITHOUT enableDiscoverySources argument MUST default to false (zero fetches)
    let fetchCalls = 0;
    const resRunner = await runRegionalCollector({
      region: "cn",
      date: "2026-11-28",
      nowIso: "2026-11-28T09:00:00Z",
      repoRoot: tmpDir,
      cacheDir: path.join(tmpDir, "cache1"),
      outputDir: path.join(tmpDir, "out1"),
      whitelistPath: wlPath,
      fetchImpl: async () => {
        fetchCalls += 1;
        throw new Error("Should not fetch aihot by default");
      },
    });
    assert.equal(fetchCalls, 0);
    assert.equal(resRunner.candidates.length, 0);
    assert.equal(resRunner.meta.source_results[0].status, "skipped");

    const resCn = await runCnCollector({
      date: "2026-11-28",
      nowIso: "2026-11-28T09:00:00Z",
      repoRoot: tmpDir,
      cacheDir: path.join(tmpDir, "cache2"),
      outputDir: path.join(tmpDir, "out2"),
      whitelistPath: wlPath,
      perSourceDelayMs: 0,
      fetchImpl: async () => {
        fetchCalls += 1;
        throw new Error("Should not fetch aihot by default in runCnCollector");
      },
    });
    assert.equal(fetchCalls, 0);
    assert.equal(resCn.meta.source_results[0].status, "skipped");
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("LD-G3-01 (S2-1 & Approved API): static /api/v1/ strictly exposes approved items, blocks aihot.news. trailing-dot bypass & zero fulltext", () => {
  assert.equal(isDiscoveryOnlyHost("aihot.news"), true);
  assert.equal(isDiscoveryOnlyHost("aihot.news."), true);
  assert.equal(isDiscoveryOnlyHost("sub.aihot.news."), true);

  const b24 = JSON.parse(readFileSync(path.join(BUNDLES_DIR, "2026-11-24.json"), "utf8"));
  const badAihotDot = structuredClone(b24);
  badAihotDot.items[0].source_url = H("aihot.news.", "/api/v1/items/123");
  badAihotDot.items[0].source_domain = "aihot.news";
  assert.equal(validateDailyBundle(badAihotDot).valid, false, "Schema validator must reject aihot.news.");
  assert.throws(
    () =>
      buildApprovedApiPayloads([badAihotDot], {
        webBaseUrl: H("lexaidaily.pages.dev"),
        isPublic: true,
      }),
    /非法一手原链/,
  );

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
    assert.equal(isDiscoveryOnlyHost(new URL(it.source_url).hostname), false);
  }
  assert.deepEqual(scanForbiddenFulltextKeys(approvedIndex), []);
  assert.deepEqual(scanForbiddenFulltextKeys(editionsByDate), []);
});

test("LD-G3-05 (--skip-internal): skips meta.internal=true fixtures in mixed dirs and fails closed when no public bundle remains", () => {
  const parsed = parseCliArgs([
    "--in-dir",
    "data/bundles",
    "--out-dir",
    "dist",
    "--public",
    "--skip-internal",
    "--web-base-url",
    H("lexaidaily.pages.dev"),
  ]);
  assert.equal(parsed.isPublic, true);
  assert.equal(parsed.skipInternal, true);

  const tmpDir = mkdtempSync(path.join(os.tmpdir(), "lexai-g3-05-skip-"));
  try {
    const outAllInternal = path.join(tmpDir, "out-all-internal");
    assert.throws(
      () =>
        exportDualLayer({
          bundlePaths: [path.join(BUNDLES_DIR, "2026-11-24.json")],
          outDir: outAllInternal,
          isPublic: true,
          skipInternal: true,
          webBaseUrl: H("lexaidaily.pages.dev"),
        }),
      /过滤内部样稿（--skip-internal）后无可导出的公开 DailyBundle/,
    );

    const b24 = JSON.parse(readFileSync(path.join(BUNDLES_DIR, "2026-11-24.json"), "utf8"));
    const pubBundle = structuredClone(b24);
    pubBundle.meta.date = "2026-11-29";
    pubBundle.meta.internal = false;
    delete pubBundle.meta.internal_note;
    pubBundle.meta.web_detail_url = H("lexaidaily.pages.dev", "/d/2026-11-29");
    const pubPath = path.join(tmpDir, "2026-11-29.json");
    writeFileSync(pubPath, `${JSON.stringify(pubBundle, null, 2)}\n`, "utf8");

    const outMixed = path.join(tmpDir, "out-mixed");
    const res = exportDualLayer({
      bundlePaths: [path.join(BUNDLES_DIR, "2026-11-24.json"), pubPath],
      outDir: outMixed,
      isPublic: true,
      skipInternal: true,
      webBaseUrl: H("lexaidaily.pages.dev"),
    });
    assert.deepEqual(
      res.editions.map((e) => e.date),
      ["2026-11-29"],
    );
    const apiIdx = JSON.parse(readFileSync(res.apiIndexPath, "utf8"));
    assert.deepEqual(apiIdx.recent_keys, ["2026-11-29"]);
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});
