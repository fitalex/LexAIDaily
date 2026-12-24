import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  buildWeeklyContentPack,
  detectForbiddenFullTextFields,
  generateTutorialDraft,
  parseTutorialMarkdown,
  REQUIRED_TUTORIAL_HEADINGS,
  runTutorialDraftCli,
  WEEKLY_PUBLISH_SLOT,
} from "../../scripts/export/weekly-tutorial-draft.mjs";
import {
  convertTutorialToVideoScript,
  renderVideoScriptMarkdown,
  runTutorialToVideoCli,
  validateVideoScriptContract,
} from "../../scripts/export/tutorial-to-video-script.mjs";

const HTTPS = (host, p = "") => `${"https"}://${host}${p}`;
const HTTP = (host, p = "") => `${"http"}://${host}${p}`;

function makeFixtureEditions() {
  return [
    {
      date: "2026-11-28",
      meta: { date: "2026-11-28", internal: true },
      items: [
        {
          id: "item-internal-skip",
          title: "内部试运行样稿（不得进入周度产线）",
          category: "监管与合规",
          headline: true,
          review_status: "approved",
          source_url: HTTPS("example.org", "/internal"),
          summary: "内部样稿摘要",
        },
      ],
    },
    {
      date: "2026-12-01",
      items: [
        {
          id: "item-20261201-01",
          title: "重磅：官方发布生成式 AI 辅助办案与证据核验指引",
          category: "监管与合规",
          headline: true,
          review_status: "approved",
          fact_tier: "confirmed_fact",
          source_name: "官方司法机构",
          source_url: HTTPS("cac.gov.cn", "/2026/ai-evidence-guide#top"),
          summary: "明确律师与法官使用生成式 AI 检索案例与审查电子证据时的披露边界与人工核验责任。",
          detail_analysis: {
            key_points: [
              "人工核验责任不可外包。指引要求所有 AI 生成的法条与判例引用须回查官方公开库并留存核验记录。",
              "商业秘密与个人隐私须前置脱敏。严禁将未公开卷宗直接输入公共对话模型。",
            ],
            evidence_quotes: [
              {
                text: "诉讼参与人提交的法律检索材料不得隐瞒实质性核验缺失。",
                locator: "指引第 8 条",
              },
            ],
            legal_commentary: "执业律师应立即在所内建立 AI 使用脱敏清单与二次核验签字流程。",
          },
          raw_html: "不应留存的外部原文全文",
        },
        {
          id: "item-20261201-02",
          title: "头部律所公开跨国并购尽调 Prompt 检查清单",
          category: "实务与工具",
          headline: false,
          review_status: "approved",
          fact_tier: "market_opinion",
          unverified: true,
          source_name: "律所实务专栏",
          source_url: HTTPS("law.example.com", "/ma-due-diligence-prompts"),
          summary: "拆解如何用结构化 Prompt 在尽调中快速定位控制权变更条款与争议解决漏洞。",
          detail_analysis: {
            key_points: ["先定字段再抽条款。将合同风险拆为固定三栏输出可显著降低漏检率。"],
            legal_commentary: "企业法务可直接复用其字段结构，但需按中国法口径校准违约责任条款。",
          },
        },
        {
          id: "item-20261201-pending",
          title: "未终审候选条目（应拦截）",
          category: "实务与工具",
          headline: true,
          review_status: "pending_review",
          source_url: HTTPS("law.example.com", "/pending"),
          summary: "未终审",
        },
        {
          id: "item-20261201-aihot",
          title: "聚合站链接（应拦截）",
          category: "行业动态",
          headline: true,
          review_status: "approved",
          source_url: HTTPS("aihot.news", "/blocked"),
          summary: "聚合站",
        },
      ],
    },
  ];
}

function makeFixturePicks() {
  return {
    schema_version: "1.0",
    weeks: {
      "2026-W49": {
        item_ids: ["item-20261201-02"],
        extra_urls: [
          {
            title: "Stanford 法律大模型幻觉基准报告",
            url: HTTPS("stanford.edu", "/ai-hallucination-benchmark"),
          },
          {
            title: "不安全外链应拦截",
            url: HTTP("example.com", "/bad"),
          },
        ],
      },
    },
  };
}

