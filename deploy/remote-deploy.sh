#!/usr/bin/env bash
# 在服务器上执行（deploy.sh 通过 ssh 调用；也可以手工执行，或在本机用 Docker 演练）。
#
#   remote-deploy.sh <DEPLOY_DIR> <APP_PORT> <CONTAINER_NAME> <COMMIT> <BUILD_DIR> [NODE_IMAGE]
#
# 流程：加锁 → 检查环境文件和端口 → docker build → 停掉当前容器并改名为 <容器名>-prev →
# 起新容器 → 30 秒内 /healthz 返回 COMMIT 则成功，删掉更早的 -prev；
# 否则删掉新容器，把 -prev 改回原名并启动（更早的 -prev 也原样恢复）。
set -euo pipefail

SCRIPT_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
# shellcheck source=deploy/lib.sh
source "$SCRIPT_DIR/lib.sh"
AB_LOG_TAG=remote-deploy

usage() {
  cat >&2 <<'EOF'
用法：remote-deploy.sh <DEPLOY_DIR> <APP_PORT> <CONTAINER_NAME> <COMMIT> <BUILD_DIR> [NODE_IMAGE]
  DEPLOY_DIR      部署目录，例如 /home/ubuntu/software/agent-briefing；
                  里面要先有手工创建的 agent-briefing.env（权限 600）
  APP_PORT        宿主机端口，只绑 127.0.0.1，由反向代理转发
  CONTAINER_NAME  容器名，同时用作镜像名（镜像 tag 是提交号）
  COMMIT          完整的 40 位提交号，/healthz 必须返回它
  BUILD_DIR       构建目录，里面有 Dockerfile（即 deploy/Dockerfile.prebuilt）和 dist/
  NODE_IMAGE      基础镜像，默认 node:26-slim；服务器拉不到 Docker Hub 时换成镜像代理地址
EOF
  exit 2
}

