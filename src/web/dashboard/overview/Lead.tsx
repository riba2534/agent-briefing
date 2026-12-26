/** 概览最上面：几件等你定、几件在做、几件受阻一句话，受阻的是哪个项目，和等你定的事。 */
import { Fragment, useState } from 'react';
import { Link } from 'react-router';
import { askDeadlines, askKey, brokenSources, type DashboardModel } from '../../../shared/dashboard/model';
import { dueLabel } from '../../../shared/dashboard/time';
import { MarkLabel, StatusMark } from '../../ui/StatusChip';
import { useDashboard } from '../context';
import { Block, Nothing } from '../parts';
import { AskCard, type AskDepth } from '../sections/ask-card';
import { projectHref } from './ask';

/** 等你定的不超过这么多件时直接摊开，长的限行数；手机上收着，但都列出来。 */
const NEEDS_FEW = 2;
/** 再多就压成一行一件，列这么多件；手机上只列最急的一件（dashboard-asks.css）。 */
const NEEDS_SHOWN = 3;
/** 受阻的项目点名这么多个；手机上少一个（dashboard.css）。 */
const STUCK_SHOWN = 3;

/** 几件等你定、几件在做、几件受阻。为 0 的不强调：前两样说一句「没有」，后两样不提。 */
export function Lead() {
  const { state, model, href } = useDashboard();
  const { needsYou, active, blocked, waiting } = model.totals;
  const needs = model.asks.map((x) => ({ ...x, key: askKey(x.ask) }));
  const few = needs.length <= NEEDS_FEW;
  // 看过的记下来，连着开到哪一层：刷新后来了更急的，正在看的这一件还列着，也不会自己收起。只有一两件时都算看过，手机以外摊着就是开着
  const [kept, setKept] = useState<Readonly<Record<string, AskDepth>>>({});
  const depthOf = (key: string): AskDepth => kept[key] ?? 'line';
  const spread = few && !isPhone();
  const missed = few ? needs.filter((n) => (spread ? depthOf(n.key) === 'line' : !(n.key in kept))) : [];
  if (missed.length > 0) setKept({ ...kept, ...Object.fromEntries(missed.map((n) => [n.key, spread ? 'brief' : 'line'])) });
  // 只有一两件时收起也只收到摊开的样子；件数多时收成一行
  const isExpanded = (depth: AskDepth) => (few ? depth === 'full' : depth !== 'line');
  const toggle = (key: string) => setKept((was) => ({ ...was, [key]: !isExpanded(was[key] ?? 'line') ? 'full' : few && !isPhone() ? 'brief' : 'line' }));
  const listed = needs.filter((n, i) => i < NEEDS_SHOWN || n.key in kept);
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
              {listed.map(({ key, ask, project }) => (
                <AskCard
                  key={key}
                  ask={ask}
                  project={project}
                  depth={depthOf(key)}
                  expanded={isExpanded(depthOf(key))}
                  onToggle={() => toggle(key)}
                  className={`${!few && depthOf(key) === 'line' ? ' is-line' : ''}${key in kept ? ' is-kept' : ''}`}
                />
              ))}
              <Rest className="db-more-needs" asks={needs.filter((n) => !listed.includes(n))} />
              <Rest className="db-more-phone" asks={needs.filter((n, i) => i > 0 && !(n.key in kept))} />
            </ul>
          ) : (
            <Nothing>目前没有看到等你定的事。</Nothing>
          )}
        </Block>
      ) : null}
    </section>
  );
}

/** 等你定的按手机排（都收着）的宽度，和 dashboard-asks.css 里的 744px 一致。 */
const isPhone = () => typeof window === 'undefined' || window.matchMedia('(max-width: 743px)').matches;

/** 没列出来的还有几件：其中几件有截止，已逾期、快到期的点名件数，颜色和截止一样，免得藏在后面没人看见。估的时间过了不算逾期，另说。 */
function Rest({ asks, className }: { asks: DashboardModel['asks']; className: string }) {
  const { model, now, href } = useDashboard();
  if (asks.length === 0) return null;
  const dues = asks.map(({ ask }) => askDeadlines(ask, model.tasks).map((d) => ({ ...dueLabel(d, now), guess: d.estimated === true }))).filter((d) => d.length > 0);
  const kinds = dues.map((d) => (d.some((x) => x.overdue && !x.guess) ? 'over' : d.some((x) => x.overdue) ? 'past' : d.some((x) => x.soon) ? 'soon' : null));
  const [over, past, soon] = (['over', 'past', 'soon'] as const).map((k) => kinds.filter((x) => x === k).length) as [number, number, number];
  const urgent = [over > 0 ? <b className="db-due over">{over} 件已逾期</b> : null, past > 0 ? <b className="db-due soon">{past} 件已过预计的时间</b> : null, soon > 0 ? <b className="db-due soon">{soon} 件快到期</b> : null].filter((x) => x !== null);
  return (
    <li className={`db-more ${className}`}>
      <Link to={href({ view: 'decisions' })}>
        还有 {asks.length} 件等你定
        {dues.length > 0 ? `，其中 ${dues.length} 件有截止` : null}
        {urgent.map((x, i) => (
          <Fragment key={i}>
            {i === 0 ? '（' : '、'}
            {x}
          </Fragment>
        ))}
        {urgent.length > 0 ? '）' : null}，看全部
      </Link>
    </li>
  );
}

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
      {stuck.length >= STUCK_SHOWN ? <span>等 {stuck.length} 个项目</span> : null}
    </p>
  );
}
