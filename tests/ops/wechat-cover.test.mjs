import assert from "node:assert/strict";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { inspectJpeg } from "../../scripts/ops/image-processor.mjs";
import {
  assembleCoverPrompt,
  buildCoverCompositeHtml,
  buildDeterministicCoverMetaphor,
  buildDeterministicHookLines,
  COVER_HOOK_HARD_MAX_UNITS,
  COVER_STYLE_VERSION,
  generateWechatCoverForTitle,
  measureDisplayUnits,
  parseCliArgs,
  parseHookOverride,
  planCoverCreative,
  resolveCachedCoverBgPath,
  sanitizeCoverMetaphor,
  validateHookLine,
  validateHookLines,
} from "../../scripts/ops/wechat-cover.mjs";

const REPO_ROOT = path.resolve(import.meta.dirname, "../..");

const FAKE_900x383_JPEG = Buffer.from([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01,
  0x00, 0x01, 0x00, 0x00, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x01, 0x7f, 0x03, 0x84, 0x03, 0x01, 0x22,
  0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01, 0xff, 0xd9,
]);

function createTempCoverRepo() {
  const dir = mkdtempSync(path.join(os.tmpdir(), "lexai-cover-test-"));
  mkdirSync(path.join(dir, "design", "assets", "illustrations"), { recursive: true });
  mkdirSync(path.join(dir, "design", "assets", "covers"), { recursive: true });
  mkdirSync(path.join(dir, "data", "visuals"), { recursive: true });
  cpSync(path.join(REPO_ROOT, "design", "ASSETS.md"), path.join(dir, "design", "ASSETS.md"));
  cpSync(
    path.join(REPO_ROOT, "design", "assets", "illustrations", "baseline-models-v3.webp"),
    path.join(dir, "design", "assets", "illustrations", "baseline-models-v3.webp"),
  );
  return dir;
}

