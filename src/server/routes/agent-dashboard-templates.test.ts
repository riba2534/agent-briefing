/** Agent API 的模板接口：存、列、取、发布、回退、停用，乐观并发，dry_run，提醒和权限。 */
import { describe, expect, it } from 'vitest';
import { findDashboard } from '../dashboards/store';
import { createTemplate, issueDashboardUrl, publishTemplate, TEMPLATE_MAX_BYTES, TEMPLATE_VERSIONS_MAX, templateWarnings } from '../dashboards/templates';
import { agentRequest, call, setup, type Actor, type Json } from '../pages/test-fixtures';
import { createKey, createSpace, type TestContext } from '../test/helpers';

const BASE = '/api/v1/dashboards/work-progress';
const V1 = { html: '<ul id="list"></ul>', css: '#list{color:red}', js: 'dashboard.onData(function () {})', note: '第一版' };
const V2 = { ...V1, html: '<ol id="list"></ol>', note: '改成有序' };

const req = (t: TestContext, who: Actor, method: string, path: string, body?: object | string, headers = {}) =>
  call(agentRequest(t, who.key.secret, method, `${BASE}${path}`, body, headers));

/** 这几张表的全部内容，用来证明什么都没写。 */
const stored = (t: TestContext) =>
  JSON.stringify([t.deps.db.all('SELECT * FROM dashboards ORDER BY id'), t.deps.db.all('SELECT * FROM dashboard_templates ORDER BY dashboard_id, version')]);

async function withTwo() {
  const s = await setup();
  expect((await req(s.t, s.alice, 'POST', '/templates', V1)).status).toBe(201);
  s.t.clock.now = new Date(s.t.clock.now.getTime() + 60_000);
  expect((await req(s.t, s.alice, 'POST', '/templates', V2)).status).toBe(201);
  return s;
}

