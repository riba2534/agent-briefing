/**
 * 最近一次是手指操作（data-input="touch"）时批阅视图的文案：说手指的用法，不提悬停和快捷键。
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { parseBriefing } from '../../shared/briefing';
import type { PageDetailResponse } from '../../shared/web-api';

vi.mock('../session', () => ({
  useSession: () => ({ status: 'ready', user: null, publicUrl: 'https://briefing.example.com', version: 'test', refresh: async () => {}, setAuth: () => {}, logout: async () => {} }),
}));
vi.mock('./PageQueue', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./PageQueue')>()),
  useReviewQueue: () => ({ queue: null, others: [], fresh: false, reload: () => {} }),
}));
vi.mock('../ui/viewport', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../ui/viewport')>()),
  useInputModality: () => 'touch',
  inputModality: () => 'touch',
}));

const { ReviewView } = await import('./ReviewView');

const source = readFileSync(fileURLToPath(new URL('../../shared/briefing/fixtures/example.md', import.meta.url)), 'utf8');

function detail(): PageDetailResponse {
  return {
    page: {
      id: 'pg_1',
      slug: null,
      title: '数据库每日备份方案',
      summary: '摘要',
      status: 'pending',
      version: 1,
      folderId: null,
      path: '/',
      requiredCount: 2,
      keyName: 'laptop-agent',
      updatedAt: '2026-12-04T02:42:00Z',
      space: { id: 'sp_1', name: '个人基础设施' },
      breadcrumbs: [],
      versions: [{ version: 1, createdAt: '2026-12-04T02:42:00Z', keyName: 'laptop-agent' }],
      currentVersion: 1,
    },
    version: { version: 1, source, keyName: 'laptop-agent', createdAt: '2026-12-04T02:42:00Z', isCurrent: true },
    review: null,
    annotations: [],
    previousAnnotations: [],
    previousReview: null,
  };
}

describe('触屏上的批阅视图', () => {
  const data = detail();
  const html = renderToStaticMarkup(
    <MemoryRouter initialEntries={['/p/pg_1']}>
      <ReviewView data={data} parsed={parseBriefing(data.version.source)} onReload={() => {}} onGoVersion={() => {}} />
    </MemoryRouter>,
  );

  it('概要卡说手指的用法：长按选字、点一下段落；不显示快捷键提示', () => {
    expect(html).toContain('长按选中正文里的文字可以写批注；点一下段落，可以给整段写批注。');
    expect(html).not.toContain('悬停段落右侧');
    expect(html).not.toContain('kbd-hint');
  });

  it('批注栏还没有批注时，说明屏幕下方的入口', () => {
    expect(html).toContain('长按选中正文里的文字，或点一下某一段，再点屏幕下方出现的按钮写批注。');
    expect(html).not.toContain('点「批注」写下意见');
  });

  it('还没选字、没点段落时底部没有操作条', () => {
    expect(html).not.toContain('touch-act');
    expect(html).toContain('<div class="dock">');
  });
});
