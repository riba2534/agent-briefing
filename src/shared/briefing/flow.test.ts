/**
 * ```flow 和 ```timeline 代码块：写法、默认值、上限；写错只给 invalid_flow / invalid_timeline 警告，按普通代码块显示。
 */
import { describe, expect, it } from 'vitest';
import { BLOCK_WARNINGS_MAX } from './block-fields';
import { FLOW_MAX_EDGES, FLOW_MAX_NODES } from './flow';
import { parseBriefing } from './parse';
import { TIMELINE_MAX_ITEMS } from './timeline';
import type { BriefingBlock, BriefingIssue, FlowSpec, ParsedBriefing } from './types';
import { isVisualBlock } from './visual';

const DOCS = 'https://briefing.example.com/agent-guide.md';
const FM = '---\ntitle: 标题\nsummary: 摘要\n---\n\n';
const PAGE_LEVEL = ['missing_section', 'empty_body', 'long_page', 'long_lead', 'many_decisions', 'no_visual'];

function parse(lang: string, yaml: string): ParsedBriefing {
  return parseBriefing(`${FM}\`\`\`${lang}\n${yaml}\n\`\`\`\n`, { docsUrl: DOCS });
}
const last = (r: ParsedBriefing): BriefingBlock => r.blocks.at(-1)!;
const blockWarnings = (r: ParsedBriefing) => r.warnings.filter((w) => !PAGE_LEVEL.includes(w.code));

function flowOf(yaml: string): FlowSpec {
  const r = parse('flow', yaml);
  expect(blockWarnings(r), yaml).toEqual([]);
  return last(r).flow!;
}

function bad(lang: 'flow' | 'timeline', yaml: string): BriefingIssue {
  const r = parse(lang, yaml);
  expect(last(r)[lang], yaml).toBeUndefined();
  expect(isVisualBlock(last(r))).toBe(false);
  const w = r.warnings.filter((x) => x.code === `invalid_${lang}`);
  expect(w.length, yaml).toBeGreaterThan(0);
  expect(w[0]!.docs).toBe(`${DOCS}#${lang}`);
  expect(w[0]!.message).toMatch(/按普通代码块显示$/);
  return w[0]!;
}

