---
title: 浏览器检查：带细项的长页面
summary: 和长页面一样的正文，选择题里有三道细项（minor）：两道单选、一道填空，夹在主要的题之间，用来检查收起的细项和展开后的卡片。
path: /检查
slug: e2e-minor
stage: { steps: [调研, 出方案, 实施, 验收], current: 出方案 }
recommendation: 按推荐选即可；这一页只用于本机检查。
---

## 背景
两个服务的数据都在服务器本地的 SQLite 文件里，目前没有任何备份。上周磁盘告警后你提到要补上。这一段写得长一些，在平板竖屏上会折成三到四行，用来检查一段正文的每一行能不能完整露在提交栏上方。

第二段：恢复流程还没演练过。建议实施后第一周做一次恢复测试，确认备份真的能用。对象存储的访问凭据要放在服务器上，凭据泄露后别人能读到加密的备份文件，但没有私钥无法解密。

## 做了什么
- [x] 盘点数据：`blog.db` 120 MB，`ledger.db` 8 MB
- [x] 试跑 `VACUUM INTO`，两个库合计耗时 3 秒，期间服务可正常读写
- [ ] 定时任务和上传脚本（等你确认方案后再做）
- 把三台机器的磁盘用量拉了一遍，最满的一台还剩 41%

## 方案
| 步骤 | 做法 | 频率 |
|---|---|---|
| 生成快照 | `VACUUM INTO` 到临时目录 | 每天 03:00 |
| 加密并上传 | age 公钥加密后传到存储位置（见决策 1） | 每次 |
| 清理 | 删除超出保留期的旧备份（见决策 2） | 每天 |

> [!WARNING]
> 恢复流程还没演练过。建议实施后第一周做一次恢复测试，确认备份真的能用。

## 需要你决定
```decision
id: storage
question: 备份存到哪里？这道题的选项都带一行说明，卡片比较高
type: single
options:
  - { id: s3, label: 对象存储（S3 兼容）, detail: 每月约 5 元；和服务器不在同一机房，整机故障也能恢复，恢复时要从公网下载，速度取决于带宽 }
  - { id: nas, label: 家里的 NAS, detail: 不花钱；依赖家里网络和 NAS 一直在线，停电或断网时这一天的备份会失败，需要补传 }
  - { id: disk, label: 服务器上另一块盘, detail: 最快；服务器整机故障时会一起丢，只能防误删，不能防机器坏 }
  - { id: two, label: 对象存储和 NAS 各存一份, detail: 最稳；每月约 5 元，多一份上传脚本要维护 }
recommended: s3
reason: 成本低，而且和服务器分开放，整机故障也能恢复。
allow_other: true
```

```decision
id: compress
question: 备份文件用哪种压缩？
type: single
options:
  - { id: zstd, label: zstd, detail: 压得更小，解压更快 }
  - { id: gzip, label: gzip, detail: 哪里都能解开 }
recommended: zstd
reason: 两个库加起来只有一百多 MB，差别不大，按快的来。
minor: true
```

中间插一段正文，让题目之间有距离：确认存储位置以后，保留时长决定了占用的空间和能找回多久以前的数据。

```decision
id: retention
question: 备份保留多久？
type: single
options: [7 天, 30 天, 90 天, 一年]
recommended: 30 天
reason: 30 天足够发现大多数误删，占用约 4 GB。
minor: true
```

```decision
id: notify
question: 备份失败时怎么通知你？
type: multi
options:
  - { id: mail, label: 发邮件, detail: 发到你的个人邮箱，失败的那一次马上发 }
  - { id: page, label: 在这个空间建一个待批阅页面, detail: 会出现在待批阅列表里，和其他页面一起处理 }
  - { id: feishu, label: 发飞书消息, detail: 发给你本人，带失败原因和日志链接 }
  - { id: none, label: 不用通知，我每周自己看日志, detail: 日志在服务器的 backup.log 里 }
recommended: [mail, feishu]
required: false
```

```decision
id: extra
question: 还有其他要一起备份的文件吗？
type: text
placeholder: 例如 Caddy 的配置目录；没有就留空
minor: true
```

## 风险
- 对象存储的访问凭据要放在服务器上。凭据泄露后，别人能读到加密的备份文件，但没有私钥无法解密。
- 恢复演练要停服务几分钟，选在凌晨做。
- 加密用的私钥只在你的电脑上有一份，丢了就解不开所有备份，建议另存一份到密码管理器。

## 下一步
你确认后，我会写定时任务和上传脚本，跑通一次完整的备份和恢复，再交一版给你验收。

```decision
id: when
question: 什么时候开始实施？
type: single
options:
  - { id: now, label: 今天就开始, detail: 今晚 03:00 跑第一次 }
  - { id: weekend, label: 周末再做, detail: 周六白天做，周日凌晨跑第一次 }
recommended: now
```

最后一段正文：这一页的最后一行，用来检查页面最底部的留白够不够，最后一行能不能滚到提交栏上方完整露出来。
