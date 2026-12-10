/**
 * ```flow 渲染成链路图：React 画的 SVG（排版见 flow-layout.ts），窄屏放不下时自动改成从上往下。
 * 节点的状态用形状不同的记号区分（不只靠颜色），图下面列出用到的记号；连线 active 时有沿箭头流动的点（blocks.css 的 @keyframes，
 * 系统设了减少动态效果时不动）。整块不参与选字批注（data-nq），读屏软件读隐藏的文字说明。
 */
import { useMemo, type ReactNode } from 'react';
import type { FlowEdgeState, FlowNodeState, FlowSpec } from '../../../shared/briefing/types';
import { NO_QUOTE_ATTR } from '../dom-text';
import { layoutFlow, MARK_W, NOTE_FS } from './flow-layout';
import { textWidth, useWidth } from './measure';

const nq = { [NO_QUOTE_ATTR]: '' };

export const NODE_STATE_LABEL: Record<FlowNodeState, string> = { done: '完成', current: '进行中', todo: '未开始', problem: '有问题' };
export const EDGE_STATE_LABEL: Record<FlowEdgeState, string> = { active: '流动中', idle: '空闲', broken: '中断' };

export function Flow({ spec }: { spec: FlowSpec }) {
  const [ref, width] = useWidth<HTMLDivElement>(640);
  const layout = useMemo(() => layoutFlow(spec, Math.max(width, 200)), [spec, width]);
  const pad = 2;
  const W = Math.ceil(layout.width) + pad * 2;
  const H = Math.ceil(layout.height) + pad * 2;
  const nodeStates = (['done', 'current', 'todo', 'problem'] as const).filter((s) => spec.nodes.some((n) => n.state === s));
  const edgeStates = (['active', 'idle', 'broken'] as const).filter((s) => spec.edges.some((e) => e.state === s));
  const byId = new Map(spec.nodes.map((n) => [n.id, n]));
  return (
    <figure className={`viz flow is-${layout.dir}${spec.animate ? ' is-animated' : ''}`} data-dir={layout.dir} {...nq}>
      {spec.title ? <figcaption className="viz-title">{spec.title}</figcaption> : null}
      <div ref={ref} className="viz-canvas">
        <svg className="viz-svg" width={W} height={H} viewBox={`${-pad} ${-pad} ${W} ${H}`} aria-hidden="true" focusable="false">
          {layout.links.map((l, i) => (
            <g key={i} className={`flow-edge e-${l.edge.state ?? 'plain'}`}>
              <path className="flow-line" d={l.d} />
              {l.edge.state === 'active' && spec.animate ? <path className="flow-dots" d={l.d} /> : null}
              <path className="flow-arrow" d={l.arrow} />
              {l.edge.state === 'broken' ? <CutMark x={l.cut.x} y={l.cut.y} /> : null}
            </g>
          ))}
          {layout.links.map((l, i) => (l.edge.label ? <EdgeLabel key={i} x={l.mid.x} y={l.mid.y} text={l.edge.label} /> : null))}
          {layout.boxes.map((b) => (
            <g key={b.node.id} className={`flow-node n-${b.node.state ?? 'plain'}`} transform={`translate(${b.x},${b.y})`}>
              <rect className="flow-box" width={b.w} height={b.h} rx={10} />
              {b.node.state ? <StateMark state={b.node.state} x={12 + 5} y={10 + 9} /> : null}
              <text className="flow-label" y={10}>
                {b.lines.map((line, k) => (
                  <tspan key={k} x={12 + (b.node.state ? MARK_W : 0)} dy={k ? 18 : 13.5}>
                    {line}
                  </tspan>
                ))}
              </text>
              {b.noteLines.length ? (
                <text className="flow-note" y={10 + b.lines.length * 18 + 3}>
                  {b.noteLines.map((line, k) => (
                    <tspan key={k} x={12} dy={k ? 16 : 12.5}>
                      {line}
                    </tspan>
                  ))}
                </text>
              ) : null}
            </g>
          ))}
        </svg>
      </div>
      {nodeStates.length || edgeStates.length ? (
        <div className="viz-legend flow-legend" aria-hidden="true">
          {nodeStates.map((s) => (
            <span key={s} className={`viz-key n-${s}`}>
              <svg className="viz-key-icon" width={12} height={12} viewBox="0 0 12 12">
                <StateMark state={s} x={6} y={6} />
              </svg>
              {NODE_STATE_LABEL[s]}
            </span>
          ))}
          {edgeStates.map((s) => (
            <span key={s} className={`viz-key flow-edge e-${s}`}>
              <svg className="viz-key-icon is-wide" width={22} height={12} viewBox="0 0 22 12">
                <path className="flow-line" d="M1,6H21" />
              </svg>
              {EDGE_STATE_LABEL[s]}
            </span>
          ))}
        </div>
      ) : null}
      <div className="sr-only">
        <div>{`链路图${spec.title ? `：${spec.title}` : ''}`}</div>
        {spec.nodes.map((n) => (
          <div key={n.id}>{`节点 ${n.label}${n.state ? `（${NODE_STATE_LABEL[n.state]}）` : ''}${n.note ? `：${n.note}` : ''}`}</div>
        ))}
        {spec.edges.map((e, i) => (
          <div key={i}>{`${byId.get(e.from)?.label ?? e.from} 到 ${byId.get(e.to)?.label ?? e.to}${describeEdge(e.label, e.state)}`}</div>
        ))}
      </div>
    </figure>
  );
}

