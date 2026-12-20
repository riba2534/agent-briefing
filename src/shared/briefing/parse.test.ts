import { readFileSync } from 'node:fs';
import type { Nodes } from 'mdast';
import { toString } from 'mdast-util-to-string';
import { describe, expect, it } from 'vitest';
import { parseBriefing, utf8ByteLength } from './parse';
import { MAX_SOURCE_BYTES, type BriefingIssue, type ParsedBriefing } from './types';

const DOCS = 'https://briefing.example.com/agent-guide.md';
const exampleSource = readFileSync(new URL('./fixtures/example.md', import.meta.url), 'utf8');
const exampleLines = exampleSource.split('\n');

/** 分了几节的短正文（方案已经不按章节提醒，这里只是一段普通正文）。 */
const FULL_BODY = ['## 背景', '正文', '## 做了什么', '## 方案', '## 需要你决定', '## 风险', '## 下一步', ''].join('\n');
const FM = '---\ntitle: 标题\nsummary: 摘要\n---\n';

function parse(source: string): ParsedBriefing {
  return parseBriefing(source, { docsUrl: DOCS });
}

function find(issues: BriefingIssue[], code: string, field?: string): BriefingIssue | undefined {
  return issues.find((i) => i.code === code && (field === undefined || i.field === field));
}

/** 一行一个元素拼文档，返回源文件和某个标记所在的行号。 */
function lineOf(source: string, needle: string): number {
  const idx = source.split('\n').findIndex((l) => l.includes(needle));
  if (idx < 0) throw new Error(`找不到 ${needle}`);
  return idx + 1;
}

function walk(node: Nodes, visit: (n: Nodes) => void): void {
  visit(node);
  if ('children' in node) for (const c of node.children) walk(c, visit);
}

describe('fixtures/example.md', () => {
  const r = parse(exampleSource);

  it('解析成功，没有错误和警告', () => {
    expect(r.ok).toBe(true);
    expect(r.errors).toEqual([]);
    expect(r.warnings).toEqual([]);
  });

  it('front matter', () => {
    expect(r.frontMatter).toEqual({
      title: '数据库每日备份方案',
      summary: '给博客和记账两个服务的 SQLite 数据库加每日自动备份。方案已经试跑，需要你定存储位置和保留时长，确认后开始实施。',
      stage: { steps: ['调研', '出方案', '实施', '验收'], current: '出方案' },
      recommendation: '每天 03:00 用 VACUUM INTO 生成快照，加密后传到对象存储，保留 30 天。',
      path: '/基础设施/备份',
      slug: 'db-daily-backup',
      replies: [],
      commentReplies: [],
      type: 'plan',
      outcome: null,
      links: [],
      changes: null,
      state: null,
      next: null,
      due: null,
      refresh: null,
      item: null,
      project: null,
      approval: null,
    });
  });

  it('4 道选择题，按文档顺序', () => {
    expect(r.decisions.map((d) => d.id)).toEqual(['storage', 'retention', 'notify', 'extra']);
    const [storage, retention, notify, extra] = r.decisions;

    expect(storage).toMatchObject({
      question: '备份存到哪里？',
      type: 'single',
      recommended: ['s3'],
      reason: '成本低，而且和服务器分开放，整机故障也能恢复。',
      allowOther: true,
      required: true,
      min: null,
      max: null,
      line: 29,
    });
    expect(storage!.options.map((o) => o.id)).toEqual(['s3', 'nas', 'disk']);
    expect(storage!.options[0]).toEqual({ id: 's3', label: '对象存储（S3 兼容）', detail: '每月约 5 元；和服务器不在同一机房' });

    expect(retention!.options).toEqual([
      { id: 'o1', label: '7 天', detail: null },
      { id: 'o2', label: '30 天', detail: null },
      { id: 'o3', label: '90 天', detail: null },
    ]);
    expect(retention!.recommended).toEqual(['o2']);
    expect(retention!.allowOther).toBe(false);
    expect(retention!.required).toBe(true);

    expect(notify).toMatchObject({ type: 'multi', recommended: ['o1'], required: false, reason: null });
    expect(notify!.options.map((o) => o.label)).toEqual(['发邮件', '在这个空间建一个待批阅页面', '不用通知，我每周自己看日志']);

    expect(extra).toMatchObject({
      type: 'text',
      options: [],
      recommended: [],
      required: false,
      placeholder: '例如 Caddy 的配置目录；没有就留空',
    });
  });

  it('选择题和所在块互相对应', () => {
    for (const d of r.decisions) {
      const block = r.blocks.find((b) => b.id === d.blockId)!;
      expect(block.decisionId).toBe(d.id);
      expect(block.node.type).toBe('code');
      expect(block.line).toBe(d.line);
      expect(exampleLines[d.line - 1]).toBe('```decision');
    }
    expect(r.blocks.filter((b) => b.decisionId).length).toBe(4);
  });

  it('toc 是全部二级标题', () => {
    expect(r.toc.map((t) => t.text)).toEqual(['背景', '做了什么', '方案', '需要你决定', '风险', '下一步']);
    for (const t of r.toc) {
      const block = r.blocks.find((b) => b.id === t.blockId)!;
      expect(exampleLines[block.line - 1]).toBe(`## ${t.text}`);
    }
  });

  it('块按顺序连续编号，行号与源文件一致', () => {
    expect(r.blocks.map((b) => b.id)).toEqual(r.blocks.map((_, i) => `b${i + 1}`));
    expect(r.blocks.length).toBe(16);
    const byLine = (line: number) => r.blocks.find((b) => b.line === line)!;
    expect(byLine(10)).toMatchObject({ id: 'b1', section: '背景' });
    expect(byLine(10).node.type).toBe('heading');
    expect(byLine(11).node.type).toBe('paragraph');
    expect(byLine(14)).toMatchObject({ section: '做了什么' });
    expect(byLine(14).node.type).toBe('list');
    expect(byLine(19).node.type).toBe('table');
    expect(exampleLines[18]).toMatch(/^\| 步骤/);
    expect(byLine(69).node.type).toBe('list');
    expect(byLine(72)).toMatchObject({ id: 'b16', section: '下一步' });
    expect(exampleLines[71]).toMatch(/^你确认后/);
    for (const b of r.blocks) expect(b.node.position!.start.line).toBe(b.line);
  });

  it('WARNING 提示框', () => {
    const alerts = r.blocks.filter((b) => b.alert);
    expect(alerts.length).toBe(1);
    const block = alerts[0]!;
    expect(block).toMatchObject({ alert: 'warning', line: 25, section: '方案' });
    expect(exampleLines[24]).toBe('> [!WARNING]');
    expect(block.node.type).toBe('blockquote');
    const text = toString(block.node);
    expect(text).not.toContain('[!WARNING]');
    expect(text.startsWith('恢复流程还没演练过')).toBe(true);
  });
});

