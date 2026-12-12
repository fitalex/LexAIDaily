#!/usr/bin/env node
/**
 * LD-G4-01: Daily Draft PR review email alert script.
 *
 * Pure Node.js built-ins only (zero external npm dependencies).
 * Supports:
 *   - `--dry-run`: renders full email subject & body to stdout for local/CI verification.
 *   - Environment-variable SMTP injection (implicit TLS on port 465 or STARTTLS on port 587/25).
 *   - Fail-safe degradation: missing credentials or SMTP failures log non-sensitive warnings
 *     and exit 0 so Draft PR creation is never blocked or rolled back.
 *   - Strict log redaction: never leaks passwords, base64 auth tokens, or email addresses.
 */

import { existsSync, readFileSync } from "node:fs";
import net from "node:net";
import path from "node:path";
import tls from "node:tls";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DEFAULT_REPO_ROOT = path.resolve(__dirname, "../..");

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const EMAIL_RE = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
const REQUIRED_SMTP_ENV = ["SMTP_HOST", "SMTP_USER", "SMTP_PASS", "NOTIFY_EMAIL_TO"];

export function getShanghaiDateString(nowIso = new Date().toISOString()) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date(nowIso));
  const map = Object.fromEntries(parts.map((p) => [p.type, p.value]));
  return `${map.year}-${map.month}-${map.day}`;
}

export function parseCliArgs(argv = []) {
  const args = {
    date: "",
    prUrl: "",
    prNumber: "",
    repoRoot: DEFAULT_REPO_ROOT,
    candidateCount: null,
    cnCount: null,
    globalCount: null,
    curatedCount: null,
    nowIso: "",
    dryRun: false,
    help: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === "--dry-run") {
      args.dryRun = true;
    } else if (token === "--help" || token === "-h") {
      args.help = true;
    } else if (token === "--date" && i + 1 < argv.length) {
      args.date = String(argv[++i]).trim();
    } else if (token === "--pr-url" && i + 1 < argv.length) {
      args.prUrl = String(argv[++i]).trim();
    } else if (token === "--pr-number" && i + 1 < argv.length) {
      args.prNumber = String(argv[++i]).trim();
    } else if (token === "--repo-root" && i + 1 < argv.length) {
      args.repoRoot = path.resolve(argv[++i]);
    } else if (token === "--candidate-count" && i + 1 < argv.length) {
      args.candidateCount = Number.parseInt(argv[++i], 10);
    } else if (token === "--cn-count" && i + 1 < argv.length) {
      args.cnCount = Number.parseInt(argv[++i], 10);
    } else if (token === "--global-count" && i + 1 < argv.length) {
      args.globalCount = Number.parseInt(argv[++i], 10);
    } else if (token === "--curated-count" && i + 1 < argv.length) {
      args.curatedCount = Number.parseInt(argv[++i], 10);
    } else if (token === "--now" && i + 1 < argv.length) {
      args.nowIso = String(argv[++i]).trim();
    }
  }

  return args;
}

function readJsonArrayLength(filePath) {
  if (!existsSync(filePath)) return 0;
  try {
    const parsed = JSON.parse(readFileSync(filePath, "utf8"));
    return Array.isArray(parsed) ? parsed.length : 0;
  } catch {
    return 0;
  }
}

function readBundleItemsLength(filePath) {
  if (!existsSync(filePath)) return null;
  try {
    const parsed = JSON.parse(readFileSync(filePath, "utf8"));
    return Array.isArray(parsed?.items) ? parsed.items.length : null;
  } catch {
    return null;
  }
}

