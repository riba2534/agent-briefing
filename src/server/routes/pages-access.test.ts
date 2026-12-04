/**
 * 越权：A 的 key、A 的会话都不能读写 B 的页面，返回和不存在相同的 404，并且 B 的数据不变。
 */
import { describe, expect, it } from 'vitest';
import {
  EXAMPLE_MD,
  RECOMMENDED_ANSWERS,
  agentRequest,
  annotate,
  blockIn,
  call,
  publish,
  revised,
  setup,
  submit,
  webRequest,
} from '../pages/test-fixtures';
import type { TestContext } from '../test/helpers';
import { createSpace } from '../test/helpers';

function snapshot(t: TestContext, pageId: string) {
  const db = t.deps.db;
  return JSON.stringify({
    page: db.all('SELECT * FROM pages WHERE id = ?', pageId),
    versions: db.all('SELECT * FROM page_versions WHERE page_id = ? ORDER BY version', pageId),
    reviews: db.all('SELECT * FROM reviews WHERE page_id = ? ORDER BY version', pageId),
    annotations: db.all('SELECT * FROM annotations WHERE page_id = ? ORDER BY id', pageId),
  });
}

/** B 建一个页面，提交了批阅（还没被取走），并有一条批注。 */
async function bobPage(t: TestContext, bob: Awaited<ReturnType<typeof setup>>['bob']) {
  const created = await publish(t, bob.key.secret);
  const an = await annotate(t, bob.auth, created.page.id, { version: 1, block: blockIn(EXAMPLE_MD, '背景'), body: 'B 的批注' });
  expect(an.status).toBe(201);
  const sub = await submit(t, bob.auth, created.page.id, { version: 1, verdict: 'revise', answers: RECOMMENDED_ANSWERS });
  expect(sub.status).toBe(200);
  return { pageId: created.page.id as string, annotationId: an.body.annotation.id as string };
}

