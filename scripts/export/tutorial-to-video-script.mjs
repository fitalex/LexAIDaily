#!/usr/bin/env node
/**
 * LexAIDaily 定稿长文 → 微信视频号口播/分镜脚本转换 CLI（Issue #108｜LD-G4-04）
 *
 * 单产线第二段：深度教程长文（人审定稿） → 微信视频号口播/分镜脚本（Markdown + JSON 契约）
 *   - 锁定生产顺序：默认强制要求输入长文 Frontmatter `status === "approved"`，把事实与合规把关前置在文字层；
 *     仅在显式传入 `--allow-draft` 时允许预览试跑，并在 JSON 契约中标记 `ready_for_recording: false`；
 *   - 输出 3–5 分钟微信视频号脚本（固定周末 `20:00` 档），完整包含：
 *     1. 前 3 秒钩子（`hook_3s`）
 *     2. 分镜/屏录提示（`scenes[]`，含时间轴、画面/屏录提示、花字条、逐字口播稿）
 *     3. 完整逐字口播稿（`full_spoken_script`）
 *     4. 结尾导流话术（`closing_cta`，引导关注公众号与加入一阶段微信精准交流群）
 *     5. 合规避坑提示与一手引用出处（供下游 `LD-G4-05` 小红书/抖音与 `LD-G4-06` 社群物料复用）。
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { normalizeSafeSourceUrl } from "./weekly-notebook-pack.mjs";
import {
  parseTutorialMarkdown,
  WEEKLY_PUBLISH_SLOT,
} from "./weekly-tutorial-draft.mjs";

export const VIDEO_SCRIPT_SCHEMA_VERSION = "1.0";
export const DEFAULT_WEB_BASE_URL = "https://lexaidaily.pages.dev";

function stripMarkdownFormatting(text) {
  return String(text || "")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/^[-*]\s+/gm, "")
    .replace(/\s+/g, " ")
    .trim();
}

function formatTimecode(totalSec) {
  const sec = Math.max(0, Math.round(totalSec));
  const mm = String(Math.floor(sec / 60)).padStart(2, "0");
  const ss = String(sec % 60).padStart(2, "0");
  return `${mm}:${ss}`;
}

function buildUtmUrl(webBaseUrl, weekKey) {
  const cleanBase = normalizeSafeSourceUrl(webBaseUrl) || DEFAULT_WEB_BASE_URL;
  const u = new URL(cleanBase);
  u.searchParams.set("utm_source", "video");
  u.searchParams.set("utm_medium", "weekly_tutorial");
  u.searchParams.set("utm_campaign", weekKey);
  return u.toString();
}

function estimateSceneDurationSec(spokenText, minSec, maxSec) {
  const charCount = spokenText.replace(/\s+/g, "").length;
  // Standard Chinese legal-tech explainer pace: ~4.0 chars/sec (240 chars/min)
  const raw = Math.round(charCount / 4.0);
  return Math.max(minSec, Math.min(maxSec, raw));
}

/**
 * 将人审定稿后的深度教程长文 Markdown 转换为微信视频号口播/分镜脚本（JSON 契约）。
 */
