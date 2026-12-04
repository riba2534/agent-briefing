---
title: 访问日志保留策略
summary: 访问日志已经占了 120 GB。建议改为热数据 14 天、归档 180 天，需要你确认。
path: /运维
slug: access-log-retention
recommendation: 热数据保留 14 天，之后压缩归档到对象存储，归档保留 180 天。
---

## 背景
访问日志目前全部保留在服务器上，已经占用 120 GB，每月增长约 15 GB。

## 需要你决定
```decision
id: archive
question: 归档保留多久？
type: single
options: [90 天, 180 天, 1 年]
recommended: 180 天
```
