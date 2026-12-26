# 界面设计系统

主要的样式文件：

| 文件 | 内容 |
|---|---|
| `src/web/styles/base.css` | 设计变量和基础组件（按钮、输入框、分段控件、标签、状态记号、纸面、色板、空状态、提示条、弹窗、菜单、轻提示） |
| `src/web/styles/app.css` | 应用页面：顶栏（含头像上的待处理数）、登录注册、申请邀请码和申请查询、空间列表、目录树和页面列表、空间设置、用户设置、空状态 |
| `src/web/styles/admin.css` | 管理后台（申请、邀请码、用户）、账号页的管理后台入口 |
| `src/web/styles/review.css` | 批阅视图：概要卡（含汇报概要卡）、正文（含关键数字、折叠块、图片）、选择题、批注、提交栏，规则都挂在 `.review-page` 下 |
| `src/web/styles/blocks.css` | 正文里的图块：图表、链路图、时间线（`.viz` 下），SVG 图，盒子（`.box`）；分类色 `--viz-1` … `--viz-8` |
| `src/web/styles/dashboard.css` | 工作台：页头、分块导航、概览和各块共用的小部件，类名以 `db-` 开头 |
| `src/web/styles/dashboard-sections.css` | 工作台各块：项目详情、任务、动态、待决定、日程与承诺、自动代办、资料、系统状态，类名以 `ds-` 开头 |
| `src/web/styles/dashboard-template.css` | 自定义视图的沙箱窗口（`tpl-`）和管理弹窗（`tplm-`） |

