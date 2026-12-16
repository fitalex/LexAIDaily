import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  extractFeishuRecordFields,
  mapFeishuCategory,
  selectFeishuExternalOriginUrl,
} from "../../src/collectors/shared/adapters-feishu.mjs";
import { normalizePublishedAt } from "../../src/collectors/shared/adapters-l1.mjs";
import { stripHtmlToPlainText } from "../../src/collectors/shared/extractor.mjs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
export const REPO_ROOT = path.resolve(__dirname, "../..");
export const DEFAULT_INTAKE_PATH = path.join(
  REPO_ROOT,
  "data/sources/feishu-doubao-intake.json",
);

const RETENTION_DAYS = 14;
const MAX_STORED_ITEMS = 100;

function readExistingStore(intakePath) {
  if (!existsSync(intakePath)) {
    return { schema_version: "1.0", updated_at: null, items: [] };
  }
  try {
    const parsed = JSON.parse(readFileSync(intakePath, "utf8"));
    return {
      schema_version: "1.0",
      updated_at: parsed?.updated_at ?? null,
      items: Array.isArray(parsed?.items) ? parsed.items : [],
    };
  } catch {
    return { schema_version: "1.0", updated_at: null, items: [] };
  }
}

/**
 * Normalize a single Webhook payload (either flat key-value object from Feishu
 * Automation or `{ record_id, fields }` shape) into a safe public intake item.
 */
export function normalizeIntakePayload(payload, nowIso = new Date().toISOString()) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return { ok: false, reason: "Payload must be a JSON object" };
  }

  const recordLike =
    payload.fields && typeof payload.fields === "object"
      ? payload
      : {
          record_id: payload.record_id || payload.id || "",
          created_time: payload.created_time ?? null,
          fields: payload,
        };

  const rec = extractFeishuRecordFields(recordLike);
  if (!rec.title) {
    return { ok: false, reason: "Missing title field" };
  }

  const originUrl = selectFeishuExternalOriginUrl([
    ...rec.primaryUrls,
    ...rec.fallbackUrls,
  ]);
  if (!originUrl) {
    return {
      ok: false,
      reason: "Missing valid external https:// origin URL (feishu/doubao/private links rejected)",
    };
  }

  const title = stripHtmlToPlainText(rec.title).replace(/\s+/g, " ").trim().slice(0, 200);
  const summary = stripHtmlToPlainText(rec.summary).replace(/\s+/g, " ").trim().slice(0, 400);
  const impact = stripHtmlToPlainText(rec.impact).replace(/\s+/g, " ").trim().slice(0, 300);
  const originName =
    stripHtmlToPlainText(rec.originName).replace(/\s+/g, " ").trim().slice(0, 80) ||
    new URL(originUrl).hostname.replace(/^www\./, "");
  const pub = normalizePublishedAt(rec.publishedIso, nowIso);
  const category = mapFeishuCategory({
    title,
    categories: rec.categories,
    rawText: `${summary} ${impact}`,
  });

  return {
    ok: true,
    item: {
      id: rec.recordId ? `feishu-auto:${rec.recordId}` : `feishu-auto:${originUrl}`,
      title,
      source_url: originUrl,
      summary,
      impact,
      origin_name: originName,
      category,
      published_at: pub.value,
      published_date_inferred: pub.inferred,
      received_at: nowIso,
    },
  };
}

export function ingestFeishuWebhookPayload(
  payload,
  { intakePath = DEFAULT_INTAKE_PATH, nowIso = new Date().toISOString() } = {},
) {
  const rawList = Array.isArray(payload?.items)
    ? payload.items
    : Array.isArray(payload)
      ? payload
      : [payload];

  const store = readExistingStore(intakePath);
  const nowMs = Date.parse(nowIso);
  const cutoffMs = Number.isNaN(nowMs) ? 0 : nowMs - RETENTION_DAYS * 86_400_000;

  const byUrl = new Map();
  for (const existing of store.items) {
    if (!existing?.source_url) continue;
    const ts = Date.parse(existing.received_at || existing.published_at || "");
    if (cutoffMs > 0 && !Number.isNaN(ts) && ts < cutoffMs) continue;
    byUrl.set(existing.source_url, existing);
  }

  let accepted = 0;
  const skipped = [];

  for (const entry of rawList) {
    const res = normalizeIntakePayload(entry, nowIso);
    if (!res.ok) {
      skipped.push(res.reason);
      continue;
    }
    byUrl.set(res.item.source_url, res.item);
    accepted += 1;
  }

  const nextItems = Array.from(byUrl.values())
    .sort((a, b) => {
      const ta = Date.parse(a.received_at || a.published_at || 0);
      const tb = Date.parse(b.received_at || b.published_at || 0);
      return tb - ta;
    })
    .slice(0, MAX_STORED_ITEMS);

  if (accepted > 0) {
    mkdirSync(path.dirname(intakePath), { recursive: true });
    writeFileSync(
      intakePath,
      `${JSON.stringify(
        {
          schema_version: "1.0",
          updated_at: nowIso,
          items: nextItems,
        },
        null,
        2,
      )}\n`,
      "utf8",
    );
  }

  return {
    accepted,
    skipped,
    total_stored: nextItems.length,
    intakePath,
  };
}

const isCli =
  process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];

if (isCli) {
  const rawPayload = process.env.FEISHU_INTAKE_PAYLOAD || "";
  if (!rawPayload.trim()) {
    console.log("[feishu-intake] empty payload, nothing to ingest");
    process.exit(0);
  }
  let parsed;
  try {
    parsed = JSON.parse(rawPayload);
  } catch (err) {
    console.error(`[feishu-intake] invalid JSON payload: ${err.message}`);
    process.exit(1);
  }
  const result = ingestFeishuWebhookPayload(parsed);
  console.log(
    `[feishu-intake] accepted=${result.accepted} skipped=${result.skipped.length} total_stored=${result.total_stored}`,
  );
  if (result.skipped.length > 0) {
    console.log(`[feishu-intake] skip_reasons=${JSON.stringify(result.skipped)}`);
  }
}