describe('POST /api/v1/dashboards/{slug}/templates', () => {
  it('工作台还没有时一起建；存成第 1 版，不发布', async () => {
    const { t, alice } = await setup();
    const r = await req(t, alice, 'POST', '/templates', V1);
    expect(r.status).toBe(201);
    expect(r.body).toEqual({
      template: {
        version: 1,
        note: '第一版',
        bytes: Buffer.byteLength(V1.html + V1.css + V1.js),
        created_at: t.clock.now.toISOString(),
        created_by: { kind: 'key', name: 'alice-agent' },
        published: false,
      },
      warnings: [],
      next: expect.stringContaining('PUT /api/v1/dashboards/work-progress/template，请求体 {"version": 1, "expected_version": null}'),
    });
    const d = findDashboard(t.deps.db, alice.space.id, 'work-progress')!;
    expect(d).toMatchObject({ template_version: null, revision: 0, content_hash: null, checked_at: null, updated_at: null });
  });

  it('和最新一版内容相同（备注不算）：200 返回那一版，不新增；和更早的一版相同仍存成新的', async () => {
    const { t, alice } = await withTwo();
    const same = await req(t, alice, 'POST', '/templates', { ...V2, note: '又来一次' });
    expect(same.status).toBe(200);
    expect(same.body).toMatchObject({ replayed: true, template: { version: 2, note: '改成有序' } });
    const older = await req(t, alice, 'POST', '/templates', V1);
    expect(older.status).toBe(201);
    expect(older.body).not.toHaveProperty('replayed');
    expect(older.body.template.version).toBe(3);
  });

  it('dry_run：走完校验，什么都不写（包括不建工作台）', async () => {
    const { t, alice } = await setup();
    const before = stored(t);
    const r = await req(t, alice, 'POST', '/templates?dry_run=true', { ...V1, js: 'fetch("/x")' });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ dry_run: true, template: null, warnings: [{ code: 'blocked_api', field: 'js' }], next: expect.stringContaining('第 1 版') });
    expect((await req(t, alice, 'POST', '/templates?dry_run=true', { html: '', css: '', js: '' })).status).toBe(400);
    expect(stored(t)).toBe(before);
    // 真写会被拒绝的，dry_run 也一样：工作台的个数到上限了
    for (let i = 0; i < 20; i++) createTemplate(t.deps, alice.space.id, `board-${i}`, V1, { user: alice.user }, { dryRun: false });
    const full = await req(t, alice, 'POST', '/templates?dry_run=true', V1);
    expect([full.status, full.body.error.code]).toEqual([409, 'too_many_dashboards']);
  });

  it('写错的请求：类型、JSON、字段（一次列全）、空模板、太大、slug', async () => {
    const { t, alice } = await setup();
    const before = stored(t);
    const cases: [object | string, object, number, string][] = [
      ['x', {}, 415, 'unsupported_media_type'],
      [V1, { 'content-encoding': 'gzip' }, 415, 'unsupported_media_type'],
      ['{', { 'content-type': 'application/json' }, 400, 'invalid_json'],
      ['[]', { 'content-type': 'application/json' }, 400, 'invalid_request'],
      [{ html: ' ', css: '\n', js: '' }, {}, 400, 'empty_template'],
      [{ ...V1, note: '字'.repeat(201) }, {}, 400, 'invalid_request'],
      [{ html: '字'.repeat(TEMPLATE_MAX_BYTES / 3), css: 'xxx', js: '' }, {}, 413, 'too_large'],
      [{ html: 'x'.repeat(7 * TEMPLATE_MAX_BYTES), css: '', js: '' }, {}, 413, 'too_large'],
    ];
    for (const [body, headers, status, code] of cases) {
      const r = await req(t, alice, 'POST', '/templates', body, headers);
      expect([r.status, r.body.error.code], JSON.stringify(body).slice(0, 60)).toEqual([status, code]);
      expect(r.body.error.docs).toContain('/agent-guide.md#dashboard');
    }
    const fields = await req(t, alice, 'POST', '/templates', { html: 1, note: 2 });
    expect(fields.body.errors.map((e: Json) => e.field)).toEqual(['html', 'css', 'js', 'note']);
    const slug = await call(agentRequest(t, alice.key.secret, 'POST', '/api/v1/dashboards/Bad_Slug/templates', V1));
    expect([slug.status, slug.body.error.field]).toEqual([400, 'slug']);
    expect(stored(t)).toBe(before);
    // 正好到上限可以，备注正好 200 字可以
    const max = { html: 'x'.repeat(TEMPLATE_MAX_BYTES), css: '', js: '', note: '字'.repeat(200) };
    expect((await req(t, alice, 'POST', '/templates', max)).status).toBe(201);
    // 每个字符都写成 \uXXXX 也一样
    const escaped = JSON.stringify({ ...max, html: '' }).replace('"html":""', `"html":"${'\\u003c'.repeat(TEMPLATE_MAX_BYTES)}"`);
    expect((await req(t, alice, 'POST', '/templates', escaped, { 'content-type': 'application/json' })).status).toBe(201);
  });

  it('内容原样存取：引号、标签、反斜杠、换行、U+2028', async () => {
    const { t, alice } = await setup();
    const odd = { html: '<!--<script>\r\n"\'', css: 'a::after{content:"</style>\\201C"}', js: 'a = "</script>\u2028\\n"' };
    expect((await req(t, alice, 'POST', '/templates', odd)).status).toBe(201);
    expect((await req(t, alice, 'GET', '/templates/1')).body).toMatchObject(odd);
  });

  it(`最多留 ${TEMPLATE_VERSIONS_MAX} 版：删最早的、没在用的，版本号接着往上走`, async () => {
    const { t, alice } = await setup();
    const save = (n: number) => createTemplate(t.deps, alice.space.id, 'work-progress', { ...V1, js: `// ${n}` }, { user: alice.user }, { dryRun: false });
    for (let n = 1; n <= TEMPLATE_VERSIONS_MAX; n++) save(n);
    publishTemplate(t.deps, alice.space.id, 'work-progress', { version: 1, expected: null }, { dryRun: false });
    save(101);
    save(102);
    const { body } = await req(t, alice, 'GET', '/templates');
    const versions = body.templates.map((x: Json) => x.version);
    expect(versions).toHaveLength(TEMPLATE_VERSIONS_MAX);
    expect(versions.slice(0, 2)).toEqual([102, 101]);
    expect(versions.slice(-2)).toEqual([4, 1]);
  });
});

