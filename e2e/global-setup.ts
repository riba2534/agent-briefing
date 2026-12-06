/** 跑检查前登录一次管理员，会话通过环境变量交给各个 worker。 */
export default async function globalSetup(): Promise<void> {
  const base = process.env.E2E_BASE_URL!;
  const hz = (await (await fetch(`${base}/healthz`)).json()) as { version?: string };
  if (hz.version !== process.env.E2E_COMMIT) throw new Error(`${base} 上的服务不是这次起的（版本 ${hz.version}）`);
  const res = await fetch(`${base}/api/web/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: process.env.E2E_ADMIN_USERNAME, password: process.env.E2E_ADMIN_PASSWORD }),
  });
  if (!res.ok) throw new Error(`登录失败：${res.status} ${await res.text()}`);
  const cookie = (res.headers.get('set-cookie') ?? '').split(';')[0]!;
  const { csrfToken } = (await res.json()) as { csrfToken: string };
  process.env.E2E_SESSION = JSON.stringify({ cookie, csrf: csrfToken });
}
