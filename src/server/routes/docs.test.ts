import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseBriefing } from '../../shared/briefing';
import { makeTestContext } from '../test/helpers';
import {
  EXAMPLE_MD,
  RECOMMENDED_ANSWERS,
  agentRequest,
  annotate,
  blockIn,
  call,
  publish,
  revised,
  setup,
  submit,
  type Json,
} from '../pages/test-fixtures';

const BASE = 'https://briefing.example.com';

async function getGuide(t = makeTestContext()) {
  const res = await t.app.request('/agent-guide.md');
  return { res, text: await res.text() };
}

/** 说明文档里每个 {#锚点} 小节下的 ```json 代码块。 */
function jsonExamples(guide: string): Map<string, Json[]> {
  const out = new Map<string, Json[]>();
  let anchor = '';
  const lines = guide.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const m = /\{#([a-z-]+)\}\s*$/.exec(lines[i]!);
    if (m && lines[i]!.startsWith('#')) anchor = m[1]!;
    if (lines[i] === '```json') {
      const body: string[] = [];
      for (i++; lines[i] !== '```'; i++) body.push(lines[i]!);
      const list = out.get(anchor) ?? [];
      list.push(JSON.parse(body.join('\n')));
      out.set(anchor, list);
    }
  }
  return out;
}

const keys = (o: Json) => Object.keys(o).sort();

