/**
 * 「有几处变化」怎么数、怎么列：页头、阅读时的新变化提示、概览的「最近的变化」共用，三处的数字才对得上。
 * 一件事常常同时留下几条记录（任务状态变了，又记了一条动态），这里合成一处，不重复算。
 */
import { byAtDesc, materialFacts } from '../../shared/dashboard/model';
import {
  DASHBOARD_SECTIONS,
  EVENT_KIND_LABEL,
  isOpenEntry,
  TASK_STATE_LABEL,
  type DashboardData,
  type DashboardLists,
  type DashboardSection,
} from '../../shared/dashboard/types';

export type ItemIds = Partial<Record<DashboardSection, readonly string[]>>;

/** 一处变化：什么类型（word）、哪件事（title）、一句说明。 */
export interface Change {
  section: DashboardSection;
  id: string;
  word: string;
  title: string;
  detail: string | null;
  at: string | null;
  projectId: string | null;
  taskId: string | null;
}

/** 两份数据之间新出现、或有实质变化的条目。没变的节是同一个数组（见 mergeResponse），直接跳过。 */
export function changedItems(before: DashboardLists, after: DashboardLists): ItemIds {
  const out: ItemIds = {};
  for (const s of DASHBOARD_SECTIONS) {
    if (before[s] === after[s]) continue;
    const old = new Map(before[s].map((x) => [x.id, materialFacts(s, x)]));
    const ids = after[s].filter((x) => old.get(x.id) !== materialFacts(s, x)).map((x) => x.id);
    if (ids.length > 0) out[s] = ids;
  }
  return out;
}

/** 动态写成一处变化。 */
export function eventChange(e: DashboardData['events'][number]): Change {
  const word = Object.hasOwn(EVENT_KIND_LABEL, e.kind) ? EVENT_KIND_LABEL[e.kind]! : '动态';
  return { section: 'events', id: e.id, word, title: e.title, detail: e.detail, at: e.at, projectId: e.project_id, taskId: e.task_id };
}

const ENTRY_WORDS = { commitments: '承诺', agenda: '日程', actions: '代办' } as const;

/**
 * 把变过的条目合成一处一处的变化，新的在前。任务已经有对应的新动态时不再单列；项目只有自己的说法变了、
 * 底下没有别的变化时才列。数据里已经没有的条目不算。
 */
export function foldChanges(data: DashboardLists, ids: ItemIds): Change[] {
  const pick = <K extends DashboardSection>(s: K): DashboardLists[K] => {
    const want = new Set(ids[s]);
    return (want.size === 0 ? [] : (data[s] as { id: string }[]).filter((x) => want.has(x.id))) as DashboardLists[K];
  };
  const out: Change[] = pick('events').map(eventChange);
  const told = new Set(out.map((c) => c.taskId));
  for (const t of pick('tasks')) {
    if (told.has(t.id)) continue;
    out.push({ section: 'tasks', id: t.id, word: TASK_STATE_LABEL[t.state], title: t.title, detail: t.summary, at: t.updated_at, projectId: t.project_id, taskId: t.id });
  }
  for (const d of pick('decisions')) {
    out.push({ section: 'decisions', id: d.id, word: !isOpenEntry(d) ? '已了结' : d.previous_recommendation ? '建议变了' : '等你定', title: d.question ?? d.title, detail: d.summary, at: d.at, projectId: d.project_id, taskId: d.task_id });
  }
  for (const s of ['commitments', 'agenda', 'actions'] as const) {
    for (const x of pick(s)) {
      out.push({ section: s, id: x.id, word: ENTRY_WORDS[s], title: x.title, detail: x.summary, at: x.at ?? x.starts_at, projectId: x.project_id, taskId: x.task_id });
    }
  }
  const busy = new Set(out.map((c) => c.projectId));
  for (const p of pick('projects')) {
    if (busy.has(p.id)) continue;
    out.push({ section: 'projects', id: p.id, word: '项目', title: p.name, detail: p.summary, at: p.updated_at, projectId: p.id, taskId: null });
  }
  return out.sort(byAtDesc);
}
