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
  COVER_STYLE_VERSION,
  generateWechatCoverForTitle,
  parseCliArgs,
  parseHookOverride,
  resolveCachedCoverBgPath,
  sanitizeCoverMetaphor,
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
