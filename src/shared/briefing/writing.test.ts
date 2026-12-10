import { describe, expect, it } from 'vitest';
import { parseBriefing } from './parse';
import type { BriefingIssue, ParsedBriefing } from './types';
import { DECISION_MAX, decisionChars, LEAD_MAX, MAIN_DECISIONS_MAX, NO_VISUAL_AFTER, PLAN_BODY_MAX, readingChars, REPORT_BODY_MAX, writingStats } from './writing';

const DOCS = 'https://briefing.example.com/agent-guide.md';
const FM = '---\ntitle: 标题\nsummary: 摘要\n---\n';
const REPORT_FM = '---\ntitle: 标题\nsummary: 摘要\ntype: report\n---\n';
/** 汇报的三节，免得 missing_section 干扰。 */
const REPORT_SECTIONS = '## 做了什么\n\n## 结果\n\n## 下一步\n';

function parse(source: string): ParsedBriefing {
  return parseBriefing(source, { docsUrl: DOCS });
}

function codes(r: ParsedBriefing): string[] {
  return r.warnings.map((w) => w.code);
}

function find(r: ParsedBriefing, code: string): BriefingIssue | undefined {
  return r.warnings.find((w) => w.code === code);
}

/** n 个字的一段正文。 */
function text(n: number): string {
  return '字'.repeat(n);
}

function decision(id: string, extra = ''): string {
  return `\`\`\`decision\nid: ${id}\nquestion: ${id} 选哪个？\ntype: single\noptions: [甲, 乙]\nrecommended: 甲\n${extra}\`\`\`\n`;
}

/** 1×1 的 PNG（校验能通过的内联图片）。 */
const PNG_1PX = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

/** 一张写对了的关键数字（visual.ts 认定的图）。 */
const METRICS = '```metrics\n- { label: 耗时, value: 3 秒 }\n```\n';

describe('readingChars：机主要读的字数', () => {
  it('段落、标题、列表、表格按纯文本码点数；连续空白算一个', () => {
    const r = parse(`${FM}## 背景\n\n甲乙  丙\n\n- 一\n- 二\n\n| a | b |\n|---|---|\n| 1 | 2 |\n`);
    expect(r.blocks.map(readingChars)).toEqual([2, 4, 2, 4]);
  });

  it('不算选择题、代码块、折叠块、图', () => {
    const r = parse(
      `${FM}${text(10)}\n\n${decision('a')}\n\`\`\`sh\n${text(500)}\n\`\`\`\n\n> [!DETAILS] 过程\n> ${text(800)}\n\n${METRICS}\n![图](data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==)\n`,
    );
    expect(r.errors).toEqual([]);
    expect(r.blocks.map(readingChars)).toEqual([10, 0, 0, 0, 0, 0]);
  });

  it('段落、列表里嵌了内联图片：只不算图片自己的说明，其余的字照算；只有一张图的段落算 0', () => {
    const img = (alt: string) => `![${alt}](data:image/png;base64,${PNG_1PX})`;
    const r = parse(`${FM}${text(10)}${img('图注十个字图注十个字')}${text(5)}\n\n- ${text(30)} ${img('图标')}\n- ${text(20)}\n\n${img('只有一张图')}\n`);
    expect(r.errors).toEqual([]);
    expect(r.blocks.map(readingChars)).toEqual([15, 51, 0]);
  });

  it('一个很长的列表里嵌了一张小图标：照样报 long_page；有了这张图不报 no_visual', () => {
    const r = parse(`${FM}- ${text(PLAN_BODY_MAX + 100)} ![图标](data:image/png;base64,${PNG_1PX})\n`);
    expect(codes(r)).toEqual(['long_page']);
  });

  it('写错的关键数字按普通代码块，也不算字', () => {
    const r = parse(`${FM}\`\`\`metrics\nnot: [a list\n\`\`\`\n`);
    expect(r.blocks.map(readingChars)).toEqual([0]);
  });
});

describe('writingStats', () => {
  it('第一道题之前的字数和行号、主要的题（不含细项）、有没有图', () => {
    const src = `${FM}${text(30)}\n\n${decision('a')}\n${text(5)}\n\n${decision('b', 'minor: true\n')}`;
    const r = parse(src);
    const s = writingStats(r.blocks, r.decisions);
    expect(s).toMatchObject({ body: 35, lead: 30, leadLine: 7, visual: false });
    expect(s.main.map((d) => d.id)).toEqual(['a']);
    expect(writingStats(parse(`${FM}${text(3)}\n`).blocks, []).lead).toBeNull();
  });
});

