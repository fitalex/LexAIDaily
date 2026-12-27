# ADR-0010: FxEmbed (FxTwitter) X/Twitter Curated Account Radar & Thread Enrichment

- **Status**: Accepted (2026-12-27, Human 书面授权 B 级接入并豁免独立审计 — aligned with `ADR-0002`, `ADR-0003`, `ADR-0009`)

## Context

LexAIDaily's global track (`data/sources/whitelist-global.yaml`, currently 16 active sources with 3 compliance sentinels = `18.75%`) monitors official blogs, RSS/Atom feeds, and `notion-grok-radar`. However, two gaps remain for high-velocity overseas Legal AI intelligence:

1. **Deterministic Official/KOL X Tracking**: Frontier AI labs, legal AI vendors, and legal-tech analysts frequently publish product launches, benchmark findings, and regulatory commentary on X/Twitter hours or days before RSS/blog updates (or exclusively as X Threads / X Articles).
2. **X Permalink Body Extraction**: When `notion-grok-radar` or `L3_MANUAL_INBOX` ingests an `https://x.com/{handle}/status/{id}` URL, standard HTML scraping cannot read X's JS-gated pages, leaving Stage-2 LLM fact anchoring without full thread context.

**FxEmbed** (`https://docs.fxembed.com/api/introduction/`) provides a zero-auth, open-source, self-hostable JSON v2 API (`https://api.fxtwitter.com/2/...`, 1,000 req/min/IP) and RSS/Atom feeds. Live probing on `2026-12-27` established four key technical facts:

- `GET /2/openapi.json` returns `HTTP 200` valid JSON (suitable as the single `smoke:sources` health probe).
- `GET /2/profile/{handle}/statuses?count=20&groupthreads=1&since=<unix_ts>` returns `HTTP 200` JSON with thread unrolling (`groupthreads=1`), `204 No Content` incremental short-circuiting (`since`), unshortened external URLs (`raw_text.facets[].replacement`), and engagement metrics.
- `GET /2/search` on X/Twitter is **currently unavailable (`HTTP 503`)**, so X ingestion must be handle-driven rather than keyword-search-driven.
- **Public-instance flakiness**: Live probing showed that while major accounts (`@AnthropicAI`, `@OpenAI`, `@GoogleDeepMind`) returned `200`, several valid accounts (`@StanfordHAI`, `@bobambrogi`, `@thomsonreuters`, `@harvey__ai`) intermittently returned `HTTP 404` or `HTTP 500` on the shared public endpoint due to upstream X guest-session throttling.

## Decision

Adopt a **dual-role, fault-isolated, single-entry FxEmbed integration** for the `global` track (V1 scoped to X/Twitter only):

### 1. Dual Role in the Global Collector
- **Role A — Scheduled Curated X Account Radar (`fxembed-x-radar`)**: A dedicated `json_api` adapter (`src/collectors/shared/adapters-fxembed.mjs`) polling curated X handles via `GET /2/profile/{handle}/statuses?count=15&groupthreads=1&since=<last_ts>` (and optionally `/2/profile/{handle}/articles` in a future iteration).
- **Role B — Shared X Thread Enricher (`enrichXStatusUrl`)**: A reusable helper invoked by `notion-grok-radar` and `L3_MANUAL_INBOX` whenever an ingested item's URL matches `x.com/{handle}/status/{id}` or `twitter.com/{handle}/status/{id}`, calling `GET /2/thread/{id}` (fallback `/2/status/{id}`) to populate `.cache/raw/` (`raw_text`) with full thread text for Stage-2 fact anchoring.

