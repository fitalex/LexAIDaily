# Engineering Spec: 详情阅读页划词高亮与计数功能（V1）

## Problem Statement

LexAIDaily 详情阅读页（Modal）已提供纯净的 V16 报刊阅读体验，但法律从业者在阅读监管新规、判例要点与实务评述时，缺少随手标记重点句段并回顾本篇已划重点数量的轻量工具。

## Solution

在保持零后端、零新增 npm 依赖与 V16 复古报刊视觉红线的前提下，为详情阅读页新增纯前端 **划词高亮（Text Highlight）** 与计数能力：访客可在正文阅读区选词并点击轻量浮条完成划线或复制，点击已有划线可取消或复制，本篇有效划线数低调展示于 `.modal-byline` 末尾，并基于标准 **文本锚点（Text Anchor）** 持久化于本机 `localStorage`。

## User Stories

1. 作为法律读者，我希望在详情页摘要、核心要点或深度评述中选中文字后，通过轻量浮条一键「划线」或「复制」，避免普通复制文本时误触划线。
2. 作为法律读者，我希望划线呈现与 V16 报刊一致的暖朱砂红淡底色 + 下划线风格，且不影响段首加粗锚点与正文排版。
3. 作为法律读者，我希望在标题下方 `.modal-byline` 末尾看到本篇已划线数量（无划线时不占位），方便快速掌握阅读标记进度。
4. 作为法律读者，我希望点击已有划线即可弹出「取消划线」或「复制」操作，且跨段选区或重叠选区能自然拆分/合并而不破坏页面。
5. 作为移动端（iOS Safari / 微信内置浏览器）读者，我希望长按选词时自定义操作浮条不会与系统原生拷贝菜单重叠遮挡。
6. 作为再次访问同一篇文章的读者，我希望刷新或重开弹窗后既有划线自动恢复；即便正文偶有微调，也能通过前后文锚点尽量找回，失效时静默跳过且计数准确。

## Implementation Decisions

- **模块划分**：
  - 新增 `web/highlights.mjs`：封装纯逻辑锚点构建、重叠/相邻区间合并、上下文回退定位、`localStorage` 容错读写，以及零 `innerHTML` 的安全 DOM 文本节点切分包裹与选区提取。
  - 修改 `web/render.mjs`：为 `.modal-summary`（`summary`）、`.modal-kp-para`（`kp-0`, `kp-1`, ...）、`.modal-commentary-para`（`commentary-0`）添加 `data-hl-block` 属性；在 `.modal-byline` 末尾新增默认隐藏的 `#modalHighlightCount` 计数占位。
  - 修改 `web/app.mjs`：在 `openModal` / `closeModal` 生命周期中挂载与清理划线状态、事件监听（桌面端 `mouseup`/`keyup` + 移动端防抖 `selectionchange`）及轻量操作浮条（`#hlToolbar`）。
  - 修改 `web/styles.css`：新增 `.modal-hl-mark`（暖朱砂红淡底色 + 下划线）、`.modal-hl-count` 与 `.hl-toolbar`（含移动端底部安全区避让样式）。
  - 修改 `scripts/web/build-web.mjs`：将 `highlights.mjs` 加入 `STATIC_WEB_FILES` 并在 Step 1b 中重写 `app.mjs` 内的 `?v=<hash>` 确定性防缓存参数。
- **数据契约（ADR-0005）**：
  - 存储键名：`lexaidaily:highlights:v1`，按 `${editionKey}::${itemId}` 索引，单篇上限 50 条。
  - 文本锚点结构：
    ```json
    {
      "id": "hl-kp-0-12-28",
      "blockId": "kp-0",
      "start": 12,
      "end": 28,
      "quote": "新规明确将远程云端训练纳入出口管制",
      "prefix": "算力跨境审查收紧。",
      "suffix": "，要求企业在开展跨"
    }
    ```
- **核心算法与边界规则**：
  - **可划线区域**：仅限带 `[data-hl-block]` 的正文三块区域；标题、`.modal-byline`、插画、底注及按钮区不触发浮条。
  - **跨段选区**：按涉及的合法 `[data-hl-block]` 段落自动拆分为独立划线落地，非正文区自动忽略。
  - **重叠与相邻合并**：同一 `blockId` 内满足 `next.start <= cur.end` 的区间自动合并为一条连续划线，保证 `<mark>` 永不嵌套。
  - **锚点容错与计数对齐**：优先按 `(start, end)` 与 `quote` 校验；若文本微调导致漂移，回退按 `quote` + 前后 12 字 `prefix`/`suffix` 匹配；仍无法匹配则静默跳过渲染，`.modal-byline` 计数严格等于实际渲染出的唯一有效划线数。
  - **防 XSS 与异常降级**：渲染全程通过 `TreeWalker` 遍历 `Text` 节点并 `splitText` + `document.createElement("mark")` 包裹，零 `innerHTML` 拼接；无痕模式或存储满时静默降级为当次会话内存态，不抛未捕获异常。

## Testing Decisions

- **测试接缝**：
  1. `web/highlights.mjs` 纯函数层（直接通过 Node `node:test` 测试）：锚点构造、重叠/相邻区间合并、单篇 50 条上限、偏移漂移上下文回退、失效锚点静默跳过、删除逻辑、`localStorage` 异常降级（`QuotaExceededError` / 损坏 JSON）。
  2. `web/render.mjs` 渲染层：验证 `data-hl-block` 覆盖三类正文段落、`.modal-byline` 包含 `#modalHighlightCount` 且保留原有防 XSS / D-019 红线。
  3. `scripts/web/build-web.mjs` 构建层：验证 `dist/highlights.mjs` 存在、`dist/app.mjs` 已注入 `highlights.mjs?v=<8位hash>` 且两次离线构建 SHA-256 100% 确定性一致。
- **既有回归套件**：补充至 `tests/web/web-site.test.mjs`，并全量运行 `TZ=Asia/Shanghai npm test`、`npm run test:cross`、`npm run validate:contracts`。

## Out of Scope

- 不引入 Cloudflare Pages Functions、KV/D1 后端存储或全站热门划线聚合（留作 V2，详见 ADR-0005）。
- 不改动已锁定的小红书 3:4 复古报刊剪报分享卡片结构（无二维码、仅插画 + 大标题 + 大摘要）。
- 不新增任何 npm 依赖，不改动页脚 `LEXAI DAILY© 2026` 与页眉右侧 `32×32px` 图标按钮布局。
- 不支持划线附加自由文本评论或跨设备同步。

## Further Notes

- 关联决策：`docs/adr/0005-detail-page-local-highlighting.md`、`GLOSSARY.md`（新增「划词高亮」「文本锚点」）。
- 本功能合入 `main` 并经人工验收后，继续推进 Gate 3 剩余收尾（`LD-G3-05` / `#76` 与 `LD-G3-07` / `#78` / `#70`）。
