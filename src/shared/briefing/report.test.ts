import { describe, expect, it } from 'vitest';
import { parseBriefing } from './parse';
import { pageTypeOf, pageTypeOfHead } from './front-matter';

const report = (fm: string, body = '## 做了什么\n- 改了代码\n\n## 结果\n全部通过。\n\n## 下一步\n没有。\n') => `---\n${fm}\n---\n\n${body}`;

describe('汇报的 front matter', () => {
  it('type: report，带 outcome 和 links', () => {
    const r = parseBriefing(
      report(
        [
          'title: 汇报页面上线',
          'summary: 给站点加了汇报类页面。',
          'type: report',
          'outcome: done',
          'links:',
          '  - { label: "PR #13", url: https://github.com/o/r/pull/13 }',
          '  - https://example.com/docs',
        ].join('\n'),
      ),
    );
    expect(r.errors).toEqual([]);
    expect(r.warnings).toEqual([]);
    expect(r.frontMatter).toMatchObject({
      type: 'report',
      outcome: 'done',
      recommendation: null,
      links: [
        { label: 'PR #13', url: 'https://github.com/o/r/pull/13', line: 7 },
        { label: null, url: 'https://example.com/docs', line: 8 },
      ],
    });
  });

  it('不写 type 是方案；type 写了不认识的值也按方案，只给警告（以前 type 是不认识的字段，不能因此发布失败）', () => {
    expect(parseBriefing(report('title: a\nsummary: b')).frontMatter?.type).toBe('plan');
    const r = parseBriefing(report('title: a\nsummary: b\ntype: summary'));
    expect(r.errors).toEqual([]);
    expect(r.frontMatter?.type).toBe('plan');
    expect(r.warnings.filter((w) => w.field === 'type')).toMatchObject([{ code: 'ignored_field', field: 'type', line: 4 }]);
  });

  it('outcome 不认识、links 写错时报错', () => {
    const r = parseBriefing(
      report('title: a\nsummary: b\ntype: report\noutcome: ok\nlinks:\n  - javascript:alert(1)\n  - { label: x }\n  - https://u:p@example.com/'),
    );
    expect(r.errors.map((e) => [e.field, e.line])).toEqual([
      ['outcome', 5],
      ['links[0]', 7],
      ['links[1]', 8],
      ['links[2]', 9],
    ]);
  });

  it('汇报里写 recommendation、方案里写 outcome / links 只给警告', () => {
    const a = parseBriefing(report('title: a\nsummary: b\ntype: report\nrecommendation: 建议'));
    expect(a.errors).toEqual([]);
    expect(a.warnings).toMatchObject([{ code: 'ignored_field', field: 'recommendation' }]);
    // 值照样读出来（汇报不显示它；旧程序存下的「type: report + 选择题」按方案显示时要用）
    expect(a.frontMatter?.recommendation).toBe('建议');
    const b = parseBriefing(report('title: a\nsummary: b\noutcome: done\nlinks: [https://example.com]'));
    expect(b.errors).toEqual([]);
    expect(b.warnings.filter((w) => w.code === 'ignored_field').map((w) => w.field)).toEqual(['outcome', 'links']);
    expect(b.frontMatter).toMatchObject({ type: 'plan', outcome: null, links: [] });
  });

  it('汇报里放选择题报错，带题目所在行和改法', () => {
    const body = '## 做了什么\n完成。\n\n```decision\nid: go\nquestion: 要不要继续？\ntype: single\noptions: [要, 不要]\n```\n';
    const r = parseBriefing(report('title: a\nsummary: b\ntype: report', body));
    expect(r.ok).toBe(false);
    expect(r.errors).toMatchObject([{ code: 'decision_in_report', line: 10, field: 'type' }]);
    expect(r.errors[0]!.hint).toContain('方案');
  });

  it('汇报按汇报的推荐章节给警告', () => {
    const r = parseBriefing(report('title: a\nsummary: b\ntype: report', '## 做了什么\n完成。\n'));
    expect(r.warnings).toMatchObject([{ code: 'missing_section', message: '缺少推荐的章节：结果、下一步' }]);
  });
});

describe('pageTypeOf：只读类型，和完整解析一致', () => {
  const cases = [
    report('title: a\nsummary: b\ntype: report'),
    report('title: a\nsummary: b\ntype:   report   '),
    report('title: a\nsummary: b\ntype: "report"'),
    report('title: a\nsummary: b\ntype: plan'),
    report('title: a\nsummary: b'),
    report('title: a\nsummary: b\nreplies:\n  - { annotation: an_1, reply: "type: report" }'),
    '---\r\ntitle: a\r\nsummary: b\r\ntype: report\r\n---\r\n\r\n## 做了什么\r\n',
    'no front matter\ntype: report\n',
  ];
  it.each(cases.map((c, i) => [i, c]))('第 %i 个', (_, source) => {
    expect(pageTypeOf(source)).toBe(parseBriefing(source).frontMatter?.type ?? 'plan');
  });
});

describe('pageTypeOfHead：只看开头一段', () => {
  const full = '---\ntitle: a\nsummary: b\ntype: report\n---\n\n## 做了什么\n';
  it('整份原文：直接算', () => expect(pageTypeOfHead(full, true)).toBe('report'));
  it('开头一段里有完整的 front matter：能下结论', () => expect(pageTypeOfHead(full.slice(0, 42), false)).toBe('report'));
  it('结束的 --- 不在这一段里、或正好截在结束行上：返回 null，要读整份', () => {
    expect(pageTypeOfHead(full.slice(0, 20), false)).toBeNull();
    expect(pageTypeOfHead(full.slice(0, full.indexOf('\n---\n') + 4), false)).toBeNull();
  });
  it('开头不是 ---：没有 front matter，按方案', () => expect(pageTypeOfHead('# 标题\ntype: report\n', false)).toBe('plan'));
});

describe('pageTypeOfHead：第一行很长', () => {
  it('开头的 --- 后面跟着很多空白、这一段里还没换行：返回 null（要读整份），不当成没有 front matter', () => {
    const source = `---${' '.repeat(5000)}\ntitle: a\nsummary: b\ntype: report\n---\n`;
    expect(pageTypeOf(source)).toBe('report');
    expect(pageTypeOfHead(source.slice(0, 4097), false)).toBeNull();
  });
});
