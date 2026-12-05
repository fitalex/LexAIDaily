# LexAIDaily 部署运维与分钟级应急回滚预案（LD-G3-03｜Issue #75）

本文档定义 LexAIDaily 独立 Web 资讯站（Cloudflare Pages）与每日内容流水线（GitHub Actions）的首次接入配置、Secrets 清单、日常发布操作与异常内容上线时的双保险分钟级回滚预案。

## 1. GitHub Secrets 与 Variables 清单

在仓库 `Settings → Secrets and variables → Actions` 中配置（LLM 环境变量名与 `src/pipeline/merge-and-curate/fact-anchor.mjs` 的 `resolveLlmConfig()` 严格一致）：

| 名称 | 类型 | 必填 | 用途说明 |
|---|---|---|---|
| `CLOUDFLARE_API_TOKEN` | Secret | **部署必填** | Cloudflare API Token，仅授予最小权限 `Account → Cloudflare Pages → Edit` |
| `CLOUDFLARE_ACCOUNT_ID` | Secret | **部署必填** | Cloudflare 账户 ID（位于 Cloudflare Dashboard 右侧边栏） |
| `LEXAI_WEB_BASE_URL` | Secret | **部署必填** | 生产站点根域名（不含末尾 `/`），用于注入公众号「阅读原文」与 `/api/v1/` 的 `web_item_url` |
| `CLOUDFLARE_PAGES_PROJECT` | Variable | 可选 | Cloudflare Pages 项目名称，默认 `lexaidaily` |
| `DEEPSEEK_API_KEY` | Secret | 定时采集可选（二选一） | DeepSeek API 密钥（优先使用，默认网关 `https://api.deepseek.com/v1`，默认模型 `deepseek-chat`） |
| `DEEPSEEK_API_BASE` | Variable | 可选 | 自定义 DeepSeek 兼容网关地址 |
| `DEEPSEEK_MODEL` | Variable | 可选 | 自定义 DeepSeek 模型名称 |
| `OPENAI_API_KEY` | Secret | 定时采集可选（二选一） | OpenAI API 密钥（未配置 DeepSeek 时启用，默认网关 `https://api.openai.com/v1`，默认模型 `gpt-4o-mini`） |
| `OPENAI_API_BASE` | Variable | 可选 | 自定义 OpenAI 兼容网关地址 |
| `OPENAI_MODEL` | Variable | 可选 | 自定义 OpenAI 模型名称 |
| `WE_MP_RSS_FEEDS_JSON` | Secret | 采集可选 | 国内公众号 RSS 扩展信源 JSON 配置 |
| `MONID_API_KEY` | Secret | 采集可选 | 监控信源 API 密钥 |
| `MONID_API_ENDPOINT` | Variable | 采集可选 | 监控信源 API 端点地址 |
| `LEXAI_CF_ANALYTICS_TOKEN` | Variable / Secret | 埋点可选（Gate 4） | Cloudflare Web Analytics 零 Cookie Beacon Token（未配置时构建自动跳过） |
| `LEXAI_SOCIAL_{WECHAT,VIDEO,XHS,DOUYIN}_{URL,HANDLE}` | Variable | 矩阵可选（Gate 4） | Web 顶栏社媒矩阵链接与账号名（亦可直接维护 `web/site-config.json`） |
| `LEXAI_COOPERATION_{URL,EMAIL,NOTE}` | Variable | 合作可选（Gate 4） | 顶栏「内训·合作」轻量入口直链、邮箱与说明文案 |

> **安全边界**：严禁将上述 Secrets 写入仓库任何文件或日志；`daily-collect.yml` 默认锁定 `LEXAI_ENABLE_AIHOT_DISCOVERY=false`，严禁自动合并 PR 或自动设置 `review_status: "approved"`。若未配置 `DEEPSEEK_API_KEY` 或 `OPENAI_API_KEY`，`npm run daily` 将自动回退为离线确定性桩摘要。

## 2. Cloudflare Pages 首次接入步骤

