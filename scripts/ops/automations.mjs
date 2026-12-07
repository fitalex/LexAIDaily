#!/usr/bin/env node
/**
 * LexAIDaily Antigravity 本机定时任务配置生成与安装工具（LD-G4-02）
 *
 * 将仓库 docs/ops/automations/*.sidecar.json 渲染至 ~/.gemini/config/sidecars/<id>/sidecar.json，
 * 替换持久化本地仓库路径 {{REPO_DIR}} 与 {{REPO_URI}}。
 * 安全边界：绝不修改 user_config.json 自动启用任务，须由 Human 在 Automations 面板确认开启。
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { DEFAULT_REPO_ROOT } from "./illustration-v3.mjs";

const __filename = fileURLToPath(import.meta.url);
export const AUTOMATIONS_TEMPLATE_DIR = path.join(
  DEFAULT_REPO_ROOT,
  "docs",
  "ops",
  "automations",
);

export const SIDECAR_IDS = Object.freeze([
  "lexaidaily-daily-visuals",
  "lexaidaily-wechat-draft",
  "lexaidaily-weekly-visuals-prune",
]);

export function assertPersistentRepoDir(repoDir) {
  const abs = path.resolve(repoDir);
  const normalized = abs.replace(/\\/g, "/");
  if (
    normalized.includes("/.gemini/antigravity/worktrees/") ||
    normalized.startsWith(os.tmpdir().replace(/\\/g, "/")) ||
    normalized.startsWith("/tmp/") ||
    normalized.startsWith("/private/tmp/")
  ) {
    throw new Error(
      `拒绝将定时任务绑定到临时工作区或 tmp 目录（请传入持久化主克隆路径）：${abs}`,
    );
  }
  if (!existsSync(abs)) {
    throw new Error(`目标仓库目录不存在：${abs}`);
  }
  return abs;
}

export function renderAutomationConfigs({
  repoDir,
  templateDir = AUTOMATIONS_TEMPLATE_DIR,
  allowEphemeralPath = false,
} = {}) {
  const absRepo = allowEphemeralPath ? path.resolve(repoDir) : assertPersistentRepoDir(repoDir);
  const repoUri = pathToFileURL(absRepo).toString().replace(/\/+$/, "");

  const files = readdirSync(templateDir)
    .filter((f) => f.endsWith(".sidecar.json"))
    .sort();
  if (files.length === 0) {
    throw new Error(`未在 ${templateDir} 找到 *.sidecar.json 模板`);
  }

  return files.map((file) => {
    const id = file.replace(/\.sidecar\.json$/, "");
    const raw = readFileSync(path.join(templateDir, file), "utf8");
    const rendered = raw
      .replaceAll("{{REPO_DIR}}", absRepo)
      .replaceAll("{{REPO_URI}}", repoUri);
    const parsed = JSON.parse(rendered);
    validateSidecarConfig(id, parsed);
    return { id, templateFile: file, config: parsed };
  });
}

export function validateSidecarConfig(id, config) {
  if (!config || typeof config !== "object") {
    throw new Error(`sidecar ${id} 不是合法 JSON 对象`);
  }
  if (config.builtin !== "schedule") {
    throw new Error(`sidecar ${id} builtin 必须为 "schedule"`);
  }
  if (config.restart_policy !== "always") {
    throw new Error(`sidecar ${id} restart_policy 必须为 "always"`);
  }
  if (!Array.isArray(config.args) || config.args.length < 5) {
    throw new Error(`sidecar ${id} args 格式无效`);
  }
  if (!String(config.args[0] || "").startsWith("CRON_TZ=Asia/Shanghai ")) {
    throw new Error(`sidecar ${id} args[0] 必须以 "CRON_TZ=Asia/Shanghai " 开头`);
  }
  if (config.args[1] !== "agentapi" || config.args[2] !== "new-conversation" || config.args[3] !== "--") {
    throw new Error(`sidecar ${id} 必须使用 ["CRON_TZ=...", "agentapi", "new-conversation", "--", "<prompt>"]`);
  }
  const grants = config.agent_permissions?.access_grants;
  if (!Array.isArray(grants) || grants.length === 0) {
    throw new Error(`sidecar ${id} 缺少 agent_permissions.access_grants`);
  }
  for (const grant of grants) {
    if (/\(\s*\*\s*\)/.test(grant) || grant === "read_file(/)" || grant === "write_file(/)") {
      throw new Error(`sidecar ${id} 禁止使用通配符权限：${grant}`);
    }
  }
}

export function installAutomationSidecars({
  repoDir,
  configDir = path.join(os.homedir(), ".gemini", "config"),
  templateDir = AUTOMATIONS_TEMPLATE_DIR,
  dryRun = false,
  allowEphemeralPath = false,
} = {}) {
  const rendered = renderAutomationConfigs({
    repoDir,
    templateDir,
    allowEphemeralPath,
  });
  const sidecarsRoot = path.join(path.resolve(configDir), "sidecars");
  const written = [];

  for (const item of rendered) {
    const targetPath = path.join(sidecarsRoot, item.id, "sidecar.json");
    if (!dryRun) {
      mkdirSync(path.dirname(targetPath), { recursive: true });
      writeFileSync(targetPath, `${JSON.stringify(item.config, null, 2)}\n`, "utf8");
    }
    written.push({
      id: item.id,
      displayName: item.config.display_name,
      cron: item.config.args[0],
      targetPath,
    });
  }

  return {
    dryRun,
    sidecarsRoot,
    installed: written,
  };
}

export function parseCliArgs(argv) {
  const args = {
    repoDir: null,
    configDir: path.join(os.homedir(), ".gemini", "config"),
    dryRun: false,
    json: false,
    help: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === "--help" || token === "-h") {
      args.help = true;
      continue;
    }
    const eq = token.indexOf("=");
    const key = eq === -1 ? token : token.slice(0, eq);
    const valFromEq = eq === -1 ? null : token.slice(eq + 1);
    const readVal = () => {
      const v = valFromEq === null ? argv[(i += 1)] : valFromEq;
      if (!v || v.startsWith("--")) throw new Error(`参数 ${key} 缺少取值`);
      return v;
    };
    if (key === "--repo-dir") args.repoDir = readVal();
    else if (key === "--config-dir") args.configDir = readVal();
    else if (key === "--dry-run") args.dryRun = true;
    else if (key === "--json") args.json = true;
    else throw new Error(`未知参数：${token}`);
  }
  return args;
}

function runCli() {
  const args = parseCliArgs(process.argv.slice(2));
  if (args.help) {
    console.log(
      "用法：npm run automations:install -- --repo-dir <持久化主仓库绝对路径> [--config-dir ~/.gemini/config] [--dry-run] [--json]",
    );
    return;
  }
  if (!args.repoDir) {
    throw new Error("必须指定 --repo-dir <持久化主仓库绝对路径>");
  }
  const res = installAutomationSidecars({
    repoDir: args.repoDir,
    configDir: args.configDir,
    dryRun: args.dryRun,
  });
  if (args.json) {
    console.log(JSON.stringify(res, null, 2));
  } else {
    console.log(
      `[automations:install] dryRun=${res.dryRun} count=${res.installed.length} root=${res.sidecarsRoot}`,
    );
    for (const item of res.installed) {
      console.log(`  - ${item.displayName} (${item.cron}) -> ${item.targetPath}`);
    }
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  try {
    runCli();
  } catch (err) {
    console.error(`[automations:install] 失败：${err.message}`);
    process.exit(1);
  }
}
