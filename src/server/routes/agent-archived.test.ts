/**
 * 取批阅结果时识别「已归档」：取不到结果且页面已归档返回 status: archived，等待中被归档立即返回。
 */
import type { EventEmitter } from 'node:events';
import { describe, expect, it } from 'vitest';
import { EXAMPLE_MD, RECOMMENDED_ANSWERS, agentRequest, call, publish, revised, setup, submit, webRequest } from '../pages/test-fixtures';
import type { TestContext } from '../test/helpers';
import { MAX_WAITS_PER_KEY } from '../pages/wait';
import { ARCHIVED_HOLD_SECONDS } from './agent-api';

const BASE = 'https://briefing.example.com';
const REVIEW = '/api/v1/pages/db-daily-backup/review';

/**
 * 挂一个可以断开的 review 请求。事件没唤醒它时 3 秒后断开（返回 waited_seconds ≥ 3 的响应），
 * 这样漏发事件的实现会让断言失败，而不是让测试一直挂着。
 */
function hang(t: TestContext, secret: string, path: string) {
  const ctl = new AbortController();
  const started = Date.now();
  const guard = setTimeout(() => ctl.abort(), 3000);
  const res = call(t.app.request(new Request(`${BASE}${path}`, { headers: { authorization: `Bearer ${secret}` }, signal: ctl.signal })));
  return {
    ctl,
    async done() {
      const r = await res;
      clearTimeout(guard);
      return { ...r, elapsed: Date.now() - started };
    },
  };
}

const tick = (ms = 50) => new Promise((r) => setTimeout(r, ms));

function listeners(t: TestContext, pageId: string): number {
  const emitter = (t.deps.events as unknown as { emitter: EventEmitter }).emitter;
  return emitter.listenerCount(`review:${pageId}`);
}

