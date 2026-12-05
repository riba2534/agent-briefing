import { describe, expect, it } from 'vitest';
import { appPath, needsDestinationLabel, safeImage, safeLink } from './links';

describe('safeLink 协议过滤', () => {
  it('放行 http、https、mailto，并给出真实去向', () => {
    expect(safeLink('https://example.com/a?b=1')).toEqual({ href: 'https://example.com/a?b=1', kind: 'web', display: 'example.com' });
    expect(safeLink('http://docs.example.com:8080/x')).toEqual({ href: 'http://docs.example.com:8080/x', kind: 'web', display: 'docs.example.com:8080' });
    expect(safeLink('  HTTPS://Example.COM  ')?.display).toBe('example.com');
    expect(safeLink('mailto:ops@example.com')).toEqual({ href: 'mailto:ops@example.com', kind: 'mail', display: 'ops@example.com' });
  });

  it('带用户名或密码的 http(s) 地址不渲染成链接（真实主机会被藏起来）', () => {
    expect(safeLink('https://paypal.com@evil.example/login')).toBeNull();
    expect(safeLink('https://user:pass@example.com/')).toBeNull();
    expect(safeLink('http://:secret@example.com/')).toBeNull();
    expect(safeImage('https://cdn.example.com@evil.example/a.png')).toBeNull();
  });

  it('mailto 只保留收件地址，去掉 cc、bcc、body 等参数', () => {
    expect(safeLink('mailto:boss@corp.example?bcc=attacker@evil.example&body=hi')).toEqual({
      href: 'mailto:boss@corp.example',
      kind: 'mail',
      display: 'boss@corp.example',
    });
    expect(safeLink('mailto:a@example.com,b@example.com?cc=c@evil.example')?.href).toBe('mailto:a@example.com,b@example.com');
    expect(safeLink('mailto:?to=attacker@evil.example')).toBeNull();
    expect(safeLink('mailto:a@example.com%0Abcc:x@evil.example')).toBeNull();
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

  it('除非链接文字恰好是主机名，否则一律显示真实去向', () => {
    const l = safeLink('https://example.com/docs')!;
    expect(needsDestinationLabel('example.com', l)).toBe(false);
    expect(needsDestinationLabel(' example.com ', l)).toBe(false);
    expect(needsDestinationLabel('https://example.com/docs', l)).toBe(true);
    expect(needsDestinationLabel('说明文档', l)).toBe(true);
    // 文字像网址但和真实去向不同
    const evil = safeLink('https://evil.example/x')!;
    expect(needsDestinationLabel('https://paypal.com', evil)).toBe(true);
    const m = safeLink('mailto:ops@example.com?bcc=x@evil.example')!;
    expect(needsDestinationLabel('ops@example.com', m)).toBe(false);
    expect(needsDestinationLabel('联系我们', m)).toBe(true);
  });
});

describe('appPath：正文里指向本站应用页面的链接', () => {
  const origin = 'https://briefing.example.com';
  it('同源的批阅页、空间页、空间列表、下一份待批阅：返回站内地址（带查询和锚点）', () => {
    expect(appPath('https://briefing.example.com/p/pg_1', origin)).toBe('/p/pg_1');
    expect(appPath('https://briefing.example.com/p/pg_1?v=2#h-b3', origin)).toBe('/p/pg_1?v=2#h-b3');
    expect(appPath('https://briefing.example.com/s/sp_1/settings?tab=keys', origin)).toBe('/s/sp_1/settings?tab=keys');
    expect(appPath('https://briefing.example.com/', origin)).toBe('/');
    expect(appPath('https://briefing.example.com/next', origin)).toBe('/next');
    expect(appPath('https://BRIEFING.example.com/account', origin)).toBe('/account');
  });

  it('外站、不同端口或协议、本站的接口和说明文档：null，照旧新标签页打开', () => {
    expect(appPath('https://evil.example/p/pg_1', origin)).toBeNull();
    expect(appPath('http://briefing.example.com/p/pg_1', origin)).toBeNull();
    expect(appPath('https://briefing.example.com:8443/p/pg_1', origin)).toBeNull();
    expect(appPath('https://briefing.example.com/agent-guide.md', origin)).toBeNull();
    expect(appPath('https://briefing.example.com/api/v1/pages', origin)).toBeNull();
    expect(appPath('https://briefing.example.com/llms.txt', origin)).toBeNull();
    expect(appPath('https://briefing.example.com/p/', origin)).toBeNull();
    expect(appPath('https://briefing.example.com/accounts', origin)).toBeNull();
    expect(appPath('mailto:ops@briefing.example.com', origin)).toBeNull();
  });

  it('不知道当前来源（服务端渲染、测试）时一律 null', () => {
    expect(appPath('https://briefing.example.com/p/pg_1', null)).toBeNull();
    expect(appPath('https://briefing.example.com/p/pg_1', undefined)).toBeNull();
    expect(appPath('不是地址', origin)).toBeNull();
  });
});
