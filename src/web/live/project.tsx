/**
 * 项目控制台的小部件：看板卡片上的项目标签（阶段、环境、自动化等级）、事项页的项目信息、审批信息（动作、风险、谁去做）、
 * 项目时间线。项目信息是 Agent 本地策略的展示副本，审批信息只用来让用户看清楚批的是什么：网站上没有任何执行动作的按钮。
 * 琥珀色只给「要你本人手动做」（需要你处理）；风险高用红字，中用橙字，低用默认墨色。
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import {
  APPROVAL_ACTION_LABEL,
  APPROVAL_EXECUTOR_LABEL,
  APPROVAL_RISK_LABEL,
  AUTOMATION_LABEL,
  HARD_BOUNDARY_ACTIONS,
  type ApprovalInfo,
  type AutomationLevel,
  type ProjectInfo,
} from '../../shared/briefing/types';
import type { ProjectTimelineResponse, TimelineEventDTO, TimelineEventKind } from '../../shared/web-api';
import { api, errorMessage } from '../api';
import { pageHref } from '../pages/lib/space-view';
import { formatDateTime } from '../ui/format';
import '../styles/board.css';

/** 硬边界动作的中文名（事项页上「始终由你本人做」一行固定显示）。 */
export const HARD_BOUNDARY_TEXT = HARD_BOUNDARY_ACTIONS.map((a) => APPROVAL_ACTION_LABEL[a]).join('、');

/** 自动化等级的标签：全自动用强调色，半自动、手动用中性色。 */
export function AutomationChip({ level }: { level: AutomationLevel }) {
  return <span className={`chip pj-auto is-${level}`}>{AUTOMATION_LABEL[level]}</span>;
}

/** 看板卡片上的一行项目标签：阶段 · 环境 · 自动化等级。项目信息全空时不显示。 */
export function ProjectBadges({ project }: { project: ProjectInfo | null | undefined }) {
  if (!project) return null;
  const env = project.env.join('、');
  if (!project.phase && !env && !project.automation) return null;
  return (
    <div className="pj-badges" aria-label="项目">
      {project.phase ? (
        <span className="chip pj-phase" title="当前阶段">
          {project.phase}
        </span>
      ) : null}
      {env ? (
        <span className="chip outline pj-env" title="当前环境">
          {env}
        </span>
      ) : null}
      {project.automation ? <AutomationChip level={project.automation} /> : null}
    </div>
  );
}

/** 事项页上方的项目信息：阶段、环境、自动化等级、策略版本、自动允许的动作、始终由你本人做的动作、授权范围。 */
export function ProjectPanel({ project }: { project: ProjectInfo }) {
  return (
    <section className="lv-sec pj-panel" aria-label="项目信息">
      <div className="ov-label">项目</div>
      <dl className="pj-grid">
        <div>
          <dt>阶段</dt>
          <dd>{project.phase ?? '没写'}</dd>
        </div>
        <div>
          <dt>环境</dt>
          <dd>{project.env.length > 0 ? project.env.join('、') : '没写'}</dd>
        </div>
        <div>
          <dt>自动化等级</dt>
          <dd>{project.automation ? <AutomationChip level={project.automation} /> : '没写'}</dd>
        </div>
        {project.policyRev ? (
          <div>
            <dt>策略版本</dt>
            <dd className="mono">{project.policyRev}</dd>
          </div>
        ) : null}
      </dl>
      {project.scope ? <p className="pj-scope">{project.scope}</p> : null}
      {project.allowed.length > 0 ? (
        <div className="pj-list">
          <span className="lv-k">Agent 可以自己做</span>
          <ul>
            {project.allowed.map((a, i) => (
              <li key={i}>{a}</li>
            ))}
          </ul>
        </div>
      ) : null}
      <div className="pj-list is-manual">
        <span className="lv-k">始终由你本人做</span>
        <ul>
          {project.manual.map((a, i) => (
            <li key={i}>{a}</li>
          ))}
          <li className="pj-hard">{HARD_BOUNDARY_TEXT}</li>
        </ul>
      </div>
      <p className="pj-note">这是 Agent 本地策略的副本，网站只显示；授权和执行以 Agent 本地的记录为准。</p>
    </section>
  );
}

/** 审批的标签：动作、风险、谁去做（你手动做用琥珀色）。compact 只要动作和谁去做（看板卡片上空间小）。 */
export function ApprovalChips({ approval, compact = false }: { approval: ApprovalInfo; compact?: boolean }) {
  const owner = approval.executor === 'owner';
  return (
    <span className="ap-chips">
      <span className={`chip ap-action${approval.hardBoundary ? ' is-hard' : ''}`} title={approval.hardBoundary ? '硬边界动作：只能由你本人做' : undefined}>
        {APPROVAL_ACTION_LABEL[approval.action]}
      </span>
      {!compact && approval.risk ? <span className={`chip ap-risk is-${approval.risk}`}>{APPROVAL_RISK_LABEL[approval.risk]}</span> : null}
      <span className={`chip ap-exec${owner ? ' is-owner' : ''}`}>{APPROVAL_EXECUTOR_LABEL[approval.executor]}</span>
    </span>
  );
}

