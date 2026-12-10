import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { load as parseYaml } from "js-yaml";

import { approveDailyEdition } from "../../scripts/ops/approve-daily.mjs";
import { renderAutomationConfigs, validateSidecarConfig } from "../../scripts/ops/automations.mjs";
import { selectItemsForDailyVisuals } from "../../scripts/ops/daily-visuals.mjs";
import { baselineWebUrl } from "../../scripts/ops/illustration-v3.mjs";
import { writeRawCache } from "../../src/collectors/shared/cache.mjs";
import { runRegionalCollector } from "../../src/collectors/shared/collector-runner.mjs";
import { extractLinksFromListHtml, isBoilerplateListLink } from "../../src/collectors/shared/extractor.mjs";
import { evaluateLegalRelevance } from "../../src/collectors/shared/noise-filter.mjs";
import { validateAllPublicOutputs, validateDailyBundle } from "../../src/contracts/validate.mjs";
import { exportDualLayer } from "../../src/export/dual-export.mjs";
import {
  runCuratePipeline,
  selectClustersForCuration,
} from "../../src/pipeline/merge-and-curate/index.mjs";
import {
  buildWechatTopicPool,
  isInferredPublishDate,
} from "../../src/pipeline/merge-and-curate/topic-pool.mjs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, "../..");

function makeCandidateFixture(overrides = {}) {
  const id = overrides.id || "global-lawsites-blog-abc12345";
  return {
    id,
    region: "global",
    source_id: "lawsites-blog",
    source_name: "LawSites",
    source_domain: "www.lawnext.com",
    source_url: `https://www.lawnext.com/2026/12/${id}.html`,
    published_at: "2026-12-09",
    collected_at: "2026-12-10T00:17:00Z",
    category: "实务与工具",
    title: `法律 AI 实务工作流基准评测动态样例 ${id}`,
    summary: "发布面向律所合同审查与判例核验的最新法律 AI 实务评测结果，披露准确率与合规留痕指标。",
    practice_impact_brief: "律所可对照评测指标验证合同审查工作流选型与复核SOP。",
    practice_impact_is_ai_draft: true,
    fact_tier: "market_opinion",
    unverified: true,
    needs_human_check: false,
    high_risk_legal: false,
    headline: false,
    review_status: "pending_review",
    ...overrides,
  };
}