describe('long_page', () => {
  it(`方案超过 ${PLAN_BODY_MAX} 字：警告带现在多少、上限多少，hint 说怎么改，链接 #writing`, () => {
    const r = parse(`${FM}${METRICS}\n${text(PLAN_BODY_MAX + 1)}\n`);
    expect(codes(r)).toEqual(['long_page']);
    const w = find(r, 'long_page')!;
    expect(w.message).toBe(`正文有 ${PLAN_BODY_MAX + 1} 字要读，方案建议不超过 ${PLAN_BODY_MAX} 字（不算选择题、代码块、折叠块和图）`);
    expect(w.hint).toContain(`删到 ${PLAN_BODY_MAX} 字以内`);
    expect(w.hint).toContain('item: <事项的 slug>');
    expect(w.hint).toContain('> [!DETAILS]');
    expect(w.hint).toContain('拆成几页');
    expect(w.docs).toBe(`${DOCS}#writing`);
  });

  it(`正好 ${PLAN_BODY_MAX} 字不警告；放进折叠块的不算`, () => {
    expect(codes(parse(`${FM}${METRICS}\n${text(PLAN_BODY_MAX)}\n`))).toEqual([]);
    expect(codes(parse(`${FM}${METRICS}\n${text(100)}\n\n> [!DETAILS] 过程\n> ${text(5000)}\n`))).toEqual([]);
  });

  it(`汇报的上限是 ${REPORT_BODY_MAX}`, () => {
    expect(codes(parse(`${REPORT_FM}${REPORT_SECTIONS}${METRICS}\n${text(REPORT_BODY_MAX - 20)}\n`))).toEqual([]);
    const r = parse(`${REPORT_FM}${REPORT_SECTIONS}${METRICS}\n${text(REPORT_BODY_MAX)}\n`);
    expect(codes(r)).toEqual(['long_page']);
    expect(find(r, 'long_page')!.message).toContain(`汇报建议不超过 ${REPORT_BODY_MAX} 字`);
  });
});

describe('long_lead', () => {
  it(`方案第一道题之前超过 ${LEAD_MAX} 字：警告指向第一道题`, () => {
    const src = `${FM}${METRICS}\n${text(LEAD_MAX + 1)}\n\n${decision('a')}`;
    const r = parse(src);
    expect(codes(r)).toEqual(['long_lead']);
    const w = find(r, 'long_lead')!;
    expect(w.message).toBe(`第一道题之前有 ${LEAD_MAX + 1} 字要读，建议不超过 ${LEAD_MAX} 字`);
    expect(w.line).toBe(r.decisions[0]!.line);
    expect(w.hint).toContain('先用一两句话说要他定什么');
    expect(w.docs).toBe(`${DOCS}#writing`);
  });

  it('题目后面的字不算铺垫；没有题时不查', () => {
    expect(codes(parse(`${FM}${METRICS}\n${text(LEAD_MAX)}\n\n${decision('a')}\n${text(1000)}\n`))).toEqual([]);
    expect(codes(parse(`${FM}${METRICS}\n${text(LEAD_MAX + 500)}\n`))).toEqual([]);
  });
});

describe('many_decisions', () => {
  const many = (n: number, minor = 0) =>
    `${FM}${Array.from({ length: n }, (_, i) => decision(`m${i + 1}`)).join('\n')}\n${Array.from({ length: minor }, (_, i) => decision(`x${i + 1}`, 'minor: true\n')).join('\n')}`;

  it(`主要的题超过 ${MAIN_DECISIONS_MAX} 道：警告指向第 ${MAIN_DECISIONS_MAX + 1} 道，hint 提 minor`, () => {
    const r = parse(many(MAIN_DECISIONS_MAX + 1));
    expect(codes(r)).toEqual(['many_decisions']);
    const w = find(r, 'many_decisions')!;
    expect(w.message).toBe(`有 ${MAIN_DECISIONS_MAX + 1} 道主要的题，建议一页最多 ${MAIN_DECISIONS_MAX} 道`);
    expect(w.line).toBe(r.decisions[MAIN_DECISIONS_MAX]!.line);
    expect(w.hint).toContain('minor: true');
    expect(w.docs).toBe(`${DOCS}#writing`);
  });

  it('细项不算主要的题', () => {
    expect(codes(parse(many(MAIN_DECISIONS_MAX, 6)))).toEqual([]);
  });
});

