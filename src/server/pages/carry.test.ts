import { describe, expect, it } from 'vitest';
import { parseBriefing } from '../../shared/briefing';
import type { AnnotationAnchor, ParsedBriefing } from '../../shared/briefing/types';
import { blockPlainText, normalizeText, relocateAnchor } from './carry';

const doc = (body: string): ParsedBriefing => parseBriefing(`---\ntitle: t\nsummary: s\n---\n\n${body}\n`);

/** 第一个纯文本包含 text 的块。 */
function idOf(p: ParsedBriefing, text: string): string {
  const b = p.blocks.find((x) => blockPlainText(x).includes(text));
  if (!b) throw new Error(`找不到包含「${text}」的块`);
  return b.id;
}

const quoteAnchor = (block: string, section: string | null, exact: string): Extract<AnnotationAnchor, { type: 'text' }> => ({
  type: 'text',
  block,
  section,
  quote: { exact, prefix: '前文', suffix: '后文' },
});

const V1 = doc(
  [
    '## 背景',
    '两个服务的数据都在服务器上，目前没有任何备份。',
    '',
    '## 方案',
    '每天 03:00 生成快照。',
    '',
    '- 加密后上传',
    '- 保留 30 天',
    '',
    '```decision',
    'id: storage',
    'question: 存到哪里？',
    'options: [对象存储, NAS]',
    '```',
    '',
    '## 风险',
    '凭据要放在服务器上。',
  ].join('\n'),
);

describe('normalizeText / blockPlainText', () => {
  it('连续空白压成一个空格、去掉首尾；块的纯文本取 mdast 文本', () => {
    expect(normalizeText('  a \n\t b  ')).toBe('a b');
    expect(blockPlainText(V1.blocks.find((b) => b.node.type === 'list')!)).toBe('加密后上传保留 30 天');
  });
});

describe('relocateAnchor', () => {
  it('文字批注：在新版本里找包含原文的块，块号跟着变，quote 原样保留', () => {
    const v2 = doc(['## 背景', '第二版新加的一段。', '', '两个服务的数据都在服务器上，目前没有任何备份。'].join('\n'));
    const origin = quoteAnchor(idOf(V1, '目前没有任何备份'), '背景', '目前没有任何备份');
    const r = relocateAnchor(origin, null, v2);
    expect(r.placement).toBe('quote');
    expect(r.anchor).toEqual({ type: 'text', block: 'b3', section: '背景', quote: origin.quote });
  });

  it('文字批注：多个块都包含原文时优先同一节，没有同一节的取第一个', () => {
    const v2 = doc(['## 方案', '数据都在服务器上。', '', '## 背景', '另一处：数据都在服务器上。'].join('\n'));
    expect(relocateAnchor(quoteAnchor('b2', '背景', '数据都在服务器上'), null, v2).anchor).toMatchObject({ block: 'b4', section: '背景' });
    expect(relocateAnchor(quoteAnchor('b2', '方案', '数据都在服务器上'), null, v2).anchor).toMatchObject({ block: 'b2', section: '方案' });
    expect(relocateAnchor(quoteAnchor('b2', '别处', '数据都在服务器上'), null, v2).anchor).toMatchObject({ block: 'b2', section: '方案' });
  });

  it('文字批注：原文和新版本只差空白和换行也能找到', () => {
    const v2 = doc(['## 背景', '两个服务的数据都在', '服务器上，目前没有   任何备份。'].join('\n'));
    const r = relocateAnchor(quoteAnchor('b2', '背景', '都在\n服务器上，目前没有 任何备份'), null, v2);
    expect(r).toMatchObject({ placement: 'quote', anchor: { block: 'b2', section: '背景' } });
  });

  it('文字批注：选择题块不参与', () => {
    const v2 = doc(['## 方案', '```decision', 'id: storage', 'question: 存到哪里？', 'options: [对象存储, NAS]', '```'].join('\n'));
    const r = relocateAnchor(quoteAnchor('b9', null, '存到哪里'), null, v2);
    expect(r.placement).toBe('page');
  });

  it('整段批注：取原版本那段的文字，在新版本里找内容相同的块', () => {
    const list = V1.blocks.find((b) => b.node.type === 'list')!;
    const v2 = doc(['## 方案', '先说明一下。', '', '每天 03:00 生成快照。', '', '-   加密后上传', '-   保留 30 天'].join('\n'));
    const r = relocateAnchor({ type: 'block', block: list.id, section: '方案' }, V1, v2);
    expect(r).toEqual({ placement: 'block', anchor: { type: 'block', block: 'b4', section: '方案' } });
  });

  it('整段批注：内容相同的只有标题时不算（标题不能写整段批注）', () => {
    const origin = doc(['## 背景', '风险', '', '## 风险', '正文'].join('\n'));
    const v2 = doc(['## 风险', '别的内容'].join('\n'));
    const r = relocateAnchor({ type: 'block', block: 'b2', section: '背景' }, origin, v2);
    expect(r.placement).toBe('page');
  });

  it('原文找不到、有同名二级标题：挂到这个标题上，类型不变，文字批注保留 quote', () => {
    const v2 = doc(['## 背景', '整段重写了。', '', '## 风险', '凭据改用 KMS。'].join('\n'));
    const text = relocateAnchor(quoteAnchor('b2', '背景', '目前没有任何备份'), null, v2);
    expect(text).toEqual({
      placement: 'section',
      anchor: { type: 'text', block: 'b1', section: '背景', quote: { exact: '目前没有任何备份', prefix: '前文', suffix: '后文' } },
    });
    const block = relocateAnchor({ type: 'block', block: idOf(V1, '凭据要放在服务器上'), section: '风险' }, V1, v2);
    expect(block).toEqual({ placement: 'section', anchor: { type: 'block', block: 'b3', section: '风险' } });
  });

  it('都找不到：挂整页，block 为空字符串、section 为 null，文字批注保留 quote', () => {
    const v2 = doc(['## 总结', '全部重写。'].join('\n'));
    const text = relocateAnchor(quoteAnchor('b2', '背景', '目前没有任何备份'), null, v2);
    expect(text).toEqual({
      placement: 'page',
      anchor: { type: 'text', block: '', section: null, quote: { exact: '目前没有任何备份', prefix: '前文', suffix: '后文' } },
    });
    // 原来就不在任何章节里（第一个二级标题之前）
    expect(relocateAnchor({ type: 'block', block: 'b1', section: null }, doc('开头一段。'), v2)).toEqual({
      placement: 'page',
      anchor: { type: 'block', block: '', section: null },
    });
  });

  it('整段批注：原版本里没有这个块号（或没有原版本）时当没找到，按章节、整页退', () => {
    const v2 = doc(['## 风险', '凭据要放在服务器上。'].join('\n'));
    expect(relocateAnchor({ type: 'block', block: 'b99', section: '风险' }, V1, v2)).toEqual({
      placement: 'section',
      anchor: { type: 'block', block: 'b1', section: '风险' },
    });
    expect(relocateAnchor({ type: 'block', block: 'b99', section: '背景' }, V1, v2).placement).toBe('page');
    expect(relocateAnchor({ type: 'block', block: 'b7', section: '风险' }, null, v2).placement).toBe('section');
  });
});
