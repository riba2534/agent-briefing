#!/usr/bin/env bash
# 每日快照，在服务器上由 cron 调用（安装方法见 docs/deploy.md）：
#
#   backup.sh [CONTAINER_NAME] [KEEP]
#
# 在运行中的容器里执行 node dist/server/cli.js backup --keep <KEEP>，
# 快照写到数据目录下的 backups/，每行日志带 UTC 时间戳。
set -euo pipefail

SCRIPT_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
# shellcheck source=deploy/lib.sh
source "$SCRIPT_DIR/lib.sh"
AB_LOG_TAG=backup

(($# <= 2)) || {
  echo "用法：backup.sh [CONTAINER_NAME] [KEEP]（默认 agent-briefing 7）" >&2
  exit 2
}
NAME=${1:-agent-briefing}
KEEP=${2:-7}

validate_container_name "$NAME"
if [[ ! $KEEP =~ ^[0-9]{1,4}$ ]] || ((10#$KEEP < 1)); then
  die "KEEP 必须是正整数：$KEEP"
fi
require_cmd docker "服务器上需要先装好 Docker。"

state=$(container_state "$NAME")
[[ $state == running ]] || die "容器 $NAME 没有在运行（状态：${state}），跳过备份"

log "开始备份：容器 ${NAME}，保留最新 $KEEP 份"
status=0
docker exec "$NAME" node dist/server/cli.js backup --keep "$KEEP" 2>&1 |
  while IFS= read -r line; do log "$line"; done || status=$?
if ((status == 0)); then
  log "备份完成"
else
  log "备份失败（退出码 ${status}）"
fi
exit "$status"
