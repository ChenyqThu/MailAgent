# 阶段 5 接入契约（环境表面）

- **状态**：冻结 v1（2026-12-20，初稿经编排者审阅、改两处后冻结：托盘弹窗原有内容不删、图标旁的数字不改）。改动本文要经编排者同意；第 9 节「等所有者定」的各项先按默认值实现。实现中发现本文和代码对不上时，停下说明，由编排者改本文。
- **代码基线**：本地 `main` 的 `c0956334`（库版本 v82）。工作区里阶段 4 还有在途改动（`git status` 可见），本文不依赖它们。
- **上游**：`design.md`（下称「方案」）；`handoff.md`；`decision-read-model-contract.md`（下称「读模型契约」）；`stage-1b-contract.md`（下称「1B 契约」）；`stage-2-contract.md`（下称「阶段 2 契约」）。
- **验收门**（所有者定，不能改）：不打开主窗口也能完成一天里的大部分决策。第 6.3 节给出可以写成测试的定义，第 6.4 节列出只能装机后确认的部分。
- 行号写作 `路径:行号`，都在基线上核实过。没有代码依据的判断标「推断」。

---

## 0. 结论

1. **托盘弹窗多一个「需要我」分段，并作为缺省分段；原有内容原样留在第二个分段「动态」里。** 「需要我」分段里顶部一句状态，中部是紧凑牌堆，底部是快速添加。牌堆和「今天」页用同一个 `useProductDeck`、同一组出口 `createDecisionActions`，所以弹窗里的作答走完全相同的接口和校验。批准类卡片在弹窗里只有「打开」，它在主窗口打开会话页，由那里现有的审批卡作答（同 1B 契约 S2）。
2. **托盘图标三态**：平静、工作中、需要我。数据来自一个新的只读接口 `GET /api/assistant/ambient`，由主进程每 90 秒和收到相关事件时读取。
3. **全局快捷键两个**，只呼出界面，不执行动作：`Control+Alt+Command+M` 呼出托盘弹窗，`Control+Alt+Command+A` 呼出托盘弹窗并把焦点放进快速添加。设置里可以整体关掉；登记失败不报错，设置里显示哪一个没登记上。
4. **在场感知只有两个值**：在桌前（`at_desk`）和离开（`away`）。主进程用 `powerMonitor` 的空闲状态、锁屏、休眠在本机算出，每 60 秒或状态变化时把这个枚举值交给后端，不传别的。后端超过 180 秒没收到就当「不知道」（`unknown`），表现和现在完全一样。会议中、专注、屏幕共享都不做。
5. **送达表只做降级，不做升级。** 新的纯函数 `route_delivery(urgency, presence)` 在 `src/proactive/presence.py`。离开时主动通知照常写进通知中心、计数照常，但带上 `payload.delivery = 'center_only'`，Electron 就不弹横幅（`notification_fanout.ts:439-440`）。在桌前和不知道时不加这个字段，横幅仍由用户在通知设置里选的类别档位决定。后端从不强制弹横幅。
6. **补课是只读的汇总，不补跑任何作业。** 后端把「上次收到在场信号」到「这次回到桌前」之间超过设定时长的空档记成一段「离开」，应用没开、休眠、锁屏、长时间空闲都落到这一个机制里。回来后「今天」页的简报条和托盘弹窗各出现一行「离开期间的 N 件新事」，N 是这段时间里新进入等待的决策卡。错过的简报和日间查看沿用现有行为：简报当天窗口内补生成一次，日间查看不补（第 2.6 节）。
7. **不改库的表结构。** 新增三项设置放进现有的 `assistant.proactive.v1`；在场状态和离开空档放进 `sync_state` 的新键 `assistant.presence.v1`。
8. **四个包、两批**：P5-1 后端、P5-2 主进程、P5-3 托盘弹窗内容三包并行；P5-4（补课入口和设置）等 P5-1、P5-3 合入后做（第 7 节）。
9. **不做**：迷你窗、MCP 决策工具（含只读列表）、声音、动效演示页、屏幕共享检测、小组件、锁屏审批、免打扰月亮角标（第 8 节）。

---

## 1. 安全线

所有者原话：不削弱发送令牌、Teams 发送守卫和审批校验；无人值守时不自动回复 Teams；邮件和 Teams 正文按不可信内容处理；数据留在本机；不加新依赖；动效时长和曲线只从 motion-tokens.ts 取，不对 filter 做过渡，每个动画都有减少动效分支。

落到本阶段：

