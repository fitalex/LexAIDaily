# LexAIDaily（法律 AI 情报雷达）

LexAIDaily 是集独立 Web 情报底座、微信公众号每日固定栏目与深度选题引擎于一体的法律 AI 每日精选资讯中枢，覆盖 Gate 2 信息采集、事实分层、人工终审与双端结构化导出，以及 Gate 3 独立 Web 静态发布与 Agent Skill 只读消费上下文。

## Language

**白名单信源（Whitelist Source）**:
经人工审批录入权威信源库的立法监管机构、法院、顶会论文、官方技术博客或权威科技媒体发布入口，优先采用 RSS/Atom 或公开静态公告页抓取。
_Avoid_: 全网爬虫源、任意网页、二手搬运号

**候选条目（Candidate Item）**:
采集管线从 **白名单信源** 抓取并经去重、五维初筛后产出的待审校资讯单元，尚未经过人工终审，不得直接对外发布。
_Avoid_: 已发布日报、正式文章

**本地私有缓存（Local Raw Cache）**:
仅存于本机 `.cache/raw/`（写死 `.gitignore` 且设置 7 天 TTL 自动清理）的抓取纯文本快照，仅供两阶段事实抽取、离线重跑与人工核验使用，**绝不进入公开仓库或对外发布**。
_Avoid_: 原文归档库、公开快照

**事实层级（Fact Tier）**:
Gate 2 正式数据契约中的必填三选一枚举（`confirmed_fact` 已证实事实 / `official_data` 官方数据 / `market_opinion` 市场观点），用于强制隔离客观事实与市场观点。
_Avoid_: 信息类型、可信度打分

**未核实标记（Unverified Flag）**:
与 **事实层级** 配套的布尔兜底位（`unverified: true`）；凡无法核实发布机构、日期、版本或效力状态时必须置为 `true`，禁止 AI 强行归类为已证实事实。
_Avoid_: 待定、草稿标记

**实务影响锚点（Practice Impact Anchor）**:
面向法律从业者的简明实务影响研判（预览层与公众号固定栏目保留 1 句极简版）；人工终审确认前必须标注「AI 初稿」，不得写成确定法律结论。
_Avoid_: 法律意见、律师结论、AI 点评

**详情页深度评述（Detail Analysis）**:
Web 卡片详情页专属的结构化富内容（基于 **本地私有缓存** 完整正文经两阶段事实锚定生成），包含核心事实要点、1–3 句合规短引文（`evidence_quotes`）与面向法律从业者的深度评述（`legal_commentary`）；人工终审确认前全块标注「AI 初稿」。
_Avoid_: 整篇转载、原文复制

**公众号深度选题池（WeChat Deep-Topic Pool）**:
由管线按可量化规则（≥2 家 **白名单信源** 交叉报道、命中高风险法律标签、或热度/争议度达阈值）自动沉淀的轻量 JSON/Markdown 队列，供人工勾选作为深度长文选题。
_Avoid_: 每日快讯库、全量热榜

**结构化日更数据包（Structured Daily Bundle）**:
通过人工终审后导出的标准 JSON 数据包，作为 Web 站点（预览层 + 详情层）、微信公众号固定栏目与后续 **LexAIDaily Skill** 的唯一共享事实源，仅含摘要、合规短引文、原创评述与一手原始链接，不含原文全文。
_Avoid_: 原文抓取备份、网页快照

**静态只读终审端点（Static Approved Endpoint）**:
随 Web 站静态构建同步发布的只读 JSON 接口（`/api/v1/approved-index.json` 与 `/api/v1/editions/YYYY-MM-DD.json`），仅包含 `review_status === "approved"` 的已终审条目与一手原链，严禁包含未审校草稿或原文全文，作为 **LexAIDaily Skill** 的唯一数据源。
_Avoid_: 动态后台接口、原始数据直出、全量草稿接口

**LexAIDaily Skill**:
面向外部 AI Agent（首发适配 Gemini / Claude Code）封装的标准化技能包（`skills/lexaidaily/SKILL.md` 及零依赖辅助脚本），通过消费 **静态只读终审端点** 提供每日精选、五维分类筛选、关键词检索与一手信源溯源，严格保留「AI 初稿」与 **未核实标记**。
_Avoid_: 全网爬虫插件、公众号自动群发机器人
