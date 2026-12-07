---
type: report
title: 浏览器检查：长汇报
summary: 用来检查汇报页的提交栏、批注入口、关键数字、折叠块和图片会不会盖住正文的长汇报。正文有段落、列表、表格、提示框、关键数字、折叠块和一张内联图片。
path: /检查
slug: e2e-report
outcome: partial
links:
  - { label: "PR #13", url: https://github.com/riba2534/agent-briefing/pull/13 }
  - https://example.com/docs/report
stage: { steps: [开发, 上线, 验证], current: 验证 }
---

## 做了什么
- [x] 给备份脚本加了加密：age 公钥加密后上传，私钥只在你的电脑上
- [x] 试跑三次完整备份和一次恢复，恢复出来的库 quick_check 通过
- [ ] 异地备份（等 NAS 的网络问题修好再做）
- 把三台机器的磁盘用量拉了一遍，最满的一台还剩 41%

这一段写得长一些，在平板竖屏上会折成三到四行，用来检查一段正文的每一行能不能完整露在提交栏上方。汇报不需要你决定什么，看完点「已阅」就行；有意见可以写批注，Agent 会在下次取结果时看到。

## 结果
```metrics
- { label: 改动文件, value: "12", detail: 新增 3 个 }
- { label: 测试, value: 795 项通过 }
- { label: 备份耗时, value: 3.2 秒 }
- { label: 首屏增长, value: +2.1 KB, detail: gzip 后 }
```

| 库 | 大小 | 快照耗时 | 恢复耗时 |
|---|---|---|---|
| blog.db | 120 MB | 2.6 秒 | 4.1 秒 |
| ledger.db | 8 MB | 0.4 秒 | 0.7 秒 |

下面这张图是最近 8 天每天备份的耗时（示意）：

![最近 8 天的备份耗时](data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAA8AAAAGkCAIAAABxTtupAAAUMElEQVR42u3asU0DQRRFUZdICZSxlTihA5dD7GSkiSeEgMQBCSHelebPPh/pVLDo6j9Gvnx9/1RpfQAAwHxHRuylcEADAMDpGNAAAGBAAwCAAQ0AAAY0AAAY0AAAYEADAAAGNAAAGNAAAGBAAwCAAQ0AAAY0AAAY0AAAgAENAAAGNAAAGNAAAGBAAwCAAQ0AAAY0AABgQAMAgAENAAAGNAAAGNAAAGBAAwCAAQ0AABjQAABgQAMAgAENAAAGNAAAGNAAAGBAAwAABjQAABjQAABgQAMAgAENAAAGNAAAGNAAAIABDQAABjQAABjQAABgQAMAgAENAAAGNAAAYEADAIABDQAABjQAABjQAABgQAMAgAENAAAY0AAAYEADAIABDQAABjQAABjQAABgQAMAAAY0AAAY0AAAYEADAIABDQAABvT/tD4AAGA+L9AAAOAnHAAAYEADAIABDQDADNttC2NAAwBgQBvQAAAY0Aa0AQ0AYEAb0AY0AIABbUAb0AAAGNAGNAAABrQBDQCAAW1AAwBgQBvQBjQAgAFtQBvQAAAGtAFtQAMAYEAb0AAAGNAGNAAABrQBDQCAAW1AG9AAAAa0AW1AAwAY0Aa0AQ0AgAFtQAPA+u7XtzD+pga0AW1AA4ABbUAb0Aa0AQ0ABrQBjQFtQAOAAW1AY0Ab0ABgQBvQGNAGNABgQGNAG9AGNAAY0P6mBrQBbUADgAFtQBvQBrQBDQAGtAGNAW1AA4ABbUBjQBvQAGBAG9AY0AY0AGBAY0Ab0AY0ABjQ/qYGtAFtQAOAAW1AG9AGtAENAAa0AY0BbUADgAFtQGNAG9AAYEAb0BjQBjQAYEBjQBvQBjQAGND+pga0AW1AA4ABbUAb0Aa0AQ0ABrQBjQFtQAOAAW1AY0Ab0ABgQBvQGNAGNABgQGNAG9AGNAAY0FVf8n37DGNAG9AAgAFtQBvQBrQBDQAGtAFtQBvQBjQAGNAGtAFtQBvQAGBAG9AGtAFtQAOAAW1AG9AGtAENAAa0AW1AG9AGNABgQBvQBrQBbUADgAFtQBvQBrQBDQAGtAFtQBvQBjQAGNAGtAFtQBvQAGBAG9AGtAFtQAOAAW1AG9AGtAENABjQBrQBbUAvP6BbHwCwsrwBXfUl8wZ01ZfMG9BVX9ILNAB4gfYC7QXaC7SfcACAAW1AG9AGtAENAAa0AW1AG9AGNAAY0Aa0AW1AG9AAYEAb0Aa0AW1AG9AAYEAb0Aa0AW1AA4ABbUAb0Aa0AQ0ABrQBbUAb0AY0ABjQBrQBbUAb0ABgQBvQBrQBbUADgAFtQBvQBrQBbUADgAFtQBvQBrQBDQAGtAFtQBvQBjQAGNAGtAFtQBvQAGBAG9AGtAFtQAOAAW1AG9AGtAENAAa0AW1AG9AGtAENrMyJxYA2oNVtQBvQAE4sBrQBrW4D2oAGcGINaAPagFa3AW1AAxjQBjQGtLoNaAPagAYMaAMaA9qANqANaAMaMKCdWAxoA9qANqANaAAnFgPagFa3AW1AAzixGNAGtLoNaAMawIk1oA1oA1rdBrQBDWBAG9AY0Oo2oA1oAxowoA1oDGgD2oA2oA1owIB2YjGgDWgD2oA2oAGcWAxoA1rdBrQBDeDEYkAb0Oo2oA1oACfWgDagDWh1G9AGNIABbUBjQKvbgDagDWjAgDagMaANaAPagDagAQPaicWANqANaAPagAZwYjGgDWh1G9AGNIATiwFtQKvbgDagAZxYA9qANqDVbUAb0AAGtBPrxBrQ6la3AW1AAwa0E+vEGtAGtLrVbUADBrQT68Qa0Aa0utVtQAM4sU6sAW1Aq1vdBjSAE+vEGtAGtLrVbUADOLFOrAFtQKtb3QY0gAHtxDqxBrS61W1AG9CAAe3EOrEGtAGtbnUb0IAB7cQ6sQa0Aa1udRvQAE6sE2tAG9DqVrcBDeDEOrEGtAGtbnUb0ABOrBNrQBvQ6la3AQ1gQDuxTqwBrW51G9AGNGBAO7FOrAFtQKtb3QY0YEA7sU6sAW1Aq1vdBjSAE+vEGtAGtLrVbUADOLFOrAFtQKtb3QY0gBPrxBrQBrS61W1AAxjQTqwTa0CrW90GtAENGNBOrBNrQBvQ6la3AQ0Y0E6sE2tAG9DqVvcLDujWB8BfeSe26kvmndiqL5k3oNWtbnX/8gINeIH2RuWNygu0F2h1q9tPOAAD2ol1Yg1oA1rd6jagAZxYJ9aANqDVrW4DGsCJdWINaANa3eo2oAGcWCfWgDag1a1uA9qABgxoJ9aJNaDVrW51G9CAAe3EOrEGtAGtbnUb0IAB7cQ6sQa0Aa1udRvQAE6sE2tAG9DqVrcBDeDEOrEGtAGtbnUb0ABOrBNrQBvQ6la3AW1AAwa0E+vEGtDqVre6DWjAgHZinVgD2oBWt7oNaMCAdmKdWAPagFa3ug1oACfWiTWgDWh1q9uABnBinVgD2oBWt7oNaF6ACDGgnVh1G9DqVrfbbUAjQgxoJ1bdBrQBrW51G9CI0IA2oJ1YdRvQBrS61W1AY0CLECdW3Qa0Aa1udRvQGNAixIl1Yg1oA1rd6jagMaBFiBPrxBrQBrS61e12G9CIEAPaiVW3Aa1udbvdBjQixIB2YtVtQBvQ6la3AY0IDWgD2olVtwFtQKtb3QY0BrQIcWLVbUAb0OpWtwGNAS1CnFgn1oA2oNWtbgMaA1qEOLFOrAFtQKtb3W63AY0IMaCdWHUb0OpWt9ttQCNCDGgnVt0GtAGtbnUb0IjQgDagnVh1G9AGtLrVbUBjQIsQJ1bdBrQBrW51G9AY0CLEiXViDWgDWt3qNqAxoEWIE+vEGtAGtLrV7XYb0IgQA9qJVbcBrW51u90GNCLEgHZi1W1AG9DqVrcBjQgNaAPaiVW3AW1Aq1vdBjQGtAhxYtVtQBvQ6la3AY0BLUKcWCfWgDag1a1uAxoDWoQ4sU6sAW1Aq1vdbrcBjQgxoJ1YdRvQ6la3221AI0In1ol1YtWtbnWrW90GNCJ0Yp1YJ1bd6la3utVtQGNAO7FOrBOrbnWrW93qNqAxoJ1YJ9aJdWLVrW51q9uAxoAWoRPrxDqx6la3utVtQBvQiNCJdWKdWHWrW93qNqANaEToxDqxTqy61a1udavbgEaETqwT68SqW93qVre6DWgMaCfWiXVi1a1udatb3QY0BrQT68Q6sU6sutWtbnUb0BjQInRinVgnVt3qVre6DWgDGhE6sU6sE6tudatb3Qa0AY0InVgn1olVt7rVrW51G9CI0Il1Yp1Ydatb3epWtwGNAe3EOrFOrLrVrW51q9uAxoB2Yp1YJ9aJVbe61a1uAxoDWoROrBPrxKpb3epWtwFtQCNCJ9aJdWLVrW51q9uAPtOAbn1QKy/Cqi+Zd2KrvmTeiVW3utWtbnWvWbcXaPwX643KG5U3KnWrW93qVrefcCBCJ9aJdWLVrW51q1vdBjQGtBPrxDqx6la3utWtbgMaA9qJdWKdWCdW3epWt7oNaAxoETqxTqwTq251q1vdBrQBjQidWCfWiVW3utWtbnUb0IjQiXVinVh1q1vd6la3AY0InVgn1olVt7rVrW51G9AY0E6sE+vEqlvd6la3ug1oDGgn1ol1Yp1Ydatb3eo2oDGgRejEOrFOrLrVrW51G9AGNCJ0Yp1YJ1bd6la3utVtQCNCJ9aJdWLVrW51q1vdBjQidGKdWCdW3epWt7rVbUBjQDuxTqwTq251q1vd6jagMaCdWCfWiXVi1a1udavbgMaAFqET68Q6sepWt7rVbUAb0IjQiXVinVh1q1vd6la3AY0InVgn1olVt7rVrW51G9CI0Il1Yp1Ydatb3epWtwGNAe3EOrFOrLrVrW51q9uAxoB2Yp1YJ9aJVbe61a1uAxoDWoROrBPrxKpb3epWtwFtQCNCJ9aJdWLVrW51q1vdBjQidGKdWCdW3epWt7rVbUAjQifWiXVi1a1udatb3Qa0CEXoxDqx6la3utWtbnUb0CIUoRPrxKpb3epWt7rVbUAb0CIUoROrbnWrW93qVrcBbUCLUIROrBOrbnWrW93qVrcBLUIROrFOrLrVrW51q1vdBrQIRejEOrHqVre61a1udRvQIhShE+vEqlvd6la3utVtQItQhE6sE6tudatb3epWtwFtQItQhE6sutWtbnWrW90GtAEtQhE6sU6sutWtbnWrW90GtAhF6MQ6sepWt7rVrW51G9AiFKET68SqW93qVre61W1Ai1CETqwTq251q1vd6la3AS1CETqxTqy61a1udatb3Qa0AS1CETqx6la3utWtbnUb0Aa0CEXoxDqx6la3utWtbnUb0CIUoRPrxKpb3epWt7rVbUCLUIROrBOrbnWrW93qVrcBLUIROrFOrLrVrW51q1vdBrQIRejEOrHqVre61a1udRvQBrQIRejEqlvd6la3utVtQBvQIhShE+vEqlvd6la3utVtQItQhE6sE6tudatb3epWtwEtQhE6sU6sutWtbnWrW90GtAhF6MQ6sepWt7rVrW51G9AiFKET68SqW93qVre61W1AG9AiFKETq251q1vd6la3AW1Ai1CETqwTq251q1vd6la3AS1CETqxTqy61a1udatb3Qa0CEXoxDqx6la3utWtbnUb0CIUoRPrxKpb3epWt7rVbUCLUIROrBOrbnWrW93qVrcBbUCLUIROrLrVrW51q1vdBvRSA7r1sU9ehLs/xUF5EVZ9ybwTW/Ul1a1udatb3eqewwu0/2L9F+uNyhuVutWtbnWrW91+wiFCETqxTqy61a1udatb3Qa0CEXoxDqx6la3utWtbnUb0CIUoRPrxKpb3epWt7rVbUAb0CIUoROrbnWrW93qVrcBbUCLUIROrBOrbnWrW93qVrcBLUIROrFOrLrVrW51q1vdBrQIRejEOrHqVre61a1udRvQIhShE+vEqlvd6la3utVtQItQhE6sE6tudatb3epWtwFtQItQhE6sutWtbnWrW90GtAEtQhE6sU6sutWtbnWrW90GtAhF6MQ6sepWt7rVrW51G9AiFKET68SqW93qVre61W1Ai1CETqwTq251q1vd6la3AS1CETqxTqy61a1udatb3Qa0AS1CETqx6la3utWtbnUb0Aa0CEXoxDqx6la3utWtbnUb0CIUoRPrxKpb3epWt7rVbUCLUIROrBOrbnWrW93qVrcBLUIROrFOrLrVrW51q1vdBrQIRejEOrHqVre61a1udRvQBrQIRejEqlvd6la3utVtQBvQIhShE+vEqlvd6la3utVtQItQhE6sE6tudatb3epWtwEtQhE6sU6sutWtbnWrW90GtAhF6MQ6sepWt7rVrW51G9AiFKET68SqW93qVre61W1AG9AiFKETq251q1vd6la3AW1Ai1CETqwTq251q1vd6la3AS1CETqxTqy61a1udatb3Qa0CEXoxDqx6la3utWtbnUb0CIUoRPrxKpb3epWt7rVbUCLUIROrBOrbnWrW93qVrcBbUCLUIROrLrVrW51q1vdBrQBLUIROrFOrLrVrW51q1vdBrQIRejEOrHqVre61a1udRvQIhShE+vEqlvd6la3utVtQItQhE6sE6tudatb3epWtwEtQhE6sU6sutWtbnWrW90GtAEtQhE6sepWt7rVrW51G9AGtAhF6MQ6sepWt7rVrW51G9AiFKET68SqW93qVre61W1Ai1CETqwTq251q1vd6la3AS1CETqxTqy61a1udatb3Qa0CEXoxDqx6la3utWtbnUb0Aa0CEXoxKpb3epWt7rVbUAb0CIUoRPrxKpb3epWt7rVbUCLUIROrBOrbnWrW93qVrcBLUIROrFOrLrVrW51q1vdBrQIRejEOrHqVre61a1udRvQIhShE+vEqlvd6la3utVtQBvQIhShE6tudatb3epWtwFtQItQhE6sE6tudatb3epWtwEtQhE6sU6sutWtbnWrW90GtAhF6MQ6sepWt7rVrW51G9AiFKET68SqW93qVre61W1Ai1CETqwTq251q1vd6la3AW1Ai1CETqy61a1udatb3Qb0UgO69bFPXoS7P8VBeRFWfcm8E1v1JdWtbnWrW93qnsMLtP9i/RfrjcoblbrVrW51q1vdfsIhQhE6sU6sutWtbnWrW90GtAhF6MQ6sepWt7rVrW51G9AiFKET68SqW93qVre61W1AG9AiFKETq251q1vd6la3AW1Ai1CETqwTq251q1vd6la3AS1CETqxTqy61a1udatb3Qa0CEXoxDqx6la3utWtbnUb0CIUoRPrxKpb3epWt7rVbUCLUIROrBOrbnWrW93qVrcBbUCLUIROrLrVrW51q1vdBrQBLUIROrFOrLrVrW51q1vdBrQIRejEOrHqVre61a1udRvQIhShE+vEqlvd6la3utVtQItQhE6sE6tudatb3epWtwEtQhE6sU6sutWtbnWrW90GtAEtQhE6sepWt7rVrW51G9AGtAhF6MQ6sepWt7rVrW51G9AiFKET68SqW93qVre61W1Ai1CETqwTq251q1vd6la3AS1CETqxTqy61a1udatb3Qa0CEXoxDqx6la3utWtbnUb0Aa0CEXoxKpb3epWt7rVbUAb0CIUoRPrxKpb3epWt7rVbUCLUIROrBOrbnWrW93qVrcBLUIROrFOrLrVrW51q1vdBrQIRejEOrHqVre61a1udRvQIhShE+vEqlvd6la3utVtQBvQIhShE6tudatb3epWtwG91IC+ftwAAOBcDGgAADjJgAYAAD/hAAAAAxoAADCgAQDAgAYAAAMaAAAMaAAAMKABAMCABgAADGgAADCgAQDAgAYAAAMaAAAMaAAAMKABAAADGgAADGgAADCgAQDAgAYAAAMaAAAMaAAAwIAGAAADGgAADGgAADCgAQDAgAYAAAMaAAAwoAEA4FkPiL58+utHX/8AAAAASUVORK5CYII=)

> [!WARNING]
> 异地备份还没做：整机故障时，同一台机器上的快照会一起丢。

## 过程
> [!DETAILS] 备份脚本的运行日志（60 行）
> ```text
> 03:01 第 1 步：构建、测试、上传，耗时 10 秒
> 03:02 第 2 步：构建、测试、上传，耗时 17 秒
> 03:03 第 3 步：构建、测试、上传，耗时 24 秒
> 03:04 第 4 步：构建、测试、上传，耗时 31 秒
> 03:05 第 5 步：构建、测试、上传，耗时 38 秒
> 03:06 第 6 步：构建、测试、上传，耗时 45 秒
> 03:07 第 7 步：构建、测试、上传，耗时 52 秒
> 03:08 第 8 步：构建、测试、上传，耗时 6 秒
> 03:09 第 9 步：构建、测试、上传，耗时 13 秒
> 03:10 第 10 步：构建、测试、上传，耗时 20 秒
> 03:11 第 11 步：构建、测试、上传，耗时 27 秒
> 03:12 第 12 步：构建、测试、上传，耗时 34 秒
> 03:13 第 13 步：构建、测试、上传，耗时 41 秒
> 03:14 第 14 步：构建、测试、上传，耗时 48 秒
> 03:15 第 15 步：构建、测试、上传，耗时 55 秒
> 03:16 第 16 步：构建、测试、上传，耗时 9 秒
> 03:17 第 17 步：构建、测试、上传，耗时 16 秒
> 03:18 第 18 步：构建、测试、上传，耗时 23 秒
> 03:19 第 19 步：构建、测试、上传，耗时 30 秒
> 03:20 第 20 步：构建、测试、上传，耗时 37 秒
> 03:21 第 21 步：构建、测试、上传，耗时 44 秒
> 03:22 第 22 步：构建、测试、上传，耗时 51 秒
> 03:23 第 23 步：构建、测试、上传，耗时 5 秒
> 03:24 第 24 步：构建、测试、上传，耗时 12 秒
> 03:25 第 25 步：构建、测试、上传，耗时 19 秒
> 03:26 第 26 步：构建、测试、上传，耗时 26 秒
> 03:27 第 27 步：构建、测试、上传，耗时 33 秒
> 03:28 第 28 步：构建、测试、上传，耗时 40 秒
> 03:29 第 29 步：构建、测试、上传，耗时 47 秒
> 03:30 第 30 步：构建、测试、上传，耗时 54 秒
> 03:31 第 31 步：构建、测试、上传，耗时 8 秒
> 03:32 第 32 步：构建、测试、上传，耗时 15 秒
> 03:33 第 33 步：构建、测试、上传，耗时 22 秒
> 03:34 第 34 步：构建、测试、上传，耗时 29 秒
> 03:35 第 35 步：构建、测试、上传，耗时 36 秒
> 03:36 第 36 步：构建、测试、上传，耗时 43 秒
> 03:37 第 37 步：构建、测试、上传，耗时 50 秒
> 03:38 第 38 步：构建、测试、上传，耗时 4 秒
> 03:39 第 39 步：构建、测试、上传，耗时 11 秒
> 03:40 第 40 步：构建、测试、上传，耗时 18 秒
> 03:41 第 41 步：构建、测试、上传，耗时 25 秒
> 03:42 第 42 步：构建、测试、上传，耗时 32 秒
> 03:43 第 43 步：构建、测试、上传，耗时 39 秒
> 03:44 第 44 步：构建、测试、上传，耗时 46 秒
> 03:45 第 45 步：构建、测试、上传，耗时 53 秒
> 03:46 第 46 步：构建、测试、上传，耗时 7 秒
> 03:47 第 47 步：构建、测试、上传，耗时 14 秒
> 03:48 第 48 步：构建、测试、上传，耗时 21 秒
> 03:49 第 49 步：构建、测试、上传，耗时 28 秒
> 03:50 第 50 步：构建、测试、上传，耗时 35 秒
> 03:51 第 51 步：构建、测试、上传，耗时 42 秒
> 03:52 第 52 步：构建、测试、上传，耗时 49 秒
> 03:53 第 53 步：构建、测试、上传，耗时 3 秒
> 03:54 第 54 步：构建、测试、上传，耗时 10 秒
> 03:55 第 55 步：构建、测试、上传，耗时 17 秒
> 03:56 第 56 步：构建、测试、上传，耗时 24 秒
> 03:57 第 57 步：构建、测试、上传，耗时 31 秒
> 03:58 第 58 步：构建、测试、上传，耗时 38 秒
> 03:59 第 59 步：构建、测试、上传，耗时 45 秒
> 03:00 第 60 步：构建、测试、上传，耗时 52 秒
> ```

> [!DETAILS] 试过但没用的办法
> - 直接复制 .db 文件：写入中复制会得到损坏的库
> - sqlite3 .backup：要在容器里装命令行工具

## 下一步
等 NAS 的网络修好，把每天的快照同步一份过去，再交一份汇报给你。这一段也写得长一些，让页面底部有足够的正文可以滑到提交栏上方检查。

最后一段：如果你对加密方式有意见，直接在这一段写批注就行。
