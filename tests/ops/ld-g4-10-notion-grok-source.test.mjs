import test from "node:test";
import assert from "node:assert/strict";

import {
  fetchNotionGrokSource,
  mapNotionCategory,
  parseNotionBlocks,
  selectExternalOriginUrl,
} from "../../src/collectors/shared/adapters-notion.mjs";
import { validateBySchemaName } from "../../src/contracts/validate.mjs";

const NOTION_SOURCE = {
  source_id: "notion-grok-radar",
  region: "global",
  name: "Notion X-Studio.ai（Grok AI 每日雷达）",
  source_type: "authoritative_media",
  fetch_mode: "json_api",
  entry_url: "https://api.notion.com/v1/databases",
  expected_domain: "api.notion.com",
  authority_tier: "T3",
  high_risk_default: false,
  discovery_only: false,
  status: "active",
};

test("LD-G4-10 (1): 未配置 NOTION_API_KEY 或 NOTION_DATABASE_ID 时安全跳过且零网络请求", async () => {
  let called = 0;
  const mockFetch = async () => {
    called += 1;
    throw new Error("should not be called");
  };

  const res = await fetchNotionGrokSource(NOTION_SOURCE, {
    env: {},
    fetchImpl: mockFetch,
    nowIso: "2026-12-12T00:00:00.000Z",
  });

  assert.equal(res.status, "skipped");
  assert.equal(res.items.length, 0);
  assert.equal(called, 0);
});

test("LD-G4-10 (2): 强制提取外部 https:// 原链，严禁泄露 app.notion.com / localhost / aihot.news", () => {
  assert.equal(
    selectExternalOriginUrl([
      "https://app.notion.com/p/43380463bbb48114a687d4f4fe3f5393",
      "https://www.notion.so/my-private-page",
      "https://aihot.news/items/123",
      "http://insecure.example.com/post",
      "https://localhost:3000/test",
    ]),
    null,
  );

  assert.equal(
    selectExternalOriginUrl([
      "https://app.notion.com/p/private",
      "https://x.com/wilming/status/2131129163897786647",
    ]),
    "https://x.com/wilming/status/2131129163897786647",
  );
});

test("LD-G4-10 (3): 解析 Notion 块内容时剔除【下一步 prompt】并正确映射五维栏目", () => {
  const parsed = parseNotionBlocks([
    { type: "heading_2", heading_2: { rich_text: [{ plain_text: "热点摘要" }] } },
    { type: "paragraph", paragraph: { rich_text: [{ plain_text: "多国边检系统疑似 Vibe Coding 引发数据泄露。" }] } },
    { type: "heading_2", heading_2: { rich_text: [{ plain_text: "原始出处" }] } },
    {
      type: "paragraph",
      paragraph: {
        rich_text: [
          { plain_text: "关键账号：@wilming 推文链接：" },
          { plain_text: "https://x.com/wilming/status/2131129163897786647", href: "https://x.com/wilming/status/2131129163897786647" },
        ],
      },
    },
    { type: "heading_2", heading_2: { rich_text: [{ plain_text: "我的切入角度" }] } },
    { type: "paragraph", paragraph: { rich_text: [{ plain_text: "法务视角：关键基础设施使用未经审计 AI 代码的合规与责任风险。" }] } },
    { type: "heading_2", heading_2: { rich_text: [{ plain_text: "【下一步·评论区创作角度 prompt】" }] } },
    { type: "paragraph", paragraph: { rich_text: [{ plain_text: "请帮我从评论区找 10-20 条有效点评" }] } },
  ]);

  assert.equal(parsed.originUrls[0], "https://x.com/wilming/status/2131129163897786647");
  assert.ok(parsed.sections.summary[0].includes("数据泄露"));
  assert.ok(parsed.sections.angle[0].includes("法务视角"));
  assert.equal(
    JSON.stringify(parsed.sections).includes("评论区找 10-20 条"),
    false,
    "prompt 区块不得混入正文摘要",
  );

  assert.equal(
    mapNotionCategory({
      title: "多国边检系统数据泄露",
      columns: ["案例拆解", "法务SKills"],
      rawText: "法务视角：合规与责任风险",
    }),
    "监管与合规",
  );
  assert.equal(
    mapNotionCategory({
      title: "Anthropic 发布新推理模型架构",
      tags: ["Claude Code"],
      rawText: "新模型与 harness 编排架构升级",
    }),
    "模型与技术",
  );
});