describe('Agent API 越权', () => {
  it('A 的 key 用 id 访问 B 的页面：GET、PUT、review、source、archive 全部 404，B 的数据不变、没被取走', async () => {
    const { t, alice, bob } = await setup();
    const { pageId } = await bobPage(t, bob);
    const before = snapshot(t, pageId);
    const k = alice.key.secret;
    const reqs: [string, string, string?][] = [
      ['GET', `/api/v1/pages/${pageId}`],
      ['PUT', `/api/v1/pages/${pageId}`, revised(EXAMPLE_MD, 'evil')],
      ['PUT', `/api/v1/pages/${pageId}?dry_run=true`, revised(EXAMPLE_MD, 'evil')],
      ['GET', `/api/v1/pages/${pageId}/review`],
      ['GET', `/api/v1/pages/${pageId}/review?peek=true`],
      ['GET', `/api/v1/pages/${pageId}/review?version=1&wait=1`],
      ['GET', `/api/v1/pages/${pageId}/source`],
      ['GET', `/api/v1/pages/${pageId}/source?version=1`],
      ['POST', `/api/v1/pages/${pageId}/archive`],
    ];
    for (const [method, path, body] of reqs) {
      const r = await call(agentRequest(t, k, method, path, body));
      expect(r.status, `${method} ${path}`).toBe(404);
      expect(r.body.error.code).toBe('page_not_found');
      expect(r.body.error.hint).toContain('agent-guide.md');
    }
    expect(snapshot(t, pageId)).toBe(before);
    const review = t.deps.db.get<{ collected_at: string | null }>('SELECT collected_at FROM reviews WHERE page_id = ?', pageId)!;
    expect(review.collected_at).toBeNull();
    expect(t.deps.db.get<{ status: string }>('SELECT status FROM pages WHERE id = ?', pageId)!.status).toBe('reviewed');
  });

  it('A 的 key 用 slug 访问：只会找到自己空间的同名页面，B 的页面不受影响', async () => {
    const { t, alice, bob } = await setup();
    const { pageId } = await bobPage(t, bob);
    const before = snapshot(t, pageId);
    const k = alice.key.secret;
    // A 的空间里还没有这个 slug
    for (const [method, path, body] of [
      ['GET', '/api/v1/pages/db-daily-backup'],
      ['PUT', '/api/v1/pages/db-daily-backup', revised(EXAMPLE_MD, 'evil')],
      ['GET', '/api/v1/pages/db-daily-backup/review'],
      ['GET', '/api/v1/pages/db-daily-backup/source'],
      ['POST', '/api/v1/pages/db-daily-backup/archive'],
    ] as [string, string, string?][]) {
      const r = await call(agentRequest(t, k, method, path, body));
      expect(r.status, `${method} ${path}`).toBe(404);
    }
    // A 建同 slug 的页面：不会被当成 B 的页面重放或冲突
    const mine = await call(agentRequest(t, k, 'POST', '/api/v1/pages', revised(EXAMPLE_MD, 'A')));
    expect(mine.status).toBe(201);
    expect(mine.body.page.id).not.toBe(pageId);
    const status = await call(agentRequest(t, k, 'GET', '/api/v1/pages/db-daily-backup'));
    expect(status.body.page.id).toBe(mine.body.page.id);
    const review = await call(agentRequest(t, k, 'GET', '/api/v1/pages/db-daily-backup/review'));
    expect(review.body.status).toBe('pending');
    await agentRequest(t, k, 'PUT', '/api/v1/pages/db-daily-backup', revised(EXAMPLE_MD, 'A2'));
    await agentRequest(t, k, 'POST', '/api/v1/pages/db-daily-backup/archive');
    expect(snapshot(t, pageId)).toBe(before);
  });

  it('列表和目录只看得到自己空间；replies 不能写到别的空间的批注', async () => {
    const { t, alice, bob } = await setup();
    const { pageId, annotationId } = await bobPage(t, bob);
    const list = await call(agentRequest(t, alice.key.secret, 'GET', '/api/v1/pages?status=all'));
    expect(list.body.items).toEqual([]);
    const reviewed = await call(agentRequest(t, alice.key.secret, 'GET', '/api/v1/pages?status=reviewed'));
    expect(reviewed.body.items).toEqual([]);
    const folders = await call(agentRequest(t, alice.key.secret, 'GET', '/api/v1/folders'));
    expect(folders.body.folders).toEqual([]);

    const before = snapshot(t, pageId);
    const created = await publish(t, alice.key.secret);
    const v2 = await call(
      agentRequest(
        t,
        alice.key.secret,
        'PUT',
        `/api/v1/pages/${created.page.id}`,
        revised(EXAMPLE_MD, 'v2').replace('recommendation:', `replies:\n  - { annotation: ${annotationId}, reply: "越权回复" }\nrecommendation:`),
      ),
    );
    expect(v2.body.replies_applied).toBe(0);
    expect(v2.body.warnings.map((w: { code: string }) => w.code)).toContain('reply_target_not_found');
    expect(snapshot(t, pageId)).toBe(before);
  });

  it('/api/v1 只认 key：带会话 cookie 不带 key 401', async () => {
    const { t, alice } = await setup();
    await publish(t, alice.key.secret);
    for (const path of ['/api/v1/me', '/api/v1/pages', '/api/v1/pages/db-daily-backup/review']) {
      const r = await call(t.app.request(path, { headers: { cookie: alice.auth.cookie } }));
      expect(r.status).toBe(401);
      expect(r.body.error.code).toBe('missing_key');
    }
    const post = await call(
      t.app.request('/api/v1/pages', {
        method: 'POST',
        headers: { cookie: alice.auth.cookie, 'x-csrf-token': alice.auth.csrf, 'content-type': 'text/markdown' },
        body: EXAMPLE_MD,
      }),
    );
    expect(post.status).toBe(401);
  });
});

