/**
 * 页面详情的 versionDiff：正在看的版本和上一版比改了什么（比较规则的细节见 src/shared/briefing/version-diff.test.ts）。
 */
import { describe, expect, it } from 'vitest';
import { MAX_SOURCE_BYTES } from '../../shared/briefing/types';
import { utf8ByteLength } from '../../shared/briefing/parse';
import type { PageDetailResponse } from '../../shared/web-api';
import { versionDiffCacheForTest } from '../pages/version-diff';
import { EXAMPLE_MD, REPORT_MD, agentRequest, call, publish, setup, webRequest, type Actor } from '../pages/test-fixtures';
import type { TestContext } from '../test/helpers';

async function detail(t: TestContext, alice: Actor, pageId: string, version?: number): Promise<PageDetailResponse> {
  const r = await call(webRequest(t, alice.auth, 'GET', `/api/web/pages/${pageId}${version ? `?version=${version}` : ''}`));
  expect(r.status).toBe(200);
  return r.body as PageDetailResponse;
}

async function update(t: TestContext, alice: Actor, pageId: string, md: string): Promise<void> {
  const r = await call(agentRequest(t, alice.key.secret, 'PUT', `/api/v1/pages/${pageId}`, md));
  expect(r.status).toBe(200);
  expect(r.body.changed).toBe(true);
}

describe('GET /api/web/pages/:pageId 的 versionDiff', () => {
  it('第 1 版为 null；之后每一版都和它的上一版比，查看旧版本也一样；结果按版本缓存', async () => {
    const { t, alice } = await setup();
    const pageId = (await publish(t, alice.key.secret)).page.id as string;
    expect((await detail(t, alice, pageId)).versionDiff).toBeNull();

    // 第 2 版：改了推荐、「方案」一节，写了 changes
    const v2 = EXAMPLE_MD.replace('recommended: s3', 'recommended: nas')
      .replace('| 每天 03:00 |', '| 每天 04:00 |')
      .replace('slug: db-daily-backup', 'slug: db-daily-backup\nchanges: 改到凌晨 4 点，推荐换成 NAS');
    await update(t, alice, pageId, v2);
    const d2 = await detail(t, alice, pageId);
    expect(d2.versionDiff).toEqual({
      base: 1,
      sections: [{ title: '方案', occurrence: 0, change: 'changed' }],
      decisions: [{ id: 'storage', changes: ['recommended'] }],
      removedDecisions: [],
      header: [],
    });
    expect(versionDiffCacheForTest.has(t.deps.db, pageId, 2)).toBe(true);

    // 第 3 版：删了一道题、只改了摘要
    const v3 = v2.replace(/```decision\nid: notify[\s\S]*?```\n\n/, '').replace('summary: 给博客', 'summary: 给博客和');
    await update(t, alice, pageId, v3);
    const d3 = await detail(t, alice, pageId);
    expect(d3.versionDiff).toEqual({
      base: 2,
      sections: [],
      decisions: [],
      removedDecisions: [{ id: 'notify', question: '备份失败时怎么通知你？' }],
      header: ['summary'],
    });

    // 查看旧版本：第 2 版和第 1 版比，第 1 版没有上一版
    expect((await detail(t, alice, pageId, 2)).versionDiff).toEqual(d2.versionDiff);
    expect((await detail(t, alice, pageId, 1)).versionDiff).toBeNull();

    // 命中缓存时结果一样
    expect(await detail(t, alice, pageId)).toEqual(d3);
  });

  it('汇报的新版本同样返回', async () => {
    const { t, alice } = await setup();
    const pageId = (await publish(t, alice.key.secret, REPORT_MD)).page.id as string;
    await update(t, alice, pageId, REPORT_MD.replace('outcome: done', 'outcome: partial').replace('首屏只增长了 3 KB', '首屏增长了 4 KB'));
    expect((await detail(t, alice, pageId)).versionDiff).toEqual({
      base: 1,
      sections: [{ title: '结果', occurrence: 0, change: 'changed' }],
      decisions: [],
      removedDecisions: [],
      header: ['outcome'],
    });
  });

  it('上一版读不出来（front matter 坏了）时为 null，详情照常返回', async () => {
    const { t, alice } = await setup();
    const pageId = (await publish(t, alice.key.secret)).page.id as string;
    await update(t, alice, pageId, EXAMPLE_MD.replace('summary: 给博客', 'summary: 给博客和'));
    t.deps.db.run('UPDATE page_versions SET source_md = ? WHERE page_id = ? AND version = 1', '没有 front matter 的旧数据\n\n## 背景\n', pageId);
    versionDiffCacheForTest.clear(t.deps.db);
    const d = await detail(t, alice, pageId);
    expect(d.versionDiff).toBeNull();
    expect(d.version.version).toBe(2);
  });

  it('两版都接近 1 MiB（大段 base64 图片）：照常比出来', async () => {
    const { t, alice } = await setup();
    const head = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 4, 0, 0, 0, 3, 0, 8, 6, 0, 0, 0];
    const b64 = Buffer.concat([Buffer.from(head), Buffer.alloc(730 * 1024, 7)]).toString('base64');
    const build = (img: string, tail: string) => `${EXAMPLE_MD}\n## 附录\n![架构图](data:image/png;base64,${img})\n\n${tail}\n`;
    const v1 = build(b64, '结束。');
    const v2 = build(`${b64.slice(0, 1000)}B${b64.slice(1001)}`, '结束了。');
    expect(utf8ByteLength(v2)).toBeGreaterThan(0.95 * MAX_SOURCE_BYTES);
    expect(utf8ByteLength(v2)).toBeLessThanOrEqual(MAX_SOURCE_BYTES);
    const pageId = (await publish(t, alice.key.secret, v1)).page.id as string;
    await update(t, alice, pageId, v2);
    const d = await detail(t, alice, pageId);
    expect(d.versionDiff?.sections).toEqual([{ title: '附录', occurrence: 0, change: 'changed' }]);
    expect(versionDiffCacheForTest.has(t.deps.db, pageId, 2)).toBe(true);
  });
});
