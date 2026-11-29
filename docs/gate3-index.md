# Gate 3 MVP 开发与双端上线总索引（LD-G3-06）

> **任务依据**：Issue [#77](https://github.com/fitalex/LexAIDaily/issues/77)（`LD-G3-06`｜Parent [#70](https://github.com/fitalex/LexAIDaily/issues/70)｜级别 A｜Owner：Antigravity）  
> **基准快照**：`origin/main` @ `60a843a8106f46a41f8a94910a08050f8a4d9482`（含 PR #74、#79、#80、#81、#82 全部已合并成果）  
> **交叉参照**：Gate 1 索引见 [gate1-design-index.md](gate1-design-index.md)｜Gate 2 索引见 [gate2-index.md](gate2-index.md)

---

## 一、Gate 3 任务全景与 Issue / PR 对照（#70 及 #71–#78）

| 编号 / Issue | 标题与范围 | GitHub 状态 | Owner / 审计 | PR 与主干 Commit |
|---|---|---|---|---|
| **Spec #70** | `[Spec] Gate 3：MVP 开发与双端上线` | OPEN（父级追踪） | 协调：Gemini | 底座 ADR 与术语：[PR #74](https://github.com/fitalex/LexAIDaily/pull/74)（`01b5af7`） |
| **LD-G3-01**（[#71](https://github.com/fitalex/LexAIDaily/issues/71)） | Gate 2 观察项收口（O1–O3）、`--public` 公开门禁、`aihot` 默认关闭与 `/api/v1/` 静态终审端点 | CLOSED | Owner：Gemini｜审计：DSH | [PR #79](https://github.com/fitalex/LexAIDaily/pull/79)（merge `3ad4c5c`） |
| **LD-G3-02**（[#72](https://github.com/fitalex/LexAIDaily/issues/72)） | 独立 Web 资讯站零构建工程化（`web/`、`build:web`、五维筛选、周归档、跨期检索与深链详情） | CLOSED | Owner：Gemini｜审计：DSH | [PR #80](https://github.com/fitalex/LexAIDaily/pull/80)（`cf2f7a3`） |
| **LD-G3-03**（[#75](https://github.com/fitalex/LexAIDaily/issues/75)） | GitHub Actions CI、每日 Draft PR 调度、Cloudflare Pages 部署、`assertSafeOutDir` 与回滚预案 | CLOSED | Owner：Gemini｜独立审计：R1–R2 ACCEPT | [PR #82](https://github.com/fitalex/LexAIDaily/pull/82)（`60a843a`） |
| **LD-G3-04**（[#73](https://github.com/fitalex/LexAIDaily/issues/73)） | LexAIDaily 只读 Skill 封装（`SKILL.md`、零依赖 `query.mjs`、SSRF/原链/AI 初稿红线） | CLOSED | Owner：Gemini｜独立审计：R1–R2 ACCEPT | [PR #81](https://github.com/fitalex/LexAIDaily/pull/81)（`81eb946`） |
| **LD-G3-05**（[#76](https://github.com/fitalex/LexAIDaily/issues/76)） | 双端联动生产联调与首轮正式发布演练（O4/O5：在线 LLM + ≤20 分钟审校 + 微信真机跳转） | OPEN（待线上实操） | Owner：Gemini + Human | 产物预期：`docs/ops/GATE3_E2E_DRILL.md` |
| **LD-G3-06**（[#77](https://github.com/fitalex/LexAIDaily/issues/77)） | Gate 3 独立交叉测试套件与文档总索引（本索引及交叉测试报告） | OPEN（本分支待审合并） | Owner：Antigravity｜复核：Gemini | 分支：`antigravity/ld-g3-06-cross-test`（关联 `Closes #77`） |
| **LD-G3-07**（[#78](https://github.com/fitalex/LexAIDaily/issues/78)） | Gate 3 正式验收清单、独立审计归档与 `STATUS.md` 状态看板刷新 | OPEN（依赖 #76、#77） | Owner：Gemini｜审计：DSH｜验收：Human | 待 `#76` 与 `#77` 完成后提交 `GATE3_ACCEPTANCE.md` |

---

## 二、架构决策与领域术语（`docs/adr/` & `GLOSSARY.md`）

| 文件路径 | 相对链接 | PR | 核心内容 |
|---|---|---|---|
| `docs/adr/0004-static-mvp-hosting-and-skill.md` | [0004-static-mvp-hosting-and-skill.md](adr/0004-static-mvp-hosting-and-skill.md) | PR #74 | ADR-0004：Cloudflare Pages 托管与 `/d/YYYY-MM-DD#item-id` 路由、零构建纯静态 Web 工程（暂不启用 Canvas UI）、GitHub Actions 自动化与静态 `/api/v1/` + 通用 `SKILL.md` |
| `docs/adr/0002-fact-tier-and-no-fulltext.md` | [0002-fact-tier-and-no-fulltext.md](adr/0002-fact-tier-and-no-fulltext.md) | PR #79 (`O1`) | 同步对齐 Option B `key_points`（1–3 段、单段 8–600 字、合计 ≤600 字） |
| `GLOSSARY.md` | [GLOSSARY.md](../GLOSSARY.md) | PR #74 | 新增 Gate 3 核心术语：**静态只读终审端点（Static Approved Endpoint）**、**LexAIDaily Skill** |

---

## 三、公开门禁、观测项收口与静态 `/api/v1/`（`LD-G3-01`｜PR `#79`）

| 文件路径 | 相对链接 | 改动归类 | 核心职责 |
|---|---|---|---|
| `docs/contracts/gate2-data-contract-v1.md` | [gate2-data-contract-v1.md](contracts/gate2-data-contract-v1.md) | `O1` 契约文档 | 同步 Option B `key_points` 口径（1–3 段、合计 ≤600 字） |
| `src/contracts/types.d.ts` | [types.d.ts](../src/contracts/types.d.ts) | `O1` 类型定义 | `CandidateItem.detail_analysis?` 可选，新增 `DailyBundleItem` 强制必填 `detail_analysis` |
| `src/contracts/validate.mjs` | [validate.mjs](../src/contracts/validate.mjs) | 契约校验 | 持续提供 `#39 Schema`、7 禁字段、`aihot.news` 与 `.cache/` 校验 |
| `src/export/dual-export.mjs` | [dual-export.mjs](../src/export/dual-export.mjs) | `O2`/`O3`/API | 新增 `validatePublicWebUrl`、`--public` 门禁、`buildApprovedApiPayloads` 输出 `/api/v1/approved-index.json` 与 `/api/v1/editions/YYYY-MM-DD.json` |
| `design/wechat/template.html` | [template.html](../design/wechat/template.html) | `O3` 微信模板 | 依 `practice_impact_is_ai_draft` 动态控制「实务影响 · AI 初稿」角标 |
| `scripts/wechat-prototype/build.mjs` | [build.mjs](../scripts/wechat-prototype/build.mjs) | `O3` 构建器 | 支持 `impactIsAiDraft` 布尔切换并保守兼容旧样稿 |
| `src/collectors/shared/collector-runner.mjs` | [collector-runner.mjs](../src/collectors/shared/collector-runner.mjs) | `aihot` 门禁 | 增加 `enableDiscoverySources` 开关控制 `discovery_api` 信源 |
| `src/collectors/cn/index.mjs` | [cn/index.mjs](../src/collectors/cn/index.mjs) | `aihot` 门禁 | 默认关闭 `aihot-news-discovery`（须显式传参或设 `LEXAI_ENABLE_AIHOT_DISCOVERY=true`） |
| `src/collectors/global/index.mjs` | [global/index.mjs](../src/collectors/global/index.mjs) | `aihot` 门禁 | 与大陆轨统一环境变量门禁 |
| `src/pipeline/daily.mjs` | [daily.mjs](../src/pipeline/daily.mjs) | `aihot` 门禁 | `runDailyPipeline` 默认 fail-closed 关闭 `aihot-news-discovery` |
| `data/bundles/2026-11-26.json` | [2026-11-26.json](../data/bundles/2026-11-26.json) | `O2` 样本修正 | 对齐 `trial-20261126-05` `source_domain` 为 `junhe.com` |
| `data/exports/ld-g2-05/manifest.json` | [manifest.json](../data/exports/ld-g2-05/manifest.json) | `O2`/`O3` 清单 | 刷新 3 期试运行样本确定性导出清单（新增 `apiIndex` 与 `apiIndexSha256`） |
| `tests/export/ld-g3-01-gates.test.mjs` | [ld-g3-01-gates.test.mjs](../tests/export/ld-g3-01-gates.test.mjs) | 单元测试 | 覆盖 `O1`–`O3`、`--public`、`aihot` 默认关闭与 `/api/v1/` 隔离（5 pass） |

---

## 四、零构建独立 Web 资讯站（`LD-G3-02`｜PR `#80`）

| 文件路径 | 相对链接 | 核心职责 |
|---|---|---|
| `web/index.html` | [web/index.html](../web/index.html) | 静态单页报头、近 3 日与周归档控件、五维分类栏、关键词检索框与详情弹窗容器 |
| `web/styles.css` | [web/styles.css](../web/styles.css) | 延续 Gate 1 复古报刊视觉令牌（`#D5C5AE`、`#1D1D1B`、`#C03F13`、移动端 `.m-card-summary` `14.5px` ≥14px） |
| `web/router.mjs` | [web/router.mjs](../web/router.mjs) | 解析 `/d/YYYY-MM-DD#item-id` 与 `/d/YYYY-Www#item-id` 深链，支持无效日期/缺条目优雅兜底 |
| `web/search.mjs` | [web/search.mjs](../web/search.mjs) | 五大官方分类筛选与近 3 日 + 周度精选跨期关键词检索（按 `item.id` 去重优先单日深链） |
| `web/render.mjs` | [web/render.mjs](../web/render.mjs) | 全量 `escapeHtml` 防 XSS、D-019 列表卡片隐去实务影响与外链、弹窗呈现 Option B `detail_analysis` 与安全 `https://` `sourceUrl` 直跳 |
| `web/app.mjs` | [web/app.mjs](../web/app.mjs) | 静态前端主控（动态加载 `/data/editions-index.json`，绑定筛选/检索/弹窗/`popstate`/`hashchange`） |
| `web/_redirects` | [web/_redirects](../web/_redirects) | Cloudflare Pages 路由规则（仅 `/d/* /index.html 200`，保持 `/api/v1/*` 与 `/data/*` 真实 404） |
| `design/assets/illustrations/` | [baseline-regulation-v3.webp](../design/assets/illustrations/baseline-regulation-v3.webp) / [models](../design/assets/illustrations/baseline-models-v3.webp) / [practice](../design/assets/illustrations/baseline-practice-v3.webp) / [cases](../design/assets/illustrations/baseline-cases-v3.webp) / [industry](../design/assets/illustrations/baseline-industry-v3.webp) | 5 类主题基准 WebP 插画（构建时汇总至 `dist/assets/illustrations/`） |
| `scripts/web/build-web.mjs` | [build-web.mjs](../scripts/web/build-web.mjs) | `npm run build:web` 确定性构建 `dist/`（含 `build-manifest.json` 与 `assertSafeOutDir` 防误删护栏） |
| `tests/web/web-site.test.mjs` | [web-site.test.mjs](../tests/web/web-site.test.mjs) | Web 路由、渲染、CSS 红线与 `build:web` 确定性单测（4 pass） |

---

## 五、LexAIDaily 只读 Skill（`LD-G3-04`｜PR `#81`）

| 文件路径 | 相对链接 | 核心职责 |
|---|---|---|
| `skills/lexaidaily/SKILL.md` | [SKILL.md](../skills/lexaidaily/SKILL.md) | 通用 Agent 技能规范（YAML frontmatter、触发词、工作流、SSRF/只读合规边界与完成标准） |
| `skills/lexaidaily/README.md` | [skills/lexaidaily/README.md](../skills/lexaidaily/README.md) | Gemini / Claude Code 接入指南、安全与信任边界说明及离线验证步骤 |
| `skills/lexaidaily/VERIFICATION.md` | [VERIFICATION.md](../skills/lexaidaily/VERIFICATION.md) | Gemini Agent 环境真实加载与端到端调用实测记录（`latest`、`item` 与 `127.0.0.1` SSRF 阻断） |
| `skills/lexaidaily/scripts/query.mjs` | [query.mjs](../skills/lexaidaily/scripts/query.mjs) | 零依赖查询 CLI（`latest` / `edition` / `filter` / `search` / `item`；SSRF/`redirect:"error"`/5 MiB/全文字段/非 `approved`/符号链接逃逸拦截与 Markdown 转义） |
| `tests/skill/lexaidaily-skill.test.mjs` | [lexaidaily-skill.test.mjs](../tests/skill/lexaidaily-skill.test.mjs) | Skill 结构、离线/远程查询、SSRF、3xx/大包、字段与符号链接对抗单测（7 pass） |

---

## 六、CI/CD 工作流、运维回滚预案与交叉测试（`LD-G3-03` & `LD-G3-06`）

| 文件路径 | 相对链接 | 阶段 / PR | 核心职责 |
|---|---|---|---|
| `.github/workflows/ci.yml` | [ci.yml](../.github/workflows/ci.yml) | `LD-G3-03` (PR #82) | PR 与 `main` 推送自动化门禁（`npm ci`、`npm test`、`test:cross`、`validate:contracts`、`build:web` 冒烟） |
| `.github/workflows/daily-collect.yml` | [daily-collect.yml](../.github/workflows/daily-collect.yml) | `LD-G3-03` (PR #82) | 每日 06:00（Asia/Shanghai）与手动触发采集，锁定 `LEXAI_ENABLE_AIHOT_DISCOVERY: "false"`，对齐 `DEEPSEEK_*`/`OPENAI_*` 真实环境变量，上传 `*-review.md` 构件并仅创建 Draft PR |
| `.github/workflows/deploy-web.yml` | [deploy-web.yml](../.github/workflows/deploy-web.yml) | `LD-G3-03` (PR #82) | `main` 推送与 `dry_run` 部署流水线：先跑全量回归 + `--public` 门禁，通过后 `wrangler-action` 部署 `dist` 至 Cloudflare Pages |
| `docs/ops/DEPLOY_AND_ROLLBACK.md` | [DEPLOY_AND_ROLLBACK.md](ops/DEPLOY_AND_ROLLBACK.md) | `LD-G3-03` (PR #82) | GitHub Secrets/Variables 清单、Cloudflare Pages 接入、域名切换、内部样稿提示与 `<1 min` + `2–5 min` 双层回滚预案 |
| `tests/ops/workflows.test.mjs` | [workflows.test.mjs](../tests/ops/workflows.test.mjs) | `LD-G3-03` (PR #82) | 工作流 YAML 合法性、权限、防注入、环境变量对齐与 `assertSafeOutDir` 单测（5 pass） |
| `tests/cross-test/gate3-cross-test.test.mjs` | [gate3-cross-test.test.mjs](../tests/cross-test/gate3-cross-test.test.mjs) | `LD-G3-06` (#77) | Antigravity 独立编写的 Gate 3 交叉测试套件（6 项核心测试覆盖四大边界与依赖一致性） |
| `tests/cross-test/index.js` | [tests/cross-test/index.js](../tests/cross-test/index.js) | `LD-G3-06` (#77) | 聚合 Gate 2 与 Gate 3 交叉测试入口（`13/13` pass） |
| `tests/cross-test/REPORT.md` | [REPORT.md](../tests/cross-test/REPORT.md) | `LD-G3-06` (#77) | 独立交叉测试报告与 Gate 3 `build:web` 确定性 SHA-256 校验表 |

---

## 七、依赖、工程脚本与基线核对

- **依赖清单**：[package.json](../package.json)、[package-lock.json](../package-lock.json) 与 [THIRD_PARTY_NOTICES.md](../THIRD_PARTY_NOTICES.md) 保持 Gate 2 既有的 **8 个直接依赖**（`npm ci` 共 71 个安装包），**Gate 3 全程零新增第三方 npm 依赖**，`devDependencies` 与 `optionalDependencies` 均为空。
- **根配置与忽略规则**：[package.json](../package.json) 新增 `build:web`、`test:web`、`test:skill`、`test:ops` 并统一并入 `test`；[.gitignore](../.gitignore) 新增 `dist/` 忽略规则。
- **冻结基线与待收口事项**：[README.md](../README.md)、[ROADMAP.md](../ROADMAP.md)、[AGENTS.md](../AGENTS.md) 与 [design/prototype/index.html](../design/prototype/index.html)（V16 原型）保持冻结未改；[STATUS.md](coordination/STATUS.md) 与 [docs/audits/README.md](audits/README.md) 待 `LD-G3-05` 生产联调（[#76](https://github.com/fitalex/LexAIDaily/issues/76)）及 `LD-G3-07`（[#78](https://github.com/fitalex/LexAIDaily/issues/78)）最终收口同步。
