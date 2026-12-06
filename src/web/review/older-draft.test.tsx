/**
 * 断网时在旧版本填的草稿还没同步，Agent 就发了新版本：打开新版本时带上这份草稿（按题目预填、标沿用），并提示一句。
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { parseBriefing } from '../../shared/briefing';
import type { PageDetailResponse } from '../../shared/web-api';
import { draftStorageKey, type LocalDraft } from './draft';

const store = vi.hoisted(() => new Map<string, string>());
vi.mock('../ui/storage', () => ({
  browserStorage: () => ({
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  }),
}));
vi.mock('../session', () => ({
  useSession: () => ({ status: 'ready', user: null, publicUrl: 'https://briefing.example.com', version: 'test', refresh: async () => {}, setAuth: () => {}, logout: async () => {} }),
}));
vi.mock('./PageQueue', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./PageQueue')>()),
  useReviewQueue: () => ({ queue: null, others: [], fresh: false, reload: () => {} }),
}));

const { ReviewView } = await import('./ReviewView');

const source = readFileSync(fileURLToPath(new URL('../../shared/briefing/fixtures/example.md', import.meta.url)), 'utf8');

function detail(previousReview: PageDetailResponse['previousReview']): PageDetailResponse {
  const versions = [
    { version: 1, createdAt: '2026-12-03T02:42:00Z', keyName: 'laptop-agent' },
    { version: 2, createdAt: '2026-12-04T02:42:00Z', keyName: 'laptop-agent' },
  ];
  return {
    page: {
      id: 'pg_1',
      slug: null,
      title: '数据库每日备份方案',
      summary: '摘要',
      status: 'pending',
      version: 2,
      folderId: null,
      path: '/',
      requiredCount: 2,
      keyName: 'laptop-agent',
      updatedAt: '2026-12-04T02:42:00Z',
      space: { id: 'sp_1', name: '个人基础设施' },
      breadcrumbs: [],
      versions,
      currentVersion: 2,
    },
    version: { version: 2, source, keyName: 'laptop-agent', createdAt: '2026-12-04T02:42:00Z', isCurrent: true },
    review: null,
    annotations: [],
    previousAnnotations: [],
    previousReview,
  };
}

function render(data: PageDetailResponse): string {
  return renderToStaticMarkup(
    <MemoryRouter initialEntries={['/p/pg_1']}>
      <ReviewView data={data} parsed={parseBriefing(data.version.source)} onReload={() => {}} onGoVersion={() => {}} />
    </MemoryRouter>,
  );
}

const offline = (over: Partial<LocalDraft> = {}): LocalDraft => ({
  answers: { storage: { selected: ['s3'], other: null, text: null, note: null } },
  comment: '离线写的总评',
  savedAt: '2026-12-04T03:00:00.000Z',
  synced: false,
  baseUpdatedAt: '2026-12-03T03:00:00.000Z',
  ...over,
});

const nasOnV1: PageDetailResponse['previousReview'] = { comment: '', submitted: true, decisions: {}, version: 1, answers: { storage: { selected: ['nas'], other: null, text: null, note: null } } };

describe('断网时在旧版本填的草稿', () => {
  beforeEach(() => store.clear());

  it('第 1 版没同步的草稿带到第 2 版：按题目预填、标沿用，总评也带上，并提示这是本机还没同步的草稿', () => {
    store.set(draftStorageKey('pg_1', 1), JSON.stringify(offline()));
    const html = render(detail(nasOnV1));
    expect(html).toContain('你选：对象存储（S3 兼容）');
    expect(html).not.toContain('你选：家里的 NAS');
    expect(html).toContain('<span class="chip outline carried">沿用第 1 版</span>');
    expect(html).toContain('答案沿用第 1 版');
    expect(html).toContain('value="离线写的总评"');
    expect(html).toContain('<div class="banner warn older-draft">');
    expect(html).toContain('你在第 1 版填的内容还没同步到服务器，Agent 就发了第 2 版。');
    expect(html).toContain('已按题目带到这一版（标「沿用第 1 版」）');
  });

  it('旧版本的草稿已经同步过：照旧用服务端上一版的批阅预填，没有提示', () => {
    store.set(draftStorageKey('pg_1', 1), JSON.stringify(offline({ synced: true })));
    const html = render(detail(nasOnV1));
    expect(html).toContain('你选：家里的 NAS');
    expect(html).not.toContain('older-draft');
  });
});
