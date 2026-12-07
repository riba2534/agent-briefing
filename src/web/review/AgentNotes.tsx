/**
 * 批阅页上 Agent 的回复和进展：页头和概要卡之间的一张白纸卡（在文档流里，不浮在内容上，不进提交栏），
 * 以及打开页面后把显示出来的条目标为已看。数据只从 ReviewView 的 data.notes 读（回到前台刷新时整份换成新的），
 * 这里不另存副本；只记住这次打开期间哪些条目是新的，「新」一直标到离开页面。
 */
import { useEffect, useRef, useState } from 'react';
import { ANNOTATION_KIND_LABEL } from '../../shared/review';
import type { AgentNoteDTO, MarkNotesSeenRequest, MarkNotesSeenResponse } from '../../shared/web-api';
import { api } from '../api';
import { IconSparkle } from '../components/icons';
import { formatDateTime, formatRelative } from '../ui/format';
import { useOnline } from '../ui/network';
import { ANCHOR_CLIP, clipText, NOTE_KIND_LABEL, QUOTE_CLIP, seenUpTo, shownCount, startMarkSeen, type SeenProgress } from './agent-notes';
import { KIND_CLASS } from './annotations';
import { NoteLinks, NoteText } from './note-text';

/** POST /api/web/pages/:pageId/notes/seen：upTo 及之前写的标为已看。 */
export function markNotesSeen(pageId: string, upTo: string): Promise<MarkNotesSeenResponse> {
  const req: MarkNotesSeenRequest = { upTo };
  return api<MarkNotesSeenResponse>('POST', `/api/web/pages/${encodeURIComponent(pageId)}/notes/seen`, req);
}

/**
 * 打开页面、回复和进展显示出来后标为已看（时机见 startMarkSeen），返回这次打开期间显示成「新」的条目 id：
 * 标过之后刷新回来的条目 seen 变成 true，「新」仍然留着，到离开页面为止。断网时不发，联网后再发。
 */
export function useNotesSeen(pageId: string, notes: readonly AgentNoteDTO[] | undefined): ReadonlySet<string> {
  const ref = useRef<{ pageId: string; fresh: Set<string>; progress: SeenProgress }>({ pageId, fresh: new Set(), progress: { posted: null } });
  if (ref.current.pageId !== pageId) ref.current = { pageId, fresh: new Set(), progress: { posted: null } };
  // 只增不减、同样的输入结果一样：渲染时记下没看过的条目
  for (const n of notes ?? []) if (!n.seen) ref.current.fresh.add(n.id);
  const upTo = seenUpTo(notes);
  const online = useOnline();
  useEffect(() => {
    if (!online) return;
    return startMarkSeen(upTo, ref.current.progress, {
      visible: () => document.visibilityState === 'visible',
      onVisible: (listener) => {
        document.addEventListener('visibilitychange', listener);
        return () => document.removeEventListener('visibilitychange', listener);
      },
      post: (at) => markNotesSeen(pageId, at),
    });
  }, [pageId, upTo, online]);
  return ref.current.fresh;
}

/** 机主自己写的总评、批注内容：太长时截断，可以展开。 */
function OwnText({ text, max }: { text: string; max: number }) {
  const [open, setOpen] = useState(false);
  const clip = clipText(text, max);
  return (
    <div className="an-own">
      {open ? text : clip.text}
      {clip.clipped ? (
        <>
          {' '}
          <button type="button" className="link-btn quiet an-own-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
            {open ? '收起' : '展开'}
          </button>
        </>
      ) : null}
    </div>
  );
}

/** 被回复的是什么：「你在第 N 版的总评」原文，或者那条批注（批注栏里看不到时才放在卡片里）。 */
function NoteContext({ note: n }: { note: AgentNoteDTO }) {
  if (n.kind === 'comment_reply' && n.comment) {
    return (
      <div className="an-quote">
        <div className="an-q-label">你在第 {n.comment.version} 版的总评</div>
        <OwnText text={n.comment.text} max={QUOTE_CLIP} />
      </div>
    );
  }
  if (n.kind === 'annotation_reply') {
    const a = n.annotation;
    if (!a) {
      return (
        <div className="an-quote">
          <div className="an-q-label">你的一条批注（已经删除）</div>
        </div>
      );
    }
    return (
      <div className="an-quote">
        <div className="an-q-label">你在第 {a.version} 版的批注</div>
        <div className="an-q-anchor">{a.quote ? `「${clipText(a.quote, ANCHOR_CLIP).text}」` : '整段'}</div>
        <div className="an-q-body">
          <span className={KIND_CLASS[a.kind]}>{ANNOTATION_KIND_LABEL[a.kind]}</span> <OwnText text={a.body} max={QUOTE_CLIP} />
        </div>
      </div>
    );
  }
  return null;
}

