/**
 * 盒子（```html-box、```mermaid、```echarts）的服务端：页面详情给的令牌、GET /api/box/<令牌>/<块 id> 的鉴权和响应头、
 * 三种块的文档。浏览器里的隔离（不透明源、读不到 cookie、发不出请求、跳不出去）由 e2e/box.spec.ts 证明。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { PageDetailResponse } from '../../shared/web-api';
import { CONTENT_SECURITY_POLICY } from '../app';
import { boxDocument, scriptJson } from '../box/document';
import { loadBoxLibs } from '../box/libs';
import { BOX_TOKEN_TTL_MS, issueBoxToken, verifyBoxToken } from '../box/token';
import { createApp, createDeps } from '../app';
import { agentRequest, call, makeActor, publish, type Actor } from '../pages/test-fixtures';
import { makeTestContext, webRequest, type TestContext } from '../test/helpers';

const SITE = 'https://briefing.example.com';

/** 盒子响应的 CSP（逐字）：没设 BOX_ORIGIN 时内置库和嵌入方都是本站。 */
const BOX_CSP = [
  'sandbox allow-scripts',
  "default-src 'none'",
  `script-src 'unsafe-inline' ${SITE}/box-lib/`,
  "style-src 'unsafe-inline'",
  'img-src data: blob:',
  'font-src data:',
  'media-src data: blob:',
  "connect-src 'none'",
  "form-action 'none'",
  "base-uri 'none'",
  "frame-src 'none'",
  "worker-src 'none'",
  `frame-ancestors ${SITE}`,
].join('; ');

const PAGE = [
  '---',
  'type: report',
  'title: 盒子',
  'summary: 三种盒子各一个',
  'slug: boxes',
  '---',
  '',
  '## 做了什么',
  '',
  '```html-box height=300 一个计数器',
  '<div id="n">0</div><script>document.getElementById("n").textContent = "1"</script>',
  '```',
  '',
  '```mermaid 流程',
  'graph LR',
  '  A["</script><script>alert(1)</script>"] --> B',
  '```',
  '',
  '```echarts',
  '{"xAxis": {"data": ["一", "二"]}, "yAxis": {}, "series": [{"type": "bar", "data": [1, 2]}]}',
  '```',
  '',
  '```html-box',
  '<!doctype html><html lang="en"><head><title>t</title></head><body><p>完整文档</p></body></html>',
  '```',
  '',
  '## 结果',
  '',
  '```html',
  '<p>普通代码块</p>',
  '```',
  '',
  '## 下一步',
  '',
  '没有。',
  '',
].join('\n');

async function detail(t: TestContext, alice: Actor, pageId: string, version?: number): Promise<PageDetailResponse> {
  const r = await call(webRequest(t, alice.auth, 'GET', `/api/web/pages/${pageId}${version ? `?version=${version}` : ''}`));
  expect(r.status).toBe(200);
  return r.body as PageDetailResponse;
}

async function setupBoxes(configOverrides = {}) {
  const t = makeTestContext(configOverrides);
  const alice = await makeActor(t, 'alice');
  const pageId = (await publish(t, alice.key.secret, PAGE)).page.id as string;
  const d = await detail(t, alice, pageId);
  return { t, alice, pageId, base: d.box!.base, d };
}

const get = (t: TestContext, path: string, headers: Record<string, string> = { 'sec-fetch-dest': 'iframe' }) => t.app.request(path, { headers });

