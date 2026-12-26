import { describe, expect, it } from 'vitest';
import { FULL_SNAPSHOT } from '../../shared/dashboard/fixture';
import { buildModel, homeProject } from '../../shared/dashboard/model';
import type { DashboardData } from '../../shared/dashboard/types';
import { normalizeSnapshot } from '../../shared/dashboard/validate';
import { changedItems, foldChanges } from './changes';

const data = (): DashboardData => structuredClone(normalizeSnapshot(FULL_SNAPSHOT) as DashboardData);

describe('两份数据之间变了什么', () => {
  it('新出现的、有实质变化的算；只有更新时间变了、从列表里消失的不算', () => {
    const a = data();
    const b = data();
    const task = (id: string) => b.tasks.find((t) => t.id === id)!;
    task('photo-copy').state = 'reviewing';
    task('photo-verify').updated_at = '2026-01-15T09:59:00.000Z';
    b.events.unshift({ ...b.events[0]!, id: 'ev-6', title: '新的一条' });
    b.agenda = [];
    expect(changedItems(a, b)).toEqual({ tasks: ['photo-copy'], events: ['ev-6'] });
  });

  it('同一个数组直接跳过', () => {
    const a = data();
    expect(changedItems(a, { ...a })).toEqual({});
  });
});

describe('合成一处一处的变化', () => {
  it('任务变了、同时记了动态，只算一处；没有动态的任务单独一处；新的在前', () => {
    const list = foldChanges(data(), { events: ['ev-5'], tasks: ['blog-toc', 'loose-domain'], decisions: ['dc-storage'] });
    expect(list.map((c) => [c.word, c.title])).toEqual([
      ['受阻', '目录在横屏时仍挡住标题'],
      ['建议变了', '旧硬盘上的照片要不要删'],
      ['等你', '给旧域名续费'],
    ]);
  });

  it('项目的说法变了：底下已经有别的变化时不再列，没有时才列', () => {
    expect(foldChanges(data(), { projects: ['blog-redesign', 'garden-sensor'], events: ['ev-5'] }).map((c) => c.id)).toEqual(['ev-5', 'garden-sensor']);
  });

  it('效果验证单独变了也算一处：漏了它，页头会说没有新变化', () => {
    expect(foldChanges(data(), { verifications: ['vf-home'] }).map((c) => [c.section, c.word, c.title])).toEqual([['verifications', '效果验证', '新首页是不是更快打开']]);
  });

  it('上一次的建议和现在一样时不说「建议变了」；没写项目的跟着它属于的那件事', () => {
    const d = data();
    d.decisions[0]!.previous_recommendation = d.decisions[0]!.recommendation!;
    const verify = d.tasks.find((t) => t.id === 'photo-verify')!;
    verify.project_id = null;
    const model = buildModel(d);
    const list = foldChanges(d, { decisions: ['dc-storage'], tasks: ['photo-verify'] }, (x) => homeProject(x, model));
    expect(list.map((c) => [c.word, c.projectId])).toEqual([['等你定', 'photo-archive'], ['刚发现', 'photo-archive']]);
  });

  it('已经不在数据里的不算；了结的待决定说「已了结」；不认识的动态种类说「动态」', () => {
    const d = data();
    d.events[0]!.kind = 'whatever';
    expect(foldChanges(d, { tasks: ['gone'], decisions: ['dc-font'], events: ['ev-5'] }).map((c) => c.word)).toEqual(['动态', '已了结']);
  });
});
