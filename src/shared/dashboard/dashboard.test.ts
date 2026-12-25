import { describe, expect, it } from 'vitest';
import { FULL_SNAPSHOT, MINIMAL_SNAPSHOT } from './fixture';
import { allowTarget, bridgeMeta, readBridgeRequest } from './bridge';
import { brokenSources, buildModel, isDashboardStale, materialFacts } from './model';
import { bjDateTime, bjDayLabel, bjRelative, dueLabel } from './time';
import { canonicalJson, normalizeSnapshot, parseTime, validateSnapshot } from './validate';
import type { DashboardPageRef, DashboardPendingPage } from './web';

type Json = Record<string, any>;
const clone = (): Json => structuredClone(FULL_SNAPSHOT) as Json;
const issuesOf = (raw: unknown) => {
  const r = validateSnapshot(raw);
  return r.ok ? [] : r.issues;
};
const page = (id: string, over: Partial<DashboardPageRef> = {}): DashboardPageRef => ({ id, title: id, type: 'plan', status: 'pending', ...over });

describe('快照校验', () => {
  it('最小示例和完整示例都零问题、零提醒；没写的字段补成 null 或空列表', () => {
    for (const raw of [MINIMAL_SNAPSHOT, FULL_SNAPSHOT]) {
      const r = validateSnapshot(raw);
      expect(r.ok && r.warnings).toEqual([]);
    }
    const r = validateSnapshot(MINIMAL_SNAPSHOT);
    expect(r.ok && r.data.tasks[0]).toMatchObject({ owner: null, blocked_by: [], links: [], evidence: [], updated_at: '2026-01-15T01:56:00.000Z' });
  });

  it('一次列出全部问题，field 指到具体位置', () => {
    const raw = clone();
    raw.tasks[0].state = 'flying';
    raw.tasks[1].id = raw.tasks[0].id;
    raw.events[0].at = '2026-01-15 09:00';
    delete raw.events[1].at;
    raw.projects[0].name = '  ';
    delete raw.agenda;
    raw.health.state = 'fine';
    expect(issuesOf(raw).map((i) => i.field)).toEqual([
      'data.projects[0].name',
      'data.tasks[0].state',
      'data.tasks[1].id',
      'data.events[0].at',
      'data.events[1].at',
      'data.agenda',
      'data.health.state',
    ]);
  });

  it('不安全的链接不收：javascript:、data:、带用户名的、相对地址', () => {
    for (const url of ['javascript:alert(1)', 'data:text/html,x', 'https://good.example@evil.example/', '/p/pg_1', 'ftp://example.com/x']) {
      const raw = clone();
      raw.tasks[0].links = [{ label: 'x', url }];
      expect(issuesOf(raw), url).toMatchObject([{ code: 'unsafe_link', field: 'data.tasks[0].links[0].url' }]);
    }
    const raw = clone();
    raw.tasks[0].links = [{ label: '方案', page: 'photo-storage' }];
    const r = validateSnapshot(raw);
    expect(r.ok && r.data.tasks[0]!.links).toEqual([{ label: '方案', url: null, page: 'photo-storage' }]);
  });

  it('本站的 API key 不能混进快照，放在不认识的字段里也不行', () => {
    const raw = clone();
    raw.extra = { nested: [`abk_abcdefgh_${'A'.repeat(43)}`] };
    expect(issuesOf(raw)).toMatchObject([{ code: 'credential_in_data' }]);
  });

  it('不认识的字段不算错，也不进规范化的结果；动态的种类可以是没见过的', () => {
    const raw = clone();
    raw.future = { a: 1 };
    raw.tasks[0].secret_html = '<script>alert(1)</script>';
    raw.events[0].kind = 'milestone';
    const r = validateSnapshot(raw);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(JSON.stringify(r.data)).not.toContain('secret_html');
    expect(r.data).not.toHaveProperty('future');
    expect(r.data.events[0]!.kind).toBe('milestone');
  });

  it('指向不存在的项目、任务只提醒；嵌套太深、schema_version 不对直接拒绝', () => {
    const raw = clone();
    raw.tasks[0].project_id = 'gone';
    raw.events[0].task_id = 'gone';
    const r = validateSnapshot(raw);
    expect(r.ok && r.warnings.map((w) => w.code)).toEqual(['unknown_project', 'unknown_task']);
    expect(issuesOf({ ...clone(), schema_version: 2 })).toMatchObject([{ code: 'unsupported_schema_version' }]);
    const deep = JSON.parse(`${'['.repeat(100_000)}${']'.repeat(100_000)}`) as unknown;
    expect(issuesOf({ ...clone(), deep })).toMatchObject([{ code: 'invalid_snapshot', field: 'data' }]);
  });

  it('时间必须带时区，不存在的日期不收', () => {
    expect(parseTime('2026-01-15T10:00:00+08:00')).toBe('2026-01-15T02:00:00.000Z');
    for (const bad of ['2026-01-15T10:00:00', '2026-02-30T10:00:00Z', '2026-01-15', 'soon', 1]) expect(parseTime(bad), String(bad)).toBeNull();
  });

  it('来源和指标两种写法都认，看不懂的跳过', () => {
    const raw = clone();
    raw.health = {
      state: 'warn',
      issues: [],
      metrics: { 今天核对: 3, 回复: { 合计: 2, 结论: 1 }, 坏的: [] },
      sources: { calendar: 'error', agenda: { state: 'error', at: '2026-01-15T09:30:00+08:00', error: '超时' }, mail: { state: 'partial', sections: ['tasks', 'nope'] }, idle: { state: 'off' }, bad: 7 },
    };
    const r = validateSnapshot(raw);
    expect(r.ok && r.data.health.metrics).toEqual([{ label: '今天核对', value: '3' }, { label: '回复', value: '合计 2、结论 1' }]);
    expect(r.ok && r.data.health.sources).toMatchObject([
      { id: 'calendar', state: 'error', sections: [] },
      { id: 'agenda', state: 'error', checked_at: '2026-01-15T01:30:00.000Z', detail: '超时', sections: ['agenda'] },
      { id: 'mail', state: 'warn', sections: ['tasks'] },
    ]);
  });

  it('waiting_for 可以是一句话，也可以写明等谁、等什么、从什么时候起', () => {
    const raw = clone();
    raw.tasks[0].waiting_for = { who: '供应商', what: '发货单', since: '2026-01-14T15:00:00+08:00' };
    const r = validateSnapshot(raw);
    expect(r.ok && r.data.tasks[0]!.waiting_for).toEqual({ who: '供应商', what: '发货单', since: '2026-01-14T07:00:00.000Z' });
    expect(r.ok && r.data.tasks[4]!.waiting_for).toMatchObject({ who: null, what: '卖家发货，预计 1 月 18 日到' });
    raw.tasks[0].waiting_for = { since: '昨天' };
    expect(issuesOf(raw)).toMatchObject([{ field: 'data.tasks[0].waiting_for.since' }]);
  });

  it('canonicalJson 和键的先后无关；坏数据也能规范化着显示', () => {
    expect(canonicalJson({ b: [1, { d: null, c: '中' }], a: true })).toBe('{"a":true,"b":[1,{"c":"中","d":null}]}');
    expect(canonicalJson(JSON.parse('{"__proto__":{"x":1}}'))).toBe('{"__proto__":{"x":1}}');
    expect(normalizeSnapshot({ projects: [{ id: 'a', name: 1 }, 7], tasks: null }).projects).toHaveLength(1);
    expect(normalizeSnapshot(null).health.state).toBe('unknown');
  });
});

