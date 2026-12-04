import { describe, expect, it } from 'vitest';
import { ApiRequestError } from '../../api';
import { errorField, retryAfterSeconds, safeNextPath } from './nav';

describe('safeNextPath', () => {
  it('接受站内路径，原样返回（含查询串）', () => {
    expect(safeNextPath('/')).toBe('/');
    expect(safeNextPath('/s/sp_123')).toBe('/s/sp_123');
    expect(safeNextPath('/s/sp_123?folder=fd_9&status=pending')).toBe('/s/sp_123?folder=fd_9&status=pending');
    expect(safeNextPath('/p/pg_1?v=2')).toBe('/p/pg_1?v=2');
    expect(safeNextPath('/account')).toBe('/account');
  });

  it('没有 next 时回到首页', () => {
    expect(safeNextPath(null)).toBe('/');
    expect(safeNextPath(undefined)).toBe('/');
    expect(safeNextPath('')).toBe('/');
  });

  it('拒绝站外地址', () => {
    expect(safeNextPath('https://evil.example.com/')).toBe('/');
    expect(safeNextPath('http://evil.example.com')).toBe('/');
    expect(safeNextPath('javascript:alert(1)')).toBe('/');
    expect(safeNextPath('evil.example.com')).toBe('/');
    expect(safeNextPath('s/sp_1')).toBe('/');
  });

  it('拒绝以 // 开头的协议相对地址', () => {
    expect(safeNextPath('//evil.example.com')).toBe('/');
    expect(safeNextPath('//evil.example.com/s/sp_1')).toBe('/');
    expect(safeNextPath('///evil.example.com')).toBe('/');
  });

  it('拒绝反斜杠和控制字符（浏览器会把它们变成 //）', () => {
    expect(safeNextPath('/\\evil.example.com')).toBe('/');
    expect(safeNextPath('/\\/evil.example.com')).toBe('/');
    expect(safeNextPath('/\t/evil.example.com')).toBe('/');
    expect(safeNextPath('/\n/evil.example.com')).toBe('/');
    expect(safeNextPath('/s/sp_1\u0000')).toBe('/');
  });

  it('指回登录页的回到首页，避免来回跳', () => {
    expect(safeNextPath('/login')).toBe('/');
    expect(safeNextPath('/login?next=/s/sp_1')).toBe('/');
    expect(safeNextPath('/loginx')).toBe('/loginx');
  });
});

function err429(body: Record<string, unknown> | null): ApiRequestError {
  return new ApiRequestError(429, body as never, '请求失败（HTTP 429）');
}

describe('retryAfterSeconds', () => {
  it('优先读响应体里的 retryAfter / retry_after', () => {
    const base = { error: { code: 'rate_limited', message: '尝试次数过多' }, errors: [] };
    expect(retryAfterSeconds(err429({ ...base, retryAfter: 42 }))).toBe(42);
    expect(retryAfterSeconds(err429({ ...base, retry_after: '17' }))).toBe(17);
    expect(retryAfterSeconds(err429({ ...base, retryAfter: 2.2 }))).toBe(3);
  });

  it('从 hint 里解析秒数或分钟数', () => {
    const mk = (hint: string) => err429({ error: { code: 'rate_limited', message: '尝试次数过多', hint }, errors: [] });
    expect(retryAfterSeconds(mk('请 873 秒后再试'))).toBe(873);
    expect(retryAfterSeconds(mk('请 15 分钟后再试'))).toBe(900);
  });

  it('不是 429 或读不到时间时返回 null', () => {
    expect(retryAfterSeconds(new ApiRequestError(401, null, 'x'))).toBeNull();
    expect(retryAfterSeconds(err429(null))).toBeNull();
    expect(retryAfterSeconds(err429({ error: { code: 'rate_limited', message: '稍后再试' }, errors: [] }))).toBeNull();
    expect(retryAfterSeconds(new Error('请 5 秒后再试'))).toBeNull();
  });
});

describe('errorField', () => {
  it('读出接口错误里的 field', () => {
    const e = new ApiRequestError(400, { error: { code: 'invalid_request', message: '用户名不合法', field: 'username' }, errors: [] }, 'x');
    expect(errorField(e)).toBe('username');
    expect(errorField(new Error('x'))).toBeNull();
  });
});