describe("LD-G4-09 D01: Content-Container Extraction, Boilerplate Blocking & Tiered AI Relevance", () => {
  it("prioritizes <main>/<article> links over <header>/<nav> and blocks EU locale duplicates & corporate nav paths", () => {
    const euBase = "https://digital-strategy.ec.europa.eu/en/policies/ai-office";
    const html = `
      <html>
        <body>
          <header>
            <div class="language-switcher">
              <a href="/bg/policies/ai-office">Европейска служба по ИИ</a>
              <a href="/es/policies/ai-office">Oficina Europea de IA</a>
              <a href="/cs/policies/ai-office">Evropský úřad pro umělou inteligenci</a>
              <a href="/da/policies/ai-office">Det Europæiske Kontor for Kunstig Intelligens</a>
              <a href="/de/policies/ai-office">Europäisches Amt für künstliche Intelligenz</a>
              <a href="/et/policies/ai-office">Euroopa tehisintellektiamet</a>
              <a href="/el/policies/ai-office">Ευρωπαϊκή Υπηρεσία ΤΝ</a>
              <a href="/fr/policies/ai-office">Bureau européen de l’IA</a>
            </div>
            <nav>
              <a href="/en/about">About European Digital Strategy</a>
              <a href="/en/contact">Contact the Directorate</a>
            </nav>
          </header>
          <main>
            <article>
              <a href="/en/news/eu-ai-office-publishes-gpai-code-draft-2026">EU AI Office Publishes Second Draft of GPAI Code of Practice</a>
              <a href="/en/library/ai-act-article-27-fria-template">AI Act Article 27 Fundamental Rights Impact Assessment Template</a>
            </article>
          </main>
        </body>
      </html>
    `;

    const links = extractLinksFromListHtml(html, euBase, "digital-strategy.ec.europa.eu", 8);
    assert.equal(links.length, 2);
    assert.equal(
      links[0].canonicalUrl,
      "https://digital-strategy.ec.europa.eu/en/news/eu-ai-office-publishes-gpai-code-draft-2026",
    );
    assert.equal(
      links[1].canonicalUrl,
      "https://digital-strategy.ec.europa.eu/en/library/ai-act-article-27-fria-template",
    );

    // Real-world observed junk URLs from PR #121
    assert.equal(isBoilerplateListLink("https://ico.org.uk/for-the-public", "For the public"), true);
    assert.equal(isBoilerplateListLink("https://ico.org.uk/make-a-complaint", "Make a complaint"), true);
    assert.equal(
      isBoilerplateListLink("https://ico.org.uk/about-the-ico/media-centre", "Media centre"),
      true,
    );
    assert.equal(
      isBoilerplateListLink(
        "https://ico.org.uk/about-the-ico/media-centre/news-and-blogs/2026/12/agentic-ai-guidance/",
        "ICO issues new data protection guidance on agentic AI",
      ),
      false,
    );
    assert.equal(
      isBoilerplateListLink("https://www.chinalawinsight.com/about", "About King & Wood"),
      true,
    );
    assert.equal(
      isBoilerplateListLink("https://www.hankunlaw.com/portal/article/index/cid/1/id/59.html", "文化传媒娱乐"),
      true,
    );
    assert.equal(isBoilerplateListLink("https://docs.bigmodel.cn/llms.txt", "/llms.txt"), true);
  });

  it("enforces AI signal on law-firm/court sources and strips insurance 'Additional Insured (the AI endorsement)' false positives", () => {
    // Non-AI general legal articles from law firms must be rejected
    assert.equal(
      evaluateLegalRelevance({
        sourceId: "cn-hankun-insights",
        sourceType: "law_firm_practice",
        title: "12月1日起，个人境外投资“ODI”新规施行",
        text: "本文梳理跨境外汇登记与税务合规流程要点。",
      }).kept,
      false,
    );

    // Law firm article discussing AI/LLM compliance must be kept
    assert.equal(
      evaluateLegalRelevance({
        sourceId: "cn-hankun-insights",
        sourceType: "law_firm_practice",
        title: "企业部署开源大模型的版权与算法备案合规清单",
        text: "针对生成式人工智能服务安全评估与训练数据合规进行拆解。",
      }).kept,
      true,
    );

    // CourtListener insurance "Additional Insured (the AI endorsement)" false positive must be rejected
    assert.equal(
      evaluateLegalRelevance({
        sourceId: "us-courtlistener",
        sourceType: "court_judiciary",
        title: "Toll Bros., Inc. v. the Ohio Casualty Insurance Company",
        text: 'Insureds - By Contract, Agreement or Permit" (the AI endorsement). The AI endorsement amends commercial general liability Additional Insured coverage.',
      }).kept,
      false,
    );

    // Genuine CourtListener AI hallucination / brief generation opinion must be kept
    assert.equal(
      evaluateLegalRelevance({
        sourceId: "us-courtlistener",
        sourceType: "court_judiciary",
        title: "Paternity: Brent Gregory v. Tatsiana Gregory",
        text: "Appellant brief bears unmistakable hallmarks of having been generated almost entirely by AI with fabricated case citations.",
      }).kept,
      true,
    );
  });
});