| 编号 | 规则 | 守在哪里 | 涉及的包 |
|---|---|---|---|
| S1 | 弹窗里的作答只经 `createDecisionActions`，不新建任何写接口，不新开绕过审批的路 | P5-3 的测试：弹窗模块的源码里不出现 `fetch(`、`request(` 写方法；对每种卡验证调用的是同一组出口 | P5-3 |
| S2 | 批准类卡片（`approve`）在弹窗里只有「打开」，没有请求路径 | 沿用 `decisionActions.ts:5-6` 的现状；P5-3 加一条测试：点批准卡的每个选项都只发 `tray:action` | P5-3 |
| S3 | 卡片标题、背景、事项名、快速添加的结果都是不可信文本，只以文本节点显示 | 复用的牌面已经这样做；弹窗新写的状态句只用数字和本地文案 | P5-3、P5-4 |
| S4 | 在场信号只出枚举值，不读、不记、不传前台应用名、窗口标题、键鼠内容 | P5-2：上报函数的请求体只有 `state` 一个键（测试断言整个请求体）；P5-1：接口拒收多余的键 | P5-1、P5-2 |
| S5 | 全局快捷键只呼出界面 | P5-2：回调里只调 `showTrayPopover`，测试断言不发任何网络请求、不调 `tray:action` 以外的东西 | P5-2 |
| S6 | 补课不补跑对外动作，也不补跑分诊、简报、日间查看 | P5-1：补课的计算只读读模型；测试断言计算补课时不写 `proactive_run`、不调模型桩 | P5-1 |
| S7 | 送达表只降级：只会加 `center_only`，从不加 `system_only` 或 `both` | P5-1：对 `route_delivery` 的全部输入断言结果只在 `normal`、`quiet` 里；对 `deliver` 断言载荷的 `delivery` 只可能缺省或等于 `center_only` | P5-1 |
| S8 | 不新增对外网络调用，不加依赖 | 新代码只访问本机后端 `127.0.0.1`；`package.json`、`pyproject.toml` 不动 | 全部 |

`ai-gateway/security/`、`src/services/send_guard.py`、`src/teams/send_guard.py`、审批暂存和恢复一行不改。

---

## 2. 现状

### 2.1 托盘和托盘弹窗

- 托盘由 `frontend/src/electron/main/tray.ts` 管：368 × 468 的无边框窗口（`tray.ts:57-58`），点图标时开合（`tray.ts:345-363`），失焦即隐藏（`tray.ts:320-324`）。窗口第一次打开时才创建，之后隐藏不销毁（`tray.ts:272-343`）。
- 图标是程序画的单色信封，只有一种样子（`tray.ts:104-147`）。图标旁的数字是未读通知数，每 60 秒和收到 `notification.changed` 时重读（`tray.ts:232-260`、`tray.ts:476-507`）。
- 弹窗页面是 `frontend/src/electron/renderer/tray/TrayPopoverApp.tsx`（672 行），由 `?tray=1` 选中（`electron/renderer/main.tsx:34`、`main.tsx:47-50`）。**这个入口没有 `QueryClientProvider`，也没有提示组件**；主窗口的这两样在 `electron/renderer/App.tsx:143`、`App.tsx:175`。
- 弹窗现在显示：AI 速记框、下一场日程、「待回复邮件 | 未读通知」两栏、邮件服务状态（`TrayPopoverApp.tsx:1-6`）。取数是三个并行请求：邮件服务状态、未读通知、`today` 接口（`TrayPopoverApp.tsx:162-191`），每次收到主进程的 `tray:opened` 时重读（`TrayPopoverApp.tsx:198-219`）。
- 弹窗和主窗口的通信只有一条：弹窗 `invoke('tray:action', …)`（`TrayPopoverApp.tsx:86-93`），主进程 `dispatchTrayAction` 把它转成发给主窗口的 IPC（`tray.ts:169-230`）。其中 `openNotification` 把 `payload.link` 原样交给主窗口的通知跳转（`tray.ts:222-228`），而跳转支持 `session`、`matter`、`route` 等链接（`shared/components/notifications/navigation.ts:61-100`）。
- 渲染进程请求本机后端时不持有令牌，由主进程在默认会话上注入（`electron/main/chat_local_bridge.ts:58-65`）。托盘弹窗用的是默认会话（`tray.ts:282-301` 没有指定 `partition`），所以弹窗里的请求同样带令牌（推断，没有在真机上抓包）。

### 2.2 紧凑牌面和作答出口

- 牌堆组件 `shared/decisions/DecisionDeck.tsx` 有 `density: 'full' | 'compact'`（`DecisionDeck.tsx:245`）。紧凑牌面现在只在事项页用（`shared/components/matters/assistant/MatterNeedsMe.tsx:153`）；「今天」页用 `full`（`shared/components/today/workbench/TodayNeedsMe.tsx:70-72`）。
- 产品牌堆的实例由 `useProductDeck` 创建（`shared/components/matters/decisions/useProductDeck.ts:33-69`），取数是 `useDecisionQueue`：`GET /api/decisions`，每 90 秒重读、窗口获得焦点时重读（`shared/decisions/useDecisionQueue.ts:21-22`、`useDecisionQueue.ts:50-61`）。
- 作答出口 `createDecisionActions`（`shared/components/matters/decisions/decisionActions.ts`）按卡片的 `answer_via.route` 调现有的事项接口和 `/api/assistant/suggestions/*`。批准类卡片在这里没有任何请求路径（`decisionActions.ts:5-6`）。
- 读模型的五种卡：审阅（`review`）、提醒（`reminder`）、回答（`answer`）、批准（`approve`）、开始（`start`）。前四种之外的三种（`send`、`close` 等）只有原型用（`shared/decisions/types.ts:36`）。
- 「打开」的落点 `openDecisionTarget` 直接改主窗口渲染进程里的状态（`openDecisionTarget.ts:25-51`）。弹窗是另一个渲染进程，**不能直接复用它**，要改成发 `tray:action`。

### 2.3 快速添加

- 只在「今天」页：`TodayNeedsMe.tsx:44` 挂 `QuickAddPanel`，开合状态在 `shared/components/today/assistant/quickAddStore.ts`。
- 接口 `POST /api/assistant/quick-add`（`shared/api/assistant.ts:139-140`），面板用 `useMutation`，失败用 `toastFailure`（`QuickAddPanel.tsx:58-77`）。所以弹窗要挂查询客户端和提示组件才能用它。

