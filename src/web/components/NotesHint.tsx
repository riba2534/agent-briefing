/**
 * 列表和空间卡片上「Agent 有新回复」的记号：只在有机主还没看过的回复或进展时出现，看过的不显示，免得列表变吵。
 * Agent 的声音 = 强调色 + ✦（和推荐、批注下面的回复同一个记号）；最新一条的开头按纯文本显示。旧服务端没有这些字段时什么都不显示。
 */
import type { PageNotesSummaryDTO } from '../../shared/web-api';
import { IconSparkle } from './icons';

/** 列表行上的说法：一条时按类型写「Agent 新进展」「Agent 新回复」，多条时「3 条 Agent 新回复」；没有没看过的为 null。 */
export function notesHintLabel(notes: PageNotesSummaryDTO | null | undefined): string | null {
  if (!notes || !(notes.unseen > 0)) return null;
  if (notes.unseen > 1) return `${notes.unseen} 条 Agent 新回复`;
  return notes.latest.kind === 'progress' ? 'Agent 新进展' : 'Agent 新回复';
}

/** 页面列表的一行里（标题、摘要下面）：✦ +「Agent 新回复」+ 最新一条的开头。电脑上的表格和手机上的卡片都在标题这一格里。 */
export function NotesHint({ notes }: { notes?: PageNotesSummaryDTO | null }) {
  const label = notesHintLabel(notes);
  if (!label || !notes) return null;
  const excerpt = notes.latest.excerpt;
  return (
    <div className="notes-hint" title={excerpt || undefined}>
      <IconSparkle />
      <span className="nh-label">{label}</span>
      {excerpt ? <span className="nh-text">{excerpt}</span> : null}
    </div>
  );
}

/** 空间卡片底部的一小行：「2 份有 Agent 新回复」（不含已归档）。0 或旧服务端没有这个数时不显示。 */
export function SpaceNotesLine({ count }: { count?: number }) {
  if (!count || count <= 0) return null;
  return (
    <p className="sc-notes">
      <IconSparkle />
      {count} 份有 Agent 新回复
    </p>
  );
}
