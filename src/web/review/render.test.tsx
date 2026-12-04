import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { parseBriefing } from '../../shared/briefing';
import type { PageDetailResponse, ReviewDTO } from '../../shared/web-api';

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
}));
vi.mock('../session', () => ({ useSession: () => mocks.session }));

const { BriefingDocument } = await import('./markdown');
const { ReviewView } = await import('./ReviewView');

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
    expect(html).toContain('<h1>数据库每日备份方案</h1>');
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
    expect(html).toMatch(/必答 <b>0<\/b>\/<b>2<\/b> · 批注 <b>0<\/b>/);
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
    expect(html).toContain('<span class="img-link plain" data-nq="">图片：嵌套（evil.example.net）</span>');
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

  it('新版本按上一版答案预填并标「沿用上一版」，提示上一版批注', () => {
    const html = renderView(
      detail({
        previousReview: { version: 1, answers: { storage: { selected: ['nas'], other: null, text: null, note: null }, gone: { selected: ['x'], other: null, text: null, note: null } } },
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
          },
        ],
      }),
    );
    expect(html).toContain('沿用上一版');
    expect(html).toContain('答案沿用第 1 版');
    expect(html).toContain('你选：家里的 NAS');
    expect(html).toContain('上一版的批注');
    expect(html).toContain('Agent 回复');
    expect(html).toContain('标为已解决');
    expect(html).toContain('<b>1 条批注</b>');
  });
});