export function convertTutorialToVideoScript(tutorialMarkdown, options = {}) {
  const {
    allowDraft = false,
    webBaseUrl = DEFAULT_WEB_BASE_URL,
  } = options;

  const parsed = parseTutorialMarkdown(tutorialMarkdown);
  const fm = parsed.frontmatter;
  const weekKey = String(fm.week_key || "").trim();
  if (!/^\d{4}-W\d{2}$/.test(weekKey)) {
    throw new Error(`深度教程长文 Frontmatter 缺少合法 week_key（需 YYYY-Www）：${weekKey}`);
  }

  const articleStatus = String(fm.status || "draft").trim().toLowerCase();
  if (articleStatus !== "approved" && !allowDraft) {
    throw new Error(
      `人审定稿门禁拦截：当前长文 status="${articleStatus}"。请先在文字层完成事实与合规把关并将 Frontmatter 改为 status: "approved"，再转换为视频号脚本（试跑预览可显式传 --allow-draft）。`,
    );
  }

  const publishSlot = String(fm.publish_slot || WEEKLY_PUBLISH_SLOT).trim();
  const topic = String(parsed.title || fm.topic || `${weekKey} 法律 AI 实务教程`).trim();
  const shortTopic = topic.replace(/^.*?[：:]\s*/, "").slice(0, 36) || topic.slice(0, 36);

  const cleanPainPoints = parsed.pain_points.map(stripMarkdownFormatting).filter(Boolean);
  const cleanSteps = parsed.steps.map(stripMarkdownFormatting).filter(Boolean);
  const cleanCompliance = parsed.compliance_notes.map(stripMarkdownFormatting).filter(Boolean);

  if (cleanPainPoints.length === 0) {
    throw new Error("深度教程长文「1. 法律实务痛点场景」缺少可提取的要点条目");
  }
  if (cleanSteps.length === 0) {
    throw new Error("深度教程长文「2. 可复现操作步骤」缺少编号步骤");
  }

  const firstPain = cleanPainPoints[0].slice(0, 48);
  const hookSpoken = `律师和法务注意了：${shortTopic}，别再直接把卷宗丢进通用模型踩坑了，3 分钟给你一套能直接复用的实操动作。`;

  const painSpoken = [
    `先说一个很多同行本周都在问的痛点。`,
    ...cleanPainPoints.slice(0, 3).map((p, idx) => `第${idx + 1}，${p}`),
    `问题不在工具本身，而在缺少一套先脱敏、再校验的标准流程。`,
  ].join(" ");

  const walkthroughSpoken = [
    `接下来看屏幕，我们把本周定稿教程拆成 ${cleanSteps.length} 步直接演示。`,
    ...cleanSteps.map((s, idx) => `第 ${idx + 1} 步，${s}`),
    `按这个顺序跑下来，既能省掉重复整理材料的时间，又能把关键事实锚定在一手出处上。`,
  ].join(" ");

  const promptSummaryLine = parsed.prompt_template
    ? `这套模板的核心只有三件事：限定只看已核实素材、强制按「风险点、核查动作、条款抓手」输出，以及对素材外内容统一标明「待人工核实」。`
    : `实操时务必给模型设定清晰角色与输出结构，并禁止模型在缺少一手依据时自由发挥。`;
  const promptSpoken = `重点看下这一页的 Prompt 结构。${promptSummaryLine} 完整可复制模板我已经整理在公众号同期长文里了。`;

  const complianceSpoken = [
    `最后划重点，这几条合规红线一定不能碰。`,
    ...cleanCompliance.slice(0, 3),
    `记住，AI 负责提效出初稿，最终法律判断和签字责任永远在执业律师手里。`,
  ].join(" ");

  const utmVideoUrl = buildUtmUrl(webBaseUrl, weekKey);
  const ctaSpoken =
    `如果你想要这期完整版深度教程、Prompt 模板和一手信源清单，点开下方关注「LexAIDaily」公众号，回复关键词「${weekKey}」直接领取；也欢迎在公众号后台回复「进群」，加入我们的执业律师与法务精准交流群，每周只发一次实操干货，下周末晚 8 点我们不见不散。`;

  const rawScenes = [
    {
      scene_id: "S01",
      segment_type: "hook",
      title: "前 3 秒开场钩子",
      duration_sec: 3,
      visual_cue: "真人近景口播 + 顶部红黑报刊风标题条切入（切出痛点关键词）",
      on_screen_text: `${shortTopic}｜3 分钟避坑实操`,
      spoken_script: hookSpoken,
    },
    {
      scene_id: "S02",
      segment_type: "pain_point",
      title: "法律实务痛点拆解",
      duration_sec: estimateSceneDurationSec(painSpoken, 32, 48),
      visual_cue: "画中画展示本周 LexAIDaily 精选头条卡片与实务场景对照图",
      on_screen_text: `本周高频痛点：${firstPain}`,
      spoken_script: painSpoken,
    },
    {
      scene_id: "S03",
      segment_type: "walkthrough",
      title: "可复现步骤屏录演示",
      duration_sec: estimateSceneDurationSec(walkthroughSpoken, 65, 95),
      visual_cue: "全屏桌面录屏：依次演示脱敏替换、导入本周 Notebook 素材与逐条对照核验",
      on_screen_text: `可复现 ${cleanSteps.length} 步工作流（建议收藏）`,
      spoken_script: walkthroughSpoken,
    },
    {
      scene_id: "S04",
      segment_type: "prompt_demo",
      title: "工具与 Prompt 模板拆解",
      duration_sec: estimateSceneDurationSec(promptSpoken, 35, 55),
      visual_cue: "屏录高亮 Prompt 模板三大约束条款 + 实测输出对比截图",
      on_screen_text: "3 条防幻觉 Prompt 铁律",
      spoken_script: promptSpoken,
    },
    {
      scene_id: "S05",
      segment_type: "compliance",
      title: "合规避坑红线提醒",
      duration_sec: estimateSceneDurationSec(complianceSpoken, 30, 45),
      visual_cue: "切换真人中景 + 屏幕右侧弹出朱红色合规警示清单",
      on_screen_text: "法律人用 AI 的 3 条合规底线",
      spoken_script: complianceSpoken,
    },
    {
      scene_id: "S06",
      segment_type: "cta",
      title: "结尾导流公众号与私域社群",
      duration_sec: estimateSceneDurationSec(ctaSpoken, 20, 30),
      visual_cue: "真人微笑收尾 + 底部弹出公众号关注引导条与关键词「" + weekKey + "」提示（不放生硬满屏二维码）",
      on_screen_text: `关注公众号回复「${weekKey}」领完整模板｜回复「进群」加入交流群`,
      spoken_script: ctaSpoken,
    },
  ];

  // Assign continuous timecodes starting from 00:00
  let cursor = 0;
  const scenes = rawScenes.map((scene) => {
    const start = cursor;
    const end = cursor + scene.duration_sec;
    cursor = end;
    return {
      ...scene,
      timecode_start: formatTimecode(start),
      timecode_end: formatTimecode(end),
    };
  });

  const fullSpokenScript = scenes.map((s) => s.spoken_script).join("\n\n");
  const spokenCharCount = fullSpokenScript.replace(/\s+/g, "").length;

  const contract = {
    schema_version: VIDEO_SCRIPT_SCHEMA_VERSION,
    artifact_type: "wechat_video_script",
    week_key: weekKey,
    publish_slot: publishSlot,
    topic,
    source_article_status: articleStatus,
    ready_for_recording: articleStatus === "approved",
    target_duration_sec: { min: 180, max: 300 },
    estimated_duration_sec: cursor,
    spoken_char_count: spokenCharCount,
    hook_3s: {
      timecode: "00:00-00:03",
      visual_cue: scenes[0].visual_cue,
      on_screen_text: scenes[0].on_screen_text,
      spoken_script: scenes[0].spoken_script,
    },
    scenes,
    full_spoken_script: fullSpokenScript,
    closing_cta: {
      target_hub: "微信公众号 LexAIDaily（CoreOperatingHub）",
      target_community: "一阶段微信精准交流群（PrivateCommunity）",
      keyword: weekKey,
      spoken_script: ctaSpoken,
    },
    key_takeaways: cleanSteps.slice(0, 4),
    prompt_template: parsed.prompt_template,
    compliance_notes: cleanCompliance,
    citations: parsed.citations.map((c) => ({
      title: c.title,
      url: c.url,
    })),
    utm_links: {
      video_hub: utmVideoUrl,
    },
  };

  validateVideoScriptContract(contract);
  return contract;
}