describe('front matter 错误', () => {
  it('缺 summary：missing_field，行号指向 front matter 开头，带 docs', () => {
    const r = parse(`---\ntitle: 标题\n---\n${FULL_BODY}`);
    expect(r.ok).toBe(false);
    expect(r.errors).toEqual([
      {
        code: 'missing_field',
        message: 'front matter 缺少 summary',
        line: 1,
        field: 'summary',
        hint: expect.stringContaining('summary:'),
        docs: `${DOCS}#format`,
      },
    ]);
    expect(r.frontMatter?.title).toBe('标题');
  });

  it('没有 front matter：title、summary 各一条，hint 给完整写法', () => {
    const r = parse(FULL_BODY);
    expect(r.frontMatter).toBeNull();
    expect(r.errors.map((e) => [e.code, e.field, e.line])).toEqual([
      ['missing_field', 'title', 1],
      ['missing_field', 'summary', 1],
    ]);
    expect(r.errors[0]!.hint).toContain('---\ntitle:');
    expect(r.errors[0]!.hint).toContain('summary:');
  });

  it('YAML 语法错误：invalid_front_matter，行号是整份文件的行号', () => {
    const src = `---\ntitle: 标题\nsummary: 方案: 先做 A\n---\n${FULL_BODY}`;
    const r = parse(src);
    expect(r.frontMatter).toBeNull();
    expect(r.errors.length).toBe(1);
    expect(r.errors[0]).toMatchObject({ code: 'invalid_front_matter', line: 3, docs: `${DOCS}#format` });
  });

  it('slug 不合法、以 pg_ 开头', () => {
    for (const slug of ['Bad_Slug', '-abc', 'pg_abc', 'a'.repeat(81)]) {
      const r = parse(`---\ntitle: 标题\nsummary: 摘要\nslug: ${slug}\n---\n${FULL_BODY}`);
      expect(r.errors).toEqual([expect.objectContaining({ code: 'invalid_front_matter', field: 'slug', line: 4 })]);
      expect(r.frontMatter?.slug).toBeNull();
    }
    expect(parse(`---\ntitle: 标题\nsummary: 摘要\nslug: a-1\n---\n${FULL_BODY}`).frontMatter?.slug).toBe('a-1');
  });

  it('stage.current 不在 steps 里', () => {
    const src = `---\ntitle: 标题\nsummary: 摘要\nstage:\n  steps: [调研, 实施]\n  current: 验收\n---\n${FULL_BODY}`;
    const r = parse(src);
    expect(r.errors).toEqual([expect.objectContaining({ code: 'invalid_front_matter', field: 'stage.current', line: 6 })]);
    expect(r.errors[0]!.hint).toContain('调研、实施');
  });

  it('字段类型不对：field 写字段名', () => {
    const r = parse(`---\ntitle: [a, b]\nsummary: 摘要\nstage: 调研\nreplies: 好的\n---\n${FULL_BODY}`);
    expect(r.errors.map((e) => [e.code, e.field, e.line])).toEqual([
      ['invalid_front_matter', 'title', 2],
      ['invalid_front_matter', 'stage', 4],
      ['invalid_front_matter', 'replies', 5],
    ]);
  });

  it('title、summary 超长', () => {
    const r = parse(`---\ntitle: ${'长'.repeat(121)}\nsummary: ${'长'.repeat(201)}\n---\n${FULL_BODY}`);
    expect(r.errors.map((e) => [e.code, e.field])).toEqual([
      ['invalid_front_matter', 'title'],
      ['invalid_front_matter', 'summary'],
    ]);
    expect(parse(`---\ntitle: ${'长'.repeat(120)}\nsummary: ${'长'.repeat(200)}\n---\n${FULL_BODY}`).ok).toBe(true);
  });

  it('未知字段只警告；replies、数字写法的标量按原文转成字符串', () => {
    const src = [
      '---',
      'title: 2026',
      'summary: 摘要',
      'owner: me',
      'replies:',
      '  - { annotation: an_3, reply: "已改为 03:00" }',
      '---',
      FULL_BODY,
    ].join('\n');
    const r = parse(src);
    expect(r.ok).toBe(true);
    expect(r.warnings).toEqual([expect.objectContaining({ code: 'unknown_field', field: 'owner', line: 4 })]);
    expect(r.frontMatter).toMatchObject({ title: '2026', replies: [{ annotation: 'an_3', reply: '已改为 03:00', index: 0 }] });
  });

  it('replies 里回复总评：{ comment: 版本号, reply } 单独放进 commentReplies，记下在列表里的位置', () => {
    const src = [
      '---',
      'title: t',
      'summary: s',
      'replies:',
      '  - { comment: 2, reply: "  按你的总评改了\\n理由见正文  " }',
      '  - { annotation: an_3, reply: 好 }',
      '  - comment: 1',
      '    reply: 第 1 版的也回一下',
      '    extra: x',
      '---',
      FULL_BODY,
    ].join('\n');
    const r = parse(src);
    expect(r.errors).toEqual([]);
    expect(r.warnings).toEqual([expect.objectContaining({ code: 'unknown_field', field: 'replies[2].extra', line: 9 })]);
    expect(r.frontMatter!.replies).toEqual([{ annotation: 'an_3', reply: '好', index: 1 }]);
    expect(r.frontMatter!.commentReplies).toEqual([
      { version: 2, reply: '按你的总评改了\n理由见正文', index: 0 },
      { version: 1, reply: '第 1 版的也回一下', index: 2 },
    ]);

    const bad = parse(`---\ntitle: t\nsummary: s\nreplies:\n  - { comment: 0, reply: x }\n  - { comment: 1, reply: "a\\u0007b" }\n---\n${FULL_BODY}`);
    expect(bad.errors.map((e) => [e.field, e.line, e.docs])).toEqual([
      ['replies[0].comment', 5, 'https://briefing.example.com/agent-guide.md#replies'],
      ['replies[1].reply', 6, 'https://briefing.example.com/agent-guide.md#replies'],
    ]);
  });

  it('不传 docsUrl 时不带 docs', () => {
    const r = parseBriefing(FULL_BODY);
    expect(r.errors[0]!.docs).toBeUndefined();
  });

  it('CRLF 换行的行号也正确', () => {
    const src = `---\r\ntitle: 标题\r\nsummary: 摘要\r\nslug: BAD\r\n---\r\n${FULL_BODY.replaceAll('\n', '\r\n')}`;
    const r = parse(src);
    expect(r.errors).toEqual([expect.objectContaining({ field: 'slug', line: 4 })]);
    expect(r.blocks[0]!.line).toBe(6);
  });
});

