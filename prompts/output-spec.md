---
spec_id: ld-g2-04-output-spec
version: 1.3.0
schema_ref: schemas/candidate-item.schema.json
---

## 独立格式规范段（Strict Output Contract）

仅输出**单个合法 JSON 对象**（UTF-8 纯文本，不得包含任何 HTML 标签、`<script>`、Markdown `**` 或围栏外解释），并严格满足下表全部字段与字数硬约束：

| 字段路径 | 类型 | 必填 | 约束与枚举（与 `#39` Schema 100% 对齐） |
|---|---|---|---|
| `summary` | `string` | 是 | **20–160 字**（O2 硬上限，1–2 句报刊电头导语，纯文本，禁止 HTML） |
| `practice_impact_brief` | `string` | 是 | **10–60 字**（1 句适合分享图片卡片转发的律师实务金句） |
| `practice_impact_is_ai_draft` | `boolean` | 是 | 恒为 `true`（`pending_review` 状态下不可为 `false`） |
| `fact_tier` | `string` | 是 | 三选一：`confirmed_fact` \| `official_data` \| `market_opinion` |
| `unverified` | `boolean` | 是 | 未经官方一手核实或商业通稿/预印本时必须为 `true`（O4 兜底） |
| `headline` | `boolean` | 是 | 恒为 `false`（D-019，仅人工终审勾选） |
| `review_status` | `string` | 是 | 恒为 `"pending_review"` |
| `detail_analysis.key_points` | `string[]` | 是 | **1–3 段**（推荐 2 段），每段以 **6–12 字核心结论短句 + `。`** 开头（纯文本零 Markdown），按「亮观点→唯一长句融入原文证据→短句解析→按需回应」展开，严禁元标注标签，**各段合计 ≤600 字**（单段 8–600 字） |
| `detail_analysis.evidence_quotes` | `object[]` | 是 | **1–3 条**，每条含 `text`（**8–150 字**逐字短引文）与可选 `locator`（≤80 字） |
| `detail_analysis.legal_commentary` | `string` | 是 | **200–400 字**（律师实务备忘录风纯净正文：结论先行 + 2–3 个可执行动作 + 1 句适用边界；严禁硬嵌 `【AI 初稿】` 开头或免责结尾） |
| `detail_analysis.ai_draft` | `boolean` | 是 | 恒为 `true`（数据层标记 AI 初稿） |

### 严禁输出的禁用字段（ADR-0002）

严禁在 JSON 任意层级出现以下全文字段（大小写或驼峰变体均禁止）：
`raw_text`、`full_text`、`html_content`、`body_html`、`raw_html`、`full_content`、`article_body`。

### 返回 JSON 模板

```json
{
  "summary": "20-160字报刊电头导语（主体+时间+动作结果）",
  "practice_impact_brief": "10-60字适合分享卡片转发的一句话律师实务金句",
  "practice_impact_is_ai_draft": true,
  "fact_tier": "confirmed_fact",
  "unverified": false,
  "headline": false,
  "review_status": "pending_review",
  "detail_analysis": {
    "key_points": [
      "6-12字核心结论短句。唯一长句自然融入Stage 1原文短引文与一手数据。1-2句利落短句解析传导逻辑。"
    ],
    "evidence_quotes": [
      {
        "text": "8-150字逐字短引文（直接复用Stage 1）",
        "locator": "出处定位"
      }
    ],
    "legal_commentary": "200-400字律师实务备忘录风纯净评述：结论先行，给出2-3个可执行排查动作或合同条款建议，尾句点明适用边界，不含AI初稿前后缀。",
    "ai_draft": true
  }
}
```
