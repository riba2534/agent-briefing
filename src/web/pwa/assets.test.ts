/**
 * PWA 静态资源的一致性：manifest、index.html 里的标签和 public 下的图片对得上。
 * 这些文件由 scripts/pwa-assets/generate.mjs 生成；这里不跑脚本，只检查提交进仓库的结果。
 */
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { MANIFEST_URL } from '../../shared/pwa';

const WEB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PUBLIC = path.join(WEB, 'public');

interface Png {
  width: number;
  height: number;
  /** 有透明通道（RGBA、灰度 + 透明，或调色板带 tRNS）。 */
  alpha: boolean;
}

function readPng(url: string): Png {
  const file = path.join(PUBLIC, url);
  expect(existsSync(file), `${url} 不存在`).toBe(true);
  const buf = readFileSync(file);
  expect(buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])), `${url} 不是 PNG`).toBe(true);
  const colorType = buf[25]!;
  let hasTrns = false;
  for (let i = 8; i < buf.length; ) {
    const len = buf.readUInt32BE(i);
    const type = buf.toString('latin1', i + 4, i + 8);
    if (type === 'tRNS') hasTrns = true;
    if (type === 'IDAT') break;
    i += 12 + len;
  }
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20), alpha: colorType === 4 || colorType === 6 || hasTrns };
}

interface Icon {
  src: string;
  sizes: string;
  type: string;
  purpose?: string;
}

const manifest = JSON.parse(readFileSync(path.join(PUBLIC, MANIFEST_URL), 'utf8')) as {
  id: string;
  name: string;
  short_name: string;
  description: string;
  lang: string;
  start_url: string;
  scope: string;
  display: string;
  background_color: string;
  theme_color: string;
  categories: string[];
  icons: Icon[];
  shortcuts: { name: string; url: string; icons: Icon[] }[];
  screenshots: (Icon & { form_factor: 'narrow' | 'wide'; label: string })[];
};
const html = readFileSync(path.join(WEB, 'index.html'), 'utf8');

