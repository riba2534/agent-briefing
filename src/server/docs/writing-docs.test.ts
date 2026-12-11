/**
 * 说明文档 #writing：篇幅提醒的五种警告都写了，阈值和校验器用的是同一组常量；错误一节的警告表、/llms.txt、/openapi.json 同步。
 */
import { describe, expect, it } from 'vitest';
import { DECISION_MAX, LEAD_MAX, MAIN_DECISIONS_MAX, NO_VISUAL_AFTER, PLAN_BODY_MAX, REPORT_BODY_MAX } from '../../shared/briefing/writing';
import { agentGuide } from './agent-guide';
import { llmsTxt } from './llms';
import { openApiDocument } from './openapi';

const BASE = 'https://briefing.example.com';
const guide = agentGuide(BASE);

/** {#anchor} 小节：从这个标题到下一个同级或更高级的带锚点标题。 */
function section(anchor: string): string {
  const start = guide.search(new RegExp(`^## .*\\{#${anchor}\\}$`, 'm'));
  expect(start, `#${anchor}`).toBeGreaterThanOrEqual(0);
  const rest = guide.slice(start + 1);
  const end = rest.search(/^## /m);
  return end < 0 ? rest : rest.slice(0, end);
}

const CODES = ['long_page', 'long_lead', 'many_decisions', 'long_decision', 'no_visual'];

describe('说明文档 #writing', () => {
  it('五种警告各占表里一行，阈值来自 writing.ts', () => {
    const w = section('writing');
    for (const code of CODES) expect(w, code).toMatch(new RegExp(`^\\| \`${code}\` \\|`, 'm'));
    for (const n of [PLAN_BODY_MAX, REPORT_BODY_MAX, LEAD_MAX, MAIN_DECISIONS_MAX, DECISION_MAX, NO_VISUAL_AFTER]) expect(w).toContain(`${n}`);
    expect(w).toMatch(new RegExp(`\\| \`long_decision\` \\| 方案里一道主要的题超过 ${DECISION_MAX} 字`));
    expect(w).toContain('保持现状的那一项写不处理的后果');
  });

  it('错误一节的警告表、/llms.txt、/openapi.json 都列了五种', () => {
    const errors = section('errors');
    const llms = llmsTxt(BASE);
    const api = JSON.stringify(openApiDocument(BASE));
    for (const code of CODES) {
      expect(errors, code).toContain(`\`${code}\``);
      expect(llms, code).toContain(code);
      expect(api, code).toContain(code);
    }
  });
});
