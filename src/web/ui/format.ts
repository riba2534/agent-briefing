import { charCount } from '../../shared/briefing/issues';

/** 时间显示：刚刚、n 分钟前、今天 10:42、昨天 09:12、11-20、2025-11-20。 */
export function formatRelative(iso: string | null | undefined, now: Date = new Date()): string {
  if (!iso) return '—';
  const t = new Date(iso);
  if (Number.isNaN(t.getTime())) return '—';
  const diff = now.getTime() - t.getTime();
  if (diff < 60_000 && diff > -60_000) return '刚刚';
  if (diff > 0 && diff < 3600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
  const pad = (n: number) => String(n).padStart(2, '0');
  const hm = `${pad(t.getHours())}:${pad(t.getMinutes())}`;
  const day = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const days = Math.round((day(now) - day(t)) / 86_400_000);
  if (days === 0) return `今天 ${hm}`;
  if (days === 1) return `昨天 ${hm}`;
  if (days > 1 && days < 7) return `${days} 天前`;
  if (t.getFullYear() === now.getFullYear()) return `${pad(t.getMonth() + 1)}-${pad(t.getDate())}`;
  return `${t.getFullYear()}-${pad(t.getMonth() + 1)}-${pad(t.getDate())}`;
}

/** 完整时间：2026-12-04 10:42。 */
export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const t = new Date(iso);
  if (Number.isNaN(t.getTime())) return '—';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${t.getFullYear()}-${pad(t.getMonth() + 1)}-${pad(t.getDate())} ${pad(t.getHours())}:${pad(t.getMinutes())}`;
}

/** 本地日期：2026-12-04。 */
export function formatDate(iso: string | null | undefined): string {
  return formatDateTime(iso).slice(0, 10);
}

/** 有效期的一句话：「2026-12-04 10:42 前有效」，没有到期时间为「长期有效」。 */
export function validUntilText(expiresAt: string | null): string {
  return expiresAt ? `${formatDateTime(expiresAt)} 前有效` : '长期有效';
}

/** 字数提示「n / 上限」：按 trim 后的字符数算（和校验一致），超出时 over 为 true。 */
export function lengthCounter(value: string, max: number): { text: string; over: boolean } {
  const n = charCount(value.trim());
  return { text: `${n} / ${max}`, over: n > max };
}
