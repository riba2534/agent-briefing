#!/usr/bin/env bash
# 在 Docker 容器里跑浏览器检查（e2e/）。macOS 本机不要直接跑 npx playwright test，原因见 README「浏览器检查」。
#
#   npm run e2e:docker                                          # 构建后跑 Chromium、Firefox 的全部检查
#   npm run e2e:docker -- e2e/partial.spec.ts                   # 只跑一个文件；file:行号 只跑那一行的检查
#   npm run e2e:docker -- --project=chromium-phone --repeat-each 5 --workers 2
#   npm run e2e:docker -- --project='webkit-*' e2e/notes.spec.ts   # WebKit 只在显式指定时跑，结果只作参考
#
# 其余参数原样交给 npx playwright test。环境变量：
#   E2E_DOCKER_BUILD=0                     不重新构建，用仓库里现有的 dist/
#   E2E_BUILD=<目录>                       拿另一份构建跑（只读挂进容器），不重新构建
#   E2E_DOCKER_CPUS、E2E_DOCKER_MEMORY     容器的 CPU、内存上限，默认 6 核、5g
set -euo pipefail

MAX_WORKERS=4
CPUS=${E2E_DOCKER_CPUS:-6}
MEMORY=${E2E_DOCKER_MEMORY:-5g}

die() { printf 'e2e:docker：%s\n' "$*" >&2; exit 2; }
say() { printf 'e2e:docker：%s\n' "$*" >&2; }

repo=$(cd "$(dirname "$0")/.." && pwd)
build_dir=
if [[ -n ${E2E_BUILD:-} ]]; then
  build_dir=$(cd "$E2E_BUILD" 2>/dev/null && pwd) || die "E2E_BUILD=$E2E_BUILD 不是目录"
fi
cd "$repo"

command -v docker >/dev/null || die "没有找到 docker 命令，先装好并启动 Docker Desktop"
docker info >/dev/null 2>&1 || die "连不上 Docker，先启动 Docker Desktop"

# 镜像跟着锁文件里的 @playwright/test 版本走：镜像里的浏览器必须和测试库是同一版
pw_version=$(sed -n '/"node_modules\/@playwright\/test": {/,/}/s/.*"version": "\([^"]*\)".*/\1/p' package-lock.json | head -n 1)
[[ -n $pw_version ]] || die "没能从 package-lock.json 读到 @playwright/test 的版本"
image="mcr.microsoft.com/playwright:v${pw_version}-noble"

workers=$MAX_WORKERS
projects=()
args=()
in_projects=0
while (($#)); do
  arg=$1
  shift
  # --project 可以一次跟多个名字（--project a b），后面不是选项的参数都算项目名
  if ((in_projects)) && [[ $arg != -* ]]; then
    projects+=("$arg")
    args+=("$arg")
    continue
  fi
  in_projects=0
  case $arg in
    --workers=*) workers=${arg#*=} ;;
    --workers | -j)
      (($#)) || die "$arg 后面要跟 worker 数"
      workers=$1
      shift
      ;;
    -j?*) workers=${arg#-j} ;;
    --project=*)
      projects+=("${arg#*=}")
      args+=("$arg")
      ;;
    --project)
      in_projects=1
      args+=("$arg")
      ;;
    --ui | --ui=* | --ui-host* | --ui-port* | --headed | --debug)
      die "$arg 要开浏览器窗口，容器里没有界面；看失败原因用报告里的截图和 trace"
      ;;
    *) args+=("$arg") ;;
  esac
done
[[ $workers =~ ^[1-9][0-9]*$ ]] || die "--workers 只接受正整数（容器里不支持百分比），收到「${workers}」"
((workers <= MAX_WORKERS)) || die "--workers 最多 ${MAX_WORKERS}：容器和本机的其他容器共用 Docker 虚拟机，并行太多会把它吃满"