function describeEdge(label: string | null, state: FlowEdgeState | null): string {
  const parts = [label, state ? EDGE_STATE_LABEL[state] : null].filter(Boolean);
  return parts.length ? `（${parts.join('，')}）` : '';
}

/** 节点状态的记号，(x, y) 是圆心：完成=实心圆 + 对勾，进行中=圆环 + 圆点，未开始=空心圆，有问题=实心圆 + 叹号。 */
export function StateMark({ state, x, y }: { state: FlowNodeState; x: number; y: number }): ReactNode {
  switch (state) {
    case 'done':
      return (
        <g className="flow-mark m-done" transform={`translate(${x},${y})`}>
          <circle r={5.5} />
          <path d="M-2.6,0.1l1.8,1.8l3.4,-3.6" />
        </g>
      );
    case 'current':
      return (
        <g className="flow-mark m-current" transform={`translate(${x},${y})`}>
          <circle r={4.8} />
          <circle className="dot" r={2} />
        </g>
      );
    case 'todo':
      return (
        <g className="flow-mark m-todo" transform={`translate(${x},${y})`}>
          <circle r={4.6} />
        </g>
      );
    case 'problem':
      return (
        <g className="flow-mark m-problem" transform={`translate(${x},${y})`}>
          <circle r={5.5} />
          <path d="M0,-2.7v3.1M0,2.4v0.2" />
        </g>
      );
  }
}

/** 连线上的标注：白底圆角小牌，压在线上。 */
function EdgeLabel({ x, y, text }: { x: number; y: number; text: string }) {
  const w = textWidth(text, NOTE_FS) + 12;
  return (
    <g className="flow-edge-label" transform={`translate(${x},${y})`}>
      <rect x={-w / 2} y={-10} width={w} height={20} rx={10} />
      <text y={4} textAnchor="middle">
        {text}
      </text>
    </g>
  );
}

/** 「中断」的记号：白底小圆里一个叉。 */
function CutMark({ x, y }: { x: number; y: number }) {
  return (
    <g className="flow-cut" transform={`translate(${x},${y})`}>
      <circle r={7} />
      <path d="M-2.8,-2.8l5.6,5.6M2.8,-2.8l-5.6,5.6" />
    </g>
  );
}

