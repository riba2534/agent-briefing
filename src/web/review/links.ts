/**
 * 链接与图片地址的安全过滤（方案 §4.4）：只放行 http(s) 和 mailto，
 * 其他协议（javascript:、data:、vbscript:、相对地址等）一律当纯文本处理。
 */

export interface SafeLink {
  /** 规范化后的地址（URL.href），渲染时只用它。 */
  href: string;
  kind: 'web' | 'mail';
  /** 显示在链接旁边的真实去向：网页是域名（含非默认端口），邮件是收件地址。 */
  display: string;
}

const WEB_PROTOCOLS = new Set(['http:', 'https:']);

/** 返回可以安全渲染成 <a> 的地址；不允许的协议或无法解析时返回 null。 */
export function safeLink(raw: string | null | undefined): SafeLink | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  let url: URL;
  try {
    // 不给 base：相对地址会解析失败，按纯文本处理。
    url = new URL(trimmed);
  } catch {
    return null;
  }
  const protocol = url.protocol.toLowerCase();
  if (WEB_PROTOCOLS.has(protocol)) {
    if (!url.host) return null;
    return { href: url.href, kind: 'web', display: url.host };
  }
  if (protocol === 'mailto:') {
    const address = safeDecode(url.pathname);
    if (!address) return null;
    return { href: url.href, kind: 'mail', display: address };
  }
  return null;
}

/** 外链图片：只认 http(s)，返回图片所在的域名；其他情况返回 null。图片本身从不加载。 */
export function safeImage(raw: string | null | undefined): SafeLink | null {
  const link = safeLink(raw);
  return link && link.kind === 'web' ? link : null;
}

/** 链接文字已经就是地址本身（自动链接）时，不再重复显示域名。 */
export function linkTextIsUrl(text: string, link: SafeLink): boolean {
  const t = text.trim().replace(/\/$/, '');
  if (!t) return false;
  const href = link.href.replace(/\/$/, '');
  if (t === href) return true;
  if (link.kind === 'mail') return t === link.display || `mailto:${t}` === href;
  return href === `http://${t}` || href === `https://${t}`;
}

function safeDecode(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}
