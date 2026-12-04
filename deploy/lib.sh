# shellcheck shell=bash
# remote-deploy.sh、rollback.sh、backup.sh 共用的函数，只被 source，不单独执行。
# 这些脚本在服务器上运行，只依赖 bash、docker、flock（util-linux）和 curl；
# 没有 curl 时健康检查改用容器里的 node 发请求。

# 镜像和容器上记录提交号的标签（Dockerfile 里用 LABEL 写入）
AB_REVISION_LABEL=org.opencontainers.image.revision
# 容器里 node 用户的 uid / gid，数据目录要让它能写
# shellcheck disable=SC2034  # 由 source 本文件的脚本使用
AB_APP_UID=1000

log() { printf '[%s %s] %s\n' "${AB_LOG_TAG:-agent-briefing}" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*"; }
warn() { log "警告：$*" >&2; }
die() {
  log "错误：$*" >&2
  exit 1
}

require_cmd() {
  command -v "$1" >/dev/null 2>&1 || die "找不到命令 $1。$2"
}

# ---- 参数校验：所有值都会拼进 docker 命令和文件路径，只放行安全字符 ----

validate_deploy_dir() {
  if [[ ! $1 =~ ^/[A-Za-z0-9._/-]+$ || $1 == *..* || $1 == *//* ]]; then
    die "DEPLOY_DIR 必须是只含字母、数字和 . _ - / 的绝对路径，且不能是 /：$1"
  fi
}

validate_port() {
  if [[ ! $1 =~ ^[0-9]{1,5}$ ]] || ((10#$1 < 1 || 10#$1 > 65535)); then
    die "APP_PORT 必须是 1–65535 的整数：$1"
  fi
}

validate_container_name() {
  if [[ ! $1 =~ ^[a-z0-9][a-z0-9_.-]{0,62}$ ]]; then
    die "CONTAINER_NAME 只能用小写字母、数字和 . _ -，并以字母或数字开头：$1"
  fi
}

validate_commit() {
  if [[ ! $1 =~ ^[0-9a-f]{40}$ ]]; then
    die "COMMIT 必须是完整的 40 位小写十六进制提交号：$1"
  fi
}

validate_image_ref() {
  if [[ ! $1 =~ ^[A-Za-z0-9][A-Za-z0-9._/:@-]*$ ]]; then
    die "镜像名不合法：$1"
  fi
}

# ---- 文件信息（同时兼容 GNU stat 和 BSD stat，方便在 macOS 上演练） ----

file_mode() { stat -c '%a' "$1" 2>/dev/null || stat -f '%Lp' "$1"; }
file_uid() { stat -c '%u' "$1" 2>/dev/null || stat -f '%u' "$1"; }

# 部署目录下的环境文件：只检查存在、可读、权限 600，不读取也不打印内容。
check_env_file() {
  local file=$1 mode
  [[ -f $file ]] || die "环境文件不存在：${file}。首次部署前先在服务器上手工创建它（KEY=value 每行一个），然后 chmod 600。"
  [[ -r $file ]] || die "当前用户读不了环境文件：$file"
  mode=$(file_mode "$file")
  [[ $mode == 600 ]] || die "环境文件权限是 ${mode}，应为 600：chmod 600 $file"
}

# ---- 串行化：同一个部署目录同一时间只做一次部署或回滚 ----

acquire_lock() {
  local lock_file=$1
  require_cmd flock "请安装 util-linux。"
  exec 9>"$lock_file"
  if ! flock -n 9; then
    log "另一次部署或回滚正在进行，等待锁 ${lock_file}（最多 10 分钟）"
    flock -w 600 9 || die "等待部署锁超时：$lock_file"
  fi
}

# ---- 容器 ----

container_exists() { docker container inspect "$1" >/dev/null 2>&1; }
container_state() { docker container inspect -f '{{.State.Status}}' "$1" 2>/dev/null || echo missing; }
container_image() { docker container inspect -f '{{.Config.Image}}' "$1"; }
container_commit() { docker container inspect -f "{{index .Config.Labels \"$AB_REVISION_LABEL\"}}" "$1"; }

# 打印 /healthz 的响应体。优先从宿主机经 127.0.0.1:<端口> 访问，和反向代理走同一条路。
healthz_body() {
  local name=$1 port=$2
  if command -v curl >/dev/null 2>&1; then
    curl -fsS --max-time 3 "http://127.0.0.1:$port/healthz" 2>/dev/null
  else
    docker exec "$name" node -e \
      "fetch('http://127.0.0.1:'+(process.env.PORT||8080)+'/healthz',{signal:AbortSignal.timeout(3000)}).then(async r=>{if(!r.ok)process.exit(1);process.stdout.write(await r.text())},()=>process.exit(1))" \
      2>/dev/null
  fi
}

# 等到 /healthz 返回 ok 且 version 等于期望的提交号（expected 为空时只要求 ok）。
wait_healthy() {
  local name=$1 port=$2 expected=$3 timeout=${4:-30}
  local deadline=$((SECONDS + timeout)) state body version last="还没有响应"
  while :; do
    state=$(container_state "$name")
    case $state in
      running | created) ;;
      *)
        log "容器 $name 的状态是 ${state}，判定启动失败"
        return 1
        ;;
    esac
    if body=$(healthz_body "$name" "$port") && [[ $body == *'"ok":true'* ]]; then
      version=$(printf '%s' "$body" | sed -n 's/.*"version":"\([^"]*\)".*/\1/p')
      if [[ -z $expected || $version == "$expected" ]]; then
        log "健康检查通过：/healthz 返回版本 ${version:-（空）}"
        return 0
      fi
      last="/healthz 返回的版本是 ${version:-（空）}，期望 $expected"
    fi
    if ((SECONDS >= deadline)); then
      log "${timeout} 秒内健康检查没有通过：$last"
      return 1
    fi
    sleep 1
  done
}

show_logs() {
  local name=$1
  container_exists "$name" || return 0
  log "容器 $name 最近的日志："
  docker logs --tail 40 "$name" 2>&1 | sed 's/^/    /' || true
}

# 占用宿主机端口的运行中容器名（每行一个）。
containers_on_port() {
  local port=$1
  docker ps --format '{{.Names}}|{{.Ports}}' | awk -F '|' -v p=":$port->" 'index($2, p) > 0 { print $1 }'
}

# 宿主机 127.0.0.1:<端口> 上有没有进程在监听（bash 内置的 /dev/tcp，不依赖 ss / lsof）。
port_in_use() {
  (exec 3<>"/dev/tcp/127.0.0.1/$1") 2>/dev/null
}

# ---- 状态文件 ----

# 写 deployment.json（先写临时文件再改名）。参数：
#   部署目录 容器名 端口 当前提交 当前镜像 上一版提交 上一版镜像 动作 [失败的提交]
# 上一版为空时写 null。
write_state() {
  local dir=$1 name=$2 port=$3 cur_commit=$4 cur_image=$5 prev_commit=$6 prev_image=$7 action=$8 failed=${9:-}
  local file="$dir/deployment.json" tmp="$dir/.deployment.json.tmp" now previous failed_json
  now=$(date -u +%Y-%m-%dT%H:%M:%SZ)
  if [[ -n $prev_image ]]; then
    previous="{\"commit\": \"$prev_commit\", \"image\": \"$prev_image\", \"container\": \"$name-prev\"}"
  else
    previous=null
  fi
  if [[ -n $failed ]]; then failed_json="\"$failed\""; else failed_json=null; fi
  cat >"$tmp" <<EOF
{
  "container": "$name",
  "app_port": $port,
  "current": {"commit": "$cur_commit", "image": "$cur_image"},
  "previous": $previous,
  "last_action": "$action",
  "last_failed_commit": $failed_json,
  "updated_at": "$now"
}
EOF
  mv -f "$tmp" "$file"
}

print_status() {
  local dir=$1 name=$2 n
  log "当前状态："
  for n in "$name" "$name-prev"; do
    if container_exists "$n"; then
      docker container inspect -f \
        "    {{.Name}}  {{.State.Status}}{{if and .State.Running .State.Health}}（{{.State.Health.Status}}）{{end}}  {{.Config.Image}}" "$n" |
        sed 's#    /#    #'
    else
      printf '    %s  不存在\n' "$n"
    fi
  done
  if [[ -f $dir/deployment.json ]]; then
    log "$dir/deployment.json："
    sed 's/^/    /' "$dir/deployment.json"
  fi
}
