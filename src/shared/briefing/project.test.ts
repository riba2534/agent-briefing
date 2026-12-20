/**
 * 事项的 project 和方案的 approval：解析、写错只警告不拒收、硬边界动作一律由用户本人做；看板按项目筛选的纯函数。
 */
import { describe, expect, it } from 'vitest';
import { parseBriefing } from './index';
import { boardFilterCounts, filterBoardItems, parseBoardFilter } from '../live';
import type { ProjectInfo } from './types';

function item(projectLines: string[], extra: string[] = []): string {
  return ['---', 'title: 支付网关切换', 'type: item', 'slug: pay', 'summary: 正在联调', 'state: working', ...extra, ...projectLines, '---', '', '正文'].join('\n');
}

function plan(approvalLines: string[], type: string | null = null): string {
  return ['---', 'title: 上线支付网关', 'summary: 要你批准上线', ...(type ? [`type: ${type}`] : []), 'slug: pay-release', 'item: pay', ...approvalLines, '---', '', '正文'].join('\n');
}

const codes = (r: ReturnType<typeof parseBriefing>) => r.warnings.map((w) => `${w.code}:${w.field ?? ''}`);

describe('事项的 project', () => {
  it('完整写法：阶段、环境（列表）、自动化等级、允许和手动的动作、范围、策略版本，没有警告', () => {
    const r = parseBriefing(
      item([
        'project:',
        '  phase: 测试环境联调',
        '  env: [test-lane, 开发机测试实例]',
        '  automation: full',
        '  allowed: [派 Worker, 部署测试环境]',
        '  manual: [合入主干]',
        '  scope: 只在测试环境里自动推进',
        '  policy_rev: 7',
      ]),
    );
    expect(r.errors).toEqual([]);
    expect(r.warnings).toEqual([]);
    expect(r.frontMatter?.project).toEqual({
      phase: '测试环境联调',
      env: ['test-lane', '开发机测试实例'],
      automation: 'full',
      allowed: ['派 Worker', '部署测试环境'],
      manual: ['合入主干'],
      scope: '只在测试环境里自动推进',
      policyRev: '7',
    });
    expect(r.frontMatter?.approval).toBeNull();
  });

  it('env 只写一项时当成一项的列表；没写 project 时为 null；全空的 project 也是 null', () => {
    expect(parseBriefing(item(['project: { env: ppe }'])).frontMatter?.project?.env).toEqual(['ppe']);
    expect(parseBriefing(item([])).frontMatter?.project).toBeNull();
    expect(parseBriefing(item(['project: {}'])).frontMatter?.project).toBeNull();
  });

  it('写错的子字段只给警告、忽略那一项，页面照常能发；不认识的子字段给 unknown_field', () => {
    const r = parseBriefing(
      item(['project:', '  phase: 联调', '  automation: turbo', '  owner: 某人', '  allowed: [{ a: 1 }, 部署]', `  scope: ${'长'.repeat(301)}`]),
    );
    expect(r.errors).toEqual([]);
    expect(codes(r)).toEqual(
      expect.arrayContaining([
        'ignored_field:project.automation',
        'unknown_field:project.owner',
        'ignored_field:project.allowed[0]',
        'ignored_field:project.scope',
      ]),
    );
    expect(r.frontMatter?.project).toMatchObject({ phase: '联调', automation: null, allowed: ['部署'], scope: null });
    expect(r.warnings.every((w) => w.docs === undefined || w.docs.endsWith('#project'))).toBe(true);
  });

  it('project 不是一组字段：整段忽略，只给警告', () => {
    const r = parseBriefing(item(['project: 测试环境联调']));
    expect(r.errors).toEqual([]);
    expect(codes(r)).toEqual(['ignored_field:project']);
    expect(r.frontMatter?.project).toBeNull();
  });

  it('只用于事项：方案、汇报、展示页里写了只给警告、忽略', () => {
    for (const type of [null, 'report']) {
      const r = parseBriefing(plan(['project: { phase: 联调 }'], type));
      expect(r.errors, String(type)).toEqual([]);
      expect(codes(r), String(type)).toContain('ignored_field:project');
      expect(r.frontMatter?.project).toBeNull();
    }
    const display = parseBriefing(['---', 'title: 摘要', 'type: display', 'slug: d', 'summary: s', 'project: { phase: 联调 }', '---', ''].join('\n'));
    expect(display.errors).toEqual([]);
    expect(codes(display)).toContain('ignored_field:project');
    expect(display.frontMatter?.project).toBeNull();
  });
});

