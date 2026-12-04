import { Link } from 'react-router';
import { AppShell } from '../components/AppShell';
import { usePageTitle } from '../components/hooks';
import { IconSearch } from '../components/icons';
import { EmptyState } from '../components/StateViews';

/** 没有匹配的路由。 */
export default function NotFoundPage() {
  usePageTitle('页面不存在');
  return (
    <AppShell>
      <div className="page-pad">
        <EmptyState
          className="is-page"
          icon={<IconSearch />}
          title="页面不存在"
          actions={
            <Link to="/" className="btn primary">
              回到首页
            </Link>
          }
        >
          地址可能写错了，或者这个页面已被删除。
        </EmptyState>
      </div>
    </AppShell>
  );
}
