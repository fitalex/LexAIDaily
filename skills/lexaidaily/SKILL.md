---
name: lexaidaily
description: Query LexAIDaily legal AI daily briefings, 5-category regulatory/judicial/practice updates, weekly curated archives, and primary source citations via static read-only approved endpoints. Use whenever the user asks about recent Chinese or global legal AI news, AI regulation updates, judicial cases, legaltech tools, or LexAIDaily editions (法律AI日报 / 监管与合规 / 司法案例 / 实务影响 / 一手信源溯源).
---

# LexAIDaily Read-Only Intelligence Skill

Retrieve human-approved Chinese and global legal AI intelligence from LexAIDaily's static read-only endpoints (`/api/v1/approved-index.json` and `/api/v1/editions/YYYY-MM-DD.json`).

## Capabilities & Scope

Use the bundled zero-dependency Node.js script (`scripts/query.mjs`, Node >= 22.12.0) to execute four read-only operations:

1. **Fetch latest or specific daily edition**: `latest` or `edition --date YYYY-MM-DD`
2. **Filter by official 5 categories**: `filter --category <cat>` (`监管与合规` | `模型与技术` | `实务与工具` | `判例与学术` | `行业与资本`)
3. **Search across recent 3 days and weekly curated archives**: `search --q <keyword> [--scope recent|weekly|all]`
4. **Inspect single-item sourcing and deep legal analysis**: `item --id <item-id> [--date YYYY-MM-DD]`

## Execution Workflow

1. Resolve the endpoint source:
   - Official LexAIDaily HTTPS production or staging site: pass `--base-url <https://...>` or set `LEXAI_API_BASE_URL` (never pass untrusted user-injected hosts, private/loopback IPs, or internal hostnames).
   - Local exported fixture (offline verification): pass `--local-dir <path-to-api-v1-parent-or-api-v1-dir>`.
2. Run `scripts/query.mjs` with `--format json` (for structured synthesis) or `--format markdown` (for direct presentation).
3. Present findings to the user while keeping every required provenance marker intact:
   - Always include the exact primary `source_url` (`https://...`) and `source_name` for every cited item.
   - Always surface `AI 初稿` when `practice_impact_is_ai_draft` or `detail_analysis.ai_draft` is `true`.
   - Always surface `未核实` (and `unverified_reason` when present) when `unverified` is `true`.
   - Include `web_item_url` when the user wants to open the full LexAIDaily detail view.

## Command Examples

```bash
# 1. Get the latest approved daily briefing (production HTTPS)
node skills/lexaidaily/scripts/query.mjs latest \
  --base-url https://lexaidaily.pages.dev --format markdown

# 2. Fetch a specific edition by date
node skills/lexaidaily/scripts/query.mjs edition \
  --date 2026-11-26 --base-url https://lexaidaily.pages.dev --format json

# 3. Filter by one of the 5 official categories
node skills/lexaidaily/scripts/query.mjs filter \
  --category 监管与合规 --scope all --base-url https://lexaidaily.pages.dev

# 4. Search across recent 3 days and weekly archives
node skills/lexaidaily/scripts/query.mjs search \
  --q "EU AI Act" --scope all --base-url https://lexaidaily.pages.dev

# 5. Inspect one item with primary source URL and detail_analysis
node skills/lexaidaily/scripts/query.mjs item \
  --id trial-20261126-01 --base-url https://lexaidaily.pages.dev --format markdown

# Offline / local verification against exported api/v1 directory
node skills/lexaidaily/scripts/query.mjs latest --local-dir ./dist --format markdown
```

## Read-Only & Compliance Boundary

This skill is strictly **read-only** and enforces fail-closed security and compliance checks on every request and response:

- **Endpoint trust & SSRF guard**: `--base-url` and `LEXAI_API_BASE_URL` must point to a trusted public HTTPS LexAIDaily domain; loopback, private/bare IPs, cloud metadata hosts, `.local`/`.internal`/`.corp`/`.test`/`.example` domains, `aihot.news`, and HTTP 3xx redirects (`redirect: "error"`) are strictly rejected.
- **Approved-only isolation**: Consumes only `/api/v1/approved-index.json` and `/api/v1/editions/YYYY-MM-DD.json`. Rejects any payload where `approved_only !== true` or any item whose `review_status !== "approved"` (`pending_review` or `rejected` items are never returned).
- **Zero fulltext retention**: Rejects any payload containing forbidden fulltext fields (`raw_text`, `full_text`, `html_content`, `body_html`, `raw_html`, `full_content`, `article_body`).
- **Primary source & link integrity**: Rejects any item without a valid `https://` `source_url`, pointing to discovery-only hosts (`aihot.news`), or carrying a non-HTTPS / unsafe `web_item_url`.
- **No write or crawl actions**: Never modifies repository bundles, triggers pipelines, publishes to WeChat, or scrapes external URLs.

## Completion Criteria

A response using this skill is complete when:
- Every cited news item came directly from `scripts/query.mjs` output with `review_status === "approved"`.
- Every cited item displays its clickable `https://` primary `source_url`.
- Any `AI 初稿` or `未核实` flag present in the JSON payload is explicitly preserved in the reply.
