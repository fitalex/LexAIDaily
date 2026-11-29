# LexAIDaily Skill

面向外部 AI Agent（首发适配 **Gemini** 与 **Claude Code**）的零依赖只读技能包，仅消费 LexAIDaily 静态只读终审端点（`/api/v1/approved-index.json` 与 `/api/v1/editions/YYYY-MM-DD.json`）。

## 目录结构

- `SKILL.md`：通用技能规范、触发条件、调用示例与只读/合规能力边界声明
- `scripts/query.mjs`：零外部依赖 Node.js（`>=22.12.0`）查询脚本，内置 fail-closed 终审态与原链校验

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
node skills/lexaidaily/scripts/query.mjs item --id item-2026-11-26-01 --format markdown
```

## 离线本地端到端验证

无需网络连接即可基于仓库 3 期真实终审数据包完成端到端调用验证：

```bash
# 1. 导出静态只读端点至临时目录
node src/export/dual-export.mjs --in-dir data/bundles --out-dir /tmp/lexai-skill-verify --approved-only

# 2. 通过 --local-dir 调用 Skill 查询脚本
node skills/lexaidaily/scripts/query.mjs latest --local-dir /tmp/lexai-skill-verify --format markdown
```
