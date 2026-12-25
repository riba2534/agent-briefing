/** 网页接口：机主管理自定义视图。存取和发布的规则在 agent-dashboard-templates.test.ts 里逐条测，这里测响应的样子和权限。 */
import { describe, expect, it } from 'vitest';
import { findDashboard } from '../dashboards/store';
import { agentRequest, call, setup, webRequest, type Actor, type Json } from '../pages/test-fixtures';
import type { TestContext } from '../test/helpers';

const SOURCE = { html: '<p>内容</p>', css: 'p{color:red}', js: 'dashboard.onData(function () {})' };

const path = (who: Actor, rest: string) => `/api/web/spaces/${who.space.id}/dashboards/work-progress${rest}`;
const web = (t: TestContext, who: Actor, method: string, rest: string, body?: unknown) => call(webRequest(t, who.auth, method, path(who, rest), body));
const stored = (t: TestContext) =>
  JSON.stringify([t.deps.db.all('SELECT * FROM dashboards ORDER BY id'), t.deps.db.all('SELECT * FROM dashboard_templates ORDER BY dashboard_id, version')]);

describe('网页接口：自定义视图', () => {
  it('新建一版（没有工作台时一起建）→ 列表 → 取源码和预览地址 → 启用 → 回到默认视图', async () => {
    const { t, alice } = await setup();
    const made = await web(t, alice, 'POST', '/templates', { ...SOURCE, js: 'fetch("/x")', note: ' 试试 ' });
    expect(made.status).toBe(201);
    const template = {
      version: 1,
      note: '试试',
      bytes: Buffer.byteLength(`${SOURCE.html}${SOURCE.css}fetch("/x")`),
      createdAt: t.clock.now.toISOString(),
      createdBy: { kind: 'user', name: 'alice' },
      published: false,
    };
    expect(made.body).toEqual({ template, warnings: [{ code: 'blocked_api', field: 'js', message: expect.stringContaining('fetch') }] });
    expect((await web(t, alice, 'GET', '/templates')).body).toEqual({ published: null, templates: [template] });

    const detail = await web(t, alice, 'GET', '/templates/1');
    expect(detail.body).toEqual({ template, source: { ...SOURCE, js: 'fetch("/x")' }, preview: { version: 1, url: expect.stringMatching(/^\/api\/box\/db_.+\/view$/) } });
    const preview = await t.app.request(detail.body.preview.url, { headers: { 'sec-fetch-dest': 'iframe' } });
    expect(await preview.text()).toContain('<body><p>内容</p></body>');

    expect(await web(t, alice, 'PUT', '/template', { version: 1, expected: null })).toMatchObject({ status: 200, body: { published: 1 } });
    expect((await web(t, alice, 'GET', '/templates')).body).toEqual({ published: 1, templates: [{ ...template, published: true }] });
    const stale = await web(t, alice, 'PUT', '/template', { version: null, expected: null });
    expect([stale.status, stale.body.error.code, stale.body.current]).toEqual([409, 'template_conflict', { version: 1 }]);
    expect(await web(t, alice, 'PUT', '/template', { version: null, expected: 1 })).toMatchObject({ status: 200, body: { published: null } });
  });

  it('内容没变不重复存；检查（dry_run）什么都不写，template 是 null', async () => {
    const { t, alice } = await setup();
    const empty = stored(t);
    const dry = await web(t, alice, 'POST', '/templates?dry_run=true', SOURCE);
    expect(dry).toMatchObject({ status: 200, body: { template: null, warnings: [] } });
    expect((await web(t, alice, 'POST', '/templates?dry_run=true', { html: '', css: '', js: '' })).body.error.code).toBe('empty_template');
    expect(stored(t)).toBe(empty);
    await web(t, alice, 'POST', '/templates', SOURCE);
    const again = await web(t, alice, 'POST', '/templates', { ...SOURCE, note: '再存一次' });
    expect(again).toMatchObject({ status: 200, body: { template: { version: 1, note: '' } } });
  });

  it('Agent 和机主建的各记各的来源；Agent 的 key 删掉以后仍是它的名字', async () => {
    const { t, alice } = await setup();
    await web(t, alice, 'POST', '/templates', SOURCE);
    await agentRequest(t, alice.key.secret, 'POST', '/api/v1/dashboards/work-progress/templates', { ...SOURCE, html: 'v2' });
    t.deps.db.run('DELETE FROM api_keys WHERE id = ?', alice.key.id);
    const { body } = await web(t, alice, 'GET', '/templates');
    expect(body.templates.map((x: Json) => x.createdBy)).toEqual([
      { kind: 'key', name: 'alice-agent' },
      { kind: 'user', name: 'alice' },
    ]);
  });

  it('没有这个工作台、没有这一版、字段写错', async () => {
    const { t, alice } = await setup();
    expect((await web(t, alice, 'GET', '/templates')).body.error.code).toBe('dashboard_not_found');
    await web(t, alice, 'POST', '/templates', SOURCE);
    for (const v of ['2', 'abc']) expect((await web(t, alice, 'GET', `/templates/${v}`)).body.error.code).toBe('template_not_found');
    expect((await web(t, alice, 'PUT', '/template', { version: 2, expected: null })).body.error.code).toBe('template_not_found');
    const bad = await web(t, alice, 'PUT', '/template', { version: 1 });
    expect([bad.status, bad.body.error.field]).toEqual([400, 'expected']);
  });
});

