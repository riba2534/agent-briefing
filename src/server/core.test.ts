import { describe, expect, it } from 'vitest';
import { Hono } from 'hono';
import { hashPassword, verifyPassword } from './auth/password';
import { normalizeFolderPath } from '../shared/folder-path';
import { ensureFolderPath } from './folders';
import { CONTENT_SECURITY_POLICY } from './app';
import { requireApiKey } from './auth/api-keys';
import { csrfProtection, requireUser, sessionMiddleware } from './auth/session';
import { ensureAdmin, findUserByUsername } from './auth/users';
import { getOwnedSpace } from './auth/access';
import type { AppEnv } from './context';
import { createKey, createSpace, createUser, makeTestContext, sessionFor } from './test/helpers';

describe('password', () => {
  it('argon2id 哈希可以校验，错密码不通过', async () => {
    const h = await hashPassword('s3cret-pass');
    expect(h.startsWith('$argon2id$v=19$m=19456,t=2,p=1$')).toBe(true);
    expect(await verifyPassword('s3cret-pass', h)).toBe(true);
    expect(await verifyPassword('s3cret-pasS', h)).toBe(false);
    expect(await verifyPassword('x', 'garbage')).toBe(false);
  });
});

describe('folder path', () => {
  it('规范化路径', () => {
    expect(normalizeFolderPath('//基础设施// 备份 /')).toEqual({ ok: true, path: '/基础设施/备份', segments: ['基础设施', '备份'] });
    expect(normalizeFolderPath('/')).toEqual({ ok: true, path: '/', segments: [] });
    expect(normalizeFolderPath('a/b').ok).toBe(true);
    expect(normalizeFolderPath('/a/../b').ok).toBe(false);
    expect(normalizeFolderPath('/a/\u0001').ok).toBe(false);
    expect(normalizeFolderPath('/1/2/3/4/5/6/7/8/9').ok).toBe(false);
    expect(normalizeFolderPath(`/${'x'.repeat(65)}`).ok).toBe(false);
  });

  it('ensureFolderPath 逐级创建，大小写不敏感复用', async () => {
    const t = makeTestContext();
    const u = await createUser(t, { username: 'alice' });
    const sp = createSpace(t, u);
    const now = t.deps.now().toISOString();
    const a = ensureFolderPath(t.deps.db, sp.id, ['Infra', '备份'], now);
    expect(a.created).toEqual(['/Infra', '/Infra/备份']);
    const b = ensureFolderPath(t.deps.db, sp.id, ['infra', '备份'], now);
    expect(b.created).toEqual([]);
    expect(b.folderId).toBe(a.folderId);
    expect(ensureFolderPath(t.deps.db, sp.id, [], now)).toEqual({ folderId: null, created: [] });
  });
});

describe('healthz 与安全头', () => {
  it('返回版本号并带 CSP', async () => {
    const t = makeTestContext({ commit: 'abc123' });
    const res = await t.app.request('/healthz');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, version: 'abc123' });
    expect(res.headers.get('content-security-policy')).toBe(CONTENT_SECURITY_POLICY);
    expect(res.headers.get('x-frame-options')).toBe('DENY');
  });

  it('未知的 /api 路径返回 JSON 404', async () => {
    const t = makeTestContext();
    const res = await t.app.request('/api/v1/nope-route-xyz/abc/def');
    expect(res.status).toBe(404);
    const body = (await res.json()) as { error: { code: string } };
    expect(body.error.code).toBeTypeOf('string');
  });
});

/** 在测试里挂一个最小路由，验证中间件行为。 */
function probeApp(t: ReturnType<typeof makeTestContext>) {
  const app = new Hono<AppEnv>();
  app.onError((err, c) => {
    const e = err as { status?: number; code?: string };
    return c.json({ code: e.code }, (e.status ?? 500) as 400);
  });
  app.use('/web/*', sessionMiddleware(t.deps), csrfProtection(t.deps));
  app.get('/web/me', requireUser, (c) => c.json({ user: c.get('user')!.username }));
  app.post('/web/do', requireUser, (c) => c.json({ ok: true }));
  app.use('/v1/*', requireApiKey(t.deps));
  app.get('/v1/me', (c) => c.json(c.get('apiKey')));
  return app;
}