### 2.4 主动循环怎样决定送达

- 主动通知只经 `src/proactive/deliver.py:53-89` 的 `deliver`：依次判暂停、免打扰和工作时段、当天上限，然后写通知中心。返回值只有 `sent`、`deferred_limit`、`deferred_zone`、`paused`（`deliver.py:22`）。
- `deliver` 有意不设 `payload.delivery`：横幅交给 Electron 按用户的类别档位决定（`deliver.py:6-7`）。Electron 侧的判定是 `shouldAlert`：`payload.delivery` 为 `off` 或 `center_only` 时不弹，为 `system_only` 或 `both` 时强制弹，缺省按用户档位（`electron/main/notification_fanout.ts:428-456`）。
- 调用方三处：事件直达（`src/proactive/worker.py:305-329`，类别 `action_required`）、简报（`worker.py:360-398`，类别 `results`，`allow_off_hours=True`）、日间查看（`worker.py:460-520`，只在有「等不了」的发现时发）。
- **现在没有任何「在场」的概念。** 全仓前端和后端都没有 `powerMonitor`、`globalShortcut` 的用法（`grep` 核实）。Electron 版本 39.8.10。

### 2.5 主进程的设置和全局快捷键

- 主进程自己的设置在 `<userData>/settings.json`（`electron/main/handlers/settings.ts:43`），托盘开关 `trayEnabled` 在这里（`handlers/settings.ts:74`）。这份设置还镜像到后端的 `src/api/schemas/settings.py:50`。本阶段**不往这里加键**，理由见第 3.5 节。
- 主进程已经能收 SSE 事件（`registerTray` 的 `onSseEvent`，`tray.ts:492-507`），能用本地令牌请求后端（`tray.ts:232-245`）。

### 2.6 简报和「错过」

- 简报在本地日属于工作日、不早于简报时刻、早于下班、不在免打扰里时生成（`src/proactive/brief.py:49-68`），每天一份（`slot_key`，`worker.py:364-366`）。所以白天晚一点开应用，当天简报照样补生成一次；下班后才开就没有。
- 日间查看只在当前时刻运行，错过的不补、不留记录（`src/proactive/clock.py:121-140`）。
- 方案 7.7 要求的「错过的作业合并成一次补课，不逐个补跑」，「不逐个补跑」现状已经满足；缺的是「补课」这一份汇总，本阶段补上（第 3.4 节）。

### 2.7 深链

`mailagent://` 支持 `email`、`matter`、`calendar`、`kanban`、`llm`、`settings`（`electron/main/deeplink.ts:22-59`、`shared/lib/deeplink_target.ts:12-13`）。没有「今天」、会话、决策卡。本阶段不加深链：弹窗到主窗口走已有的 `tray:action`。

### 2.8 读模型里的时间

每张卡都有 `waiting_since_ms`（`src/decisions/read_model.py:163`、`read_model.py:189`），含义是「从什么时候开始等我」。建议卡在「稍后」到期后取 `later_until`（`read_model.py:384-387`）。补课的「新事」按它算。

---

## 3. 各部分的设计

### 3.1 新接口 `GET /api/assistant/ambient`（P5-1）

托盘图标、弹窗状态句、补课三处共用。只读，鉴权同 `/api/assistant` 其余接口（`verify_cf_access`）。

```text
AmbientData {
  needs_me: int        # build_decisions(bucket='waiting') 的 total
  working: int         # 执行态为 queued 或 running 的行动项派发数，取法同 GET /api/matters/item-dispatches?state=queued,running
  presence: 'at_desk' | 'away' | 'unknown'
  catch_up: { from_ms: int, to_ms: int, new_count: int } | null
  generated_at_ms: int
}
```

- `needs_me` 调 `src/decisions/read_model.py:755` 的 `build_decisions`，参数照 `src/api/routers/decisions.py:55-66`，放进线程池（同一处注释说明了原因）。读模型某个来源失败时照样返回能读到的数。
- `working` 调 `list_live_item_dispatches(states=['queued','running'])`（`src/api/routers/matters.py:486-500` 用的同一个服务方法）。
- `catch_up` 见第 3.4 节。
- 失败：整个接口异常时返回 500，主进程和弹窗按「读不到」处理（第 3.2、3.3 节）。

### 3.2 托盘图标三态（P5-2）

- 状态：`needs_me > 0` 为「需要我」；否则 `working > 0` 为「工作中」；否则「平静」。读不到时保持上一次的状态。
- 图标：在现有信封的画法上加标记，仍是单色模板图。「需要我」右上角一个实心圆点，「工作中」右上角一个小圆环，「平静」不加。三张图启动时各画一次缓存起来。不做动画（菜单栏图标不在本阶段的动效范围里）。
- 图标旁的数字**不改**，仍是未读通知数（现有行为，改它要所有者定，第 9 节 Q4）；「需要我」的件数只体现在圆点、悬停提示和弹窗里。Dock 角标保持未读通知数，`dockBadgeEnabled` 的行为不变。悬停提示按状态写：「N 件事需要我」「助手正在做 N 件事」「MailAgent」。主进程的文案照 `tray.ts:378-418` 的做法直接写中文。
- 取数：主进程每 90 秒读一次 `GET /api/assistant/ambient`；收到 `assistant.changed`、`matter.changed`、`matter.item.dispatch.changed`、`notification.changed` 后防抖 300 毫秒再读一次。未读通知数的读取保留给 Dock 角标。

