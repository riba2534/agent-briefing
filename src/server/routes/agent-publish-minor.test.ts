/**
 * 建页面响应里的 decisions 摘要：细项（minor: true）多一个 minor: true，普通题的摘要和以前逐字相同。
 * dry_run、slug 重放同样。
 */
import { describe, expect, it } from 'vitest';
import { agentRequest, call, publish, setup } from '../pages/test-fixtures';

const MD = [
  '---',
  'title: 发布窗口',
  'summary: 定发布窗口和通知方式',
  'slug: release-window',
  '---',
  '',
  '## 需要你决定',
  '',
  '```decision',
  'id: window',
  'question: 周几发布？',
  'type: single',
  'options: [周二, 周四]',
  'recommended: 周四',
  'reason: 周四留出周五观察。',
  '```',
  '',
  '```decision',
  'id: notify',
  'question: 发布通知发到哪个群？',
  'type: single',
  'options: [发布协调群, 全员群]',
  'recommended: 发布协调群',
  'minor: true',
  '```',
].join('\n');

describe('POST /api/v1/pages 的 decisions 摘要', () => {
  it('细项带 minor: true，普通题和以前一样只有 id、type、options、recommended；dry_run 和 slug 重放同样', async () => {
    const { t, alice } = await setup();
    const dry = await call(agentRequest(t, alice.key.secret, 'POST', '/api/v1/pages?dry_run=true', MD));
    const created = await publish(t, alice.key.secret, MD);
    const replayed = await call(agentRequest(t, alice.key.secret, 'POST', '/api/v1/pages', MD));
    expect(replayed.body.replayed).toBe(true);
    for (const decisions of [dry.body.decisions, created.decisions, replayed.body.decisions]) {
      expect(decisions).toEqual([
        { id: 'window', type: 'single', options: ['o1', 'o2'], recommended: ['o2'] },
        { id: 'notify', type: 'single', options: ['o1', 'o2'], recommended: ['o1'], minor: true },
      ]);
      expect(Object.keys(decisions[0])).toEqual(['id', 'type', 'options', 'recommended']);
    }
  });

  it('说明文档 #publish 和 /openapi.json 的 DecisionSummary 写了 minor', async () => {
    const { t } = await setup();
    const guide = await (await t.app.request('/agent-guide.md')).text();
    const publishSection = guide.slice(guide.indexOf('{#publish}'), guide.indexOf('{#update}'));
    expect(publishSection).toContain('`"minor":true`');
    const doc = JSON.parse(await (await t.app.request('/openapi.json')).text()) as { components: { schemas: Record<string, { properties: Record<string, unknown> }> } };
    expect(doc.components.schemas.DecisionSummary!.properties.minor).toMatchObject({ type: 'boolean', enum: [true] });
  });
});
