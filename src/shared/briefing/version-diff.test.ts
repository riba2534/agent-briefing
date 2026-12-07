import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseBriefing, utf8ByteLength } from './parse';
import { MAX_SOURCE_BYTES } from './types';
import { diffVersions, type VersionDiff } from './version-diff';

/** 有没有任何变化（章节、选择题、页头）。 */
const hasVersionChanges = (d: VersionDiff) => d.sections.length > 0 || d.decisions.length > 0 || d.removedDecisions.length > 0 || d.header.length > 0;

const example = readFileSync(new URL('./fixtures/example.md', import.meta.url), 'utf8');

function diff(prev: string, cur: string, base = 1): VersionDiff {
  return diffVersions({ parsed: parseBriefing(prev), source: prev }, { parsed: parseBriefing(cur), source: cur }, base);
}

/** 把 example.md 里的 from 换成 to（必须找得到）。 */
function edit(from: string, to: string, md = example): string {
  if (!md.includes(from)) throw new Error(`找不到：${from}`);
  return md.replace(from, to);
}

const NONE = { sections: [], decisions: [], removedDecisions: [], header: [] };

describe('diffVersions', () => {
  it('完全相同：什么都不列', () => {
    const d = diff(example, example, 2);
    expect(d).toEqual({ base: 2, ...NONE });
    expect(hasVersionChanges(d)).toBe(false);
  });

  it('只差空白（换行、缩进、行尾空格、CRLF）：不算改过', () => {
    const reflowed = edit('两个服务的数据都在服务器本地的 SQLite 文件里，目前没有任何备份。', '两个服务的数据都在服务器本地的 SQLite\n  文件里，目前没有任何备份。');
    expect(diff(example, reflowed)).toEqual({ base: 1, ...NONE });
    expect(diff(example, example.replace(/\n/g, '\r\n'))).toEqual({ base: 1, ...NONE });
  });

  it('改章节：只列改过的那一节', () => {
    const d = diff(example, edit('| 清理 | 删除超出保留期的旧备份（见决策 2） | 每天 |', '| 清理 | 删除超出保留期的旧备份 | 每周 |'));
    expect(d.sections).toEqual([{ title: '方案', occurrence: 0, change: 'changed' }]);
    expect(d.decisions).toEqual([]);
    expect(d.header).toEqual([]);
    expect(hasVersionChanges(d)).toBe(true);
  });

  it('改了二级标题本身：按删掉旧的一节、新加一节算', () => {
    const d = diff(example, edit('## 风险\n', '## 风险与回滚\n'));
    expect(d.sections).toEqual([
      { title: '风险与回滚', occurrence: 0, change: 'added' },
      { title: '风险', occurrence: 0, change: 'removed' },
    ]);
  });

  it('加章节、删章节：新加的按这一版的顺序，删掉的排在最后', () => {
    const added = edit('## 下一步\n', '## 回滚\n出问题时切回旧的定时任务。\n\n## 下一步\n');
    expect(diff(example, added).sections).toEqual([{ title: '回滚', occurrence: 0, change: 'added' }]);
    const removed = edit('## 风险\n- 对象存储的访问凭据要放在服务器上。凭据泄露后，别人能读到加密的备份文件，但没有私钥无法解密。\n\n', '');
    expect(diff(example, removed).sections).toEqual([{ title: '风险', occurrence: 0, change: 'removed' }]);
    const both = edit('## 背景\n', '## 回滚\n切回旧任务。\n\n## 背景\n', removed);
    expect(diff(example, both).sections).toEqual([
      { title: '回滚', occurrence: 0, change: 'added' },
      { title: '风险', occurrence: 0, change: 'removed' },
    ]);
  });

  it('开头部分（第一个二级标题之前）：title 为 null', () => {
    const withLead = edit('## 背景\n', '先说结论：建议用对象存储。\n\n## 背景\n');
    expect(diff(example, withLead).sections).toEqual([{ title: null, occurrence: 0, change: 'added' }]);
    expect(diff(withLead, edit('建议用对象存储', '建议用 NAS', withLead)).sections).toEqual([{ title: null, occurrence: 0, change: 'changed' }]);
    expect(diff(withLead, example).sections).toEqual([{ title: null, occurrence: 0, change: 'removed' }]);
  });

  it('同名章节按第几个配对', () => {
    const fm = '---\ntitle: 两次细节\nsummary: 摘要\n---\n';
    const v1 = `${fm}\n## 细节\n第一处。\n\n## 细节\n第二处。\n`;
    expect(diff(v1, v1.replace('第二处', '第二处改了')).sections).toEqual([{ title: '细节', occurrence: 1, change: 'changed' }]);
    expect(diff(v1, v1.replace('第一处', '第一处改了')).sections).toEqual([{ title: '细节', occurrence: 0, change: 'changed' }]);
    // 第三个同名章节是新加的
    expect(diff(v1, `${v1}\n## 细节\n第三处。\n`).sections).toEqual([{ title: '细节', occurrence: 2, change: 'added' }]);
  });

  it('改题干：只列题目，所在章节不算改过（选择题块不计入章节）', () => {
    const d = diff(example, edit('question: 备份存到哪里？', 'question: 备份放在哪里？'));
    expect(d.decisions).toEqual([{ id: 'storage', changes: ['question'] }]);
    expect(d.sections).toEqual([]);
  });

  it('改选项：增删选项、选项文字变了、题型变了、能不能选「其他」变了都算；只改补充说明和推荐理由不算', () => {
    expect(diff(example, edit('options: [7 天, 30 天, 90 天]', 'options: [7 天, 30 天, 90 天, 180 天]')).decisions).toEqual([
      { id: 'retention', changes: ['options'] },
    ]);
    expect(diff(example, edit('label: 家里的 NAS,', 'label: 家里的 NAS（群晖）,')).decisions).toEqual([{ id: 'storage', changes: ['options'] }]);
    expect(diff(example, edit('  - { id: disk, label: 服务器上另一块盘, detail: 最快；服务器整机故障时会一起丢 }\n', '')).decisions).toEqual([
      { id: 'storage', changes: ['options'] },
    ]);
    expect(diff(example, edit('allow_other: true\n', '')).decisions).toEqual([{ id: 'storage', changes: ['options'] }]);
    expect(diff(example, edit('type: multi\noptions: [发邮件', 'type: single\noptions: [发邮件')).decisions).toEqual([
      { id: 'notify', changes: ['options'] },
    ]);
    const quiet = edit('detail: 每月约 5 元；', 'detail: 每月约 6 元；', edit('reason: 成本低，', 'reason: 便宜，'));
    expect(diff(example, quiet)).toEqual({ base: 1, ...NONE });
  });

  it('改推荐：按选项 id 比；只是把推荐从 label 写法换成 id 写法不算', () => {
    expect(diff(example, edit('recommended: s3', 'recommended: nas')).decisions).toEqual([{ id: 'storage', changes: ['recommended'] }]);
    expect(diff(example, edit('recommended: 30 天', 'recommended: o2'))).toEqual({ base: 1, ...NONE });
    // 题干、选项、推荐一起变
    const all = edit('question: 备份保留多久？\ntype: single\noptions: [7 天, 30 天, 90 天]\nrecommended: 30 天', 'question: 保留多久？\ntype: single\noptions: [7 天, 30 天]\nrecommended: 7 天');
    expect(diff(example, all).decisions).toEqual([{ id: 'retention', changes: ['question', 'options', 'recommended'] }]);
  });

  it('新增题、删题：新增的标 added，删掉的进 removedDecisions；章节不算改过', () => {
    const added = edit('## 风险\n', '```decision\nid: window\nquestion: 备份放在几点？\ntype: single\noptions: [凌晨 3 点, 中午]\n```\n\n## 风险\n');
    expect(diff(example, added).decisions).toEqual([{ id: 'window', changes: ['added'] }]);
    expect(diff(example, added).sections).toEqual([]);
    const removed = edit(/```decision\nid: notify[\s\S]*?```\n\n/.exec(example)![0], '');
    const d = diff(example, removed);
    expect(d.removedDecisions).toEqual([{ id: 'notify', question: '备份失败时怎么通知你？' }]);
    expect(d.decisions).toEqual([]);
    expect(d.sections).toEqual([]);
  });

  it('只改页头：标题、摘要、阶段、推荐、类型、结果、相关链接', () => {
    let v2 = edit('title: 数据库每日备份方案', 'title: 数据库每日备份方案（修订）');
    v2 = edit('summary: 给博客', 'summary: 给博客和', v2);
    v2 = edit('current: 出方案', 'current: 实施', v2);
    v2 = edit('recommendation: 每天 03:00', 'recommendation: 每天 04:00', v2);
    const d = diff(example, v2);
    expect(d).toEqual({ base: 1, ...NONE, header: ['title', 'summary', 'stage', 'recommendation'] });

    const report = '---\ntype: report\ntitle: 上线了\nsummary: 摘要\noutcome: partial\nlinks:\n  - https://example.com/pr/1\n---\n\n## 做了什么\n上线。\n';
    expect(diff(report, report.replace('outcome: partial', 'outcome: done')).header).toEqual(['outcome']);
    expect(diff(report, report.replace('https://example.com/pr/1', '{ label: PR, url: https://example.com/pr/1 }')).header).toEqual(['links']);
    // 改成方案：结果和相关链接只用于汇报，方案里不显示，也算变了
    expect(diff(report, report.replace('type: report\n', '')).header).toEqual(['type', 'outcome', 'links']);
  });

  it('只改 replies、changes、path、slug：没有变化', () => {
    const v2 = edit(
      'slug: db-daily-backup',
      'slug: db-backup\nchanges: 只是整理了一下\nreplies:\n  - { annotation: an_7k3m9x2q4w8e1r5t, reply: 已改 }',
      edit('path: /基础设施/备份', 'path: /备份'),
    );
    expect(parseBriefing(v2).frontMatter?.changes).toBe('只是整理了一下');
    expect(diff(example, v2)).toEqual({ base: 1, ...NONE });
  });

  it('1 MiB（大段 base64 图片）的两版：线性，几十毫秒内比完', () => {
    // 一张 PNG 文件头 + 填充，base64 后约 900 KB；两版只差图片里的一个字符和一段正文
    const head = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 4, 0, 0, 0, 3, 0, 8, 6, 0, 0, 0];
    const bytes = Buffer.concat([Buffer.from(head), Buffer.alloc(700 * 1024, 7)]);
    const b64 = bytes.toString('base64');
    const filler = Array.from({ length: 400 }, (_, i) => `第 ${i} 段：备份脚本每天跑一次，日志写进 /var/log/backup.log，失败时重试三次。`).join('\n\n');
    const build = (img: string, tail: string) => `${example}\n## 附录\n![架构图](data:image/png;base64,${img})\n\n${filler}\n\n${tail}\n`;
    const v1 = build(b64, '结束。');
    const v2 = build(`${b64.slice(0, 1000)}B${b64.slice(1001)}`, '结束了。');
    expect(utf8ByteLength(v2)).toBeGreaterThan(0.95 * MAX_SOURCE_BYTES);
    expect(utf8ByteLength(v2)).toBeLessThanOrEqual(MAX_SOURCE_BYTES);
    const p1 = parseBriefing(v1);
    const p2 = parseBriefing(v2);
    expect(p2.ok).toBe(true);

    const runs: number[] = [];
    let d: VersionDiff | undefined;
    for (let i = 0; i < 5; i++) {
      const t0 = performance.now();
      d = diffVersions({ parsed: p1, source: v1 }, { parsed: p2, source: v2 }, 1);
      runs.push(performance.now() - t0);
    }
    expect(d!.sections).toEqual([{ title: '附录', occurrence: 0, change: 'changed' }]);
    // 本机（Apple Silicon）实测每次约 1.3–2.2 毫秒（同一份原文解析一次约 300 毫秒）；上限放宽到 250 毫秒，只为挡住平方级的退化（那会是几秒以上）
    expect(Math.min(...runs)).toBeLessThan(250);
  });
});
