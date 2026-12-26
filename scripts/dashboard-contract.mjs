/**
 * 在本机走一遍工作台快照的协议：临时起一个服务（数据放临时目录，只听 127.0.0.1，跑完删掉），
 * 自己建管理员、空间和 key，从第一次 404 到发布、重试、冲突、权限逐步核对，每步一行「通过」或「失败」。
 *
 *   node scripts/dashboard-contract.mjs [快照.json]
 *
 * 快照.json 可以是完整的 PUT 请求体，也可以只是 data；不写时用 src/shared/dashboard/fixture.ts 的示例。
 * 完整请求体里的 expected_revision 不用：临时服务是空的，从 0 开始。
 * KEEP=1：跑完不退出，打印地址、登录账号和 key，方便打开页面看（先 npm run build:web）；按 Ctrl-C 结束并清理。
 * PORT=<端口>：用固定端口；不写时用一个空闲的。
 */
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { FULL_SNAPSHOT } from '../src/shared/dashboard/fixture.ts';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const file = process.argv[2];
const keep = process.env.KEEP === '1';

/** 快照文件：有 data 就是完整的请求体。 */
function loadSnapshot() {
  if (!file) return { data: FULL_SNAPSHOT };
  const json = JSON.parse(fs.readFileSync(file, 'utf8'));
  return json && typeof json === 'object' && 'data' in json ? json : { data: json };
}

/** 协议里写的内容哈希：键名排序的紧凑 JSON 的 SHA-256。这里自己算一遍，不用服务端的代码。 */
function contentHash(data) {
  const sorted = (v) =>
    Array.isArray(v)
      ? `[${v.map(sorted).join(',')}]`
      : v && typeof v === 'object'
        ? `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${sorted(v[k])}`).join(',')}}`
        : JSON.stringify(v);
  return createHash('sha256').update(sorted(data)).digest('hex');
}

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });
}

const { data, checked_at: fileCheckedAt } = loadSnapshot();
const port = Number(process.env.PORT) || (await freePort());
const base = `http://127.0.0.1:${port}`;
const admin = { username: 'demo', password: randomBytes(9).toString('base64url') };
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dashboard-contract-'));

