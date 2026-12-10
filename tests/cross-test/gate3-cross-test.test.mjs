import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import {
  assertSafeOutDir,
  buildWebSite,
} from "../../scripts/web/build-web.mjs";
import {
  FORBIDDEN_FULLTEXT_KEYS,
  OFFICIAL_CATEGORIES as SKILL_CATEGORIES,
  createApiClient,
  formatMarkdownOutput,
  queryByCategory,
  queryEdition,
  queryItemById,
  queryLatest,
  searchApprovedItems,
  validateBaseUrl,
  validateWebItemUrl,
} from "../../skills/lexaidaily/scripts/query.mjs";
import {
  renderCardHtml,
  renderModalHtml,
  safeExternalHttpsUrl,
} from "../../web/render.mjs";
import {
  buildDetailHref,
  parseRoute,
  resolveRouteTarget,
} from "../../web/router.mjs";
import {
  OFFICIAL_CATEGORIES as WEB_CATEGORIES,
  filterEditionItems,
  searchAcrossEditions,
} from "../../web/search.mjs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, "../..");
const BUNDLES_DIR = path.join(REPO_ROOT, "data", "bundles");
const DUAL_EXPORT_CLI = path.join(REPO_ROOT, "src", "export", "dual-export.mjs");
const BUILD_WEB_CLI = path.join(REPO_ROOT, "scripts", "web", "build-web.mjs");
const SKILL_QUERY_CLI = path.join(
  REPO_ROOT,
  "skills",
  "lexaidaily",
  "scripts",
  "query.mjs",
);

const HTTPS = (host, p = "") => `${"https"}://${host}${p}`;
const HTTP = (host, p = "") => `${"http"}://${host}${p}`;
const PROD_BASE_URL = HTTPS("lexaidaily.pages.dev");
const TRIAL_DATES = ["2026-11-24", "2026-11-25", "2026-11-26"];
const FORBIDDEN_NORMALIZED = new Set(
  FORBIDDEN_FULLTEXT_KEYS.map((k) => k.toLowerCase().replace(/[_-]/g, "")),
);

function sha256File(filePath) {
  return createHash("sha256").update(readFileSync(filePath)).digest("hex");
}

function findForbiddenKeys(value, currentPath = "$", hits = []) {
  if (Array.isArray(value)) {
    value.forEach((v, i) => findForbiddenKeys(v, `${currentPath}[${i}]`, hits));
    return hits;
  }
  if (value !== null && typeof value === "object") {
    for (const [key, val] of Object.entries(value)) {
      const nextPath = `${currentPath}.${key}`;
      if (FORBIDDEN_NORMALIZED.has(key.toLowerCase().replace(/[_-]/g, ""))) {
        hits.push(nextPath);
      }
      findForbiddenKeys(val, nextPath, hits);
    }
  }
  return hits;
}

function isValidPrimaryHttpsUrl(urlStr) {
  try {
    const parsed = new URL(urlStr);
    if (parsed.protocol !== "https:") return false;
    if (parsed.username || parsed.password) return false;
    const host = parsed.hostname.toLowerCase().replace(/\.+$/, "");
    return host !== "aihot.news" && !host.endsWith(".aihot.news");
  } catch {
    return false;
  }
}

function prepareTrialBundlesFixture(tmpRoot) {
  const bundlesOut = path.join(tmpRoot, "trial-bundles");
  mkdirSync(bundlesOut, { recursive: true });
  for (const date of TRIAL_DATES) {
    writeFileSync(
      path.join(bundlesOut, `${date}.json`),
      readFileSync(path.join(BUNDLES_DIR, `${date}.json`), "utf8"),
      "utf8",
    );
  }
  return bundlesOut;
}

