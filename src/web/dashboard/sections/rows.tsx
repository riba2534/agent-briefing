/**
 * 工作台各块共用的行：动态、日程、承诺、材料，以及筛选条、收起的一段、「再看几条」。任务行在 task-rows.tsx，等你定的在 ask-rows.tsx。
 * 同类内容在哪一块都用同一个组件；宽窄由所在的容器决定（容器查询），放在主栏还是侧栏都能排。
 */
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { deadlinesOf, homeProject, ownerProject, pageRef, projectKey, type ProjectModel } from '../../../shared/dashboard/model';
import { bjClock, bjDateTime, bjDayLabel, bjDayParts } from '../../../shared/dashboard/time';
import { entryWord, EVENT_KIND_LABEL, isOpenEntry, type DashboardEntry, type DashboardEvent } from '../../../shared/dashboard/types';
import { EVENTS_QUERY_MAX } from '../../../shared/dashboard/web';
import { IconCaretRight, IconSearch } from '../../components/icons';
import { TypeTag } from '../../ui/StatusChip';
import { eventChange } from '../changes';
import { useDashboard } from '../context';
import { Links, PageLink, Time, UnreadMark } from '../parts';
import type { EventFeed } from './feed';
import { DeadlineMarks } from './task-mark';
import { groupByDay, NO_OWNER, taskName, type AgendaSlot, type Material } from './lib';
import '../../styles/dashboard-sections.css';

/* ---------------- 小部件 ---------------- */

