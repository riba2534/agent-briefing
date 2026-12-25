/** 系统状态：来源、指标、问题和核对时间。 */
import { bjDateTime, bjRelative, elapsedText, spaced } from '../../../shared/dashboard/time';
import { DASHBOARD_SECTIONS, type DashboardSource, type HealthState } from '../../../shared/dashboard/types';
import { MarkLabel, type MarkKind } from '../../ui/StatusChip';
import { useDashboard } from '../context';
import { Block, Time } from '../parts';
import { checkData, SECTION_LABEL } from './lib';

/** 和导航条上系统状态的说法一样。 */
const STATE_TEXT: Record<HealthState, string> = { ok: '正常', warn: '有提醒', error: '有问题', unknown: '状态不明' };
const STATE_MARK: Record<HealthState, MarkKind> = { ok: 'done', warn: 'conflict', error: 'reject', unknown: 'idle' };

function HealthMark({ state }: { state: HealthState }) {
  return <MarkLabel kind={STATE_MARK[state]}>{STATE_TEXT[state]}</MarkLabel>;
}

/** 一个来源：管哪几块、上次成功是什么时候；取不到时说清那几块现在显示的是什么。 */
function SourceRow({ source: s }: { source: DashboardSource }) {
  const { state, now } = useDashboard();
  const impact = s.sections.map((x) => {
    const fb = state.fallback[x];
    return fb ? `${SECTION_LABEL[x]}用的是${spaced(bjRelative(fb.checkedAt, now))}核对的旧内容` : `${SECTION_LABEL[x]}可能不全`;
  });
  return (
    <li className="ds-source" data-source={s.id}>
      <HealthMark state={s.state} />
      <div className="ds-main">
        <p className="ds-title">{s.label}</p>
        {s.sections.length > 0 ? <p className="ds-quiet">负责{s.sections.map((x) => SECTION_LABEL[x]).join('、')}</p> : null}
        {s.detail ? <p className="ds-text">{s.detail}</p> : null}
        {s.state !== 'ok' && impact.length > 0 ? <p className="ds-text ds-late">{impact.join('；')}</p> : null}
      </div>
      <p className="ds-source-at">
        <span className="ds-quiet">上次成功 </span>
        {/* 正常的来源不单独写时间，就是整份数据的核对时间 */}
        {s.checked_at ? <Time at={s.checked_at} /> : s.state === 'ok' && state.checkedAt ? <Time at={state.checkedAt} /> : '没写'}
      </p>
    </li>
  );
}

function StatusBlock() {
  const { state, now, stale } = useDashboard();
  const { health } = state.data;
  const bad = health.sources.filter((s) => s.state !== 'ok');
  // 有问题的来源排前面
  const sources = [...bad, ...health.sources.filter((s) => s.state === 'ok')];
  return (
    <Block title="系统状态">
      <div className="ds-panel">
        <p className="ds-health">
          <HealthMark state={health.state} />
          {state.checkedAt ? (
            <span className={stale ? 'ds-late' : 'ds-quiet'} title={`${bjDateTime(state.checkedAt)}（北京时间）`}>
              {stale
                ? `已经 ${elapsedText(now.getTime() - Date.parse(state.checkedAt))}没有核对，内容可能过时`
                : `${spaced(bjRelative(state.checkedAt, now))}核对`}
            </span>
          ) : (
            <span className="ds-quiet">还没有核对过</span>
          )}
        </p>
        {health.issues.length > 0 ? (
          <ul className="ds-issues">
            {health.issues.map((x, i) => (
              <li key={i}>{x}</li>
            ))}
          </ul>
        ) : health.state === 'ok' && bad.length === 0 ? (
          <p className="ds-text">各处数据都取得到，没有发现问题。</p>
        ) : null}
      </div>
      {sources.length > 0 ? (
        <>
          <h3 className="ds-sub">数据来源</h3>
          <ul className="ds-list">
            {sources.map((s) => (
              <SourceRow key={s.id} source={s} />
            ))}
          </ul>
        </>
      ) : null}
      {health.metrics.length > 0 ? (
        <>
          <h3 className="ds-sub">指标</h3>
          <dl className="ds-metrics">
            {health.metrics.map((m, i) => (
              <div key={i}>
                <dt>{m.label}</dt>
                <dd>{m.value}</dd>
              </div>
            ))}
          </dl>
        </>
      ) : null}
    </Block>
  );
}

function CheckBlock() {
  const { state, model, stale } = useDashboard();
  // 有来源取不到、或者很久没核对时，不能说用的是最新内容
  const fresh = !stale && state.data.health.sources.every((s) => s.state === 'ok');
  const c = checkData(state.data, model);
  const old = DASHBOARD_SECTIONS.filter((s) => state.fallback[s]).map((s) => SECTION_LABEL[s]);
  const problems = [
    c.lostProject > 0 ? `有 ${c.lostProject} 条写的项目不在清单里，已放进独立事项` : null,
    c.lostTask > 0 ? `有 ${c.lostTask} 条提到的任务不在清单里，依赖和对应关系可能不全` : null,
    old.length > 0 ? `${old.join('、')}现在用的是上次取到的旧内容` : null,
  ].filter((x) => x !== null);
  return (
    <Block title="数据核对">
      <div className="ds-panel">
        <dl className="ds-metrics is-flat">
          <div>
            <dt>项目</dt>
            <dd>{c.projects}</dd>
          </div>
          <div>
            <dt>任务</dt>
            <dd>{c.tasks}</dd>
          </div>
          <div>
            <dt>{state.eventsCursor === null ? '动态' : '最近的动态'}</dt>
            <dd>{c.events}</dd>
          </div>
        </dl>
        {problems.length > 0 ? (
          <ul className="ds-issues">
            {problems.map((x) => (
              <li key={x}>{x}</li>
            ))}
          </ul>
        ) : (
          <p className="ds-text">项目和任务都对得上{fresh ? '，各块用的都是最新内容' : ''}。</p>
        )}
        {c.oldEvents > 0 ? <p className="ds-quiet">另有 {c.oldEvents} 条旧动态提到的项目或任务后来从清单里去掉了，这是正常的。</p> : null}
      </div>
    </Block>
  );
}

export function HealthView() {
  return (
    <div className="ds-view ds-split">
      <StatusBlock />
      <CheckBlock />
    </div>
  );
}