### 2. Single Whitelist Entry + Dedicated Handle Config (Preserving Sentinel Ratio)
- Register **one** entry in `data/sources/whitelist-global.yaml` (`source_id: fxembed-x-radar`, `source_type: authoritative_media`, `fetch_mode: json_api`, `entry_url: https://api.fxtwitter.com/2/openapi.json`, `expected_domain: api.fxtwitter.com`, `authority_tier: T3`, `high_risk_default: false`, `discovery_only: false`). This brings global sources to `17` (`3/17 = 17.65%` compliance sentinels), preserving the `[15%, 25%]` ratio invariant in `tests/sources/whitelist.test.mjs`.
- Store the managed X account list in a separate config file `data/sources/fxembed-x-handles.yaml` with per-handle metadata (`handle`, optional `user_id` for `id:<rest_id>` lookup, `name`, `noise_profile`: `legal_ai_dedicated` | `general_ai`, `default_category`, `status`: `active` | `paused`).
- Seed V1 with 8 target accounts across Legal AI Vendors (Harvey, Legora, Thomson Reuters Legal/CoCounsel), LegalTech Media/Analysts (Artificial Lawyer, Bob Ambrogi), and AI Labs/Research (Anthropic, OpenAI, Stanford HAI). **Pre-activation gate**: each handle must pass a live `/2/profile/{handle}/statuses` probe before being marked `status: active` (unverifiable or consistently 404/500 handles remain `paused` until verified or resolved via `id:<rest_id>`).

### 3. Hybrid Provenance (`source_url`) & Conservative Fact-Tier Mapping
- **Hybrid Trace**: Inspect `raw_text.facets` (type `url`) for the first non-social, non-discovery external `https://` primary link (excluding `x.com`, `twitter.com`, `t.co`, `aihot.news`, `youtube.com` shorts/tracking links).
  - If an external primary link is found and fetchable (`HTTP 200` readable HTML), trace it as `source_url`, store the combined article + thread context in `.cache/raw/`, and set `discovered_via: "fxembed-x-radar"`.
  - If no external primary link exists (or the outbound page is paywalled/Cloudflare-blocked), retain the canonical `https://x.com/{handle}/status/{id}` permalink as `source_url` and store the unrolled thread text in `.cache/raw/` (never in public JSON, preserving `ADR-0002`).
- **Conservative Fact Tier**: Mirror `notion-grok-radar` safety posture — all FxEmbed-sourced items default to `unverified: true`. If hybrid trace resolves to an official regulatory/judicial domain (`OFFICIAL_HIGH_RISK_DOMAINS`), automatically set `fact_tier: "confirmed_fact"` and `high_risk_legal: true`; all other posts default to `fact_tier: "market_opinion"` pending Human review.

### 4. Strict Noise Gate & Public-Proxy Fault Isolation
- **Noise Filtering**:
  - Exclude replies (`with_replies` omitted) and pure reposts/retweets; keep original posts, unrolled Threads (`groupthreads=1`), substantive Quote Tweets, and X Articles.
  - Drop short one-liners (`text.length < 60` with no external URL and no X Article).
  - Apply `noise-filter.mjs` (`evaluateLegalRelevance`) to all handles tagged `noise_profile: general_ai` (e.g. `@AnthropicAI`, `@OpenAI`, `@StanfordHAI`), while allowing `legal_ai_dedicated` handles through directly.
- **Fault Isolation & Self-Hosting Escape Hatch**:
  - Persist per-handle `since` timestamps in `.cache/raw/.fxembed-state.json` (gitignored).
  - Pace requests (`≥800ms` between handles), retry once on `429`/`5xx`, and isolate per-handle `404`/`500` errors so a single flaky account never degrades the global track (`status: "ok"` when ≥1 handle succeeds, with per-handle warnings in `error_message`; `status: "degraded"` only when all active handles fail).
  - Support optional `FXEMBED_API_BASE_URL` env var (default `https://api.fxtwitter.com`) so LexAIDaily can switch to a self-hosted FxEmbed Worker instance with zero code changes if public reliability degrades.

## Consequences

- **Positive**: Closes both the X/Twitter real-time signal gap and the `x.com` thread-extraction blind spot with zero new npm dependencies and zero changes to frozen `schemas/*.schema.json`.
- **Trade-offs & Risks**: Depends on a community-operated third-party proxy (`api.fxtwitter.com`) with observed intermittent 404/500 responses on some handles; mitigated via per-handle isolation, `id:<rest_id>` support, and `FXEMBED_API_BASE_URL` self-hosting escape hatch.
- **Governance**: Implementing this ADR modifies `data/sources/whitelist-global.yaml` and adds an external API dependency, constituting a **B-level task** under `AGENTS.md` 3.1 (requires Human authorization and `AGENTS.md` 6.1 independent audit or written waiver).
