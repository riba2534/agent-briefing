/**
 * 四种图块在正文里的渲染：SVG 按图片显示（<img> + data 地址，不把 SVG 标记插进页面），图表、链路图、时间线由 React 画；
 * 写错的按普通代码块显示；整段批注、选字批注的文字、侧栏引文。
 */
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { parseBriefing } from '../../shared/briefing';
import { isAnnotatableBlock } from '../../shared/briefing/markdown';
import type { BriefingBlock } from '../../shared/briefing/types';
import { blockSnippet, BriefingDocument } from './markdown';

const FRONT = '---\ntitle: 测试页\nsummary: 测试\n---\n\n';

function blocksOf(markdown: string): BriefingBlock[] {
  return parseBriefing(FRONT + markdown).blocks;
}

const render = (blocks: BriefingBlock[]) =>
  renderToStaticMarkup(<BriefingDocument blocks={blocks} renderDecision={() => null} onBlockAnnotate={() => {}} />);

const fence = (lang: string, body: string, meta = '') => `\`\`\`${lang}${meta ? ` ${meta}` : ''}\n${body}\n\`\`\`\n`;

/** 去掉带 data-nq 的整棵子树后剩下的文字（选字批注用的块文字，规则同 dom-text.ts 的 blockText）。 */
function quoteText(html: string): string {
  const doc = html.replace(/<(\w+)\b[^>]*\sdata-nq=""[^>]*>/g, (m) => `${m}\u0001`);
  let out = '';
  let depth = 0;
  const stack: { tag: string; nq: boolean }[] = [];
  for (const t of doc.matchAll(/<(\/?)(\w+)\b[^>]*?(\/?)>|([^<]+)/g)) {
    if (t[4] !== undefined) {
      if (depth === 0) out += t[4].replace(/\u0001/g, '');
      continue;
    }
    const [, close, tag, self] = t;
    if (self || /^(img|br|hr|path|circle|rect|line)$/.test(tag!)) continue;
    if (close) {
      const top = stack.pop();
      if (top?.nq) depth--;
    } else {
      const nq = /\sdata-nq=""/.test(t[0]);
      stack.push({ tag: tag!, nq });
      if (nq) depth++;
    }
  }
  return out.replace(/\u0001/g, '');
}

const SVG = '<svg viewBox="0 0 640 240"><rect width="640" height="240" fill="#eef"/><text x="20" y="40" font-size="16">图里的字</text></svg>';

describe('```svg', () => {
  it('按图片显示：<img> 的 src 是解析器拼的 data 地址，宽高是声明的尺寸；图注在下面、不进选字批注；页面里没有 SVG 标记', () => {
    const blocks = blocksOf(fence('svg', SVG, '数据流向'));
    const html = render(blocks);
    expect(html).toContain('<figure class="fig svg-fig">');
    expect(html).toMatch(/<img src="data:image\/svg\+xml;base64,[A-Za-z0-9+/=]+" alt="数据流向" width="640" height="240"/);
    expect(html).toContain('<figcaption aria-hidden="true" data-nq="">数据流向</figcaption>');
    expect(html).not.toContain('<rect width="640"');
    expect(html).not.toContain('图里的字');
    expect(quoteText(html)).toBe('');
    // 可以写整段批注
    expect(isAnnotatableBlock(blocks[0]!)).toBe(true);
    expect(html).toContain('class="blk-add"');
  });

  it('没写图注：alt 用「SVG 图」，不显示说明文字', () => {
    const html = render(blocksOf(fence('svg', SVG)));
    expect(html).toContain('alt="SVG 图"');
    expect(html).not.toContain('<figcaption');
  });

  it('单独成段的内联 SVG 图片显示成同样的 figure', () => {
    const b64 = btoa(String.fromCharCode(...new TextEncoder().encode(SVG)));
    const html = render(blocksOf(`![流向](data:image/svg+xml;base64,${b64})\n`));
    expect(html).toContain('<figure class="fig svg-fig">');
    expect(html).toContain('width="640" height="240"');
  });

  it('写错的按普通代码块显示，原文都在', () => {
    const html = render(blocksOf(fence('svg', '<svg><g></svg>')));
    expect(html).toContain('class="code"');
    expect(html).toContain('&lt;svg&gt;&lt;g&gt;&lt;/svg&gt;');
    expect(html).not.toContain('<img');
  });
});