describe('网页接口越权', () => {
  it('B 的会话访问 A 的页面：详情、草稿、提交、修改批阅、批注增删改、resolve、移动、归档、恢复全部 404', async () => {
    const { t, alice, bob } = await setup();
    const created = await publish(t, alice.key.secret);
    const pageId = created.page.id as string;
    const block = blockIn(EXAMPLE_MD, '背景');
    const an = await annotate(t, alice.auth, pageId, { version: 1, block, body: 'A 的批注' });
    const annotationId = an.body.annotation.id as string;
    const before = snapshot(t, pageId);
    const folder = t.deps.db.get<{ id: string }>("SELECT id FROM folders WHERE path = '/基础设施'")!;

    const reqs: [string, string, unknown?][] = [
      ['GET', `/api/web/pages/${pageId}`],
      ['GET', `/api/web/pages/${pageId}?version=1`],
      ['GET', `/api/web/spaces/${alice.space.id}/pages`],
      ['PUT', `/api/web/pages/${pageId}/review/draft`, { version: 1, answers: {}, comment: 'x' }],
      ['POST', `/api/web/pages/${pageId}/review/submit`, { version: 1, verdict: 'reject', answers: {}, comment: 'x' }],
      ['POST', `/api/web/pages/${pageId}/review/reopen`, { version: 1 }],
      ['POST', `/api/web/pages/${pageId}/annotations`, { version: 1, anchor: { type: 'block', block, section: null }, kind: 'comment', body: 'x' }],
      ['PATCH', `/api/web/annotations/${annotationId}`, { body: 'x' }],
      ['DELETE', `/api/web/annotations/${annotationId}`],
      ['POST', `/api/web/annotations/${annotationId}/resolve`, { resolved: true }],
      ['POST', `/api/web/pages/${pageId}/move`, { folderId: null }],
      ['POST', `/api/web/pages/${pageId}/archive`],
      ['POST', `/api/web/pages/${pageId}/restore`],
    ];
    for (const [method, path, body] of reqs) {
      const r = await call(webRequest(t, bob.auth, method, path, body));
      expect(r.status, `${method} ${path}`).toBe(404);
    }
    expect(snapshot(t, pageId)).toBe(before);

    // B 把自己的页面移到 A 的目录：404，B 的页面不动
    const bobs = await publish(t, bob.key.secret);
    const bobBefore = snapshot(t, bobs.page.id);
    const cross = await call(webRequest(t, bob.auth, 'POST', `/api/web/pages/${bobs.page.id}/move`, { folderId: folder.id }));
    expect(cross.status).toBe(404);
    expect(snapshot(t, bobs.page.id)).toBe(bobBefore);
    // 用别人的目录 id 过滤列表也是 404
    const filter = await call(webRequest(t, bob.auth, 'GET', `/api/web/spaces/${bob.space.id}/pages?folderId=${folder.id}`));
    expect(filter.status).toBe(404);
  });

  it('「下一份」用到的查询只看得到自己的：别人空间的待批阅列表 404，空间列表和自己的待批阅里都没有别人的空间和页面标题', async () => {
    const { t, alice, bob } = await setup();
    const created = await publish(t, alice.key.secret, EXAMPLE_MD.replace(/^title: .*$/m, 'title: A 的秘密方案'));
    await publish(t, bob.key.secret);
    const leak = (body: unknown) => JSON.stringify(body).includes('A 的秘密方案') || JSON.stringify(body).includes(alice.space.name);

    const theirs = await call(webRequest(t, bob.auth, 'GET', `/api/web/spaces/${alice.space.id}/pages?status=pending`));
    expect(theirs.status).toBe(404);
    expect(leak(theirs.body)).toBe(false);
    const spaces = await call(webRequest(t, bob.auth, 'GET', '/api/web/spaces'));
    expect(spaces.status).toBe(200);
    expect(spaces.body.items.map((s: { id: string }) => s.id)).toEqual([bob.space.id]);
    expect(leak(spaces.body)).toBe(false);
    const mine = await call(webRequest(t, bob.auth, 'GET', `/api/web/spaces/${bob.space.id}/pages?status=pending`));
    expect(mine.status).toBe(200);
    expect(mine.body.counts.pending).toBe(1);
    expect(leak(mine.body)).toBe(false);

    // 对照：A 自己看得到
    const own = await call(webRequest(t, alice.auth, 'GET', `/api/web/spaces/${alice.space.id}/pages?status=pending`));
    expect(own.body.items.map((p: { id: string; title: string }) => [p.id, p.title])).toEqual([[created.page.id, 'A 的秘密方案']]);
  });

  it('移到自己另一个空间的目录：400 invalid_move', async () => {
    const { t, alice } = await setup();
    const created = await publish(t, alice.key.secret);
    const other = createSpace(t, alice.user, '另一个空间');
    const now = t.deps.now().toISOString();
    t.deps.db.run(
      "INSERT INTO folders (id, space_id, parent_id, name, path, path_lower, created_at) VALUES ('fd_otherspace00001', ?, NULL, 'x', '/x', '/x', ?)",
      other.id,
      now,
    );
    const r = await call(webRequest(t, alice.auth, 'POST', `/api/web/pages/${created.page.id}/move`, { folderId: 'fd_otherspace00001' }));
    expect(r.status).toBe(400);
    expect(r.body.error.code).toBe('invalid_move');
    const list = await call(webRequest(t, alice.auth, 'GET', `/api/web/spaces/${alice.space.id}/pages?folderId=fd_otherspace00001`));
    expect(list.status).toBe(404);
  });

  it('/api/web 只认会话：只带 Bearer key 401', async () => {
    const { t, alice } = await setup();
    const created = await publish(t, alice.key.secret);
    const headers = { authorization: `Bearer ${alice.key.secret}` };
    for (const path of [`/api/web/pages/${created.page.id}`, `/api/web/spaces/${alice.space.id}/pages`]) {
      const r = await call(t.app.request(path, { headers }));
      expect(r.status).toBe(401);
      expect(r.body.error.code).toBe('not_logged_in');
    }
    const r = await call(
      t.app.request(`/api/web/pages/${created.page.id}/review/submit`, {
        method: 'POST',
        headers: { ...headers, 'content-type': 'application/json' },
        body: JSON.stringify({ version: 1, verdict: 'approve', answers: RECOMMENDED_ANSWERS, comment: '' }),
      }),
    );
    expect(r.status).toBe(401);
    expect(t.deps.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM reviews')!.n).toBe(0);
  });
});
