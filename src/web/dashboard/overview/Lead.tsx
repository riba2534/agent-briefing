/** 概览最上面：几件等你定、几件在做、几件受阻一句话，受阻的是哪个项目，和等你定的事。 */
import { Fragment, useState } from 'react';
import { Link } from 'react-router';
import { askDeadlines, brokenSources, type Ask, type KindedDeadline, type ProjectModel } from '../../../shared/dashboard/model';
import { IconCaretDown, IconSparkle } from '../../components/icons';
import { ApprovalChips } from '../../live/project';
import { MarkLabel, StatusMark } from '../../ui/StatusChip';
import { useDashboard } from '../context';
import { Block, DeadlineMark, Nothing, UnreadMark } from '../parts';
import { askHref, askTitle, projectHref } from './ask';

/** 等你定的不超过这么多件时直接摊开；手机上收着，但都列出来。 */
const NEEDS_FEW = 2;
/** 再多就压成一行一件，列这么多件；手机上只列最急的一件（dashboard.css）。 */
const NEEDS_SHOWN = 3;
/** 受阻的项目点名这么多个；手机上少一个（dashboard.css）。 */
const STUCK_SHOWN = 3;

/** 几件等你定、几件在做、几件受阻。为 0 的不强调：前两样说一句「没有」，后两样不提。 */
export function Lead() {
  const { state, model, href } = useDashboard();
  const { needsYou, active, blocked, waiting } = model.totals;
  const needs = model.asks.map(({ ask, project }) => ({ key: `${ask.kind}:${ask.id}`, ask, project, due: askDeadlines(ask, model.tasks)[0] ?? null }));
  const few = needs.length <= NEEDS_FEW;
  // 看过的记下来，true 是开着：刷新后来了更急的，正在看的这一件还列着，也不会自己收起。只有一两件时都算看过，手机以外摊着就是开着
  const [kept, setKept] = useState<Readonly<Record<string, boolean>>>({});
  const spread = few && !isPhone();
  const missed = few ? needs.filter((n) => (spread ? kept[n.key] !== true : !(n.key in kept))) : [];
  if (missed.length > 0) setKept({ ...kept, ...Object.fromEntries(missed.map((n) => [n.key, spread])) });
  const listed = needs.filter((n, i) => i < NEEDS_SHOWN || n.key in kept);
  const more = needs.length - listed.length;
  const morePhone = needs.length - listed.filter((n, i) => i === 0 || n.key in kept).length;
  const unsure = brokenSources(state.data, 'decisions').length > 0 || state.fallback.decisions !== undefined;
  const say = (n: number, text: string, view: 'decisions' | 'tasks' | 'schedule') => (
    <Link to={href({ view })} className="db-say">
      <b>{n}</b> 件{text}
    </Link>
  );
  const parts = [
    needsYou > 0 ? (
      <span className="db-say-needs">
        <StatusMark kind="needs" />
        {say(needsYou, '等你定', 'decisions')}
      </span>
    ) : (
      <span className="db-say-none">没有等你定的事</span>
    ),
    active > 0 ? say(active, '在做', 'tasks') : <span className="db-say-none">没有正在做的</span>,
    blocked > 0 ? say(blocked, '受阻', 'tasks') : null,
    waiting > 0 ? say(waiting, '在等', 'schedule') : null,
  ].filter((x) => x !== null);
  return (
    <section className="db-lead plate-soft" aria-label="现在怎样">
      <div className="db-lead-top">
        <p className="db-says">
          {parts.map((x, i) => (
            <Fragment key={i}>
              {i > 0 ? <span className="db-say-sep">，</span> : null}
              {x}
            </Fragment>
          ))}
        </p>
        <Stuck />
      </div>
      {needs.length > 0 || unsure ? (
        <Block title="等你定的事" sections={['decisions']} className="db-needs">
          {needs.length > 0 ? (
            <ul className="paper">
              {listed.map(({ key, ask, project, due }) => (
                <NeedRow
                  key={key}
                  ask={ask}
                  project={project}
                  due={due}
                  className={`${few ? ' is-few' : kept[key] ? '' : ' is-line'}${key in kept ? ' is-kept' : ''}`}
                  open={kept[key] === true}
                  onToggle={() => setKept((was) => ({ ...was, [key]: !was[key] }))}
                />
              ))}
              {more > 0 ? (
                <li className="db-more db-more-needs">
                  <Link to={href({ view: 'decisions' })}>还有 {more} 件等你定，看全部</Link>
                </li>
              ) : null}
              {morePhone > 0 ? (
                <li className="db-more db-more-phone">
                  <Link to={href({ view: 'decisions' })}>还有 {morePhone} 件等你定，看全部</Link>
                </li>
              ) : null}
            </ul>
          ) : (
            <Nothing>目前没有看到等你定的事。</Nothing>
          )}
        </Block>
      ) : null}
    </section>
  );
}

