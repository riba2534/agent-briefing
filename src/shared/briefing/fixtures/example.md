---
title: 数据库每日备份方案
summary: 给博客和记账两个服务的 SQLite 数据库加每日自动备份。方案已经试跑，需要你定存储位置和保留时长，确认后开始实施。
path: /基础设施/备份
slug: db-daily-backup
stage: { steps: [调研, 出方案, 实施, 验收], current: 出方案 }
recommendation: 每天 03:00 用 VACUUM INTO 生成快照，加密后传到对象存储，保留 30 天。
---

## 背景
两个服务的数据都在服务器本地的 SQLite 文件里，目前没有任何备份。上周磁盘告警后你提到要补上。

## 做了什么
- [x] 盘点数据：`blog.db` 120 MB，`ledger.db` 8 MB
- [x] 试跑 `VACUUM INTO`，两个库合计耗时 3 秒，期间服务可正常读写
- [ ] 定时任务和上传脚本（等你确认方案后再做）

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
question: 备份存到哪里？
type: single
options:
  - { id: s3, label: 对象存储（S3 兼容）, detail: 每月约 5 元；和服务器不在同一机房 }
  - { id: nas, label: 家里的 NAS, detail: 不花钱；依赖家里网络和 NAS 一直在线 }
  - { id: disk, label: 服务器上另一块盘, detail: 最快；服务器整机故障时会一起丢 }
recommended: s3
reason: 成本低，而且和服务器分开放，整机故障也能恢复。
allow_other: true
```

```decision
id: retention
question: 备份保留多久？
type: single
options: [7 天, 30 天, 90 天]
recommended: 30 天
reason: 30 天足够发现大多数误删，占用约 4 GB。
```

```decision
id: notify
question: 备份失败时怎么通知你？
type: multi
options: [发邮件, 在这个空间建一个待批阅页面, 不用通知，我每周自己看日志]
recommended: 发邮件
required: false
```

```decision
id: extra
question: 还有其他要一起备份的文件吗？
type: text
placeholder: 例如 Caddy 的配置目录；没有就留空
required: false
```

## 风险
- 对象存储的访问凭据要放在服务器上。凭据泄露后，别人能读到加密的备份文件，但没有私钥无法解密。

## 下一步
你确认后，我会写定时任务和上传脚本，跑通一次完整的备份和恢复，再交一版给你验收。
