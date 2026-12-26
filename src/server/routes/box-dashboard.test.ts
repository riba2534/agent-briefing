/** GET /api/box/<令牌>/view：自定义视图的沙箱文档。响应头和已有盒子逐个比，令牌只认自己绑定的工作台和版本。 */
import { createHmac } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { createApp, createDeps } from '../app';
import { issueDashboardToken, verifyDashboardToken } from '../box/dashboard-token';
import { BOX_TOKEN_TTL_MS, issueBoxToken, redactBoxToken } from '../box/token';
import type { Config } from '../config';
import { createTemplate, issueDashboardUrl, publishTemplate } from '../dashboards/templates';
import { SNAPSHOT_PATH } from '../dashboards/test-fixtures';
import { agentRequest, call, makeActor, publish } from '../pages/test-fixtures';
import { FULL_SNAPSHOT } from '../../shared/dashboard/fixture';
import { makeTestContext, sessionFor, type TestContext } from '../test/helpers';

const SITE = 'https://briefing.example.com';
const BOX = 'https://box.example.net';
const IFRAME = { 'sec-fetch-dest': 'iframe' };
const REPORT = '---\ntype: report\ntitle: 盒子\nsummary: 一个盒子\nslug: box\n---\n\n## 做了什么\n\n```html-box\n<p>盒子</p>\n```\n\n## 结果\n\n好了。\n\n## 下一步\n\n没有。\n';

async function setupView(config: Partial<Config> = {}) {
  const t = makeTestContext(config);
  const alice = await makeActor(t, 'alice');
  const save = (slug: string, html: string) =>
    createTemplate(t.deps, alice.space.id, slug, { html, css: 'p{color:red}', js: 'dashboard.onData(function () {})', note: '' }, { user: alice.user }, { dryRun: false });
  const { dashboard } = save('work-progress', '<p>第一版</p>');
  save('work-progress', '<p>第二版</p>');
  return { t, alice, save, id: dashboard.id, url: (version = 1) => issueDashboardUrl(t.deps, dashboard.id, version) };
}

const get = (t: TestContext, path: string, headers: Record<string, string> = IFRAME) => t.app.request(path, { headers });
const tokenOf = (url: string) => url.split('/').at(-2)!;

/** 拿不到：状态对，而且响应里没有 HTML。 */
async function denied(t: TestContext, path: string, status = 403) {
  const res = await get(t, path);
  expect(res.status, path).toBe(status);
  expect(await res.text(), path).not.toContain('<');
}

