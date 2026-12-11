/**
 * 盒子（```html-box、```mermaid、```echarts）在正文里的渲染：sandbox 只有 allow-scripts 的 iframe、地址用页面详情给的前缀、
 * 懒加载、加载中的占位、图注和「由 Agent 生成」的弱提示；拿不到地址前缀（旧服务端）时按普通代码块显示。
 * 盒子里的隔离在真实浏览器里证明，见 e2e/box.spec.ts。
 */
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { parseBriefing } from '../../shared/briefing';
import { isAnnotatableBlock } from '../../shared/briefing/markdown';
import type { BriefingBlock } from '../../shared/briefing/types';
import { BOX_SANDBOX, BoxScope } from './blocks/Box';
import { blockSnippet, BriefingDocument } from './markdown';

const FRONT = '---\ntitle: 测试页\nsummary: 测试\n---\n\n';
const TOKEN = 'pg_abc.1.1999999999.SIG';
/** 每个盒子一个地址；b9 不在里面（比如旧服务端、或者页面详情里漏了）。 */
const URLS = { b1: `/api/box/${TOKEN}1/b1`, b2: `/api/box/${TOKEN}2/b2` };

function blocksOf(markdown: string): BriefingBlock[] {
  return parseBriefing(FRONT + markdown).blocks;
}

const doc = (blocks: BriefingBlock[]) => <BriefingDocument blocks={blocks} renderDecision={() => null} onBlockAnnotate={() => {}} />;
const render = (blocks: BriefingBlock[], urls: Record<string, string> | null = URLS) =>
  renderToStaticMarkup(
    urls === null ? (
      doc(blocks)
    ) : (
      <BoxScope pageId="pg_abc" version={1} box={{ urls, expiresAt: '2033-05-18T03:33:19.000Z' }}>
        {doc(blocks)}
      </BoxScope>
    ),
  );

const fence = (lang: string, body: string, meta = '') => `\`\`\`${lang}${meta ? ` ${meta}` : ''}\n${body}\n\`\`\`\n`;

describe('盒子', () => {
  it('sandbox 只有 allow-scripts，永远不带 allow-same-origin 等', () => {
    expect(BOX_SANDBOX).toBe('allow-scripts');
  });

  it('iframe：地址是页面详情给这个盒子的那一个、sandbox="allow-scripts"、懒加载、不带 Referer；写了 height 就固定这么高；加载中有占位', () => {
    const blocks = blocksOf(fence('html-box', '<p>你好</p><script>1</script>', 'height=420 每个群的消息量'));
    const html = render(blocks);
    const iframe = /<iframe [^>]*>/.exec(html)![0];
    expect(iframe).toContain(`src="${URLS.b1}"`);
    expect(iframe).toContain('sandbox="allow-scripts"');
    expect(iframe).toContain('loading="lazy"');
    expect(iframe).toContain('referrerPolicy="no-referrer"');
    expect(iframe).toContain('title="每个群的消息量"');
    expect(iframe).toContain('height:420px');
    expect(iframe).not.toMatch(/allow-same-origin|allow-top-navigation|allow-popups|allow-forms|srcdoc/);
    expect(html).toContain('<figure class="box box-html" data-box-state="loading">');
    expect(html).toContain('正在加载…');
    expect(html).toContain('<span class="box-caption">每个群的消息量</span>');
    expect(html).toContain('由 Agent 生成，在隔离的窗口里运行');
    // 盒子的内容不进页面（只在 iframe 里），可以写整段批注
    expect(html).not.toContain('<p>你好</p>');
    expect(html).not.toContain('&lt;p&gt;你好');
    expect(html).toContain('class="blk-add"');
    expect(isAnnotatableBlock(blocks[0]!)).toBe(true);
  });

  it('不写 height：先用占位高度，标题用种类名；三种盒子各自的类名', () => {
    const html = render(blocksOf([fence('mermaid', 'graph LR\nA-->B'), fence('echarts', '{"series": []}')].join('\n')));
    expect(html).toContain('<figure class="box box-mermaid"');
    expect(html).toContain('<figure class="box box-echarts"');
    expect(html).toContain('title="Mermaid 图"');
    expect(html).toContain('title="ECharts 图"');
    expect(html).toContain(`src="${URLS.b2}"`);
    expect(html.match(/height:160px/g)).toHaveLength(2);
  });

  it('拿不到这个盒子的地址（旧服务端、不在 BoxScope 里、详情里没有它）：按普通代码块显示源码', () => {
    const blocks = blocksOf(fence('html-box', '<p>你好</p>'));
    for (const html of [render(blocks, null), render(blocks, {}), render(blocks, { b2: URLS.b2 })]) {
      expect(html).not.toContain('<iframe');
      expect(html).toContain('<span class="code-lang" data-nq="">html-box</span>');
      expect(html).toContain('&lt;p&gt;你好&lt;/p&gt;');
    }
  });

  it('写错的盒子按普通代码块显示，不生成 iframe', () => {
    const html = render(blocksOf(fence('echarts', '{ oops }')));
    expect(html).not.toContain('<iframe');
    expect(html).toContain('{ oops }');
  });

  it('侧栏引文：种类和图注', () => {
    const [a, b] = blocksOf([fence('html-box', '<p>x</p>', '计数器'), fence('mermaid', 'graph LR\nA-->B')].join('\n'));
    expect(blockSnippet(a)).toBe('HTML Box：计数器');
    expect(blockSnippet(b)).toBe('Mermaid 图：没有图注');
  });
});
