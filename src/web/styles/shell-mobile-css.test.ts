import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// 外壳在手机、平板、独立窗口里的样式约定（base.css、app.css、admin.css）。测试环境没有布局引擎，这里按规则文本检查。
const dir = path.dirname(fileURLToPath(import.meta.url));
const read = (f: string) => fs.readFileSync(path.join(dir, f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const files = { base: read('base.css'), app: read('app.css'), admin: read('admin.css') };

interface Rule {
  selector: string;
  decls: Array<[prop: string, value: string]>;
}

/** 最内层的规则块（@media 里的也算），选择器和声明。 */
function rules(css: string): Rule[] {
  const out: Rule[] = [];
  for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const decls = m[2]!
      .split(';')
      .map((d) => d.trim())
      .filter(Boolean)
      .map((d) => {
        const i = d.indexOf(':');
        return [d.slice(0, i).trim(), d.slice(i + 1).trim()] as [string, string];
      });
    out.push({ selector: m[1]!.trim().replace(/\s+/g, ' '), decls });
  }
  return out;
}

const all = Object.values(files).flatMap(rules);
/** 选择器里含 sel、且有 prop 声明的规则里，prop 的值。 */
function values(sel: string, prop: string, list: Rule[] = all): string[] {
  return list.filter((r) => r.selector.includes(sel)).flatMap((r) => r.decls.filter(([p]) => p === prop).map(([, v]) => v));
}

describe('视口高度', () => {
  it('用到 100vh 的地方都跟着 dvh（或 svh）的写法，独立窗口和地址栏伸缩时高度对', () => {
    for (const r of all) {
      for (const [prop, value] of r.decls) {
        if (!/\b100vh\b/.test(value)) continue;
        const better = r.decls.some(([p, v]) => p === prop && /\b100[ds]vh\b/.test(v));
        expect(better, `${r.selector} 的 ${prop}`).toBe(true);
      }
    }
  });
});

describe('安全区与顶栏', () => {
  it('顶栏垫在状态栏下面，高度和左右内边距都算上安全区', () => {
    expect(files.base).toContain('--topbar-total:calc(var(--topbar-h) + env(safe-area-inset-top, 0px))');
    const topbar = rules(files.base).find((r) => r.selector === '.topbar')!;
    expect(topbar.decls).toContainEqual(['height', 'var(--topbar-total)']);
    expect(topbar.decls.find(([p]) => p === 'padding')![1]).toMatch(/^env\(safe-area-inset-top, 0px\) max\(.*safe-area-inset-right.*max\(.*safe-area-inset-left/);
  });

  it('粘顶的侧栏、抽屉、遮罩、整页居中都按顶栏连同安全区的高度算（app.css 里不再直接用 --topbar-h）', () => {
    expect(files.app).not.toContain('var(--topbar-h)');
    expect(values('.sidebar', 'top')).toContain('var(--topbar-total)');
    expect(values('.drawer-on .sidebar', 'top')).toContain('calc(var(--topbar-total) + 6px)');
    expect(values('.drawer-on .drawer-mask', 'inset')).toContain('var(--topbar-total) 0 0 0');
    expect(values('.center-pad', 'min-height').join()).toContain('var(--topbar-total)');
  });

  it('抽屉让开底部横条和横屏刘海，里面的滚动不带动页面，打开时页面不滚', () => {
    expect(values('.drawer-on .sidebar', 'bottom')[0]).toContain('safe-area-inset-bottom');
    expect(values('.drawer-on .sidebar', 'left')[0]).toContain('safe-area-inset-left');
    expect(values('.drawer-on .sidebar', 'overscroll-behavior')).toContain('contain');
    expect(values('html:has(.drawer-on)', 'overflow')).toContain('hidden');
  });

  it('登录注册页四周让开安全区', () => {
    const pad = values('.auth', 'padding', rules(files.app).filter((r) => r.selector === '.auth'));
    for (const v of pad) for (const side of ['top', 'right', 'bottom', 'left']) expect(v).toContain(`safe-area-inset-${side}`);
  });
});

describe('弹窗与轻提示', () => {
  it('软键盘打开时弹窗在键盘上方的区域里（遮罩底部让出 --kb-inset），高度也扣掉键盘', () => {
    expect(values('.modal-mask', 'padding')[0]).toContain('var(--kb-inset, 0px)');
    expect(values('.modal', 'max-height').some((v) => v.includes('100dvh') && v.includes('var(--kb-inset, 0px)'))).toBe(true);
    expect(values('.modal', 'overscroll-behavior')).toContain('contain');
  });

  it('手机上（≤760）是贴底的面板：标题和按钮固定、中间滚动，底部让开横条', () => {
    const phone = files.base.slice(files.base.indexOf('@media (max-width:760px){\n  .modal-mask'));
    const r = rules(phone.slice(0, phone.indexOf('@keyframes')));
    expect(values('.modal-mask', 'place-items', r)).toEqual(['end center']);
    expect(values('.modal-body', 'overflow', r)).toEqual(['auto']);
    expect(values('.modal-body', 'overscroll-behavior', r)).toEqual(['contain']);
    expect(values('.modal-foot', 'padding', r)[0]).toContain('safe-area-inset-bottom');
    expect(values('html[data-kb="open"] .modal-foot', 'padding-bottom', r)).toEqual(['12px']);
  });

  it('轻提示避开底部横条，软键盘打开时停在键盘上方', () => {
    expect(values('.toast', 'bottom')[0]).toContain('env(safe-area-inset-bottom, 0px)');
    expect(values('html[data-kb="open"] .toast', 'bottom')).toEqual(['calc(var(--kb-inset, 0px) + 16px)']);
  });

  it('离线提示只是告知，不拦下面的点击', () => {
    expect(values('.app-status>.net-status', 'pointer-events')).toEqual(['none']);
  });
});

describe('触屏', () => {
  it('文字输入框至少 16px（iOS 不自动放大）', () => {
    expect(values('html[data-input="touch"] .input', 'font-size')).toEqual(['16px']);
    expect(files.base).toMatch(/@media \(pointer:coarse\)\{\.input\{font-size:16px\}\}/);
  });

  it('点击区域至少 44：常规按钮、菜单项、侧栏和目录树的行加高，小控件用伪元素撑大', () => {
    expect(values('html[data-input="touch"] .btn:not(.sm)', 'min-height')).toEqual(['44px']);
    expect(values('html[data-input="touch"] .menu-item', 'min-height')).toEqual(['44px']);
    expect(values('html[data-input="touch"] .tree .node a', 'min-height')).toEqual(['44px']);
    expect(values('html[data-input="touch"] :is(.side-link,.side-space,.pick-opt)', 'min-height')).toEqual(['44px']);
    for (const sel of ['html[data-input="touch"] :is(.btn.sm,.icon-btn,.link-btn)::after', 'html[data-input="touch"] :is(.avatar,.side-add,.crumbs a)::after']) {
      expect(values(sel, 'width')).toEqual(['max(100%, 44px)']);
      expect(values(sel, 'height')).toEqual(['max(100%, 44px)']);
    }
  });

  it('键帽提示在用手指时不占地方', () => {
    expect(values('html[data-input="touch"] .btn kbd', 'display')).toEqual(['none']);
  });

  it('界面控件不弹长按菜单、不误选文字，正文不受影响；全局去掉双击缩放', () => {
    const ui = all.find((r) => r.selector.startsWith('html[data-input="touch"] :is(.btn,.icon-btn'))!;
    expect(ui.decls).toContainEqual(['-webkit-touch-callout', 'none']);
    expect(ui.decls).toContainEqual(['user-select', 'none']);
    expect(ui.selector).not.toMatch(/\.input|\.row|\.title|\.sub/);
    expect(values('html', 'touch-action', rules(files.base).filter((r) => r.selector === 'html'))).toEqual(['manipulation']);
  });
});

describe('平板与分屏', () => {
  it('手机竖屏（≤560）才把主按钮撑满、上下排；平板分屏（561–760）保持横排', () => {
    const phone = (css: string) => css.slice(css.indexOf('@media (max-width:560px)'));
    expect(phone(files.admin)).toMatch(/^@media \(max-width:560px\)\{\s*\.adm-bar\{flex-direction:column/);
    expect(phone(files.app)).toContain('.key-intro .btn{width:100%}');
    const narrow = (css: string) => {
      const at = css.indexOf('@media (max-width:760px){');
      return css.slice(at, css.indexOf('\n}', at));
    };
    expect(narrow(files.admin)).not.toContain('.adm-bar .btn{width:100%}');
    expect(narrow(files.app)).not.toContain('.key-intro .btn{width:100%}');
    expect(narrow(files.app)).not.toContain('.grid-spaces{grid-template-columns:minmax(0,1fr)');
  });
});