function readReviewDiagnostics(filePath) {
  if (!existsSync(filePath)) return { llmFallbackCount: 0, llmFallbackSummary: "" };
  try {
    const md = readFileSync(filePath, "utf8");
    const countMatch = md.match(/LLM 降级：(\d+)\s*条/);
    const reasonMatch = md.match(/LLM 降级原因汇总：`([^`]+)`/);
    return {
      llmFallbackCount: countMatch ? Number.parseInt(countMatch[1], 10) : 0,
      llmFallbackSummary: reasonMatch ? reasonMatch[1].trim() : "",
    };
  } catch {
    return { llmFallbackCount: 0, llmFallbackSummary: "" };
  }
}

function readFailedSourceIds(metaPath) {
  if (!existsSync(metaPath)) return [];
  try {
    const parsed = JSON.parse(readFileSync(metaPath, "utf8"));
    const results = Array.isArray(parsed?.source_results) ? parsed.source_results : [];
    return results
      .filter((r) => r && (r.status === "error" || r.status === "degraded"))
      .map((r) => String(r.source_id || "").trim())
      .filter(Boolean);
  } catch {
    return [];
  }
}

export function collectCandidateStats({
  repoRoot = DEFAULT_REPO_ROOT,
  date,
  candidateCount = null,
  cnCount = null,
  globalCount = null,
  curatedCount = null,
}) {
  const candidatesDir = path.join(repoRoot, "data", "candidates", date);
  const resolvedCn =
    Number.isInteger(cnCount) && cnCount >= 0
      ? cnCount
      : readJsonArrayLength(path.join(candidatesDir, "cn.json"));
  const resolvedGlobal =
    Number.isInteger(globalCount) && globalCount >= 0
      ? globalCount
      : readJsonArrayLength(path.join(candidatesDir, "global.json"));
  const resolvedTotal =
    Number.isInteger(candidateCount) && candidateCount >= 0
      ? candidateCount
      : resolvedCn + resolvedGlobal;
  const resolvedCurated =
    Number.isInteger(curatedCount) && curatedCount >= 0
      ? curatedCount
      : readBundleItemsLength(path.join(repoRoot, "data", "bundles", `${date}.json`));
  const reviewDiag = readReviewDiagnostics(path.join(candidatesDir, "review.md"));
  const failedSources = [
    ...readFailedSourceIds(path.join(candidatesDir, "cn-meta.json")),
    ...readFailedSourceIds(path.join(candidatesDir, "global-meta.json")),
  ];

  return {
    cnCount: resolvedCn,
    globalCount: resolvedGlobal,
    totalCandidates: resolvedTotal,
    curatedCount: resolvedCurated,
    llmFallbackCount: reviewDiag.llmFallbackCount,
    llmFallbackSummary: reviewDiag.llmFallbackSummary,
    failedSources,
  };
}

export function computePublishCountdown(date, nowIso = new Date().toISOString()) {
  if (!DATE_RE.test(date)) {
    throw new Error(`Invalid date format (expected YYYY-MM-DD): ${date}`);
  }
  const targetIso = `${date}T08:30:00+08:00`;
  const targetMs = Date.parse(targetIso);
  const nowMs = Date.parse(nowIso);
  if (Number.isNaN(nowMs)) {
    throw new Error(`Invalid ISO timestamp: ${nowIso}`);
  }

  const diffMinutes = Math.round((targetMs - nowMs) / 60000);
  const absMinutes = Math.abs(diffMinutes);
  const hours = Math.floor(absMinutes / 60);
  const minutes = absMinutes % 60;
  const durationText =
    hours > 0 && minutes > 0
      ? `${hours} 小时 ${minutes} 分钟`
      : hours > 0
        ? `${hours} 小时`
        : `${minutes} 分钟`;

  let label;
  if (diffMinutes > 0) {
    label = `距离 ${date} 08:30（北京时间）微信公众号早报黄金发布档还有 ${durationText}（建议 07:30 开机审校，预留 ≤20 分钟定稿）`;
  } else if (diffMinutes === 0) {
    label = `已到达 ${date} 08:30（北京时间）早报发布档，请尽快完成人工审校与发布`;
  } else {
    label = `已超过 ${date} 08:30（北京时间）早报发布档 ${durationText}，请视情况安排补发或顺延`;
  }

  return { targetIso, diffMinutes, label };
}

export function renderAlertEmail({ date, prUrl, prNumber = "", stats, nowIso = new Date().toISOString() }) {
  if (!DATE_RE.test(date)) {
    throw new Error(`Invalid date format (expected YYYY-MM-DD): ${date}`);
  }
  let parsedUrl;
  try {
    parsedUrl = new URL(prUrl);
  } catch {
    throw new Error(`Invalid PR URL: ${prUrl}`);
  }
  if (parsedUrl.protocol !== "https:") {
    throw new Error(`PR URL must use https: protocol`);
  }

  const countdown = computePublishCountdown(date, nowIso);
  const prTag = prNumber ? ` #${prNumber}` : "";
  const severeAlerts = [];
  if (stats.cnCount === 0) {
    severeAlerts.push("国内 CN 轨候选为 0 条，请核查国内信源可用性或手动补充候选");
  }
  if (stats.totalCandidates < 6) {
    severeAlerts.push(`总候选池偏低（仅 ${stats.totalCandidates} 条，低于 6 条警戒线）`);
  }
  const llmFallbackCount = Number(stats.llmFallbackCount || 0);
  if (
    llmFallbackCount > 0 &&
    stats.totalCandidates > 0 &&
    llmFallbackCount >= Math.ceil(stats.totalCandidates / 2)
  ) {
    const reasonText = stats.llmFallbackSummary ? `（原因：${stats.llmFallbackSummary}）` : "";
    severeAlerts.push(
      `云端 LLM 降级偏高（${llmFallbackCount}/${stats.totalCandidates} 条命中 fallback）${reasonText}`,
    );
  }
  const failedSourcesNote =
    Array.isArray(stats.failedSources) && stats.failedSources.length > 0
      ? `异常信源（${stats.failedSources.length} 个）：${stats.failedSources.slice(0, 5).join(", ")}`
      : "";

  const alertPrefix = severeAlerts.length > 0 ? "[⚠️告警]" : "";
  const subject = `${alertPrefix}[LexAIDaily 待审提醒] ${date} 每日候选池 Draft PR${prTag}（共 ${stats.totalCandidates} 条候选）`;

  const curatedLine =
    stats.curatedCount != null ? `；初筛精选：${stats.curatedCount} 条` : "";

  const alertItems = severeAlerts.length > 0 && failedSourcesNote
    ? [...severeAlerts, failedSourcesNote]
    : severeAlerts;
  const alertSection =
    alertItems.length > 0
      ? [
          ``,
          `⚠️ 管线健康告警（请优先处理，防止早报断粮或质量退化）：`,
          ...alertItems.map((item, idx) => `${idx + 1}. ${item}`),
        ]
      : [];

  const lines = [
    `LexAIDaily 每日自动采集已完成，已为您创建待审 Draft PR：`,
    ``,
    `- 期号日期：${date}`,
    `- 候选资讯条数：共 ${stats.totalCandidates} 条（国内 CN：${stats.cnCount} 条，海外 Global：${stats.globalCount} 条${curatedLine}）`,
    `- Draft PR 直达链接：${parsedUrl.toString()}`,
    `- 审校简报构件：daily-review-brief-${date}（可在 GitHub Actions 本次运行页下载）`,
    `- 08:30 发布倒计时：${countdown.label}`,
    ...alertSection,
    ``,
    `人工审校要点（Human-in-the-Loop，严禁自动合并或自动审批）：`,
    `1. 核验候选条目事实层级（fact_tier）、法规效力状态（effective_status）与 needs_human_check 告警；`,
    `2. 精选定稿写入 data/bundles/${date}.json（将发布条目设为 review_status: "approved"、meta.internal: false）；`,
    `3. 确认 CI 全绿后转为 Ready for review 并由 Human Maintainer 拍板合并，合并后自动部署 Web 并衔接 08:30 公众号早报发布。`,
  ];

  return {
    subject,
    text: lines.join("\n"),
    countdown,
  };
}

