/**
 * 说明文档里工作台的三节（#dashboard、#dashboard-snapshot、#dashboard-template）和 OpenAPI 跟真实行为同步：
 * 每条 curl 示例都照着真的发一遍，响应示例和真实响应一致；409 之后按文档写的步骤重读重算；
 * 示例模板放进真实的沙箱文档，由真实的桥接脚本跑一遍；Python 那两条命令真的执行。
 */
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { gzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { FULL_SNAPSHOT } from '../../shared/dashboard/fixture';
import { allowTarget, BRIDGE_TYPE, bridgeMeta, DASHBOARD_VIEWS, readBridgeRequest, type BridgeRequest, type BridgeTarget } from '../../shared/dashboard/bridge';
import { buildModel, materialFacts, type Ask } from '../../shared/dashboard/model';
import { DASHBOARD_SECTIONS, isOpenEntry, OPTIONAL_SECTIONS, TASK_STATE_LABEL, VERIFICATION_LABEL, WAITING_KINDS, type DashboardData, type DashboardSection } from '../../shared/dashboard/types';
import { ALSO_MAX, LINKS_MAX, normalizeSnapshot, RANK_MAX, SECTION_MAX, validateSnapshot } from '../../shared/dashboard/validate';
import type { DashboardPageRef, DashboardTemplateSource } from '../../shared/dashboard/web';
import { dashboardDocument } from '../box/dashboard-document';
import { rawElements } from '../box/test-html';
import { EVENTS_PAGE_MAX, TEMPLATE_NOTE_MAX_CHARS } from '../../shared/dashboard/web';
import { EVENTS_KEEP_MAX } from '../dashboards/events';
import { SNAPSHOT_MAX_BYTES } from '../dashboards/snapshot';
import { DASHBOARDS_PER_SPACE_MAX } from '../dashboards/store';
import { TEMPLATE_MAX_BYTES, TEMPLATE_VERSIONS_MAX } from '../dashboards/templates';
import { dump, view } from '../dashboards/test-fixtures';
import { call, setup, type Actor, type Json } from '../pages/test-fixtures';
import type { TestContext } from '../test/helpers';
import { agentGuide } from './agent-guide';
import { llmsTxt } from './llms';
import { openApiDocument } from './openapi';

const BASE = 'https://briefing.example.com';
const guide = agentGuide(BASE);
const api = openApiDocument(BASE) as Json;
const keys = (o: Json) => Object.keys(o).sort();
const clone = <T>(v: T): T => structuredClone(v);

/** 示例快照里一节用到的全部字段：有的字段不是每条都写。 */
const fieldsOf = (data: DashboardData, name: DashboardSection) => [...new Set(data[name].flatMap((x) => Object.keys(x)))].sort();
/** 第一版之后加的字段：没写时没有这个键。一条什么都没写的里面有的，都是第一版就有的。 */
const bare = normalizeSnapshot(Object.fromEntries(DASHBOARD_SECTIONS.map((n) => [n, [{ id: 'x', name: 'x', title: 'x', state: 'waiting', at: '2026-01-15T00:00:00Z' }]])));
const addedFields = (name: DashboardSection) => fieldsOf(normalizeSnapshot(FULL_SNAPSHOT), name).filter((k) => !(k in bare[name][0]!));

/** {#anchor} 小节的正文：从这个标题到下一个带锚点的标题。 */
function sectionOf(anchor: string): string {
  const start = guide.search(new RegExp(`^#{2,3} .*\\{#${anchor}\\}$`, 'm'));
  expect(start, `#${anchor}`).toBeGreaterThanOrEqual(0);
  const bodyStart = guide.indexOf('\n', start) + 1;
  const end = guide.slice(bodyStart).search(/^#{2,3} .*\{#[a-z-]+\}$/m);
  return guide.slice(start, end < 0 ? undefined : bodyStart + end);
}

const overview = sectionOf('dashboard');
const snapshotDoc = sectionOf('dashboard-snapshot');
const templateDoc = sectionOf('dashboard-template');

const fenced = (section: string, lang: string) => [...section.matchAll(new RegExp(`\`\`\`${lang}\\n([\\s\\S]*?)\\n\`\`\``, 'g'))].map((m) => m[1]!);
const jsonIn = (section: string) => fenced(section, 'json').map((s) => JSON.parse(s) as Json);

/** 示例里 cat > 文件 <<'EOF' 写出来的几个文件。 */
const heredocs = (section: string): Record<string, string> =>
  Object.fromEntries(fenced(section, 'bash').flatMap((b) => [...b.matchAll(/^cat > (\S+) <<'EOF'\n([\s\S]*?\n)EOF$/gm)].map((m) => [m[1]!, m[2]!])));

interface Curl {
  method: string;
  path: string;
  headers: Record<string, string>;
  /** 请求体来自哪个文件；data 是直接写在命令里的。 */
  file?: string;
  data?: string;
}

function parseCurl(line: string): Curl {
  const url = /\s"?(https:\/\/[^\s"]+)/.exec(line)![1]!;
  expect(url.startsWith(`${BASE}/api/v1/`), line).toBe(true);
  const headers = Object.fromEntries([...line.matchAll(/-H "([^":]+): ([^"]+)"/g)].map((m) => [m[1]!, m[2]!]));
  expect(headers.Authorization, line).toBe('Bearer $BRIEFING_KEY');
  return { method: /-X (\w+)/.exec(line)?.[1] ?? 'GET', path: url.slice(BASE.length), headers, file: /--data-binary @(\S+)/.exec(line)?.[1], data: /--data '([^']+)'/.exec(line)?.[1] };
}

/** 小节的 bash 块里全部 curl 命令，按先后。 */
const curlsIn = (section: string) =>
  fenced(section, 'bash').flatMap((b) =>
    b
      .replace(/\\\n\s*/g, ' ')
      .split('\n')
      .filter((l) => l.startsWith('curl '))
      .map(parseCurl),
  );

/** 照示例发请求；files 是示例里那几个文件现在的内容。 */
function send(t: TestContext, who: Actor, c: Curl, files: Record<string, string> = {}) {
  const body = c.data ?? (c.file ? files[c.file] : undefined);
  if (c.file) expect(body, `示例里没有写出 ${c.file}`).toBeDefined();
  return call(t.app.request(c.path, { method: c.method, headers: { ...c.headers, Authorization: `Bearer ${who.key.secret}` }, body }));
}

