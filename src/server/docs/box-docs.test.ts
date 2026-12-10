/**
 * 说明文档里的三种盒子（#html-box、#mermaid、#echarts）：小节都在，每个示例都能直接抄（零警告、真的成了盒子）；
 * 写清了盒子里能做什么、不能做什么、什么时候用哪种图；内容块表、/llms.txt、OpenAPI 同步；旧的「不支持 Mermaid」改掉了。
 */
import { describe, expect, it } from 'vitest';
import { parseBriefing } from '../../shared/briefing';
import { BOX_LANG } from '../../shared/briefing/box';
import type { BoxKind } from '../../shared/briefing/types';
import { isVisualBlock } from '../../shared/briefing/visual';
import { agentGuide } from './agent-guide';
import { llmsTxt } from './llms';
import { openApiDocument } from './openapi';

const BASE = 'https://briefing.example.com';
const guide = agentGuide(BASE);
const KINDS: BoxKind[] = ['html', 'mermaid', 'echarts'];
const PAGE_LEVEL = ['missing_section', 'empty_body', 'long_page', 'long_lead', 'many_decisions', 'no_visual'];

function sectionOf(anchor: string): string {
  const start = guide.search(new RegExp(`^#{2,3} .*\\{#${anchor}\\}$`, 'm'));
  expect(start, `#${anchor}`).toBeGreaterThanOrEqual(0);
  const bodyStart = guide.indexOf('\n', start) + 1;
  const end = guide.slice(bodyStart).search(/^#{2,3} .*\{#[a-z-]+\}$/m);
  return guide.slice(start, end < 0 ? undefined : bodyStart + end);
}

const examples = (section: string) => [...section.matchAll(/````markdown\n([\s\S]*?)\n````/g)].map((m) => m[1]!);

describe('说明文档：三种盒子', () => {
  it('每节至少一个示例；示例零警告，并且真的成了那种盒子', () => {
    for (const kind of KINDS) {
      const anchor = BOX_LANG[kind];
      const list = examples(sectionOf(anchor));
      expect(list.length, `#${anchor}`).toBeGreaterThan(0);
      for (const body of list) {
        const r = parseBriefing(`---\ntitle: t\nsummary: s\n---\n\n${body}\n`, { docsUrl: `${BASE}/agent-guide.md` });
        expect(r.errors, `#${anchor}`).toEqual([]);
        expect(r.warnings.filter((w) => !PAGE_LEVEL.includes(w.code)), `#${anchor}\n${body}`).toEqual([]);
        const block = r.blocks.find((b) => b.node.type === 'code')!;
        expect(block.box?.kind, `#${anchor} 的示例没有成为盒子`).toBe(kind);
        expect(isVisualBlock(block)).toBe(true);
      }
    }
  });

  it('#html-box 写清了能做什么、不能做什么、高度、上限和什么时候用', () => {
    const box = sectionOf('html-box');
    for (const s of [
      '/box-lib/echarts.min.js',
      '/box-lib/mermaid.min.js',
      '不能联网',
      'document.cookie',
      'parent.document',
      'window.open',
      'top.location',
      'eval',
      'height=数字',
      '1200',
      '一页最多 12 个盒子',
      '1 MiB',
      'invalid_box',
      'raw_html_dropped',
      '由 Agent 生成',
    ]) {
      expect(box, s).toContain(s);
    }
    expect(box).toContain('先用网站自己画的图块（#metrics、#chart、#flow、#timeline、#svg），不够再用 #mermaid、#echarts，再不够才用 html-box');
    expect(sectionOf('echarts')).toContain('invalid_echarts');
    expect(sectionOf('mermaid')).toContain("securityLevel: strict");
  });

  it('内容块表列出三种盒子；不再说不支持 Mermaid；正文里的原始 HTML 仍丢弃；错误一节说明两个警告不拒收', () => {
    const blocks = sectionOf('blocks');
    for (const kind of KINDS) expect(blocks).toContain(`#${BOX_LANG[kind]}`);
    expect(blocks).toContain('正文支持 17 种块');
    expect(guide).not.toMatch(/不支持[^。\n]*Mermaid/);
    expect(blocks).toContain('不支持：正文里直接写的原始 HTML（会被丢弃并给警告');
    expect(sectionOf('errors')).toContain('`invalid_box`、`invalid_echarts`：页面照常发布');
  });

  it('/llms.txt 和 OpenAPI 同步', () => {
    const llms = llmsTxt(BASE);
    for (const kind of KINDS) expect(llms).toContain(`${BASE}/agent-guide.md#${BOX_LANG[kind]}`);
    const spec = JSON.stringify(openApiDocument(BASE));
    for (const code of ['invalid_box', 'invalid_echarts']) expect(spec).toContain(code);
  });
});