describe('```chart', () => {
  const BAR = fence('chart', ['title: 每周发布次数', 'unit: 次', 'note: 来自发布记录', 'x: [W1, W2, W3]', 'series:', '  - { name: 前端, data: [3, 4, 6] }', '  - { name: 后端, data: [2, 5, 1] }'].join('\n'));

  it('柱状图：标题、图例、每根柱子、坐标轴刻度、注释；给读屏软件的文字说明；整块不参与选字批注', () => {
    const html = render(blocksOf(BAR));
    expect(html).toContain('<figure class="viz chart chart-bar" data-nq="">');
    expect(html).toContain('<figcaption class="viz-title">每周发布次数</figcaption>');
    expect(html.match(/class="viz-key s\d"/g)).toHaveLength(2);
    expect(html.match(/class="viz-bar"/g)).toHaveLength(6);
    expect(html).toContain('单位：次');
    expect(html).toContain('<div class="viz-note">来自发布记录</div>');
    expect(html).toContain('<div>W2：前端 4次，后端 5次</div>');
    // 刻度：0、2、4、6
    for (const t of ['>0<', '>2<', '>4<', '>6<']) expect(html).toContain(t);
    expect(quoteText(html)).toBe('');
  });

  it('单系列不显示图例；数值放得下时标在柱子上', () => {
    const html = render(blocksOf(fence('chart', 'data: { 周一: 12, 周二: 18 }')));
    expect(html).not.toContain('viz-legend');
    expect(html).toContain('class="viz-value"');
    expect(html).toContain('>18<');
  });

  it('堆叠、横向、折线、面积、饼图、环形图都能画', () => {
    const two = 'x: [a, b]\nseries:\n  - { name: s, data: [1, 2] }\n  - { name: t, data: [3, 4] }';
    expect(render(blocksOf(fence('chart', `stacked: true\n${two}`))).match(/viz-bar stacked/g)).toHaveLength(4);
    expect(render(blocksOf(fence('chart', `horizontal: true\n${two}`))).match(/class="viz-bar"/g)).toHaveLength(4);
    const line = render(blocksOf(fence('chart', `type: line\n${two}`)));
    expect(line.match(/class="viz-line"/g)).toHaveLength(2);
    expect(render(blocksOf(fence('chart', `type: area\n${two}`))).match(/class="viz-area s\d"/g)).toHaveLength(2);
    const pie = render(blocksOf(fence('chart', 'type: pie\ndata: { 甲: 1, 乙: 3 }')));
    expect(pie.match(/class="viz-slice s\d"/g)).toHaveLength(2);
    expect(pie).toContain('<span class="viz-pie-pct">75%</span>');
    const donut = render(blocksOf(fence('chart', 'type: donut\nunit: 个\ndata: { 甲: 1, 乙: 3 }')));
    expect(donut).toContain('合计');
    expect(donut).toContain('4个');
  });

  it('写错的按普通代码块显示', () => {
    const html = render(blocksOf(fence('chart', 'type: radar\ndata: { a: 1 }')));
    expect(html).toContain('class="code"');
    expect(html).not.toContain('viz');
  });
});

describe('```flow', () => {
  const FLOW = fence(
    'flow',
    [
      'title: 摘要链路',
      'nodes:',
      '  - { id: src, label: 飞书消息, state: done }',
      '  - { id: job, label: 摘要任务, note: 每 4 小时, state: current }',
      '  - { id: board, label: 看板, state: problem }',
      'edges:',
      '  - { from: src, to: job, state: active }',
      '  - { from: job, to: board, label: 发布, state: broken }',
    ].join('\n'),
  );

  it('节点、连线、箭头、标注、状态记号和图例；active 的连线有流动的点；读屏文字', () => {
    const html = render(blocksOf(FLOW));
    expect(html).toMatch(/<figure class="viz flow is-right is-animated" data-dir="right" data-nq="">/);
    expect(html.match(/class="flow-box"/g)).toHaveLength(3);
    expect(html.match(/class="flow-arrow"/g)).toHaveLength(2);
    expect(html.match(/class="flow-dots"/g)).toHaveLength(1);
    expect(html).toContain('class="flow-cut"');
    expect(html).toContain('>发布<');
    for (const s of ['m-done', 'm-current', 'm-problem']) expect(html).toContain(s);
    expect(html).toMatch(/class="viz-legend flow-legend"[^>]*>.*完成.*进行中.*有问题.*流动中.*中断/);
    expect(html).toContain('<div>节点 摘要任务（进行中）：每 4 小时</div>');
    expect(html).toContain('<div>摘要任务 到 看板（发布，中断）</div>');
    expect(quoteText(html)).toBe('');
  });

  it('animate: false 时没有流动的点；direction: down 时竖排', () => {
    const html = render(blocksOf(fence('flow', 'animate: false\ndirection: down\nnodes: [a, b]\nedges:\n  - { from: a, to: b, state: active }')));
    expect(html).not.toContain('flow-dots');
    expect(html).toContain('data-dir="down"');
  });
});

describe('```timeline', () => {
  it('每项：时间、记号、标题、说明；文字可以选字批注，记号和状态文字不算', () => {
    const blocks = blocksOf(fence('timeline', '- { time: 12-05, title: 发现告警, state: done }\n- { time: 现在, title: 排查根因, detail: 看日志, state: current }'));
    const html = render(blocks);
    expect(html).toContain('<div class="viz tl" role="list">');
    expect(html.match(/role="listitem"/g)).toHaveLength(2);
    expect(html).toContain('class="tl-item st-current"');
    expect(html).toContain('<div class="tl-detail">看日志</div>');
    expect(html).toContain('（进行中）');
    expect(quoteText(html)).toBe('12-05发现告警现在排查根因看日志');
  });
});

describe('侧栏引文', () => {
  it('图块的摘要是「图表：标题」这样的一句', () => {
    const [svg, chart, flow, tl] = blocksOf(
      [fence('svg', SVG, '流向'), fence('chart', 'data: { 甲: 1, 乙: 2 }'), fence('flow', 'nodes: [采集, 入库]'), fence('timeline', '- { time: 1, title: 开始 }')].join('\n'),
    );
    expect(blockSnippet(svg)).toBe('图：流向');
    expect(blockSnippet(chart)).toBe('图表：甲、乙');
    expect(blockSnippet(flow)).toBe('链路图：采集 → 入库');
    expect(blockSnippet(tl)).toBe('时间线：开始');
  });
});
