/**
 * ```flow 代码块：节点和连线的链路图。Agent 只写 YAML，网站自己排版、画 SVG（src/web/review/blocks/Flow.tsx）。
 * 写错只给 invalid_flow 警告，这一块按普通代码块显示。
 */
import type { Code } from 'mdast';
import { blockFailer, readBool, readEnum, readText, shortText, warnUnknownFields } from './block-fields';
import type { IssueCollector } from './issues';
import type { FlowEdge, FlowEdgeState, FlowNode, FlowNodeState, FlowSpec } from './types';
import { entriesOf, isEmptyValue, parseYaml } from './yaml';

export const FLOW_NODE_STATES: readonly FlowNodeState[] = ['done', 'current', 'todo', 'problem'];
export const FLOW_EDGE_STATES: readonly FlowEdgeState[] = ['active', 'idle', 'broken'];
export const FLOW_MIN_NODES = 2;
export const FLOW_MAX_NODES = 16;
export const FLOW_MAX_EDGES = 24;
export const FLOW_TITLE_MAX = 60;
export const FLOW_ID_MAX = 40;
export const FLOW_LABEL_MAX = 30;
export const FLOW_NOTE_MAX = 60;
export const FLOW_EDGE_LABEL_MAX = 16;

const FIELDS = ['title', 'direction', 'animate', 'nodes', 'edges'];
const NODE_FIELDS = ['id', 'label', 'note', 'state'];
const EDGE_FIELDS = ['from', 'to', 'label', 'state'];

const SHAPE_HINT = [
  '最简单的写法是一条链（不写 edges 时按 nodes 的顺序连起来）：',
  '```flow',
  'nodes: [飞书消息, 摘要任务, 看板]',
  '```',
  '要标状态、分叉时写完整：',
  '```flow',
  'nodes:',
  '  - { id: src, label: 飞书消息, state: done }',
  '  - { id: job, label: 摘要任务, state: current, note: 每 4 小时 }',
  '  - { id: board, label: 看板, state: todo }',
  'edges:',
  '  - { from: src, to: job, state: active }',
  '  - { from: job, to: board, label: 发布 }',
  '```',
].join('\n');

/** lang 为 flow 的代码块（不区分大小写）。 */
export function isFlowCode(node: Code): boolean {
  return node.lang?.toLowerCase() === 'flow';
}