describe('GET /api/box/<令牌>/view', () => {
  it('没发布的版本也能看（预览用）；响应头和已有盒子逐个相同，没有 X-Frame-Options、不设 cookie', async () => {
    const { t, alice, url } = await setupView();
    const res = await get(t, url());
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain('<body><p>第一版</p></body>');
    expect(html).toContain('p{color:red}');
    expect(await (await get(t, url(2))).text()).toContain('<body><p>第二版</p></body>');
    // 文档里只有模板：没有空间 id、用户名、工作台 id 和接口地址
    for (const secret of [alice.space.id, 'alice', tokenOf(url()), '/api/web', '/api/v1']) expect(html).not.toContain(secret);

    const pageId = (await publish(t, alice.key.secret, REPORT)).page.id as string;
    const box = await get(t, `/api/box/${issueBoxToken(t.deps, pageId, 1, 'b2')}/b2`);
    expect(box.status).toBe(200);
    expect(Object.fromEntries(res.headers)).toEqual(Object.fromEntries(box.headers));
    const csp = res.headers.get('content-security-policy')!;
    for (const part of ['sandbox allow-scripts;', "default-src 'none'", "connect-src 'none'", "form-action 'none'", "frame-src 'none'", `frame-ancestors 'self' ${SITE}`]) expect(csp).toContain(part);
    expect(csp).not.toContain('allow-same-origin');
    expect(res.headers.has('x-frame-options')).toBe(false);
    expect(res.headers.has('set-cookie')).toBe(false);
  });

  it('发来的快照写了后加的字段：沙箱文档、响应头和令牌一个字不变，文档里没有快照的内容；CSP 逐字核对', async () => {
    const { t, alice, url } = await setupView();
    const load = async () => {
      const res = await get(t, url());
      return { url: url(), headers: Object.fromEntries(res.headers), html: await res.text() };
    };
    const before = await load();
    const body = { expected_revision: 0, checked_at: '2026-01-15T10:00:00+08:00', data: FULL_SNAPSHOT };
    expect((await call(agentRequest(t, alice.key.secret, 'PUT', SNAPSHOT_PATH, body))).status).toBe(200);
    const after = await load();
    expect(after).toEqual(before);
    for (const text of ['旧硬盘上的照片要不要删', '新首页是不是更快打开', 'example.com/photos/check']) expect(after.html).not.toContain(text);
    expect(after.headers['content-security-policy']).toBe(
      `sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline' ${SITE}/box-lib/; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; ` +
        `connect-src 'none'; form-action 'none'; base-uri 'none'; frame-src 'none'; worker-src 'none'; webrtc 'block'; frame-ancestors 'self' ${SITE}`,
    );
  });

  it('直接打开（Sec-Fetch-Dest 有且不是 iframe）：403 纯文本；带着会话 cookie 也不行', async () => {
    const { t, alice, url } = await setupView();
    for (const dest of ['document', 'empty', 'object', 'embed', 'frame', 'script']) {
      const res = await get(t, url(), { 'sec-fetch-dest': dest, cookie: sessionFor(t, alice.user).cookie });
      expect(res.status, dest).toBe(403);
      expect(res.headers.get('content-type'), dest).toMatch(/^text\/plain/);
      expect(await res.text(), dest).not.toContain('<');
    }
    // 不带这个头的旧浏览器靠 CSP 的 sandbox 兜底
    expect((await get(t, url(), {})).status).toBe(200);
  });

  it('一小时内给的是同一个地址（页面每 20 秒取一次数，不算有变化），之后换新的；有效期不少于 12 小时', async () => {
    const { t, url } = await setupView();
    t.clock.now = new Date('2026-12-04T02:10:00.000Z');
    const first = url();
    t.clock.now = new Date('2026-12-04T02:59:59.000Z');
    expect(url()).toBe(first);
    t.clock.now = new Date('2026-12-04T03:00:01.000Z');
    expect(url()).not.toBe(first);
    t.clock.now = new Date(Date.parse('2026-12-04T02:59:59.000Z') + BOX_TOKEN_TTL_MS);
    expect((await get(t, first)).status).toBe(200);
  });

  it('改过的令牌、换工作台、换版本、改过期时间、过期、进程重启：都拿不到', async () => {
    const { t, save, id, url } = await setupView();
    const other = save('other', '<p>别的</p>').dashboard.id;
    const [, , exp, sig] = tokenOf(url()).split('.') as [string, string, string, string];
    const flipped = `${sig.slice(0, 10)}${sig[10] === 'A' ? 'B' : 'A'}${sig.slice(11)}`;
    for (const token of [`${id}.1.${exp}.${flipped}`, `${other}.1.${exp}.${sig}`, `${id}.2.${exp}.${sig}`, `${id}.1.${Number(exp) + 3600}.${sig}`, `${id}.1.${exp}`, `${id}.01.${exp}.${sig}`, 'x']) {
      await denied(t, `/api/box/${token}/view`);
    }
    t.clock.now = new Date(t.clock.now.getTime() + BOX_TOKEN_TTL_MS - 1000);
    const old = `/api/box/${id}.1.${exp}.${sig}/view`;
    expect((await get(t, old)).status).toBe(200);
    t.clock.now = new Date(t.clock.now.getTime() + 1000);
    await denied(t, old);
    const fresh = url();
    expect((await get(t, fresh)).status).toBe(200);
    const restarted = createApp(createDeps({ db: t.deps.db, config: t.deps.config, now: t.deps.now }));
    expect((await restarted.request(fresh, { headers: IFRAME })).status).toBe(403);
  });

  it('盒子令牌取不到模板，模板令牌取不到盒子；签名的内容也分开，换个前缀拼不出来', async () => {
    const { t, alice, id, url } = await setupView();
    const pageId = (await publish(t, alice.key.secret, REPORT)).page.id as string;
    await denied(t, `/api/box/${issueBoxToken(t.deps, pageId, 1, 'b2')}/view`);
    await denied(t, `/api/box/${tokenOf(url())}/b2`);
    // 用工作台 id 签一个盒子令牌（块 id 写成 view 或空）：格式像，签名不对
    for (const block of ['view', '']) expect(verifyDashboardToken(t.deps, issueBoxToken(t.deps, id, 1, block))).toBeNull();
    expect(verifyDashboardToken(t.deps, issueDashboardToken(t.deps, id, 1))).toEqual({ dashboardId: id, version: 1 });
    const exp = tokenOf(url()).split('.')[2]!;
    const signed = (prefix: string) => `${id}.1.${exp}.${createHmac('sha256', t.deps.boxKey).update(`${prefix}\0${id}\0${1}\0${exp}`).digest('base64url')}`;
    expect(verifyDashboardToken(t.deps, signed('ab-dash'))).not.toBeNull();
    expect(verifyDashboardToken(t.deps, signed('ab-box'))).toBeNull();
  });

  it('只认字面写法的路径：编码过的、多余的斜杠都是 JSON 的 404', async () => {
    const { t, url } = await setupView();
    const token = tokenOf(url());
    for (const path of [`/%61pi/box/${token}/view`, `/api/%62ox/${token}/view`, `/api/box/${token}/%76iew`, `/api/box//${token}/view`]) {
      const res = await get(t, path);
      expect(res.status, path).toBe(404);
      expect(res.headers.get('content-type'), path).toMatch(/application\/json/);
    }
  });

  it('主人被停用、这一版被清掉、空间被删：404', async () => {
    const { t, alice, id, url } = await setupView();
    t.deps.db.run("UPDATE users SET disabled_at = 'x' WHERE id = ?", alice.user.id);
    await denied(t, url(), 404);
    t.deps.db.run('UPDATE users SET disabled_at = NULL');
    expect((await get(t, url())).status).toBe(200);
    t.deps.db.run('DELETE FROM dashboard_templates WHERE dashboard_id = ? AND version = 1', id);
    await denied(t, url(1), 404);
    expect((await get(t, url(2))).status).toBe(200);
    t.deps.db.run('DELETE FROM spaces WHERE id = ?', alice.space.id);
    await denied(t, url(2), 404);
  });

  it('停用自定义视图之后，已经打开的页面里那一版还能重新加载', async () => {
    const { t, alice, url } = await setupView();
    publishTemplate(t.deps, alice.space.id, 'work-progress', { version: 1, expected: null }, { dryRun: false });
    const opened = url();
    publishTemplate(t.deps, alice.space.id, 'work-progress', { version: null, expected: 1 }, { dryRun: false });
    expect((await get(t, opened)).status).toBe(200);
  });

  it('出错时日志里的令牌换成「<令牌>」', async () => {
    const { t, url } = await setupView();
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      vi.spyOn(t.deps.db, 'get').mockImplementation(() => {
        throw new Error('boom');
      });
      expect((await get(t, url())).status).toBe(500);
      const line = errors.mock.calls.map((c) => c.map(String).join(' ')).join('\n');
      expect(line).toContain('GET /api/box/<令牌>/view');
      expect(line).not.toContain(tokenOf(url()));
    } finally {
      vi.restoreAllMocks();
    }
    expect(redactBoxToken(url())).toBe('/api/box/<令牌>/view');
  });

  it('设了 BOX_ORIGIN：只从那个源给，本站的源上 404；嵌入方只有本站', async () => {
    const { t, url } = await setupView({ boxOrigin: BOX });
    expect(url().startsWith(`${BOX}/api/box/`)).toBe(true);
    const res = await get(t, url());
    expect(res.status).toBe(200);
    expect(res.headers.get('content-security-policy')).toMatch(new RegExp(`frame-ancestors ${SITE}$`));
    expect((await t.app.request(url(), { method: 'HEAD', headers: IFRAME })).status).toBe(200);
    expect((await t.app.request(url(), { method: 'POST', headers: IFRAME })).status).toBe(404);
    const onSite = await get(t, `${SITE}${new URL(url()).pathname}`);
    expect(onSite.status).toBe(404);
    expect(onSite.headers.get('content-type')).toMatch(/application\/json/);
  });
});