const snapshotFiles = heredocs(snapshotDoc);
const minimal = JSON.parse(snapshotFiles['snapshot.json']!) as Json;
const [dryRunCurl, publishCurl, readCurl] = curlsIn(snapshotDoc) as [Curl, Curl, Curl];
const putSnapshot = (t: TestContext, who: Actor, body: Json) => send(t, who, publishCurl, { 'snapshot.json': JSON.stringify(body) });
const urlOf = (who: Actor) => `${BASE}/s/${who.space.id}/dashboard/work-progress`;

const viewFiles = heredocs(templateDoc);
const example: DashboardTemplateSource = { html: viewFiles['view.html']!, css: viewFiles['view.css']!, js: viewFiles['view.js']! };
const templateBody = (note: string, over: Partial<DashboardTemplateSource> = {}) => ({ 'template.json': JSON.stringify({ ...example, ...over, note }) });

describe('说明文档：工作台快照', () => {
  it('curl 示例照着发一遍：只校验不落盘、发布、读回、列表、原样重试、压缩上传；响应示例和真实响应一致', async () => {
    const { t, alice } = await setup();
    expect(curlsIn(snapshotDoc)).toHaveLength(3);
    const empty = dump(t);
    const dry = await send(t, alice, dryRunCurl, snapshotFiles);
    expect([dry.status, dry.body.dry_run]).toEqual([200, true]);
    expect(dump(t)).toEqual(empty);
    expect((await send(t, alice, readCurl)).body.error.code).toBe('dashboard_not_found');

    const [created] = jsonIn(snapshotDoc);
    const published = await send(t, alice, publishCurl, snapshotFiles);
    expect(published.status).toBe(200);
    expect(published.body).toEqual({ ...created, url: urlOf(alice), updated_at: t.clock.now.toISOString() });
    expect(keys(dry.body)).toEqual([...keys(created), 'dry_run'].sort());

    const { changed: _changed, warnings: _warnings, next: _next, ...stored } = published.body;
    expect((await send(t, alice, readCurl)).body).toEqual({ ...stored, next: expect.any(String) });

    const [listCurl] = curlsIn(overview);
    const [listed] = jsonIn(overview);
    const list = (await send(t, alice, listCurl!)).body;
    expect(keys(listed)).toEqual(keys(list));
    expect(keys(listed.dashboards[0])).toEqual(keys(list.dashboards[0]));
    expect(listed.next).toBe(list.next);

    // 原样重试；压缩上传的那一条命令
    const before = dump(t);
    expect((await send(t, alice, publishCurl, snapshotFiles)).body).toMatchObject({ changed: false, revision: 1 });
    const gzipCurl = parseCurl(/`gzip -c snapshot\.json \| (curl [^`]+)`/.exec(snapshotDoc)![1]!);
    const zipped = await call(
      t.app.request(gzipCurl.path, {
        method: gzipCurl.method,
        headers: { ...gzipCurl.headers, Authorization: `Bearer ${alice.key.secret}` },
        body: gzipSync(snapshotFiles['snapshot.json']!),
      }),
    );
    expect([zipped.status, zipped.body.changed]).toEqual([200, false]);
    expect(dump(t)).toEqual(before);
  });

  it('409：示例和真实响应一致；照步骤重读、比新旧、重算后能发上去，别人刚写的还在；来源更旧的那一份发不上去', async () => {
    const { t, alice } = await setup();
    const conflict = jsonIn(snapshotDoc)[1];
    await putSnapshot(t, alice, minimal);
    const other = clone(minimal);
    Object.assign(other, { expected_revision: 1, checked_at: '2026-01-15T10:10:00+08:00' });
    other.data.projects.push({ id: 'demo-beta', name: '另一个任务刚加的项目' });
    const theirs = (await putSnapshot(t, alice, other)).body;
    expect(theirs.revision).toBe(2);

    // 我按第 1 次的内容算，来源比线上的新
    const mine = clone(minimal);
    Object.assign(mine, { expected_revision: 1, checked_at: '2026-01-15T10:12:00+08:00' });
    mine.data.tasks[0].state = 'done';
    const refused = await putSnapshot(t, alice, mine);
    expect(refused.status).toBe(409);
    expect(refused.body).toEqual({ ...conflict, current: { ...conflict.current, content_hash: theirs.content_hash, updated_at: theirs.updated_at } });

    // 1. 重读  2. 线上的核对时间比我的早  3. 在线上那一份上重算，带新的 revision
    const online = (await send(t, alice, readCurl)).body;
    expect(Date.parse(online.checked_at)).toBeLessThan(Date.parse(mine.checked_at));
    const data = { ...online.data, tasks: mine.data.tasks };
    const again = await putSnapshot(t, alice, { ...mine, expected_revision: online.revision, data });
    expect([again.status, again.body.revision]).toEqual([200, 3]);
    expect(again.body.data.projects.map((p: Json) => p.id)).toEqual(['demo-alpha', 'demo-beta']);

    // 取数时间比线上的早：就算带着最新的 revision 也发不上去，丢掉这一份
    const late = await putSnapshot(t, alice, { ...other, expected_revision: 3, checked_at: '2026-01-15T10:05:00+08:00' });
    expect([late.status, late.body.error.code]).toEqual([409, 'checked_at_regressed']);
    expect(keys(late.body)).toEqual(keys(conflict));
    expect(keys(late.body.current)).toEqual(keys(conflict.current));
    expect((await send(t, alice, readCurl)).body.data).toEqual(data);
  });

  it('各节的例子能发；来源取不到时页面沿用上次的内容、读回来仍是空的；动态按 id 累积，改了就换成新的', async () => {
    const { t, alice } = await setup();
    const [, , sections, , broken] = jsonIn(snapshotDoc);
    const first = await putSnapshot(t, alice, { ...minimal, data: { ...minimal.data, ...sections } });
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    // 片段里的项目不在最小示例里，只给提醒
    expect(new Set(first.body.warnings.map((w: Json) => w.code))).toEqual(new Set(['unknown_project']));
    expect(keys(sections)).toEqual(['actions', 'agenda', 'commitments', 'decisions']);

    const fixed = { ...minimal.data.events[0], title: '界面验证通过，补了一项' };
    const added = { ...minimal.data.events[0], id: 'event-B', kind: 'correction', title: '更正：少算了一项' };
    const next = await putSnapshot(t, alice, {
      expected_revision: 1,
      checked_at: '2026-01-15T10:05:00+08:00',
      data: { ...minimal.data, ...broken, events: [fixed] },
    });
    expect(next.status, JSON.stringify(next.body)).toBe(200);
    expect((await send(t, alice, readCurl)).body.data.agenda).toEqual([]);
    const shown = await view(t, alice);
    expect(shown.parts.agenda!.map((x) => x.id)).toEqual(['ag-1']);
    expect(shown.fallback).toEqual({ agenda: { checkedAt: '2026-01-15T02:00:00.000Z', source: '日历' } });
    expect(shown.parts.health!.sources.map((s) => [s.id, s.state, s.checked_at, s.detail])).toEqual([
      ['tasks', 'ok', null, null],
      ['calendar', 'error', '2026-01-15T00:00:00.000Z', '接口超时'],
    ]);

    await putSnapshot(t, alice, { expected_revision: 2, checked_at: '2026-01-15T10:10:00+08:00', data: { ...minimal.data, events: [added] } });
    expect((await view(t, alice)).parts.events!.map((e) => [e.id, e.title])).toEqual([
      ['event-B', added.title],
      ['event-A', fixed.title],
    ]);
  });

  it('后加的字段那个例子：零提醒，页面上就是下面那段话说的样子；去掉后加的字段照样能发', async () => {
    const { t, alice } = await setup();
    const added = jsonIn(snapshotDoc)[3];
    const r = await putSnapshot(t, alice, { ...minimal, data: { ...minimal.data, events: [], ...added } });
    expect([r.status, r.body.warnings]).toEqual([200, []]);
    const { parts, refs, pending } = await view(t, alice);
    const model = buildModel(parts as DashboardData, refs, pending);
    const say = (a: Ask) => (a.kind === 'decision' ? a.entry.question : a.id);
    const asks = model.asks.map((x) => say(x.ask)!);
    expect(model.totals).toEqual({ needsYou: 2, active: 1, blocked: 0, waiting: 1 });
    expect(snapshotDoc).toContain(`等你定 ${asks.length} 件，先「${asks[0]}」、再「${asks[1]}」；在做 1 件、在等 1 件。「${model.tasks.get([...model.headings][0]!)!.title}」只是标题`);
    expect(model.families.children.get([...model.headings][0]!)!.map((x) => x.id)).toEqual(['photo-copy', 'photo-disk']);
    // 任务、待决定后加的字段，例子里都用到了（also 除外）
    const used = new Set([...added.tasks, ...added.decisions].flatMap((x: Json) => Object.keys(x)));
    expect([...addedFields('tasks'), ...addedFields('decisions')].filter((k) => !used.has(k))).toEqual(['also', 'also']);

    const plain = (name: DashboardSection) => added[name].map((x: Json) => Object.fromEntries(Object.entries(x).filter(([k]) => !addedFields(name).includes(k))));
    const back = await putSnapshot(t, alice, { ...minimal, expected_revision: 1, data: { ...minimal.data, events: [], projects: added.projects, tasks: plain('tasks'), decisions: plain('decisions') } });
    expect([back.status, back.body.warnings]).toEqual([200, []]);
  });

  it('写明不标「新」的字段，改了确实不算实质变化；写明后加的，写错了确实只提醒', () => {
    const [, quiet] = /只改 (.*?)、链接，内容照样更新/.exec(snapshotDoc)!;
    const facts = (name: 'tasks' | 'decisions', over: Json) => materialFacts(name, normalizeSnapshot({ [name]: [{ id: 'x', title: 'x', state: 'waiting', due_at: '2026-01-31T00:00:00Z', ...over }] })[name][0]!);
    const sample: Json = { next_check_at: '2026-01-16T10:00:00Z', updated_at: '2026-01-16T10:00:00Z', priority_rank: 3, is_focus: true, waiting_kind: 'date', also: ['p'] };
    const listed = [...quiet!.matchAll(/`(\w+)`/g)].map((m) => m[1]!);
    expect(listed).toEqual(expect.arrayContaining(Object.keys(sample)));
    for (const name of ['tasks', 'decisions'] as const) {
      for (const k of listed) expect(facts(name, { [k]: sample[k] ?? 'y' }), `${name}.${k}`).toBe(facts(name, {}));
      for (const over of [{ due_precision: 'day' }, { due_basis: 'estimated' }]) expect(facts(name, over), JSON.stringify(over)).not.toBe(facts(name, {}));
      for (const over of [{ due_precision: 'minute' }, { due_basis: 'stated' }]) expect(facts(name, over), JSON.stringify(over)).toBe(facts(name, {}));
    }

    for (const name of ['tasks', 'decisions'] as const) {
      for (const k of addedFields(name)) {
        const r = validateSnapshot({ ...FULL_SNAPSHOT, [name]: [{ id: 'x', title: 'x', state: 'waiting', due_at: '2026-01-31T00:00:00Z', decision_due_at: '2026-01-31T00:00:00Z', [k]: { 不对: 1 } }] });
        expect(r.ok && r.warnings.filter((w) => w.code === 'ignored_value').map((w) => w.field), `${name}.${k}`).toEqual([`data.${name}[0].${k}`]);
        expect(snapshotDoc.split('\n').some((l) => l.startsWith('|') && l.includes(`\`${k}\``) && l.includes('（后加）')), `${name}.${k}`).toBe(true);
      }
    }
  });

  it('字段、状态、上限和代码一致', () => {
    const data = normalizeSnapshot(FULL_SNAPSHOT);
    for (const name of DASHBOARD_SECTIONS) for (const field of fieldsOf(data, name)) expect(snapshotDoc, `${name}.${field}`).toContain(`\`${field}\``);
    for (const field of keys(data.health)) expect(snapshotDoc, `health.${field}`).toContain(`\`${field}\``);
    const stateRow = /^\| `state` \| 必填，只能是：(.*)\|$/m.exec(snapshotDoc)![1]!;
    expect([...stateRow.matchAll(/`(\w+)`/g)].map((m) => m[1])).toEqual(Object.keys(TASK_STATE_LABEL));
    const closed = /^\| `state` \| 一个短词。(.*)算已经了结/m.exec(snapshotDoc)![1]!;
    for (const [, state] of closed.matchAll(/`(\w+)`/g)) expect(isOpenEntry({ state: state! }), state).toBe(false);
    const waitingRow = snapshotDoc.split('\n').find((l) => l.startsWith('| `waiting_kind`'))!;
    for (const kind of WAITING_KINDS) expect(waitingRow).toContain(`\`${kind}\``);
    for (const [state, label] of Object.entries(VERIFICATION_LABEL)) expect(snapshotDoc, state).toContain(`| \`${state}\` | ${label} |`);
    expect(OPTIONAL_SECTIONS).toEqual(['verifications']);

    expect(SNAPSHOT_MAX_BYTES).toBe(1024 * 1024);
    expect(snapshotDoc).toContain('整个请求体最大 1 MiB');
    // 上限写进文档的数字和校验真的一致
    expect(snapshotDoc).toContain(`各最多 ${LINKS_MAX} 个`);
    const links = (n: number) => validateSnapshot({ ...FULL_SNAPSHOT, agenda: [{ id: 'a', title: 'a', links: Array(n).fill({ label: 'x', url: 'https://example.com/' }) }] }).ok;
    expect([links(LINKS_MAX), links(LINKS_MAX + 1)]).toEqual([true, false]);
    expect(snapshotDoc).toContain(`效果验证 ${SECTION_MAX.verifications} 条`);
    expect(snapshotDoc).toContain(`\`also\` 最多 ${ALSO_MAX} 个，\`priority_rank\` 是 1 到 ${RANK_MAX} 的整数`);
    expect(snapshotDoc).toContain(`每个工作台最多留 ${EVENTS_KEEP_MAX} 条`);
    expect(overview).toContain(`一个空间最多 ${DASHBOARDS_PER_SPACE_MAX} 个工作台`);
    expect(templateDoc).toContain(`合计最大 ${TEMPLATE_MAX_BYTES / 1024} KiB`);
    expect(templateDoc).toContain(`最多 ${TEMPLATE_NOTE_MAX_CHARS} 字`);
    expect(templateDoc).toContain(`最多留 ${TEMPLATE_VERSIONS_MAX} 版`);
    expect(templateDoc).toContain(`累积下来最近的 ${EVENTS_PAGE_MAX} 条`);
  });
});

