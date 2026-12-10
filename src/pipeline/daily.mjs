import { fileURLToPath } from "node:url";
import { runCnCollector } from "../collectors/cn/index.mjs";
import { runGlobalCollector } from "../collectors/global/index.mjs";
import { getLocalDateString } from "../collectors/shared/adapters-ext.mjs";
import { runCuratePipeline } from "./merge-and-curate/index.mjs";

export function resolveEnableDiscoverySources(options = {}, env = process.env) {
  if (typeof options.enableDiscoverySources === "boolean") {
    return options.enableDiscoverySources;
  }
  return String(env?.LEXAI_ENABLE_AIHOT_DISCOVERY ?? "").toLowerCase() === "true";
}

export async function runDailyPipeline(options = {}) {
  const nowIso = options.nowIso || new Date().toISOString();
  const date = options.date || getLocalDateString(nowIso, options.env?.TZ || process.env.TZ || "Asia/Shanghai");
  const enableDiscoverySources = resolveEnableDiscoverySources(options, options.env || process.env);
  const maxAgeDays = options.maxAgeDays ?? 7;
  const results = { cn: null, global: null, errors: [] };

  const verbose = Boolean(options.verbose);
  if (verbose) {
    console.log(`[daily] start date=${date} discovery=${enableDiscoverySources} offline=${Boolean(options.offline)}`);
  }

  await Promise.all([
    runCnCollector({ ...options, date, nowIso, maxAgeDays, enableDiscoverySources })
      .then((res) => {
        results.cn = res;
      })
      .catch((err) => {
        results.errors.push({ stage: "collect:cn", message: String(err?.message ?? err) });
      }),
    runGlobalCollector({ ...options, date, nowIso, maxAgeDays, enableDiscoverySources })
      .then((res) => {
        results.global = res;
      })
      .catch((err) => {
        results.errors.push({ stage: "collect:global", message: String(err?.message ?? err) });
      }),
  ]);

  if (verbose) {
    console.log(
      `[daily] collected cn=${results.cn?.candidates?.length ?? 0} global=${results.global?.candidates?.length ?? 0} errors=${results.errors.length}`,
    );
  }

  const curated = await runCuratePipeline({ ...options, date, nowIso, maxAgeDays });
  const cnFailed = !results.cn || results.cn.meta?.status === "failed";
  const globalFailed = !results.global || results.global.meta?.status === "failed";
  const itemCount = curated.bundle?.items.length ?? 0;
  const overallFailed = (cnFailed && globalFailed) || (results.errors.length >= 2 && itemCount === 0);

  return {
    date,
    cn: results.cn,
    global: results.global,
    curated,
    errors: results.errors,
    status: overallFailed ? "failed" : results.errors.length > 0 || cnFailed || globalFailed ? "partial" : "success",
  };
}

const isCli =
  process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];

if (isCli) {
  const dateArgIdx = process.argv.indexOf("--date");
  const date = dateArgIdx >= 0 ? process.argv[dateArgIdx + 1] : undefined;
  const offline = process.argv.includes("--offline");
  const enableDiscoverySources = process.argv.includes("--enable-discovery-sources")
    ? true
    : undefined;
  runDailyPipeline({
    ...(date ? { date } : {}),
    offline,
    timeoutMs: 10000,
    retries: 1,
    verbose: true,
    ...(enableDiscoverySources !== undefined ? { enableDiscoverySources } : {}),
  })
    .then(({ date: d, curated, errors, status }) => {
      const itemCount = curated.bundle?.items.length ?? 0;
      console.log(
        `[daily] date=${d} status=${status} curated_items=${itemCount} topics=${curated.topicPool.topics.length} stage_errors=${errors.length}`,
      );
      if (status === "failed") {
        process.exitCode = 1;
      }
    })
    .catch((err) => {
      console.error(`[daily] FAILED: ${err.message}`);
      process.exitCode = 1;
    });
}