### 3.3 托盘弹窗内容（P5-3）

自上而下三块，加保留的底栏：

1. **状态句**：用 `useDecisionQueue` 的卡数和 `useRunningItemDispatches` 的条数（`shared/components/matters/hooks.ts:361-373`），优先级同 3.2：「N 件事需要我」「助手正在做 N 件事」「没有事情在等」。牌堆读取失败时写「读不到需要我的事」，加一个重试。
2. **紧凑牌堆**：`useProductDeck({}, onOpen, 'today')` 加 `<DecisionDeck density="compact" …/>`，参数照 `MatterNeedsMe.tsx` 的接法。能在牌面上作答的卡在弹窗里作答；`onOpen` 换成弹窗自己的 `openFromTray(card)`：
   - `approve`：`via.session_id` 不为空时发 `tray:action` `{kind:'openNotification', payload:{link:{type:'session', sessionId}}}`；为空时用牌堆的通知区说「找不到对应的会话」，不发请求。
   - 其余四种有 `matter_public_id` 时发 `{kind:'openNotification', payload:{link:{type:'matter', publicId}}}`。
   - 发出后主进程会隐藏弹窗（`tray.ts:174`）。
   - `openNotification` 不带 `id` 时主进程补 `id: 0`（`tray.ts:224`）。主窗口收到 `id: 0` 时会不会去标记某条通知为已读，**没有核实**。P5-3 先读主窗口的接收处并补一条测试；如果会误标，停下报告，不要改接收处。
3. **快速添加**：挂现有的 `QuickAddPanel`。弹窗里它常开，不需要「今天」页那个开合按钮。允许为此给 `QuickAddPanel` 加一个可选属性（例如 `alwaysOpen`），缺省行为不变。
4. **底栏**：保留邮件服务状态、刷新、设置、退出、打开主窗口。
5. **原有内容不删**：AI 速记框、下一场日程、「待回复邮件 | 未读通知」两栏原样搬进第二个分段「动态」，代码和取数逻辑不改，只是外面套一层分段切换。弹窗顶部一个两段的切换（「需要我」「动态」），缺省「需要我」；切换可用键盘操作；记住上次停在哪一段不做（每次打开回到「需要我」）。是否删掉原有内容列进第 9 节 Q3，所有者定之前不删。

挂载：弹窗入口外面包一层 `QueryClientProvider` 和 `ToastContainer`，查询客户端的配置照 `App.tsx:74-80`。不挂 `useEventBridge`：弹窗靠 `tray:opened` 时 `invalidateQueries` 加牌堆自己的 90 秒轮询刷新，弹窗隐藏期间的轮询由 `refetchIntervalInBackground` 的缺省值（不在后台轮询）决定。

焦点：`tray:opened` 增加一个可选载荷 `{ focus: 'deck' | 'quick-add' }`，缺省 `deck`。`deck` 时焦点进牌堆，`quick-add` 时进快速添加的输入框。新内容到达不抢焦点。

新文件放在 `frontend/src/electron/renderer/tray/` 下。`TrayPopoverApp.tsx` 的改动只限：把原有内容包进「动态」分段、挂上分段切换和「需要我」分段；原有内容的行为不变，现有的托盘弹窗测试不改断言且通过。

### 3.4 在场感知、离开空档和补课（P5-1、P5-2）

**主进程（P5-2，新文件 `frontend/src/electron/main/presence.ts`）**

- 纯函数 `derivePresence(idleState, suspended) -> 'at_desk' | 'away' | null`：休眠中为 `away`；`idleState` 为 `locked` 或 `idle` 为 `away`；`active` 为 `at_desk`；`unknown` 为 `null`（不上报）。
- `idleState` 来自 `powerMonitor.getSystemIdleState(AWAY_IDLE_SECONDS)`，`AWAY_IDLE_SECONDS = 300`。每 30 秒算一次；收到 `lock-screen`、`unlock-screen`、`suspend`、`resume` 立即重算。这几个接口按 Electron 39 的文档核对过：`getSystemIdleState` 返回 `active`、`idle`、`locked`、`unknown`，`locked` 只在支持的系统上有。
- 上报：状态变化时立即 `POST /api/assistant/presence`，此外每 60 秒发一次同样的请求作心跳。请求体只有 `{"state": "at_desk" | "away"}`。请求失败不重试，等下一次。
- 开关：每次心跳前读 `GET /api/assistant/settings` 的 `presence_enabled`；收到 `assistant.changed` 且 `scope` 为 `settings` 时也重读。关掉时停止计算和上报（定时器保留只用来重读设置）。

**后端（P5-1，新文件 `src/proactive/presence.py`）**

- 存在 `sync_state['assistant.presence.v1']`：`{state, since_ms, reported_at_ms, away: {from_ms, to_ms, seen} | null}`。读失败或格式不对按没有记录处理。
- 纯函数 `apply_report(prev, state, now_ms, catch_up_after_ms) -> next`：
  - 没有记录：`since_ms = reported_at_ms = now_ms`，`away` 保持 `null`。
  - **空档**：`now_ms - prev.reported_at_ms > STALE_MS`（180 秒）时，把「上次上报到这次」当作离开，离开起点取 `prev.since_ms`（上次就是 `away`）或 `prev.reported_at_ms`（上次是 `at_desk`）。应用没开、主进程挂了、休眠都走这条。
  - 从 `away` 到 `at_desk`（含上一条的空档）：离开时长不少于 `catch_up_after_ms` 时写 `away = {from_ms, to_ms: now_ms, seen: false}`，覆盖上一段。不足时 `away` 保持原值。
  - 状态没变：只更新 `reported_at_ms`。
