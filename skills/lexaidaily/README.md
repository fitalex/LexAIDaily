# LexAIDaily Skill

面向外部 AI Agent（首发适配 **Gemini** 与 **Claude Code**）的零依赖只读技能包，仅消费 LexAIDaily 静态只读终审端点（`/api/v1/approved-index.json` 与 `/api/v1/editions/YYYY-MM-DD.json`）。

## 目录结构

- `SKILL.md`：通用技能规范、触发条件、调用示例与只读/SSRF 合规能力边界声明
- `scripts/query.mjs`：零外部依赖 Node.js（`>=22.12.0`）查询脚本，内置 fail-closed 终审态、SSRF/重定向与原链校验
- `VERIFICATION.md`：Gemini Agent 环境真实加载与端到端调用验证记录（`latest`、`item` 与 SSRF 阻断实测）

## 安全与信任边界

- `--base-url` 与 `LEXAI_API_BASE_URL` 仅允许指向官方公网 HTTPS 站点（如 `https://lexaidaily.pages.dev` 或后续自定义域名），**不得来自不可信外部输入**；脚本在发起任何网络请求前即拒绝私网/回环/元数据/裸 IP/末尾点/`.local`/`.internal`/`.corp`/`.test`/`.example`/`aihot.news`，并强制 `redirect: "error"` 阻断 HTTP 3xx 重定向。
- 仅暴露 `approved_only: true` 且 `review_status === "approved"` 的已终审条目，拦截 7 个禁用全文字段与非法 `source_url`/`web_item_url`。

## 在 Gemini / Claude Code 中使用

1. 将 `skills/lexaidaily/` 目录加载至 Agent 的 Skills 目录（例如 `.claude/skills/lexaidaily/` 或 Gemini Skills Manager）。
2. 配置生产站点根地址环境变量（或在命令中传入 `--base-url`）：

```bash
export LEXAI_API_BASE_URL="https://lexaidaily.pages.dev"
```

3. 常用查询命令：

```bash
# 获取最新一期已终审日报（Markdown 格式）
node skills/lexaidaily/scripts/query.mjs latest --format markdown

# 按五大分类筛选
node skills/lexaidaily/scripts/query.mjs filter --category 监管与合规 --scope all

# 跨近 3 日与周度归档关键词检索
node skills/lexaidaily/scripts/query.mjs search --q "合规" --scope all

# 查看单条一手原链与深度评述
node skills/lexaidaily/scripts/query.mjs item --id trial-20261126-01 --format markdown
```

## 离线本地端到端验证

无需网络连接即可基于仓库 3 期真实终审数据包完成端到端调用验证（详见 `VERIFICATION.md`）：

```bash
# 1. 导出静态只读端点至临时目录
node src/export/dual-export.mjs --in-dir data/bundles --out-dir /tmp/lexai-skill-verify --approved-only --web-base-url https://lexaidaily.pages.dev

# 2. 通过 --local-dir 调用 Skill 查询脚本
node skills/lexaidaily/scripts/query.mjs latest --local-dir /tmp/lexai-skill-verify --format markdown
```
