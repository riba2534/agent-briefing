/**
 * 活页（事项 type: item、展示页 type: display）的解析和校验：类型、state / next / due / refresh、活页里不能放选择题、
 * 活页不报章节警告、活页不用的字段给警告，以及方案、汇报的 item。
 */
import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseBriefing } from './parse';
import { effectivePageType, frontMatterInHead, frontMatterOf, pageTypeOf, refreshMinutes } from './front-matter';

const ITEM_MD = fs.readFileSync(new URL('./fixtures/item.md', import.meta.url), 'utf8');
const DISPLAY_MD = fs.readFileSync(new URL('./fixtures/display.md', import.meta.url), 'utf8');

function md(frontMatter: string[], body = ''): string {
  return ['---', ...frontMatter, '---', '', body].join('\n');
}

const codes = (issues: { code: string }[]) => issues.map((i) => i.code);

describe('事项和展示页的示例', () => {
  it('事项示例零错误零警告，卡片字段都读出来', () => {
    const r = parseBriefing(ITEM_MD);
    expect(r.errors).toEqual([]);
    expect(r.warnings).toEqual([]);
    expect(r.frontMatter).toMatchObject({
      type: 'item',
      slug: 'db-backup',
      state: 'needs_you',
      stage: { steps: ['调研', '出方案', '实施', '验收'], current: '出方案' },
      next: '在「备份保留多久」那份方案里选 30 天还是 90 天',
      due: '2026-12-20',
      refresh: { text: '1d', minutes: 1440 },
      item: null,
      changes: '测试机连跑 3 天都成功，进入「出方案」',
    });
    expect(r.frontMatter?.links).toEqual([{ url: 'https://github.com/owner/repo/pull/42', label: '备份脚本 PR', line: 13 }]);
    expect(effectivePageType(r)).toBe('item');
    expect(pageTypeOf(ITEM_MD)).toBe('item');
  });

  it('展示页示例零错误零警告', () => {
    const r = parseBriefing(DISPLAY_MD);
    expect(r.errors).toEqual([]);
    expect(r.warnings).toEqual([]);
    expect(r.frontMatter).toMatchObject({ type: 'display', refresh: { text: '4h', minutes: 240 }, state: null, stage: null, next: null, due: null });
    expect(effectivePageType(r)).toBe('display');
    expect(pageTypeOf(DISPLAY_MD)).toBe('display');
  });
});

