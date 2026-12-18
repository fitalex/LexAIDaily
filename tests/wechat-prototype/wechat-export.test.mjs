import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const REPO_ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const BUILD_SCRIPT = resolve(REPO_ROOT, 'scripts/wechat-prototype/build.mjs');
const SAMPLE_JSON_PATH = resolve(REPO_ROOT, 'design/wechat/samples/ld-g1-04-2026-11-24.json');
const SAMPLE_HTML_PATH = resolve(REPO_ROOT, 'design/wechat/samples/ld-g1-04-2026-11-24.html');

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function cleanSourceName(name) {
  const cleaned = String(name || '')
    .replace(/（[^）]*）/g, '')
    .replace(/\([^)]*\)/g, '')
    .replace(/\s*RSS\s*$/i, '')
    .trim();
  return cleaned || String(name || '').trim();
}

function decodeHtmlEntities(str) {
  return str
    .replace(/&nbsp;/g, ' ')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

function stripTags(html) {
  return decodeHtmlEntities(html.replace(/<[^>]+>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim();
}

function sha256Hex(content) {
  return createHash('sha256').update(content).digest('hex');
}

function parseSections(html) {
  const tokenRe = /<\/?section\b([^>]*)>/gi;
  const stack = [];
  const roots = [];

  for (const match of html.matchAll(tokenRe)) {
    const tag = match[0];
    const attrs = match[1] || '';
    const isClose = tag.startsWith('</');

    if (!isClose) {
      const styleMatch = attrs.match(/\bstyle\s*=\s*(?:"([^"]*)"|'([^']*)')/i);
      const node = {
        start: match.index,
        openEnd: match.index + tag.length,
        end: -1,
        attrs,
        style: styleMatch ? (styleMatch[1] ?? styleMatch[2] ?? '') : '',
        children: [],
        outerHtml: '',
        innerHtml: '',
      };
      if (stack.length > 0) {
        stack[stack.length - 1].children.push(node);
      } else {
        roots.push(node);
      }
      stack.push(node);
    } else {
      assert.ok(stack.length > 0, 'HTML <section> 标签闭合不平衡：存在多余 </section>');
      const node = stack.pop();
      node.end = match.index + tag.length;
      node.outerHtml = html.slice(node.start, node.end);
      node.innerHtml = html.slice(node.openEnd, match.index);
    }
  }

  assert.equal(stack.length, 0, 'HTML <section> 标签未完整闭合');
  return roots;
}

const [sampleRaw, sampleHtml] = await Promise.all([
  readFile(SAMPLE_JSON_PATH, 'utf8'),
  readFile(SAMPLE_HTML_PATH, 'utf8'),
]);
const sample = JSON.parse(sampleRaw);
const sectionRoots = parseSections(sampleHtml);

test('D01：成品 HTML 零禁用标签/样式、零 <12px 碎字，且主区块均保留纯白底色 #FFFFFF', () => {
  const forbiddenPatterns = [
    ['<style>', /<style[\s>]|<\/style>/i],
    ['class=', /\sclass\s*=/i],
    ['<script>', /<script[\s>]|<\/script>/i],
    ['<link>', /<link[\s>]/i],
    ['@font-face', /@font-face/i],
    ['<table>', /<table[\s>]|<\/table>|<tr[\s>]|<td[\s>]/i],
    ['backdrop-filter', /backdrop-filter/i],
    ['box-shadow', /box-shadow/i],
    ['border-radius', /border-radius/i],
    ['旧暗棕纸底 #D5C5AE', /#D5C5AE/i],
  ];

  for (const [label, pattern] of forbiddenPatterns) {
    assert.equal(pattern.test(sampleHtml), false, `成品 HTML 不应包含禁用内容：${label}`);
  }

  const fontSizes = [...sampleHtml.matchAll(/font-size:\s*([0-9.]+)px/gi)]
    .map((m) => Number(m[1]))
    .filter((n) => n > 0);
  assert.ok(fontSizes.length > 0, '应包含显式字号声明');
  assert.ok(
    fontSizes.every((n) => n >= 12),
    `正文与辅文字号均须 >= 12px，检测到过小字号：${fontSizes.filter((n) => n < 12).join(', ')}`,
  );

  const htmlTagMatch = sampleHtml.match(/<html\b[^>]*\bstyle\s*=\s*"([^"]*)"/i);
  const bodyTagMatch = sampleHtml.match(/<body\b[^>]*\bstyle\s*=\s*"([^"]*)"/i);
  assert.ok(htmlTagMatch && /background-color:\s*#FFFFFF/i.test(htmlTagMatch[1]), '<html> 须保留 #FFFFFF 底色');
  assert.ok(bodyTagMatch && /background-color:\s*#FFFFFF/i.test(bodyTagMatch[1]), '<body> 须保留 #FFFFFF 底色');

  assert.equal(sectionRoots.length, 1, '正文应有且仅有一个根 <section>');
  const rootSection = sectionRoots[0];
  assert.match(rootSection.style, /background-color:\s*#FFFFFF/i, '根 <section> 须保留 #FFFFFF 底色');
  // 报头(1) + 今日速览(1) + 14 条资讯(14) + 阅读原文尾卡(1) + 统一底注(1) [+ 内部横幅(1)]
  const expectedBlocks = (sample.meta.internal ? 1 : 0) + 1 + 1 + sample.items.length + 2;
  assert.equal(rootSection.children.length, expectedBlocks, `根 <section> 下应有 ${expectedBlocks} 个顶层主区块`);

  rootSection.children.forEach((block, idx) => {
    assert.match(
      block.style,
      /background-color:\s*#FFFFFF/i,
      `第 ${idx + 1} 个主区块 <section> 未保留 #FFFFFF 纯白底色`,
    );
    assert.match(
      block.style,
      /margin:\s*0\b/i,
      `第 ${idx + 1} 个主区块 <section> 应保持 margin: 0（零间距缝隙）`,
    );
  });
});

test('D02：按输入顺序从 01 连续编号、今日速览含全部 14 条标题、首条主图与合规声明完整', () => {
  assert.equal(sample.items.length, 14, '样本 JSON 应包含 14 条资讯');

  const expectedOrder = sample.items;

  const rootSection = sectionRoots[0];
  const glanceWrap = rootSection.children.find((block) => block.innerHtml.includes(`今日 ${sample.items.length} 条速览`));
  assert.ok(glanceWrap, '必须存在「今日 N 条速览」板块');

  const glancePlain = stripTags(glanceWrap.innerHtml);
  let lastPos = -1;
  for (const item of expectedOrder) {
    const pos = glancePlain.indexOf(item.title, lastPos + 1);
    assert.ok(pos > lastPos, `「今日速览」缺少或乱序条目：${item.title}`);
    lastPos = pos;
  }

  const imgTags = [...sampleHtml.matchAll(/<img\b[^>]*>/gi)].map((m) => m[0]);
  assert.equal(imgTags.length, 1, '成品 HTML 应仅在头版头条保留 1 张主视觉插画 <img>');

  const itemStartOffset = (sample.meta.internal ? 1 : 0) + 2;
  const itemSections = rootSection.children.slice(itemStartOffset, itemStartOffset + sample.items.length);
  assert.equal(itemSections.length, 14, '应完整渲染全部 14 条资讯');

  itemSections.forEach((itemSec, idx) => {
    const item = expectedOrder[idx];
    const itemHtml = itemSec.innerHtml;
    const seq = String(idx + 1).padStart(2, '0');
    if (idx === 0) {
      assert.ok(
        itemHtml.includes(`${seq}</span> · 今日头条 · ${escapeHtml(item.category)}`),
        '首条须保留 01 序号并标注今日头条',
      );
      assert.ok(itemHtml.includes('<img '), '头版头条须包含 1 张主视觉插画');
    } else {
      assert.ok(itemHtml.includes(`${seq}</span> · ${escapeHtml(item.category)}`), `第 ${seq} 条缺少序号或分类`);
    }
    assert.ok(itemHtml.includes(escapeHtml(item.title)), `第 ${idx + 1} 条缺少标题`);
    assert.ok(itemHtml.includes(escapeHtml(item.summary)), `第 ${idx + 1} 条缺少摘要`);
    assert.ok(itemHtml.includes('实务视角｜</strong>'), `第 ${idx + 1} 条缺少「实务视角｜」`);
    assert.ok(itemHtml.includes(escapeHtml(item.impactBrief)), `第 ${idx + 1} 条缺少 1 句实务视角内容`);
    assert.ok(itemHtml.includes(escapeHtml(cleanSourceName(item.sourceName))), `第 ${idx + 1} 条缺少清洗后信源名`);
    assert.ok(itemHtml.includes(escapeHtml(item.sourceDate)), `第 ${idx + 1} 条缺少信源日期`);
    assert.equal(
      item.impactBrief.split(/[。！？]/).filter(Boolean).length,
      1,
      `第 ${idx + 1} 条实务影响应控制在 1 句内`,
    );
  });

  const expectedDraftCount = sample.items.filter((it) => it.impactIsAiDraft !== false).length;
  const aiDraftCount = (sampleHtml.match(/实务 AI 初稿<\/span>/g) || []).length;
  assert.equal(aiDraftCount, expectedDraftCount, `「实务 AI 初稿」标注数应为 ${expectedDraftCount}，实际 ${aiDraftCount}`);
  assert.ok(sampleHtml.includes('插画由 AI 生成'), '文末须保留「插画由 AI 生成」合规声明');
});

test('D03：公众号正文不含任何 <a href> 外链，且样本 JSON 14 条 sourceUrl 均为合法 https:// 链接', () => {
  assert.equal(/<a[\s>]/i.test(sampleHtml), false, '公众号正文不得包含 <a> 标签');
  assert.equal(/\bhref\s*=/i.test(sampleHtml), false, '公众号正文不得包含 href= 属性');

  assert.ok(sampleHtml.includes('查看今日完整版与一手信源'), '文末须保留完整版阅读引导标题');
  assert.ok(sampleHtml.includes('点击左下角「阅读原文」直达'), '文末须保留「阅读原文」入口引导');

  const webUrl = new URL(sample.meta.webDetailUrl);
  assert.equal(webUrl.protocol, 'https:', 'meta.webDetailUrl 须为 https:// 地址');

  assert.equal(sample.items.length, 14, '样本 JSON 须含 14 条资讯');
  for (const item of sample.items) {
    assert.equal(typeof item.sourceUrl, 'string', `第 ${item.num} 条缺少 sourceUrl`);
    assert.ok(item.sourceUrl.startsWith('https://'), `第 ${item.num} 条 sourceUrl 必须以 https:// 开头`);
    const parsed = new URL(item.sourceUrl);
    assert.equal(parsed.protocol, 'https:', `第 ${item.num} 条 sourceUrl 协议必须为 https:`);
    assert.equal(
      parsed.hostname,
      item.sourceDomain,
      `第 ${item.num} 条 sourceUrl 域名 (${parsed.hostname}) 与 sourceDomain (${item.sourceDomain}) 不一致`,
    );
    assert.equal(
      sampleHtml.includes(item.sourceUrl),
      false,
      `第 ${item.num} 条原始 sourceUrl 不应直接渲染进公众号正文`,
    );
  }
});

test('D04：同一输入调用 build.mjs 构建两次，输出 sha256 与仓库样稿完全一致', async () => {
  const workDir = await mkdtemp(join(tmpdir(), 'lexai-wechat-xtest-'));
  const outA = join(workDir, 'a.html');
  const outB = join(workDir, 'b.html');

  try {
    const resA = await execFileAsync(process.execPath, [
      BUILD_SCRIPT,
      '--in',
      SAMPLE_JSON_PATH,
      '--out',
      outA,
    ]);
    const resB = await execFileAsync(process.execPath, [
      BUILD_SCRIPT,
      '--in',
      SAMPLE_JSON_PATH,
      '--out',
      outB,
    ]);

    assert.match(resA.stdout, /14 条资讯/, '首次构建输出摘要异常');
    assert.match(resB.stdout, /14 条资讯/, '二次构建输出摘要异常');

    const [bufA, bufB, bufRepo] = await Promise.all([
      readFile(outA),
      readFile(outB),
      readFile(SAMPLE_HTML_PATH),
    ]);

    const hashA = sha256Hex(bufA);
    const hashB = sha256Hex(bufB);
    const hashRepo = sha256Hex(bufRepo);

    assert.equal(hashA, hashB, `两次构建 sha256 不一致：${hashA} vs ${hashB}`);
    assert.equal(hashA, hashRepo, `构建结果与仓库样稿 sha256 不一致：${hashA} vs ${hashRepo}`);
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
});

test('D05：非首条标注 headline 且原始 num 跳号时，仍严格保持勾选顺序并从 01 连续重排', async () => {
  const workDir = await mkdtemp(join(tmpdir(), 'lexai-wechat-order-'));
  const inPath = join(workDir, 'picked.json');
  const outPath = join(workDir, 'picked.html');

  const pickedSample = {
    meta: sample.meta,
    items: [
      { ...sample.items[2], num: '03', headline: false },
      { ...sample.items[6], num: '07', headline: true },
      { ...sample.items[11], num: '12', headline: false },
    ],
  };

  try {
    await writeFile(inPath, JSON.stringify(pickedSample, null, 2), 'utf8');
    await execFileAsync(process.execPath, [BUILD_SCRIPT, '--in', inPath, '--out', outPath]);
    const html = await readFile(outPath, 'utf8');
    const roots = parseSections(html);
    const rootSection = roots[0];

    const glanceWrap = rootSection.children.find((b) => b.innerHtml.includes('今日 3 条速览'));
    assert.ok(glanceWrap, '必须存在「今日 3 条速览」板块');
    const glancePlain = stripTags(glanceWrap.innerHtml);
    let lastPos = -1;
    for (const item of pickedSample.items) {
      const pos = glancePlain.indexOf(item.title, lastPos + 1);
      assert.ok(pos > lastPos, `「今日速览」未按勾选顺序排列：${item.title}`);
      lastPos = pos;
    }

    const itemStartOffset = (pickedSample.meta.internal ? 1 : 0) + 2;
    const itemSections = rootSection.children.slice(itemStartOffset, itemStartOffset + 3);
    assert.equal(itemSections.length, 3);

    itemSections.forEach((sec, idx) => {
      const expectedSeq = String(idx + 1).padStart(2, '0');
      const expectedItem = pickedSample.items[idx];
      if (idx === 0) {
        assert.ok(
          sec.innerHtml.includes(`${expectedSeq}</span> · 今日头条 · ${escapeHtml(expectedItem.category)}`),
          '第 1 条应为 01 · 今日头条，不被后续 headline 条目顶替',
        );
      } else {
        assert.ok(
          sec.innerHtml.includes(`${expectedSeq}</span> · ${escapeHtml(expectedItem.category)}`),
          `第 ${idx + 1} 条应连续编号为 ${expectedSeq}`,
        );
      }
      assert.ok(sec.innerHtml.includes(escapeHtml(expectedItem.title)), `第 ${idx + 1} 条标题顺序错误`);
    });
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
});
