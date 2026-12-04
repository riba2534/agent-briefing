#!/usr/bin/env bash
# 在开发机上执行：本机构建 → 把 dist/ 和 Dockerfile 打包上传到服务器 → 在服务器上执行 remote-deploy.sh。
# 服务器只需要 Docker；首次部署前要做的准备见 docs/deploy.md。
#
#   DEPLOY_HOST=ubuntu@server.example.com \
#   DEPLOY_DIR=/home/ubuntu/software/agent-briefing \
#   APP_PORT=3000 \
#   bash deploy/deploy.sh
#
# 环境变量：
#   DEPLOY_HOST      必填，user@host（也可以是 ~/.ssh/config 里的别名）
#   DEPLOY_DIR       必填，服务器上的部署目录（绝对路径）
#   APP_PORT         必填，服务器上绑定 127.0.0.1 的端口
#   SSH_KEY          可选，ssh 私钥路径
#   NODE_IMAGE       可选，服务器上构建用的基础镜像，默认 node:26-slim
#   CONTAINER_NAME   可选，默认 agent-briefing
#   EXPECTED_COMMIT  可选，要部署的完整提交号，默认当前 HEAD；HEAD 不是它就不部署
set -euo pipefail

log() { printf '[deploy %s] %s\n' "$(date +%H:%M:%S)" "$*"; }
die() {
  printf '[deploy] 错误：%s\n' "$*" >&2
  exit 1
}

SCRIPT_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
REPO_DIR=$(cd "$SCRIPT_DIR/.." && pwd)

DEPLOY_HOST=${DEPLOY_HOST:-}
DEPLOY_DIR=${DEPLOY_DIR:-}
APP_PORT=${APP_PORT:-}
SSH_KEY=${SSH_KEY:-}
NODE_IMAGE=${NODE_IMAGE:-node:26-slim}
CONTAINER_NAME=${CONTAINER_NAME:-agent-briefing}
EXPECTED_COMMIT=${EXPECTED_COMMIT:-}

# ---- 检查参数（这些值会拼进远端命令，只放行安全字符） ----

[[ -n $DEPLOY_HOST ]] || die "缺少环境变量 DEPLOY_HOST，例如 DEPLOY_HOST=ubuntu@server.example.com"
[[ -n $DEPLOY_DIR ]] || die "缺少环境变量 DEPLOY_DIR，例如 DEPLOY_DIR=/home/ubuntu/software/agent-briefing"
[[ -n $APP_PORT ]] || die "缺少环境变量 APP_PORT，例如 APP_PORT=3000"

if [[ ! $DEPLOY_HOST =~ ^([A-Za-z0-9._][A-Za-z0-9._-]*@)?[A-Za-z0-9._][A-Za-z0-9._-]*$ ]]; then
  die "DEPLOY_HOST 应为 user@host 或 ssh 配置里的主机别名：$DEPLOY_HOST"
