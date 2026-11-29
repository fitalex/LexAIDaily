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

test("daily-collect.yml：支持 schedule+workflow_dispatch、默认关闭 aihot、仅开 Draft PR、零自动合并与零命令注入", () => {
  const { raw, parsed } = loadWorkflow("daily-collect.yml");
  assert.ok(Array.isArray(parsed.on.schedule) && parsed.on.schedule.length > 0);
  assert.ok(parsed.on.workflow_dispatch);

  const job = parsed.jobs["collect-and-draft-pr"];
  assert.equal(job.env.LEXAI_ENABLE_AIHOT_DISCOVERY, "false");

  // Ensure no direct ${{ inputs.* }} interpolation inside run: blocks (shell injection guard)
  for (const step of job.steps) {
    if (step.run) {
      assert.doesNotMatch(step.run, /\$\{\{\s*inputs\./, "run 块禁止直接插值 inputs.*");
    }
  }

  // Must open Draft PR and never auto-merge or auto-approve
  const prStep = job.steps.find((s) => String(s.uses || "").startsWith("peter-evans/create-pull-request@"));
  assert.ok(prStep, "必须使用 peter-evans/create-pull-request 创建 Draft PR");
  assert.equal(prStep.with.draft, true);
  assert.doesNotMatch(raw, /gh pr merge|--auto/i);
  assert.doesNotMatch(raw, /review_status.*approved.*sed|jq.*approved/i);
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
});

test("DEPLOY_AND_ROLLBACK.md 完整覆盖 Secrets 清单、域名切换与双层分钟级回滚预案", () => {
  const doc = readFileSync(
    path.join(REPO_ROOT, "docs", "ops", "DEPLOY_AND_ROLLBACK.md"),
    "utf8",
  );
  for (const required of [
    "CLOUDFLARE_API_TOKEN",
    "CLOUDFLARE_ACCOUNT_ID",
    "LEXAI_WEB_BASE_URL",
    "Rollback to this deployment",
    "git revert",
    "dry_run",
  ]) {
    assert.ok(doc.includes(required), `运维预案缺少关键项：${required}`);
  }
});

test("build-web.mjs assertSafeOutDir 拦截仓库根、祖先目录与受保护源码/数据目录", () => {
  assert.throws(() => assertSafeOutDir(REPO_ROOT, REPO_ROOT), /仓库根目录/);
  assert.throws(() => assertSafeOutDir(path.dirname(REPO_ROOT), REPO_ROOT), /祖先目录/);
  for (const dir of ["data", "web", "src", "design", "tests", ".git"]) {
    assert.throws(
      () => assertSafeOutDir(path.join(REPO_ROOT, dir), REPO_ROOT),
      /受保护源码\/数据目录/,
    );
  }
  assert.doesNotThrow(() => assertSafeOutDir(path.join(REPO_ROOT, "dist"), REPO_ROOT));
});
