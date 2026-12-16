import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  extractFeishuRecordFields,
  fetchFeishuDoubaoSource,
  mapFeishuCategory,
  selectFeishuExternalOriginUrl,
} from "../../src/collectors/shared/adapters-feishu.mjs";
import { ingestFeishuWebhookPayload } from "../../scripts/ops/feishu-intake.mjs";
import { validateBySchemaName } from "../../src/contracts/validate.mjs";

const FEISHU_SOURCE = {
  source_id: "feishu-doubao-radar",
  region: "cn",
  name: "飞书多维表格（豆包小豆每日雷达）",
  source_type: "authoritative_media",
  fetch_mode: "json_api",
  entry_url: "https://open.feishu.cn/open-apis/bitable/v1/apps",
  expected_domain: "open.feishu.cn",
  authority_tier: "T3",
  high_risk_default: false,
  discovery_only: false,
  status: "active",
};

const VALID_ENV = {
  FEISHU_APP_ID: "cli_test_app",
  FEISHU_APP_SECRET: "secret_test_123",
  FEISHU_BITABLE_APP_TOKEN: "bascnTestAppToken",
  FEISHU_BITABLE_TABLE_ID: "tblTestTableId",
};

function makeJsonResponse(bodyObj, status = 200) {
  const payload = JSON.stringify(bodyObj);
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers({ "content-type": "application/json; charset=utf-8" }),
    arrayBuffer: async () => new TextEncoder().encode(payload).buffer,
  };
}

test("LD-G4-11 (1): 未配置 FEISHU_* 环境变量或离线模式时安全跳过且零网络请求", async () => {
  let called = 0;
  const mockFetch = async () => {
    called += 1;
    throw new Error("should not be called");
  };

  const missingEnvRes = await fetchFeishuDoubaoSource(FEISHU_SOURCE, {
    env: { FEISHU_APP_ID: "cli_only" },
    fetchImpl: mockFetch,
    nowIso: "2026-12-16T04:00:00.000Z",
  });
  assert.equal(missingEnvRes.status, "skipped");
  assert.equal(missingEnvRes.items.length, 0);
  assert.equal(called, 0);

  const offlineRes = await fetchFeishuDoubaoSource(FEISHU_SOURCE, {
    env: VALID_ENV,
    offline: true,
    fetchImpl: mockFetch,
    nowIso: "2026-12-16T04:00:00.000Z",
  });
  assert.equal(offlineRes.status, "skipped");
  assert.equal(offlineRes.items.length, 0);
  assert.equal(called, 0);
});

test("LD-G4-11 (2): 强制提取外部 https:// 原链，严禁泄露 feishu.cn / larksuite.com / doubao.com / aihot.news", () => {
  assert.equal(
    selectFeishuExternalOriginUrl([
      "https://my.feishu.cn/base/bascn123456?table=tbl123",
      "https://xxx.larksuite.com/docx/abc",
      "https://xxx.larkoffice.com/wiki/def",
      "https://www.doubao.com/chat/999",
      "https://aihot.news/items/123",
      "http://insecure.example.com/news",
      "https://127.0.0.1/internal",
    ]),
    null,
  );

  assert.equal(
    selectFeishuExternalOriginUrl([
      "https://my.feishu.cn/base/bascn123456",
      "https://www.court.gov.cn/fabu/xiangqing/456789.html。",
    ]),
    "https://www.court.gov.cn/fabu/xiangqing/456789.html",
  );
});

test("LD-G4-11 (3): 兼容飞书多维表格超链接对象、富文本数组、时间戳与五维栏目映射", () => {
  const parsed = extractFeishuRecordFields({
    record_id: "rec001",
    created_time: 1797350400000,
    fields: {
      标题: [{ text: "最高法发布涉生成式 AI 著作权典型案例", type: "text" }],
      原始链接: {
        text: "最高人民法院官网原文",
        link: "https://www.court.gov.cn/zixun/xiangqing/998877.html",
      },
      摘要: [{ text: "明确训练数据合法来源抗辩的举证责任边界。", type: "text" }],
      实务影响: "企业法务审查模型供应商协议需补齐数据合规保证条款。",
      来源: "最高人民法院",
      分类: ["判例与学术"],
      发布日期: "2026-12-15",
    },
  });

  assert.equal(parsed.recordId, "rec001");
  assert.equal(parsed.title, "最高法发布涉生成式 AI 著作权典型案例");
  assert.equal(parsed.primaryUrls[0], "https://www.court.gov.cn/zixun/xiangqing/998877.html");
  assert.equal(parsed.originName, "最高人民法院");
  assert.equal(parsed.publishedIso, "2026-12-15T00:00:00.000Z");

  assert.equal(
    mapFeishuCategory({
      title: parsed.title,
      categories: parsed.categories,
      rawText: parsed.summary,
    }),
    "判例与学术",
  );
  assert.equal(
    mapFeishuCategory({
      title: "北大法宝发布合同审查 MCP 插件",
      categories: [],
      rawText: "支持律所一键接入工作流提效",
    }),
    "实务与工具",
  );
  assert.equal(
    mapFeishuCategory({
      title: "某 AI 法律科技公司完成 B 轮融资",
      categories: [],
      rawText: "估值超 3 亿美元",
    }),
    "行业与资本",
  );
});