describe('```flow', () => {
  it('简写：nodes 只写名称、不写 edges 时按顺序串成一条链；默认向右、有动画；算图', () => {
    const r = parse('flow', 'nodes: [飞书消息, 摘要任务, 看板]');
    expect(blockWarnings(r)).toEqual([]);
    expect(last(r).flow).toEqual({
      title: null,
      direction: 'right',
      animate: true,
      nodes: [
        { id: '飞书消息', label: '飞书消息', note: null, state: null },
        { id: '摘要任务', label: '摘要任务', note: null, state: null },
        { id: '看板', label: '看板', note: null, state: null },
      ],
      edges: [
        { from: '飞书消息', to: '摘要任务', label: null, state: null },
        { from: '摘要任务', to: '看板', label: null, state: null },
      ],
    });
    expect(isVisualBlock(last(r))).toBe(true);
  });

  it('完整写法：节点 id、label、note、state，连线 label、state，title、direction、animate', () => {
    const f = flowOf(
      [
        'title: 摘要链路',
        'direction: down',
        'animate: false',
        'nodes:',
        '  - { id: src, label: 飞书消息, state: done }',
        '  - { id: job, label: 摘要任务, note: 每 4 小时, state: current }',
        '  - { id: board, state: problem }',
        'edges:',
        '  - { from: src, to: job, state: active }',
        '  - { from: job, to: board, label: 发布, state: broken }',
        '  - { from: board, to: src, state: idle }',
      ].join('\n'),
    );
    expect(f).toMatchObject({ title: '摘要链路', direction: 'down', animate: false });
    expect(f.nodes[1]).toEqual({ id: 'job', label: '摘要任务', note: '每 4 小时', state: 'current' });
    // 没写 label 时用 id
    expect(f.nodes[2]).toEqual({ id: 'board', label: 'board', note: null, state: 'problem' });
    expect(f.edges).toEqual([
      { from: 'src', to: 'job', label: null, state: 'active' },
      { from: 'job', to: 'board', label: '发布', state: 'broken' },
      { from: 'board', to: 'src', label: null, state: 'idle' },
    ]);
  });

  it('edges: [] 表示没有连线（不自动串链）', () => {
    expect(flowOf('nodes: [a, b]\nedges: []').edges).toEqual([]);
  });

  it('上限以内能画：16 个节点、24 条连线', () => {
    const nodes = Array.from({ length: FLOW_MAX_NODES }, (_, i) => `n${i}`);
    const edges = Array.from({ length: FLOW_MAX_EDGES }, (_, i) => `  - { from: n${i % 16}, to: n${(i * 5 + 3) % 16 === i % 16 ? (i + 1) % 16 : (i * 5 + 3) % 16} }`);
    const f = flowOf(`nodes: [${nodes.join(', ')}]\nedges:\n${[...new Set(edges)].join('\n')}`);
    expect(f.nodes).toHaveLength(FLOW_MAX_NODES);
  });

  it('不认识的字段给 unknown_field，照常画', () => {
    const r = parse('flow', 'nodes:\n  - { id: a, colour: red }\n  - b\nlayout: tree');
    expect(last(r).flow).toBeDefined();
    expect(blockWarnings(r).map((w) => [w.code, w.field])).toEqual([
      ['unknown_field', 'colour'],
      ['unknown_field', 'layout'],
    ]);
  });

  it('写错：YAML、空的、缺 nodes、节点太少太多、id 重复、缺 id', () => {
    expect(bad('flow', 'nodes: [a, b').message).toContain('YAML');
    expect(bad('flow', '').message).toContain('是空的');
    expect(bad('flow', 'title: x').message).toContain('缺少 nodes');
    expect(bad('flow', 'nodes: a').message).toContain('要写成列表');
    expect(bad('flow', 'nodes: [a]').message).toContain('至少要有 2 个节点');
    const many = Array.from({ length: FLOW_MAX_NODES + 1 }, (_, i) => `n${i}`).join(', ');
    expect(bad('flow', `nodes: [${many}]`).message).toContain(`最多 ${FLOW_MAX_NODES} 个节点`);
    const dup = bad('flow', 'nodes:\n  - { id: a }\n  - { id: a, label: 另一个 }');
    expect(dup.message).toContain('重复');
    expect(dup.line).toBe(9);
    expect(bad('flow', 'nodes:\n  - { label: 没有 id }\n  - b').message).toContain('缺少 id');
  });

  it('写错：连线指向不存在的节点（写成了 label）、自己连自己、重复、超上限、state 和 direction 写错', () => {
    const missing = bad('flow', 'nodes:\n  - { id: a, label: 甲 }\n  - { id: b }\nedges:\n  - { from: 甲, to: b }');
    expect(missing.message).toContain('不是任何一个节点的 id');
    expect(missing.field).toBe('from');
    expect(bad('flow', 'nodes: [a, b]\nedges:\n  - { from: a, to: a }').message).toContain('连回它自己');
    expect(bad('flow', 'nodes: [a, b]\nedges:\n  - { from: a, to: b }\n  - { from: a, to: b, label: x }').message).toContain('重复');
    const edges = Array.from({ length: FLOW_MAX_EDGES + 1 }, () => '  - { from: a, to: b }').join('\n');
    expect(bad('flow', `nodes: [a, b]\nedges:\n${edges}`).message).toContain(`最多 ${FLOW_MAX_EDGES} 条连线`);
    expect(bad('flow', 'nodes:\n  - { id: a, state: running }\n  - b')).toMatchObject({ field: 'state' });
    expect(bad('flow', 'nodes: [a, b]\nedges:\n  - { from: a, to: b, state: flowing }')).toMatchObject({ field: 'state' });
    expect(bad('flow', 'direction: left\nnodes: [a, b]')).toMatchObject({ field: 'direction' });
    expect(bad('flow', 'animate: maybe\nnodes: [a, b]')).toMatchObject({ field: 'animate' });
  });

  it('节点的别的字段写错时，连线引用它的 id 不再多报一条', () => {
    const r = parse('flow', `nodes:\n  - { id: a, label: ${'长'.repeat(31)} }\n  - b\nedges:\n  - { from: a, to: b }`);
    expect(r.warnings.filter((w) => w.code === 'invalid_flow')).toHaveLength(1);
  });
});