describe('说明文档', () => {
  it('/agent-guide.md：公开、text/markdown，示例里代入了真实地址', async () => {
    const { res, text } = await getGuide();
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('text/markdown; charset=utf-8');
    expect(text).toContain(`curl -sS ${BASE}/api/v1/me -H "Authorization: Bearer $BRIEFING_KEY"`);
    expect(text).toContain('--data-binary @plan.md');
    expect(text).toContain('review?wait=50');
    expect(text).not.toContain('{{BASE}}');
    expect(text).not.toMatch(/\$\{/);

    const other = makeTestContext({ publicUrl: 'https://review.example.org' });
    const { text: otherText } = await getGuide(other);
    expect(otherText).toContain('https://review.example.org/api/v1/pages');
    expect(otherText).not.toContain(BASE);
  });

  it('错误里引用的锚点都存在', async () => {
    const { text } = await getGuide();
    const anchors = new Set([...text.matchAll(/^#{2,3} .*\{#([a-z-]+)\}$/gm)].map((m) => m[1]));
    // 服务端代码里 guideUrl(deps, 'xxx') 和 docsUrl(deps, 'xxx') 引用的锚点，加上解析器用的 format、decision
    const used = new Set(['auth', 'format', 'decision', 'review']);
    const serverDir = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
    const walk = (dir: string): string[] =>
      fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
        e.isDirectory() ? walk(path.join(dir, e.name)) : e.name.endsWith('.ts') && !e.name.endsWith('.test.ts') ? [path.join(dir, e.name)] : [],
      );
    for (const file of walk(serverDir)) {
      for (const m of fs.readFileSync(file, 'utf8').matchAll(/(?:guideUrl|docsUrl)\(deps, '([a-z-]+)'\)/g)) used.add(m[1]!);
    }
    for (const a of used) expect(anchors, `#${a}`).toContain(a);
    // 文中「见 #xxx」的交叉引用也都存在
    for (const m of text.matchAll(/#([a-z][a-z-]+)）|（#([a-z][a-z-]+)|见 #([a-z][a-z-]+)/g)) {
      const a = m[1] ?? m[2] ?? m[3];
      expect(anchors, `#${a}`).toContain(a);
    }
  });

  it('#format 里的完整示例能通过解析，没有错误和警告', async () => {
    const { text } = await getGuide();
    const start = text.indexOf('````markdown\n', text.indexOf('{#format}'));
    const end = text.indexOf('\n````', start + 1);
    const md = text.slice(start + '````markdown\n'.length, end + 1);
    const parsed = parseBriefing(md);
    expect(parsed.errors).toEqual([]);
    expect(parsed.warnings).toEqual([]);
    expect(parsed.decisions.map((d) => d.id)).toEqual(['storage', 'retention']);
    // 选择题一节的示例也能解析
    const decisionSection = text.slice(text.indexOf('{#decision}'), text.indexOf('{#sections}'));
    const blocks = [...decisionSection.matchAll(/````markdown\n([\s\S]*?)\n````/g)].map((m) => m[1]!);
    expect(blocks.length).toBe(2);
    for (const body of blocks) {
      const r = parseBriefing(`---\ntitle: t\nsummary: s\n---\n\n## 需要你决定\n${body}\n`);
      expect(r.errors).toEqual([]);
    }
  });

  it('响应示例和真实响应的字段一致', async () => {
    const { t, alice } = await setup();
    const { text } = await getGuide(t);
    const ex = jsonExamples(text);
    const k = alice.key.secret;

    const me = await call(agentRequest(t, k, 'GET', '/api/v1/me'));
    expect(keys(ex.get('me')![0])).toEqual(keys(me.body));
    expect(keys(ex.get('me')![0].key)).toEqual(keys(me.body.key));

    const created = await call(agentRequest(t, k, 'POST', '/api/v1/pages', EXAMPLE_MD));
    expect(keys(ex.get('publish')![0])).toEqual(keys(created.body));
    expect(keys(ex.get('publish')![0].page)).toEqual(keys(created.body.page));
    const pageId = created.body.page.id;

    const pending = await call(agentRequest(t, k, 'GET', '/api/v1/pages/db-daily-backup/review'));
    expect(keys(ex.get('review')![0])).toEqual(keys(pending.body));

    const an = await annotate(t, alice.auth, pageId, { version: 1, block: blockIn(EXAMPLE_MD, '背景'), quote: '目前没有任何备份', body: 'x' });
    await submit(t, alice.auth, pageId, { version: 1, verdict: 'revise', answers: RECOMMENDED_ANSWERS });
    const status = await call(agentRequest(t, k, 'GET', '/api/v1/pages/db-daily-backup'));
    expect(keys(ex.get('status')![0])).toEqual(keys(status.body));
    expect(keys(ex.get('status')![0].page)).toEqual(keys(status.body.page));
    expect(keys(ex.get('status')![0].review)).toEqual(keys(status.body.review));

    const result = await call(agentRequest(t, k, 'GET', '/api/v1/pages/db-daily-backup/review'));
    const exResult = ex.get('review')![1];
    expect(keys(exResult)).toEqual(keys(result.body));
    expect(keys(exResult.review)).toEqual(keys(result.body.review));
    for (const d of exResult.review.decisions) expect(keys(d)).toEqual(keys(result.body.review.decisions[0]));
    expect(keys(exResult.review.annotations[0])).toEqual(keys(result.body.review.annotations[0]));
    expect(exResult.markdown.split('\n')[1]).toBe(result.body.markdown.split('\n')[1]);

    const v2 = await call(
      agentRequest(
        t,
        k,
        'PUT',
        '/api/v1/pages/db-daily-backup',
        revised(EXAMPLE_MD, 'v2').replace('recommendation:', `replies:\n  - { annotation: ${an.body.annotation.id}, reply: "好" }\nrecommendation:`),
      ),
    );
    expect(keys(ex.get('update')![0])).toEqual(keys(v2.body));
    expect(keys(ex.get('update')![0].page)).toEqual(keys(v2.body.page));

    const list = await call(agentRequest(t, k, 'GET', '/api/v1/pages'));
    expect(keys(ex.get('list')![0])).toEqual(keys(list.body));
    expect(keys(ex.get('list')![0].items[0])).toEqual(keys(list.body.items[0]));

    const folders = await call(agentRequest(t, k, 'GET', '/api/v1/folders'));
    expect(keys(ex.get('folders')![0])).toEqual(keys(folders.body));
    expect(keys(ex.get('folders')![0].folders[0])).toEqual(keys(folders.body.folders[0]));

    const archived = await call(agentRequest(t, k, 'POST', '/api/v1/pages/db-daily-backup/archive'));
    expect(ex.get('archive')![0]).toEqual({ ...archived.body, page: { ...archived.body.page, id: ex.get('archive')![0].page.id } });

    // 第 2 版还没提交就被归档：取结果是 archived，示例和真实响应一致（除了归档时间）
    const exArchived = ex.get('review')![2];
    const archivedReview = await call(agentRequest(t, k, 'GET', '/api/v1/pages/db-daily-backup/review'));
    expect(archivedReview.body.status).toBe('archived');
    expect(exArchived).toEqual({ ...archivedReview.body, archived_at: exArchived.archived_at });

    const err = ex.get('errors')![0];
    expect(keys(err)).toEqual(['error', 'errors']);
  });

  it('/llms.txt 和 /openapi.json', async () => {
    const t = makeTestContext();
    const llms = await t.app.request('/llms.txt');
    expect(llms.status).toBe(200);
    expect(llms.headers.get('content-type')).toBe('text/plain; charset=utf-8');
    const llmsText = await llms.text();
    expect(llmsText).toMatch(/^# Agent Briefing/);
    expect(llmsText).toContain(`${BASE}/agent-guide.md`);
    expect(llmsText).toContain(`${BASE}/openapi.json`);

    const res = await t.app.request('/openapi.json');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('application/json');
    const doc = (await res.json()) as Json;
    expect(doc.openapi).toBe('3.1.0');
    expect(doc.servers).toEqual([{ url: BASE }]);
    expect(doc.components.securitySchemes.bearerAuth).toMatchObject({ type: 'http', scheme: 'bearer' });
    const ops = Object.entries(doc.paths as Record<string, Record<string, unknown>>).flatMap(([p, item]) =>
      Object.keys(item).map((m) => `${m.toUpperCase()} ${p}`),
    );
    for (const op of [
      'GET /api/v1/me',
      'POST /api/v1/pages',
      'PUT /api/v1/pages/{ref}',
      'GET /api/v1/pages/{ref}',
      'GET /api/v1/pages/{ref}/review',
      'GET /api/v1/pages',
      'GET /api/v1/folders',
      'GET /api/v1/pages/{ref}/source',
      'POST /api/v1/pages/{ref}/archive',
      'GET /agent-guide.md',
    ]) {
      expect(ops).toContain(op);
    }
    // 所有 $ref 都能解析
    const refs = [...JSON.stringify(doc).matchAll(/"\$ref":"#\/components\/(\w+)\/(\w+)"/g)];
    expect(refs.length).toBeGreaterThan(10);
    for (const [, kind, name] of refs) expect(doc.components[kind!][name!], `${kind}/${name}`).toBeDefined();
    expect(doc.components.schemas.ErrorResponse.required).toEqual(['error', 'errors']);
    // 取结果的三种 status 都在 oneOf 里
    const reviewStatuses = (doc.paths['/api/v1/pages/{ref}/review'].get.responses['200'].content['application/json'].schema.oneOf as Json[])
      .flatMap((s) => doc.components.schemas[s.$ref.split('/').pop()].properties.status.enum)
      .sort();
    expect(reviewStatuses).toEqual(['archived', 'collected', 'pending', 'reviewed']);
    expect(doc.components.schemas.ReviewArchivedResponse.properties.archived_at).toBeDefined();
  });
});
