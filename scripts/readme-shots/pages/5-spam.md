---
title: 评论区反垃圾方案
summary: 博客评论区每天收到 300 多条垃圾评论。对比了三种拦截方式，需要你选一种。
path: /产品
slug: comment-antispam
recommendation: 先上关键词规则加发帖频率限制，不引入第三方服务。
---

## 背景
最近两周垃圾评论从每天 40 条涨到 300 多条，运营每天要花一小时手动删。

## 需要你决定
```decision
id: method
question: 用哪种方式拦截？
type: single
options: [关键词规则加频率限制, 第三方反垃圾服务, 评论先审后发]
recommended: 关键词规则加频率限制
reason: 能拦住九成以上，不把评论内容发给第三方。
allow_other: true
```