- 纯函数 `presence_now(record, now_ms, enabled) -> 'at_desk' | 'away' | 'unknown'`：关掉、没有记录、`now_ms - reported_at_ms > STALE_MS` 时为 `unknown`。
- 补课 `catch_up`：`away` 不为空且 `seen` 为假时，数读模型里 `bucket='waiting'` 且 `waiting_since_ms >= away.from_ms` 的卡；数为 0 时返回 `null`。
- `POST /api/assistant/presence`：请求体严格只收 `state` 一个键，取值只能是两个枚举之一，否则 422。在写事务里读旧值、算新值、写回。写出新的 `away` 时发 `assistant.changed {scope:'presence'}`。返回 `{presence, catch_up}`，形状同 `AmbientData` 的两个字段。
- `POST /api/assistant/catch-up/seen`：把 `away.seen` 置真，发 `assistant.changed {scope:'presence'}`，返回 `{ok: true}`。没有 `away` 时也返回成功。
- 「启动时合并成一次补课」由空档那一条自然得到：应用关着的整段时间在下一次上报时变成一段离开，只出一行补课。错过的简报和日间查看不补跑（第 2.6 节，S6）。

### 3.5 设置（P5-1 存，P5-4 显示）

三个新键加进 `assistant.proactive.v1`（`src/proactive/settings.py:22-41`），校验照该文件的严格模式：

| 键 | 缺省 | 取值 | 说明 |
|---|---|---|---|
| `presence_enabled` | `true` | 布尔 | 关掉后主进程不算不报，后端视为 `unknown` |
| `catch_up_after_min` | `30` | `15, 30, 60, 120, 240` 之一 | 离开多久回来才给补课 |
| `global_shortcuts_enabled` | `true` | 布尔 | 关掉后主进程注销两个快捷键 |

不放进主进程的 `settings.json`：那份设置有后端镜像（`src/api/schemas/settings.py:50`）和网页版的兼容分支，加键要改五处；放进 `assistant.proactive.v1` 只改两处，设置页也已经有「助手主动」一节可以挂。代价是主进程要从后端读设置，后端没起来时按缺省值（全部开）运行。

`PUT /api/assistant/settings` 成功后加发 `assistant.changed {scope:'settings'}`，让主进程不用等心跳就能生效。

### 3.6 全局快捷键（P5-2，新文件 `frontend/src/electron/main/global_shortcuts.ts`）

- 两个加速键写成常量：`NEEDS_ME = 'Control+Alt+Command+M'`、`QUICK_ADD = 'Control+Alt+Command+A'`。三键修饰加字母在 macOS 系统快捷键里没有占用（推断，没有逐个应用核对），列进第 9 节。
- `globalShortcut.register` 返回假时记下这一个登记失败，不弹窗、不写错误日志以外的东西。文档写明「被别的应用占用时会静默失败」，所以返回真也不代表一定能用，列进装机确认清单。
- 回调：托盘开着时调 `tray.ts` 新导出的 `showTrayPopover(focus)`（只显示，不切换）；托盘关着时调 `dispatchTrayAction({kind:'openToday'})` 打开主窗口的「今天」页。
- 设置 `global_shortcuts_enabled` 变化时登记或注销；`will-quit` 时 `globalShortcut.unregisterAll()`。
- 状态查询 IPC：`ambient:shortcut-status`（`ipcMain.handle`），返回 `{enabled: boolean, needsMe: 'ok'|'failed'|'off', quickAdd: 'ok'|'failed'|'off'}`。设置页据此说明哪一个没登记上。

### 3.7 送达表（P5-1）

方案的表（`design.md:428-432`）在本阶段的范围里收成下面这样。纯函数放在 `src/proactive/presence.py`：

```python
Urgency = Literal["now", "today"]          # direct、check_in 为 now；brief 为 today
Presence = Literal["at_desk", "away", "unknown"]
Route = Literal["normal", "quiet"]          # normal 照用户档位；quiet 加 center_only

def route_delivery(urgency: Urgency, presence: Presence) -> Route
```

| 紧急程度 | 在桌前 | 离开 | 不知道 |
|---|---|---|---|
| 等不了（直达、日间查看） | `normal` | `quiet` | `normal` |
| 今天内（简报） | `normal` | `quiet` | `normal` |

- 接入：`deliver` 加一个关键字参数 `urgency`，在判完当天上限、发布之前读在场记录、调 `route_delivery`；结果为 `quiet` 时载荷加 `"delivery": "center_only"`，返回新值 `sent_quiet`（`Delivery` 字面量加这一个）。`_delivery_output`（`worker.py:60-61`）对 `sent_quiet` 记 `deferred: 0`；`metrics.py` 里按 `sent` 计数的地方实现者逐一核对，`sent_quiet` 和 `sent` 一样算发出。
- 「并入下一次简报」沿用现有的两条：免打扰和工作时段外（`deferred_zone`）、超出当天上限（`deferred_limit`）。在场状态不新增延后。
- 方案表里「专注或会议中」「屏幕共享中」两列、「今天内」在桌前时「托盘和迷你窗」、「可以等」一行，本阶段都不出现：没有这些在场值，也没有「今天内」和「可以等」级别的主动通知（阶段 2 只对「等不了」发通知）。