/** 名称 + 内容的一行，没有内容不显示。 */
export function Fact({ label, className, children }: { label: string; className?: string; children: ReactNode }) {
  if (children === null || children === undefined || children === '') return null;
  return (
    <div className={`ds-fact${className ? ` ${className}` : ''}`}>
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

/** 收起的一段：标题写明有几条。open 只决定一开始（和条件变化时）展不展开，之后由人点。 */
export function Fold({ label, count, open = false, children }: { label: string; count: number; open?: boolean; children: ReactNode }) {
  if (count === 0) return null;
  return (
    <details className="ds-fold" open={open}>
      <summary>
        <IconCaretRight className="ds-caret" />
        {label}
        <span className="n">{count}</span>
      </summary>
      <div className="ds-fold-body">{children}</div>
    </details>
  );
}

/** 每次再看几条。 */
const MORE_STEP = 30;

/** 一列内容，先显示 first 条，剩下的点一下再看。 */
export function More<T>({ items, first, row }: { items: readonly T[]; first: number; row: (item: T) => ReactNode }) {
  const [shown, setShown] = useState(first);
  const rest = items.length - shown;
  return (
    <>
      <ul className="ds-list">{items.slice(0, shown).map(row)}</ul>
      {rest > 0 ? (
        <button type="button" className="btn sm ds-more" onClick={() => setShown(shown + MORE_STEP)}>
          再看 {Math.min(MORE_STEP, rest)} 条
          {rest > MORE_STEP ? <span className="n">还有 {rest} 条</span> : null}
        </button>
      ) : null}
    </>
  );
}

/** 一块里按项目分出来的一组：项目名链接到详情，旁边写有几件。 */
export function ProjectGroup({ project: p, count, stage = false, children }: { project: ProjectModel; count: string; stage?: boolean; children: ReactNode }) {
  const { href } = useDashboard();
  return (
    <section className="ds-group" aria-label={p.name}>
      <header className="ds-group-head">
        <h3>
          <Link to={href({ project: projectKey(p.id) })}>{p.name}</Link>
        </h3>
        {stage && p.project?.stage ? <span className="chip">{p.project.stage}</span> : null}
        <span className="ds-quiet">{count}</span>
      </header>
      {children}
    </section>
  );
}

/** 一天的标题：「今天 12 月 26 日 周六」「12 月 28 日 周一」。 */
export function DayName({ day }: { day: string }) {
  const { word, date } = bjDayParts(day, useDashboard().now);
  return (
    <>
      {word ?? date}
      {word ? <span className="ds-quiet">{date}</span> : null}
    </>
  );
}

/** 项目名，点了看这个项目的详情。 */
export function ProjectName({ id }: { id: string | null }) {
  const { model, href } = useDashboard();
  const name = id === null ? '独立事项' : (model.byId.get(id)?.name ?? id);
  return (
    <Link className="ds-project" to={href({ project: projectKey(id) })}>
      {name}
    </Link>
  );
}

/* ---------------- 筛选条 ---------------- */

/** 输入停这么久再查。 */
const SEARCH_PAUSE_MS = 300;

/** 搜索框：停一会儿才写进地址；中文输入法选字的过程中不查。 */
export function SearchBox({ label, value, onChange }: { label: string; value: string; onChange: (q: string) => void }) {
  const [text, setText] = useState(value);
  const [composing, setComposing] = useState(false);
  const sent = useRef(value);
  const send = useRef(onChange);
  send.current = onChange;

  // 地址里的 q 从别处变了（清除筛选、浏览器后退）：跟着变。自己刚写进去的不算，免得盖掉正在输入的字
  useEffect(() => {
    if (value === sent.current) return;
    sent.current = value;
    setText(value);
  }, [value]);

  useEffect(() => {
    const q = text.trim();
    if (composing || q === sent.current) return;
    const t = window.setTimeout(() => {
      sent.current = q;
      send.current(q);
    }, SEARCH_PAUSE_MS);
    return () => window.clearTimeout(t);
  }, [text, composing]);

  return (
    <label className="ds-search">
      <IconSearch />
      <input
        type="search"
        className="input"
        aria-label={label}
        placeholder={label}
        maxLength={EVENTS_QUERY_MAX}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onCompositionStart={() => setComposing(true)}
        onCompositionEnd={() => setComposing(false)}
      />
    </label>
  );
}

/** 下拉筛选。现在选着的值不在选项里（对应的内容已经没有了）时照样列出来。 */
export function Pick({ label, all, value, options, onChange }: { label: string; all: string; value: string | null; options: readonly { value: string; label: string }[]; onChange: (v: string | null) => void }) {
  const known = value === null || options.some((o) => o.value === value);
  return (
    <select className="input ds-pick" aria-label={label} value={value ?? ''} onChange={(e) => onChange(e.target.value || null)}>
      <option value="">{all}</option>
      {options.map((o) => (
        <option key={o.value} value={o.value}>
          {o.label}
        </option>
      ))}
      {known ? null : <option value={value}>{value}（现在没有）</option>}
    </select>
  );
}

export function ProjectPick({ value, onChange }: { value: string | null; onChange: (v: string | null) => void }) {
  const { model } = useDashboard();
  return <Pick label="按项目筛选" all="全部项目" value={value} options={model.projects.map((p) => ({ value: projectKey(p.id), label: p.name }))} onChange={onChange} />;
}

export interface Choice {
  value: string | null;
  label: string;
  count?: number;
}

/** 一排可选的条件，选中的那个是深色。 */
export function Choices({ label, value, options, onChange }: { label: string; value: string | null; options: readonly Choice[]; onChange: (v: string | null) => void }) {
  return (
    <div className="ds-choices" role="group" aria-label={label}>
      {options.map((o) => (
        <button key={o.value ?? ''} type="button" className="ds-choice" aria-pressed={o.value === value} onClick={() => onChange(o.value)}>
          {o.label}
          {o.count === undefined ? null : <span className="n">{o.count}</span>}
        </button>
      ))}
    </div>
  );
}

/** 筛选没有结果：说清楚按什么找的，给「清除筛选」。 */
export function NoMatch({ what, by, onClear }: { what: string; by: readonly (string | null)[]; onClear: () => void }) {
  return (
    <p className="db-nothing ds-nomatch" role="status">
      没有符合条件的{what}：{by.filter(Boolean).join('、')}。
      <button type="button" className="link-btn" onClick={onClear}>
        清除筛选
      </button>
    </p>
  );
}

/* ---------------- 动态 ---------------- */

function EventRow({ event: e, refs, showProject }: { event: DashboardEvent; refs: EventFeed['refs']; showProject: boolean }) {
  const { model, href } = useDashboard();
  const task = e.task_id === null ? undefined : model.tasks.get(e.task_id);
  const project = ownerProject(e, model.byId);
  return (
    <li className={`ds-event${Object.hasOwn(EVENT_KIND_LABEL, e.kind) ? ` k-${e.kind}` : ''}`} data-event={e.id}>
      <time className="ds-clock" dateTime={e.at} title={`${bjDateTime(e.at)}（北京时间）`}>
        {bjClock(e.at)}
      </time>
      <span className="ds-dot" aria-hidden="true" />
      <div className="ds-main">
        <p className="ds-title">
          <span className="ds-kind">{eventChange(e).word}</span>
          {e.title}
          <UnreadMark section="events" id={e.id} />
        </p>
        {e.detail ? <p className="ds-text">{e.detail}</p> : null}
      </div>
      {(showProject && project !== null) || task || e.links.length + e.evidence.length > 0 ? (
        <div className="ds-meta">
          {showProject && project !== null ? <ProjectName id={project} /> : null}
          {task ? (
            <Link className="ds-of" to={href({ view: 'tasks', task: task.id })}>
              {taskName(task, model)}
            </Link>
          ) : null}
          <Links links={[...e.evidence, ...e.links]} refs={refs} />
        </div>
      ) : null}
    </li>
  );
}

/** 按天分组的动态，新的在前。refs 用来解析它们提到的页面；divider 是「上次看到这里」画在第几条前面。 */
export function EventDays({ events, refs, divider = null, showProject = true }: { events: readonly DashboardEvent[]; refs: EventFeed['refs']; divider?: number | null; showProject?: boolean }) {
  const { state, now } = useDashboard();
  const mark = divider === null ? null : events[divider]?.id;
  const line = (
    <p className="ds-divider" role="separator" aria-label="上次看到这里">
      <span>
        上次看到这里
        {state.read ? (
          <>
            {' · '}
            <Time at={state.read.at} />
          </>
        ) : null}
      </span>
    </p>
  );
  return (
    <div className="ds-days">
      {groupByDay(events).map(({ day, items }) => {
        const cut = items.findIndex((e) => e.id === mark);
        const list = (part: DashboardEvent[]) => (
          <ol className="ds-events">
            {part.map((e) => (
              <EventRow key={e.id} event={e} refs={refs} showProject={showProject} />
            ))}
          </ol>
        );
        return (
          <section key={day} className="ds-day" aria-label={bjDayLabel(day, now)}>
            {cut === 0 ? line : null}
            <h3 className="ds-day-name">
              <DayName day={day} />
            </h3>
            <div>
              {cut > 0 ? (
                <>
                  {list(items.slice(0, cut))}
                  {line}
                  {list(items.slice(cut))}
                </>
              ) : (
                list(items)
              )}
            </div>
          </section>
        );
      })}
    </div>
  );
}

/** 动态下面的一行：正在查、没取到（可以重试）、看更早的、到底了。 */
export function FeedFoot({ feed }: { feed: EventFeed }) {
  if (feed.error) {
    return (
      <p className="db-nothing ds-foot" role="alert">
        更早的动态没取到：{feed.error.text}
        <button type="button" className="btn sm" onClick={feed.retry}>
          重试
        </button>
      </p>
    );
  }
  if (feed.searching) {
    return (
      <p className="db-nothing ds-foot" role="status">
        正在查全部历史…
      </p>
    );
  }
  if (feed.hasMore) {
    return (
      <button type="button" className="btn sm ds-more" disabled={feed.loadingMore} onClick={feed.loadMore}>
        {feed.loadingMore ? '正在加载…' : '看更早的'}
      </button>
    );
  }
  return <p className="db-nothing ds-foot">没有更早的了。</p>;
}

/* ---------------- 日程、承诺 ---------------- */

/** 条目的状态词；没写、或者就是待处理时不显示。 */
export function StateWord({ entry }: { entry: DashboardEntry }) {
  if (entry.state === null || (isOpenEntry(entry) && entryWord(entry.state) === '待处理')) return null;
  return <span className="chip">{entryWord(entry.state)}</span>;
}

export function AgendaRow({ slot, showProject = true, withDay = false }: { slot: AgendaSlot; showProject?: boolean; withDay?: boolean }) {
  const { model, now } = useDashboard();
  const e = slot.entry;
  const project = homeProject(e, model);
  const day = withDay && slot.day && !slot.dated ? `${bjDayLabel(slot.day, now)} ` : '';
  return (
    <li className={`ds-slot${slot.over ? ' is-over' : ''}`} data-agenda={e.id}>
      <p className="ds-slot-when">
        {`${day}${slot.when}` || '没写时间'}
        {slot.running ? <span className="chip rec">进行中</span> : null}
      </p>
      <div className="ds-main">
        <p className="ds-title">
          {e.title}
          <StateWord entry={e} />
          <UnreadMark section="agenda" id={e.id} />
        </p>
        {e.summary ? <p className="ds-text">{e.summary}</p> : null}
        {(showProject && project !== null) || e.links.length + e.evidence.length > 0 ? (
          <div className="ds-meta">
            {showProject && project !== null ? <ProjectName id={project} /> : null}
            <Links links={[...e.links, ...e.evidence]} />
          </div>
        ) : null}
      </div>
    </li>
  );
}

export function CommitmentRow({ entry: c, showProject = true }: { entry: DashboardEntry; showProject?: boolean }) {
  const { model } = useDashboard();
  const open = isOpenEntry(c);
  const project = homeProject(c, model);
  const deadlines = deadlinesOf(c);
  return (
    <li className={`ds-slot${open ? '' : ' is-over'}`} data-commitment={c.id}>
      <p className="ds-slot-when">
        {open ? deadlines.length > 0 ? <DeadlineMarks deadlines={deadlines} /> : <span className="ds-quiet">没写截止</span> : <StateWord entry={c} />}
      </p>
      <div className="ds-main">
        <p className="ds-title">
          {c.title}
          {open ? <StateWord entry={c} /> : null}
          <UnreadMark section="commitments" id={c.id} />
        </p>
        {c.summary ? <p className="ds-text">{c.summary}</p> : null}
        {open && c.next ? (
          <p className="ds-text">
            <span className="db-k">下一步</span>
            {c.next}
          </p>
        ) : null}
        <div className="ds-meta">
          {c.actor ? <span>{c.actor}承诺的</span> : null}
          {showProject && project !== null ? <ProjectName id={project} /> : null}
          <Links links={[...c.links, ...c.evidence]} />
        </div>
      </div>
    </li>
  );
}

/* ---------------- 材料 ---------------- */

/** 一份材料：名称、在哪个网站、出自哪里。 */
export function MaterialRow({ material: m }: { material: Material }) {
  const { state } = useDashboard();
  const { link } = m;
  const inner = link.page !== null || link.url === null;
  const ref = pageRef(state.refs, link.page);
  const where = inner ? (ref ? '本空间的页面' : '页面不在这个空间，打不开') : new URL(link.url!).host;
  const from = m.from.slice(0, 2).join('、') + (m.from.length > 2 ? ` 等 ${m.from.length} 处` : '');
  return (
    <li className="ds-material">
      <p className="ds-title ds-material-name">
        {inner ? (
          <PageLink page={link.page}>{link.label}</PageLink>
        ) : (
          <a href={link.url!} target="_blank" rel="noreferrer noopener">
            {link.label}
          </a>
        )}
        {ref ? <TypeTag type={ref.type} /> : null}
      </p>
      <p className="ds-material-from" title={m.from.join('\n')}>
        {from}
      </p>
      <p className="ds-material-at">
        <span>{where}</span>
        <Time at={m.at} />
      </p>
    </li>
  );
}

export function MaterialList({ materials }: { materials: readonly Material[] }) {
  return <More items={materials} first={8} row={(m) => <MaterialRow key={m.key} material={m} />} />;
}

/** 执行者在筛选里的名字。 */
export const ownerLabel = (owner: string): string => (owner === NO_OWNER ? '没写谁在做' : owner);
