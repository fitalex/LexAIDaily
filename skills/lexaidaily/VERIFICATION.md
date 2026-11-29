# LexAIDaily Skill 端到端验证记录（LD-G3-04｜Issue #73 DoD #4）

- **验证日期**：2026-11-29
- **验证环境**：Gemini Agent（macOS / Node.js v24.16.0 / 离线本地导出 `/api/v1/` 静态只读终审端点）
- **被测组件**：`skills/lexaidaily/SKILL.md` + `skills/lexaidaily/scripts/query.mjs`

## 1. 静态只读终审端点准备

基于仓库 3 期真实终审数据包（`data/bundles/2026-11-24.json`、`2026-11-25.json`、`2026-11-26.json`）导出 `/api/v1/`：

```bash
TMP_OUT=$(mktemp -d /tmp/lexai-gemini-e2e-XXXXXX)
node src/export/dual-export.mjs --in-dir data/bundles --out-dir "$TMP_OUT" --approved-only --web-base-url https://lexaidaily.pages.dev
```

输出：

```text
[export:dual] exported=3 editions | webIndexSha256=7f87a4d52707 | apiIndexSha256=3a0896cffd67
```

## 2. 真实端到端调用 #1：`latest --format markdown`

```bash
node skills/lexaidaily/scripts/query.mjs latest --local-dir "$TMP_OUT" --format markdown
```

实测节选（exit=0）：

```markdown
## LexAIDaily 2026-11-26（第 003 期）
本期聚焦最高法《关于依法审理涉人工智能纠纷案件的意见》与英国 ICO AI-assisted SARs 指引，同时涵盖 Legora 本体论法律检索、OpenAI Presence 企业护栏、君合“双备案”实务、NitiBench+ 时序基准与 AI Agent 民事归责研究。

### 最高法发布《关于依法审理涉人工智能纠纷案件的意见》，明确涉 AI 知识产权审理导向
- **标识**：头条 · 判例与学术 · 官方数据 · 效力状态：guidance
- **摘要**：最高人民法院于 2026 年 9 月 7 日发布《关于依法审理涉人工智能纠纷案件的意见》，专节要求依法妥善审理涉人工智能知识产权纠纷案件，统筹保护创新与防范风险。
- **实务影响**：诉讼与知产律师办理涉 AI 纠纷案件时，须对照最高法最新意见校准裁判口径与举证重点。
- **一手信源**：[最高人民法院权威发布（合规哨兵）](https://www.court.gov.cn/zixun/xiangqing/511101.html)（2026-09-07）
- **Web 详情页**：<https://lexaidaily.pages.dev/d/2026-11-26#trial-20261126-01>

### 英国 ICO 发布 AI 生成数据主体访问请求（AI-assisted SARs）处理指引
- **标识**：监管与合规 · 官方数据 · AI 初稿 · 效力状态：guidance
- **实务影响（AI 初稿）**：涉 UK GDPR 数据合规团队应更新 SAR 受理 SOP，用好澄清暂停计时与身份核验机制。
- **一手信源**：[英国信息专员办公室 (UK ICO｜合规哨兵)](https://ico.org.uk/about-the-ico/media-centre/news-and-blogs/2026/11/subject-access-requests-generated-by-artificial-intelligence/)（2026-11-11）
- **Web 详情页**：<https://lexaidaily.pages.dev/d/2026-11-26#trial-20261126-02>
```

## 3. 真实端到端调用 #2：`item --id trial-20261126-01 --format markdown`

```bash
node skills/lexaidaily/scripts/query.mjs item --id trial-20261126-01 --local-dir "$TMP_OUT" --format markdown
```

实测结果（exit=0）：准确返回该条目的 `source_url`、`web_item_url`、核心观点、原文短引文与法律实务深度评述。

## 4. 对抗探针 #3：SSRF 阻断验证

```bash
node skills/lexaidaily/scripts/query.mjs latest --base-url https://127.0.0.1 --timeout-ms 500
```

实测输出（exit=1，发起任何网络请求前即 fail-closed 拦截）：

```text
[lexaidaily-skill] 失败：--base-url 禁止使用裸 IP 地址（127.0.0.1）：https://127.0.0.1
```

## 5. 全量回归验证

- `TZ=Asia/Shanghai npm test`：**52/52** 通过（零新增 npm 依赖）
- `npm run test:cross`：**7/7** 通过
- `npm run validate:contracts`：`valid: true, filesChecked: 3`