/** 批阅页的审批条：概要卡上方一行说清楚批的是什么动作、对什么做、同意后谁去做。网站不执行任何动作。 */
export function ApprovalBar({ approval }: { approval: ApprovalInfo }) {
  const owner = approval.executor === 'owner';
  return (
    <aside className={`ap-bar${owner ? ' is-owner' : ''}`} aria-label="审批">
      <div className="ib-top">
        <span className="ib-k">审批</span>
        <ApprovalChips approval={approval} />
      </div>
      {approval.target ? <p className="ap-target">{approval.target}</p> : null}
      <p className="ap-sub">
        {owner
          ? '同意只表示你确认了：这一步由你本人手动做，Agent 不会执行。'
          : '你同意后由 Agent 去做；网站本身不执行任何动作，Agent 取走结论后照它办。'}
      </p>
    </aside>
  );
}

/** 时间线每种记录在小圆点上的状态（和 ```timeline 图块同一套颜色）。 */
const KIND_STATE: Partial<Record<TimelineEventKind, 'done' | 'current' | 'problem'>> = {
  state_change: 'current',
  project_change: 'current',
  review_submitted: 'done',
  review_collected: 'done',
};

const KIND_LABEL: Record<TimelineEventKind, string> = {
  item_version: '事项',
  state_change: '状态',
  project_change: '项目',
  progress: '进展',
  page_published: '发来',
  review_batch: '先交',
  review_submitted: '结论',
  review_collected: '取走',
  page_archived: '归档',
};

function TimelineRow({ event }: { event: TimelineEventDTO }) {
  const state = KIND_STATE[event.kind];
  return (
    <li className={`pt-item k-${event.kind}${state ? ` st-${state}` : ''}`}>
      <time className="pt-time" dateTime={event.at}>
        {formatDateTime(event.at)}
      </time>
      <span className="pt-dot" aria-hidden="true" />
      <div className="pt-body">
        <div className="pt-title">
          <span className="pt-kind">{KIND_LABEL[event.kind]}</span>
          {event.page ? <Link to={pageHref(event.page.id)}>{event.title}</Link> : <span>{event.title}</span>}
          {event.approval ? <ApprovalChips approval={event.approval} compact /> : null}
        </div>
        {event.detail ? <p className="pt-detail">{event.detail}</p> : null}
        {event.links && event.links.length > 0 ? (
          <div className="pt-links">
            {event.links.map((l, i) => (
              <a key={i} href={l.url} target="_blank" rel="noreferrer noopener">
                {l.label ?? new URL(l.url).host}
              </a>
            ))}
          </div>
        ) : null}
      </div>
    </li>
  );
}

/** 时间线接口的地址。 */
export function timelinePath(pageId: string, before?: string | null): string {
  const q = before ? `?before=${encodeURIComponent(before)}` : '';
  return `/api/web/pages/${encodeURIComponent(pageId)}/timeline${q}`;
}

/** 列表部分（数据已经取回）：给静态渲染和测试用。 */
export function TimelineList({ events }: { events: TimelineEventDTO[] }) {
  if (events.length === 0) return <p className="lv-none">还没有记录。</p>;
  return (
    <ol className="pt-list">
      {events.map((e) => (
        <TimelineRow key={e.id} event={e} />
      ))}
    </ol>
  );
}

/**
 * 事项页的项目时间线：新的在前，先取 50 条，「看更早的」再取。refreshKey 变了（Agent 刚更新过、回到前台）就从头重取。
 */
export function ProjectTimeline({ pageId, refreshKey }: { pageId: string; refreshKey: string }) {
  const [events, setEvents] = useState<TimelineEventDTO[] | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const load = useCallback(
    async (before: string | null) => {
      setBusy(true);
      try {
        const r = await api<ProjectTimelineResponse>('GET', timelinePath(pageId, before));
        if (!alive.current) return;
        setEvents((prev) => (before && prev ? [...prev, ...r.events] : r.events));
        setCursor(r.nextCursor);
        setError(null);
      } catch (err) {
        if (alive.current) setError(errorMessage(err));
      } finally {
        if (alive.current) setBusy(false);
      }
    },
    [pageId],
  );

  useEffect(() => {
    void load(null);
  }, [load, refreshKey]);

  return (
    <section className="lv-related pt" aria-label="项目时间线" id="timeline">
      <h2 className="lv-h">项目时间线</h2>
      {events ? <TimelineList events={events} /> : error ? null : <p className="lv-none">正在加载…</p>}
      {error ? (
        <p className="lv-none" role="alert">
          时间线没取到：{error}{' '}
          <button type="button" className="btn sm ghost" onClick={() => void load(null)}>
            重试
          </button>
        </p>
      ) : null}
      {cursor && events ? (
        <button type="button" className="btn sm pt-more" disabled={busy} onClick={() => void load(cursor)}>
          看更早的
        </button>
      ) : null}
    </section>
  );
}