/** 在完整正文的「需要你决定」后面插入选择题。 */
function withDecisions(...yamlBlocks: string[]): string {
  const decisions = yamlBlocks.map((y) => '```decision\n' + y + '\n```\n').join('\n');
  return `${FM}## 背景\n正文\n## 做了什么\n## 方案\n## 需要你决定\n${decisions}\n## 风险\n## 下一步\n`;
}

describe('选择题', () => {
  it('缺 id：行号指向围栏', () => {
    const src = withDecisions('question: 问题？\ntype: single\noptions: [A, B]');
    const r = parse(src);
    expect(r.errors).toEqual([
      expect.objectContaining({ code: 'invalid_decision', field: 'id', line: lineOf(src, '```decision'), docs: `${DOCS}#decision` }),
    ]);
    expect(r.decisions).toEqual([]);
    expect(r.blocks.some((b) => b.decisionId)).toBe(false);
  });

  it('id 重复：指向第二道题的 id 行；第一道仍然有效', () => {
    const src = withDecisions('id: dup\nquestion: 一？\noptions: [A, B]\ntype: single', 'id: dup  # second\nquestion: 二？\ntype: text');
    const r = parse(src);
    expect(r.errors).toEqual([expect.objectContaining({ code: 'invalid_decision', field: 'id', line: lineOf(src, '# second') })]);
    expect(r.decisions.map((d) => d.question)).toEqual(['一？']);
  });

  it('id 不合法或用了保留字', () => {
    for (const id of ['_other', 'a b', 'x'.repeat(65), '__proto__']) {
      const r = parse(withDecisions(`id: "${id}"\nquestion: 问？\ntype: text`));
      expect(r.errors).toEqual([expect.objectContaining({ code: 'invalid_decision', field: 'id' })]);
    }
  });

  it('recommended 找不到：field=recommended，hint 给正确写法', () => {
    const src = withDecisions('id: retention\nquestion: 保留多久？\ntype: single\noptions: [7 天, 30 天, 90 天]\nrecommended: 60 天');
    const r = parse(src);
    expect(r.errors).toEqual([
      expect.objectContaining({
        code: 'invalid_decision',
        field: 'recommended',
        line: lineOf(src, 'recommended:'),
        message: '选择题 retention 的 recommended「60 天」不是它的选项',
        hint: expect.stringContaining('recommended 写选项的 id 或 label，例如：recommended: 7 天'),
      }),
    ]);
  });

  it('recommended 用 id 或 label；多选可以写列表', () => {
    const r = parse(
      withDecisions(
        'id: a\nquestion: 一？\ntype: single\noptions: [甲, 乙]\nrecommended: o2',
        'id: b\nquestion: 二？\ntype: multi\noptions:\n  - { id: x, label: 甲 }\n  - 乙\n  - { label: 丙 }\nrecommended: [甲, o2, 丙, x]',
      ),
    );
    expect(r.errors).toEqual([]);
    expect(r.decisions[0]!.recommended).toEqual(['o2']);
    // 混用时字符串项和没写 id 的项按位置编号
    expect(r.decisions[1]!.options.map((o) => o.id)).toEqual(['x', 'o2', 'o3']);
    expect(r.decisions[1]!.recommended).toEqual(['x', 'o2', 'o3']);
  });

  it('单选题推荐了多个选项', () => {
    const r = parse(withDecisions('id: a\nquestion: 一？\ntype: single\noptions: [甲, 乙]\nrecommended: [甲, 乙]'));
    expect(r.errors).toEqual([expect.objectContaining({ code: 'invalid_decision', field: 'recommended' })]);
  });

  it('单选只有一个选项', () => {
    const src = withDecisions('id: a\nquestion: 一？\ntype: single\noptions: [只有一个]');
    const r = parse(src);
    expect(r.errors).toEqual([expect.objectContaining({ code: 'invalid_decision', field: 'options', line: lineOf(src, 'options:') })]);
  });

  it('选项 id 重复、用了 _other、缺 label', () => {
    const src = withDecisions(
      'id: a\nquestion: 一？\ntype: single\noptions:\n  - { id: x, label: 甲 }\n  - { id: x, label: 乙 }  # dup\n  - { id: _other, label: 丙 }  # reserved\n  - { id: y }  # nolabel',
    );
    const r = parse(src);
    expect(r.errors.map((e) => [e.field, e.line])).toEqual([
      ['options', lineOf(src, '# dup')],
      ['options', lineOf(src, '# reserved')],
      ['options', lineOf(src, '# nolabel')],
    ]);
  });

  it('min > max', () => {
    const src = withDecisions('id: a\nquestion: 一？\ntype: multi\noptions: [甲, 乙, 丙]\nmin: 3\nmax: 2');
    const r = parse(src);
    expect(r.errors).toEqual([expect.objectContaining({ code: 'invalid_decision', field: 'min', line: lineOf(src, 'min:') })]);
  });

  it('min/max 必须是非负整数；多选题有效，其他题型忽略并警告', () => {
    expect(parse(withDecisions('id: a\nquestion: 一？\ntype: multi\noptions: [甲, 乙]\nmax: -1')).errors).toEqual([
      expect.objectContaining({ field: 'max' }),
    ]);
    const ok = parse(withDecisions('id: a\nquestion: 一？\ntype: multi\noptions: [甲, 乙, 丙]\nmin: 1\nmax: 2'));
    expect(ok.decisions[0]).toMatchObject({ min: 1, max: 2 });
    const single = parse(withDecisions('id: a\nquestion: 一？\ntype: single\noptions: [甲, 乙]\nmax: 2'));
    expect(single.ok).toBe(true);
    expect(single.decisions[0]!.max).toBeNull();
    expect(find(single.warnings, 'ignored_field', 'max')).toBeDefined();
  });

  it('没写 type：有 options 按 single，没有按 text，并警告', () => {
    const r = parse(withDecisions('id: a\nquestion: 一？\noptions: [甲, 乙]', 'id: b\nquestion: 二？'));
    expect(r.ok).toBe(true);
    expect(r.decisions.map((d) => d.type)).toEqual(['single', 'text']);
    expect(r.warnings.filter((w) => w.code === 'missing_field' && w.field === 'type').length).toBe(2);
  });

  it('text 题写了 recommended：警告并忽略', () => {
    const r = parse(withDecisions('id: a\nquestion: 一？\ntype: text\nrecommended: 随便'));
    expect(r.ok).toBe(true);
    expect(r.decisions[0]!.recommended).toEqual([]);
    expect(find(r.warnings, 'ignored_field', 'recommended')).toBeDefined();
  });

  it('allow_other、required 要写布尔值；默认 false / true', () => {
    const r = parse(withDecisions('id: a\nquestion: 一？\ntype: single\noptions: [甲, 乙]'));
    expect(r.decisions[0]).toMatchObject({ allowOther: false, required: true });
    const bad = parse(withDecisions('id: a\nquestion: 一？\ntype: single\noptions: [甲, 乙]\nrequired: 是'));
    expect(bad.errors).toEqual([expect.objectContaining({ code: 'invalid_decision', field: 'required' })]);
  });

  it('缺 question、type 不支持、YAML 写错、未知字段', () => {
    const src = withDecisions(
      'id: a\ntype: single\noptions: [甲, 乙]',
      'id: b\nquestion: 二？\ntype: rating  # badtype',
      'id: c\nquestion: 三: 四',
      'id: d\nquestion: 五？\ntype: text\ncolor: red  # unknown',
    );
    const r = parse(src);
    expect(r.errors.map((e) => e.field ?? null)).toEqual(['question', 'type', null]);
    expect(r.errors[1]!.line).toBe(lineOf(src, '# badtype'));
    expect(r.errors[2]!.line).toBe(lineOf(src, 'question: 三'));
    expect(r.warnings).toEqual([expect.objectContaining({ code: 'unknown_field', field: 'color', line: lineOf(src, '# unknown') })]);
    expect(r.decisions.map((d) => d.id)).toEqual(['d']);
  });

  it('不在顶层的 decision 代码块报错', () => {
    const src = `${FULL_BODY}\n- 列表项\n\n  \`\`\`decision\n  id: a\n  question: 一？\n  \`\`\`\n`;
    const r = parse(`${FM}${src}`);
    expect(r.errors).toEqual([expect.objectContaining({ code: 'invalid_decision', line: lineOf(`${FM}${src}`, '```decision') })]);
  });
});