test("Stage 1: buildWeeklyContentPack 与 generateTutorialDraft 满足结构化模板与 ADR-0002 零原文红线", () => {
  const pack = buildWeeklyContentPack({
    editions: makeFixtureEditions(),
    picks: makeFixturePicks(),
    anchorDate: "2026-12-04",
  });

  assert.equal(pack.week_key, "2026-W49");
  assert.equal(pack.publish_slot, WEEKLY_PUBLISH_SLOT);
  assert.equal(pack.window.start_date, "2026-11-28");
  assert.equal(pack.window.end_date, "2026-12-04");
  assert.equal(pack.source_count, 3);
  assert.equal(pack.rejected_urls.length, 2);
  assert.deepEqual(detectForbiddenFullTextFields(pack), []);

  const draft = generateTutorialDraft(pack);
  assert.equal(draft.meta.status, "draft");
  assert.equal(draft.meta.week_key, "2026-W49");
  assert.equal(draft.meta.publish_slot, WEEKLY_PUBLISH_SLOT);
  assert.equal(draft.meta.source_count, 3);
  assert.equal(draft.markdown.includes("不应留存的外部原文全文"), false);
  assert.equal(draft.markdown.includes("aihot.news"), false);

  for (const heading of REQUIRED_TUTORIAL_HEADINGS) {
    assert.ok(
      draft.markdown.includes(`## ${heading}`),
      `长文初稿缺少必填板块：## ${heading}`,
    );
  }

  const parsed = parseTutorialMarkdown(draft.markdown);
  assert.equal(parsed.frontmatter.status, "draft");
  assert.equal(parsed.frontmatter.week_key, "2026-W49");
  assert.ok(parsed.pain_points.length >= 3);
  assert.ok(parsed.steps.length >= 3);
  assert.ok(parsed.prompt_template.length > 40);
  assert.ok(parsed.compliance_notes.some((n) => n.includes("unverified")));
  assert.equal(parsed.citations.length, 3);
  assert.equal(
    parsed.citations[0].url,
    HTTPS("cac.gov.cn", "/2026/ai-evidence-guide"),
  );
});

test("Stage 1 合规拦截: 拒绝含 raw_html/full_text 的 WeeklyContentPack 或空素材包", () => {
  const badPack = {
    week_key: "2026-W49",
    window: { start_date: "2026-11-28", end_date: "2026-12-04" },
    items: [
      {
        title: "含原文全文的非法包",
        source_url: HTTPS("cac.gov.cn", "/rule"),
        full_text: "这里是违规搬运的整篇原文全文...",
      },
    ],
  };

  assert.throws(
    () => generateTutorialDraft(badPack),
    /违反 ADR-0002 红线/,
  );

  assert.throws(
    () =>
      generateTutorialDraft({
        week_key: "2026-W49",
        window: { start_date: "2026-11-28", end_date: "2026-12-04" },
        items: [],
      }),
    /无有效一手合规素材/,
  );
});

