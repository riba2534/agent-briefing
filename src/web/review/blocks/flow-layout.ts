/**
 * 链路图的排版（纯计算，和 React 无关）：分层画法的简化版。
 *
 * 1. 找出回头的边：从没有入边的节点开始按书写顺序深度优先走，指回正在走的路上的节点的边算回头的边，单独画在外侧的通道里；
 * 2. 其余的边组成无环图，按最长路径分层（只有出边的节点往后挪到紧挨着它的下游），跨好几层的边在中间每层放一个占位点；
 * 3. 每层里按上下游的平均位置排几遍顺序，减少交叉；
 * 4. 按方向算坐标：right 每层一列、down 每层一行。right 放不下（每个节点不到 100 像素宽）时改成 down。
 *
 * 节点里的文字按估算的宽度折行（measure.ts），节点高度随行数变。上限是 16 个节点、24 条边，全部算法都是小规模的平方级。
 */
import type { FlowEdge, FlowNode, FlowSpec } from '../../../shared/briefing/types';
import { textWidth, wrapText } from './measure';

export const LABEL_FS = 13;
export const NOTE_FS = 12;
const LABEL_LH = 18;
const NOTE_LH = 16;
const PAD_X = 12;
const PAD_Y = 10;
/** 状态记号占的宽度（记号 + 间隔）。 */
export const MARK_W = 15;
export const ARROW = 7;
/** right 方向每个节点至少这么宽，不够就改成 down。 */
const MIN_RIGHT_W = 100;
const MAX_RIGHT_W = 168;
const MIN_DOWN_W = 88;
const MAX_DOWN_W = 240;
/** 回头的边走的通道之间的距离。 */
const LANE = 16;

export interface FlowBox {
  node: FlowNode;
  x: number;
  y: number;
  w: number;
  h: number;
  lines: string[];
  noteLines: string[];
}

export interface FlowLink {
  edge: FlowEdge;
  /** 线的路径（不含箭头）。 */
  d: string;
  /** 箭头（实心三角形）的路径。 */
  arrow: string;
  /** 标注的位置（线的中段）。 */
  mid: { x: number; y: number };
  /** 「断了」的记号放的位置（离起点三成处，避开标注）。 */
  cut: { x: number; y: number };
  /** 回头的边。 */
  back: boolean;
}

export interface FlowLayout {
  dir: 'right' | 'down';
  width: number;
  height: number;
  boxes: FlowBox[];
  links: FlowLink[];
}

interface Vertex {
  /** 真实节点的下标；占位点为 -1。 */
  node: number;
  layer: number;
}

interface Graph {
  vertices: Vertex[];
  /** 每层里的顶点（按排好的顺序）。 */
  layers: number[][];
  /** 每条不回头的边经过的顶点：起点、占位点……、终点。回头的边为 null。 */
  chains: (number[] | null)[];
  back: Set<number>;
}

