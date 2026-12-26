import { randomBytes, createHash, timingSafeEqual } from 'node:crypto';

const BASE32 = '0123456789abcdefghjkmnpqrstvwxyz'; // Crockford 小写，去掉 i l o u
const BASE62 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';

/** 从 alphabet 里均匀随机取 length 个字符（拒绝采样，没有取模偏差）。alphabet 最多 256 个字符。 */
export function randomString(alphabet: string, length: number): string {
  const out: string[] = [];
  const max = 256 - (256 % alphabet.length);
  while (out.length < length) {
    const buf = randomBytes(length * 2);
    for (const b of buf) {
      if (b < max) out.push(alphabet[b % alphabet.length]!);
      if (out.length === length) break;
    }
  }
  return out.join('');
}

export type IdPrefix = 'us' | 'sp' | 'fd' | 'pg' | 'rv' | 'rb' | 'an' | 'ak' | 'iv' | 'rq' | 'nt' | 'db';

/** 带前缀的随机 id，例如 pg_7k3m9x2q4w8e1r5t（16 位 base32，80 bit）。 */
export function newId(prefix: IdPrefix): string {
  return `${prefix}_${randomString(BASE32, 16)}`;
}

export function randomBase62(length: number): string {
  return randomString(BASE62, length);
}

export function randomBase32(length: number): string {
  return randomString(BASE32, length);
}

/** 随机令牌（会话、CSRF、邀请）：32 字节，base64url。 */
export function randomToken(): string {
  return randomBytes(32).toString('base64url');
}

export function sha256Hex(input: string | Buffer): string {
  return createHash('sha256').update(input).digest('hex');
}

/** 常量时间比较两个字符串。长度不同直接返回 false。 */
export function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ab.length !== bb.length) return false;
  return timingSafeEqual(ab, bb);
}