test("LD-G4-10 (4): 端到端 Mock Notion API 拉取、过滤旧闻/非🤖/无外链条目并输出合规候选", async () => {
  const mockPages = [
    // Valid high-priority Grok item with external X URL
    {
      id: "page-valid-1",
      created_time: "2026-12-11T09:02:41.035Z",
      properties: {
        文章草稿: { type: "title", title: [{ plain_text: "🤖 多国边检系统被疑似 Vibe Coding 搞出数据泄露" }] },
        状态: { type: "select", select: { name: "💡 灵感库" } },
        优先级: { type: "select", select: { name: "🔴 高" } },
        "核心钩子/卖点": { type: "rich_text", rich_text: [{ plain_text: "关键基础设施 AI 生成代码缺乏安全审计引发合规风险。" }] },
        内容栏目: { type: "multi_select", multi_select: [{ name: "案例拆解" }, { name: "法务SKills" }] },
        "关键词/标签": { type: "multi_select", multi_select: [{ name: "Vibe Coding" }] },
      },
    },
    // Non-Grok manual note (no 🤖 prefix) -> must be skipped
    {
      id: "page-manual-2",
      created_time: "2026-12-11T10:00:00.000Z",
      properties: {
        文章草稿: { type: "title", title: [{ plain_text: "个人随笔：周复盘" }] },
        状态: { type: "select", select: { name: "💡 灵感库" } },
        优先级: { type: "select", select: { name: "🔴 高" } },
      },
    },
    // Grok item with NO external URL (only Notion link) -> must be skipped
    {
      id: "page-no-url-3",
      created_time: "2026-12-11T08:00:00.000Z",
      properties: {
        文章草稿: { type: "title", title: [{ plain_text: "🤖 某未附外链的 AI 传闻" }] },
        状态: { type: "select", select: { name: "💡 灵感库" } },
        优先级: { type: "select", select: { name: "🔴 高" } },
      },
    },
    // Stale Grok item (> 7 days old) -> must be skipped
    {
      id: "page-stale-4",
      created_time: "2026-11-20T08:00:00.000Z",
      properties: {
        文章草稿: { type: "title", title: [{ plain_text: "🤖 旧闻条目" }] },
        状态: { type: "select", select: { name: "💡 灵感库" } },
        优先级: { type: "select", select: { name: "🔴 高" } },
      },
    },
  ];

  const mockFetch = async (url) => {
    const u = String(url);
    if (u.includes("/databases/db-123/query")) {
      return new Response(JSON.stringify({ results: mockPages }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    if (u.includes("/blocks/page-valid-1/children")) {
      return new Response(
        JSON.stringify({
          results: [
            { type: "heading_2", heading_2: { rich_text: [{ plain_text: "热点摘要" }] } },
            { type: "paragraph", paragraph: { rich_text: [{ plain_text: "安全研究员发现多国边境系统存在未授权访问漏洞。" }] } },
            { type: "heading_2", heading_2: { rich_text: [{ plain_text: "原始出处" }] } },
            {
              type: "paragraph",
              paragraph: {
                rich_text: [
                  { plain_text: "关键账号：@wilming 推文链接：https://x.com/wilming/status/2131129163897786647" },
                ],
              },
            },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    if (u.includes("/blocks/page-no-url-3/children")) {
      return new Response(
        JSON.stringify({
          results: [
            {
              type: "paragraph",
              paragraph: { rich_text: [{ plain_text: "仅见内部笔记 https://app.notion.com/p/abc" }] },
            },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    return new Response("Not Found", { status: 404 });
  };

  const res = await fetchNotionGrokSource(NOTION_SOURCE, {
    env: {
      NOTION_API_KEY: "secret_test_token_never_logged",
      NOTION_DATABASE_ID: "db-123",
    },
    fetchImpl: mockFetch,
    nowIso: "2026-12-12T00:17:00.000Z",
    maxAgeDays: 7,
  });

  assert.equal(res.status, "ok");
  assert.equal(res.items.length, 1);
  assert.match(res.error_message || "", /1 Notion Grok item\(s\) skipped/);

  const item = res.items[0];
  assert.equal(item.source_id, "notion-grok-radar");
  assert.equal(item.discovered_via, "notion-grok-radar");
  assert.equal(item.source_url, "https://x.com/wilming/status/2131129163897786647");
  assert.equal(item.title, "多国边检系统被疑似 Vibe Coding 搞出数据泄露");
  assert.equal(item.category_override, "监管与合规");
  assert.equal(item.origin_source_name, "X/@wilming (Notion Grok 雷达)");

  // Verify mapped candidate complies with #39 candidate-item schema
  const candidate = {
    id: "global-notion-grok-radar-abc1234567",
    region: "global",
    source_id: item.source_id,
    discovered_via: item.discovered_via,
    source_name: item.origin_source_name,
    source_domain: "x.com",
    source_url: item.source_url,
    published_at: item.published_at,
    collected_at: "2026-12-12T00:17:00.000Z",
    category: item.category_override,
    title: item.title,
    summary: "安全研究员发现多国边境系统存在未授权访问漏洞，引发关键基础设施使用 AI 生成代码的合规与责任讨论。",
    practice_impact_brief: "法务团队应审查 AI 生成代码在关键业务系统中的安全审计义务。",
    practice_impact_is_ai_draft: true,
    fact_tier: "market_opinion",
    unverified: true,
    needs_human_check: true,
    high_risk_legal: false,
    headline: false,
    review_status: "pending_review",
  };
  const check = validateBySchemaName("candidate-item", candidate);
  assert.equal(check.valid, true, JSON.stringify(check.errors));
});
