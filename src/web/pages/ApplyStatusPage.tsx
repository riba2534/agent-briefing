import { Link, useParams } from 'react-router';
import { errorMessage, errorStatus } from '../api';
import type { InviteRequestStatusResponse } from '../../shared/web-api';
import { AuthLayout } from '../components/AuthLayout';
import { useApiGet, usePageTitle } from '../components/hooks';
import { Loading } from '../components/EmptyState';
import { Groove } from '../components/KeyCreated';
import { MarkLabel } from '../ui/StatusChip';
import { formatDateTime } from '../ui/format';
import { inviteExpiryText, registerPath, requestStatusView } from './lib/apply';
import '../styles/app.css';

/** 申请人的专属查询链接（/apply/:token）：待处理 / 已通过（邀请码 + 去注册）/ 未通过。 */
export default function ApplyStatusPage() {
  usePageTitle('申请进度');
  const { token = '' } = useParams();
  const res = useApiGet<InviteRequestStatusResponse>(`/api/web/invite-requests/status/${encodeURIComponent(token)}`);

  if (res.loading) return <Loading block text="正在查询申请…" />;
  if (res.error && errorStatus(res.error) === 404) {
    return (
      <AuthLayout
        title={
          <>
            <span>找不到</span>
            <span>这条申请。</span>
          </>
        }
        lead="链接可能不对，或者申请已被删除。"
      >
        <div className="auth-acts">
          <Link to="/apply" className="btn primary lg">
            去申请邀请码
          </Link>
          <Link to="/login" className="btn lg">
            去登录
          </Link>
        </div>
      </AuthLayout>
    );
  }
  if (res.error || !res.data) {
    return (
      <AuthLayout title="暂时没法查询。" lead={res.error ? errorMessage(res.error) : '请重试。'}>
        <div className="auth-acts">
          <button type="button" className="btn primary lg" onClick={res.reload}>
            重试
          </button>
        </div>
      </AuthLayout>
    );
  }
  return <ApplyStatusView data={res.data} />;
}

/** 查询结果。申请人填的称呼、管理员填的原因都按纯文本显示。 */
export function ApplyStatusView({ data }: { data: InviteRequestStatusResponse }) {
  const view = requestStatusView(data);
  const invite = data.invite;
  return (
    <AuthLayout
      title={
        <>
          {view.title.map((line) => (
            <span key={line}>{line}</span>
          ))}
        </>
      }
      lead={view.lead}
    >
      <section className="auth-card paper apply-card" aria-labelledby="apply-status-title">
        <h2 className="auth-card-title" id="apply-status-title">
          邀请码申请
        </h2>
        <dl className="kv apply-kv">
          <dt>称呼</dt>
          <dd>{data.name}</dd>
          <dt>提交时间</dt>
          <dd>{formatDateTime(data.createdAt)}</dd>
          <dt>状态</dt>
          <dd className="apply-state">
            <MarkLabel kind={view.mark} tone={view.kind === 'pending' ? 'pending' : undefined}>
              {view.label}
            </MarkLabel>
            {data.decidedAt ? <span className="apply-time">{view.time}</span> : null}
          </dd>
        </dl>

        {view.kind === 'usable' && invite ? (
          <>
            <div className="groove-label">你的邀请码</div>
            <Groove text={invite.code} copyLabel="复制邀请码" toastText="已复制邀请码" testId="invite-code" />
            <p className="apply-expiry">{inviteExpiryText(invite.expiresAt)}</p>
            <Link to={registerPath(invite.code)} className="btn primary block lg apply-open">
              去注册
            </Link>
          </>
        ) : null}

        {invite && view.kind !== 'usable' && view.kind !== 'deleted' ? (
          <p className="apply-dead-code">
            邀请码 <span className="mono">{invite.code}</span>
          </p>
        ) : null}

        {view.kind === 'rejected' && data.rejectReason ? (
          <div className="apply-reason-box">
            <div className="groove-label">原因</div>
            <p className="apply-reject-reason">{data.rejectReason}</p>
          </div>
        ) : null}

        {view.note ? <p className="note-line">{view.note}</p> : null}

        {view.kind === 'exhausted' ? (
          <Link to="/login" className="btn block lg apply-open">
            去登录
          </Link>
        ) : (
          <p className="auth-foot">
            已有账号？<Link to="/login">去登录</Link>
          </p>
        )}
      </section>
    </AuthLayout>
  );
}
