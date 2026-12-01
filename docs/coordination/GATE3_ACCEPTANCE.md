# Gate 3 验收清单（LD-G3-07）

> **状态：待 Human Maintainer 审阅并正式签署（签署通过后解锁 Gate 4）。** 本清单严格逐字转写 [ROADMAP.md](../../ROADMAP.md) Gate 3 既有 4 项交付成果与 4 项验收标准，不新增、不降低、不改写。
>
> 基准：`main` @ `93d067172ab4a076fd0c520be4e5b8b2ed792e50`（含 PR #74 / #79–#86 / #88–#97 合并结果）｜关联任务：Issue [#78](https://github.com/fitalex/LexAIDaily/issues/78)（Parent [#70](https://github.com/fitalex/LexAIDaily/issues/70)）｜编制：Gemini｜日期：2026-12-01

## 一、交付成果（ROADMAP 原文）

| # | ROADMAP 原文 | 证据 | Gemini 核对 |
|---|---|---|---|
| T1 | 正式上线的 LexAIDaily 独立 Web 资讯站（含桌面与移动端适配、分类筛选、历史归档检索、一手信源跳转）。 | 生产地址：`https://lexaidaily.pages.dev/`；零构建纯静态站源码：[`web/index.html`](../../web/index.html)、[`web/404.html`](../../web/404.html)、[`web/styles.css`](../../web/styles.css)、[`web/app.mjs`](../../web/app.mjs)、[`web/router.mjs`](../../web/router.mjs)、[`web/search.mjs`](../../web/search.mjs)、[`web/render.mjs`](../../web/render.mjs)、[`web/highlights.mjs`](../../web/highlights.mjs)、[`web/_redirects`](../../web/_redirects)；确定性静态构建与防缓存哈希脚本：[`scripts/web/build-web.mjs`](../../scripts/web/build-web.mjs)（[PR #80](https://github.com/fitalex/LexAIDaily/pull/80) `cf2f7a3`、[PR #86](https://github.com/fitalex/LexAIDaily/pull/86) `9b3d22e`、[PR #88](https://github.com/fitalex/LexAIDaily/pull/88) `f348913`、[PR #89](https://github.com/fitalex/LexAIDaily/pull/89) `6dfb4b8`、[PR #90](https://github.com/fitalex/LexAIDaily/pull/90) `4cb35fd`、[PR #91](https://github.com/fitalex/LexAIDaily/pull/91) `71087bf`、[PR #92](https://github.com/fitalex/LexAIDaily/pull/92) `0a056a9`、[PR #93](https://github.com/fitalex/LexAIDaily/pull/93) `8ad76fe`、[PR #94](https://github.com/fitalex/LexAIDaily/pull/94) `f2d934e`、[PR #95](https://github.com/fitalex/LexAIDaily/pull/95) `70e3d4d`、[PR #96](https://github.com/fitalex/LexAIDaily/pull/96) `d7cc476`）。 | 已上线且经真机验收（含 V16 报刊视觉、五维筛选、跨期检索、一手原链、3:4 分享卡片与本机划词高亮） |
| T2 | 微信公众号每日固定栏目常态化发布流水线及“阅读原文”双端联动机制。 | GitHub Actions 每日采集提 Draft PR 工作流：[`daily-collect.yml`](../../.github/workflows/daily-collect.yml)；PR/Push 回归 CI：[`ci.yml`](../../.github/workflows/ci.yml)；合并 `main` 自动导出并部署 Cloudflare Pages：[`deploy-web.yml`](../../.github/workflows/deploy-web.yml)；公开导出门禁（`--public --skip-internal`）与动态「AI 初稿」角标：[`src/export/dual-export.mjs`](../../src/export/dual-export.mjs)；首期公开日报：[`data/bundles/2026-11-29.json`](../../data/bundles/2026-11-29.json)；生产联调与微信真机跳转证据：[`docs/ops/GATE3_E2E_DRILL.md`](../ops/GATE3_E2E_DRILL.md)（[PR #79](https://github.com/fitalex/LexAIDaily/pull/79) `3ad4c5c`、[PR #82](https://github.com/fitalex/LexAIDaily/pull/82) `60a843a`、[PR #84](https://github.com/fitalex/LexAIDaily/pull/84) `9866e2b`、[PR #85](https://github.com/fitalex/LexAIDaily/pull/85) `6f683d0`）。 | 已入库并跑通首期真实公开日报与微信真机「阅读原文」跳 Web 详情页 |
| T3 | MVP 部署运维说明与日常发布应急回滚预案。 | 生产部署运维与双层分钟级回滚预案：[`docs/ops/DEPLOY_AND_ROLLBACK.md`](../ops/DEPLOY_AND_ROLLBACK.md)（含真实 Secrets 清单、Cloudflare Pages 控制台一键回滚与 `git revert` 双保险预案、`internal` 样稿隔离说明与自定义域名零代码切换指引）；首轮生产联调记录：[`docs/ops/GATE3_E2E_DRILL.md`](../ops/GATE3_E2E_DRILL.md)（[PR #82](https://github.com/fitalex/LexAIDaily/pull/82) `60a843a`）。 | 已入库并通过 `tests/ops/` 自动化校验 |
| T4 | LexAIDaily Skill（含使用说明、调用示例与能力边界声明）。 | 通用只读技能包与能力边界声明：[`skills/lexaidaily/SKILL.md`](../../skills/lexaidaily/SKILL.md)；零依赖查询 CLI（含 SSRF/重定向/符号链接逃逸防线与 `approved` 严格过滤）：[`skills/lexaidaily/scripts/query.mjs`](../../skills/lexaidaily/scripts/query.mjs)；静态只读终审端点：`/api/v1/approved-index.json` 与 `/api/v1/editions/YYYY-MM-DD.json`（[PR #79](https://github.com/fitalex/LexAIDaily/pull/79) `3ad4c5c`、[PR #81](https://github.com/fitalex/LexAIDaily/pull/81) `81eb946`）。 | 已入库并通过 `tests/skill/` 全部安全/契约测试与 `LD-G3-06` 交叉测试 Suite 3 |

## 二、验收标准（ROADMAP 原文）

| # | ROADMAP 原文 | 证据 | Gemini 核对 | 需 Human 判断 |
|---|---|---|---|---|
| A1 | Web 站点公开稳定访问，五大分类筛选、关键词/标签历史检索及原始信源外链跳转功能全部正常可用。 | 1. 生产站点 `https://lexaidaily.pages.dev/` 公开稳定访问，`/api/v1/approved-index.json` 正常返回，缺失路径 `/api/v1/editions/2099-01-01.json` 返回真实 HTTP `404`（[PR #89](https://github.com/fitalex/LexAIDaily/pull/89) `6dfb4b8`）。<br>2. 自动化验证：[`tests/web/web-site.test.mjs`](../../tests/web/web-site.test.mjs) 与 Antigravity 独立交叉测试 [`tests/cross-test/gate3-cross-test.test.mjs`](../../tests/cross-test/gate3-cross-test.test.mjs) Suite 2（[PR #83](https://github.com/fitalex/LexAIDaily/pull/83) `2788e8c`）完整覆盖五维分类过滤、近 3 日 + 按周归档、跨期关键词检索、`/d/YYYY-MM-DD#item-id` 深链路由、防 XSS 渲染与 `sourceUrl` 合法 HTTPS 校验。<br>3. 真机验收：Human 已于生产环境确认 V16 视觉、极简页脚、分享图标零溢出（[PR #95](https://github.com/fitalex/LexAIDaily/pull/95) `70e3d4d`）及划词高亮上线（[PR #96](https://github.com/fitalex/LexAIDaily/pull/96) `d7cc476`）。 | 自动化与生产核验均通过；最终线上综合体验由 Human 确认 | **是** |
| A2 | 公众号固定栏目图文通过“阅读原文”可准确跳转至对应日期或条目的 Web 详情页，实现外链一键查验。 | 1. 公开导出门禁（`--public`）拒绝 `.example` / `localhost` 占位域名，强制写入生产地址 `https://lexaidaily.pages.dev/d/YYYY-MM-DD`（[PR #79](https://github.com/fitalex/LexAIDaily/pull/79) `3ad4c5c`）。<br>2. `web/_redirects` 将 `/d/*` 精确回退至 `/index.html`（HTTP 200），`web/router.mjs` 解析 `/d/YYYY-MM-DD#item-id` 自动打开对应详情弹窗并展示一手 `sourceUrl` 直跳。<br>3. Human 已在微信客户端真机完成「阅读原文」跳 Web 详情页及一手信源核验，详见 [`docs/ops/GATE3_E2E_DRILL.md`](../ops/GATE3_E2E_DRILL.md)。 | 技术链路与真机联调均已通过，待 Human 最终签署确认 | **是** |
| A3 | 完整链路（雷达采集 → 人工终审 → 网站更新 → 公众号日更发布）无故障连续稳定运行并完成首轮正式发布验收。 | 1. 生产首期完整闭环：[`daily-collect.yml`](../../.github/workflows/daily-collect.yml) 执行双轨采集与 LLM 精筛 → Human 终审定稿 [`data/bundles/2026-11-29.json`](../../data/bundles/2026-11-29.json) 合并 [PR #85](https://github.com/fitalex/LexAIDaily/pull/85)（`6f683d0`）→ [`deploy-web.yml`](../../.github/workflows/deploy-web.yml) 自动构建并发布至 Cloudflare Pages → 微信真机验收闭环（详见 [`docs/ops/GATE3_E2E_DRILL.md`](../ops/GATE3_E2E_DRILL.md)）。<br>2. 零新增 npm 依赖（8 个直接依赖 / 71 个安装包），`ci.yml` 全量执行单测、交叉测试与契约校验。<br>3. 同步交付每周五 22:00（北京时间）Gemini Notebook 深度选题自动同步并完成 `2026-W49` 首期实测（[PR #97](https://github.com/fitalex/LexAIDaily/pull/97) `93d0671`，Closes `#49`）。 | 首轮正式发布闭环已完成；是否满足“无故障连续稳定运行”准出判断由 Human 裁决 | **是** |
| A4 | LexAIDaily Skill 可被至少一种主流 AI Agent 环境成功加载并调用；返回的每条资讯均附一手或核心原始链接，仅暴露已通过人工终审的内容。 | 1. 技能包与脚本：[`skills/lexaidaily/SKILL.md`](../../skills/lexaidaily/SKILL.md) + [`skills/lexaidaily/scripts/query.mjs`](../../skills/lexaidaily/scripts/query.mjs)（[PR #81](https://github.com/fitalex/LexAIDaily/pull/81) `81eb946`），首发适配 Gemini / Claude Code，强制校验只读、SSRF/重定向/符号链接拦截、零 7 类禁用全文字段、仅返回 `review_status === "approved"` 条目并保留一手原链与「AI 初稿」/`unverified` 标识。<br>2. 自动化与独立交叉测试：`tests/skill/` 全绿且 `LD-G3-06`（[PR #83](https://github.com/fitalex/LexAIDaily/pull/83) `2788e8c`）Suite 3 独立验证离线与远程模式查询。 | 自动化、安全对抗与交叉测试全通过，待 Human 确认签署 | **是** |

## 三、Gate 3 全部子任务与增量交付核对

| 任务 / 需求 | 标题 | GitHub 状态 | 实现 PR / Commit | 独立审计 / 交叉测试证据 |
|---|---|---|---|---|
| Spec `#70`（前置） | Gate 3 架构决策 ADR-0004 与术语表更新 | 已合入底座 | [PR #74](https://github.com/fitalex/LexAIDaily/pull/74)（`01b5af7`） | Human 于 [#70 评论 #7249826321](https://github.com/fitalex/LexAIDaily/issues/70#issuecomment-7249826321) 正式授权 |
| LD-G3-01（[#71](https://github.com/fitalex/LexAIDaily/issues/71)） | 收口 O1–O3、公开域名与 `aihot` 门禁及静态只读 `/api/v1/` | ✅ CLOSED | [PR #79](https://github.com/fitalex/LexAIDaily/pull/79)（`3ad4c5c`） | DSH R1 审后整改全闭环 + `LD-G3-06` Suite 1 通过 |
| LD-G3-02（[#72](https://github.com/fitalex/LexAIDaily/issues/72)） | 零构建静态 Web 站、深链路由与 `build:web` | ✅ CLOSED | [PR #80](https://github.com/fitalex/LexAIDaily/pull/80)（`cf2f7a3`） | `LD-G3-06` Suite 2 通过 + PR `#86`/`#88`–`#95` 线上精修验收 |
| LD-G3-03（[#75](https://github.com/fitalex/LexAIDaily/issues/75)） | GitHub Actions CI、每日 Draft PR、Cloudflare Pages 部署与回滚预案 | ✅ CLOSED | [PR #82](https://github.com/fitalex/LexAIDaily/pull/82)（`60a843a`） | DSH R1 审后整改全闭环 + `tests/ops/` 通过 |
| LD-G3-04（[#73](https://github.com/fitalex/LexAIDaily/issues/73)） | LexAIDaily 只读 Skill 与零依赖查询 CLI | ✅ CLOSED | [PR #81](https://github.com/fitalex/LexAIDaily/pull/81)（`81eb946`） | DSH R1 审后整改全闭环 + `LD-G3-06` Suite 3 通过 |
| LD-G3-05（[#76](https://github.com/fitalex/LexAIDaily/issues/76)） | 双端联动生产联调与首轮正式发布演练（O4/O5） | 随本 PR 关闭 | [PR #84](https://github.com/fitalex/LexAIDaily/pull/84)–[#85](https://github.com/fitalex/LexAIDaily/pull/85) + 本 PR（[`GATE3_E2E_DRILL.md`](../ops/GATE3_E2E_DRILL.md)） | Human 真机实测验收通过 |
| LD-G3-06（[#77](https://github.com/fitalex/LexAIDaily/issues/77)） | Gate 3 独立交叉测试与 Gate 3 文档总索引 | ✅ CLOSED | [PR #83](https://github.com/fitalex/LexAIDaily/pull/83)（`2788e8c`） | Antigravity 独立交叉测试全绿 + Gemini 复核通过 |
| 增量交付 1 | 详情阅读页纯前端划词高亮与计数（ADR-0005） | ✅ MERGED | [PR #96](https://github.com/fitalex/LexAIDaily/pull/96)（`d7cc476`） | `npm test` 62/62 + 双轴审查 0 违例 |
| 增量交付 2（[#49](https://github.com/fitalex/LexAIDaily/issues/49)） | 每周 Gemini Notebook 深度选题自动同步（ADR-0006） | ✅ CLOSED | [PR #97](https://github.com/fitalex/LexAIDaily/pull/97)（`93d0671`） | 定时任务已生效 + `2026-W49` 真实建册上传 `ACTIVE` |

## 四、已知观察与带入 Gate 4 事项（非验收阻断项）

| 编号 | 观察 | 建议处置 |
|---|---|---|
| G3-O1 | **详情页划词高亮当前为 V1 本机存储（ADR-0005）**：目前仅保存于访客本机 `localStorage`，尚未汇总全站热门划线句。 | 已预留标准 **文本锚点** 协议；待 Gate 4 有真实稳定日活后，按需升级 Cloudflare Pages Functions + KV/D1 全站聚合。 |
| G3-O2 | **自定义正式域名尚未切换**：当前 MVP 使用 `https://lexaidaily.pages.dev/` 公开稳定访问。 | 购置并绑定自有域名后，按 `docs/ops/DEPLOY_AND_ROLLBACK.md` 更新 `LEXAI_WEB_BASE_URL` Secret 即可零代码切换。 |
| G3-O3 | **第三方媒体矩阵链接待配置**：顶栏微信/小红书/抖音图标目前为提示气泡，待正式账号矩阵就绪后填入真实主页链接。 | 归入 Gate 4 增长与私域运营阶段一并配置。 |

## 五、Human 签署

以下由 Human Maintainer 本人书面确认（在本 PR 评论区回复确认后即生效，AI 严禁代签）：

- [ ] 我已阅读第二节，对 A1–A4 的判断为：**全部验收通过**
- [ ] 对 `LD-G3-07` 独立审计（AGENTS.md 6.1(d)）的决定：**豁免独立审计直接验收** / **交 DeepSeek Harness 执行 1 轮独立审计**（请二选一）
- [ ] 对 `docs/coordination/STATUS.md` 中新增 Gate 3 决策记录 `D-032`–`D-035` 及同步关闭 Issue `#76`、`#78`、`#70` 的决定：**同意**
- [ ] **同意** 正式验收 Gate 3 并解锁 Gate 4
- 签署人：`fitalex`｜日期：`YYYY-MM-DD`｜链接或评论编号：（待签署后补记）
