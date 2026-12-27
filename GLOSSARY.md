# LexAIDaily（法律 AI 情报雷达）

LexAIDaily 是集独立 Web 情报底座、微信公众号每日固定栏目与深度选题引擎于一体的法律 AI 每日精选资讯中枢，覆盖 Gate 2–4 信息采集、事实分层、人工终审、双端结构化导出与跨端增长运营上下文。

## Language

**白名单信源（Whitelist Source）**:
经人工审批录入权威信源库的立法监管机构、法院、顶会论文、官方技术博客或权威科技媒体发布入口，优先采用 RSS/Atom 或公开静态公告页抓取。
_Avoid_: 全网爬虫源、任意网页、二手搬运号

**候选条目（Candidate Item）**:
采集管线从 **白名单信源** 抓取并经去重、五维初筛后产出的待审校资讯单元，尚未经过人工终审，不得直接对外发布。
_Avoid_: 已发布日报、正式文章

**本地私有缓存（Local Raw Cache）**:
仅存于本机或 CI 临时缓存 `.cache/raw/`（写死 `.gitignore` 且设置 7 天 TTL 自动清理）的抓取纯文本快照，仅供两阶段事实抽取、跨日去重、离线重跑与人工核验使用，**绝不进入公开仓库或对外发布**。
_Avoid_: 原文归档库、公开快照

**推断发布日（Inferred Publish Date）**:
当静态网页未检出明确发布时间时，由采集器以采集当日占位的临时日期属性（必联动 **未核实标记** `unverified: true`）；仅作数据契约必填兜底，在精选排序中必须置底降权（补位上限 ≤4 条），且严禁自动触发 **公众号深度选题池**。
_Avoid_: 真实发布日期、当日突发新闻

**精选初稿包（Curated Draft Bundle）**:
日更管线完成跨日历史去重、新鲜度过滤与两阶段 LLM 事实锚定后，随每日审校 Draft PR 一并提交的待审校候选精选集（`data/candidates/YYYY-MM-DD/curated-draft.json`，遵循 `daily-bundle` 契约、`meta.internal: true`、`review_status: "pending_review"`），完整保留 `detail_analysis` 与稳定 `cand-*` 条目 ID，供人工一键勾选定稿与 `07:35` 自动预配图消费，终审前绝不进入公开构建端点。
_Avoid_: 正式发布包、临时丢弃草稿

**事实层级（Fact Tier）**:
Gate 2 正式数据契约中的必填三选一枚举（`confirmed_fact` 已证实事实 / `official_data` 官方数据 / `market_opinion` 市场观点），用于强制隔离客观事实与市场观点。
_Avoid_: 信息类型、可信度打分

**未核实标记（Unverified Flag）**:
与 **事实层级** 配套的布尔兜底位（`unverified: true`）；凡无法核实发布机构、日期、版本或效力状态时必须置为 `true`，禁止 AI 强行归类为已证实事实。
_Avoid_: 待定、草稿标记

**实务影响锚点（Practice Impact Anchor）**:
面向法律从业者的一句话极简实务金句（10–60 字），用于公众号固定栏目预览与一键分享图片卡片；在 Web 详情页中不再单列独立底框，而是与 **详情页深度评述** 中的实务评述段首结论自然融合呈现。
_Avoid_: 法律意见、律师结论、AI 点评

**详情页深度评述（Detail Analysis）**:
Web 卡片详情页专属的结构化富内容（基于 **本地私有缓存** 完整正文经两阶段事实锚定生成），由 `key_points`（以 6–12 字核心短句领起、将原文短引文自然融入段落的报刊自然段）、`evidence_quotes`（数据层留存的 1–3 条逐字短引文，Web 端不单列成块）与纯净 `legal_commentary`（律师实务备忘录风，正文不硬嵌「【AI 初稿】」首尾套话）构成；合规提示统一由数据层 `ai_draft: true` 与 Web 详情页唯一底注呈现。
_Avoid_: 整篇转载、原文复制

**公众号深度选题池（WeChat Deep-Topic Pool）**:
由管线按可量化规则（≥2 家 **白名单信源** 交叉报道、已核实真实发布日期的高风险法律条目、或热度/争议度达阈值）自动沉淀的轻量 JSON/Markdown 队列，供人工勾选作为深度长文选题。
_Avoid_: 每日快讯库、全量热榜