/**
 * 校验视频号脚本 JSON 契约完整性与合规边界（供单测与下游 LD-G4-05/06 复用）。
 */
export function validateVideoScriptContract(contract) {
  if (!contract || typeof contract !== "object") {
    throw new Error("视频号脚本契约必须为对象");
  }
  if (contract.artifact_type !== "wechat_video_script") {
    throw new Error(`非法 artifact_type：${contract.artifact_type}`);
  }
  if (!/^\d{4}-W\d{2}$/.test(String(contract.week_key || ""))) {
    throw new Error(`非法 week_key：${contract.week_key}`);
  }
  if (!contract.hook_3s?.spoken_script || contract.hook_3s.timecode !== "00:00-00:03") {
    throw new Error("视频号脚本缺少合法前 3 秒钩子（hook_3s）");
  }
  if (!Array.isArray(contract.scenes) || contract.scenes.length < 4) {
    throw new Error("视频号脚本分镜列表（scenes）至少需包含 4 个分镜");
  }
  if (!String(contract.full_spoken_script || "").trim()) {
    throw new Error("视频号脚本缺少完整逐字口播稿（full_spoken_script）");
  }
  if (!contract.closing_cta?.spoken_script) {
    throw new Error("视频号脚本缺少结尾导流话术（closing_cta）");
  }
  if (
    contract.estimated_duration_sec < contract.target_duration_sec.min ||
    contract.estimated_duration_sec > contract.target_duration_sec.max
  ) {
    throw new Error(
      `视频号脚本预计时长 ${contract.estimated_duration_sec}s 超出 3–5 分钟（180–300s）目标区间`,
    );
  }
  if (!Array.isArray(contract.citations) || contract.citations.length === 0) {
    throw new Error("视频号脚本必须保留至少 1 条一手引用出处");
  }
  for (const cite of contract.citations) {
    if (!normalizeSafeSourceUrl(cite?.url)) {
      throw new Error(`视频号脚本包含非法引用链接：${cite?.url}`);
    }
  }
  return true;
}

