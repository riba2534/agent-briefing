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

SCRIPT_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
REPO_DIR=$(cd "$SCRIPT_DIR/.." && pwd)
# 日志函数和参数校验和服务器上的脚本共用一份
# shellcheck source=deploy/lib.sh
source "$SCRIPT_DIR/lib.sh"
AB_LOG_TAG=deploy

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
validate_deploy_dir "$DEPLOY_DIR"
DEPLOY_DIR=${DEPLOY_DIR%/}
validate_port "$APP_PORT"
validate_container_name "$CONTAINER_NAME"
validate_image_ref "$NODE_IMAGE"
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
  [[ $EXPECTED_COMMIT =~ ^[0-9a-f]{40}$ ]] || die "EXPECTED_COMMIT 必须是完整的 40 位小写提交号：$EXPECTED_COMMIT"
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
# 同一个提交重新部署时（例如 PWA=off 的应急构建）先清掉上次上传的目录：解包只会覆盖同名文件，
# 上次留下、这次没有的文件（例如 dist/web/sw.js）会被带进镜像。路径是 <部署目录>/build/<40 位提交号>。
# 清理和解包在部署锁里做：上一次同一提交的部署可能还在服务器上跑（本机断开后它会继续），不能删掉它正在用的目录。
# shellcheck disable=SC2016 # 单引号里的 $1、$2 由远端的 bash 展开
upload_script='set -e
mkdir -p "$1/build"
exec 9>"$1/.deploy.lock"
flock -w 600 9 || { echo "等了 600 秒仍拿不到部署锁：$1/.deploy.lock" >&2; exit 1; }
rm -rf -- "$2"
mkdir -p "$2"
tar -xzf - -C "$2"'
# 远端命令里的参数已经在本机校验并用 %q 转义，有意在本机展开
# shellcheck disable=SC2029
tar ${tar_flags[@]+"${tar_flags[@]}"} -C "$STAGE/bundle" -czf - . |
  ssh "${ssh_opts[@]}" "$DEPLOY_HOST" "bash -c $(q "$upload_script") _ $(q "$DEPLOY_DIR") $(q "$REMOTE_BUILD")" ||
  die "上传失败（检查 ssh 连接、DEPLOY_DIR 是否可写）"

# ---- 在服务器上构建镜像并替换容器 ----

log "在服务器上执行 remote-deploy.sh"
# shellcheck disable=SC2029
if ! ssh "${ssh_opts[@]}" "$DEPLOY_HOST" \
  bash "$(q "$REMOTE_BUILD/remote-deploy.sh")" \
  "$(q "$DEPLOY_DIR")" "$(q "$APP_PORT")" "$(q "$CONTAINER_NAME")" "$(q "$COMMIT")" \
  "$(q "$REMOTE_BUILD")" "$(q "$NODE_IMAGE")"; then
  die "远端没有报告成功：可能是部署失败（有旧版本时已自动回滚），也可能是连接中断而服务器上的脚本仍在继续。以服务器上的 /healthz 和 $DEPLOY_DIR/deployment.json 为准，见 docs/deploy.md「升级」。"
fi
log "完成：$COMMIT 已上线"