function preparePublicBundlesFixture(tmpRoot, { injectMixedStatuses = false } = {}) {
  const bundlesOut = path.join(tmpRoot, "public-bundles");
  mkdirSync(bundlesOut, { recursive: true });
  for (const date of TRIAL_DATES) {
    const parsed = JSON.parse(
      readFileSync(path.join(BUNDLES_DIR, `${date}.json`), "utf8"),
    );
    parsed.meta.internal = false;
    delete parsed.meta.internal_note;
    parsed.meta.web_detail_url = `${PROD_BASE_URL}/d/${date}`;

    if (injectMixedStatuses && date === "2026-11-26") {
      const pendingClone = structuredClone(parsed.items[1]);
      pendingClone.id = "xtest-pending-item";
      pendingClone.review_status = "pending_review";
      pendingClone.headline = false;
      pendingClone.high_risk_legal = false;

      const rejectedClone = structuredClone(parsed.items[2]);
      rejectedClone.id = "xtest-rejected-item";
      rejectedClone.review_status = "rejected";
      rejectedClone.headline = false;
      rejectedClone.high_risk_legal = false;

      parsed.items.push(pendingClone, rejectedClone);
    }

    writeFileSync(
      path.join(bundlesOut, `${date}.json`),
      `${JSON.stringify(parsed, null, 2)}\n`,
      "utf8",
    );
  }
  return bundlesOut;
}

