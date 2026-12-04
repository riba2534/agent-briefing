---
title: 升级 Node 到 26
summary: 把服务的运行时从 Node 24 升到 26，需要你定什么时候升级。
slug: node-26-upgrade
path: /运维
---

## 背景
Node 24 明年进入维护期，测试已经在 Node 26 上跑通。

## 需要你决定
```decision
id: when
question: 什么时候升级？
type: single
options: [今晚, 周末]
recommended: 周末
reason: 周末流量低，出问题有时间回滚。
```