describe('一次列出全部错误', () => {
  it('front matter 和选择题的错误全部按行号排序列出', () => {
    const src = [
      '---',
      'title: 标题',
      'slug: Bad',
      'stage: { steps: [a, b], current: c }',
      '---',
      '## 需要你决定',
      '```decision',
      'question: 没有 id？',
      'type: text',
      '```',
      '',
      '```decision',
      'id: r',
      'question: 推荐写错？',
      'options: [甲, 乙]',
      'type: single',
      'recommended: 丙',
      '```',
    ].join('\n');
    const r = parse(src);
    expect(r.errors.map((e) => [e.code, e.field, e.line])).toEqual([
      ['missing_field', 'summary', 1],
      ['invalid_front_matter', 'slug', 3],
      ['invalid_front_matter', 'stage.current', 4],
      ['invalid_decision', 'id', 7],
      ['invalid_decision', 'recommended', 17],
    ]);
    expect(r.decisions).toEqual([]);
  });
});

describe('大小上限', () => {
  it('超过 1 MiB 只返回一条 too_large', () => {
    const r = parse(`${FM}${'a'.repeat(MAX_SOURCE_BYTES)}`);
    expect(r).toEqual({
      ok: false,
      frontMatter: null,
      blocks: [],
      decisions: [],
      toc: [],
      errors: [expect.objectContaining({ code: 'too_large', docs: `${DOCS}#format` })],
      warnings: [],
    });
  });

  it('按 UTF-8 字节数计算', () => {
    const body = '中'.repeat(Math.floor(MAX_SOURCE_BYTES / 3) + 1);
    expect(body.length).toBeLessThan(MAX_SOURCE_BYTES);
    expect(utf8ByteLength(body)).toBeGreaterThan(MAX_SOURCE_BYTES);
    expect(parse(body).errors.map((e) => e.code)).toEqual(['too_large']);
    const exact = 'a'.repeat(MAX_SOURCE_BYTES - utf8ByteLength(FM));
    expect(parse(`${FM}${exact}`).errors.map((e) => e.code)).not.toContain('too_large');
  });
});

