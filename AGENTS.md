# 给在这个仓库里写代码的 Agent

这里是开发本仓库的编码 Agent（Claude Code、Codex 等）必须遵守的规定。产品本身怎么给 Agent 用，见 README「给 Agent 用」；其余开发约定见 README「开发与测试」。

## 浏览器检查（e2e/，Playwright）

- **在 macOS 上不得直接跑 Playwright。** 不跑 `npx playwright test`、`npm run e2e`，也不跑 `npx playwright codegen`、`open`、`screenshot` 这类会起浏览器的子命令，无界面也不行。在 macOS 本机直接跑浏览器检查曾两次把系统的窗口服务（WindowServer）搞崩，登录会话被登出、所有程序被关掉。`playwright.config.ts` 在 macOS 本机会报错退出，不要设 `E2E_ALLOW_MACOS=1` 绕过。
- **本机只用 `npm run e2e:docker`**（在 Docker 容器里跑，`--` 后面的参数和 `playwright test` 一样，`--workers` 最多 4），或者推到 PR 交给 CI。用法见 README「浏览器检查」。
- **WebKit 以 GitHub CI 的 macOS 任务为准。** 容器里的 WebKit 没有 GPU，滚动、平滑滚动和计时相关的检查会假失败；容器默认不跑它。
- **复现偶发失败在 CI 上加重复次数**（临时加一个 `--repeat-each` 的任务，合并前删掉），不要在本机加压；容器里的 `--repeat-each` 只用来跑几遍确认。