describe("LD-G3-06 Cross-Test Suite 1: --public Export Gate & Static /api/v1/ Isolation", () => {
  it("rejects placeholder, localhost, bare IP, trailing-dot, http, and internal:true bundles in --public mode without leaving output dirs", () => {
    const tmpRoot = mkdtempSync(path.join(os.tmpdir(), "lexai-g3-pub-neg-"));
    try {
      const publicBundles = preparePublicBundlesFixture(tmpRoot);
      const invalidBaseUrls = [
        HTTPS("lexaidaily.example"),
        HTTPS("localhost"),
        HTTPS("lexaidaily.pages.dev."),
        HTTPS(["127", "0", "0", "1"].join(".")),
        HTTPS("[::1]"),
        HTTP("lexaidaily.pages.dev"),
      ];

      for (let i = 0; i < invalidBaseUrls.length; i += 1) {
        const outDir = path.join(tmpRoot, `bad-url-${i}`);
        const proc = spawnSync(
          process.execPath,
          [
            DUAL_EXPORT_CLI,
            "--in-dir",
            publicBundles,
            "--out-dir",
            outDir,
            "--public",
            "--web-base-url",
            invalidBaseUrls[i],
          ],
          { cwd: REPO_ROOT, encoding: "utf8" },
        );
        assert.notEqual(proc.status, 0, `--public 必须拒绝 ${invalidBaseUrls[i]}`);
        assert.equal(existsSync(outDir), false, "被拒绝的 --public 导出不得创建输出目录");
      }

      // Real repository trial bundles carry meta.internal: true and must fail closed under --public
      const internalOut = path.join(tmpRoot, "internal-blocked");
      const internalProc = spawnSync(
        process.execPath,
        [
          DUAL_EXPORT_CLI,
          "--in-dir",
          BUNDLES_DIR,
          "--out-dir",
          internalOut,
          "--public",
          "--web-base-url",
          PROD_BASE_URL,
        ],
        { cwd: REPO_ROOT, encoding: "utf8" },
      );
      assert.notEqual(internalProc.status, 0);
      assert.match(internalProc.stderr, /internal/);
      assert.equal(existsSync(internalOut), false);
    } finally {
      rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it("produces deterministic --public dual outputs and enforces 100% approved-only, zero-fulltext, and primary HTTPS URLs in /api/v1/", () => {
    const tmpRoot = mkdtempSync(path.join(os.tmpdir(), "lexai-g3-pub-ok-"));
    try {
      const mixedBundles = preparePublicBundlesFixture(tmpRoot, {
        injectMixedStatuses: true,
      });
      const outA = path.join(tmpRoot, "out-a");
      const outB = path.join(tmpRoot, "out-b");

      for (const outDir of [outA, outB]) {
        execFileSync(
          process.execPath,
          [
            DUAL_EXPORT_CLI,
            "--in-dir",
            mixedBundles,
            "--out-dir",
            outDir,
            "--public",
            "--web-base-url",
            PROD_BASE_URL,
          ],
          { cwd: REPO_ROOT, encoding: "utf8" },
        );
      }

      assert.equal(
        sha256File(path.join(outA, "manifest.json")),
        sha256File(path.join(outB, "manifest.json")),
      );
      assert.equal(
        sha256File(path.join(outA, "api", "v1", "approved-index.json")),
        sha256File(path.join(outB, "api", "v1", "approved-index.json")),
      );
      assert.equal(
        sha256File(path.join(outA, "web", "editions-index.json")),
        sha256File(path.join(outB, "web", "editions-index.json")),
      );

      const apiRoot = path.join(outA, "api", "v1");
      const approvedIndex = JSON.parse(
        readFileSync(path.join(apiRoot, "approved-index.json"), "utf8"),
      );
      assert.equal(approvedIndex.approved_only, true);
      assert.equal(approvedIndex.api_version, "v1");
      assert.deepEqual(approvedIndex.recent_keys, [
        "2026-11-26",
        "2026-11-25",
        "2026-11-24",
      ]);
      assert.ok(approvedIndex.weekly_archive_keys.includes("2026-W48"));
      assert.deepEqual(findForbiddenKeys(approvedIndex), []);

      // Verify weekly archive items are strictly approved and exclude injected non-approved items
      for (const wk of approvedIndex.weekly_archive_keys) {
        const bucket = approvedIndex.weekly_archives[wk];
        for (const item of bucket.items) {
          assert.equal(item.review_status, "approved");
          assert.notEqual(item.id, "xtest-pending-item");
          assert.notEqual(item.id, "xtest-rejected-item");
          assert.equal(isValidPrimaryHttpsUrl(item.source_url), true);
        }
      }

      let totalApiItems = 0;
      for (const summary of approvedIndex.editions) {
        assert.match(
          summary.endpoint,
          /^\/api\/v1\/editions\/\d{4}-\d{2}-\d{2}\.json$/,
        );
        const edPath = path.join(
          apiRoot,
          "editions",
          `${summary.date}.json`,
        );
        assert.equal(
          sha256File(edPath),
          sha256File(path.join(outB, "api", "v1", "editions", `${summary.date}.json`)),
        );
        const ed = JSON.parse(readFileSync(edPath, "utf8"));
        assert.equal(ed.approved_only, true);
        assert.equal(ed.web_detail_url, `${PROD_BASE_URL}/d/${summary.date}`);
        assert.deepEqual(findForbiddenKeys(ed), []);

        for (const item of ed.items) {
          totalApiItems += 1;
          assert.equal(item.review_status, "approved");
          assert.notEqual(item.id, "xtest-pending-item");
          assert.notEqual(item.id, "xtest-rejected-item");
          assert.equal(isValidPrimaryHttpsUrl(item.source_url), true);
          assert.equal(item.web_item_url, `${PROD_BASE_URL}/d/${summary.date}#${item.id}`);
          assert.equal(typeof item.practice_impact_is_ai_draft, "boolean");
          assert.equal(typeof item.unverified, "boolean");
          assert.equal(typeof item.detail_analysis?.ai_draft, "boolean");
        }
      }
      assert.equal(totalApiItems, 24, "注入的 pending_review/rejected 条目必须被彻底剔除");
    } finally {
      rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});

describe("LD-G3-06 Cross-Test Suite 2: Static Web Build, Routing, Filtering & Search", () => {
  it("deterministically builds dist/ with _redirects, 5 WebPs, editions-index.json & api/v1/, and enforces assertSafeOutDir guardrails", () => {
    const tmpRoot = mkdtempSync(path.join(os.tmpdir(), "lexai-g3-web-"));
    try {
      const trialBundles = prepareTrialBundlesFixture(tmpRoot);
      const distA = path.join(tmpRoot, "dist-a");
      const distB = path.join(tmpRoot, "dist-b");

      for (const distDir of [distA, distB]) {
        execFileSync(
          process.execPath,
          [
            BUILD_WEB_CLI,
            "--in-dir",
            trialBundles,
            "--approved-only",
            "--web-base-url",
            PROD_BASE_URL,
            "--out-dir",
            distDir,
          ],
          { cwd: REPO_ROOT, encoding: "utf8" },
        );
      }

      const manifestA = JSON.parse(
        readFileSync(path.join(distA, "build-manifest.json"), "utf8"),
      );
      const manifestB = JSON.parse(
        readFileSync(path.join(distB, "build-manifest.json"), "utf8"),
      );
      assert.deepEqual(manifestA.hashes, manifestB.hashes);
      assert.equal(manifestA.editions_count, 3);
      assert.ok(manifestA.illustrations.length >= 5, "dist 必须至少包含 5 张 v3.0 栏目基线图");

      assert.equal(
        readFileSync(path.join(distA, "_redirects"), "utf8").trim(),
        "/d/* /index.html 200",
      );

      // assertSafeOutDir blocks repo root, protected dirs, and existing files (package.json)
      assert.throws(() => assertSafeOutDir(REPO_ROOT, REPO_ROOT), /仓库根目录/);
      assert.throws(
        () => assertSafeOutDir(path.join(REPO_ROOT, "package.json"), REPO_ROOT),
        /既有文件或符号链接/,
      );
      const cliGuardProc = spawnSync(
        process.execPath,
        [BUILD_WEB_CLI, "--out-dir", "package.json"],
        { cwd: REPO_ROOT, encoding: "utf8" },
      );
      assert.notEqual(cliGuardProc.status, 0);
      assert.equal(existsSync(path.join(REPO_ROOT, "package.json")), true);

      // Verify --public buildWebSite succeeds against non-internal public fixture
      const pubBundles = preparePublicBundlesFixture(tmpRoot);
      const distPub = path.join(tmpRoot, "dist-pub");
      const pubRes = buildWebSite({
        inDir: pubBundles,
        outDir: distPub,
        isPublic: true,
        webBaseUrl: PROD_BASE_URL,
        repoRoot: REPO_ROOT,
      });
      assert.equal(pubRes.manifest.public_mode, true);
      assert.equal(pubRes.manifest.approved_only, true);
    } finally {
      rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it("verifies 5-category filtering, weekly archive, cross-edition search, deep-link routing & XSS/D-019 rendering on built editions-index.json", () => {
    const tmpRoot = mkdtempSync(path.join(os.tmpdir(), "lexai-g3-web-logic-"));
    try {
      const trialBundles = prepareTrialBundlesFixture(tmpRoot);
      const distDir = path.join(tmpRoot, "dist");
      buildWebSite({
        inDir: trialBundles,
        outDir: distDir,
        approvedOnly: true,
        webBaseUrl: PROD_BASE_URL,
        repoRoot: REPO_ROOT,
      });

      const editionsIndex = JSON.parse(
        readFileSync(path.join(distDir, "data", "editions-index.json"), "utf8"),
      );
      assert.deepEqual(editionsIndex.recent_keys, [
        "2026-11-26",
        "2026-11-25",
        "2026-11-24",
      ]);
      assert.deepEqual(editionsIndex.weekly_archive_keys, ["2026-W48"]);
      assert.equal(editionsIndex.editions["2026-W48"].isWeekly, true);
      assert.equal(editionsIndex.editions["2026-W48"].items.length, 6);

      // 5-category filter on each recent edition
      for (const key of editionsIndex.recent_keys) {
        const items = editionsIndex.editions[key].items;
        let sum = 0;
        for (const cat of WEB_CATEGORIES) {
          const subset = filterEditionItems(items, { category: cat });
          for (const it of subset) assert.equal(it.category, cat);
          sum += subset.length;
        }
        assert.equal(sum, items.length);
        assert.equal(filterEditionItems(items, { category: "全部" }).length, items.length);
      }

      // Cross-edition search prefers daily edition over weekly duplicate for deep-linking
      const searchHit = searchAcrossEditions(editionsIndex, {
        query: "最高法",
        category: "判例与学术",
      });
      assert.ok(searchHit.total >= 1);
      const spcResult = searchHit.results.find((r) => r.item.id === "trial-20261126-01");
      assert.ok(spcResult);
      assert.equal(spcResult.editionKey, "2026-11-26");
      assert.equal(spcResult.isWeekly, false);

      // Routing resolution
      const dailyHit = resolveRouteTarget(
        editionsIndex,
        parseRoute("/d/2026-11-26", "#trial-20261126-01"),
      );
      assert.equal(dailyHit.editionKey, "2026-11-26");
      assert.equal(dailyHit.item?.id, "trial-20261126-01");
      assert.equal(dailyHit.notFoundReason, null);
      assert.equal(
        buildDetailHref("2026-11-26", "trial-20261126-01"),
        "/d/2026-11-26#trial-20261126-01",
      );

      const weeklyHit = resolveRouteTarget(
        editionsIndex,
        parseRoute("/d/2026-W48", "#trial-20261124-01"),
      );
      assert.equal(weeklyHit.editionKey, "2026-W48");
      assert.equal(weeklyHit.item?.id, "trial-20261124-01");

      const invalidFallback = resolveRouteTarget(
        editionsIndex,
        parseRoute("/d/2026-02-31", "#bad"),
      );
      assert.equal(invalidFallback.editionKey, "2026-11-26");
      assert.equal(invalidFallback.item, null);
      assert.match(invalidFallback.notFoundReason, /无效期次/);

      // Render compliance (D-019 card isolation + modal primary source + XSS escape)
      const cardHtml = renderCardHtml(dailyHit.item, "2026-11-26");
      assert.doesNotMatch(cardHtml, /href="https?:\/\//i);
      assert.doesNotMatch(cardHtml, new RegExp(dailyHit.item.practiceImpactBrief.slice(0, 8)));

      const modalHtml = renderModalHtml(
        editionsIndex.editions["2026-11-26"].items[2],
        editionsIndex.editions["2026-11-26"],
      );
      assert.match(modalHtml, /AI 初稿/);
      assert.match(modalHtml, /未核实/);
      assert.match(modalHtml, /href="https:\/\//);

      assert.equal(safeExternalHttpsUrl("javascript:alert(1)"), null);
      assert.equal(safeExternalHttpsUrl(HTTP("example.com", "/1")), null);
      assert.equal(safeExternalHttpsUrl(HTTPS("aihot.news.", "/1")), null);
    } finally {
      rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});

describe("LD-G3-06 Cross-Test Suite 3: LexAIDaily Skill Security, Queries & Provenance", () => {
  it("verifies Skill offline & mocked-remote queries, SSRF/redirect/symlink guards, non-approved rejection, and AI 初稿/unverified preservation", async () => {
    const tmpRoot = mkdtempSync(path.join(os.tmpdir(), "lexai-g3-skill-"));
    try {
      const trialBundles = prepareTrialBundlesFixture(tmpRoot);
      const distDir = path.join(tmpRoot, "dist");
      buildWebSite({
        inDir: trialBundles,
        outDir: distDir,
        approvedOnly: true,
        webBaseUrl: PROD_BASE_URL,
        repoRoot: REPO_ROOT,
      });

      // 1. Offline CLI latest & item
      const latestJson = JSON.parse(
        execFileSync(
          process.execPath,
          [SKILL_QUERY_CLI, "latest", "--local-dir", distDir, "--format", "json"],
          { cwd: REPO_ROOT, encoding: "utf8" },
        ),
      );
      assert.equal(latestJson.approved_only, true);
      assert.equal(latestJson.date, "2026-11-26");
      assert.equal(latestJson.items.length, 8);
      for (const it of latestJson.items) {
        assert.equal(it.review_status, "approved");
        assert.equal(isValidPrimaryHttpsUrl(it.source_url), true);
        assert.ok(it.web_item_url.startsWith(`${PROD_BASE_URL}/d/2026-11-26#`));
      }

      const item3Md = execFileSync(
        process.execPath,
        [
          SKILL_QUERY_CLI,
          "item",
          "--id",
          "trial-20261126-03",
          "--local-dir",
          distDir,
          "--format",
          "markdown",
        ],
        { cwd: REPO_ROOT, encoding: "utf8" },
      );
      assert.match(item3Md, /AI 初稿/);
      assert.match(item3Md, /未核实/);
      assert.match(item3Md, /https:\/\/legora\.com\//);
      assert.match(item3Md, /<https:\/\/lexaidaily\.pages\.dev\/d\/2026-11-26#trial-20261126-03>/);

      // 2. Remote mocked-fetch mode: verify redirect:"error", filter, search, item & 302 block
      const apiRoot = path.join(distDir, "api", "v1");
      const indexPayload = readFileSync(path.join(apiRoot, "approved-index.json"), "utf8");
      const seenInits = [];
      const remoteClient = createApiClient({
        baseUrl: PROD_BASE_URL,
        fetchImpl: async (url, init) => {
          seenInits.push(init);
          const u = new URL(url);
          if (u.pathname === "/api/v1/approved-index.json") {
            return {
              ok: true,
              status: 200,
              headers: new Headers({ "content-type": "application/json" }),
              text: async () => indexPayload,
            };
          }
          const m = u.pathname.match(/^\/api\/v1\/editions\/(\d{4}-\d{2}-\d{2})\.json$/);
          if (m) {
            return {
              ok: true,
              status: 200,
              headers: new Headers({ "content-type": "application/json" }),
              text: async () =>
                readFileSync(path.join(apiRoot, "editions", `${m[1]}.json`), "utf8"),
            };
          }
          return { ok: false, status: 404, text: async () => "" };
        },
      });

      const remoteLatest = await queryLatest(remoteClient);
      assert.equal(remoteLatest.date, "2026-11-26");
      const remoteFilter = await queryByCategory(remoteClient, {
        category: SKILL_CATEGORIES[0],
        scope: "recent",
      });
      assert.ok(remoteFilter.item_count >= 1);
      const remoteSearch = await searchApprovedItems(remoteClient, {
        query: "ICO",
        scope: "all",
      });
      assert.ok(remoteSearch.item_count >= 1);
      const remoteItem = await queryItemById(remoteClient, { id: "trial-20261126-02" });
      assert.equal(remoteItem.item.practice_impact_is_ai_draft, true);
      assert.match(formatMarkdownOutput(remoteItem), /AI 初稿/);
      for (const init of seenInits) {
        assert.equal(init.redirect, "error");
      }

      // 3. SSRF adversarial rejections (0 fetch calls)
      let fetchCalls = 0;
      const spyFetch = async () => {
        fetchCalls += 1;
        return { ok: true, status: 200 };
      };
      for (const badHost of [
        ["127", "0", "0", "1"].join("."),
        "localhost",
        ["169", "254", "169", "254"].join("."),
        ["10", "0", "0", "5"].join("."),
        "[::ffff:127.0.0.1]",
        "dev.local",
        "internal.corp",
        "127.0.0.1.nip.io",
        "aihot.news",
        "lexaidaily.pages.dev.",
      ]) {
        assert.throws(() => validateBaseUrl(HTTPS(badHost)));
        assert.throws(() => createApiClient({ baseUrl: HTTPS(badHost), fetchImpl: spyFetch }));
      }
      assert.equal(fetchCalls, 0);

      const cliSsrf = spawnSync(
        process.execPath,
        [SKILL_QUERY_CLI, "latest", "--base-url", HTTPS(["127", "0", "0", "1"].join(".")), "--timeout-ms", "500"],
        { cwd: REPO_ROOT, encoding: "utf8" },
      );
      assert.equal(cliSsrf.status, 1);
      assert.match(cliSsrf.stderr, /裸 IP/);

      // 4. Redirect 302, web_item_url, non-approved item & symlink escape fail-closed
      const redirClient = createApiClient({
        baseUrl: PROD_BASE_URL,
        fetchImpl: async () => ({ ok: false, status: 302, text: async () => "" }),
      });
      await assert.rejects(() => queryLatest(redirClient), /重定向/);

      assert.equal(validateWebItemUrl("javascript:alert(1)").valid, false);
      assert.equal(validateWebItemUrl(HTTP("lexaidaily.pages.dev", "/d/1")).valid, false);
      assert.equal(validateWebItemUrl(HTTPS("aihot.news.", "/d/1")).valid, false);
      assert.equal(validateWebItemUrl(HTTPS("localhost", "/d/1")).valid, false);

      const ed26Path = path.join(apiRoot, "editions", "2026-11-26.json");
      const ed26Orig = JSON.parse(readFileSync(ed26Path, "utf8"));
      ed26Orig.items[0].review_status = "pending_review";
      writeFileSync(ed26Path, JSON.stringify(ed26Orig, null, 2), "utf8");
      const localClient = createApiClient({ localDir: distDir });
      await assert.rejects(() => queryEdition(localClient, "2026-11-26"), /非 approved/);

      symlinkSync(
        path.join(REPO_ROOT, "package.json"),
        path.join(apiRoot, "editions", "2026-11-29.json"),
      );
      await assert.rejects(() => queryEdition(localClient, "2026-11-29"), /拒绝符号链接/);
    } finally {
      rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});

describe("LD-G3-06 Cross-Test Suite 4: Zero New Dependencies & THIRD_PARTY_NOTICES Alignment", () => {
  it("confirms package.json, package-lock.json, and THIRD_PARTY_NOTICES.md remain aligned with 8 approved direct dependencies and zero Gate 3 additions", () => {
    const pkg = JSON.parse(readFileSync(path.join(REPO_ROOT, "package.json"), "utf8"));
    const lock = JSON.parse(readFileSync(path.join(REPO_ROOT, "package-lock.json"), "utf8"));
    const notices = readFileSync(path.join(REPO_ROOT, "THIRD_PARTY_NOTICES.md"), "utf8");

    const expectedDeps = {
      "@mozilla/readability": "0.6.0",
      ajv: "8.20.0",
      "ajv-formats": "3.0.1",
      "js-yaml": "5.5.0",
      juice: "12.2.6",
      linkedom: "0.18.15",
      "normalize-url": "10.0.0",
      "rss-parser": "3.13.0",
    };

    assert.deepEqual(pkg.dependencies, expectedDeps);
    assert.equal(pkg.devDependencies, undefined);
    assert.equal(pkg.optionalDependencies, undefined);
    assert.deepEqual(lock.packages?.[""]?.dependencies, expectedDeps);
    const installedLockPackages = Object.keys(lock.packages || {}).filter((k) => k !== "");
    assert.equal(installedLockPackages.length, 71);

    for (const [depName, depVer] of Object.entries(expectedDeps)) {
      assert.ok(notices.includes(depName), `THIRD_PARTY_NOTICES.md 缺少登记依赖：${depName}`);
      assert.ok(notices.includes(depVer), `THIRD_PARTY_NOTICES.md 缺少依赖版本：${depName}@${depVer}`);
    }

    // Confirm Gate 3 runtime modules stay zero-external-dep (only node:* or relative imports)
    const runtimeModules = [
      path.join(REPO_ROOT, "skills", "lexaidaily", "scripts", "query.mjs"),
      ...readdirSync(path.join(REPO_ROOT, "web"))
        .filter((f) => f.endsWith(".mjs"))
        .map((f) => path.join(REPO_ROOT, "web", f)),
      path.join(REPO_ROOT, "scripts", "web", "build-web.mjs"),
    ];
    for (const modPath of runtimeModules) {
      const code = readFileSync(modPath, "utf8");
      const imports = [...code.matchAll(/\bfrom\s+["']([^"']+)["']/g)].map((m) => m[1]);
      for (const spec of imports) {
        const isSafe =
          spec.startsWith("node:") ||
          spec.startsWith("./") ||
          spec === "../../src/export/dual-export.mjs";
        assert.equal(isSafe, true, `${modPath} 不得引入未授权外部依赖：${spec}`);
      }
    }
  });
});