# 默认只跑 Chromium、Firefox：Linux 版 WebKit 没有 GPU，大块模糊阴影靠 CPU 画，
# 页面滚动时每秒只有几帧，平滑滚动、动画和计时相关的检查会假失败
webkit=0
if ((${#projects[@]} == 0)); then
  args=(--project='chromium-*' --project='firefox-*' ${args[@]+"${args[@]}"})
else
  for p in ${projects[@]+"${projects[@]}"}; do
    [[ $p == chromium* || $p == firefox* ]] || webkit=1
  done
fi
webkit_note="WebKit 在 Linux 容器里没有 GPU，滚动、平滑滚动和计时相关的检查可能假失败；容器里的 WebKit 结果只作参考，权威结果看 GitHub CI 的 macOS 任务"
if ((webkit)); then say "$webkit_note"; fi

build=1
docker_args=()
if [[ -n $build_dir ]]; then
  [[ -f $build_dir/server/main.js ]] || die "E2E_BUILD=$E2E_BUILD 下没有 server/main.js"
  docker_args+=(-v "$build_dir:/e2e-build:ro" -e E2E_BUILD=/e2e-build)
  build=0
elif [[ ${E2E_DOCKER_BUILD:-1} == 0 ]]; then
  [[ -f dist/server/main.js ]] || die "E2E_DOCKER_BUILD=0 但 dist/ 里还没有构建，先去掉它跑一次"
  build=0
fi

if ! docker image inspect "$image" >/dev/null 2>&1; then
  say "本机没有 ${image}，先拉取（约 3.6 GB）"
  docker pull "$image"
fi

# 容器里的 node_modules 放在 Docker 卷里，不用本机那份（原生模块是 macOS 的）。
# 卷名按锁文件和镜像区分：锁文件没变的 worktree 共用一份，变了就另装一份
if command -v sha256sum >/dev/null; then hash_cmd=(sha256sum); else hash_cmd=(shasum -a 256); fi
deps_key=$({ cat package-lock.json; printf '%s' "$image"; } | "${hash_cmd[@]}" | cut -c1-16)
nm_volume="agent-briefing-e2e-node-modules-$deps_key"
name="agent-briefing-e2e-$(printf '%s' "${repo##*/}" | tr -c 'A-Za-z0-9_.-' '-')-$$"

if [[ -t 1 ]]; then docker_args+=(-e FORCE_COLOR=1); fi

# 容器里执行：核对 Node 版本 → 按需装依赖（多个 worktree 同时第一次跑时排队）→ 构建 → 跑检查
# shellcheck disable=SC2016 # 这段在容器里展开
inner='
set -euo pipefail
need=$(node -p "require(\"./package.json\").engines.node.match(/\\d+/)[0]")
have=$(node -p "process.versions.node.split(\".\")[0]")
if ((have < need)); then
  echo "e2e:docker：镜像里是 Node $(node -v)，项目要求 Node $need 以上（package.json 的 engines）" >&2
  exit 2
fi
echo "e2e:docker：容器里是 Node $(node -v)" >&2
exec 9>/root/.npm/.agent-briefing-e2e-install.lock
flock 9
if [[ "$(cat node_modules/.e2e-docker-key 2>/dev/null)" != "$DEPS_KEY" ]]; then
  echo "e2e:docker：在容器里安装依赖（Docker 卷 ${NM_VOLUME}）" >&2
  npm ci --no-audit --no-fund
  echo "$DEPS_KEY" > node_modules/.e2e-docker-key
fi
flock -u 9
if [[ $BUILD == 1 ]]; then npm run build; fi
exec npx playwright test "$@"
'

say "镜像 ${image}，CPU 上限 $CPUS 核，内存上限 ${MEMORY}，$workers 个 worker"

# shellcheck disable=SC2329 # 在 trap 里调用
stop_container() { docker stop -t 10 "$name" >/dev/null 2>&1 || true; }
trap 'stop_container; exit 130' INT
trap 'stop_container; exit 143' TERM HUP

# 放到后台再 wait：这样中断（Ctrl-C、Agent 的命令超时）时 trap 能马上停掉容器，不留在后台继续跑
set +e
docker run --rm --init --name "$name" --label agent-briefing-e2e=1 \
  --cpus "$CPUS" --memory "$MEMORY" --memory-swap "$MEMORY" --shm-size 1g \
  -v "$repo:/work" -v "$nm_volume:/work/node_modules" -v agent-briefing-e2e-npm-cache:/root/.npm \
  -w /work -e DEPS_KEY="$deps_key" -e NM_VOLUME="$nm_volume" -e BUILD="$build" \
  ${docker_args[@]+"${docker_args[@]}"} \
  "$image" bash -c "$inner" bash --workers="$workers" ${args[@]+"${args[@]}"} &
wait $!
status=$?
set -e

say "报告：playwright-report/index.html（在本机用 npx playwright show-report 打开，带截图和 trace）；失败的截图、trace 在 test-results/"
if ((webkit)); then say "$webkit_note"; fi
exit "$status"