describe('原始 HTML', () => {
  const src = [
    FM.trimEnd(), // 第 1–4 行
    '## 背景', // 5
    '<script>alert(1)</script>', // 6
    '', // 7
    '<div>', // 8
    'hi', // 9
    '</div>', // 10
    '', // 11
    '段落里有 <b>加粗</b> 和 <img src=x onerror=alert(1)> 结尾', // 12
    '', // 13
    '<span><i>', // 14：只有 html 的段落
    '', // 15
    '> 引用 <u>下划线</u>', // 16
    '', // 17
    '| 列 |', // 18
    '|---|', // 19
    '| <b>单元格</b> |', // 20
    '', // 21
    '## 方案', // 22
    '<!-- 注释 -->', // 23
    '结尾段落', // 24
  ].join('\n');
  const r = parse(src);

  it('全部删除，不在任何块里出现', () => {
    for (const b of r.blocks) {
      walk(b.node, (n) => expect(n.type).not.toBe('html'));
    }
    const json = JSON.stringify(r.blocks);
    for (const s of ['<script', 'alert(1)', '<div', '<b>', '</b>', 'onerror', '<img', '<span', '<u>', '<!--']) {
      expect(json).not.toContain(s);
    }
    expect(toString(r.blocks.find((b) => b.line === 12)!.node)).toBe('段落里有 加粗 和  结尾');
  });

  it('块编号连续，没有空洞', () => {
    expect(r.blocks.map((b) => [b.id, b.line, b.node.type])).toEqual([
      ['b1', 5, 'heading'],
      ['b2', 12, 'paragraph'],
      ['b3', 16, 'blockquote'],
      ['b4', 18, 'table'],
      ['b5', 22, 'heading'],
      ['b6', 24, 'paragraph'],
    ]);
  });

  it('每行一条 raw_html_dropped 警告', () => {
    const lines = r.warnings.filter((w) => w.code === 'raw_html_dropped').map((w) => w.line);
    expect(lines).toEqual([6, 8, 12, 14, 16, 20, 23]);
    expect(r.ok).toBe(true);
  });

  it('超过 20 行时合并成一条', () => {
    const many = Array.from({ length: 25 }, (_, i) => `<p>${i}</p>`).join('\n\n');
    const w = parse(`${FM}${FULL_BODY}\n${many}\n`).warnings.filter((x) => x.code === 'raw_html_dropped');
    expect(w.length).toBe(21);
    expect(w[20]!.message).toContain('另有 5 行');
  });
});

