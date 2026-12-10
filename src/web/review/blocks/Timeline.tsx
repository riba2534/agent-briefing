/**
 * ```timeline 渲染成竖排的时间线：时间、状态记号（和链路图的节点同一套）、标题、说明。
 * 宽的时候时间在左边一列，窄的时候时间在标题上方（blocks.css 的容器查询）。是普通文字，可以选字批注；
 * 记号和读屏用的状态文字不算进引文。
 */
import type { TimelineItem } from '../../../shared/briefing/types';
import { NO_QUOTE_ATTR } from '../dom-text';
import { NODE_STATE_LABEL, StateMark } from './Flow';

const nq = { [NO_QUOTE_ATTR]: '' };

export function Timeline({ items }: { items: TimelineItem[] }) {
  return (
    <div className="viz tl" role="list">
      {items.map((it, i) => (
        <div key={i} role="listitem" className={`tl-item st-${it.state ?? 'plain'}`}>
          <div className="tl-time">{it.time}</div>
          <div className="tl-rail" aria-hidden="true" {...nq}>
            <svg className="tl-dot" width={14} height={14} viewBox="0 0 14 14" focusable="false">
              {it.state ? <StateMark state={it.state} x={7} y={7} /> : <circle className="tl-plain" cx={7} cy={7} r={3.5} />}
            </svg>
          </div>
          <div className="tl-body">
            <div className="tl-title">
              {it.title}
              {it.state ? (
                <span className="sr-only" {...nq}>
                  （{NODE_STATE_LABEL[it.state]}）
                </span>
              ) : null}
            </div>
            {it.detail ? <div className="tl-detail">{it.detail}</div> : null}
          </div>
        </div>
      ))}
    </div>
  );
}
