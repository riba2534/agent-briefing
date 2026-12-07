/**
 * 网页列表的顺序按 Agent 发布当前版本的时间：待处理最早来的在前，其他列表最新发来的在前；
 * 取走、移动、归档、恢复、撤回都不改变页面在列表里的位置，发新版本才会排到待处理的最后。
 */
import { describe, expect, it } from 'vitest';
import type { PageListResponse } from '../../shared/web-api';
import { agentRequest, call, publish, revised, setup, submit, webRequest, withSlug, EXAMPLE_MD, type Actor } from '../pages/test-fixtures';
import type { TestContext } from '../test/helpers';

function tick(t: TestContext, ms = 1000): void {
  t.clock.now = new Date(t.clock.now.getTime() + ms);
}

async function ids(t: TestContext, a: Actor, status: string): Promise<string[]> {
  const r = await call(webRequest(t, a.auth, 'GET', `/api/web/spaces/${a.space.id}/pages?status=${status}`));
  return (r.body as PageListResponse).items.map((i) => i.id);
}

describe('网页列表的顺序', () => {
  it('待处理按发布时间从早到晚；取走、移动、归档后恢复、撤回不改位置；发新版本排到最后；其他列表从新到旧', async () => {
    const { t, alice } = await setup();
    const page: Record<'A' | 'B' | 'C' | 'D', { id: string; slug: string; at: string }> = {} as never;
    for (const k of ['A', 'B', 'C', 'D'] as const) {
      tick(t);
      const slug = `p-${k.toLowerCase()}`;
      page[k] = { id: (await publish(t, alice.key.secret, withSlug(EXAMPLE_MD, slug))).page.id, slug, at: t.clock.now.toISOString() };
    }
    const { A, B, C, D } = page;
    expect(await ids(t, alice, 'pending')).toEqual([A.id, B.id, C.id, D.id]);

    // 每一步都改了 updated_at：A 归档又恢复、B 移到别的目录、C 提交后撤回、D 提交后被 Agent 取走
    tick(t);
    expect((await call(webRequest(t, alice.auth, 'POST', `/api/web/pages/${A.id}/archive`))).status).toBe(200);
    tick(t);
    expect((await call(webRequest(t, alice.auth, 'POST', `/api/web/pages/${A.id}/restore`))).status).toBe(200);
    tick(t);
    expect((await call(webRequest(t, alice.auth, 'POST', `/api/web/pages/${B.id}/move`, { folderId: null }))).status).toBe(200);
    tick(t);
    expect((await submit(t, alice.auth, C.id, { version: 1, verdict: 'on_hold' })).status).toBe(200);
    tick(t);
    expect((await call(webRequest(t, alice.auth, 'POST', `/api/web/pages/${C.id}/review/reopen`, { version: 1 }))).status).toBe(200);
    tick(t);
    const allBefore = await ids(t, alice, 'all');
    expect(allBefore).toEqual([D.id, C.id, B.id, A.id]);
    expect((await submit(t, alice.auth, D.id, { version: 1, verdict: 'not_mine' })).status).toBe(200);
    tick(t);
    expect((await call(agentRequest(t, alice.key.secret, 'GET', `/api/v1/pages/${D.slug}/review`))).body.status).toBe('collected');

    expect(await ids(t, alice, 'pending')).toEqual([A.id, B.id, C.id]);
    expect(await ids(t, alice, 'all')).toEqual(allBefore);
    expect(await ids(t, alice, 'collected')).toEqual([D.id]);

    // A 发了第 2 版：现在才来，排到待处理的最后；全部里排到最前
    tick(t);
    expect((await call(agentRequest(t, alice.key.secret, 'PUT', `/api/v1/pages/${A.slug}`, revised(withSlug(EXAMPLE_MD, A.slug), 'v2')))).status).toBe(200);
    expect(await ids(t, alice, 'pending')).toEqual([B.id, C.id, A.id]);
    expect(await ids(t, alice, 'all')).toEqual([A.id, D.id, C.id, B.id]);

    // 列表项带 publishedAt（当前版本的发布时间），updatedAt 照旧是最近一次变动
    const r = await call(webRequest(t, alice.auth, 'GET', `/api/web/spaces/${alice.space.id}/pages?status=pending`));
    const [first] = (r.body as PageListResponse).items;
    expect(first!.id).toBe(B.id);
    expect(first!.publishedAt).toBe(B.at);
    expect(first!.publishedAt! < first!.updatedAt).toBe(true);
  });
});