describe('GFM 提示框', () => {
  const kinds = ['NOTE', 'tip', 'Important', 'WARNING', 'caution'];
  it.each(kinds)('识别 [!%s]（不区分大小写）并删掉标记和换行', (kind) => {
    const r = parse(`${FM}${FULL_BODY}\n> [!${kind}]\n> 内容\n`);
    const block = r.blocks.at(-1)!;
    expect(block.alert).toBe(kind.toLowerCase());
    expect(toString(block.node)).toBe('内容');
  });

  it('标记和正文写在同一行、标记单独一段', () => {
    const sameLine = parse(`${FM}> [!TIP] 写在同一行\n`).blocks[0]!;
    expect(sameLine.alert).toBe('tip');
    expect(toString(sameLine.node)).toBe('写在同一行');

    const ownParagraph = parse(`${FM}> [!NOTE]\n>\n> 第二段\n`).blocks[0]!;
    expect(ownParagraph.alert).toBe('note');
    if (ownParagraph.node.type !== 'blockquote') throw new Error('应为 blockquote');
    expect(ownParagraph.node.children.length).toBe(1);
    expect(toString(ownParagraph.node)).toBe('第二段');
  });

  it('不认识的标记、普通引用不算提示框，内容不变', () => {
    for (const text of ['> [!FOO]\n> 内容', '> 普通引用', '> 文字 [!NOTE]', '> [!NOTE]紧跟文字']) {
      const block = parse(`${FM}${text}\n`).blocks[0]!;
      expect(block.alert).toBeUndefined();
      expect(toString(block.node)).toBe(text.replaceAll('> ', ''));
    }
  });
});

describe('正文结构', () => {
  it('section：第一个二级标题之前为 null，三级标题不改变章节', () => {
    const r = parse(`${FM}前言\n\n## 背景\n### 细节\n内容\n## 方案\n`);
    expect(r.blocks.map((b) => [b.id, b.section])).toEqual([
      ['b1', null],
      ['b2', '背景'],
      ['b3', '背景'],
      ['b4', '背景'],
      ['b5', '方案'],
    ]);
    expect(r.toc).toEqual([
      { blockId: 'b2', text: '背景' },
      { blockId: 'b5', text: '方案' },
    ]);
  });

  it('toc 取纯文本', () => {
    const r = parse(`${FM}## 背景 **重点** \`code\` [链接](https://example.com)\n`);
    expect(r.toc[0]!.text).toBe('背景 重点 code 链接');
  });

  it('链接引用定义不占块编号，引用换成普通链接和图片', () => {
    const r = parse(`${FM}见 [文档][ref] 和 ![图][img]\n\n[ref]: https://example.com/doc "标题"\n[img]: https://example.com/a.png\n\n结尾\n`);
    expect(r.blocks.map((b) => b.node.type)).toEqual(['paragraph', 'paragraph']);
    const types: string[] = [];
    walk(r.blocks[0]!.node, (n) => {
      types.push(n.type);
      if (n.type === 'link') expect(n).toMatchObject({ url: 'https://example.com/doc', title: '标题' });
      if (n.type === 'image') expect(n).toMatchObject({ url: 'https://example.com/a.png', alt: '图' });
    });
    expect(types).toContain('link');
    expect(types).toContain('image');
    expect(types).not.toContain('linkReference');
    expect(types).not.toContain('imageReference');
    expect(types).not.toContain('definition');
  });

  it('方案缺章节不再警告（篇幅提醒见 writing.test.ts）', () => {
    const r = parse(`${FM}## 背景\n内容\n## 方案说明\n`);
    expect(r.ok).toBe(true);
    expect(r.warnings).toEqual([]);
  });

  it('正文为空：警告', () => {
    const r = parse(FM);
    expect(r.ok).toBe(true);
    expect(r.blocks).toEqual([]);
    expect(r.warnings.map((w) => w.code)).toEqual(['empty_body']);
  });

  it('警告按行号排序，没有行号的排在最后', () => {
    const r = parse(`---\ntitle: 标题\nsummary: 摘要\nzzz: 1\n---\n<b>x</b>\n\n${'字'.repeat(1300)}\n`);
    expect(r.warnings.map((w) => [w.code, w.line])).toEqual([
      ['unknown_field', 4],
      ['raw_html_dropped', 6],
      ['no_visual', undefined],
    ]);
  });
});

