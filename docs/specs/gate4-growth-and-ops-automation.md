# Gate 4 Engineering Specification: 用户增长、全链路运营自动化与商业化验证

- **Parent Issue**: #104
- **Status**: Approved for Implementation
- **Baseline**: `main` @ `a9ad2404ac7a49625d0ace25a234c16c0fceac0f`（Gate 0–Gate 3 全部验收通过）
- **Audit Authority**: Antigravity Hydrogen（Gate 4 独立审计）

## 0. Domain Context Pointers（开工与审计必查既有规范表）

任何新任务开工、写 Spec/Handoff 或 Hydrogen 审计前，按触发域必查对应既有规范，禁止重造轮子或偏离既定基线：

| 触发域 | 必查仓库规范路径 |
|---|---|
| 配图 / 封面 / 卡片 / 视觉 | `design/illustration-spec.md`（v3.0）、`design/ASSETS.md`（D-014）、`design/design-system.md` |
| 公众号排版 / 草稿箱 | `design/wechat/README.md`、`design/wechat/template.html`、`docs/adr/0007-wechat-draft-api-local-cli.md` |
| Web 路由 / 404 / 部署 / 埋点 | `docs/adr/0004-static-mvp-hosting-and-skill.md`、`docs/adr/0008-zero-backend-funnel-analytics.md`、`docs/ops/DEPLOY_AND_ROLLBACK.md` |
| 采集 / 合规 / 数据契约 | `docs/adr/0002-fact-tier-and-no-fulltext.md`、`docs/adr/0003-dual-track-regional-collection.md`、`schemas/candidate-item.schema.json` |
| 周度 Notebook / 深度产线 | `docs/adr/0006-weekly-notebook-url-sync.md`、`scripts/export/weekly-notebook-pack.mjs`、`data/notebook-picks.json` |

## 1. Problem Statement

Gate 3 验收上线了基础日更采集、自动部署与周度 Notebook 同步，但面向 Gate 4“用户增长与商业模式验证”，运营全链路仍存在四处关键断点：
1. **日更图文加工与公众号草稿断点**：每日 `06:00`（北京时间）生成 Draft PR 后缺少自动审校提醒，缺少网站单条资讯配图（须遵循 `design/illustration-spec.md` v3.0）、公众号每日封面图与爆款标题自动加工，且公众号仍靠手动复制排版，难以稳定命中 `08:30` 早报阅读档。
2. **周更双内容产线断点**：周度 Notebook 尚未接通「深度教程长文 → 视频号口播/分镜脚本 → 录制视频」单产线，小红书与抖音 P0 并行分发物料仍需人工二次拆解。
3. **跨端导流与漏斗度量断点**：Web 顶栏缺少社媒矩阵入口（`G3-O3`）及零 Cookie 渠道归因（Cloudflare Web Analytics + UTM），无法追踪公域→主阵地→私域转化。
4. **私域促活与商业验证断点**：缺少低频高质微信精准交流群 SOP 与物料脚本，尚未建立 100 人达标后切入二阶段付费会员微信群的可审计闭环。

## 2. Solution & Daily/Weekly Funnel Architecture

围绕转化漏斗设计单人可持续、零重后端、严守 Human-in-the-Loop 的全链路运营自动化路线：

1. **内容母本**：Web 知识库（沿用 `https://lexaidaily.pages.dev/`，暂缓自定义域名 `G3-O2`）+ 每周五 `22:00` 同步的周度 Gemini Notebook（`WeeklyContentPack`）。
2. **核心运营阵地（CoreOperatingHub：微信公众号 + 微信视频号）**：
   - **日更法律 AI 资讯（对齐 `07:30` 开机与 `08:30` 发布档）**：
     - `06:00`（GitHub Actions 云端）：自动采集开 Draft PR + `LD-G4-01` 发早间待审提醒邮件；
     - `07:30` Human 开电脑 → `07:35`（**Antigravity 本地定时任务 A**）：自动拉取当日 Draft PR → 严格按 `design/illustration-spec.md`（v3.0）为每条资讯生成配图（`21:9` WebP `≤120KB`，登记 `design/ASSETS.md`）+ 同风格公众号每日 `900×383` 封面图 + 3 个爆款标题备选 → 自动回写至当日 Draft PR 并在评论区贴出预览；
     - `07:40–08:05`（Human 终审，10–15 分钟）：审校内容、选定爆款标题与配图，点击 **Merge to `main`**（自动部署 Web）；
     - `08:10` 起至 `12:00` 每 15 分钟轮询（**Antigravity 本地定时任务 B**）：检测当日已合并 `main` 且未推送的期号 → 自动上传封面素材（`material/add_material`）并写入公众号草稿箱（`draft/add`，带幂等锁、**严禁自动群发**、`AppID`/`AppSecret` 开通前自动 `--dry-run`）；
     - `08:20–08:30`（Human 终审群发，2 分钟）：微信后台预览并群发（若某天未及时开机，支持开机补跑并降级至 `12:15` 午休档）。
   - **周度配图清理机制（每周五 `22:30`，接在 `22:00` Notebook 同步后）**：读取本周 `data/notebook-picks.json` 精选白名单，**仅保留精选沉淀资讯的配图**（及 5 张 `baseline-{category_slug}-v3.webp` 基准图），自动清理其余非精选历史资讯配图并同步清理/回退失效 `imageUrl` 引用（零 404 裂图、防仓库膨胀）。
   - **周更深度内容（固定周末 `20:00` 档）**：单产线串行生产 **WeeklyContentPack → 深度教程长文（人审定稿）→ 自动转换为视频号口播/分镜脚本 → 录制制作视频**，把事实与合规把关前置在文字层。
