#!/usr/bin/env bash
# 部署脚本的自动化测试：用假 docker、假 curl 和临时目录运行 remote-deploy.sh、rollback.sh、
# backup.sh 和 deploy.sh 的参数校验，不需要真的 Docker。
#
#   bash deploy/test/run-tests.sh
#
# 覆盖：参数校验、容器名按 ID 前缀误匹配、正常部署与自动回滚、手动回滚、
# 切换容器的每一步被信号打断后的恢复、本机断开（stdout 关闭）后部署照常做完、备份的锁和报错。
# shellcheck disable=SC1091  # lib.sh 在子 shell 里按运行时路径 source
set -euo pipefail

HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
DEPLOY=$(cd "$HERE/.." && pwd)
TMP_ROOT=${TMPDIR:-/tmp}
WORK=$(mktemp -d "${TMP_ROOT%/}/ab-deploy-test.XXXXXX")
cleanup() {
  if [[ -n ${WORK:-} && $WORK == */ab-deploy-test.* ]]; then rm -rf -- "$WORK"; fi
}
trap cleanup EXIT

# macOS 没有 util-linux 的 flock，用 perl 实现一个只支持 flock [-n | -w 秒] <fd> 的替身
mkdir -p "$WORK/bin"
if ! command -v flock >/dev/null 2>&1; then
  cat >"$WORK/bin/flock" <<'PERL'
#!/usr/bin/perl
use strict; use warnings; use Fcntl qw(:flock);
my ($nb, $wait) = (0, undef);
while (@ARGV && $ARGV[0] =~ /^-/) { my $o = shift; if ($o eq '-n') { $nb = 1 } elsif ($o eq '-w') { $wait = shift } else { die "unsupported $o\n" } }
my $fd = shift; open(my $fh, '>&=', $fd) or die "fd $fd: $!\n";
if ($nb) { exit(flock($fh, LOCK_EX | LOCK_NB) ? 0 : 1) }
if (defined $wait) { my $end = time + $wait; while (time < $end) { exit 0 if flock($fh, LOCK_EX | LOCK_NB); select(undef, undef, undef, 0.2) } exit 1 }
exit(flock($fh, LOCK_EX) ? 0 : 1);
PERL
  chmod +x "$WORK/bin/flock"
fi
export PATH="$HERE/fake-bin:$WORK/bin:$PATH"

PORT=18945
NAME=ab-test-app
A=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
B=bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb
C=cccccccccccccccccccccccccccccccccccccccc

passed=0
failed=0
ok() {
  passed=$((passed + 1))
  echo "  通过：$*"
}
bad() {
  failed=$((failed + 1))
  echo "  失败：$*"
  if [[ -f $WORK/last.log ]]; then sed 's/^/      | /' "$WORK/last.log"; fi
}
section() { echo "== $* =="; }

# 新的一组环境：独立的假 docker 状态和部署目录
fresh() {
  export FAKE_DOCKER_DIR="$WORK/docker-$1"
  D="$WORK/deploy-$1"
  mkdir -p "$FAKE_DOCKER_DIR" "$D"
  printf 'PUBLIC_URL=http://localhost:%s\n' "$PORT" >"$D/agent-briefing.env"
  chmod 600 "$D/agent-briefing.env"
}

# make_build <提交号> <行为>：打印构建目录
make_build() {
  local dir="$WORK/builds/$1-$2"
  mkdir -p "$dir/dist/server" "$dir/dist/web"
  touch "$dir/Dockerfile" "$dir/dist/server/main.js" "$dir/dist/server/cli.js" "$dir/dist/web/index.html"
  echo "$2" >"$dir/fake-behavior"
  echo "$dir"
}

run_deploy() { # <提交号> [行为]，输出写到 last.log，返回脚本的退出码
  local build
  build=$(make_build "$1" "${2:-ok}")
  rm -f "$FAKE_DOCKER_DIR/killed"
  bash "$DEPLOY/remote-deploy.sh" "$D" "$PORT" "$NAME" "$1" "$build" >"$WORK/last.log" 2>&1
}
run_rollback() {
  rm -f "$FAKE_DOCKER_DIR/killed"
  bash "$DEPLOY/rollback.sh" "$D" "$PORT" "$NAME" >"$WORK/last.log" 2>&1
}

