import { Link } from 'react-router';
import { AppShell } from '../components/AppShell';
import { usePageTitle } from '../components/hooks';

/** 没有匹配的路由。 */
export default function NotFoundPage() {
  usePageTitle('页面不存在');
  return (
    <AppShell>
      <div className="page-pad">
        <div className="card empty-state">
          <h2>页面不存在</h2>
          <p className="muted">地址可能写错了，或者这个页面已被删除。</p>
          <Link to="/" className="btn primary">
            回到首页
          </Link>
        </div>
      </div>
    </AppShell>
  );
}