/**
 * 将视频号脚本 JSON 契约渲染为可直接用于提词器与录屏制作的结构化 Markdown。
 */
export function renderVideoScriptMarkdown(contract) {
  validateVideoScriptContract(contract);
  const statusBadge = contract.ready_for_recording
    ? "✅ 已通过文字层人审定稿（可进入录制）"
    : "⚠️ 草稿预览模式（未通过文字层人审，禁止直接录制发布）";

  const lines = [
    `# 视频号口播与分镜脚本：${contract.topic}`,
    "",
    `- **周次**：\`${contract.week_key}\``,
    `- **目标发布档期**：${contract.publish_slot}`,
    `- **预计时长**：约 ${Math.round(contract.estimated_duration_sec / 60 * 10) / 10} 分钟（${contract.estimated_duration_sec} 秒，口播约 ${contract.spoken_char_count} 字）`,
    `- **录制就绪状态**：${statusBadge}`,
    `- **回流归因链接**：${contract.utm_links.video_hub}`,
    "",
    "## 1. 前 3 秒钩子（00:00–00:03）",
    "",
    `- **画面/屏录提示**：${contract.hook_3s.visual_cue}`,
    `- **屏幕花字**：${contract.hook_3s.on_screen_text}`,
    `- **口播词**：${contract.hook_3s.spoken_script}`,
    "",
    "## 2. 分镜与屏录脚本表",
    "",
    "| 编号 | 时间轴 | 环节 | 画面/屏录提示 | 屏幕花字 |",
    "|---|---|---|---|---|",
    ...contract.scenes.map(
      (s) =>
        `| ${s.scene_id} | ${s.timecode_start}–${s.timecode_end} | ${s.title} | ${s.visual_cue} | ${s.on_screen_text} |`,
    ),
    "",
    "## 3. 逐字口播稿（提词器版）",
    "",
    ...contract.scenes.flatMap((s) => [
      `### ${s.scene_id}｜${s.title}（${s.timecode_start}–${s.timecode_end}）`,
      `- **画面提示**：${s.visual_cue}`,
      "",
      s.spoken_script,
      "",
    ]),
    "## 4. 结尾导流话术（公众号 + 私域社群）",
    "",
    `- **承接阵地**：${contract.closing_cta.target_hub}`,
    `- **私域承接**：${contract.closing_cta.target_community}`,
    `- **回复关键词**：\`${contract.closing_cta.keyword}\``,
    `- **完整话术**：${contract.closing_cta.spoken_script}`,
    "",
    "## 5. 合规避坑提醒与一手引用出处",
    "",
    ...contract.compliance_notes.map((note) => `- ${note}`),
    "",
    ...contract.citations.map((c) => `- [${c.title}](${c.url})`),
    "",
  ];

  return `${lines.join("\n")}`;
}

