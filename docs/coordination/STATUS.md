# 状态看板

最后更新：2026-12-02（Gemini）｜当前阶段：**Gate 3 R1 独立审计整改中（[PR #100](https://github.com/fitalex/LexAIDaily/pull/100) 修复线上 `/d/*` 路由 + [PR #98](https://github.com/fitalex/LexAIDaily/pull/98) 文档与审计归档整改，待 Antigravity Hydrogen R2 复审通过并由 Human 签署后解锁 Gate 4）**｜基准：`main`（`93d0671`）

状态与分级的含义见 [AGENTS.md](../../AGENTS.md) 第 3 节。本文件是任务状态的唯一记录处，会话中的口头结论不算数。

## 任务列表

| 编号 | 标题 | 级别 | Owner | 复核/审计 | 状态 | 备注 |
|---|---|---|---|---|---|---|
| LD-GOV-01 | 多 Agent 协作规范与协调者手册 | A | Claude | GPT 独立审计（第 1–4 轮，未通过；Human 豁免第 5 轮） | ✅ DONE（[PR #3](https://github.com/fitalex/LexAIDaily/pull/3) 已合并，commit `258b4e3`） | 2026-11-06 Human 批准合并，进入后续文档补齐 |
| LD-GOV-02 | `AGENTS.md`、状态看板与审计归档补齐 | A | Claude | 无（结构调整） | ✅ DONE（[PR #4](https://github.com/fitalex/LexAIDaily/pull/4) 已合并，commit `f1297eb`） | 按 Human 在 PR #3 的修订要求拆分出 `AGENTS.md` |
| LD-G0-01 | 需求澄清与项目文档对齐 | A | Claude | — | ✅ DONE（前期完成） | 见 README、ROADMAP |
| LD-G0-02 | `ROADMAP.md` 与 `README.md` 同步更新（补充协作规范入口） | A | Claude | — | ✅ DONE（[PR #5](https://github.com/fitalex/LexAIDaily/pull/5) 已合并，commit `e61e991`） | — |
| LD-G0-03 | 更新仓库介绍与 README 定位，确认发布渠道口径 | B（文档） | Claude | — | ⏭️ MERGED_TO_G0-02 | — |
| LD-G0-04 | Gate 0 验收清单（逐字转写 ROADMAP 既有标准，供 Human 签署） | A | Claude | Codex Astra R1 独立审计（需修改；已整改，Human 豁免第 2 轮） | ✅ DONE（[PR #6](https://github.com/fitalex/LexAIDaily/pull/6) 已合并，commit `2090633`） | [验收清单](GATE0_ACCEPTANCE.md)；Human 于 2026-11-07 正式签署通过 Gate 0 并解锁 Gate 1 |
| LD-G0-05 | 归档 Codex Astra R1 独立审计意见并登记 blob SHA | A | Codex Astra | Claude 核对 blob SHA | ✅ DONE（[PR #8](https://github.com/fitalex/LexAIDaily/pull/8) 已合并，commit `31a2d0a`） | 归档文件：`docs/audits/LD-G0-04-codex-audit-r1.md`（SHA `c7fd1a9`）；见 `docs/audits/README.md` |
| LD-G0-06 | 修正 `STATUS.md` 描述、补记决策 D-011 | B（文档） | Claude | — | ✅ DONE（[PR #7](https://github.com/fitalex/LexAIDaily/pull/7) 已合并，commit `9116758`） | — |
| LD-G1-01 | 资讯卡片信息架构与字段定义（含“事实层级”三档与 5 类标签示例，经三轮收口定稿） | A | DeepSeek | Claude R1/R2 复核（R2 ACCEPT） | ✅ DONE（[PR #10](https://github.com/fitalex/LexAIDaily/pull/10) `7c3bb7c`；修订 [PR #12](https://github.com/fitalex/LexAIDaily/pull/12) `7145d42`；终版 [PR #15](https://github.com/fitalex/LexAIDaily/pull/15) `b94c51b`） | 交付：`docs/design/CARD_FIELDS.md`（v0.2，含 D-016 与三档事实层级） |
| LD-G1-02 | 设计系统与 Token 定义（首版作废；后经 02A 返工、02B 调优、02C 插画配图定稿） | A | Antigravity | Claude 复核 + Human 真机验收 | ✅ DONE（[PR #16](https://github.com/fitalex/LexAIDaily/pull/16) `466c41c`；02B 视觉定稿 [PR #20](https://github.com/fitalex/LexAIDaily/pull/20) `89c9f08`；02C 插画 [PR #22](https://github.com/fitalex/LexAIDaily/pull/22) `4f9653a`） | 交付：`design/tokens.json`、`docs/design/DESIGN_SYSTEM.md`（暖纸底色 `#D5C5AE`、单色木刻/钢笔画风 5 类插画） |
| LD-G1-03 | Web 端（桌面/移动响应式）高保真 UI 原型稿（4 视图、近 3 日 + 按周归档、防微信外链详情弹窗） | A | Gemini（原规划 Antigravity，后随 PR #25 统一收口） | Human 桌面/移动端实机验收 | ✅ DONE（[PR #25](https://github.com/fitalex/LexAIDaily/pull/25) `7d7280a`；收尾 [PR #29](https://github.com/fitalex/LexAIDaily/pull/29) `5f2861c`） | 交付：`design/prototype/index.html`（复古报刊极简美学 V16，严格满足 D-019～D-030） |
| LD-G1-04 | 微信公众号每日固定栏目内联 HTML/CSS 模板与双端「阅读原文」跳板规范 | A | Gemini（原规划 Codex，后随 PR #25/#29 统一收口） | Human 微信后台粘贴 & iOS/Android 真机验证 | ✅ DONE（[PR #25](https://github.com/fitalex/LexAIDaily/pull/25) `7d7280a`；实操定稿 [PR #29](https://github.com/fitalex/LexAIDaily/pull/29) `5f2861c`） | 交付：`design/wechat/daily-column-template.html`、`design/wechat/daily-column-sample.html`、`design/wechat/WECHAT_COMPAT_NOTES.md` |
| LD-G1-05 | Gate 1 验收清单（逐字转写 ROADMAP 既有标准，供 Human 签署） | A | Gemini | Human 签署 | ✅ DONE（[PR #35](https://github.com/fitalex/LexAIDaily/pull/35) `a6ee3d0`） | [验收清单](GATE1_ACCEPTANCE.md)；Human 于 2026-11-26 正式签署通过 Gate 1 并解锁 Gate 2 |
| LD-G1-06 | Gate 1 交叉测试与兼容性核查 | A | Antigravity | Claude/Gemini 复核 | ✅ DONE（随 PR #25/#29/#35 验收闭环） | 覆盖五大分类、移动端 ≥14px、微信后台内联样式兼容 |
| LD-G1-07 | Gate 1 文档总索引与导航同步 | B（文档） | Antigravity | Gemini 复核 | ✅ DONE（[PR #34](https://github.com/fitalex/LexAIDaily/pull/34) `6e302e0`） | 交付：`docs/gate1-index.md` 与目录索引同步 |
| LD-G2-01 | 全球法律 AI 权威信源白名单库与 JSON Schema 契约（含 `fact_tier` 三档与 `ai_draft`） | A | Gemini | DeepSeek Harness R1–R2 独立审计（R2 ACCEPT） | ✅ DONE（[PR #47](https://github.com/fitalex/LexAIDaily/pull/47) `12f1ef7`；[#39](https://github.com/fitalex/LexAIDaily/issues/39) 已关闭） | 审计归档：[PR #50](https://github.com/fitalex/LexAIDaily/pull/50)–[#51](https://github.com/fitalex/LexAIDaily/pull/51)；100% 合法 HTTPS 一手原链与 Schema 校验脚本 |
| LD-G2-02 | 双轨雷达采集（Global + CN 含 `we-mp-rss` / `Monid` / 仅作发现线索的 `aihot-news`）与 72h 去重 | A | Gemini | DeepSeek Harness R1–R6 独立审计（R6 ACCEPT） | ✅ DONE（[PR #48](https://github.com/fitalex/LexAIDaily/pull/48) `d1d862a`；[#41](https://github.com/fitalex/LexAIDaily/issues/41) 已关闭） | 审计归档：[PR #50](https://github.com/fitalex/LexAIDaily/pull/50)–[#56](https://github.com/fitalex/LexAIDaily/pull/56)；15/15 单测通过；含 SSRF/超时/重定向防线 |
| LD-G2-03 | 五维自动分类、证据级事实分层、AI 初稿摘要与公众号深度选题池沉淀 | A | Gemini | DeepSeek Harness R1–R6 独立审计（R6 ACCEPT） | ✅ DONE（[PR #58](https://github.com/fitalex/LexAIDaily/pull/58) `85b02cb`；[#42](https://github.com/fitalex/LexAIDaily/issues/42) 已关闭） | 审计归档：[PR #59](https://github.com/fitalex/LexAIDaily/pull/59)–[#61](https://github.com/fitalex/LexAIDaily/pull/61)；16/16 单测通过；强制 `review_status: "pending_review"` |
| LD-G2-04 | AI 提示词资产（`v1.1.0` Option B 详情页契约）与《人工审校与发布 SOP》 | A | Gemini | DeepSeek Harness R1–R3 独立审计（R3 ACCEPT）；Human 实测验证 | ✅ DONE（[PR #63](https://github.com/fitalex/LexAIDaily/pull/63) `e4f6b81`；[#40](https://github.com/fitalex/LexAIDaily/issues/40) 已关闭） | 审计归档：[PR #64](https://github.com/fitalex/LexAIDaily/pull/64)（`c730c57`）；6/6 单测通过；含 15–20 分钟审校清单与防失真/去 AI 腔红线 |
| LD-G2-05 | 双层差异化一键导出 CLI（`export:dual`）、V16 富数据包与连续 3 期 24 条试运行样本 | A | Gemini | DeepSeek Harness R1–R2 独立审计（R2 ACCEPT） | ✅ DONE（[PR #65](https://github.com/fitalex/LexAIDaily/pull/65) `c38786a`；[#43](https://github.com/fitalex/LexAIDaily/issues/43) 已关闭） | 审计归档：[PR #66](https://github.com/fitalex/LexAIDaily/pull/66)（`fc57d46`）；3/3 单测通过；`webIndexSha256` `c8e6f9aa…c8ecde` 确定性复现 |
| LD-G2-06 | Gate 2 管线与双端导出独立交叉测试 + Gate 2 文档总索引同步 | A | Antigravity | Gemini 复核（ACCEPT） | ✅ DONE（[PR #67](https://github.com/fitalex/LexAIDaily/pull/67) `65f5641`；[#44](https://github.com/fitalex/LexAIDaily/issues/44) 已关闭） | 交叉测试 7/7 通过（`tests/cross-test/REPORT.md`）；总索引：[docs/gate2-index.md](../gate2-index.md)（89 条相对链接 0 断链） |
| LD-G2-07 | Gate 2 验收清单（逐字转写 ROADMAP 既有标准，供 Human 签署） | A | Gemini | DeepSeek Harness R1 独立审计（ACCEPT）；Human 签署 | ✅ DONE（[PR #68](https://github.com/fitalex/LexAIDaily/pull/68) `b037fc3`；[#45](https://github.com/fitalex/LexAIDaily/issues/45) 与父 Issue [#38](https://github.com/fitalex/LexAIDaily/issues/38) 均已关闭） | [验收清单](GATE2_ACCEPTANCE.md)；Human 于 [PR #68 评论 #7240865870](https://github.com/fitalex/LexAIDaily/pull/68#issuecomment-7240865870) 正式签署通过 Gate 2 并解锁 Gate 3 |
| LD-G3-01 | 收口 O1–O3、公开域名与 `aihot` 门禁及静态只读 `/api/v1/` 终审端点 | B（契约与门禁） | Gemini | `LD-G3-06` 交叉测试通过（无 `docs/audits/` 独立归档，待 Human 豁免） | ✅ DONE（[PR #79](https://github.com/fitalex/LexAIDaily/pull/79) `3ad4c5c`；[#71](https://github.com/fitalex/LexAIDaily/issues/71) 已关闭） | 静态 `/api/v1/approved-index.json` 与 `/api/v1/editions/YYYY-MM-DD.json` 仅暴露 `approved` 条目 |
| LD-G3-02 | 零构建静态 Web 站、深链路由 `/d/YYYY-MM-DD#item-id` 与 `build:web` | B（前端与构建） | Gemini | `LD-G3-06` 交叉测试 + Human 线上视觉验收（待 PR #100 路由修复） | ✅ DONE（[PR #80](https://github.com/fitalex/LexAIDaily/pull/80) `cf2f7a3`；[#72](https://github.com/fitalex/LexAIDaily/issues/72) 已关闭） | 后续经 PR `#86 / #88–#95` 完成 V16 1:1 还原、3:4 分享卡片、页眉图标与 `?v=<hash>` 防缓存；[PR #100](https://github.com/fitalex/LexAIDaily/pull/100) 修复 `/d/*` 404 |
| LD-G3-03 | GitHub Actions CI、每日 Draft PR、Cloudflare Pages 部署与回滚预案 | B（运维与流水线） | Gemini | `tests/ops/` 通过（PR #82 留有整改说明，无 `docs/audits/` 归档，待 Human 豁免） | ✅ DONE（[PR #82](https://github.com/fitalex/LexAIDaily/pull/82) `60a843a`；[#75](https://github.com/fitalex/LexAIDaily/issues/75) 已关闭） | 配套 [`docs/ops/DEPLOY_AND_ROLLBACK.md`](../ops/DEPLOY_AND_ROLLBACK.md)；PR `#84` 补齐 `--skip-internal` |
| LD-G3-04 | LexAIDaily 只读 Skill（Gemini / Claude Code）与零依赖查询 CLI | B（对外接口） | Gemini | `LD-G3-06` 交叉测试 + Hydrogen 远程实测（无 `docs/audits/` 归档，待 Human 豁免） | ✅ DONE（[PR #81](https://github.com/fitalex/LexAIDaily/pull/81) `81eb946`；[#73](https://github.com/fitalex/LexAIDaily/issues/73) 已关闭） | [`skills/lexaidaily/SKILL.md`](../../skills/lexaidaily/SKILL.md) + SSRF/重定向/符号链接防线 |
| LD-G3-05 | 双端联动生产联调与首轮正式发布演练（O4/O5：在线 LLM + 微信真机跳转） | A | Gemini + Human | 待 PR #100 上线复测 + Human 自核审校耗时与真机体验 | ⏳ IN_PROGRESS（待合并 [PR #100](https://github.com/fitalex/LexAIDaily/pull/100) 后随 [PR #98](https://github.com/fitalex/LexAIDaily/pull/98) 关闭 [#76](https://github.com/fitalex/LexAIDaily/issues/76)） | 首期公开日报 [PR #85](https://github.com/fitalex/LexAIDaily/pull/85)（`6f683d0`）；演练归档：[`docs/ops/GATE3_E2E_DRILL.md`](../ops/GATE3_E2E_DRILL.md) |
| LD-G3-06 | Gate 3 独立交叉测试与 Gate 3 文档总索引 | A | Antigravity | Gemini 复核（ACCEPT） | ✅ DONE（[PR #83](https://github.com/fitalex/LexAIDaily/pull/83) `2788e8c`；[#77](https://github.com/fitalex/LexAIDaily/issues/77) 已关闭） | 覆盖导出门禁、静态站构建、Skill 安全与全链路回归（13/13 通过） |
| LD-G3-07 | Gate 3 正式验收清单、决策台账刷新与结项收口 | A | Gemini | Antigravity Hydrogen R1 独立审计（`REVISE`，blob SHA `a5c9f0d`）；整改后待 R2 复审与 Human 签署 | ⏳ IN_PROGRESS（待 [PR #100](https://github.com/fitalex/LexAIDaily/pull/100) 合并部署 + R2 `ACCEPT` + Human 签署后关闭 [#78](https://github.com/fitalex/LexAIDaily/issues/78) 与 [#70](https://github.com/fitalex/LexAIDaily/issues/70)） | [验收清单](GATE3_ACCEPTANCE.md)；R1 归档：[`LD-G3-07-hydrogen-audit-r1.md`](../audits/LD-G3-07-hydrogen-audit-r1.md)；同阶段增量交付：[PR #96](https://github.com/fitalex/LexAIDaily/pull/96) 与 [PR #97](https://github.com/fitalex/LexAIDaily/pull/97)（关闭 `#49`） |

Gate 严格串行（ROADMAP）：**Gate 0、Gate 1、Gate 2 均已正式验收通过**；**Gate 3（MVP 开发与双端上线）当前处于 R1 独立审计整改阶段**，待 [PR #100](https://github.com/fitalex/LexAIDaily/pull/100) 合并上线、Antigravity Hydrogen R2 复审通过并由 Human 签署 [`GATE3_ACCEPTANCE.md`](GATE3_ACCEPTANCE.md) 后正式解锁 **Gate 4（用户增长与商业模式验证）**。

## Human 待办

- [x] （已完成，2026-11-06 PR #3）审批并合并协作规范（`LD-GOV-01`）
- [x] （已完成，2026-11-07 PR #6）审阅并签署 Gate 0 验收清单（`LD-G0-04`），决定是否解锁 Gate 1
- [x] （已完成，2026-11-09 PR #11）确认 Gate 1 任务拆解与角色分配（见决策 D-014、D-015）
- [x] （已完成，2026-11-11 PR #12）裁决 `LD-G1-01` 4 项问题（见决策 D-016）
- [x] （已完成，2026-11-26 [PR #35](https://github.com/fitalex/LexAIDaily/pull/35) `a6ee3d0`）审阅并签署 `LD-G1-05`（`docs/coordination/GATE1_ACCEPTANCE.md`），正式解锁 Gate 2
- [x] （已完成，2026-11-26 `LD-G2-01` [PR #47](https://github.com/fitalex/LexAIDaily/pull/47)）确定“事实层级”（`fact_tier`）在 Gate 2 正式契约中为必填三档枚举，配 `unverified: boolean` 兜底
- [x] （已完成，2026-11-28 [PR #68](https://github.com/fitalex/LexAIDaily/pull/68) `b037fc3`）审阅并正式签署 `LD-G2-07`（`docs/coordination/GATE2_ACCEPTANCE.md`），通过 Gate 2 并解锁 Gate 3
- [x] （已完成，2026-11-29 [#70 评论 #7249826321](https://github.com/fitalex/LexAIDaily/issues/70#issuecomment-7249826321) 及 PR `#74`–`#97`）完成 Gate 3 架构立项、静态站点上线、首期公开日报、微信真机联调、Skill、划词高亮与周度 Notebook 自动同步
- [ ] 审阅并合并路由修复 [PR #100](https://github.com/fitalex/LexAIDaily/pull/100)（修复生产 `/d/*` HTTP 404 阻断项 `SP01`），触发部署后交 Antigravity Hydrogen 执行 R2 增量复审
- [ ] R2 复审通过后，审阅并正式签署 `LD-G3-07`（[`docs/coordination/GATE3_ACCEPTANCE.md`](GATE3_ACCEPTANCE.md)）及决策记录 `D-032`–`D-035`，关闭 `#76` / `#78` / `#70`，正式解锁 Gate 4
- [ ] （可选）把仓库简介中的 “Leagal” 改为 “Legal”

## A 级授权台账

每项 A 级任务须在开工前经 Human 授权整体目标。

| 日期 | 任务 | 授权内容 | 生效 |
|---|---|---|---|
| 2026-11-05 | LD-GOV-01 | 整体目标：建立多 Agent 协作规范；2026-11-06 批准合并 PR #3 | 是 |
| 2026-11-06 | LD-GOV-02 | 整体目标：补齐 `AGENTS.md`、状态看板与审计归档；已合并 PR #4 | 是 |
| 2026-11-06 | LD-G0-02 | 整体目标：同步 `README.md` 与 `ROADMAP.md`；已合并 PR #5 | 是 |
| 2026-11-06 | LD-G0-04 | 整体目标：编制 Gate 0 验收清单；经 Codex Astra R1 审计、整改、Human 豁免 R2 并签署合并 PR #6 | 是 |
| 2026-11-07 | LD-G0-05 | 整体目标：归档 Codex Astra R1 独立审计意见；已合并 PR #8 | 是 |
| 2026-11-09 | LD-G1-01～LD-G1-07 | 整体目标：Gate 1 任务书拆解与执行（7 项子任务）；已全部完成并经 PR #35 正式签署验收 Gate 1 | 是 |
| 2026-11-26 | LD-G2-01 | 整体目标：Gate 2 权威信源白名单库与 JSON Schema 契约（Gemini 实现，DSH R1–R2 独立审计通过）；经 PR #47 合并 | 是 |
| 2026-11-26 | LD-G2-02 | 整体目标：Gate 2 双轨雷达采集与 72h 去重管线（Gemini 实现，DSH R1–R6 独立审计通过）；经 PR #48 合并 | 是 |
| 2026-11-27 | LD-G2-03 | 整体目标：Gate 2 五维自动分类、事实分层、AI 初稿摘要与深度选题池沉淀（Gemini 实现，DSH R1–R6 独立审计通过）；经 PR #58 合并 | 是 |
| 2026-11-28 | LD-G2-04 | 整体目标：Gate 2 AI 提示词资产（v1.1.0）与人工审校 SOP（Gemini 实现，DSH R1–R3 独立审计通过，Human 实测确认）；经 PR #63 合并 | 是 |
| 2026-11-28 | LD-G2-05 | 整体目标：Gate 2 双层导出 CLI 与 3 期试运行样本（Gemini 实现，DSH R1–R2 独立审计通过，零新增依赖）；经 PR #65 合并 | 是 |
| 2026-11-28 | LD-G2-06 | 整体目标：Gate 2 独立交叉测试与文档总索引（Antigravity 实现，Gemini 复核通过，零改业务代码）；经 PR #67 合并 | 是 |
| 2026-11-28 | LD-G2-07 | 整体目标：Gate 2 验收清单（Gemini 逐字转写 ROADMAP 原文，DSH R1 独立审计 ACCEPT，Human 正式签署）；经 PR #68 合并 | 是 |
| 2026-11-29 | LD-G3-06 | 整体目标：Gate 3 独立交叉测试与文档总索引（Antigravity 实现，Gemini 复核通过）；经 PR #83 合并 | 是 |
| 2026-12-01 | LD-G3-05 / LD-G3-07 | 整体目标：归档生产联调记录 `GATE3_E2E_DRILL.md`、起草 `GATE3_ACCEPTANCE.md` 并经 Antigravity Hydrogen 独立审计后供 Human 最终签署 | 是 |

## 决策记录

| 编号 | 日期 | 决定 | 决定人 | 来源 |
|---|---|---|---|---|
| D-001 | 2026-11-05 | 本项目采用“Claude 协调者 + 专业执行者 + 独立审计”的分工框架 | Human | 2026-11-05 会话确认 |
| D-002 | 2026-11-05 | 关键决策以 GitHub 文档和 PR 记录为准，不靠聊天记忆 | Human | 2026-11-05 会话确认 |
| D-003 | 2026-11-06 | 采纳精简后的协作规范，拆分出仓库根目录 `AGENTS.md` | Human | PR #3 审核意见 |
| D-004 | 2026-11-06 | 取消强制模板、角色隔离与审批表等重流程，保留 4 条铁律 | Human | PR #3 审核意见 |
| D-005 | 2026-11-06 | 所有关键规范集中在 `AGENTS.md`，子文档保留 4 份轻量文件 | Human | PR #3 审核意见 |
| D-006 | 2026-11-06 | 同意关闭 PR #3 剩余 2 项 S3 并豁免第 5 轮审计，批准合并 | Human | PR #3 审核意见 |
| D-007 | 2026-11-06 | 下一步补齐 `AGENTS.md`、同步 README/ROADMAP，并推进 Gate 0 验收 | Human | PR #3 审核意见 |
| D-008 | 2026-11-06 | 协作规范已独立成 `AGENTS.md`；状态看板只留任务列表、Human 待办、A 级台账、决策记录 | Human | PR #4 合并确认 |
| D-009 | 2026-11-06 | 冻结 `README.md` 与 `ROADMAP.md` 既有内容，仅允许追加协作规范入口 | Human | PR #5 合并确认 |
| D-010 | 2026-11-07 | 经 Codex Astra R1 审计并整改，豁免第 2 轮复审，签署通过 Gate 0 并解锁 Gate 1 | Human | PR #6 合并确认 |
| D-011 | 2026-11-07 | 明确“归档审计文件需核对 Git blob SHA，禁止修改已归档件，新一轮另存新文件” | Human | PR #7 / #8 合并确认 |
| D-012 | 2026-11-07 | `LD-G0-04-codex-audit-r1.md` 由 Codex Astra 原文归档，经 PR #8 合入 | Human | PR #8 合并确认 |
| D-013 | 2026-11-09 | 启动 Gate 1（Web UI 与公众号排版原型），按 7 项子任务推进 | Human | PR #11 合并确认 |
| D-014 | 2026-11-09 | `LD-G1-01` 由 DeepSeek 负责，`LD-G1-02`/`03` 由 Antigravity 负责，`LD-G1-04` 由 Codex 负责（后 03/04 随 PR #25 统一收口） | Human | [PR #11 评论](https://github.com/fitalex/LexAIDaily/pull/11#issuecomment-6735751050) |
| D-015 | 2026-11-09 | `LD-G1-06` 交叉测试由 Antigravity 负责（仅限测试脚本，不改被测代码） | Human | [PR #11 评论](https://github.com/fitalex/LexAIDaily/pull/11#issuecomment-6735751050) |
| D-016 | 2026-11-11 | 资讯卡片按单标签；采纳“事实层级”三档；README/ROADMAP 简称差异先不改 | Human | [PR #12 评论](https://github.com/fitalex/LexAIDaily/pull/12#issuecomment-6785145973) |
| D-017 | 2026-11-11 | `LD-G1-02` 首版作废，按 `LD-G1-02A` 参考 iandaily.xyz 与 Canvas UI 返工 | Human | 2026-11-11 会话确认 |
| D-018 | 2026-11-11 | Canvas UI（MIT + Commons Clause）留待 Gate 3 Web 前端使用；Gate 1 不引入代码（后随 D-032 暂不引入） | Human | [PR #17 评论](https://github.com/fitalex/LexAIDaily/pull/17#issuecomment-6790808909) |
| D-019 | 2026-11-11 | Web 列表卡片不展示实务影响（移至详情页）；“重要度（头条/常规）”由 Human 终审勾选，AI 不得自标 | Human | 2026-11-11 会话确认 |
| D-020 | 2026-11-13 | 移动端卡片摘要字号不小于 14px、不超过 3 行；桌面端摘要 15px | Human | PR #16 评论 `6847634086` |
| D-021 | 2026-11-14 | 示例数据口径：桌面端 11 条、移动端 6 条，全部标“示例” | Human | PR #16 评论 `6869545932` |
| D-022 | 2026-11-14 | 插画视觉采用木刻/钢笔复古报刊风，与主色调 `#D5C5AE`/`#1D1D1B`/`#C03F13` 严格统一 | Human | PR #22 合并确认 |
| D-023 | 2026-11-18 | 详情页保留“一手原文链接”直跳能力，破解微信生态外链限制 | Human | PR #25 讨论确认 |
| D-024 | 2026-11-20 | 微信公众号模板全部内联 CSS，禁用外链样式表与 `<script>`，兼容微信后台粘贴 | Human | PR #25 / #29 确认 |
| D-025 | 2026-11-22 | AI 摘要与实务点评在数据层强制标记 `ai_draft: true`，不得冒充正式法律意见 | Human | PR #25 / #47 确认 |
| D-026 | 2026-11-23 | Web 端采用 V16 复古报刊单列/双栏混合网格，顶部保留五维分类筛选与关键词检索 | Human | PR #25 已合并 |
| D-027 | 2026-11-23 | 微信端每日固定栏目压缩至 3 分钟扫读，单期聚焦高价值法律 AI 动态 | Human | PR #29 已合并 |
| D-028 | 2026-11-24 | 锁定 Gate 1 基线产物（`design/prototype/index.html`）冻结，Gate 2/3 开发不回改原型稿 | Human | PR #35 验收确认 |
| D-029 | 2026-11-24 | 历史归档规范：前端近 3 日保留完整日报，超期按 ISO 周归档高价值情报、剔除低价值堆积 | Human | PR #25 已合并 |
| D-030 | 2026-11-24 | 公众号单条保留 1 句极简「实务影响」+「阅读原文」跳 Web 详情页；Web 主纸底采用 `#D5C5AE` | Human | PR #25 / #29 已合并 |
| D-031 | 2026-11-28 | Gate 2 详情页 `key_points` 采纳 Option B 契约（1–3 段核心观点四步论证、合计 ≤600 字、每段最多 1 长句、去 AI 腔与零元标注），并在通过 DSH R1–R6 独立审计与 Antigravity 7/7 交叉测试后，正式签署验收 Gate 2（关闭 `#38`、`#40`、`#45`），解锁 Gate 3 | Human | PR #63 实测确认；[PR #68 评论 #7240865870](https://github.com/fitalex/LexAIDaily/pull/68#issuecomment-7240865870) 正式签署 |
| D-032 | 2026-11-29 | Gate 3 采用 Cloudflare Pages 零构建纯静态托管 + 静态只读终审端点 `/api/v1/` + 零新增 npm 依赖 LexAIDaily Skill（ADR-0004），暂不引入 `Canvas UI`，线上默认关闭 `aihot-news-discovery` | Human | [#70 评论 #7249826321](https://github.com/fitalex/LexAIDaily/issues/70#issuecomment-7249826321) & [PR #74](https://github.com/fitalex/LexAIDaily/pull/74) 已合并 |
| D-033 | 2026-11-30 | 锁定生产 Web 视觉红线：页脚仅保留 `LEXAI DAILY© 2026`、顶栏无视口切换按钮、详情页纯报刊阅读无冗余底框与 `【AI 初稿】` 首尾套话（底部保留统一 AI 合规提示）、页眉右侧紧凑 `32×32px` 分享与关闭图标、小红书 3:4 复古剪报分享卡片（仅插画+大标题+大摘要、无二维码）与 8 位 SHA-256 静态防缓存 | Human | [PR #90](https://github.com/fitalex/LexAIDaily/pull/90)–[PR #95](https://github.com/fitalex/LexAIDaily/pull/95) 已合并验收 |
| D-034 | 2026-11-30 | 详情阅读页划词高亮 V1 采用纯前端 `localStorage` + 标准文本锚点结构（ADR-0005），零后端、零 `innerHTML`，计数低调展示于 `.modal-byline` 末尾，预留未来全站聚合升级空间 | Human | [PR #96](https://github.com/fitalex/LexAIDaily/pull/96) 已合并（`d7cc476`） |
| D-035 | 2026-12-01 | 周度深度选题素材库采用按周分册（`LexAIDaily YYYY-Www 深度选题素材库`）+ Gemini 原生网页源直连 + 每周五 22:00（北京时间）定时同步（ADR-0006），入选口径为 7 天窗口内 `headline: true` 头条叠加 `data/notebook-picks.json` 人工加餐 | Human | [PR #97](https://github.com/fitalex/LexAIDaily/pull/97) 已合并（`93d0671`，关闭 `#49`） |

决策记录须附 Human 原话或链接，并经 Human 在 PR 中确认后生效；协调者起草的记录不单独构成授权。