describe('long_decision', () => {
  /** 题干 q 个字、两个选项（label 各 1 字，detail 各 d 个字）、理由 r 个字的单选题。 */
  const sized = (id: string, q: number, d: number, r: number, extra = '') =>
    `\`\`\`decision\nid: ${id}\nquestion: ${text(q)}\ntype: single\noptions:\n  - { id: a, label: 甲, detail: ${text(d)} }\n  - { id: b, label: 乙, detail: ${text(d)} }\nrecommended: a\nreason: ${text(r)}\n${extra}\`\`\`\n`;

  it('decisionChars：题干 + 各选项的 label 和 detail + 理由，连续空白算一个，不算 placeholder', () => {
    const r = parse(`${FM}${sized('a', 10, 20, 30)}\n\`\`\`decision\nid: t\nquestion: "问  题"\ntype: text\nplaceholder: ${text(50)}\n\`\`\`\n`);
    expect(decisionChars(r.decisions[0]!)).toEqual({ total: 10 + 2 * (1 + 20) + 30, question: 10, options: 42, reason: 30 });
    expect(decisionChars(r.decisions[1]!).total).toBe(3);
  });

  it(`一道主要的题超过 ${DECISION_MAX} 字：警告指向这道题，写明各部分多少字和上限，hint 说怎么改`, () => {
    // 100 + 2×(1+59) + 81 = 301
    const src = `${FM}${sized('ok', 100, 59, 80)}\n${sized('long', 100, 59, 81)}`;
    const r = parse(src);
    expect(codes(r)).toEqual(['long_decision']);
    const w = find(r, 'long_decision')!;
    expect(w.line).toBe(r.decisions[1]!.line);
    expect(w.message).toBe(`选择题 long 有 301 字要读（题干 100、选项 120、理由 81），建议一道题不超过 ${DECISION_MAX} 字`);
    expect(w.hint).toContain('题干一句话问清楚');
    expect(w.hint).toContain('保持现状的那一项写不处理的后果');
    expect(w.hint).toContain('> [!DETAILS]');
    expect(w.docs).toBe(`${DOCS}#writing`);
    expect(decisionChars(r.decisions[0]!).total).toBe(DECISION_MAX);
  });

  it('细项不查（收成一行，不展开就不读）；每道超长的主要的题各报一条', () => {
    expect(codes(parse(`${FM}${sized('m', 200, 100, 100, 'minor: true\n')}`))).toEqual([]);
    const r = parse(`${FM}${sized('a', 200, 100, 100)}\n${sized('b', 200, 100, 100)}`);
    expect(r.warnings.map((w) => [w.code, w.line])).toEqual(r.decisions.map((d) => ['long_decision', d.line]));
  });
});

describe('no_visual', () => {
  it(`超过 ${NO_VISUAL_AFTER} 字又没有图：警告；有一张图就不警告`, () => {
    const r = parse(`${FM}${text(NO_VISUAL_AFTER + 1)}\n`);
    expect(codes(r)).toEqual(['no_visual']);
    const w = find(r, 'no_visual')!;
    expect(w.message).toBe(`正文有 ${NO_VISUAL_AFTER + 1} 字要读，没有一张图（超过 ${NO_VISUAL_AFTER} 字建议至少放一张）`);
    expect(w.hint).toContain('```flow');
    expect(w.docs).toBe(`${DOCS}#writing`);
    expect(codes(parse(`${FM}${text(NO_VISUAL_AFTER)}\n`))).toEqual([]);
    expect(codes(parse(`${FM}${text(NO_VISUAL_AFTER + 1)}\n\n${METRICS}`))).toEqual([]);
  });

  it('表格不算图', () => {
    expect(codes(parse(`${FM}${text(NO_VISUAL_AFTER + 1)}\n\n| a | b |\n|---|---|\n| 1 | 2 |\n`))).toEqual(['no_visual']);
  });

  it('汇报也查', () => {
    expect(codes(parse(`${REPORT_FM}${REPORT_SECTIONS}${text(NO_VISUAL_AFTER + 1)}\n`))).toEqual(['no_visual']);
  });
});

describe('章节提醒', () => {
  it('方案不再因为缺章节警告；汇报照旧提醒三节', () => {
    expect(codes(parse(`${FM}只有一段\n`))).toEqual([]);
    expect(parse(`${REPORT_FM}## 做了什么\n内容\n`).warnings).toEqual([
      expect.objectContaining({ code: 'missing_section', message: '缺少推荐的章节：结果、下一步', docs: `${DOCS}#report` }),
    ]);
  });

  it('方案正文为空：提示新的写法，链接 #writing；汇报照旧', () => {
    const plan = parse(FM);
    expect(plan.warnings).toEqual([expect.objectContaining({ code: 'empty_body', docs: `${DOCS}#writing` })]);
    expect(plan.warnings[0]!.hint).toContain('开头一两句话说要他定什么');
    expect(parse(REPORT_FM).warnings).toEqual([expect.objectContaining({ code: 'empty_body', docs: `${DOCS}#report` })]);
  });
});