/** 等你定的按手机排（都收着）的宽度，和 dashboard.css 里的 744px 一致。 */
const isPhone = () => typeof window === 'undefined' || window.matchMedia('(max-width: 743px)').matches;

/** 受阻的是哪几个项目：它们的卡片不一定在首屏，在这里点名。 */
function Stuck() {
  const { model, href } = useDashboard();
  const stuck = model.projects.filter((p) => p.groups.blocked.length > 0);
  if (stuck.length === 0) return null;
  return (
    <p className="db-stuck">
      <MarkLabel kind="conflict">受阻</MarkLabel>
      {stuck.slice(0, STUCK_SHOWN).map((p) => (
        <Link key={p.id} to={projectHref(href, p.id)} title={p.name}>
          {p.name}
        </Link>
      ))}
      {stuck.length >= STUCK_SHOWN ? <span className="db-stuck-n">等 {stuck.length} 个项目</span> : null}
    </p>
  );
}

/**
 * 等你定的一件事：待决定、等你的任务、还没批的方案三种来源，样子一样。
 * 收起时只有项目、标题、截止；建议、影响、说明点一下展开。只有一两件时手机以外一直摊开（is-few），多了才压成一行（is-line）。
 */
function NeedRow({ ask, project, due, className, open, onToggle }: { ask: Ask; project: ProjectModel; due: KindedDeadline | null; className: string; open: boolean; onToggle: () => void }) {
  const { href } = useDashboard();
  const to = askHref(ask, href);
  const entry = ask.kind === 'decision' ? ask.entry : null;
  const summary = entry ? entry.summary : ask.kind === 'task' ? (ask.task.summary ?? ask.task.next) : null;
  const approval = ask.kind === 'plan' ? ask.plan.approval : null;
  const advice = Boolean(entry?.recommendation || entry?.impact);
  // 点开也没有更多可看的（只有标题和去处）：手机以外不给展开按钮
  const bare = !summary && !advice && !approval && to !== null;
  const label = open ? '收起' : advice ? '建议和影响' : '详情';
  return (
    <li className={`db-need${className}${open ? ' is-open' : ''}${bare ? ' is-bare' : ''}`}>
      <div className="db-need-main">
        <p className="db-need-from">
          <Link to={projectHref(href, project.id)}>{project.name}</Link>
          {/* 手机上收起时整行都是展开，项目名不当链接 */}
          <span className="db-need-project">{project.name}</span>
          {due ? <DeadlineMark deadline={due} /> : null}
          {ask.kind === 'plan' ? null : <UnreadMark section={ask.kind === 'decision' ? 'decisions' : 'tasks'} id={ask.id} />}
        </p>
        <h3>{askTitle(ask)}</h3>
        {summary ? <p className="db-need-sum">{summary}</p> : null}
      </div>
      <div className="db-need-advice">
        {entry?.recommendation ? (
          <p className="db-need-rec">
            <span className="db-rec-k">
              <IconSparkle />
              建议
            </span>
            {entry.recommendation}
          </p>
        ) : null}
        {entry?.impact ? (
          <p className="db-need-impact">
            <span className="db-k">影响</span>
            {entry.impact}
          </p>
        ) : null}
        {approval ? <ApprovalChips approval={approval} /> : null}
      </div>
      <div className="db-need-go">
        {to ? (
          <Link className={ask.target ? 'btn sm primary' : 'btn sm'} to={to}>
            {ask.target ? '去处理' : '看这件事'}
          </Link>
        ) : (
          <span className="faint">在和 Agent 的对话里告诉它</span>
        )}
      </div>
      <button type="button" className="db-need-toggle" aria-expanded={open} aria-label={`${label}：${askTitle(ask)}`} onClick={onToggle}>
        <span>{label}</span>
        <IconCaretDown />
      </button>
    </li>
  );
}
