# ADR-0006：周度深度选题素材库采用按周分册 + Gemini 原生网页源直连与每周五定时同步

- **状态**：Accepted（2026-12-01）
- **背景**：Issue #49 原计划采用年度单本 NotebookLM 归档整份周报 Markdown，并需规避依赖窃取浏览器 Cookie 的非官方逆向脚本。在实际创作场景中，作者每周五晚需围绕本周精选素材集中产出深度长文或视频，且 Gemini Notebook 原生支持直接通过 `webContent.url` 抓取一手原文链接。
- **决策**：
  1. **按周分册**：每周独立建立或复用 `LexAIDaily YYYY-Www 深度选题素材库`（统计窗口为上周六至本周五，北京时间 `Asia/Shanghai`），聚焦当周深度长文/视频创作。
  2. **原生官方写入 + 定时调度**：放弃社区逆向 Cookie MCP，直接通过 Gemini 原生 Notebook 读写能力与每周五 22:00（北京时间）定时任务消费线上公开只读端点（`/api/v1/approved-index.json` 与 `/api/v1/editions/YYYY-MM-DD.json`）。
  3. **一手链接优先 + 失败摘要兜底**：默认仅批量存入一手原始 `source_url` 网页源（按 URL 幂等去重）；仅当个别链接抓取失败时，对该条目自动回退补传 1 条 LexAIDaily 精选摘要评述文本。
  4. **高信噪比入选口径（零 Schema 改动）**：自动收录窗口内全部人工勾选头条（`headline: true`），并由独立白名单 `data/notebook-picks.json` 承载「其余有趣内容」加餐（`item_ids` / `extra_urls`），严守冻结基线 `schemas/candidate-item.schema.json`。
- **原因**：零外部密钥、零 Cookie 风险、零新增 npm 依赖，与 ADR-0002（绝不私自囤积原文全文）及 ADR-0004（纯静态零后端托管）完全兼容，同时最大化每周深度创作的素材信噪比。
