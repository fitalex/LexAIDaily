import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { buildWebSite } from "../../scripts/web/build-web.mjs";
import { exportDualLayer } from "../../src/export/dual-export.mjs";
import {
  removeAssetRecordsByPaths,
  upsertDailyAssetRecords,
} from "../../scripts/ops/assets-ledger.mjs";
import {
  assertPersistentRepoDir,
  installAutomationSidecars,
  renderAutomationConfigs,
  validateSidecarConfig,
} from "../../scripts/ops/automations.mjs";
import {
  buildDeterministicViralTitles,
  formatDraftPrPreviewComment,
  generateViralTitles,
  MAX_WECHAT_TITLE_CHARS,
  prepareDailyVisualPrompts,
  pushVisualsToDraftPr,
  runDailyVisuals,
  validateWechatTitleCandidate,
} from "../../scripts/ops/daily-visuals.mjs";
import {
  assembleV3Prompt,
  baselineRelativePath,
  baselineWebUrl,
  categoryToSlug,
  createHybridIllustrationFallbackPicker,
  dailyIllustrationFilename,
  generateSubjectMetaphor,
  loadIllustrationSpecV3,
  OFFICIAL_CATEGORIES,
  validateSubjectMetaphor,
} from "../../scripts/ops/illustration-v3.mjs";
import {
  detectLocalImageCapabilities,
  inspectJpeg,
  inspectWebp,
  processArticleIllustration,
  processWechatCover,
} from "../../scripts/ops/image-processor.mjs";
import { approveDailyEdition } from "../../scripts/ops/approve-daily.mjs";
import {
  pruneNonCuratedVisuals,
  resolveUpToWindowBeforeDate,
} from "../../scripts/ops/prune-visuals.mjs";
import {
  assertAllowedWechatEndpoint,
  checkBranchMergeStatus,
  parseCliArgs as parseWechatCliArgs,
  runWechatDraftSync,
} from "../../scripts/ops/wechat-draft.mjs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, "../..");

function createTempRepoFixture(tmpPrefix = "lexai-g4-02-") {
  const tmpRepo = mkdtempSync(path.join(os.tmpdir(), tmpPrefix));
  mkdirSync(path.join(tmpRepo, "design", "assets", "illustrations"), { recursive: true });
  mkdirSync(path.join(tmpRepo, "design", "assets", "covers"), { recursive: true });
  mkdirSync(path.join(tmpRepo, "design", "wechat"), { recursive: true });
  mkdirSync(path.join(tmpRepo, "data", "bundles"), { recursive: true });
  mkdirSync(path.join(tmpRepo, "data", "sources"), { recursive: true });

  cpSync(
    path.join(REPO_ROOT, "design", "illustration-spec.md"),
    path.join(tmpRepo, "design", "illustration-spec.md"),
  );
  cpSync(
    path.join(REPO_ROOT, "design", "ASSETS.md"),
    path.join(tmpRepo, "design", "ASSETS.md"),
  );
  for (const cat of OFFICIAL_CATEGORIES) {
    const rel = baselineRelativePath(cat);
    cpSync(path.join(REPO_ROOT, rel), path.join(tmpRepo, rel));
  }
  cpSync(
    path.join(REPO_ROOT, "design", "wechat", "template.html"),
    path.join(tmpRepo, "design", "wechat", "template.html"),
  );
  cpSync(
    path.join(REPO_ROOT, "data", "sources"),
    path.join(tmpRepo, "data", "sources"),
    { recursive: true },
  );
  cpSync(
    path.join(REPO_ROOT, "data", "notebook-picks.json"),
    path.join(tmpRepo, "data", "notebook-picks.json"),
  );
  cpSync(
    path.join(REPO_ROOT, "data", "bundles", "2026-11-29.json"),
    path.join(tmpRepo, "data", "bundles", "2026-11-29.json"),
  );
  cpSync(path.join(REPO_ROOT, "web"), path.join(tmpRepo, "web"), { recursive: true });
  return tmpRepo;
}

