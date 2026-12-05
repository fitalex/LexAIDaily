import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { EventEmitter } from "node:events";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  buildMimeMessage,
  collectCandidateStats,
  computePublishCountdown,
  parseCliArgs,
  redactSensitiveText,
  renderAlertEmail,
  resolveSmtpConfig,
  runNotifyDailyPr,
} from "../../scripts/ops/notify-daily-pr.mjs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, "../..");
const CLI_PATH = path.join(REPO_ROOT, "scripts", "ops", "notify-daily-pr.mjs");

function createMemoryStream() {
  let buf = "";
  return {
    write(chunk) {
      buf += String(chunk);
    },
    toString() {
      return buf;
    },
  };
}

class FakeSmtpSocket extends EventEmitter {
  constructor(responder) {
    super();
    this.responder = responder;
    this.written = [];
    this.destroyed = false;
  }

  write(data, encoding, cb) {
    const text = String(data);
    this.written.push(text);
    if (typeof encoding === "function") {
      encoding();
    } else if (typeof cb === "function") {
      cb();
    }
    const reply = this.responder(text, this.written.length);
    if (reply) {
      queueMicrotask(() => {
        if (!this.destroyed) {
          this.emit("data", Buffer.from(reply, "utf8"));
        }
      });
    }
  }

  destroy() {
    this.destroyed = true;
  }
}

function makeMockEnv(suffix) {
  return {
    SMTP_HOST: "smtp.example.test",
    SMTP_PORT: "465",
    SMTP_USER: `sender-${suffix}@example.test`,
    SMTP_PASS: `test-credential-${suffix}`,
    NOTIFY_EMAIL_TO: `owner-a-${suffix}@example.test, owner-b-${suffix}@example.test`,
    NOTIFY_EMAIL_FROM: `bot-${suffix}@example.test`,
  };
}

