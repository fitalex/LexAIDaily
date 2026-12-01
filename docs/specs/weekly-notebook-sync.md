# Engineering Spec: 周度深度选题素材库自动同步（Issue #49）

## Problem Statement

LexAIDaily 每日终审后都会产出经人工筛选的高质量法律 AI 情报。作者每周五晚需要集中回顾本周头条与感兴趣的话题，用于产出深度长文或视频，但手动逐条整理链接并导入 Gemini Notebook 既耗时又容易遗漏。

## Solution

建立「**按周分册 + 一手链接直连 + 每周五 22:00（北京时间）自动同步**」的零后端周度素材库工作流：由仓库纯函数模块确定性筛选「上周六至本周五」窗口内的每日人工头条（`headline: true`）与人工加餐清单（`data/notebook-picks.json`），通过 Gemini 原生定时任务与原生 Notebook 读写能力自动创建或复用 `LexAIDaily YYYY-Www 深度选题素材库`，按 URL 幂等去重批量存入原始 `source_url`，仅对抓取失败的链接回退补传 LexAIDaily 摘要评述文本。

## User Stories

1. 作为法律 AI 创作者，我希望每周五晚 22:00（北京时间）打开 Gemini Notebook 时，当周专属的 `LexAIDaily YYYY-Www 深度选题素材库` 已自动备齐本周头条与我加餐的有趣素材链接，直接开写深度长文或视频脚本。
2. 作为内容主编，我希望无需改动冻结的数据契约 Schema，就能通过轻量加餐清单 `data/notebook-picks.json` 随时把非头条但有趣的情报或外部链接纳入本周素材库。
3. 作为系统维护者，我希望同一周重复触发同步时严格按 URL 幂等去重、绝不重复插源，且当个别网站因付费墙或反爬导致链接抓取失败时自动回退补传 LexAIDaily 精选摘要评述。
4. 作为合规负责人，我希望全链路零逆向 Cookie 脚本、零新增 npm 依赖，严禁将 `.cache/raw/` 或聚合站域名（如 `aihot.news`）灌入素材库。

## Implementation Decisions

- **模块与文件**：
  - 新增 `data/notebook-picks.json`：按 ISO 周（`YYYY-Www`）维护人工加餐清单（`item_ids: string[]`、`extra_urls: { title, url }[]`），不触碰冻结的 `schemas/candidate-item.schema.json`。
  - 新增 `scripts/export/weekly-notebook-pack.mjs`：零依赖 ESM 模块，提供：
    - `computeWeeklyWindow(anchorDateStr)`：按北京时间（`Asia/Shanghai`）计算包含基准日的「上周六至本周五」7 天滚动窗口与 ISO 周编号（`YYYY-Www`）及标准 Notebook 标题 `LexAIDaily YYYY-Www 深度选题素材库`。
    - `selectWeeklyNotebookSources({ editions, picks, weekKey, startDate, endDate })`：从公开已终审期次中筛选 `headline === true` 或命中 `picks.weeks[weekKey].item_ids` 的条目，合并 `extra_urls`，严格过滤非 `https://`、`localhost` 与 `aihot.news` 域名，并按标准化 URL 去重。
    - `diffAgainstExistingSources(plannedSources, existingSources)`：与目标 Notebook 现有来源比对，按标准化 URL 幂等去重，仅返回待新增来源。
    - `buildFallbackMarkdown(item)`：为抓取失败的条目生成符合 ADR-0002 红线的纯净摘要评述 Markdown（含一手 `source_url`、`fact_tier`、`key_points`、`evidence_quotes`、`legal_commentary`，零原文全文）。
  - 新增 `tests/export/weekly-notebook-pack.test.mjs`：覆盖滚动窗口计算、入选标准、URL 安全门禁、幂等去重与失败回退 Markdown 校验。
  - 更新 `GLOSSARY.md`：新增 **周度深度选题素材库（Weekly Notebook Archive）** 与 **人工加餐清单（Notebook Picks）**。
  - 新增 `docs/adr/0006-weekly-notebook-url-sync.md`。
- **调度与执行链路**：
  - Gemini 原生每周定时任务：每周五 22:00（`Asia/Shanghai`）触发，拉取线上公开只读端点 `https://lexaidaily.pages.dev/api/v1/approved-index.json`、对应窗口期次 `/api/v1/editions/YYYY-MM-DD.json` 及仓库 `data/notebook-picks.json`，完成筛选、建册/复用与按 URL 幂等批量写入。

## Testing Decisions

- **测试接缝**：`scripts/export/weekly-notebook-pack.mjs` 导出纯函数，直接在 Node `node:test` 下验证所有日期边界、筛选规则、URL 安全门禁、幂等 diff 与回退 Markdown；同时用 `2026-11-29`（`2026-W49` 窗口）真实公开数据执行一次端到端 Gemini Notebook 建册与上传实测。
- **回归套件**：纳入 `package.json` 既有 `tests/export/*.test.mjs` 自动发现路径，运行 `TZ=Asia/Shanghai npm test`、`npm run test:cross`、`npm run validate:contracts`。

## Out of Scope

- 不接入任何依赖浏览器 Cookie 逆向的第三方 NotebookLM MCP 服务。
- 不修改冻结基线文件（`README.md`、`ROADMAP.md`、`AGENTS.md`、`design/prototype/index.html`、`schemas/candidate-item.schema.json`）。
- 不自动生成播客音频或自动发布微信公众号长文（创作环节留在 Notebook 内由人工驱动）。

## Further Notes

- 关联 Issue：`#49`；关联决策：`docs/adr/0006-weekly-notebook-url-sync.md`。
