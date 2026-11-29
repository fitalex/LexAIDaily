import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { exportDualLayer } from "../../src/export/dual-export.mjs";
import {
  OFFICIAL_CATEGORIES,
  createApiClient,
  formatMarkdownOutput,
  parseCliArgs,
  queryByCategory,
  queryEdition,
  queryItemById,
  queryLatest,
  searchApprovedItems,
  validateAndNormalizeItem,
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

test("SKILL.md 符合通用技能包结构与只读合规边界声明", () => {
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
  assert.match(body, /read-only|只读/i);
});

test("本地离线模式：latest / edition / filter / search / item 全链路通过", async () => {
  const tmpDir = exportSampleApiToTemp();
  try {
    const client = createApiClient({ localDir: tmpDir });

    // 1. latest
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

    // 2. edition
    const ed24 = await queryEdition(client, "2026-11-24");
    assert.equal(ed24.date, "2026-11-24");
    assert.ok(ed24.items.length > 0);

    // 3. filter across all 5 official categories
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

    // 4. search across recent + weekly archives
    const firstWord = latest.items[0].title.slice(0, 4);
    const searchRes = await searchApprovedItems(client, { query: firstWord, scope: "all" });
    assert.ok(searchRes.item_count >= 1);
    assert.ok(searchRes.items.some((i) => i.id === latest.items[0].id));

    // 5. item detail & markdown formatting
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

test("越权与合规 fail-closed：拦截 pending_review / rejected / 禁用全文字段 / 非法原链 / 路径遍历", async () => {
  const tmpDir = exportSampleApiToTemp();
  try {
    const apiRoot = path.join(tmpDir, "api", "v1");
    const edPath = path.join(apiRoot, "editions", "2026-11-26.json");
    const original = JSON.parse(readFileSync(edPath, "utf8"));

    // 1. pending_review item must throw
    const pendingPayload = structuredClone(original);
    pendingPayload.items[0].review_status = "pending_review";
    writeFileSync(edPath, JSON.stringify(pendingPayload, null, 2), "utf8");
    const client = createApiClient({ localDir: tmpDir });
    await assert.rejects(() => queryEdition(client, "2026-11-26"), /非 approved/);

    // 2. rejected item must throw
    const rejectedPayload = structuredClone(original);
    rejectedPayload.items[0].review_status = "rejected";
    writeFileSync(edPath, JSON.stringify(rejectedPayload, null, 2), "utf8");
    await assert.rejects(() => queryEdition(client, "2026-11-26"), /非 approved/);

    // 3. forbidden fulltext key (including camelCase/hyphen variants) must throw
    for (const badKey of ["raw_text", "fullText", "body-html", "article_body"]) {
      const badPayload = structuredClone(original);
      badPayload.items[0][badKey] = "leaked article body";
      writeFileSync(edPath, JSON.stringify(badPayload, null, 2), "utf8");
      await assert.rejects(() => queryEdition(client, "2026-11-26"), /禁用全文字段/);
    }

    // 4. approved_only !== true must throw
    const unflagged = structuredClone(original);
    unflagged.approved_only = false;
    writeFileSync(edPath, JSON.stringify(unflagged, null, 2), "utf8");
    await assert.rejects(() => queryEdition(client, "2026-11-26"), /approved_only/);

    // 5. discovery-only host (including trailing dot) & non-https source_url must throw
    for (const badUrl of [
      HTTP("court.gov.cn", "/notice/1"),
      HTTPS("aihot.news", "/item/1"),
      HTTPS("aihot.news.", "/item/1"),
      HTTPS("sub.aihot.news.", "/item/1"),
    ]) {
      const badUrlPayload = structuredClone(original);
      badUrlPayload.items[0].source_url = badUrl;
      writeFileSync(edPath, JSON.stringify(badUrlPayload, null, 2), "utf8");
      await assert.rejects(() => queryEdition(client, "2026-11-26"), /非法一手原链/);
    }

    // 6. invalid traversal date must throw
    writeFileSync(edPath, JSON.stringify(original, null, 2), "utf8");
    const badDate = ["..", "..", "package"].join("/");
    await assert.rejects(() => queryEdition(client, badDate), /非法日期格式/);
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("远程 fetch 模式：正常响应、HTTP 错误、网络异常与恶意 endpoint 路径防护", async () => {
  const tmpDir = exportSampleApiToTemp();
  try {
    const apiRoot = path.join(tmpDir, "api", "v1");
    const indexJson = JSON.parse(readFileSync(path.join(apiRoot, "approved-index.json"), "utf8"));
    const ed26Json = JSON.parse(
      readFileSync(path.join(apiRoot, "editions", "2026-11-26.json"), "utf8"),
    );

    const mockFetch = async (url) => {
      if (url.endsWith("/api/v1/approved-index.json")) {
        return { ok: true, status: 200, json: async () => indexJson };
      }
      if (url.endsWith("/api/v1/editions/2026-11-26.json")) {
        return { ok: true, status: 200, json: async () => ed26Json };
      }
      return { ok: false, status: 404, json: async () => ({}) };
    };

    const client = createApiClient({
      baseUrl: HTTPS("lexaidaily.pages.dev"),
      fetchImpl: mockFetch,
    });
    const latest = await queryLatest(client);
    assert.equal(latest.date, "2026-11-26");
    assert.equal(latest.items.length, ed26Json.items.length);

    // HTTP 500 error
    const failClient = createApiClient({
      baseUrl: HTTPS("lexaidaily.pages.dev"),
      fetchImpl: async () => ({ ok: false, status: 500, json: async () => ({}) }),
    });
    await assert.rejects(() => queryLatest(failClient), /HTTP 500/);

    // Network rejection
    const netErrClient = createApiClient({
      baseUrl: HTTPS("lexaidaily.pages.dev"),
      fetchImpl: async () => {
        throw new Error("ECONNREFUSED");
      },
    });
    await assert.rejects(() => queryLatest(netErrClient), /网络或超时/);

    // Poisoned endpoint path in approved-index.json
    const poisonedIndex = structuredClone(indexJson);
    poisonedIndex.editions[0].endpoint = HTTPS("evil.invalid", "/steal.json");
    const poisonedClient = createApiClient({
      baseUrl: HTTPS("lexaidaily.pages.dev"),
      fetchImpl: async () => ({ ok: true, status: 200, json: async () => poisonedIndex }),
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

test("AI 初稿与 unverified 标识默认安全透传", () => {
  const sample = {
    id: "item-test-01",
    category: "监管与合规",
    region: "cn",
    source_id: "cn-cac-ai",
    source_name: "网信办",
    source_domain: "cac.gov.cn",
    source_url: HTTPS("cac.gov.cn", "/2026/notice.html"),
    published_at: "2026-11-26",
    title: "测试条目",
    summary: "测试摘要",
    practice_impact_brief: "测试实务影响",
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
  assert.equal(normalized.practice_impact_is_ai_draft, true, "缺省时默认保留 AI 初稿标识");
  assert.equal(normalized.detail_analysis.ai_draft, true, "detail_analysis 缺省时默认保留 AI 初稿标识");
  assert.equal(normalized.unverified, true);
  assert.equal(normalized.unverified_reason, "待二次核验");

  const args = parseCliArgs(["search", "--q", "合规", "--scope", "weekly", "--format", "markdown"]);
  assert.equal(args.command, "search");
  assert.equal(args.q, "合规");
  assert.equal(args.scope, "weekly");
  assert.equal(args.format, "markdown");
});
