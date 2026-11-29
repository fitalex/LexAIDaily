import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { exportDualLayer } from "../../src/export/dual-export.mjs";
import {
  FORBIDDEN_FULLTEXT_KEYS,
  OFFICIAL_CATEGORIES,
  createApiClient,
  escapeMarkdownInline,
  formatMarkdownOutput,
  parseCliArgs,
  queryByCategory,
  queryEdition,
  queryItemById,
  queryLatest,
  searchApprovedItems,
  validateAndNormalizeItem,
  validateBaseUrl,
} from "../../skills/lexaidaily/scripts/query.mjs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, "../..");
const BUNDLES_DIR = path.join(REPO_ROOT, "data", "bundles");
const QUERY_SCRIPT = path.join(REPO_ROOT, "skills", "lexaidaily", "scripts", "query.mjs");
const SKILL_MD_PATH = path.join(REPO_ROOT, "skills", "lexaidaily", "SKILL.md");

const HTTPS = (host, p = "") => `${"https"}://${host}${p}`;
const HTTP = (host, p = "") => `${"http"}://${host}${p}`;

function exportSampleApiToTemp() {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), "lexai-skill-test-"));
  const bundlePaths = [
    path.join(BUNDLES_DIR, "2026-11-24.json"),
    path.join(BUNDLES_DIR, "2026-11-25.json"),
    path.join(BUNDLES_DIR, "2026-11-26.json"),
  ];
  exportDualLayer({
    bundlePaths,
    outDir: tmpDir,
    approvedOnly: true,
    webBaseUrl: HTTPS("lexaidaily.pages.dev"),
    repoRoot: REPO_ROOT,
  });
  return tmpDir;
}

test("SKILL.md 符合通用技能包结构与只读/SSRF 合规边界声明", () => {
  const raw = readFileSync(SKILL_MD_PATH, "utf8");
  const fmMatch = raw.match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/);
  assert.ok(fmMatch, "SKILL.md 必须包含合法 YAML frontmatter");
  const frontmatter = fmMatch[1];
  const body = fmMatch[2];

  assert.match(frontmatter, /^name:\s*lexaidaily\s*$/m);
  const descMatch = frontmatter.match(/^description:\s*(.+)$/m);
  assert.ok(descMatch, "frontmatter 必须包含 description");
  assert.ok(descMatch[1].length <= 1024, "description 长度必须 <= 1024 字符");

  const bodyLines = body.split(/\r?\n/).length;
  assert.ok(bodyLines < 500, `SKILL.md 正文行数应 < 500（当前 ${bodyLines}）`);
  assert.match(body, /approved-index\.json/);
  assert.match(body, /AI 初稿/);
  assert.match(body, /unverified/);
  assert.match(body, /SSRF/);
  assert.match(body, /redirect/);
});

