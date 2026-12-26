import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { parseBriefing } from '../../shared/briefing';
import type { PageDetailResponse, ReviewDTO } from '../../shared/web-api';
import type { QueueState } from './PageQueue';

const mocks = vi.hoisted(() => ({
  session: {
    status: 'ready' as const,
    user: null,
    publicUrl: 'https://briefing.example.com',
    version: 'test',
    refresh: async () => {},
    setAuth: () => {},
    logout: async () => {},
  },
  /** 批阅视图里的待批阅队列（真实实现在 effect 里请求接口，服务端渲染时不会执行）。 */
  queue: { queue: null, others: [], fresh: false, reload: () => {}, adopt: () => {}, refresh: () => {} } as QueueState,
}));
vi.mock('../session', () => ({ useSession: () => mocks.session }));
vi.mock('./PageQueue', async (importOriginal) => ({ ...(await importOriginal<typeof import('./PageQueue')>()), useReviewQueue: () => mocks.queue }));

const { BriefingDocument } = await import('./markdown');
const { ReviewView } = await import('./ReviewView');
const { AdvanceNotice, NextUp, QueueNav } = await import('./PageQueue');
const { AnnotationPopover } = await import('./annotations');

const example = readFileSync(fileURLToPath(new URL('../../shared/briefing/fixtures/example.md', import.meta.url)), 'utf8');

const FRONT = '---\ntitle: 测试页\nsummary: 测试\n---\n\n';

function renderDoc(markdown: string): string {
  const parsed = parseBriefing(FRONT + markdown);
  return renderToStaticMarkup(<BriefingDocument blocks={parsed.blocks} renderDecision={() => <div className="decision-stub" />} />);
}

function detail(over: Partial<PageDetailResponse> = {}, source = example): PageDetailResponse {
  return {
    page: {
      id: 'pg_1',
      slug: 'db-daily-backup',
      title: '数据库每日备份方案',
      summary: '摘要',
      status: 'pending',
      version: 2,
      folderId: 'fd_b',
      path: '/基础设施/备份',
      requiredCount: 2,
      keyName: 'laptop-agent',
      updatedAt: '2026-12-04T02:42:00Z',
      space: { id: 'sp_1', name: '个人基础设施' },
      breadcrumbs: [
        { id: 'fd_a', name: '基础设施' },
        { id: 'fd_b', name: '备份' },
      ],
      versions: [
        { version: 1, createdAt: '2026-12-03T02:42:00Z', keyName: 'laptop-agent' },
        { version: 2, createdAt: '2026-12-04T02:42:00Z', keyName: 'laptop-agent' },
      ],
      currentVersion: 2,
    },
    version: { version: 2, source, keyName: 'laptop-agent', createdAt: '2026-12-04T02:42:00Z', isCurrent: true },
    review: null,
    annotations: [],
    previousAnnotations: [],
    previousReview: null,
    ...over,
  };
}

function renderView(data: PageDetailResponse): string {
  const parsed = parseBriefing(data.version.source);
  return wrap(<ReviewView data={data} parsed={parsed} onReload={() => {}} onGoVersion={() => {}} />);
}

function wrap(node: ReactNode): string {
  return renderToStaticMarkup(<MemoryRouter initialEntries={['/p/pg_1']}>{node}</MemoryRouter>);
}

/** 输出里不能出现可执行的东西：script 元素、javascript: 链接、加载外部图片的 img、on* 事件属性。 */
function expectInert(html: string) {
  expect(html).not.toMatch(/<script/i);
  // 属性值里不能出现 javascript: / vbscript:（作为纯文本显示可以）
  expect(html).not.toMatch(/="[^"]*(javascript|vbscript):/i);
  expect(html).not.toMatch(/<img/i);
  expect(html).not.toMatch(/<iframe|<object|<embed|<svg[^>]*\sonload/i);
  expect(html).not.toMatch(/<[^>]+\son[a-z]+\s*=/i);
  expect(html).not.toMatch(/href="data:/i);
}