describe('GET /api/v1/dashboards/{slug}/templates[/{version}]', () => {
  it('列表新的在前、不带源码；单独取一版带源码', async () => {
    const { t, alice } = await withTwo();
    const list = await req(t, alice, 'GET', '/templates');
    expect(list.body).toMatchObject({ published: null, templates: [{ version: 2, note: '改成有序' }, { version: 1, note: '第一版' }], next: expect.any(String) });
    expect(JSON.stringify(list.body)).not.toContain('<ul');
    const one = await req(t, alice, 'GET', '/templates/1');
    expect(one.status).toBe(200);
    expect(one.body).toMatchObject({ version: 1, ...V1, published: false, created_by: { kind: 'key', name: 'alice-agent' }, next: expect.any(String) });
    // 给 Agent 的响应里没有沙箱地址
    expect(JSON.stringify([list.body, one.body])).not.toContain('/api/box/');
  });

  it('没有这个工作台、没有这一版：404，各有各的错误码', async () => {
    const { t, alice } = await setup();
    for (const path of ['/templates', '/templates/1']) expect((await req(t, alice, 'GET', path)).body.error.code).toBe('dashboard_not_found');
    await req(t, alice, 'POST', '/templates', V1);
    for (const v of ['2', '0', 'abc', '1.5']) {
      const r = await req(t, alice, 'GET', `/templates/${v}`);
      expect([r.status, r.body.error.code], v).toEqual([404, 'template_not_found']);
    }
  });
});

describe('PUT /api/v1/dashboards/{slug}/template', () => {
  it('发布、换新版、回退到旧版、停用；不改快照的 revision、updated_at 等任何一列', async () => {
    const { t, alice } = await withTwo();
    t.deps.db.run("UPDATE dashboards SET revision = 7, content_hash = 'h', checked_at = 'c', updated_at = 'u', data = '{}', key_name = 'k'");
    const row = () => t.deps.db.get<Record<string, unknown>>('SELECT * FROM dashboards')!;
    const { template_version: _none, ...snapshot } = row();
    for (const [version, expected_version] of [[1, null], [2, 1], [1, 2], [null, 1]] as const) {
      const r = await req(t, alice, 'PUT', '/template', { version, expected_version });
      expect([r.status, r.body.published]).toEqual([200, version]);
      expect(row()).toEqual({ ...snapshot, template_version: version });
      const list = (await req(t, alice, 'GET', '/templates')).body;
      expect(list.published).toBe(version);
      expect(list.templates.filter((x: Json) => x.published).map((x: Json) => x.version)).toEqual(version === null ? [] : [version]);
    }
  });

  it('以为在用的那一版对不上：409 template_conflict，带 current，不覆盖；两个人同时换只有一个成功', async () => {
    const { t, alice } = await withTwo();
    const both = await Promise.all([1, 2].map((version) => req(t, alice, 'PUT', '/template', { version, expected_version: null })));
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    const lost = both.find((r) => r.status === 409)!;
    const won = both.find((r) => r.status === 200)!;
    expect(lost.body.error.code).toBe('template_conflict');
    expect(lost.body.current).toEqual({ version: won.body.published });
    expect(findDashboard(t.deps.db, alice.space.id, 'work-progress')!.template_version).toBe(won.body.published);
    // 停用也要对得上
    expect((await req(t, alice, 'PUT', '/template', { version: null, expected_version: null })).status).toBe(409);
  });

  it('没有这个工作台、没有这一版：404；字段写错 400', async () => {
    const { t, alice } = await setup();
    expect((await req(t, alice, 'PUT', '/template', { version: 1, expected_version: null })).body.error.code).toBe('dashboard_not_found');
    await req(t, alice, 'POST', '/templates', V1);
    const missing = await req(t, alice, 'PUT', '/template', { version: 9, expected_version: null });
    expect([missing.status, missing.body.error.code]).toEqual([404, 'template_not_found']);
    for (const [body, fields] of [
      [{}, ['version', 'expected_version']],
      [{ version: 1 }, ['expected_version']],
      [{ version: 0, expected_version: '1' }, ['version', 'expected_version']],
      [{ version: 1.5, expected_version: null }, ['version']],
    ] as const) {
      const r = await req(t, alice, 'PUT', '/template', body);
      expect(r.status).toBe(400);
      expect(r.body.errors.map((e: Json) => e.field)).toEqual(fields);
    }
  });

  it('dry_run：照样查版本和冲突，什么都不写', async () => {
    const { t, alice } = await withTwo();
    const before = stored(t);
    const ok = await req(t, alice, 'PUT', '/template?dry_run=true', { version: 2, expected_version: null });
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ dry_run: true, published: 2 });
    expect((await req(t, alice, 'PUT', '/template?dry_run=true', { version: 2, expected_version: 1 })).status).toBe(409);
    expect((await req(t, alice, 'PUT', '/template?dry_run=true', { version: 9, expected_version: null })).status).toBe(404);
    expect(stored(t)).toBe(before);
  });
});

