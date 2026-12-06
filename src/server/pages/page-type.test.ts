import { describe, expect, it } from 'vitest';
import { EXAMPLE_MD, REPORT_MD, publish, setup } from './test-fixtures';
import { PAGE_TYPE_CACHE_MAX, PAGE_TYPE_HEAD_CHARS, pageTypeCacheForTest, rememberPageType, versionType } from './page-type';

describe('页面类型缓存', () => {
  it('按 (page_id, version) 缓存：没命中时读原文算，命中后不再读原文；版本不存在按 plan、不缓存', async () => {
    const { t, alice } = await setup();
    const db = t.deps.db;
    const report = await publish(t, alice.key.secret, REPORT_MD);
    const plan = await publish(t, alice.key.secret, EXAMPLE_MD);
    pageTypeCacheForTest.clear(db);

    expect(versionType(db, report.page.id, 1)).toBe('report');
    expect(versionType(db, plan.page.id, 1)).toBe('plan');
    expect(pageTypeCacheForTest.size(db)).toBe(2);
    // 命中后不再读原文：原文被改掉（实际不会发生，page_versions 只插入）也还是缓存里的类型
    db.run('UPDATE page_versions SET source_md = ? WHERE page_id = ?', EXAMPLE_MD, report.page.id);
    expect(versionType(db, report.page.id, 1)).toBe('report');
    expect(versionType(db, report.page.id, 9)).toBe('plan');
    expect(pageTypeCacheForTest.has(db, report.page.id, 9)).toBe(false);
  });

  it(`front matter 超过开头 ${PAGE_TYPE_HEAD_CHARS} 个字符时读整份原文再算`, async () => {
    const { t, alice } = await setup();
    const db = t.deps.db;
    // type 写在很长的 replies 后面：开头一段里读不全 front matter
    const longReplies = Array.from({ length: 80 }, (_, i) => `  - { annotation: an_${i}, reply: "这一条回复写得长一些，用来把 front matter 撑到四千字以上" }`).join('\n');
    const md = REPORT_MD.replace(/^type: report\n/m, '').replace(/^---\n/, `---\nreplies:\n${longReplies}\n`).replace(/\n---\n/, '\ntype: report\n---\n');
    expect(md.indexOf('type: report')).toBeGreaterThan(PAGE_TYPE_HEAD_CHARS);
    const r = await publish(t, alice.key.secret, md);
    pageTypeCacheForTest.clear(db);
    expect(versionType(db, r.page.id, 1)).toBe('report');
  });

  it(`最多 ${PAGE_TYPE_CACHE_MAX} 条，满了丢掉最早放进去的`, async () => {
    const { t } = await setup();
    const db = t.deps.db;
    for (let i = 0; i < PAGE_TYPE_CACHE_MAX; i++) rememberPageType(db, `pg_${i}`, 1, 'plan');
    expect(pageTypeCacheForTest.size(db)).toBe(PAGE_TYPE_CACHE_MAX);
    rememberPageType(db, 'pg_newest', 1, 'report');
    expect(pageTypeCacheForTest.size(db)).toBe(PAGE_TYPE_CACHE_MAX);
    expect(pageTypeCacheForTest.has(db, 'pg_0', 1)).toBe(false);
    expect(pageTypeCacheForTest.has(db, 'pg_1', 1)).toBe(true);
    expect(pageTypeCacheForTest.has(db, 'pg_newest', 1)).toBe(true);
  });
});

describe('上线前旧程序存下的「type: report + 选择题」', () => {
  it('带选择题的版本一律按方案：结论和答案照旧', async () => {
    const { t, alice } = await setup();
    const db = t.deps.db;
    const plan = await publish(t, alice.key.secret, EXAMPLE_MD);
    // 旧程序把 type 当成不认识的字段，允许带选择题：模拟库里已有这样一版
    db.run("UPDATE page_versions SET source_md = replace(source_md, 'title:', 'type: report\ntitle:') WHERE page_id = ?", plan.page.id);
    pageTypeCacheForTest.clear(db);
    expect(db.get<{ source_md: string }>('SELECT source_md FROM page_versions WHERE page_id = ?', plan.page.id)!.source_md).toContain('type: report');
    expect(versionType(db, plan.page.id, 1)).toBe('plan');
  });
});
