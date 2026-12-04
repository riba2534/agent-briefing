import { describe, expect, it } from 'vitest';
import {
  INVITE_CODE_ALPHABET,
  INVITE_CODE_LENGTH,
  INVITE_DEFAULT_EXPIRES_IN_DAYS,
  INVITE_EXPIRY_CHOICES,
  INVITE_NOTE_MAX,
  REQUEST_CONTACT_MAX,
  REQUEST_NAME_MAX,
  REQUEST_REASON_MAX,
  REQUEST_REJECT_REASON_MAX,
  checkExpiresInDays,
  checkInviteNote,
  checkInviteRequest,
  checkMaxUses,
  checkRejectReason,
  formatInviteCode,
  normalizeInviteCode,
} from './invite-code';
import { generateInviteCode } from '../server/accounts/invite-codes';

const CONFUSABLE = ['0', 'O', '1', 'I', 'L', 'U'];

describe('邀请码字母表', () => {
  it('30 个不重复的字符，不含容易混淆的 0 O 1 I L 和 U', () => {
    expect(INVITE_CODE_ALPHABET.length).toBe(30);
    expect(new Set(INVITE_CODE_ALPHABET).size).toBe(30);
    for (const ch of CONFUSABLE) expect(INVITE_CODE_ALPHABET).not.toContain(ch);
    expect(INVITE_CODE_ALPHABET).toBe(INVITE_CODE_ALPHABET.toUpperCase());
  });
});

describe('normalizeInviteCode', () => {
  it('转大写，去掉空格、连字符和下划线', () => {
    expect(normalizeInviteCode('ABCD-EFGH-JKMN')).toBe('ABCDEFGHJKMN');
    expect(normalizeInviteCode('abcd-efgh-jkmn')).toBe('ABCDEFGHJKMN');
    expect(normalizeInviteCode('  7kqm w4xr 9hzd ')).toBe('7KQMW4XR9HZD');
    expect(normalizeInviteCode('7KQM\tW4XR\n9HZD')).toBe('7KQMW4XR9HZD');
    expect(normalizeInviteCode('7kqm_w4xr-9h zd')).toBe('7KQMW4XR9HZD');
    expect(normalizeInviteCode('7KQMW4XR9HZD')).toBe('7KQMW4XR9HZD');
  });

  it('长度不对、含字母表以外的字符、太长、不是字符串时返回 null', () => {
    expect(normalizeInviteCode('')).toBeNull();
    expect(normalizeInviteCode('ABCD-EFGH-JKM')).toBeNull();
    expect(normalizeInviteCode('ABCD-EFGH-JKMNP')).toBeNull();
    for (const ch of CONFUSABLE) expect(normalizeInviteCode(`ABCD-EFGH-JKM${ch}`), ch).toBeNull();
    expect(normalizeInviteCode('ABCD-EFGH-JKM!')).toBeNull();
    expect(normalizeInviteCode('ABCD-EFGH-JKMＮ')).toBeNull();
    // 去掉分隔符后虽然是 12 位，但原文超过 64 个字符
    expect(normalizeInviteCode(`${'-'.repeat(60)}ABCDEFGHJKMN`)).toBeNull();
    expect(normalizeInviteCode(`${'-'.repeat(52)}ABCDEFGHJKMN`)).toBe('ABCDEFGHJKMN');
    expect(normalizeInviteCode(null as unknown as string)).toBeNull();
    expect(normalizeInviteCode(123 as unknown as string)).toBeNull();
    // 上一版邀请链接里的令牌（43 位 base64url）不会被当成邀请码
    expect(normalizeInviteCode('Zm9vYmFyLWJhei1xdXV4LWNvcmdlLWdyYXVsdC1nYXJw')).toBeNull();
  });
});

describe('formatInviteCode', () => {
  it('分成三组，用连字符连接；和 normalizeInviteCode 互逆', () => {
    expect(formatInviteCode('ABCDEFGHJKMN')).toBe('ABCD-EFGH-JKMN');
    expect(formatInviteCode('7KQMW4XR9HZD')).toBe('7KQM-W4XR-9HZD');
    expect(normalizeInviteCode(formatInviteCode('7KQMW4XR9HZD'))).toBe('7KQMW4XR9HZD');
  });
});

describe('generateInviteCode', () => {
  it('多次生成：都是 12 位、只用字母表里的字符、不重复，每个字符都会出现', () => {
    const seen = new Set<string>();
    const chars = new Map<string, number>();
    const N = 2000;
    for (let i = 0; i < N; i++) {
      const code = generateInviteCode();
      expect(code).toHaveLength(INVITE_CODE_LENGTH);
      for (const ch of code) {
        expect(INVITE_CODE_ALPHABET).toContain(ch);
        chars.set(ch, (chars.get(ch) ?? 0) + 1);
      }
      for (const ch of CONFUSABLE) expect(code).not.toContain(ch);
      expect(normalizeInviteCode(code)).toBe(code);
      expect(normalizeInviteCode(formatInviteCode(code).toLowerCase())).toBe(code);
      seen.add(code);
    }
    expect(seen.size).toBe(N);
    // 24000 个字符、30 种，每种期望 800 个；拒绝采样没有取模偏差，任何一种都不会离期望太远
    expect(chars.size).toBe(30);
    for (const [ch, n] of chars) {
      expect(n, ch).toBeGreaterThan(600);
      expect(n, ch).toBeLessThan(1000);
    }
  });
});