### 3.8 补课入口（P5-4）

- 新组件 `CatchUpNote`（`shared/components/today/assistant/CatchUpNote.tsx`）：读 `GET /api/assistant/ambient`，`catch_up` 不为空时显示一行「离开期间的 N 件新事」和两个按钮「逐张看」「知道了」。「知道了」调 `POST /api/assistant/catch-up/seen`；「逐张看」在「今天」页把焦点移进牌堆（复用 `TodayBriefStrip.tsx:339` 的 `focusDeck`），在弹窗里把焦点移进紧凑牌堆。点「逐张看」不自动标记已看。
- 挂两处：`TodayBriefStrip` 的最上面一行；托盘弹窗状态句下面一行（P5-3 留一个挂载位，P5-4 只加一行）。
- 查询键用 `[...qk.assistant.all(), 'ambient']`，在组件模块里定义，不改 `queryKeys.ts`（阶段 4 的在途改动在改它）。`useEventBridge.ts` 的 `assistant.changed` 分支追加 `scope === 'presence'` 时失效这个键（`useEventBridge.ts:282-297`）。
- 动效：出现时淡入，时长和曲线取 `motion-tokens.ts`；减少动效时直接出现。

### 3.9 设置页（P5-4）

在「助手主动」一节（`shared/components/settings/proactive/ProactiveSettingsSection.tsx`）末尾挂一个新组件 `AmbientSettingsBlock.tsx`（同目录），三项：在场感知开关、补课门槛、全局快捷键开关。快捷键开关下面列两个键位和登记状态（调 `ambient:shortcut-status`；网页版没有这个 IPC 时写「仅桌面版」）。保存沿用该节「每次只发被改的一项、乐观更新、失败回滚、不显示后端原文」的做法。

---

## 4. 接口与事件（冻结）

| 名称 | 方向 | 形状 | 包 |
|---|---|---|---|
| `GET /api/assistant/ambient` | 渲染进程、主进程 → 后端 | 返回 `AmbientData`（3.1） | P5-1 |
| `POST /api/assistant/presence` | 主进程 → 后端 | 请求 `{state}`；返回 `{presence, catch_up}` | P5-1 |
| `POST /api/assistant/catch-up/seen` | 渲染进程 → 后端 | 无请求体；返回 `{ok: true}` | P5-1 |
| `assistant.proactive.v1` 三个新键 | — | 3.5 | P5-1 |
| SSE `assistant.changed` 新 `scope` | 后端 → 前端 | `presence`（离开空档写入或标记已看）、`settings`（设置保存） | P5-1 |
| IPC `tray:opened` 载荷 | 主进程 → 弹窗 | `{focus?: 'deck' \| 'quick-add'}` | P5-2 发，P5-3 收 |
| IPC `ambient:shortcut-status` | 设置页 → 主进程 | 3.6 | P5-2 实现，P5-4 调 |
| `tray.ts` 导出 `showTrayPopover(focus)` | 主进程内部 | 3.6 | P5-2 |
| 前端客户端 `getAmbient`、`markCatchUpSeen` 和类型 | — | 加在 `shared/api/assistant.ts`，类型取自重新生成的 `openapi.gen.ts` | P5-1 |

`shared/ipc/contract.ts:240` 的 `tray:opened` 由 P5-2 改成可选载荷。

---

## 5. 范围之外的边角（实现时不要顺手做）

- 不给托盘弹窗加 SSE；不改 `useDecisionQueue` 的轮询间隔。
- 不改 `notification_fanout.ts`：`center_only` 现有的含义已经够用。
- 不改 `deeplink.ts`。
- 不改简报和日间查看的触发条件。

---

## 6. 测试要求

### 6.1 每包必须有的测试

- **P5-1**：`route_delivery` 全表九格；`apply_report` 的五种情形（首条、同态、离开转在桌前够门槛、不够门槛、空档）和跨门槛边界；`presence_now` 的过期边界（180 秒整）；`deliver` 在三种在场下的载荷（S7）、`unknown` 时载荷和现在逐字相同；`presence` 接口拒收多余的键和非法值；`ambient` 在读模型某来源失败时仍返回；补课计数只数 `waiting_since_ms >= from_ms` 的卡；计算补课不写 `proactive_run`（S6）；设置的三个新键的合法和非法值；保存设置后发 `scope:'settings'`。现有 `tests/proactive` 全部不改断言。
- **P5-2**：`derivePresence` 全部输入；心跳和变化上报的时机（假定时器）；请求体整个等于 `{state}`（S4）；设置关掉后不再上报；快捷键登记失败时状态为 `failed`、不抛异常；回调只调 `showTrayPopover` 或 `openToday`（S5）；托盘三态的判定和读不到时保持原状；`will-quit` 注销。`electron` 模块全部打桩，照 `frontend/tests/main/` 现有的托盘测试写。
- **P5-3**：第 6.3 节的门测试；`openFromTray` 对每种卡发的 `tray:action`；批准卡没有请求路径（S2）；`focus: 'quick-add'` 时焦点进输入框；状态句三种情形和读取失败；标题里带 Markdown、链接、`<img>` 的卡按字面显示（S3）。
- **P5-4**：补课行的出现、消失、「知道了」调接口、「逐张看」移焦点；`scope:'presence'` 失效查询；设置块三项的保存和回滚；网页版没有 IPC 时的说明。