1. 登录 Cloudflare Dashboard → **Workers & Pages** → **Create** → **Pages** → 选择 **Direct Upload**（由 GitHub Actions `wrangler-action` 推送，避免 Cloudflare 侧重复构建）。
2. 创建项目名称 `lexaidaily`（若自定义名称，请同步配置仓库 Variable `CLOUDFLARE_PAGES_PROJECT`）。
3. **清理内部试运行样稿（首次公开上线必做）**：仓库当前预置的 `data/bundles/2026-11-24..26.json` 含 `meta.internal: true` 内部试运行标记；`deploy-web.yml` 的 `--public` 门禁会按设计自动拒绝任何 `meta.internal: true` 数据包，首次正式部署前须先将内部样稿归档或替换为正式终审数据包（`meta.internal: false`、`review_status: "approved"`）。
4. 首次触发部署：
   - 先在 GitHub Actions 手动运行 `Deploy Static Web to Cloudflare Pages`，勾选 `dry_run: true`，验证测试、契约与 `--public` 公开门禁全绿；
   - 确认正式数据包就绪后，再次运行（`dry_run: false`）或合并终审 PR 至 `main` 完成首次正式发布。
5. 线上冒烟核验：
   - 访问首页确认五大分类、近 3 日日报与周度精选正常加载；
   - 访问 `/d/YYYY-MM-DD#<item-id>` 确认无根目录 `404.html` 时 Cloudflare Pages 原生 SPA 回退返回 `HTTP 200` 并直接定位期次弹出详情；
   - 访问 `/api/v1/approved-index.json` 确认返回 `200 JSON` 且 `approved_only: true`；访问不存在的 `/api/v1/editions/1999-01-01.json` 确认由子目录 `api/404.html` 返回真实 `HTTP 404`（未被 SPA 回退劫持）。

## 3. 域名无缝切换步骤（`*.pages.dev` → 自定义域名）

1. 在 Cloudflare Pages 项目 **Custom domains** 中绑定自定义域名并等待 TLS 证书生效。
2. 更新 GitHub Repository Secret `LEXAI_WEB_BASE_URL` 为新生产域名（不含末尾 `/`）。
3. 手动触发一次 `Deploy Static Web to Cloudflare Pages`（`dry_run: false`），所有 Web `webDetailUrl`、`/api/v1/` `web_item_url` 与后续公众号导出「阅读原文」地址将自动切换至新域名。

## 4. 日常内容发布流程

1. **每日定时采集**：`daily-collect.yml` 每日 06:00（Asia/Shanghai）自动执行 `npm run daily`，仅提交 `data/candidates/` 与 `data/topic-pool/` 并创建 **Draft PR**，同时将 `data/bundles/*-review.md` 审校简报作为 Actions 构件留存 14 天供下载。
2. **人工审校（目标 ≤20 分钟）**：Human Maintainer 审校候选池，将定稿写入 `data/bundles/YYYY-MM-DD.json`（确认 `meta.internal: false`、已审条目 `review_status: "approved"`）。
3. **CI 校验与合并发布**：确认 `ci.yml` 全绿后合并至 `main`，自动触发 `deploy-web.yml`：
   - 依次执行 `npm test`、`test:cross`、`validate:contracts`、`export:dual --public`、`build:web --public`；
   - 任一校验失败立即阻断部署；全部通过后自动发布 `dist/` 至 Cloudflare Pages 并留存 `dist/build-manifest.json` 审计构件。

## 5. 异常内容上线双保险分钟级回滚预案

当已上线期次出现事实错误、合规风险或渲染异常时，按以下两层预案执行：

### 第一层：Cloudflare Pages 控制台即时回滚（< 1 分钟止血）
1. 登录 Cloudflare Dashboard → **Workers & Pages** → `lexaidaily` → **Deployments**。
2. 在历史生产部署列表中找到最近一次健康版本（可对照 GitHub Actions `web-build-manifest-<sha>` 核对提交哈希）。
3. 点击右侧菜单 **Rollback to this deployment**，全球边缘节点在 30 秒内切回上一健康静态版本。

### 第二层：Git 仓库 `git revert` 根因回滚（2–5 分钟对齐源码与边缘）
1. 在 GitHub 仓库定位引入问题的合并提交 `<bad-commit-sha>`，在 GitHub PR 页面点击 **Revert**（或本地执行 `git revert --no-edit <bad-commit-sha>` 创建回滚分支）。
2. 确认回滚 PR 的 `ci.yml` 全绿后合并至 `main`。
3. 合并后 `deploy-web.yml` 自动基于回滚后的 `main` 确定性重建 `dist/` 并覆盖部署至 Cloudflare Pages，确保 Git 历史、`/api/v1/` 与线上页面三端完全一致。
4. 若涉及已群发公众号文章，同步在微信公众平台后台执行删文或勘误说明，并在 `docs/coordination/STATUS.md` 记录事件复盘。
