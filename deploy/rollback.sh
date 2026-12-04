#!/usr/bin/env bash
# 在服务器上执行：把 <容器名>-prev 换回来，原来的当前版本变成新的 -prev（再执行一次就换回去）。
#
#   rollback.sh <DEPLOY_DIR> <APP_PORT> [CONTAINER_NAME]
#
# 换回来的容器 30 秒内 /healthz 没有返回它自己的提交号时，撤销这次回滚。
set -euo pipefail

SCRIPT_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
# shellcheck source=deploy/lib.sh
source "$SCRIPT_DIR/lib.sh"
AB_LOG_TAG=rollback

usage() {
  cat >&2 <<'EOF'
用法：rollback.sh <DEPLOY_DIR> <APP_PORT> [CONTAINER_NAME]
  DEPLOY_DIR      部署目录，例如 /home/ubuntu/software/agent-briefing
  APP_PORT        宿主机端口（和部署时相同）
  CONTAINER_NAME  容器名，默认 agent-briefing
EOF
  exit 2
}

(($# >= 2 && $# <= 3)) || usage
validate_deploy_dir "$1"
DEPLOY_DIR=${1%/}
APP_PORT=$2
NAME=${3:-agent-briefing}

validate_port "$APP_PORT"
validate_container_name "$NAME"
require_cmd docker "服务器上需要先装好 Docker。"
docker info >/dev/null 2>&1 || die "连不上 Docker 守护进程（当前用户是否在 docker 组里？）"
[[ -d $DEPLOY_DIR ]] || die "部署目录不存在：$DEPLOY_DIR"

PREV="$NAME-prev"
SWAP="$NAME-rollback"

acquire_lock "$DEPLOY_DIR/.deploy.lock"

container_exists "$PREV" || die "没有可以回滚的容器 $PREV"
if container_exists "$SWAP"; then
  die "发现上次回滚中断时留下的容器 ${SWAP}。先用 docker ps -a 确认各容器的版本，处理掉多余的再回滚。"
fi

target_commit=$(container_commit "$PREV")
target_image=$(container_image "$PREV")
had_current=0
cur_commit=""
cur_image=""
if container_exists "$NAME"; then
  had_current=1
  cur_commit=$(container_commit "$NAME")
  cur_image=$(container_image "$NAME")
fi

on_port=$(containers_on_port "$APP_PORT")
if [[ -n $on_port ]]; then
  while IFS= read -r c; do
    [[ $c == "$NAME" ]] || die "端口 127.0.0.1:$APP_PORT 已被容器 $c 占用"
  done <<<"$on_port"
elif port_in_use "$APP_PORT"; then
  die "端口 127.0.0.1:$APP_PORT 已被其他进程占用（不是容器 ${NAME}）"
fi

log "回滚：$NAME ${cur_image:-（不存在）} → $target_image"

moved_current=0
moved_prev=0
switching=0

undo() {
  switching=0
  if ((moved_prev)); then
    docker stop -t 20 "$NAME" >/dev/null 2>&1 || true
    docker rename "$NAME" "$PREV" || warn "把 $NAME 改回 $PREV 失败"
  fi
  if ((moved_current)); then
    docker rename "$SWAP" "$NAME" || warn "把 $SWAP 改回 $NAME 失败"
  fi
  if ((had_current)); then
    if docker start "$NAME" >/dev/null; then
      log "已恢复回滚前的容器 ${NAME}（${cur_image}）"
      wait_healthy "$NAME" "$APP_PORT" "$cur_commit" 30 || warn "恢复后健康检查没有通过，请人工检查"
    else
      warn "启动 $NAME 失败，请人工检查"
    fi
  fi
}

# shellcheck disable=SC2329  # 由 trap 调用
on_exit() {
  local code=$?
  if ((switching)); then
    set +e
    trap '' PIPE
    warn "回滚在切换容器时中断（退出码 ${code}），恢复回滚前的状态"
    undo
  fi
}
trap on_exit EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM

switching=1
if ((had_current)); then
  docker stop -t 20 "$NAME" >/dev/null
  docker rename "$NAME" "$SWAP"
  moved_current=1
fi
docker rename "$PREV" "$NAME"
moved_prev=1

if docker start "$NAME" >/dev/null && wait_healthy "$NAME" "$APP_PORT" "$target_commit" 30; then
  switching=0
  prev_commit=""
  prev_image=""
  if ((moved_current)); then
    docker rename "$SWAP" "$PREV"
    prev_commit=$cur_commit
    prev_image=$cur_image
  fi
  write_state "$DEPLOY_DIR" "$NAME" "$APP_PORT" "$target_commit" "$target_image" "$prev_commit" "$prev_image" rollback
  print_status "$DEPLOY_DIR" "$NAME"
  log "回滚完成：当前是 ${target_commit:-$target_image}"
  exit 0
fi

show_logs "$NAME"
log "回滚目标没有通过检查，撤销这次回滚"
undo
print_status "$DEPLOY_DIR" "$NAME"
die "回滚失败，已恢复到回滚前的 ${cur_commit:-$cur_image}"
