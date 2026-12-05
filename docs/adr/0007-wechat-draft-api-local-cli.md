# ADR-0007: Antigravity Local Scheduled Tasks for Daily Visuals (Illustration Spec v3.0), Viral Titles, WeChat Draft Box API & Weekly Image Pruning

- **Status**: Accepted (2026-12-05, Gate 4 Kickoff — Aligned with `design/illustration-spec.md` v3.0 & D-014)

## Context

LexAIDaily needs to automate daily article illustrations, WeChat Official Account `900×383` covers, viral title suggestions, and Draft Box uploads (`draft/add`) to reliably hit the `08:30` CST morning briefing window while preserving Human-in-the-Loop review and avoiding copyrighted/hotlinked external images. Meanwhile:
1. The repository already locks a canonical visual specification in `design/illustration-spec.md` (v3.0｜复古报刊半调网点档案拼贴: `#D5C5AE` newsprint, `#1D1D1B` charcoal-sepia halftone, single `#C03F13` vermilion accent, 5 official category layouts, fixed English prompt base, `21:9` WebP ≤ 120 KB, `baseline-{category_slug}-v3.webp` fallback, and D-014 `design/ASSETS.md` provenance log);
2. WeChat Official Account APIs (`stable_token` / `access_token`) enforce a strict IP whitelist that dynamic GitHub Actions runners cannot satisfy;
3. The Human Owner typically powers on their Mac around `07:30` CST;
4. Committing daily per-article images indefinitely would bloat Git repository size over time.

## Decision

Implement a **two-stage Antigravity local scheduled task pipeline** (plus runnable CLI fallback and weekly pruning), owned by Antigravity with zero unauthorized npm dependencies:
1. **Task A (`07:35` CST / post-boot)**: Pull the `06:00` CST daily Draft PR branch, generate per-article `21:9` WebP images (`≤120KB`, `YYYY-MM-DD-{category_slug}-{item_id}.webp`) strictly following `design/illustration-spec.md` v3.0 (falling back to `baseline-{category_slug}-v3.webp` on failure and logging provenance to `design/ASSETS.md` per D-014), derive the daily `900×383` WeChat cover in the same v3.0 style, generate 3 viral title candidates, and push them back to the same Draft PR with a preview comment for Human review (`07:40–08:05` CST).
2. **Task B (`08:10` CST, polling every 15 min until `12:00` CST)**: Detect when the approved daily edition is merged into `main` and not yet pushed, then upload the cover (`material/add_material`) and write the finalized title + HTML into the WeChat Draft Box (`draft/add`) using an idempotency lock. Mass-publish endpoints are strictly forbidden; until `AppID`/`AppSecret` are provisioned, Task B runs in `--dry-run` mode.
3. **Weekly Image Pruning (Friday `22:30` CST, after `22:00` Notebook sync)**: Read `data/notebook-picks.json` as the retention allowlist, keep only images belonging to curated weekly picks (plus the 5 `baseline-{category_slug}-v3.webp` assets), delete all other non-curated article images, and clear/fallback their `imageUrl` references so older Web editions render with zero 404 broken images.

## Consequences

- Daily illustrations and WeChat covers remain 100% visually faithful to `design/illustration-spec.md` v3.0 and D-014 provenance rules.
- Zero cloud server / fixed-IP proxy cost, zero manual morning CLI typing, and full alignment with the Owner's `07:30` CST boot schedule and `12:15` CST fallback window.
- Git repository growth stays bounded to curated weekly picks only, while preserving strict Human-in-the-Loop governance at both PR merge and WeChat final publish.
