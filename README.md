# Agent Briefing

让 Agent 用网页向你汇报，你在页面上拍板。

## 是什么

一个主 Agent 管着一批任务时，它向人汇报靠的是一大段文字：背景、进展、结论和待决策的问题混在一起，人的答复也是一段文字，Agent 还得从里面猜每个问题的答案。

Agent Briefing 换了一种方式：

1. Agent 用 API key 调接口，把一份 Markdown 写的方案（背景、做了什么、需要你决定的选择题、它的推荐）生成成网页，再把链接发给你。
2. 你在页面上选选项、写批注，最后点「同意」「要求修改」或「否决」提交。
3. Agent 自己来取批阅结果，按你的决定继续做；要改就发布新版本，你再批一次。

网站是被动的：不推送、不发通知、不唤醒 Agent，Agent 只靠 HTTP API 和站点自带的说明文档就能用起来。

```
  Agent ──(1) 建页面──▶ Agent Briefing ──(2) 链接──▶ 你
    ▲                        │                       │
    └──(4) 取回结论和批注────┴◀──(3) 选择、批注、提交─┘
```

## 功能

- 多用户：管理员发邀请链接注册；每个用户可以建多个空间，空间里用目录组织页面。
- 页面：Markdown 正文加 ```` ```decision ```` 选择题（单选、多选、填空）；同一页面可以发布多个版本，旧版本只读。
- 批阅：逐题作答（每题可加备注），对整段或选中的原文写批注，再写一段总评；草稿保存在服务端；三种结论，提交后在 Agent 取走之前还能修改。
- Agent API：建页面（支持 `dry_run` 只校验）、发布新版本、查状态、取批阅结果（`wait` 最多等 50 秒）、列目录和页面、取原文、归档；错误带行号、修改提示和说明文档链接，每个响应都带 `next` 说明下一步。
- 自带说明：`/agent-guide.md`（给 Agent 读的完整说明）、`/llms.txt`、`/openapi.json`。
- API key：属于空间，只在新建时显示一次，可以随时吊销。
- 运维：一个 Docker 镜像，数据是一个 SQLite 文件；自带每日快照、部署和回滚脚本。

## 截图

（待补）

## 快速开始

需要 Docker。在仓库根目录：

```bash
docker build --build-arg APP_COMMIT=$(git rev-parse HEAD) -t agent-briefing .

docker run -d --name agent-briefing \
  -p 127.0.0.1:8080:8080 \
  -v agent-briefing-data:/data \
  -e PUBLIC_URL=http://localhost:8080 \
  -e ADMIN_USERNAME=admin \
  -e ADMIN_PASSWORD='至少 8 个字符的密码' \
  agent-briefing

curl -s http://localhost:8080/healthz   # {"ok":true,"version":"<提交号>"}
```

然后打开 <http://localhost:8080> 登录。

- 数据（数据库和快照）都在容器的 `/data` 里。上面用的是 Docker 命名卷；改用宿主机目录时（例如 `-v /srv/agent-briefing/data:/data`），先把目录属主改成容器里的 node 用户：`sudo chown 1000:1000 /srv/agent-briefing/data`。
- 服务器拉不到 Docker Hub 时，构建时加 `--build-arg NODE_IMAGE=<镜像代理>/library/node:26-slim`。

### 环境变量

以 [src/server/config.ts](src/server/config.ts) 为准。镜像里已经设好 `HOST`、`PORT`、`DATA_DIR`，一般只需要设前四个。

| 变量 | 说明 | 默认值 |
|---|---|---|
| `PUBLIC_URL` | 对外访问地址，不带结尾斜杠，例如 `https://briefing.example.com`。页面链接、邀请链接和说明文档里的地址都用它 | `http://localhost:<PORT>` |
| `ADMIN_USERNAME` | 库里还没有任何用户时（首次启动），用它和 `ADMIN_PASSWORD` 创建管理员。用户名为 3–32 位字母、数字、`_`、`.`、`-` | 无 |
| `ADMIN_PASSWORD` | 管理员初始密码，至少 8 个字符。已有用户后再改它不会生效，可以从环境里删掉 | 无 |
| `TRUST_PROXY` | 把 `X-Forwarded-For` 的最右一段当作客户端 IP（登录限速按它算）。前面有自己的反向代理、并且端口只对代理开放时设为 `true` | `false` |
| `COOKIE_SECURE` | 会话 cookie 是否带 `Secure`（同时使用 `__Host-` 前缀） | `PUBLIC_URL` 是 https 时为 `true` |
| `PORT` | 监听端口 | 镜像里 `8080`，本机开发 `8787` |
| `HOST` | 监听地址 | 镜像里 `0.0.0.0`，本机开发 `127.0.0.1` |
| `DATA_DIR` | 数据目录 | 镜像里 `/data`，本机开发 `./data` |
| `DB_PATH` | 数据库文件 | `$DATA_DIR/agent-briefing.db` |
| `APP_COMMIT` | 当前版本，`/healthz` 返回它。构建镜像时用 `--build-arg APP_COMMIT=<提交号>` 写入 | `dev` |
| `WEB_DIST_DIR` | 前端构建产物目录，一般不用改 | `dist/web` |

## 首次登录与邀请用户

