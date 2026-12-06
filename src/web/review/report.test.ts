/**
 * 汇报的纯函数：「已阅」按钮的文字、提交后的说法、点了按钮之后怎么做（submitStep）、复制给 Agent 的提示。
 */
import { describe, expect, it } from 'vitest';
import { parseBriefing } from '../../shared/briefing';
import type { Decision } from '../../shared/briefing/types';
import { ackButtonLabel, ackSuffix, ackToast, feedbackText } from './report';
import { agentPrompt, COMMENT_MAX_CHARS, submitStep } from './submit';

const none = { annotations: 0, comment: false };
const notes = { annotations: 2, comment: false };
const said = { annotations: 0, comment: true };
const both = { annotations: 12, comment: true };

describe('「已阅」按钮和提交后的说法', () => {
  it('没有批注和总评时就是「已阅」；有时写明一起提交什么', () => {
    expect(feedbackText(none)).toBeNull();
    expect(ackButtonLabel(none)).toEqual({ long: '已阅', short: '已阅' });
    expect(ackButtonLabel(notes)).toEqual({ long: '已阅，提交 2 条批注', short: '已阅 · 2 条批注' });
    expect(ackButtonLabel(said)).toEqual({ long: '已阅，提交总评', short: '已阅 · 总评' });
    expect(ackButtonLabel(both)).toEqual({ long: '已阅，提交 12 条批注和总评', short: '已阅 · 12 条批注和总评' });
  });

  it('提交中、找下一份时按钮的文字', () => {
    expect(ackButtonLabel(both, 'submitting')).toEqual({ long: '正在提交…', short: '正在提交…' });
    expect(ackButtonLabel(none, 'advancing')).toEqual({ long: '已阅，正在找下一份…', short: '正在找下一份…' });
  });

  it('提交后：「，提交了 N 条批注」，没有时不加', () => {
    expect(ackSuffix(none)).toBe('');
    expect(ackSuffix(notes)).toBe('，提交了 2 条批注');
    expect(ackSuffix(said)).toBe('，提交了总评');
    expect(ackSuffix(both)).toBe('，提交了 12 条批注和总评');
    expect(ackToast(none)).toBe('已阅');
    expect(ackToast(notes)).toBe('已阅，提交了 2 条批注');
  });
});

describe('点了提交按钮之后（submitStep）', () => {
  const base = { decisions: [] as Decision[], answers: {}, comment: '', annotationCount: 0, online: true };

  it('汇报：点一下就提交，verdict 一律 approve，不弹确认框，不要求批注或总评', () => {
    for (const verdict of ['approve', 'revise', 'reject'] as const) {
      expect(submitStep({ ...base, type: 'report', verdict })).toEqual({ kind: 'submit', verdict: 'approve' });
    }
    expect(submitStep({ ...base, type: 'report', verdict: 'approve', comment: '补一句', annotationCount: 3 })).toEqual({ kind: 'submit', verdict: 'approve' });
  });

  it('汇报：没联网时只提示，不提交；总评超长时不提交', () => {
    expect(submitStep({ ...base, type: 'report', verdict: 'approve', online: false })).toEqual({ kind: 'offline' });
    const long = submitStep({ ...base, type: 'report', verdict: 'approve', comment: 'x'.repeat(COMMENT_MAX_CHARS + 1) });
    expect(long.kind).toBe('invalid');
    expect(long.kind === 'invalid' && long.check.code).toBe('comment_too_long');
  });

  it('方案照旧：先校验，再看联网，再弹确认框', () => {
    const plan = parseBriefing(
      '---\ntitle: 方案\nsummary: 选一个\n---\n\n## 决定\n\n```decision\nid: pick\nquestion: 选哪个？\noptions:\n  - { id: a, label: 甲 }\n  - { id: b, label: 乙 }\n```\n',
    );
    expect(plan.decisions).toHaveLength(1);
    const input = { ...base, type: 'plan' as const, decisions: plan.decisions };
    const unanswered = submitStep({ ...input, verdict: 'approve' });
    expect(unanswered.kind === 'invalid' && unanswered.check.code).toBe('required_unanswered');
    const noReason = submitStep({ ...input, verdict: 'reject' });
    expect(noReason.kind === 'invalid' && noReason.check.code).toBe('comment_required');
    expect(submitStep({ ...input, verdict: 'reject', comment: '不做', online: false })).toEqual({ kind: 'offline' });
    expect(submitStep({ ...input, verdict: 'reject', comment: '不做' })).toEqual({ kind: 'confirm', verdict: 'reject' });
  });
});

describe('复制给 Agent 的提示', () => {
  const input = { publicUrl: 'https://briefing.example.com/', title: '汇报\n页面上线', version: 2, verdict: 'approve' as const, ref: 'report-pages' };
  const fetch = 'curl -sS "https://briefing.example.com/api/v1/pages/report-pages/review" -H "Authorization: Bearer $BRIEFING_KEY"';

  it('汇报：「我已阅…」，写明留了几条批注、有没有总评', () => {
    expect(agentPrompt({ ...input, report: notes })).toBe(`我已阅 Agent Briefing 上的汇报「汇报 页面上线」第 2 版，留了 2 条批注。\n请取回结果：${fetch}`);
    expect(agentPrompt({ ...input, report: both })).toContain('，留了 12 条批注和总评。');
    expect(agentPrompt({ ...input, report: said })).toContain('，留了总评。');
    expect(agentPrompt({ ...input, report: none })).toContain('第 2 版，没有批注和总评。');
  });

  it('方案的说法不变', () => {
    expect(agentPrompt(input)).toBe(`我已经在 Agent Briefing 上批阅了「汇报 页面上线」第 2 版，结论：同意。\n请取回批阅结果：${fetch}`);
  });
});
