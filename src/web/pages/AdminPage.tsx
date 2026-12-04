import { Link, useSearchParams } from 'react-router';
import { useSession } from '../session';
import { AppShell } from '../components/AppShell';
import { usePageTitle } from '../components/hooks';
import { IconAlert } from '../components/icons';
import { EmptyState } from '../components/StateViews';
import { InvitesTab } from '../components/admin/InvitesTab';
import { RequestsTab } from '../components/admin/RequestsTab';
import { UsersTab } from '../components/admin/UsersTab';
import { useAdminSummary } from '../components/admin/summary';
import { adminHref, parseAdminTab, type AdminTab } from './lib/admin';
import '../styles/admin.css';

const TABS: { tab: AdminTab; label: string }[] = [
  { tab: 'requests', label: '申请' },
  { tab: 'invites', label: '邀请码' },
  { tab: 'users', label: '用户' },
];

/** 管理后台（/admin?tab=requests|invites|users），只有管理员能用。 */
export default function AdminPage() {
  usePageTitle('管理后台');
  const { user } = useSession();
  const [params] = useSearchParams();
  const tab = parseAdminTab(params.get('tab'));
  const summary = useAdminSummary();
  if (!user) return null;

  if (!user.isAdmin) {
    return (
      <AppShell>
        <div className="page-pad">
          <EmptyState
            className="is-page"
            icon={<IconAlert />}
            title="只有管理员能访问这个页面"
            actions={
              <Link to="/" className="btn primary">
                回到空间列表
              </Link>
            }
          >
            邀请码、申请和用户由管理员管理。
          </EmptyState>
        </div>
      </AppShell>
    );
  }

  const pending = summary?.pending ?? 0;
  return (
    <AppShell>
      <div className="settings admin-page">
        <h1 className="settings-title">管理后台</h1>
        <p className="page-lead">处理邀请码申请、管理邀请码和用户。网站不会发通知，有新申请时头像上会出现琥珀点。</p>
        <div className="seg set-tabs" role="tablist" aria-label="管理分类">
          {TABS.map((t) => (
            <Link key={t.tab} to={adminHref(t.tab)} role="tab" aria-selected={tab === t.tab} className={tab === t.tab ? 'on' : undefined}>
              {t.label}
              {t.tab === 'requests' && pending > 0 ? (
                <span className="n hot">
                  {pending}
                  <span className="sr-only"> 条待处理</span>
                </span>
              ) : null}
            </Link>
          ))}
        </div>
        {tab === 'requests' ? <RequestsTab userId={user.id} /> : tab === 'invites' ? <InvitesTab /> : <UsersTab currentUserId={user.id} />}
      </div>
    </AppShell>
  );
}
