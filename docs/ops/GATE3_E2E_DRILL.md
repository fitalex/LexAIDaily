# Gate 3 生产全链路联调与首轮正式发布演练记录（LD-G3-05）

> **关联任务**：Issue [#76](https://github.com/fitalex/LexAIDaily/issues/76)（Parent [#70](https://github.com/fitalex/LexAIDaily/issues/70)）｜**级别**：A｜**执行**：Gemini 统筹 + Human 真机实操｜**记录日期**：2026-12-01  
> **生产地址**：`https://lexaidaily.pages.dev/`（Cloudflare Pages 项目 `lexaidaily`，由 `.github/workflows/deploy-web.yml` 自动部署）

## 一、演练目标与 O4/O5 闭环范围

本次演练覆盖 Gate 2 带入的 O4/O5 离线边界，验证以下 4 项生产链路指标：

1. **生产域名与零占位门禁**：彻底替换 `.example` / `localhost` 占位地址，验证公开构建与线上静态端点真实可访问。
2. **真实在线采集与首期正式日报终审（O5）**：以公开生产模式（默认关闭 `aihot-news-discovery`）运行 `npm run daily` 生成真实候选池，由 Human 完成审校并定稿发布首期公开日报 `2026-11-29.json`。
3. **自动部署与微信真机「阅读原文」跳 Web 闭环**：验证合并 `main` 后 Cloudflare Pages 自动构建上线、真实 HTTP 404、页脚与 V16 复古报刊视觉、以及微信客户端真机跳转对应 `/d/YYYY-MM-DD#item-id` 详情页与一手原链。
4. **首轮上线后体验打磨与回归闭环**：记录真机验收期间发现并即时修复的细节问题（含缓存错配、按钮溢出、404 语义与详情阅读增强）。

## 二、全链路执行记录

| 环节 | 执行动作与证据 | 验收结果 |
|---|---|---|
| **1. Cloudflare Pages 生产接入** | 配置仓库 Secrets（Cloudflare Pages 部署令牌与 `LEXAI_WEB_BASE_URL=https://lexaidaily.pages.dev`），`.github/workflows/deploy-web.yml` 加入 `--public --skip-internal` 门禁（[PR #82](https://github.com/fitalex/LexAIDaily/pull/82) `60a843a`、[PR #84](https://github.com/fitalex/LexAIDaily/pull/84) `9866e2b`）。 | ✅ 通过（线上 `https://lexaidaily.pages.dev/` 稳定公开访问，零 `.example` / `localhost` 占位链） |
| **2. 首期真实在线采集与人工终审** | 触发真实双轨采集与 LLM 精筛（`cn` 10/11 源成功、`global` 13/14 源成功，关闭 `aihot-news-discovery`），产出 `data/candidates/2026-11-29/` 并由 Human 终审定稿首期 10 条公开日报 `data/bundles/2026-11-29.json`（含 `prod-20261129-01` 人工头条与 100% 合法一手 `https://` 原链），合并 [PR #85](https://github.com/fitalex/LexAIDaily/pull/85)（`6f683d0`）。 | ✅ 通过（符合 `#39` Schema 约束与单日人工审校 SOP） |
| **3. 线上端点与真实 HTTP 404 核验** | 新增 `web/404.html`（[PR #89](https://github.com/fitalex/LexAIDaily/pull/89) `6dfb4b8`），线上实测 `/api/v1/approved-index.json` 与 `/api/v1/editions/2026-11-29.json` 正常返回已终审公开 JSON，缺失路径 `/api/v1/editions/2099-01-01.json` 返回真实 HTTP `404`。 | ✅ 通过 |
| **4. 微信真机「阅读原文」跳 Web 闭环** | Human 真机在微信客户端实测公众号固定栏目排版与「阅读原文」跳转 `/d/2026-11-29#item-id` Web 详情页及一手信源直跳；同步收口 V16 复古报刊 1:1 视觉还原（[PR #86](https://github.com/fitalex/LexAIDaily/pull/86) `9b3d22e`）、极简页脚 `LEXAI DAILY© 2026` 与纯净详情阅读页（[PR #90](https://github.com/fitalex/LexAIDaily/pull/90) `4cb35fd`）、段首结论加粗（[PR #91](https://github.com/fitalex/LexAIDaily/pull/91) `71087bf`）、小红书 3:4 复古剪报分享卡片（[PR #92](https://github.com/fitalex/LexAIDaily/pull/92) `0a056a9`、[PR #93](https://github.com/fitalex/LexAIDaily/pull/93) `8ad76fe`）、页眉 `32×32px` 图标按钮（[PR #94](https://github.com/fitalex/LexAIDaily/pull/94) `f2d934e`）与 8 位 SHA-256 静态资源防缓存错配（[PR #95](https://github.com/fitalex/LexAIDaily/pull/95) `70e3d4d`，真机确认分享按钮零溢出）。 | ✅ 通过（Human 真机实测确认） |
| **5. 生产增量体验闭环** | 详情页新增纯前端本机划词高亮与 `.modal-byline` 计数（[PR #96](https://github.com/fitalex/LexAIDaily/pull/96) `d7cc476`，ADR-0005）；上线每周五晚 22:00（北京时间）Gemini Notebook 按周深度选题自动同步并完成 `2026-W49` 真实建册上传（[PR #97](https://github.com/fitalex/LexAIDaily/pull/97) `93d0671`，ADR-0006，Closes `#49`）。 | ✅ 通过 |

## 三、演练结论

- **生产站点**：`https://lexaidaily.pages.dev/` 持续稳定运行，零新增 npm 依赖（维持 8 个直接依赖 / 71 个安装包，与 `THIRD_PARTY_NOTICES.md` 一致）。
- **O4/O5 闭环状态**：全部完成；`LD-G3-05`（Issue `#76`）4 项验收标准均已满足，可供 `LD-G3-07`（Gate 3 正式验收清单）直接引用。