describe('页面详情给盒子的地址前缀', () => {
  it('站内路径 /api/box/<令牌>，令牌绑定页面和这一版，12 小时后过期；不带 cookie 也能用', async () => {
    const { t, pageId, base, d } = await setupBoxes();
    expect(base).toMatch(new RegExp(`^/api/box/${pageId}\\.1\\.\\d+\\.[A-Za-z0-9_-]{43}$`));
    expect(Date.parse(d.box!.expiresAt) - t.clock.now.getTime()).toBe(BOX_TOKEN_TTL_MS);
    // 盒子的地址只认令牌：请求里没有任何 cookie
    expect((await get(t, `${base}/b2`)).status).toBe(200);
  });

  it('历史版本给那一版的令牌，只能取那一版的盒子', async () => {
    const { t, alice, pageId } = await setupBoxes();
    const v2 = PAGE.replace('<div id="n">0</div>', '<div id="n">第二版</div>');
    expect((await call(agentRequest(t, alice.key.secret, 'PUT', `/api/v1/pages/${pageId}`, v2))).status).toBe(200);
    const old = (await detail(t, alice, pageId, 1)).box!.base;
    const cur = (await detail(t, alice, pageId)).box!.base;
    expect(old).toContain(`${pageId}.1.`);
    expect(cur).toContain(`${pageId}.2.`);
    expect(await (await get(t, `${old}/b2`)).text()).toContain('<div id="n">0</div>');
    expect(await (await get(t, `${cur}/b2`)).text()).toContain('<div id="n">第二版</div>');
  });

  it('设了 BOX_ORIGIN 时是那个源上的完整地址', async () => {
    const { base } = await setupBoxes({ boxOrigin: 'https://box.example.net' });
    expect(base).toMatch(/^https:\/\/box\.example\.net\/api\/box\/pg_/);
  });
});

describe('GET /api/box/<令牌>/<块 id>', () => {
  it('响应头逐字：HTML、盒子自己的 CSP、不缓存；没有 X-Frame-Options，不设 cookie', async () => {
    const { t, base } = await setupBoxes();
    const res = await get(t, `${base}/b2`);
    expect(res.status).toBe(200);
    expect(Object.fromEntries(res.headers)).toEqual({
      'content-type': 'text/html; charset=utf-8',
      'content-security-policy': BOX_CSP,
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer',
      'cross-origin-opener-policy': 'same-origin',
      'cross-origin-resource-policy': 'same-origin',
      'permissions-policy': 'camera=(), microphone=(), geolocation=(), payment=()',
      'strict-transport-security': 'max-age=31536000',
    });
  });

  it('Sec-Fetch-Dest 有且不是 iframe（地址栏、新标签页、fetch、嵌在 object 里）：403 纯文本，不给 HTML', async () => {
    const { t, base } = await setupBoxes();
    for (const dest of ['document', 'empty', 'object', 'embed', 'frame', 'script']) {
      const res = await get(t, `${base}/b2`, { 'sec-fetch-dest': dest });
      expect(res.status, dest).toBe(403);
      expect(res.headers.get('content-type'), dest).toMatch(/^text\/plain/);
      expect(res.headers.get('content-security-policy'), dest).toBe(BOX_CSP);
      expect(await res.text(), dest).not.toContain('<');
    }
    // 不带这个头的旧浏览器照常给（靠 CSP 的 sandbox 兜底）
    expect((await get(t, `${base}/b2`, {})).status).toBe(200);
  });

  it('令牌过期、被改、换页面、换版本、块号不是盒子或不存在、进程重启：都拿不到内容', async () => {
    const { t, alice, pageId, base } = await setupBoxes();
    const other = (await publish(t, alice.key.secret, PAGE.replace('slug: boxes', 'slug: boxes-2'))).page.id as string;
    const token = base.split('/').pop()!;
    const [, version, exp, sig] = token.split('.') as [string, string, string, string];
    const flip = (s: string) => `${s.slice(0, 10)}${s[10] === 'A' ? 'B' : 'A'}${s.slice(11)}`;
    const denied = async (path: string, status = 403) => {
      const res = await get(t, path);
      expect(res.status, path).toBe(status);
      expect(await res.text(), path).not.toContain('<');
    };
    await denied(`/api/box/${pageId}.${version}.${exp}.${flip(sig)}/b2`);
    await denied(`/api/box/${other}.${version}.${exp}.${sig}/b2`);
    await denied(`/api/box/${pageId}.2.${exp}.${sig}/b2`);
    await denied(`/api/box/${pageId}.${version}.${Number(exp) + 3600}.${sig}/b2`);
    await denied(`/api/box/${token.slice(0, -1)}/b2`);
    await denied(`/api/box/not-a-token/b2`);
    // 块号：标题、普通的 ```html 代码块、不存在的块
    await denied(`${base}/b1`, 404);
    await denied(`${base}/b7`, 404);
    await denied(`${base}/b99`, 404);
    expect((await get(t, `${base}/b2`)).status).toBe(200);
    // 过期：12 小时整
    t.clock.now = new Date(t.clock.now.getTime() + BOX_TOKEN_TTL_MS);
    await denied(`${base}/b2`);
    // 进程重启：新的随机密钥，旧令牌一律失效
    const restarted = createApp(createDeps({ db: t.deps.db, config: t.deps.config, now: () => new Date(t.clock.now.getTime() - 1000) }));
    expect((await restarted.request(`${base}/b2`, { headers: { 'sec-fetch-dest': 'iframe' } })).status).toBe(403);
  });

  it('令牌只认自己这个进程的密钥签的', () => {
    const now = () => new Date('2026-12-04T02:00:00.000Z');
    const a = { boxKey: new Uint8Array(32).fill(1), now };
    const b = { boxKey: new Uint8Array(32).fill(2), now };
    const { token } = issueBoxToken(a, 'pg_abc', 3);
    expect(verifyBoxToken(a, token)).toEqual({ pageId: 'pg_abc', version: 3 });
    expect(verifyBoxToken(b, token)).toBeNull();
  });
});