**结构化日更数据包（Structured Daily Bundle）**:
通过人工终审后导出的标准 JSON 数据包，作为 Web 站点（预览层 + 详情层）、微信公众号固定栏目与后续 Agent Skill 的唯一共享事实源，仅含摘要、合规短引文、原创评述与一手原始链接，不含原文全文。
_Avoid_: 原文抓取备份、网页快照

**划词高亮（Text Highlight）**:
访客在 Web 详情阅读页正文区域（摘要、核心要点、深度评述）选中文字后创建的暖朱砂红高亮标记；V1 仅存于访客本机 `localStorage`，重叠或相邻选区自动合并为单条连续标记，计数与当前有效渲染条数严格对齐。
_Avoid_: 批注、评论、书签

**文本锚点（Text Anchor）**:
用于跨会话稳定还原 **划词高亮** 的轻量结构化定位契约，由段落标识（`blockId`）、字符偏移区间（`start`/`end`）、选中原文（`quote`）及前后各 12 字上下文（`prefix`/`suffix`）组成；正文微调时支持上下文回退定位，且天然兼容未来全站聚合升级。
_Avoid_: DOM 路径、XPath、字符索引

**周度深度选题素材库（Weekly Notebook Archive）**:
按 ISO 周独立创建的 Gemini Notebook（`LexAIDaily YYYY-Www 深度选题素材库`），于每周五 22:00（北京时间）自动收录「上周六至本周五」窗口内全部人工勾选头条（`headline: true`）与 **人工加餐清单** 的一手原始网页链接，支撑每周深度长文与视频创作。
_Avoid_: 全量原文库、年度大杂烩笔记本

**人工加餐清单（Notebook Picks）**:
仓库内独立维护的轻量白名单（`data/notebook-picks.json`），用于在不改动冻结数据契约 Schema 的前提下，按周登记非头条但值得深度创作的情报条目 ID（`item_ids`）与外部参考链接（`extra_urls`），供 **周度深度选题素材库** 自动合并去重同步。
_Avoid_: 候选池草稿、临时书签

**核心运营阵地（CoreOperatingHub）**:
以 Web 知识库为内容母本、以微信公众号与微信视频号为核心的日更/周更主阵地。
_Avoid_: 主平台、官方号

**公域分发渠道（DistributionChannel）**:
小红书与抖音等公域图文/短视频平台，负责二次分发并将流量导向 **核心运营阵地** 与 **两阶段私域社群**。
_Avoid_: 矩阵号、辅助渠道

**周度内容素材包（WeeklyContentPack）**:
每周基于 **周度深度选题素材库** 沉淀生成的结构化素材与初稿包，统一驱动深度教程长文与周更视频号脚本。
_Avoid_: 碎片草稿夹

**两阶段私域社群（PrivateCommunity）**:
一阶段为低频高质免费微信精准交流群，二阶段为满 100 人且稳定周更 4 周后启动的付费会员微信群。
_Avoid_: 泛流量水群

**社交账号雷达源（Social Account Radar Source）**:
以单条逻辑白名单入口（如 `fxembed-x-radar`）挂载独立精选账号清单（如 `data/sources/fxembed-x-handles.yaml`），通过免鉴权公开 API 按账号定时采集原创帖、长串文与文章的海外轨扩展信源；遵循单账号故障隔离与保守 `unverified: true` 兜底，不破坏主白名单合规哨兵配比。
_Avoid_: 全网社媒爬虫、关键词流监听

**混合溯源（Hybrid Provenance Trace）**:
社交信源采集时的两段式一手出处解析策略：当推文正文或 `facets` 包含非社交一手外链（官网博客、论文、监管文件）且可抓取时，优先回溯外链作为 `source_url` 并标记 `discovered_via`；当推文/长串文本身即为首发载体或外链受阻时，保留规范化 `x.com` 原帖链接作为 `source_url`，全文仅存 **本地私有缓存**。
_Avoid_: 强行转链、二手搬运

**X 串文展开器（X Thread Enricher）**:
复用 FxEmbed `/2/thread/{id}` 接口的共享正文补全能力，在 `notion-grok-radar` 或人工投喂队列遇到 `x.com/.../status/...` 链接时自动展开完整 Thread 正文写入 **本地私有缓存**，供 Stage-2 事实锚定与人工核验消费。
_Avoid_: 网页快照抓取、推文全文入库
