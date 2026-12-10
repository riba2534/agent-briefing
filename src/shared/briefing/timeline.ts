/**
 * ```timeline 代码块：先后发生了什么。YAML 列表，每项 { time, title, detail, state }，按书写顺序从上往下显示
 * （src/web/review/blocks/Timeline.tsx）。写错只给 invalid_timeline 警告，这一块按普通代码块显示。
 */
import type { Code } from 'mdast';
import { blockFailer, readEnum, readText, warnUnknownFields } from './block-fields';
import { FLOW_NODE_STATES } from './flow';
import type { IssueCollector } from './issues';
import type { TimelineItem } from './types';
import { entriesOf, parseYaml } from './yaml';

export const TIMELINE_MAX_ITEMS = 40;
export const TIMELINE_TIME_MAX = 24;
export const TIMELINE_TITLE_MAX = 60;
export const TIMELINE_DETAIL_MAX = 200;

const ITEM_FIELDS = ['time', 'title', 'detail', 'state'];

const SHAPE_HINT = [
  '写成列表，每项 { time, title, detail, state }：',
  '```timeline',
  '- { time: 12-05 14:00, title: 发现告警, state: done }',
  '- { time: 12-05 15:30, title: 回滚上一版, detail: 错误率回到 0.1%, state: done }',
  '- { time: 现在, title: 排查根因, state: current }',
  '```',
].join('\n');

/** lang 为 timeline 的代码块（不区分大小写）。 */
export function isTimelineCode(node: Code): boolean {
  return node.lang?.toLowerCase() === 'timeline';
}

/** 解析一个顶层的 ```timeline 块；写错时给警告、返回 null。 */
export function parseTimeline(code: Code, issues: IssueCollector): TimelineItem[] | null {
  const fenceLine = code.position?.start.line ?? 1;
  const { fail, failed } = blockFailer(issues, 'invalid_timeline', 'timeline');
  const parsed = parseYaml(code.value, fenceLine + 1);
  if (!parsed.ok) {
    fail(`时间线的 YAML 写法有误：${parsed.message}`, parsed.line, undefined, `值里有「: 」「#」时用引号包起来。${SHAPE_HINT}`);
    return null;
  }
  const root = parsed.root;
  if (root === null || root.kind !== 'seq' || root.items.length === 0) {
    fail(root === null || root.kind === 'seq' ? `第 ${fenceLine} 行的时间线是空的` : '时间线要写成列表，每项以「- 」开头', root?.line ?? fenceLine, undefined, SHAPE_HINT);
    return null;
  }
  if (root.items.length > TIMELINE_MAX_ITEMS) {
    fail(`时间线最多 ${TIMELINE_MAX_ITEMS} 项，现在有 ${root.items.length} 项`, root.items[TIMELINE_MAX_ITEMS]!.line, undefined, '只留关键的节点，细碎的过程放进折叠块（> [!DETAILS]）');
    return null;
  }
  const items: TimelineItem[] = [];
  root.items.forEach((item, i) => {
    const nth = `时间线第 ${i + 1} 项`;
    if (item.kind !== 'map') {
      fail(`${nth}要写成 { time, title, detail, state }`, item.line, undefined, SHAPE_HINT);
      return;
    }
    warnUnknownFields(item, ITEM_FIELDS, nth, 'timeline', issues);
    const f = entriesOf(item);
    const time = readText(f.get('time')?.value, `${nth}的 time`, 'time', TIMELINE_TIME_MAX, fail, { hint: 'time 写一个短的时间点，例如 12-05 14:00、第 2 周、现在；有冒号和空格时不用加引号' });
    if (time === null) fail(`${nth}缺少 time`, item.line, 'time', 'time 写一个短的时间点，例如 12-05、第 2 周、现在');
    const title = readText(f.get('title')?.value, `${nth}的 title`, 'title', TIMELINE_TITLE_MAX, fail);
    if (title === null) fail(`${nth}缺少 title`, item.line, 'title', 'title 一句话写这时发生了什么');
    const detail = readText(f.get('detail')?.value, `${nth}的 detail`, 'detail', TIMELINE_DETAIL_MAX, fail, { multiline: true });
    const state = readEnum(f.get('state')?.value, FLOW_NODE_STATES, `${nth}的 state`, 'state', fail);
    if (time && title && detail !== undefined && state !== undefined) items.push({ time, title, detail, state });
  });
  return failed() ? null : items;
}
