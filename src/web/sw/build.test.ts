import { describe, expect, it } from 'vitest';
import { computeBuildId, injectBuildMeta, precacheList } from '../../../scripts/vite-pwa.mjs';
import { boxLibFiles, hashedLibName } from '../../../scripts/vite-box-lib.mjs';
import { isRollbackResponse, readBuildMeta, shellCacheName } from './shell';

describe('构建号', () => {
  const files = [
    { name: 'index.html', content: '<html></html>' },
    { name: 'assets/index-abc.js', content: 'console.log(1)' },
    { name: 'public/favicon.svg', content: new TextEncoder().encode('<svg/>') },
  ];

  it('16 位十六进制；和文件顺序无关；同样的输入得到同样的构建号', () => {
    const id = computeBuildId(files);
    expect(id).toMatch(/^[0-9a-f]{16}$/);
    expect(computeBuildId([...files].reverse())).toBe(id);
  });

  it('任何一个文件的内容或路径变了，构建号就变；source map 不算', () => {
    const id = computeBuildId(files);
    expect(computeBuildId(files.map((f) => (f.name === 'public/favicon.svg' ? { ...f, content: '<svg>2</svg>' } : f)))).not.toBe(id);
    expect(computeBuildId(files.map((f) => (f.name === 'assets/index-abc.js' ? { ...f, name: 'assets/index-abd.js' } : f)))).not.toBe(id);
    expect(computeBuildId([...files, { name: 'assets/index-abc.js.map', content: '{}' }])).toBe(id);
  });
});

describe('预缓存清单', () => {
  it('入口 /、assets/ 下的全部产物（不含 .map）、favicon；不含 Manifest、图标、截图', () => {
    const list = precacheList(
      ['index.html', 'assets/b.js', 'assets/a.css', 'assets/b.js.map', 'assets/grain.png'],
      ['favicon.svg', 'manifest.webmanifest', 'icons/icon-192.png', 'screenshots/narrow.png', 'apple-touch-icon.png'],
    );
    expect(list).toEqual(['/', '/assets/a.css', '/assets/b.js', '/assets/grain.png', '/favicon.svg']);
  });

  it('public 里没有 favicon 时不放进清单（预缓存取不到会让安装失败）', () => {
    expect(precacheList(['assets/a.js'], [])).toEqual(['/', '/assets/a.js']);
  });
});

describe('盒子的内置库', () => {
  it('文件名带内容哈希（sha256 前 12 位）：内容变了名字就变；不在 assets/ 下，不进预缓存', () => {
    const a = hashedLibName('mermaid.min.js', 'var m=1;');
    expect(a).toMatch(/^mermaid\.[0-9a-f]{12}\.min\.js$/);
    expect(hashedLibName('mermaid.min.js', 'var m=1;')).toBe(a);
    expect(hashedLibName('mermaid.min.js', 'var m=2;')).not.toBe(a);
    expect(precacheList(['index.html', 'assets/a.js', `box-lib/${a}`, 'box-lib/manifest.json'], [])).toEqual(['/', '/assets/a.js']);
  });

  it('源文件在 node_modules 里：echarts、mermaid 的单文件发行版', () => {
    expect(boxLibFiles('/nm/')).toEqual([
      { file: 'echarts.min.js', path: '/nm/echarts/dist/echarts.min.js' },
      { file: 'mermaid.min.js', path: '/nm/mermaid/dist/mermaid.min.js' },
    ]);
  });
});

describe('入口 HTML 里的构建号', () => {
  const page = '<!doctype html>\n<html>\n  <head>\n    <title>x</title>\n  </head>\n  <body></body>\n</html>\n';

  it('写进 <head>，页面和 Service Worker 读得出来', () => {
    const out = injectBuildMeta(page, '0123456789abcdef');
    expect(out).toContain('<meta name="ab-build" content="0123456789abcdef">\n  </head>');
    expect(readBuildMeta(out)).toBe('0123456789abcdef');
  });

  it('没有 </head> 时构建失败；没有构建号的页面读出 null', () => {
    expect(() => injectBuildMeta('<html><body></body></html>', 'x')).toThrow(/head/);
    expect(readBuildMeta(page)).toBeNull();
  });

  it('缓存名是 ab-shell-<构建号>', () => {
    expect(shellCacheName('0123456789abcdef')).toBe('ab-shell-0123456789abcdef');
  });
});

describe('回滚判断', () => {
  const res = (status: number, headers: Record<string, string>) => new Response(status === 204 ? null : 'x', { status, headers });

  it('200 的 HTML 没有 X-Briefing-Sw 才算回滚', () => {
    expect(isRollbackResponse(res(200, { 'content-type': 'text/html; charset=UTF-8' }))).toBe(true);
    expect(isRollbackResponse(res(200, { 'content-type': 'text/html', 'x-briefing-sw': '1' }))).toBe(false);
    expect(isRollbackResponse(res(502, { 'content-type': 'text/html' }))).toBe(false);
    expect(isRollbackResponse(res(503, {}))).toBe(false);
    expect(isRollbackResponse(res(200, { 'content-type': 'application/json' }))).toBe(false);
  });
});