describe('事项的字段', () => {
  it('state 必填，写错是错误', () => {
    const missing = parseBriefing(md(['title: t', 'summary: s', 'type: item']));
    expect(missing.errors).toEqual([expect.objectContaining({ code: 'missing_field', field: 'state', line: 1 })]);
    const wrong = parseBriefing(md(['title: t', 'summary: s', 'type: item', 'state: blocked']));
    expect(wrong.errors).toEqual([expect.objectContaining({ code: 'invalid_front_matter', field: 'state', line: 5 })]);
    for (const state of ['needs_you', 'working', 'waiting', 'on_hold', 'done']) {
      const r = parseBriefing(md(['title: t', 'summary: s', 'type: item', `state: ${state}`]));
      expect(r.errors, state).toEqual([]);
      expect(r.frontMatter?.state).toBe(state);
    }
  });

  it('next 最多 120 字；due 要是真实的日期；refresh 是 1 分钟到 30 天', () => {
    const base = ['title: t', 'summary: s', 'type: item', 'state: working'];
    expect(parseBriefing(md([...base, `next: ${'字'.repeat(120)}`])).errors).toEqual([]);
    expect(codes(parseBriefing(md([...base, `next: ${'字'.repeat(121)}`])).errors)).toEqual(['invalid_front_matter']);
    expect(parseBriefing(md([...base, 'due: 2026-02-28'])).frontMatter?.due).toBe('2026-02-28');
    for (const due of ['2026-02-30', '2026-2-3', 'tomorrow', '2026/02/03']) {
      expect(parseBriefing(md([...base, `due: ${due}`])).errors, due).toEqual([expect.objectContaining({ code: 'invalid_front_matter', field: 'due' })]);
    }
    expect(refreshMinutes('30m')).toBe(30);
    expect(refreshMinutes('4h')).toBe(240);
    expect(refreshMinutes('30d')).toBe(43200);
    expect(refreshMinutes('31d')).toBeNull();
    expect(refreshMinutes('0m')).toBeNull();
    expect(refreshMinutes('4 hours')).toBeNull();
    expect(codes(parseBriefing(md([...base, 'refresh: 2w'])).errors)).toEqual(['invalid_front_matter']);
  });

  it('活页不能放选择题：decision_in_live', () => {
    const body = ['## 选一个', '```decision', 'id: pick', 'question: 选哪个？', 'options: [甲, 乙]', '```'].join('\n');
    for (const type of ['item', 'display']) {
      const fm = type === 'item' ? ['title: t', 'summary: s', 'type: item', 'state: working'] : ['title: t', 'summary: s', 'type: display'];
      const r = parseBriefing(md(fm, body));
      expect(r.errors, type).toEqual([expect.objectContaining({ code: 'decision_in_live', field: 'type' })]);
      expect(r.errors[0]!.line).toBe(r.decisions[0]!.line);
    }
  });

  it('活页不报章节警告，正文可以为空', () => {
    const r = parseBriefing(md(['title: t', 'summary: s', 'type: item', 'state: working']));
    expect(r.warnings).toEqual([]);
    expect(r.blocks).toEqual([]);
    // 方案照旧报（反证：同样的内容不写 type）
    expect(codes(parseBriefing(md(['title: t', 'summary: s'])).warnings)).toEqual(['empty_body']);
  });

  it('活页不报篇幅提醒（long_page、no_visual 等）：同样很长、没有图的正文，方案、汇报会报', () => {
    const body = Array.from({ length: 12 }, (_, i) => `## 第 ${i + 1} 节\n\n${'这一段写得很长，用来把正文撑到几千字。'.repeat(25)}`).join('\n\n');
    const WRITING = ['long_page', 'long_lead', 'many_decisions', 'long_decision', 'no_visual'];
    for (const fm of [['type: item', 'state: working'], ['type: display']]) {
      const r = parseBriefing(md(['title: t', 'summary: s', ...fm], body));
      expect(r.warnings.filter((w) => WRITING.includes(w.code)), fm[0]).toEqual([]);
    }
    for (const fm of [[], ['type: report']]) {
      const codes = parseBriefing(md(['title: t', 'summary: s', ...fm], body)).warnings.map((w) => w.code);
      expect(codes, fm[0] ?? 'plan').toEqual(expect.arrayContaining(['long_page', 'no_visual']));
    }
  });

  it('活页里写 recommendation、outcome、replies、item：警告 ignored_field，忽略', () => {
    const r = parseBriefing(
      md(['title: t', 'summary: s', 'type: item', 'state: working', 'recommendation: 选甲', 'outcome: done', 'replies:', '  - { annotation: an_1, reply: 好 }', 'item: other']),
    );
    expect(r.errors).toEqual([]);
    expect(r.warnings.map((w) => [w.code, w.field])).toEqual([
      ['ignored_field', 'recommendation'],
      ['ignored_field', 'outcome'],
      ['ignored_field', 'replies'],
      ['ignored_field', 'item'],
    ]);
    expect(r.frontMatter).toMatchObject({ recommendation: null, outcome: null, replies: [], commentReplies: [], item: null });
  });

  it('展示页里写 state、next、due、stage：警告 ignored_field；links、changes 两种活页都能用', () => {
    const r = parseBriefing(
      md(['title: t', 'summary: s', 'type: display', 'state: working', 'next: 做', 'due: 2026-12-20', 'stage: { steps: [a, b] }', 'links:', '  - https://example.com/a', 'changes: 改了']),
    );
    expect(r.errors).toEqual([]);
    expect(r.warnings.map((w) => w.field)).toEqual(['state', 'next', 'due', 'stage']);
    expect(r.frontMatter).toMatchObject({ state: null, next: null, due: null, stage: null, changes: '改了' });
    expect(r.frontMatter?.links.map((l) => l.url)).toEqual(['https://example.com/a']);
  });
});

describe('方案、汇报', () => {
  it('item 挂到事项上：合法的 slug；写错是错误', () => {
    expect(parseBriefing(md(['title: t', 'summary: s', 'item: db-backup'], '## 背景\n正文')).frontMatter?.item).toBe('db-backup');
    expect(parseBriefing(md(['title: t', 'summary: s', 'type: report', 'item: db-backup'])).frontMatter?.item).toBe('db-backup');
    expect(parseBriefing(md(['title: t', 'summary: s', 'item: Db Backup'])).errors).toEqual([
      expect.objectContaining({ code: 'invalid_front_matter', field: 'item' }),
    ]);
  });

  it('方案、汇报里写 state、next、due、refresh：警告 ignored_field（以前是不认识的字段）', () => {
    const r = parseBriefing(md(['title: t', 'summary: s', 'state: working', 'next: 做', 'due: 2026-12-20', 'refresh: 4h']));
    expect(r.warnings.filter((w) => w.code === 'ignored_field').map((w) => w.field)).toEqual(['state', 'next', 'due', 'refresh']);
    expect(r.frontMatter).toMatchObject({ state: null, next: null, due: null, refresh: null });
  });

  it('带选择题的版本一律按方案（type 写了 item 也一样，只有上线前旧程序存下的数据会这样）', () => {
    const body = ['```decision', 'id: pick', 'question: 选哪个？', 'options: [甲, 乙]', '```'].join('\n');
    const r = parseBriefing(md(['title: t', 'summary: s', 'type: item', 'state: working'], body));
    expect(effectivePageType(r)).toBe('plan');
  });
});

describe('只读 front matter', () => {
  it('frontMatterOf 不解析正文；frontMatterInHead 判断开头一段里 front matter 全不全', () => {
    expect(frontMatterOf(ITEM_MD)?.state).toBe('needs_you');
    expect(frontMatterOf('# 没有 front matter')).toBeNull();
    const head = ITEM_MD.slice(0, 40);
    expect(frontMatterInHead(head, false)).toBe(false);
    expect(frontMatterInHead(ITEM_MD, false)).toBe(true);
    expect(frontMatterInHead('正文开头', false)).toBe(true);
  });
});
