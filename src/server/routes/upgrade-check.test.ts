/**
 * 部署手册「升级到带看板的版本之前」里的只读查询：从 docs/deploy.md 原样取出脚本，对一份模拟上一版程序留下的库跑一遍。
 * 上一版程序把写了 type: item / display 的页面按方案存进待处理（pending、reviewed），查询要把它们列出来；
 * 新程序发布的活页（存 collected）、带选择题的方案、汇报不列；脚本以只读方式打开，库不变。
 */
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { testConfig } from '../config';
import { createApp, createDeps } from '../app';
import { openDb } from '../db/db';
import { agentRequest, call, makeActor, REPORT_MD, EXAMPLE_MD, withSlug } from '../pages/test-fixtures';
import type { TestContext } from '../test/helpers';

const DEPLOY_MD = fs.readFileSync(new URL('../../../docs/deploy.md', import.meta.url), 'utf8');

/** 部署手册里那段 heredoc 里的脚本。 */
function upgradeScript(): string {
  const section = DEPLOY_MD.slice(DEPLOY_MD.indexOf('### 升级到带看板的版本之前'));
  const m = /'docker exec -i agent-briefing node -' <<'JS'\n([\s\S]*?)\nJS\n/.exec(section);
  expect(m, '部署手册里的查询').not.toBeNull();
  return m![1]!;
}

function run(script: string, dbPath: string): string[] {
  const lines: string[] = [];
  const body = script.replace("'/data/agent-briefing.db'", JSON.stringify(dbPath));
  // 和 node - 一样当 CommonJS 跑：require、console 换成测试里的
  new Function('require', 'console', body)(createRequire(import.meta.url), { log: (...a: unknown[]) => lines.push(a.join(' ')) });
  return lines;
}

function itemMd(slug: string, type: 'item' | 'display'): string {
  return ['---', `title: 旧页面 ${slug}`, `type: ${type}`, `slug: ${slug}`, 'summary: 上一版程序按方案收下的', ...(type === 'item' ? ['state: working'] : []), '---', '', '正文'].join('\n');
}

describe('部署手册：升级前查写了 type: item / display 的旧页面', () => {
  it('列出待处理、已批阅里的这种页面；活页、方案、汇报不列；只读，库不变', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ab-upgrade-'));
    const file = path.join(dir, 'agent-briefing.db');
    const db = openDb(file);
    const clock = { now: new Date('2026-12-04T02:00:00.000Z') };
    const deps = createDeps({ db, config: testConfig(), now: () => clock.now });
    const t: TestContext = { deps, app: createApp(deps), clock };
    const alice = await makeActor(t, 'alice');
    const post = async (md: string) => (await call(agentRequest(t, alice.key.secret, 'POST', '/api/v1/pages', md))).body.page.id as string;
    const oldItem = await post(itemMd('old-item', 'item'));
    const oldDisplay = await post(itemMd('old-display', 'display'));
    await post(itemMd('new-item', 'item'));
    await post(withSlug(EXAMPLE_MD, 'a-plan'));
    await post(withSlug(REPORT_MD, 'a-report'));
    // 上一版程序存下的样子：同样的原文，状态是待批阅、机主已提交
    db.run(`UPDATE pages SET status = 'pending' WHERE id = ?`, oldItem);
    db.run(`UPDATE pages SET status = 'reviewed' WHERE id = ?`, oldDisplay);
    const before = db.all('SELECT id, status, updated_at FROM pages ORDER BY id');
    db.close();

    const out = run(upgradeScript(), file);
    expect(out.at(-1)).toBe('共 2 个');
    const rows = out.slice(0, -1).map((l) => l.split('\t'));
    expect(rows.map((r) => [r[0], r[2]]).sort()).toEqual([
      ['pending', 'old-item'],
      ['reviewed', 'old-display'],
    ]);

    const again = openDb(file);
    expect(again.all('SELECT id, status, updated_at FROM pages ORDER BY id')).toEqual(before);
    again.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
