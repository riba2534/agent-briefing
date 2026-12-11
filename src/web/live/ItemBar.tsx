/**
 * 批阅页的事项条：这份方案、汇报用 item 挂在某件事项上时，在概要卡上方用一行说清楚是哪件事、到哪一步、现状，
 * 并给「看这件事的梳理」的入口。背景和现状写在事项页里，批阅页不重复。
 * 事项已被机主归档时写「已归档」，不显示状态和阶段（不再像一件还在进行的事），现状写成「归档前」的。
 */
import { Link } from 'react-router';
import type { LiveCardDTO } from '../../shared/web-api';
import { pageHref } from '../pages/lib/space-view';
import { StatusChip } from '../ui/StatusChip';
import { StateLabel, stageText } from './parts';
import '../styles/board.css';

export function ItemBar({ card }: { card: LiveCardDTO }) {
  return (
    <aside className={`item-bar${card.archived ? ' is-archived' : ''}`} aria-label="这份页面属于哪件事">
      <div className="ib-top">
        <span className="ib-k">这件事</span>
        <span className="ib-title">{card.title || '（无标题）'}</span>
        {card.archived ? <StatusChip status="archived" /> : card.state ? <StateLabel state={card.state} /> : null}
        {!card.archived && card.stage && card.stage.steps.length > 0 ? <span className="ib-stage">{stageText(card.stage)}</span> : null}
      </div>
      {card.summary ? (
        <p className="ib-summary">
          {card.archived ? <span className="ib-k">归档前</span> : null}
          {card.summary}
        </p>
      ) : null}
      <Link className="ib-link" to={pageHref(card.id)}>
        看这件事的梳理
      </Link>
    </aside>
  );
}