describe('权限', () => {
  const calls = [
    ['GET', '/templates'],
    ['GET', '/templates/1'],
    ['POST', '/templates', V2],
    ['PUT', '/template', { version: 1, expected_version: null }],
  ] as const;

  it('不带 key、错的 key：401；吊销的 key 和停用的用户也一样；都没有写进去', async () => {
    const { t, alice } = await setup();
    await req(t, alice, 'POST', '/templates', V1);
    const before = stored(t);
    const all = async (secret: string | null) => {
      for (const [method, path, body] of calls) expect((await agentRequest(t, secret, method, `${BASE}${path}`, body)).status, `${method} ${path}`).toBe(401);
    };
    await all(null);
    await all(`${alice.key.secret.slice(0, -1)}${alice.key.secret.endsWith('A') ? 'B' : 'A'}`);
    t.deps.db.run("UPDATE users SET disabled_at = 'x' WHERE id = ?", alice.user.id);
    await all(alice.key.secret);
    t.deps.db.run('UPDATE users SET disabled_at = NULL');
    t.deps.db.run("UPDATE api_keys SET revoked_at = 'x' WHERE id = ?", alice.key.id);
    await all(alice.key.secret);
    expect(stored(t)).toBe(before);
  });

  it('读请求体期间 key 被吊销：不写', async () => {
    const { t, alice } = await setup();
    const before = stored(t);
    const body = new ReadableStream<Uint8Array>({
      pull(ctl) {
        t.deps.db.run("UPDATE api_keys SET revoked_at = 'x' WHERE id = ?", alice.key.id);
        ctl.enqueue(new TextEncoder().encode(JSON.stringify(V1)));
        ctl.close();
      },
    }, { highWaterMark: 0 });
    const r = await call(
      t.app.request(`${BASE}/templates`, {
        method: 'POST',
        headers: { authorization: `Bearer ${alice.key.secret}`, 'content-type': 'application/json' },
        body,
        duplex: 'half',
      } as RequestInit),
    );
    expect([r.status, r.body.error.code]).toEqual([401, 'key_revoked']);
    expect(stored(t)).toBe(before);
  });

  it('别的空间的 key（同一个用户的别的空间也一样）看不到、碰不到；两个空间里同名的工作台互不影响', async () => {
    const { t, alice, bob } = await withTwo();
    const second = createSpace(t, alice.user, '另一个空间');
    const other = { ...alice, space: second, key: createKey(t, second) };
    for (const who of [bob, other]) {
      for (const [method, path] of [calls[0], calls[1], calls[3]]) {
        const r = await req(t, who, method, path, method === 'PUT' ? calls[3][2] : undefined);
        expect([r.status, r.body.error.code], `${method} ${path}`).toEqual([404, 'dashboard_not_found']);
      }
    }
    // bob 也建一个同名的：从第 1 版开始，发布只影响自己的
    expect((await req(t, bob, 'POST', '/templates', { ...V1, html: 'bob' })).body.template.version).toBe(1);
    expect((await req(t, bob, 'PUT', '/template', { version: 1, expected_version: null })).status).toBe(200);
    expect(findDashboard(t.deps.db, alice.space.id, 'work-progress')!.template_version).toBeNull();
    expect((await req(t, alice, 'GET', '/templates')).body.templates).toHaveLength(2);
    expect((await req(t, bob, 'GET', '/templates/2')).status).toBe(404);
    expect((await req(t, bob, 'GET', '/templates/1')).body.html).toBe('bob');
  });
});