test("正常渲染：包含期号日期、候选条数、PR 直达链接与 08:30 发布倒计时提示", () => {
  const stats = collectCandidateStats({
    repoRoot: REPO_ROOT,
    date: "2026-11-29",
  });
  assert.ok(stats.cnCount > 0, "应读取到国内候选池条数");
  assert.ok(stats.globalCount > 0, "应读取到海外候选池条数");
  assert.equal(stats.totalCandidates, stats.cnCount + stats.globalCount);
  assert.ok(stats.curatedCount > 0, "应读取到当日 bundle 初筛条数");

  const email = renderAlertEmail({
    date: "2026-11-29",
    prUrl: "https://github.com/fitalex/LexAIDaily/pull/188",
    prNumber: "188",
    stats,
    nowIso: "2026-11-29T06:05:00+08:00",
  });

  assert.match(email.subject, /2026-11-29/);
  assert.match(email.subject, /#188/);
  assert.match(email.subject, new RegExp(`共 ${stats.totalCandidates} 条候选`));
  assert.match(email.text, /期号日期：2026-11-29/);
  assert.match(email.text, /https:\/\/github\.com\/fitalex\/LexAIDaily\/pull\/188/);
  assert.match(email.text, /daily-review-brief-2026-11-29/);
  assert.match(email.text, /08:30（北京时间）微信公众号早报黄金发布档还有 2 小时 25 分钟/);
  assert.match(email.text, /建议 07:30 开机审校/);
  assert.match(email.text, /严禁自动合并或自动审批/);
});

test("08:30 发布倒计时：支持 08:30 前、准点与超时三种边界状态", () => {
  const before = computePublishCountdown("2026-12-05", "2026-12-05T07:45:00+08:00");
  assert.equal(before.diffMinutes, 45);
  assert.match(before.label, /还有 45 分钟/);

  const exact = computePublishCountdown("2026-12-05", "2026-12-05T08:30:00+08:00");
  assert.equal(exact.diffMinutes, 0);
  assert.match(exact.label, /已到达 2026-12-05 08:30/);

  const after = computePublishCountdown("2026-12-05", "2026-12-05T09:10:00+08:00");
  assert.equal(after.diffMinutes, -40);
  assert.match(after.label, /已超过 2026-12-05 08:30（北京时间）早报发布档 40 分钟/);
});

test("--dry-run 模式：输出完整主题与正文、零网络请求且不泄露收件人敏感信息", async () => {
  const stdout = createMemoryStream();
  const stderr = createMemoryStream();
  let networkCalled = false;
  const mockEnv = makeMockEnv("dry");

  const parsed = parseCliArgs([
    "--dry-run",
    "--date",
    "2026-12-05",
    "--pr-url",
    "https://github.com/fitalex/LexAIDaily/pull/199",
    "--pr-number",
    "199",
    "--cn-count",
    "18",
    "--global-count",
    "22",
    "--curated-count",
    "12",
    "--now",
    "2026-12-05T06:00:00+08:00",
  ]);

  const res = await runNotifyDailyPr({
    args: parsed,
    env: mockEnv,
    stdout,
    stderr,
    createConnection: async () => {
      networkCalled = true;
      throw new Error("dry-run must never open network sockets");
    },
  });

  assert.equal(res.status, "dry_run");
  assert.equal(networkCalled, false);
  const out = stdout.toString();
  assert.match(out, /^Subject: \[LexAIDaily 待审提醒\] 2026-12-05 每日候选池 Draft PR #199（共 40 条候选）/m);
  assert.match(out, /https:\/\/github\.com\/fitalex\/LexAIDaily\/pull\/199/);
  assert.match(out, /还有 2 小时 30 分钟/);
  assert.equal(stderr.toString(), "");

  for (const sensitive of [
    mockEnv.SMTP_PASS,
    mockEnv.SMTP_USER,
    "owner-a-dry@example.test",
    "owner-b-dry@example.test",
    mockEnv.NOTIFY_EMAIL_FROM,
  ]) {
    assert.equal(out.includes(sensitive), false, `dry-run 输出不得泄露 ${sensitive}`);
  }
});

test("缺失凭据安全跳过：仅记录缺失变量名、不抛错且不泄露已配置的部分凭据", async () => {
  const stdout = createMemoryStream();
  const stderr = createMemoryStream();

  const partialEnv = {
    SMTP_HOST: "smtp.example.test",
    SMTP_USER: "partial-user@example.test",
    SMTP_PASS: "",
    NOTIFY_EMAIL_TO: "",
  };

  const smtp = resolveSmtpConfig(partialEnv);
  assert.equal(smtp.ready, false);
  assert.deepEqual(smtp.missing, ["SMTP_PASS", "NOTIFY_EMAIL_TO"]);

  const res = await runNotifyDailyPr({
    args: {
      date: "2026-12-05",
      prUrl: "https://github.com/fitalex/LexAIDaily/pull/200",
      cnCount: 10,
      globalCount: 15,
      nowIso: "2026-12-05T06:00:00+08:00",
      dryRun: false,
    },
    env: partialEnv,
    stdout,
    stderr,
  });

  assert.equal(res.status, "skipped");
  assert.equal(res.reason, "missing_credentials");
  assert.deepEqual(res.missing, ["SMTP_PASS", "NOTIFY_EMAIL_TO"]);
  assert.equal(stdout.toString(), "");
  const errOut = stderr.toString();
  assert.match(errOut, /skipped: missing required env \(SMTP_PASS, NOTIFY_EMAIL_TO\)/);
  assert.match(errOut, /Draft PR unaffected/);
  assert.equal(errOut.includes("partial-user@example.test"), false, "告警日志不得泄露已配置的邮箱地址");
});

test("SMTP 发送成功与失败降级：验证完整协议交互、安全降级与严格日志脱敏", async () => {
  const mockEnv = makeMockEnv("live");
  const b64Pass = Buffer.from(mockEnv.SMTP_PASS, "utf8").toString("base64");
  const b64User = Buffer.from(mockEnv.SMTP_USER, "utf8").toString("base64");

  const okStdout = createMemoryStream();
  const okStderr = createMemoryStream();
  let capturedCommands = [];

  const okRes = await runNotifyDailyPr({
    args: {
      date: "2026-12-05",
      prUrl: "https://github.com/fitalex/LexAIDaily/pull/201",
      prNumber: "201",
      cnCount: 12,
      globalCount: 8,
      nowIso: "2026-12-05T06:10:00+08:00",
      dryRun: false,
    },
    env: mockEnv,
    stdout: okStdout,
    stderr: okStderr,
    createConnection: async () => {
      const sock = new FakeSmtpSocket((cmd) => {
        if (cmd.startsWith("EHLO")) return "250-smtp.example.test\r\n250 AUTH LOGIN\r\n";
        if (cmd.startsWith("AUTH LOGIN")) return "334 User\r\n";
        if (cmd.trim() === b64User) return "334 Pass\r\n";
        if (cmd.trim() === b64Pass) return "235 Authentication successful\r\n";
        if (cmd.startsWith("MAIL FROM:")) return "250 OK\r\n";
        if (cmd.startsWith("RCPT TO:")) return "250 OK\r\n";
        if (cmd.startsWith("DATA")) return "354 End data\r\n";
        if (cmd.endsWith("\r\n.\r\n")) return "250 Queued\r\n";
        if (cmd.startsWith("QUIT")) return "221 Bye\r\n";
        return "250 OK\r\n";
      });
      capturedCommands = sock.written;
      queueMicrotask(() => sock.emit("data", Buffer.from("220 smtp.example.test ESMTP\r\n", "utf8")));
      return sock;
    },
  });

  assert.equal(okRes.status, "sent");
  assert.equal(okRes.recipientsCount, 2);
  assert.ok(capturedCommands.some((c) => c.startsWith("AUTH LOGIN")));
  assert.ok(capturedCommands.some((c) => c.includes("RCPT TO:<owner-a-live@example.test>")));
  assert.ok(capturedCommands.some((c) => c.includes("RCPT TO:<owner-b-live@example.test>")));
  assert.equal(okStderr.toString(), "");
  const okLog = okStdout.toString();
  assert.match(okLog, /sent ok: date=2026-12-05 candidates=20 recipients=2 host=smtp\.example\.test/);
  for (const leak of [
    mockEnv.SMTP_PASS,
    b64Pass,
    mockEnv.SMTP_USER,
    b64User,
    "owner-a-live@example.test",
    "owner-b-live@example.test",
    mockEnv.NOTIFY_EMAIL_FROM,
  ]) {
    assert.equal(okLog.includes(leak), false, `成功日志不得泄露 ${leak}`);
  }

  const failStdout = createMemoryStream();
  const failStderr = createMemoryStream();

  const failRes = await runNotifyDailyPr({
    args: {
      date: "2026-12-05",
      prUrl: "https://github.com/fitalex/LexAIDaily/pull/202",
      cnCount: 5,
      globalCount: 5,
      nowIso: "2026-12-05T06:10:00+08:00",
      dryRun: false,
    },
    env: mockEnv,
    stdout: failStdout,
    stderr: failStderr,
    createConnection: async () => {
      const sock = new FakeSmtpSocket((cmd) => {
        if (cmd.startsWith("EHLO")) return "250 smtp.example.test\r\n";
        if (cmd.startsWith("AUTH LOGIN")) return "334 User\r\n";
        if (cmd.trim() === b64User) return "334 Pass\r\n";
        if (cmd.trim() === b64Pass) {
          return `535 Auth failed for ${mockEnv.SMTP_USER} cred=${mockEnv.SMTP_PASS} b64=${b64Pass} rcpt=owner-a-live@example.test extra=other@example.test\r\n`;
        }
        return "250 OK\r\n";
      });
      queueMicrotask(() => sock.emit("data", Buffer.from("220 smtp.example.test ESMTP\r\n", "utf8")));
      return sock;
    },
  });

  assert.equal(failRes.status, "degraded");
  assert.equal(failStdout.toString(), "");
  const failLog = failStderr.toString();
  assert.match(failLog, /degraded: email send failed/);
  assert.match(failLog, /Draft PR unaffected/);
  assert.match(failLog, /\[REDACTED\]/);
  assert.match(failLog, /\[REDACTED_EMAIL\]/);

  for (const leak of [
    mockEnv.SMTP_PASS,
    b64Pass,
    mockEnv.SMTP_USER,
    b64User,
    "owner-a-live@example.test",
    "owner-b-live@example.test",
    "other@example.test",
  ]) {
    assert.equal(failLog.includes(leak), false, `失败脱敏日志不得泄露 ${leak}`);
  }
});

test("MIME 编码防头注入与 CLI 子进程端到端 --dry-run 验证", () => {
  const mime = buildMimeMessage({
    from: "bot@example.test\r\nBcc: extra@example.test",
    to: ["editor@example.test"],
    subject: "[LexAIDaily 待审提醒] 测试主题",
    text: "中文正文验证",
    dateHeader: "Sat, 05 Dec 2026 00:00:00 GMT",
  });
  assert.doesNotMatch(mime, /\r\nBcc:/i, "必须防止邮件头 CRLF 注入");
  assert.match(mime, /Subject: =\?UTF-8\?B\?[A-Za-z0-9+/=]+\?=/);
  assert.match(mime, /Content-Transfer-Encoding: base64/);

  const redacted = redactSensitiveText("user=a@example.test val=mock-val-3", ["mock-val-3"]);
  assert.equal(redacted, "user=[REDACTED_EMAIL] val=[REDACTED]");

  const cliOut = execFileSync(
    process.execPath,
    [
      CLI_PATH,
      "--dry-run",
      "--date",
      "2026-11-29",
      "--pr-url",
      "https://github.com/fitalex/LexAIDaily/pull/105",
      "--pr-number",
      "105",
      "--now",
      "2026-11-29T06:00:00+08:00",
    ],
    {
      cwd: REPO_ROOT,
      env: { PATH: process.env.PATH, TZ: "Asia/Shanghai" },
      encoding: "utf8",
    },
  );
  assert.match(cliOut, /Subject: \[LexAIDaily 待审提醒\] 2026-11-29 每日候选池 Draft PR #105/);
  assert.match(cliOut, /https:\/\/github\.com\/fitalex\/LexAIDaily\/pull\/105/);
  assert.match(cliOut, /dry-run ok:/);
});