describe("LD-G4-09 D02: Cross-Day History Dedup, 7-Day Freshness & Inferred-Date Demotion", () => {
  it("deduplicates URLs from prior days, drops >7d stale articles, demotes inferred-date items (<=4 cap), and blocks them from topic-pool", async () => {
    const tmpRoot = mkdtempSync(path.join(os.tmpdir(), "lexai-g4-09-d02-"));
    try {
      const cacheDir = path.join(tmpRoot, ".cache", "raw");
      const bundlesDir = path.join(tmpRoot, "data", "bundles");
      const prevCandDir = path.join(tmpRoot, "data", "candidates", "2026-12-09");
      const todayCandDir = path.join(tmpRoot, "data", "candidates", "2026-12-10");
      const topicPoolDir = path.join(tmpRoot, "data", "topic-pool");
      mkdirSync(bundlesDir, { recursive: true });
      mkdirSync(prevCandDir, { recursive: true });
      mkdirSync(todayCandDir, { recursive: true });

      const repeatedFromYesterdayUrl = "https://www.lawnext.com/2026/12/repeated-story.html";
      const stale2024Url = "https://www.court.gov.cn/fabu/xiangqing/448741.html";
      const freshVerifiedUrl = "https://www.artificiallawyer.com/2026/12/09/legora-legal-ai-agent";

      writeFileSync(
        path.join(prevCandDir, "global.json"),
        JSON.stringify([makeCandidateFixture({ id: "prev-1", source_url: repeatedFromYesterdayUrl })]),
        "utf8",
      );

      // Build 1 verified item + 6 inferred-date items + 1 repeated item + 1 stale 2024 item
      const verifiedItem = makeCandidateFixture({
        id: "global-artificial-lawyer-fresh01",
        source_id: "artificial-lawyer",
        source_url: freshVerifiedUrl,
        published_at: "2026-12-09",
        unverified: true, // T2 media has unverified=true, NOT inferred date!
      });
      assert.equal(isInferredPublishDate(verifiedItem), false);

      const repeatedItem = makeCandidateFixture({
        id: "global-lawsites-repeat01",
        source_url: repeatedFromYesterdayUrl,
        published_at: "2026-12-09",
      });

      const staleItem = makeCandidateFixture({
        id: "cn-spc-fabu-stale2024",
        region: "cn",
        source_id: "cn-spc-fabu",
        source_url: stale2024Url,
        published_at: "2024-08-30",
        unverified: false,
        high_risk_legal: true,
        effective_status: "not_applicable",
      });

      const distinctTopics = [
        ["USPTO Patent AI Guidance", "USPTO updates patent examination rules on generative drafting disclosure."],
        ["Singapore PDPC Agentic Framework", "Singapore PDPC releases model governance framework for autonomous agents."],
        ["ABA Formal Opinion 512 Update", "American Bar Association clarifies client confidentiality duties for cloud LLMs."],
        ["CNIL Biometric Training Ruling", "French CNIL fines vendor over unlawful scraping of biometric datasets."],
        ["Japan METI Copyright Guidelines", "Japan METI clarifies fair-use boundaries for foundation model training."],
        ["Canada AIDA Compliance Draft", "Canadian regulator outlines high-impact system auditing obligations."],
      ];
      const inferredItems = distinctTopics.map(([t, s], i) =>
        makeCandidateFixture({
          id: `global-eu-inferred-0${i + 1}`,
          source_id: "eu-ai-office",
          source_url: `https://digital-strategy.ec.europa.eu/en/policies/undated-page-${i + 1}`,
          published_at: "2026-12-10",
          title: t,
          summary: s,
          unverified: true,
          unverified_reason:
            "一手页面未检测到明确发布日期，published_at 暂以采集日期占位，人工终审前须核对原页时间。",
          high_risk_legal: true,
          effective_status: "guidance",
        }),
      );

      writeFileSync(
        path.join(todayCandDir, "global.json"),
        JSON.stringify([repeatedItem, ...inferredItems, verifiedItem]),
        "utf8",
      );
      writeFileSync(path.join(todayCandDir, "cn.json"), JSON.stringify([staleItem]), "utf8");

      const curated = await runCuratePipeline({
        repoRoot: tmpRoot,
        date: "2026-12-10",
        nowIso: "2026-12-10T00:20:00Z",
        candidatesDir: todayCandDir,
        cacheDir,
        bundlesDir,
        topicPoolDir,
        offline: true,
        maxLlmItems: 30,
        maxInferredBackfill: 4,
        maxAgeDays: 7,
      });

      assert.equal(curated.degraded.historyDedupedCount, 1, "昨日已见 URL 必须被去重");
      assert.equal(curated.degraded.staleFilteredCount, 1, "2024 超期旧闻必须被剔除");
      // 1 verified + at most 4 inferred backfill = 5 items total (verified ranked #1 ahead of 2026-12-10 placeholder dates!)
      assert.equal(curated.bundle.items.length, 5);
      assert.equal(curated.bundle.items[0].id, "global-artificial-lawyer-fresh01");
      assert.equal(
        curated.bundle.items.filter((it) => isInferredPublishDate(it)).length,
        4,
        "推断日期补位不得超过 4 条",
      );

      // Inferred-date items with high_risk_legal=true must NOT pollute WeChat Deep-Topic Pool
      assert.equal(curated.topicPool.topics.length, 0);

      // Also verify collector-runner prior-day .cache/raw dedup
      const colCache = path.join(tmpRoot, "col-cache");
      const cachedUrl = "https://www.lawnext.com/2026/12/cached-yesterday.html";
      writeRawCache({
        cacheDir: colCache,
        nowIso: "2026-12-09T01:00:00Z",
        item: {
          source_id: "lawsites-blog",
          region: "global",
          source_url: cachedUrl,
          title: "Cached Yesterday Story",
          published_at: "2026-12-09",
          raw_text: "Legal AI workflow story collected yesterday.",
        },
      });
      const wlPath = path.join(tmpRoot, "wl-gl.yaml");
      writeFileSync(
        wlPath,
        `schema_version: "1.0"\nregion: global\nupdated_at: "2026-11-26"\ndescription: "t"\nsources:\n  - source_id: lawsites-blog\n    region: global\n    name: LawSites\n    source_type: authoritative_media\n    language: en\n    jurisdiction: GLOBAL\n    default_categories: [实务与工具]\n    fetch_mode: rss\n    entry_url: https://www.lawnext.com/feed\n    expected_domain: www.lawnext.com\n    authority_tier: T2\n    high_risk_default: false\n    discovery_only: false\n    status: active\n    verified_at: "2026-11-26"\n    verification_note: "offline fixture test source"\n`,
        "utf8",
      );
      const colRes = await runRegionalCollector({
        region: "global",
        repoRoot: tmpRoot,
        date: "2026-12-10",
        nowIso: "2026-12-10T00:17:00Z",
        cacheDir: colCache,
        outputDir: path.join(tmpRoot, "col-out", "2026-12-10"),
        whitelistPath: wlPath,
        fetchArticleBodyForFeeds: false,
        retries: 0,
        fetchImpl: async () => ({
          status: 200,
          ok: true,
          url: "https://www.lawnext.com/feed",
          headers: { get: () => "application/rss+xml" },
          async arrayBuffer() {
            const xml = `<?xml version="1.0"?><rss version="2.0"><channel><title>LS</title><item><title>Cached Yesterday Story</title><link>${cachedUrl}</link><pubDate>Wed, 09 Dec 2026 08:00:00 GMT</pubDate><description>Legal AI workflow story collected yesterday.</description></item></channel></rss>`;
            return Buffer.from(xml, "utf8");
          },
        }),
      });
      assert.equal(colRes.candidates.length, 0);
      assert.equal(colRes.meta.items_deduped, 1);
    } finally {
      rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});

describe("LD-G4-09 D03 & D04: curated-draft.json Contract, Top-10 Visuals Binding & daily:approve CLI", () => {
  it("persists valid curated-draft.json, selects Top-10 keeping cand-* IDs, approves edition with AGENTS.md 10.8 AI-draft defaults & baseline fallback", async () => {
    const tmpRepo = mkdtempSync(path.join(os.tmpdir(), "lexai-g4-09-d03-"));
    try {
      mkdirSync(path.join(tmpRepo, "data", "bundles"), { recursive: true });
      mkdirSync(path.join(tmpRepo, "data", "candidates", "2026-12-10"), { recursive: true });
      mkdirSync(path.join(tmpRepo, "data", "topic-pool"), { recursive: true });
      mkdirSync(path.join(tmpRepo, "data", "visuals"), { recursive: true });
      mkdirSync(path.join(tmpRepo, "data", "sources"), { recursive: true });
      mkdirSync(path.join(tmpRepo, "design", "assets", "illustrations"), { recursive: true });
      mkdirSync(path.join(tmpRepo, "design", "wechat"), { recursive: true });

      writeFileSync(path.join(tmpRepo, ".gitignore"), ".cache/raw/\n", "utf8");
      cpSync(path.join(REPO_ROOT, "data", "sources"), path.join(tmpRepo, "data", "sources"), {
        recursive: true,
      });
      cpSync(
        path.join(REPO_ROOT, "data", "bundles", "2026-11-29.json"),
        path.join(tmpRepo, "data", "bundles", "2026-11-29.json"),
      );
      cpSync(
        path.join(REPO_ROOT, "design", "assets", "illustrations"),
        path.join(tmpRepo, "design", "assets", "illustrations"),
        { recursive: true },
      );
      cpSync(
        path.join(REPO_ROOT, "design", "wechat", "template.html"),
        path.join(tmpRepo, "design", "wechat", "template.html"),
      );

      // Initialize git repo inside tmpRepo so validateAllPublicOutputs checkNoTrackedRawCache passes
      spawnSync("git", ["init"], { cwd: tmpRepo, stdio: "ignore" });

      // Generate 12 verified candidates so #1..#10 are in Top-10 pre-visuals and #12 tests outside-Top-10 baseline fallback
      const twelveDistinctEvents = [
        ["Harvey Launches Vault Multi-Doc Agent", "Harvey introduces Vault multi-document reasoning agent for M&A due diligence."],
        ["Legora Expands Dublin Legal Engineering Hub", "Legora opens Dublin hub serving European corporate legal departments."],
        ["Thomson Reuters CoCounsel Word Add-in Update", "Thomson Reuters ships redlining playbook automation inside Microsoft Word."],
        ["Stanford HAI Benchmarks Judicial Hallucinations", "Stanford HAI evaluates citation hallucination rates across commercial legal tools."],
        ["UK ICO Consults on Generative Privacy Defaults", "UK ICO launches consultation on data minimization for consumer chatbots."],
        ["SDNY Sanctions Counsel Over Unverified Citations", "Southern District of New York imposes Rule 11 sanctions for fabricated brief quotes."],
        ["PKULaw Releases MCP Statutory Retrieval Server", "PKULaw launches Model Context Protocol endpoint for statutory cross-checking."],
        ["DeepSeek V3.2 Long-Context Contract Extraction", "DeepSeek updates structured JSON schema output for 128k commercial leases."],
        ["Anthropic Enterprise Audit Logs for Law Firms", "Anthropic adds immutable compliance audit log export for legal workspaces."],
        ["OpenAI Copyright MDL Discovery Order Entered", "Federal magistrate enters discovery protocol order in consolidated copyright litigation."],
        ["EU AI Office Publishes GPAI Summary Template", "European AI Office releases training data summary disclosure template."],
        ["JunHe Publishes Cross-Border Model Filing Guide", "JunHe outlines generative service security assessment filing steps for multinationals."],
      ];
      const categories = ["监管与合规", "模型与技术", "实务与工具", "判例与学术", "行业与资本"];
      const twelveItems = twelveDistinctEvents.map(([t, s], idx) => {
        const num = String(idx + 1).padStart(2, "0");
        return makeCandidateFixture({
          id: `global-lawsites-blog-item${num}`,
          source_url: `https://www.lawnext.com/2026/12/legal-ai-story-${num}.html`,
          published_at: "2026-12-09",
          category: categories[idx % categories.length],
          title: t,
          summary: s,
        });
      });

      const candDir = path.join(tmpRepo, "data", "candidates", "2026-12-10");
      writeFileSync(path.join(candDir, "global.json"), JSON.stringify(twelveItems), "utf8");
      writeFileSync(path.join(candDir, "cn.json"), JSON.stringify([]), "utf8");

      const curated = await runCuratePipeline({
        repoRoot: tmpRepo,
        date: "2026-12-10",
        nowIso: "2026-12-10T00:20:00Z",
        candidatesDir: candDir,
        cacheDir: path.join(tmpRepo, ".cache", "raw"),
        bundlesDir: path.join(tmpRepo, "data", "bundles"),
        topicPoolDir: path.join(tmpRepo, "data", "topic-pool"),
        offline: true,
      });

      assert.equal(existsSync(path.join(candDir, "curated-draft.json")), true);
      assert.equal(existsSync(path.join(candDir, "review.md")), true);

      // Remove internal data/bundles/2026-12-10.json to simulate Draft PR checkout (where only data/candidates & data/topic-pool are committed)
      rmSync(path.join(tmpRepo, "data", "bundles", "2026-12-10.json"), { force: true });
      rmSync(path.join(tmpRepo, "data", "bundles", "2026-12-10-review.md"), { force: true });

      const contractCheck = validateAllPublicOutputs(tmpRepo);
      assert.equal(contractCheck.valid, true, JSON.stringify(contractCheck.errors));

      // D03: 07:35 daily-visuals selects Top-10 directly from curated-draft.json preserving cand-* IDs
      const visualSelection = selectItemsForDailyVisuals({
        repoRoot: tmpRepo,
        date: "2026-12-10",
      });
      assert.equal(visualSelection.sourceKind, "curated-draft");
      assert.equal(visualSelection.items.length, 10);
      assert.equal(visualSelection.items[0].id, curated.bundle.items[0].id);

      // Simulate 07:35 visuals manifest containing custom illustration for item #1..#10 only
      const top1Id = visualSelection.items[0].id;
      const customRel = `design/assets/illustrations/2026-12-10-regulation-${top1Id}.webp`;
      cpSync(
        path.join(tmpRepo, "design", "assets", "illustrations", "baseline-regulation-v3.webp"),
        path.join(tmpRepo, customRel),
      );
      const visualsManifest = {
        schema_version: "1.0",
        date: "2026-12-10",
        items: {
          [top1Id]: {
            item_id: top1Id,
            category: visualSelection.items[0].category,
            fallback: false,
            image_path: customRel,
            imageUrl: `/assets/illustrations/${path.basename(customRel)}`,
          },
        },
      };
      writeFileSync(
        path.join(tmpRepo, "data", "visuals", "2026-12-10.json"),
        JSON.stringify(visualsManifest, null, 2),
        "utf8",
      );

      // D04: Approve items #1, #2, and #12 (outside Top-10) with default AI-draft retention
      const approvedDefault = approveDailyEdition({
        repoRoot: tmpRepo,
        date: "2026-12-10",
        pick: "1,2,12",
        headline: "1",
        nowIso: "2026-12-10T07:50:00Z",
      });

      assert.equal(approvedDefault.issue, "第 002 期", "应基于 2026-11-29 第 001 期自动递增");
      assert.equal(approvedDefault.pickedCount, 3);
      assert.equal(approvedDefault.bundle.meta.internal, false);
      assert.equal(approvedDefault.bundle.items[0].id, top1Id, "cand-* ID 必须稳定保留");
      assert.equal(approvedDefault.bundle.items[0].headline, true);
      assert.equal(approvedDefault.bundle.items[1].headline, false);
      assert.equal(approvedDefault.bundle.items[0].practice_impact_is_ai_draft, true);
      assert.equal(approvedDefault.bundle.items[0].detail_analysis.ai_draft, true);
      assert.equal(approvedDefault.baselineBackfilledIds.length, 2);

      // Verify item #12 outside Top-10 got backfilled with category baseline WebP in visuals manifest
      const updatedVisuals = JSON.parse(
        readFileSync(path.join(tmpRepo, "data", "visuals", "2026-12-10.json"), "utf8"),
      );
      const item12 = approvedDefault.bundle.items[2];
      assert.equal(updatedVisuals.items[item12.id].fallback, true);
      assert.equal(updatedVisuals.items[item12.id].imageUrl, baselineWebUrl(item12.category));

      // Verify --confirm-impact flips practice_impact_is_ai_draft to false while preserving detail_analysis.ai_draft
      const approvedConfirmed = approveDailyEdition({
        repoRoot: tmpRepo,
        date: "2026-12-10",
        pick: "1,2,12",
        headline: "1",
        confirmImpact: true,
        dryRun: true,
      });
      assert.equal(approvedConfirmed.bundle.items[0].practice_impact_is_ai_draft, false);
      assert.equal(approvedConfirmed.bundle.items[0].detail_analysis.ai_draft, true);
      assert.equal(validateDailyBundle(approvedDefault.bundle).valid, true);

      // Verify public dual-layer export succeeds cleanly on the newly approved bundle
      const pubOut = path.join(tmpRepo, "pub-export");
      const expRes = exportDualLayer({
        bundlePaths: [
          path.join(tmpRepo, "data", "bundles", "2026-11-29.json"),
          approvedDefault.outBundlePath,
        ],
        outDir: pubOut,
        isPublic: true,
        approvedOnly: true,
        webBaseUrl: "https://lexaidaily.pages.dev",
        repoRoot: tmpRepo,
      });
      assert.equal(expRes.editions.length, 2);

      // Verify CLI --help exits 0
      const helpProc = spawnSync(
        process.execPath,
        [path.join(REPO_ROOT, "scripts", "ops", "approve-daily.mjs"), "--help"],
        { cwd: REPO_ROOT, encoding: "utf8" },
      );
      assert.equal(helpProc.status, 0);
    } finally {
      rmSync(tmpRepo, { recursive: true, force: true });
    }
  });
});

describe("LD-G4-09 D05: Off-Peak 00:17 CST Schedule, Pre-Checkout Email Stats & 07:35 Fallback Grant", () => {
  it("configures daily-collect.yml at 17 16 * * * with actions/cache + pre-PR stats and grants 07:35 workflow_dispatch fallback", () => {
    const wfPath = path.join(REPO_ROOT, ".github", "workflows", "daily-collect.yml");
    const parsed = parseYaml(readFileSync(wfPath, "utf8"));
    assert.equal(parsed.on.schedule[0].cron, "17 16 * * *");

    const steps = parsed.jobs["collect-and-draft-pr"].steps;
    const idxCache = steps.findIndex(
      (s) => String(s.uses || "").startsWith("actions/cache@") && s.with?.path === ".cache/raw",
    );
    const idxDaily = steps.findIndex((s) => /npm run daily/.test(s.run || ""));
    const idxStats = steps.findIndex((s) => s.id === "candidate_stats");
    const idxCreatePr = steps.findIndex((s) => s.id === "create_pr");
    const idxNotify = steps.findIndex((s) => /notify-daily-pr\.mjs/.test(s.run || ""));

    assert.ok(idxCache >= 0 && idxCache < idxDaily, "必须在执行 daily 前恢复 .cache/raw 缓存");
    assert.ok(
      idxStats > idxDaily && idxStats < idxCreatePr,
      "必须在 create-pull-request 切回 main 前捕获候选统计",
    );
    assert.ok(idxNotify > idxCreatePr);

    const notifyStep = steps[idxNotify];
    for (const key of ["CN_COUNT", "GLOBAL_COUNT", "CANDIDATE_COUNT", "CURATED_COUNT"]) {
      assert.ok(key in notifyStep.env, `notify 步骤必须注入 ${key}`);
    }
    assert.match(notifyStep.run, /--candidate-count "\$CANDIDATE_COUNT"/);
    assert.match(notifyStep.run, /--curated-count "\$CURATED_COUNT"/);

    // Verify 07:35 sidecar renders cleanly with gh workflow run fallback grants and zero wildcards
    const rendered = renderAutomationConfigs({
      repoDir: REPO_ROOT,
      allowEphemeralPath: true,
    });
    const visualsSidecar = rendered.find((s) => s.id === "lexaidaily-daily-visuals");
    assert.ok(visualsSidecar);
    validateSidecarConfig(visualsSidecar.id, visualsSidecar.config);
    assert.match(visualsSidecar.config.args[4], /gh workflow run daily-collect\.yml/);
    assert.ok(
      visualsSidecar.config.agent_permissions.access_grants.includes("command(gh workflow run)"),
    );
  });
});