/** 分层、加占位点、排序。 */
export function buildGraph(spec: FlowSpec): Graph {
  const N = spec.nodes.length;
  const idx = new Map(spec.nodes.map((n, i) => [n.id, i]));
  const ends = spec.edges.map((e) => [idx.get(e.from)!, idx.get(e.to)!] as const);
  const out: number[][] = Array.from({ length: N }, () => []);
  const indeg = new Array<number>(N).fill(0);
  ends.forEach(([u, v], k) => {
    out[u]!.push(k);
    indeg[v]!++;
  });

  // 1. 回头的边：先从没有入边的节点出发，再补上剩下的（整个是环时从第一个节点出发）
  const back = new Set<number>();
  const state = new Array<number>(N).fill(0);
  const dfs = (u: number) => {
    state[u] = 1;
    for (const k of out[u]!) {
      const v = ends[k]![1];
      if (state[v] === 1) back.add(k);
      else if (state[v] === 0) dfs(v);
    }
    state[u] = 2;
  };
  for (let i = 0; i < N; i++) if (indeg[i] === 0 && state[i] === 0) dfs(i);
  for (let i = 0; i < N; i++) if (state[i] === 0) dfs(i);

  // 2. 最长路径分层（按拓扑顺序，同时可以出发的按书写顺序）
  const fwd = ends.map((e, k) => (back.has(k) ? null : e));
  const preds: number[][] = Array.from({ length: N }, () => []);
  const succs: number[][] = Array.from({ length: N }, () => []);
  for (const e of fwd) {
    if (!e) continue;
    succs[e[0]]!.push(e[1]);
    preds[e[1]]!.push(e[0]);
  }
  const remaining = preds.map((p) => p.length);
  const topo: number[] = [];
  const ready = spec.nodes.map((_, i) => i).filter((i) => remaining[i] === 0);
  while (ready.length) {
    const u = ready.shift()!;
    topo.push(u);
    for (const v of succs[u]!) if (--remaining[v]! === 0) ready.push(v);
  }
  const layer = new Array<number>(N).fill(0);
  for (const u of topo) for (const v of succs[u]!) layer[v] = Math.max(layer[v]!, layer[u]! + 1);
  // 只有出边的节点挪到紧挨着下游的那一层，免得拉出一条跨好几层的长线
  for (const u of [...topo].reverse()) {
    if (preds[u]!.length === 0 && succs[u]!.length > 0) layer[u] = Math.min(...succs[u]!.map((v) => layer[v]!)) - 1;
  }

  // 3. 跨层的边加占位点
  const vertices: Vertex[] = spec.nodes.map((_, i) => ({ node: i, layer: layer[i]! }));
  const chains = fwd.map((e) => {
    if (!e) return null;
    const [u, v] = e;
    const chain = [u];
    for (let l = layer[u]! + 1; l < layer[v]!; l++) {
      vertices.push({ node: -1, layer: l });
      chain.push(vertices.length - 1);
    }
    chain.push(v);
    return chain;
  });
  const depth = Math.max(...vertices.map((v) => v.layer)) + 1;
  const layers: number[][] = Array.from({ length: depth }, () => []);
  vertices.forEach((v, i) => layers[v.layer]!.push(i));

  // 4. 按上下游的平均位置排序，上下各扫三遍
  const up: number[][] = vertices.map(() => []);
  const down: number[][] = vertices.map(() => []);
  for (const c of chains) {
    if (!c) continue;
    for (let k = 1; k < c.length; k++) {
      down[c[k - 1]!]!.push(c[k]!);
      up[c[k]!]!.push(c[k - 1]!);
    }
  }
  const pos = new Array<number>(vertices.length).fill(0);
  const index = () => layers.forEach((l) => l.forEach((v, i) => (pos[v] = i)));
  index();
  const sweep = (l: number, nb: number[][]) => {
    const bary = (v: number) => (nb[v]!.length ? nb[v]!.reduce((a, u) => a + pos[u]!, 0) / nb[v]!.length : pos[v]!);
    const keyed = layers[l]!.map((v) => ({ v, b: bary(v) }));
    keyed.sort((a, b) => a.b - b.b);
    layers[l] = keyed.map((k) => k.v);
    layers[l]!.forEach((v, i) => (pos[v] = i));
  };
  for (let round = 0; round < 3; round++) {
    for (let l = 1; l < depth; l++) sweep(l, up);
    for (let l = depth - 2; l >= 0; l--) sweep(l, down);
  }
  return { vertices, layers, chains, back };
}

/** 节点里的文字按宽度 w 折行，算出高度。 */
function sizeBox(node: FlowNode, w: number): { lines: string[]; noteLines: string[]; h: number } {
  const inner = w - PAD_X * 2;
  const lines = wrapText(node.label, inner - (node.state ? MARK_W : 0), LABEL_FS, 3);
  const noteLines = node.note ? wrapText(node.note, inner, NOTE_FS, 2) : [];
  const h = PAD_Y * 2 + lines.length * LABEL_LH + (noteLines.length ? 3 + noteLines.length * NOTE_LH : 0);
  return { lines, noteLines, h };
}