export function resolveSmtpConfig(env = process.env) {
  const missing = REQUIRED_SMTP_ENV.filter((key) => !String(env?.[key] ?? "").trim());
  const rawPort = String(env?.SMTP_PORT ?? "").trim();
  const parsedPort = rawPort ? Number.parseInt(rawPort, 10) : 465;
  const port = Number.isInteger(parsedPort) && parsedPort > 0 && parsedPort <= 65535 ? parsedPort : 465;
  const rawSecure = String(env?.SMTP_SECURE ?? "").trim().toLowerCase();
  const secure = rawSecure ? rawSecure === "true" : port === 465;
  const rawTimeout = Number.parseInt(String(env?.SMTP_TIMEOUT_MS ?? "15000"), 10);
  const timeoutMs = Number.isInteger(rawTimeout) && rawTimeout >= 1000 ? rawTimeout : 15000;

  const toList = String(env?.NOTIFY_EMAIL_TO ?? "")
    .split(/[,;]/)
    .map((item) => item.trim())
    .filter(Boolean);

  if (missing.length === 0 && toList.length === 0) {
    missing.push("NOTIFY_EMAIL_TO");
  }

  const host = String(env?.SMTP_HOST ?? "").trim();
  const user = String(env?.SMTP_USER ?? "").trim();
  const pass = String(env?.SMTP_PASS ?? "").trim();
  const from = String(env?.NOTIFY_EMAIL_FROM ?? "").trim() || user;

  return {
    ready: missing.length === 0,
    missing,
    config: {
      host,
      port,
      secure,
      user,
      pass,
      from,
      to: toList,
      timeoutMs,
    },
  };
}