describe('视图模型', () => {
  const data = normalizeSnapshot(FULL_SNAPSHOT);

  it('任务按项目归组，先说最该说的一件；了结的决定不算', () => {
    const m = buildModel(data);
    expect(m.projects.map((p) => [p.name, p.lead])).toEqual([
      ['家庭照片归档', 'needs_you'],
      ['博客改版', 'active'],
      ['阳台传感器', 'waiting'],
      ['独立事项', 'needs_you'],
    ]);
    expect(m.totals).toEqual({ needsYou: 2, active: 2, blocked: 1, waiting: 1 });
    expect(m.byId.get('photo-archive')!.blocked.map((t) => t.id)).toEqual(['photo-verify']);
  });

  it('待处理的方案挂到关联的项目上；待决定已经写明页面的不重复；没人认领的归独立事项', () => {
    const q = (id: string, item: string | null): DashboardPendingPage => ({ id, slug: id, title: id, type: 'plan', item, approval: null });
    const refs = { 'photo-storage': page('pg_1'), 'blog-redesign': page('pg_item', { type: 'item', status: 'collected' }) };
    const m = buildModel(data, refs, [q('pg_1', 'photo-archive'), q('pg_2', 'blog-redesign'), q('pg_3', null)]);
    expect(m.byId.get('photo-archive')!.pending).toEqual([]);
    expect(m.byId.get('blog-redesign')!.pending.map((p) => p.id)).toEqual(['pg_2']);
    expect(m.byId.get('blog-redesign')!.page?.id).toBe('pg_item');
    expect(m.byId.get('blog-redesign')!.lead).toBe('needs_you');
    expect(m.projects.at(-1)!.pending.map((p) => p.id)).toEqual(['pg_3']);
  });

  it('等你的任务已经有没定的待决定指着它时只算一次；那条决定了结后任务重新算进来', () => {
    const both = structuredClone(data);
    both.decisions[0]!.task_id = 'loose-domain';
    expect(buildModel(both).totals.needsYou).toBe(1);
    expect(buildModel(both).projects.flatMap((p) => p.needsYou)).toEqual([]);
    both.decisions[0]!.state = 'done';
    expect(buildModel(both).totals.needsYou).toBe(1);
    expect(buildModel(both).projects.flatMap((p) => p.needsYou.map((t) => t.id))).toEqual(['loose-domain']);
  });

  it('更新时间、材料变了不算实质变化，状态变了算', () => {
    const t = data.tasks[0]!;
    const facts = materialFacts('tasks', t);
    expect(materialFacts('tasks', { ...t, updated_at: 'x', next_check_at: 'y', links: [{ label: 'a', url: null, page: 'b' }] })).toBe(facts);
    expect(materialFacts('tasks', { ...t, state: 'done' })).not.toBe(facts);
  });

  it('15 分钟整不算过时，再多一毫秒就算；来源取不到只影响它负责的节', () => {
    const at = '2026-01-15T02:00:00.000Z';
    expect(isDashboardStale(at, new Date('2026-01-15T02:15:00.000Z'))).toBe(false);
    expect(isDashboardStale(at, new Date('2026-01-15T02:15:00.001Z'))).toBe(true);
    expect(isDashboardStale(null, new Date())).toBe(false);
    const broken = structuredClone(data);
    broken.health.sources[1]!.state = 'error';
    expect(brokenSources(broken, 'agenda').map((s) => s.id)).toEqual(['calendar']);
    expect(brokenSources(broken, 'tasks')).toEqual([]);
  });
});