describe('三种盒子的文档', () => {
  it('html-box 片段：包成完整文档，基础样式和报高度的脚本在 <head>，内容原样放进 <body>', async () => {
    const { t, base } = await setupBoxes();
    const html = await (await get(t, `${base}/b2`)).text();
    expect(html.startsWith('<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">')).toBe(true);
    expect(html).toContain('color-scheme:light');
    expect(html).toContain(`parent.postMessage({type:t,height:h},o)`);
    expect(html).toContain(`var o=${JSON.stringify(SITE)}`);
    expect(html.endsWith('<body><div id="n">0</div><script>document.getElementById("n").textContent = "1"</script></body></html>')).toBe(true);
  });

  it('html-box 完整文档：去掉它的 doctype，注入的内容放在最前面，它自己的 <html>、<head> 原样保留', async () => {
    const { t, base } = await setupBoxes();
    const html = await (await get(t, `${base}/b5`)).text();
    expect(html.startsWith('<!doctype html><meta charset="utf-8">')).toBe(true);
    expect(html.endsWith('</script><html lang="en"><head><title>t</title></head><body><p>完整文档</p></body></html>')).toBe(true);
    expect(html.match(/<!doctype/gi)).toHaveLength(1);
  });

  it('mermaid：源码按 JSON 放进 <script type="application/json">，里面的 </script> 不会提前结束脚本；用 /box-lib/mermaid.min.js、strict', async () => {
    const { t, base } = await setupBoxes();
    const html = await (await get(t, `${base}/b3`)).text();
    expect(html).toContain('<script src="/box-lib/mermaid.min.js"></script>');
    expect(html).toContain("securityLevel:'strict'");
    const json = /<script type="application\/json" id="ab-src">([\s\S]*?)<\/script>/.exec(html)![1]!;
    expect(JSON.parse(json)).toBe('graph LR\n  A["</script><script>alert(1)</script>"] --> B');
    // 整份文档里 </script> 只出现在我们自己的脚本结尾
    expect(html.match(/<\/script>/g)).toHaveLength(4);
  });

  it('echarts：option 重新序列化后放进 JSON 脚本，用 /box-lib/echarts.min.js；不写 height 时图高 360', async () => {
    const { t, base } = await setupBoxes();
    const html = await (await get(t, `${base}/b4`)).text();
    expect(html).toContain('<script src="/box-lib/echarts.min.js"></script>');
    expect(html).toContain('.ab-c{width:100%;height:360px}');
    const json = /<script type="application\/json" id="ab-opt">([\s\S]*?)<\/script>/.exec(html)![1]!;
    expect(JSON.parse(json)).toEqual({ xAxis: { data: ['一', '二'] }, yAxis: {}, series: [{ type: 'bar', data: [1, 2] }] });
    expect(boxDocument({ kind: 'echarts', content: '{}', height: 500, parentOrigin: SITE })).toContain('.ab-c{width:100%;height:500px}');
  });

  it('有内置库清单时，Mermaid、ECharts 的模板用带内容哈希的地址（缓存一年）；清单里不像文件名的值不用', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ab-box-libs-'));
    try {
      fs.mkdirSync(path.join(dir, 'box-lib'));
      const manifest = (m: object) => fs.writeFileSync(path.join(dir, 'box-lib/manifest.json'), JSON.stringify(m));
      manifest({ 'echarts.min.js': 'echarts.0123456789ab.min.js', 'mermaid.min.js': 'mermaid.ba9876543210.min.js' });
      expect(loadBoxLibs(dir)).toEqual({ 'echarts.min.js': 'echarts.0123456789ab.min.js', 'mermaid.min.js': 'mermaid.ba9876543210.min.js' });
      const { t, base } = await setupBoxes({ webDistDir: dir });
      expect(await (await get(t, `${base}/b3`)).text()).toContain('<script src="/box-lib/mermaid.ba9876543210.min.js"></script>');
      expect(await (await get(t, `${base}/b4`)).text()).toContain('<script src="/box-lib/echarts.0123456789ab.min.js"></script>');
      manifest({ 'echarts.min.js': '../index.html', 'mermaid.min.js': 7 });
      expect(loadBoxLibs(dir)).toEqual({ 'echarts.min.js': 'echarts.min.js', 'mermaid.min.js': 'mermaid.min.js' });
      expect(loadBoxLibs('/nonexistent')).toEqual({ 'echarts.min.js': 'echarts.min.js', 'mermaid.min.js': 'mermaid.min.js' });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('放进脚本的 JSON 转义了 < 和 U+2028、U+2029', () => {
    expect(scriptJson('</script>\u2028\u2029')).toBe('"\\u003c/script>\\u2028\\u2029"');
  });
});

describe('响应头按路径区分', () => {
  it('本站其他响应的 CSP 只多了 frame-src \'self\'，照旧带 X-Frame-Options: DENY', async () => {
    const t = makeTestContext();
    expect(CONTENT_SECURITY_POLICY).toContain("frame-src 'self'");
    for (const p of ['/', '/api/web/session', '/healthz', '/api/box']) {
      const res = await t.app.request(p);
      expect(res.headers.get('content-security-policy'), p).toBe(CONTENT_SECURITY_POLICY);
      expect(res.headers.get('x-frame-options'), p).toBe('DENY');
      expect(res.headers.get('cross-origin-resource-policy'), p).toBe('same-origin');
    }
  });

  it('设了 BOX_ORIGIN：页面的 frame-src 换成那一个源，盒子 CSP 里的内置库地址也用它，嵌入方仍是本站', async () => {
    const { t, base } = await setupBoxes({ boxOrigin: 'https://box.example.net' });
    const page = (await t.app.request('/')).headers.get('content-security-policy')!;
    expect(page).toBe(CONTENT_SECURITY_POLICY.replace("frame-src 'self'", 'frame-src https://box.example.net'));
    const path = new URL(base).pathname;
    const box = (await get(t, `${path}/b2`)).headers.get('content-security-policy')!;
    expect(box).toBe(BOX_CSP.replace(`script-src 'unsafe-inline' ${SITE}/box-lib/`, "script-src 'unsafe-inline' https://box.example.net/box-lib/"));
  });
});