describe('说明文档：自定义视图', () => {
  it('从校验到发布、换新、回退、回到默认视图，每条 curl 照着发一遍；响应示例和真实响应一致；都不动快照', async () => {
    const { t, alice } = await setup();
    await putSnapshot(t, alice, minimal);
    const snapshotBefore = (await send(t, alice, readCurl)).body;
    const [check, save, toFirst, toSecond, back, toDefault, listCurl, sourceCurl] = curlsIn(templateDoc) as Curl[];
    expect(curlsIn(templateDoc)).toHaveLength(8);
    const [, createdExample, listExample] = jsonIn(templateDoc);
    const files = templateBody(createdExample.template.note);

    const before = dump(t);
    const checked = await send(t, alice, check!, files);
    expect(checked.status).toBe(200);
    expect(checked.body).toMatchObject({ dry_run: true, template: null, warnings: [] });
    expect(dump(t)).toEqual(before);

    const saved = await send(t, alice, save!, files);
    expect(saved.status).toBe(201);
    const stamped = { created_at: t.clock.now.toISOString(), created_by: { kind: 'key', name: 'alice-agent' } };
    expect(saved.body).toEqual({ ...createdExample, template: { ...createdExample.template, ...stamped } });
    const replayed = await send(t, alice, save!, templateBody('只改了备注'));
    expect([replayed.status, replayed.body.replayed, replayed.body.template]).toEqual([200, true, saved.body.template]);

    const switchTo = async (c: Curl) => {
      const r = await send(t, alice, c);
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      return r.body.published;
    };
    expect(await switchTo(toFirst!)).toBe(1);
    // 重试已经成功的那一次：409，current 就是要的那一版
    const retried = await send(t, alice, toFirst!);
    expect([retried.status, retried.body.error.code, retried.body.current]).toEqual([409, 'template_conflict', { version: 1 }]);
    expect((await send(t, alice, save!, templateBody(listExample.templates[0].note, { css: `${example.css}.due { font-size: 12px; }\n` }))).body.template.version).toBe(2);
    expect(await switchTo(toSecond!)).toBe(2);
    expect(await switchTo(back!)).toBe(1);

    const list = (await send(t, alice, listCurl!)).body;
    expect(keys(listExample)).toEqual(keys(list));
    expect(listExample.published).toBe(list.published);
    expect(listExample.next).toBe(list.next);
    const brief = (x: Json) => [x.version, x.note, x.published, keys(x), keys(x.created_by)];
    expect(listExample.templates.map(brief)).toEqual(list.templates.map(brief));
    expect((await send(t, alice, sourceCurl!)).body).toMatchObject({ version: 1, ...example });

    expect(await switchTo(toDefault!)).toBeNull();
    expect((await send(t, alice, readCurl)).body).toEqual(snapshotBefore);
  });

  it('示例模板在真实的沙箱文档里能画出来：列出没定的待决定和项目、文字转义、点得开的都是数据里有的', () => {
    const { data, meta, refs } = viewInput();
    data.projects[0]!.name = '<b>照片</b>';
    const v = runView(example);
    v.send(data, meta);
    expect(v.sent.map((m) => m.op)).toEqual(['hello', 'ready']);
    const html = [...v.elements.values()].map((e) => e.innerHTML + e.textContent).join('\n');
    expect(html).toContain('旧硬盘上的照片要不要删');
    expect(html).not.toContain('正文用哪种字体');
    for (const p of data.projects.slice(1)) expect(html).toContain(p.name);
    expect(html).toContain('搬 2020–2023 年的照片');
    expect(html).toMatch(/内容更新于 \S+ 09:40/);
    expect(html).toContain('<span class="new">新</span>');
    expect(html).not.toContain('<b>');
    const targets = [...html.matchAll(/data-open-(\w+)="([^"]+)"/g)].map((m) => ({ kind: m[1], id: m[2] }) as BridgeTarget);
    expect(targets.map((x) => x.kind)).toEqual(['page', 'project', 'project', 'project']);
    for (const target of targets) expect(allowTarget(target, data, refs), JSON.stringify(target)).toBe(true);

    // 没有对应页面的待决定：跳到「待决定」那一块；没写原问题时用标题
    const { question: _question, ...untitled } = data.decisions[0]!;
    v.send({ ...data, decisions: [{ ...untitled, page: null }] }, meta);
    expect(v.elements.get('decisions')!.innerHTML).toContain('data-open-view="decisions"');
    expect(v.elements.get('decisions')!.innerHTML).toContain('清理旧硬盘');
    v.send({ ...data, decisions: [] }, meta);
    expect(v.elements.get('decisions')!.innerHTML).toBe('');
  });

  it('后加的字段一个不少地写进了自定义视图一节，并说明没写时没有这个键', () => {
    const start = templateDoc.indexOf('第一版之后加的字段');
    const text = templateDoc.slice(start, templateDoc.indexOf('`meta` 是这份数据的说明', start));
    expect(text).toContain('没写时没有这个键');
    const [taskLine, entryLine] = text.split('\n').filter((l) => l.startsWith('- '));
    for (const k of addedFields('tasks')) expect(taskLine, k).toContain(`\`${k}\``);
    const deadlines = ['due_precision', 'due_basis', 'decision_due_at', 'decision_due_precision', 'decision_due_basis'];
    expect(addedFields('decisions').filter((k) => !entryLine!.includes(`\`${k}\``)).sort()).toEqual([...deadlines].sort());
    expect(entryLine).toContain('同样的五个截止字段');
    // 沙箱里真的没有这个键；verifications 一直是列表
    const v = runView({ html: '', css: '', js: 'dashboard.onData(function () {})' });
    v.send(normalizeSnapshot({ tasks: [{ id: 'a', title: 'a', state: 'waiting' }] }), viewInput().meta);
    expect(v.eval('[dashboard.data.tasks[0].stage === undefined, "stage" in dashboard.data.tasks[0], dashboard.data.tasks[0].due_at === null, dashboard.data.verifications.length].join()')).toBe('true,false,true,0');
  });

  it('dashboard 的几个函数、跳转表、meta 的例子、设计变量和真实的一致', () => {
    const { data, meta, refs } = viewInput();
    const v = runView({ html: '', css: '', js: '' });
    v.send(data, meta);
    const names = v.eval('Object.keys(dashboard)') as string[];
    expect([...new Set([...templateDoc.matchAll(/`dashboard\.(\w+)/g)].map((m) => m[1]!))].sort()).toEqual([...names].sort());

    const rows = [...templateDoc.matchAll(/^\| `data-open-(\w+)="([^"]+)"` \| `(dashboard\.open\([^`]+\))` \|/gm)];
    expect(rows.map((r) => r[1])).toEqual(['project', 'task', 'page', 'url', 'view']);
    for (const [, kind, id, code] of rows) {
      v.eval(code!);
      const request = v.sent.at(-1)!;
      expect(request, code).toEqual({ op: 'open', target: { kind, id } });
      expect(allowTarget({ kind, id } as BridgeTarget, data, refs), code).toBe(true);
    }
    const viewRow = templateDoc.split('\n').find((l) => l.startsWith('| `data-open-view='))!;
    for (const name of DASHBOARD_VIEWS) expect(viewRow, name).toContain(`\`${name}\``);

    const [metaExample] = jsonIn(templateDoc);
    expect(keys(metaExample)).toEqual(keys(meta));
    expect(keys(metaExample.pages['photo-storage'])).toEqual(keys(meta.pages['photo-storage']!));
    expect(keys(metaExample.fallback.agenda)).toEqual(keys(meta.fallback.agenda!));
    expect(v.eval(`dashboard.time('${metaExample.now}')`)).toMatch(/^\S+ \d\d:\d\d$/);

    const doc = dashboardDocument(example);
    for (const [, name] of templateDoc.matchAll(/var\((--[\w-]+)\)/g)) expect(doc, name).toContain(`${name}:`);
  });
});

/** 示例要的数据：完整的合成快照，有一个对得上的页面、一条没看过的、一节用的是上次的内容。 */
function viewInput() {
  const data = normalizeSnapshot(FULL_SNAPSHOT);
  const refs: Record<string, DashboardPageRef> = { 'photo-storage': { id: 'pg_1', slug: null, title: '旧硬盘上的照片怎么处理', type: 'plan', status: 'pending' } };
  const meta = bridgeMeta({
    revision: 12,
    updatedAt: '2026-01-15T01:40:03.000Z',
    now: new Date('2026-01-15T02:01:10.000Z'),
    stale: false,
    fallback: { agenda: { checkedAt: '2026-01-15T00:00:00.000Z', source: '日历' } },
    unread: { projects: ['photo-archive'] },
    refs,
  });
  return { data, meta, refs };
}

/** 在假浏览器里打开一份模板：执行沙箱文档里的每一段脚本，脚本出错测试就失败。html 里带 id 的元素取得到，别的没有。 */
function runView(template: DashboardTemplateSource) {
  const sent: BridgeRequest[] = [];
  const listeners = new Map<string, ((e: unknown) => void)[]>();
  const addEventListener = (type: string, fn: (e: unknown) => void) => void listeners.set(type, [...(listeners.get(type) ?? []), fn]);
  const fire = (type: string, e: object = {}) => listeners.get(type)?.forEach((fn) => fn(e));
  const elements = new Map([...template.html.matchAll(/id="([^"]+)"/g)].map((m) => [m[1]!, { textContent: '', innerHTML: '' }]));
  const host = {
    postMessage(m: { type: string }) {
      if (m.type === BRIDGE_TYPE) sent.push(readBridgeRequest(m)!);
    },
  };
  const document = {
    addEventListener,
    getElementById: (id: string) => elements.get(id) ?? null,
    createElement: () => ({ textContent: '' }),
    head: { appendChild: (el: { textContent: string }) => vm.runInContext(el.textContent, context) },
    documentElement: { getBoundingClientRect: () => ({ height: 300 }) },
    body: { scrollHeight: 300 },
  };
  const context = vm.createContext({ parent: host, document, addEventListener, setTimeout });
  vm.runInContext('var window = globalThis', context);
  for (const part of rawElements(dashboardDocument(template))) if (part.tag === 'script') vm.runInContext(part.text, context);
  for (const type of ['readystatechange', 'DOMContentLoaded']) fire(type);
  return {
    sent,
    elements,
    send: (data: DashboardData, meta: object) => fire('message', { source: host, data: { type: BRIDGE_TYPE, op: 'data', data, meta } }),
    eval: (code: string) => vm.runInContext(code, context) as unknown,
  };
}

/** 本机没有 python3 时跳过；CI 上有。 */
describe.skipIf(spawnSync('python3', ['--version']).status !== 0)('说明文档：Python 命令', () => {
  const inTemp = (files: Record<string, string>, script: string, use: (dir: string, stdout: string) => void) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dashboard-docs-'));
    try {
      for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), text);
      use(dir, execFileSync('bash', ['-c', script], { cwd: dir, encoding: 'utf8' }));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  };

  it('算 content_hash 的那一行和服务端的结果一致', async () => {
    const { t, alice } = await setup();
    const command = fenced(snapshotDoc, 'bash').find((b) => b.startsWith('python3 '))!;
    let revision = 0;
    for (const data of [minimal.data, FULL_SNAPSHOT]) {
      const body = { ...minimal, expected_revision: revision++, data };
      const { content_hash } = (await putSnapshot(t, alice, body)).body;
      inTemp({ 'snapshot.json': JSON.stringify(body, null, 2) }, command, (_dir, out) => expect(out.trim()).toBe(content_hash));
    }
  });

  it('写三个文件、拼成 template.json 的那一段能直接运行，拼出来的就是要发的请求体', () => {
    const script = fenced(templateDoc, 'bash').find((b) => b.startsWith('cat > view.html'))!;
    inTemp({}, script, (dir) => {
      const packed = JSON.parse(fs.readFileSync(path.join(dir, 'template.json'), 'utf8')) as Json;
      expect(packed).toEqual({ ...example, note: jsonIn(templateDoc)[1].template.note });
    });
  });
});

describe('错误码、接口表、/llms.txt、OpenAPI', () => {
  it('真实返回的每个错误码、提醒都写进了错误一节和 OpenAPI，docs 指到对应的小节', async () => {
    const { t, alice, bob } = await setup();
    await putSnapshot(t, alice, minimal);
    const [check, save, toFirst] = curlsIn(templateDoc) as [Curl, Curl, Curl];
    const bad = (edit: (b: Json) => void) => {
      const b = clone(minimal);
      edit(b);
      return putSnapshot(t, alice, b);
    };
    const errors = sectionOf('errors');
    const spec = JSON.stringify(api);
    const SNAPSHOT = 'dashboard-snapshot';
    const TEMPLATE = 'dashboard-template';
    const cases: [string, number, string, ReturnType<typeof putSnapshot>][] = [
      ['invalid_snapshot', 400, SNAPSHOT, bad((b) => (b.data.tasks[0].state = 'doing'))],
      ['invalid_snapshot', 400, SNAPSHOT, bad((b) => delete b.expected_revision)],
      ['unsupported_schema_version', 400, SNAPSHOT, bad((b) => (b.data.schema_version = 2))],
      ['unsafe_link', 400, SNAPSHOT, bad((b) => (b.data.tasks[0].links = [{ label: 'x', url: 'ftp://example.com/a' }]))],
      ['credential_in_data', 400, SNAPSHOT, bad((b) => (b.data.tasks[0].summary = alice.key.secret))],
      ['checked_at_in_future', 400, SNAPSHOT, bad((b) => (b.checked_at = new Date(t.clock.now.getTime() + 6 * 60_000).toISOString()))],
      ['revision_conflict', 409, SNAPSHOT, bad((b) => (b.data.tasks = []))],
      ['checked_at_regressed', 409, SNAPSHOT, bad((b) => (b.checked_at = '2026-01-15T09:00:00+08:00'))],
      ['dashboard_not_found', 404, 'dashboard', send(t, bob, readCurl)],
      ['empty_template', 400, TEMPLATE, send(t, alice, check, { 'template.json': '{"html":"","css":" ","js":""}' })],
      ['too_large', 413, TEMPLATE, send(t, alice, check, templateBody('', { css: 'x'.repeat(TEMPLATE_MAX_BYTES) }))],
      ['template_not_found', 404, TEMPLATE, send(t, alice, toFirst)],
    ];
    for (const [code, status, anchor, response] of cases) {
      const r = await response;
      expect([r.status, r.body.error.code, r.body.error.docs]).toEqual([status, code, `${BASE}/agent-guide.md#${anchor}`]);
      expect(errors, code).toMatch(new RegExp(`^\\| ${status} \\| [^|]*\`${code}\``, 'm'));
      expect(spec, code).toContain(code);
    }
    expect((await bad((b) => (b.data.tasks[0].state = 'doing'))).body.error.field).toBe('data.tasks[0].state');

    // 提醒：文档里写的三种都真的会给，自带的图表库不给
    const warned = await send(t, alice, save, {
      'template.json': JSON.stringify({ html: '<script src="https://example.com/a.js"></script>', css: '@import "a.css";', js: 'fetch("/x")' }),
    });
    const codes = warned.body.warnings.map((w: Json) => w.code);
    expect(codes.sort()).toEqual(['blocked_api', 'external_css', 'external_resource']);
    const lib = /`(<script src="\/box-lib\/echarts\.min\.js"><\/script>)`/.exec(templateDoc)![1]!;
    expect((await send(t, alice, check, templateBody('', { html: lib }))).body.warnings).toEqual([]);
    const noted = await bad((b) => {
      b.expected_revision = 1;
      Object.assign(b.data.tasks[0], { project_id: 'gone', blocked_by: ['gone'], stage: 7 });
    });
    expect(noted.body.warnings.map((w: Json) => w.code).sort()).toEqual(['ignored_value', 'unknown_project', 'unknown_task']);
    for (const code of [...codes, ...noted.body.warnings.map((w: Json) => w.code)]) {
      expect(errors, code).toContain(`\`${code}\``);
      expect(spec, code).toContain(code);
    }
    expect((await call(t.app.request(save.path, { method: 'POST', headers: { ...save.headers, Authorization: `Bearer ${alice.key.secret}`, 'Content-Encoding': 'gzip' }, body: gzipSync('{}') }))).status).toBe(415);
  });

  it('接口表和 OpenAPI 列的接口一样；/llms.txt 有三条索引；别的小节也提到了工作台', () => {
    const table = [...sectionOf('api').matchAll(/^\| `(\w+) (\/api\/v1\/dashboards[^`[]*)(?:\[\?dry_run=true\])?` \|/gm)].map((m) => `${m[1]} ${m[2]}`);
    const paths = Object.entries(api.paths as Record<string, object>).filter(([p]) => p.startsWith('/api/v1/dashboards'));
    expect(table.sort()).toEqual(paths.flatMap(([p, item]) => Object.keys(item).map((m) => `${m.toUpperCase()} ${p}`)).sort());
    expect(table).toHaveLength(7);
    const llms = llmsTxt(BASE);
    for (const a of ['dashboard', 'dashboard-snapshot', 'dashboard-template']) expect(llms).toContain(`${BASE}/agent-guide.md#${a}`);
    for (const a of ['idempotency', 'dry-run', 'limits']) expect(sectionOf(a), a).toContain('#dashboard-snapshot');
  });

  it('OpenAPI 的字段和真实的请求、响应逐个对上', async () => {
    const { t, alice } = await setup();
    const [check, save, toFirst, toSecond] = curlsIn(templateDoc) as [Curl, Curl, Curl, Curl];
    const listTemplates = curlsIn(templateDoc)[6]!;
    const readTemplate = curlsIn(templateDoc)[7]!;
    const full = { ...minimal, data: { ...clone(FULL_SNAPSHOT), tasks: [...clone(FULL_SNAPSHOT.tasks), { id: 'x', title: '提到不存在的任务', state: 'paused', blocked_by: ['no-such-task'] }] } };
    const real: Record<string, Json[]> = {};
    const add = async (schema: string, status: number, response: ReturnType<typeof send>) => {
      const r = await response;
      expect(r.status, `${schema} ${JSON.stringify(r.body).slice(0, 300)}`).toBe(status);
      (real[schema] ??= []).push(r.body);
    };
    await add('PublishSnapshotResponse', 200, send(t, alice, dryRunCurl, { 'snapshot.json': JSON.stringify(full) }));
    await add('SnapshotConflictResponse', 409, putSnapshot(t, alice, { ...full, expected_revision: 1 }));
    await add('PublishSnapshotResponse', 200, putSnapshot(t, alice, full));
    await add('SnapshotConflictResponse', 409, putSnapshot(t, alice, minimal));
    await add('SnapshotResponse', 200, send(t, alice, readCurl));
    await add('DashboardsResponse', 200, send(t, alice, curlsIn(overview)[0]!));
    const warned = templateBody('有提醒', { js: `${example.js}\nfetch('/x');` });
    await add('CreateDashboardTemplateResponse', 200, send(t, alice, check, warned));
    await add('CreateDashboardTemplateResponse', 201, send(t, alice, save, warned));
    await add('CreateDashboardTemplateResponse', 200, send(t, alice, save, warned));
    await add('PublishDashboardTemplateResponse', 200, send(t, alice, { ...toFirst, path: `${toFirst.path}?dry_run=true` }));
    await add('PublishDashboardTemplateResponse', 200, send(t, alice, toFirst));
    await add('TemplateConflictResponse', 409, send(t, alice, toFirst));
    await add('DashboardTemplatesResponse', 200, send(t, alice, listTemplates));
    await add('DashboardTemplateDetailResponse', 200, send(t, alice, readTemplate));

    for (const [name, bodies] of Object.entries(real)) {
      const schema = { $ref: `#/components/schemas/${name}` };
      // 真实响应里的每个字段都声明了、类型对得上；声明了的每个字段都真的会出现
      for (const body of bodies) expect(problems(schema, body), name).toEqual([]);
      const seen = new Set(bodies.flatMap((b) => valuePaths(b)));
      expect(schemaPaths(schema).filter((p) => !seen.has(p)), name).toEqual([]);
    }

    // 请求体
    expect(problems({ $ref: '#/components/schemas/SnapshotRequest' }, minimal)).toEqual([]);
    expect(problems({ $ref: '#/components/schemas/SnapshotRequest' }, full)).toEqual([]);
    const [, , sections, , broken] = jsonIn(snapshotDoc);
    expect(problems({ $ref: '#/components/schemas/DashboardData' }, { ...minimal.data, ...sections, ...broken })).toEqual([]);
    expect(problems({ $ref: '#/components/schemas/DashboardTemplateRequest' }, { ...example, note: '' })).toEqual([]);
    for (const c of [toFirst, toSecond]) expect(problems({ $ref: '#/components/schemas/PublishDashboardTemplateRequest' }, JSON.parse(c.data!))).toEqual([]);
    // 校验器认得的字段一个不少
    const data = normalizeSnapshot(full.data);
    const props = (name: string) => keys(api.components.schemas[name].properties);
    expect([props('DashboardProject'), props('DashboardTask'), props('DashboardEvent'), props('DashboardEntry')]).toEqual([fieldsOf(data, 'projects'), fieldsOf(data, 'tasks'), fieldsOf(data, 'events'), fieldsOf(data, 'decisions')]);
    expect(props('DashboardHealth')).toEqual(keys(data.health));
    expect(props('DashboardLink')).toEqual(keys(data.projects[0]!.links[0]!));
    expect(keys(api.components.schemas.DashboardHealth.properties.sources.items.properties)).toEqual([...keys(data.health.sources[0]!), 'at', 'error'].sort());
  });

  it('OpenAPI 写的长度和条数上限就是校验用的：正好到上限能发，多一个就退回；后加的字段和 verifications 不退回，只提醒', () => {
    const { DashboardData, DashboardLink, DashboardTask, DashboardHealth } = api.components.schemas;
    /** 收下了、也没有提醒哪个字段没用上。 */
    const accepts = (patch: Json) => {
      const r = validateSnapshot({ ...FULL_SNAPSHOT, ...patch });
      return r.ok && r.warnings.every((w) => w.code !== 'ignored_value');
    };
    const link = { url: 'https://example.com/' };
    /** 逐个字段试；返回试过的字段。 */
    const tried = (props: Json, send: (patch: Json) => boolean) =>
      Object.entries(props).flatMap(([key, schema]) => {
        const s = flat(schema as Json);
        const { maxLength, maxItems } = s.anyOf ? flat(s.anyOf[0]) : s;
        const max = maxLength ?? maxItems;
        if (max === undefined) return [];
        const item = (i: number) => (key === 'links' || key === 'evidence' ? link : key in DashboardData.properties ? { id: `x${i}`, name: 'x', title: 'x', state: 'waiting', at: '2026-01-15T10:00:00Z' } : `x${i}`);
        const value = (n: number) => (maxItems ? Array.from({ length: n }, (_, i) => item(i)) : (key === 'url' ? link.url : '').padEnd(n, 'x'));
        expect([send({ [key]: value(max) }), send({ [key]: value(max + 1) })], key).toEqual([true, false]);
        return [key];
      });
    for (const name of DASHBOARD_SECTIONS) {
      const props = flat(flat(DashboardData.properties[name]).items).properties;
      for (const key of addedFields(name)) expect(validateSnapshot({ ...FULL_SNAPSHOT, [name]: [{ ...FULL_SNAPSHOT[name][0]!, [key]: 'x'.repeat(5000) }] }).ok, `${name}.${key}`).toBe(true);
      expect(tried(props, (patch) => accepts({ [name]: [{ ...FULL_SNAPSHOT[name][0]!, ...patch }] })), name).toEqual(expect.arrayContaining(['id', 'links', 'evidence']));
    }
    expect(tried(DashboardData.properties, accepts)).toEqual([...DASHBOARD_SECTIONS]);
    expect(validateSnapshot({ ...FULL_SNAPSHOT, verifications: Array(SECTION_MAX.verifications + 1).fill({}) }).ok).toBe(true);
    const { minimum, maximum } = flat(DashboardData.properties.decisions.items).properties.priority_rank.anyOf[0];
    expect([minimum - 1, minimum, maximum, maximum + 1].map((priority_rank) => accepts({ decisions: [{ id: 'x', title: 'x', priority_rank }] }))).toEqual([false, true, true, false]);
    expect(tried(DashboardLink.properties, (patch) => accepts({ agenda: [{ id: 'a', title: 'a', links: [{ ...link, ...patch }] }] }))).toEqual(['label', 'url', 'page']);
    expect(tried(DashboardTask.properties.waiting_for.anyOf[1].properties, (patch) => accepts({ tasks: [{ id: 'a', title: 'a', state: 'waiting', waiting_for: patch }] }))).toEqual(['who', 'what']);
    expect(tried(DashboardHealth.properties, (patch) => accepts({ health: { state: 'ok', ...patch } }))).toEqual(['issues']);
  });
});

/* ---------------- 按 OpenAPI 的 schema 核对真实数据（只认本站文档用到的写法） ---------------- */

/** 展开 $ref 和 allOf，合成一层。 */
function flat(schema: Json): Json {
  const { $ref, allOf, ...own } = schema;
  const parts = [...($ref ? [api.components.schemas[$ref.split('/').pop()]] : []), ...(allOf ?? [])].map(flat);
  return [...parts, own].reduce(
    (a, b) => ({ ...a, ...b, ...(a.properties || b.properties ? { properties: { ...a.properties, ...b.properties }, required: [...(a.required ?? []), ...(b.required ?? [])] } : {}) }),
    {},
  );
}

const typeOf = (v: unknown) => (v === null ? 'null' : Array.isArray(v) ? 'array' : Number.isInteger(v) ? 'integer' : typeof v);

/** 数据哪里不符合 schema：没声明的字段、少了必填的、类型不对、不在枚举里、超长。 */
function problems(schema: Json, v: Json, at = '$'): string[] {
  const s = flat(schema);
  if (s.anyOf) return s.anyOf.some((x: Json) => problems(x, v, at).length === 0) ? [] : s.anyOf.flatMap((x: Json) => problems(x, v, at));
  const type = typeOf(v);
  const types: string[] = [s.type ?? type].flat();
  if (!types.includes(type) && !(type === 'integer' && types.includes('number'))) return [`${at} 是 ${type}，声明的是 ${types.join('、')}`];
  if (s.enum && !s.enum.includes(v)) return [`${at} 的值 ${v} 不在枚举里`];
  if (type === 'string') {
    if (v.length > (s.maxLength ?? Infinity) || v.length < (s.minLength ?? 0)) return [`${at} 的长度不对`];
    return s.format === 'date-time' && Number.isNaN(Date.parse(v)) ? [`${at} 不是时间`] : [];
  }
  if (type === 'array') return v.length > (s.maxItems ?? Infinity) ? [`${at} 太多`] : v.flatMap((x: Json, i: number) => problems(s.items, x, `${at}[${i}]`));
  if (type !== 'object') return [];
  return [
    ...(s.required ?? []).filter((k: string) => !(k in v)).map((k: string) => `${at} 少了 ${k}`),
    ...Object.entries(v).flatMap(([k, x]) => (s.properties?.[k] ? problems(s.properties[k], x, `${at}.${k}`) : [`${at}.${k} 没有声明`])),
  ];
}

/** 快照内容的字段都是可选的，另外核对；错误和提醒的格式全站共用，行号这几个字段不是每种都有。 */
const SKIP = /^(?:data|errors?(?:\[\])?\.(?:line|field)|warnings\[\]\.(?:line|hint|docs))$/;

function schemaPaths(schema: Json, at = ''): string[] {
  const s = flat(schema);
  if (s.anyOf) return s.anyOf.flatMap((x: Json) => schemaPaths(x, at));
  if (s.type === 'array') return schemaPaths(s.items, `${at}[]`);
  return Object.entries(s.properties ?? {}).flatMap(([k, x]) => {
    const p = at ? `${at}.${k}` : k;
    return SKIP.test(p) ? [] : [p, ...schemaPaths(x, p)];
  });
}

function valuePaths(v: Json, at = ''): string[] {
  if (Array.isArray(v)) return v.flatMap((x) => valuePaths(x, `${at}[]`));
  if (typeof v !== 'object' || v === null) return [];
  return Object.entries(v).flatMap(([k, x]) => {
    const p = at ? `${at}.${k}` : k;
    return [p, ...valuePaths(x, p)];
  });
}