describe('北京时间', () => {
  const now = new Date('2026-01-14T17:30:00.000Z'); // 北京时间 15 日 01:30
  it('跨零点按北京时间算今天、昨天', () => {
    expect(bjDateTime('2026-01-14T16:05:00Z')).toBe('2026-01-15 00:05');
    expect(bjRelative('2026-01-14T16:05:00Z', now)).toBe('今天 00:05');
    expect(bjRelative('2026-01-14T15:55:00Z', now)).toBe('昨天 23:55');
    expect(bjRelative('2026-01-14T17:20:00Z', now)).toBe('10 分钟前');
    expect(bjRelative('2025-12-31T10:00:00Z', now)).toBe('2025-12-31 18:00');
    expect(bjDayLabel('2026-01-16', now)).toBe('明天');
    expect(bjDayLabel('2026-01-19', now)).toBe('1 月 19 日 周一');
  });
  it('截止', () => {
    expect(dueLabel('2026-01-15T10:00:00Z', now)).toEqual({ text: '今天 18:00 截止', soon: true, overdue: false });
    expect(dueLabel('2026-01-14T17:00:00Z', now)).toMatchObject({ text: '已过 01:00', overdue: true });
    expect(dueLabel('2026-01-12T17:00:00Z', now)).toMatchObject({ text: '已逾期 2 天' });
    expect(dueLabel('2026-01-20T10:00:00Z', now)).toMatchObject({ text: '还有 5 天', soon: false });
  });
});

describe('自定义视图的消息', () => {
  const data = normalizeSnapshot(FULL_SNAPSHOT);
  const msg = (o: Json) => readBridgeRequest({ type: 'ab-dashboard', ...o });

  it('只认写明的几种，别的一律丢掉', () => {
    expect(msg({ op: 'hello' })).toEqual({ op: 'hello' });
    expect(msg({ op: 'error', message: 'x'.repeat(999) })).toEqual({ op: 'error', message: 'x'.repeat(300) });
    expect(msg({ op: 'open', target: { kind: 'project', id: 'a', extra: 1 } })).toEqual({ op: 'open', target: { kind: 'project', id: 'a' } });
    for (const bad of [null, 'hello', { op: 'hello' }, { type: 'ab-dashboard', op: 'approve' }, { type: 'ab-dashboard', op: 'open', target: { kind: 'api', id: 'x' } }, { type: 'ab-dashboard', op: 'open', target: { kind: 'view', id: '../admin' } }, { type: 'ab-dashboard', op: 'open', target: { kind: 'url', id: 7 } }]) {
      expect(readBridgeRequest(bad)).toBeNull();
    }
  });

  it('跳转的目标要在数据里出现过：外部地址原样对得上才行，不能加参数往外带数据', () => {
    const refs = { 'photo-storage': page('pg_1') };
    expect(allowTarget({ kind: 'url', id: 'https://example.com/blog/toc' }, data, refs)).toBe(true);
    expect(allowTarget({ kind: 'url', id: 'https://example.com/blog/toc?leak=1' }, data, refs)).toBe(false);
    expect(allowTarget({ kind: 'url', id: 'javascript:alert(1)' }, data, refs)).toBe(false);
    expect(allowTarget({ kind: 'page', id: 'photo-storage' }, data, refs)).toBe(true);
    expect(allowTarget({ kind: 'page', id: 'pg_other' }, data, refs)).toBe(false);
    expect(allowTarget({ kind: 'page', id: 'constructor' }, data, refs)).toBe(false);
    expect(allowTarget({ kind: 'project', id: 'nope' }, data, refs)).toBe(false);
    expect(allowTarget({ kind: 'task', id: 'blog-toc' }, data, refs)).toBe(true);
  });

  it('随数据给的说明里没有页面 id 之类能用来调接口的东西', () => {
    const meta = bridgeMeta({ revision: 3, checkedAt: null, updatedAt: null, now: new Date(0), stale: false, fallback: {}, unread: {}, refs: { 'photo-storage': page('pg_1', { title: '旧硬盘' }) } });
    expect(meta.pages).toEqual({ 'photo-storage': { title: '旧硬盘', type: 'plan', status: 'pending' } });
    expect(JSON.stringify(meta)).not.toContain('pg_1');
  });
});