describe('GET /api/v1/pages/{ref}/review：页面已归档', () => {
  it('待批阅的页面被网页端归档后取结果（wait=0）：archived，next 说明不要再等、用 PUT 发新版本', async () => {
    const { t, alice } = await setup();
    const created = await publish(t, alice.key.secret);
    const archive = await call(webRequest(t, alice.auth, 'POST', `/api/web/pages/${created.page.id}/archive`));
    expect(archive.status).toBe(200);

    for (const path of [REVIEW, `${REVIEW}?wait=0`, `${REVIEW}?peek=true`]) {
      const r = await call(agentRequest(t, alice.key.secret, 'GET', path));
      expect(r.status).toBe(200);
      expect(r.body).toEqual({
        status: 'archived',
        version: 1,
        review: null,
        waited_seconds: 0,
        archived_at: t.clock.now.toISOString(),
        next: expect.any(String),
      });
      expect(r.body.next).toContain('不要再等');
      expect(r.body.next).toContain('不要再轮询');
      expect(r.body.next).toContain('先问用户');
      expect(r.body.next).toContain('PUT /api/v1/pages/db-daily-backup');
      expect(r.body.next).toContain('自动取消归档');
    }

    // 已经归档时带 wait：挂 min(wait, ARCHIVED_HOLD_SECONDS) 秒再返回 archived，不让循环脚本空转
    const waited = await hang(t, alice.key.secret, `${REVIEW}?wait=1`).done();
    expect(waited.elapsed).toBeGreaterThanOrEqual(900);
    expect(waited.body).toMatchObject({ status: 'archived', waited_seconds: 1 });

    // 没有 slug 的页面，next 里用 id
    const noSlug = await publish(t, alice.key.secret, EXAMPLE_MD.replace(/^slug: .*\n/m, ''));
    await webRequest(t, alice.auth, 'POST', `/api/web/pages/${noSlug.page.id}/archive`);
    const byId = await call(agentRequest(t, alice.key.secret, 'GET', `/api/v1/pages/${noSlug.page.id}/review`));
    expect(byId.body.status).toBe('archived');
    expect(byId.body.next).toContain(`PUT /api/v1/pages/${noSlug.page.id}`);
  });

  it('wait=50 等待中被网页端归档：立即返回 archived', async () => {
    const { t, alice } = await setup();
    const created = await publish(t, alice.key.secret);
    const waiting = hang(t, alice.key.secret, `${REVIEW}?wait=50`);
    await tick();
    expect(listeners(t, created.page.id)).toBe(1);
    t.clock.now = new Date(t.clock.now.getTime() + 60_000);
    const archive = await call(webRequest(t, alice.auth, 'POST', `/api/web/pages/${created.page.id}/archive`));
    expect(archive.status).toBe(200);
    const r = await waiting.done();
    expect(r.elapsed).toBeLessThan(2000);
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ status: 'archived', version: 1, review: null, waited_seconds: 0, archived_at: t.clock.now.toISOString() });
    expect(r.body).not.toHaveProperty('current_version');
    expect(listeners(t, created.page.id)).toBe(0);

    // 重复归档不报错
    const again = await call(webRequest(t, alice.auth, 'POST', `/api/web/pages/${created.page.id}/archive`));
    expect(again.status).toBe(200);
    expect(again.body.page.status).toBe('archived');
  });

  it('wait=50 等待中被 Agent 端归档：立即返回 archived', async () => {
    const { t, alice } = await setup();
    const created = await publish(t, alice.key.secret);
    const waiting = hang(t, alice.key.secret, `${REVIEW}?wait=50`);
    await tick();
    const archive = await call(agentRequest(t, alice.key.secret, 'POST', '/api/v1/pages/db-daily-backup/archive'));
    expect(archive.status).toBe(200);
    const r = await waiting.done();
    expect(r.elapsed).toBeLessThan(2000);
    expect(r.body).toMatchObject({ status: 'archived', version: 1, waited_seconds: 0 });
    expect(listeners(t, created.page.id)).toBe(0);

    const again = await call(agentRequest(t, alice.key.secret, 'POST', '/api/v1/pages/db-daily-backup/archive'));
    expect(again.status).toBe(200);
  });

  it('已提交、还没取走、之后被归档：照样取到完整结果（peek 为 reviewed，取走为 collected）', async () => {
    const { t, alice } = await setup();
    const created = await publish(t, alice.key.secret);
    await submit(t, alice.auth, created.page.id, { version: 1, verdict: 'revise', answers: RECOMMENDED_ANSWERS, comment: '再补一点' });
    await webRequest(t, alice.auth, 'POST', `/api/web/pages/${created.page.id}/archive`);

    const peek = await call(agentRequest(t, alice.key.secret, 'GET', `${REVIEW}?peek=true`));
    expect(peek.body.status).toBe('reviewed');
    expect(peek.body.review).toMatchObject({ verdict: 'revise', comment: '再补一点', collected_at: null });
    expect(peek.body.markdown).toContain('批阅结果');

    const taken = await call(agentRequest(t, alice.key.secret, 'GET', `${REVIEW}?wait=50`));
    expect(taken.body.status).toBe('collected');
    expect(taken.body.review.verdict).toBe('revise');
    expect(taken.body.review.collected_at).toBe(t.clock.now.toISOString());
    // 取走之后再读仍然是结果，不是 archived
    const again = await call(agentRequest(t, alice.key.secret, 'GET', REVIEW));
    expect(again.body.status).toBe('collected');
    expect(again.body.review).toEqual(taken.body.review);
  });

  it('归档后发布新版本：自动取消归档，取结果回到 pending', async () => {
    const { t, alice } = await setup();
    const created = await publish(t, alice.key.secret);
    await agentRequest(t, alice.key.secret, 'POST', '/api/v1/pages/db-daily-backup/archive');
    expect((await call(agentRequest(t, alice.key.secret, 'GET', REVIEW))).body.status).toBe('archived');

    const v2 = await call(agentRequest(t, alice.key.secret, 'PUT', '/api/v1/pages/db-daily-backup', revised(EXAMPLE_MD, 'v2')));
    expect(v2.status).toBe(200);
    expect(v2.body.page.status).toBe('pending');
    const r = await call(agentRequest(t, alice.key.secret, 'GET', REVIEW));
    expect(r.body).toMatchObject({ status: 'pending', version: 2, review: null });
    expect(r.body).not.toHaveProperty('archived_at');
    // 旧版本回到「这一版不是最新」的 pending
    const old = await call(agentRequest(t, alice.key.secret, 'GET', `${REVIEW}?version=1`));
    expect(old.body).toMatchObject({ status: 'pending', version: 1, current_version: 2 });

    // 网页端恢复同样回到 pending
    await webRequest(t, alice.auth, 'POST', `/api/web/pages/${created.page.id}/archive`);
    expect((await call(agentRequest(t, alice.key.secret, 'GET', REVIEW))).body.status).toBe('archived');
    await webRequest(t, alice.auth, 'POST', `/api/web/pages/${created.page.id}/restore`);
    expect((await call(agentRequest(t, alice.key.secret, 'GET', REVIEW))).body.status).toBe('pending');
  });

  it('请求旧版本且页面已归档：archived 优先于「不是最新」，带 current_version；旧版本已提交的结果照样能取', async () => {
    const { t, alice } = await setup();
    const created = await publish(t, alice.key.secret);
    await agentRequest(t, alice.key.secret, 'PUT', '/api/v1/pages/db-daily-backup', revised(EXAMPLE_MD, 'v2'));
    await submit(t, alice.auth, created.page.id, { version: 2, verdict: 'reject', comment: '不做了' });
    await agentRequest(t, alice.key.secret, 'PUT', '/api/v1/pages/db-daily-backup', revised(EXAMPLE_MD, 'v3'));
    await webRequest(t, alice.auth, 'POST', `/api/web/pages/${created.page.id}/archive`);
    for (const path of [`${REVIEW}?version=1`, `${REVIEW}?version=1&wait=50`]) {
      const started = Date.now();
      const r = await call(agentRequest(t, alice.key.secret, 'GET', path));
      expect(Date.now() - started).toBeLessThan(1000);
      expect(r.body).toMatchObject({ status: 'archived', version: 1, review: null, waited_seconds: 0, current_version: 3 });
      expect(r.body.archived_at).toBe(t.clock.now.toISOString());
      expect(r.body.next).toContain('不要再等');
    }
    const v2 = await call(agentRequest(t, alice.key.secret, 'GET', `${REVIEW}?version=2`));
    expect(v2.body).toMatchObject({ status: 'collected', version: 2 });
    expect(v2.body.review.verdict).toBe('reject');
  });

  it(`返回 archived 后释放等待名额（每个 key ${MAX_WAITS_PER_KEY} 个）和监听`, async () => {
    const { t, alice } = await setup();
    const created = await publish(t, alice.key.secret);
    const first = Array.from({ length: MAX_WAITS_PER_KEY }, () => hang(t, alice.key.secret, `${REVIEW}?wait=50`));
    await tick();
    expect(listeners(t, created.page.id)).toBe(MAX_WAITS_PER_KEY);
    const full = await call(agentRequest(t, alice.key.secret, 'GET', '/api/v1/pages/db-daily-backup/review?wait=50'));
    expect(full.status).toBe(429);

    await webRequest(t, alice.auth, 'POST', `/api/web/pages/${created.page.id}/archive`);
    for (const w of first) {
      const r = await w.done();
      expect(r.elapsed).toBeLessThan(2000);
      expect(r.body.status).toBe('archived');
    }
    expect(listeners(t, created.page.id)).toBe(0);

    // 恢复后重新挂满 5 个都能进入等待（名额已全部释放），第 6 个才 429
    await webRequest(t, alice.auth, 'POST', `/api/web/pages/${created.page.id}/restore`);
    const second = Array.from({ length: MAX_WAITS_PER_KEY }, () => hang(t, alice.key.secret, `${REVIEW}?wait=50`));
    await tick();
    expect(listeners(t, created.page.id)).toBe(MAX_WAITS_PER_KEY);
    const sixth = await call(agentRequest(t, alice.key.secret, 'GET', '/api/v1/pages/db-daily-backup/review?wait=50'));
    expect(sixth.status).toBe(429);
    await agentRequest(t, alice.key.secret, 'POST', '/api/v1/pages/db-daily-backup/archive');
    for (const w of second) expect((await w.done()).body.status).toBe('archived');
    expect(listeners(t, created.page.id)).toBe(0);
  });
  it(`已经归档时 wait=50 最多挂 ${ARCHIVED_HOLD_SECONDS} 秒就返回 archived`, async () => {
    const { t, alice } = await setup();
    const created = await publish(t, alice.key.secret);
    await webRequest(t, alice.auth, 'POST', `/api/web/pages/${created.page.id}/archive`);
    const started = Date.now();
    const r = await call(agentRequest(t, alice.key.secret, 'GET', `${REVIEW}?wait=50`));
    const elapsed = Date.now() - started;
    expect(r.body).toMatchObject({ status: 'archived', waited_seconds: ARCHIVED_HOLD_SECONDS });
    expect(elapsed).toBeGreaterThanOrEqual(ARCHIVED_HOLD_SECONDS * 1000 - 100);
    expect(elapsed).toBeLessThan(ARCHIVED_HOLD_SECONDS * 1000 + 1500);
    expect(listeners(t, created.page.id)).toBe(0);
  }, 15_000);

  it('已归档的页面不能提交批阅（409 page_archived），恢复后可以；归档前提交的，查状态时提示去取', async () => {
    const { t, alice } = await setup();
    const created = await publish(t, alice.key.secret);
    await webRequest(t, alice.auth, 'POST', `/api/web/pages/${created.page.id}/archive`);
    const rejected = await submit(t, alice.auth, created.page.id, { version: 1, verdict: 'approve', answers: RECOMMENDED_ANSWERS, comment: '' });
    expect(rejected.status).toBe(409);
    expect(rejected.body.error.code).toBe('page_archived');
    expect((await call(agentRequest(t, alice.key.secret, 'GET', REVIEW))).body.status).toBe('archived');

    await webRequest(t, alice.auth, 'POST', `/api/web/pages/${created.page.id}/restore`);
    const ok = await submit(t, alice.auth, created.page.id, { version: 1, verdict: 'approve', answers: RECOMMENDED_ANSWERS, comment: '' });
    expect(ok.status).toBe(200);
    await webRequest(t, alice.auth, 'POST', `/api/web/pages/${created.page.id}/archive`);
    const status = await call(agentRequest(t, alice.key.secret, 'GET', '/api/v1/pages/db-daily-backup'));
    expect(status.body.page.status).toBe('archived');
    expect(status.body.next).toContain('还没取走');
    expect(status.body.next).toContain('/api/v1/pages/db-daily-backup/review');
    expect((await call(agentRequest(t, alice.key.secret, 'GET', REVIEW))).body.status).toBe('collected');
  });
});
