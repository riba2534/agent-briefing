/**
 * Agent 的回复和进展（AgentNoteDTO）在批阅页上怎么摆、什么时候标为已看。只有纯函数，组件在 AgentNotes.tsx。
 * - 进展、回复总评、回复的批注在批注栏里看不到的：放进页头和概要卡之间的「Agent 的回复和进展」卡片，新的在前。
 * - 回复的批注在批注栏里（这一版的批注、上一版的批注）：跟在那条批注下面，和发新版本时 front matter 写的回复按时间排在一起。
 * 旧服务端不返回 notes（undefined），按没有处理。
 */
import type { AgentNoteDTO, AgentNoteKind, AnnotationDTO, PageVersionInfoDTO } from '../../shared/web-api';

/** 卡片里默认展开的条数：最近这几条，加上所有没看过的；更早的收起。 */
export const NOTES_SHOWN = 3;

/** 卡片里每条的类型说法。 */
export const NOTE_KIND_LABEL: Record<AgentNoteKind, string> = {
  progress: '进展',
  comment_reply: '回复你的总评',
  annotation_reply: '回复你的批注',
};

/** 引用机主自己写的总评、批注内容时最多显示多少字（码点），更长的截断，可以展开。 */
export const QUOTE_CLIP = 120;
/** 批注选中的原文最多显示多少字。 */
export const ANCHOR_CLIP = 60;

function time(iso: string): number {
  const t = Date.parse(iso);
  return Number.isNaN(t) ? Number.NEGATIVE_INFINITY : t;
}

/**
 * 标为已看用的 upTo：有没看过的条目时，是显示出来的最新一条的 createdAt（卡片新的在前、批注栏里的回复也都显示，
 * 所以就是全部里最新的一条）；全都看过、没有回复和进展（含旧服务端）时为 null，不发请求。
 */
export function seenUpTo(notes: readonly AgentNoteDTO[] | undefined): string | null {
  if (!notes || !notes.some((n) => !n.seen)) return null;
  let latest = notes[notes.length - 1]!;
  for (const n of notes) if (time(n.createdAt) > time(latest.createdAt)) latest = n;
  return latest.createdAt;
}

/** 这次要不要发：有 upTo，且比这个页面已经发过的更新（发过同一个或更晚的就不再发）。 */
export function shouldMarkSeen(upTo: string | null, posted: string | null): upTo is string {
  if (upTo === null) return false;
  return posted === null || time(upTo) > time(posted);
}

/** 标已看在这个页面上的进度：已经发出去的 upTo（失败时退回去，下次还能再发）。 */
export interface SeenProgress {
  posted: string | null;
}

/** 标已看要用到的浏览器能力：测试里换成假的。 */
export interface SeenEnv {
  visible: () => boolean;
  onVisible: (listener: () => void) => () => void;
  post: (upTo: string) => Promise<unknown>;
}

/**
 * 页面打开、回复和进展显示出来后标为已看：有没看过的才发；页面在后台（例如还没切到前台的标签页）时等它回到前台再发；
 * 同一个 upTo 只发一次，之后刷新带来更新的条目时再发。失败（旧服务端 404、断网）不提示，退回进度，下次条件满足时再试。
 * 返回取消函数（还在等回到前台时取消等待）。
 */
export function startMarkSeen(upTo: string | null, progress: SeenProgress, env: SeenEnv): () => void {
  if (!shouldMarkSeen(upTo, progress.posted)) return () => {};
  let done = false;
  const send = () => {
    if (done || !env.visible()) return;
    done = true;
    const before = progress.posted;
    progress.posted = upTo;
    env.post(upTo).catch(() => {
      if (progress.posted === upTo) progress.posted = before;
    });
  };
  send();
  if (done) return () => {};
  const off = env.onVisible(send);
  return () => {
    done = true;
    off();
  };
}

/** 回复和进展分到两处：卡片里的（新的在前）和跟在批注栏里某条批注下面的（按批注 id，写的先后）。 */
export interface PlacedNotes {
  card: AgentNoteDTO[];
  byAnnotation: Map<string, AgentNoteDTO[]>;
  /** 跟在批注下面的条数、其中没看过的条数（卡片底部提一句，手机和平板上批注栏收在面板里）。 */
  inList: { count: number; unseen: number };
}

/** listed：批注栏里看得到的批注 id（这一版的批注、上一版的批注）。 */
export function placeNotes(notes: readonly AgentNoteDTO[] | undefined, listed: ReadonlySet<string>): PlacedNotes {
  const card: AgentNoteDTO[] = [];
  const byAnnotation = new Map<string, AgentNoteDTO[]>();
  const inList = { count: 0, unseen: 0 };
  for (const n of notes ?? []) {
    const target = n.kind === 'annotation_reply' ? n.annotation?.id : undefined;
    if (target && listed.has(target)) {
      const list = byAnnotation.get(target);
      if (list) list.push(n);
      else byAnnotation.set(target, [n]);
      inList.count += 1;
      if (!n.seen) inList.unseen += 1;
    } else {
      card.push(n);
    }
  }
  card.reverse();
  return { card, byAnnotation, inList };
}

/** 卡片默认展开前几条（新的在前）：至少 NOTES_SHOWN 条，没看过的（isNew）一条不收。 */
export function shownCount(items: readonly AgentNoteDTO[], isNew: (n: AgentNoteDTO) => boolean): number {
  let last = -1;
  items.forEach((n, i) => {
    if (isNew(n)) last = i;
  });
  return Math.min(items.length, Math.max(NOTES_SHOWN, last + 1));
}

/** 批注下面的一条 Agent 回复：发新版本时 front matter 写的（note 为 null），或者不发版本写的回复（note）。 */
export interface ReplyEntry {
  key: string;
  /** 回复写在第几版；front matter 的回复版本号不详时为 null。 */
  version: number | null;
  text: string;
  note: AgentNoteDTO | null;
  /** 回复的时间：front matter 的回复取那一版的发布时间；不详时为 null，排在最前。 */
  at: string | null;
}

/** 一条批注下面的 Agent 回复，按时间先后：front matter 写的那条（agentReply）和不发版本写的回复（notes）放在一起。 */
export function annotationReplies(a: AnnotationDTO, notes: readonly AgentNoteDTO[] | undefined, versions: readonly PageVersionInfoDTO[]): ReplyEntry[] {
  const out: ReplyEntry[] = [];
  if (a.agentReply) {
    const v = a.agentReplyVersion;
    out.push({ key: 'fm', version: v, text: a.agentReply, note: null, at: (v !== null && versions.find((x) => x.version === v)?.createdAt) || null });
  }
  for (const n of notes ?? []) out.push({ key: n.id, version: n.version, text: n.text, note: n, at: n.createdAt });
  if (out.length > 1) out.sort((x, y) => (x.at === null ? Number.NEGATIVE_INFINITY : time(x.at)) - (y.at === null ? Number.NEGATIVE_INFINITY : time(y.at)));
  return out;
}

/** 按码点截到 max 个字，截了的末尾加「…」。遇到第 max+1 个字就停，不把整段拆开。 */
export function clipText(text: string, max: number): { text: string; clipped: boolean } {
  let i = 0;
  let n = 0;
  for (const ch of text) {
    if (n === max) return { text: `${text.slice(0, i).trimEnd()}…`, clipped: true };
    i += ch.length;
    n += 1;
  }
  return { text, clipped: false };
}