(($# >= 5 && $# <= 6)) || usage
validate_deploy_dir "$1"
DEPLOY_DIR=${1%/}
APP_PORT=$2
NAME=$3
COMMIT=$4
BUILD_DIR=${5%/}
NODE_IMAGE=${6:-node:26-slim}

validate_port "$APP_PORT"
validate_container_name "$NAME"
validate_commit "$COMMIT"
validate_image_ref "$NODE_IMAGE"
[[ -d $BUILD_DIR ]] || die "构建目录不存在：$BUILD_DIR"
BUILD_DIR=$(cd "$BUILD_DIR" && pwd)
for f in Dockerfile dist/server/main.js dist/server/cli.js dist/web/index.html; do
  [[ -f $BUILD_DIR/$f ]] || die "构建目录里缺少 ${f}：$BUILD_DIR"
done

require_cmd docker "服务器上需要先装好 Docker。"
docker info >/dev/null 2>&1 || die "连不上 Docker 守护进程（当前用户是否在 docker 组里？）"
[[ -d $DEPLOY_DIR ]] || die "部署目录不存在：$DEPLOY_DIR"

PREV="$NAME-prev"
PREV_OLD="$NAME-prev-old"
IMAGE="$NAME:$COMMIT"
ENV_FILE="$DEPLOY_DIR/agent-briefing.env"
DATA_DIR="$DEPLOY_DIR/data"

acquire_lock "$DEPLOY_DIR/.deploy.lock"
log "开始部署 ${COMMIT}（容器 ${NAME}，端口 127.0.0.1:${APP_PORT}）"

check_env_file "$ENV_FILE"

if container_exists "$PREV_OLD"; then
  die "发现上次部署中断时留下的容器 ${PREV_OLD}。先用 docker ps -a 确认 ${NAME}、${PREV}、$PREV_OLD 各是哪个版本，处理掉多余的再部署。"
fi

# 端口要么空闲，要么正被当前容器占用
on_port=$(containers_on_port "$APP_PORT")
if [[ -n $on_port ]]; then
  while IFS= read -r c; do
    [[ $c == "$NAME" ]] || die "端口 127.0.0.1:$APP_PORT 已被容器 $c 占用"
  done <<<"$on_port"
elif port_in_use "$APP_PORT"; then
  die "端口 127.0.0.1:$APP_PORT 已被其他进程占用（不是容器 ${NAME}）"
fi

log "构建镜像 ${IMAGE}（基础镜像 ${NODE_IMAGE}）"
docker build \
  --build-arg "NODE_IMAGE=$NODE_IMAGE" \
  --build-arg "APP_COMMIT=$COMMIT" \
  -t "$IMAGE" \
  "$BUILD_DIR"

# 数据目录：不存在就创建，属主改成容器里的 node 用户（uid 1000）
if [[ ! -d $DATA_DIR ]]; then
  mkdir -m 700 "$DATA_DIR"
  log "已创建数据目录 $DATA_DIR"
fi
if [[ $(file_uid "$DATA_DIR") != "$AB_APP_UID" ]]; then
  if chown "$AB_APP_UID:$AB_APP_UID" "$DATA_DIR" 2>/dev/null ||
    docker run --rm --user 0:0 --network none -v "$DATA_DIR:/data" --entrypoint chown "$IMAGE" \
      "$AB_APP_UID:$AB_APP_UID" /data; then
    log "已把 $DATA_DIR 的属主改成 uid $AB_APP_UID"
  else
    warn "没能把 $DATA_DIR 的属主改成 uid ${AB_APP_UID}，容器可能写不了数据库"
  fi
fi

# ---- 切换容器。从这里开始，任何失败或中断都恢复旧容器 ----

had_current=0
moved_prev=0
moved_current=0
run_attempted=0
switching=0
old_commit=""
old_image=""

restore_previous() {
  switching=0
  if ((run_attempted)) && container_exists "$NAME"; then
    if docker rm -f "$NAME" >/dev/null; then log "已删除新容器 $NAME"; else warn "删除新容器 $NAME 失败"; fi
  fi
  if ((moved_current)); then
    docker rename "$PREV" "$NAME" || warn "把 $PREV 改回 $NAME 失败"
  fi
  if ((moved_prev)); then
    docker rename "$PREV_OLD" "$PREV" || warn "把 $PREV_OLD 改回 $PREV 失败"
  fi
  if ((had_current)); then
    if docker start "$NAME" >/dev/null; then
      log "已恢复旧容器 ${NAME}（${old_image}）"
      wait_healthy "$NAME" "$APP_PORT" "$old_commit" 30 || warn "旧容器恢复后健康检查没有通过，请人工检查"
    else
      warn "启动旧容器 $NAME 失败，请人工检查"
    fi
  fi
}

# shellcheck disable=SC2329  # 由 trap 调用
on_exit() {
  local code=$?
  if ((switching)); then
    set +e
    trap '' PIPE
    warn "部署在切换容器时中断（退出码 ${code}），恢复旧容器"
    restore_previous
  fi
}
trap on_exit EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM

if container_exists "$NAME"; then
  had_current=1
  old_commit=$(container_commit "$NAME")
  old_image=$(container_image "$NAME")
fi

switching=1
if ((had_current)); then
  if container_exists "$PREV"; then
    docker rename "$PREV" "$PREV_OLD"
    moved_prev=1
  fi
  log "停止当前容器 ${NAME}（${old_image}），改名为 $PREV"
  docker stop -t 20 "$NAME" >/dev/null
  docker rename "$NAME" "$PREV"
  moved_current=1
fi

log "启动新容器 ${NAME}（${IMAGE}）"
run_attempted=1
started=0
# 环境文件之后的 -e 覆盖同名变量，保证监听地址、数据目录和版本号不被环境文件改掉
if docker run -d \
  --name "$NAME" \
  --restart unless-stopped \
  --env-file "$ENV_FILE" \
  -e HOST=0.0.0.0 \
  -e PORT=8080 \
  -e DATA_DIR=/data \
  -e "APP_COMMIT=$COMMIT" \
  -p "127.0.0.1:$APP_PORT:8080" \
  -v "$DATA_DIR:/data" \
  "$IMAGE" >/dev/null; then
  started=1
else
  warn "docker run 失败"
fi

if ((started)) && wait_healthy "$NAME" "$APP_PORT" "$COMMIT" 30; then
  switching=0
  if ((moved_prev)); then
    docker rm -f "$PREV_OLD" >/dev/null
    log "已删除更早的 $PREV_OLD"
  fi
  prev_commit=""
  prev_image=""
  if container_exists "$PREV"; then
    prev_commit=$(container_commit "$PREV")
    prev_image=$(container_image "$PREV")
  fi
  write_state "$DEPLOY_DIR" "$NAME" "$APP_PORT" "$COMMIT" "$IMAGE" "$prev_commit" "$prev_image" deploy

  # 把运维脚本放到固定位置，cron 和手工回滚都用 $DEPLOY_DIR/bin 下的
  bin_dir="$DEPLOY_DIR/bin"
  if [[ $SCRIPT_DIR != "$bin_dir" ]]; then
    mkdir -p "$bin_dir"
    for f in remote-deploy.sh rollback.sh backup.sh lib.sh; do
      [[ -f $SCRIPT_DIR/$f ]] || continue
      cp "$SCRIPT_DIR/$f" "$bin_dir/.$f.tmp"
      chmod 755 "$bin_dir/.$f.tmp"
      mv -f "$bin_dir/.$f.tmp" "$bin_dir/$f"
    done
  fi

  # 构建目录只保留最近 5 个（目录名必须是提交号，当前这次的不删）
  build_root="$DEPLOY_DIR/build"
  if [[ -d $build_root ]]; then
    n=0
    while IFS= read -r entry; do
      [[ $entry =~ ^[0-9a-f]{40}$ ]] || continue
      n=$((n + 1))
      if ((n > 5)) && [[ $build_root/$entry != "$BUILD_DIR" ]]; then
        rm -rf -- "${build_root:?}/${entry:?}"
      fi
    done < <(ls -1t "$build_root")
  fi

  print_status "$DEPLOY_DIR" "$NAME"
  log "部署成功：$COMMIT"
  exit 0
fi

show_logs "$NAME"
log "新版本没有通过检查，开始自动回滚"
restore_previous
if ((had_current)); then
  prev_commit=""
  prev_image=""
  if container_exists "$PREV"; then
    prev_commit=$(container_commit "$PREV")
    prev_image=$(container_image "$PREV")
  fi
  write_state "$DEPLOY_DIR" "$NAME" "$APP_PORT" "$old_commit" "$old_image" "$prev_commit" "$prev_image" auto_rollback "$COMMIT"
  print_status "$DEPLOY_DIR" "$NAME"
  die "部署 $COMMIT 失败，已回滚到 ${old_commit:-$old_image}"
fi
print_status "$DEPLOY_DIR" "$NAME"
die "部署 $COMMIT 失败；这是首次部署，没有可回滚的旧版本"
