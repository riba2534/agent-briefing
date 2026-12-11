import { Fragment } from 'react';
import { Link } from 'react-router';
import { spaceHref } from '../pages/lib/space-view';

/**
 * 面包屑：页面的「上一层」入口（独立窗口里没有浏览器的后退）。有 to 的一项是链接，
 * 最后一项是当前页（纯文本）。标签按纯文本输出。
 */
export function Crumbs({ items }: { items: Array<{ to?: string; label: string }> }) {
  return (
    <nav className="crumbs" aria-label="位置">
      {items.map((c, i) => (
        <span key={i} className="crumb">
          {i > 0 ? <span className="sep">/</span> : null}
          {c.to ? <Link to={c.to}>{c.label}</Link> : <span aria-current={i === items.length - 1 ? 'page' : undefined}>{c.label}</span>}
        </span>
      ))}
    </nav>
  );
}

/** 批阅页、活页页头的所在位置：空间 / 目录 / 子目录，每一层都是链接。 */
export function PageCrumbs({ space, breadcrumbs }: { space: { id: string; name: string }; breadcrumbs: readonly { id: string; name: string }[] }) {
  return (
    <nav className="crumbs" aria-label="所在位置">
      <Link to={spaceHref(space.id, { kind: 'all' })}>{space.name}</Link>
      {breadcrumbs.map((b) => (
        <Fragment key={b.id}>
          <span className="sep" aria-hidden="true">
            /
          </span>
          <Link to={spaceHref(space.id, { kind: 'folder', id: b.id })}>{b.name}</Link>
        </Fragment>
      ))}
    </nav>
  );
}
