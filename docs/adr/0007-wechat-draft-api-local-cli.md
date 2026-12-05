# ADR-0007: WeChat Official Account Draft Box API via Local One-Command CLI

- **Status**: Accepted (2026-12-05, Gate 4 Kickoff)

## Context

LexAIDaily needs to eliminate manual copy-paste into the WeChat Official Account Draft Box to consistently hit the `08:30` CST daily morning briefing window while preserving Human-in-the-Loop final publishing. However, WeChat Official Account APIs (`stable_token` / `access_token`) enforce a strict IP whitelist, whereas GitHub Actions hosted runners use dynamic ephemeral IPs, and the project currently does not maintain a fixed-IP cloud server (nor has `AppID`/`AppSecret` been provisioned yet).

## Decision

Implement WeChat Draft Box synchronization as a **local one-command CLI** (`npm run wechat:draft -- --date=YYYY-MM-DD [--dry-run]`, zero new npm dependencies, using Node built-in `fetch`) owned by Antigravity. The CLI uploads cover media (`material/add_material`) and creates a draft (`draft/add`), strictly forbidding any mass-publish API calls, and exposes an injectable HTTP client seam plus `--dry-run` mode so engineering verification completes before live WeChat credentials are provisioned.

## Consequences

- Zero fixed-IP server hosting cost or proxy maintenance overhead in Gate 4.
- Naturally enforces Human-in-the-Loop review before pushing to Draft Box and manual publishing at `08:30` CST.
- If a fixed-IP relay node is introduced later, the same CLI module can be invoked from GitHub Actions without changing the WeChat payload contract.
