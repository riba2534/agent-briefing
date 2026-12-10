/**
 * 图块和读块内容的地方：「这一版改了什么」按图块的源码比（改了数据就算这一节改过），
 * 没随批阅提交的批注带到新版本时，整段批注按图块源码找同一块，时间线上的选字批注按原文找。
 */
import { describe, expect, it } from 'vitest';
import { parseBriefing } from '../../shared/briefing';
import type { AnnotationAnchor } from '../../shared/briefing/types';
import { diffVersions } from '../../shared/briefing/version-diff';
import { relocateAnchor } from './carry';

const page = (body: string) => `---\ntitle: t\nsummary: s\n---\n\n## 背景\n正文。\n\n## 结果\n${body}\n`;
const CHART = '```chart\ndata: { 甲: 1, 乙: 2 }\n```\n';
const FLOW = '```flow\nnodes: [采集, 入库]\n```\n';
const TIMELINE = '```timeline\n- { time: 12-05, title: 发现告警 }\n- { time: 现在, title: 排查根因, state: current }\n```\n';
const SVG = '```svg 流向\n<svg viewBox="0 0 10 10"><rect width="4" height="4"/></svg>\n```\n';

const side = (source: string) => ({ parsed: parseBriefing(source), source });

describe('这一版改了什么：图块按源码比', () => {
  it('图块的数据改了，这一节算改过；没改不算', () => {
    const v1 = page(`${CHART}\n${FLOW}\n${TIMELINE}\n${SVG}`);
    expect(diffVersions(side(v1), side(v1), 1).sections).toEqual([]);
    for (const [from, to] of [
      [CHART, CHART.replace('乙: 2', '乙: 3')],
      [FLOW, FLOW.replace('入库', '入仓')],
      [TIMELINE, TIMELINE.replace('state: current', 'state: done')],
      [SVG, SVG.replace('width="4"', 'width="5"')],
    ] as const) {
      const v2 = v1.replace(from, to);
      expect(diffVersions(side(v1), side(v2), 1).sections, to).toEqual([{ title: '结果', occurrence: 0, change: 'changed' }]);
    }
  });

  it('写错的图块（按普通代码块显示）改对了也算改过，不出错', () => {
    const bad = page('```chart\ntype: radar\ndata: { a: 1 }\n```\n');
    const good = page(CHART);
    expect(parseBriefing(good).blocks.some((b) => b.chart)).toBe(true);
    expect(diffVersions(side(bad), side(good), 1).sections).toEqual([{ title: '结果', occurrence: 0, change: 'changed' }]);
  });
});

describe('批注带到新版本：图块', () => {
  it('整段批注：新版本前面多了一段，按图块源码找到同一块', () => {
    const v1 = parseBriefing(page(`${CHART}\n${SVG}`));
    const v2 = parseBriefing(page(`新加的一段。\n\n${CHART}\n${SVG}`));
    for (const field of ['chart', 'svg'] as const) {
      const from = v1.blocks.find((b) => b[field])!;
      const to = v2.blocks.find((b) => b[field])!;
      expect(to.id).not.toBe(from.id);
      const origin: AnnotationAnchor = { type: 'block', block: from.id, section: '结果' };
      expect(relocateAnchor(origin, v1, v2)).toEqual({ anchor: { type: 'block', block: to.id, section: '结果' }, placement: 'block' });
    }
  });

  it('整段批注：图块内容变了，挂到同名章节', () => {
    const v1 = parseBriefing(page(FLOW));
    const v2 = parseBriefing(page(FLOW.replace('入库', '入仓')));
    const from = v1.blocks.find((b) => b.flow)!;
    const r = relocateAnchor({ type: 'block', block: from.id, section: '结果' }, v1, v2);
    expect(r.placement).toBe('section');
  });

  it('时间线上的选字批注：按原文找到时间线这一块', () => {
    const v1 = parseBriefing(page(TIMELINE));
    const v2 = parseBriefing(page(`多一段。\n\n${TIMELINE}`));
    const from = v1.blocks.find((b) => b.timeline)!;
    const to = v2.blocks.find((b) => b.timeline)!;
    const origin: AnnotationAnchor = { type: 'text', block: from.id, section: '结果', quote: { exact: '排查根因', prefix: '', suffix: '' } };
    expect(relocateAnchor(origin, v1, v2)).toMatchObject({ anchor: { block: to.id }, placement: 'quote' });
  });
});
