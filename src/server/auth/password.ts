import { argon2, randomBytes, timingSafeEqual } from 'node:crypto';

// OWASP 推荐的 argon2id 参数下限：m=19 MiB, t=2, p=1
const PARAMS = { memory: 19456, passes: 2, parallelism: 1, tagLength: 32 } as const;

function argon2Async(message: string, nonce: Buffer, p: { memory: number; passes: number; parallelism: number; tagLength: number }): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    argon2('argon2id', { message, nonce, ...p }, (err, key) => (err ? reject(err) : resolve(key)));
  });
}

/** 返回 PHC 格式：$argon2id$v=19$m=19456,t=2,p=1$<salt>$<hash>（base64 无填充）。 */
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const hash = await argon2Async(password, salt, PARAMS);
  const b64 = (b: Buffer) => b.toString('base64').replace(/=+$/, '');
  return `$argon2id$v=19$m=${PARAMS.memory},t=${PARAMS.passes},p=${PARAMS.parallelism}$${b64(salt)}$${b64(hash)}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const m = /^\$argon2id\$v=19\$m=(\d+),t=(\d+),p=(\d+)\$([A-Za-z0-9+/]+)\$([A-Za-z0-9+/]+)$/.exec(stored);
  if (!m) return false;
  const salt = Buffer.from(m[4]!, 'base64');
  const expected = Buffer.from(m[5]!, 'base64');
  const actual = await argon2Async(password, salt, {
    memory: Number(m[1]),
    passes: Number(m[2]),
    parallelism: Number(m[3]),
    tagLength: expected.length,
  });
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

/** 用一个固定的假哈希做一次校验，让「用户不存在」和「密码错」耗时一致。 */
let dummyHash: Promise<string> | null = null;
export async function burnPasswordCheck(password: string): Promise<void> {
  dummyHash ??= hashPassword('dummy-password-for-timing');
  await verifyPassword(password, await dummyHash);
}

export const USERNAME_RE = /^[A-Za-z0-9_.-]{3,32}$/;
export const PASSWORD_MIN = 8;
export const PASSWORD_MAX = 256;

/** 校验新密码，返回错误信息或 null。 */
export function checkNewPassword(password: string): string | null {
  if (typeof password !== 'string' || password.length < PASSWORD_MIN) return `密码至少 ${PASSWORD_MIN} 个字符`;
  if (password.length > PASSWORD_MAX) return `密码最多 ${PASSWORD_MAX} 个字符`;
  return null;
}

export function checkUsername(username: string): string | null {
  if (typeof username !== 'string' || !USERNAME_RE.test(username)) {
    return '用户名为 3–32 位字母、数字、下划线、点或连字符';
  }
  return null;
}
