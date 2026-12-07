/**
 * Agent 写的回复和进展的文字（AgentNoteDTO.text、links）：纯文本、保留换行（样式里 white-space:pre-wrap），不解析 Markdown。
 * 文字里的 http(s) 地址显示成链接、旁边标域名；附的链接每条一项，没有名称时显示域名。规则和正文链接一样：
 * 只认 safeLink 放行的 http(s)（不带用户名密码），指向本站应用页面的在应用里打开，其余在新标签页打开；
 * 链接文字和域名各自隔离双向文本（review.css）。全程只生成 React 元素，不用 innerHTML。
 */
import { Fragment, useMemo, type MouseEvent, type ReactNode } from 'react';
import { Link } from 'react-router';
import { appPath, needsDestinationLabel, safeLink, type SafeLink } from './links';

export type NotePart = { kind: 'text'; text: string } | { kind: 'link'; text: string; link: SafeLink };

/**
 * 文字里的地址：http:// 或 https:// 开头，到空白、引号、尖括号、控制字符或 U+2000 以后的字符（中文和全角标点、
 * 双向文本控制符、零宽字符、表情）为止。「见https://x.dev/a，谢谢」只取到逗号前。只有一个字符类，按长度线性。
 */
const URL_IN_TEXT = /https?:\/\/[^\s<>"'`\u0000-\u001f\u007f-\u009f\u2000-\uffff]+/gi;

/** 地址末尾常见的句读不算地址：. , ; : ! ? * _ ~ 和多出来的右括号（地址里有配对的左括号时保留）。 */
const TRAILING = new Set(['.', ',', ';', ':', '!', '?', '*', '_', '~', "'", '"']);
const PAIRS: Record<string, string> = { ')': '(', ']': '[', '}': '{' };

export function trimUrl(raw: string): string {
  // 先数一遍各种括号，再从末尾往前去掉：每个字符只看一次
  const count: Record<string, number> = { '(': 0, ')': 0, '[': 0, ']': 0, '{': 0, '}': 0 };
  for (const ch of raw) if (ch in count) count[ch]! += 1;
  let end = raw.length;
  while (end > 0) {
    const ch = raw[end - 1]!;
    const open = PAIRS[ch];
    if (TRAILING.has(ch)) {
      end -= 1;
    } else if (open && count[open]! < count[ch]!) {
      count[ch]! -= 1;
      end -= 1;
    } else {
      break;
    }
  }
  return raw.slice(0, end);
}

/** 把一段文字切成纯文本和链接。地址不合规（safeLink 不放行）时整段按纯文本。 */
export function noteParts(text: string): NotePart[] {
  const parts: NotePart[] = [];
  let pos = 0;
  const pushText = (s: string) => {
    if (!s) return;
    const last = parts[parts.length - 1];
    if (last?.kind === 'text') last.text += s;
    else parts.push({ kind: 'text', text: s });
  };
  for (const m of text.matchAll(URL_IN_TEXT)) {
    const start = m.index;
    const url = trimUrl(m[0]);
    const link = url ? safeLink(url) : null;
    pushText(text.slice(pos, start));
    if (link && link.kind === 'web') {
      parts.push({ kind: 'link', text: url, link });
      pos = start + url.length;
    } else {
      pos = start;
    }
  }
  pushText(text.slice(pos));
  return parts;
}

/** 点击不往外传：批注栏里的批注卡整张可以点（跳回原文），点回复里的链接只打开链接。 */
const stop = (e: MouseEvent) => e.stopPropagation();

/**
 * 校验过的 http(s) 链接（safeLink）：指向本站应用页面的在应用里打开（appPath，origin 是 location.origin），其余在新标签页打开。
 * 汇报页头的相关链接和 Agent 回复、进展里的链接共用。stopClick：点击不往外传。
 */
export function SafeAnchor({
  link,
  origin,
  className,
  stopClick = false,
  children,
}: {
  link: SafeLink;
  origin: string | null;
  className?: string;
  stopClick?: boolean;
  children: ReactNode;
}) {
  const inApp = appPath(link.href, origin);
  const onClick = stopClick ? stop : undefined;
  if (inApp) {
    return (
      <Link className={className} to={inApp} onClick={onClick}>
        {children}
      </Link>
    );
  }
  return (
    <a className={className} href={link.href} target="_blank" rel="noopener noreferrer" onClick={onClick}>
      {children}
    </a>
  );
}

/** 相关链接列表（{ url, label }）里能显示的项：只留 http(s)，没有名称时显示域名。 */
export function webLinkItems(links: readonly { url: string; label: string | null }[] | undefined): { key: number; link: SafeLink; text: string }[] {
  return (links ?? []).flatMap((l, i) => {
    const link = safeLink(l.url);
    return link && link.kind === 'web' ? [{ key: i, link, text: l.label?.trim() || link.display }] : [];
  });
}

/** 文字：纯文本 + 文字里的地址显示成链接，旁边标域名。origin 是当前页面的来源（location.origin），见 appPath。 */
export function NoteText({ text, origin }: { text: string; origin: string | null }) {
  // 改草稿时整个批阅页都会重新渲染：同一段文字不重复切分、解析地址
  const parts = useMemo(() => noteParts(text), [text]);
  return (
    <>
      {parts.map((p, i) =>
        p.kind === 'text' ? (
          <Fragment key={i}>{p.text}</Fragment>
        ) : (
          <Fragment key={i}>
            <SafeAnchor link={p.link} origin={origin} className="note-url" stopClick>
              {p.text}
            </SafeAnchor>
            {needsDestinationLabel(p.text, p.link) ? <span className="link-domain">（{p.link.display}）</span> : null}
          </Fragment>
        ),
      )}
    </>
  );
}

/** 附的链接（最多 5 个）：没有名称时显示域名；名称不是域名时旁边标出真实去向。不合规的地址不显示。 */
export function NoteLinks({ links, origin }: { links: readonly { url: string; label: string | null }[] | undefined; origin: string | null }) {
  const items = webLinkItems(links);
  if (items.length === 0) return null;
  return (
    <ul className="note-links">
      {items.map(({ key, link, text }) => (
        <li key={key}>
          <SafeAnchor link={link} origin={origin} className="note-link" stopClick>
            <span className="note-link-text">{text}</span>
            {needsDestinationLabel(text, link) ? <span className="link-domain">（{link.display}）</span> : null}
          </SafeAnchor>
        </li>
      ))}
    </ul>
  );
}