describe('多选题的 recommended 个数要满足 min / max', () => {
  const multi = (extra: string) => withDecisions(`id: m\nquestion: 选哪些？\ntype: multi\noptions: [甲, 乙, 丙]\n${extra}`);

  it('超过 max', () => {
    const src = multi('max: 1\nrecommended: [甲, 乙]');
    const r = parse(src);
    expect(r.errors).toEqual([
      expect.objectContaining({
        code: 'invalid_decision',
        field: 'recommended',
        line: lineOf(src, 'recommended:'),
        hint: expect.stringContaining('最多 1 项'),
      }),
    ]);
    expect(r.decisions).toEqual([]);
  });

  it('少于 min', () => {
    const src = multi('min: 2\nmax: 3\nrecommended: 甲');
    const r = parse(src);
    expect(r.errors).toEqual([
      expect.objectContaining({ code: 'invalid_decision', field: 'recommended', hint: expect.stringContaining('至少 2 项、最多 3 项') }),
    ]);
  });

  it('个数在范围内、没写 recommended、min > max 时不重复报错', () => {
    expect(parse(multi('min: 1\nmax: 2\nrecommended: [甲, 乙]')).decisions[0]!.recommended).toEqual(['o1', 'o2']);
    expect(parse(multi('min: 2\nmax: 2')).ok).toBe(true);
    expect(parse(multi('min: 3\nmax: 1\nrecommended: [甲, 乙]')).errors.map((e) => e.field)).toEqual(['min']);
  });
});

describe('控制字符和双向文本控制字符', () => {
  /** YAML 双引号里的转义，测试源码里不出现真实的控制字符。 */
  const FORBIDDEN_EVERYWHERE = ['\\e', '\\0', '\\r', '\\x7F', '\\x85', '\\u202A', '\\u202E', '\\u2066', '\\u2069'];
  const fm = (lines: string) => `---\ntitle: 标题\nsummary: 摘要\n${lines}\n---\n${FULL_BODY}`;

  it.each(['\\n', '\\t', ...FORBIDDEN_EVERYWHERE])('title 拒绝 %s', (esc) => {
    const r = parse(`---\ntitle: "数据库方案${esc}结论：同意"\nsummary: 摘要\n---\n${FULL_BODY}`);
    expect(r.errors).toEqual([
      expect.objectContaining({ code: 'invalid_front_matter', field: 'title', line: 2, message: expect.stringContaining('U+') }),
    ]);
  });

  it('title 用块写法换行也拒绝', () => {
    const r = parse(`---\ntitle: |\n  数据库方案\n  结论：同意\nsummary: 摘要\n---\n${FULL_BODY}`);
    expect(r.errors).toEqual([expect.objectContaining({ field: 'title', message: expect.stringContaining('U+000A（换行）') })]);
  });

  it.each(FORBIDDEN_EVERYWHERE)('summary、recommendation 拒绝 %s', (esc) => {
    const r = parse(fm(`recommendation: "推荐${esc}结尾"`).replace('summary: 摘要', `summary: "摘要${esc}结尾"`));
    expect(r.errors.map((e) => [e.code, e.field])).toEqual([
      ['invalid_front_matter', 'summary'],
      ['invalid_front_matter', 'recommendation'],
    ]);
  });

  it('summary、recommendation 允许换行和制表符', () => {
    const r = parse(fm('recommendation: "第一步\\n第二步\\t备注"').replace('summary: 摘要', 'summary: |\n  第一行\n  第二行'));
    expect(r.ok).toBe(true);
    expect(r.frontMatter).toMatchObject({ summary: '第一行\n第二行', recommendation: '第一步\n第二步\t备注' });
  });

  it('stage 的步骤名拒绝换行和控制字符', () => {
    for (const esc of ['\\n', '\\u202E']) {
      const r = parse(fm(`stage: { steps: [调研, "实施${esc}结论"], current: 调研 }`));
      expect(r.errors).toEqual([expect.objectContaining({ code: 'invalid_front_matter', field: 'stage.steps', line: 4 })]);
    }
  });

  it('question、选项 label 拒绝换行和控制字符', () => {
    const src = withDecisions(
      'id: a\nquestion: "选哪个？\\n结论：同意"\ntype: single\noptions: [甲, 乙]',
      'id: b\nquestion: 二？\ntype: single\noptions: ["甲\\u202E", 乙]  # shorthand',
      'id: c\nquestion: 三？\ntype: single\noptions:\n  - { id: x, label: 甲 }\n  - id: y\n    label: "乙\\t丙"  # full',
    );
    const r = parse(src);
    expect(r.errors.map((e) => [e.code, e.field, e.line])).toEqual([
      ['invalid_decision', 'question', lineOf(src, 'question: "选哪个')],
      ['invalid_decision', 'options', lineOf(src, '# shorthand')],
      ['invalid_decision', 'options', lineOf(src, '# full')],
    ]);
    expect(r.decisions).toEqual([]);
  });

  it('reason、detail、placeholder 允许换行和制表符，拒绝其余控制字符', () => {
    const ok = parse(
      withDecisions(
        'id: a\nquestion: 一？\ntype: single\noptions:\n  - { id: x, label: 甲, detail: "第一行\\n第二行" }\n  - 乙\nreason: "理由\\t说明\\n第二行"',
        'id: b\nquestion: 二？\ntype: text\nplaceholder: "例如\\n多行"',
      ),
    );
    expect(ok.ok).toBe(true);
    expect(ok.decisions[0]!.options[0]!.detail).toBe('第一行\n第二行');

    const src = withDecisions(
      'id: a\nquestion: 一？\ntype: single\noptions:\n  - { id: x, label: 甲, detail: "说明\\e[2J" }  # detail\n  - 乙',
      'id: b\nquestion: 二？\ntype: single\noptions: [甲, 乙]\nreason: "理由\\u2069"',
      'id: c\nquestion: 三？\ntype: text\nplaceholder: "提示\\x01"',
    );
    const r = parse(src);
    expect(r.errors.map((e) => [e.code, e.field, e.line])).toEqual([
      ['invalid_decision', 'options', lineOf(src, '# detail')],
      ['invalid_decision', 'reason', lineOf(src, 'reason:')],
      ['invalid_decision', 'placeholder', lineOf(src, 'placeholder:')],
    ]);
  });
});