export function collectSecretTokens(config = {}, env = {}) {
  const rawValues = [
    config.pass,
    config.user,
    config.from,
    ...(Array.isArray(config.to) ? config.to : []),
    env?.SMTP_PASS,
    env?.SMTP_USER,
    env?.NOTIFY_EMAIL_FROM,
    env?.NOTIFY_EMAIL_TO,
  ];
  const tokens = new Set();
  for (const val of rawValues) {
    const str = String(val ?? "").trim();
    if (!str) continue;
    for (const part of str.split(/[,;]/)) {
      const trimmed = part.trim();
      if (!trimmed) continue;
      tokens.add(trimmed);
      if (trimmed.length >= 3) {
        tokens.add(Buffer.from(trimmed, "utf8").toString("base64"));
      }
    }
  }
  return [...tokens].sort((a, b) => b.length - a.length);
}

export function redactSensitiveText(text, secrets = []) {
  let result = String(text ?? "");
  for (const secret of secrets) {
    if (!secret) continue;
    result = result.split(secret).join("[REDACTED]");
  }
  result = result.replace(EMAIL_RE, "[REDACTED_EMAIL]");
  return result;
}

function sanitizeHeaderValue(value) {
  return String(value ?? "").replace(/[\r\n]+/g, " ").trim();
}

function wrapBase64(b64, lineLength = 76) {
  const chunks = [];
  for (let i = 0; i < b64.length; i += lineLength) {
    chunks.push(b64.slice(i, i + lineLength));
  }
  return chunks.join("\r\n");
}

export function buildMimeMessage({ from, to, subject, text, dateHeader = new Date().toUTCString() }) {
  const safeFrom = sanitizeHeaderValue(from);
  const safeTo = (Array.isArray(to) ? to : [to]).map(sanitizeHeaderValue).join(", ");
  const encodedSubject = `=?UTF-8?B?${Buffer.from(sanitizeHeaderValue(subject), "utf8").toString("base64")}?=`;
  const encodedBody = wrapBase64(Buffer.from(String(text ?? ""), "utf8").toString("base64"));

  return [
    `From: ${safeFrom}`,
    `To: ${safeTo}`,
    `Subject: ${encodedSubject}`,
    `Date: ${sanitizeHeaderValue(dateHeader)}`,
    `MIME-Version: 1.0`,
    `Content-Type: text/plain; charset="UTF-8"`,
    `Content-Transfer-Encoding: base64`,
    ``,
    encodedBody,
  ].join("\r\n");
}

function createLineReader(socket) {
  let buffer = "";
  const pendingLines = [];
  let waiter = null;
  let closedError = null;

  const onData = (chunk) => {
    buffer += chunk.toString("utf8");
    let idx;
    while ((idx = buffer.indexOf("\n")) !== -1) {
      const line = buffer.slice(0, idx).replace(/\r$/, "");
      buffer = buffer.slice(idx + 1);
      if (waiter) {
        const resolve = waiter.resolve;
        waiter = null;
        resolve(line);
      } else {
        pendingLines.push(line);
      }
    }
  };

  const onFail = (err) => {
    closedError = err || new Error("SMTP connection closed unexpectedly");
    if (waiter) {
      const reject = waiter.reject;
      waiter = null;
      reject(closedError);
    }
  };

  const onClose = () => onFail(new Error("SMTP socket closed"));

  socket.on("data", onData);
  socket.on("error", onFail);
  socket.on("close", onClose);

  return {
    async readResponse() {
      const lines = [];
      while (true) {
        let line;
        if (pendingLines.length > 0) {
          line = pendingLines.shift();
        } else if (closedError) {
          throw closedError;
        } else {
          line = await new Promise((resolve, reject) => {
            waiter = { resolve, reject };
          });
        }
        lines.push(line);
        const match = /^(\d{3})([ -])/.exec(line);
        if (!match) {
          throw new Error(`Malformed SMTP response: ${line}`);
        }
        if (match[2] === " ") {
          return { code: Number.parseInt(match[1], 10), lines };
        }
      }
    },
    detach() {
      socket.off("data", onData);
      socket.off("error", onFail);
      socket.off("close", onClose);
    },
  };
}