test("LD-G4-11 (4): 端到端 Mock 飞书认证与分页查询，过滤旧闻/已忽略/无外链条目并输出合规候选", async () => {
  const calls = [];
  const mockFetch = async (url, init) => {
    calls.push({ url, method: init?.method, body: init?.body });
    if (url.endsWith("/auth/v3/tenant_access_token/internal")) {
      return makeJsonResponse({
        code: 0,
        msg: "ok",
        tenant_access_token: "t-mock-token-001",
        expire: 7200,
      });
    }
    if (url.includes("/records/search")) {
      const reqBody = JSON.parse(init?.body || "{}");
      if (!reqBody.page_token) {
        return makeJsonResponse({
          code: 0,
          msg: "success",
          data: {
            has_more: true,
            page_token: "page_2_tok",
            items: [
              // 1. Valid fresh item with Hyperlink field
              {
                record_id: "recValid1",
                fields: {
                  标题: "阿里云通义法睿上线合同批注 Agent 工作流",
                  原始链接: {
                    text: "阿里云官方公告",
                    link: "https://help.aliyun.com/zh/farui/agent-workflow",
                  },
                  摘要: "支持批量审查采购与 NDA 合同并导出修订稿。",
                  实务影响: "中小律所与法务团队可直接复用标准风险清单。",
                  来源: "阿里云通义法睿",
                  发布日期: Date.parse("2026-12-15T08:00:00.000Z"),
                  状态: "待审",
                },
              },
              // 2. Skipped: only private feishu link, no external https URL
              {
                record_id: "recPrivateOnly",
                fields: {
                  标题: "只有飞书内链的草稿条目",
                  原始链接: "https://my.feishu.cn/docx/private123",
                  摘要: "无外部原链应当被跳过",
                  发布日期: "2026-12-15",
                },
              },
              // 3. Skipped: explicitly ignored status
              {
                record_id: "recIgnored",
                fields: {
                  标题: "已忽略的营销软文",
                  原始链接: "https://example.com/ad",
                  发布日期: "2026-12-15",
                  状态: "已忽略",
                },
              },
            ],
          },
        });
      }
      return makeJsonResponse({
        code: 0,
        msg: "success",
        data: {
          has_more: false,
          items: [
            // 4. Skipped: stale item (>7 days old)
            {
              record_id: "recOld",
              fields: {
                标题: "两周前的旧闻",
                原始链接: "https://example.com/old-news",
                发布日期: "2026-12-01",
              },
            },
            // 5. Valid fresh item with URL embedded inside summary fallback
            {
              record_id: "recValid2",
              fields: {
                资讯标题: "中央网信办发布人工智能标识办法配套指引",
                摘要: "详见官方全文 https://www.cac.gov.cn/2026-12/16/c_123456.htm",
                来源: "中央网信办",
                日期: "2026-12-16",
              },
            },
          ],
        },
      });
    }
    throw new Error(`Unexpected URL: ${url}`);
  };

  const res = await fetchFeishuDoubaoSource(FEISHU_SOURCE, {
    env: { ...VALID_ENV, FEISHU_BITABLE_VIEW_ID: "vewMain" },
    fetchImpl: mockFetch,
    nowIso: "2026-12-16T04:00:00.000Z",
    maxAgeDays: 7,
  });

  assert.equal(res.status, "ok");
  assert.equal(res.items.length, 2);
  assert.equal(calls.length, 3, "1 auth call + 2 paginated search calls");
  assert.ok(res.error_message?.includes("1 Feishu Doubao item(s) skipped"));

  // Sorted newest first: 2026-12-16 before 2026-12-15
  assert.equal(res.items[0].guid, "feishu-doubao:recValid2");
  assert.equal(res.items[0].source_url, "https://www.cac.gov.cn/2026-12/16/c_123456.htm");
  assert.equal(res.items[0].category_override, "监管与合规");

  assert.equal(res.items[1].guid, "feishu-doubao:recValid1");
  assert.equal(res.items[1].source_url, "https://help.aliyun.com/zh/farui/agent-workflow");
  assert.equal(res.items[1].origin_source_name, "阿里云通义法睿");
  assert.equal(res.items[1].category_override, "实务与工具");

  // Validate candidate schema compatibility (#39 candidate-item)
  for (const [idx, item] of res.items.entries()) {
    const check = validateBySchemaName("candidate-item", {
      id: `cn-feishu-doubao-radar-abc123456${idx}`,
      region: item.region,
      source_id: item.source_id,
      discovered_via: item.discovered_via,
      source_name: item.origin_source_name,
      source_domain: new URL(item.source_url).hostname,
      source_url: item.source_url,
      published_at: item.published_at,
      collected_at: "2026-12-16T04:00:00.000Z",
      category: item.category_override,
      title: item.title,
      summary: "豆包小豆飞书雷达监测到国内法律 AI 领域最新动态，相关机构已发布正式说明与实务指引。",
      practice_impact_brief: "法务与律师团队可结合一手原文评估对应工作流与合规要求。",
      practice_impact_is_ai_draft: true,
      fact_tier: "market_opinion",
      unverified: true,
      needs_human_check: true,
      high_risk_legal: false,
      headline: false,
      review_status: "pending_review",
    });
    assert.equal(check.valid, true, JSON.stringify(check.errors));
  }
});