const f = (n: number) => Number(n.toFixed(1));

/** 三次贝塞尔曲线在 t 处的点。 */
function cubicAt(p0: number, p1: number, p2: number, p3: number, t: number): number {
  const s = 1 - t;
  return s * s * s * p0 + 3 * s * s * t * p1 + 3 * s * t * t * p2 + t * t * t * p3;
}

/** 排版。avail 是能用的宽度（像素）；结果比 avail 宽时由渲染端按比例缩小。 */
export function layoutFlow(spec: FlowSpec, avail: number): FlowLayout {
  const g = buildGraph(spec);
  const depth = g.layers.length;
  // 每两层之间的距离：放得下这一段上的标注
  const labelGap = new Array<number>(Math.max(0, depth - 1)).fill(0);
  spec.edges.forEach((e, k) => {
    const c = g.chains[k];
    if (!c || !e.label) return;
    const l = g.vertices[c[0]!]!.layer;
    labelGap[l] = Math.max(labelGap[l]!, textWidth(e.label, NOTE_FS) + 24);
  });
  const rightGaps = labelGap.map((w) => Math.max(44, Math.min(w, 160)));
  const rightW = (avail - rightGaps.reduce((a, b) => a + b, 0)) / depth;
  const dir = spec.direction === 'down' || rightW < MIN_RIGHT_W ? 'down' : 'right';
  return dir === 'right' ? layoutRight(spec, g, Math.min(MAX_RIGHT_W, rightW), rightGaps) : layoutDown(spec, g, avail, labelGap.some((w) => w > 0));
}

function layoutRight(spec: FlowSpec, g: Graph, nodeW: number, gaps: number[]): FlowLayout {
  const sized = spec.nodes.map((n) => sizeBox(n, nodeW));
  const vh = (v: number) => (g.vertices[v]!.node < 0 ? 8 : sized[g.vertices[v]!.node]!.h);
  const colH = g.layers.map((l) => l.reduce((a, v, i) => a + vh(v) + (i ? 18 : 0), 0));
  const contentH = Math.max(...colH);
  const colX: number[] = [];
  let x = 0;
  g.layers.forEach((_, l) => {
    colX.push(x);
    x += nodeW + (gaps[l] ?? 0);
  });
  const width = x;
  const vy = new Array<number>(g.vertices.length).fill(0);
  g.layers.forEach((l, li) => {
    let y = (contentH - colH[li]!) / 2;
    for (const v of l) {
      vy[v] = y;
      y += vh(v) + 18;
    }
  });
  const boxes = spec.nodes.map((node, i) => ({ node, x: colX[g.vertices[i]!.layer]!, y: vy[i]!, w: nodeW, ...sized[i]! }));
  const cy = (v: number) => vy[v]! + vh(v) / 2;
  const vx = (v: number) => colX[g.vertices[v]!.layer]!;

  const links: FlowLink[] = [];
  let lanes = 0;
  const backLabel = spec.edges.some((e, k) => g.back.has(k) && e.label);
  const laneGap = backLabel ? 22 : LANE;
  spec.edges.forEach((edge, k) => {
    const c = g.chains[k];
    if (c) {
      let d = `M${f(vx(c[0]!) + nodeW)},${f(cy(c[0]!))}`;
      let mid = { x: 0, y: 0 };
      let cut = { x: 0, y: 0 };
      for (let s = 1; s < c.length; s++) {
        const x1 = vx(c[s - 1]!) + nodeW;
        const y1 = cy(c[s - 1]!);
        const last = s === c.length - 1;
        const x2 = vx(c[s]!) - (last ? ARROW : 0);
        const y2 = cy(c[s]!);
        const dx = (x2 - x1) / 2;
        d += `C${f(x1 + dx)},${f(y1)} ${f(x2 - dx)},${f(y2)} ${f(x2)},${f(y2)}`;
        if (!last) d += `H${f(x2 + nodeW)}`;
        if (s === 1) {
          mid = { x: (x1 + x2) / 2, y: (y1 + y2) / 2 };
          cut = { x: cubicAt(x1, x1 + dx, x2 - dx, x2, 0.3), y: cubicAt(y1, y1, y2, y2, 0.3) };
        }
      }
      const tx = vx(c.at(-1)!);
      const ty = cy(c.at(-1)!);
      links.push({ edge, d, arrow: `M${f(tx)},${f(ty)}l${-ARROW},-4.2v8.4Z`, mid, cut, back: false });
      return;
    }
    // 回头的边：从下面绕回去，每条一个通道
    const s = boxes[spec.nodes.findIndex((n) => n.id === edge.from)]!;
    const t = boxes[spec.nodes.findIndex((n) => n.id === edge.to)]!;
    const laneY = contentH + 16 + lanes * laneGap;
    lanes++;
    const sx = s.x + s.w / 2 + 6;
    const tx = t.x + t.w / 2 - 6;
    const r = Math.min(8, Math.abs(sx - tx) / 2);
    const dir = sx >= tx ? -1 : 1;
    const d = `M${f(sx)},${f(s.y + s.h)}V${f(laneY - r)}Q${f(sx)},${f(laneY)} ${f(sx + dir * r)},${f(laneY)}H${f(tx - dir * r)}Q${f(tx)},${f(laneY)} ${f(tx)},${f(laneY - r)}V${f(t.y + t.h + ARROW)}`;
    links.push({
      edge,
      d,
      arrow: `M${f(tx)},${f(t.y + t.h)}l-4.2,${ARROW}h8.4Z`,
      mid: { x: (sx + tx) / 2, y: laneY },
      cut: { x: sx, y: (s.y + s.h + laneY) / 2 },
      back: true,
    });
  });
  const height = contentH + (lanes ? 16 + (lanes - 1) * laneGap + (backLabel ? 12 : 4) : 0);
  return { dir: 'right', width, height, boxes, links };
}