function writeLine(socket, line) {
  return new Promise((resolve, reject) => {
    socket.write(`${line}\r\n`, "utf8", (err) => (err ? reject(err) : resolve()));
  });
}

function defaultCreateConnection({ host, port, secure, timeoutMs }) {
  return new Promise((resolve, reject) => {
    const socket = secure
      ? tls.connect({ host, port, servername: host })
      : net.createConnection({ host, port });

    const onError = (err) => reject(err);
    const onConnect = () => {
      socket.off("error", onError);
      socket.setTimeout(timeoutMs, () => {
        socket.destroy(new Error(`SMTP connection timed out after ${timeoutMs}ms`));
      });
      resolve(socket);
    };

    socket.once("error", onError);
    socket.once(secure ? "secureConnect" : "connect", onConnect);
  });
}

function defaultUpgradeToTls(socket, { host, timeoutMs }) {
  return new Promise((resolve, reject) => {
    const tlsSocket = tls.connect({ socket, servername: host });
    const onError = (err) => reject(err);
    tlsSocket.once("error", onError);
    tlsSocket.once("secureConnect", () => {
      tlsSocket.off("error", onError);
      tlsSocket.setTimeout(timeoutMs, () => {
        tlsSocket.destroy(new Error(`SMTP TLS connection timed out after ${timeoutMs}ms`));
      });
      resolve(tlsSocket);
    });
  });
}

export async function sendSmtpEmail({
  config,
  subject,
  text,
  createConnection = defaultCreateConnection,
  upgradeToTls = defaultUpgradeToTls,
}) {
  const secrets = collectSecretTokens(config);
  let socket = null;
  let reader = null;

  const expectCode = (resp, expectedCodes, stage) => {
    if (!expectedCodes.includes(resp.code)) {
      const detail = redactSensitiveText(resp.lines.join(" | "), secrets);
      throw new Error(`SMTP ${stage} failed (code ${resp.code}): ${detail}`);
    }
  };

  try {
    socket = await createConnection({
      host: config.host,
      port: config.port,
      secure: config.secure,
      timeoutMs: config.timeoutMs,
    });
    reader = createLineReader(socket);

    expectCode(await reader.readResponse(), [220], "greeting");

    await writeLine(socket, "EHLO lexaidaily.local");
    let ehloResp = await reader.readResponse();
    expectCode(ehloResp, [250], "EHLO");

    if (!config.secure && ehloResp.lines.some((l) => /STARTTLS/i.test(l))) {
      await writeLine(socket, "STARTTLS");
      expectCode(await reader.readResponse(), [220], "STARTTLS");
      reader.detach();
      socket = await upgradeToTls(socket, { host: config.host, timeoutMs: config.timeoutMs });
      reader = createLineReader(socket);
      await writeLine(socket, "EHLO lexaidaily.local");
      ehloResp = await reader.readResponse();
      expectCode(ehloResp, [250], "EHLO after STARTTLS");
    }

    await writeLine(socket, "AUTH LOGIN");
    expectCode(await reader.readResponse(), [334], "AUTH LOGIN");
    await writeLine(socket, Buffer.from(config.user, "utf8").toString("base64"));
    expectCode(await reader.readResponse(), [334], "AUTH USER");
    await writeLine(socket, Buffer.from(config.pass, "utf8").toString("base64"));
    expectCode(await reader.readResponse(), [235], "AUTH PASS");

    await writeLine(socket, `MAIL FROM:<${sanitizeHeaderValue(config.from)}>`);
    expectCode(await reader.readResponse(), [250], "MAIL FROM");

    for (const rcpt of config.to) {
      await writeLine(socket, `RCPT TO:<${sanitizeHeaderValue(rcpt)}>`);
      expectCode(await reader.readResponse(), [250, 251], "RCPT TO");
    }

    await writeLine(socket, "DATA");
    expectCode(await reader.readResponse(), [354], "DATA");

    const mime = buildMimeMessage({
      from: config.from,
      to: config.to,
      subject,
      text,
    });
    await writeLine(socket, `${mime}\r\n.`);
    expectCode(await reader.readResponse(), [250], "DATA commit");

    await writeLine(socket, "QUIT");
    await reader.readResponse().catch(() => {});
    return { sent: true, recipientsCount: config.to.length };
  } catch (err) {
    const safeMsg = redactSensitiveText(err?.message ?? String(err), secrets);
    throw new Error(safeMsg);
  } finally {
    if (socket && typeof socket.destroy === "function") {
      socket.destroy();
    }
  }
}