describe('渲染 fixtures/example.md', () => {
  const parsed = parseBriefing(example);
  const html = renderView(detail());

  it('解析成功，每个顶层块都带 data-block，二级标题带锚点 id', () => {
    expect(parsed.ok).toBe(true);
    for (const b of parsed.blocks) expect(html).toContain(`data-block="${b.id}"`);
    for (const t of parsed.toc) {
      expect(html).toContain(`id="h-${t.blockId}"`);
      expect(html).toContain(`href="#h-${t.blockId}"`);
    }
  });

  it('页头、概要卡与阶段条', () => {
    expect(html).toContain('<h1 tabindex="-1">数据库每日备份方案</h1>');
    expect(html).toContain('待批阅');
    expect(html).toContain('db-daily-backup');
    expect(html).toContain('v2（最新）');
    expect(html).toContain('这是什么事');
    expect(html).toMatch(/step done.*调研/);
    expect(html).toMatch(/step cur.*出方案/);
    expect(html).toContain('每天 03:00 用 VACUUM INTO 生成快照');
    expect(html).toContain('需要你决定 · 必答 0/2');
    // Agent 的推荐 = 强调色 + ✦；没答的必答题 = 琥珀点（needs），两者分开
    expect(html).toMatch(/<span class="ans rec"><svg[^>]*>.*?<\/svg>推荐 对象存储（S3 兼容）<\/span>/);
    expect(html).toMatch(/<button type="button" class="todo glass-row"><span class="mark needs"/);
    expect(html).toContain('（可不答）');
    expect(html).toMatch(/<button type="button" class="btn accent"><svg[^>]*>.*?<\/svg>全部按推荐<\/button>/);
  });

  it('任务列表、表格、提示框、行内代码', () => {
    expect(html).toContain('class="tasks"');
    expect(html).toMatch(/class="tick on"/);
    expect(html).toMatch(/class="tick"/);
    expect(html).toContain('<div class="tbl"><table>');
    expect(html).toContain('<th>步骤</th>');
    expect(html).toContain('alert alert-warning');
    expect(html).toContain('恢复流程还没演练过');
    expect(html).not.toContain('[!WARNING]');
    expect(html).toContain('<code>blog.db</code>');
  });

  it('选择题卡片：推荐项、推荐理由、其他、多选、填空', () => {
    expect(html).toContain('id="dec-storage"');
    expect(html).toContain('id="dec-extra"');
    expect(html).toMatch(/<span class="chip rec"><svg[^>]*>.*?<\/svg>推荐：对象存储（S3 兼容）<\/span>/);
    expect(html).toContain('推荐理由：成本低，而且和服务器分开放，整机故障也能恢复。');
    expect(html).toMatch(/class="opt is-rec"/);
    expect(html).toContain('value="_other"');
    expect(html).toContain('type="checkbox"');
    expect(html).toContain('placeholder="例如 Caddy 的配置目录；没有就留空"');
    expect(html).toContain('按推荐选');
    expect(html).toContain('+ 备注');
    expect(html).not.toContain('```decision');
  });

  it('底部提交栏', () => {
    expect(html).toMatch(/必答 <b>0<\/b>\/<b>2<\/b><span class="pt-anno"> · 批注 <b>0<\/b><\/span>/);
    // 「批注 N」和「总评」都在提交栏里，不另外浮在提交栏上方
    const bar = html.slice(html.indexOf('class="submit-bar'), html.indexOf('</div></div></div><aside'));
    expect(bar).toMatch(/<button type="button" class="btn sm fill anno-btn" aria-expanded="false"><svg[^>]*>.*?<\/svg><span>批注 <b>0<\/b><\/span><\/button>/);
    expect(bar).toMatch(/<button type="button" class="btn sm fill comment-toggle" aria-expanded="false" aria-controls="review-comment" aria-label="总评">总评<\/button>/);
    expect(bar).toContain('id="review-comment"');
    expect(html).not.toContain('class="fab"');
    expect(html).toContain('同意并提交');
    expect(html).toMatch(/<input[^>]*aria-label="总评"[^>]*maxLength="10000"|<input[^>]*maxLength="10000"[^>]*aria-label="总评"/);
    expect(html).toContain('要求修改');
    expect(html).toContain('否决');
    expectInert(html);
  });
});

