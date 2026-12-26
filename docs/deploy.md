# 部署到一台只装了 Docker 的服务器

本文用 `deploy/deploy.sh` 把 Agent Briefing 部署到一台 Linux 服务器。下文的域名、主机和路径都是示例，换成你自己的：

| 占位符 | 示例 |
|---|---|
| 服务器 | `ubuntu@server.example.com` |
| 部署目录 | `/home/ubuntu/software/agent-briefing` |
| 对外域名 | `briefing.example.com` |
| 宿主机端口 | `3000`（只绑 `127.0.0.1`） |
| 容器名 | `agent-briefing`（镜像名相同，tag 是提交号） |

## 工作方式

```
开发机                                         服务器
──────                                         ──────
npm ci && npm run build
dist/ + Dockerfile + 运维脚本 ──tar | ssh──▶  $DEPLOY_DIR/build/<提交号>/
                                              remote-deploy.sh：
                                                docker build（只拉基础镜像 node:26-slim）
                                                停掉 agent-briefing，改名为 agent-briefing-prev
                                                起新的 agent-briefing（127.0.0.1:3000 → 8080）
                                                30 秒内 /healthz 返回这个提交号？
                                                  是：部署完成
                                                  否：删掉新容器，把 -prev 改回来并启动
```

- 服务端打包成不依赖原生模块的单个 JS 文件，前端是静态文件，所以开发机是 arm64、服务器是 x86_64 也没关系。
- 镜像按提交号打 tag，旧镜像都保留；当前容器和上一版容器（已停止）各留一个。
- 同一个部署目录的部署、回滚和每日备份共用 `$DEPLOY_DIR/.deploy.lock` 这把锁（flock）串行执行。上传也在锁里：先删掉服务器上同一提交的旧构建目录再解包，免得上次留下的文件被带进镜像，也不会删掉另一次还在进行的部署正在用的目录。

服务器上的目录：

```
/home/ubuntu/software/agent-briefing/
├── agent-briefing.env     环境文件：手工创建，权限 600，脚本只检查不读取
├── data/                  挂载到容器 /data：数据库文件和 backups/ 快照
├── build/<提交号>/         每次上传的构建目录，自动保留最近 5 个
├── bin/                   remote-deploy.sh、rollback.sh、backup.sh、lib.sh，每次部署成功后更新
├── deployment.json        当前版本、镜像、上一版、最后一次操作和时间
├── backup.log             每日快照的日志（cron 写入）
└── .deploy.lock           部署锁
```

## 准备

服务器：

- Linux（x86_64 或 arm64），装好 Docker，部署用的账号在 `docker` 组里（`sudo usermod -aG docker ubuntu`，重新登录生效）。
- 有 `bash`、`flock`（util-linux）、`tar`、`curl`，Ubuntu 和 Debian 默认都有。不需要 Node。
- 已经有一个反向代理负责 HTTPS，下文以 Caddy 为例。域名解析指向这台服务器。
- 拉不到 Docker Hub 时，准备一个镜像代理地址，部署时用 `NODE_IMAGE` 指定，例如 `mirror.example.com/library/node:26-slim`。

开发机：

- Node 26、npm、git、ssh、tar。
- 能用密钥免密 ssh 到服务器。脚本用 `BatchMode=yes`，不会提示输入密码或确认主机指纹，所以第一次先手工 `ssh ubuntu@server.example.com` 一次。

## 首次部署

### 1. 在服务器上建部署目录和环境文件

```bash
ssh ubuntu@server.example.com
mkdir -p /home/ubuntu/software/agent-briefing
cd /home/ubuntu/software/agent-briefing
(umask 077 && cat > agent-briefing.env) <<'EOF'
PUBLIC_URL=https://briefing.example.com
TRUST_PROXY=true
ADMIN_USERNAME=admin
ADMIN_PASSWORD=换成一个足够长的随机密码
EOF
chmod 600 agent-briefing.env
```