/** <head> 里的标签：<meta name=…> 的 content、<link rel=…> 的全部属性。 */
function meta(name: string): string | null {
  return html.match(new RegExp(`<meta name="${name}" content="([^"]*)"`))?.[1] ?? null;
}
function links(rel: string): Record<string, string>[] {
  return [...html.matchAll(new RegExp(`<link rel="${rel}"([^>]*)>`, 'g'))].map((m) =>
    Object.fromEntries([...m[1]!.matchAll(/([\w-]+)="([^"]*)"/g)].map((a) => [a[1]!, a[2]!])),
  );
}

function sizeOf(icon: Icon): [number, number] {
  const [w, h] = icon.sizes.split('x').map(Number);
  return [w!, h!];
}

describe('manifest.webmanifest', () => {
  it('基本字段', () => {
    expect(manifest).toMatchObject({
      id: '/',
      start_url: '/',
      scope: '/',
      display: 'standalone',
      lang: 'zh-CN',
      name: 'Agent Briefing',
      short_name: 'Briefing',
    });
    expect(manifest.description.length).toBeGreaterThan(0);
    expect(manifest.categories.length).toBeGreaterThan(0);
    // iOS 主屏幕上大约 12 个字符就截断
    expect(manifest.short_name.length).toBeLessThanOrEqual(12);
  });

  it('背景色和主题色都是背板色，和 index.html 的 theme-color 一致', () => {
    expect(manifest.background_color).toMatch(/^#[0-9A-F]{6}$/);
    expect(manifest.theme_color).toBe(manifest.background_color);
    expect(meta('theme-color')).toBe(manifest.theme_color);
  });

  it('图标：purpose any 和 maskable 各有 192、512，文件尺寸与声明一致', () => {
    for (const purpose of ['any', 'maskable']) {
      const sizes = manifest.icons.filter((i) => i.purpose === purpose).map((i) => i.sizes);
      expect(sizes).toEqual(expect.arrayContaining(['192x192', '512x512']));
    }
    for (const icon of manifest.icons) {
      expect(icon.type).toBe('image/png');
      const png = readPng(icon.src);
      expect([png.width, png.height], icon.src).toEqual(sizeOf(icon));
      // maskable 要满版不透明，系统按自己的形状裁
      if (icon.purpose === 'maskable') expect(png.alpha, `${icon.src} 应当不透明`).toBe(false);
    }
  });

  it('快捷方式「下一份待处理」：打开 /next，图标 192 的 PNG', () => {
    expect(manifest.shortcuts.length).toBeGreaterThan(0);
    expect(manifest.shortcuts.length).toBeLessThanOrEqual(3);
    const next = manifest.shortcuts.find((s) => s.url === '/next');
    expect(next?.name).toBe('下一份待处理');
    for (const s of manifest.shortcuts) {
      expect(s.icons.some((i) => i.sizes === '192x192')).toBe(true);
      for (const icon of s.icons) expect([readPng(icon.src).width, readPng(icon.src).height]).toEqual(sizeOf(icon));
    }
  });

  it('安装界面截图：narrow、wide 各至少一张，尺寸、宽高比符合 Chrome 的要求', () => {
    for (const ff of ['narrow', 'wide'] as const) {
      const shots = manifest.screenshots.filter((s) => s.form_factor === ff);
      expect(shots.length, ff).toBeGreaterThan(0);
      const ratios = new Set<string>();
      for (const s of shots) {
        const png = readPng(s.src);
        const [w, h] = sizeOf(s);
        expect([png.width, png.height], s.src).toEqual([w, h]);
        expect(ff === 'narrow' ? h > w : w > h, `${s.src} 的方向和 ${ff} 不符`).toBe(true);
        expect(Math.min(w, h)).toBeGreaterThanOrEqual(320);
        expect(Math.max(w, h)).toBeLessThanOrEqual(3840);
        expect(Math.max(w, h) / Math.min(w, h)).toBeLessThanOrEqual(2.3);
        expect(s.label.length).toBeGreaterThan(0);
        ratios.add((w / h).toFixed(3));
      }
      // 同一类截图的宽高比要一致，不一致的 Chrome 会忽略
      expect(ratios.size, ff).toBe(1);
    }
  });
});

describe('index.html 的 PWA 标签', () => {
  it('Manifest、apple-touch-icon、iOS 应用标题和状态栏样式', () => {
    expect(links('manifest')).toEqual([{ href: MANIFEST_URL }]);
    const [touch] = links('apple-touch-icon');
    const png = readPng(touch!.href!);
    expect([png.width, png.height]).toEqual([180, 180]);
    // iOS 会把透明的部分填成黑色
    expect(png.alpha).toBe(false);
    expect(meta('apple-mobile-web-app-title')).toBe(manifest.short_name);
    expect(meta('apple-mobile-web-app-status-bar-style')).toBe('default');
  });

  it('启动画面：每个设备竖屏、横屏各一张，图片像素和 media 里的屏幕一致', () => {
    const startup = links('apple-touch-startup-image');
    expect(startup.length).toBeGreaterThanOrEqual(10);
    const seen = new Set<string>();
    for (const l of startup) {
      const m = l.media!.match(
        /^screen and \(device-width: (\d+)px\) and \(device-height: (\d+)px\) and \(-webkit-device-pixel-ratio: (\d)\) and \(orientation: (portrait|landscape)\)$/,
      );
      expect(m, l.media).not.toBeNull();
      const [w, h, dpr] = [Number(m![1]), Number(m![2]), Number(m![3])];
      const portrait = m![4] === 'portrait';
      const png = readPng(l.href!);
      expect([png.width, png.height], l.href).toEqual(portrait ? [w * dpr, h * dpr] : [h * dpr, w * dpr]);
      expect(png.alpha, `${l.href} 应当不透明`).toBe(false);
      expect(seen.has(l.media!), `重复的 media：${l.media}`).toBe(false);
      seen.add(l.media!);
    }
    // 竖屏、横屏成对
    for (const media of seen) expect(seen.has(media.replace(/portrait|landscape/, (o) => (o === 'portrait' ? 'landscape' : 'portrait')))).toBe(true);
  });

  it('不放宽 CSP：没有内联脚本和样式，不引用外部资源', () => {
    for (const m of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)) {
      expect(m[1]).toMatch(/\bsrc="\//);
      expect(m[2]!.trim()).toBe('');
    }
    expect(html).not.toMatch(/<style\b/);
    expect(html).not.toMatch(/\sstyle="/);
    expect(html).not.toMatch(/(?:href|src)="(?:https?:)?\/\//);
  });
});
