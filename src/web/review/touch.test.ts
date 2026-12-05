import { describe, expect, it } from 'vitest';
import { nextPicked, pendingHighlight, TAP_IGNORE_SELECTOR, tappedBlock, TOUCH_ACTION_LABEL, touchActionKind, type TapTarget } from './touch';

/** 用祖先链模拟 DOM 的 closest：每一层是 [匹配的选择器, data-block]。 */
function target(chain: Array<{ matches: string[]; block?: string }>): TapTarget {
  const at = (i: number): TapTarget | null =>
    i >= chain.length
      ? null
      : {
          closest(selector: string) {
            for (let j = i; j < chain.length; j++) {
              const node = chain[j]!;
              if (selector === '[data-block]' ? node.block !== undefined : node.matches.includes(selector)) return at(j);
            }
            return null;
          },
          getAttribute: (name: string) => (name === 'data-block' ? (chain[i]!.block ?? null) : null),
        };
  return at(0)!;
}

const annotatable = (id: string) => id !== 'h1' && id !== 'dec1';

describe('tappedBlock：点按落在哪一段', () => {
  it('点在段落文字上：这一段的块 id', () => {
    expect(tappedBlock(target([{ matches: [] }, { matches: [], block: 'b3' }]), annotatable)).toBe('b3');
    expect(tappedBlock(target([{ matches: [], block: 'b5' }]), annotatable)).toBe('b5');
  });

  it('点在链接、按钮、选项、题目卡片上：不算点段落', () => {
    expect(tappedBlock(target([{ matches: [TAP_IGNORE_SELECTOR] }, { matches: [], block: 'b3' }]), annotatable)).toBeNull();
  });

  it('不能整段批注的块（标题、选择题）和正文以外：null', () => {
    expect(tappedBlock(target([{ matches: [], block: 'h1' }]), annotatable)).toBeNull();
    expect(tappedBlock(target([{ matches: [], block: 'dec1' }]), annotatable)).toBeNull();
    expect(tappedBlock(target([{ matches: [] }]), annotatable)).toBeNull();
    expect(tappedBlock(null, annotatable)).toBeNull();
  });

  it('忽略的元素包括链接、按钮、输入框、选项和题目卡片', () => {
    for (const sel of ['a', 'button', 'input', 'textarea', 'label', '[role="button"]', '.dec', '.code-toggle']) expect(TAP_IGNORE_SELECTOR).toContain(sel);
  });
});

describe('nextPicked：点选段落', () => {
  it('点一段选中；再点同一段取消；点另一段换过去；点到段落以外取消', () => {
    expect(nextPicked(null, 'b1')).toBe('b1');
    expect(nextPicked('b1', 'b1')).toBeNull();
    expect(nextPicked('b1', 'b2')).toBe('b2');
    expect(nextPicked('b1', null)).toBeNull();
    expect(nextPicked(null, null)).toBeNull();
  });
});

describe('touchActionKind：底部操作条', () => {
  const base = { touch: true, editable: true, writing: false, textSelected: false, picked: null };
  it('选中文字优先，其次是点选的段落', () => {
    expect(touchActionKind({ ...base, textSelected: true, picked: 'b1' })).toBe('text');
    expect(touchActionKind({ ...base, picked: 'b1' })).toBe('block');
    expect(touchActionKind(base)).toBeNull();
    expect(TOUCH_ACTION_LABEL).toEqual({ text: '批注选中的文字', block: '给这一段写批注' });
  });

  it('鼠标、只读、正在写批注时不显示', () => {
    expect(touchActionKind({ ...base, touch: false, textSelected: true })).toBeNull();
    expect(touchActionKind({ ...base, editable: false, picked: 'b1' })).toBeNull();
    expect(touchActionKind({ ...base, writing: true, textSelected: true })).toBeNull();
  });
});

describe('pendingHighlight：触屏上正在批注的文字', () => {
  it('面板开着、能作答、是选中文字打开的：标出这段文字', () => {
    expect(pendingHighlight({ range: 'r1' }, true)).toEqual(['r1']);
  });

  it('面板关掉、整段批注（没有 range）、页面变成只读时清掉', () => {
    expect(pendingHighlight(null, true)).toEqual([]);
    expect(pendingHighlight({}, true)).toEqual([]);
    expect(pendingHighlight({ range: 'r1' }, false)).toEqual([]);
  });
});