function NoteItem({ note: n, fresh, origin, now }: { note: AgentNoteDTO; fresh: boolean; origin: string | null; now?: Date }) {
  return (
    <li className={`an-item${fresh ? ' is-new' : ''}`}>
      <div className="an-meta">
        <span className="an-kind">{NOTE_KIND_LABEL[n.kind]}</span>
        <span className="an-when" title={formatDateTime(n.createdAt)}>
          {formatRelative(n.createdAt, now)}
        </span>
        <span className="an-src">
          v{n.version}
          {n.keyName ? ` · ${n.keyName}` : ''}
        </span>
        {fresh ? <span className="chip an-new">新</span> : null}
      </div>
      <NoteContext note={n} />
      <div className="an-text">
        <NoteText text={n.text} origin={origin} />
      </div>
      <NoteLinks links={n.links} origin={origin} />
    </li>
  );
}

export interface AgentNotesCardProps {
  /** 放在卡片里的条目，新的在前（placeNotes 的 card）。 */
  items: readonly AgentNoteDTO[];
  /** 跟在批注栏里某条批注下面的回复：条数、没看过的条数。 */
  inList: { count: number; unseen: number };
  /** 这次打开期间显示成「新」的条目（useNotesSeen）。 */
  fresh: ReadonlySet<string>;
  /** 打开批注栏（窄屏是底部面板，宽屏滚到侧栏那一区）。 */
  onShowAnnotations: () => void;
  /** 当前页面的来源（location.origin）：指向本站应用页面的链接在应用里打开。 */
  origin: string | null;
  now?: Date;
}

/**
 * 「Agent 的回复和进展」卡片：新的在前；默认展开最近 NOTES_SHOWN 条和所有新的，更早的收起。
 * 每条：类型、时间、写在第几版和来源 key、「新」；回复总评的先引用「你在第 N 版的总评」，回复的批注在批注栏里看不到时先引用那条批注。
 * 回复在批注栏里的，卡片底部提一句、给「查看」（手机和平板上批注栏收在面板里）。
 */
export function AgentNotesCard({ items, inList, fresh, onShowAnnotations, origin, now }: AgentNotesCardProps) {
  const [expanded, setExpanded] = useState(false);
  if (items.length === 0 && inList.count === 0) return null;
  const isNew = (n: AgentNoteDTO) => fresh.has(n.id) || !n.seen;
  const shown = expanded ? items.length : shownCount(items, isNew);
  const hidden = items.length - shownCount(items, isNew);
  return (
    <section className="agent-notes" aria-label="Agent 的回复和进展">
      <h2 className="an-head">
        <IconSparkle />
        Agent 的回复和进展
        {items.length > 0 ? <span className="n">{items.length}</span> : null}
      </h2>
      {items.length > 0 ? (
        <ol className="an-list">
          {items.slice(0, shown).map((n) => (
            <NoteItem key={n.id} note={n} fresh={isNew(n)} origin={origin} now={now} />
          ))}
        </ol>
      ) : null}
      {hidden > 0 ? (
        <div className="an-foot">
          <button type="button" className="link-btn quiet an-more" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
            {expanded ? '收起更早的' : `显示更早的 ${hidden} 条`}
          </button>
        </div>
      ) : null}
      {inList.count > 0 ? (
        <div className="an-foot an-pointer">
          <span className="grow">
            批注栏里还有 Agent 的 {inList.count} 条回复，跟在你的批注下面
            {inList.unseen > 0 ? <span className="chip an-new">{inList.unseen} 条新</span> : null}
          </span>
          <button type="button" className="link-btn" onClick={onShowAnnotations}>
            查看
          </button>
        </div>
      ) : null}
    </section>
  );
}
