---
title: 运行时升级到 Node 26
summary: 官网后端从 Node 24 升到 26，测试已经全部通过。需要你定升级时间。
path: /运维
slug: node-runtime-upgrade
recommendation: 周三上午先升级预发环境，观察一天后再升级生产。
---

## 背景
Node 24 明年进入维护期。测试环境已经在 Node 26 上跑通全部 412 个测试。

## 需要你决定
```decision
id: when
question: 什么时候升级生产？
type: single
options: [本周三, 下周一]
recommended: 本周三
reason: 预发环境观察一天就够，不必再等一周。
```