fi
if [[ ! $DEPLOY_DIR =~ ^/[A-Za-z0-9._/-]+$ || $DEPLOY_DIR == *..* || $DEPLOY_DIR == *//* ]]; then
  die "DEPLOY_DIR 必须是只含字母、数字和 . _ - / 的绝对路径，且不能是 /：$DEPLOY_DIR"
fi
DEPLOY_DIR=${DEPLOY_DIR%/}
if [[ ! $APP_PORT =~ ^[0-9]{1,5}$ ]] || ((10#$APP_PORT < 1 || 10#$APP_PORT > 65535)); then
  die "APP_PORT 必须是 1–65535 的整数：$APP_PORT"
fi
[[ $CONTAINER_NAME =~ ^[a-z0-9][a-z0-9_.-]{0,62}$ ]] ||
  die "CONTAINER_NAME 只能用小写字母、数字和 . _ -，并以字母或数字开头：$CONTAINER_NAME"
[[ $NODE_IMAGE =~ ^[A-Za-z0-9][A-Za-z0-9._/:@-]*$ ]] || die "NODE_IMAGE 不合法：$NODE_IMAGE"
if [[ -n $SSH_KEY && ! -f $SSH_KEY ]]; then
  die "SSH_KEY 指向的文件不存在：$SSH_KEY"
fi

for cmd in git node npm ssh tar; do
  command -v "$cmd" >/dev/null 2>&1 || die "本机找不到命令 $cmd"
done

# ---- 确认要部署的提交 ----

cd "$REPO_DIR"
git rev-parse --is-inside-work-tree >/dev/null 2>&1 || die "$REPO_DIR 不是 git 仓库"
if [[ -n $(git status --porcelain) ]]; then
  git status --short >&2
  die "工作区有未提交的改动或未跟踪的文件，提交或清理后再部署"
fi
COMMIT=$(git rev-parse HEAD)
if [[ -n $EXPECTED_COMMIT ]]; then
  [[ $EXPECTED_COMMIT =~ ^[0-9a-f]{40}$ ]] || die "EXPECTED_COMMIT 必须是完整的 40 位提交号：$EXPECTED_COMMIT"
  [[ $EXPECTED_COMMIT == "$COMMIT" ]] || die "当前 HEAD 是 ${COMMIT}，不是 EXPECTED_COMMIT=$EXPECTED_COMMIT"
fi
log "部署提交 ${COMMIT}（$(git log -1 --format=%s)）到 $DEPLOY_HOST:$DEPLOY_DIR"

# ---- 本机构建 ----

log "npm ci"
npm ci --no-audit --no-fund
log "npm run build"
npm run build
for f in dist/server/main.js dist/server/cli.js dist/web/index.html; do
  [[ -f $f ]] || die "构建产物缺少 $f"
done

# ---- 打包：dist/、Dockerfile、服务器上用的脚本 ----

STAGE=$(mktemp -d "${TMPDIR:-/tmp}/agent-briefing-deploy.XXXXXX")
cleanup() {
  if [[ -n ${STAGE:-} && -d $STAGE && $STAGE == */agent-briefing-deploy.* ]]; then
    rm -rf -- "$STAGE"
  fi
}
trap cleanup EXIT

mkdir "$STAGE/bundle"
cp -R dist "$STAGE/bundle/dist"
cp deploy/Dockerfile.prebuilt "$STAGE/bundle/Dockerfile"
cp deploy/remote-deploy.sh deploy/rollback.sh deploy/backup.sh deploy/lib.sh "$STAGE/bundle/"

tar_flags=()
if tar --version 2>/dev/null | grep -q bsdtar; then
  # macOS 的 tar：不带扩展属性和 ._ 文件，免得 Linux 上解包时报警告
  tar_flags=(--no-xattrs --no-mac-metadata)
  export COPYFILE_DISABLE=1
fi

ssh_opts=(-o BatchMode=yes -o ConnectTimeout=15 -o ServerAliveInterval=15 -o ServerAliveCountMax=4)
if [[ -n $SSH_KEY ]]; then
  ssh_opts+=(-i "$SSH_KEY" -o IdentitiesOnly=yes)
fi

REMOTE_BUILD="$DEPLOY_DIR/build/$COMMIT"
q() { printf '%q' "$1"; }

log "上传到 $DEPLOY_HOST:$REMOTE_BUILD"
# 远端命令里的参数已经在本机校验并用 %q 转义，有意在本机展开
# shellcheck disable=SC2029
tar ${tar_flags[@]+"${tar_flags[@]}"} -C "$STAGE/bundle" -czf - . |
  ssh "${ssh_opts[@]}" "$DEPLOY_HOST" "mkdir -p $(q "$REMOTE_BUILD") && tar -xzf - -C $(q "$REMOTE_BUILD")" ||
  die "上传失败（检查 ssh 连接、DEPLOY_DIR 是否可写）"

# ---- 在服务器上构建镜像并替换容器 ----

log "在服务器上执行 remote-deploy.sh"
# shellcheck disable=SC2029
if ! ssh "${ssh_opts[@]}" "$DEPLOY_HOST" \
  bash "$(q "$REMOTE_BUILD/remote-deploy.sh")" \
  "$(q "$DEPLOY_DIR")" "$(q "$APP_PORT")" "$(q "$CONTAINER_NAME")" "$(q "$COMMIT")" \
  "$(q "$REMOTE_BUILD")" "$(q "$NODE_IMAGE")"; then
  die "服务器上的部署失败，详情见上面的输出。如果有旧版本，脚本已经自动回滚到旧版本。"
fi
log "完成：$COMMIT 已上线"
