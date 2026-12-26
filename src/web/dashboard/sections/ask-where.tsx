/** 等你定的事去哪里处理：有页面的给链接，没有的说清楚在哪里答复。任务行和待决定行共用。 */
import { Link } from 'react-router';
import type { AskTarget } from '../../../shared/dashboard/model';
import { pageHref } from '../../pages/lib/space-view';

/** 没有页面可去的事在哪里答复。 */
export const TELL_AGENT = '在和 Agent 的对话里告诉它';

/** 去处理的地方。没有页面可去时说清楚在哪里答复；网站上没有任何同意、执行的按钮。 */
export function AskWhere({ target }: { target: AskTarget | null }) {
  if (!target) return <span className="ds-tell">{TELL_AGENT}</span>;
  if (target.answered) {
    return (
      <span className="ds-tell">
        这一页你已经处理过，等 Agent 更新
        <Link to={pageHref(target.id)}>打开看看</Link>
      </span>
    );
  }
  return (
    <Link className="btn sm primary" to={pageHref(target.id)}>
      去处理
    </Link>
  );
}
