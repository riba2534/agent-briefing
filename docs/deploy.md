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
- 同一个部署目录的部署和回滚用 `flock $DEPLOY_DIR/.deploy.lock` 串行执行。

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
| `DEPLOY_DIR` | 是 | 服务器上的部署目录，绝对路径 |
| `APP_PORT` | 是 | 服务器上绑定 `127.0.0.1` 的端口，和反向代理配置一致 |
| `SSH_KEY` | 否 | ssh 私钥路径，不设就用 ssh 的默认配置 |
| `NODE_IMAGE` | 否 | 服务器上构建用的基础镜像，默认 `node:26-slim` |
| `CONTAINER_NAME` | 否 | 容器名和镜像名，默认 `agent-briefing` |
| `EXPECTED_COMMIT` | 否 | 要部署的提交，默认当前 HEAD |

脚本最后打印容器状态和 `deployment.json`，以「部署成功」结束。

### 4. 验证并登录

```bash
curl -s https://briefing.example.com/healthz   # {"ok":true,"version":"<刚部署的提交号>"}
```

用 `ADMIN_USERNAME` 和 `ADMIN_PASSWORD` 登录。管理员建好以后，这两个变量不再起作用，可以从环境文件里删掉密码那一行（下次部署生效）。之后在「账号」页生成邀请链接给其他人注册。

### 5. 安装每日快照

在服务器上执行 `crontab -e`，加一行（时间是服务器本地时间）：

```
17 3 * * * /home/ubuntu/software/agent-briefing/bin/backup.sh agent-briefing 7 >> /home/ubuntu/software/agent-briefing/backup.log 2>&1
```

它每天 03:17 在运行中的容器里执行 `node dist/server/cli.js backup --keep 7`：用 SQLite 的 `VACUUM INTO` 生成 `data/backups/agent-briefing-<UTC 时间>.db`，做一次 `PRAGMA quick_check`，然后只保留最新 7 份（只删除符合这个命名规则的文件）。备份期间服务照常读写。

先手工跑一次确认能用：

```bash
/home/ubuntu/software/agent-briefing/bin/backup.sh agent-briefing 7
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

新容器 30 秒内没有通过健康检查（起不来、反复重启、`/healthz` 返回的版本不是这次的提交号）时，脚本会打印新容器最近 40 行日志，删掉新容器，把旧容器改回原名并启动，然后以非 0 退出。部署过程中脚本被中断（Ctrl-C、ssh 断开）时也会恢复旧容器。`deployment.json` 的 `last_action` 是 `auto_rollback`，`last_failed_commit` 记录失败的提交。

## 回滚

部署成功后，上一版容器以 `agent-briefing-prev` 的名字留着（已停止）。换回上一版：

```bash
ssh ubuntu@server.example.com \
  /home/ubuntu/software/agent-briefing/bin/rollback.sh /home/ubuntu/software/agent-briefing 3000 agent-briefing
```

- 回滚是对调：当前版本变成新的 `-prev`，再执行一次就换回来。
- 换回来的容器 30 秒内没通过健康检查时，脚本撤销这次回滚。
- 要回到更早的版本：在开发机上 `git checkout <提交号>`，再执行 `bash deploy/deploy.sh`（该提交里要有部署脚本）。服务器上已有这个提交的镜像时，构建几乎不花时间。
- 回滚只换代码，不动数据库。数据库迁移只会往前加；如果新版本做过迁移，回滚前确认旧代码能读新结构，否则从快照恢复。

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
| Agent 的 `wait` 请求返回 502 或 504 | 反向代理的超时低于 50 秒 |
| 快照失败：`容器 agent-briefing 没有在运行` | 先看 `docker ps -a`、`docker logs agent-briefing` |

看状态的常用命令（在服务器上）：

```bash
cat /home/ubuntu/software/agent-briefing/deployment.json
docker ps -a --filter name=agent-briefing
docker logs --tail 100 agent-briefing
tail -n 20 /home/ubuntu/software/agent-briefing/backup.log
```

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
bash "$DIR/bin/backup.sh" ab-rehearsal 7
```

演练完删掉容器 `ab-rehearsal`、`ab-rehearsal-prev`，镜像 `ab-rehearsal:<提交号>` 和目录 `/tmp/agent-briefing-rehearsal`。
