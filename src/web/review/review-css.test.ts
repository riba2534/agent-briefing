/**
 * 批阅视图在手机、平板上的样式约定（review.css）：测试环境没有浏览器，这里按文本检查关键规则还在。
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const css = readFileSync(fileURLToPath(new URL('../styles/review.css', import.meta.url)), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const view = readFileSync(fileURLToPath(new URL('./ReviewView.tsx', import.meta.url)), 'utf8');

/** 选择器完全等于 selector 的规则体（第一条）。 */
function rule(selector: string): string {
  const i = css.indexOf(`${selector}{`);
  if (i < 0) throw new Error(`review.css 里没有规则：${selector}`);
  return css.slice(i + selector.length + 1, css.indexOf('}', i));
}

describe('review.css：手机和平板', () => {
  it('视口高度不用裸的 100vh：每个 100vh 后面紧跟同一属性的 dvh 写法', () => {
    const decls = [...css.matchAll(/([a-z-]+):([^;{}]*\b100vh\b[^;{}]*);\s*([a-z-]+):([^;{}]*)/g)];
    const total = css.match(/\b100vh\b/g)?.length ?? 0;
    expect(total).toBeGreaterThan(0);
    expect(decls).toHaveLength(total);
    for (const [, prop, , nextProp, nextValue] of decls) {
      expect(nextProp).toBe(prop);
      expect(nextValue).toContain('100dvh');
    }
  });

  it('触屏上题目填空、备注、总评、批注内容、「其他」输入框不小于 16px（iOS 聚焦时不放大）', () => {
    const touchInputs = rule(
      'html[data-input="touch"] .review-page :is(.submit-bar .comment, .opts textarea.input, .dec .note, .opt .other-input, .anno-editor textarea, .prompt-box)',
    );
    expect(touchInputs).toBe('font-size:16px');
    expect(rule('html[data-input="touch"] .review-page .ver')).toContain('font-size:16px');
  });

  it('触屏上的点击区域至少 44px；键帽、快捷键提示不占地方；整段批注按钮不靠悬停出现', () => {
    expect(rule('html[data-input="touch"] .review-page :is(.btn, .link-btn, .code-toggle, .crumbs a)::after')).toContain('height:max(100%, 44px)');
    expect(rule('html[data-input="touch"] .review-page :is(.btn, .link-btn, .code-toggle, .crumbs a)::after')).toContain('width:max(calc(100% + 8px), 44px)');
    expect(rule('html[data-input="touch"] .review-page .btns .btn')).toBe('height:44px');
    expect(rule('html[data-input="touch"] .review-page :is(.kbd-hint, .edit-hint)')).toBe('display:none');
    expect(rule('html[data-input="touch"] .review-page .blk-add:not(:focus-visible)')).toContain('pointer-events:none');
  });

  it('长按菜单、点击高亮、误选文字只对界面控件去掉，正文、引文、批注内容和输入框照常', () => {
    const m = css.match(/html\[data-input="touch"\] \.review-page :is\(([^)]*)\)\{\s*-webkit-tap-highlight-color:transparent;-webkit-touch-callout:none;-webkit-user-select:none;user-select:none\s*\}/);
    expect(m).not.toBeNull();
    const controls = m![1]!.split(',').map((s) => s.trim());
    expect(controls).toEqual(expect.arrayContaining(['.btn', '.todo', '.opt', '.fab', '.touch-act']));
    for (const content of ['.doc', '.doc-body', '.qt', '.anno-item', '.input', '.reason', '.body']) expect(controls).not.toContain(content);
    expect(rule('html[data-input="touch"] .review-page .opt .input')).toContain('user-select:text');
  });

  it('软键盘打开：焦点不在提交栏里时提交栏让开，在总评框里时贴在键盘上方；写批注的面板停在键盘上方', () => {
    expect(rule('html[data-kb="open"] .review-page .dock:not(:focus-within)')).toBe('visibility:hidden');
    expect(rule('html[data-kb="open"] .review-page .dock:focus-within')).toContain('var(--kb-inset, 0px)');
    expect(rule('.review-page .pop.as-sheet')).toContain('bottom:var(--kb-inset, 0px)');
    expect(rule('html[data-kb="open"] .review-page.sheet-on .r-side')).toContain('bottom:var(--kb-inset, 0px)');
    expect(rule('html[data-kb="open"] body:has(.review-page .dock) .toast')).toContain('var(--kb-inset, 0px)');
  });

  it('贴边的元素避开安全区：提交栏、写批注的面板、页面左右（横屏刘海）', () => {
    expect(rule('.review-page .dock')).toContain('env(safe-area-inset-bottom)');
    const sheet = rule('.review-page .pop.as-sheet');
    for (const side of ['bottom', 'left', 'right']) expect(sheet).toContain(`env(safe-area-inset-${side})`);
    const wrap = rule('.review-page .review-wrap');
    expect(wrap).toContain('env(safe-area-inset-left)');
    expect(wrap).toContain('env(safe-area-inset-right)');
  });

  it('粘顶的侧栏和滚动定位算上顶部安全区（--topbar-total）', () => {
    expect(rule('.review-page .r-side')).toContain('var(--topbar-total)');
    expect(css).not.toMatch(/scroll-margin-top:calc\(var\(--topbar-h\)/);
  });

  it('宽度分档：≤640 手机、641–999 一栏加底部面板、1000–1180 两栏收窄；脚本里判断窄屏的断点和样式一致', () => {
    expect(css).toContain('@media (max-width:640px){');
    expect(css).toContain('@media (max-width:999px){');
    expect(css).toContain('@media (min-width:1000px) and (max-width:1180px){');
    expect(css).not.toMatch(/max-width:(760|1080)px/);
    expect(view).toContain("const SHEET_LAYOUT_QUERY = '(max-width: 999px)';");
  });

  it('「正在批注的文字」的高亮只由面板状态和能否作答决定（关面板、页面变成只读时一起清掉），别处不直接设置', () => {
    expect(view).toContain("useLayoutEffect(() => setHighlight('anno-pending', pendingHighlight(pop, editable)), [pop, editable]);");
    expect(view.match(/setHighlight\('anno-pending', \[[^\]]/g)).toBeNull();
  });
});
