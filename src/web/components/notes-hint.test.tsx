/**
 * 列表行和空间卡片上「Agent 有新回复」的记号：只在有没看过的回复或进展时出现，旧服务端没有这些字段时什么都不显示。
 */
import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { describe, expect, it } from 'vitest';
import type { PageListItemDTO, PageNotesSummaryDTO, SpaceDTO } from '../../shared/web-api';
import { notesHintLabel } from './NotesHint';
import { PageList } from './PageList';
import { SpaceCard } from '../pages/SpacesPage';

const EVIL = '<img src=x onerror=alert(1)>';

function render(node: ReactNode): string {
  return renderToStaticMarkup(<MemoryRouter initialEntries={['/']}>{node}</MemoryRouter>);
}

function page(over: Partial<PageListItemDTO>): PageListItemDTO {
  return {
    id: 'pg_1',
    slug: null,
    title: '数据库每日备份方案',
    summary: '需要你定存储位置',
    status: 'collected',
    version: 2,
    folderId: null,
    path: '/',
    requiredCount: 0,
    keyName: 'laptop-agent',
    updatedAt: '2026-12-04T00:00:00Z',
    ...over,
  };
}

function summary(unseen: number, over: Partial<PageNotesSummaryDTO['latest']> = {}): PageNotesSummaryDTO {
  return { count: 3, unseen, latest: { kind: 'progress', excerpt: '已按你的选择执行，PR #123 已合并', createdAt: '2026-12-04T01:00:00Z', ...over } };
}

function rowOf(html: string, title: string): string {
  const at = html.indexOf(title);
  const start = html.lastIndexOf('<div class="row', at);
  const next = html.indexOf('<div class="row', at);
  return html.slice(start, next < 0 ? undefined : next);
}

describe('页面列表：Agent 新回复的记号', () => {
  const noop = () => {};
  const html = render(
    <PageList
      folders={[]}
      pages={[
        page({ id: 'pg_1', title: '有一条新进展', notes: summary(1) }),
        page({ id: 'pg_2', title: '有两条新的', notes: summary(2, { kind: 'comment_reply', excerpt: EVIL }) }),
        page({ id: 'pg_3', title: '都看过了', notes: summary(0) }),
        page({ id: 'pg_4', title: '没有回复', notes: null }),
        page({ id: 'pg_5', title: '旧服务端' }),
        page({ id: 'pg_6', title: '一条新回复', status: 'pending', requiredCount: 2, notes: summary(1, { kind: 'annotation_reply', excerpt: '已回复你的疑问' }) }),
      ]}
      showPath={false}
      folderHref={(id) => `/s/sp_1?folder=${id}`}
      onMove={noop}
      onArchive={noop}
      onRestore={noop}
      now={new Date('2026-12-04T00:05:00Z')}
    />,
  );

  it('有没看过的：标题、摘要下面一行 ✦ +「Agent 新进展」+ 最新一条的开头（手机上折成卡片时也在标题这一格里）', () => {
    const row = rowOf(html, '有一条新进展');
    expect(row).toMatch(
      /<div class="sub">需要你定存储位置<\/div><div class="notes-hint" title="已按你的选择执行，PR #123 已合并"><svg[^>]*>.*?<\/svg><span class="nh-label">Agent 新进展<\/span><span class="nh-text">已按你的选择执行，PR #123 已合并<\/span><\/div><\/div>/,
    );
    expect(rowOf(html, '一条新回复')).toContain('<span class="nh-label">Agent 新回复</span><span class="nh-text">已回复你的疑问</span>');
  });

  it('多条没看过：写条数；开头按纯文本', () => {
    const row = rowOf(html, '有两条新的');
    expect(row).toContain('<span class="nh-label">2 条 Agent 新回复</span>');
    expect(row).toContain('&lt;img src=x onerror=alert(1)&gt;');
    expect(row).not.toContain('<img');
  });

  it('看过的、没有回复的、旧服务端：不显示', () => {
    for (const t of ['都看过了', '没有回复', '旧服务端']) expect(rowOf(html, t)).not.toContain('notes-hint');
  });

  it('notesHintLabel', () => {
    expect(notesHintLabel(undefined)).toBeNull();
    expect(notesHintLabel(null)).toBeNull();
    expect(notesHintLabel(summary(0))).toBeNull();
    expect(notesHintLabel(summary(1))).toBe('Agent 新进展');
    expect(notesHintLabel(summary(1, { kind: 'comment_reply' }))).toBe('Agent 新回复');
    expect(notesHintLabel(summary(5))).toBe('5 条 Agent 新回复');
  });
});

describe('空间卡片：有 Agent 新回复的页面数', () => {
  const space = (unseenNotes?: number): SpaceDTO => ({
    id: 'sp_1',
    name: '个人基础设施',
    description: '',
    createdAt: '2026-12-01T00:00:00Z',
    updatedAt: '2026-12-01T00:00:00Z',
    counts: { pages: 4, pending: 1, reviewed: 0, archived: 0, folders: 1, keys: 1, ...(unseenNotes === undefined ? {} : { unseenNotes }) },
  });

  it('大于 0：统计下面一小行「N 份有 Agent 新回复」', () => {
    expect(render(<SpaceCard space={space(2)} />)).toMatch(/<\/div><p class="sc-notes"><svg[^>]*>.*?<\/svg>2 份有 Agent 新回复<\/p><\/div><\/a>$/);
  });

  it('0、旧服务端没有这个数：和以前一样', () => {
    const old = render(<SpaceCard space={space()} />);
    expect(old).not.toContain('sc-notes');
    expect(render(<SpaceCard space={space(0)} />)).toBe(old);
  });
});