describe('会话与 CSRF', () => {
  it('有效会话可以访问，缺 CSRF 的写请求被拒', async () => {
    const t = makeTestContext();
    const u = await createUser(t, { username: 'alice' });
    const auth = sessionFor(t, u);
    const app = probeApp(t);
    expect((await app.request('/web/me')).status).toBe(401);
    const ok = await app.request('/web/me', { headers: { cookie: auth.cookie } });
    expect(ok.status).toBe(200);
    const noCsrf = await app.request('/web/do', { method: 'POST', headers: { cookie: auth.cookie, 'content-type': 'application/json' }, body: '{}' });
    expect(noCsrf.status).toBe(403);
    const formPost = await app.request('/web/do', {
      method: 'POST',
      headers: { cookie: auth.cookie, 'x-csrf-token': auth.csrf, 'content-type': 'application/x-www-form-urlencoded' },
      body: 'a=1',
    });
    expect(formPost.status).toBe(415);
    const crossOrigin = await app.request('/web/do', {
      method: 'POST',
      headers: { cookie: auth.cookie, 'x-csrf-token': auth.csrf, 'content-type': 'application/json', origin: 'https://evil.example.net', host: 'briefing.example.com' },
      body: '{}',
    });
    expect(crossOrigin.status).toBe(403);
    const good = await app.request('/web/do', {
      method: 'POST',
      headers: { cookie: auth.cookie, 'x-csrf-token': auth.csrf, 'content-type': 'application/json', origin: 'https://briefing.example.com' },
      body: '{}',
    });
    expect(good.status).toBe(200);
  });

  it('停用用户和过期会话无效', async () => {
    const t = makeTestContext();
    const u = await createUser(t, { username: 'bob' });
    const auth = sessionFor(t, u);
    const app = probeApp(t);
    t.clock.now = new Date(t.clock.now.getTime() + 31 * 24 * 3600 * 1000);
    expect((await app.request('/web/me', { headers: { cookie: auth.cookie } })).status).toBe(401);
    const u2 = await createUser(t, { username: 'carol' });
    const auth2 = sessionFor(t, u2);
    t.deps.db.run('UPDATE users SET disabled_at = ? WHERE id = ?', t.deps.now().toISOString(), u2.id);
    expect((await app.request('/web/me', { headers: { cookie: auth2.cookie } })).status).toBe(401);
  });
});

describe('API key 鉴权', () => {
  it('区分缺 key、无效 key、吊销的 key', async () => {
    const t = makeTestContext();
    const u = await createUser(t, { username: 'alice' });
    const sp = createSpace(t, u);
    const key = createKey(t, sp);
    const app = probeApp(t);
    const code = async (h: Record<string, string>) => ((await (await app.request('/v1/me', { headers: h })).json()) as { code: string }).code;
    expect(await code({})).toBe('missing_key');
    expect(await code({ authorization: 'Bearer abk_nope' })).toBe('invalid_key');
    // 换掉最后一位造一个无效 key：换成和原来不同的字符，原 key 最后一位是 x 时不能再换成 x
    const tampered = key.secret.slice(0, -1) + (key.secret.endsWith('x') ? 'y' : 'x');
    expect(await code({ authorization: `Bearer ${tampered}` })).toBe('invalid_key');
    const ok = await app.request('/v1/me', { headers: { authorization: `Bearer ${key.secret}` } });
    expect(ok.status).toBe(200);
    expect(((await ok.json()) as { spaceId: string }).spaceId).toBe(sp.id);
    t.deps.db.run('UPDATE api_keys SET revoked_at = ? WHERE id = ?', t.deps.now().toISOString(), key.id);
    expect(await code({ authorization: `Bearer ${key.secret}` })).toBe('key_revoked');
  });

  it('cookie 不能代替 key', async () => {
    const t = makeTestContext();
    const u = await createUser(t, { username: 'alice' });
    const auth = sessionFor(t, u);
    const app = probeApp(t);
    const res = await app.request('/v1/me', { headers: { cookie: auth.cookie } });
    expect(res.status).toBe(401);
  });
});