### 6.2 变异检查（主会话验收时做）

至少：`route_delivery` 离开时返回 `normal`；`apply_report` 不处理空档；`presence_now` 不判过期；上报请求体多带一个键；快捷键回调直接调 `tray:action` 的写类动作；弹窗对批准卡发请求。

### 6.3 验收门的自动化定义

> 读模型能产出的五种卡（`review`、`reminder`、`answer`、`approve`、`start`），每一种在托盘弹窗的紧凑牌堆里，要么能完成作答并调到和「今天」页同一个出口、同样的参数，要么有一个「打开」出口把主窗口带到能作答的地方。

写成测试（P5-3，`frontend/tests/` 下新文件）：对每种卡各造一张虚构卡，分别渲染「今天」页的牌堆和弹窗的牌堆，用同一个打桩的 `createDecisionActions`；对每个 `commit` 类选项断言两边调用的出口和参数相同；对 `approve` 断言只有 `open`，点了只发一条 `tray:action`、链接类型是 `session`。另加一条：弹窗的牌堆选项集合等于「今天」页的（除了 `today` 页才有的选项，如果有，逐个列出理由）。

### 6.4 只能装机后由所有者确认

主进程的改动只做了单元测试，没有在真机上跑过。下面每一条都要装上新版本后看：

1. 菜单栏图标的三态是否清晰，深色和浅色菜单栏下都要看。
2. 两个全局快捷键能否按出弹窗；和已经装的应用有没有冲突（登记返回真但实际没反应的情形）。
3. 锁屏、合盖休眠、空闲五分钟后，`GET /api/assistant/ambient` 的 `presence` 是否变成 `away`；回来后是否变回。
4. 离开超过 30 分钟回来，「今天」页和托盘弹窗是否出现补课行，数字对不对。
5. 应用整晚不开、早上打开时只出现一行补课，没有补发错过的日间查看。
6. 离开期间的「等不了」通知只进铃铛、不弹横幅；回到桌前后新的通知照常弹。
7. 弹窗里对每种卡作答一次，主窗口的「今天」页随后一致；批准卡点「打开」后主窗口落到对应会话。
8. 弹窗里的请求带上了本地令牌（2.1 节的推断）。
9. 关掉在场感知、关掉快捷键后立即生效。

渲染端两处的走查能力不同：

- 「今天」页的补课行和设置块可以用隔离后端加网页版前端走查。补课行要先用 `POST /api/assistant/presence` 在隔离库里造一段离开（先报 `away`，等过门槛或直接让心跳断档，再报 `at_desk`）。
- 托盘弹窗页面**不能**用网页版走查：网页版的入口是 `frontend/src/web/main.tsx`（`vite.web.config.ts:10`、`vite.web.config.ts:118-119`），不经过 `electron/renderer/main.tsx` 里 `?tray=1` 的分支。弹窗只有组件测试；它的观感、焦点、「打开」出口归入上面的装机清单。

---

## 7. 工作包和批次

| 包 | 内容 | 只许改的文件 | 涉及安全线 | 批次 |
|---|---|---|---|---|
| P5-1 后端 | 3.1、3.4 后端部分、3.5、3.7；前端客户端和重新生成的类型 | 新建 `src/proactive/presence.py`；改 `src/proactive/deliver.py`、`src/proactive/worker.py`（只改三处 `_deliver` 调用加 `urgency` 和 `_delivery_output`）、`src/proactive/metrics.py`（只在需要时）、`src/proactive/settings.py`、`src/api/routers/assistant.py`、`src/api/schemas/assistant.py`；`frontend/src/shared/api/assistant.ts`；`frontend/src/shared/types/openapi.gen.ts`（脚本生成）；`tests/proactive/` 下新文件和对应接口测试 | S4、S6、S7 | 1 |
| P5-2 主进程 | 3.2、3.4 主进程部分、3.6 | 新建 `frontend/src/electron/main/presence.ts`、`frontend/src/electron/main/global_shortcuts.ts`；改 `frontend/src/electron/main/tray.ts`、`frontend/src/electron/main/index.ts`（只追加注册调用）、`frontend/src/shared/ipc/contract.ts`（只改 `tray:opened` 一行）；`frontend/tests/main/` 下新文件 | S4、S5、S8 | 1 |
| P5-3 托盘弹窗内容 | 3.3、6.3 的门测试 | 改 `frontend/src/electron/renderer/tray/TrayPopoverApp.tsx`（只加分段切换，原有内容不删）；`frontend/src/electron/renderer/tray/` 下新文件；`frontend/src/electron/renderer/main.tsx`（只改弹窗入口的包裹）；`frontend/src/shared/components/today/assistant/QuickAddPanel.tsx`（只加可选属性）；文案 `frontend/src/shared/i18n/locales/{zh-CN,en-US}/core.json` 的顶层 `tray` 一节；`frontend/tests/` 下新文件 | S1、S2、S3 | 1 |
| P5-4 补课入口和设置 | 3.8、3.9 | 新建 `frontend/src/shared/components/today/assistant/CatchUpNote.tsx`、`frontend/src/shared/components/settings/proactive/AmbientSettingsBlock.tsx`；改 `TodayBriefStrip.tsx`（挂一行）、`ProactiveSettingsSection.tsx`（挂一行）、`frontend/src/shared/hooks/useEventBridge.ts`（只追加一个分支）、P5-3 留的弹窗挂载位（一行）；文案 `frontend/src/shared/i18n/locales/{zh-CN,en-US}/assistant.json` 顶层 `assistant` 下的新子键 `ambient`；`frontend/tests/` 下新文件 | S3 | 2（等 P5-1、P5-3 合入） |