describe('提醒：沙箱里不起作用的写法', () => {
  const warn = (t: Partial<typeof V1>, boxOrigin: string | null = null) =>
    templateWarnings({ publicUrl: 'https://briefing.example.com', boxOrigin } as TestContext['deps']['config'], { html: '', css: '', js: '', ...t }).map((w) => `${w.field}:${w.code}`);

  it('外部的脚本、样式、图片', () => {
    for (const html of [
      '<script src="https://cdn.example.com/a.js"></script>',
      "<SCRIPT defer src='//cdn.example.com/a.js'></SCRIPT>",
      '<script\nsrc=/other/a.js></script>',
      '<link rel="stylesheet" href="https://cdn.example.com/a.css">',
      '<img alt="x" src="https://example.com/a.png">',
      '<img src=a.png',
    ]) {
      expect(warn({ html }), html).toEqual(['html:external_resource']);
    }
  });

  it('/box-lib/ 里的 ECharts、Mermaid 是允许的，不提醒；data: 图片、内联脚本、别的属性也不提醒', () => {
    for (const html of [
      '<script src="/box-lib/echarts.min.js"></script><script src="/box-lib/mermaid.min.js"></script>',
      '<script src="https://briefing.example.com/box-lib/echarts.min.js"></script>',
      '<img src="data:image/png;base64,AA==">',
      '<script>var a = 1</script><script data-src="https://example.com/a.js"></script><scripts src="x">',
      '<a href="https://example.com/">链接</a>',
    ]) {
      expect(warn({ html }), html).toEqual([]);
    }
    // 设了 BOX_ORIGIN 时内置库在那个源上
    expect(warn({ html: '<script src="https://box.example.net/box-lib/echarts.min.js"></script>' }, 'https://box.example.net')).toEqual([]);
    expect(warn({ html: '<script src="https://briefing.example.com/box-lib/echarts.min.js"></script>' }, 'https://box.example.net')).toEqual(['html:external_resource']);
  });

  it('css 的 @import 和外部 url()；js 里的联网、存储、cookie；写在 html 里的也看', () => {
    expect(warn({ css: '@import "https://example.com/a.css";' })).toEqual(['css:external_css']);
    expect(warn({ css: 'a{background:url( "https://example.com/a.png")}' })).toEqual(['css:external_css']);
    expect(warn({ css: 'a{background:url(  data:image/png;base64,AA==);mask:url(#m);b:url("")}' })).toEqual([]);
    for (const js of ['fetch("/x")', 'new XMLHttpRequest()', 'new WebSocket(u)', 'localStorage.a', 'document.cookie']) expect(warn({ js }), js).toEqual(['js:blocked_api']);
    expect(warn({ js: 'prefetch(1); var fetched = 2; dashboard.onData(draw)' })).toEqual([]);
    expect(warn({ html: '<style>@import "x";</style><script>fetch("/x")</script>' })).toEqual(['html:external_css', 'html:blocked_api']);
    const [w] = templateWarnings({ publicUrl: 'https://briefing.example.com', boxOrigin: null } as TestContext['deps']['config'], { html: '', css: '', js: 'fetch(1); fetch (2); localStorage.a' });
    expect(w!.message).toContain('fetch、localStorage');
    expect(w!.message).toContain('dashboard.onData');
  });

  it('故意写得很怪的 512 KiB 也很快', () => {
    const fill = (s: string) => s.repeat(Math.floor(TEMPLATE_MAX_BYTES / s.length));
    const t0 = performance.now();
    for (const s of ['<script ', '<img src', '<script src="', 'src ', ' ']) warn({ html: `<script ${fill(s)}` });
    for (const s of ['url(', 'url( ', ' ', '@']) warn({ css: `url(${fill(s)}` });
    for (const s of ['fetch ', ' ', 'document.']) warn({ js: `fetch${fill(s)}` });
    expect(performance.now() - t0).toBeLessThan(2000);
  });
});

it('issueDashboardUrl：站内路径，设了 BOX_ORIGIN 时是那个源的完整地址', async () => {
  const { t } = await setup();
  expect(issueDashboardUrl(t.deps, 'db_abc', 3)).toMatch(/^\/api\/box\/db_abc\.3\.\d+\.[A-Za-z0-9_-]{43}\/view$/);
  const deps = { ...t.deps, config: { ...t.deps.config, boxOrigin: 'https://box.example.net' } };
  expect(issueDashboardUrl(deps, 'db_abc', 3)).toMatch(/^https:\/\/box\.example\.net\/api\/box\/db_abc\.3\..+\/view$/);
});