// 环境变量只给这几个：外面的 DB_PATH、BOX_ORIGIN 之类带进来会连到别的库
const server = spawn(process.execPath, ['--import', 'tsx', 'src/server/main.ts'], {
  cwd: root,
  env: {
    PATH: process.env.PATH,
    HOME: process.env.HOME,
    TMPDIR: os.tmpdir(),
    HOST: '127.0.0.1',
    PORT: String(port),
    PUBLIC_URL: base,
    DATA_DIR: dir,
    WEB_DIST_DIR: path.join(root, 'dist/web'),
    ADMIN_USERNAME: admin.username,
    ADMIN_PASSWORD: admin.password,
  },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let failed = 0;
let log = '';
for (const s of [server.stdout, server.stderr]) s.on('data', (d) => (log += d));
const exited = new Promise((resolve) => server.once('exit', resolve));

async function finish(code) {
  server.kill();
  await exited;
  fs.rmSync(dir, { recursive: true, force: true });
  process.exit(code);
}
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => void finish(keep && failed === 0 ? 0 : 1));

async function waitUntilUp() {
  const deadline = Date.now() + 20_000;
  for (;;) {
    if (server.exitCode !== null || Date.now() > deadline) throw new Error(`服务没有起来：\n${log}`);
    const ok = await fetch(`${base}/healthz`).then((r) => r.ok, () => false);
    if (ok) return;
    await new Promise((r) => setTimeout(r, 100));
  }
}

async function send(method, url, headers, body) {
  const res = await fetch(base + url, {
    method,
    headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: await res.json(), headers: res.headers };
}

/** 登录后建两个空间，各要一个 key。 */
async function prepare() {
  const login = await send('POST', '/api/web/login', {}, admin);
  if (login.status !== 200) throw new Error(`登录失败：${JSON.stringify(login.body)}`);
  const auth = { cookie: login.headers.getSetCookie().map((c) => c.split(';')[0]).join('; '), 'x-csrf-token': login.body.csrfToken };
  const make = async (name) => {
    const { space } = (await send('POST', '/api/web/spaces', auth, { name })).body;
    return { space, key: (await send('POST', `/api/web/spaces/${space.id}/keys`, auth, { name: 'contract' })).body.secret };
  };
  return { mine: await make('示例空间'), other: await make('另一个空间') };
}

const SNAPSHOT = '/api/v1/dashboards/work-progress/snapshot';
const bearer = (key) => (key ? { authorization: `Bearer ${key}` } : {});
const read = (key) => send('GET', SNAPSHOT, bearer(key));

async function step(name, fn) {
  try {
    await fn();
    console.log(`通过  ${name}`);
    return true;
  } catch (err) {
    failed++;
    console.log(`失败  ${name}\n      ${String(err?.message ?? err).split('\n').join('\n      ')}`);
    return false;
  }
}

/** 核对响应的状态和字段；对不上时列出是哪几项，以及服务端报的错误。 */
function check(res, status, fields = {}) {
  const got = { ...res.body, status: res.status };
  const wrong = Object.entries({ status, ...fields }).filter(([k, v]) => !isDeepStrictEqual(got[k], v));
  if (wrong.length === 0) return;
  const short = (v) => (JSON.stringify(v) ?? '没有').slice(0, 200);
  const errors = (res.body.errors ?? []).map((e) => `${e.code}：${e.message}${e.hint ? `（${e.hint}）` : ''}`);
  throw new Error([...wrong.map(([k, v]) => `${k} 应该是 ${short(v)}，实际是 ${short(got[k])}`), ...errors].join('\n'));
}

async function run({ mine, other }) {
  const put = (expected_revision, checked_at, body, query = '', key = mine.key) => send('PUT', SNAPSHOT + query, bearer(key), { expected_revision, checked_at, data: body });
  // 各步的检查时间从快照自己的往后排；没写的（写错的由 dry_run 那步报出来）从 10 分钟前开始
  const start = Date.parse(fileCheckedAt) || Date.now() - 600_000;
  const at = (minutes) => new Date(start + minutes * 60_000).toISOString();
  const content_hash = contentHash(data);
  const changed = { ...data, contract_check: '改过一次' };
  let first;

  await step('还没有快照时读到 404', async () => check(await read(mine.key), 404));
  const valid = await step('dry_run 校验通过，什么都不写', async () => {
    check(await put(0, fileCheckedAt ?? at(0), data, '?dry_run=true'), 200, { dry_run: true, revision: 1, content_hash });
    check(await read(mine.key), 404);
  });
  if (!valid) return console.log('这份快照发不出去，后面的步骤没有跑');
  await step('发布', async () => {
    const r = await put(0, at(0), data);
    check(r, 200, { revision: 1, changed: true, content_hash, checked_at: at(0) });
    first = r.body;
    for (const w of r.body.warnings) console.log(`      提醒：${w.message}`);
  });
  await step('读回一致', async () => check(await read(mine.key), 200, { revision: 1, content_hash, data, updated_at: first.updated_at }));
  await step('同样的内容重试，不产生新的 revision', async () => check(await put(0, at(0), data), 200, { revision: 1, changed: false, updated_at: first.updated_at }));
  await step('内容没变，只更新检查时间', async () => {
    check(await put(1, at(1), data), 200, { revision: 1, changed: false, checked_at: at(1), updated_at: first.updated_at });
    check(await read(mine.key), 200, { revision: 1, checked_at: at(1), updated_at: first.updated_at });
  });
  await step('内容变了，revision 加一', async () => check(await put(1, at(2), changed), 200, { revision: 2, changed: true, checked_at: at(2), content_hash: contentHash(changed) }));
  await step('用旧的 revision 发，409 并带上现在的', async () => {
    const { status, body } = await put(1, at(3), data);
    check({ status, body: { ...body, code: body.error?.code, now: body.current?.revision } }, 409, { code: 'revision_conflict', now: 2 });
  });
  await step('检查时间倒退，409', async () => {
    const { status, body } = await put(2, at(1), data);
    check({ status, body: { ...body, code: body.error?.code, now: body.current?.checked_at } }, 409, { code: 'checked_at_regressed', now: at(2) });
  });
  await step('不带 key，401', async () => {
    check(await read(null), 401);
    check(await put(2, at(3), data, '', null), 401);
  });
  await step('别的空间的 key 看不到', async () => {
    check(await read(other.key), 404);
    check(await send('GET', '/api/v1/dashboards', bearer(other.key)), 200, { dashboards: [] });
  });
  await step('冲突和没权限的请求都没有改动内容', async () => check(await read(mine.key), 200, { revision: 2, checked_at: at(2), data: changed }));
}

try {
  await waitUntilUp();
  const actors = await prepare();
  await run(actors);
  console.log(failed === 0 ? '全部通过' : `${failed} 步失败`);
  if (keep) {
    console.log(`\n页面  ${base}/s/${actors.mine.space.id}/dashboard/work-progress\n登录  ${admin.username} / ${admin.password}\nkey   ${actors.mine.key}\n按 Ctrl-C 结束并清理`);
    if (!fs.existsSync(path.join(root, 'dist/web/index.html'))) console.log('页面还没构建，先运行 npm run build:web 再重跑');
    await exited;
  }
} catch (err) {
  failed++;
  console.error(err instanceof Error ? err.message : err);
}
await finish(failed === 0 ? 0 : 1);
