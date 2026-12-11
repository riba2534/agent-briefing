import { describe, expect, it } from 'vitest';
import { parseBriefing } from './parse';
import { isVisualBlock, VISUAL_CODE_LANGS } from './visual';

const REAL_PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

function blocksOf(body: string) {
  return parseBriefing(`---\ntitle: 标题\nsummary: 摘要\n---\n\n${body}\n`).blocks;
}

describe('isVisualBlock', () => {
  it('写对了的关键数字算图', () => {
    const [block] = blocksOf('```metrics\n在线群: 12\n```');
    expect(block?.metrics).toBeTruthy();
    expect(isVisualBlock(block!)).toBe(true);
  });

  it('写错的关键数字按普通代码块，不算图', () => {
    const [block] = blocksOf('```metrics\n```');
    expect(block?.metrics).toBeUndefined();
    expect(isVisualBlock(block!)).toBe(false);
  });

  it('校验通过的内联图片算图，在列表里也算', () => {
    const [para, list] = blocksOf(`![图](data:image/png;base64,${REAL_PNG})\n\n- 一项\n  ![图](data:image/png;base64,${REAL_PNG})`);
    expect(isVisualBlock(para!)).toBe(true);
    expect(isVisualBlock(list!)).toBe(true);
  });

  it('外链图片、没通过校验的图片不算图', () => {
    const [link, bad] = blocksOf('![图](https://example.com/a.png)\n\n![图](data:image/png;base64,AAAA)');
    expect(isVisualBlock(link!)).toBe(false);
    expect(isVisualBlock(bad!)).toBe(false);
  });

  it('文字、表格、普通代码块不算图', () => {
    const blocks = blocksOf('一段话\n\n| 甲 | 乙 |\n|---|---|\n| 1 | 2 |\n\n```js\nconst a = 1;\n```');
    expect(blocks.map(isVisualBlock)).toEqual([false, false, false]);
  });

  it('块上设了同名字段的围栏块都算图（svg、chart、flow、timeline 由各自的解析器设）', () => {
    const [block] = blocksOf('一段话');
    for (const lang of VISUAL_CODE_LANGS) {
      expect(isVisualBlock({ ...block!, [lang]: {} } as never)).toBe(true);
    }
  });
});
