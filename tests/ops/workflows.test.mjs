import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { load as parseYaml } from "js-yaml";

import { assertSafeOutDir } from "../../scripts/web/build-web.mjs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, "../..");
const WORKFLOWS_DIR = path.join(REPO_ROOT, ".github", "workflows");

function loadWorkflow(filename) {
  const full = path.join(WORKFLOWS_DIR, filename);
  const raw = readFileSync(full, "utf8");
  const parsed = parseYaml(raw);
  return { raw, parsed };
}

test("ci.yml：语法合法、最小权限、Node 22 且覆盖单测/交叉测试/契约校验/静态站构建", () => {
  const { raw, parsed } = loadWorkflow("ci.yml");
  assert.ok(parsed.on.pull_request, "ci.yml 必须触发 pull_request");
  assert.ok(parsed.on.push, "ci.yml 必须触发 push");
  assert.deepEqual(parsed.permissions, { contents: "read" });

  const steps = parsed.jobs.verify.steps;
  const runText = steps.map((s) => s.run || "").join("\n");
  assert.match(runText, /npm ci/);
  assert.match(runText, /TZ=Asia\/Shanghai npm test/);
  assert.match(runText, /npm run test:cross/);
  assert.match(runText, /npm run validate:contracts/);
  assert.match(runText, /npm run build:web/);
  assert.match(raw, /node-version:\s*["']?22["']?/);
});

test("daily-collect.yml：支持 schedule+workflow_dispatch、默认关闭 aihot、对齐真实 LLM 环境变量、仅开 Draft PR 且零注入", () => {
  const { raw, parsed } = loadWorkflow("daily-collect.yml");
  assert.ok(Array.isArray(parsed.on.schedule) && parsed.on.schedule.length > 0);
  assert.ok(parsed.on.workflow_dispatch);

  const job = parsed.jobs["collect-and-draft-pr"];
  assert.equal(job.env.LEXAI_ENABLE_AIHOT_DISCOVERY, "false");

  // ST01/SP01: Must match fact-anchor.mjs resolveLlmConfig() env var names
  for (const key of [
    "DEEPSEEK_API_KEY",
    "DEEPSEEK_API_BASE",
    "DEEPSEEK_MODEL",
    "OPENAI_API_KEY",
    "OPENAI_API_BASE",
    "OPENAI_MODEL",
  ]) {
    assert.ok(key in job.env, `daily-collect.yml 缺少真实环境变量 ${key}`);
  }
  for (const staleKey of ["LLM_API_KEY", "LLM_BASE_URL", "LLM_MODEL"]) {
    assert.ok(!(staleKey in job.env), `daily-collect.yml 不应包含无效变量 ${staleKey}`);
  }

  // Ensure no direct ${{ inputs.* }} interpolation inside run: blocks (shell injection guard)
  for (const step of job.steps) {
    if (step.run) {
      assert.doesNotMatch(step.run, /\$\{\{\s*inputs\./, "run 块禁止直接插值 inputs.*");
    }
  }

  // Idempotency guard: skip delayed schedule run when today's bundle is already published on main
  const idxGuard = job.steps.findIndex((s) => s.id === "published_guard");
  const idxDaily = job.steps.findIndex((s) => /npm run daily/.test(s.run || ""));
  assert.ok(idxGuard >= 0 && idxGuard < idxDaily, "必须在执行每日采集前检查当日 bundle 是否已发布");
  const guardStep = job.steps[idxGuard];
  assert.equal(guardStep.env?.EVENT_NAME, "${{ github.event_name }}");
  assert.match(guardStep.run || "", /"\$EVENT_NAME" = "schedule"/);
  assert.match(guardStep.run || "", /data\/bundles\/\$\{TARGET_DATE\}\.json/);
  assert.match(String(job.steps[idxDaily].if || ""), /steps\.published_guard\.outputs\.skip != 'true'/);

  // Must open Draft PR and never auto-merge or auto-approve
  const idxPr = job.steps.findIndex((s) =>
    String(s.uses || "").startsWith("peter-evans/create-pull-request@"),
  );
  assert.ok(idxPr >= 0, "必须使用 peter-evans/create-pull-request 创建 Draft PR");
  const prStep = job.steps[idxPr];
  assert.equal(prStep.id, "create_pr", "Draft PR 步骤必须声明 id: create_pr 以供下游邮件提醒引用");
  assert.match(String(prStep.if || ""), /steps\.published_guard\.outputs\.skip != 'true'/);
  assert.equal(prStep.with.draft, true);
  assert.doesNotMatch(raw, /gh pr merge|--auto/i);
  assert.doesNotMatch(raw, /review_status.*approved.*sed|jq.*approved/i);

  // LD-G4-01: Must trigger non-blocking Draft PR email alert after PR creation with env-injected secrets
  const idxNotify = job.steps.findIndex((s) =>
    /scripts\/ops\/notify-daily-pr\.mjs/.test(s.run || ""),
  );
  assert.ok(idxNotify > idxPr, "邮件提醒步骤必须严格位于创建 Draft PR 步骤之后");
  const notifyStep = job.steps[idxNotify];
  assert.equal(notifyStep["continue-on-error"], true, "邮件提醒步骤必须配置 continue-on-error: true");
  assert.match(String(notifyStep.if || ""), /steps\.published_guard\.outputs\.skip != 'true'/);
  assert.match(String(notifyStep.if || ""), /steps\.create_pr\.outputs\.pull-request-url/);
  for (const key of ["TARGET_DATE", "PR_URL", "PR_NUMBER", "SMTP_HOST", "SMTP_USER", "SMTP_PASS", "NOTIFY_EMAIL_TO"]) {
    assert.ok(key in (notifyStep.env || {}), `邮件提醒步骤缺少环境变量注入 ${key}`);
  }
  assert.doesNotMatch(notifyStep.run || "", /\$\{\{\s*secrets\./, "run 块禁止直接插值 secrets.*");
});

test("deploy-web.yml：先执行全量回归与 --public 公开门禁，再部署 dist/ 至 Cloudflare Pages", () => {
  const { parsed } = loadWorkflow("deploy-web.yml");
  assert.ok(parsed.on.push?.branches?.includes("main"));
  assert.ok(parsed.on.workflow_dispatch);
  assert.equal(parsed.concurrency["cancel-in-progress"], false);

  const steps = parsed.jobs["gate-build-and-deploy"].steps;
  const idxTest = steps.findIndex((s) => /npm test/.test(s.run || ""));
  const idxCross = steps.findIndex((s) => /test:cross/.test(s.run || ""));
  const idxContracts = steps.findIndex((s) => /validate:contracts/.test(s.run || ""));
  const idxExportPublic = steps.findIndex(
    (s) => /export:dual/.test(s.run || "") && /--public/.test(s.run || ""),
  );
  const idxBuildPublic = steps.findIndex(
    (s) => /build:web/.test(s.run || "") && /--public/.test(s.run || ""),
  );
  const idxDeploy = steps.findIndex((s) =>
    String(s.uses || "").startsWith("cloudflare/wrangler-action@"),
  );

  assert.ok(idxTest >= 0 && idxCross > idxTest && idxContracts > idxCross);
  assert.ok(idxExportPublic > idxContracts);
  assert.ok(idxBuildPublic > idxExportPublic);
  assert.ok(idxDeploy > idxBuildPublic, "部署步骤必须严格位于全部测试与 --public 构建门禁之后");
  assert.match(steps[idxDeploy].with.command, /pages deploy dist/);

  // Gate 4: optional Cloudflare Web Analytics & social/cooperation config passed to build:web without blocking deploy
  const buildStep = steps[idxBuildPublic];
  assert.ok(buildStep.env && "LEXAI_CF_ANALYTICS_TOKEN" in buildStep.env);
  assert.ok("LEXAI_SOCIAL_WECHAT_URL" in buildStep.env);
  assert.ok("LEXAI_SOCIAL_VIDEO_URL" in buildStep.env);
  assert.ok("LEXAI_SOCIAL_XHS_URL" in buildStep.env);
  assert.ok("LEXAI_SOCIAL_DOUYIN_URL" in buildStep.env);
  assert.ok("LEXAI_COOPERATION_URL" in buildStep.env);
  assert.match(buildStep.run, /test ! -e dist\/404\.html/);
  assert.match(buildStep.run, /test -f dist\/api\/404\.html/);
});

test("DEPLOY_AND_ROLLBACK.md 完整覆盖真实 Secrets 清单、internal 样稿提示、域名切换与双层分钟级回滚预案", () => {
  const doc = readFileSync(
    path.join(REPO_ROOT, "docs", "ops", "DEPLOY_AND_ROLLBACK.md"),
    "utf8",
  );
  for (const required of [
    "CLOUDFLARE_API_TOKEN",
    "CLOUDFLARE_ACCOUNT_ID",
    "LEXAI_WEB_BASE_URL",
    "DEEPSEEK_API_KEY",
    "OPENAI_API_KEY",
    "WE_MP_RSS_FEEDS_JSON",
    "MONID_API_KEY",
    "meta.internal",
    "Rollback to this deployment",
    "git revert",
    "dry_run",
  ]) {
    assert.ok(doc.includes(required), `运维预案缺少关键项：${required}`);
  }
  assert.equal(doc.includes("LLM_API_KEY"), false, "运维文档不应残留无效变量 LLM_API_KEY");
});

test("build-web.mjs assertSafeOutDir 拦截仓库根、祖先目录、受保护目录与既有普通文件", () => {
  assert.throws(() => assertSafeOutDir(REPO_ROOT, REPO_ROOT), /仓库根目录/);
  assert.throws(() => assertSafeOutDir(path.dirname(REPO_ROOT), REPO_ROOT), /祖先目录/);
  for (const dir of ["data", "web", "src", "design", "tests", ".git"]) {
    assert.throws(
      () => assertSafeOutDir(path.join(REPO_ROOT, dir), REPO_ROOT),
      /受保护源码\/数据目录/,
    );
  }
  assert.throws(
    () => assertSafeOutDir(path.join(REPO_ROOT, "package.json"), REPO_ROOT),
    /既有文件或符号链接/,
  );
  assert.doesNotThrow(() => assertSafeOutDir(path.join(REPO_ROOT, "dist"), REPO_ROOT));
});