# 名为 $1 的假容器的「提交号 状态」，不存在时为 missing
state_of() {
  local d
  for d in "$FAKE_DOCKER_DIR"/containers/*; do
    [[ -d $d ]] || continue
    if [[ $(cat "$d/name") == "$1" ]]; then
      echo "$(cat "$d/commit") $(cat "$d/status")"
      return 0
    fi
  done
  echo missing
}
count_containers() {
  local n=0 d
  for d in "$FAKE_DOCKER_DIR"/containers/*; do [[ -d $d ]] && n=$((n + 1)); done
  echo "$n"
}

# expect_state <说明> <当前容器的「提交号 状态」> <-prev 的「提交号 状态」或 missing> <容器总数>
expect_state() {
  local desc=$1 want_cur=$2 want_prev=$3 want_n=$4 cur prev n
  cur=$(state_of "$NAME")
  prev=$(state_of "$NAME-prev")
  n=$(count_containers)
  if [[ $cur == "$want_cur" && $prev == "$want_prev" && $n == "$want_n" ]]; then
    ok "$desc"
  else
    bad "${desc}（当前：${cur}；-prev：${prev}；容器数：${n}）"
  fi
}

expect_exit() { # <说明> <期望退出码> <实际退出码>
  if [[ $2 == "$3" ]]; then ok "$1"; else bad "$1（退出码 $3，期望 $2）"; fi
}

expect_log() { # <说明> <应包含的文字>
  if grep -qF -- "$2" "$WORK/last.log"; then ok "$1"; else bad "$1（日志里没有「$2」）"; fi
}

# ---------------------------------------------------------------------------
section "参数校验"
check_rejected() { # <函数> <值>
  if (source "$DEPLOY/lib.sh" && "$1" "$2") >/dev/null 2>&1; then bad "$1 应拒绝「$2」"; else ok "$1 拒绝「$2」"; fi
}
check_accepted() {
  if (source "$DEPLOY/lib.sh" && "$1" "$2") >/dev/null 2>&1; then ok "$1 接受「$2」"; else bad "$1 应接受「$2」"; fi
}
# shellcheck disable=SC2016  # 就是要字面的 $
for v in / /. /./ // /.. /home /var/ /data /home/. /home/./x /home/../etc /home/.hidden /home//x \
  relative/dir "/home/a b" '/home/$x' /home/-x; do
  check_rejected validate_deploy_dir "$v"
done
for v in /home/ubuntu/software/agent-briefing /srv/agent-briefing/ /tmp/ab_1.2/x; do
  check_accepted validate_deploy_dir "$v"
done
for v in cafe 2024 abc123 deadbeef Agent -x ""; do check_rejected validate_container_name "$v"; done
for v in agent-briefing ab-test-app app1x; do check_accepted validate_container_name "$v"; done

code=0
DEPLOY_HOST=u@server.example.com DEPLOY_DIR=/. APP_PORT=3000 bash "$DEPLOY/deploy.sh" >"$WORK/last.log" 2>&1 || code=$?
expect_exit "deploy.sh 拒绝 DEPLOY_DIR=/." 1 "$code"
expect_log "deploy.sh 的报错指出 DEPLOY_DIR" "DEPLOY_DIR"
code=0
DEPLOY_HOST=u@server.example.com DEPLOY_DIR=/srv/ab APP_PORT=3000 CONTAINER_NAME=cafe bash "$DEPLOY/deploy.sh" >"$WORK/last.log" 2>&1 || code=$?
expect_exit "deploy.sh 拒绝全十六进制的 CONTAINER_NAME" 1 "$code"

# ---------------------------------------------------------------------------
section "按名字查容器只认精确名字"
fresh lookup
other=cafe$(printf '%060d' 0 | tr 0 1)
mkdir -p "$FAKE_DOCKER_DIR/containers/$other"
printf '%s\n' other-svc >"$FAKE_DOCKER_DIR/containers/$other/name"
printf '%s\n' running >"$FAKE_DOCKER_DIR/containers/$other/status"
if (source "$DEPLOY/lib.sh" && ! container_exists cafe && [[ -z $(container_id cafe) ]]); then
  ok "名为 cafe 的容器不存在时，不会按 ID 前缀命中 other-svc"
else
  bad "container_exists cafe 命中了 ID 以 cafe 开头的容器"
fi
if (source "$DEPLOY/lib.sh" && [[ $(container_id other-svc) == "$other" ]]); then
  ok "精确名字能查到完整 ID"
else
  bad "container_id other-svc 没有返回完整 ID"
fi
code=0
bash "$DEPLOY/remote-deploy.sh" "$D" "$PORT" cafe "$A" "$(make_build "$A" ok)" >"$WORK/last.log" 2>&1 || code=$?
expect_exit "remote-deploy.sh 拒绝容器名 cafe" 1 "$code"
if [[ $(cat "$FAKE_DOCKER_DIR/containers/$other/status") == running ]]; then ok "other-svc 没有被停掉"; else bad "other-svc 被动过了"; fi

# ---------------------------------------------------------------------------
section "部署、自动回滚、手动回滚"
fresh flow
code=0
run_deploy "$A" || code=$?
expect_exit "首次部署 A 成功" 0 "$code"
expect_state "当前是 A，没有 -prev" "$A running" missing 1
code=0
run_deploy "$B" || code=$?
expect_exit "部署 B 成功" 0 "$code"
expect_state "当前是 B，-prev 是 A" "$B running" "$A exited" 2
code=0
run_deploy "$C" crash || code=$?
expect_exit "部署起不来的 C 失败" 1 "$code"
expect_state "自动回滚到 B，-prev 仍是 A" "$B running" "$A exited" 2
expect_log "deployment.json 记录自动回滚" "auto_rollback"
code=0
run_rollback || code=$?
expect_exit "手动回滚成功" 0 "$code"
expect_state "回滚后当前是 A，-prev 是 B" "$A running" "$B exited" 2
code=0
run_rollback || code=$?
expect_state "再回滚一次换回 B" "$B running" "$A exited" 2

# ---------------------------------------------------------------------------
section "部署切换中途收到 SIGTERM"
for target in "$NAME-prev-old" "$NAME-prev"; do
  code=0
  FAKE_KILL_AFTER_RENAME_TO=$target run_deploy "$C" || code=$?
  expect_exit "改名为 $target 后被打断，脚本以 143 退出" 143 "$code"
  expect_state "改名为 $target 后被打断，恢复成 B / A" "$B running" "$A exited" 2
done
code=0
FAKE_KILL_AFTER_RUN=1 run_deploy "$C" || code=$?
expect_exit "新容器建好后被打断，脚本以 143 退出" 143 "$code"
expect_state "新容器建好后被打断，删掉新容器并恢复成 B / A" "$B running" "$A exited" 2

fresh first-run
code=0
FAKE_KILL_AFTER_RUN=1 run_deploy "$A" || code=$?
expect_state "首次部署被打断，不留下半成品" missing missing 0

# ---------------------------------------------------------------------------
section "回滚切换中途收到 SIGTERM"
fresh rollback-signal
run_deploy "$A"
run_deploy "$B"
for target in "$NAME-rollback" "$NAME" "$NAME-prev"; do
  code=0
  FAKE_KILL_AFTER_RENAME_TO=$target run_rollback || code=$?
  expect_exit "改名为 $target 后被打断，脚本以 143 退出" 143 "$code"
  expect_state "改名为 $target 后被打断，恢复成 B / A" "$B running" "$A exited" 2
done

# ---------------------------------------------------------------------------
section "本机断开（stdout 已关闭）后部署照常做完"
fresh broken-pipe
run_deploy "$A"
build=$(make_build "$B" ok)
bash "$DEPLOY/remote-deploy.sh" "$D" "$PORT" "$NAME" "$B" "$build" 2>/dev/null | head -n 1 >/dev/null || true
expect_state "stdout 关闭后仍部署成功" "$B running" "$A exited" 2
if grep -q "\"commit\": \"$B\"" "$D/deployment.json"; then ok "deployment.json 已更新为 B"; else bad "deployment.json 没有更新"; fi

# ---------------------------------------------------------------------------
section "每日快照"
fresh backup
run_deploy "$A"
code=0
bash "$DEPLOY/backup.sh" "$D" "$NAME" 7 >"$WORK/last.log" 2>&1 || code=$?
expect_exit "backup.sh 成功" 0 "$code"
expect_log "日志带时间戳并包含 cli 的输出" "[backup "
expect_log "日志包含快照结果" "已生成快照"

code=0
env PATH="$HERE/fake-bin:$WORK/bin" "$BASH" "$DEPLOY/backup.sh" "$D" "$NAME" 7 >"$WORK/last.log" 2>&1 || code=$?
expect_exit "cron 那样的最小 PATH 下也能运行（脚本自己补上 /usr/bin 等目录）" 0 "$code"

(
  exec 9>"$D/.deploy.lock"
  flock 9
  sleep 3
) &
holder=$!
sleep 0.5
calls_before=$(grep -c '^exec ' "$FAKE_DOCKER_DIR/calls.log" || true)
code=0
BACKUP_LOCK_WAIT=1 bash "$DEPLOY/backup.sh" "$D" "$NAME" 7 >"$WORK/last.log" 2>&1 || code=$?
calls_after=$(grep -c '^exec ' "$FAKE_DOCKER_DIR/calls.log" || true)
wait "$holder"
expect_exit "部署锁被占用时跳过备份并以 1 退出" 1 "$code"
expect_log "日志说明跳过的原因" "跳过这次备份"
if [[ $calls_before == "$calls_after" ]]; then ok "拿不到锁时没有执行备份"; else bad "拿不到锁时仍执行了备份"; fi

touch "$FAKE_DOCKER_DIR/daemon-down"
code=0
bash "$DEPLOY/backup.sh" "$D" "$NAME" 7 >"$WORK/last.log" 2>&1 || code=$?
rm -f "$FAKE_DOCKER_DIR/daemon-down"
expect_exit "docker 出错时备份失败" 1 "$code"
expect_log "日志里有 docker 的原始报错" "Cannot connect to the Docker daemon"

touch "$FAKE_DOCKER_DIR/exec-fail"
code=0
bash "$DEPLOY/backup.sh" "$D" "$NAME" 7 >"$WORK/last.log" 2>&1 || code=$?
rm -f "$FAKE_DOCKER_DIR/exec-fail"
expect_exit "容器里的备份命令失败时 backup.sh 也失败" 1 "$code"
expect_log "日志里有备份命令的报错" "备份失败：假的错误"

echo
echo "通过 $passed 项，失败 $failed 项"
((failed == 0))
