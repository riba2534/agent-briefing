/**
 * 盒子（```html-box、```mermaid、```echarts）的服务端：页面详情给的令牌、GET /api/box/<令牌>/<块 id> 的鉴权和响应头、
 * 三种块的文档。浏览器里的隔离（不透明源、读不到 cookie、发不出请求、跳不出去）由 e2e/box.spec.ts 证明。
 */
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { PageDetailResponse } from '../../shared/web-api';
import { serve } from '@hono/node-server';
import { CONTENT_SECURITY_POLICY, normalizeHostname } from '../app';
import { boxDocument, fullDocumentStart, scriptJson, WEBRTC_GLOBALS } from '../box/document';
import { loadBoxLibs } from '../box/libs';
import { BOX_TOKEN_TTL_MS, issueBoxToken, redactBoxToken, verifyBoxToken } from '../box/token';
import { isLiteralBoxPath } from './box';
import { createApp, createDeps } from '../app';
import { agentRequest, call, makeActor, publish, type Actor } from '../pages/test-fixtures';
import { makeTestContext, sessionFor, webRequest, type TestContext } from '../test/helpers';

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
  "webrtc 'block'",
  `frame-ancestors 'self' ${SITE}`,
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
  const urls = d.box!.urls;
  return { t, alice, pageId, urls, url: (block: string) => urls[block]!, d };
}

const get = (t: TestContext, path: string, headers: Record<string, string> = { 'sec-fetch-dest': 'iframe' }) => t.app.request(path, { headers });

/** 一个块的令牌（地址的倒数第二段）。 */
const tokenOf = (url: string) => url.split('/').at(-2)!;

