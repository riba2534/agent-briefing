import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseBriefing } from '../../shared/briefing';
import { MARKDOWN_NOTICE } from '../pages/result';
import { makeTestContext } from '../test/helpers';
import {
  EXAMPLE_MD,
  RECOMMENDED_ANSWERS,
  agentRequest,
  annotate,
  answer,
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

/** 说明文档里带锚点的标题（## 或 ###）。示例代码里的「## 背景」这类标题没有锚点，不算。 */
const ANCHOR_HEADING = /^#{2,3} .*\{#([a-z-]+)\}$/gm;

function anchorsOf(guide: string): Set<string> {
  return new Set([...guide.matchAll(ANCHOR_HEADING)].map((m) => m[1]!));
}

/** {#anchor} 小节的正文：从这个标题到下一个带锚点的标题。 */
function sectionOf(guide: string, anchor: string): string {
  const start = guide.search(new RegExp(`^#{2,3} .*\\{#${anchor}\\}$`, 'm'));
  expect(start, `#${anchor}`).toBeGreaterThanOrEqual(0);
  const bodyStart = guide.indexOf('\n', start) + 1;
  const end = guide.slice(bodyStart).search(/^#{2,3} .*\{#[a-z-]+\}$/m);
  return guide.slice(start, end < 0 ? undefined : bodyStart + end);
}

/** 小节里 ````markdown 包起来的示例。 */
const markdownExamples = (section: string) => [...section.matchAll(/````markdown\n([\s\S]*?)\n````/g)].map((m) => m[1]!);

/** 片段没有 front matter 时补一个最小的，方便单独解析。 */
const asPage = (body: string) => (body.startsWith('---\n') ? `${body}\n` : `---\ntitle: t\nsummary: s\n---\n\n${body}\n`);

/** 解析器 IssueCollector 的锚点（src/shared/briefing/issues.ts 的 DocsAnchor），从源码里读，加了新锚点自动覆盖。 */
function parserAnchors(): string[] {
  const file = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../../shared/briefing/issues.ts');
  const m = /export type DocsAnchor =([^;]+);/.exec(fs.readFileSync(file, 'utf8'));
  expect(m, 'DocsAnchor').not.toBeNull();
  return [...m![1]!.matchAll(/'([a-z-]+)'/g)].map((x) => x[1]!);
}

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
    const anchors = anchorsOf(text);
    // 服务端代码里 guideUrl(deps, 'xxx') 和 docsUrl(deps, 'xxx') 引用的锚点，加上解析器用的锚点（DocsAnchor）
    const used = new Set(['auth', 'review', ...parserAnchors()]);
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
    const blocks = markdownExamples(sectionOf(text, 'decision'));
    expect(blocks.length).toBe(2);
    for (const body of blocks) {
      const r = parseBriefing(`---\ntitle: t\nsummary: s\n---\n\n## 需要你决定\n${body}\n`);
      expect(r.errors).toEqual([]);
    }
  });

  it('汇报、关键数字、折叠块、图片：小节都在，写清了类型、取结果和错误码', async () => {
    const { text } = await getGuide();
    const anchors = anchorsOf(text);
    for (const a of ['report', 'metrics', 'details', 'images']) expect(anchors, `#${a}`).toContain(a);
    for (const s of ['type: report', 'acknowledged', 'decision_in_report', 'invalid_metrics', 'invalid_image', 'empty_details', 'ignored_field']) {
      expect(text, s).toContain(s);
    }
    const report = sectionOf(text, 'report');
    expect(report).toContain('不带 \`wait\`');
    expect(report).toContain('?type=report');
    expect(report).toContain('# 汇报已阅（第 N 版）');
    // 错误表里有三个新错误码，并指向对应小节
    const errors = sectionOf(text, 'errors');
    expect(errors).toMatch(/\| 400 \| `decision_in_report` \|.*#report/);
    // 关键数字写错、图片不合格不拒收，只给警告（以前它们是普通代码块和「图片：说明」，已经这样写的 Agent 不能因此发布失败）
    expect(errors).not.toMatch(/\| 400 \| `invalid_(metrics|image)` \|/);
    expect(errors).toMatch(/警告 `invalid_metrics`、`invalid_image`：页面照常发布/);
    // front matter 字段表和列表参数
    const fm = sectionOf(text, 'front-matter');
    for (const f of ['type', 'outcome', 'links']) expect(fm).toContain(`| \`${f}\` |`);
    expect(sectionOf(text, 'list')).toContain('`type`');
  });

  it('changes（这一版改了什么）：字段表里有，#update 建议每次发新版本都写，示例能通过解析', async () => {
    const { text } = await getGuide();
    expect(sectionOf(text, 'front-matter')).toContain('| `changes` |');
    const update = sectionOf(text, 'update');
    expect(update).toContain('建议每次发新版本都在 front matter 写 `changes`');
    const example = /```yaml\n(changes: .*)\n```/.exec(update);
    expect(example).not.toBeNull();
    const r = parseBriefing(`---\ntitle: t\nsummary: s\n${example![1]}\n---\n\n## 背景\n正文\n`);
    expect(r.errors).toEqual([]);
    expect(r.frontMatter?.changes).toBe(example![1]!.slice('changes: '.length));
  });

  it('解析器给出的 docs 链接都指向说明文档里存在的锚点', async () => {
    const { text } = await getGuide();
    const anchors = anchorsOf(text);
    const fromSource = parserAnchors();
    for (const a of ['format', 'decision', 'report', 'metrics', 'details', 'images']) expect(fromSource).toContain(a);
    for (const a of fromSource) expect(anchors, `#${a}`).toContain(a);

    // 实际解析出的错误和警告：docs 都是 说明文档地址#锚点，锚点都存在
    const docsUrl = `${BASE}/agent-guide.md`;
    const report = (fm: string, body = '## 做了什么\n完成。\n') => `---\ntitle: t\nsummary: s\ntype: report\n${fm}---\n\n${body}`;
    const samples = [
      report('', '## 做了什么\n完成。\n\n```decision\nid: go\nquestion: 继续吗？\ntype: single\noptions: [是, 否]\n```\n'),
      report('outcome: ok\nlinks:\n  - ftp://example.com\nrecommendation: x\n'),
      '---\ntitle: t\nsummary: s\ntype: memo\noutcome: done\n---\n\n## 背景\nx\n',
      report('', '## 结果\n```metrics\n- { label: 只有名称 }\n```\n\n> [!DETAILS] 空的\n\n![图](data:image/svg+xml;base64,PHN2Zy8+)\n'),
    ];
    const seen = new Set<string>();
    for (const md of samples) {
      const r = parseBriefing(md, { docsUrl });
      for (const issue of [...r.errors, ...r.warnings]) {
        expect(issue.docs, issue.code).toMatch(new RegExp(`^${docsUrl.replace(/[.]/g, '\\.')}#[a-z-]+$`));
        const a = issue.docs!.split('#')[1]!;
        expect(anchors, `${issue.code} → #${a}`).toContain(a);
        seen.add(a);
      }
    }
    expect(seen).toContain('report');
  });

  it('#report 的完整示例和 #metrics、#details 的示例都能通过解析', async () => {
    const { text } = await getGuide();
    const reportSection = sectionOf(text, 'report');
    const [example, ...rest] = markdownExamples(reportSection);
    expect(rest).toEqual([]);
    const parsed = parseBriefing(`${example}\n`);
    expect(parsed.errors).toEqual([]);
    expect(parsed.warnings).toEqual([]);
    expect(parsed.decisions).toEqual([]);
    expect(parsed.frontMatter).toMatchObject({ type: 'report', outcome: 'partial', slug: 'db-backup-report' });
    expect(parsed.frontMatter!.links.map((l) => l.label)).toEqual(['PR #42', null]);
    // 汇报的推荐章节都在
    expect(parsed.toc.map((t) => t.text)).toEqual(['做了什么', '结果', '下一步']);
    // 用到了关键数字和折叠块
    expect(example).toContain('```metrics');
    expect(example).toContain('> [!DETAILS]');

    // front matter 片段（带引号的 label）也合法
    const yaml = /```yaml\n([\s\S]*?)\n```/.exec(reportSection)![1]!;
    const fm = parseBriefing(`---\ntitle: t\nsummary: s\n${yaml}\n---\n\n## 做了什么\nx\n\n## 结果\nx\n\n## 下一步\nx\n`);
    expect(fm.errors).toEqual([]);
    expect(fm.warnings).toEqual([]);
    expect(fm.frontMatter!.links.map((l) => l.label)).toEqual(['PR #42', '监控面板: 备份任务', null]);

    for (const anchor of ['metrics', 'details']) {
      const examples = markdownExamples(sectionOf(text, anchor));
      expect(examples.length, `#${anchor}`).toBeGreaterThan(0);
      for (const body of examples) expect(parseBriefing(asPage(body)).errors, `#${anchor}`).toEqual([]);
    }
  });

  it('#report 的响应示例和方案的同名响应字段一致', async () => {
    const { text } = await getGuide();
    const ex = jsonExamples(text);
    const [created, pending, result] = ex.get('report')!;
    expect(ex.get('report')!.length).toBe(3);

    const plan = ex.get('publish')![0];
    expect(keys(created)).toEqual(keys(plan));
    expect(keys(created.page)).toEqual([...keys(plan.page), 'type'].sort());
    expect(created.page.type).toBe('report');
    expect(created.decisions).toEqual([]);

    expect(keys(pending)).toEqual(keys(ex.get('review')![0]));
    expect(pending.status).toBe('pending');

    const planResult = ex.get('review')![1];
    expect(keys(result)).toEqual(keys(planResult));
    expect(keys(result.review)).toEqual(keys(planResult.review));
    expect(keys(result.review.annotations[0])).toEqual(keys(planResult.review.annotations[0]));
    expect(result.review.verdict).toBe('acknowledged');
    expect(result.review.decisions).toEqual([]);
    const lines = result.markdown.split('\n');
    expect(lines[0]).toBe('# 汇报已阅（第 1 版）');
    expect(lines[1]).toBe(MARKDOWN_NOTICE);
    expect(result.markdown).not.toContain('## 决定');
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

  it('#review 示例里的 decisions 和同样作答时的真实结果完全一致（只写了备注的 notify、没作答的 extra）', async () => {
    const { t, alice } = await setup();
    const { text } = await getGuide(t);
    const decisions = jsonExamples(text).get('review')![1].review.decisions as Json[];
    const answers = Object.fromEntries(
      decisions.filter((d) => !d.skipped || d.note !== null).map((d) => [d.id, answer(d.answer ?? [], { note: d.note })]),
    );
    const pageId = (await publish(t, alice.key.secret)).page.id;
    expect((await submit(t, alice.auth, pageId, { version: 1, verdict: 'revise', answers, comment: '再想想' })).status).toBe(200);
    const result = await call(agentRequest(t, alice.key.secret, 'GET', '/api/v1/pages/db-daily-backup/review'));
    expect(result.body.review.decisions).toEqual(decisions);
    // next 也和真实结果一致（示例是第 2 版的结果，这里提交的是第 1 版）
    expect((jsonExamples(text).get('review')![1].next as string).replace('第 3 版', '第 2 版')).toBe(result.body.next);
    const byId = Object.fromEntries(decisions.map((d) => [d.id, d]));
    expect(byId.notify).toMatchObject({ answer: null, skipped: true });
    expect(byId.notify.note).toBeTruthy();
    expect(byId.extra).toMatchObject({ answer: null, text: null, note: null, skipped: true });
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
    for (const a of ['report', 'metrics', 'details', 'images']) expect(llmsText).toContain(`${BASE}/agent-guide.md#${a}`);

    const res = await t.app.request('/openapi.json');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('application/json');
    const doc = JSON.parse(await res.text()) as Json;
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
    expect(reviewStatuses).toEqual(['archived', 'collected', 'live', 'pending', 'reviewed']);
    expect(doc.components.schemas.ReviewArchivedResponse.properties.archived_at).toBeDefined();

    // 汇报：page.type 只在汇报时出现、列表的 type 参数、结论 acknowledged、新错误码
    const schemas = doc.components.schemas;
    expect(schemas.PageSummary.properties.type).toMatchObject({ type: 'string', enum: ['report', 'item', 'display'] });
    const listParams = doc.paths['/api/v1/pages'].get.parameters as Json[];
    expect(listParams.find((p) => p.name === 'type')).toMatchObject({ in: 'query', required: false, schema: { enum: ['plan', 'report', 'item', 'display'] } });
    expect(schemas.ReviewResultResponse.properties.review.properties.verdict.enum).toContain('acknowledged');
    expect(schemas.PageStatusResponse.properties.review.anyOf[0].properties.verdict.anyOf[0].enum).toContain('acknowledged');
    const raw = JSON.stringify(doc);
    for (const code of ['decision_in_report', 'invalid_metrics', 'invalid_image']) expect(raw, code).toContain(code);
  });

  it('#notes：curl 示例的写法、请求体能被真实接口接受，响应示例和真实响应的字段一致；#replies、接口表、错误表、/llms.txt、/openapi.json 同步', async () => {
    const { t, alice } = await setup();
    const { text } = await getGuide(t);
    const notes = sectionOf(text, 'notes');

    // curl：每个 POST …/notes 都带 JSON 的 Content-Type，请求体用 --data-binary @note.json 从文件读
    const bash = [...notes.matchAll(/```bash\n([\s\S]*?)\n```/g)].map((m) => m[1]!).join('\n');
    const curls = bash.replace(/\\\n\s*/g, ' ').split('\n').filter((l) => l.startsWith('curl '));
    const posts = curls.filter((l) => l.includes('-X POST'));
    expect(posts).toHaveLength(3);
    for (const l of posts) {
      expect(l).toContain(`${BASE}/api/v1/pages/db-daily-backup/notes -H "Authorization: Bearer $BRIEFING_KEY"`);
      expect(l).toContain('-H "Content-Type: application/json" --data-binary @note.json');
    }
    expect(curls.filter((l) => !l.includes('-X POST'))).toEqual([
      `curl -sS ${BASE}/api/v1/pages/db-daily-backup/notes -H "Authorization: Bearer $BRIEFING_KEY"`,
    ]);
    // heredoc 写的请求体：引号不转义（<<'EOF'），每个都是合法的 JSON
    const bodies = [...bash.matchAll(/cat > note\.json <<'EOF'\n([\s\S]*?)\nEOF\n/g)].map((m) => JSON.parse(m[1]!) as Json);
    expect(bodies.map((b) => b.reply_to ?? null)).toEqual([null, 'comment', 'an_7k3m9x2q4w8e1r5t']);

    // 按示例造出页面：第 1 版带批注和总评要求修改，第 2 版带总评要求修改
    const created = await publish(t, alice.key.secret);
    const pageId = created.page.id as string;
    const an = await annotate(t, alice.auth, pageId, { version: 1, block: blockIn(EXAMPLE_MD, '背景'), body: '凭据怎么轮换？', kind: 'question' });
    await submit(t, alice.auth, pageId, { version: 1, verdict: 'revise', answers: RECOMMENDED_ANSWERS, comment: '先补恢复演练' });
    await call(agentRequest(t, alice.key.secret, 'PUT', '/api/v1/pages/db-daily-backup', revised(EXAMPLE_MD, 'v2')));
    await submit(t, alice.auth, pageId, { version: 2, verdict: 'revise', answers: RECOMMENDED_ANSWERS, comment: '改成每周一次' });
    // 照文档：先取走结果（取走后用户改不了总评和批注），再回复
    expect((await call(agentRequest(t, alice.key.secret, 'GET', '/api/v1/pages/db-daily-backup/review'))).status).toBe(200);
    const responses: Json[] = [];
    for (const body of bodies) {
      const payload = body.reply_to?.startsWith('an_') ? { ...body, reply_to: an.body.annotation.id } : body;
      const r = await call(agentRequest(t, alice.key.secret, 'POST', '/api/v1/pages/db-daily-backup/notes', payload));
      expect(r.status, JSON.stringify(r.body)).toBe(201);
      responses.push(r.body);
    }
    expect(responses.map((r) => r.note.kind)).toEqual(['progress', 'comment_reply', 'annotation_reply']);
    expect(responses[1].note.reply_to).toEqual({ comment: 2 });

    // 响应示例：写入、列出
    const ex = jsonExamples(text).get('notes')!;
    expect(ex).toHaveLength(2);
    const [created201, listed] = ex;
    expect(keys(created201)).toEqual(keys(responses[0]));
    expect(keys(created201.note)).toEqual(keys(responses[0].note));
    expect(keys(created201.note.links[0])).toEqual(keys(responses[0].note.links[0]));
    expect(keys(created201.page)).toEqual(keys(responses[0].page));
    expect(created201.next).toBe(responses[0].next);
    expect(created201.note.text).toBe(bodies[0].text);
    const list = await call(agentRequest(t, alice.key.secret, 'GET', '/api/v1/pages/db-daily-backup/notes'));
    expect(keys(listed)).toEqual(keys(list.body));
    for (const n of listed.notes) expect(keys(n)).toEqual(keys(list.body.notes[0]));
    expect(listed.notes.map((n: Json) => n.kind)).toEqual(['comment_reply', 'progress']);

    // #replies 的 front matter 片段合法：两条回复批注、一条回复总评
    const yaml = /```yaml\n([\s\S]*?)\n```/.exec(sectionOf(text, 'replies'))![1]!;
    const fm = parseBriefing(`---\ntitle: t\nsummary: s\n${yaml}\n---\n\n## 背景\nx\n`);
    expect(fm.errors).toEqual([]);
    expect(fm.frontMatter!.replies.map((r) => r.annotation)).toEqual(['an_7k3m9x2q4w8e1r5t', 'an_2b8n4c6v1x3z5m7k']);
    expect(fm.frontMatter!.commentReplies).toEqual([{ version: 2, reply: '按你的总评改成每周备份，理由写在「方案」里。', index: 2 }]);

    // 接口表、查状态、取结果、错误表、限制
    const api = sectionOf(text, 'api');
    expect(api).toContain('| `POST /api/v1/pages/{ref}/notes` |');
    expect(api).toContain('| `GET /api/v1/pages/{ref}/notes` |');
    expect(sectionOf(text, 'status')).toContain('`notes`');
    expect(sectionOf(text, 'review')).toContain('「## 你已经写过的回复和进展」');
    const errors = sectionOf(text, 'errors');
    expect(errors).toMatch(/\| 404 \| `reply_target_not_found` \|.*#notes/);
    expect(errors).toMatch(/\| 409 \| `too_many_notes` \|.*#notes/);
    expect(sectionOf(text, 'limits')).toContain('每个页面最多 100 条');
    expect(notes).toContain('网站不会通知用户');

    const llms = await (await t.app.request('/llms.txt')).text();
    expect(llms).toContain(`${BASE}/agent-guide.md#notes`);
    const doc = JSON.parse(await (await t.app.request('/openapi.json')).text()) as Json;
    expect(Object.keys(doc.paths['/api/v1/pages/{ref}/notes']).sort()).toEqual(['get', 'post']);
    const schemas = doc.components.schemas;
    expect(Object.keys(schemas.AgentNote.properties).sort()).toEqual(keys(responses[0].note));
    expect(Object.keys(schemas.NoteResponse.properties).sort()).toEqual([...keys(responses[0]), 'replayed'].sort());
    for (const name of ['PageStatusResponse', 'ReviewResultResponse']) {
      expect(schemas[name].properties.notes, name).toMatchObject({ type: 'array', items: { $ref: '#/components/schemas/AgentNote' } });
    }
    // 等结果的 pending、archived 不带（Agent 会反复轮询）
    for (const name of ['ReviewPendingResponse', 'ReviewArchivedResponse']) expect(schemas[name].properties.notes, name).toBeUndefined();
    const raw = JSON.stringify(doc);
    for (const code of ['reply_target_not_found', 'too_many_notes']) expect(raw, code).toContain(code);
  });

  it('#item、#display、#board：完整示例零警告并和 fixtures 一致，响应示例和真实响应的字段一致，接口表、错误表、/llms.txt、/openapi.json 同步', async () => {
    const { t, alice } = await setup();
    const { text } = await getGuide(t);
    const item = sectionOf(text, 'item');
    const display = sectionOf(text, 'display');
    const [itemMd] = markdownExamples(item);
    const [displayMd] = markdownExamples(display);
    for (const [name, md, type] of [['item', itemMd, 'item'], ['display', displayMd, 'display']] as const) {
      const r = parseBriefing(`${md}\n`);
      expect(r.errors, name).toEqual([]);
      expect(r.warnings, name).toEqual([]);
      expect(r.frontMatter?.type, name).toBe(type);
      // 和测试用的 fixtures 是同一份
      const fixture = fs.readFileSync(new URL(`../../shared/briefing/fixtures/${name}.md`, import.meta.url), 'utf8');
      expect(`${md}\n`, name).toBe(fixture);
    }
    // 发哪一种：方案、汇报、事项、展示页都写了；方案挂到事项上
    for (const word of ['type: item', 'type: display', 'item: <事项的 slug>']) expect(text).toContain(word);
    // #writing 和 #item 互相链接：背景写进事项页、方案用 item: 挂上去；篇幅提醒不查活页
    const writing = sectionOf(text, 'writing');
    expect(writing).toContain('见 #item');
    expect(writing).toContain('`item: <事项的 slug>`');
    expect(writing).toContain('事项和展示页（#item、#display）不查');
    expect(item).toContain('见 #writing');

    // 响应示例的字段和真实响应一致：建事项、看板
    const created = await publish(t, alice.key.secret, itemMd!);
    const [itemExample] = jsonExamples(item).get('item')!;
    expect(keys(itemExample)).toEqual(keys(created));
    expect(keys(itemExample.page)).toEqual(keys(created.page));
    await publish(t, alice.key.secret, displayMd!);
    await publish(t, alice.key.secret, EXAMPLE_MD.replace(/^slug: .*$/m, 'slug: backup-retention\nitem: db-backup'));
    const board = (await call(agentRequest(t, alice.key.secret, 'GET', '/api/v1/board'))).body;
    const [boardExample] = jsonExamples(text).get('board')!;
    expect(keys(boardExample)).toEqual(keys(board));
    expect(keys(boardExample.items[0])).toEqual(keys(board.items[0]));
    expect(keys(boardExample.items[0].pending_pages[0])).toEqual(keys(board.items[0].pending_pages[0]));
    expect(keys(boardExample.displays[0])).toEqual(keys(board.displays[0]));
    expect(keys(boardExample.pending)).toEqual(keys(board.pending));

    expect(sectionOf(text, 'api')).toContain('| `GET /api/v1/board` |');
    expect(sectionOf(text, 'list')).toContain('`live`');
    expect(sectionOf(text, 'review')).toContain('"status":"live"');
    const errors = sectionOf(text, 'errors');
    for (const code of ['decision_in_live', 'type_change', 'page_archived', 'item_not_found', 'missing_slug']) expect(errors, code).toContain(code);

    const llms = await (await t.app.request('/llms.txt')).text();
    for (const a of ['item', 'display', 'board']) expect(llms).toContain(`${BASE}/agent-guide.md#${a}`);
    const doc = JSON.parse(await (await t.app.request('/openapi.json')).text()) as Json;
    expect(Object.keys(doc.paths['/api/v1/board'])).toEqual(['get']);
    const schemas = doc.components.schemas;
    expect(keys(schemas.BoardResponse.properties)).toEqual(keys(board));
    expect(keys(schemas.BoardCard.properties)).toEqual(keys(board.items[0]));
    expect(schemas.PageStatus.enum).toContain('live');
    const listParams = doc.paths['/api/v1/pages'].get.parameters as Json[];
    expect(listParams.find((p) => p.name === 'status').schema.enum).toContain('live');
  });
});
