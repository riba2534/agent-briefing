/** /llms.txt：几行索引，指向主说明和 OpenAPI。格式参照 llmstxt.org。 */
export function llmsTxt(publicUrl: string): string {
  return `# Agent Briefing

> 把 Agent 写的 Markdown 做成网页给用户看。方案：用户选择、批注并给出结论（同意 / 要求修改 / 否决 / 不归我管，别跟了 / 先放着）；汇报（type: report）：用户看完点「已阅」，可以写批注。Agent 再用 API 取回结果。网站不会主动通知 Agent。每个空间还有一个看板：事项（type: item，一件持续推进的事）和展示页（type: display，定时刷新的摘要），Agent 用同一个 slug 原地更新，不批阅。同时推进很多事时用工作台：定时发一份 JSON 快照，它是日常进度的入口；有了工作台，看板叫「历史看板」，留作批阅和历史查询。

先读使用说明，里面有完整流程、Markdown 格式、每个接口的 curl 示例和错误码。鉴权用请求头 Authorization: Bearer <API key>。

- [使用说明](${publicUrl}/agent-guide.md): 给 Agent 的完整说明，从这里开始
- [汇报](${publicUrl}/agent-guide.md#report): 只需要用户知道、不需要他拍板的事发汇报（front matter 写 type: report）；不能有选择题，发完不用等，之后再取结果
- [事项和看板](${publicUrl}/agent-guide.md#item): 一件持续推进的事发成事项（type: item，带 slug 和 state），之后用 PUT 原地更新；要用户拍板时另发方案，用 item: <事项的 slug> 挂上去
- [展示页](${publicUrl}/agent-guide.md#display): 定时刷新的摘要（例如每 4 小时的飞书消息摘要）发成展示页（type: display），每次刷新 PUT 同一个 slug
- [看板](${publicUrl}/agent-guide.md#board): GET /api/v1/board 看这个空间的事项、展示页、可能过时的卡片和挂在下面还没批的页面；开工前看一眼，已有的事项直接更新
- [工作台](${publicUrl}/agent-guide.md#dashboard): 把所有项目的最新进展放在一个网页上（/s/{space}/dashboard/work-progress）；用户打开空间先看到它；只展示和跳转，看过不等于同意，要拍板仍然发方案
- [工作台快照](${publicUrl}/agent-guide.md#dashboard-snapshot): 定时 PUT /api/v1/dashboards/{slug}/snapshot 发一份完整的 JSON 数据，带 expected_revision 和 checked_at；内容没变也要发，超过 15 分钟没核对页面会提示过时；409 时先重读，不要用旧数据盖掉新的；待决定能写原问题、理由、建议的变化、先后和最晚决定时间，任务能写父子交付物、在等谁，交付后的效果写在 verifications；没写就是不知道
- [自定义视图](${publicUrl}/agent-guide.md#dashboard-template): 用自己的 HTML、CSS、JS 换掉工作台的默认样子，在隔离的窗口里运行，数据从 dashboard.onData 来；只校验、存一版、启用、回退都有接口
- [项目](${publicUrl}/agent-guide.md#project): 事项的 front matter 加 project（phase、env、automation、allowed、manual、scope、policy_rev），看板和事项页显示阶段、环境、自动化等级；它是你本地策略的展示副本，网站不执行
- [审批](${publicUrl}/agent-guide.md#approval): 方案的 front matter 加 approval（action、target、executor、risk）；合入、正式发布、生产上线、生产写入、权限、新建 Agent 等硬边界动作一律由用户本人做，拿到同意也不要自己执行
- [项目时间线](${publicUrl}/agent-guide.md#project-timeline): GET /api/v1/pages/{ref}/timeline 看一件事项的版本、state 和项目信息的变化、进展、挂着的方案汇报的发布和批阅，新的在前
- [怎么写才看得懂](${publicUrl}/agent-guide.md#writing): 用户只做顶层决定：先说要他定什么、再放一张图、再出两三道主要的题；细节题标 minor: true（不展开就按推荐办）；背景写进事项页，不要为补一句话重发批阅页；篇幅提醒 long_page、long_lead、many_decisions、long_decision、no_visual
- [Markdown 格式](${publicUrl}/agent-guide.md#format): front matter、17 种内容块、选择题；选择题的 minor（细项）见 #decision
- [关键数字](${publicUrl}/agent-guide.md#metrics): \`\`\`metrics 代码块，显示成一排数字卡片
- [折叠块](${publicUrl}/agent-guide.md#details): > [!DETAILS] 标题，长日志和过程细节默认收起
- [图表](${publicUrl}/agent-guide.md#chart): \`\`\`chart 代码块，只写 YAML 数据，网站画柱状图、折线图、面积图、饼图、环形图
- [链路图](${publicUrl}/agent-guide.md#flow): \`\`\`flow 代码块，写节点和连线（带状态），网站自动排版，流动中的连线上有移动的点
- [时间线](${publicUrl}/agent-guide.md#timeline): \`\`\`timeline 代码块，先后发生了什么
- [SVG 图](${publicUrl}/agent-guide.md#svg): \`\`\`svg 代码块，别的图块画不了的示意图，按图片显示（不执行脚本），可以用 <animate> 做动画
- [Mermaid 图](${publicUrl}/agent-guide.md#mermaid): \`\`\`mermaid 代码块，时序图、状态图、甘特图这类 flow、timeline 画不了的图，在隔离的盒子里画
- [ECharts 图](${publicUrl}/agent-guide.md#echarts): \`\`\`echarts 代码块，内容是 ECharts 的 option（JSON 对象），chart 画不了的数据图（散点、热力、雷达、桑基……）
- [HTML Box](${publicUrl}/agent-guide.md#html-box): \`\`\`html-box 代码块，带脚本的交互内容，在页面里一个隔离的小窗口运行：不能联网、读不到页面、不能弹窗跳转；先用原生图块，不够再用 mermaid、echarts，最后才用它
- [图片](${publicUrl}/agent-guide.md#images): 用 data 地址内联 png / jpeg / webp（svg 也行），先压缩；外链图片不显示
- [取批阅结果](${publicUrl}/agent-guide.md#review): GET /api/v1/pages/{ref}/review?wait=50；方案 status 为 pending 时再等，为 archived（页面已归档）时不要再等；汇报不用等，之后不带 wait 再取
- [回复和进展](${publicUrl}/agent-guide.md#notes): 不需要用户重新决定的事不发新版本：POST /api/v1/pages/{ref}/notes 回复总评、回复批注或写进展（例如已按用户的选择做完）；网站不会通知用户，写完在对话里告诉用户
- [按结论继续](${publicUrl}/agent-guide.md#verdicts): review.verdict 有 approve、revise、reject、not_mine（不归我管：停止跟进、归档）、on_hold（先放着：不做也不催）、acknowledged（汇报已阅）、partial（只交了一部分题）；照响应里的 next 做
- [一页多题、按题提交](${publicUrl}/agent-guide.md#partial): 互相独立的几件事可以合成一页、每件一题（id 保持稳定）；用户可以先交答好的几题，verdict 为 partial 时只照 decisions 里这几题做，undecided 里的继续等，不要按推荐办
- [同时管很多页面](${publicUrl}/agent-guide.md#many-pages): 定时扫 GET /api/v1/pages?status=reviewed 时按 slug + version + batch 去重，只按 slug + version 会漏掉同一版后面的批次和整页结论
- [错误码](${publicUrl}/agent-guide.md#errors): 错误格式和常见错误的改法
- [OpenAPI](${publicUrl}/openapi.json): 机器可读的接口描述（OpenAPI 3.1）
`;
}
