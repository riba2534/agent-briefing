#!/usr/bin/env bash
# 重新生成 README 用的截图和动图，默认写到 docs/images/。说明见同目录的 README.md。
#
#   scripts/readme-shots/shoot.sh              # 构建 → 起临时服务 → 灌示例数据 → 截图
#   SKIP_BUILD=1 scripts/readme-shots/shoot.sh # 已经 npm run build 过
#   OUT=/tmp/shots PORT=8791 scripts/readme-shots/shoot.sh
#
# 服务只监听 127.0.0.1，数据放在临时目录，脚本退出时连同浏览器会话一起清掉。
set -euo pipefail

ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
HERE="$ROOT/scripts/readme-shots"
OUT=${OUT:-$ROOT/docs/images}
PORT=${PORT:-8790}
BASE="http://127.0.0.1:$PORT"
LOGIN_USER=demo
LOGIN_PASSWORD=readme-shots-only
SESSION="readme-shots-$$"

for cmd in node npx curl jq ffmpeg agent-browser; do
  command -v "$cmd" >/dev/null || { echo "缺少命令：$cmd（见 scripts/readme-shots/README.md）" >&2; exit 1; }
done
if curl -fsS "$BASE/healthz" >/dev/null 2>&1; then
  echo "端口 $PORT 上已经有服务在跑，换一个端口：PORT=8791 $0" >&2
  exit 1
fi

TMP_ROOT=${TMPDIR:-/tmp}
WORK=$(mktemp -d "${TMP_ROOT%/}/readme-shots.XXXXXX")
SERVER_PID=""
cleanup() {
  agent-browser --session "$SESSION" close >/dev/null 2>&1 || true
  if [ -n "$SERVER_PID" ]; then kill "$SERVER_PID" 2>/dev/null || true; fi
  rm -rf -- "$WORK"
}
trap cleanup EXIT

ab() { agent-browser --session "$SESSION" "$@" >/dev/null; }
# 在页面里执行 JS，打印返回值（JSON）；脚本抛错时把错误打到 stderr 并返回失败
js() {
  local res
  res=$(agent-browser --session "$SESSION" --json eval "$1") || true
  if [ "$(jq -r '.success' <<<"$res" 2>/dev/null)" != true ]; then
    echo "页面脚本出错：$res" >&2
    return 1
  fi
  jq -c '.data.result' <<<"$res"
}
step() { printf '\n== %s\n' "$*"; }

# Chrome 截出来的 PNG 偏大：转成 256 色调色板，界面截图肉眼看不出差别
compress() {
  local src=$1 dst=$2
  ffmpeg -loglevel error -y -i "$src" \
    -vf "split[a][b];[a]palettegen=max_colors=256:stats_mode=diff[p];[b][p]paletteuse=dither=none" "$dst"
}

# 把文字等于 $1 的最后一个二级标题滚到顶栏下方 $2 像素处
scroll_to_heading() {
  js "(() => {
    const h = [...document.querySelectorAll('h2')].filter((e) => e.textContent.trim() === '$1').pop();
    if (!h) throw new Error('找不到标题 $1');
    window.scrollTo({ top: h.getBoundingClientRect().top + window.scrollY - $2, behavior: 'instant' });
    return window.scrollY;
  })()" >/dev/null
  ab wait 300
}