describe('归属与管理员初始化', () => {
  it('别人的空间返回 404', async () => {
    const t = makeTestContext();
    const a = await createUser(t, { username: 'alice' });
    const b = await createUser(t, { username: 'bob' });
    const sp = createSpace(t, a);
    expect(getOwnedSpace(t.deps.db, a, sp.id).id).toBe(sp.id);
    expect(() => getOwnedSpace(t.deps.db, b, sp.id)).toThrow('空间不存在');
  });

  it('库为空时按环境变量建管理员，已有用户时不动', async () => {
    const t = makeTestContext({ adminUsername: 'Admin_1', adminPassword: 'p@ss-word-123!' });
    const logs: string[] = [];
    expect(await ensureAdmin(t.deps, (m) => logs.push(m))).toBe('created');
    const admin = findUserByUsername(t.deps, 'admin_1');
    expect(admin?.is_admin).toBe(1);
    expect(await verifyPassword('p@ss-word-123!', admin!.password_hash)).toBe(true);
    expect(logs.join('\n')).not.toContain('p@ss-word-123!');
    expect(await ensureAdmin(t.deps, () => {})).toBe('exists');
  });
});

describe('审查修复的回归测试', () => {
  it('网页接口拒绝超过 4 MiB 的请求体（未登录也一样）', async () => {
    const t = makeTestContext();
    const big = JSON.stringify({ username: 'a'.repeat(5 * 1024 * 1024), password: 'x' });
    const res = await t.app.request('/api/web/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: big });
    expect(res.status).toBe(413);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe('too_large');
  });

  it('会话续期时重新下发 cookie', async () => {
    const t = makeTestContext();
    const u = await createUser(t, { username: 'alice' });
    const auth = sessionFor(t, u);
    const first = await t.app.request('/api/web/session', { headers: { cookie: auth.cookie } });
    expect(first.headers.get('set-cookie')).toBeNull();
    t.clock.now = new Date(t.clock.now.getTime() + 10 * 60 * 1000);
    const later = await t.app.request('/api/web/session', { headers: { cookie: auth.cookie } });
    const setCookie = later.headers.get('set-cookie') ?? '';
    expect(setCookie).toContain(auth.cookie);
    expect(setCookie).toContain('Max-Age=2592000');
  });

  it('空间所有者被停用后，他的 key 失效', async () => {
    const t = makeTestContext();
    const u = await createUser(t, { username: 'alice' });
    const sp = createSpace(t, u);
    const key = createKey(t, sp);
    const ok = await t.app.request('/api/v1/me', { headers: { authorization: `Bearer ${key.secret}` } });
    expect(ok.status).toBe(200);
    t.deps.db.run('UPDATE users SET disabled_at = ? WHERE id = ?', t.deps.now().toISOString(), u.id);
    const res = await t.app.request('/api/v1/me', { headers: { authorization: `Bearer ${key.secret}` } });
    expect(res.status).toBe(401);
  });
});

describe('数据库迁移', () => {
  it('已有数据的库在迁移前留快照，新库不留', async () => {
    const fs = await import('node:fs');
    const os = await import('node:os');
    const path = await import('node:path');
    const { Db, migrate } = await import('./db/db');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ab-migrate-'));
    const file = path.join(dir, 'agent-briefing.db');
    const logs: string[] = [];
    const m1 = 'CREATE TABLE t (x INTEGER)';
    const db = new Db(file);
    migrate(db, [m1], (m) => logs.push(m), []);
    db.exec('INSERT INTO t VALUES (42)');
    expect(fs.readdirSync(dir).filter((f) => f.includes('.pre-v'))).toEqual([]);
    migrate(db, [m1, 'ALTER TABLE t ADD COLUMN y TEXT'], (m) => logs.push(m), []);
    const snaps = fs.readdirSync(dir).filter((f) => /^agent-briefing\.pre-v2-\d{8}T\d{6}Z\.db$/.test(f));
    expect(snaps).toHaveLength(1);
    const snap = new Db(path.join(dir, snaps[0]!));
    expect(snap.get<{ x: number }>('SELECT x FROM t')?.x).toBe(42);
    expect(snap.get<{ user_version: number }>('PRAGMA user_version')?.user_version).toBe(1);
    snap.close();
    expect(migrate(db, [m1], (m) => logs.push(m), [])).toBe(2);
    expect(logs.some((m) => m.includes('比当前程序认识的 1 新'))).toBe(true);
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
