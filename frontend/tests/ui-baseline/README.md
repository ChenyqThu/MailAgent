# 界面基准对比

改完一页后跑一次，看少了哪个控件、画面哪里变了。命令在 `frontend/` 下执行：

```bash
pnpm exec playwright test -c tests/ui-baseline/playwright.config.ts            # 全部，约 6 分钟
pnpm exec playwright test -c tests/ui-baseline/playwright.config.ts mail.spec  # 单个模块（states/ 下的文件名）
pnpm exec playwright test -c tests/ui-baseline/playwright.config.ts teams-stream  # Teams 消息流的滚动和标为已看，量位移，不截图
pnpm exec playwright show-report tests/ui-baseline/.output/report              # 看截图差异
```

- 控件差异在终端末尾汇总：少了、多了、改了（可用状态、快捷键）、挪了。清单是 `baseline/`，提交进仓库。
- 截图放在 `.output/shots/`，不入库。新检出后先在**改动前**的代码上跑一次，命令末尾加 `--update-snapshots=all`。
- 差异逐条确认后，用同一参数更新基准。
- `UIB_SKIP_BUILD=1` 复用上次的前端构建（改过代码、换过 `UIB_PORT` 就别加，接口地址写在构建里），并发默认 2，可用 `UIB_WORKERS` 改。
- 两个工作树同时跑时，给其中一个设 `UIB_PORT`（默认 47871，往后连续占 8 个端口），临时目录跟着换。设置页会显示端口和目录，所以比较截图时要用同一个端口录；控件清单不受端口影响。

## 和真机的差别

- 数据经网页版接口取自隔离后端（默认数据根 `/tmp/mailagent-ui-baseline`，端口 47871 和 47872），界面按 macOS 桌面版显示。网页版专属布局不覆盖。
- 时间固定在 2026-03-18 10:31（洛杉矶），动画关闭，悬停提示隐藏。
- 写请求在浏览器里拦下，AI 网关用编造的响应；后端起不了 `security`、`osascript`、`open`、`launchctl`。
- 同一区域里同名的控件只记一份，列表的数据行按类别记一份。新增造数内容要同步到 `lib/tokens.ts`。
- 造数造不出的状态（出错、等批准、预算用完等）用 `lib/patch.ts` 改后端的响应。日历的多数状态在 `lib/calendar.ts` 里加到响应上，不进数据库，免得改动今日、事项、通讯录的画面。

## 覆盖不到

| 内容 | 原因 |
|---|---|
| 群聊页 | 功能已下线，`/groups` 跳到「AI 对话」 |
| 灵动岛、对话的独立窗口、原生菜单、系统通知、浏览器里打开的网页 | 在 Electron 主进程里。菜单栏小窗、引导、控制电脑时的浮层在 `windows.spec.ts` 和 `onboarding.spec.ts`，主进程的回应由 `lib/desktop.ts` 造 |
| 回复生成过程、对话里的审批卡 | 需要真网关 |
| 发送、保存、删除之后的提示和撤销条；事项的收集箱（打开时要先写一条记录） | 写请求被拦 |
| 设置里的邮箱认证、DavMail 部署、版本号 | 走桌面 IPC 或本机程序。周期会议列表由 `vite.config.ts` 改读用例给的数据，没给就停在「加载失败」 |
| 只在悬停时出现的按钮 | 没有造这类状态 |
| Teams 的拖入文件提示、附件上传中、撤回和同步的结果提示 | 只在操作进行中出现，或者写请求被拦 |
| 日历的加载骨架、翻页和松手落位的动效、改期和删除后的撤销倒计时 | 截图要等请求结束；动画关闭；写请求被拦。拖动改期和撤销在 `calendar.spec.ts` 里只断言行为，不截图 |
| 首屏以下的画面 | 只有名字带 `-full` 的长图覆盖；控件清单不受影响 |