function parseCliArgs(argv) {
  const args = {
    inFile: "",
    outDir: "",
    webBaseUrl: DEFAULT_WEB_BASE_URL,
    allowDraft: false,
    dryRun: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    if (flag === "--in") args.inFile = argv[++i];
    else if (flag === "--out-dir") args.outDir = argv[++i];
    else if (flag === "--web-base-url") args.webBaseUrl = argv[++i];
    else if (flag === "--allow-draft") args.allowDraft = true;
    else if (flag === "--dry-run") args.dryRun = true;
    else if (flag === "--help" || flag === "-h") args.help = true;
    else throw new Error(`未知参数：${flag}`);
  }
  return args;
}

export function runTutorialToVideoCli(argv = process.argv.slice(2)) {
  const args = parseCliArgs(argv);
  if (args.help) {
    return {
      help: true,
      usage:
        "用法: node scripts/export/tutorial-to-video-script.mjs --in <approved-tutorial.md> [--out-dir <dir>] [--web-base-url https://lexaidaily.pages.dev] [--allow-draft] [--dry-run]",
    };
  }
  if (!args.inFile) {
    throw new Error("缺少必填参数：--in <定稿深度教程长文.md>");
  }

  const markdownInput = readFileSync(path.resolve(args.inFile), "utf8");
  const contract = convertTutorialToVideoScript(markdownInput, {
    allowDraft: args.allowDraft,
    webBaseUrl: args.webBaseUrl,
  });
  const scriptMarkdown = renderVideoScriptMarkdown(contract);

  let writtenFiles = [];
  if (args.outDir && !args.dryRun) {
    const absOut = path.resolve(args.outDir);
    mkdirSync(absOut, { recursive: true });
    const jsonPath = path.join(absOut, `video-script-${contract.week_key}.json`);
    const mdPath = path.join(absOut, `video-script-${contract.week_key}.md`);
    writeFileSync(jsonPath, `${JSON.stringify(contract, null, 2)}\n`, "utf8");
    writeFileSync(mdPath, scriptMarkdown, "utf8");
    writtenFiles = [jsonPath, mdPath];
  }

  return {
    ok: true,
    dry_run: args.dryRun,
    week_key: contract.week_key,
    ready_for_recording: contract.ready_for_recording,
    estimated_duration_sec: contract.estimated_duration_sec,
    scene_count: contract.scenes.length,
    written_files: writtenFiles,
    contract: args.outDir && !args.dryRun ? undefined : contract,
  };
}

const isDirectRun =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isDirectRun) {
  try {
    const res = runTutorialToVideoCli();
    if (res.help) {
      console.log(res.usage);
      process.exit(0);
    }
    console.log(JSON.stringify(res, null, 2));
  } catch (err) {
    console.error(`[tutorial-to-video-script] 错误: ${err.message}`);
    process.exit(1);
  }
}