test("Stage 2: 人审定稿门禁 + 长文转视频号口播/分镜脚本（Markdown + JSON 契约）", () => {
  const pack = buildWeeklyContentPack({
    editions: makeFixtureEditions(),
    picks: makeFixturePicks(),
    anchorDate: "2026-12-04",
  });
  const draft = generateTutorialDraft(pack);

  assert.throws(
    () => convertTutorialToVideoScript(draft.markdown),
    /人审定稿门禁拦截/,
  );

  const previewContract = convertTutorialToVideoScript(draft.markdown, {
    allowDraft: true,
  });
  assert.equal(previewContract.source_article_status, "draft");
  assert.equal(previewContract.ready_for_recording, false);

  const approvedMarkdown = draft.markdown.replace(
    'status: "draft"',
    'status: "approved"',
  );
  const contract = convertTutorialToVideoScript(approvedMarkdown);
  assert.equal(validateVideoScriptContract(contract), true);
  assert.equal(contract.artifact_type, "wechat_video_script");
  assert.equal(contract.week_key, "2026-W49");
  assert.equal(contract.publish_slot, WEEKLY_PUBLISH_SLOT);
  assert.equal(contract.source_article_status, "approved");
  assert.equal(contract.ready_for_recording, true);
  assert.equal(contract.hook_3s.timecode, "00:00-00:03");
  assert.equal(contract.scenes.length, 6);
  assert.equal(contract.scenes[0].timecode_start, "00:00");
  assert.equal(contract.scenes[0].timecode_end, "00:03");
  assert.ok(
    contract.estimated_duration_sec >= 180 &&
      contract.estimated_duration_sec <= 300,
    `预计时长应在 180–300 秒内，实际为 ${contract.estimated_duration_sec}s`,
  );
  assert.ok(contract.full_spoken_script.includes(contract.hook_3s.spoken_script));
  assert.ok(contract.closing_cta.spoken_script.includes("2026-W49"));
  assert.equal(
    contract.utm_links.video_hub,
    HTTPS("lexaidaily.pages.dev", "/?utm_source=video&utm_medium=weekly_tutorial&utm_campaign=2026-W49"),
  );
  assert.equal(contract.citations.length, 3);
  assert.ok(contract.prompt_template.length > 40);
  assert.ok(contract.key_takeaways.length >= 3);

  const md = renderVideoScriptMarkdown(contract);
  assert.match(md, /## 1\. 前 3 秒钩子（00:00–00:03）/);
  assert.match(md, /## 2\. 分镜与屏录脚本表/);
  assert.match(md, /## 3\. 逐字口播稿（提词器版）/);
  assert.match(md, /## 4\. 结尾导流话术（公众号 \+ 私域社群）/);
  assert.match(md, /## 5\. 合规避坑提醒与一手引用出处/);
  assert.match(md, /已通过文字层人审定稿/);
});

test("Stage 2 安全门禁: 替换定稿长文引用为聚合站域名时必须失败", () => {
  const pack = buildWeeklyContentPack({
    editions: makeFixtureEditions(),
    picks: makeFixturePicks(),
    anchorDate: "2026-12-04",
  });
  const approved = generateTutorialDraft(pack).markdown.replace(
    'status: "draft"',
    'status: "approved"',
  );
  const replaced = approved.replace(
    HTTPS("cac.gov.cn", "/2026/ai-evidence-guide"),
    HTTPS("aihot.news", "/bad"),
  );
  assert.throws(
    () => convertTutorialToVideoScript(replaced),
    /不合法或禁止的引用链接/,
  );
});

test("End-to-End CLI: 两段命令行接力执行（bundles + picks → 长文初稿 → 人审定稿 → 视频号 MD+JSON）", () => {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), "lexai-g4-04-"));
  try {
    const bundlesDir = path.join(tmpDir, "bundles");
    const outDir = path.join(tmpDir, "out");
    const picksPath = path.join(tmpDir, "notebook-picks.json");
    const fixtures = makeFixtureEditions();

    mkdirSync(bundlesDir, { recursive: true });
    for (const ed of fixtures) {
      writeFileSync(
        path.join(bundlesDir, `${ed.date}.json`),
        JSON.stringify(ed, null, 2),
        "utf8",
      );
    }
    writeFileSync(picksPath, JSON.stringify(makeFixturePicks(), null, 2), "utf8");

    const draftResult = runTutorialDraftCli([
      "--in-dir",
      bundlesDir,
      "--picks",
      picksPath,
      "--date",
      "2026-12-04",
      "--out-dir",
      outDir,
    ]);
    assert.equal(draftResult.ok, true);
    assert.equal(draftResult.week_key, "2026-W49");
    assert.equal(draftResult.status, "draft");

    const tutorialPath = path.join(outDir, "weekly-tutorial-2026-W49.md");
    const rawDraftMd = readFileSync(tutorialPath, "utf8");

    const approvedMd = rawDraftMd.replace('status: "draft"', 'status: "approved"');
    writeFileSync(tutorialPath, approvedMd, "utf8");

    const videoResult = runTutorialToVideoCli([
      "--in",
      tutorialPath,
      "--out-dir",
      outDir,
    ]);
    assert.equal(videoResult.ok, true);
    assert.equal(videoResult.week_key, "2026-W49");
    assert.equal(videoResult.ready_for_recording, true);
    assert.equal(videoResult.scene_count, 6);

    const videoJson = JSON.parse(
      readFileSync(path.join(outDir, "video-script-2026-W49.json"), "utf8"),
    );
    const videoMd = readFileSync(
      path.join(outDir, "video-script-2026-W49.md"),
      "utf8",
    );
    assert.equal(validateVideoScriptContract(videoJson), true);
    assert.equal(videoJson.citations.length, 3);
    assert.match(videoMd, /官方发布生成式 AI 辅助办案与证据核验指引/);
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});