3. **公域分发渠道（DistributionChannel：小红书 + 抖音 P0 并行）**：小红书采取“周更深度必发 + 日更精选每周 2–3 次”，抖音专注复发周更视频成片；物料半自动生成、人工发布以规避平台自动化风控。
4. **两阶段私域社群（PrivateCommunity）与变现**：
   - **一阶段**：免费微信精准交流群，采用**低频高质**促活节奏（每周 1 次精选实操包 + 1 次实务答疑/下周选题征集，由脚本自动产出基础纯文本物料）。
   - **二阶段**：当免费精准群达 **100 人** 且稳定周更满 **4 周** 后，启动创始付费会员微信群（绑定周更深度教程实操包与月度实务答疑），并同步在公众号与 Web 预留高客单（律所 AI 内训/咨询）入口。

## 3. Glossary Additions（待同步并入根目录 `GLOSSARY.md`）

- **CoreOperatingHub（核心运营阵地）**：以 Web 知识库为内容母本、以微信公众号与微信视频号为核心的日更/周更主阵地。_Avoid_: 主平台、官方号
- **DistributionChannel（公域分发渠道）**：小红书与抖音等公域图文/短视频平台，负责二次分发并将流量导向 **CoreOperatingHub** 与 **PrivateCommunity**。_Avoid_: 矩阵号、辅助渠道
- **WeeklyContentPack（周度内容素材包）**：每周基于周度 Gemini Notebook 沉淀生成的结构化素材与初稿包，统一驱动深度教程长文与周更视频号脚本。
- **PrivateCommunity（两阶段私域社群）**：一阶段为低频高质免费微信精准交流群，二阶段为满 100 人后启动的付费会员微信群。

## 4. Team Ownership & Architecture Decisions

| 模块 / 任务 | 负责人 | 说明 |
|---|---|---|
| `LD-G4-01` 每日 06:00 Draft PR 邮件提醒 | Gemini Coordinator | 衔接 `07:30` 开机审校与 `08:30` 发布档 |
| `LD-G4-02` Antigravity 双段定时任务（`07:35` 按 v3.0 规范配图/封面/爆款标题 + `08:10` 推草稿箱）& 周度非精选配图清理 | Antigravity | 依据 ADR-0007 与 `design/illustration-spec.md` v3.0 |
| `LD-G4-03` Web 顶栏 `G3-O3` + v3.0 配图渲染/无图回退 + Analytics + UTM | Antigravity | 依据 ADR-0008，严守 Web/路由红线 |
| `LD-G4-04` 周更单产线（长文 → 视频脚本）CLI | Gemini Coordinator | 固定周末 `20:00` 档 |
| `LD-G4-05` 小红书 + 抖音 P0 并行分发物料 CLI | Gemini Coordinator | Blocked by `LD-G4-04` |
| `LD-G4-06` 一阶段微信群低频高质 SOP & 物料脚本 | Gemini Coordinator | Blocked by `LD-G4-04` |
| `LD-G4-07` 跨端转化漏斗周度复盘看板 | Gemini Coordinator | Blocked by `LD-G4-03`, `LD-G4-05`, `LD-G4-06` |
| `LD-G4-08` 100 人付费会员群与 Gate 4 终审验收 | Gemini Coordinator + Human | **Antigravity Hydrogen** 独立审计 |

*(注：DeepSeek Harness 暂不参与 Gate 4 项目执行。)*

- **关联 ADR**：
  - `docs/adr/0007-wechat-draft-api-local-cli.md`
  - `docs/adr/0008-zero-backend-funnel-analytics.md`

## 5. Testing Seams & Hard Constraints

- **Seam 1（CI 邮件提醒）**：环境变量注入 + `--dry-run` 渲染校验，失败不阻断 Draft PR 创建，日志零敏感泄露。
- **Seam 2（Antigravity 双段定时任务、微信草稿箱 API & 周度配图清理）**：校验 v3.0 Prompt 底座与 D-014 登记、可注入 HTTP client seam mock `stable_token` / `material/add_material` / `draft/add`（显式断言零群发调用与零新增 npm 依赖）、幂等锁、以及周度清理脚本白名单保留/非精选删除与引用回退单测。
- **Seam 3（静态构建与路由红线）**：复用 `ci.yml` 与 Web 回归套件，显式校验 `G3-O3`、UTM、v3.0 配图渲染/无图回退、`footer.colophon`、`dist/404.html` 禁令及小红书 3:4 卡片无二维码。
- **Seam 4（周度内容与分发契约）**：`node:test` 固定 fixture 校验「WeeklyContentPack → 长文 → 视频脚本 → 小红书/抖音/社群物料」输出契约。
- **硬约束**：冻结基线文件零修改（`README.md`、`ROADMAP.md`、`AGENTS.md`、`design/prototype/index.html`、`schemas/candidate-item.schema.json`）；未经 Human 授权严禁新增 npm 依赖；严禁存原文全文；严禁抓外链防盗链图；严禁自动合并或自动群发。

## 6. Out of Scope

- `G3-O2`（自定义域名切换，暂沿用 `lexaidaily.pages.dev`）。
- `G3-O1`（详情页划词高亮 KV/D1 全站聚合，延后至 P2）。
- 微信公众号自动群发接口与小红书/抖音自动化发布机器人。
- Issue `#5`（Agent Skill，保留 backlog）。