页面 CSS 只用设计变量，不写十六进制颜色。视觉语言参考了 [Kaze](https://kaze.build/) 的做法（色相驱动的颜色、颗粒背板、白纸面、墨色药丸按钮、克制的状态记号），样式和组件都是本项目自己实现的。

## 颜色

全部颜色由两个变量用 oklch 推出，改这两个值整站跟着变：

```css
:root { --hue: 256; --chroma: .05; }
```

从下到上四层：

| 层 | 变量 | 用在哪 |
|---|---|---|
| 背板 | `--backboard` → `--backboard-2`（纵向渐变）+ 颗粒 | 页面底色 |
| 色板 | `--plate`、`--plate-soft`（同色相渐变，`.plate` 自带颗粒） | 大块强调区域：登录页首屏、批阅视图的概要卡、工作台概览的第一块和项目详情的页头 |
| 纸面 | `--paper`（白）、`--paper-fade`（底部带一点色相） + `--shadow-paper` | 卡片、表格、正文、弹窗 |
| 墨 | `--ink` › `--ink-2` › `--ink-3` | 标题和正文 › 次要说明 › 辅助信息 |

透明层以墨色为底（`color-mix(in oklch, var(--ink) x%, transparent)`）：`--fill`（槽、次要按钮底）、`--fill-2`（悬停）、`--hair`（分隔线）、`--edge`（纸面描边）、`--edge-2`、`--scrim`（弹窗、底部面板、抽屉的遮罩，不做背景模糊）；`--edge-control`（输入框边，和白底 ≥ 3:1）是实色。`--accent-weak`、`--accent-ring` 同样以 `--accent` 为底。

语义色只用于记号和文字，不做大面积底色：

| 含义 | 变量 | 规则 |
|---|---|---|
| Agent 的声音（推荐、回复）、焦点、链接 | `--accent`、`--accent-ink`、`--accent-weak` | 推荐一律是强调色 + ✦（`IconSparkle`） |
| 需要你处理（待批阅、还没答的必答题） | `--amber`、`--amber-ink`、`--amber-weak` | 琥珀色圆点，不和推荐混用 |
| 同意、完成 | `--green`、`--green-ink` | |
| 要求修改 | `--orange`、`--orange-ink` | |
| 否决、危险操作 | `--red`、`--red-ink` | |
| 批注高亮 | `--highlight`、`--highlight-strong`、`--highlight-line` | 荧光笔黄，和琥珀色分开 |

对比度（WCAG 2.x，按 hue 256 实算）：`--ink` 15.8、`--ink-2` 9.2、`--ink-3` 5.6（白纸上）/ 5.0（背板上）；色板比背板深，`.plate` 里 `--ink-3` 自动加深到 5.0 以上。强调色文字在色板上用 `--accent-ink`（4.7）。输入框边 3.6。

## 字体、字号、间距、圆角、阴影、动效

- 字体只用系统字体：`--font`（中文苹方），`--mono`。不加载网络字体。
- 字号：`--fs-xs` 12、`--fs-sm` 13、`--fs-base` 14.5（界面默认）、`--fs-md` 15.5、`--fs-lg` 17、`--fs-xl` 20、`--fs-2xl` 26、`--fs-3xl` 32、`--fs-display`（首屏大标题，34–58 自适应）。标题字重 600、字距 `--tracking-tight`。正文长文用行高 `--lh-read`（1.85）。
- 间距：`--s-1` … `--s-16`，4 的倍数。
- 圆角：`--r-xs` 6、`--r-sm` 9、`--r-md` 12、`--r-lg` 16、`--r-xl` 22、`--r-2xl` 30、`--r-pill`。按钮和分段控件是药丸，卡片 16–22，色板 30。
- 阴影：`--shadow-paper`（0.5px 描边 + 很淡的长投影）、`--shadow-raise`（菜单、弹层、弹窗）、`--shadow-thumb`（分段控件滑块）、`--well`（凹槽）。
- 动效：`--ease` 一条缓动，`--t-fast` 150ms、`--t-mid` 220ms、`--t-slow` 320ms；按下 `scale(.97)`。`prefers-reduced-motion: reduce` 时 base.css 统一关掉动画和过渡。

## 基础组件

| 组件 | 类名 | 说明 |
|---|---|---|
| 按钮 | `.btn`（白纸）、`.btn.primary`（深墨）、`.btn.fill`、`.btn.ghost`、`.btn.danger`、`.btn.warn`、`.btn.accent`；尺寸 `.sm`、`.lg`、`.block` | 全部药丸形 |
| 图标按钮、文字按钮 | `.icon-btn`、`.link-btn`（`.danger`、`.quiet`） | |
| 输入 | `.input`（input、textarea、select）、`.field`、`.form-error` | 聚焦是强调色描边 + 光晕 |
| 分段控件 | `.seg` + 子元素 `.on` 或 `aria-pressed/selected/checked/current` | 代替下划线 tab |
| 键盘按键 | `<kbd>` | 只标真实可用的按键；按钮里的键帽不加底色，触屏上不显示 |
| 标签 | `.chip`、`.chip.rec`（Agent 推荐）、`.chip.revise`、`.chip.outline` | 外层可用 `--chip-bg` 换默认底色 |
| 状态记号 | `StatusMark`、`MarkLabel`（记号 + 文字）、`StatusChip`、`VerdictChip`（`src/web/ui/StatusChip.tsx`） | 待批阅=琥珀点，已批阅（等 Agent 取走）=光环，已被取走=对勾，已归档=空心圈，有新版本=橙点；记号里的图形用 `icons.tsx`。光环 `spin` 转 4 圈后停住，只有加载中一直转。汇报的记号相同，文字用 `statusLabel(status, type)`：待阅、已阅 |
| 已阅（汇报的结论） | `VerdictChip({ verdict, type: 'report' })`，`.verdict.v-ack` | 墨色对勾 + 墨色文字「已阅」；方案的同意、要求修改、否决照旧是绿、橙、红 |
| 页面类型记号 | `TypeTag`（`.chip.type-tag`） | 汇报显示「汇报」小标签：强调色描边、透明底，和琥珀色的「需要你处理」分开；方案不显示，现有页面的样子不变。用在列表、页头、手机卡片上 |
| 汇报的结果状态记号 | `OutcomeMark`（`src/web/review/Overview.tsx`）、`.rp-outcome.oc-*`、`.mark.oc-*` | 汇报概要卡右上角的 `outcome`：完成=绿底对勾，部分完成=橙色半满圆，受阻=橙底一道横杠，失败=红底叉；语义色只用于记号和文字 |
| 汇报概要卡 | `.overview.report-ov`、`.rp-links` / `.rp-link`、`.rp-ask` | 代替方案的「需要你决定」：摘要 + 结果状态、阶段条、相关链接（每条一行，显示域名）、「不需要你做决定」一条白纸提示 |
| Agent 的回复和进展 | `AgentNotesCard`（`src/web/review/AgentNotes.tsx`，`.agent-notes`、`.an-item`、`.an-quote`、`.chip.an-new`）、批注下面的 `.reply`、列表的 `NotesHint`（`.notes-hint`）、空间卡片的 `.sc-notes` | 批阅页提示条和概要卡之间一张白纸卡，在文档流里，新的在前，默认展开最近 3 条和所有新的；回复总评的先引用「你在第 N 版的总评」。强调色 + ✦，没看过的标强调色「新」，不用琥珀点（那是「需要你处理」）。文字是纯文本，地址显示成链接、旁边标域名 |
| 关键数字卡片 | `dl.metrics.cols-N` > `.metric`（`dt.m-label`、`dd.m-value`、`dd.m-detail`） | ```` ```metrics ```` 渲染成一排数字卡片：名称、数值，数值下面可以有一行小字（detail） |
| 折叠块 | `details.fold` > `summary`（`.fold-chev`、`.fold-title`）+ `.fold-body` | `> [!DETAILS] 标题` 渲染成默认收起的折叠块；侧栏点批注跳到折叠块里的内容时先展开 |
| 正文图片 | `figure.fig`（`<figcaption>`）、`button.img-zoom` > `img` | 内联图片：`max-width:100%; height:auto`，带 `width`、`height`、`loading="lazy"`，手机上不横向溢出；一个段落里只有这张图时显示成 figure，说明文字不进选字批注；点图在弹窗里看原尺寸 |
| 纸面、色板 | `.card`、`.paper`、`.plate`、`.plate-soft`、`.glass-row` | |
| 空状态 | `.empty`（`.is-page` 整页、`.compact` 白纸版）、`.empty-tile`、`.empty-title`、`.empty-text`、`.empty-acts` | 小色板记号 + 标题 + 一句话 + 按钮 |
| 提示条 | `.banner` + `.info` / `.ok` / `.warn` / `.revise` / `.reject`，左侧 `.ico` | 白纸 + 彩色记号块 |
| 弹窗、菜单、轻提示 | `.modal`、`.menu`、`.menu-item`、`.toast` | 弹窗的取消按钮用 `CancelButton`（`src/web/components/dialogs.tsx`）；手机上弹窗底部按钮撑满一行 |
| 伸展位 | `.grow` | flex 行里占满剩余宽度（`flex:1; min-width:0`） |
| 品牌 | `LogoMark`（`src/web/components/Logo.tsx`）、`public/favicon.svg` | 色板底上一张白纸，右下角一枚墨色对勾 |

## 图块

正文里的四种图块（```` ```chart ````、```` ```flow ````、```` ```timeline ````、```` ```svg ````），以及在隔离的 iframe 里运行的盒子（```` ```html-box ````、```` ```mermaid ````、```` ```echarts ````）。前三种是 React 画的 SVG 和元素（`src/web/review/blocks/`），样式在 `blocks.css`，根元素都带 `.viz`；SVG 图按图片显示。站点只有浅色，图按白纸设计。

**分类色**：图表的系列按固定顺序取色，不循环（所以最多 8 个系列、饼图最多 8 块）；只用来区分系列，不表达好坏，文字一律用墨色。由 `--hue` 推出，和整站一起换色相，第 1 色就是强调色的色相：

| 变量 | 值（hue 256 时的色相） | |
|---|---|---|
| `--viz-1` | `oklch(.56 .16 var(--hue))` | 蓝（256） |
| `--viz-2` | `oklch(.68 .17 calc(var(--hue) - 211))` | 橙（45） |
| `--viz-3` | `oklch(.68 .12 calc(var(--hue) - 81))` | 青绿（175） |
| `--viz-4` | `oklch(.52 .19 calc(var(--hue) + 34))` | 紫（290） |
| `--viz-5` | `oklch(.66 .16 calc(var(--hue) + 94))` | 粉（350） |
| `--viz-6` | `oklch(.55 .10 calc(var(--hue) - 201))` | 棕（55） |
| `--viz-7` | `oklch(.70 .11 calc(var(--hue) - 36))` | 天蓝（220） |
| `--viz-8` | `oklch(.62 .13 calc(var(--hue) - 121))` | 橄榄绿（135） |

顺序是用 dataviz 的校验脚本（OKLab 色差、Machado 色觉模拟）在所有排列里挑的：相邻两色在红绿色弱下色差 ≥ 12.8、正常视觉下 ≥ 18.2，亮度都在 0.52–0.70、彩度 ≥ 0.10。第 3、7 色和白底对比度不到 3:1，所以柱子上标数值、图例里写名称，并有给读屏软件的文字说明，不只靠颜色。不用琥珀色（它只表示「需要你处理」）。系列用 `.s1` … `.s8` 类名取色（`--c`），不在属性里写颜色。

| 组件 | 类名 | 说明 |
|---|---|---|
| 图表 | `figure.viz.chart` > `.viz-title`、`.viz-legend`（`.viz-key`、`.viz-swatch`）、`.viz-canvas` > `svg.viz-svg`、`.viz-note` | 按容器的实际像素宽度排版（字号不随屏幕缩小）。坐标轴字 12px、`--ink-3`，网格线 `--hair`，零线 `--edge-2`；柱子 4px 圆角（远离 0 的一端），堆叠段之间 2px 白缝；折线 2px，点有白圈。悬停（触屏点一下）出提示框 `.viz-tip`，柱状图该类别有 `--fill` 底带、折线有竖线。饼图、环形图是 `.viz-pie`：图 + 图例行（名称、数值、占比），窄屏图例换到下面 |
| 链路图 | `figure.viz.flow`（`data-dir="right\|down"`）> `.flow-node`（`.flow-box`、`.flow-label`、`.flow-note`）、`.flow-edge.e-*`、`.flow-legend` | 节点是白纸圆角框，进行中描强调色边、有问题描红边。状态记号 `.flow-mark`：完成=绿底对勾，进行中=强调色圆环加点，未开始=空心圈，有问题=红底叹号。连线：默认墨色实线，`active` 强调色加流动的点（`@keyframes flow-dots`，减少动态效果时不动），`idle` 灰色虚线，`broken` 红色虚线加叉。图下面列出用到的记号 |
| 时间线 | `.viz.tl` > `.tl-item.st-*`（`.tl-time`、`.tl-rail` > `.tl-dot`、`.tl-body` > `.tl-title`、`.tl-detail`） | 记号和链路图同一套，竖线连起来。容器宽于 520px 时时间在左边一列，否则在标题上方（容器查询） |
| SVG 图 | `figure.fig.svg-fig` | 和内联图片一样（`<img>` + data 地址，点了看大图），不加描边；显示宽度不超过它声明的宽度和正文宽度 |
| 盒子 | `figure.box.box-<html\|mermaid\|echarts>`（`data-box-state="loading\|ready\|failed\|offline"`）> `.box-frame` > `iframe.box-iframe`、`.box-state`；`figcaption` > `.box-caption`、`.box-note` | ```` ```html-box ````、```` ```mermaid ````、```` ```echarts ```` 的 sandbox iframe（`src/web/review/blocks/Box.tsx`）。白纸底、`--hair` 细描边、`--r-md` 圆角，圈出这是嵌进来的内容；高度按盒子报的内容高度（或写的 `height=`）。加载中、失败（「重新加载」按钮）、离线时盖一层白纸占位，文字 `--ink-3`。图注 `--ink-2`，下面「由 Agent 生成，在隔离的窗口里运行」用 `--fs-xs`、`--ink-3`，是弱提示，不用强调色和琥珀色。盒子里的样子由 Agent 决定，网站只注入浅色、系统字体、无外边距的基础样式 |

## 工作台

工作台（`/s/:spaceId/dashboard/:slug`）是日常进度的入口：空间里有发过快照的工作台时，不带参数打开空间就到这里，侧栏里排第一；看板改叫「历史看板」，留作批阅和历史查询，不再用琥珀色数字。没有工作台的空间不变。

页面在 `src/web/dashboard/`，共用部件在 `parts.tsx`，概览的几块在 `overview/`，其余各块在 `sections/`，自定义视图在 `template/`。颜色的规则和全站一样：琥珀色只表示「等你」，强调色用在「新」和 Agent 的建议上，橙色是快到期、过时、可能不全，红色只给出错和逾期。不显示百分比进度，没有内容就写一句话，不留空卡片；没有批准、执行类按钮，等你定的事只给「去处理」的链接。快照里的文字一律按纯文本显示，时间一律是北京时间。

共用部件和页面骨架：

| 组件 | 类名 | 说明 |
|---|---|---|
| 一块内容 | `Block`，`.db-block` > `.db-block-head`（`h2` > `.n`） | 标题、数量、右边的链接。`sections` 写这一块用到快照的哪几节：来源取不到时标题下出一行橙字 `.db-source-notice`，写明是哪个来源、内容是什么时候的。渲染出错只换掉这一块（`.db-block-failed`，带「再试一次」），别的照常 |
| 没有内容 | `Nothing`，`.db-nothing` | 一句话，`--ink-3` |
| 任务状态 | `TaskStateMark` | 用全站的 `MarkLabel`：准备、在做、复核、验证是光环，返工是橙点，已交付、已完成是对勾，只有「等你」用琥珀点 |
| 项目现在怎样、系统状态 | `LeadMark`、`HealthMark` | 也用 `MarkLabel`：受阻、有提醒是橙点，在做是光环，在等、状态不明是空心圈，已交付、正常是对勾，有问题是红叉，只有「等你决定」用琥珀点 |
| 「新」 | `UnreadMark`，`.db-new` | 强调色浅底小标签。只看本人上次点「都看过了」之后有没有变，和批阅无关 |
| 链接 | `Links`、`PageLink`，`.db-links`、`.db-k` | 外部链接在新标签页打开；本空间的页面用站内链接，找不到时只显示文字 |
| 时间、截止 | `Time`；`DeadlineMark`、`DeadlineMarks`、`Due`，`.db-due`（`.soon`、`.over`） | 相对时间，悬停看完整的北京时间。两种截止说法不同：业务截止「3 天后截止」，最晚要本人定「3 天内要定」；只有日期的不说钟点，那一天过完才算逾期；估的写「预计」。一天内到期橙色，逾期红色。下次核对（`next_check_at`）不是截止，另写成「下次核对」 |
| 页头 | `.db-head` > `.db-head-top`（`h1`、`.db-head-links`）、`.db-head-meta`（`.is-stale`、`.db-head-new`）、`.db-head-btns`、`.db-head-hint` | 名字旁边一行文字链接：「待处理」（带数字）「全部页面」「历史看板」，不做成按钮；下面写多久前核对、上次看过之后有几处变化；右边是「自定义视图」「都看过了」，下面一行小字说明它只记看到哪里。太久没核对、没取到新内容时，内容上方另有一条 `.banner.revise` |
| 分块导航 | `DashboardNav`，`.db-nav` > `.seg.db-tabs`、`.db-nav-note` | 粘在顶栏下面，底色和页面背板一样；窄屏横着滑，当前这一块自动露出来。「待决定」带琥珀色数字，「系统状态」不正常时带记号。页头滚出去以后，过时的提醒写在右边（窄屏不显示） |
| 新变化提示 | `.db-head-arrived`、`.db-arrived`（`.db-arrived-go`、`.db-arrived-close`） | 「有 N 处新变化」：页头那一行看得见时写在里面，滚下去以后是浮在导航下面的强调色药丸。不推动内容、不抢滚动位置，点了滚到概览里最近的变化。药丸不加入场动画（Firefox 里会让正在看的内容被推走） |
| 概览第一块 | `.db-lead.plate-soft` > `.db-says`（`.db-say`）、`.db-stuck`、`.db-need`（`.is-line`、`.is-open`、`.is-kept`） | 一句大字写几件等你定、几件在做、几件受阻，数字能点；`.db-stuck` 点名受阻的是哪几个项目。下面是等你定的事，卡片见「等你定的」，先后照发布方写的，没写的按截止早晚。只有一两件时摊开；再多压成一行一件（`.is-line`）、列三件，建议和影响点一下展开。744px 以下都收着，超过两件只列最急的一件。摊开过、点开过的（`.is-kept`）来了更急的也照样列着、开着，可以自己收起。尾行写还有几件、其中几件有截止，已逾期、快到期的点名件数 |
| 概览的项目 | `.db-cards` > `.db-project` > `.db-project-head`、`.db-project-sum`、`.db-project-next`、`.db-project-work`（`.db-work`） | 一个项目一张白纸：现状和下一步、手上的事，按等你、受阻、在做、在等排，最多四行，每一类先各占一行。1180px 以上够宽时两张并排，以下收成名字、阶段、状态和一句现状，点一下展开（`.is-open`），先列五个，其余（`.is-extra`）在「还有 N 个项目」里。没动作的项目合成一张 `.db-quiet`，每个一行 |
| 概览的变化 | `.db-changes` > `.db-change-list` > `.db-change`（`.is-new`）、`.db-seen` | 1180px 以上在右边一栏，从最上面开始；窄了排在项目后面，只列三处；`.db-seen` 是「上次看到这里」的分隔线 |

各块里的列表、筛选和行，同类内容用同一套（`sections/rows.tsx`）。行按所在白纸的宽度排（容器查询）：窄的状态和时间在上、正文在下，宽的各占一列对齐。

| 组件 | 类名 | 说明 |
|---|---|---|
| 分组、分栏 | `.ds-group` > `.ds-group-head`，`.ds-split`、`.ds-cols` | 按项目、按天或按类型分组；两栏、三栏窄了依次收成一栏 |
| 筛选条 | `.ds-filter` > `.ds-search`、`.ds-pick`、`.ds-choices` > `.ds-choice` | 搜索框、下拉、一排条件，选中的条件是深墨底。没有结果时 `.ds-nomatch` 写明按什么找的，给「清除筛选」 |
| 列表和行 | `.ds-list` > `.ds-row`（`.ds-state`、`.ds-main`、`.ds-next`、`.ds-side`、`.ds-caret`） | 一组一张白纸，行之间细分隔线 |
| 任务 | `TaskRow`，`.ds-task`（`.is-target`）、`.ds-stage`、`.ds-hold`、`.ds-row-more` > `.ds-facts` | 状态（`TaskMark`，在等的写明等谁）旁边是走到哪一步；点开看上次成果、下一步、依赖、谁在做和证据；`.ds-hold` 写卡在哪、在等什么、下次核对、可以先做什么。从链接跳过来的那一条底色亮一下 |
| 一件事分几份 | `.ds-family` > `.ds-family-head`、`.ds-parts`（`PartsLine`、`PartOf`） | 标题写「4 份：1 在做、1 等你……」，自己不计数；各份缩进一格、左边一条细线，状态、成果、证据都是它自己的，做完的收在这件事里。单独列出一份时写「属于「…」」 |
| 效果验证 | `VerificationMark`，`.ds-verify`、`.ds-verdict` | 六种状态的记号各不相同，和「已交付」的对勾分得开：该验证了橙点、没有效果红叉、还说不准空心圈、没写怎么算有效横杠、没到时候暂停、有效绿勾。没有验证记录的任务什么都不写 |
| 等你定的 | `AskCard`（`dashboard-asks.css`），`.db-need`（`.is-full`）> `.db-need-from`、`.db-need-advice`（`.db-need-rec`、`.db-need-change`）、`.db-need-side`、`.db-need-more`；`.ds-tell` | 概览、待决定、项目详情共用一张卡：第一行是项目、「本期重点」、「新」和两个截止，标题是原问题，下面建议（强调色 ✦）、理由、影响、现状，长的限行数，展开看全文、依据、关联任务和授权。建议变过的标「建议变了」，展开后原来和现在对照。没有建议时写为什么。没有页面可去时写「在和 Agent 的对话里告诉它」。已经批过、快照还没跟上的不计数，收在「你已处理，等 Agent 更新」里 |
| 动态 | `.ds-events` > `.ds-event.k-*`（`.ds-clock`、`.ds-dot`）、`.ds-divider` | 按天分组，圆点区分种类：结果绿、决定墨、受阻橙、进展和更正空心。分隔线写「上次看到这里」 |
| 日程、承诺 | `.ds-slot`（`.is-over`） | 左边时间或截止，右边正文；过去的和已了结的变淡 |
| 自动代办、资料、汇报 | `.ds-action`、`.ds-material`、`.ds-report` | 自动代办没写依据的，橙字标「没写依据」 |
| 系统状态 | `.ds-panel`、`.ds-health`、`.ds-source`、`.ds-metrics` | 整体状态、问题、各来源和指标 |
| 收起的一段 | `.ds-fold` > `.ds-fold-body` | 已完成、过去的、已了结的默认收起，标题写有几条 |
| 项目详情 | `.ds-pd` > `.ds-pd-head.plate-soft`、`.ds-now` | 页头里并排两张白纸：现状、下一步 |

自定义视图：

| 组件 | 类名 | 说明 |
|---|---|---|
| 沙箱窗口 | `TemplateFrame`，`.tpl`（`data-tpl-state="loading\|ready\|offline"`）> `.tpl-frame` > `iframe.tpl-iframe`、`.tpl-state`；`.tpl-note` | 全宽，不加边框和底色，高度跟着内容走，整页一起滚动；下面一行小字「自定义视图，在隔离的窗口里运行」。没显示出来时换回概览，上方一条 `.banner.revise` 写原因，带「再试一次」 |
| 管理弹窗 | `TemplateManager`，`.tplm`：`.tplm-list` > `.tplm-row`，`.tplm-editor` > `.tplm-code`，`.tplm-check`，`.tplm-preview` | 各版列表、编辑、检查结果（绿、橙、红浅底）、预览。手机上一行一栏 |

自定义视图的样子由模板决定；网站给它注入盒子的基础样式和一组同名的设计变量，模板写 `var(--ink)`、`var(--hair)` 就能和网站保持一致。

颗粒纹理 `src/web/assets/grain.png` 由 `node scripts/make-grain.mjs [种子] [透明度系数]` 生成（64×64，约 2.5 KB），随构建打包，由本站提供。透明度系数（默认 0.6）烘进图片，`body`、`.plate`、`.plate-soft` 把它作为最上层背景直接叠在渐变上，不另设 opacity。
