import { describe, expect, it } from 'vitest';
import { linkTextIsUrl, safeImage, safeLink } from './links';

describe('safeLink 协议过滤', () => {
  it('放行 http、https、mailto，并给出真实去向', () => {
    expect(safeLink('https://example.com/a?b=1')).toEqual({ href: 'https://example.com/a?b=1', kind: 'web', display: 'example.com' });
    expect(safeLink('http://docs.example.com:8080/x')).toEqual({ href: 'http://docs.example.com:8080/x', kind: 'web', display: 'docs.example.com:8080' });
    expect(safeLink('  HTTPS://Example.COM  ')?.display).toBe('example.com');
    expect(safeLink('mailto:ops@example.com')).toEqual({ href: 'mailto:ops@example.com', kind: 'mail', display: 'ops@example.com' });
  });

  it('显示的是真正要去的域名，而不是链接里的用户名', () => {
    expect(safeLink('https://example.com@evil.example.net/login')?.display).toBe('evil.example.net');
  });

  it('其他协议和相对地址一律拒绝', () => {
    for (const bad of [
      'javascript:alert(1)',
      'JavaScript:alert(1)',
      ' javascript:alert(1)',
      'javascript://example.com/%0Aalert(1)',
      'java\tscript:alert(1)',
      'java\nscript:alert(1)',
      'vbscript:msgbox(1)',
      'data:text/html,<script>alert(1)</script>',
      'file:///etc/passwd',
      'ftp://example.com/x',
      '/relative/path',
      '#anchor',
      '//example.com/x',
      '',
      '   ',
    ]) {
      expect(safeLink(bad), bad).toBeNull();
    }
    expect(safeLink(null)).toBeNull();
    expect(safeLink(undefined)).toBeNull();
  });

  it('图片只认 http(s)', () => {
    expect(safeImage('https://evil.example.net/a.png')?.display).toBe('evil.example.net');
    expect(safeImage('mailto:a@example.com')).toBeNull();
    expect(safeImage('data:image/png;base64,AAAA')).toBeNull();
    expect(safeImage('javascript:alert(1)')).toBeNull();
  });

  it('链接文字就是地址本身时不重复显示域名', () => {
    const l = safeLink('https://example.com/docs')!;
    expect(linkTextIsUrl('https://example.com/docs', l)).toBe(true);
    expect(linkTextIsUrl('example.com/docs', l)).toBe(true);
    expect(linkTextIsUrl('说明文档', l)).toBe(false);
    const m = safeLink('mailto:ops@example.com')!;
    expect(linkTextIsUrl('ops@example.com', m)).toBe(true);
    expect(linkTextIsUrl('联系我们', m)).toBe(false);
  });
});