test("本地离线模式：latest / edition / filter / search / item 全链路通过", async () => {
  const tmpDir = exportSampleApiToTemp();
  try {
    const client = createApiClient({ localDir: tmpDir });

    const latest = await queryLatest(client);
    assert.equal(latest.approved_only, true);
    assert.equal(latest.date, "2026-11-26");
    assert.ok(latest.items.length > 0);
    for (const item of latest.items) {
      assert.equal(item.review_status, "approved");
      assert.match(item.source_url, /^https:\/\//);
      assert.equal(typeof item.practice_impact_is_ai_draft, "boolean");
      assert.equal(typeof item.unverified, "boolean");
      assert.ok(item.web_item_url.startsWith(HTTPS("lexaidaily.pages.dev", "/d/2026-11-26#")));
    }

    const ed24 = await queryEdition(client, "2026-11-24");
    assert.equal(ed24.date, "2026-11-24");
    assert.ok(ed24.items.length > 0);

    let totalCategorized = 0;
    for (const cat of OFFICIAL_CATEGORIES) {
      const res = await queryByCategory(client, { category: cat, scope: "all" });
      assert.equal(res.approved_only, true);
      for (const it of res.items) {
        assert.equal(it.category, cat);
        assert.equal(it.review_status, "approved");
      }
      totalCategorized += res.item_count;
    }
    assert.ok(totalCategorized > 0, "五大分类合计应命中真实试运行条目");

    await assert.rejects(
      () => queryByCategory(client, { category: "非官方分类" }),
      /未知分类/,
    );

    const firstWord = latest.items[0].title.slice(0, 4);
    const searchRes = await searchApprovedItems(client, { query: firstWord, scope: "all" });
    assert.ok(searchRes.item_count >= 1);
    assert.ok(searchRes.items.some((i) => i.id === latest.items[0].id));

    const targetId = latest.items[0].id;
    const itemRes = await queryItemById(client, { id: targetId });
    assert.equal(itemRes.item.id, targetId);
    assert.ok(Array.isArray(itemRes.item.detail_analysis.key_points));
    assert.ok(itemRes.item.detail_analysis.legal_commentary.length > 0);

    const md = formatMarkdownOutput(itemRes);
    assert.match(md, new RegExp(targetId));
    assert.match(md, /一手信源/);
    assert.match(md, /深度解析/);
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("CLI 端到端调用（--local-dir + --format markdown / json）", () => {
  const tmpDir = exportSampleApiToTemp();
  try {
    const outJson = execFileSync(
      process.execPath,
      [QUERY_SCRIPT, "latest", "--local-dir", tmpDir, "--format", "json"],
      { encoding: "utf8" },
    );
    const parsed = JSON.parse(outJson);
    assert.equal(parsed.approved_only, true);
    assert.equal(parsed.date, "2026-11-26");

    const outMd = execFileSync(
      process.execPath,
      [QUERY_SCRIPT, "latest", "--local-dir", tmpDir, "--format", "markdown"],
      { encoding: "utf8" },
    );
    assert.match(outMd, /LexAIDaily 2026-11-26/);
    assert.match(outMd, /^## /m);
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("S1-1 对抗测试：--base-url 拦截全部私网/回环/元数据/内网/占位/aihot 主机且零 fetch 发出", () => {
  const ssrfHosts = [
    ["127", "0", "0", "1"].join("."),
    "localhost",
    ["169", "254", "169", "254"].join("."),
    ["10", "0", "0", "5"].join("."),
    ["192", "168", "1", "1"].join("."),
    "[::ffff:127.0.0.1]",
    "[::1]",
    "dev.local",
    "staging.test",
    "internal.corp",
    "metadata.google.internal",
    "metadata",
    "127.0.0.1.nip.io",
    "example.com",
    "lexaidaily.example",
    "lexaidaily.pages.dev.",
    "aihot.news",
    "sub.aihot.news",
  ];

  let fetchCalls = 0;
  const spyFetch = async () => {
    fetchCalls += 1;
    return { ok: true, status: 200, json: async () => ({}) };
  };

  for (const host of ssrfHosts) {
    const url = HTTPS(host);
    assert.throws(() => validateBaseUrl(url), /禁止使用|禁止指向|缺少/, `应拒绝 ${host}`);
    assert.throws(() => createApiClient({ baseUrl: url, fetchImpl: spyFetch }), /禁止/);
  }
  assert.equal(fetchCalls, 0, "非法 baseUrl 绝不能触发任何 fetch 请求");
});

test("越权与合规 fail-closed：拦截 pending/rejected、全 7 禁字段、weekly 泄漏、原链/web_item_url 与符号链接逃逸", async () => {
  const tmpDir = exportSampleApiToTemp();
  try {
    const apiRoot = path.join(tmpDir, "api", "v1");
    const indexPath = path.join(apiRoot, "approved-index.json");
    const edPath = path.join(apiRoot, "editions", "2026-11-26.json");
    const originalIndex = JSON.parse(readFileSync(indexPath, "utf8"));
    const original = JSON.parse(readFileSync(edPath, "utf8"));

    // 1. pending_review & rejected
    for (const badStatus of ["pending_review", "rejected"]) {
      const p = structuredClone(original);
      p.items[0].review_status = badStatus;
      writeFileSync(edPath, JSON.stringify(p, null, 2), "utf8");
      const client = createApiClient({ localDir: tmpDir });
      await assert.rejects(() => queryEdition(client, "2026-11-26"), /非 approved/);
    }

    // 2. All 7 forbidden fulltext keys + camelCase/hyphen variants
    for (const badKey of [...FORBIDDEN_FULLTEXT_KEYS, "fullText", "body-html"]) {
      const badPayload = structuredClone(original);
      badPayload.items[0][badKey] = "leaked body";
      writeFileSync(edPath, JSON.stringify(badPayload, null, 2), "utf8");
      const client = createApiClient({ localDir: tmpDir });
      await assert.rejects(() => queryEdition(client, "2026-11-26"), /禁用全文字段/);
    }

    // 3. approved_only !== true
    const unflagged = structuredClone(original);
    unflagged.approved_only = false;
    writeFileSync(edPath, JSON.stringify(unflagged, null, 2), "utf8");
    const client = createApiClient({ localDir: tmpDir });
    await assert.rejects(() => queryEdition(client, "2026-11-26"), /approved_only/);

    // 4. discovery-only host (trailing dot), http://, userinfo source_url
    for (const badUrl of [
      HTTP("court.gov.cn", "/notice/1"),
      HTTPS("aihot.news", "/item/1"),
      HTTPS("aihot.news.", "/item/1"),
      HTTPS("sub.aihot.news.", "/item/1"),
      `${"https"}://user:pass@court.gov.cn/notice/1`,
    ]) {
      const badUrlPayload = structuredClone(original);
      badUrlPayload.items[0].source_url = badUrl;
      writeFileSync(edPath, JSON.stringify(badUrlPayload, null, 2), "utf8");
      await assert.rejects(() => queryEdition(client, "2026-11-26"), /非法一手原链/);
    }

    // 5. S2-1: unsafe web_item_url rejected
    for (const badWebUrl of [
      "javascript:alert(1)",
      HTTP("lexaidaily.pages.dev", "/d/2026-11-26#1"),
      HTTPS("aihot.news.", "/d/2026-11-26#1"),
      HTTPS("localhost", "/d/2026-11-26#1"),
    ]) {
      const badWebPayload = structuredClone(original);
      badWebPayload.items[0].web_item_url = badWebUrl;
      writeFileSync(edPath, JSON.stringify(badWebPayload, null, 2), "utf8");
      await assert.rejects(() => queryEdition(client, "2026-11-26"), /非法 web_item_url/);
    }

    // 6. Weekly archive containing pending_review rejected
    writeFileSync(edPath, JSON.stringify(original, null, 2), "utf8");
    const badWeeklyIndex = structuredClone(originalIndex);
    const firstWk = Object.keys(badWeeklyIndex.weekly_archives)[0];
    badWeeklyIndex.weekly_archives[firstWk].items[0].review_status = "pending_review";
    writeFileSync(indexPath, JSON.stringify(badWeeklyIndex, null, 2), "utf8");
    await assert.rejects(() => queryLatest(client), /非 approved/);
    writeFileSync(indexPath, JSON.stringify(originalIndex, null, 2), "utf8");

    // 7. Path traversal date & S3-6 symlink escape rejected
    const badDate = ["..", "..", "package"].join("/");
    await assert.rejects(() => queryEdition(client, badDate), /非法日期格式/);

    const symlinkDatePath = path.join(apiRoot, "editions", "2026-11-27.json");
    symlinkSync(path.join(REPO_ROOT, "package.json"), symlinkDatePath);
    await assert.rejects(() => queryEdition(client, "2026-11-27"), /拒绝符号链接/);
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("远程 fetch 模式：强制 redirect:error、拦截 3xx/非 JSON/超大响应与恶意 endpoint", async () => {
  const tmpDir = exportSampleApiToTemp();
  try {
    const apiRoot = path.join(tmpDir, "api", "v1");
    const indexJson = JSON.parse(readFileSync(path.join(apiRoot, "approved-index.json"), "utf8"));
    const ed26Json = JSON.parse(
      readFileSync(path.join(apiRoot, "editions", "2026-11-26.json"), "utf8"),
    );

    const seenInits = [];
    const mockFetch = async (url, init) => {
      seenInits.push(init);
      if (url.endsWith("/api/v1/approved-index.json")) {
        return {
          ok: true,
          status: 200,
          headers: new Headers({ "content-type": "application/json; charset=utf-8" }),
          text: async () => JSON.stringify(indexJson),
        };
      }
      if (url.endsWith("/api/v1/editions/2026-11-26.json")) {
        return {
          ok: true,
          status: 200,
          headers: new Headers({ "content-type": "application/json" }),
          text: async () => JSON.stringify(ed26Json),
        };
      }
      return { ok: false, status: 404, text: async () => "{}" };
    };

    const client = createApiClient({
      baseUrl: HTTPS("lexaidaily.pages.dev"),
      fetchImpl: mockFetch,
    });
    const latest = await queryLatest(client);
    assert.equal(latest.date, "2026-11-26");
    assert.ok(seenInits.length >= 2);
    for (const init of seenInits) {
      assert.equal(init.redirect, "error", "远程 fetch 必须显式设置 redirect: error");
    }

    // 302 redirect response rejected
    const redirClient = createApiClient({
      baseUrl: HTTPS("lexaidaily.pages.dev"),
      fetchImpl: async () => ({ ok: false, status: 302, text: async () => "" }),
    });
    await assert.rejects(() => queryLatest(redirClient), /重定向/);

    // Non-JSON Content-Type rejected
    const htmlClient = createApiClient({
      baseUrl: HTTPS("lexaidaily.pages.dev"),
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        headers: new Headers({ "content-type": "text/html" }),
        text: async () => "<html></html>",
      }),
    });
    await assert.rejects(() => queryLatest(htmlClient), /非 JSON Content-Type/);

    // Oversized body rejected
    const bigClient = createApiClient({
      baseUrl: HTTPS("lexaidaily.pages.dev"),
      maxBytes: 64,
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        headers: new Headers({ "content-type": "application/json" }),
        text: async () => JSON.stringify(indexJson),
      }),
    });
    await assert.rejects(() => queryLatest(bigClient), /超出上限/);

    // HTTP 500 & network rejection
    const failClient = createApiClient({
      baseUrl: HTTPS("lexaidaily.pages.dev"),
      fetchImpl: async () => ({ ok: false, status: 500, text: async () => "" }),
    });
    await assert.rejects(() => queryLatest(failClient), /HTTP 500/);

    const netErrClient = createApiClient({
      baseUrl: HTTPS("lexaidaily.pages.dev"),
      fetchImpl: async () => {
        throw new Error("ECONNREFUSED");
      },
    });
    await assert.rejects(() => queryLatest(netErrClient), /网络、超时或重定向被拦截/);

    // Poisoned endpoint path in approved-index.json
    const poisonedIndex = structuredClone(indexJson);
    poisonedIndex.editions[0].endpoint = HTTPS("evil.invalid", "/steal.json");
    const poisonedClient = createApiClient({
      baseUrl: HTTPS("lexaidaily.pages.dev"),
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        headers: new Headers({ "content-type": "application/json" }),
        text: async () => JSON.stringify(poisonedIndex),
      }),
    });
    await assert.rejects(() => queryLatest(poisonedClient), /非法端点路径/);

    // Non-https base-url rejected
    assert.throws(
      () => createApiClient({ baseUrl: HTTP("lexaidaily.pages.dev"), fetchImpl: mockFetch }),
      /仅允许 https/,
    );
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("S3-1/S3-2：严格字段校验、AI 初稿/unverified 透传与 Markdown 注入转义", () => {
  // Missing id / invalid category / missing detail_analysis fail-closed
  assert.throws(
    () =>
      validateAndNormalizeItem({
        review_status: "approved",
        source_url: HTTPS("cac.gov.cn", "/1"),
      }),
    /缺少非空 id/,
  );
  assert.throws(
    () =>
      validateAndNormalizeItem({
        id: "x-1",
        category: "非法分类",
        review_status: "approved",
        source_url: HTTPS("cac.gov.cn", "/1"),
        detail_analysis: { key_points: ["a"] },
      }),
    /非法分类/,
  );
  assert.throws(
    () =>
      validateAndNormalizeItem({
        id: "x-1",
        category: "监管与合规",
        review_status: "approved",
        source_url: HTTPS("cac.gov.cn", "/1"),
      }),
    /detail_analysis/,
  );

  // Markdown injection escaping + default AI draft preservation
  const sample = {
    id: "item-test-01",
    category: "监管与合规",
    region: "cn",
    source_id: "cn-cac-ai",
    source_name: "网信办[evil](https://evil.example)",
    source_domain: "cac.gov.cn",
    source_url: HTTPS("cac.gov.cn", "/2026/notice.html"),
    web_item_url: HTTPS("lexaidaily.pages.dev", "/d/2026-11-26#item-test-01"),
    published_at: "2026-11-26",
    title: "标题\n### 注入标题 <script>alert(1)</script>",
    summary: "摘要内容",
    practice_impact_brief: "实务影响",
    fact_tier: "official_data",
    unverified: true,
    unverified_reason: "待二次核验",
    review_status: "approved",
    detail_analysis: {
      key_points: ["要点一"],
      evidence_quotes: [{ text: "引文一" }],
      legal_commentary: "评述内容",
    },
  };
  const normalized = validateAndNormalizeItem(sample);
  assert.equal(normalized.practice_impact_is_ai_draft, true);
  assert.equal(normalized.detail_analysis.ai_draft, true);
  assert.equal(normalized.unverified, true);
  assert.equal(normalized.unverified_reason, "待二次核验");

  const md = formatMarkdownOutput({ command: "item", item: normalized });
  assert.doesNotMatch(md, /<script>/i);
  assert.doesNotMatch(md, /^### 注入标题/m);
  assert.match(md, /\\\[evil\\\]/);
  assert.equal(escapeMarkdownInline("a\nb*c*"), "a b\\*c\\*");

  const args = parseCliArgs(["search", "--q", "合规", "--scope", "weekly", "--format", "markdown"]);
  assert.equal(args.command, "search");
  assert.equal(args.q, "合规");
  assert.equal(args.scope, "weekly");
  assert.equal(args.format, "markdown");
});
