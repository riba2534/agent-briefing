/** 自定义视图的窗口和管理界面渲染出来的样子，以及换版本、检查结果的说法。 */
import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import type { ApiErrorItem } from '../../../shared/api-error';
import { FULL_SNAPSHOT } from '../../../shared/dashboard/fixture';
import { buildModel } from '../../../shared/dashboard/model';
import { normalizeSnapshot } from '../../../shared/dashboard/validate';
import type { DashboardTemplatesResponse, PublishDashboardTemplateRequest } from '../../../shared/dashboard/web';
import { ApiRequestError } from '../../api';
import { DashboardProvider, type DashboardContextValue } from '../context';
import { dashboardHref, EMPTY_QUERY } from '../url';

const mocks = vi.hoisted(() => ({ resource: { data: null as unknown, error: null as unknown, loading: false, reload: () => {} }, paths: [] as (string | null)[] }));
vi.mock('../../components/hooks', async (original) => ({
  ...(await original<object>()),
  useApiGet: (path: string | null) => {
    mocks.paths.push(path);
    return mocks.resource;
  },
}));

const { TemplateFrame } = await import('./TemplateFrame');
const { CheckView, LeaveConfirm, TemplateEditor, TemplateManager } = await import('./TemplateManager');
const { authorText, checkFailed, checkPassed, isDirty, savedText, sizeText, switchVersion } = await import('./manager');
const { STARTER_TEMPLATE } = await import('./starter');

const EVIL = '<img src=x onerror=alert(1)>';
const noop = () => {};

function render(node: ReactNode): string {
  const data = normalizeSnapshot(FULL_SNAPSHOT);
  const value: DashboardContextValue = {
    spaceId: 'sp_1',
    slug: 'work-progress',
    state: {
      slug: 'work-progress',
      revision: 1,
      checkedAt: '2026-01-15T02:00:00.000Z',
      updatedAt: '2026-01-15T02:00:00.000Z',
      data,
      fallback: {},
      unread: {},
      read: null,
      refs: {},
      pending: [],
      eventsCursor: null,
    hashes: {},
      template: null,
    },
    model: buildModel(data),
    now: new Date('2026-01-15T02:05:00Z'),
    stale: false,
    query: EMPTY_QUERY,
    href: (q) => dashboardHref('sp_1', 'work-progress', q),
    setQuery: noop,
    isUnread: () => false,
  };
  return renderToStaticMarkup(
    <MemoryRouter>
      <DashboardProvider value={value}>{node}</DashboardProvider>
    </MemoryRouter>,
  );
}

const LIST: DashboardTemplatesResponse = {
  published: 2,
  templates: [
    { version: 3, note: EVIL, bytes: 18342, createdAt: '2026-01-15T01:40:00.000Z', createdBy: { kind: 'key', name: 'laptop-agent' }, published: false },
    { version: 2, note: '加上下一步', bytes: 812, createdAt: '2026-01-14T12:00:00.000Z', createdBy: { kind: 'user', name: 'demo' }, published: true },
  ],
};

const manager = (over: Partial<typeof mocks.resource> = {}) => {
  mocks.resource = { data: null, error: null, loading: false, reload: noop, ...over };
  mocks.paths = [];
  return render(<TemplateManager onClose={noop} onChanged={noop} />);
};

describe('窗口', () => {
  it('iframe 的 sandbox 只有 allow-scripts，不带 Referer，没有别的放行；数据不写进页面的 HTML', () => {
    const html = render(<TemplateFrame template={{ version: 3, url: '/api/box/ab-dash.t/view' }} onFailed={noop} />);
    const iframe = /<iframe [^>]*>/.exec(html)![0];
    expect(iframe).toContain('sandbox="allow-scripts"');
    expect(iframe).toContain('src="/api/box/ab-dash.t/view"');
    expect(iframe).toContain('referrerPolicy="no-referrer"');
    expect(iframe).toContain('title="自定义视图"');
    expect(iframe).not.toMatch(/allow-same-origin|allow-popups|allow-forms|allow-top|allow-modals|srcdoc|\ballow=/);
    expect(html.match(/<iframe/g)).toHaveLength(1);
    expect(html).toContain('自定义视图，在隔离的窗口里运行');
    expect(html).not.toContain('家庭照片归档');
  });
});

describe('各版列表', () => {
  it('版本、备注、谁建的、时间、大小、在用的标记；在用的那版没有「用这一版」；备注只当文字', () => {
    const html = manager({ data: LIST });
    expect(mocks.paths).toEqual(['/api/web/spaces/sp_1/dashboards/work-progress/templates']);
    const [v3, v2] = html.split('<li class="tplm-row">').slice(1) as [string, string];
    expect(v3).toContain('第 3 版');
    expect(v3).toContain('&lt;img src=x onerror=alert(1)&gt;');
    expect(v3).toContain('laptop-agent 建的');
    expect(v3).toContain('25 分钟前');
    expect(v3).toContain('17.9 KB');
    expect(v3).not.toContain('在用');
    expect(v3).toContain('aria-label="用第 3 版"');
    expect(v2).toContain('<span class="chip">在用</span>');
    expect(v2).toContain('你在网页上建的');
    expect(v2).toContain('812 字节');
    expect(v2).not.toContain('用这一版');
    expect(html).toContain('现在用的是第 2 版');
    expect(html).toContain('回到默认视图');
    expect(html).not.toContain(EVIL);
  });

  it('说清楚自定义视图能做什么、不能做什么', () => {
    const html = manager({ data: LIST });
    for (const text of ['只换展示', '拿不到你的登录身份', '不能替你批阅', '出错时自动退回默认视图']) expect(html).toContain(text);
  });

  it('用着默认视图时不给「回到默认视图」；一版都没有时从起步模板开始', () => {
    expect(manager({ data: { ...LIST, published: null } })).toContain('现在用的是默认视图');
    const empty = manager({ data: { published: null, templates: [] } });
    expect(empty).toContain('从起步模板开始');
    expect(empty).not.toMatch(/新建一版|回到默认视图/);
  });

  it('取不到时给重试', () => {
    expect(manager({ error: new ApiRequestError(500, null, '请求失败（HTTP 500）') })).toContain('重试');
  });
});

