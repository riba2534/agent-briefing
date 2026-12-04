---
title: 数据库每日备份方案
summary: 给订单库加每日自动备份。需要你定备份存在哪里、保留多久，确认后开始实施。
path: /基础设施/备份
slug: db-daily-backup
stage: { steps: [调研, 出方案, 实施, 验收], current: 出方案 }
recommendation: 每天 03:00 生成快照，加密后传到对象存储，保留 30 天。
---

## 背景
订单库目前只有每周一次的手动导出，最长会丢 7 天数据。

## 需要你决定
```decision
id: storage
question: 备份存到哪里？
type: single
options:
  - { id: s3, label: 对象存储（S3 兼容）, detail: 每月约 5 元；和服务器不在同一机房 }
  - { id: disk, label: 服务器上另一块盘, detail: 最快；整机故障时会一起丢 }
recommended: s3
reason: 成本低，而且和服务器分开放，整机故障也能恢复。
```

```decision
id: retention
question: 备份保留多久？
type: single
options: [7 天, 30 天, 90 天]
recommended: 30 天
```
