import { useEffect, useRef, useState } from 'react';
import { useOnline } from './network';

/** 刚恢复联网时「已重新联网」显示多久。 */
export const BACK_ONLINE_MS = 2400;

export type NetworkNotice = { kind: 'offline'; title: string; text: string } | { kind: 'back'; title: string; text: null };

/** 现在该显示哪条提示：离线时一直显示；刚恢复联网时短暂显示一句；其余不显示。 */
export function networkNotice(online: boolean, justReconnected: boolean): NetworkNotice | null {
  if (!online) return { kind: 'offline', title: '没有联网', text: '联网后自动恢复' };
  if (justReconnected) return { kind: 'back', title: '已重新联网', text: null };
  return null;
}

/**
 * 全站的离线提示：顶栏下方居中的白纸小药丸（在 AppStatus 里渲染）。只是告知，不拦点击；
 * 恢复联网时显示一下「已重新联网」再收起，各页面自己在联网后重新加载（useReconnect）。
 */
export function NetworkStatus() {
  const online = useOnline();
  const [back, setBack] = useState(false);
  const wasOffline = useRef(!online);
  useEffect(() => {
    if (!online) {
      wasOffline.current = true;
      setBack(false);
      return;
    }
    if (!wasOffline.current) return;
    wasOffline.current = false;
    setBack(true);
    const t = window.setTimeout(() => setBack(false), BACK_ONLINE_MS);
    return () => window.clearTimeout(t);
  }, [online]);
  const notice = networkNotice(online, back);
  if (!notice) return null;
  return (
    <div className={`net-status is-${notice.kind}`} role="status">
      <span className="net-dot" aria-hidden="true" />
      <b>{notice.title}</b>
      {notice.text ? <span className="net-text">{notice.text}</span> : null}
    </div>
  );
}
