/**
 * 说明文档里的四种图块（#svg、#chart、#flow、#timeline）：小节都在，内容块表、/llms.txt、OpenAPI 同步；
 * 每个示例都能直接抄：解析后零警告、真的画成了图（设了 block.svg / chart / flow / timeline）。
 */
import { describe, expect, it } from 'vitest';
import { parseBriefing } from '../../shared/briefing';
import { isVisualBlock } from '../../shared/briefing/visual';
import { agentGuide } from './agent-guide';
import { llmsTxt } from './llms';
import { openApiDocument } from './openapi';

const BASE = 'https://briefing.example.com';
const guide = agentGuide(BASE);
const ANCHORS = ['svg', 'chart', 'flow', 'timeline'] as const;
/** 整页的章节、篇幅提醒：示例片段补的最小 front matter 没有章节，这类提醒不算示例的问题。 */
const PAGE_LEVEL = ['missing_section', 'empty_body', 'long_page', 'long_lead', 'many_decisions', 'no_visual'];

/** {#anchor} 小节的正文：从这个标题到下一个带锚点的标题。 */
function sectionOf(anchor: string): string {
  const start = guide.search(new RegExp(`^#{2,3} .*\\{#${anchor}\\}$`, 'm'));
  expect(start, `#${anchor}`).toBeGreaterThanOrEqual(0);
  const bodyStart = guide.indexOf('\n', start) + 1;
  const end = guide.slice(bodyStart).search(/^#{2,3} .*\{#[a-z-]+\}$/m);
  return guide.slice(start, end < 0 ? undefined : bodyStart + end);
}

const examples = (section: string) => [...section.matchAll(/````markdown\n([\s\S]*?)\n````/g)].map((m) => m[1]!);

describe('说明文档：四种图块', () => {
  it('每节至少一个示例；示例零警告，并且真的画成了图', () => {
    for (const anchor of ANCHORS) {
      const list = examples(sectionOf(anchor));
      expect(list.length, `#${anchor}`).toBeGreaterThan(0);
      for (const body of list) {
        const r = parseBriefing(`---\ntitle: t\nsummary: s\n---\n\n${body}\n`, { docsUrl: `${BASE}/agent-guide.md` });
        expect(r.errors, `#${anchor}`).toEqual([]);
        expect(r.warnings.filter((w) => !PAGE_LEVEL.includes(w.code)), `#${anchor}\n${body}`).toEqual([]);
        const block = r.blocks.find((b) => b.node.type === 'code')!;
        expect(block[anchor], `#${anchor} 的示例没有画成图`).toBeDefined();
        expect(isVisualBlock(block)).toBe(true);
      }
    }
  });

  it('写清了什么时候用、警告码；SVG 一节写了要点（viewBox、浅色背景、字号、动画）', () => {
    for (const anchor of ANCHORS) expect(sectionOf(anchor), `#${anchor}`).toContain(`invalid_${anchor}`);
    const svg = sectionOf('svg');
    for (const s of ['viewBox', '浅色', '字号不小于 12', '<animate>', '256 KB', '&amp;', '`<script>`', '`javascript:`', '`@import`', '`<foreignObject>`', 'Safari', '`--`', '`&#0;`']) expect(svg, s).toContain(s);
    const chart = sectionOf('chart');
    for (const t of ['怎么选', '`1e15`', '`1e-9`', '64 KB', '另有 N 处']) expect(chart, t).toContain(t);
    // 内容块表和「什么时候用哪种图」
    const blocks = sectionOf('blocks');
    for (const anchor of ANCHORS) expect(blocks).toContain(`#${anchor}`);
    expect(blocks).toContain('数据用图表（#chart），系统之间怎么流用链路图（#flow），先后发生了什么用时间线（#timeline），别的示意图用 SVG（#svg）');
    // 不再说不支持 SVG、Mermaid；正文里直接写的原始 HTML 仍不支持（盒子见 box-docs.test.ts）
    expect(guide).not.toMatch(/不支持[^。\n]*(SVG|Mermaid)/);
    expect(blocks).toMatch(/不支持：正文里直接写的原始 HTML/);
    // 错误一节说明了四个警告不拒收
    expect(sectionOf('errors')).toContain('`invalid_svg`、`invalid_chart`、`invalid_flow`、`invalid_timeline`：页面照常发布');
  });

  it('/llms.txt 和 OpenAPI 同步', () => {
    const llms = llmsTxt(BASE);
    for (const anchor of ANCHORS) expect(llms).toContain(`${BASE}/agent-guide.md#${anchor}`);
    expect(llms).toContain('17 种内容块');
    const spec = JSON.stringify(openApiDocument(BASE));
    for (const code of ['invalid_svg', 'invalid_chart', 'invalid_flow', 'invalid_timeline']) expect(spec).toContain(code);
  });
});
