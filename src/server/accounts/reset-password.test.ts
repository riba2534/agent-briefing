import { describe, expect, it } from 'vitest';
import { createUser, makeTestContext, sessionFor, webRequest, type TestContext, type WebAuth } from '../test/helpers';
import { findUserByUsername } from '../auth/users';
import { verifyPassword } from '../auth/password';
import { checkNewPassword } from '../../shared/account';
import type { AuthResponse } from '../../shared/web-api';
import { generateTempPassword, resetPassword, TEMP_PASSWORD_ALPHABET, TEMP_PASSWORD_RE } from './reset-password';

const PASSWORD = 'correct horse battery';

function login(t: TestContext, username: string, password: string) {
  return webRequest(t, null, 'POST', '/api/web/login', { username, password });
}

/** 需要登录的接口：会话有效时 200，失效时 401。 */
function listSpaces(t: TestContext, auth: WebAuth) {
  return webRequest(t, auth, 'GET', '/api/web/spaces');
}

describe('generateTempPassword', () => {
  it('4 组 4 位、只用去掉易混字符的字符表，满足新密码规则，每次都不同', () => {
    expect(TEMP_PASSWORD_ALPHABET).toHaveLength(32);
    expect(TEMP_PASSWORD_ALPHABET).not.toMatch(/[01loA-Z]/);
    const seen = new Set<string>();
    for (let i = 0; i < 200; i++) {
      const pw = generateTempPassword();
      expect(pw).toMatch(TEMP_PASSWORD_RE);
      expect(checkNewPassword(pw)).toBeNull();
      for (const ch of pw.replaceAll('-', '')) expect(TEMP_PASSWORD_ALPHABET).toContain(ch);
      seen.add(pw);
    }
    expect(seen.size).toBe(200);
    expect(generateTempPassword()).not.toBe(generateTempPassword());
  });
});

describe('resetPassword', () => {
  for (const isAdmin of [false, true]) {
    it(`${isAdmin ? '管理员' : '普通用户'}：旧密码登录失败、临时密码登录成功、重置前的会话全部失效`, async () => {
      const t = makeTestContext();
      const user = await createUser(t, { username: 'Alice', isAdmin });
      const other = await createUser(t, { username: 'bob' });
      const phone = sessionFor(t, user);
      const laptop = sessionFor(t, user);
      const otherAuth = sessionFor(t, other);
      expect((await listSpaces(t, phone)).status).toBe(200);

      t.clock.now = new Date('2026-12-05T08:00:00.000Z');
      const result = await resetPassword(t.deps.db, 'ALICE', t.deps.now());
      expect(result).not.toBeNull();

      // 重置前的会话（所有设备）都失效，别人的会话不受影响
      expect((await listSpaces(t, phone)).status).toBe(401);
      expect((await listSpaces(t, laptop)).status).toBe(401);
      expect((await listSpaces(t, otherAuth)).status).toBe(200);

      const { password, ...rest } = result!;
      expect(rest).toEqual({ username: 'Alice', isAdmin, disabled: false, sessionsRevoked: 2 });

      const row = findUserByUsername(t.deps, 'alice')!;
      expect(row.password_changed_at).toBe('2026-12-05T08:00:00.000Z');
      expect(row.is_admin).toBe(isAdmin ? 1 : 0);

      expect((await login(t, 'Alice', PASSWORD)).status).toBe(401);
      const res = await login(t, 'alice', password);
      expect(res.status).toBe(200);
      const data = (await res.json()) as AuthResponse;
      expect(data.user).toMatchObject({ username: 'Alice', isAdmin });
      const fresh: WebAuth = { cookie: (res.headers.get('set-cookie') ?? '').split(';')[0]!, csrf: data.csrfToken, user: row };
      expect((await listSpaces(t, fresh)).status).toBe(200);

      // 另一个用户的密码没动
      expect((await login(t, 'bob', PASSWORD)).status).toBe(200);
    });
  }

  it('已停用的用户照样重置、会话照样删除，但仍不能登录，停用状态不变', async () => {
    const t = makeTestContext();
    const user = await createUser(t, { username: 'carol' });
    sessionFor(t, user);
    t.deps.db.run('UPDATE users SET disabled_at = ? WHERE id = ?', '2026-12-04T03:00:00.000Z', user.id);

    const result = await resetPassword(t.deps.db, 'carol', t.deps.now());
    expect(result).toMatchObject({ username: 'carol', disabled: true, sessionsRevoked: 1 });
    const row = findUserByUsername(t.deps, 'carol')!;
    expect(await verifyPassword(result!.password, row.password_hash)).toBe(true);
    expect(row.disabled_at).toBe('2026-12-04T03:00:00.000Z');
    expect((await login(t, 'carol', result!.password)).status).toBe(401);
  });

  it('用户不存在时返回 null，不改任何数据', async () => {
    const t = makeTestContext();
    const user = await createUser(t, { username: 'alice' });
    sessionFor(t, user);
    expect(await resetPassword(t.deps.db, 'nobody', t.deps.now())).toBeNull();
    expect(findUserByUsername(t.deps, 'alice')!.password_hash).toBe(user.password_hash);
    expect(t.deps.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM sessions')?.n).toBe(1);
  });
});