describe('细项 minor', () => {
  it('默认 false；写了 true 就是细项，不必答（没写 required 也是）', () => {
    const r = parse(
      withDecisions(
        'id: a\nquestion: 一？\ntype: single\noptions: [甲, 乙]\nrecommended: 甲',
        'id: b\nquestion: 二？\ntype: multi\noptions: [甲, 乙]\nrecommended: [甲, 乙]\nminor: true',
        'id: c\nquestion: 三？\ntype: text\nminor: true',
        'id: d\nquestion: 四？\ntype: single\noptions: [甲, 乙]\nrecommended: 乙\nminor: false',
      ),
    );
    expect(r.ok).toBe(true);
    expect(r.warnings).toEqual([]);
    expect(r.decisions.map((d) => [d.id, d.minor, d.required])).toEqual([
      ['a', false, true],
      ['b', true, false],
      ['c', true, false],
      ['d', false, true],
    ]);
  });

  it('细项写了 required: true：ignored_field 警告，按不必答处理', () => {
    const src = withDecisions('id: a\nquestion: 一？\ntype: single\noptions: [甲, 乙]\nrecommended: 甲\nminor: true\nrequired: true');
    const r = parse(src);
    expect(r.ok).toBe(true);
    expect(r.warnings).toEqual([
      expect.objectContaining({ code: 'ignored_field', field: 'required', line: lineOf(src, 'required: true'), docs: `${DOCS}#decision` }),
    ]);
    expect(r.decisions[0]).toMatchObject({ minor: true, required: false });
    // required: false 本来就是细项的意思，不警告
    expect(parse(withDecisions('id: a\nquestion: 一？\ntype: single\noptions: [甲, 乙]\nrecommended: 甲\nminor: true\nrequired: false')).warnings).toEqual([]);
  });

  it('单选、多选的细项没写 recommended：警告，按普通的可不答题处理', () => {
    const src = withDecisions('id: a\nquestion: 一？\ntype: multi\noptions: [甲, 乙]\nminor: true');
    const r = parse(src);
    expect(r.ok).toBe(true);
    expect(r.warnings).toEqual([
      expect.objectContaining({ code: 'ignored_field', field: 'minor', line: lineOf(src, 'minor: true'), hint: expect.stringContaining('recommended') }),
    ]);
    expect(r.decisions[0]).toMatchObject({ minor: false, required: false });
  });

  it('填空题的细项没有推荐也照样是细项', () => {
    const r = parse(withDecisions('id: a\nquestion: 一？\ntype: text\nminor: true\nrequired: true'));
    expect(r.decisions[0]).toMatchObject({ minor: true, required: false });
    expect(r.warnings.map((w) => w.field)).toEqual(['required']);
  });

  it('minor 要写布尔值', () => {
    const r = parse(withDecisions('id: a\nquestion: 一？\ntype: single\noptions: [甲, 乙]\nrecommended: 甲\nminor: 是'));
    expect(r.errors).toEqual([expect.objectContaining({ code: 'invalid_decision', field: 'minor' })]);
  });
});
