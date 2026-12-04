/**
 * 给 README 截图灌一份虚构的示例数据。只对本机临时起的服务使用，不要指向线上站点。
 *
 *   npx tsx scripts/readme-shots/seed.ts <服务地址> <用户名> <密码> <输出 JSON>
 *
 * 做的事：登录 → 建空间「Acme 官网」和 key「coding-agent」→ 用 Agent API 发布 pages/ 下的页面 →
 * 按 PLAN 把各页面推到对应状态（草稿和批注、已批阅、已被 Agent 取走）。
 * 输出 JSON 里有空间 id、各页面 id、会话 cookie 和 key 原文，供 shoot.sh 打开页面用。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseBriefing } from '../../src/shared/briefing';

type Kind = 'comment' | 'change_request' | 'question';
interface Plan {
  /** 草稿里的选择：题目 id → 选项文字 */
  draft?: Record<string, string[]>;
  /** 对正文原文写的批注 */
  annotations?: Array<{ quote: string; kind: Kind; body: string }>;
  /** 提交的结论 */
  submit?: 'approve' | 'revise' | 'reject';
  comment?: string;
  /** 提交后由 Agent 用 API 取走（页面状态变为「已被取走」） */
  collect?: boolean;
}

/** 发布顺序即列表里的先后（越晚发布越靠前）；文件名是 pages/ 下的文件。 */
const PLAN: Array<[file: string, plan: Plan]> = [
  ['5-spam.md', {}],
  ['2-homepage.md', {}],
  [
    '1-images.md',
    {
      draft: { window: ['周六凌晨 2:00'], 'keep-old': ['30 天'], notify: ['客服', '运营', '合作方对接人'] },
      annotations: [
        { quote: '有 230 张图被合作方网站直接外链引用', kind: 'change_request', body: '先把这 230 张的清单发给合作方，301 跳转保留 60 天。' },
        { quote: '首屏图片平均加载时间从 1.8 秒降到 0.4 秒', kind: 'question', body: '这是手机端还是电脑端的数据？' },
        { quote: '后台上传改为直接写对象存储', kind: 'comment', body: '这一步可以放到下周，不阻塞迁移。' },
      ],
    },
  ],
  ['4-backup.md', { draft: { storage: ['对象存储（S3 兼容）'], retention: ['30 天'] }, submit: 'approve', comment: '按推荐做。' }],
  ['3-node.md', { draft: { when: ['本周三'] }, submit: 'approve', collect: true }],
  ['6-logs.md', { draft: { archive: ['180 天'] }, submit: 'approve', collect: true }],
];

const [base, username, password, out] = process.argv.slice(2);
if (!base || !username || !password || !out) {
  console.error('用法：npx tsx scripts/readme-shots/seed.ts <服务地址> <用户名> <密码> <输出 JSON>');
  process.exit(2);
}
const pagesDir = path.join(path.dirname(fileURLToPath(import.meta.url)), 'pages');

let cookie = '';
let csrf = '';

async function call(method: string, url: string, headers: Record<string, string>, body?: string): Promise<unknown> {
  const res = await fetch(base + url, { method, headers, body });
  const setCookie = res.headers.get('set-cookie');
  if (setCookie) cookie = setCookie.split(';')[0] ?? '';
  const json: unknown = await res.json();
  if (!res.ok) throw new Error(`${method} ${url} → ${res.status} ${JSON.stringify(json)}`);
  return json;
}

const web = <T>(method: string, url: string, body?: unknown) =>
  call(method, `/api/web${url}`, { 'content-type': 'application/json', cookie, 'x-csrf-token': csrf }, body === undefined ? undefined : JSON.stringify(body)) as Promise<T>;

const agent = <T>(method: string, url: string, key: string, markdown?: string) =>
  call(method, `/api/v1${url}`, { authorization: `Bearer ${key}`, 'content-type': 'text/markdown' }, markdown) as Promise<T>;

/** 把选项文字换成选项 id，并找出原文所在的块。 */
function resolve(source: string) {
  const parsed = parseBriefing(source);
  if (!parsed.ok) throw new Error(`示例页面解析失败：${JSON.stringify(parsed.errors)}`);
  return {
    answers(draft: Record<string, string[]>) {
      return Object.fromEntries(
        Object.entries(draft).map(([id, labels]) => {
          const decision = parsed.decisions.find((d) => d.id === id);
          if (!decision) throw new Error(`没有题目 ${id}`);
          const selected = labels.map((label) => {
            const option = decision.options.find((o) => o.label === label);
            if (!option) throw new Error(`题目 ${id} 没有选项「${label}」`);
            return option.id;
          });
          return [id, { selected, other: null, text: null, note: null }];
        }),
      );
    },
    block(quote: string) {
      const block = parsed.blocks.find((b) => source.slice(b.node.position?.start.offset, b.node.position?.end.offset).includes(quote));
      if (!block) throw new Error(`正文里找不到「${quote}」`);
      return block;
    },
  };
}

const login = await web<{ csrfToken: string }>('POST', '/login', { username, password });
csrf = login.csrfToken;
const { space } = await web<{ space: { id: string } }>('POST', '/spaces', { name: 'Acme 官网' });
const { secret: key } = await web<{ secret: string }>('POST', `/spaces/${space.id}/keys`, { name: 'coding-agent' });

const pages: Record<string, string> = {};
for (const [file, plan] of PLAN) {
  const source = fs.readFileSync(path.join(pagesDir, file), 'utf8');
  const { page } = await agent<{ page: { id: string; slug: string; version: number } }>('POST', '/pages', key, source);
  pages[page.slug] = page.id;
  const doc = resolve(source);
  const answers = plan.draft ? doc.answers(plan.draft) : {};
  if (plan.draft) await web('PUT', `/pages/${page.id}/review/draft`, { version: page.version, answers, comment: '' });
  for (const a of plan.annotations ?? []) {
    const block = doc.block(a.quote);
    await web('POST', `/pages/${page.id}/annotations`, {
      version: page.version,
      anchor: { type: 'text', block: block.id, section: block.section, quote: { exact: a.quote, prefix: '', suffix: '' } },
      kind: a.kind,
      body: a.body,
    });
  }
  if (plan.submit) {
    await web('POST', `/pages/${page.id}/review/submit`, { version: page.version, verdict: plan.submit, answers, comment: plan.comment ?? '' });
  }
  if (plan.collect) await agent('GET', `/pages/${page.slug}/review`, key);
}

fs.writeFileSync(out, JSON.stringify({ spaceId: space.id, pages, cookie, key }, null, 2));
console.log(`示例数据已写入：空间 ${space.id}，${Object.keys(pages).length} 个页面`);