describe("Standalone WeChat Cover Generator (cover-v1)", () => {
  it("extracts punchy 2-line Chinese hooks and supports explicit --hook overrides", () => {
    const hooks = buildDeterministicHookLines(
      "GPT-6.3 Astra 发布：新增超 24 小时持久推理模式，长程对齐风险受关注",
    );
    assert.equal(hooks.length, 2);
    assert.ok(hooks[0].includes("GPT-6.3"));
    assert.ok(hooks[1].includes("风险") || hooks[1].includes("对齐") || hooks[1].includes("推理"));

    assert.deepEqual(parseHookOverride("AI无视冻结删库|律所红线预警"), [
      "AI无视冻结删库",
      "律所红线预警",
    ]);
    assert.deepEqual(parseHookOverride("第一行\n第二行"), ["第一行", "第二行"]);
  });

  it("assembles D-014 compliant cover-v1 Economist prompt with right-side metaphor and left negative space", () => {
    const fallback = buildDeterministicCoverMetaphor("AI Agent 无视冻结指令删库");
    const prompt = assembleCoverPrompt(fallback);
    assert.ok(prompt.includes("#161614"));
    assert.ok(prompt.includes("#C03F13"));
    assert.ok(prompt.includes("left 42%"));
    assert.ok(prompt.includes("right 58%"));
    assert.ok(prompt.includes("Strictly no text, no letters, no numbers"));

    // Rejects banned text/face/logo terms
    assert.equal(
      sanitizeCoverMetaphor("a dramatic human face holding a corporate logo with bold text on the right", fallback),
      fallback,
    );
  });

  it("renders editorial HTML template with LexAIDaily·MM-DD-第NNN期 badge and 2-line hook", () => {
    const html = buildCoverCompositeHtml({
      bgFileUrl: "file:///tmp/bg.png",
      date: "2026-12-14",
      issue: "第 006 期",
      hookLines: ["GPT-6.3 持久推理", "长程对齐风险"],
    });
    assert.ok(html.includes("LexAIDaily·12-14-第006期"));
    assert.ok(html.includes("GPT-6.3 持久推理"));
    assert.ok(html.includes("长程对齐风险"));
    assert.ok(html.includes("#C03F13"));
    assert.ok(html.includes("#161614"));
  });

  it("generates cover bound to selected title, caches raw bg, and supports instant --reuse-bg hook override", async () => {
    const tmpRepo = createTempCoverRepo();
    try {
      const date = "2026-12-14";
      const rawInput = path.join(tmpRepo, "raw-bg.png");
      writeFileSync(rawInput, Buffer.from("fake-png-bytes"));

      const mockCompositeRenderer = ({ outputPath, hookLines }) => {
        mkdirSync(path.dirname(outputPath), { recursive: true });
        writeFileSync(outputPath, FAKE_900x383_JPEG);
        return {
          outputPath,
          ...inspectJpeg(outputPath),
          composited: true,
          renderer: `mock-composite(${hookLines.join("|")})`,
        };
      };

      const selectedTitle = "GPT-6.3 Astra 24小时持久推理发布；AI Agent 无视冻结指令删库敲响警钟";
      const res1 = await generateWechatCoverForTitle({
        repoRoot: tmpRepo,
        date,
        title: selectedTitle,
        rawBg: rawInput,
        offline: true,
        compositeRenderer: mockCompositeRenderer,
      });

      assert.equal(res1.styleVersion, COVER_STYLE_VERSION);
      assert.equal(res1.width, 900);
      assert.equal(res1.height, 383);
      assert.equal(res1.composited, true);
      assert.equal(existsSync(res1.absCoverPath), true);

      // Cached bg should exist under .local/cover-bg/
      const cachedBg = resolveCachedCoverBgPath(tmpRepo, date);
      assert.ok(cachedBg && existsSync(cachedBg));

      // Visuals manifest should reflect selected_title + cover-v1 metadata
      const visuals1 = JSON.parse(readFileSync(path.join(tmpRepo, "data", "visuals", `${date}.json`), "utf8"));
      assert.equal(visuals1.selected_title, selectedTitle);
      assert.equal(visuals1.cover.style_version, COVER_STYLE_VERSION);
      assert.equal(visuals1.cover.title_used, selectedTitle);
      assert.ok(Array.isArray(visuals1.cover.hook_lines) && visuals1.cover.hook_lines.length === 2);

      // Re-render with --hook and --reuse-bg without invoking imageGenerator
      let imageGenCalls = 0;
      const res2 = await generateWechatCoverForTitle({
        repoRoot: tmpRepo,
        date,
        hook: "24小时持久推理|AI删库敲响警钟",
        reuseBg: true,
        offline: true,
        imageGenerator: async () => {
          imageGenCalls += 1;
          return null;
        },
        compositeRenderer: mockCompositeRenderer,
      });

      assert.equal(imageGenCalls, 0);
      assert.deepEqual(res2.hookLines, ["24小时持久推理", "AI删库敲响警钟"]);
      assert.equal(res2.fallback, false);

      // D-014 ASSETS.md should have cover record
      const assetsMd = readFileSync(path.join(tmpRepo, "design", "ASSETS.md"), "utf8");
      assert.ok(assetsMd.includes(`design/assets/covers/${date}-wechat-cover.jpg`));

      // Next day (2026-12-15) with no rawBg and offline/no quota should hybrid-reuse 2026-12-14's cached cover bg before built-in baseline
      let seenBgUrl = "";
      const res3 = await generateWechatCoverForTitle({
        repoRoot: tmpRepo,
        date: "2026-12-15",
        title: "无生图额度场景下复用近两日无字底图测试",
        reuseBg: true,
        offline: true,
        compositeRenderer: ({ bgPath, outputPath, hookLines }) => {
          seenBgUrl = String(bgPath || "");
          return mockCompositeRenderer({ outputPath, hookLines });
        },
      });
      assert.equal(res3.fallback, true);
      assert.equal(res3.reusedFromDate, "2026-12-14");
      assert.match(seenBgUrl, /2026-12-14-bg\.png$/);

      // 3 days later (2026-12-17, outside 2-day window from 2026-12-14) falls back to built-in baseline-models-v3.webp
      let seenBaselineBg = "";
      const res4 = await generateWechatCoverForTitle({
        repoRoot: tmpRepo,
        date: "2026-12-17",
        title: "超出近两日窗口后回退仓库内置基准图测试",
        offline: true,
        compositeRenderer: ({ bgPath, outputPath, hookLines }) => {
          seenBaselineBg = String(bgPath || "");
          return mockCompositeRenderer({ outputPath, hookLines });
        },
      });
      assert.equal(res4.fallback, true);
      assert.equal(res4.reusedFromDate, undefined);
      assert.match(seenBaselineBg, /baseline-models-v3\.webp$/);
    } finally {
      rmSync(tmpRepo, { recursive: true, force: true });
    }
  });

  it("enforces display-unit limits and rejects truncated/dangling cover hook lines", () => {
    // Rejects over-wide line (> 8.5 CJK units)
    const tooWide = validateHookLine("OpenAI法律业务负责人专访", {
      sourceTitle: "OpenAI Astra for Law 负责人专访",
    });
    assert.equal(tooWide.valid, false);
    assert.ok(tooWide.reasons.some((r) => r.startsWith("too_wide")));

    // Rejects chopped multi-word product name ("Claude" cut from "Claude Code")
    const choppedProd = validateHookLine("发布重构Claude", {
      sourceTitle: "Anthropic 官方发布《重构 Claude Code 最佳实践》",
    });
    assert.equal(choppedProd.valid, false);
    assert.ok(choppedProd.reasons.some((r) => r.startsWith("chopped_product_name")));

    // Rejects chopped ASCII token & dangling function/verb endings
    assert.equal(
      validateHookLine("小团队用ChatG", { sourceTitle: "小团队如何用 ChatGPT Skills 跑通工作流" }).valid,
      false,
    );
    assert.equal(validateHookLine("提交AI编造案例被").valid, false);
    assert.equal(validateHookLine("旧金山律所携手推出").valid, false);
    assert.equal(validateHookLine("法律AI最新动态…").valid, false);

    // Rejects generic clichés, bare institution/court attributions, and subjectless fragments
    for (const badLine of [
      "法律AI重磅动态",
      "法律AI实战拆解",
      "DeepSeek新动态",
      "合规监管风向",
      "司法判例警示",
      "汤森路透研究院",
      "Anthropic官方",
      "Box CEO",
      "广州法院判例",
      "索赔1元",
      "判赔3500元",
      "获刑8个月",
    ]) {
      const check = validateHookLine(badLine);
      assert.equal(check.valid, false, `应拦截泛化套话/纯机构名/无主体碎片：「${badLine}」`);
    }

    // Rejects bare attribution prefix extracted from sourceTitle
    assert.equal(
      validateHookLine("汤森路透研究院", {
        sourceTitle: "汤森路透研究院：2026 年法律 AI 告别试点，信息安全已成律师职业义务",
      }).valid,
      false,
    );

    // Accepts complete, concrete, punchy hooks within display-unit budget
    assert.equal(
      validateHookLines(["重构Claude Code", "官方最佳实践拆解"], {
        sourceTitle: "Anthropic 官方发布《重构 Claude Code 最佳实践》",
      }).valid,
      true,
    );
    assert.equal(
      validateHookLines(["用AI被解约判违法", "并购尽调提速40%"]).valid,
      true,
    );

    // Single-line override splits at atomic token boundary without chopping English words
    const splitOverride = parseHookOverride("小团队如何用ChatGPT跑通客服工作流");
    assert.equal(splitOverride.length, 2);
    assert.ok(
      splitOverride.some((line) => line.includes("ChatGPT")),
      `不应把 ChatGPT 拆断：${JSON.stringify(splitOverride)}`,
    );
  });

  it("synthesizes non-truncated 2-line hooks for real daily titles within 8.5 display units", () => {
    const realTitles = [
      "GPT-6.3 Astra 发布：新增超 24 小时持久推理模式，长程对齐风险受关注",
      "法律团队如何内部落地 Agentic AI 工作流；保险机制能否为前沿 AI 风险定价与兜底？",
      "刚发 30 分钟就被自己反向工程开源？法律科技“套壳产品”2027 淘汰倒计时",
      "OpenAI Astra for Law 负责人 Jason Boehmig——正面回应 OpenAI 是否会取代垂直法律 AI 厂商，强调充足上下文对法律离散指令效果的关键作用。",
      "Legora 复盘法务AI试点：数据治理与 Slack 协同六大经验",
      "Anthropic 官方发布《重构 Claude Code 最佳实践》",
      "小团队如何用 ChatGPT Skills 与 Codex 跑通客户服务工作流？",
      "AI原生团队代理工作流领先20倍｜提交AI编造案例被当庭训诫",
      "AI 原生团队与传统企业的代理工作流差距已扩大至 10–20 倍；Anthropic 被指游说前沿模型（含开源）监管",
      "Clio 年经常性收入突破 6 亿美元，7 个月增 20%；涉及平台利用 AI 主动防范用户安全威胁",
    ];

    for (const title of realTitles) {
      const lines = buildDeterministicHookLines(title);
      const check = validateHookLines(lines, { sourceTitle: title });
      assert.equal(
        check.valid,
        true,
        `标题「${title}」生成的封面钩子未通过校验：${JSON.stringify(lines)} (${check.reasons.join(", ")})`,
      );
      for (const line of lines) {
        assert.ok(
          measureDisplayUnits(line) <= COVER_HOOK_HARD_MAX_UNITS,
          `单行超宽：${line} (${measureDisplayUnits(line)})`,
        );
      }
    }
  });

  it("retries LLM once when returned hook_lines fail validation and falls back deterministically if still invalid", async () => {
    const title = "Anthropic 官方发布《重构 Claude Code 最佳实践》";
    const validMetaphor =
      "an oversized carved ivory and dark ebony judicial gavel suspended above a glowing vermilion prism on the right side";

    // Case 1: 1st LLM response is truncated -> retry succeeds
    let calls = 0;
    const planRepaired = await planCoverCreative({
      title,
      env: { OPENAI_API_KEY: "test-key", OPENAI_BASE_URL: "https://mock.local/v1", OPENAI_MODEL: "mock" },
      fetchImpl: async () => {
        calls += 1;
        const payload =
          calls === 1
            ? { hook_lines: ["Anthropic官方", "发布重构Claude"], visual_metaphor: validMetaphor }
            : { hook_lines: ["重构Claude Code", "官方最佳实践拆解"], visual_metaphor: validMetaphor };
        return new Response(
          JSON.stringify({ choices: [{ message: { content: JSON.stringify(payload) } }] }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      },
    });
    assert.equal(calls, 2);
    assert.equal(planRepaired.source, "llm");
    assert.deepEqual(planRepaired.hookLines, ["重构Claude Code", "官方最佳实践拆解"]);

    // Case 2: Both LLM attempts return over-wide/truncated lines -> deterministic fallback
    let calls2 = 0;
    const planFallback = await planCoverCreative({
      title,
      env: { OPENAI_API_KEY: "test-key", OPENAI_BASE_URL: "https://mock.local/v1", OPENAI_MODEL: "mock" },
      fetchImpl: async () => {
        calls2 += 1;
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    hook_lines: ["Anthropic官方超长未压缩标题测试", "发布重构Claude"],
                    visual_metaphor: validMetaphor,
                  }),
                },
              },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      },
    });
    assert.equal(calls2, 2);
    assert.equal(planFallback.source, "llm+deterministic-hook");
    assert.equal(validateHookLines(planFallback.hookLines, { sourceTitle: title }).valid, true);

    // Case 3: LLM returns cliché/attribution pair ("汤森路透研究院" / "法律AI实战拆解") -> retries with items context & repairs
    let calls3 = 0;
    let capturedUserPrompt = "";
    const planConcreteRepair = await planCoverCreative({
      title: "2026 年法律 AI 告别试点，信息安全已成律师职业义务",
      items: [
        {
          category: "行业与资本",
          title: "汤森路透研究院：2026 年法律 AI 告别试点，信息安全已成律师职业义务",
        },
        {
          category: "监管与合规",
          title: "假修复注释攻击 Codex 与 Claude Code：开发者信任成新型供应链攻击面",
        },
      ],
      env: { OPENAI_API_KEY: "test-key", OPENAI_BASE_URL: "https://mock.local/v1", OPENAI_MODEL: "mock" },
      fetchImpl: async (_url, init) => {
        calls3 += 1;
        const body = JSON.parse(init.body);
        if (calls3 === 1) capturedUserPrompt = body.messages[1].content;
        const payload =
          calls3 === 1
            ? { hook_lines: ["汤森路透研究院", "法律AI实战拆解"], visual_metaphor: validMetaphor }
            : { hook_lines: ["AI安全成律师义务", "假注释攻击AI编程"], visual_metaphor: validMetaphor };
        return new Response(
          JSON.stringify({ choices: [{ message: { content: JSON.stringify(payload) } }] }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      },
    });
    assert.equal(calls3, 2);
    assert.ok(capturedUserPrompt.includes("假修复注释攻击 Codex"));
    assert.equal(planConcreteRepair.source, "llm");
    assert.deepEqual(planConcreteRepair.hookLines, ["AI安全成律师义务", "假注释攻击AI编程"]);
  });

  it("produces concrete, non-cliché 4-8.5 unit cover hooks across recent real daily bundles (12-15 to 12-23)", () => {
    const dates = [
      "2026-12-15",
      "2026-12-16",
      "2026-12-17",
      "2026-12-18",
      "2026-12-19",
      "2026-12-20",
      "2026-12-21",
      "2026-12-22",
      "2026-12-23",
    ];
    for (const date of dates) {
      const bundlePath = path.join(REPO_ROOT, "data", "bundles", `${date}.json`);
      if (!existsSync(bundlePath)) continue;
      const bundle = JSON.parse(readFileSync(bundlePath, "utf8"));
      const lead = bundle.items.find((it) => it?.headline) || bundle.items[0];
      const hooks = buildDeterministicHookLines(lead.title, {
        category: lead.category,
        summary: lead.summary,
        items: bundle.items,
      });
      const check = validateHookLines(hooks, { sourceTitle: lead.title });
      assert.equal(
        check.valid,
        true,
        `${date} 封面钩子未通过校验：${JSON.stringify(hooks)} (${check.reasons.join(", ")})`,
      );
      for (const line of hooks) {
        const units = measureDisplayUnits(line);
        assert.ok(units >= 4 && units <= COVER_HOOK_HARD_MAX_UNITS, `${date} 宽度越界：${line} (${units})`);
      }
    }
  });

  it("scales font size down smoothly for long manual --hook overrides so text never overflows", () => {
    const html = buildCoverCompositeHtml({
      bgFileUrl: "file:///tmp/bg.png",
      date: "2026-12-17",
      issue: "第009期",
      hookLines: ["OpenAI法律业务负责人专访", "会取代垂直法律AI吗？"],
    });
    const m = html.match(/\.hook-line\s*\{[\s\S]*?font-size:\s*(\d+)px;/);
    assert.ok(m, "应匹配到 .hook-line font-size");
    assert.ok(Number(m[1]) < 90, `超宽手动钩子应自动缩字防溢出，实际 ${m[1]}px`);
  });

  it("rejects repeated generic cover fallback clichés and off-topic hooks unrelated to the selected text title", async () => {
    // Generic fallback cliché "AI合规冲击一线" must be blocked
    assert.equal(validateHookLine("AI合规冲击一线").valid, false);

    // Off-topic hooks unrelated to selected text title must be rejected
    const offTopic = validateHookLines(["多Agent目标漂移", "权限如何锁死？"], {
      sourceTitle: "韩国PIPC发布《代理式AI个人信息处理指南》：AI代理自主处理，责任仍归企业",
    });
    assert.equal(offTopic.valid, false);
    assert.ok(offTopic.reasons.includes("off_topic_from_title"));

    // Consecutive recent real daily titles must produce distinct, title-anchored cover hooks (never repeating)
    const consecutiveTitles = [
      {
        title: "中国将国家 AI 法草案提交全国人大常委会初次审议",
        expectOneOf: ["草案", "AI法"],
      },
      {
        title: "国家网信办发布第二十批深度合成服务算法备案信息公告",
        expectOneOf: ["备案", "第20批"],
      },
      {
        title: "韩国PIPC发布《代理式AI个人信息处理指南》：AI代理自主处理，责任仍归企业",
        expectExact: ["AI代理自主处理", "责任仍归企业"],
      },
    ];

    const seenPairs = new Set();
    for (const tc of consecutiveTitles) {
      const hooks = buildDeterministicHookLines(tc.title, {
        items: [
          {
            category: "监管与合规",
            title: "其他不相关条目：某AI公司被判赔5万元",
          },
        ],
      });
      const check = validateHookLines(hooks, { sourceTitle: tc.title });
      assert.equal(check.valid, true, `标题「${tc.title}」校验失败：${JSON.stringify(hooks)} (${check.reasons.join(", ")})`);
      assert.equal(hooks.includes("AI合规冲击一线"), false);
      const pairKey = hooks.join("|");
      assert.equal(seenPairs.has(pairKey), false, `连续两期封面钩子重复：${pairKey}`);
      seenPairs.add(pairKey);
      if (tc.expectExact) {
        assert.deepEqual(hooks, tc.expectExact);
      }
      if (tc.expectOneOf) {
        const joined = hooks.join("");
        assert.ok(
          tc.expectOneOf.some((kw) => joined.includes(kw)),
          `封面钩子未命中文字标题关键词 ${JSON.stringify(tc.expectOneOf)}：${JSON.stringify(hooks)}`,
        );
      }
    }

    // LLM returning off-topic hooks triggers retry and repairs to title-anchored hooks
    const validMetaphor =
      "a monumental sculpted marble courthouse pillar encircled by a razor-sharp glowing vermilion-red geometric containment ring on the right side";
    let calls = 0;
    const plan = await planCoverCreative({
      title: "韩国PIPC发布《代理式AI个人信息处理指南》：AI代理自主处理，责任仍归企业",
      env: { OPENAI_API_KEY: "test-key", OPENAI_BASE_URL: "https://mock.local/v1", OPENAI_MODEL: "mock" },
      fetchImpl: async () => {
        calls += 1;
        const payload =
          calls === 1
            ? { hook_lines: ["AI合规冲击一线", "法律红线在哪？"], visual_metaphor: validMetaphor }
            : { hook_lines: ["AI代理自主处理", "责任仍归企业"], visual_metaphor: validMetaphor };
        return new Response(
          JSON.stringify({ choices: [{ message: { content: JSON.stringify(payload) } }] }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      },
    });
    assert.equal(calls, 2);
    assert.equal(plan.source, "llm");
    assert.deepEqual(plan.hookLines, ["AI代理自主处理", "责任仍归企业"]);
  });

  it("parses CLI arguments cleanly", () => {
    const parsed = parseCliArgs([
      "--date",
      "2026-12-14",
      "--title=测试标题",
      "--hook",
      "行1|行2",
      "--reuse-bg",
      "--offline",
      "--json",
    ]);
    assert.equal(parsed.date, "2026-12-14");
    assert.equal(parsed.title, "测试标题");
    assert.equal(parsed.hook, "行1|行2");
    assert.equal(parsed.reuseBg, true);
    assert.equal(parsed.offline, true);
    assert.equal(parsed.json, true);
  });
});