test("LD-G4-11 (5): 飞书认证失败或接口异常时降级为 degraded 且不阻断主流程", async () => {
  const res = await fetchFeishuDoubaoSource(FEISHU_SOURCE, {
    env: VALID_ENV,
    fetchImpl: async () =>
      makeJsonResponse({
        code: 10003,
        msg: "invalid app_secret",
      }),
    nowIso: "2026-12-16T04:00:00.000Z",
  });

  assert.equal(res.status, "degraded");
  assert.equal(res.items.length, 0);
  assert.ok(res.error_message?.includes("10003"));
});

test("LD-G4-11 (6): Automation Webhook 落盘校验、去重、拦截飞书私链，并支持无 Open API 凭据直读", async () => {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), "lexai-feishu-intake-"));
  const intakePath = path.join(tmpDir, "feishu-doubao-intake.json");

  try {
    // 1. Valid record using real user Bitable column names
    const r1 = ingestFeishuWebhookPayload(
      {
        案例名称: "北京互联网法院 AI 短剧换脸撞脸纠纷案",
        争议要点: "未经授权使用他人肖像特征训练并生成 AI 短剧画面构成肖像权侵权。",
        普法提醒: "商业化 AI 视频生成平台应落实肖像权授权核验机制。",
        来源备注: "北京互联网法院官方澎湃号",
        原始来源链接: "https://www.thepaper.cn/newsDetail_forward_29000001",
      },
      { intakePath, nowIso: "2026-12-16T09:00:00.000Z" },
    );
    assert.equal(r1.accepted, 1);
    assert.equal(r1.total_stored, 1);

    // 2. Private Feishu URL is rejected
    const r2 = ingestFeishuWebhookPayload(
      {
        案例名称: "无外链草稿",
        原始来源链接: "https://my.feishu.cn/base/private",
      },
      { intakePath, nowIso: "2026-12-16T09:05:00.000Z" },
    );
    assert.equal(r2.accepted, 0);
    assert.equal(r2.skipped.length, 1);
    assert.equal(r2.total_stored, 1);

    // 3. Duplicate URL overwrites idempotently without growing total count
    const r3 = ingestFeishuWebhookPayload(
      {
        案例名称: "北京互联网法院 AI 短剧换脸撞脸纠纷案（更新）",
        争议要点: "补充一审判决要点。",
        原始来源链接: "https://www.thepaper.cn/newsDetail_forward_29000001",
      },
      { intakePath, nowIso: "2026-12-16T09:10:00.000Z" },
    );
    assert.equal(r3.accepted, 1);
    assert.equal(r3.total_stored, 1);

    // 4. Collector reads intake file cleanly even with zero Open API credentials
    const noCredsRes = await fetchFeishuDoubaoSource(FEISHU_SOURCE, {
      env: {},
      feishuIntakePath: intakePath,
      nowIso: "2026-12-16T10:00:00.000Z",
    });
    assert.equal(noCredsRes.status, "ok");
    assert.equal(noCredsRes.items.length, 1);
    assert.equal(
      noCredsRes.items[0].source_url,
      "https://www.thepaper.cn/newsDetail_forward_29000001",
    );
    assert.equal(noCredsRes.items[0].category_override, "判例与学术");

    // 5. Even when Open API returns 21001, Automation intake items still succeed with status=ok
    const policyBlockedRes = await fetchFeishuDoubaoSource(FEISHU_SOURCE, {
      env: VALID_ENV,
      feishuIntakePath: intakePath,
      nowIso: "2026-12-16T10:00:00.000Z",
      fetchImpl: async () =>
        makeJsonResponse({
          code: 21001,
          msg: "Access denied due to platform policy.",
        }),
    });
    assert.equal(policyBlockedRes.status, "ok");
    assert.equal(policyBlockedRes.items.length, 1);
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});
