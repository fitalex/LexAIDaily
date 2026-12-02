# 复核与审计报告｜LD-G3-07（R1 独立审计）

- 类型：独立审计（R1）
- 出具者：Antigravity Hydrogen｜日期：2026-12-02
- 审计对象：[PR #98](https://github.com/fitalex/LexAIDaily/pull/98)（分支 `gemini/gate3-closeout-acceptance`）｜关联 Issue：[#78](https://github.com/fitalex/LexAIDaily/issues/78)（`LD-G3-07`）、[#76](https://github.com/fitalex/LexAIDaily/issues/76)（`LD-G3-05`）、[#70](https://github.com/fitalex/LexAIDaily/issues/70)（Parent Spec）｜基准 `origin/main` @ `93d067172ab4a076fd0c520be4e5b8b2ed792e50`；待审 HEAD `20c5ae0310f1fcbe45d9fd914817968644617f5b`
- 检查范围：检出 `gemini/gate3-closeout-acceptance`（`20c5ae0310f1fcbe45d9fd914817968644617f5b`），对照阅读 `ROADMAP.md`、`AGENTS.md`、`docs/audits/README.md`、`docs/audits/LD-G2-07-dsh-audit-r1.md` 及 PR #98 全部 3 份变更文件（`docs/coordination/GATE3_ACCEPTANCE.md`、`docs/ops/GATE3_E2E_DRILL.md`、`docs/coordination/STATUS.md`）；执行逐字转写脚本、相对链接脚本、冻结基线与 npm 依赖核查；实跑 `npm ci --ignore-scripts`、`TZ=Asia/Shanghai npm test`、`npm run validate:contracts`、`npm run test:cross`、`npm run build:web -- --public --skip-internal` 与 `skills/lexaidaily/scripts/query.mjs`；核查 GitHub Issues（`#49`、`#70`–`#78`）、PRs（`#74`、`#79`–`#98`）与 Actions 记录；对生产站点 `https://lexaidaily.pages.dev/` 发起真实 HTTP 请求探针。
- 未检查项：未传入真实 `DEEPSEEK_API_KEY` / `OPENAI_API_KEY` 执行在线 LLM 调用；未登录微信公众平台后台真机粘贴或使用手机真机交互验证；未查看私有 Cloudflare Dashboard 内部配置及 Gemini Notebook 私有工作区。
- 结论：**`REVISE`（需修改）**。PR #98 的文件边界、逐字转写、冻结基线、零新增依赖及未代签红线均符合要求，但线上生产环境实测 `/d/2026-11-29` 返回 `HTTP 404`（直接阻断 `ROADMAP.md` Gate 3 A2 与微信「阅读原文」跨端闭环），且 Gate 3 独立审计归档缺失、`LD-G3-05` 审校耗时记录缺失及 `GATE3_ACCEPTANCE.md` 第五节/回归总数未同步，暂不满足放行条件。

---

## 一、DoD 逐项核对

| 序号 | 核查项 | 结果 | 证据 |
|---|---|---|---|
| D01 | PR #98 变更边界与冻结基线零修改 | **达成** | `git diff --name-status 93d0671..20c5ae0` 仅含 `A docs/coordination/GATE3_ACCEPTANCE.md`、`M docs/coordination/STATUS.md`、`A docs/ops/GATE3_E2E_DRILL.md`；5 份冻结文件（`README.md`、`ROADMAP.md`、`AGENTS.md`、`design/prototype/index.html`、`schemas/candidate-item.schema.json`）在 `b037fc3..20c5ae0` 全程零 diff。 |
| D02 | `GATE3_ACCEPTANCE.md` T1–T4 与 A1–A4 逐字转写 `ROADMAP.md` Gate 3 原文 | **达成** | 8/8 严格字符串比对 `EXACT`（仅去除原文序号 `1.`–`4.` 并由行号 `T1–T4` / `A1–A4` 承载，正文无增删、降标或改写）。 |
| D03 | PR #98 变更文件内相对链接 0 断链 | **达成** | 实测 `GATE3_ACCEPTANCE.md` 31 条相对链接、`STATUS.md` 25 条相对链接、`GATE3_E2E_DRILL.md` 0 条相对链接，全部 0 断链。 |
| D04 | 零新增 npm 依赖与 `THIRD_PARTY_NOTICES.md` 一致 | **达成** | `package.json` 仅含既有的 8 个直接依赖（无 `devDependencies`/`optionalDependencies`），`package-lock.json` 维持 71 个总包，`npm ci --ignore-scripts` 安装 71 packages 且与 `THIRD_PARTY_NOTICES.md` 对齐。 |
| D05 | 本地基线测试、交叉测试与契约校验复跑通过 | **达成（报告计数待同步）** | 待审 HEAD 实跑：`TZ=Asia/Shanghai npm test` **66/66**、`npm run test:cross` **13/13**、`npm run validate:contracts` **`valid: true, filesChecked: 9`**、`npm run build:web -- --public --skip-internal --web-base-url https://lexaidaily.pages.dev` 通过（`editions=1`）。但 `GATE3_ACCEPTANCE.md` 未同步 `66/66` 与 `filesChecked: 9`（见 `ST02`）。 |
| D06 | 生产站点公开访问、`/api/v1/`、真实 HTTP 404 及 `/d/*` 深链核验 | **未达成（S1 阻断）** | 实测 `/`（200）、`/api/v1/approved-index.json`（200）、`/api/v1/editions/2026-11-29.json`（200）、`/api/v1/editions/2099-01-01.json`（404）与 Skill 远程查询均正常；但 **`/d/2026-11-29` 实测返回 `HTTP/2 404`（`web/404.html`）**，与 `A2` 及文档声称的 HTTP 200 回退不符（见 `SP01`）。 |
| D07 | `docs/ops/GATE3_E2E_DRILL.md` 与 `STATUS.md`、GitHub PR/Issue 一致性及审计归档 | **未达成（S2 重要）** | PR `#74`、`#79`–`#86`、`#88`–`#97` 均 `MERGED` 且 commit SHA 准确；Issue `#71`–`#73`、`#75`、`#77`、`#49` 已 `CLOSED`，`#70`、`#76`、`#78` 为 `OPEN`；`2026-11-29` `cn-meta.json`（10/11）与 `global-meta.json`（13/14）指标一致。但 Gate 3 无 `docs/audits/` 归档与 `docs/audits/README.md` 登记（`ST01`），且 `GATE3_E2E_DRILL.md` 缺审校计时耗时（`SP02`）。 |
| D08 | 严禁 AI 代签 `GATE3_ACCEPTANCE.md` 第五节与直接合并 PR #98 | **达成** | 第五节 4 项 `[ ]` 全部留空，签署人/日期/评论编号未代填；PR #98 保持 `OPEN` 未合并（注：第 52 行选项文字需按最新派发更新，见 `ST02`）。 |

---

## 二、双轴发现（分轴报告，不跨轴合并重排）

### 2.1 Standards 轴（仓库规范违背 & 工程基线）

| 编号 | 级别 | 类型 | 位置 | 问题与依据 | 建议 |
|---|---|---|---|---|---|
| ST01 | **S2 重要** | 规范违背 | `docs/audits/README.md`（PR #98 未改）、`docs/coordination/GATE3_ACCEPTANCE.md:30-37` | 违反 `AGENTS.md` 6.1(d)、6.2 及 Issue `#78` AC #2。`AGENTS.md` 6.2 规定审计意见须原样归档至 `docs/audits/`、由协调者核对 Git blob SHA 记入 `docs/audits/README.md`，且“无法核对的审计意见不得作为通过依据”。目前仓库 `docs/audits/` 下 **0 份 Gate 3 审计文件**，`docs/audits/README.md` 停留在 `LD-G2-07`；`GATE3_ACCEPTANCE.md` 第 30、32、33 行将 `LD-G3-01`（PR `#79`）、`LD-G3-03`（PR `#82`）、`LD-G3-04`（PR `#81`）写作“DSH R1 审计后整改闭环”，但 PR `#79`/`#80` 评论数为 0，PR `#81`/`#82` 仅有 Owner 回应评论而无 DSH 审计原文、被审 SHA 与 blob SHA；`LD-G3-02`（PR `#80`，Gemini 为 Owner）及增量 PR `#96`/`#97` 亦无审计归档或 Human 书面豁免记录。 | 将已有 DSH 审计原文（含各轮次）补档至 `docs/audits/` 并在 `docs/audits/README.md` 登记 Git blob SHA（同时登记本轮 `LD-G3-07-hydrogen-audit-r1.md`）；若部分历史审计原文无法补齐，须在 `GATE3_ACCEPTANCE.md` 明确列为待 Human 书面豁免项，不得在无归档件的情况下按已核对闭环引用。 |
| ST02 | **S2 重要** | 规范违背 / 状态滞后 | `docs/coordination/GATE3_ACCEPTANCE.md:36,52`、`docs/coordination/STATUS.md:47` | 1. PR #98 评论 `#7331247592` 中 Human 已将 `LD-G3-07` 独立审计明确派发给 **Antigravity Hydrogen**，但 `GATE3_ACCEPTANCE.md:52` 仍写“豁免独立审计直接验收 / 交 DeepSeek Harness 执行 1 轮独立审计（请二选一）”，`STATUS.md:47` 仍写“待 Human 签署（及独立审计/豁免确认）”。<br>2. `GATE3_ACCEPTANCE.md:36` 仅记录 PR #96 时的 `npm test 62/62`，未记入当前 `main@93d0671` 合并 PR #97 后的全量回归计数（实测 `npm test` **66/66**、`test:cross` **13/13**、`validate:contracts` **`filesChecked: 9`**）。 | 随整改轮次更新 `GATE3_ACCEPTANCE.md:52` 与 `STATUS.md:47`，改为如实引用 Antigravity Hydrogen 审计归档与最终结论及 Git blob SHA，并在 `GATE3_ACCEPTANCE.md` 补充 `main@93d0671` 实测回归总数（`66/66`、`13/13`、`filesChecked: 9`）。 |
| ST03 | **S3 建议** | 规范违背 / 测试健壮性 | `GATE3_ACCEPTANCE.md` 第五节、`GATE3_E2E_DRILL.md:22`、`tests/web/web-site.test.mjs:240`、`web/render.mjs` | 1. `GATE3_ACCEPTANCE.md` 第五节缺少 `AGENTS.md` 第 11 节要求的“工作目标 / 工作链接 / 执行步骤”分项结构。<br>2. `GATE3_E2E_DRILL.md:22` 简写 `PR #86–#95` 易误指尚处 OPEN Draft 态的 PR `#87`（`daily/candidates-2026-11-30`），应写为 `PR #86 / #88–#95`。<br>3. `tests/web/web-site.test.mjs:240` 硬编码 `assert.equal(editionsIndex.recent_keys.length, 3)`，若将来清理 `2026-11-24..26.json` 内部样本且公开期次不足 3 期将触发失败。<br>4. `web/render.mjs` 按 `D-033`（PR `#90`）剥离正文 `【AI 初稿】` 并仅在弹窗底部展示统一合规提示，未逐条显式区分条目级 `ai_draft`（`skills/lexaidaily/scripts/query.mjs` 则完整逐条保留），建议 Human 确认 `D-033` 时一并确认。 | 按 `AGENTS.md` 第 11 节补全第五节指引；精确写作 `PR #86 / #88–#95`；后续将 `web-site.test.mjs:240` 改为 `>= 1` 或使用独立 fixture；由 Human 签署时确认弹窗合规展示口径。 |

### 2.2 Spec 轴（原 Issue / ROADMAP 遗漏、偏差与范围蔓延）

| 编号 | 级别 | 类型 | 位置 | 问题与原需求引用 | 建议 |
|---|---|---|---|---|---|
| SP01 | **S1 阻断** | 偏差（生产不可用） | 生产站点 `https://lexaidaily.pages.dev/d/2026-11-29`（涉及 `web/404.html`、`web/_redirects`、`GATE3_ACCEPTANCE.md` `A2`、`GATE3_E2E_DRILL.md` 第 3–4 环节、`DEPLOY_AND_ROLLBACK.md:37`） | 违反 `ROADMAP.md` Gate 3 验收标准 2（`A2`：“公众号固定栏目图文通过‘阅读原文’可准确跳转至对应日期或条目的 Web 详情页，实现外链一键查验”）及 `GATE3_ACCEPTANCE.md` `A2` 第 2 项（声称“`web/_redirects` 将 `/d/*` 精确回退至 `/index.html`（HTTP 200）”）。<br>**2026-12-02 实测生产环境**：`https://lexaidaily.pages.dev/d/2026-11-29`、`https://lexaidaily.pages.dev/d/2026-11-29/`、`https://lexaidaily.pages.dev/d/` 与 `https://lexaidaily.pages.dev/d/test` 均返回 **`HTTP/2 404`**（2503 字节 `web/404.html`，“未找到对应页面或期次数据”），同时 `/index.html` 返回 `HTTP/2 308` 重定向至 `/`。原因是 PR `#89`（`6dfb4b8`，在 PR `#85` 之后合入并随 `#94`–`#96` 部署上线）在根目录新增 `web/404.html`，按 Cloudflare Pages 规则关闭了默认 SPA 回退，而 `_redirects` 的 `/d/* /index.html 200` 在线上并未重写 `/d/*` 至首页。当前 `/api/v1/editions/2026-11-29.json` 与公众号导出的「阅读原文」链接 `https://lexaidaily.pages.dev/d/2026-11-29` 直接访问全部 404。 | 另开修复 PR 解决 Cloudflare Pages `/d/*` 路由与 `/api/v1/*` 404 共存问题（例如按 Cloudflare Pages Serving Pages 规范移除根目录 `web/404.html` 并改在 `/api/`、`/data/` 子目录作用域放置 `404.html`，或采用 Cloudflare Pages Functions `/functions/d/[[path]].js` 等经实测验证方案），合并部署后在线实测同时满足：`GET /d/2026-11-29` 返回 `HTTP 200`（首页 HTML 且可解析详情弹窗）**且** `GET /api/v1/editions/2099-01-01.json` 返回 `HTTP 404`；随后更新演练与验收文档并重审。 |
| SP02 | **S2 重要** | 遗漏 | `docs/ops/GATE3_E2E_DRILL.md` 第二、三节（关联 Issue `#76`） | Issue `#76`（`LD-G3-05`）What to build #2/#4 与 Acceptance Criteria #2 明确要求：“完成至少 1 轮真实 LLM API 在线采集 + Human **≤20 分钟人工审校计时**并留存记录”，并将“**耗时**、真机跳转结果、线上地址与截图/日志索引”归档至 `docs/ops/GATE3_E2E_DRILL.md`。现行 `GATE3_E2E_DRILL.md` 全文未记录任何人工审校耗时数字，亦未写明微信真机设备端别（iOS / Android）与 Actions 运行链接，却在第三节直接断言 `#76` 4 项验收标准全部满足。 | 在 `docs/ops/GATE3_E2E_DRILL.md` 如实补记 `2026-11-29` 审校耗时（如无精确计时留档，须如实写明“未记录精确分钟数，待 Human 确认是否满足 ≤20 分钟体验标准”）、真机端别及对应 `daily-collect.yml` / `deploy-web.yml` 运行链接。 |
| SP03 | **S3 建议** | 证据可溯源性 | `docs/coordination/GATE3_ACCEPTANCE.md:11,37`、`docs/ops/GATE3_E2E_DRILL.md:22-23` | PR `#85` 真机体验、PR `#97` 所载 `2026-W49` Gemini Notebook 建册 `ACTIVE` 与每周五定时任务状态在仓库中仅体现为文字转述，未附带公开可查的 Actions Run ID（如 `daily-collect.yml` Run `46266176227`/`46345111011`/`46626088044`、`deploy-web.yml` Run `46575609242`）或区分“仓库可核验记录 vs Human 线下自核项”。 | 在 `GATE3_E2E_DRILL.md` 补齐 GitHub Actions Run 链接，并明确标注微信真机与 Gemini Notebook 个人工作区由 Human 签署时自核。 |

---

## 三、证据与红线核验

- **命令与 CI 记录是否对应本次 commit**：是。PR #98 HEAD `20c5ae0310f1fcbe45d9fd914817968644617f5b` 的 GitHub Actions `CI`（Run `46608979969`）为 `SUCCESS`；本地于 `20c5ae0` 复跑结果如下：
  - `npm ci --ignore-scripts`：`added 71 packages`（0 errors）
  - `TZ=Asia/Shanghai npm test`：**66 pass / 0 fail / 0 skip**（含 `tests/export/weekly-notebook-pack.test.mjs` 新增 4 项单测）
  - `npm run test:cross`：**13 pass / 0 fail / 0 skip**（7 suites）
  - `npm run validate:contracts`：`{"valid":true,"trackedFiles":[],"filesChecked":9,"errors":[]}`
  - `npm run build:web -- --in-dir data/bundles --out-dir /tmp/lexai-audit-dist --public --skip-internal --web-base-url https://lexaidaily.pages.dev`：通过（`editions=1 | editionsIndexSha256=dc2fe191c568 | approvedIndexSha256=de1687c6557f`）
  - `node skills/lexaidaily/scripts/query.mjs latest --base-url https://lexaidaily.pages.dev --format markdown` & `search --q OpenAI --format json`：实测成功返回 `2026-11-29` 10 条已终审条目，保留一手 `https://` 链接、`AI 初稿` 与 `未核实` 标识。
- **生产站点 HTTP 探针实测（2026-12-02 09:05–09:09 CST）**：
  - `GET https://lexaidaily.pages.dev/` → `HTTP/2 200`（7380 bytes）
  - `GET https://lexaidaily.pages.dev/api/v1/approved-index.json` → `HTTP/2 200`（9683 bytes，`approved_only: true`，`recent_keys: ["2026-11-29"]`，`weekly_archive_keys: ["2026-W48"]`）
  - `GET https://lexaidaily.pages.dev/api/v1/editions/2026-11-29.json` → `HTTP/2 200`（28848 bytes，10 条全部 `review_status: "approved"`，`web_detail_url: "https://lexaidaily.pages.dev/d/2026-11-29"`）
  - `GET https://lexaidaily.pages.dev/api/v1/editions/2099-01-01.json` → `HTTP/2 404`（2503 bytes `404.html`）
  - `GET https://lexaidaily.pages.dev/d/2026-11-29` → **`HTTP/2 404`**（2503 bytes `404.html`）
  - `GET https://lexaidaily.pages.dev/d/2026-11-29/` → **`HTTP/2 404`**（2503 bytes `404.html`）
  - `GET https://lexaidaily.pages.dev/d/test` → **`HTTP/2 404`**（2503 bytes `404.html`）
  - `GET https://lexaidaily.pages.dev/index.html` → `HTTP/2 308`（`location: /`）
- **冻结基线、密钥、AI 初稿与代签核查**：5 份冻结文件零修改；未发现密钥入库；`GATE3_ACCEPTANCE.md` 第五节 4 项复选框均为 `[ ]`，未代签、未合并 PR #98。

---

## 四、建议结论与整改放行条件

- **单行汇总**：Standards 轴 `3` 项（最重：`ST01` / S2）｜Spec 轴 `3` 项（最重：`SP01` / S1）
- **裁决**：**`REVISE`（需修改）** —— 生产站 `/d/2026-11-29` 深链当前实测返回 HTTP 404（直接阻断 `A2` 微信「阅读原文」闭环），且 Gate 3 审计归档缺失、`LD-G3-05` 审校耗时记录缺失及 `GATE3_ACCEPTANCE.md` 第五节/回归总数未同步，暂不具备签收条件。

### 放行前必须完成事项（R2 增量复审条件）
1. **修复生产 `/d/*` 路由（`SP01` / S1）**：合并修复 PR 并触发部署至 `https://lexaidaily.pages.dev/`，确保 `GET /d/2026-11-29` 返回 `HTTP 200`（首页 HTML 且可解析详情弹窗），同时 `GET /api/v1/editions/2099-01-01.json` 保持真实 `HTTP 404`。
2. **补齐审计归档与索引（`ST01` / S2）**：将 Gate 3 既有独立审计文件（及本轮 `LD-G3-07-hydrogen-audit-r1.md`）归档至 `docs/audits/` 并在 `docs/audits/README.md` 登记 Git blob SHA；无法补档的历史审计须明确列入 `GATE3_ACCEPTANCE.md` 由 Human 书面决定是否豁免。
3. **补齐演练记录与验收文档同步（`SP02`、`ST02` / S2）**：在 `docs/ops/GATE3_E2E_DRILL.md` 如实补记审校耗时（或标注未计时待 Human 自核）、真机端别与 Actions Run ID；更新 `GATE3_ACCEPTANCE.md` 第五节审计主体、最新基线回归计数（`66/66`、`13/13`、`filesChecked: 9`）与 `STATUS.md`。

本意见只构成证据，不自动产生权限；PR #98 保持打开，合并与 Gate 3 最终验收决定属于 Human Maintainer。