describe('```timeline', () => {
  it('列表，每项 time、title、detail、state；time 里的冒号和空格不用加引号；算图', () => {
    const r = parse('timeline', ['- { time: 12-05 14:00, title: 发现告警, state: done }', '- time: 12-05 15:30', '  title: 回滚上一版', '  detail: 错误率回到 0.1%', '- { time: 现在, title: 排查根因, state: current }'].join('\n'));
    expect(blockWarnings(r)).toEqual([]);
    expect(last(r).timeline).toEqual([
      { time: '12-05 14:00', title: '发现告警', detail: null, state: 'done' },
      { time: '12-05 15:30', title: '回滚上一版', detail: '错误率回到 0.1%', state: null },
      { time: '现在', title: '排查根因', detail: null, state: 'current' },
    ]);
    expect(isVisualBlock(last(r))).toBe(true);
  });

  it('上限以内能画：40 项', () => {
    const items = Array.from({ length: TIMELINE_MAX_ITEMS }, (_, i) => `- { time: 第 ${i} 天, title: 事 ${i} }`).join('\n');
    expect(last(parse('timeline', items)).timeline).toHaveLength(TIMELINE_MAX_ITEMS);
  });

  it('写错：不是列表、空的、缺 time 或 title、state 写错、超上限、文字太长', () => {
    expect(bad('timeline', 'time: 1\ntitle: x').message).toContain('要写成列表');
    expect(bad('timeline', '').message).toContain('是空的');
    expect(bad('timeline', '- { title: 没有时间 }').message).toContain('缺少 time');
    expect(bad('timeline', '- { time: 1 }').message).toContain('缺少 title');
    expect(bad('timeline', '- { time: 1, title: x, state: running }')).toMatchObject({ field: 'state' });
    expect(bad('timeline', '- 一行字').message).toContain('{ time, title, detail, state }');
    const items = Array.from({ length: TIMELINE_MAX_ITEMS + 1 }, (_, i) => `- { time: ${i}, title: x }`).join('\n');
    expect(bad('timeline', items).message).toContain(`最多 ${TIMELINE_MAX_ITEMS} 项`);
    expect(bad('timeline', `- { time: 1, title: ${'长'.repeat(61)} }`)).toMatchObject({ field: 'title' });
  });

  it('不认识的字段给 unknown_field，照常画', () => {
    const r = parse('timeline', '- { time: 1, title: x, owner: 张三 }');
    expect(last(r).timeline).toHaveLength(1);
    expect(blockWarnings(r).map((w) => [w.code, w.field, w.docs])).toEqual([['unknown_field', 'owner', `${DOCS}#timeline`]]);
  });
});

describe('图块的警告条数有上限', () => {
  const many = (n: number) => Array.from({ length: n }, (_, i) => `z${i}: 1`).join(', ');

  it('链路图节点、连线里成千个不认识的字段：最多列 20 条，另加一条「另有 N 处」', () => {
    const r = parse('flow', `nodes:\n  - { id: a, ${many(2000)} }\n  - b\nedges:\n  - { from: a, to: b, ${many(2000)} }`);
    const w = blockWarnings(r);
    expect(w).toHaveLength(BLOCK_WARNINGS_MAX + 1);
    expect(w.at(-1)!.message).toContain(`另有 ${4000 - BLOCK_WARNINGS_MAX} 处`);
    expect(last(r).flow).toBeDefined();
  });

  it('时间线：项数超上限时先拦下（只记一条）；每项里成千个不认识的字段也有上限', () => {
    const items = Array.from({ length: 3000 }, (_, i) => `- { time: ${i} }`).join('\n');
    expect(parse('timeline', items).warnings.filter((w) => w.code === 'invalid_timeline')).toHaveLength(1);
    const r = parse('timeline', `- { time: 1, title: x, ${many(3000)} }`);
    expect(blockWarnings(r)).toHaveLength(BLOCK_WARNINGS_MAX + 1);
  });

  it('关键数字：项数超上限时先拦下，不逐项校验', () => {
    const r = parse('metrics', Array.from({ length: 3000 }, (_, i) => `m${i}: ""`).join('\n'));
    expect(r.warnings.filter((w) => w.code === 'invalid_metrics').map((w) => w.message)).toEqual([expect.stringContaining('最多 12 项，现在有 3000 项')]);
  });
});