describe('权限', () => {
  const calls = [
    ['GET', '/templates'],
    ['GET', '/templates/1'],
    ['POST', '/templates', { ...SOURCE, html: '改过' }],
    ['PUT', '/template', { version: 1, expected: null }],
  ] as const;

  it('未登录 401；别人的空间和不存在的空间都是同样的 404；写操作缺 CSRF 403；都没有写进去', async () => {
    const { t, alice, bob } = await setup();
    await web(t, alice, 'POST', '/templates', SOURCE);
    const before = stored(t);
    for (const [method, rest, body] of calls) {
      const at = `${method} ${rest}`;
      expect((await webRequest(t, null, method, path(alice, rest), body)).status, at).toBe(401);
      const theirs = await call(webRequest(t, bob.auth, method, path(alice, rest), body));
      const nowhere = await call(webRequest(t, bob.auth, method, `/api/web/spaces/sp_nope/dashboards/work-progress${rest}`, body));
      expect([theirs.status, theirs.body.error.code], at).toEqual([404, 'space_not_found']);
      expect(theirs.body, at).toEqual(nowhere.body);
      if (method === 'GET') continue;
      const noCsrf = await call(webRequest(t, { ...alice.auth, csrf: '' }, method, path(alice, rest), body));
      expect([noCsrf.status, noCsrf.body.error.code], at).toEqual([403, 'csrf_failed']);
    }
    // 网页接口不认 key，Agent API 不认会话
    expect((await agentRequest(t, alice.key.secret, 'GET', path(alice, '/templates'))).status).toBe(401);
    expect((await webRequest(t, alice.auth, 'GET', '/api/v1/dashboards/work-progress/templates')).status).toBe(401);
    expect(stored(t)).toBe(before);
  });

  it('两个空间里同名的工作台互不影响', async () => {
    const { t, alice, bob } = await setup();
    await web(t, alice, 'POST', '/templates', SOURCE);
    await web(t, bob, 'POST', '/templates', { ...SOURCE, html: 'bob' });
    await web(t, bob, 'PUT', '/template', { version: 1, expected: null });
    expect(findDashboard(t.deps.db, alice.space.id, 'work-progress')!.template_version).toBeNull();
    expect((await web(t, alice, 'GET', '/templates/1')).body.source.html).toBe(SOURCE.html);
  });
});