cd "$ROOT"
mkdir -p "$OUT" "$WORK/data" "$WORK/frames"
cp "$HERE"/frames/* "$WORK/frames/"

if [ "${SKIP_BUILD:-0}" != 1 ]; then
  step "生产构建"
  npm run build
fi

step "启动临时服务：${BASE}（数据在 $WORK/data）"
PORT=$PORT HOST=127.0.0.1 DATA_DIR="$WORK/data" \
  PUBLIC_URL=https://briefing.example.com COOKIE_SECURE=false \
  ADMIN_USERNAME=$LOGIN_USER ADMIN_PASSWORD=$LOGIN_PASSWORD \
  node dist/server/main.js >"$WORK/server.log" 2>&1 &
SERVER_PID=$!
for _ in $(seq 1 40); do
  curl -fsS "$BASE/healthz" >/dev/null 2>&1 && break
  sleep 0.25
done
if ! kill -0 "$SERVER_PID" 2>/dev/null || ! curl -fsS "$BASE/healthz" >/dev/null 2>&1; then
  cat "$WORK/server.log" >&2
  exit 1
fi

step "灌示例数据"
npx tsx "$HERE/seed.ts" "$BASE" "$LOGIN_USER" "$LOGIN_PASSWORD" "$WORK/seed.json"
SPACE=$(jq -r .spaceId "$WORK/seed.json")
PAGE=$(jq -r '.pages["image-storage-migration"]' "$WORK/seed.json")
COOKIE=$(jq -r .cookie "$WORK/seed.json")
BRIEFING_KEY=$(jq -r .key "$WORK/seed.json")

ab set viewport 1440 900 1
ab cookies set "${COOKIE%%=*}" "${COOKIE#*=}" --url "$BASE" --httpOnly

step "批阅视图（电脑宽度）：review.png，以及首图右侧用的页面顶部"
ab open "$BASE/p/$PAGE"
ab wait 1200
ab screenshot "$WORK/frames/review-top.png"
scroll_to_heading 需要你决定 72
ab screenshot "$WORK/review.png"
compress "$WORK/review.png" "$OUT/review.png"

step "目录与页面列表：pages.png"
ab set viewport 1440 760 1
ab open "$BASE/s/$SPACE"
ab wait 1200
js "(() => { const b = [...document.querySelectorAll('[aria-label^=\"展开「\"]')]; b.forEach((e) => e.click()); return b.length; })()" >/dev/null
ab wait 300
ab screenshot "$WORK/pages.png"
compress "$WORK/pages.png" "$OUT/pages.png"

step "新建 API key 的弹窗（key 打码）：api-key.png"
ab set viewport 1440 900 1
ab open "$BASE/s/$SPACE/settings?tab=keys"
ab wait 1200
ab find role button click --name "新建 API key"
ab wait 300
ab fill '[role=dialog] input' laptop-agent
ab find role button click --name 创建 --exact
ab wait 600
masked=$(js "(() => {
  const d = document.querySelector('[role=dialog]');
  const key = d.innerText.match(/abk_[A-Za-z0-9]+_[A-Za-z0-9]+/)?.[0];
  if (!key) throw new Error('弹窗里没有 key');
  const prefix = key.match(/^abk_[A-Za-z0-9]+_/)[0];
  const walker = document.createTreeWalker(d, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) n.textContent = n.textContent.split(key).join(prefix + '•'.repeat(36));
  return !d.innerText.includes(key);
})()")
[ "$masked" = true ] || { echo "key 没有打码成功，停止" >&2; exit 1; }
box=$(agent-browser --session "$SESSION" --json get box '[role=dialog]' | jq -r '.data | [.x - 20, .y - 20, .width + 40, .height + 40] | map(floor) | @tsv')
read -r bx by bw bh <<<"$box"
ab screenshot "$WORK/api-key-full.png"
ffmpeg -loglevel error -y -i "$WORK/api-key-full.png" -vf "crop=$bw:$bh:$bx:$by" "$WORK/api-key.png"
compress "$WORK/api-key.png" "$OUT/api-key.png"

step "批阅视图（手机宽度）：mobile-top.png、mobile-decision.png、mobile-annots.png"
ab set viewport 390 844 1.5
ab open "$BASE/p/$PAGE"
ab wait 1200
ab screenshot "$WORK/mobile-top.png"
scroll_to_heading 需要你决定 72
ab screenshot "$WORK/mobile-decision.png"
js "(() => { const b = [...document.querySelectorAll('button')].find((e) => /^批注\\s*\\d+$/.test(e.textContent.trim()) && e.getClientRects().length > 0); if (!b) throw new Error('找不到批注按钮'); b.click(); return true; })()" >/dev/null
ab wait 500
ab screenshot "$WORK/mobile-annots.png"
for name in mobile-top mobile-decision mobile-annots; do compress "$WORK/$name.png" "$OUT/$name.png"; done

step "首图：hero.png（左边是聊天示意，右边是上面截的页面顶部）"
ab set viewport 1600 900 1
ab open "file://$WORK/frames/hero.html"
ab wait 500
ab screenshot .wrap "$WORK/hero.png"
compress "$WORK/hero.png" "$OUT/hero.png"

step "动图：照 README 的最小示例走一遍（curl 建页面 → 页面上批阅 → curl 取结果）"
cp "$HERE/example-plan.md" "$WORK/plan.md"
curl -fsS -X POST "$BASE/api/v1/pages" -H "Authorization: Bearer $BRIEFING_KEY" \
  -H "Content-Type: text/markdown" --data-binary @"$WORK/plan.md" >"$WORK/create.json"
DEMO=$(jq -r .page.id "$WORK/create.json")

ab set viewport 1280 800 1
ab open "$BASE/p/$DEMO"
ab wait 1200
ab screenshot "$WORK/frames/b1-open.png"

# 用鼠标拖选一段原文，弹出「批注」按钮后写一条批注
rect=$(js "(() => {
  const needle = '测试已经在 Node 26 上跑通';
  const walker = document.createTreeWalker(document.querySelector('main') || document.body, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const i = n.textContent.indexOf(needle);
    if (i < 0) continue;
    const r = document.createRange();
    r.setStart(n, i);
    r.setEnd(n, i + needle.length);
    const b = r.getBoundingClientRect();
    return [Math.ceil(b.left + 1), Math.floor(b.right - 1), Math.round(b.top + b.height / 2)];
  }
  throw new Error('找不到要批注的原文');
})()" | jq -r '@tsv')
read -r x1 x2 y <<<"$rect"
ab mouse move "$x1" "$y"
ab mouse down
ab mouse move "$(((x1 + x2) / 2))" "$y"
ab mouse move "$x2" "$y"
ab mouse up
ab wait 300
ab find role button click --name 批注 --exact
ab wait 300
ab keyboard type "升级后盯一下内存占用，有异常就回滚。"
ab wait 200
ab screenshot "$WORK/frames/b3-annot.png"
ab find role button click --name 保存批注

# 选「周末」、写总评（选项可能被底部提交栏挡住，先滚到中间）
js "(() => { const r = [...document.querySelectorAll('input[type=radio]')].find((i) => i.closest('label')?.textContent.includes('周末')); r.scrollIntoView({ block: 'center', behavior: 'instant' }); return true; })()" >/dev/null
ab find role radio click --name 周末
ab find role textbox fill "同意，周末升级。" --name 总评
scroll_to_heading 背景 80
ab screenshot "$WORK/frames/b4-filled.png"
ab find role button click --name 同意并提交
ab wait 400
ab screenshot "$WORK/frames/b5-confirm.png"

# Agent 先挂着等结果，再在页面上确认提交
curl -fsS "$BASE/api/v1/pages/node-26-upgrade/review?wait=50" -H "Authorization: Bearer $BRIEFING_KEY" >"$WORK/review.json" &
WAIT_PID=$!
sleep 1
ab find role button click --name 确认提交
wait "$WAIT_PID"
jq -e '.status == "collected" and .review.verdict == "approve" and .review.decisions[0].answer_labels == ["周末"]' "$WORK/review.json" >/dev/null \
  || { echo "取回的结果和预期不符：" >&2; cat "$WORK/review.json" >&2; exit 1; }

ab set viewport 1280 880 1
: >"$WORK/frames/list.txt"
durations=(3.5 3.5 3 3 3 2.5 4.5)
for i in 1 2 3 4 5 6 7; do
  ab open "file://$WORK/frames/demo-$i.html"
  ab wait 300
  ab screenshot "$WORK/frames/frame-$i.png"
  printf "file 'frame-%s.png'\nduration %s\n" "$i" "${durations[$((i - 1))]}" >>"$WORK/frames/list.txt"
done
# concat 要求最后一帧再写一次，否则最后一帧的时长会被忽略
printf "file 'frame-7.png'\n" >>"$WORK/frames/list.txt"
ffmpeg -loglevel error -y -f concat -safe 0 -i "$WORK/frames/list.txt" \
  -vf "fps=2,scale=960:-1:flags=lanczos,split[a][b];[a]palettegen=stats_mode=diff[p];[b][p]paletteuse=dither=none" \
  "$OUT/demo.gif"

step "完成，输出在 $OUT"
ls -l "$OUT"
