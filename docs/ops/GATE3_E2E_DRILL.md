# Gate 3 生产全链路联调与首轮正式发布演练记录（LD-G3-05）

> **关联任务**：Issue [#76](https://github.com/fitalex/LexAIDaily/issues/76)（Parent [#70](https://github.com/fitalex/LexAIDaily/issues/70)）｜**级别**：A｜**执行**：Gemini 统筹 + Human 真机实操｜**记录日期**：2026-12-01（2026-12-02 按 R1/R2 审计修订）  
> **基准**：`main` @ `38a5a9c580d4dc76c9d8fce03d78311ceb2c3517`｜**生产地址**：`https://lexaidaily.pages.dev/`（Cloudflare Pages 项目 `lexaidaily`，由 `.github/workflows/deploy-web.yml` 自动部署）

## 一、演练目标与 O4/O5 闭环范围

本次演练覆盖 Gate 2 带入的 O4/O5 离线边界，验证以下 4 项生产链路指标：

1. **生产域名与零占位门禁**：彻底替换 `.example` / `localhost` 占位地址，验证公开构建与线上静态端点真实可访问。
2. **真实在线采集与首期正式日报终审（O5）**：以公开生产模式（默认关闭 `aihot-news-discovery`）运行 `npm run daily` 生成真实候选池，由 Human 完成审校并定稿发布首期公开日报 `2026-11-29.json`。
3. **自动部署与微信真机「阅读原文」跳 Web 闭环**：验证合并 `main` 后 Cloudflare Pages 自动构建上线、`/d/YYYY-MM-DD#item-id` 深链 HTTP 200、`/api/v1/*` 缺失路径真实 HTTP 404、页脚与 V16 复古报刊视觉、以及微信客户端真机跳转与一手原链查验。
4. **首轮上线后体验打磨与审计整改闭环**：记录真机验收及 R1/R2 独立审计期间发现并修复的细节问题（含缓存错配、按钮溢出、Cloudflare Pages `/d/*` 路由修复与详情阅读增强）。

## 二、全链路执行记录（明确区分仓库可核验记录 vs Human 线下自核项）

| 环节 | 仓库可核验记录（PR / Commit / Actions Run） | Human 线下 / 外部工作区自核项 | 当前状态 |
|---|---|---|---|
| **1. Cloudflare Pages 生产接入** | 配置仓库 Secrets（`CLOUDFLARE_API_TOKEN`、`CLOUDFLARE_ACCOUNT_ID`、`LEXAI_WEB_BASE_URL=https://lexaidaily.pages.dev`），`.github/workflows/deploy-web.yml` 加入 `--public --skip-internal` 门禁（[PR #82](https://github.com/fitalex/LexAIDaily/pull/82) `60a843a`、[PR #84](https://github.com/fitalex/LexAIDaily/pull/84) `9866e2b`）；生产部署 Runs：[`deploy-web.yml` #46575609242](https://github.com/fitalex/LexAIDaily/actions/runs/46575609242)、[`deploy-web.yml` #46789760872](https://github.com/fitalex/LexAIDaily/actions/runs/46789760872)（对应 `main@38a5a9c`）；CI 校验 Run：[`ci.yml` #46608979969](https://github.com/fitalex/LexAIDaily/actions/runs/46608979969)。 | Cloudflare Dashboard 项目与 Secrets 配置由 Human 自核。 | ✅ 通过 |
| **2. 首期真实在线采集与人工终审（O5）** | 定时采集 Runs：[`daily-collect.yml` #46266176227](https://github.com/fitalex/LexAIDaily/actions/runs/46266176227)、[#46345111011](https://github.com/fitalex/LexAIDaily/actions/runs/46345111011)、[#46626088044](https://github.com/fitalex/LexAIDaily/actions/runs/46626088044)；`2026-11-29` `cn-meta.json`（10/11 源成功）与 `global-meta.json`（13/14 源成功，关闭 `aihot-news-discovery`）；终审定稿 10 条公开日报 `data/bundles/2026-11-29.json`（含 `prod-20261129-01` 人工头条与 100% 合法一手 `https://` 原链），合并 [PR #85](https://github.com/fitalex/LexAIDaily/pull/85)（`6f683d0`）。 | **审校耗时说明（`#76` AC #2）**：`2026-11-29` 审校当时未在仓库中留存精确分钟级秒表记录，待 Human 签署验收时依据实际操作体感自核是否满足 `≤20 分钟` 体验标准。 | ⚠️ 仓库证据齐全，审校分钟数待 Human 自核 |
| **3. 线上端点、真实 HTTP 404 与 `/d/*` 深链修复** | **R1 审计整改闭环（`SP01`）**：[PR #89](https://github.com/fitalex/LexAIDaily/pull/89)（`6dfb4b8`）在根目录输出 `dist/404.html` 曾导致 `/d/2026-11-29` 返回 `404`。修复 [PR #100](https://github.com/fitalex/LexAIDaily/pull/100)（`38a5a9c`）移除根目录 `dist/404.html`、改在 `dist/api/404.html` / `dist/data/404.html` / `dist/assets/404.html` 放置子目录 `404.html`（保持 `web/_redirects` 为 `/d/* /index.html 200`），已由 [`deploy-web.yml` #46789760872](https://github.com/fitalex/LexAIDaily/actions/runs/46789760872) 部署上线。<br>**Antigravity Hydrogen R2 生产 HTTP 探针实测（2026-12-02 09:50 CST）**：`/`、`/d/2026-11-29`、`/d/2026-11-29/`、`/d/2026-W48` 均返回 **`HTTP/2 200`**（7380 B 首页 HTML）；`/api/v1/approved-index.json` 与 `/api/v1/editions/2026-11-29.json` 返回 `HTTP/2 200`；`/api/v1/editions/2099-01-01.json`、`/data/nonexistent.json` 与 `/assets/nonexistent.webp` 均返回 **`HTTP/2 404`**（2503 B `404.html`）。 | 线上 `200`/`404` 探针已由独立审计实测通过。 | ✅ 通过（R2 实测闭环） |
| **4. 微信真机「阅读原文」跳 Web 与视觉收口** | V16 复古报刊 1:1 视觉还原（[PR #86](https://github.com/fitalex/LexAIDaily/pull/86) `9b3d22e`）、极简页脚 `LEXAI DAILY© 2026` 与纯净详情阅读页（[PR #90](https://github.com/fitalex/LexAIDaily/pull/90) `4cb35fd`）、段首结论加粗（[PR #91](https://github.com/fitalex/LexAIDaily/pull/91) `71087bf`）、小红书 3:4 复古剪报分享卡片（[PR #92](https://github.com/fitalex/LexAIDaily/pull/92) `0a056a9`、[PR #93](https://github.com/fitalex/LexAIDaily/pull/93) `8ad76fe`）、页眉 `32×32px` 图标按钮（[PR #94](https://github.com/fitalex/LexAIDaily/pull/94) `f2d934e`）与 8 位 SHA-256 静态防缓存（[PR #95](https://github.com/fitalex/LexAIDaily/pull/95) `70e3d4d`）；注：以上精确为 `PR #86 / #88–#95`（不含处于 OPEN Draft 态的每日采集 PR `#87`）。 | 微信客户端真机排版粘贴、分享按钮零溢出与「阅读原文」跳转由 Human 线下真机验证（具体测试设备端别 iOS / Android 及 `38a5a9c` 部署后 `/d/2026-11-29` 真机体验由 Human 签署时确认）。 | ✅ 路由与代码闭环，真机体验待 Human 签署自核 |
| **5. 生产增量体验闭环** | 详情页纯前端本机划词高亮与 `.modal-byline` 计数（[PR #96](https://github.com/fitalex/LexAIDaily/pull/96) `d7cc476`，ADR-0005）；周度深度选题打包脚本与单测（[PR #97](https://github.com/fitalex/LexAIDaily/pull/97) `93d0671`，ADR-0006，Closes `#49`）。 | 每周五 22:00（北京时间）Gemini 定时任务及个人工作区 `LexAIDaily 2026-W49 深度选题素材库` `ACTIVE` 状态属外部个人工作区，由 Human 自核。 | ✅ 代码与单测已合入 |

## 三、演练基线与结项说明

- **本地与 CI 回归基线（`main` @ `38a5a9c`）**：零新增 npm 依赖（8 个直接依赖 / 71 个安装包，与 `THIRD_PARTY_NOTICES.md` 一致）；`TZ=Asia/Shanghai npm test` **66/66**、`npm run test:cross` **13/13**、`npm run validate:contracts` **`valid: true, filesChecked: 9`**。
- **结项说明**：[PR #100](https://github.com/fitalex/LexAIDaily/pull/100)（`38a5a9c`）已完成生产部署并经独立审计 R2 HTTP 探针实测双通；待 R3 复审通过并由 Human 在 `GATE3_ACCEPTANCE.md` 自核审校耗时与真机体验并签署后，随 [PR #98](https://github.com/fitalex/LexAIDaily/pull/98) 正式关闭 `LD-G3-05`（Issue `#76`）。