describe('页面详情给每个盒子一个地址', () => {
  it('只给盒子：/api/box/<令牌>/<块 id>，令牌绑定页面、这一版和这个块，12 小时后过期；不带 cookie 也能用', async () => {
    const { t, pageId, urls, d } = await setupBoxes();
    expect(Object.keys(urls)).toEqual(['b2', 'b3', 'b4', 'b5']);
    for (const [block, url] of Object.entries(urls)) {
      expect(url).toMatch(new RegExp(`^/api/box/${pageId}\\.1\\.\\d+\\.[A-Za-z0-9_-]{43}/${block}$`));
    }
    // 每个盒子的令牌都不一样
    expect(new Set(Object.values(urls).map(tokenOf)).size).toBe(4);
    expect(Date.parse(d.box!.expiresAt) - t.clock.now.getTime()).toBe(BOX_TOKEN_TTL_MS);
    // 盒子的地址只认令牌：请求里没有任何 cookie
    expect((await get(t, urls.b2!)).status).toBe(200);
  });

  it('历史版本给那一版的令牌，只能取那一版的盒子；没有盒子的版本是空对象', async () => {
    const { t, alice, pageId } = await setupBoxes();
    const v2 = PAGE.replace('<div id="n">0</div>', '<div id="n">第二版</div>');
    expect((await call(agentRequest(t, alice.key.secret, 'PUT', `/api/v1/pages/${pageId}`, v2))).status).toBe(200);
    const old = (await detail(t, alice, pageId, 1)).box!.urls.b2!;
    const cur = (await detail(t, alice, pageId)).box!.urls.b2!;
    expect(old).toContain(`${pageId}.1.`);
    expect(cur).toContain(`${pageId}.2.`);
    expect(await (await get(t, old)).text()).toContain('<div id="n">0</div>');
    expect(await (await get(t, cur)).text()).toContain('<div id="n">第二版</div>');
    const plain = (await publish(t, alice.key.secret, PAGE.replace('slug: boxes', 'slug: plain').replace(/```(html-box|mermaid|echarts)/g, '```text'))).page.id as string;
    expect((await detail(t, alice, plain)).box!.urls).toEqual({});
  });

  it('设了 BOX_ORIGIN 时是那个源上的完整地址', async () => {
    const { urls } = await setupBoxes({ boxOrigin: 'https://box.example.net' });
    expect(urls.b2).toMatch(/^https:\/\/box\.example\.net\/api\/box\/pg_.+\/b2$/);
  });
});

describe('GET /api/box/<令牌>/<块 id>', () => {
  it('响应头逐字：HTML、盒子自己的 CSP、不缓存、关掉 DNS 预解析；没有 X-Frame-Options，不设 cookie', async () => {
    const { t, url } = await setupBoxes();
    const res = await get(t, url('b2'));
    expect(res.status).toBe(200);
    expect(Object.fromEntries(res.headers)).toEqual({
      'content-type': 'text/html; charset=utf-8',
      'content-security-policy': BOX_CSP,
      'x-dns-prefetch-control': 'off',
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
    const { t, url } = await setupBoxes();
    for (const dest of ['document', 'empty', 'object', 'embed', 'frame', 'script']) {
      const res = await get(t, url('b2'), { 'sec-fetch-dest': dest });
      expect(res.status, dest).toBe(403);
      expect(res.headers.get('content-type'), dest).toMatch(/^text\/plain/);
      expect(res.headers.get('content-security-policy'), dest).toBe(BOX_CSP);
      expect(await res.text(), dest).not.toContain('<');
    }
    // 不带这个头的旧浏览器照常给（靠 CSP 的 sandbox 兜底）
    expect((await get(t, url('b2'), {})).status).toBe(200);
  });

  it('一个盒子的令牌取不到别的盒子；令牌过期、被改、换页面、换版本、块号不是盒子或不存在、进程重启：都拿不到内容', async () => {
    const { t, alice, pageId, url } = await setupBoxes();
    const other = (await publish(t, alice.key.secret, PAGE.replace('slug: boxes', 'slug: boxes-2'))).page.id as string;
    const token = tokenOf(url('b2'));
    const [, version, exp, sig] = token.split('.') as [string, string, string, string];
    const flip = (s: string) => `${s.slice(0, 10)}${s[10] === 'A' ? 'B' : 'A'}${s.slice(11)}`;
    const denied = async (path: string, status = 403) => {
      const res = await get(t, path);
      expect(res.status, path).toBe(status);
      expect(await res.text(), path).not.toContain('<');
    };
    // b2 的令牌换成别的块号
    for (const b of ['b3', 'b4', 'b5', 'b1']) await denied(`/api/box/${token}/${b}`);
    await denied(`/api/box/${pageId}.${version}.${exp}.${flip(sig)}/b2`);
    await denied(`/api/box/${other}.${version}.${exp}.${sig}/b2`);
    await denied(`/api/box/${pageId}.2.${exp}.${sig}/b2`);
    await denied(`/api/box/${pageId}.${version}.${Number(exp) + 3600}.${sig}/b2`);
    await denied(`/api/box/${token.slice(0, -1)}/b2`);
    await denied(`/api/box/not-a-token/b2`);
    // 块号签对了、但不是盒子：标题、普通的 ```html 代码块、不存在的块
    for (const b of ['b1', 'b7', 'b99']) await denied(`/api/box/${issueBoxToken(t.deps, pageId, 1, b)}/${b}`, 404);
    expect((await get(t, url('b2'))).status).toBe(200);
    // 过期：12 小时整
    t.clock.now = new Date(t.clock.now.getTime() + BOX_TOKEN_TTL_MS);
    await denied(url('b2'));
    // 进程重启：新的随机密钥，旧令牌一律失效
    const restarted = createApp(createDeps({ db: t.deps.db, config: t.deps.config, now: () => new Date(t.clock.now.getTime() - 1000) }));
    expect((await restarted.request(url('b2'), { headers: { 'sec-fetch-dest': 'iframe' } })).status).toBe(403);
  });

  it('令牌只认自己这个进程的密钥签的，只认签进去的那个块', () => {
    const now = () => new Date('2026-12-04T02:00:00.000Z');
    const a = { boxKey: new Uint8Array(32).fill(1), now };
    const b = { boxKey: new Uint8Array(32).fill(2), now };
    const token = issueBoxToken(a, 'pg_abc', 3, 'b1');
    expect(verifyBoxToken(a, token, 'b1')).toEqual({ pageId: 'pg_abc', version: 3, blockId: 'b1' });
    expect(verifyBoxToken(a, token, 'b2')).toBeNull();
    expect(verifyBoxToken(a, token, 'b01')).toBeNull();
    expect(verifyBoxToken(b, token, 'b1')).toBeNull();
  });

  it('只认字面上的 /api/box/：/%61pi/box/…、/api/%62ox/…、编码过的块号、多余的斜杠都是 JSON 的 404，不给 HTML', async () => {
    const { t, url } = await setupBoxes();
    const token = tokenOf(url('b2'));
    for (const path of [`/%61pi/box/${token}/b2`, `/api/%62ox/${token}/b2`, `/api/box/${token}/%62%32`, `/api/box//${token}/b2`]) {
      const res = await get(t, path);
      expect(res.status, path).toBe(404);
      expect(res.headers.get('content-type'), path).toMatch(/application\/json/);
      expect(await res.text(), path).not.toContain('<');
    }
    // 编码两次的只解开一次，不是 /api/ 下的路径，落到入口页的回退：不是盒子
    expect(await (await get(t, `/%2561pi/box/${token}/b2`)).text()).not.toContain('<div id="n">');
    expect(isLiteralBoxPath(`https://briefing.example.com/api/box/${token}/b2`)).toBe(true);
    expect(isLiteralBoxPath(`https://briefing.example.com/%61pi/box/${token}/b2`)).toBe(false);
    expect(isLiteralBoxPath('not a url')).toBe(false);
  });

  it('带着有效的会话 cookie（需要续期的也一样）：令牌无效仍是 403，响应里都没有 Set-Cookie', async () => {
    const { t, alice, url } = await setupBoxes();
    const auth = sessionFor(t, alice.user);
    // 会话上次活动在 10 分钟前，换成网页接口会续期、发 Set-Cookie
    t.clock.now = new Date(t.clock.now.getTime() + 10 * 60 * 1000);
    const bad = await get(t, `/api/box/${tokenOf(url('b2'))}/b3`, { 'sec-fetch-dest': 'iframe', cookie: auth.cookie });
    expect(bad.status).toBe(403);
    expect(bad.headers.get('set-cookie')).toBeNull();
    const ok = await get(t, url('b2'), { 'sec-fetch-dest': 'iframe', cookie: auth.cookie });
    expect(ok.status).toBe(200);
    expect(ok.headers.get('set-cookie')).toBeNull();
  });

  it('空间被删、空间主人被停用之后取不到（哪怕盒子已经在缓存里）', async () => {
    const { t, alice, url } = await setupBoxes();
    expect((await get(t, url('b2'))).status).toBe(200);
    t.deps.db.run('UPDATE users SET disabled_at = ? WHERE id = ?', t.clock.now.toISOString(), alice.user.id);
    expect((await get(t, url('b2'))).status).toBe(404);
    t.deps.db.run('UPDATE users SET disabled_at = NULL WHERE id = ?', alice.user.id);
    expect((await get(t, url('b2'))).status).toBe(200);
    t.deps.db.run('DELETE FROM spaces WHERE id = ?', alice.space.id);
    const res = await get(t, url('b2'));
    expect(res.status).toBe(404);
    expect(await res.text()).not.toContain('<');
  });

  it('出错时日志里的盒子地址把令牌换成「<令牌>」', async () => {
    const { t, url } = await setupBoxes();
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const real = t.deps.db.get.bind(t.deps.db);
      t.deps.db.get = ((sql: string, ...args: unknown[]) => {
        if (sql.includes('JOIN users')) throw new Error('boom');
        return real(sql, ...(args as []));
      }) as typeof t.deps.db.get;
      expect((await get(t, url('b2'))).status).toBe(500);
      const line = errors.mock.calls.map((c) => c.slice(0, 3).join(' ')).join('\n');
      expect(line).toContain('GET /api/box/<令牌>/b2');
      expect(line).not.toContain(tokenOf(url('b2')));
    } finally {
      errors.mockRestore();
    }
    expect(redactBoxToken('/api/box/pg_1.1.2.SIG/b3')).toBe('/api/box/<令牌>/b3');
    expect(redactBoxToken('/api/box/pg_1.1.2.SIG')).toBe('/api/box/<令牌>');
    expect(redactBoxToken('/api/web/session')).toBe('/api/web/session');
  });
});

describe('三种盒子的文档', () => {
  it('html-box 片段：包成完整文档，基础样式和报高度的脚本在 <head>，内容原样放进 <body>', async () => {
    const { t, url } = await setupBoxes();
    const html = await (await get(t, url('b2'))).text();
    expect(html.startsWith('<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta http-equiv="x-dns-prefetch-control" content="off"><script>')).toBe(true);
    expect(html).toContain('color-scheme:light');
    // 报高度的目标源是 '*'：页面的源和 PUBLIC_URL 不一样时消息也送得到（页面按来源窗口核对）
    expect(html).toContain(`parent.postMessage({type:t,height:h},'*')`);
    expect(html.endsWith('<body><div id="n">0</div><script>document.getElementById("n").textContent = "1"</script></body></html>')).toBe(true);
  });

  it('html-box 完整文档：去掉它的 doctype，注入的内容放在最前面，它自己的 <html>、<head> 原样保留', async () => {
    const { t, url } = await setupBoxes();
    const html = await (await get(t, url('b5'))).text();
    expect(html.startsWith('<!doctype html><meta charset="utf-8"><meta http-equiv="x-dns-prefetch-control" content="off"><script>')).toBe(true);
    expect(html.endsWith('</script><html lang="en"><head><title>t</title></head><body><p>完整文档</p></body></html>')).toBe(true);
    expect(html.match(/<!doctype/gi)).toHaveLength(1);
  });

  it('mermaid：源码按 JSON 放进 <script type="application/json">，里面的 </script> 不会提前结束脚本；用 /box-lib/mermaid.min.js、strict', async () => {
    const { t, url } = await setupBoxes();
    const html = await (await get(t, url('b3'))).text();
    expect(html).toContain('<script src="/box-lib/mermaid.min.js"></script>');
    expect(html).toContain("securityLevel:'strict'");
    const json = /<script type="application\/json" id="ab-src">([\s\S]*?)<\/script>/.exec(html)![1]!;
    expect(JSON.parse(json)).toBe('graph LR\n  A["</script><script>alert(1)</script>"] --> B');
    // 整份文档里 </script> 只出现在我们自己的脚本结尾（去掉 WebRTC、报高度、源码、库、画图）
    expect(html.match(/<\/script>/g)).toHaveLength(5);
  });

  it('echarts：option 重新序列化后放进 JSON 脚本，用 /box-lib/echarts.min.js；不写 height 时图高 360', async () => {
    const { t, url } = await setupBoxes();
    const html = await (await get(t, url('b4'))).text();
    expect(html).toContain('<script src="/box-lib/echarts.min.js"></script>');
    expect(html).toContain('.ab-c{width:100%;height:360px}');
    const json = /<script type="application\/json" id="ab-opt">([\s\S]*?)<\/script>/.exec(html)![1]!;
    expect(JSON.parse(json)).toEqual({ xAxis: { data: ['一', '二'] }, yAxis: {}, series: [{ type: 'bar', data: [1, 2] }] });
    expect(boxDocument({ kind: 'echarts', content: '{}', height: 500 })).toContain('.ab-c{width:100%;height:500px}');
  });

  it('有内置库清单时，Mermaid、ECharts 的模板用带内容哈希的地址（缓存一年）；清单里不像文件名的值不用', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ab-box-libs-'));
    try {
      fs.mkdirSync(path.join(dir, 'box-lib'));
      const manifest = (m: object) => fs.writeFileSync(path.join(dir, 'box-lib/manifest.json'), JSON.stringify(m));
      manifest({ 'echarts.min.js': 'echarts.0123456789ab.min.js', 'mermaid.min.js': 'mermaid.ba9876543210.min.js' });
      expect(loadBoxLibs(dir)).toEqual({ 'echarts.min.js': 'echarts.0123456789ab.min.js', 'mermaid.min.js': 'mermaid.ba9876543210.min.js' });
      const { t, url } = await setupBoxes({ webDistDir: dir });
      expect(await (await get(t, url('b3'))).text()).toContain('<script src="/box-lib/mermaid.ba9876543210.min.js"></script>');
      expect(await (await get(t, url('b4'))).text()).toContain('<script src="/box-lib/echarts.0123456789ab.min.js"></script>');
      manifest({ 'echarts.min.js': '../index.html', 'mermaid.min.js': 7 });
      expect(loadBoxLibs(dir)).toEqual({ 'echarts.min.js': 'echarts.min.js', 'mermaid.min.js': 'mermaid.min.js' });
      expect(loadBoxLibs('/nonexistent')).toEqual({ 'echarts.min.js': 'echarts.min.js', 'mermaid.min.js': 'mermaid.min.js' });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('去掉 WebRTC 的脚本排在 Agent 的任何脚本之前（片段和完整文档写法都是），把那几个构造函数换成改不回来的 undefined', () => {
    for (const content of ['<script>new RTCPeerConnection()</script>', '<!-- x --><!doctype html><html><head><script>new RTCPeerConnection()</script></head></html>', '<html><script>1</script></html>']) {
      const html = boxDocument({ kind: 'html', content, height: null });
      const first = /<script>([\s\S]*?)<\/script>/.exec(html)![1]!;
      expect(first).toContain('Object.defineProperty(w,n,{value:undefined,writable:false,configurable:false');
      for (const name of WEBRTC_GLOBALS) expect(first).toContain(name);
      expect(html.indexOf(first)).toBeLessThan(html.indexOf(content.includes('RTCPeer') ? 'new RTCPeerConnection' : '<script>1'));
    }
  });

  it('判断完整文档是线性扫描：一长串 <!----> 也很快返回，结果正确', () => {
    const t0 = performance.now();
    const notDoc = '<!---->'.repeat(2000) + 'x';
    const doc = '<!---->'.repeat(2000) + '<html>';
    expect(fullDocumentStart(notDoc)).toBe(-1);
    expect(fullDocumentStart(doc)).toBe(0);
    expect(fullDocumentStart('<!---->'.repeat(2000) + '<!DOCTYPE html><html>')).toBe(14000 + '<!DOCTYPE html>'.length);
    expect(boxDocument({ kind: 'html', content: notDoc, height: null })).toContain(`<body>${notDoc}</body>`);
    expect(boxDocument({ kind: 'html', content: doc, height: null }).endsWith(doc)).toBe(true);
    expect(performance.now() - t0).toBeLessThan(200);
    // 其余写法
    expect(fullDocumentStart('  <!doctype html>\n<html>')).toBe(17);
    expect(fullDocumentStart('<html lang="zh">')).toBe(0);
    expect(fullDocumentStart('<htmlx>')).toBe(-1);
    expect(fullDocumentStart('<!doctypehtml>')).toBe(-1);
    expect(fullDocumentStart('<!-- 没写完 <html>')).toBe(-1);
    expect(fullDocumentStart('<!doctype html')).toBe(0);
    expect(fullDocumentStart('<p>片段</p>')).toBe(-1);
  });

  it('放进脚本的 JSON 转义了 < 和 U+2028、U+2029', () => {
    expect(scriptJson('</script>\u2028\u2029')).toBe('"\\u003c/script>\\u2028\\u2029"');
  });
});

/** 一个真实的前端构建目录：入口 HTML 和一个内置库文件。 */
function webDist(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ab-box-web-'));
  fs.writeFileSync(path.join(dir, 'index.html'), '<!doctype html><html><head></head><body>入口</body></html>');
  fs.mkdirSync(path.join(dir, 'box-lib'));
  fs.writeFileSync(path.join(dir, 'box-lib/echarts.min.js'), 'var echarts={};');
  return dir;
}

describe('响应头按路径区分', () => {
  it('本站其他响应的 CSP 只多了 frame-src \'self\'，照旧带 X-Frame-Options: DENY（入口用真实的 index.html）', async () => {
    const dir = webDist();
    try {
      const t = makeTestContext({ webDistDir: dir });
      expect(CONTENT_SECURITY_POLICY).toContain("frame-src 'self'");
      const index = await t.app.request('/');
      expect(index.status).toBe(200);
      expect(await index.text()).toContain('入口');
      for (const p of ['/', '/p/pg_1', '/api/web/session', '/healthz', '/api/box']) {
        const res = await t.app.request(p);
        expect(res.headers.get('content-security-policy'), p).toBe(CONTENT_SECURITY_POLICY);
        expect(res.headers.get('x-frame-options'), p).toBe('DENY');
        expect(res.headers.get('cross-origin-resource-policy'), p).toBe('same-origin');
        expect(res.headers.has('x-dns-prefetch-control'), p).toBe(false);
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('设了 BOX_ORIGIN', () => {
  const BOX = 'https://box.example.net';

  it('页面的 frame-src 换成那一个源，盒子 CSP 里的内置库地址也用它，嵌入方只有本站（不加 \'self\'，那时它是盒子源自己）', async () => {
    const { t, url } = await setupBoxes({ boxOrigin: BOX });
    const page = (await t.app.request(`${SITE}/`)).headers.get('content-security-policy')!;
    expect(page).toBe(CONTENT_SECURITY_POLICY.replace("frame-src 'self'", `frame-src ${BOX}`));
    const res = await get(t, url('b2'));
    expect(res.status).toBe(200);
    expect(res.headers.get('content-security-policy')).toBe(
      BOX_CSP.replace(`script-src 'unsafe-inline' ${SITE}/box-lib/`, `script-src 'unsafe-inline' ${BOX}/box-lib/`).replace(`frame-ancestors 'self' ${SITE}`, `frame-ancestors ${SITE}`),
    );
  });

  /**
   * 生产上服务跑在明文 HTTP 上，TLS 由反向代理终结，Host 头原样转发（可能带 :443、结尾的点、大写）。
   * 起一个真的 HTTP 服务，按原样的 Host 头发请求：盒子源的主机名上不论写法和端口都只给盒子。
   */
  async function rawServer(t: TestContext) {
    const server = serve({ fetch: t.app.fetch, port: 0, hostname: '127.0.0.1' });
    await new Promise<void>((resolve) => server.once('listening', () => resolve()));
    const port = (server.address() as AddressInfo).port;
    const request = (host: string, path: string, method = 'GET', headers: Record<string, string> = {}) =>
      new Promise<{ status: number; body: string }>((resolve, reject) => {
        const req = http.request({ host: '127.0.0.1', port, path, method, headers: { host, ...headers } }, (res) => {
          let body = '';
          res.setEncoding('utf8');
          res.on('data', (d) => (body += d));
          res.on('end', () => resolve({ status: res.statusCode!, body }));
        });
        req.on('error', reject);
        req.end(method === 'POST' ? '{}' : undefined);
      });
    return { request, close: () => new Promise<void>((resolve) => server.close(() => resolve())) };
  }

  it('明文 HTTP 后端：Host 带 :443、结尾的点、大写、别的端口都按盒子源的主机名分；不相干的 Host 当本站', async () => {
    const dir = webDist();
    const { t, url } = await setupBoxes({ boxOrigin: BOX, webDistDir: dir });
    const srv = await rawServer(t);
    try {
      const boxPath = new URL(url('b2')).pathname;
      const iframe = { 'sec-fetch-dest': 'iframe' };
      for (const host of ['box.example.net', 'box.example.net:443', 'BOX.EXAMPLE.NET:443', 'box.example.net.', 'box.example.net.:443', 'box.example.net:8443', 'box.example.net:80']) {
        expect((await srv.request(host, boxPath, 'GET', iframe)).status, `${host} 盒子`).toBe(200);
        for (const p of ['/', '/healthz', '/sw.js', '/api/web/session', '/api/v1/me']) {
          const res = await srv.request(host, p);
          expect(res.status, `${host}${p}`).toBe(404);
          expect(res.body, `${host}${p}`).not.toContain('入口');
        }
        expect((await srv.request(host, '/api/web/login', 'POST', { 'content-type': 'application/json' })).status, `${host} 登录`).toBe(404);
      }
      // 本站的主机、不相干的主机（直接用 IP 访问等）：照常是网站，盒子 404
      for (const host of ['briefing.example.com', 'briefing.example.com:443', 'other.example', '127.0.0.1:8080']) {
        expect((await srv.request(host, '/')).body, host).toContain('入口');
        const res = await srv.request(host, boxPath, 'GET', iframe);
        expect(res.status, `${host} 盒子`).toBe(404);
        expect(res.body, host).toContain('not_found');
      }
    } finally {
      await srv.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('明文 HTTP 后端：IPv6 的盒子源，Host 写 [::1]:443 也只给盒子', async () => {
    const dir = webDist();
    const { t, url } = await setupBoxes({ boxOrigin: 'https://[::1]', webDistDir: dir });
    const srv = await rawServer(t);
    try {
      const boxPath = new URL(url('b2')).pathname;
      for (const host of ['[::1]', '[::1]:443', '[::1]:8443']) {
        expect((await srv.request(host, boxPath, 'GET', { 'sec-fetch-dest': 'iframe' })).status, host).toBe(200);
        expect((await srv.request(host, '/healthz')).status, `${host}/healthz`).toBe(404);
        expect((await srv.request(host, '/')).status, `${host}/`).toBe(404);
      }
    } finally {
      await srv.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('主机名的规范写法：小写、去掉结尾的点，一长串点也很快', () => {
    expect(normalizeHostname('Box.Example.NET.')).toBe('box.example.net');
    expect(normalizeHostname('box.example.net...')).toBe('box.example.net');
    expect(normalizeHostname('[::1]')).toBe('[::1]');
    const t0 = performance.now();
    normalizeHostname(`a${'.'.repeat(100_000)}b`);
    expect(performance.now() - t0).toBeLessThan(50);
  });

  it('盒子的源上只有 GET、HEAD 的 /api/box/* 和 /box-lib/*，别的一律 404；本站的源上不再给盒子', async () => {
    const dir = webDist();
    try {
      const { t, url } = await setupBoxes({ boxOrigin: BOX, webDistDir: dir });
      const boxPath = new URL(url('b2')).pathname;
      expect((await get(t, `${BOX}${boxPath}`)).status).toBe(200);
      expect((await t.app.request(`${BOX}${boxPath}`, { method: 'HEAD', headers: { 'sec-fetch-dest': 'iframe' } })).status).toBe(200);
      expect((await t.app.request(`${BOX}/box-lib/echarts.min.js`)).status).toBe(200);
      for (const p of ['/', '/p/pg_1', '/api/web/session', '/api/v1/me', '/healthz', '/sw.js', '/agent-guide.md', '/assets/x.js']) {
        const res = await t.app.request(`${BOX}${p}`);
        expect(res.status, p).toBe(404);
        expect(await res.text(), p).not.toContain('入口');
      }
      for (const method of ['POST', 'PUT', 'DELETE']) {
        expect((await t.app.request(`${BOX}${boxPath}`, { method, headers: { 'sec-fetch-dest': 'iframe' } })).status, method).toBe(404);
      }
      expect((await t.app.request(`${BOX}/api/web/login`, { method: 'POST', body: '{}', headers: { 'content-type': 'application/json' } })).status).toBe(404);
      // 本站的源（以及没有对上盒子源的 Host）上：盒子 404，别的照常
      for (const origin of [SITE, 'http://localhost']) {
        const res = await get(t, `${origin}${boxPath}`);
        expect(res.status, origin).toBe(404);
        expect(res.headers.get('content-type'), origin).toMatch(/application\/json/);
        expect((await t.app.request(`${origin}/`)).status, origin).toBe(200);
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