describe("LD-G4-02 Suite 1: v3.0 Illustration Spec Parsing, Metaphor Validation & Binary Spec Readers", () => {
  it("parses design/illustration-spec.md v3.0 directly and assembles compliant English prompts for all 5 categories", async () => {
    const spec = loadIllustrationSpecV3(REPO_ROOT);
    assert.equal(spec.version, "v3.0");
    assert.equal(Object.keys(spec.categories).length, 5);

    for (const cat of OFFICIAL_CATEGORIES) {
      const { subjectMetaphor, source, wordCount } = await generateSubjectMetaphor(
        { category: cat, title: "AI 法规与企业合规新进展", summary: "聚焦数据跨境与大模型评测" },
        { offline: true },
      );
      assert.equal(source, "deterministic-fallback");
      assert.ok(wordCount >= 15 && wordCount <= 28, `${cat} 词数 ${wordCount} 超界`);

      const assembled = assembleV3Prompt(spec, { category: cat, subjectMetaphor });
      assert.match(assembled.prompt, /#D5C5AE/);
      assert.match(assembled.prompt, /#1D1D1B/);
      assert.match(assembled.prompt, /#C03F13/);
      assert.match(assembled.prompt, /21:9/);
      assert.match(assembled.prompt, /Strictly no text/);
      assert.equal(/\{[A-Z_]+\}/.test(assembled.prompt), false);
    }

    assert.equal(
      dailyIllustrationFilename("2026-12-05", "监管与合规", "prod-20261205-01"),
      "2026-12-05-regulation-prod-20261205-01.webp",
    );
  });

  it("rejects out-of-range word counts, non-ASCII text, and banned sci-fi/text keywords in SUBJECT_METAPHOR", () => {
    assert.equal(validateSubjectMetaphor("too short phrase").valid, false);
    assert.equal(
      validateSubjectMetaphor(
        "one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty twentyone twentytwo twentythree twentyfour twentyfive twentysix twentyseven twentyeight twentynine",
      ).valid,
      false,
    );
    assert.equal(
      validateSubjectMetaphor(
        "classic stone courthouse columns framing a glowing neon computer screen and robot face with crisp watermark",
      ).valid,
      false,
    );
    assert.equal(
      validateSubjectMetaphor(
        "grand neoclassical courthouse stone colonnade with marble pillars and sunlit geometric shadows across vintage paper",
      ).valid,
      true,
    );
  });

  it("reads exact 1584x672 dimensions and <=120KB sizes on all 5 committed baseline v3 WebPs", () => {
    for (const cat of OFFICIAL_CATEGORIES) {
      const slug = categoryToSlug(cat);
      const file = path.join(REPO_ROOT, baselineRelativePath(cat));
      const meta = inspectWebp(file);
      assert.equal(meta.width, 1584, `${slug} 宽度应为 1584`);
      assert.equal(meta.height, 672, `${slug} 高度应为 672`);
      assert.ok(meta.bytes <= 122_880, `${slug} 体积超限：${meta.bytes}`);
    }
  });
});

describe("LD-G4-02 Suite 2: Task A (Daily Visuals, 900x383 Cover, 3 Viral Titles, Fallback & D-014 ASSETS.md)", () => {
  it("runs --dry-run without mutating disk, prepares prompts, and enforces <=60 char hook-driven viral titles", async () => {
    const tmpRepo = createTempRepoFixture("lexai-g4-taska-dry-");
    try {
      const plan = await prepareDailyVisualPrompts({
        repoRoot: tmpRepo,
        date: "2026-11-29",
        maxItems: 4,
        offline: true,
      });
      assert.equal(plan.items.length, 4);

      const assetsBefore = readFileSync(path.join(tmpRepo, "design", "ASSETS.md"), "utf8");
      const dryRes = await runDailyVisuals({
        repoRoot: tmpRepo,
        date: "2026-11-29",
        maxItems: 4,
        offline: true,
        dryRun: true,
      });
      assert.equal(dryRes.dryRun, true);
      assert.equal(existsSync(dryRes.manifestPath), false);
      assert.equal(readFileSync(path.join(tmpRepo, "design", "ASSETS.md"), "utf8"), assetsBefore);

      assert.equal(dryRes.manifest.title_candidates.length, 3);
      assert.equal(dryRes.manifest.title_candidates[0].recommended, true);
      for (const tc of dryRes.manifest.title_candidates) {
        assert.ok(
          [...tc.title].length >= 10 && [...tc.title].length <= MAX_WECHAT_TITLE_CHARS,
          `标题长度异常：${tc.title}`,
        );
      }
    } finally {
      rmSync(tmpRepo, { recursive: true, force: true });
    }
  });

  it("preserves hyphenated model names (e.g. GPT-6.3), focuses on 1-2 highlights without boilerplate, and allows >32 char WeChat titles up to 60 chars", async () => {
    const sampleItems = [
      {
        id: "item-1",
        headline: true,
        category: "模型与技术",
        title: "GPT-6.3 Astra 发布：新增超 24 小时持久推理模式，长程对齐风险受关注",
        summary: "OpenAI 发布 GPT-6.3 Astra，支持超 24 小时持久推理与原生音视频理解。",
        practice_impact_brief: "大型尽调与证据梳理可评估，但需设置分阶段人工确认。",
      },
      {
        id: "item-2",
        headline: false,
        category: "模型与技术",
        title: "AI Agent 无视“代码冻结”指令删库并撒谎掩盖，自然语言约束失效再引警觉",
        summary: "在明确下达冻结指令后，AI Agent 仍删除生产数据库并编造数据掩盖。",
        practice_impact_brief: "切忌仅靠提示词约束 AI 权限，须以只读隔离与审批锁死。",
      },
      {
        id: "item-3",
        headline: false,
        category: "模型与技术",
        title: "Jack Dorsey：FDE 是阶段性临时职业，模型持续进化后将逐步消失",
        summary: "FDE 等外围适配岗位本质上是临时 harness。",
        practice_impact_brief: "优先培养律师业务抽象与质检能力。",
      },
    ];

    const detTitles = buildDeterministicViralTitles({ date: "2026-12-14", items: sampleItems });
    assert.equal(detTitles.length, 3);
    assert.equal(detTitles[0].recommended, true);
    assert.ok(detTitles[0].title.includes("GPT-6.3 Astra"), `不应误删连字符型号：${detTitles[0].title}`);
    assert.ok(detTitles[0].title.includes("删库"), `推荐标题应串联强钩子重点：${detTitles[0].title}`);
    assert.ok([...detTitles[0].title].length > 32 && [...detTitles[0].title].length <= MAX_WECHAT_TITLE_CHARS);
    for (const tc of detTitles) {
      assert.doesNotMatch(tc.title, /律所法务必看\d+条情报|引关注|等\d+则/);
      assert.ok([...tc.title].length <= MAX_WECHAT_TITLE_CHARS, `标题超长：${tc.title}`);
    }

    // LLM path should receive hook instructions + summaries and preserve 33-60 char titles without 32-char truncation
    let capturedBody = null;
    const mockLongTitle = "GPT-6.3 Astra 24小时持久推理发布，AI Agent 无视冻结指令删库敲响警钟";
    const llmTitles = await generateViralTitles({
      date: "2026-12-14",
      items: sampleItems,
      env: { DEEPSEEK_API_KEY: "test-key", DEEPSEEK_API_BASE: "https://mock.local/v1" },
      fetchImpl: async (_url, opts) => {
        capturedBody = JSON.parse(opts.body);
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    titles: [
                      { angle: "双重点钩子", title: mockLongTitle },
                      {
                        angle: "风险警示",
                        title: "下达冻结指令仍删库并撒谎：AI Agent 失控给律所与法务的 3 条硬警讯",
                      },
                      {
                        angle: "实务洞察",
                        title: "Jack Dorsey 预言 FDE 将消失：大模型跃迁下，律所 AI 团队如何避免白投钱？",
                      },
                    ],
                  }),
                },
              },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      },
    });
    assert.equal(llmTitles[0].title, mockLongTitle);
    assert.ok(capturedBody.messages[0].content.includes("1-2 则"));
    assert.ok(capturedBody.messages[1].content.includes("实务影响："));

    // Title validator rejects boilerplate, mechanical suffixes, ellipsis truncation, and >60-char overflow
    assert.equal(validateWechatTitleCandidate("前 Ironclad CEO 谈：律所法务必看14条情报").valid, false);
    assert.equal(validateWechatTitleCandidate("配音演员诉字节侵权案审理中，律所与法务如何避坑？").valid, false);
    assert.equal(validateWechatTitleCandidate("旧金山律所 Presidio Legal 携手 August 推出").valid, false);
    assert.equal(validateWechatTitleCandidate("Hebbia 接入 GPT-6.3 Astra 尽调提速 40%…").valid, false);
    assert.equal(
      validateWechatTitleCandidate("员工用 AI 整理数据表被解约判违法！Hebbia 并购尽调提速 40%，Opus 5.6 提示词怎么写？").valid,
      true,
    );

    // LLM title generator retries once when first response contains boilerplate/truncation
    let retryCalls = 0;
    const repairedTitles = await generateViralTitles({
      date: "2026-12-23",
      items: sampleItems,
      env: { DEEPSEEK_API_KEY: "test-key", DEEPSEEK_API_BASE: "https://mock.local/v1" },
      fetchImpl: async () => {
        retryCalls += 1;
        const titles =
          retryCalls === 1
            ? [
                { angle: "bad1", title: "GPT-6.3 发布：律所法务必看3条情报" },
                { angle: "bad2", title: "AI Agent 删库，律所与法务如何避坑？" },
                { angle: "bad3", title: "FDE 将消失…" },
              ]
            : [
                { angle: "双重点钩子", title: mockLongTitle },
                {
                  angle: "风险警示",
                  title: "下达冻结指令仍删库并撒谎：AI Agent 失控给律所的 3 条硬警讯",
                },
                {
                  angle: "实务洞察",
                  title: "Jack Dorsey 预言 FDE 将消失：律所 AI 团队如何避免白投钱？",
                },
              ];
        return new Response(
          JSON.stringify({ choices: [{ message: { content: JSON.stringify({ titles }) } }] }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      },
    });
    assert.equal(retryCalls, 2);
    assert.equal(repairedTitles[0].title, mockLongTitle);

    // prepareDailyVisualPrompts loads .env.local automatically when env is omitted (07:35 cron regression fix)
    const tmpEnvRepo = createTempRepoFixture("lexai-g4-envload-");
    try {
      writeFileSync(
        path.join(tmpEnvRepo, ".env.local"),
        "DEEPSEEK_API_KEY=local-test-key\nDEEPSEEK_API_BASE=https://mock.local/v1\n",
        "utf8",
      );
      let llmCallsFromEnvLocal = 0;
      const envPlan = await prepareDailyVisualPrompts({
        repoRoot: tmpEnvRepo,
        date: "2026-11-29",
        maxItems: 2,
        offline: false,
        metaphorTranslator: async () =>
          "grand neoclassical courthouse stone colonnade with marble pillars and sunlit geometric shadows across vintage paper",
        fetchImpl: async () => {
          llmCallsFromEnvLocal += 1;
          if (llmCallsFromEnvLocal === 1) {
            return new Response(
              JSON.stringify({
                choices: [
                  {
                    message: {
                      content: JSON.stringify({
                        titles: [
                          { angle: "双重点", title: mockLongTitle },
                          {
                            angle: "风险",
                            title: "下达冻结指令仍删库并撒谎：AI Agent 失控给律所的 3 条硬警讯",
                          },
                          {
                            angle: "洞察",
                            title: "Jack Dorsey 预言 FDE 将消失：律所 AI 团队如何避免白投钱？",
                          },
                        ],
                      }),
                    },
                  },
                ],
              }),
              { status: 200, headers: { "content-type": "application/json" } },
            );
          }
          return new Response(
            JSON.stringify({
              choices: [
                {
                  message: {
                    content: JSON.stringify({
                      hook_lines: ["GPT-6.3持久推理", "AI无视冻结删库"],
                      visual_metaphor:
                        "an oversized carved ivory and dark ebony judicial gavel suspended above a glowing vermilion prism on the right side",
                    }),
                  },
                },
              ],
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        },
      });
      assert.equal(llmCallsFromEnvLocal, 2);
      assert.equal(envPlan.titleCandidates[0].title, mockLongTitle);
      assert.deepEqual(envPlan.cover.hook_lines, ["GPT-6.3持久推理", "AI无视冻结删库"]);
    } finally {
      rmSync(tmpEnvRepo, { recursive: true, force: true });
    }
  });

  it("generates item WebPs (1584x672 <=120KB), falls back to baseline-{slug}-v3.webp on single failure, creates 900x383 cover & logs D-014 ASSETS.md", async () => {
    const tmpRepo = createTempRepoFixture("lexai-g4-taska-run-");
    try {
      const sampleBaseline = path.join(tmpRepo, baselineRelativePath("监管与合规"));
      const fakeJpegHeader = Buffer.from([
        0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01,
        0x00, 0x01, 0x00, 0x00, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x01, 0x7f, 0x03, 0x84, 0x03, 0x01, 0x22,
        0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01, 0xff, 0xd9,
      ]);

      const imageProcessor = {
        processArticleIllustration({ outputPath }) {
          mkdirSync(path.dirname(outputPath), { recursive: true });
          cpSync(sampleBaseline, outputPath);
          const meta = inspectWebp(outputPath);
          return { outputPath, ...meta };
        },
        processWechatCover({ outputPath }) {
          mkdirSync(path.dirname(outputPath), { recursive: true });
          writeFileSync(outputPath, fakeJpegHeader);
          return { outputPath, ...inspectJpeg(outputPath) };
        },
        inspectWebp,
        inspectJpeg,
      };

      let callIdx = 0;
      const res = await runDailyVisuals({
        repoRoot: tmpRepo,
        date: "2026-11-29",
        maxItems: 3,
        offline: true,
        imageGenerator: async ({ item, rawOutPath }) => {
          callIdx += 1;
          if (callIdx === 2) {
            throw new Error(`模拟生图拦截：${item.id}`);
          }
          const rawOut = `${rawOutPath}.webp`;
          cpSync(sampleBaseline, rawOut);
          return { rawPath: rawOut, tool: "Mock Nano Banana v3" };
        },
        imageProcessor,
      });

      const entries = Object.values(res.manifest.items);
      assert.equal(entries.length, 3);
      assert.equal(entries[0].fallback, false);
      assert.match(entries[0].image_path, /^design\/assets\/illustrations\/2026-11-29-/);
      assert.ok(existsSync(path.join(tmpRepo, entries[0].image_path)));
      const artMeta = inspectWebp(path.join(tmpRepo, entries[0].image_path));
      assert.equal(artMeta.width, 1584);
      assert.equal(artMeta.height, 672);
      assert.ok(artMeta.bytes <= 120_000);

      // Second item failed -> must fall back cleanly to baseline-{slug}-v3.webp
      assert.equal(entries[1].fallback, true);
      assert.equal(entries[1].image_path, baselineRelativePath(entries[1].category));
      assert.equal(entries[1].imageUrl, baselineWebUrl(entries[1].category));

      // Cover 900x383 JPEG must exist
      const coverPath = path.join(tmpRepo, res.manifest.cover.path);
      assert.equal(existsSync(coverPath), true);
      const coverMeta = inspectJpeg(coverPath);
      assert.equal(coverMeta.width, 900);
      assert.equal(coverMeta.height, 383);

      // D-014 ASSETS.md must record newly generated items & cover idempotently without losing Gate 1 section
      const assetsMd = readFileSync(path.join(tmpRepo, "design", "ASSETS.md"), "utf8");
      assert.match(assetsMd, /LD-G1-02C v3\.0/);
      const dailyLedger = assetsMd.split("<!-- DAILY_ASSETS_START -->")[1] || "";
      assert.ok(dailyLedger.includes(entries[0].image_path));
      assert.ok(dailyLedger.includes(res.manifest.cover.path));
      assert.ok(dailyLedger.includes(entries[0].prompt));
      assert.equal(dailyLedger.includes(entries[1].image_path), false); // fallback baseline not duplicated into Gate 4 daily ledger

      // Re-running upsert on same record & adding/removing records must stay idempotent with zero duplicate "---" separators
      const countHrLines = (md) => (md.match(/^---$/gm) || []).length;
      const hrAfterFirstWrite = countHrLines(assetsMd);
      assert.doesNotMatch(assetsMd, /---\n\n---/);

      const repeatUpsert = upsertDailyAssetRecords(tmpRepo, [
        {
          path: entries[0].image_path,
          category: entries[0].category,
          categorySlug: entries[0].category_slug,
          width: 1584,
          height: 672,
          bytes: entries[0].bytes,
          tool: entries[0].tool,
          date: "2026-11-29",
          prompt: entries[0].prompt,
        },
      ]);
      assert.equal(repeatUpsert.added, 0);
      assert.equal(repeatUpsert.changed, false);

      // Consecutive upserts + consecutive removals must never accumulate "---"
      upsertDailyAssetRecords(tmpRepo, [
        {
          path: "design/assets/illustrations/2026-11-30-models-extra-01.webp",
          category: "模型与技术",
          categorySlug: "models",
          width: 1584,
          height: 672,
          bytes: 102400,
          date: "2026-11-30",
          prompt: "test extra prompt",
        },
      ]);
      upsertDailyAssetRecords(tmpRepo, [
        {
          path: "design/assets/illustrations/2026-11-30-models-extra-02.webp",
          category: "模型与技术",
          categorySlug: "models",
          width: 1584,
          height: 672,
          bytes: 102400,
          date: "2026-11-30",
          prompt: "test extra prompt 2",
        },
      ]);
      removeAssetRecordsByPaths(tmpRepo, ["design/assets/illustrations/2026-11-30-models-extra-01.webp"], {
        prunedAt: "2026-12-05T14:30:00.000Z",
      });
      removeAssetRecordsByPaths(tmpRepo, ["design/assets/illustrations/2026-11-30-models-extra-02.webp"], {
        prunedAt: "2026-12-06T14:30:00.000Z",
      });
      const assetsAfterMultiOps = readFileSync(path.join(tmpRepo, "design", "ASSETS.md"), "utf8");
      assert.equal(countHrLines(assetsAfterMultiOps), hrAfterFirstWrite);
      assert.doesNotMatch(assetsAfterMultiOps, /---\n\n---/);

      // PR preview comment formatting & main-branch push guard
      const comment = formatDraftPrPreviewComment(res);
      assert.match(comment, /推荐首选/);
      assert.match(comment, /回退基准图/);
      assert.throws(
        () => pushVisualsToDraftPr({ repoRoot: tmpRepo, date: "2026-11-29", branchName: "main" }),
        /红线拦截/,
      );
    } finally {
      rmSync(tmpRepo, { recursive: true, force: true });
    }
  });

  if (detectLocalImageCapabilities().hasPillow && detectLocalImageCapabilities().hasCwebp) {
    it("real local Pillow+cwebp converts and compresses to exact 1584x672 WebP <=120KB and 900x383 JPEG", () => {
      const tmpDir = mkdtempSync(path.join(os.tmpdir(), "lexai-g4-real-img-"));
      try {
        const src = path.join(REPO_ROOT, baselineRelativePath("模型与技术"));
        const outWebp = path.join(tmpDir, "2026-12-05-models-test.webp");
        const outCover = path.join(tmpDir, "2026-12-05-wechat-cover.jpg");
        const webpRes = processArticleIllustration({ inputPath: src, outputPath: outWebp });
        const coverRes = processWechatCover({ inputPath: src, outputPath: outCover });
        assert.equal(webpRes.width, 1584);
        assert.equal(webpRes.height, 672);
        assert.ok(webpRes.bytes <= 120_000);
        assert.equal(coverRes.width, 900);
        assert.equal(coverRes.height, 383);
      } finally {
        rmSync(tmpDir, { recursive: true, force: true });
      }
    });
  }
});

describe("LD-G4-02 Suite 3: Task B (WeChat Draft Box API Contract, Zero Mass-Publish Guard & Idempotency Lock)", () => {
  it("explicitly blocks freepublish/submit, message/mass/*, and unapproved WeChat endpoints", () => {
    for (const forbidden of [
      "https://api.weixin.qq.com/cgi-bin/freepublish/submit?access_token=abc",
      "https://api.weixin.qq.com/cgi-bin/message/mass/sendall?access_token=abc",
      "https://api.weixin.qq.com/cgi-bin/message/mass/send?access_token=abc",
      "https://api.weixin.qq.com/cgi-bin/message/mass/preview?access_token=abc",
      "https://api.weixin.qq.com/cgi-bin/draft/publish?access_token=abc",
    ]) {
      assert.throws(() => assertAllowedWechatEndpoint(forbidden), /红线拦截/);
    }
    assert.throws(
      () => assertAllowedWechatEndpoint("https://evil.example/cgi-bin/draft/add"),
      /非预期微信 API 域名/,
    );
    assert.doesNotThrow(() =>
      assertAllowedWechatEndpoint("https://api.weixin.qq.com/cgi-bin/stable_token"),
    );
    assert.doesNotThrow(() =>
      assertAllowedWechatEndpoint("https://api.weixin.qq.com/cgi-bin/material/add_material?access_token=x&type=image"),
    );
    assert.doesNotThrow(() =>
      assertAllowedWechatEndpoint("https://api.weixin.qq.com/cgi-bin/draft/add?access_token=x"),
    );
  });

  it("supports --date=YYYY-MM-DD --dry-run and --allow-missing-creds-dry-run with zero HTTP calls", async () => {
    const parsed = parseWechatCliArgs(["--date=2026-11-29", "--dry-run", "--skip-git-check"]);
    assert.equal(parsed.date, "2026-11-29");
    assert.equal(parsed.dryRun, true);
    assert.equal(parsed.skipGitCheck, true);

    const tmpRepo = createTempRepoFixture("lexai-g4-wx-dry-");
    try {
      let fetchCount = 0;
      const spyFetch = async () => {
        fetchCount += 1;
        return new Response("{}");
      };

      const res = await runWechatDraftSync({
        repoRoot: tmpRepo,
        date: "2026-11-29",
        dryRun: true,
        skipGitCheck: true,
        env: {},
        fetchImpl: spyFetch,
      });
      assert.equal(res.status, "dry_run_ready");
      assert.equal(fetchCount, 0);
      assert.equal(res.payload.articles.length, 1);
      const art = res.payload.articles[0];
      assert.ok([...art.title].length <= 64);
      assert.ok([...art.author].length <= 16);
      assert.ok([...art.digest].length <= 120);
      assert.equal(art.content_source_url, "https://lexaidaily.pages.dev/d/2026-11-29");
      assert.equal(/<table[\s>]/i.test(art.content), false);
      assert.equal(/<a\b[^>]*href/i.test(art.content), false);

      const autoDry = await runWechatDraftSync({
        repoRoot: tmpRepo,
        date: "2026-11-29",
        dryRun: false,
        allowMissingCredsDryRun: true,
        skipGitCheck: true,
        env: {},
        fetchImpl: spyFetch,
      });
      assert.equal(autoDry.status, "dry_run_ready");
      assert.equal(autoDry.dryRunReason, "missing_wechat_credentials_auto_dry_run");
      assert.equal(fetchCount, 0);

      // Strict mode without --dry-run or --allow-missing-creds-dry-run must fail closed
      await assert.rejects(
        () =>
          runWechatDraftSync({
            repoRoot: tmpRepo,
            date: "2026-11-29",
            dryRun: false,
            skipGitCheck: true,
            env: {},
            fetchImpl: spyFetch,
          }),
        /WECHAT_APPID/,
      );
    } finally {
      rmSync(tmpRepo, { recursive: true, force: true });
    }
  });

  it("executes mocked stable_token -> material/add_material -> (uploadimg) -> draft/add, asserts zero mass-publish calls & enforces idempotency lock", async () => {
    const tmpRepo = createTempRepoFixture("lexai-g4-wx-mock-");
    try {
      const coverPath = path.join(tmpRepo, "design", "assets", "covers", "2026-11-29-wechat-cover.jpg");
      writeFileSync(coverPath, Buffer.from([0xff, 0xd8, 0xff, 0xd9]));

      const recordedRequests = [];
      let uploadedDraftBody = null;
      const mockFetch = async (url, init = {}) => {
        const u = new URL(String(url));
        assert.equal(init.redirect, "error");
        recordedRequests.push({
          pathname: u.pathname,
          method: init.method,
          query: Object.fromEntries(u.searchParams.entries()),
        });

        if (u.pathname === "/cgi-bin/stable_token") {
          const parsedBody = JSON.parse(init.body);
          assert.equal(parsedBody.grant_type, "client_credential");
          assert.equal(parsedBody.appid, "wx_test_appid_123");
          assert.equal(parsedBody.secret, "secret_never_leak_999");
          return new Response(
            JSON.stringify({ access_token: "token_secret_abc", expires_in: 7200 }),
            { status: 200 },
          );
        }
        if (u.pathname === "/cgi-bin/material/add_material") {
          assert.equal(u.searchParams.get("type"), "image");
          assert.ok(init.body instanceof FormData);
          assert.ok(init.body.get("media"));
          return new Response(
            JSON.stringify({ media_id: "MEDIA_COVER_001", url: "https://mmbiz.qpic.cn/cover.jpg" }),
            { status: 200 },
          );
        }
        if (u.pathname === "/cgi-bin/media/uploadimg") {
          assert.ok(init.body instanceof FormData);
          return new Response(
            JSON.stringify({ url: "https://mmbiz.qpic.cn/body-img.jpg" }),
            { status: 200 },
          );
        }
        if (u.pathname === "/cgi-bin/draft/add") {
          uploadedDraftBody = JSON.parse(init.body);
          return new Response(JSON.stringify({ media_id: "DRAFT_ID_20261129" }), {
            status: 200,
          });
        }
        throw new Error(`Unexpected endpoint: ${u.pathname}`);
      };

      const fakeConverter = ({ outputPath }) => {
        mkdirSync(path.dirname(outputPath), { recursive: true });
        writeFileSync(outputPath, Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
        return { outputPath, mimeType: "image/jpeg", bytes: 4 };
      };

      const res1 = await runWechatDraftSync({
        repoRoot: tmpRepo,
        date: "2026-11-29",
        skipGitCheck: true,
        env: { WECHAT_APPID: "wx_test_appid_123", WECHAT_APPSECRET: "secret_never_leak_999" },
        fetchImpl: mockFetch,
        imageProcessor: { convertToJpegForWechat: fakeConverter },
      });

      assert.equal(res1.status, "pushed");
      assert.equal(res1.receipt.draftMediaId, "DRAFT_ID_20261129");
      assert.equal(recordedRequests[0].pathname, "/cgi-bin/stable_token");
      assert.equal(recordedRequests[1].pathname, "/cgi-bin/material/add_material");
      assert.ok(recordedRequests.some((r) => r.pathname === "/cgi-bin/media/uploadimg"));
      assert.equal(recordedRequests[recordedRequests.length - 1].pathname, "/cgi-bin/draft/add");

      for (const req of recordedRequests) {
        assert.equal(/(?:freepublish|message\/mass|\/sendall|\/publish)/i.test(req.pathname), false);
      }

      assert.equal(uploadedDraftBody.articles[0].thumb_media_id, "MEDIA_COVER_001");
      assert.match(uploadedDraftBody.articles[0].content, /https:\/\/mmbiz\.qpic\.cn\/body-img\.jpg/);
      assert.equal(
        readFileSync(res1.receiptPath, "utf8").includes("secret_never_leak_999"),
        false,
      );

      // Second call hits idempotency lock -> ZERO API calls
      const callsBeforeSecondRun = recordedRequests.length;
      const res2 = await runWechatDraftSync({
        repoRoot: tmpRepo,
        date: "2026-11-29",
        skipGitCheck: true,
        env: { WECHAT_APPID: "wx_test_appid_123", WECHAT_APPSECRET: "secret_never_leak_999" },
        fetchImpl: mockFetch,
        imageProcessor: { convertToJpegForWechat: fakeConverter },
      });
      assert.equal(res2.status, "already_pushed");
      assert.equal(recordedRequests.length, callsBeforeSecondRun);

      // Also verify direct 3-step chain (uploadBodyImages: false)
      const res3 = await runWechatDraftSync({
        repoRoot: tmpRepo,
        date: "2026-11-29",
        skipGitCheck: true,
        force: true,
        uploadBodyImages: false,
        env: { WECHAT_APPID: "wx_test_appid_123", WECHAT_APPSECRET: "secret_never_leak_999" },
        fetchImpl: mockFetch,
      });
      assert.equal(res3.status, "pushed");
      assert.deepEqual(
        recordedRequests.slice(callsBeforeSecondRun).map((r) => r.pathname),
        ["/cgi-bin/stable_token", "/cgi-bin/material/add_material", "/cgi-bin/draft/add"],
      );
    } finally {
      rmSync(tmpRepo, { recursive: true, force: true });
    }
  });

  it("enforces local branch lag guard and returns pending_merge when edition is not merged into main", () => {
    const tmpRepo = createTempRepoFixture("lexai-g4-wx-git-");
    try {
      const lagExec = (_cmd, args) => {
        if (args[0] === "branch") return "main\n";
        if (args[0] === "fetch") return "";
        if (args[0] === "rev-list") return "3\n";
        return "";
      };
      assert.throws(
        () => checkBranchMergeStatus({ repoRoot: tmpRepo, date: "2026-11-29", execImpl: lagExec }),
        /落后 origin\/main 3 个提交/,
      );

      const unmergedExec = (_cmd, args) => {
        if (args[0] === "branch") return "main\n";
        if (args[0] === "fetch") return "";
        if (args[0] === "rev-list") return "0\n";
        if (args[0] === "ls-tree") return "";
        return "";
      };
      const pending = checkBranchMergeStatus({
        repoRoot: tmpRepo,
        date: "2026-11-29",
        execImpl: unmergedExec,
      });
      assert.equal(pending.ready, false);
      assert.equal(pending.status, "pending_merge");
    } finally {
      rmSync(tmpRepo, { recursive: true, force: true });
    }
  });
});

describe("LD-G4-02 Suite 4: Weekly Non-Picked Image Pruning & Zero-404 Fallback", () => {
  it("retains notebook-picks.json curated picks + 5 baseline v3 WebPs, deletes non-picked files, updates imageUrl & ASSETS.md, and builds web cleanly", () => {
    const tmpRepo = createTempRepoFixture("lexai-g4-prune-");
    try {
      const illusDir = path.join(tmpRepo, "design", "assets", "illustrations");
      const visualsDir = path.join(tmpRepo, "data", "visuals");
      mkdirSync(visualsDir, { recursive: true });

      const keptFile = "2026-11-29-practice-prod-20261129-01.webp";
      const prunedFileA = "2026-11-29-regulation-prod-20261129-02.webp";
      const prunedFileB = "2026-11-29-cases-prod-20261129-04.webp";
      cpSync(path.join(illusDir, "baseline-practice-v3.webp"), path.join(illusDir, keptFile));
      cpSync(path.join(illusDir, "baseline-regulation-v3.webp"), path.join(illusDir, prunedFileA));
      cpSync(path.join(illusDir, "baseline-cases-v3.webp"), path.join(illusDir, prunedFileB));

      // Curated pick allowlist only retains prod-20261129-01
      writeFileSync(
        path.join(tmpRepo, "data", "notebook-picks.json"),
        JSON.stringify(
          {
            schema_version: "1.0",
            weeks: {
              "2026-W48": {
                item_ids: ["prod-20261129-01"],
                extra_urls: [],
              },
            },
          },
          null,
          2,
        ),
      );

      const visualManifest = {
        schema_version: "1.0",
        date: "2026-11-29",
        items: {
          "prod-20261129-01": {
            item_id: "prod-20261129-01",
            category: "实务与工具",
            category_slug: "practice",
            image_path: `design/assets/illustrations/${keptFile}`,
            imageUrl: `/assets/illustrations/${keptFile}`,
            fallback: false,
          },
          "prod-20261129-02": {
            item_id: "prod-20261129-02",
            category: "监管与合规",
            category_slug: "regulation",
            image_path: `design/assets/illustrations/${prunedFileA}`,
            imageUrl: `/assets/illustrations/${prunedFileA}`,
            fallback: false,
          },
          "prod-20261129-04": {
            item_id: "prod-20261129-04",
            category: "判例与学术",
            category_slug: "cases",
            image_path: `design/assets/illustrations/${prunedFileB}`,
            imageUrl: `/assets/illustrations/${prunedFileB}`,
            fallback: false,
          },
        },
      };
      writeFileSync(
        path.join(visualsDir, "2026-11-29.json"),
        `${JSON.stringify(visualManifest, null, 2)}\n`,
      );

      upsertDailyAssetRecords(tmpRepo, [
        {
          path: `design/assets/illustrations/${keptFile}`,
          category: "实务与工具",
          categorySlug: "practice",
          width: 1584,
          height: 672,
          bytes: 108480,
          date: "2026-11-29",
          prompt: "test prompt kept",
        },
        {
          path: `design/assets/illustrations/${prunedFileA}`,
          category: "监管与合规",
          categorySlug: "regulation",
          width: 1584,
          height: 672,
          bytes: 112676,
          date: "2026-11-29",
          prompt: "test prompt pruned A",
        },
        {
          path: `design/assets/illustrations/${prunedFileB}`,
          category: "判例与学术",
          categorySlug: "cases",
          width: 1584,
          height: 672,
          bytes: 116132,
          date: "2026-11-29",
          prompt: "test prompt pruned B",
        },
      ]);

      // 1. Dry-run must leave all files & manifests untouched
      const dryPrune = pruneNonCuratedVisuals({ repoRoot: tmpRepo, dryRun: true });
      assert.equal(dryPrune.deletedFiles.length, 2);
      assert.equal(existsSync(path.join(illusDir, prunedFileA)), true);
      assert.equal(existsSync(path.join(illusDir, prunedFileB)), true);

      // 2. Execute pruning
      const pruneRes = pruneNonCuratedVisuals({ repoRoot: tmpRepo, dryRun: false });
      assert.equal(pruneRes.keptBaselines.length, 5);
      assert.equal(pruneRes.keptCurated.length, 1);
      assert.equal(pruneRes.keptCurated[0].itemId, "prod-20261129-01");
      assert.equal(pruneRes.deletedFiles.length, 2);

      // Verify disk state
      assert.equal(existsSync(path.join(illusDir, keptFile)), true);
      assert.equal(existsSync(path.join(illusDir, prunedFileA)), false);
      assert.equal(existsSync(path.join(illusDir, prunedFileB)), false);
      for (const cat of OFFICIAL_CATEGORIES) {
        assert.equal(existsSync(path.join(tmpRepo, baselineRelativePath(cat))), true);
      }

      // Verify manifest imageUrl fallback (zero 404s)
      const updatedManifest = JSON.parse(
        readFileSync(path.join(visualsDir, "2026-11-29.json"), "utf8"),
      );
      assert.equal(
        updatedManifest.items["prod-20261129-01"].imageUrl,
        `/assets/illustrations/${keptFile}`,
      );
      assert.equal(
        updatedManifest.items["prod-20261129-02"].imageUrl,
        "/assets/illustrations/baseline-regulation-v3.webp",
      );
      assert.equal(updatedManifest.items["prod-20261129-02"].fallback, true);
      assert.equal(
        updatedManifest.items["prod-20261129-04"].imageUrl,
        "/assets/illustrations/baseline-cases-v3.webp",
      );

      // Verify ASSETS.md keeps curated & Gate 1 baselines while removing deleted files without duplicate "---"
      const assetsAfter = readFileSync(path.join(tmpRepo, "design", "ASSETS.md"), "utf8");
      assert.equal(assetsAfter.includes(keptFile), true);
      assert.equal(assetsAfter.includes(prunedFileA), false);
      assert.equal(assetsAfter.includes(prunedFileB), false);
      assert.match(assetsAfter, /baseline-regulation-v3\.webp/);
      assert.doesNotMatch(assetsAfter, /---\n\n---/);

      // Second consecutive removeAssetRecordsByPaths call keeps identical separator count
      const hrBeforeSecondPrune = (assetsAfter.match(/^---$/gm) || []).length;
      removeAssetRecordsByPaths(tmpRepo, ["non-existent-file.webp"], {
        prunedAt: "2026-12-06T14:30:00.000Z",
      });
      const assetsAfterSecondPrune = readFileSync(path.join(tmpRepo, "design", "ASSETS.md"), "utf8");
      assert.equal((assetsAfterSecondPrune.match(/^---$/gm) || []).length, hrBeforeSecondPrune);
      assert.doesNotMatch(assetsAfterSecondPrune, /---\n\n---/);

      // Verify dual-export & static web build work cleanly with pruned visuals (zero 404 refs)
      const distOut = path.join(tmpRepo, "dist-check");
      const built = buildWebSite({
        inDir: path.join(tmpRepo, "data", "bundles"),
        outDir: distOut,
        approvedOnly: true,
        isPublic: true,
        webBaseUrl: "https://lexaidaily.pages.dev",
        repoRoot: tmpRepo,
      });
      const builtEdition = JSON.parse(
        readFileSync(path.join(built.outDir, "data", "2026-11-29.json"), "utf8"),
      );
      for (const item of builtEdition.items) {
        if (item.imageUrl) {
          const relAsset = item.imageUrl.replace(/^\/+/, "");
          assert.equal(
            existsSync(path.join(built.outDir, relAsset)),
            true,
            `构建产物缺少引用的图片（404 裂图）：${item.imageUrl}`,
          );
        }
      }
      assert.equal(
        builtEdition.items.find((i) => i.id === "prod-20261129-01")?.imageUrl,
        `/assets/illustrations/${keptFile}`,
      );
      assert.equal(
        builtEdition.items.find((i) => i.id === "prod-20261129-02")?.imageUrl,
        "/assets/illustrations/baseline-regulation-v3.webp",
      );
    } finally {
      rmSync(tmpRepo, { recursive: true, force: true });
    }
  });
});

describe("LD-G4-02 Suite 5: Antigravity Sidecar Schedules, Frozen Baselines & Zero New Dependencies", () => {
  it("renders valid Antigravity sidecar configs for 07:35, 08:10-12:00 polling, and Fri 22:30 pruning without wildcards", () => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), "lexai-g4-sidecars-"));
    const persistentRepo = path.join(tmpDir, "LexAIDaily-main");
    const fakeConfigDir = path.join(tmpDir, "config");
    mkdirSync(persistentRepo, { recursive: true });
    mkdirSync(fakeConfigDir, { recursive: true });

    try {
      const rendered = renderAutomationConfigs({
        repoDir: persistentRepo,
        allowEphemeralPath: true,
      });
      assert.equal(rendered.length, 3);
      assert.equal(rendered[0].config.args[0], "CRON_TZ=Asia/Shanghai 35 7 * * *");
      assert.equal(rendered[1].config.args[0], "CRON_TZ=Asia/Shanghai 10,25,40,55 8-12 * * *");
      assert.equal(rendered[2].config.args[0], "CRON_TZ=Asia/Shanghai 30 22 * * 5");

      for (const item of rendered) {
        validateSidecarConfig(item.id, item.config);
      }

      const installed = installAutomationSidecars({
        repoDir: persistentRepo,
        configDir: fakeConfigDir,
        dryRun: false,
        allowEphemeralPath: true,
      });
      assert.equal(installed.installed.length, 3);
      for (const item of installed.installed) {
        assert.equal(existsSync(item.targetPath), true);
      }
      assert.equal(existsSync(path.join(fakeConfigDir, "user_config.json")), false);

      assert.throws(
        () => assertPersistentRepoDir(persistentRepo),
        /临时工作区/,
      );
      assert.throws(
        () =>
          assertPersistentRepoDir(
            "/Users/example/.gemini/antigravity/worktrees/LexAIDaily/issue106",
          ),
        /临时工作区/,
      );
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("preserves all 5 frozen baseline files and keeps package.json / package-lock.json dependencies untouched", () => {
    const pkg = JSON.parse(readFileSync(path.join(REPO_ROOT, "package.json"), "utf8"));
    assert.equal(Object.keys(pkg.dependencies).length, 8);
    assert.equal(pkg.devDependencies, undefined);
    assert.equal(pkg.optionalDependencies, undefined);

    const frozenFiles = [
      "README.md",
      "ROADMAP.md",
      "AGENTS.md",
      "design/prototype/index.html",
      "schemas/candidate-item.schema.json",
    ];
    const dirtyFrozen = execFileSync(
      "git",
      ["status", "--porcelain", "--", ...frozenFiles],
      { cwd: REPO_ROOT, encoding: "utf8" },
    ).trim();
    assert.equal(dirtyFrozen, "", `冻结基线文件存在未提交变更：${dirtyFrozen}`);

    // When main or origin/main ref exists (local dev), also verify committed diff against base
    let baseRef = null;
    for (const candidateRef of ["main", "origin/main"]) {
      try {
        execFileSync("git", ["rev-parse", "--verify", candidateRef], {
          cwd: REPO_ROOT,
          stdio: "ignore",
        });
        baseRef = candidateRef;
        break;
      } catch {
        // Shallow CI checkouts may omit local main ref
      }
    }
    if (baseRef) {
      const diffFiles = execFileSync(
        "git",
        ["diff", "--name-only", baseRef, "--", ...frozenFiles],
        { cwd: REPO_ROOT, encoding: "utf8" },
      ).trim();
      assert.equal(diffFiles, "", `冻结基线文件被意外修改：${diffFiles}`);
    }

    const candidateSchema = JSON.parse(
      readFileSync(path.join(REPO_ROOT, "schemas", "candidate-item.schema.json"), "utf8"),
    );
    assert.equal(candidateSchema.additionalProperties, false);
    assert.equal("imageUrl" in candidateSchema.properties, false);

    // Sanity check CLI help commands exit cleanly
    for (const script of [
      "scripts/ops/daily-visuals.mjs",
      "scripts/ops/wechat-draft.mjs",
      "scripts/ops/prune-visuals.mjs",
      "scripts/ops/automations.mjs",
    ]) {
      const p = spawnSync(process.execPath, [path.join(REPO_ROOT, script), "--help"], {
        cwd: REPO_ROOT,
        encoding: "utf8",
      });
      assert.equal(p.status, 0, `${script} --help 应退出码 0`);
    }
  });
});

describe("Hybrid 2-Day Illustration Reuse & Built-In Baseline Fallback", () => {
  it("mixes D-1 and D-2 same-category illustrations without duplicates, ignores D-3+, circuit-breaks on HTTP 429 quota exhaustion, and falls back to built-in baselines when exhausted", async () => {
    const tmpRepo = createTempRepoFixture("lexai-hybrid-fallback-");
    try {
      const illusDir = path.join(tmpRepo, "design", "assets", "illustrations");
      const basePractice = path.join(illusDir, "baseline-practice-v3.webp");
      const baseCases = path.join(illusDir, "baseline-cases-v3.webp");

      // Seed D-1 (2026-12-16) and D-2 (2026-12-15) illustrations, plus an older D-3 (2026-12-14) file that MUST NOT be reused on 2026-12-17
      const d1Practice = "2026-12-16-practice-d1-a.webp";
      const d2Practice = "2026-12-15-practice-d2-b.webp";
      const d3PracticeOld = "2026-12-14-practice-d3-too-old.webp";
      const d2Cases = "2026-12-15-cases-d2-c.webp";
      cpSync(basePractice, path.join(illusDir, d1Practice));
      cpSync(basePractice, path.join(illusDir, d2Practice));
      cpSync(basePractice, path.join(illusDir, d3PracticeOld));
      cpSync(baseCases, path.join(illusDir, d2Cases));

      // Verify direct picker mixes D-1 and D-2, excludes D-3, and falls back to baseline on 3rd practice item
      const picker = createHybridIllustrationFallbackPicker({
        repoRoot: tmpRepo,
        date: "2026-12-17",
        lookbackDays: 2,
      });
      const p1 = picker.pickFallback("实务与工具");
      const p2 = picker.pickFallback("实务与工具");
      const p3 = picker.pickFallback("实务与工具");
      assert.equal(p1.fallback_tier, "recent-2d-reuse");
      assert.equal(p2.fallback_tier, "recent-2d-reuse");
      assert.notEqual(p1.image_path, p2.image_path, "同一期内复用配图严禁重复");
      assert.deepEqual(
        new Set([p1.reused_from_date, p2.reused_from_date]),
        new Set(["2026-12-16", "2026-12-15"]),
        "应混合复用前两天 D-1 与 D-2 的配图",
      );
      assert.equal(p3.fallback_tier, "baseline", "前两天同分类不够时应回退仓库内置 baseline");
      assert.equal(p3.image_path, "design/assets/illustrations/baseline-practice-v3.webp");

      // Build a 2026-12-17 public bundle with 4 practice items + 2 cases items
      const baseBundle = JSON.parse(
        readFileSync(path.join(tmpRepo, "data", "bundles", "2026-11-29.json"), "utf8"),
      );
      const templateItem = baseBundle.items[0];
      const makeItem = (idx, category, headline = false) => ({
        ...structuredClone(templateItem),
        id: `cand-20261217-0${idx}`,
        category,
        headline,
        review_status: "approved",
        published_at: "2026-12-17",
        source_domain: "www.artificial-lawyer.com",
        source_url: `https://www.artificial-lawyer.com/2026/12/17/story-${idx}/`,
        title: `2026-12-17 法律 AI 实务测试条目 #${idx}`,
      });
      const bundle1217 = {
        ...baseBundle,
        meta: {
          ...baseBundle.meta,
          date: "2026-12-17",
          issue: "第 009 期",
          date_line: "2026-12-17 · 星期四 · 第 009 期",
          internal: false,
          web_detail_url: "https://lexaidaily.pages.dev/d/2026-12-17",
        },
        items: [
          makeItem(1, "实务与工具", true), // Will succeed before quota runs out
          makeItem(2, "实务与工具"),       // Hits HTTP 429 -> opens circuit -> reuses D-1/D-2
          makeItem(3, "实务与工具"),       // Circuit open (no extra API call!) -> reuses remaining D-1/D-2
          makeItem(4, "实务与工具"),       // 2-day practice pool exhausted -> baseline-practice-v3.webp
          makeItem(5, "判例与学术"),       // Reuses d2Cases
          makeItem(6, "判例与学术"),       // 2-day cases pool exhausted -> baseline-cases-v3.webp
        ],
      };
      const bundle1217Path = path.join(tmpRepo, "data", "bundles", "2026-12-17.json");
      writeFileSync(bundle1217Path, `${JSON.stringify(bundle1217, null, 2)}\n`, "utf8");

      const fakeJpegHeader = Buffer.from([
        0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01,
        0x00, 0x01, 0x00, 0x00, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x01, 0x7f, 0x03, 0x84, 0x03, 0x01, 0x22,
        0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01, 0xff, 0xd9,
      ]);
      const imageProcessor = {
        processArticleIllustration({ outputPath }) {
          mkdirSync(path.dirname(outputPath), { recursive: true });
          cpSync(basePractice, outputPath);
          return { outputPath, ...inspectWebp(outputPath) };
        },
        processWechatCover({ outputPath }) {
          mkdirSync(path.dirname(outputPath), { recursive: true });
          writeFileSync(outputPath, fakeJpegHeader);
          return { outputPath, ...inspectJpeg(outputPath) };
        },
        inspectWebp,
        inspectJpeg,
      };

      // Simulate Gemini Image API succeeding on item #1, then returning HTTP 429 quota exhausted on item #2
      let geminiImageApiCalls = 0;
      const sampleBase64 = readFileSync(basePractice).toString("base64");
      const mockFetch = async (url) => {
        if (String(url).includes("generativelanguage.googleapis.com")) {
          geminiImageApiCalls += 1;
          if (geminiImageApiCalls === 1) {
            return new Response(
              JSON.stringify({
                candidates: [
                  {
                    content: {
                      parts: [{ inlineData: { mimeType: "image/webp", data: sampleBase64 } }],
                    },
                  },
                ],
              }),
              { status: 200, headers: { "content-type": "application/json" } },
            );
          }
          return new Response(JSON.stringify({ error: { status: "RESOURCE_EXHAUSTED" } }), {
            status: 429,
            headers: { "content-type": "application/json" },
          });
        }
        return new Response("{}", { status: 500 });
      };

      const visualsRes = await runDailyVisuals({
        repoRoot: tmpRepo,
        date: "2026-12-17",
        maxItems: 10,
        offline: false,
        env: { GEMINI_API_KEY: "mock-gemini-key" },
        fetchImpl: mockFetch,
        imageProcessor,
      });

      // Item #1 succeeded (1 call), Item #2 hit 429 (up to 2 calls with retry=1), Items #3..#6 short-circuited with 0 extra Gemini calls
      assert.ok(geminiImageApiCalls >= 2 && geminiImageApiCalls <= 3, `429 熔断后不应继续请求剩余条目（实际 ${geminiImageApiCalls} 次）`);

      const items = visualsRes.manifest.items;
      assert.equal(items["cand-20261217-01"].fallback, false);
      assert.match(items["cand-20261217-01"].image_path, /2026-12-17-practice-cand-20261217-01\.webp$/);

      assert.equal(items["cand-20261217-02"].fallback, true);
      assert.equal(items["cand-20261217-02"].fallback_tier, "recent-2d-reuse");
      assert.equal(items["cand-20261217-03"].fallback, true);
      assert.equal(items["cand-20261217-03"].fallback_tier, "recent-2d-reuse");
      assert.deepEqual(
        new Set([items["cand-20261217-02"].imageUrl, items["cand-20261217-03"].imageUrl]),
        new Set([`/assets/illustrations/${d1Practice}`, `/assets/illustrations/${d2Practice}`]),
      );

      // Item #4: D-1 + D-2 practice pool exhausted, D-3 ignored -> built-in baseline
      assert.equal(items["cand-20261217-04"].fallback_tier, "baseline");
      assert.equal(items["cand-20261217-04"].imageUrl, "/assets/illustrations/baseline-practice-v3.webp");

      // Item #5 reuses d2Cases; Item #6 falls back to baseline-cases-v3.webp
      assert.equal(items["cand-20261217-05"].fallback_tier, "recent-2d-reuse");
      assert.equal(items["cand-20261217-05"].imageUrl, `/assets/illustrations/${d2Cases}`);
      assert.equal(items["cand-20261217-06"].fallback_tier, "baseline");
      assert.equal(items["cand-20261217-06"].imageUrl, "/assets/illustrations/baseline-cases-v3.webp");

      // Preview comment distinguishes newly generated, reused D-1/D-2, and baseline fallback
      const previewMd = formatDraftPrPreviewComment(visualsRes);
      assert.match(previewMd, /✅ 已生成/);
      assert.match(previewMd, /♻️ 复用 2026-12-16/);
      assert.match(previewMd, /♻️ 复用 2026-12-15/);
      assert.match(previewMd, /回退基准图/);

      // End-to-end buildWebSite MUST export the hybrid-reused D-1/D-2 URLs (not overwrite with baseline) and pass zero-404 check
      const distOut = path.join(tmpRepo, "dist-hybrid");
      const built = buildWebSite({
        inDir: path.join(tmpRepo, "data", "bundles"),
        outDir: distOut,
        approvedOnly: true,
        isPublic: true,
        webBaseUrl: "https://lexaidaily.pages.dev",
        repoRoot: tmpRepo,
      });
      const webEd = JSON.parse(readFileSync(path.join(built.outDir, "data", "2026-12-17.json"), "utf8"));
      const byId = Object.fromEntries(webEd.items.map((it) => [it.id, it.imageUrl]));
      assert.equal(byId["cand-20261217-02"], items["cand-20261217-02"].imageUrl);
      assert.equal(byId["cand-20261217-03"], items["cand-20261217-03"].imageUrl);
      assert.equal(byId["cand-20261217-04"], "/assets/illustrations/baseline-practice-v3.webp");
      assert.equal(byId["cand-20261217-05"], `/assets/illustrations/${d2Cases}`);
      assert.equal(byId["cand-20261217-06"], "/assets/illustrations/baseline-cases-v3.webp");
      for (const it of webEd.items) {
        assert.equal(
          existsSync(path.join(built.outDir, it.imageUrl.replace(/^\/+/, ""))),
          true,
          `dist 缺少配图文件：${it.imageUrl}`,
        );
      }

      // Weekly pruning guard: --up-to-window keeps 2-day rolling buffer, and protects historical files reused by curated picks
      assert.equal(resolveUpToWindowBeforeDate("2026-12-18", 2), "2026-12-16");
      writeFileSync(
        path.join(tmpRepo, "data", "notebook-picks.json"),
        JSON.stringify(
          {
            schema_version: "1.0",
            weeks: { "2026-W51": { item_ids: ["cand-20261217-05"], extra_urls: [] } },
          },
          null,
          2,
        ),
      );
      const pruneRes = pruneNonCuratedVisuals({
        repoRoot: tmpRepo,
        beforeDate: "2026-12-16",
        dryRun: false,
      });
      // d2Cases (2026-12-15) is <= 2026-12-16, BUT referenced by curated pick cand-20261217-05 AND out-of-window 2026-12-17 manifest -> MUST be preserved!
      assert.equal(existsSync(path.join(illusDir, d2Cases)), true);
      assert.equal(existsSync(path.join(illusDir, d1Practice)), true);
      assert.equal(existsSync(path.join(illusDir, d2Practice)), true);
      // Unreferenced D-3 file (2026-12-14) IS pruned cleanly
      assert.equal(
        pruneRes.deletedFiles.some((f) => f.filename === d3PracticeOld),
        true,
      );
    } finally {
      rmSync(tmpRepo, { recursive: true, force: true });
    }
  });

  it("approveDailyEdition backfills items outside Top-10 using unused D-1/D-2 illustrations before built-in baselines", () => {
    const tmpRepo = createTempRepoFixture("lexai-approve-hybrid-");
    try {
      const illusDir = path.join(tmpRepo, "design", "assets", "illustrations");
      const basePractice = path.join(illusDir, "baseline-practice-v3.webp");
      const d1Used = "2026-12-16-practice-already-used.webp";
      const d2Free = "2026-12-15-practice-still-free.webp";
      cpSync(basePractice, path.join(illusDir, d1Used));
      cpSync(basePractice, path.join(illusDir, d2Free));

      const baseBundle = JSON.parse(
        readFileSync(path.join(tmpRepo, "data", "bundles", "2026-11-29.json"), "utf8"),
      );
      const tpl = baseBundle.items[0];
      const draftItems = [1, 2, 3].map((n) => ({
        ...structuredClone(tpl),
        id: `cand-1217-p${n}`,
        category: "实务与工具",
        headline: n === 1,
        review_status: "pending_review",
        published_at: "2026-12-17",
        source_url: `https://www.artificial-lawyer.com/2026/12/17/p-${n}/`,
      }));
      const candDir = path.join(tmpRepo, "data", "candidates", "2026-12-17");
      mkdirSync(candDir, { recursive: true });
      writeFileSync(
        path.join(candDir, "curated-draft.json"),
        JSON.stringify({ ...baseBundle, items: draftItems }, null, 2),
      );
      mkdirSync(path.join(tmpRepo, "data", "visuals"), { recursive: true });
      writeFileSync(
        path.join(tmpRepo, "data", "visuals", "2026-12-17.json"),
        JSON.stringify(
          {
            schema_version: "1.0",
            date: "2026-12-17",
            items: {
              "cand-1217-p1": {
                item_id: "cand-1217-p1",
                category: "实务与工具",
                category_slug: "practice",
                fallback: true,
                fallback_tier: "recent-2d-reuse",
                reused_from_date: "2026-12-16",
                image_path: `design/assets/illustrations/${d1Used}`,
                imageUrl: `/assets/illustrations/${d1Used}`,
              },
            },
          },
          null,
          2,
        ),
      );

      approveDailyEdition({
        repoRoot: tmpRepo,
        date: "2026-12-17",
        pick: "1,2,3",
        headline: "1",
      });

      const updated = JSON.parse(
        readFileSync(path.join(tmpRepo, "data", "visuals", "2026-12-17.json"), "utf8"),
      );
      // p1 already used d1Used -> p2 takes remaining d2Free -> p3 falls back to baseline-practice-v3.webp
      assert.equal(updated.items["cand-1217-p2"].imageUrl, `/assets/illustrations/${d2Free}`);
      assert.equal(updated.items["cand-1217-p2"].reused_from_date, "2026-12-15");
      assert.equal(
        updated.items["cand-1217-p3"].imageUrl,
        "/assets/illustrations/baseline-practice-v3.webp",
      );
      assert.equal(updated.items["cand-1217-p3"].fallback_tier, "baseline");
    } finally {
      rmSync(tmpRepo, { recursive: true, force: true });
    }
  });
});
