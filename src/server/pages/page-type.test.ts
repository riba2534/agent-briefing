import { beforeEach, describe, expect, it } from 'vitest';
import { sha256Hex } from '../lib/ids';
import { EXAMPLE_MD, REPORT_MD, publish, setup } from './test-fixtures';
import { PAGE_TYPE_CACHE_MAX, pageTypeByHash, pageTypeCacheForTest, rememberPageType, versionType } from './page-type';

describe('页面类型缓存', () => {
  beforeEach(() => pageTypeCacheForTest.clear());

  it('没命中时按 (page_id, version) 取原文算，之后只看哈希', async () => {
    const { t, alice } = await setup();
    const report = await publish(t, alice.key.secret, REPORT_MD);
    const plan = await publish(t, alice.key.secret, EXAMPLE_MD);
    pageTypeCacheForTest.clear();

    expect(versionType(t.deps.db, report.page.id, 1)).toBe('report');
    expect(versionType(t.deps.db, plan.page.id, 1)).toBe('plan');
    expect(pageTypeCacheForTest.size()).toBe(2);
    // 命中后不再读原文：原文被改掉（实际不会发生）也还是缓存里的类型
    t.deps.db.run('UPDATE page_versions SET source_md = ? WHERE page_id = ?', EXAMPLE_MD, report.page.id);
    expect(pageTypeByHash(t.deps.db, sha256Hex(REPORT_MD), report.page.id, 1)).toBe('report');
    // 版本不存在按 plan，不进缓存
    expect(versionType(t.deps.db, report.page.id, 9)).toBe('plan');
    expect(pageTypeByHash(t.deps.db, 'missing', report.page.id, 9)).toBe('plan');
    expect(pageTypeCacheForTest.has('missing')).toBe(false);
  });

  it(`最多 ${PAGE_TYPE_CACHE_MAX} 条，满了丢掉最早放进去的`, () => {
    for (let i = 0; i < PAGE_TYPE_CACHE_MAX; i++) rememberPageType(`h${i}`, 'plan');
    expect(pageTypeCacheForTest.size()).toBe(PAGE_TYPE_CACHE_MAX);
    rememberPageType('newest', 'report');
    expect(pageTypeCacheForTest.size()).toBe(PAGE_TYPE_CACHE_MAX);
    expect(pageTypeCacheForTest.has('h0')).toBe(false);
    expect(pageTypeCacheForTest.has('h1')).toBe(true);
    expect(pageTypeCacheForTest.has('newest')).toBe(true);
  });
});
