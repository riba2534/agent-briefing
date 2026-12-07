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
  it('链接文字和标出的真实域名各自隔离双向文本（文字里没闭合的 RLO 不能把域名倒过来）', () => {
    expect(css).toMatch(/\.review-page :is\(\.doc a, \.doc \.link-plain, \.rp-link-text\)\{unicode-bidi:isolate\}/);
    expect(css).toMatch(/\.review-page \.link-domain\{unicode-bidi:isolate;direction:ltr\}/);
  });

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
    expect(controls).toEqual(expect.arrayContaining(['.btn', '.todo', '.opt', '.touch-act']));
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

  it('软键盘打开后滚动页面时提交栏不在「让开」「出现」之间跳：让开只看 data-kb，位置跟 --kb-inset', () => {
    // data-kb 只在键盘高度够时设置（见 viewport.ts 的 keyboardState），这里只确认提交栏的显示不依赖 --kb-inset 的大小
    expect(css).not.toMatch(/--kb-inset[^;]*\)\s*\{[^}]*visibility/);
    expect(rule('html[data-kb="open"] .review-page .touch-act')).toBe('visibility:hidden');
  });

  it('提交栏之外没有别的东西叠在它上方：「批注 N」放进提交栏，选字入口替换提交栏（提交栏让开），不再往上叠一截', () => {
    // 唯一的例外是点「更多结论」才打开、选完就关的菜单（.menu.up）
    expect(css.replace(rule('.review-page .menu.up'), '')).not.toMatch(/bottom:calc\(100% \+/);
    expect(css).not.toContain('.fab');
    expect(rule('.review-page .touch-act')).toContain('top:50%');
    expect(rule('.review-page .dock.has-act .submit-bar')).toBe('visibility:hidden');
  });

  it('写批注的面板开着、触屏上在题目里打字时提交栏让开；页面被双指放大时提交栏回到文档流里', () => {
    expect(rule('.review-page .dock:is(.writing, .away)')).toBe('visibility:hidden');
    expect(rule('html[data-zoom="in"] .review-page .dock')).toBe('position:relative;bottom:auto');
  });

  it('跳转、Tab 聚焦和轻提示按提交栏的实际高度（--dock-h）让位，不写死各档的像素', () => {
    expect(rule('html:has(.review-page .dock)')).toContain('scroll-padding-bottom:calc(var(--dock-h, 64px)');
    expect(rule('body:has(.review-page .dock) .toast')).toContain('var(--dock-h, 64px)');
    expect(css).not.toMatch(/\.toast\{bottom:calc\(\d+px/);
    expect(css).not.toMatch(/scroll-margin-bottom/);
    // 提交栏让开了或回到了文档流里，就不再给它留地方
    expect(rule('html[data-zoom="in"]:has(.review-page .dock),html:has(.review-page .dock:is(.writing, .away))')).toBe('scroll-padding-bottom:0');
  });

  it('焦点在顶栏、提交栏、右侧栏、写批注浮层里时不留让位：在总评框里打字、编辑批注时页面不跟着滚', () => {
    const sel = 'html:has(:is(.topbar, .review-page .dock, .review-page .r-side, .review-page .pop):focus-within)';
    expect(rule(sel)).toBe('scroll-padding-bottom:0');
    // 改选择器时特异性可能降到和让位规则一样，那时要靠排在它们后面才生效
    expect(css.lastIndexOf(`${sel}{`)).toBeGreaterThan(css.lastIndexOf('html:has(.review-page .dock){scroll-padding-bottom:calc'));
  });

  it('进度里的批注数只在单栏（≤999，「批注 N」按钮出现）时收起，两栏的平板横屏照常显示', () => {
    const one = css.slice(css.indexOf('@media (max-width:999px){'));
    expect(one.slice(0, one.indexOf('\n}'))).toContain('.review-page .pt-anno{display:none}');
    expect(css.split('.review-page .pt-anno{display:none}')).toHaveLength(2);
  });

  it('电脑上总评框一直在；1180 以下收成「总评」按钮，点开后换掉进度和入口的位置（提交栏还是一行，三个结论按钮不动）', () => {
    expect(rule('.review-page :is(.anno-btn, .comment-toggle)')).toContain('display:none');
    const narrow = css.slice(css.indexOf('@media (max-width:1180px){'));
    expect(narrow).toMatch(/\.review-page \.submit-bar \.comment\{display:none/);
    expect(narrow).toContain('.review-page .submit-bar.comment-open :is(.progress, .next-btn, .anno-btn){display:none}');
    expect(narrow).toContain('.review-page .submit-bar.comment-open .comment{display:block}');
    expect(css).not.toMatch(/@media \(min-width:641px\) and \(max-width:1180px\)\{[^@]*flex-wrap:wrap/);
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