function layoutDown(spec: FlowSpec, g: Graph, avail: number, labeled: boolean): FlowLayout {
  const backCount = g.back.size;
  // 回头的边的标注压在右边的通道上：最右边的通道外面还要留出半个标注宽
  const labelHalf = Math.max(0, ...spec.edges.map((e, k) => (g.back.has(k) && e.label ? (textWidth(e.label, NOTE_FS) + 12) / 2 : 0)));
  const laneOut = Math.max(4, labelHalf);
  const laneSpace = backCount ? 16 + (backCount - 1) * LANE + laneOut : 0;
  const GAP_X = 20;
  const DUMMY_W = 12;
  // 节点宽度：最挤的那一层放得下
  let nodeW = MAX_DOWN_W;
  for (const l of g.layers) {
    const real = l.filter((v) => g.vertices[v]!.node >= 0).length;
    const dummies = l.length - real;
    if (!real) continue;
    const w = (avail - laneSpace - (l.length - 1) * GAP_X - dummies * DUMMY_W) / real;
    nodeW = Math.min(nodeW, w);
  }
  nodeW = Math.max(MIN_DOWN_W, Math.floor(nodeW));
  const sized = spec.nodes.map((n) => sizeBox(n, nodeW));
  const vw = (v: number) => (g.vertices[v]!.node < 0 ? DUMMY_W : nodeW);
  const vh = (v: number) => (g.vertices[v]!.node < 0 ? 0 : sized[g.vertices[v]!.node]!.h);
  const rowW = g.layers.map((l) => l.reduce((a, v, i) => a + vw(v) + (i ? GAP_X : 0), 0));
  const contentW = Math.max(...rowW);
  const gapY = labeled ? 46 : 34;
  const rowTop: number[] = [];
  const rowH = g.layers.map((l) => Math.max(0, ...l.map(vh)));
  let y = 0;
  rowH.forEach((h) => {
    rowTop.push(y);
    y += h + gapY;
  });
  const contentH = y - gapY;
  const vx = new Array<number>(g.vertices.length).fill(0);
  g.layers.forEach((l, li) => {
    let x = (contentW - rowW[li]!) / 2;
    for (const v of l) {
      vx[v] = x;
      x += vw(v) + GAP_X;
    }
  });
  const top = (v: number) => rowTop[g.vertices[v]!.layer]! + (rowH[g.vertices[v]!.layer]! - vh(v)) / 2;
  const boxes = spec.nodes.map((node, i) => ({ node, x: vx[i]!, y: top(i), w: nodeW, ...sized[i]! }));
  const cx = (v: number) => vx[v]! + vw(v) / 2;

  const links: FlowLink[] = [];
  let lanes = 0;
  spec.edges.forEach((edge, k) => {
    const c = g.chains[k];
    if (c) {
      const first = c[0]!;
      let d = `M${f(cx(first))},${f(top(first) + vh(first))}`;
      let mid = { x: 0, y: 0 };
      let cut = { x: 0, y: 0 };
      for (let s = 1; s < c.length; s++) {
        const a = c[s - 1]!;
        const b = c[s]!;
        const x1 = cx(a);
        const y1 = g.vertices[a]!.node < 0 ? rowTop[g.vertices[a]!.layer]! + rowH[g.vertices[a]!.layer]! : top(a) + vh(a);
        const last = s === c.length - 1;
        const x2 = cx(b);
        const y2 = (g.vertices[b]!.node < 0 ? rowTop[g.vertices[b]!.layer]! : top(b)) - (last ? ARROW : 0);
        const dy = (y2 - y1) / 2;
        d += `${s > 1 ? `V${f(y1)}` : ''}C${f(x1)},${f(y1 + dy)} ${f(x2)},${f(y2 - dy)} ${f(x2)},${f(y2)}`;
        if (s === 1) {
          mid = { x: (x1 + x2) / 2, y: (y1 + y2) / 2 };
          cut = { x: cubicAt(x1, x1, x2, x2, 0.3), y: cubicAt(y1, y1 + dy, y2 - dy, y2, 0.3) };
        }
      }
      const last = c.at(-1)!;
      links.push({ edge, d, arrow: `M${f(cx(last))},${f(top(last))}l-4.2,${-ARROW}h8.4Z`, mid, cut, back: false });
      return;
    }
    // 回头的边：从右边绕回去
    const s = boxes[spec.nodes.findIndex((n) => n.id === edge.from)]!;
    const t = boxes[spec.nodes.findIndex((n) => n.id === edge.to)]!;
    const laneX = contentW + 16 + lanes * LANE;
    lanes++;
    const sy = s.y + s.h / 2 + 5;
    const ty = t.y + t.h / 2 - 5;
    const r = Math.min(8, Math.abs(sy - ty) / 2);
    const dir = sy >= ty ? -1 : 1;
    const d = `M${f(s.x + s.w)},${f(sy)}H${f(laneX - r)}Q${f(laneX)},${f(sy)} ${f(laneX)},${f(sy + dir * r)}V${f(ty - dir * r)}Q${f(laneX)},${f(ty)} ${f(laneX - r)},${f(ty)}H${f(t.x + t.w + ARROW)}`;
    links.push({
      edge,
      d,
      arrow: `M${f(t.x + t.w)},${f(ty)}l${ARROW},-4.2v8.4Z`,
      mid: { x: laneX, y: (sy + ty) / 2 },
      cut: { x: laneX, y: sy + (ty - sy) * 0.22 },
      back: true,
    });
  });
  const width = contentW + (lanes ? 16 + (lanes - 1) * LANE + laneOut : 0);
  return { dir: 'down', width, height: contentH, boxes, links };
}