/** 解析一个顶层的 ```flow 块；写错时给警告、返回 null。 */
export function parseFlow(code: Code, issues: IssueCollector): FlowSpec | null {
  const fenceLine = code.position?.start.line ?? 1;
  const { fail, failed } = blockFailer(issues, 'invalid_flow', 'flow');
  const parsed = parseYaml(code.value, fenceLine + 1);
  if (!parsed.ok) {
    fail(`链路图的 YAML 写法有误：${parsed.message}`, parsed.line, undefined, `值里有「: 」「#」时用引号包起来。${SHAPE_HINT}`);
    return null;
  }
  const root = parsed.root;
  if (root === null || root.kind !== 'map') {
    fail(root === null ? `第 ${fenceLine} 行的链路图是空的` : '链路图要写成「字段: 值」的形式，至少有 nodes', root?.line ?? fenceLine, undefined, SHAPE_HINT);
    return null;
  }
  warnUnknownFields(root, FIELDS, '链路图', 'flow', issues);
  const f = entriesOf(root);
  const title = readText(f.get('title')?.value, '链路图的 title', 'title', FLOW_TITLE_MAX, fail);
  const direction = readEnum(f.get('direction')?.value, ['right', 'down'] as const, '链路图的 direction', 'direction', fail);
  const animate = readBool(f.get('animate')?.value, '链路图的 animate', 'animate', true, fail);

  const nodesValue = f.get('nodes')?.value;
  if (!nodesValue || isEmptyValue(nodesValue) || nodesValue.kind !== 'seq') {
    fail(nodesValue && !isEmptyValue(nodesValue) ? '链路图的 nodes 要写成列表' : '链路图缺少 nodes', nodesValue?.line ?? root.line, 'nodes', SHAPE_HINT);
    return null;
  }
  if (nodesValue.items.length < FLOW_MIN_NODES) {
    fail(`链路图至少要有 ${FLOW_MIN_NODES} 个节点`, nodesValue.line, 'nodes', '只有一件事时直接写成正文');
    return null;
  }
  if (nodesValue.items.length > FLOW_MAX_NODES) {
    fail(`链路图最多 ${FLOW_MAX_NODES} 个节点，现在有 ${nodesValue.items.length} 个`, nodesValue.items[FLOW_MAX_NODES]!.line, 'nodes', '把细节合并成几个大的环节，或者拆成几张图');
    return null;
  }

  const nodes: FlowNode[] = [];
  const idLine = new Map<string, number>();
  nodesValue.items.forEach((item, i) => {
    const nth = `链路图的第 ${i + 1} 个节点`;
    // 简写：节点只写一个名称，id 和 label 都是它
    if (item.kind === 'scalar') {
      const label = readText(item, nth, 'nodes', FLOW_LABEL_MAX, fail);
      if (label === null) fail(`${nth}是空的`, item.line, 'nodes', SHAPE_HINT);
      if (label && registerId(label, item.line, nth)) nodes.push({ id: label, label, note: null, state: null });
      return;
    }
    if (item.kind !== 'map') {
      fail(`${nth}要写成名称，或者 { id, label, note, state }`, item.line, 'nodes', SHAPE_HINT);
      return;
    }
    warnUnknownFields(item, NODE_FIELDS, nth, 'flow', issues);
    const nf = entriesOf(item);
    const id = readText(nf.get('id')?.value, `${nth}的 id`, 'id', FLOW_ID_MAX, fail);
    if (id === null) fail(`${nth}缺少 id`, item.line, 'id', '每个节点写一个 id，edges 的 from、to 用它');
    const label = readText(nf.get('label')?.value, `${nth}的 label`, 'label', FLOW_LABEL_MAX, fail);
    const note = readText(nf.get('note')?.value, `${nth}的 note`, 'note', FLOW_NOTE_MAX, fail);
    const state = readEnum(nf.get('state')?.value, FLOW_NODE_STATES, `${nth}的 state`, 'state', fail);
    // id 写对了就先记下（别的字段写错时，连线里引用它不再多报一条「不是任何一个节点的 id」）
    if (id && registerId(id, item.line, nth) && label !== undefined && note !== undefined && state !== undefined) {
      nodes.push({ id, label: label ?? id, note, state });
    }
  });

  function registerId(id: string, line: number, nth: string): boolean {
    const prev = idLine.get(id);
    if (prev !== undefined) {
      fail(`${nth}的 id「${shortText(id)}」和第 ${prev} 行的重复了`, line, 'id', '每个节点的 id 不能重复');
      return false;
    }
    idLine.set(id, line);
    return true;
  }

  const edgesValue = f.get('edges')?.value;
  const edges: FlowEdge[] = [];
  if (!edgesValue || isEmptyValue(edgesValue)) {
    // 没写 edges：按 nodes 的顺序串成一条链
    for (let i = 1; i < nodes.length; i++) edges.push({ from: nodes[i - 1]!.id, to: nodes[i]!.id, label: null, state: null });
  } else if (edgesValue.kind !== 'seq') {
    fail('链路图的 edges 要写成列表，每项 { from, to, label, state }', edgesValue.line, 'edges', SHAPE_HINT);
  } else if (edgesValue.items.length > FLOW_MAX_EDGES) {
    fail(`链路图最多 ${FLOW_MAX_EDGES} 条连线，现在有 ${edgesValue.items.length} 条`, edgesValue.items[FLOW_MAX_EDGES]!.line, 'edges', '把细节合并成几个大的环节，或者拆成几张图');
  } else {
    const pairs = new Map<string, number>();
    edgesValue.items.forEach((item, i) => {
      const nth = `链路图的第 ${i + 1} 条连线`;
      if (item.kind !== 'map') {
        fail(`${nth}要写成 { from, to, label, state }`, item.line, 'edges', SHAPE_HINT);
        return;
      }
      warnUnknownFields(item, EDGE_FIELDS, nth, 'flow', issues);
      const ef = entriesOf(item);
      const end = (field: 'from' | 'to') => {
        const id = readText(ef.get(field)?.value, `${nth}的 ${field}`, field, FLOW_ID_MAX, fail);
        if (id === null) fail(`${nth}缺少 ${field}`, item.line, field, `${field} 写节点的 id`);
        if (id && !idLine.has(id)) {
          fail(`${nth}的 ${field}「${shortText(id)}」不是任何一个节点的 id`, item.line, field, `${field} 要写 nodes 里某个节点的 id（不是 label）`);
          return undefined;
        }
        return id ?? undefined;
      };
      const from = end('from');
      const to = end('to');
      const label = readText(ef.get('label')?.value, `${nth}的 label`, 'label', FLOW_EDGE_LABEL_MAX, fail);
      const state = readEnum(ef.get('state')?.value, FLOW_EDGE_STATES, `${nth}的 state`, 'state', fail);
      if (!from || !to || label === undefined || state === undefined) return;
      if (from === to) {
        fail(`${nth}从「${shortText(from)}」连回它自己`, item.line, 'to', '自己连自己画不出来：在这个节点的 note 里写「循环处理」一类的说明');
        return;
      }
      const key = `${from}\u0000${to}`;
      const prev = pairs.get(key);
      if (prev !== undefined) {
        fail(`${nth}和第 ${prev} 行的连线重复了（都是「${shortText(from)}」到「${shortText(to)}」）`, item.line, 'edges', '两个节点之间同一个方向只画一条线，要说明的写进 label');
        return;
      }
      pairs.set(key, item.line);
      edges.push({ from, to, label, state });
    });
  }

  if (failed() || title === undefined || direction === undefined || animate === undefined) return null;
  return { title, direction: direction ?? 'right', animate, nodes, edges };
}