- 批 1 三包文件不重叠，可以同时做。P5-3 不依赖 P5-1：状态句用现有的两个查询，补课行留给 P5-4。P5-2 用自己的最小类型读 `ambient` 和设置，不引用 `openapi.gen.ts`；P5-1 没合入前，主进程的测试用桩。
- 和阶段 4 在途文件的关系：四包都不碰共用说明里列的阶段 4 文件，也不碰工作区里阶段 4 正在改的 `shared/lib/queryKeys.ts`、`shared/chat_model.ts`、文案 `settings.json` 和 `chat.json`。`src/proactive/settings.py` 和 `src/api/schemas/assistant.py` 阶段 4 已经提交过（放行窗口），P5-1 开工前确认工作区里没有它们的在途改动。
- 主进程的包（P5-2）只能单元测试，不启动 Electron 开发版。

---

## 8. 范围之外

- **迷你窗**：所有者没有答复，按不做。
- **外部 Agent 通过 MCP 代答决策卡**：按不允许。**只读的「需要我」列表工具也不做**：卡片的标题、背景、事项名、建议标题都来自邮件和 Teams 内容或模型输出，交给外部 Agent 等于把不可信文本送进另一个带工具的模型，那一侧的围栏和清洗不归本项目管；而验收门不需要它。
- 声音、动效演示页、屏幕共享时隐藏内容、小组件、锁屏审批。
- 会议中、专注两种在场值；按日历判断会议中。
- 免打扰期间托盘图标的月亮角标（方案 8.6）。
- 系统通知的按钮改成决策卡的推荐选项（方案 8.6 最后一条）。
- 快捷键自定义键位。
- 改库的表结构。

---

## 9. 等所有者定（都按默认值做）

| 编号 | 问题 | 默认值和理由 |
|---|---|---|
| Q1 | 外部 Agent 能否通过 MCP 代答或读取决策卡 | 都不做（第 8 节） |
| Q2 | 迷你窗是否要做 | 不做 |
| Q3 | 托盘弹窗要不要删掉 AI 速记、下一场日程、待回复邮件和未读通知两栏 | 不删：原样放进第二个分段「动态」，缺省显示「需要我」。删掉是改现有功能，等所有者定 |
| Q4 | 托盘图标旁的数字要不要从未读通知数改成「需要我」的数 | 不改，仍是未读通知数；「需要我」用圆点表示。改数字的含义是改现有行为，等所有者定 |
| Q5 | 两个快捷键的键位 | `⌃⌥⌘M` 呼出「需要我」，`⌃⌥⌘A` 快速添加；只能开关，不能改键 |
| Q6 | 离开的判定 | 空闲 5 分钟、锁屏、休眠；常量，不进设置 |
| Q7 | 补课门槛 | 离开 30 分钟以上，可设 15 到 240 分钟 |
| Q8 | 离开时「等不了」的通知 | 照常进铃铛和托盘、照常计入每天上限，只是不弹横幅 |
| Q9 | 「N 件新事」数什么 | 离开期间新进入等待、此刻仍在等的决策卡；不含助手做完的事 |
| Q10 | 托盘关着时按快捷键 | 打开主窗口的「今天」页 |
| Q11 | 新设置放在哪里 | 设置 → 事项 →「助手主动」一节末尾 |

---

## 10. 方案前提的更正

| 方案原文 | 实际 | 本文的处理 |
|---|---|---|
| 「送达方式由紧急程度和在场状态共同决定」，五列在场状态（`design.md:428-432`） | 横幅由 Electron 按用户的类别档位决定，后端有意不指定（`deliver.py:6-7`）；能安全加的只有降级 | 后端只在离开时降级成 `center_only`，从不强制横幅（3.7） |
| 「在场感知……得出一个枚举状态（在桌前、专注、会议中、屏幕共享、离开）」（方案 7.7） | 本阶段只做两个值；后端多一个「不知道」，用来保证没有信号时行为和现在相同 | 3.4 |
| 「App 未运行期间错过的简报和查看，在启动时合并为一次补课」（方案 7.7） | 简报当天窗口内已经会补生成一次，日间查看本来就不补（2.6）；缺的是汇总 | 补课只做汇总，由空档机制得到（3.4） |
| 「Electron 的相关接口（`powerMonitor`）本次未能查阅最新文档」（方案 7.7） | 已按 Electron 39 文档核对：`getSystemIdleState` 有 `locked`；`globalShortcut.register` 被占用时可能静默失败 | 3.4、3.6、6.4 |
| 方案 9.2 阶段 5 的后端改动位置写 `src/today/aggregate.py` | 「今天」页的「需要我」已经改用决策读模型，`today` 接口不参与本阶段 | 不改 `src/today/` |
| 方案 9.2 写「新增迷你窗与在场感知模块」 | 迷你窗不做 | 只新增在场感知和快捷键两个模块 |
| 托盘弹窗「沿用现有的 368 × 468 窗口」（方案 8.6） | 属实（`tray.ts:57-58`），但弹窗入口没有查询客户端和提示组件，复用牌堆和快速添加要先补上 | 3.3 |
