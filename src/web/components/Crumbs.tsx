import { Link } from 'react-router';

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
