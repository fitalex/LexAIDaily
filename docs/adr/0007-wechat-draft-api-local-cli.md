# ADR-0007: Antigravity Local Scheduled Tasks for Daily Visuals, Viral Titles, WeChat Draft Box API & Weekly Image Pruning

- **Status**: Accepted (2026-12-05, Gate 4 Kickoff — Updated for `07:30` CST Mac Wake & Weekly Pruning)

## Context

LexAIDaily needs to automate daily article illustrations, WeChat Official Account `900×383` covers, viral title suggestions, and Draft Box uploads (`draft/add`) to reliably hit the `08:30` CST morning briefing window while preserving Human-in-the-Loop review and avoiding copyrighted/hotlinked external images. Meanwhile:
1. WeChat Official Account APIs (`stable_token` / `access_token`) enforce a strict IP whitelist that dynamic GitHub Actions runners cannot satisfy;
2. The Human Owner typically powers on their Mac around `07:30` CST;
3. Committing daily per-article images indefinitely would bloat Git repository size over time.

## Decision

Implement a **two-stage Antigravity local scheduled task pipeline** (plus runnable CLI fallback and weekly pruning), owned by Antigravity with zero unauthorized npm dependencies:
1. **Task A (`07:35` CST / post-boot)**: Pull the `06:00` CST daily Draft PR branch, generate unified newspaper-style per-article WebP images (`≤100KB` each), a daily `900×383` WeChat cover, and 3 viral title candidates, then push them back to the same Draft PR with a preview comment for Human review (`07:40–08:05` CST).
2. **Task B (`08:10` CST, polling every 15 min until `12:00` CST)**: Detect when the approved daily edition is merged into `main` and not yet pushed, then upload the cover (`material/add_material`) and write the finalized title + HTML into the WeChat Draft Box (`draft/add`) using an idempotency lock. Mass-publish endpoints are strictly forbidden; until `AppID`/`AppSecret` are provisioned, Task B runs in `--dry-run` mode.
3. **Weekly Image Pruning (Friday `22:30` CST, after `22:00` Notebook sync)**: Read `data/notebook-picks.json` as the retention allowlist, keep only images belonging to curated weekly picks, delete all other non-curated article images, and strip their `imageUrl` references so older Web editions degrade cleanly to pure newspaper typography with zero 404 broken images.

## Consequences

- Zero cloud server / fixed-IP proxy cost, zero manual morning CLI typing, and full alignment with the Owner's `07:30` CST boot schedule and `12:15` CST fallback window.
- Git repository growth stays bounded to curated weekly picks only.
- Strict Human-in-the-Loop governance is preserved at both PR merge and WeChat final publish.