1. 首次启动时设好 `ADMIN_USERNAME` 和 `ADMIN_PASSWORD`，容器日志里会出现「已创建管理员 admin。」。
2. 用这个账号登录 `PUBLIC_URL`。
3. 在「账号」页（`/account`）生成邀请链接，发给要用的人。链接 7 天内有效，只能注册一次，可以撤销。

网站不开放注册，没有邀请链接的人进不来。

## 让 Agent 用起来

1. 新建一个空间，进入「空间设置 → API key」，新建一个 key。key 只显示这一次。
2. 弹窗里有一段「交给 Agent 的说明」，复制后发给 Agent。内容类似：
   ```
   你可以用 Agent Briefing 把需要我批阅的方案做成网页。
   地址：https://briefing.example.com
   API key：abk_...
   （放进环境变量 BRIEFING_KEY，不要写进代码仓库）
   先读使用说明：curl -s https://briefing.example.com/agent-guide.md
   ```
3. Agent 读完 `/agent-guide.md` 就知道怎么建页面、把链接发给你、等你批阅、取结果和发新版本。你批完后，页面上有「复制给 Agent 的提示」，贴回和 Agent 的对话即可。

下面是最小的手工流程，方便你自己试一遍：

````bash
B=https://briefing.example.com
AUTH="Authorization: Bearer $BRIEFING_KEY"

cat > plan.md <<'EOF'
---
title: 升级 Node 到 26
summary: 把服务的运行时从 Node 24 升到 26，需要你定什么时候升级。
slug: node-26-upgrade
path: /运维
---

## 背景
Node 24 明年进入维护期，测试已经在 Node 26 上跑通。

## 需要你决定
```decision
id: when
question: 什么时候升级？
type: single
options: [今晚, 周末]
recommended: 周末
reason: 周末流量低，出问题有时间回滚。
```
EOF

# 1. 建页面（先加 ?dry_run=true 可以只校验不保存）。把返回的 page.url 发给批阅的人
curl -sS -X POST "$B/api/v1/pages" -H "$AUTH" -H "Content-Type: text/markdown" --data-binary @plan.md

# 2. 取批阅结果：最多等 50 秒；还没批完会返回 "status":"pending"，再调一次即可
curl -sS "$B/api/v1/pages/node-26-upgrade/review?wait=50" -H "$AUTH"

# 3. 按批注改好 plan.md 后，用同一个 slug 发布新版本
curl -sS -X PUT "$B/api/v1/pages/node-26-upgrade" -H "$AUTH" -H "Content-Type: text/markdown" --data-binary @plan.md
````

## 自己部署

推荐的方式：一台装了 Docker 的服务器，应用容器的端口只绑 `127.0.0.1`，由服务器上的反向代理负责 HTTPS 和转发。

- 反向代理（Caddy 示例，会自动申请证书）：
  ```
  briefing.example.com {
  	reverse_proxy 127.0.0.1:3000
  }
  ```
  Agent 取结果时一个请求最长挂 50 秒，反向代理的超时不要低于 60 秒（Caddy 和 nginx 的默认值都满足）。
- 环境文件里设 `PUBLIC_URL=https://briefing.example.com` 和 `TRUST_PROXY=true`。
- `deploy/deploy.sh` 在开发机上构建，把产物上传到服务器后构建镜像、替换容器；新版本 30 秒内没通过 `/healthz` 检查会自动回滚到旧容器。
- `deploy/rollback.sh` 手动换回上一版，`deploy/backup.sh` 配合 cron 每天生成一份 SQLite 快照，保留最新 7 份。

完整步骤（首次部署、升级、回滚、快照与恢复、排错）见 [docs/deploy.md](docs/deploy.md)。

## 开发

需要 Node 26（见 `.node-version`）。

```bash
npm ci
ADMIN_USERNAME=admin ADMIN_PASSWORD=dev-password npm run dev:server   # 后端，http://127.0.0.1:8787，数据在 ./data
npm run dev:web     # 前端，http://localhost:5173，接口转发到 8787
npm test            # 测试
npm run check       # 类型检查 + 测试 + 构建
```

`npm run build` 把前端打到 `dist/web`，服务端打成 `dist/server/main.js` 和 `dist/server/cli.js` 两个单文件，运行时不需要 `node_modules`。

## 安全设计要点

- 两套鉴权分开：Agent API（`/api/v1`）只认 `Authorization: Bearer` key，不读 cookie；网页接口只认会话 cookie（`HttpOnly`、`SameSite=Lax`，https 下带 `Secure` 和 `__Host-` 前缀），写请求还要带 CSRF token。泄露的 key 不能冒充用户提交批阅或新建 key。
- 严格的 CSP：`script-src 'self'`、`style-src 'self'`、`img-src 'self' data:`、`frame-ancestors 'none'`，并开启 Trusted Types。
- 密码用 argon2id 哈希（Node 内置实现），登录失败按用户名和 IP 限速。
- API key、会话令牌、邀请令牌在库里只存 SHA-256 哈希；key 原文只在新建时显示一次。
- Agent 提交的所有内容（标题、正文、选项、批注）都按纯文本或 React 元素渲染，不经过 `innerHTML`；Markdown 里的原始 HTML 直接丢弃，外链图片不加载。
- 访问不属于自己的空间、页面或 key，返回和「不存在」相同的 404。
- 容器以非 root 用户运行；部署脚本只把端口绑在 `127.0.0.1`。

## License

[MIT](LICENSE)
