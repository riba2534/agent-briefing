---
title: 盒子示例：三种盒子
summary: Mermaid、ECharts 各一个，两个 HTML Box（一个跟着内容长高，一个固定高度、内容比盒子宽）；浏览器检查和截图用。
type: report
outcome: done
slug: box-demo
---

## 做了什么

```mermaid 摘要任务的流程
flowchart LR
  A[飞书群消息] --> B(摘要任务)
  B --> C{模型归纳}
  C -->|成功| D[展示页]
  C -->|超时| B
```

```echarts 各群的消息量和有效话题
{
  "tooltip": {"trigger": "axis"},
  "legend": {"data": ["消息数", "有效话题"]},
  "xAxis": {"type": "category", "data": ["研发群", "产品群", "值班群", "闲聊群"]},
  "yAxis": [{"type": "value", "name": "消息数"}, {"type": "value", "name": "话题"}],
  "series": [
    {"name": "消息数", "type": "bar", "data": [820, 460, 310, 1290]},
    {"name": "有效话题", "type": "line", "yAxisIndex": 1, "data": [14, 9, 6, 2]}
  ]
}
```

## 结果

```html-box 跟着内容长高
<div id="auto" style="height:230px;border-radius:8px;background:#eef3fb;display:flex;align-items:center;justify-content:center">这一块 230 像素高</div>
```

```html-box height=200 固定高度，内容比盒子宽
<div id="wide" style="width:900px;height:320px;background:linear-gradient(90deg,#eef3fb,#fde7d9)">900 像素宽、320 像素高，在盒子里滚动</div>
```

## 下一步

没有。
