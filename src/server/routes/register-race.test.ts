/**
 * 注册时哈希密码是异步的：这期间邀请码被吊销、删除或被别人用完，注册要返回 400 invalid_invite，不能是 500，
 * 也不能留下用户。用 vi.mock 在哈希密码时插入一段「管理员操作」，让时序确定。
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createUser, makeTestContext, sessionFor, webRequest } from '../test/helpers';
import { INVITE_GUESS_MAX_FAILS } from '../accounts/register-limit';

const hook: { during: (() => void) | null } = { during: null };
vi.mock('../auth/password', async (importOriginal) => {
  const orig = await importOriginal<typeof import('../auth/password')>();
  return {
    ...orig,
    hashPassword: async (password: string) => {
      const hash = await orig.hashPassword(password);
      hook.during?.();
      return hash;
    },
  };
});

afterEach(() => {
  hook.during = null;
});

async function setup() {
  const t = makeTestContext();
  const admin = await createUser(t, { username: 'admin', isAdmin: true });
  const auth = sessionFor(t, admin);
  const res = await webRequest(t, auth, 'POST', '/api/web/admin/invites', { maxUses: 1 });
  const invite = ((await res.json()) as { invite: { id: string; code: string } }).invite;
  return { t, auth, invite };
}

describe('注册期间邀请码状态变化', () => {
  it('哈希密码期间邀请码被吊销并删除：400 invalid_invite，不建用户', async () => {
    const { t, auth, invite } = await setup();
    hook.during = () => {
      t.deps.db.run('UPDATE invites SET revoked_at = ? WHERE id = ?', t.deps.now().toISOString(), invite.id);
      t.deps.db.run('DELETE FROM invites WHERE id = ?', invite.id);
    };
    const res = await webRequest(t, null, 'POST', '/api/web/register', { code: invite.code, username: 'late', password: 'late-password-1' });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe('invalid_invite');
    expect(t.deps.db.get('SELECT COUNT(*) AS n FROM users WHERE username = ?', 'late')).toEqual({ n: 0 });
    // 这次也算一次猜码失败：再错 9 次就到上限，之后连有效的码也查不了
    const other = ((await (await webRequest(t, auth, 'POST', '/api/web/admin/invites', {})).json()) as { invite: { code: string } }).invite;
    for (let i = 0; i < INVITE_GUESS_MAX_FAILS - 1; i++) {
      expect((await webRequest(t, null, 'GET', '/api/web/invites/ZZZZ-ZZZZ-ZZZZ')).status).toBe(200);
    }
    expect((await webRequest(t, null, 'GET', `/api/web/invites/${other.code}`)).status).toBe(429);
  });

  it('哈希密码期间邀请码被吊销（还在库里）：400 invalid_invite，次数不扣', async () => {
    const { t, invite } = await setup();
    hook.during = () => t.deps.db.run('UPDATE invites SET revoked_at = ? WHERE id = ?', t.deps.now().toISOString(), invite.id);
    const res = await webRequest(t, null, 'POST', '/api/web/register', { code: invite.code, username: 'late', password: 'late-password-1' });
    expect(res.status).toBe(400);
    expect(t.deps.db.get('SELECT use_count FROM invites WHERE id = ?', invite.id)).toEqual({ use_count: 0 });
    expect(t.deps.db.get('SELECT COUNT(*) AS n FROM users WHERE username = ?', 'late')).toEqual({ n: 0 });
  });
});