describe('恶意 Markdown', () => {
  const evil = [
    '## 背景',
    '<script>alert(1)</script>',
    '',
    '段落里的 <img src=x onerror=alert(1)> 行内 HTML，还有 <b onclick="alert(1)">粗体</b>。',
    '',
    '[x](javascript:alert(1)) [y](JAVASCRIPT:alert(1)) [z]( javascript:alert(1)) [w](vbscript:msgbox) [d](data:text/html,hi) [h](javascript://example.com/%0Aalert(1))',
    '',
    '<javascript:alert(1)>',
    '',
    '[ref][r1]',
    '',
    '[r1]: javascript:alert(2)',
    '',
    '![t](https://evil.example.net/a.png)',
    '',
    '![s](javascript:alert(3)) ![d](data:image/png;base64,AAAA)',
    '',
    '[![嵌套](https://evil.example.net/b.png)](https://example.com/page)',
    '',
    '<iframe src="https://evil.example.net"></iframe>',
    '',
    '> [!NOTE]',
    '> <svg onload=alert(1)></svg> 提示',
  ].join('\n');
  const html = renderDoc(evil);

  it('没有 script、javascript: 链接、外部图片、on* 属性', () => {
    expectInert(html);
    expect(html).not.toContain('<iframe');
    expect(html).not.toContain('onerror');
  });

  it('不允许的链接只留文字', () => {
    expect(html).toContain('<span class="link-plain">x</span>');
    expect(html).toContain('<span class="link-plain">ref</span>');
    expect(html).toContain('<span class="link-plain">h</span>');
    expect(html).toContain('<span class="link-plain">javascript:alert(1)</span>');
    expect(html).not.toMatch(/<a [^>]*href="(?!https?:|mailto:)/);
  });

  it('外链图片显示成「图片：alt（域名）」的链接，在新标签页打开', () => {
    expect(html).toMatch(
      /<a class="img-link" href="https:\/\/evil\.example\.net\/a\.png" target="_blank" rel="noopener noreferrer"[^>]*>.*图片：t<span class="link-domain">（evil\.example\.net）<\/span><\/a>/,
    );
    // 不允许的图片地址：纯文本
    expect(html).toContain('图片：s');
    expect(html).toContain('图片：d');
    // 链接里的图片不再嵌套 <a>
    expect(html).toContain('<span class="img-link plain" data-nq="">图片：嵌套<span class="link-domain">（evil.example.net）</span></span>');
  });
});

describe('其他内容块', () => {
  it('链接新标签页打开，旁边显示真实域名；只有文字恰好是主机名时不重复显示', () => {
    const html = renderDoc('[文档](https://docs.example.com/x) 和 https://example.com/y 和 [example.com](https://example.com/z) 和 [写信](mailto:ops@example.com)');
    expect(html).toContain(
      '<a href="https://docs.example.com/x" target="_blank" rel="noopener noreferrer">文档</a><span class="link-domain" data-nq="">（docs.example.com）</span>',
    );
    expect(html).toContain(
      '<a href="https://example.com/y" target="_blank" rel="noopener noreferrer">https://example.com/y</a><span class="link-domain" data-nq="">（example.com）</span>',
    );
    expect(html).toContain('<a href="https://example.com/z" target="_blank" rel="noopener noreferrer">example.com</a> 和');
    expect(html).toContain('（邮件：ops@example.com）');
  });

  it('藏起真实去向的链接：带用户名的地址只留文字，mailto 去掉参数', () => {
    const html = renderDoc(
      '[https://paypal.com@evil.example](https://paypal.com@evil.example) 和 [https://paypal.com](https://evil.example/x) 和 [老板](mailto:boss@corp.example?bcc=attacker@evil.example&body=hi)',
    );
    expect(html).toContain('<span class="link-plain">https://paypal.com@evil.example</span>');
    expect(html).not.toContain('href="https://paypal.com@evil.example');
    expect(html).toContain('>https://paypal.com</a><span class="link-domain" data-nq="">（evil.example）</span>');
    expect(html).toContain('<a href="mailto:boss@corp.example" target="_blank" rel="noopener noreferrer">老板</a>');
    expect(html).toContain('（邮件：boss@corp.example）');
    expect(html).not.toContain('bcc');
    expect(html).not.toContain('attacker');
  });

  it('五种提示框', () => {
    const html = renderDoc(['note', 'tip', 'important', 'warning', 'caution'].map((k) => `> [!${k.toUpperCase()}]\n> ${k} 内容`).join('\n\n'));
    for (const k of ['note', 'tip', 'important', 'warning', 'caution']) expect(html).toContain(`alert alert-${k}`);
    for (const label of ['说明', '提示', '重要', '注意', '警告']) expect(html).toContain(label);
  });

  it('超过 40 行的代码块默认折叠；diff 按行着色', () => {
    const long = Array.from({ length: 45 }, (_, i) => `line ${i}`).join('\n');
    const html = renderDoc(`\`\`\`sh\n${long}\n\`\`\`\n\n\`\`\`diff\n--- a\n+++ b\n@@ -1 +1 @@\n-old\n+new\n same\n\`\`\``);
    expect(html).toContain('class="code folded"');
    expect(html).toContain('展开全部 45 行');
    expect(html).toContain('<span class="dl add">+new</span>');
    expect(html).toContain('<span class="dl del">-old</span>');
    expect(html).toContain('<span class="dl meta">+++ b</span>');
    expect(html).toContain('<span class="dl hunk">@@ -1 +1 @@</span>');
    const short = renderDoc('```\na\nb\n```');
    expect(short).toContain('class="code"');
    expect(short).not.toContain('展开全部');
  });

  it('有序列表、引用、删除线、换行、分割线、脚注', () => {
    const html = renderDoc('3. 三\n4. 四\n\n> 引用\n\n~~删掉~~ 行尾  \n换行\n\n---\n\n注[^1]\n\n[^1]: 脚注内容');
    expect(html).toContain('<ol start="3">');
    expect(html).toContain('<blockquote>');
    expect(html).toContain('<del>删掉</del>');
    expect(html).toContain('<br/>');
    expect(html).toMatch(/<hr data-block="b\d+"\/>/);
    expect(html).toContain('脚注内容');
  });
});

describe('批阅状态', () => {
  const submitted: ReviewDTO = {
    id: 'rv_1',
    version: 2,
    state: 'submitted',
    verdict: 'revise',
    comment: '方向可以，补上 Caddy 配置',
    answers: { storage: { selected: ['s3'], other: null, text: null, note: null } },
    updatedAt: '2026-12-04T02:58:00Z',
    submittedAt: '2026-12-04T02:58:00Z',
    collectedAt: null,
    collectedByKeyName: null,
  };

  it('已提交：横幅显示结论，提供修改批阅和复制提示，选项只读', () => {
    const html = renderView(detail({ review: submitted, page: { ...detail().page, status: 'reviewed' } }));
    expect(html).toContain('提交了批阅，结论');
    expect(html).toContain('要求修改');
    expect(html).toContain('修改批阅');
    expect(html).toContain('复制给 Agent 的提示');
    expect(html).toContain('review-page locked');
    expect(html).toContain('你选：对象存储（S3 兼容）');
    expect(html).not.toContain('同意并提交');
    expect(html).not.toContain('blk-add');
  });

  it('已被取走：显示哪个 key 取走，不能再修改', () => {
    const html = renderView(
      detail({
        review: { ...submitted, collectedAt: '2026-12-04T03:03:00Z', collectedByKeyName: 'laptop-agent' },
        page: { ...detail().page, status: 'collected' },
      }),
    );
    expect(html).toMatch(/已被取走<\/span><span class="grow">laptop-agent /);
    expect(html).toContain('取走了批阅结果');
    expect(html).not.toContain('修改批阅');
  });

  it('旧版本整页只读', () => {
    const d = detail();
    const html = renderView({ ...d, version: { ...d.version, version: 1, isCurrent: false } });
    expect(html).toContain('旧版本');
    expect(html).toContain('查看最新版');
    expect(html).not.toContain('同意并提交');
  });

  it('新版本按上一版答案预填并标「沿用第 1 版」，提示上一版批注', () => {
    const html = renderView(
      detail({
        previousReview: { comment: '', submitted: true, decisions: {}, version: 1, answers: { storage: { selected: ['nas'], other: null, text: null, note: null }, gone: { selected: ['x'], other: null, text: null, note: null } } },
        previousAnnotations: [
          {
            id: 'an_1',
            version: 1,
            anchor: { type: 'text', block: 'b5', section: '方案', quote: { exact: '每天凌晨 2 点生成快照', prefix: '', suffix: '' } },
            kind: 'change_request',
            body: '2 点有日志轮转，换个时间。',
            status: 'open',
            agentReply: '已改为 03:00。',
            agentReplyVersion: 2,
            createdAt: '2026-12-03T03:00:00Z',
            updatedAt: '2026-12-03T03:00:00Z',
            fromVersion: 1,
            placement: null,
            submitted: true,
          },
        ],
      }),
    );
    expect(html).toContain('<span class="chip outline carried">沿用第 1 版</span>');
    expect(html).toContain('答案沿用第 1 版');
    expect(html).toContain('你选：家里的 NAS');
    expect(html).toContain('上一版的批注 · 已发给 Agent <span class="n">1</span>');
    expect(html).not.toContain('上一版没发出的批注');
    expect(html).toContain('Agent 回复');
    expect(html).toContain('标为已解决');
    expect(html).toContain('<b>1 条批注</b>');
  });
});

describe('做完一题去下一题', () => {
  const draft = (answers: ReviewDTO['answers']): ReviewDTO => ({
    id: 'rv_1',
    version: 2,
    state: 'draft',
    verdict: null,
    comment: '',
    answers,
    updatedAt: '2026-12-04T02:50:00Z',
    submittedAt: null,
    collectedAt: null,
    collectedByKeyName: null,
  });
  const pick = (id: string) => ({ selected: [id], other: null, text: null, note: null });
  /** 某道题卡片的 HTML（到下一张卡片或正文结束为止）。 */
  const card = (html: string, id: string) => {
    const start = html.indexOf(`id="dec-${id}"`);
    const rest = html.slice(start + 1);
    const end = rest.search(/id="dec-|<\/article>/);
    return rest.slice(0, end);
  };

  it('还没答：卡片上没有去向；提交栏有「下一题」和键帽 J，概要卡提示快捷键', () => {
    const html = renderView(detail());
    expect(html).not.toContain('class="dec-next"');
    expect(html).toMatch(/<button type="button" class="btn sm fill next-btn" aria-label="下一题：跳到下一道还没答的题" aria-keyshortcuts="J"[^>]*>下一题<kbd aria-hidden="true">J<\/kbd><\/button>/);
    expect(html).toContain('<span class="ov-hint kbd-hint"><kbd>J</kbd> 下一题 <kbd>K</kbd> 上一题</span>');
    expect(html).not.toContain('btn primary ready');
  });

  it('答完一题：卡片底部出现「下一题」，写明是第几题、问的什么；其他卡片不变', () => {
    const html = renderView(detail({ review: draft({ storage: pick('s3') }) }));
    expect(card(html, 'storage')).toMatch(/<div class="dec-next"><button type="button" class="btn sm dn-btn"><span class="dn-k">下一题<\/span><span class="dn-q">第 2 题：备份保留多久？<\/span>/);
    expect(card(html, 'retention')).not.toContain('dec-next');
  });

  it('必答都答完：先给「去提交」，再给还没答的可不答题；「同意并提交」突出显示', () => {
    const html = renderView(detail({ review: draft({ storage: pick('s3'), retention: pick('o2') }) }));
    const c = card(html, 'retention');
    expect(c).toMatch(/<div class="dec-next"><button type="button" class="btn sm dn-btn dn-submit">必答都答完了，去提交<svg/);
    expect(c).toMatch(/<button type="button" class="btn sm fill dn-btn"><span class="dn-k">下一题（可不答）<\/span><span class="dn-q">第 3 题：备份失败时怎么通知你？<\/span>/);
    expect(html).toContain('class="btn primary ready"');
    expect(html).toContain('next-btn');
  });

  it('全部答完：卡片只剩「去提交」，提交栏不再有「下一题」', () => {
    const answers = { storage: pick('s3'), retention: pick('o2'), notify: pick('o1'), extra: { selected: [], other: null, text: '/etc/caddy', note: null } };
    const html = renderView(detail({ review: draft(answers) }));
    expect(card(html, 'extra')).toContain('全部答完了，去提交');
    expect(card(html, 'extra')).not.toContain('dn-k');
    expect(html).not.toContain('next-btn');
    expect(html).toContain('kbd-hint');
  });
});

describe('待批阅队列：上一份、下一份', () => {
  const wrapped = (node: ReactNode) => renderToStaticMarkup(<MemoryRouter>{node}</MemoryRouter>);
  const evilTitle = '<script>alert(1)</script><b>下一份方案</b>';

  it('页头：第几份、共几份，上一份、下一份是链接，读屏能听到去哪；标题按纯文本显示', () => {
    const html = wrapped(<QueueNav queue={{ total: 3, position: 2, prev: { id: 'pg_a', title: '迁移日志' }, next: { id: 'pg_b', title: evilTitle } }} />);
    expect(html).toContain('<nav class="queue-nav" aria-label="待批阅的页面">');
    expect(html).toContain('待批阅 <b>2</b>/3');
    expect(html).toContain('第 2 份待批阅，共 3 份');
    expect(html).toMatch(/<a class="btn sm q-btn prev" aria-label="上一份待批阅：迁移日志" title="迁移日志" href="\/p\/pg_a"/);
    expect(html).toContain('href="/p/pg_b"');
    expect(html).toContain('aria-label="下一份待批阅：&lt;script&gt;alert(1)&lt;/script&gt;&lt;b&gt;下一份方案&lt;/b&gt;"');
    expect(html).not.toContain('<b>下一份方案');
    expectInert(html);
  });

  it('首尾：没有的一侧是禁用的按钮；当前页不是待批阅时只显示还有几份和下一份；队列空了不显示', () => {
    const first = wrapped(<QueueNav queue={{ total: 2, position: 1, prev: null, next: { id: 'pg_b', title: 'B' } }} />);
    expect(first).toMatch(/<button type="button" class="btn sm q-btn prev" disabled="" aria-label="上一份：没有了">/);
    const done = wrapped(<QueueNav queue={{ total: 2, position: null, prev: null, next: { id: 'pg_b', title: 'B' } }} />);
    expect(done).toContain('还有 <b>2</b> 份待批阅');
    expect(done).not.toContain('q-btn prev');
    expect(wrapped(<QueueNav queue={{ total: 0, position: null, prev: null, next: null }} />)).toBe('');
    expect(wrapped(<QueueNav queue={null} />)).toBe('');
  });

  it('批完之后：「下一份待批阅：标题」和打开它的按钮', () => {
    const html = wrapped(
      <NextUp queue={{ total: 2, position: null, prev: null, next: { id: 'pg_b', title: evilTitle } }} others={[]} space={{ id: 'sp_1', name: '个人基础设施' }} actionRef={{ current: null }} />,
    );
    expect(html).toContain('下一份待批阅 · 还有 2 份');
    expect(html).toContain('<div class="nu-title">&lt;script&gt;alert(1)&lt;/script&gt;&lt;b&gt;下一份方案&lt;/b&gt;</div>');
    expect(html).toMatch(/<a class="btn sm primary" aria-label="打开下一份：&lt;script&gt;[^"]*" href="\/p\/pg_b"[^>]*>打开下一份<svg/);
    expectInert(html);
  });

  it('这个空间批完了：说清楚，给回到列表的入口；别的空间还有待批阅时给去那里的入口', () => {
    const none = { total: 0, position: null, prev: null, next: null };
    const space = { id: 'sp_1', name: '个人基础设施' };
    const alone = wrapped(<NextUp queue={none} others={[]} space={space} actionRef={{ current: null }} />);
    expect(alone).toContain('「个人基础设施」里的待批阅都批完了。');
    expect(alone).toMatch(/<a class="btn sm" href="\/s\/sp_1\?status=all"[^>]*>回到页面列表<\/a>/);
    expect(alone).not.toContain('别的空间');
    const others = [
      { id: 'sp_2', name: '运维<b>', pending: 3 },
      { id: 'sp_3', name: '前端', pending: 1 },
    ];
    const more = wrapped(<NextUp queue={none} others={others} space={space} actionRef={{ current: null }} />);
    expect(more).toContain('别的空间还有：');
    expect(more).toMatch(/<a href="\/s\/sp_2\?status=pending"[^>]*>运维&lt;b&gt;<\/a> 3 份/);
    expect(more).toMatch(/<a href="\/s\/sp_3\?status=pending"[^>]*>前端<\/a> 1 份/);
    expect(more).toMatch(/<a class="btn sm primary" aria-label="去「运维&lt;b&gt;」的待批阅" href="\/s\/sp_2\?status=pending"/);
    expect(more).toMatch(/<a class="btn sm" href="\/s\/sp_1\?status=all"[^>]*>回到页面列表<\/a>/);
  });

  it('批阅视图里：页头显示位置；提交后提示条和提交栏都有「下一份」', () => {
    const queue = { total: 3, position: 1, prev: null, next: { id: 'pg_2', title: '第二份方案' } };
    mocks.queue = { queue, others: [], fresh: true, reload: () => {}, adopt: () => {}, refresh: () => {} };
    try {
      const pending = renderView(detail());
      expect(pending).toContain('待批阅 <b>1</b>/3');
      expect(pending).not.toContain('next-up');
      const reviewed = renderView(
        detail({
          review: {
            id: 'rv_1',
            version: 2,
            state: 'submitted',
            verdict: 'approve',
            comment: '',
            answers: {},
            updatedAt: '2026-12-04T02:58:00Z',
            submittedAt: '2026-12-04T02:58:00Z',
            collectedAt: null,
            collectedByKeyName: null,
          },
          page: { ...detail().page, status: 'reviewed' },
        }),
      );
      expect(reviewed).toContain('<section class="banner next-up" aria-label="下一份待批阅">');
      expect(reviewed).toContain('<div class="nu-title">第二份方案</div>');
      expect(reviewed).toMatch(/<span class="done-acts has-next">.*<a class="btn sm primary" aria-label="下一份待批阅：第二份方案" title="第二份方案" href="\/p\/pg_2"[^>]*>下一份<svg/);
      // 有下一份时「复制给 Agent 的提示」让出主按钮
      expect(reviewed).toContain('<button type="button" class="btn sm"><span class="lbl-long">复制给 Agent 的提示</span><span class="lbl-short">复制提示</span></button>');
      mocks.queue = { ...mocks.queue, fresh: false };
      const stale = renderView(detail({ review: null, page: { ...detail().page, status: 'reviewed' } }));
      expect(stale).not.toContain('next-up');
    } finally {
      mocks.queue = { queue: null, others: [], fresh: false, reload: () => {}, adopt: () => {}, refresh: () => {} };
    }
  });

  it('提交后自动进入下一份：页头下面提示上一份的标题和结论，「返回查看」回到上一份；标题按纯文本显示', () => {
    for (const [verdict, label] of [
      ['approve', '同意'],
      ['revise', '要求修改'],
      ['reject', '否决'],
    ] as const) {
      const html = wrapped(<AdvanceNotice from={{ id: 'pg_a', title: evilTitle, verdict }} msgId="adv-msg" onDismiss={() => {}} />);
      expect(html).toContain('<div class="advanced"><div class="adv-inner"><section class="banner ok adv" aria-label="上一份已提交">');
      expect(html).toContain('<div class="grow" id="adv-msg">已提交「<b class="adv-title">&lt;script&gt;alert(1)&lt;/script&gt;&lt;b&gt;下一份方案&lt;/b&gt;</b>」，结论 ');
      expect(html).toContain(`<span class="verdict v-${verdict}">`);
      expect(html).toContain(`${label}</span>`);
      expect(html).toContain('<span class="sr-only">。现在打开的是下一份待批阅。</span>');
      expect(html).toMatch(/<a class="btn sm" aria-label="返回查看上一份：&lt;script&gt;[^"]*" href="\/p\/pg_a"[^>]*>返回查看<\/a>/);
      expect(html).not.toContain('<b>下一份方案');
      expectInert(html);
    }
    expect(wrapped(<AdvanceNotice from={{ id: 'pg_a', title: '', verdict: 'approve' }} msgId="m" onDismiss={() => {}} />)).toContain('已提交「<b class="adv-title">（无标题）</b>」');
  });

  it('批阅视图里：从上一份自动进来时提示在页头和其他提示条之间，标题的说明指向它；平时没有', () => {
    const parsed = parseBriefing(example);
    const html = wrap(
      <ReviewView data={detail()} parsed={parsed} onReload={() => {}} onGoVersion={() => {}} advancedFrom={{ id: 'pg_0', title: '迁移日志', verdict: 'revise' }} />,
    );
    const id = /<h1 tabindex="-1" aria-describedby="([^"]+)">/.exec(html)?.[1];
    expect(id).toBeTruthy();
    expect(html).toContain(`<div class="grow" id="${id}">已提交「<b class="adv-title">迁移日志</b>」`);
    expect(html.indexOf('</header>')).toBeLessThan(html.indexOf('class="advanced"'));
    expect(html.indexOf('class="advanced"')).toBeLessThan(html.indexOf('class="r-banners"'));
    const plain = renderView(detail());
    expect(plain).toContain('<h1 tabindex="-1">');
    expect(plain).not.toContain('class="advanced"');
  });
});

