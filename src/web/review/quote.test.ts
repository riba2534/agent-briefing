import { describe, expect, it } from 'vitest';
import { buildQuote, locateOffset, locateQuote, QUOTE_CONTEXT_CHARS } from './quote';

describe('buildQuote', () => {
  it('取选区前后各最多 32 个字符作为上下文', () => {
    const text = `${'甲'.repeat(40)}目标文字${'乙'.repeat(40)}`;
    const r = buildQuote(text, 40, 44)!;
    expect(r.quote.exact).toBe('目标文字');
    expect(r.quote.prefix).toBe('甲'.repeat(QUOTE_CONTEXT_CHARS));
    expect(r.quote.suffix).toBe('乙'.repeat(QUOTE_CONTEXT_CHARS));
  });

  it('靠近块开头或结尾时上下文按实际长度截断', () => {
    const r = buildQuote('目前没有任何备份。上周', 2, 8)!;
    expect(r.quote).toEqual({ exact: '没有任何备份', prefix: '目前', suffix: '。上周' });
    const head = buildQuote('abc', 0, 3)!;
    expect(head.quote).toEqual({ exact: 'abc', prefix: '', suffix: '' });
  });

  it('去掉选区首尾的空白，并相应调整上下文', () => {
    const r = buildQuote('前文  选中  后文', 2, 8)!;
    expect(r.quote).toEqual({ exact: '选中', prefix: '前文  ', suffix: '  后文' });
    expect(r.start).toBe(4);
    expect(r.end).toBe(6);
  });

  it('起止位置颠倒也能处理；只有空白时返回 null', () => {
    expect(buildQuote('hello world', 11, 6)!.quote.exact).toBe('world');
    expect(buildQuote('a   b', 1, 4)).toBeNull();
    expect(buildQuote('abc', 2, 2)).toBeNull();
  });

  it('不把代理对切成两半', () => {
    // 每个 emoji 占两个 UTF-16 码元：往前数 32 个码元正好落在第一个 emoji 的后半，往后数 32 个落在前半
    const text = `${'😀'.repeat(16)}aXb${'😀'.repeat(16)}`;
    const x = text.indexOf('X');
    const r = buildQuote(text, x, x + 1)!;
    expect(r.quote.exact).toBe('X');
    expect(r.quote.prefix).toBe(`${'😀'.repeat(15)}a`);
    expect(r.quote.suffix).toBe(`b${'😀'.repeat(15)}`);
    expect(r.quote.prefix.length).toBeLessThanOrEqual(QUOTE_CONTEXT_CHARS);
    expect(r.quote.suffix.length).toBeLessThanOrEqual(QUOTE_CONTEXT_CHARS);
  });
});

describe('locateQuote', () => {
  it('重复出现时用前后文挑对的那一处', () => {
    const text = '每天备份一次。周末也备份一次。';
    const second = buildQuote(text, text.lastIndexOf('备份一次'), text.lastIndexOf('备份一次') + 4)!;
    expect(locateQuote(text, second.quote)).toEqual({ start: text.lastIndexOf('备份一次'), end: text.lastIndexOf('备份一次') + 4 });
    const first = buildQuote(text, 2, 6)!;
    expect(locateQuote(text, first.quote)).toEqual({ start: 2, end: 6 });
  });

  it('找不到时返回 null', () => {
    expect(locateQuote('abc', { exact: 'x', prefix: '', suffix: '' })).toBeNull();
    expect(locateQuote('abc', { exact: '', prefix: '', suffix: '' })).toBeNull();
  });
});

describe('locateOffset', () => {
  it('交界处：起点落到后一个片段，终点留在前一个片段', () => {
    expect(locateOffset([3, 4], 3, true)).toEqual({ index: 1, offset: 0 });
    expect(locateOffset([3, 4], 3, false)).toEqual({ index: 0, offset: 3 });
    expect(locateOffset([3, 4], 7, false)).toEqual({ index: 1, offset: 4 });
    expect(locateOffset([3, 4], 8, false)).toBeNull();
  });
});
