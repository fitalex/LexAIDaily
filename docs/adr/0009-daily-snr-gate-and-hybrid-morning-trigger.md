# ADR-0009: Daily Pipeline Signal-to-Noise Gates, Curated Draft Persistence & Cloud-Local Hybrid Morning Trigger

- **Status**: Accepted (2026-12-10, `LD-G4-09` / Issue #122 — Aligned with `ADR-0002`, `ADR-0003`, `ADR-0007` & `AGENTS.md` 10.8)

## Context

Ten consecutive scheduled production runs (`2026-11-30` through `2026-12-09`, PRs `#87`–`#121`) exposed four compounding failure modes that stalled daily public editions after `2026-11-29`:

1. **DOM Top-of-Page Navigation Truncation**: `extractLinksFromListHtml` scanned `document.querySelectorAll("a[href]")` in document order and halted at `maxLinks = 8`, capturing `<header>`, `<nav>`, and multi-language switcher links (e.g., 8 EU AI Office language pages and 8 UK ICO header links) before reaching `<main>` or `<article>` lists.
2. **Inferred-Date Ranking Inversion & Ephemeral Cache**: Pages without verifiable publication dates received `published_at = <today>` (`published_date_inferred: true`) to satisfy the frozen `candidate-item.schema.json` date requirement. Because GitHub Actions runners did not persist `.cache/raw/` and curation did not check Git-committed URL history, `93.8%` (`151/161`) of candidate URLs repeated daily, and fake-today navigation pages outranked real `T-1` Legal AI news (`0/30` genuine Legal AI stories in the `2026-12-09` Stage-2 curation batch; `15/17` junk menu entries in `topic-pool`). In addition, general law-firm and court sources bypassed AI relevance checks, and CourtListener's `?q=AI` matched insurance `"Additional Insured (the AI endorsement)"` opinions.
3. **Discarded Stage-2 Curated Draft**: `daily-collect.yml` paid LLM tokens to generate 30 full `detail_analysis` entries in `data/bundles/YYYY-MM-DD.json` (`pending_review`), then discarded that file because `ci.yml` (`build:web --approved-only` without `--skip-internal`) fails on zero-approved files inside `data/bundles/`. Human reviewers had to download a zipped artifact for `review.md` and had no committed Stage-2 JSON to cherry-pick.
4. **Top-of-Hour Cron Congestion & Post-Checkout Email Bug**: `cron: "0 22 * * *"` (`06:00 CST`) averaged `+10.6h` queue delay (`0/11` runs completed before the `08:30 CST` WeChat window, while the Owner's Mac boots around `07:30 CST` per `ADR-0007`), and `notify-daily-pr.mjs` ran after `peter-evans/create-pull-request@v7` switched back to `main`, reporting `candidates=0` on every alert email.

## Decision

Adopt an integrated, zero-new-dependency daily pipeline hardening architecture:

1. **Content-Container Extraction & Tiered AI Relevance Gate**:
   - `extractLinksFromListHtml` prioritizes `<main>`, `[role="main"]`, `<article>`, and list-content containers after stripping `<header>`, `<nav>`, `<footer>`, `<aside>`, and language-switcher blocks, while blocking boilerplate navigation/service/about/locale-duplicate URL paths.
   - Pure Legal-AI vendors and dedicated AI policy/media feeds pass through after boilerplate filtering; mixed law-firm (`law_firm_practice`), court (`court_judiciary`), general regulator (`cn-cac-wxzw`, `uk-ico-news`), and general tech/academic sources must match explicit AI / LLM / algorithm / automated-compliance keywords, with explicit exclusion of insurance `"Additional Insured"` (`AI endorsement`) false positives.
2. **Dual-Source Cross-Day Dedup, 7-Day Freshness & Inferred-Date Demotion**:
   - Persist `.cache/raw/` across Actions runs via `actions/cache@v4` (never tracked in Git, preserving `ADR-0002`) **and** hard-deduplicate against all historical `data/bundles/*.json` plus recent `data/candidates/*/{cn,global}.json` URLs in the repository.
   - Drop candidates whose verified `published_at` is older than `T - 7` calendar days.
   - Exclude inferred-date (`unverified` / `published_date_inferred`) items from `WeChat Deep-Topic Pool` triggers, and demote them below all verified-date items during Top-30 curation selection with a hard backfill cap of `≤ 4` items.
3. **Committed `curated-draft.json` + One-Command `daily:approve` Finalizer**:
   - Persist `data/candidates/YYYY-MM-DD/curated-draft.json` (validated against `daily-bundle.schema.json` in `validate.mjs`) and `data/candidates/YYYY-MM-DD/review.md` directly in the daily Draft PR, preserving stable `cand-*` item IDs.
   - Task A (`07:35 CST` `daily-visuals.mjs`) pre-generates v3.0 illustrations for the Top-10 ranked items in `curated-draft.json` keyed by stable `cand-*` IDs.
   - Provide `scripts/ops/approve-daily.mjs` (`npm run daily:approve -- --date YYYY-MM-DD --pick ... --headline ...`) to cherry-pick approved items into `data/bundles/YYYY-MM-DD.json`, auto-incrementing public issue numbers, falling back seamlessly to category baseline v3.0 WebPs for picks outside Top-10, and keeping `practice_impact_is_ai_draft: true` / `detail_analysis.ai_draft: true` by default unless `--confirm-impact` is explicitly passed (`AGENTS.md` 10.8).
4. **Cloud Off-Peak Cron + `07:35` Post-Boot Fallback & Pre-Checkout Alert Stats**:
   - Shift `daily-collect.yml` schedule to off-minute `17 16 * * *` (`00:17 CST`), providing a `7h13m` queue buffer before `07:30 CST` Mac boot without crossing Beijing midnight.
   - Upgrade `lexaidaily-daily-visuals.sidecar.json` (`07:35 CST`) so if `daily/candidates-$TODAY` is still absent at boot, it invokes `gh workflow run daily-collect.yml -f date=$TODAY` (`workflow_dispatch`, ~95s runtime) and waits before generating visuals.
   - Compute `CN_COUNT`, `GLOBAL_COUNT`, and `CURATED_COUNT` **before** `peter-evans/create-pull-request@v7` switches branches back to `main`, passing exact counts to `notify-daily-pr.mjs`.

## Consequences

- Restores Top-30 LLM curation slots and the WeChat Deep-Topic Pool to genuine, fresh (`≤ 7d`), non-duplicated Legal AI developments without modifying the frozen `candidate-item.schema.json`.
- Reduces morning Human review (`07:40–08:05 CST`) to reading `review.md` in the PR and running one `npm run daily:approve` command, with zero lost Stage-2 commentaries and zero broken `07:35` illustration ID bindings.
- Guarantees Draft PR readiness by `07:40 CST` via cloud-plus-local redundancy while preserving strict Human-in-the-Loop merge and WeChat publish gates.