- 格式是 Docker 的 `--env-file`：每行 `KEY=value`，值不加引号（引号会原样成为值的一部分），不写行尾注释。
- `HOST`、`PORT`、`DATA_DIR`、`APP_COMMIT` 由部署脚本固定，写在这里也会被覆盖。
- `TRUST_PROXY=true`：请求都经过本机的 Caddy，不打开的话所有人在应用看来是同一个 IP，登录限速会互相影响。
- 变量的完整说明见 [README 的环境变量表](../README.md#环境变量)。
- 数据目录 `data/` 不用手工建，首次部署时脚本会创建，并把属主设成容器里的 node 用户（uid 1000）。

### 2. 加反向代理配置

在 Caddyfile 里加一段，然后重载 Caddy（例如 `sudo systemctl reload caddy`）：

```
briefing.example.com {
	reverse_proxy 127.0.0.1:3000
}
```

- 应用只监听服务器的 `127.0.0.1:3000`，外网访问只能经过 Caddy。
- 如果 Caddy 本身跑在容器里，它访问不到宿主机的 `127.0.0.1`，需要用 host 网络模式运行它。
- Agent 取批阅结果时一个请求最长挂 50 秒，换用其他反向代理时，超时不要低于 60 秒。

### 3. 在开发机上执行首次部署

在仓库根目录，工作区要干净（没有未提交的改动和未跟踪的文件）：

```bash
export DEPLOY_HOST=ubuntu@server.example.com
export DEPLOY_DIR=/home/ubuntu/software/agent-briefing
export APP_PORT=3000
# 可选：
# export SSH_KEY=~/.ssh/id_ed25519
# export NODE_IMAGE=mirror.example.com/library/node:26-slim
# export CONTAINER_NAME=agent-briefing
# export EXPECTED_COMMIT=<完整的 40 位提交号>   # 防止部署错提交：HEAD 不是它就停下
bash deploy/deploy.sh
```

| 变量 | 必填 | 说明 |
|---|---|---|
| `DEPLOY_HOST` | 是 | `user@host`，也可以是 `~/.ssh/config` 里的主机别名（需要非 22 端口时在那里配） |
| `DEPLOY_DIR` | 是 | 服务器上的部署目录：至少两级的绝对路径（不能是 `/`、`/home` 这类一级目录），每一级只含字母、数字和 `. _ -`，且不能以 `.` 开头 |
| `APP_PORT` | 是 | 服务器上绑定 `127.0.0.1` 的端口，和反向代理配置一致 |
| `SSH_KEY` | 否 | ssh 私钥路径，不设就用 ssh 的默认配置 |
| `NODE_IMAGE` | 否 | 服务器上构建用的基础镜像，默认 `node:26-slim` |
| `CONTAINER_NAME` | 否 | 容器名和镜像名，默认 `agent-briefing`；不能全是十六进制字符（例如 `cafe`），否则 docker 会把它当成容器 ID 前缀 |
| `EXPECTED_COMMIT` | 否 | 要部署的提交，默认当前 HEAD |

脚本最后打印容器状态和 `deployment.json`，以「部署成功」结束。

### 4. 验证并登录

```bash
curl -s https://briefing.example.com/healthz   # {"ok":true,"version":"<刚部署的提交号>"}
```

用 `ADMIN_USERNAME` 和 `ADMIN_PASSWORD` 登录。管理员建好以后，这两个变量不再起作用，可以从环境文件里删掉密码那一行（下次部署生效）。之后在「管理后台」（头像菜单里，地址 `/admin`）生成邀请码给其他人注册，或者处理别人在网站上提交的申请，见 [README 的「邀请其他人」](../README.md#4-邀请其他人)。

### 5. 安装每日快照

在服务器上执行 `crontab -e`，加一行（时间是服务器本地时间）：

```
17 3 * * * /home/ubuntu/software/agent-briefing/bin/backup.sh /home/ubuntu/software/agent-briefing agent-briefing 7 >> /home/ubuntu/software/agent-briefing/backup.log 2>&1
```

参数依次是部署目录、容器名、保留份数。它每天 03:17 在运行中的容器里执行 `node dist/server/cli.js backup --keep 7`：用 SQLite 的 `VACUUM INTO` 生成 `data/backups/agent-briefing-<UTC 时间>.db`，做一次 `PRAGMA quick_check`，然后只保留最新 7 份（只删除符合这个命名规则的文件）。备份期间服务照常读写。

- 备份和部署、回滚用同一把锁 `.deploy.lock`，不会被部署中途停容器打断。正在部署时最多等 10 分钟（环境变量 `BACKUP_LOCK_WAIT` 可改，单位秒），等不到就跳过这次备份、在日志里写明原因并以非 0 退出。
- cron 的 `PATH` 很短，脚本会自己在后面补上 `/usr/local/bin`、`/usr/bin`、`/bin`、`/snap/bin`。找不到 docker 或 docker 出错时，原始报错会写进 `backup.log`。
- 备份被意外中断时会留下 `agent-briefing-<UTC 时间>.db.partial` 临时文件；下一次备份会删掉超过一小时的这类残留。

先手工跑一次确认能用：

```bash
/home/ubuntu/software/agent-briefing/bin/backup.sh /home/ubuntu/software/agent-briefing agent-briefing 7
ls -l /home/ubuntu/software/agent-briefing/data/backups/
```

快照和数据库在同一台机器上，整机故障时会一起丢。建议定期把 `data/backups/` 复制到别处，例如在另一台机器上：

```bash
rsync -a ubuntu@server.example.com:/home/ubuntu/software/agent-briefing/data/backups/ ./agent-briefing-backups/
```

## 升级

提交并切到要上线的版本后，执行和首次部署相同的命令：

```bash
bash deploy/deploy.sh
```

新容器 30 秒内没有通过健康检查（起不来、反复重启、`/healthz` 返回的版本不是这次的提交号）时，脚本会打印新容器最近 40 行日志，删掉新容器，把旧容器改回原名并启动，然后以非 0 退出。`deployment.json` 的 `last_action` 是 `auto_rollback`，`last_failed_commit` 记录失败的提交。

### 升级到带看板的版本之前：查一下有没有写了 type: item、type: display 的旧页面

带看板的版本把 front matter 写了 `type: item`、`type: display` 的页面当成事项、展示页（活页）。上一版程序不认识这两个值，只给一条警告、按方案存进待处理。如果库里有这样的旧页面，升级后它会被认成活页：每次启动时被移出待处理，机主不能再批阅它；机主已经提交、Agent 还没取走的批阅，Agent 再取只会拿到 `"status":"live"`，那份结果就取不到了。

升级前在服务器上跑下面这条只读查询（以只读方式打开数据库，不改任何东西，旧版本正在运行时就可以跑），列出待处理、已批阅里当前版本没有选择题、front matter 写了这两种 type 的页面：

```bash
ssh ubuntu@server.example.com 'docker exec -i agent-briefing node -' <<'JS'
const { DatabaseSync } = require('node:sqlite');
const db = new DatabaseSync('/data/agent-briefing.db', { readOnly: true });
const rows = db.prepare(`
  SELECT p.id, p.slug, p.title, p.status, p.archived_at, v.version, substr(v.source_md, 1, 8192) AS head
  FROM pages p JOIN page_versions v ON v.page_id = p.id AND v.version = p.current_version
  WHERE p.status IN ('pending', 'reviewed') AND v.decision_count = 0`).all();
const hits = rows.filter((r) => {
  const fm = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(r.head);
  return fm && /^type[ \t]*:[ \t]*["']?(item|display)["']?[ \t]*(#.*)?$/m.test(fm[1]);
});
for (const r of hits) console.log([r.status, r.archived_at ? '已归档' : '未归档', r.slug ?? r.id, `第 ${r.version} 版`, r.title].join('\t'));
console.log(`共 ${hits.length} 个`);
JS
```

每行是状态（`pending` 待批阅、`reviewed` 机主已提交）、是否已归档、slug（没有时是页面 id）、版本和标题，最后一行是总数。输出「共 0 个」就可以直接升级。有的话先处理完再升级，处理完再查一次：

- `reviewed`：先让 Agent 用 `GET /api/v1/pages/<slug>/review` 取走结果（已归档的也能取）。
- `pending`：让 Agent 发一版去掉 `type: item` / `type: display` 的新版本（要它当汇报就写 `type: report`），升级后它照旧是方案或汇报；或者确认不需要了，在网站上归档。

### 本机中断或断网时，以服务器上的结果为准

真正替换容器的是服务器上的 `remote-deploy.sh`，本机只负责上传和显示输出。

- 本机按 Ctrl-C 或网络断开，服务器上的脚本收不到这个中断，会继续执行完：新版本通过健康检查就部署成功，没通过就自动回滚。本机这时一律显示失败，但实际结果可能是部署已经成功。
- 只有服务器上的脚本自己收到 SIGTERM 或 SIGINT（例如在服务器上 `kill` 它）时，才会在切换中途停下，并按 docker 里各容器的实际名字恢复旧容器和上一版容器。`kill -9` 无法拦截，可能需要按「排错」里的办法手工整理容器。

断开后到服务器上核对：

```bash
ssh ubuntu@server.example.com
pgrep -af remote-deploy.sh                                   # 还有输出说明部署仍在进行，等它结束
curl -s http://127.0.0.1:3000/healthz                        # 正在运行的版本
cat /home/ubuntu/software/agent-briefing/deployment.json     # current、previous、last_action、updated_at
docker ps -a --filter name=agent-briefing
```

`/healthz` 返回的 `version` 和 `deployment.json` 的 `current.commit` 都是这次的提交号、`last_action` 是 `deploy`，说明部署已经成功，不用重新部署。

### 数据库迁移

新版本启动时会自动执行数据库迁移。迁移前，应用会在数据目录里留一份快照 `data/agent-briefing.pre-v<版本>-<时间>.db`：先写成同名的 `.db.tmp`，用单独的连接做完整性检查（`quick_check`）、确认结构版本是迁移前的版本，通过后才改成正式文件名；没通过时删掉临时文件、不迁移，应用启动失败（部署脚本会自动回滚）。迁移只会往前做，回滚代码不会把数据库改回去：要回到迁移前的版本，先回滚代码，再按「从快照恢复」的步骤把这份快照恢复成 `data/agent-briefing.db`（迁移之后写入的数据会丢失）。

| 结构版本 | 内容 | 回滚到上一版程序 |
|---|---|---|
| 1 | 初始结构 | — |
| 2 | 邀请码（`invites` 加次数和邀请码列，`users` 记注册时用的邀请）、邀请申请表、站点设置表 | 只加了新表和新列，上一版程序可以直接在迁移后的库上运行（启动日志会提示库的结构版本更新），回滚只换容器、不用恢复快照。回滚期间新邀请码和申请功能不可用，上一版发出的邀请链接照常可用 |
| 3 | Agent 的回复和进展表（`agent_notes`） | 只加了一张新表，上一版程序可以直接在迁移后的库上运行（启动日志会提示库的结构版本更新），回滚只换容器、不用恢复快照。回滚期间看不到、也写不了回复和进展，Agent 发新版本时 front matter 的 `replies` 里写了回复总评（`{ comment: 2, reply: ... }`）会被上一版程序当成写错、整份拒收，去掉这几项就能发；再升级回来，之前写的都还在（回滚期间删掉的空间、用户、批注，对应的回复由外键一起删掉） |
| 4 | 按题提交的批次表（`review_batches`） | 只加了一张新表和一个索引，上一版程序可以直接在迁移后的库上运行（启动日志会提示库的结构版本更新），回滚只换容器、不用恢复快照。回滚期间交了一部分的页面在上一版眼里是普通的待批阅草稿：已交的题能改，Agent 取不到还没取走的批次（取结果是 pending，不会拿到错的结论），机主整页提交时 Agent 会把已交过的题再收到一次。回滚前可以在网页列表里看「待你决定」一列写「已交 x/y」的页面。再升级回来时，每次启动的补数把「整页已被取走的那一版」里没标取走的批次补标取走，不会再交一次 |
| 5 | 工作台的五张表（`dashboards`、`dashboard_parts`、`dashboard_items`、`dashboard_templates`、`dashboard_reads`） | 只加了五张新表和它们的索引，不动已有的表，上一版程序可以直接在迁移后的库上运行（启动日志会提示库的结构版本更新），回滚只换容器、不用恢复快照。回滚期间工作台打不开、Agent 也发不了快照，数据都还在库里，见「[回滚到没有工作台的版本](#回滚到没有工作台的版本)」 |

## 回滚

部署成功后，上一版容器以 `agent-briefing-prev` 的名字留着（已停止）。换回上一版：

```bash
ssh ubuntu@server.example.com \
  /home/ubuntu/software/agent-briefing/bin/rollback.sh /home/ubuntu/software/agent-briefing 3000 agent-briefing
```

- 回滚是对调：当前版本变成新的 `-prev`，再执行一次就换回来。
- 换回来的容器 30 秒内没通过健康检查时，脚本撤销这次回滚。
- 要回到更早的版本：在开发机上 `git checkout <提交号>`，再执行 `bash deploy/deploy.sh`（该提交里要有部署脚本）。服务器上已有这个提交的镜像时，构建几乎不花时间。
- 回滚只换代码，不动数据库。如果新版本做过数据库迁移，回滚到迁移前的版本时要用迁移前的快照恢复数据库，见上面的「数据库迁移」。

### 回滚到没有看板的版本

事项、展示页（看板）没有数据库迁移：它们是页面的两种新类型，类型和卡片字段都从每一版的 front matter 算，库里的状态存成「已被取走」。回滚到没有看板的上一版程序时，只换容器、不用恢复快照：

- 上一版没有看板，事项和展示页在「全部页面」和「已被取走」里显示成普通的方案（已被取走），不会进待处理队列和任何待处理计数；打开是一份没有选择题的方案，front matter 里的 `state`、`next` 这些字段不显示。机主在上一版里对它提交批阅也没关系，升级回来后照样放回看板。
- 回滚期间 Agent 照常能发事项、展示页：上一版把 `type: item` 当成不认识的类型、按方案收下（给一条 `ignored_field` 警告），新发的或者更新了的事项会出现在待处理里，机主可能在上一版里批它，Agent 的 `GET …/review` 也会像方案一样等结果。回滚期间可以先让 Agent 暂停更新事项和展示页。
- `GET /api/v1/board`、`status=live`、`type=item|display` 在上一版里不存在（404 或 400）。
- 再升级回来：每次启动时把待处理、已批阅里当前版本是事项、展示页的页面放回「已被取走」（启动日志会写放回了几个），它们回到看板、不再算待处理；回滚期间在上一版里给它们写的批阅和批注还在库里，但不再显示。回滚期间 Agent 发的事项版本照常算进历史版本。

### 回滚到没有盒子的版本

盒子（```` ```html-box ````、```` ```mermaid ````、```` ```echarts ````）没有数据库迁移，回滚只换容器：

- 上一版不认识这三种围栏块，按普通代码块显示源码；Agent 照常能发，只是收不到 `invalid_box`、`invalid_echarts` 警告。
- 上一版的页面 CSP 没有 `frame-src`，也没有 `/api/box/` 路由（返回 JSON 404）：缓存着新前端、还没刷新的页面里，盒子加载失败、显示「重新加载」，刷新拿到旧前端后变回代码块。
- 再升级回来不用做任何事。

### 回滚到没有工作台的版本

工作台的数据全在迁移 5 新加的五张表里，上一版程序不读也不写它们，别的功能照常。回滚只换容器、不用恢复快照：

- 回滚期间 `/s/<空间>/dashboard/…` 显示「页面不存在」，侧栏里没有工作台入口；`/api/v1/dashboards` 下的接口都是 404（错误码 `not_found`，不是 `dashboard_not_found`）。Agent 的定时任务会一直失败，可以先停掉，不停也不会写坏数据。
- 快照、历史动态、自定义视图的各版和每个人看到哪里都留在库里。回滚期间在上一版里删掉的空间、用户，对应的工作台数据由外键一起删掉。
- 再升级回来，工作台照原样显示，`revision` 接着原来的数。Agent 发下一份快照之前，页面顶部会提示内容可能过时；回滚期间发生的动态，要 Agent 在之后的快照里带上才有。

### 工作台快照加了可选字段的版本：升级和回滚

快照协议后来加了一批可选字段（原问题、理由、建议的变化、先后、最晚决定时间、父子交付物、在等谁）和「效果验证」一节。没有数据库迁移，`schema_version` 不变，网站和发快照的 Agent 谁先升级都行，升级、回滚都只换容器：

- 上一版照收这些字段、原样保存，只是不显示；升级以后直接就能看到，不用让 Agent 重发。旧快照在新版上照常显示。
- 升级不会让看过的内容重新标成「新」：账上记着是按哪版规则、记到哪一次的，对不上时先把上一份按现在的规则重记一遍再比。回滚过、又升级回来也一样。例外：换版本的那一刻某个来源正好取不到，取不到的条目在恢复时真的变了，也不标「新」（分不清是变了还是规则换了），之后再变照常标。
- 回滚期间，待决定的标题退回 `title`，父项和子项各算一件，效果验证不显示，等你定的不按发布方写的先后排。
- 回滚期间 Agent 又发了有变化的快照时，上一版会把写了这些字段的条目各标一次「新」（它算「实质变化」的字段不一样），点「都看过了」就好；再升级回来不会又标一次。上一版不认识效果验证，回滚期间它变了、新加了，换回来以后不标「新」。数据没有丢。

## 盒子（HTML Box）和 BOX_ORIGIN

页面里的盒子是一个 `<iframe sandbox="allow-scripts">`，加载 `GET /api/box/<令牌>/<块 id>` 返回的文档（隔离的三层保护见 [README 的安全设计](../README.md#安全设计)）。令牌用进程内的随机密钥签名，**重启或部署之后旧令牌全部失效**：开着的页面里还没加载的盒子会显示「重新加载」，点一下重新取令牌即可，不用做别的。

工作台的自定义视图用同一套地址（`GET /api/box/<令牌>/view`）、响应头和 `BOX_ORIGIN`，下面说的对它同样适用，不用另外配置；它的令牌由工作台页面取数时自动换新的。

盒子里用的 echarts、mermaid 是构建时从 `node_modules` 拷进 `dist/web/box-lib/` 的（约 6.6 MB），文件名带内容哈希（`echarts.<哈希>.min.js`），另有一份清单 `manifest.json`；随 `dist/` 一起进镜像，运行时不需要 `node_modules`。盒子模板用带哈希的地址；给 Agent 的固定地址 `/box-lib/echarts.min.js`、`/box-lib/mermaid.min.js` 返回同样的内容。

| 路径 | 说明 |
|---|---|
| `/api/box/*` | `Cache-Control: no-store`；自己的 CSP（`sandbox allow-scripts`、`default-src 'none'`、`frame-ancestors` 只有本站：`PUBLIC_URL` 的源，没设 `BOX_ORIGIN` 时再加 `'self'`），不带 `X-Frame-Options`；请求头 `Sec-Fetch-Dest` 不是 `iframe` 时 403 |
| `/box-lib/*` | 带哈希的文件 `public, max-age=31536000, immutable`（升级库之后文件名跟着变），固定地址和清单 `public, max-age=86400`；都带 `Cross-Origin-Resource-Policy: cross-origin`（盒子是不透明源，加载它们算跨源）；文件不存在时 404 |

反向代理不要改写这几个头，也不要给 `/api/box/*` 加缓存。盒子响应还带 `X-DNS-Prefetch-Control: off`。

盒子的地址里带着令牌（每个令牌只能取一个盒子，12 小时有效）。应用自己的错误日志会把令牌打码，但反向代理的访问日志会原样记下 `/api/box/<令牌>/<块 id>`：介意的话对 `/api/box/*` 关掉访问日志或打码（Caddy 用 `log_skip`，nginx 在对应的 `location` 里 `access_log off;`）。

**同一个域名下，盒子里的死循环会卡住整个页面。** Safari、Firefox 把同一个网站的 iframe 和页面放在同一个线程里，盒子里写个 `while (true) {}` 整页都会没有响应（读不到也带不走数据）。这个风险接受了；设了 `BOX_ORIGIN` 之后盒子在另一个网站上，浏览器会把它放到单独的进程里，可以缓解。

**BOX_ORIGIN（可选，默认不设）。** 不设时盒子和本站同源，靠上面三层保护。要让盒子跑在一个完全独立的网站上（再多一层：就算浏览器的沙箱出了漏洞，盒子也在另一个站点里），准备一个**另外注册的域名**（不要用本站的子域名），反向代理指到同一个应用，然后在环境文件里加：

```
BOX_ORIGIN=https://box.example.net
```

- 只写协议和域名（可以带端口），不能带路径，写错时应用启动失败（部署脚本会自动回滚）。
- 设了以后，页面从这个源加载盒子和 `/box-lib/`，页面 CSP 的 `frame-src` 只放行它，盒子 CSP 里的内置库地址也换成它；`frame-ancestors` 只写 `PUBLIC_URL` 的源（不再加 `'self'`：那时它指的是盒子源自己）。
- 应用按请求 `Host` 里的主机名分（转成小写、去掉结尾的点，不看端口）：盒子源的主机名上不论哪个端口都只有 `GET`、`HEAD` 的 `/api/box/*` 和 `/box-lib/*`，别的（入口页、登录、所有接口、`/healthz`）一律 404，在那里打不开网站、也登录不了；本站的主机上不再给 `/api/box/*`，盒子只从盒子源出。反向代理要原样转发 `Host`（Caddy 默认如此；nginx 加 `proxy_set_header Host $host;`），不然盒子会全部 404。
- 本站是 https 时它也必须是 https；主机名只能有字母、数字、连字符和点；不能和 `PUBLIC_URL` 的主机相同，也不能是它的子域名或上级域名（例如本站是 `briefing.example.com`，`box.briefing.example.com` 和 `example.com` 都不行）。不合格时应用启动失败。
- 改了 `BOX_ORIGIN` 要重新部署（重启容器）才生效；回滚时环境文件不变，上一版程序不认识这个变量，忽略它。
- 去掉它：删掉这一行重新部署，盒子回到同源。

## Service Worker：更新、回滚与应急

网站带一个 Service Worker（`/sw.js`），让添加到主屏幕的应用启动更快、断网时也能打开并显示离线状态。它只缓存应用外壳（入口 HTML）和带哈希的静态资源，接口返回的数据一律不缓存。

**更新怎么生效。** 打开页面时总是先请求服务器（网络优先，不设超时），部署之后下一次打开拿到的就是新版本；只有断网或服务器返回 502、503、504 时才用缓存的外壳。应用一直开着时，回到前台（最多每分钟一次）、恢复联网、在前台每 30 分钟各检查一次更新，发现新版本就在顶栏下方提示「有新版本」，点「刷新」即可。部署后旧页面再去取已经不存在的页面代码时，页面会自动重新加载（30 秒内最多一次）。

缓存相关的响应头都由应用自己发，反向代理不用另外配置，也不要给这些路径加更长的缓存：

| 路径 | `Cache-Control` |
|---|---|
| `/sw.js`、`/manifest.webmanifest`、入口 HTML（所有页面路由） | `no-cache` |
| `/assets/*`（文件名带哈希） | `public, max-age=31536000, immutable`；文件不存在时返回 404 |
| 其他静态文件（图标等） | `public, max-age=86400` |

**回滚到不带 Service Worker 的版本。** 带 Service Worker 的版本在入口 HTML 的响应上加 `X-Briefing-Sw: 1`。服务器换回不带 Service Worker 的旧版本后，设备下一次打开时照样先请求服务器、拿到旧版本；Service Worker 发现响应里没有这个头，就删掉自己的缓存并注销。应用一直开着的设备在下一次检查更新时发现同样的情况，注销后提示刷新。服务器上不用做额外操作。

**应急：让所有设备停用 Service Worker。** 用 `PWA=off` 构建并部署：

```bash
PWA=off bash deploy/deploy.sh    # 构建时不生成 dist/web/sw.js，入口 HTML 里不写构建号
```

这样的版本里 `/sw.js` 是一个「自毁」脚本：设备检查更新时装上它，它删掉缓存、注销自己，并让开着的页面重新加载，之后就是普通网页。问题解决后正常构建再部署，设备打开时会重新安装 Service Worker。

排查时看这几样：

```bash
curl -sI https://briefing.example.com/ | grep -i -e cache-control -e x-briefing-sw   # 入口 HTML：no-cache，带 Service Worker 的版本有 x-briefing-sw: 1
curl -sI https://briefing.example.com/sw.js | grep -i -e content-type -e cache-control
```

在浏览器开发者工具的 Application 面板里看 Service Workers 和 Cache Storage（缓存名是 `ab-shell-<构建号>`）；页面的构建号在入口 HTML 的 `<meta name="ab-build">` 里，Service Worker 只有和页面是同一次构建时才会静默接管。

## 从快照恢复

```bash
ssh ubuntu@server.example.com
cd /home/ubuntu/software/agent-briefing
ls data/backups/                                   # 选一个快照
docker stop agent-briefing
mkdir data/pre-restore-20261204                    # 当前的库先挪走留底，不直接删
mv data/agent-briefing.db* data/pre-restore-20261204/
cp data/backups/agent-briefing-20261204T031700Z.db data/agent-briefing.db
docker start agent-briefing
curl -s http://127.0.0.1:3000/healthz
```

- `mv` 那一行会把主库连同 `-wal`、`-shm` 文件一起挪走（停止时如果还有没合并的 WAL，留底的这份也是完整的）；不要把旧的 `-wal` 留在新库旁边。
- 部署账号不是 uid 1000 时，恢复后执行 `sudo chown 1000:1000 data/agent-briefing.db`，否则容器写不了库。
- 确认恢复无误后，再自己决定什么时候删 `data/pre-restore-*`。

## 已知事项

- 容器的环境变量里有环境文件的全部内容，包括 `ADMIN_PASSWORD`。当前容器和已停止的 `agent-briefing-prev` 都是这样，`docker` 组的成员用 `docker inspect` 就能看到。`docker` 组本来就等同 root，也能直接读环境文件，所以这和环境文件的 600 权限是同一个级别。首次登录后从环境文件删掉 `ADMIN_PASSWORD`，再部署两次之后，当前容器和 `-prev` 里就都没有了。

## 清理旧镜像

旧镜像不会自动删除。磁盘紧张时，保留当前和上一版（见 `deployment.json`），删掉其余的：

```bash
docker image ls agent-briefing
docker image rm agent-briefing:<不再需要的提交号>
```

## 排错

| 现象 | 原因和处理 |
|---|---|
| `缺少环境变量 DEPLOY_HOST`（或 `DEPLOY_DIR`、`APP_PORT`） | 在开发机上 export 这三个变量后再执行 |
| `工作区有未提交的改动或未跟踪的文件` | 先提交或清理；部署的永远是一个确定的提交 |
| `当前 HEAD 是 …，不是 EXPECTED_COMMIT=…` | 切到要部署的提交，或者去掉 `EXPECTED_COMMIT` |
| `Permission denied (publickey)`、`Host key verification failed` | 检查 `SSH_KEY`；第一次先手工 ssh 一次接受主机指纹 |
| `上传失败` | ssh 不通，或部署账号对 `DEPLOY_DIR` 没有写权限 |
| `连不上 Docker 守护进程` | 部署账号不在 `docker` 组里 |
| `环境文件不存在` / `环境文件权限是 644，应为 600` | 按首次部署第 1 步创建，`chmod 600` |
| `端口 127.0.0.1:3000 已被容器 … 占用` / `已被其他进程占用` | 换一个 `APP_PORT`（反向代理一起改），或者停掉占用它的服务 |
| `docker build` 拉 `node:26-slim` 超时 | 设 `NODE_IMAGE` 为镜像代理地址 |
| `另一次部署或回滚正在进行，等待锁` | 另一个部署还没结束；最多等 10 分钟 |
| `发现上次部署中断时留下的容器 agent-briefing-prev-old`（或回滚留下的 `agent-briefing-rollback`） | 极少见，脚本被强制杀掉时才会出现。用 `docker ps -a` 和 `deployment.json` 确认各容器的版本，保留需要的、删掉多余的，再重试 |
| 自动回滚，日志里是 `PUBLIC_URL 不是合法的 URL`、`ADMIN_PASSWORD 不合法` | 改环境文件后重新部署 |
| 自动回滚，日志里有 `unable to open database file`、`permission denied` | 数据目录不可写：`sudo chown 1000:1000 data` |
| 登录后马上又回到登录页 | 用和 `PUBLIC_URL` 相同的地址访问；https 站点的 cookie 带 `Secure`，经 http 访问时浏览器不会保存 |
| 所有人一起被登录限速 | 没设 `TRUST_PROXY=true` |
| 忘记密码（管理员或普通用户） | 在服务器上重置，见下文[「忘记密码」](#忘记密码) |
| Agent 的 `wait` 请求返回 502 或 504 | 反向代理的超时低于 50 秒 |
| 快照失败：`容器 agent-briefing 没有在运行` | 先看 `docker ps -a`、`docker logs agent-briefing` |
| 快照日志：`等了 600 秒仍拿不到部署锁……跳过这次备份` | 备份时正好在部署或回滚，下一次会照常执行；需要的话部署完手工补一次 |
| 快照日志：`docker 报错：…` | 后面是 docker 的原始报错，例如守护进程没启动、cron 用户不在 docker 组 |
| 本机显示部署失败，但不确定服务器上怎样了 | 见「升级」里的「本机中断或断网时，以服务器上的结果为准」 |

看状态的常用命令（在服务器上）：

```bash
cat /home/ubuntu/software/agent-briefing/deployment.json
docker ps -a --filter name=agent-briefing
docker logs --tail 100 agent-briefing
tail -n 20 /home/ubuntu/software/agent-briefing/backup.log
```

### 忘记密码

网页上没有找回密码的入口。管理员自己忘了，或者其他用户来找你，都在服务器上对运行中的容器执行（容器名不是 `agent-briefing` 时换成部署时的 `CONTAINER_NAME`；用户名不区分大小写）：

```bash
docker exec agent-briefing node dist/server/cli.js reset-password <用户名>
```

输出类似：

```
已重置 alice（普通用户）的密码。
临时密码（只显示这一次）：k7wm-3hqa-9xer-tb2n
已让这个用户的 2 个登录会话失效，所有设备都要重新登录。
用临时密码登录后，请到「用户设置」的「修改密码」里改成自己的密码。
```

- 临时密码是随机生成的 4 组、共 16 位小写字母和数字（不含 0、1、l、o），只在这一次的输出里显示：不写日志、不存文件，`docker logs` 里也没有，库里只存它的哈希。没抄下来就再执行一次，会换一个新的。
- 这个用户在所有设备上的登录立即失效。把临时密码交给对方，对方登录后在头像菜单的「用户设置」→「修改密码」里改成自己的密码。只换密码，不动这个用户的空间、页面和 API key，Agent 照常能用。
- 管理员和普通用户都这样处理。首次部署建的管理员，用户名就是当时的 `ADMIN_USERNAME`。用户已停用时照样重置，但输出会提醒「这个用户已停用，重置后仍不能登录」。
- 用户名不存在时以退出码 1 结束，提示「找不到用户名为 … 的用户」，到管理后台的「用户」列表里核对用户名。用户名以 `-` 开头时写成 `reset-password -- <用户名>`。
- 之前输错密码被登录限速（提示「登录尝试过于频繁」和要等几分钟）时，这个命令解除不了：限速记在运行中的服务进程里，等提示的时间过去再用临时密码登录。

## 在本机演练

`remote-deploy.sh` 只依赖 bash、Docker、flock 和 curl，可以在本机对一个临时目录完整跑一遍（macOS 没有 flock，可以用 `brew install flock` 安装）：

```bash
npm ci && npm run build
DIR=/tmp/agent-briefing-rehearsal
COMMIT=$(git rev-parse HEAD)
mkdir -p "$DIR/build/$COMMIT"
cp -R dist "$DIR/build/$COMMIT/dist"
cp deploy/Dockerfile.prebuilt "$DIR/build/$COMMIT/Dockerfile"
(umask 077 && printf 'PUBLIC_URL=http://localhost:18080\nADMIN_USERNAME=demo\nADMIN_PASSWORD=local-only-password\n' > "$DIR/agent-briefing.env")
bash deploy/remote-deploy.sh "$DIR" 18080 ab-rehearsal "$COMMIT" "$DIR/build/$COMMIT"
bash "$DIR/bin/rollback.sh" "$DIR" 18080 ab-rehearsal   # 有上一版时才能回滚
bash "$DIR/bin/backup.sh" "$DIR" ab-rehearsal 7
```

演练完删掉容器 `ab-rehearsal`、`ab-rehearsal-prev`，镜像 `ab-rehearsal:<提交号>` 和目录 `/tmp/agent-briefing-rehearsal`。

部署脚本还有一套不需要 Docker 的自动化测试，用假的 docker 和 curl 覆盖自动回滚、切换中途被信号打断、容器名误匹配、备份的锁等情况，CI 里也会跑：

```bash
bash deploy/test/run-tests.sh
```
