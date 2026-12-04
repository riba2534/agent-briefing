#!/usr/bin/env bash
# 每日快照，在服务器上由 cron 调用（安装方法见 docs/deploy.md）：
#
#   backup.sh <DEPLOY_DIR> [CONTAINER_NAME] [KEEP]
#
# 在运行中的容器里执行 node dist/server/cli.js backup --keep <KEEP>，
# 快照写到数据目录下的 backups/，每行日志带 UTC 时间戳。
# 和部署、回滚用同一把锁（$DEPLOY_DIR/.deploy.lock），免得部署停容器时打断备份；
# 等锁超过 BACKUP_LOCK_WAIT 秒（默认 600）就跳过这次备份并以非 0 退出。
set -euo pipefail

# cron 里的 PATH 很短，docker 可能装在 /usr/local/bin 或 /snap/bin。补在原有 PATH 后面，不改变已有的优先级
export PATH="${PATH:+$PATH:}/usr/local/bin:/usr/bin:/bin:/snap/bin"

SCRIPT_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
# shellcheck source=deploy/lib.sh
source "$SCRIPT_DIR/lib.sh"
AB_LOG_TAG=backup

if (($# < 1 || $# > 3)); then
  echo "用法：backup.sh <DEPLOY_DIR> [CONTAINER_NAME] [KEEP]（默认 agent-briefing 7）" >&2
  exit 2
fi
validate_deploy_dir "$1"
DEPLOY_DIR=${1%/}
NAME=${2:-agent-briefing}
KEEP=${3:-7}
LOCK_WAIT=${BACKUP_LOCK_WAIT:-600}

validate_container_name "$NAME"
if [[ ! $KEEP =~ ^[0-9]{1,4}$ ]] || ((10#$KEEP < 1)); then
  die "KEEP 必须是正整数：$KEEP"
fi
[[ $LOCK_WAIT =~ ^[0-9]{1,5}$ ]] || die "BACKUP_LOCK_WAIT 必须是秒数：$LOCK_WAIT"
[[ -d $DEPLOY_DIR ]] || die "部署目录不存在：$DEPLOY_DIR"
require_cmd docker "PATH=$PATH"

if ! acquire_lock "$DEPLOY_DIR/.deploy.lock" "$LOCK_WAIT"; then
  die "等了 ${LOCK_WAIT} 秒仍拿不到部署锁（可能正在部署或回滚），跳过这次备份"
fi

# docker 出错时 container_id 会先把原始报错写进日志
cid=$(container_id "$NAME") || die "查询容器 $NAME 失败"
[[ -n $cid ]] || die "容器 $NAME 不存在，跳过备份"
if ! state=$(docker container inspect -f '{{.State.Status}}' "$cid" 2>&1); then
  die "docker 报错：$state"
fi
[[ $state == running ]] || die "容器 $NAME 没有在运行（状态：${state}），跳过备份"

log "开始备份：容器 ${NAME}，保留最新 $KEEP 份"
status=0
docker exec "$cid" node dist/server/cli.js backup --keep "$KEEP" 2>&1 |
  while IFS= read -r line; do log "$line"; done || status=$?
if ((status == 0)); then
  log "备份完成"
else
  log "备份失败（退出码 ${status}）"
fi
exit "$status"
