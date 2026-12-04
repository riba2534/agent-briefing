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

# ssh 断开不打断回滚，理由同 remote-deploy.sh
trap '' HUP PIPE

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

acquire_lock "$DEPLOY_DIR/.deploy.lock" 600 || die "等了 600 秒仍拿不到部署锁：$DEPLOY_DIR/.deploy.lock"

prev_id=$(container_id "$PREV") || die "查询容器 $PREV 失败"
[[ -n $prev_id ]] || die "没有可以回滚的容器 $PREV"
if container_exists "$SWAP"; then
  die "发现上次回滚中断时留下的容器 ${SWAP}。先用 docker ps -a 确认各容器的版本，处理掉多余的再回滚。"
fi
cur_id=$(container_id "$NAME") || die "查询容器 $NAME 失败"
check_port "$APP_PORT" "$NAME"

target_commit=$(commit_of "$prev_id")
target_image=$(image_of "$prev_id")
cur_commit=""
cur_image=""
if [[ -n $cur_id ]]; then
  cur_commit=$(commit_of "$cur_id")
  cur_image=$(image_of "$cur_id")
fi

log "回滚：$NAME ${cur_image:-（不存在）} → $target_image"

switching=0

# 撤销：回滚目标停下并改回 -prev，原来的容器改回 <容器名> 并启动。
# 按 docker 里的实际名字处理，不管切换做到了哪一步。
undo() {
  switching=0
  docker stop -t 20 "$prev_id" >/dev/null 2>&1 || true
  # 两个名字已经对调完的情况：先把原来的容器挪开，腾出 -prev
  if [[ -n $cur_id && $(name_of "$cur_id") == "$PREV" ]]; then
    docker rename "$cur_id" "$SWAP" || warn "把 $PREV 临时改名失败"
  fi
  ensure_name "$prev_id" "$PREV" || warn "把回滚目标改回 $PREV 失败，请用 docker ps -a 人工检查"
  if [[ -n $cur_id ]]; then
    if ensure_name "$cur_id" "$NAME" && docker start "$cur_id" >/dev/null; then
      log "已恢复回滚前的容器 ${NAME}（${cur_image}）"
      wait_healthy "$NAME" "$APP_PORT" "$cur_commit" 30 || warn "恢复后健康检查没有通过，请人工检查"
    else
      warn "恢复 $NAME 失败，请用 docker ps -a 人工检查"
    fi
  fi
}

# shellcheck disable=SC2329  # 由 trap 调用
on_exit() {
  local code=$?
  if ((switching)); then
    set +e
    warn "回滚在切换容器时中断（退出码 ${code}），恢复回滚前的状态"
    undo
  fi
}
trap on_exit EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

switching=1
if [[ -n $cur_id ]]; then
  docker stop -t 20 "$cur_id" >/dev/null
  docker rename "$cur_id" "$SWAP"
fi
docker rename "$prev_id" "$NAME"

if docker start "$prev_id" >/dev/null && wait_healthy "$NAME" "$APP_PORT" "$target_commit" 30; then
  if [[ -n $cur_id ]]; then
    docker rename "$cur_id" "$PREV"
  fi
  switching=0
  write_state "$DEPLOY_DIR" "$NAME" "$APP_PORT" "$target_commit" "$target_image" "$cur_commit" "$cur_image" rollback
  print_status "$DEPLOY_DIR" "$NAME"
  log "回滚完成：当前是 ${target_commit:-$target_image}"
  exit 0
fi

show_logs "$NAME"
log "回滚目标没有通过检查，撤销这次回滚"
undo
print_status "$DEPLOY_DIR" "$NAME"
die "回滚失败，已恢复到回滚前的 ${cur_commit:-$cur_image}"