describe('换在用的版本', () => {
  const run = async (put: (b: PublishDashboardTemplateRequest) => Promise<unknown>, version: number | null = 3) => {
    let refreshed = 0;
    const r = await switchVersion({ put, refresh: () => refreshed++ }, version, 2);
    return { ...r, refreshed };
  };
  const reject = (status: number, code: string) => () =>
    Promise.reject(new ApiRequestError(status, { error: { code, message: '服务端的说法' }, errors: [] }, 'x'));

  it('带上以为在用的那一版；成功后刷新', async () => {
    const sent: unknown[] = [];
    const put = async (b: PublishDashboardTemplateRequest) => void sent.push(b);
    expect(await run(put)).toEqual({ done: true, text: '已换成第 3 版', refreshed: 1 });
    expect(await run(put, null)).toEqual({ done: true, text: '已回到默认视图', refreshed: 1 });
    expect(sent).toEqual([
      { version: 3, expected: 2 },
      { version: null, expected: 2 },
    ]);
  });

  it('409：说明别处刚换过，刷新列表，不自己重试', async () => {
    let calls = 0;
    const r = await run(() => (calls++, reject(409, 'template_conflict')()));
    expect(r).toMatchObject({ done: false, refreshed: 1 });
    expect(r.text).toContain('别处刚换过');
    expect(calls).toBe(1);
  });

  it('那一版已经不在了也刷新；别的错误照原话说，不刷新', async () => {
    expect(await run(reject(404, 'template_not_found'))).toEqual({ done: false, text: '服务端的说法', refreshed: 1 });
    expect(await run(reject(500, 'internal'))).toEqual({ done: false, text: '服务端的说法', refreshed: 0 });
  });
});

describe('写新的一版', () => {
  const base = { ...STARTER_TEMPLATE, note: '' };

  it('起步模板填进三个文本框，另有备注', () => {
    const html = render(<TemplateEditor draft={base} onChange={noop} disabled={false} check={null} />);
    expect(html.match(/<textarea/g)).toHaveLength(3);
    expect(html).toContain('dashboard.onData((data) =&gt; {');
    expect(html).toContain('&lt;main id=&quot;projects&quot;&gt;');
    expect(html).toContain('备注（选填）');
    expect(html).toContain('maxLength="200"');
  });

  it('检查的警告：列出在哪一段、为什么，能保存；没有问题时直说', () => {
    const r = checkPassed({ warnings: [{ code: 'sandboxed_api', message: '用了 fetch，沙箱里不能联网', field: 'js' }] });
    const html = render(<CheckView result={r} />);
    expect(html).toContain('class="tplm-check warnings" role="status"');
    expect(html).toContain('<b>JS</b>用了 fetch，沙箱里不能联网');
    expect(render(<CheckView result={checkPassed({ warnings: [] })} />)).toContain('没有发现问题，可以保存');
  });

  it('错误全部列出来，标到那个输入框上；没连上服务器时说人话', () => {
    const errors: ApiErrorItem[] = [
      { code: 'too_large', message: '太大了', field: 'css', hint: '去掉内嵌的图片' },
      { code: 'other', message: '别的问题', field: 'constructor' },
    ];
    const r = checkFailed(new ApiRequestError(400, { error: errors[0]!, errors }, 'x'));
    expect(r).toEqual({
      kind: 'errors',
      lines: [
        { field: 'css', where: 'CSS', text: '太大了。去掉内嵌的图片' },
        { field: null, where: null, text: '别的问题' },
      ],
    });
    const html = render(<TemplateEditor draft={base} onChange={noop} disabled={false} check={r} />);
    expect(html.match(/tplm-code invalid/g)).toHaveLength(1);
    expect(html).toContain('role="alert"');
    const offline = checkFailed(new TypeError('Failed to fetch'));
    expect(offline).toMatchObject({ kind: 'failed', lines: [{ text: expect.stringContaining('连不上服务器') }] });
    expect(render(<CheckView result={offline} />)).toContain('写的内容还在');
  });

  it('改过才算没保存；要离开时问一句', () => {
    expect(isDirty({ ...base }, base)).toBe(false);
    for (const k of ['html', 'css', 'js', 'note'] as const) expect(isDirty({ ...base, [k]: 'x' }, base), k).toBe(true);
    const html = render(<LeaveConfirm onStay={noop} onDrop={noop} />);
    expect(html).toContain('还没有保存');
    expect(html).toContain('接着写');
  });

  it('保存后的说法：新的一版没有启用；内容和已有的一样时没有另存', () => {
    expect(savedText(4, [3, 2, 1])).toBe('已存为第 4 版，还没有启用。');
    expect(savedText(3, [3, 2, 1])).toBe('内容和第 3 版一样，没有另存一版。');
    expect([sizeText(1023), sizeText(1024)]).toEqual(['1023 字节', '1.0 KB']);
    expect(authorText({ kind: 'key', name: 'laptop-agent' })).toBe('laptop-agent 建的');
  });
});