describe('邀请码参数校验', () => {
  it('checkMaxUses：1–1000 的整数', () => {
    for (const ok of [1, 2, 999, 1000]) expect(checkMaxUses(ok), String(ok)).toBeNull();
    for (const bad of [0, -1, 1001, 1.5, NaN, Infinity, '3', null, undefined, true, [1]]) {
      expect(checkMaxUses(bad), String(bad)).toBe('可用次数是 1–1000 的整数');
    }
  });

  it('checkExpiresInDays：1–365 的整数，null 为长期', () => {
    for (const ok of [null, 1, 7, 365]) expect(checkExpiresInDays(ok), String(ok)).toBeNull();
    for (const bad of [0, -7, 366, 2.5, NaN, Infinity, '7', undefined, false]) {
      expect(checkExpiresInDays(bad), String(bad)).toBe('有效期是 1–365 天，或者长期');
    }
  });

  it('checkInviteNote：可为空，最多 100 个字符（按码点计），单行，不能有控制字符', () => {
    expect(checkInviteNote('')).toBeNull();
    expect(checkInviteNote('给 Bob 的')).toBeNull();
    expect(checkInviteNote('备'.repeat(INVITE_NOTE_MAX))).toBeNull();
    expect(checkInviteNote('😀'.repeat(INVITE_NOTE_MAX))).toBeNull();
    expect(checkInviteNote('备'.repeat(INVITE_NOTE_MAX + 1))).toBe('备注最多 100 个字符');
    expect(checkInviteNote('第一行\n第二行')).toBe('备注不能包含 U+000A（换行）');
    expect(checkInviteNote('a\tb')).toBe('备注不能包含 U+0009（制表符）');
    expect(checkInviteNote('abc\u202e')).toBe('备注不能包含 U+202E（双向文本控制字符）');
    expect(checkInviteNote('a\u0000b')).toBe('备注不能包含 U+0000（NUL）');
  });

  it('界面上的有效期选项：默认的 7 天在里面，长期是 null，每项都能通过校验', () => {
    expect(INVITE_EXPIRY_CHOICES.map((c) => c.days)).toContain(INVITE_DEFAULT_EXPIRES_IN_DAYS);
    expect(INVITE_EXPIRY_CHOICES.at(-1)).toEqual({ days: null, label: '长期' });
    for (const c of INVITE_EXPIRY_CHOICES) expect(checkExpiresInDays(c.days)).toBeNull();
  });
});

describe('邀请申请校验', () => {
  const ok = { name: '小明', contact: 'demo@briefing.example.com', reason: '想让 Agent 把方案发给我批阅' };

  it('checkInviteRequest：合法时返回空对象，先 trim 再校验', () => {
    expect(checkInviteRequest(ok)).toEqual({});
    expect(checkInviteRequest({ name: '  小明  ', contact: ' 微信 demo ', reason: '第一行\n第二行\t缩进' })).toEqual({});
    expect(
      checkInviteRequest({
        name: '名'.repeat(REQUEST_NAME_MAX),
        contact: 'c'.repeat(REQUEST_CONTACT_MAX),
        reason: '理'.repeat(REQUEST_REASON_MAX),
      }),
    ).toEqual({});
  });

  it('checkInviteRequest：空、超长、控制字符逐字段报错', () => {
    expect(checkInviteRequest({ name: '   ', contact: '', reason: '\n' })).toEqual({
      name: '请填写称呼',
      contact: '请填写联系方式',
      reason: '请填写申请理由',
    });
    expect(
      checkInviteRequest({
        name: '名'.repeat(REQUEST_NAME_MAX + 1),
        contact: 'c'.repeat(REQUEST_CONTACT_MAX + 1),
        reason: '理'.repeat(REQUEST_REASON_MAX + 1),
      }),
    ).toEqual({
      name: `称呼最多 ${REQUEST_NAME_MAX} 个字符`,
      contact: `联系方式最多 ${REQUEST_CONTACT_MAX} 个字符`,
      reason: `申请理由最多 ${REQUEST_REASON_MAX} 个字符`,
    });
    expect(checkInviteRequest({ ...ok, name: '小\n明' })).toEqual({ name: '称呼不能包含 U+000A（换行）' });
    expect(checkInviteRequest({ ...ok, contact: 'a\u202eb' })).toEqual({ contact: '联系方式不能包含 U+202E（双向文本控制字符）' });
    expect(checkInviteRequest({ ...ok, reason: '理由\u001b[31m' })).toEqual({ reason: '申请理由不能包含 U+001B（ESC）' });
    expect(checkInviteRequest({ ...ok, name: 42 as unknown as string })).toEqual({ name: '请填写称呼' });
  });

  it('checkRejectReason：可为空，最多 200 个字符，单行', () => {
    expect(checkRejectReason('')).toBeNull();
    expect(checkRejectReason('因'.repeat(REQUEST_REJECT_REASON_MAX))).toBeNull();
    expect(checkRejectReason('因'.repeat(REQUEST_REJECT_REASON_MAX + 1))).toBe(`原因最多 ${REQUEST_REJECT_REASON_MAX} 个字符`);
    expect(checkRejectReason('a\nb')).toBe('原因不能包含 U+000A（换行）');
  });
});
