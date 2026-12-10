---
title: 图块示例：消息摘要这一周
summary: 链路图、图表、时间线、SVG 各一个，外加一张内联 SVG 图片；浏览器检查和截图用。
type: report
outcome: partial
slug: blocks-demo
---

## 做了什么

```flow
title: 消息摘要链路
nodes:
  - { id: lark, label: 飞书群消息, state: done }
  - { id: job, label: 摘要任务, note: 每 4 小时, state: current }
  - { id: llm, label: 模型归纳, state: done }
  - { id: board, label: 看板展示页, state: todo }
edges:
  - { from: lark, to: job, state: active }
  - { from: job, to: llm, label: 分批 }
  - { from: llm, to: board, state: idle }
  - { from: llm, to: job, label: 超时重试, state: broken }
```

```timeline
- { time: 12-08 09:00, title: 上线第一版, state: done }
- { time: 12-09 14:30, title: 群消息太多，归纳超时, detail: 一次取 2000 条消息，模型 60 秒没返回, state: problem }
- { time: 12-10 10:00, title: 改成分批归纳, detail: 每批 200 条，再合并, state: done }
- { time: 现在, title: 接入看板, state: current }
- { time: 下周, title: 加上私聊摘要, state: todo }
```

## 结果

```chart
title: 每天处理的消息数
unit: 条
x: [周一, 周二, 周三, 周四, 周五, 周六, 周日]
series:
  - { name: 群聊, data: [320, 410, 380, 450, 520, 120, 90] }
  - { name: 私聊, data: [80, 95, 70, 110, 130, 40, 20] }
note: 周末群聊少，摘要也短
```

```chart
type: line
title: 每次摘要的耗时
unit: 秒
x: [0 点, 4 点, 8 点, 12 点, 16 点, 20 点]
series:
  - { name: P50, data: [12, 11, 18, 22, 20, 14] }
  - { name: P95, data: [30, 28, 41, 55, 47, 33] }
```

```chart
type: donut
title: 摘要里的话题
unit: 条
data: { 发布: 12, 故障: 5, 需求: 9, 其他: 4 }
```

```chart
horizontal: true
title: 各群的消息数
data: { 研发大群: 820, 发布通知群: 310, 值班群: 260, 产品讨论群: 140 }
```

```svg 一天 6 次摘要，橙色的点是正在跑的那一次
<svg viewBox="0 0 640 150" xmlns="http://www.w3.org/2000/svg" font-family="system-ui, sans-serif">
  <rect x="0.5" y="0.5" width="639" height="149" rx="14" fill="#f6f8fc" stroke="#dde3ee"/>
  <text x="24" y="36" font-size="15" font-weight="600" fill="#1f2937">一天 6 次摘要</text>
  <line x1="48" y1="88" x2="592" y2="88" stroke="#c7d0e0" stroke-width="2"/>
  <g font-size="13" fill="#5b6474" text-anchor="middle">
    <circle cx="48" cy="88" r="6" fill="#3b6fd6"/><text x="48" y="120">0:00</text>
    <circle cx="156.8" cy="88" r="6" fill="#3b6fd6"/><text x="156.8" y="120">4:00</text>
    <circle cx="265.6" cy="88" r="6" fill="#3b6fd6"/><text x="265.6" y="120">8:00</text>
    <circle cx="374.4" cy="88" r="6" fill="#3b6fd6"/><text x="374.4" y="120">12:00</text>
    <circle cx="483.2" cy="88" r="6" fill="#3b6fd6"/><text x="483.2" y="120">16:00</text>
    <circle cx="592" cy="88" r="6" fill="#3b6fd6"/><text x="592" y="120">20:00</text>
  </g>
  <circle cy="88" r="5" fill="#e8743b">
    <animate attributeName="cx" from="48" to="592" dur="6s" repeatCount="indefinite"/>
  </circle>
</svg>
```

![群消息经过摘要任务变成摘要](data:image/svg+xml;base64,PHN2ZyB2aWV3Qm94PSIwIDAgMzIwIDcyIiB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIGZvbnQtZmFtaWx5PSJzeXN0ZW0tdWksIHNhbnMtc2VyaWYiIGZvbnQtc2l6ZT0iMTMiPjxyZWN0IHg9IjEiIHk9IjE2IiB3aWR0aD0iMTEwIiBoZWlnaHQ9IjQwIiByeD0iMTAiIGZpbGw9IiNmZmYiIHN0cm9rZT0iIzlhYTZiZCIvPjx0ZXh0IHg9IjU2IiB5PSI0MSIgdGV4dC1hbmNob3I9Im1pZGRsZSIgZmlsbD0iIzFmMjkzNyI+576k5raI5oGvPC90ZXh0PjxwYXRoIGQ9Ik0xMTggMzZoNzYiIHN0cm9rZT0iIzNiNmZkNiIgc3Ryb2tlLXdpZHRoPSIyIi8+PHBhdGggZD0iTTIwMCAzNmwtOC01djEweiIgZmlsbD0iIzNiNmZkNiIvPjxyZWN0IHg9IjIwOCIgeT0iMTYiIHdpZHRoPSIxMTAiIGhlaWdodD0iNDAiIHJ4PSIxMCIgZmlsbD0iI2ZmZiIgc3Ryb2tlPSIjOWFhNmJkIi8+PHRleHQgeD0iMjYzIiB5PSI0MSIgdGV4dC1hbmNob3I9Im1pZGRsZSIgZmlsbD0iIzFmMjkzNyI+5pGY6KaBPC90ZXh0Pjwvc3ZnPg==)

## 下一步

接入看板以后，再加私聊摘要。