describe('手机和平板', () => {
  it('正文里指向本站应用页面的链接：站内地址、不开新窗口，带 data-in-app；外链照旧新标签页打开', () => {
    const md = '见 [上一版](https://briefing.example.com/p/pg_2?v=1) 和 [外部](https://docs.example.com/x)，[说明](https://briefing.example.com/agent-guide.md)';
    const parsed = parseBriefing(FRONT + md);
    const html = renderToStaticMarkup(<BriefingDocument blocks={parsed.blocks} renderDecision={() => null} origin="https://briefing.example.com" />);
    expect(html).toContain('<a href="/p/pg_2?v=1" data-in-app="">上一版</a><span class="link-domain" data-nq="">（briefing.example.com）</span>');
    expect(html).toContain('<a href="https://docs.example.com/x" target="_blank" rel="noopener noreferrer">外部</a>');
    expect(html).toContain('<a href="https://briefing.example.com/agent-guide.md" target="_blank" rel="noopener noreferrer">说明</a>');
    // 不知道当前来源时一律新标签页打开
    const plain = renderToStaticMarkup(<BriefingDocument blocks={parsed.blocks} renderDecision={() => null} />);
    expect(plain).toContain('<a href="https://briefing.example.com/p/pg_2?v=1" target="_blank" rel="noopener noreferrer">上一版</a>');
    expect(plain).not.toContain('data-in-app');
    expectInert(html);
  });

  it('触屏上点选的段落淡淡标出（blk-picked），标题不能点选', () => {
    const parsed = parseBriefing(FRONT + '## 标题\n\n第一段\n\n第二段');
    const para = parsed.blocks.find((b) => b.node.type === 'paragraph')!;
    const html = renderToStaticMarkup(<BriefingDocument blocks={parsed.blocks} renderDecision={() => null} onBlockAnnotate={() => {}} pickedBlock={para.id} />);
    expect(html).toContain(`<div class="blk blk-picked" data-block="${para.id}">`);
    expect(html.match(/blk-picked/g)).toHaveLength(1);
  });

  it('写批注：触屏是贴底的面板（带小横条），鼠标是定位在选区旁的气泡', () => {
    const sheet = renderToStaticMarkup(<AnnotationPopover state={{ x: 10, y: 20, preview: '选中的文字', sheet: true }} onSave={async () => true} onCancel={() => {}} />);
    expect(sheet).toMatch(/^<div class="pop as-sheet" role="dialog" aria-label="写批注"><span class="sheet-grip" aria-hidden="true"><\/span><div class="qt">选中的文字<\/div>/);
    expect(sheet).not.toContain('style=');
    const bubble = renderToStaticMarkup(<AnnotationPopover state={{ x: 10, y: 20, preview: '选中的文字' }} onSave={async () => true} onCancel={() => {}} />);
    expect(bubble).toMatch(/^<div class="pop" style="left:10px;top:20px" role="dialog" aria-label="写批注">/);
    expect(bubble).not.toContain('sheet-grip');
  });

  it('提交栏里留着离线说明的位置（role=status，空的时候不显示）；鼠标用的说明和快捷键提示照旧', () => {
    const html = renderView(detail());
    expect(html).toContain('<div class="sync-note" role="status"></div>');
    expect(html).toContain('选中正文任意文字可以写批注；悬停段落右侧也有批注按钮。');
    expect(html).toContain('kbd-hint');
    expect(html).toContain('选中正文里的文字，点「批注」写下意见');
    expect(html).not.toContain('touch-act');
  });

  it('已归档的待批阅页面：只读，横幅和提交栏都给「恢复」，没有提交按钮', () => {
    const base = detail();
    const html = renderView(detail({ page: { ...base.page, status: 'archived' } }));
    expect(html).toContain('这个页面已归档。');
    expect(html).toContain('恢复后才能批阅');
    expect(html).toContain('Agent 也不会再等结果');
    expect(html.match(/>恢复</g)).toHaveLength(2);
    expect(html).not.toContain('同意并提交');
    expect(html).not.toContain('全部按推荐');
  });
});

