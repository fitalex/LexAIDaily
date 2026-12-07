# ADR-0008: Zero-Backend Cross-Channel Funnel Analytics (Cloudflare Web Analytics + UTM + Weekly Scorecard)

- **Status**: Accepted (2026-12-05, Gate 4 Kickoff)

## Context

Gate 4 requires measuring the full conversion funnel across Web (`lexaidaily.pages.dev`), WeChat Official Account / Video Account, Xiaohongshu, Douyin, and the two-stage WeChat private community. Building a custom Cloudflare Pages Functions + KV/D1 analytics backend adds operational overhead and still cannot automatically scrape closed-platform engagement or WeChat group join counts.

## Decision

Adopt a **zero-backend, zero-cookie analytics stack**: Cloudflare Web Analytics on the static site, standardized UTM parameters (`utm_source=wechat|video|xhs|douyin`) across all outbound channel links, and a version-controlled weekly funnel scorecard script in the repository that combines Web metrics with manual off-platform counts (reads, views, group joins, and progress toward the 100-member monetization milestone).

## Consequences

- Zero new backend infrastructure, zero cookie-consent complexity, and zero risk to Cloudflare Pages scoped `404.html` routing rules.
- Fast weekly feedback loop for solo operation; backend telemetry (e.g., `G3-O1` KV/D1) remains deferred until traffic scale justifies it.
