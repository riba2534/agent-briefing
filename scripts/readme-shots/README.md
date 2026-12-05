# README 截图

仓库根目录 README 里的截图和动图都由这里的脚本生成：在本机起一个临时服务，灌一份虚构的示例数据，用浏览器按固定的视口和操作截图。改了界面之后重新跑一遍即可。

## 用法

需要 Node 26、`jq`、`ffmpeg` 和 [agent-browser](https://www.npmjs.com/package/agent-browser)（`npm i -g agent-browser`，再执行一次 `agent-browser install` 安装浏览器）。

```bash
scripts/readme-shots/shoot.sh                          # 构建 → 起服务 → 灌数据 → 截图，写到 docs/images/
SKIP_BUILD=1 scripts/readme-shots/shoot.sh             # 已经 npm run build 过
OUT=/tmp/shots PORT=8791 scripts/readme-shots/shoot.sh # 换输出目录或端口（默认 8790）
```

脚本做的事：

1. `npm run build`，用临时数据目录启动 `node dist/server/main.js`，只监听 `127.0.0.1`。`PUBLIC_URL` 设为 `https://briefing.example.com`，截图里出现的地址都是这个示例域名。
2. `seed.ts` 登录、建空间「Acme 官网」和 key「coding-agent」，用 Agent API 发布 `pages/` 下的 6 个页面，再把它们推到各自的状态（见下表）。
3. 用 agent-browser 按下表截图，PNG 转成 256 色压缩体积。
4. 照 README「最小示例」走一遍：curl 用 `example-plan.md` 建页面 → 浏览器里写批注、作答、确认提交 → curl 用 `wait=50` 取回结果并核对内容，再把 `frames/` 里的 7 帧合成动图。
5. 退出时关掉服务和浏览器会话，删除临时目录。

## 每张图是什么

| 文件 | 页面 | 视口 | 状态 |
|---|---|---|---|
| `review.png` | 「官网图片迁移到对象存储」的批阅视图，滚到「需要你决定」 | 1440×900 | 3 道题都已作答（草稿，未提交），3 条批注：要求修改、疑问、评论 |
| `pages.png` | 空间「Acme 官网」的全部页面，展开所有目录 | 1440×760 | 3 个待批阅、1 个已批阅、2 个已被取走 |
| `api-key.png` | 空间设置里新建 key「laptop-agent」后的弹窗 | 1440×900，裁出弹窗 | key 打码，只留前缀 |
| `mobile-top.png` | 同 `review.png` 的页面，顶部 | 390×844，1.5 倍 | 同上 |
| `mobile-decision.png` | 同上，滚到「需要你决定」 | 同上 | 同上 |
| `mobile-annots.png` | 同上，点开提交栏里的「批注」 | 同上 | 同上 |
| `hero.png` | `frames/hero.html`：左边是聊天汇报的示意，右边嵌入批阅视图顶部（1440×900 截图） | 1600 宽 | — |
| `demo.gif` | `frames/demo-1.html` 到 `demo-7.html`：1、2、7 是终端画面，3–6 嵌入「升级 Node 到 26」页面的截图 | 1280×880，缩到 960 宽 | 打开页面 → 写批注 → 作答并填总评 → 确认提交 |

页面状态在 `seed.ts` 的 `PLAN` 里定义；页面内容在 `pages/*.md`。动图第 2、7 帧的 curl 输出和 `frames/hero.html` 左边的聊天内容是写死的文字，改示例或界面文案时一起改。

## 界面改版后要检查的地方

脚本按可见文字和无障碍名称找元素，界面改版后这些地方可能要跟着改：

- 二级标题「需要你决定」「背景」（用来滚动定位）；
- 目录树的展开按钮（`aria-label` 以「展开「」开头）；
- 按钮「新建 API key」「创建」「批注」「保存批注」「同意并提交」「确认提交」，单选项「周末」，文本框「总评」；
- 弹窗是 `[role=dialog]`；手机宽度下打开批注列表的按钮文字是「批注 N」。
