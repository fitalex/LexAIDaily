# ADR-0004：Gate 3 静态托管、零构建 Web 工程与只读终审 Skill 架构

- **状态**：Proposed（待 Human 合并确认）
- **日期**：2026-11-28
- **关联 Spec**：[#70](https://github.com/fitalex/LexAIDaily/issues/70)（`[Spec] Gate 3：MVP 开发与双端上线`）

## 背景与权衡

Gate 1（复古报刊风 V16 纯静态原型）与 Gate 2（双轨采集、两阶段事实锚定与双端导出）已验收通过，Gate 3 需在保持低运维、零未授权依赖与严守「仅暴露已终审内容、零原文全文」红线的前提下，完成独立 Web 上线、微信「阅读原文」跨端闭环、日常自动化生产与 Agent Skill 封装。

## 决策

1. **Cloudflare Pages 托管与深链路由**：独立 Web 资讯站托管于 Cloudflare Pages（MVP 阶段先用 `*.pages.dev` 跑通上线与微信真机验收，通过 `LEXAI_WEB_BASE_URL` 配置支持零代码切换自定义域名）；统一详情页路由为 `/d/YYYY-MM-DD#item-id`，承接公众号「阅读原文」精准跳转。
2. **零构建极简静态 Web 工程（不引入框架与 Canvas UI）**：基于 V16 原型拆分为 `web/` 纯静态目录与原生 ES Modules，直接消费 `editions-index.json` 与单日 JSON；**不引入 Astro/Vite 等前端构建框架，Gate 3 暂不启用存在 Commons Clause 再分发审计风险的 `Canvas UI`（D-018）**，保持 Gate 3 零新增 npm 第三方依赖。
3. **GitHub Actions 统一承载 CI、每日 Draft PR 与自动部署**：补齐 `.github/workflows/ci.yml`（PR 回归）；每日定时触发 `npm run daily` 自动创建 Draft PR 供人工按 SOP 审校（严禁自动合并或自动标 `approved`）；合并 `main` 后自动执行公开导出并部署至 Cloudflare Pages。在取得书面许可前，**线上公开链路默认关闭 `aihot-news-discovery`**。
4. **静态只读终审端点 + 通用 `SKILL.md` 技能包**：随 Web 构建同步发布 `/api/v1/approved-index.json` 与 `/api/v1/editions/YYYY-MM-DD.json`，在构建期强制过滤 `review_status === "approved"` 并通过零全文字段校验；封装零依赖 `skills/lexaidaily/SKILL.md` 首发适配 Gemini / Claude Code，而非维护额外后端或 MCP Server 进程。

## 后果

- **收益**：零后端服务器运维成本、零新增第三方许可审计负担、构建期静态隔离从架构上杜绝未终审草稿或原文全文外泄，且支持 Cloudflare Pages 一键回滚与 `git revert` 双重应急恢复。
- **代价与演进边界**：跨期关键词检索在客户端基于静态索引执行（满足近 3 日 + 按周精选归档体量）；若 Gate 4 进入用户账号、付费订阅或海量全文检索阶段，可再引入独立后端或框架升级，不影响现有静态数据契约。
