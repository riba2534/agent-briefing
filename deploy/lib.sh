# shellcheck shell=bash
# deploy.sh、remote-deploy.sh、rollback.sh、backup.sh 共用的函数，只被 source，不单独执行。
# 服务器上的脚本只依赖 bash、docker、flock（util-linux）和 curl；
# 没有 curl 时健康检查改用容器里的 node 发请求。

# 镜像和容器上记录提交号的标签（Dockerfile 里用 LABEL 写入）
AB_REVISION_LABEL=org.opencontainers.image.revision
# 容器里 node 用户的 uid / gid，数据目录要让它能写
# shellcheck disable=SC2034  # 由 source 本文件的脚本使用
AB_APP_UID=1000

# 写日志不能让脚本失败：本机 ssh 断开后 stdout 已经关闭，服务器上的部署要照常做完。
# 在子 shell 里写：bash 内置的 printf 写失败后会把内容留在缓冲区，之后混进别的命令替换的结果里。
log() { (printf '[%s %s] %s\n' "${AB_LOG_TAG:-agent-briefing}" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*") 2>/dev/null || true; }
warn() { log "警告：$*" >&2; }
# 原样转写命令输出（缩进 4 格），写不出去也不报错，用法：some-command 2>&1 | relay
relay() {
  local line
  while IFS= read -r line || [[ -n $line ]]; do printf '    %s\n' "$line" 2>/dev/null || true; done
}
die() {
  log "错误：$*" >&2
  exit 1
}

require_cmd() {
  command -v "$1" >/dev/null 2>&1 || die "找不到命令 $1。$2"
}

# ---- 参数校验：所有值都会拼进 docker 命令和文件路径，只放行安全字符 ----

# 绝对路径，至少两级（拒绝根目录和 /home、/var 这类一级目录）；
# 每一级以字母、数字或 _ 开头，因此 .、..、隐藏目录和空的一级（//）都不行。
validate_deploy_dir() {
  if [[ ! ${1%/} =~ ^(/[A-Za-z0-9_][A-Za-z0-9._-]*){2,}$ ]]; then
    die "DEPLOY_DIR 必须是至少两级的绝对路径，每一级只含字母、数字和 . _ -，且不能以 . 开头：$1"
  fi
}

validate_port() {
  if [[ ! $1 =~ ^[0-9]{1,5}$ ]] || ((10#$1 < 1 || 10#$1 > 65535)); then
    die "APP_PORT 必须是 1–65535 的整数：$1"
  fi
}

# 全是十六进制字符的名字（例如 cafe、2024）会被 docker 当成容器 ID 前缀，匹配到别的容器
validate_container_name() {
  if [[ ! $1 =~ ^[a-z0-9][a-z0-9_.-]{0,62}$ || ! $1 =~ [^0-9a-f] ]]; then
    die "CONTAINER_NAME 只能用小写字母、数字和 . _ -，以字母或数字开头，且不能全是十六进制字符：$1"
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

# ---- 串行化：同一个部署目录同一时间只做一次部署、回滚或备份 ----

# acquire_lock <锁文件> [最多等待秒数，默认 600]。等不到返回 1，由调用方决定怎么处理。
acquire_lock() {
  local lock_file=$1 wait=${2:-600}
  require_cmd flock "请安装 util-linux。"
  # 打不开锁文件（例如被 root 建成了只读）时直接报错，不要误报成「等不到锁」
  if ! { exec 9>"$lock_file"; } 2>/dev/null; then
    die "无法打开锁文件 ${lock_file}，检查它和所在目录的属主与权限"
  fi
  if ! flock -n 9; then
    log "另一次部署、回滚或备份正在进行，等待锁 ${lock_file}（最多 ${wait} 秒）"
    flock -w "$wait" 9 || return 1
  fi
}

# ---- 容器 ----
# docker 按「完整 ID → 精确名字 → ID 前缀」查找容器。按名字查时必须核对返回的名字，
# 否则一个不存在的名字可能按 ID 前缀命中别的容器。改名、停止、删除一律用完整 ID。

# container_id <名字>：打印精确同名容器的完整 ID，不存在时什么都不打印。
# docker 本身出错（守护进程连不上、没有权限）时把原始报错写到 stderr 并返回 1。
container_id() {
  local ref=$1 out id name
  if ! out=$(docker container inspect -f '{{.Id}} {{.Name}}' "$ref" 2>&1); then
    [[ $out == *"No such container"* ]] && return 0
    log "docker 报错：$out" >&2
    return 1
  fi
  out=${out##*$'\n'}
  id=${out%% *}
  name=${out#* }
  if [[ $name == "/$ref" ]]; then
    printf '%s\n' "$id"
  fi
}

container_exists() {
  local id
  id=$(container_id "$1") || die "查询容器 $1 失败"
  [[ -n $id ]]
}

# 按完整 ID 查当前名字（不带 /）；容器已经不存在时为空。
name_of() {
  local out
  out=$(docker container inspect -f '{{.Name}}' "$1" 2>/dev/null) || return 0
  printf '%s\n' "${out#/}"
}
image_of() { docker container inspect -f '{{.Config.Image}}' "$1"; }
commit_of() { docker container inspect -f "{{index .Config.Labels \"$AB_REVISION_LABEL\"}}" "$1"; }

# 按名字查状态：running / exited / restarting …；不存在为 missing，docker 出错为 error。
container_state() {
  local id
  id=$(container_id "$1") || {
    echo error
    return 0
  }
  if [[ -z $id ]]; then
    echo missing
    return 0
  fi
  docker container inspect -f '{{.State.Status}}' "$id" || echo error
}

# ensure_name <完整 ID> <名字>：容器当前不叫这个名字就改过去。容器不存在或改名失败返回 1。
ensure_name() {
  local id=$1 want=$2 cur
  cur=$(name_of "$id")
  if [[ -z $cur ]]; then
    warn "找不到容器 ${id:0:12}（应叫 ${want}）"
    return 1
  fi
  [[ $cur == "$want" ]] && return 0
  docker rename "$id" "$want"
}

# 打印 /healthz 的响应体。优先从宿主机经 127.0.0.1:<端口> 访问，和反向代理走同一条路。
healthz_body() {
  local name=$1 port=$2 id
  if command -v curl >/dev/null 2>&1; then
    curl -fsS --max-time 3 "http://127.0.0.1:$port/healthz" 2>/dev/null
  else
    id=$(container_id "$name" 2>/dev/null) || return 1
    [[ -n $id ]] || return 1
    docker exec "$id" node -e \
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
  local name=$1 id
  id=$(container_id "$name" 2>/dev/null) || return 0
  [[ -n $id ]] || return 0
  log "容器 $name 最近的日志："
  docker logs --tail 40 "$id" 2>&1 | sed 's/^/    /' 2>/dev/null || true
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

# 端口要么空闲，要么正被名为 <容器名> 的容器占用。
check_port() {
  local port=$1 name=$2 on_port c
  on_port=$(containers_on_port "$port")
  if [[ -n $on_port ]]; then
    while IFS= read -r c; do
      [[ $c == "$name" ]] || die "端口 127.0.0.1:$port 已被容器 $c 占用"
    done <<<"$on_port"
  elif port_in_use "$port"; then
    die "端口 127.0.0.1:$port 已被其他进程占用（不是容器 ${name}）"
  fi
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

# 上一版容器（<容器名>-prev）的提交号和镜像，写到 PREV_COMMIT、PREV_IMAGE；不存在时两个都为空。
# shellcheck disable=SC2034  # 由调用方读取
prev_info() {
  local id
  id=$(container_id "$1-prev" 2>/dev/null) || id=""
  if [[ -n $id ]]; then
    PREV_COMMIT=$(commit_of "$id")
    PREV_IMAGE=$(image_of "$id")
  else
    PREV_COMMIT=""
    PREV_IMAGE=""
  fi
}

print_status() {
  local dir=$1 name=$2 n id
  log "当前状态："
  for n in "$name" "$name-prev"; do
    id=$(container_id "$n" 2>/dev/null) || id=""
    if [[ -n $id ]]; then
      (printf '    %s  %s  %s\n' "$n" "$(docker container inspect -f '{{.State.Status}}' "$id")" "$(image_of "$id")") 2>/dev/null || true
    else
      (printf '    %s  不存在\n' "$n") 2>/dev/null || true
    fi
  done
  if [[ -f $dir/deployment.json ]]; then
    log "$dir/deployment.json："
    sed 's/^/    /' "$dir/deployment.json" 2>/dev/null || true
  fi
}