export async function runNotifyDailyPr({
  args,
  env = process.env,
  stdout = process.stdout,
  stderr = process.stderr,
  createConnection,
  upgradeToTls,
} = {}) {
  const nowIso = args.nowIso || new Date().toISOString();
  const date = args.date || getShanghaiDateString(nowIso);

  if (!args.prUrl) {
    stderr.write(
      `[notify-daily-pr] skipped: missing --pr-url for date=${date}; Draft PR unaffected.\n`,
    );
    return { status: "skipped", reason: "missing_pr_url", date };
  }

  const stats = collectCandidateStats({
    repoRoot: args.repoRoot || DEFAULT_REPO_ROOT,
    date,
    candidateCount: args.candidateCount,
    cnCount: args.cnCount,
    globalCount: args.globalCount,
    curatedCount: args.curatedCount,
  });

  const email = renderAlertEmail({
    date,
    prUrl: args.prUrl,
    prNumber: args.prNumber,
    stats,
    nowIso,
  });

  const smtp = resolveSmtpConfig(env);
  const secrets = collectSecretTokens(smtp.config, env);

  if (args.dryRun) {
    stdout.write(`Subject: ${email.subject}\n\n${email.text}\n`);
    stdout.write(
      `[notify-daily-pr] dry-run ok: date=${date} candidates=${stats.totalCandidates} pr=${args.prUrl} smtp_ready=${smtp.ready} recipients=${smtp.config.to.length}\n`,
    );
    return { status: "dry_run", date, stats, email, smtpReady: smtp.ready };
  }

  if (!smtp.ready) {
    stderr.write(
      `[notify-daily-pr] skipped: missing required env (${smtp.missing.join(", ")}); Draft PR unaffected.\n`,
    );
    return { status: "skipped", reason: "missing_credentials", missing: smtp.missing, date, stats };
  }

  try {
    await sendSmtpEmail({
      config: smtp.config,
      subject: email.subject,
      text: email.text,
      createConnection,
      upgradeToTls,
    });
    const safeHost = redactSensitiveText(smtp.config.host, secrets);
    stdout.write(
      `[notify-daily-pr] sent ok: date=${date} candidates=${stats.totalCandidates} recipients=${smtp.config.to.length} host=${safeHost}\n`,
    );
    return {
      status: "sent",
      date,
      stats,
      recipientsCount: smtp.config.to.length,
    };
  } catch (err) {
    const safeErr = redactSensitiveText(err?.message ?? String(err), secrets);
    stderr.write(
      `[notify-daily-pr] degraded: email send failed (${safeErr}); Draft PR unaffected.\n`,
    );
    return { status: "degraded", date, stats, error: safeErr };
  }
}

const isCli =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename);

if (isCli) {
  const args = parseCliArgs(process.argv.slice(2));
  if (args.help) {
    process.stdout.write(
      [
        "Usage: node scripts/ops/notify-daily-pr.mjs --date YYYY-MM-DD --pr-url https://... [options]",
        "",
        "Options:",
        "  --date YYYY-MM-DD       Edition date (default: Asia/Shanghai today)",
        "  --pr-url URL            Draft PR HTTPS URL",
        "  --pr-number N           Optional PR number",
        "  --repo-root PATH        Repository root (default: project root)",
        "  --candidate-count N     Override total candidate count",
        "  --cn-count N            Override CN candidate count",
        "  --global-count N        Override Global candidate count",
        "  --curated-count N       Override curated bundle item count",
        "  --now ISO_TIMESTAMP     Override current time (for deterministic testing)",
        "  --dry-run               Render subject/body to stdout without sending",
      ].join("\n") + "\n",
    );
  } else {
    runNotifyDailyPr({ args }).catch((err) => {
      const secrets = collectSecretTokens({}, process.env);
      const safeErr = redactSensitiveText(err?.message ?? String(err), secrets);
      process.stderr.write(
        `[notify-daily-pr] degraded: unexpected error (${safeErr}); Draft PR unaffected.\n`,
      );
      process.exitCode = 0;
    });
  }
}