describe('方案的 approval', () => {
  it('非硬边界动作：executor 不写按 agent；risk、target 原样', () => {
    const r = parseBriefing(plan(['approval: { action: test_deploy, target: 测试环境, risk: low }']));
    expect(r.errors).toEqual([]);
    expect(r.warnings).toEqual([]);
    expect(r.frontMatter?.approval).toEqual({ action: 'test_deploy', target: '测试环境', executor: 'agent', risk: 'low', hardBoundary: false });
  });

  it('硬边界动作一律由用户本人做：写了 executor: agent 给 owner_only 警告，按 owner', () => {
    for (const action of ['merge', 'release', 'prod_deploy', 'prod_write', 'permission', 'new_agent', 'scope_expand', 'external_commitment']) {
      const r = parseBriefing(plan([`approval: { action: ${action}, executor: agent, risk: high }`]));
      expect(r.errors, action).toEqual([]);
      expect(codes(r), action).toEqual(['owner_only:approval.executor']);
      expect(r.frontMatter?.approval, action).toMatchObject({ action, executor: 'owner', hardBoundary: true });
      const quiet = parseBriefing(plan([`approval: { action: ${action} }`]));
      expect(quiet.warnings, action).toEqual([]);
      expect(quiet.frontMatter?.approval?.executor, action).toBe('owner');
    }
  });

  it('不认识的 action 按 other（给警告），other 没写 executor 时按 owner；写错的 risk、executor 只警告', () => {
    const r = parseBriefing(plan(['approval: { action: deploy_prod, risk: huge, executor: robot }']));
    expect(r.errors).toEqual([]);
    expect(codes(r)).toEqual(['ignored_field:approval.action', 'ignored_field:approval.executor', 'ignored_field:approval.risk']);
    expect(r.frontMatter?.approval).toEqual({ action: 'other', target: null, executor: 'owner', risk: null, hardBoundary: false });
  });

  it('缺 action、不是一组字段：整段忽略，只给警告；不认识的子字段给 unknown_field', () => {
    expect(parseBriefing(plan(['approval: { target: x }'])).frontMatter?.approval).toBeNull();
    expect(codes(parseBriefing(plan(['approval: { target: x }'])))).toEqual(['ignored_field:approval.action']);
    expect(codes(parseBriefing(plan(['approval: 上线'])))).toEqual(['ignored_field:approval']);
    const r = parseBriefing(plan(['approval: { action: merge, deadline: 明天 }']));
    expect(codes(r)).toEqual(['unknown_field:approval.deadline']);
    expect(r.frontMatter?.approval?.action).toBe('merge');
  });

  it('只用于方案：汇报、事项里写了只给警告、忽略', () => {
    const report = parseBriefing(plan(['approval: { action: merge }'], 'report'));
    expect(report.errors).toEqual([]);
    expect(codes(report)).toContain('ignored_field:approval');
    expect(report.frontMatter?.approval).toBeNull();
    const it2 = parseBriefing(item(['approval: { action: merge }']));
    expect(it2.errors).toEqual([]);
    expect(codes(it2)).toContain('ignored_field:approval');
    expect(it2.frontMatter?.approval).toBeNull();
  });
});

describe('看板按项目筛选', () => {
  const p = (automation: ProjectInfo['automation']): ProjectInfo => ({ phase: '联调', env: [], automation, allowed: [], manual: [], scope: null, policyRev: null });
  const cards = [{ id: 'a', project: p('full') }, { id: 'b', project: null }, { id: 'c', project: p('assist') }, { id: 'd' }, { id: 'e', project: p(null) }];

  it('地址栏的值：认识的照用，其余按全部', () => {
    expect(parseBoardFilter('project')).toBe('project');
    expect(parseBoardFilter('full')).toBe('full');
    expect(parseBoardFilter('nope')).toBe('all');
    expect(parseBoardFilter(null)).toBe('all');
  });

  it('只看项目、按自动化等级；旧服务端不返回 project 的卡片不算项目；顺序不变', () => {
    expect(filterBoardItems(cards, 'all').map((c) => c.id)).toEqual(['a', 'b', 'c', 'd', 'e']);
    expect(filterBoardItems(cards, 'project').map((c) => c.id)).toEqual(['a', 'c', 'e']);
    expect(filterBoardItems(cards, 'full').map((c) => c.id)).toEqual(['a']);
    expect(filterBoardItems(cards, 'manual')).toEqual([]);
    expect(boardFilterCounts(cards)).toEqual({ all: 5, project: 3, full: 1, assist: 1, manual: 0 });
  });
});
