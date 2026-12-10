---
title: 数据库每日备份
type: item
slug: db-backup
path: /基础设施
summary: 备份脚本在测试机上连跑 3 天都成功，等你定备份保留多久，定了就上线。
state: needs_you
stage: { steps: [调研, 出方案, 实施, 验收], current: 出方案 }
next: 在「备份保留多久」那份方案里选 30 天还是 90 天
due: 2026-12-20
refresh: 1d
links:
  - { label: 备份脚本 PR, url: https://github.com/owner/repo/pull/42 }
changes: 测试机连跑 3 天都成功，进入「出方案」
---

## 现状

两个服务的数据库每天 03:00 生成快照、加密后传到对象存储。测试机上已经连跑 3 天，每次 3 秒左右，服务读写不受影响。

```metrics
测试机连跑: 3 天
单次耗时: 3 秒
每份大小: 41 MB
```

## 还差什么

- [x] 快照、加密、上传脚本
- [ ] 保留多久（等你在方案里选）
- [ ] 上线后第一周做一次恢复演练
