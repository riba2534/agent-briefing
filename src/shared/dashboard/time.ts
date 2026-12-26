/**
 * 工作台的时间一律按北京时间显示，不跟着设备的时区走：同一条动态在哪台设备上看都是同一个钟点。
 * 北京时间没有夏令时，固定 +8 小时，先平移再按 UTC 取年月日。
 */
const OFFSET_MS = 8 * 3_600_000;
const DAY_MS = 86_400_000;
const pad = (n: number) => String(n).padStart(2, '0');
const WEEKDAY = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'] as const;

function shifted(iso: string | null | undefined): Date | null {
  const t = iso ? Date.parse(iso) : NaN;
  return Number.isNaN(t) ? null : new Date(t + OFFSET_MS);
}

/** 北京时间的日期 YYYY-MM-DD；时间不合法为空串。 */
export function bjDay(iso: string | null | undefined): string {
  return shifted(iso)?.toISOString().slice(0, 10) ?? '';
}

/** 北京时间的钟点 HH:MM。 */
export function bjClock(iso: string | null | undefined): string {
  return shifted(iso)?.toISOString().slice(11, 16) ?? '';
}

/** 完整时间：2026-01-15 10:00。 */
export function bjDateTime(iso: string | null | undefined): string {
  const d = shifted(iso);
  return d ? `${d.toISOString().slice(0, 10)} ${d.toISOString().slice(11, 16)}` : '—';
}

/** 两个 YYYY-MM-DD 相差几天（b - a）。 */
function dayGap(a: string, b: string): number {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / DAY_MS);
}

/** 一天的两种说法：word 是今天、明天、昨天，别的日子为 null；date 是「1 月 15 日 周四」，不是今年的带年份。 */
export function bjDayParts(day: string, now: Date): { word: string | null; date: string } {
  const today = bjDay(now.toISOString());
  const gap = dayGap(today, day);
  if (Number.isNaN(gap)) return { word: null, date: day };
  const d = new Date(`${day}T00:00:00Z`);
  const year = day.slice(0, 4) === today.slice(0, 4) ? '' : `${d.getUTCFullYear()} 年 `;
  return {
    word: gap === 0 ? '今天' : gap === 1 ? '明天' : gap === -1 ? '昨天' : null,
    date: `${year}${d.getUTCMonth() + 1} 月 ${d.getUTCDate()} 日 ${WEEKDAY[d.getUTCDay()]}`,
  };
}

/** 一天的说法：今天、明天、昨天；别的写日期。 */
export function bjDayLabel(day: string, now: Date): string {
  const { word, date } = bjDayParts(day, now);
  return word ?? date;
}

/** 刚刚、n 分钟前、今天 10:42、昨天 09:12、01-15 10:00、2025-11-20 10:00。将来的时间写日期加钟点。 */
export function bjRelative(iso: string | null | undefined, now: Date): string {
  const d = shifted(iso);
  if (!d || !iso) return '—';
  const diff = now.getTime() - Date.parse(iso);
  if (diff >= 0 && diff < 60_000) return '刚刚';
  if (diff >= 0 && diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
  const day = bjDay(iso);
  const gap = dayGap(bjDay(now.toISOString()), day);
  const word = gap === 0 ? '今天' : gap === -1 ? '昨天' : gap === 1 ? '明天' : '';
  if (word) return `${word} ${bjClock(iso)}`;
  const date = d.getUTCFullYear() === new Date(now.getTime() + OFFSET_MS).getUTCFullYear() ? `${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}` : day;
  return `${date} ${bjClock(iso)}`;
}

/** 时间放进句子里：数字和汉字之间留一个空格（「这里是 3 分钟前核对的」「今天 10:42 核对」）。 */
export function spaced(text: string): string {
  return text.replace(/^(?=\d)/, ' ').replace(/(?<=\d)$/, ' ');
}

/** 一个截止：day 只有日期（那一天里的任意时刻），estimated 是发布方估的。 */
export interface Deadline {
  at: string;
  day?: boolean;
  estimated?: boolean;
}

/** 到哪一刻算过了：只有日期的，北京时间那一天过完才算。排序也用它。 */
export function deadlineEnd(d: Deadline): number {
  return d.day ? Date.parse(`${bjDay(d.at)}T00:00:00Z`) - OFFSET_MS + DAY_MS - 1 : Date.parse(d.at);
}

/** 截止写全：「2026-01-15 18:00」；只有日期的不带钟点，估的标出来：「2026-01-15，估的」。 */
export function deadlineText(d: Deadline): string {
  return `${d.day ? bjDay(d.at) : bjDateTime(d.at)}${d.estimated ? '，估的' : ''}`;
}

export interface DueLabel {
  text: string;
  /** 一天内到期或已经过了。 */
  soon: boolean;
  overdue: boolean;
}

/**
 * 截止的说法：「今天 18:00 截止」「3 天后截止」「已逾期 2 天」；decide 是最晚什么时候要本人定：「今天 18:00 前要定」「3 天内要定」「过了 2 天还没定」。
 * 只有日期的不说钟点；估的写「预计」。
 */
export function dueLabel(due: Deadline | string | null, now: Date, decide = false): DueLabel | null {
  const d = typeof due === 'string' ? { at: due } : due;
  if (!d || Number.isNaN(Date.parse(d.at))) return null;
  const gap = dayGap(bjDay(now.toISOString()), bjDay(d.at));
  const overdue = now.getTime() > deadlineEnd(d);
  const clock = bjClock(d.at);
  const say = (): string => {
    if (overdue) {
      const late = gap === 0 ? ` ${clock}` : ` ${-gap} 天`;
      if (d.estimated) return `已过预计的时间${late}`;
      if (decide) return gap === 0 ? `已过${late}，还没定` : `过了${late}还没定`;
      return gap === 0 ? `已过${late}` : `已逾期${late}`;
    }
    const when = gap === 0 ? '今天' : gap === 1 ? '明天' : null;
    const text = when === null ? (decide ? `${gap} 天内要定` : `${gap} 天后截止`) : d.day ? `${when}${decide ? '要定' : '截止'}` : `${when} ${clock} ${decide ? '前要定' : '截止'}`;
    return d.estimated ? `预计${spaced(text)}`.trimEnd() : text;
  };
  return { text: say(), soon: overdue || gap <= 1, overdue };
}

/** 过去了多久：「3 分钟」「5 小时」「2 天」。 */
export function elapsedText(ms: number): string {
  const min = Math.max(0, Math.floor(ms / 60_000));
  if (min < 60) return `${min} 分钟`;
  if (min < 48 * 60) return `${Math.floor(min / 60)} 小时`;
  return `${Math.floor(min / 1440)} 天`;
}
