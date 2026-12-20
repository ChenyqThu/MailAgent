# 阶段 1B 接入契约（决策与可见）

- **状态**：冻结 v1（2026-12-19 编排者验收）。1B 各工作包按本文实现；改动本文要经编排者同意。Q1、Q5、Q6 编排者已同意按默认值做；Q4、Q13 已向所有者说明，没有答复时按默认值做；Q3 等所有者答复。1B-6 拆成两半：1B-6a（`useRunningItemDispatches` 和侧栏圆点，「今天」页的「助手正在做」要用这个查询）不等 Q3，和 1B-3 同一轮做；1B-6b（外壳上的助手标记，`TitleBar.tsx`、`ShellAssistantMark.tsx`）等 Q3 答复。
- **代码基线**：`main` 的 `ed91155f`。
- **上游**：`design.md`（设计方案）；`handoff.md`；`decision-read-model-contract.md`（读模型契约，下称「读模型契约」）；`shared-layer-contract.md`（共享层契约，下称「共享层契约」）。
- **验收门**（`handoff.md:69`）：四类待办只在决策队列作答；执行行动项时事项页实时显示步骤。
- 行号依据写作 `路径:行号`。没有写目录前缀的：前端文件相对 `frontend/src/shared/`，Gateway 文件相对 `frontend/src/ai-gateway/`，文档相对 `docs/plans/matters-assistant/`；后端文件写全 `src/...`。没有代码依据的判断标「推断」。

---

## 0. 结论

1. **作答出口只调用读模型 `answer_via` 指向的现有接口**，不新建决策表、不新建作答接口。出口放在新目录 `components/matters/decisions/`，「今天」页和事项页共用一份。
2. **版本冲突按「没成功」处理，不按「来源已变」处理。** 牌堆把 `conflict` 的卡在本副牌的生命周期内永久撤下（`decisions/store.ts:374-403`），而版本冲突重新取一次就能再答；出口在作答那一刻从查询缓存取最新的 `expected_version`。这一条和 `decisions/types.ts` 里 `conflict` 的注释不一致，见 Q5。
3. **批准类卡片在牌面上只「打开」**：跳到会话页，由现有审批卡（`PendingApprovalPanel`）作答。出口不碰 Gateway 的审批接口，牌堆本身也不会为批准类卡调用出口（共享层契约 3.3）。
4. **1B 不提供 `confirmOutbound`、`stopRest`、`rejudge`、`ask`、`undo` 五个出口**，所以「对外动作的待确认一拍」在 1B 没有产品接线。普通作答的 5 秒撤销窗口由牌堆的延迟提交实现（第 3 节）。
5. **「今天」页的「等你拍板」一节换成牌堆加「已失效」分组。** 其余四节保留，但所有作答入口下线：提醒行只读、审批卡和回答框不再内嵌。`todayGroups.ts` 在 1B 只能缩减、不能删除（第 4.5 节）。
6. **事项页新增「需要我」（按事项过滤的牌堆）和「助手正在做」（步骤清单）两节。** 待审提案横幅、提醒条、行动项回答框下线；提案审阅弹窗保留，只作为牌面「去事项页逐项看」的落点。
7. **步骤存新表 `matter_step`（DB v79），不复用 `agent_run_step`。** 一次工具调用一行；序号由后端在写入事务里分配；终态在读取时从派发状态推出，不靠事件。
8. **Gateway 只在 `matter_item_run` 的排空循环里观察工具起止**，经本地令牌腿发给后端，发后不等、出错吞掉、排队满了丢弃；上报内容里没有工具返回值。定时跟进（`matter_followup`）的步骤不在 1B 做（Q2）。
9. **步骤的 SSE 事件 `matter.run.step` 直接写查询缓存，不走 200 ms 防抖**；序号断档、遇到新运行时整份重取。
10. **共享步骤流缺一个「追加步骤」事件。** 现有归并函数只能由 `plan` 整体替换步骤列表、其余事件只改已有步骤（`agent-activity/activity.ts:42-48`、`:60-140`），一次一步的运行没法逐步增加。1B 给 `ActivityEvent` 加 `step-add`（Q1）。
11. **助手标记在 1B 有数据的状态是休息、执行中、等我、完成、出错、卡住**；查看中、写稿中没有数据来源。外壳上放一个，位置要所有者定（Q3）。
12. **侧栏「事项」格的圆点现在数的是「等我回答」和「挂了」**，和文案「有行动项正在执行」不一致。1B 改成数排队中和执行中的派发，和外壳标记共用一份查询（Q9）。
13. **拆成七个包，分四轮，每轮最多两个并行，同一轮的两个包不改同一个文件。** 涉及审批、本地令牌接口、运行不受影响的四个包要做安全审查（第 8 节）。

---

## 1. 安全线

1B 新增的每一处都要满足下面几条，验收逐条核对。

- **S1 不动发送令牌、Teams 发送守卫、审批校验。** 1B 不改 `ai-gateway/security/`、审批暂存、`/api/ai/approval/*` 路由、`approvalResume.ts`、发送令牌签发。
- **S2 审批只能在现有审批卡上作答。** 牌面的批准类卡片只有「打开」「重试」「放一边」；出口里没有任何调用 `POST /api/ai/approval/decide` 的代码路径。「今天」页删掉内嵌审批卡后，审批的唯一入口是会话页里的 `PendingApprovalPanel`（`components/agents/AgentRecordView.tsx:93`、`components/agents/AgentConversation.tsx:996`），这个组件 1B 不改。
- **S3 步骤上报不带工具返回内容。** 上报请求体的模式禁止多余字段（`extra=forbid`），没有任何字段能装下工具输出；Gateway 侧不读 `tool-output-available` 片段的 `output`。
- **S4 步骤上报不影响运行。** 上报在排空循环里同步调用、不等待；失败、超时、乱序、被丢弃都不改变运行结果，不抛错，不推迟给 worker 的响应。
- **S5 不可信文字按纯文本显示。** 邮件和 Teams 来的文字（读模型里的提醒原因、反问原文、提案摘要）和工具参数里取出的工作说明，一律以 React 文本节点渲染，不解析 Markdown、不生成链接；工作说明在 Gateway 和后端各截一次长度、去掉控制字符。
- **S6 本地令牌腿。** 步骤写入接口挂在 `src/api/routers/matter_agent.py` 的路由上，依赖 `verify_local_token`（`src/api/routers/matter_agent.py:34-38`，`src/api/auth.py:270-300`），远程用户和渲染进程都调不到。写入还要核对「这个派发当前的任务号就是上报里的任务号」，Gateway 只能给自己正在跑的那一轮写步骤。
- **S7 数据留在本机。** 步骤只写本机 SQLite、只经本机事件总线推给前端，不发给外部服务。

---

## 2. 作答出口（A）

### 2.1 结论

产品的 `DecisionActions` 只实现 `answer` 和 `setAside` 两个出口。`answer` 按卡片的 `answer_via.route` 分派到现有接口；`setAside` 只对提醒调用改期接口（共享层契约 Q6 的默认值）。出口直接用 `createMattersApi`（`api/matters.ts:92`）发请求，不复用 `useAttentionAction`（`components/matters/hooks.ts:298-352`）：那个钩子自带乐观更新、提示和撤销，和牌堆的通知、撤销条会重复。

### 2.2 每个选项调用什么

卡片 id 的格式见读模型契约 2.1（`decision-read-model-contract.md:63`）：`proposal:{update_id}`、`signal:{signal_id}`、`dispatch:{dispatch_id}`、`run:{job_id}`、`chat:{session_id}:{paused_at_ms}`。选项 id 来自 `decisions/toDecisionCard.ts:153` 起的映射。

| 卡片 | 选项 | 接口 | 参数 | 依据 |
|---|---|---|---|---|
| review | `accept` | `POST /api/matters/{matter_public_id}/updates/{update_id}/accept` | 请求体不带 `selected_change_ids`（等于全部接受）；`mutation.expected_version` 见 2.3；`source`、`idempotency_key` 由 `mutation()` 生成 | `src/api/routers/matters.py:1589-1617`；`src/matters/service_updates.py:163`；`api/matters.ts:632-638`、`:68-79` |
| review | `reject` | `POST .../updates/{update_id}/reject` | `reason: ""`；`expected_version` 同上 | `src/api/routers/matters.py:1620-1642`；`src/api/schemas/matters.py:335-337`；`api/matters.ts:640-646` |
| review | `open` | 不调接口 | 见 2.6 | |
| reminder | `resolve` | `POST /api/matters/{pid}/attention/{signal_id}/resolve` | 不带版本（提醒接口不要求，`src/api/routers/matters.py:1757-1762`） | `src/api/routers/matters.py:1764`；`api/matters.ts:656` |
| reminder | `snooze`（作用 later，走 `setAside`） | `POST .../attention/{signal_id}/snooze` | `{preset: '3d'}` | `src/api/routers/matters.py:1791`；`api/matters.ts:664` |
| reminder | `dismiss` | `POST .../attention/{signal_id}/dismiss` | 不带理由 | `src/api/routers/matters.py:1822`；`api/matters.ts:672` |
| reminder | `open` | 不调接口 | 见 2.6 | |
| answer | `reply-{i}` 或自由输入 | `POST /api/matters/{pid}/item-dispatches/{dispatch_id}/answer` | `text` = 第 i 个备选项原文，或 `choice.note`；**不传** `expected_version`（读模型契约 4.7 定为可选，派发的状态 CAS 才是真正的保护，`src/matters/service_dispatch.py:216`、`:712-719`）；文本超过 4000 字（`src/matters/models.py:309`）时前端直接返回 `failed`，不发请求 | `src/api/routers/matters.py:976-977`；`api/matters.ts:314` |
| answer | `open` | 不调接口 | 见 2.6 | |
| approve | `open` | 不调接口 | 见 2.6 | |
| 不可作答的卡 | `retry` | 不调出口，牌堆调 `onRetry`，页面执行 `refetch()` | | `decisions/DecisionDeck.tsx:1035-1040` |

`setAside` 对 reminder 以外的三类直接返回 `{status: 'ok'}`、不发请求。牌堆只在卡片可作答且提供了 `setAside` 时才走出口（`decisions/store.ts:297-299`），所以这三类「放一边」后过了撤销窗口再按 Z，会提示「不能撤销：这次作答已经交出」。这是 Q6 默认值的已知后果。

### 2.3 `expected_version` 从哪里来

**结论：出口在发请求那一刻，从 `qk.decisions` 的缓存里按卡片 id 找最新一条，取它的 `answer_via.expected_version`；缓存里找不到再用卡片 `dto` 上的值。**

理由：牌堆对齐新查询结果时，只比较牌面、不比较 `dto`（`decisions/store.ts:117-119`、`:1007`）。事项版本变了、牌面没变时，卡片里留着的仍是旧版本号，直接用会一直撞版本冲突。

读模型给的 `expected_version` 就是事项的当前版本（读模型契约 4.7）。接受和拒绝都校验版本（`src/matters/service_updates.py:203-204`、`:440-441`）。

### 2.4 失败怎么归类

后端错误码到 HTTP 状态的对应在 `src/api/app.py:205-235`；前端 `ApiError` 带 `code` 和 `httpStatus`，传输失败的 `code` 是 `E_NETWORK`（`api/http_client.ts:224`）。

| 情形 | 后端状态和错误码 | 出口返回 | 理由 |
|---|---|---|---|
| 事项版本冲突 | 409 `E_VERSION_CONFLICT`（`service_updates.py:203-204`、`:440-441`） | `failed`，同时让 `qk.decisions` 失效 | 重新取一次就能再答；归 `conflict` 会把卡永久撤下（0 节第 2 条，Q5） |
| 提案已过期 | 409 `E_UPDATE_STALE`（`service_updates.py:197-201`） | `conflict` | 过期提案只能拒绝或重跑，牌面上接受永远不会成功 |
| 提案已被处理 | 409 `E_UPDATE_ALREADY_REVIEWED`（`service_updates.py:186-190`、`:434-438`） | `conflict` | 已在别处处理 |
| 提醒已关闭 | 409 `E_INVALID_STATE`「attention signal is already closed」（`src/matters/attention.py:303-304`） | `conflict` | 已在别处处理 |
| 派发不在等回答 | 409 `E_INVALID_STATE`（`service_dispatch.py:712-719`） | `conflict` | 已回答、已取消或已失败 |
| 事项、提案、提醒、派发不存在 | 404 `E_MATTER_NOT_FOUND`、`E_CHILD_NOT_FOUND`、`E_NOT_FOUND`（`attention.py:419-428`） | `conflict` | 来源已没了 |
| 参数不合法 | 400 `E_INVALID_ARG` | `failed` | 不该发生；留给重试和排查 |
| 幂等键冲突 | 409 `E_IDEMPOTENCY_CONFLICT`（`matters.py:150-175`） | `failed` | 同上 |
| 无权以这个身份作答 | 403 `E_AUTH_FAILED`（电脑操作草稿要求用户身份，`service_dispatch.py` 的 `_validate_resumed_computer_use_draft`） | `failed` | 用户要去事项页看 |
| 网络、超时、5xx、其他 | `E_NETWORK` 或其他 | `failed` | 卡回到前面，可以再答 |

- `message` 一律经 `components/matters/matterWriteErrorText.ts:19` 转成界面语言的文字，不显示后端的英文 `hint`。
- 一次作答在服务端已经提交、响应却丢了时，用户再答会拿到「已被处理」，归 `conflict`。出口每次请求都生成新的幂等键（`api/matters.ts:68-79`），没法拿到首次结果的重放。这是已知行为，不在 1B 处理。

### 2.5 成功后刷新什么

出口自己做刷新，不依赖牌堆回调：牌堆卸载后的结果会被丢弃（`decisions/store.ts:203-209`），而卸载时窗口里的作答会立即交出（`:1145-1153`）。

| 卡片 | 成功后 |
|---|---|
| 全部 | `qk.decisions.all()` 失效：提案和派发经 `refreshMatter`（清单里已有它），提醒经出口自己的刷新 |
| review | `refreshMatter(queryClient, matter_public_id)`（`components/matters/matterMutation.ts:68`；覆盖清单、待审提案、派发、标签、详情、决策队列、这件事项的步骤快照） |
| reminder | `globalAttentionKey()`、`matterAttentionKey(pid)`（`components/matters/hooks.ts:138-139`） |
| answer | `refreshMatter(queryClient, pid)`（同 `useItemDispatchAction` 的做法，`components/matters/hooks.ts:470-496`） |

失败时（`failed`）也让 `qk.decisions` 失效，下一次作答用新数据。撞上「已在别处处理」（`conflict`）时和成功一样刷新来源（提案和派发经 `refreshMatter`，提醒刷新两份提醒缓存），刷新完成后才放行这张卡：网页版没有 SSE，只刷新决策队列的话，卡片撤下了、页面上这条行动项却还显示「等你回答」，要等轮询才更新。

`refreshMatter` 的清单里有 `qk.decisions.all()` 和 `qk.matters.runSteps(matterId)`（第三轮验收时补的）。网页版没有 SSE，点击路径不刷新这两项时，审阅弹窗里接受提案后牌堆还留着那张卡、回答反问后「助手正在做」还停在「等你回答」，要等 90 秒轮询。这两项不含事项本体的字段，不随排队中的写入推迟。

出口文件放在 `components/matters/` 下，受两道结构闸约束：失效 `qk.matters.*` 只能经 `refreshMatter`（`frontend/tests/components/matters/matterRefreshGate.test.ts`）；带 `expectedVersion` 的文件不许直接用 `useMutation`（`frontend/tests/components/matters/matterMutationGate.test.ts`）。出口不用 `useMutation`，两道闸都不受影响。

### 2.6 「打开」去哪里

`onOpen(card)` 由页面传给 `DecisionDeck`（`decisions/types.ts:465` 起的 `DecisionDeckProps`），出口目录提供一个 `openDecisionTarget(card, page)` 统一实现：

| 卡片 | 在「今天」页 | 在事项页 |
|---|---|---|
| review | 跳到事项页并打开这份提案的审阅弹窗：`useMatterNavigation` 增加可选的 `reviewUpdateId`（`components/matters/navigation.ts:5-15`），`MattersWorkspace` 收到后沿用现有的 `reviewTarget` 通道（`MattersWorkspace.tsx:130`、`:866-871`） | `setReviewId(update_id)`，打开同一个弹窗；这个选项在事项页上叫「逐项看」 |
| reminder | 跳到事项页（`useMatterNavigation.open(pid)`，加 `navigate('/matters')`，同 `TodaySurface.tsx:106-131` 现有做法） | 事项页的提醒卡没有「打开」选项（人已经在这件事项里） |
| answer | 跳到事项页 | 滚动到这条行动项 |
| approve，有 `session_id` | `requestOpenAgentSession(session_id)` 后 `navigate('/sessions')`（`state/ai-chat-panel.ts:245`；会话页按 id 开标签，`components/agents/AgentViewLayout.tsx:189-196`）；会话页的审批卡负责作答 | 同左 |
| approve，没有 `session_id` | 提示「这次运行没有会话记录，打不开审批卡」，不跳转 | 同左 |

牌面选项随页面不同：`useProductDeck(params, onOpen, surface)` 的第三个参数是牌堆所在的页面，缺省是「今天」页，事项页传 `'matter'`。它只影响牌面选项（`decisions/toDecisionCard.ts`），不进查询键。

`chat_session` 来源里 `session_origin` 是 `im`、`team`、`group` 的会话，`openChatTab` 能否正确打开没有核实（Q12）。

### 2.7 牌堆实例、撤销窗口和卸载

- **延迟提交保持 5 秒**：`createDecisionDeckStore` 不传 `timing.answerDelayMs`，取缺省的 `MOTION_TOKENS.undo.duration`（`decisions/store.ts:84`，`lib/motion-tokens.ts:106`）。不提供 `undo` 出口，所以窗口过后不能撤销（共享层契约 3.4）。
- **实例的创建和释放**：渲染进程开着 React StrictMode（`src/electron/renderer/main.tsx:42`）。出口目录提供 `useProductDeck(params, onOpen)`：在 effect 里创建 store、在清理函数里 `dispose()`，用 state 保存当前实例；不能在 `useState` 初始化里创建、再在清理里 `dispose`，那样开发模式下第一次卸载就把唯一的实例释放了。`reset` 只给原型和测试用，产品只用 `sync`。
- **卸载即交出**：离开页面、切换事项时，窗口里还没交出的作答立即交给出口（`decisions/store.ts:1145-1153`）。这是共享层契约 3.6 的既定行为。出口要做到：
  - 牌堆已释放后出口才返回的失败和冲突，用全局提示报出来，文案沿用 `decisions.json` 的 `failedMessage`、`conflictMessage`，因为牌堆已经不在屏幕上。冲突也要提示：用户答完就离开页面，不提示会以为答成了。
  - 出口模块记着「已交出、还没刷新」的卡片 id 和交出它的那副牌，`useProductDeck` 在 `sync` 之前过滤掉**别的牌堆**交出的卡；请求失败时立即放行，成功或冲突时等 `qk.decisions` 刷新后放行。否则从「今天」页跳到事项页时，刚交出的卡会在新牌堆里再出现一次，再答一次只会拿到「已在别处处理」。交出它的那副牌自己不过滤：它的状态机已经记着这张卡抛出了，过滤反而会让它以为卡片从读模型里消失过（见下一条）。
- **同一个 id 再出现**：`dispatch:{id}` 回答后同一个派发会开新一轮、可能再问一次；`signal:{id}` 改期后会回来。牌堆把「已抛出、从读模型里消失过、之后又出现」的卡当成新卡，从底部到达；读模型一直列着的卡不加回（共享层契约 3.5，1B-3 验收时补的规则）。
- **放一边的卡点名取回**：事项页的「回答」「去回答」「审阅」和 R 调用 `store.promote(cardId, 来源里的这张卡)`。卡在牌堆里就提到最前；放一边的卡（本地放一边，或改期已成功）取回到最前，已处理数减一，Z 不再撤到那次放一边；卡有没结束的作答、已经作答提交或按冲突撤下时不动，所以读模型刷新前再点一次不会出第二张（共享层契约 3.5 的取回表）。「今天」页没有这样的入口，放一边的卡在下次进入页面时回来。
- **窗口里的卡在别处被处理**：牌堆对齐时取消窗口里的作答、不调出口（`decisions/store.ts:989-991`），出口不需要处理。
- **强制刷新或关窗**：清理函数不一定执行，窗口里的作答不会发出，等于撤销。不额外处理。

### 2.8 查询键和刷新接线

- `lib/queryKeys.ts` 新增 `decisions: { all: () => ['decisions'], list: (params) => ['decisions', 'list', params] }`，形状和现在的 `decisionListKey` 一致（`decisions/useDecisionQueue.ts:19`），`useDecisionQueue` 改用它。轮询和保鲜参数不变（90 秒、`refetchOnWindowFocus: 'always'`、4 秒）。
- SSE 失效接在 `hooks/useEventBridge.ts` 的现有分支里，全部走 `debounceInvalidate('decisions:all', …)`（200 ms，`:53`、`:93-99`）。决策队列不涉及动画，沿用防抖：

| 事件 | 现有分支 | 依据 |
|---|---|---|
| `matter.changed` | `:315-325` | 读模型契约第 9 节 |
| `matter.attention` | `:192-214` | 同上 |
| `matter.notify` | `:219-230` | 同上 |
| `matter.item.dispatch.changed` | `:246-257` | 同上 |
| `agent.run.changed` | `:261-272` | 同上 |
| IPC `chat:turn-persisted` | 新增订阅：`mailApi.chat.onTurnPersisted?.(…)`，用返回的取消函数清理（`assistant/runtime/useBackgroundChatRun.ts:32`、`:151` 的写法） | 手动聊天审批没有后端事件 |

- `matter.run.step` 不失效决策队列。

---

## 3. 对外动作的「待确认」一拍

**结论：1B 不接线。** 牌堆状态机已经实现了这一拍（1A-2a，`handoff.md` 阶段 1 验收记录），但只有提供了 `confirmOutbound` 出口时，对外选项（outbound、edit-send、expand）才会出现（`decisions/types.ts:199-224`）。1B 的四类卡都没有对外选项：接受提案、处理提醒是本机写入；回答派发是让助手接着跑；批准只打开审批卡。所以 1B 产品里不会出现「待确认」状态。

`handoff.md:69` 把「对外动作的待确认一拍」列为 1B 交付；任务书定下的事第 3 条又规定 1B 不提供 `confirmOutbound`。两者的调和是：1B 交付的是状态机里的这一拍和它的测试（已在 1A-2a 完成），产品接线随第一种「对外动作卡」一起做。

**哪一阶段接线**：默认阶段 4（规则与缓冲）。那时审批持久化（`approval_request`）和发送缓冲落地，牌面上才有能在本机先排队、再在撤销窗口后发出的对外动作，`confirmOutbound` 才有可以调用的后端。如果阶段 3 的任务中途就产出要发出的草稿卡（设计方案 6.5 的 `send`），接线提前到阶段 3（Q11）。接线时出口的撤销窗口取发送侧的 `SEND_UNDO_SECONDS`（共享层契约 3.7）。

---

## 4. 「今天」页（B）

### 4.1 工作台的分节

**结论：主区自上而下为「需要我」「助手正在做」「今天的会」「待回邮件」「临期事项」。** 简报条和快速添加是阶段 2，1B 不放占位。分节 id 沿用 `state/today-section.ts:12` 的五个，只调顺序和名字，避免改动数字键、二级栏和面包屑的对应。顺序和二级栏分组属于界面结构，要所有者确认（Q4）。

| 顺序 | 分节 id | 名字 | 内容 | 数据来源 |
|---|---|---|---|---|
| 1 | `decide` | 需要我 | 牌堆，下面是「已失效」分组 | `useDecisionQueue({})`：`cards` 进牌堆，`data.items` 里 `bucket='expired'` 的进「已失效」 |
| 2 | `out` | 助手正在做 | 排队中和执行中的行动项派发；排队中和执行中的自定义智能体运行；最近失败的运行和派发；最近 24 小时的结果 | 新的执行中派发查询（第 7.4 节）；`qk.agentRuns.list(null, 100)`（`components/today/useTodayData.ts`）；失败的派发沿用 `useLiveItemDispatches` 的 `failed` 一态 |
| 3 | `meet` | 今天的会 | 不变 | 不变 |
| 4 | `reply` | 待回邮件 | 不变 | `GET /api/today`，不变 |
| 5 | `due` | 临期事项 | 只读行，点开去事项页 | 读模型里 `kind='reminder'` 且 `attention_kind` 满足 `isDueSignalKind` 的卡（读模型契约 R-33；`components/today/todaySections.ts:77-90`） |

- 头部「在那之前有几件必须拍板」的计数改为 `cards.length`（读模型契约 R-35；`components/today/useTodaySections.ts:170-173`）。
- 「助手正在做」在 1B 不显示实时步骤，只显示行：标题、所属事项、行首一个 16 px 的助手标记（派发排队中为休息、执行中为执行中）。实时步骤只在事项页（Q10）。
- 右侧时间线（`components/today/todayTimelineRows.ts:48-74`）读的是各节的行和分组。「需要我」改成牌堆后没有行，决策不再进时间线。

### 4.2 牌堆怎么放

- **位置和尺寸**：占主区一栏的宽度，卡宽取 `DECK_TUNING_DEFAULTS.cardWidth` 和栏宽中较小的一个；密度 `full`。
- **空**：牌堆自带的空状态（`decisions/DecisionDeck.tsx:1186-1196`，休息的助手标记加一句话）。「已失效」分组为空时不显示。
- **部分来源失败或被截断**（`useDecisionQueue` 的 `partial`，`decisions/useDecisionQueue.ts:69`）：牌堆上方一行提示「有些来源没有读到」，带「重试」。牌堆照常显示已经读到的卡。
- **整个读取失败且没有缓存**：用现有的 `QueryErrorState`（带重试），不显示牌堆。
- **加载中**：分节骨架，不显示空状态。
- **键盘**：`keyboard` 传 `true`；`keyboardRoot` 传页面自己持有的 ref，挂在包住牌堆的容器上，「今天」的快捷键要用它判断让路（4.6）。

### 4.3 「已失效」分组

只放批准类卡：`agent_run` 的读态 `paused_expired`，和 `chat_session` 中 Gateway 确认已没有这次审批的（读模型契约 5.3，`decision-read-model-contract.md:384-393`）。

- 每行：智能体名或会话标题、「审批已过期」、等待时刻（倒序，读模型契约第 6 节）。不按紧急程度设色（`decision-read-model-contract.md:423`）。
- 唯一的动作是「打开」，走 2.6 的批准类规则。会话页的审批卡会显示失效状态。没有作答、没有放一边。

### 4.4 现在五个分组里的行怎么处理

现在的分组在 `components/today/todayGroups.ts:35`：`waiting`、`inProgress`、`expired`、`attention`、`recent`。

| 分组 | 现在的来源 | 1B |
|---|---|---|
| `waiting` | 待审提案、未处理提醒、`paused_pending` 运行、等回答的派发（`todayGroups.ts:129-196`） | 全部是四类待办，改由牌堆显示，删除 |
| `expired` | `paused_expired` 运行 | 改由「已失效」分组显示，删除 |
| `inProgress` | 排队中和执行中的运行 | 留在「助手正在做」 |
| `attention` | 失败的运行和派发 | 留在「助手正在做」，只读，点开去会话页或事项页 |
| `recent` | 24 小时内的终态运行 | 留在「助手正在做」 |

组件：`TodayItemRow` 保留为只读行，删掉下面 4.5 列出的作答部分；`TodaySectionRow`、`TodayReplyThreadRow`、`TodayTimeline`、`TodayNextHardPoint` 保留。

### 4.5 `todayGroups.ts` 能删多少

依赖方核实如下：

| 依赖方 | 用到的东西 |
|---|---|
| `components/today/todaySections.ts:35-42` | `epochToMs`、`TodayGroup`、`TodayGroupId`、`TodayItem`、`TodaySignalItem`、`Translate` |
| `components/today/useTodayData.ts:39` | `buildTodayItems`、`groupTodayItems`、`TodayGroup` |
| `components/today/TodayItemRow.tsx:49` | `TodayGroupId`、`TodayItem` |
| `components/today/todayVocab.ts:13` | `TodayGroupId`、`TodayItemSource` |
| `frontend/tests/shared/todayLocaleParity.test.ts:16` | `TODAY_GROUP_IDS` |
| `frontend/tests/shared/todayTimelineRows.test.ts:14` | `TodayGroup` |
| `frontend/tests/shared/todayGroups.test.ts` | 整个文件 |

**结论：1B 删掉提案和提醒两种来源、`waiting` 和 `expired` 两个分组、运行的 `paused_pending` 和 `paused_expired` 分支、派发的 `awaiting_input` 分支；保留运行和失败派发的分组逻辑，供「助手正在做」用。** `handoff.md` 第 3 节说 1B 删除这个文件；完全删除要先把「助手正在做」的运行分组搬走，而这一节的长期形态（阶段 2 以后的「助手做了什么」）还没定，1B 搬一次以后还要再搬。整文件删除留到「助手正在做」定型时（Q14）。

`useTodayData.ts` 随之不再查待审提案和提醒，只查运行和派发。

### 4.6 旧作答入口清单

| 位置 | 现在做什么 | 1B |
|---|---|---|
| `TodayItemRow.tsx:192-245` 提醒行的菜单 | 处理、改期、忽略、带理由忽略 | 删除。提醒在牌堆里作答；「临期事项」行只读 |
| `TodayItemRow.tsx:359-370` 内嵌 `PendingApprovalPanel`，`:129-141` 审批探测 | 行内批准、拒绝 | 删除（S2）。去掉对 `PendingApprovalPanel` 和 `fetchPendingApproval` 的引用 |
| `TodayItemRow.tsx:374-392` 行内回答框，`:442` 起的 `DispatchAnswerForm` | 回答助手的反问 | 删除 |
| `TodayItemRow.tsx:177-190` 派发的「取消派发」菜单 | 取消等回答的派发 | 删除。取消只留在事项页的派发块（Q13） |
| `TodayItemRow.tsx:161-173` 行主动作 | 等回答的派发展开回答框；可批准的运行展开审批卡；提案和提醒去事项页 | 只留「去事项页」和「去会话页」两种 |
| `useTodayShortcuts.ts:112-135` E、Z、D | E 处理焦点所在的提醒或把待回邮件标为无需回复；Z 改期；D 忽略 | E 只留待回邮件；Z、D 删除 |
| `TodaySurface.tsx:273-310` 命令面板 | `resolveSignal`、`snoozeSignal`、`dismissSignal` | 删除；`replyTo`、`replyDone`、`nextSection`、`retrySources` 保留 |
| `TodaySurface.tsx:102`、`:106-131` 处理函数 | `useAttentionAction`、回答、取消派发、审批后刷新 | 删除对应的处理函数 |

### 4.7 键盘（共享层契约 Q5）

**结论：焦点在牌堆里，或焦点不在任何元素上时，牌堆里有卡就由牌堆处理；牌堆里没有卡，或焦点在页面其他地方时，由「今天」的键处理。** 焦点在 `<body>` 时归牌堆，和 `rootOwnsTarget` 的语义一致（`hooks/useShortcut.ts:210-223`）。

- 牌堆的键按 root 限定，焦点在列表里时它不响应。
- 牌堆实例在 effect 里创建（2.7），牌堆一定比页面晚注册，而总线按「后注册的先处理」遍历（`hooks/useShortcut.ts:243-264`），所以先问牌堆，它不处理的键才落到「今天」的处理函数。「今天」的处理函数不另外判断让路。这个先后顺序由 `frontend/tests/shared/TodaySurface.test.tsx`「牌堆和列表的键盘分流」一组钉住。
- 牌堆里没有卡时，J、K、数字、Enter、E、S 它不处理（共享层契约 3.9），「今天」页照常跳节、走列表；Z 和 Esc 仍由牌堆处理，空牌堆上能撤回刚才的放一边或作答。第三轮验收在真机上发现：不这样做，一张卡都没有时「今天」页的键全部失效。
- 冲突的键：1 到 5（「今天」跳节，牌堆选第 n 个选项）、J、K、Enter、E、Z。按上面的规则分流后不再冲突。D 从「今天」删掉后不冲突。

键位表改动（`keymap.ts:1274-1339`）：删除 `todaySnooze`、`todayDismiss`；`todayResolve` 保留，命令面板里 `replyDone` 仍带它（`TodaySurface.tsx:289-291`），覆盖测试不受影响；`todaySection` 的说明补一句「焦点在牌堆里时是选项」。`frontend/tests/shared/keymap-palette-coverage.test.ts` 的两张缺口表不加条目。

### 4.8 事项工作台首页（看板）

`MatterFocus` 也有提醒和提案的作答入口，在 1B 一起下线，由「今天」页的包负责（文件归属见第 8 节）：

| 位置 | 现在做什么 | 1B |
|---|---|---|
| `components/matters/MatterFocus.tsx:421` 的 `AttentionActions` | 提醒的处理、改期、忽略 | 删除；行变成只读，点开事项 |
| `MatterFocus.tsx:106` `useBoardSignalKeys` | 看板上 E、Z、D 处理提醒 | 不再调用；`mattersSignalResolve`、`mattersSignalSnooze`、`mattersSignalDismiss` 三条键位这一轮只改成 `wired: false`（`attention.tsx` 的按键提示还引用它们，第 3 轮不归 1B-4；`useBoardSignalKeys` 已在第 3 轮验收返工时由事项页的包删掉），和它们的最后几处引用一起由 1B-7 删除 |
| `MatterFocus.tsx:140` 命令面板 | 提醒的三个动作 | 删除 |
| `MatterFocus.tsx:327` 待审提案的「审阅」 | 打开事项并弹出审阅弹窗 | 改为只打开事项（事项页的「需要我」里有这张卡） |

`MatterFocus` 的 `onSignal`、`onReview` 两个属性在这一轮保留不用（`MattersWorkspace.tsx` 归事项页的包），收尾包删除。

---

## 5. 事项页（C）

### 5.1 两节放在哪里

- **「需要我」**：放在原来待审提案横幅和提醒条的位置（`components/matters/MatterDetail.tsx:1174-1233`），在标签切换之上，任何标签下都看得到。内容是 `useDecisionQueue({matter: public_id})` 的牌堆，密度 `compact`。这件事项没有待办时整节不显示（不放空状态）。紧凑密度的牌堆不显示状态通知（通知只在完整密度的牌堆头部），所以事项页上作答失败、已在别处处理这两种警告一律用全局提示，文字和完整密度下那一句相同。
- **「助手正在做」**：放在「状态」标签里 `StateCard` 之后、行动项列表之前（`MatterDetail.tsx:1268-1289`）。每个派发一份 `ActivityStepList`，标题用行动项标题。没有运行时整节不显示。
- **任务行的助手标记**：行动项行的派发状态徽标（`components/matters/MatterItemDispatchBlock.tsx:147`）旁加一个 16 px 的助手标记（第 7 节）。

新组件放新目录 `components/matters/assistant/`（`handoff.md` 第 7 节「新功能放新目录，旧文件只减不增」）。

### 5.2 旧作答入口清单

| 位置 | 现在做什么 | 1B |
|---|---|---|
| `MatterDetail.tsx:1174-1216` 待审提案横幅 | 「审阅」打开最早一份提案的审阅弹窗 | 删除，由「需要我」取代 |
| `MatterDetail.tsx:575`、`:612`、`:634`，`useMatterShortcuts.ts:99` 键 R（`mattersReview`） | 打开最早一份提案的审阅弹窗 | 键位不变，改为把焦点移到「需要我」并把最早一张提案卡提到最前（`store.promote('proposal:{id}')`） |
| `MatterDetail.tsx:1489-1505` 提案审阅弹窗 `MatterUpdateReview` | 逐项勾选后接受、拒绝、重跑 | **保留**，作为牌面「逐项看」的落点；入口是牌面的「打开」、深链，以及下一行说的两种没有卡的提案（`MatterDetail.tsx:490-506` 的 `initialReviewId`）。弹窗本身不改 |
| 过期的提案，归档或回收站里事项的提案 | 旧页面能打开审阅弹窗（弹窗里可以拒绝、重跑） | 读模型不列这两种，它们没有卡。R、运行记录和 `RunOverlay` 的「审阅」、行动项行的「去看提案」对这两种提案直接打开审阅弹窗；其余提案只把卡提到最前 |
| `MatterDetail.tsx:1226-1233` `AttnBand`（`components/matters/attention.tsx:104-149`） | 提醒的处理、改期、忽略 | 删除，提醒在「需要我」里作答 |
| `MatterItemDispatchBlock.tsx:166-176` 「回答」按钮，`:228-241` 回答框，`:320` 起的 `DispatchAnswerForm` | 回答助手的反问 | 回答框删除；按钮保留，改为把 `dispatch:{id}` 提到牌堆最前并移焦点 |
| `MatterItemDispatchBlock.tsx:177-185` 提案的「审阅」 | 打开审阅弹窗 | 改为把 `proposal:{update_id}` 提到最前 |
| `MatterDetail.tsx:1352-1357` 运行记录的「审阅」、`:1481-1488` `RunOverlay` 的「审阅」 | 打开审阅弹窗 | 同上，提到最前 |
| `MatterItemDispatchBlock.tsx:186-197` 「取消派发」 | 取消活跃派发 | 保留，不属于四类待办 |

两个 `DispatchAnswerForm`（`TodayItemRow.tsx:442`、`MatterItemDispatchBlock.tsx:320`）都删除，回答统一在牌面的自由输入或备选项里完成。

提案审阅弹窗保留接受和拒绝，按字面读验收门「四类待办只在决策队列作答」，它是例外。本文把它定义为牌面的展开页：只能从牌面打开，作答走同一个接口（`useMatterDetailMutations.ts:383-425`）。按任务书保留（Q6）。

### 5.3 事项页的键盘

- **焦点在牌堆里时，键归牌堆；其余情况（包括焦点不在任何元素上）键归事项页。** 这和「今天」页（4.7）不同：事项页的主体是清单和详情，J、K 走清单、S 改状态是常用键，牌堆只是其中一节。第三轮验收在真机上发现，按 4.7 的规则做，点一下详情区空白处之后 J、K 走不了清单，S 会把前牌放一边。
  - 做法：`MatterNeedsMe` 只在焦点在牌堆区域里时让牌堆认领键盘；`useMatterShortcuts.ts` 的 `run` 开头判断「是牌堆的键，并且按键目标在牌堆区域里」（`assistant/deckRoot.ts` 的 `deckOwnsKey`）时让路。牌堆没有的键（N、`/`、A、P、R 等）不受影响。
  - 「回答」「去回答」「审阅」和 R 会把焦点移进牌堆，之后的 J、K、数字键归牌堆；焦点离开牌堆后归还事项页。
- 审阅弹窗、删除确认、添加行动项等弹层打开时，焦点在弹层里：牌堆的 root 判断不成立，事项的键由 `matterKeysYield` 让路，都不响应。
- 同一窗口同一时刻只有一副牌拿键盘（`decisions/keyboardClaim.ts`，最晚认领的赢）。「今天」页和事项页如果在切换主标签时都保持挂载，后挂载的一副会一直占着键盘。「今天」页和事项页是同一个出口下的兄弟路由，切换时卸载，同一时刻只挂着一副牌（1B-5 读路由代码的结论；真机上切换页面后放一边的卡会回来，和它一致）。

---

## 6. 步骤回传（D）

### 6.1 存储

**结论：新表 `matter_step`，DB v79；不复用 `agent_run_step`。**

不复用的理由：

- `agent_run_step.run_id` 外键指向 `agent_run_log`，那张表按团队页成员的 `agent_id` 记账，注释明确写了事项域的命名空间恒不写进来（`src/mail/sync_store_schema.py:871-872`、`:900-913`）。
- `agent_run_step.payload_json` 的约定是 `{input, output_preview}`（`:879`），装着工具输出，和 S3 冲突。
- 设计方案 7.2 本来就规划了 `matter_step`（`design.md:470`）。

表结构（一次工具调用一行）：

| 列 | 类型 | 说明 |
|---|---|---|
| `id` | `INTEGER PRIMARY KEY AUTOINCREMENT` | |
| `matter_id` | `INTEGER NOT NULL REFERENCES matter(id) ON DELETE CASCADE` | |
| `item_id` | `INTEGER NULL REFERENCES matter_item(id) ON DELETE CASCADE` | 1B 恒填；允许空是给阶段 3 的定时跟进和计划步骤留位，SQLite 改 `NOT NULL` 要重建表 |
| `dispatch_id` | `INTEGER NULL REFERENCES matter_item_dispatch(id) ON DELETE CASCADE` | 同上 |
| `job_id` | `INTEGER NOT NULL` | `async_jobs` 的任务号，等于一轮运行；不挂外键，同 `matter_run.async_job_id`（`sync_store_schema.py:370-377`） |
| `call_id` | `TEXT NOT NULL` | 工具调用 id，也是步骤 id |
| `tool_name` | `TEXT NOT NULL` | 工具机器名 |
| `caption` | `TEXT NULL` | 工作说明，不可信纯文本，不超过 120 个字符 |
| `state` | `TEXT NOT NULL CHECK (state IN ('running','done','failed'))` | |
| `start_seq` | `INTEGER NOT NULL` | 开始写入时分配的最后一个序号 |
| `end_seq` | `INTEGER NULL` | 结束写入时分配的最后一个序号 |
| `started_at`、`ended_at` | `INTEGER`（毫秒），`ended_at` 可空 | 后端收到时的时刻；事项域统一毫秒 |
| `duration_ms` | `INTEGER NULL` | Gateway 测得的耗时 |
| `created_at` | `INTEGER NOT NULL` | |

索引：`UNIQUE (job_id, call_id)`；`(dispatch_id, job_id, start_seq)`。

- **保留**：一个派发只留当前这一轮的行。某一轮的第一条开始写入时，在同一事务里删掉这个派发其他任务号的行。事项、行动项、派发删除时级联删除。每轮最多 200 行，超出的写入丢弃。
- **迁移**：`src/mail/sync_store.py:126` 的 `DB_VERSION` 改 79；`sync_store_migrations.py` 加 `if current_version < 79` 块，失败抛 `SyncStoreMigrationError`（同 v77、v78 的写法，`:3653-3687`）；DDL 自成一组，只从 v79 块执行，不并进任何会被旧版本块重放的组（`sync_store_schema.py:865-867` 的教训）。`frontend/src/electron/main/backend_lifecycle.ts:104` 的 `EXPECTED_DB_VERSION` 同步改 79，在迁移说明（`sync_store_migrations.py:576-588` 那一段）加 v79 一条。
- **回退**：纯增量。回退到 v78 的代码不读不写这张表；需要时 `DROP TABLE matter_step` 即可。

### 6.2 序号规则

- **后端分配序号**，在写入事务里（`BEGIN IMMEDIATE`）取这一轮的当前最大值：`MAX(start_seq, COALESCE(end_seq, 0))`，依次加一。
- 一次开始写入产生三个事件（`step-add`、`step-start`、`tool-start`），一次结束写入产生两个（`tool-end`、`step-done` 或 `step-failed`），序号连续。
- **重复和乱序**：同一 `call_id` 的第二次开始写入不产生事件；结束写入先于开始到达时，插入一行并一次产生五个事件；同一调用的第二次结束写入不产生事件。
- Gateway 不分配序号。Gateway 的请求可能被丢弃或乱序到达，由它分配会在库里留下永远补不上的空洞。

### 6.3 后端接口

**写入（只给 Gateway）**：`POST /api/matters/{public_id}/item-dispatches/{dispatch_id}/steps`，加在 `src/api/routers/matter_agent.py`（本地令牌腿，S6）。

请求体（`extra=forbid`）：

| 字段 | 类型 | 说明 |
|---|---|---|
| `job_id` | `int ≥ 1` | |
| `phase` | `'start' \| 'end'` | |
| `call_id` | `str`，1 到 128 个字符，只允许 `[A-Za-z0-9_.:-]` | |
| `tool_name` | `str`，同样的字符集，1 到 128 个字符；`start` 时必填 | 不合规时后端存为 `unknown` |
| `caption` | `str \| null`，`start` 时可选 | 后端去掉 C0、C1 控制字符和双向文字控制符（U+202A 到 U+202E、U+2066 到 U+2069），空白折叠成一个空格，截到 120 个字符 |
| `ok` | `bool`，`end` 时必填 | |
| `duration_ms` | `int ≥ 0 \| null`，`end` 时可选 | |

校验和结果：

- 派发不属于这件事项：404 `E_CHILD_NOT_FOUND`。
- `job_id` 不等于派发当前的 `async_job_id`（`src/matters/service_dispatch.py:436`、`:858-898`）：409 `E_INVALID_STATE`。
- `start` 时派发不是 `running`：409 `E_INVALID_STATE`。`end` 只要求这一行存在、任务号对得上，派发已经结束也接受，免得最后一次调用的结束因为运行先收尾而丢掉。行不存在、派发也已不在执行中的 `end`：409 `E_INVALID_STATE`，不再为收尾了的一轮新增行。
- `start` 没带 `tool_name`、`end` 没带 `ok`：400 `E_INVALID_ARG`。`call_id` 不合字符集：422。
- 超过每轮 200 行、重复写入：200，`{applied: false}`。
- 成功：200，`{applied: true, seq}`；事务提交后 `safe_publish("matter.run.step", …)`（`src/events/publisher.py:161`）。

不新增错误码。

**读取（给渲染进程）**：`GET /api/matters/{public_id}/run-steps`，放在新路由文件 `src/api/routers/matter_steps.py`，鉴权和 `matters.router` 同档，在 `src/api/app.py` 登记（`:537-582` 一带）。

返回 `items`，每个元素是一个派发当前一轮的快照：

| 字段 | 类型 | 可空 | 来源和可信度 |
|---|---|---|---|
| `run_id` | `str`，`job:{job_id}` | 否 | 后端生成 |
| `job_id`、`dispatch_id`、`item_id` | `int` | 否 | 后端 |
| `dispatch_state` | 派发的七个状态之一 | 否 | 后端，服务端 CAS 推进 |
| `outcome` | `'queued' \| 'running' \| 'completed' \| 'awaiting_input' \| 'failed' \| 'stopped'` | 否 | 由 `dispatch_state` 推出：`proposed`、`done` 为 `completed`，`canceled` 为 `stopped`，其余同名 |
| `error_code` | `str` | 是 | 派发的 `error_json.code`，后端写入 |
| `started_at_ms`、`ended_at_ms` | `int` | 是 | 后端。`started_at_ms` 取这一轮最早一步的开始时刻，没有步骤时为空；`ended_at_ms` 在排队中、执行中时为空，否则取派发的 `ended_at`，没有就取 `updated_at` |
| `seq` | `int` | 否 | 这一轮已分配的最大序号，没有步骤时为 0 |
| `steps[].call_id` | `str` | 否 | Gateway 转来的 SDK 调用 id，已校验字符集 |
| `steps[].tool_name` | `str` | 否 | 模型选的工具名，已校验字符集；不是注册表里的名字时界面显示原名 |
| `steps[].caption` | `str` | 是 | 来自模型生成的工具参数，**不可信纯文本** |
| `steps[].state` | `'running' \| 'done' \| 'failed' \| 'stopped'` | 否 | 行的 `state`；这一轮已不在执行（`outcome` 不是 `running`）时，`running` 读成 `stopped` |
| `steps[].started_at_ms`、`steps[].duration_ms` | `int` | `duration_ms` 可空 | 后端时刻；Gateway 测的耗时 |

范围：这件事项里排队中、执行中、等回答的派发，加上本轮收尾不超过 15 分钟的派发（`proposed`、`done`、`failed`、`canceled`；收尾时刻取 `ended_at`，没有就取 `updated_at`）。每个派发只取 `async_job_id` 这一轮；没有任务号的派发（入队失败后收敛成 `failed` 的）不出现。排队中还没开跑的派发 `steps` 为空。窗口长度见 Q7。

**终态不发步骤事件。** 运行收尾时，派发状态迁移已经发 `matter.item.dispatch.changed`（`service_dispatch.py:436-458`、`:461-536`、`:539-586`、`:919-948`）。前端收到后重取快照，快照里的 `outcome` 和读成 `stopped` 的步骤就是终态。这样不用改 `src/agents/run_worker.py`，也不存在「终态事件和最后一条步骤谁先到」的竞态。

新接口要重新生成前端类型（`frontend/package.json:37-39` 的 `gen:types`、`gen:openapi`），对应的一致性测试是 `tests/config/test_openapi_gen_in_sync.py` 和 `frontend/tests/shared/openapi_types_parity.test.ts`。

### 6.4 SSE 事件 `matter.run.step`

载荷：

```
{
  public_id: str, item_id: int, dispatch_id: int, run_id: "job:{job_id}",
  events: [
    { seq: int, at_ms: int,
      type: 'step-add' | 'step-start' | 'tool-start' | 'tool-end' | 'step-done' | 'step-failed',
      call_id: str,
      tool_name?: str,        // step-add、tool-start
      caption?: str | null,   // step-start
      ok?: bool,              // tool-end
      duration_ms?: int|null  // tool-end
    }
  ]
}
```

前端适配函数把每一条转成 `ActivityEvent`（`agent-activity/types.ts:131-154`），`runId` 取 `run_id`，步骤 id 取 `call_id`：

| 线上 `type` | `ActivityEvent` |
|---|---|
| `step-add` | `{type: 'step-add', step: {id: call_id, title: toolTitle(tool_name, t).text}}`（新增事件，Q1） |
| `step-start` | `{type: 'step-start', stepId: call_id, work: caption ?? undefined, activity: 'running'}` |
| `tool-start` | `{type: 'tool-start', stepId: call_id, call: {id: call_id, name: tool_name, label: toolTitle(tool_name, t).text}}`；不填 `detail`、`live` |
| `tool-end` | `{type: 'tool-end', stepId: call_id, callId: call_id, ok, durationMs: duration_ms ?? undefined}`；不填 `result` |
| `step-done`、`step-failed` | 同名，`stepId: call_id` |

一致性：`api/types/events.ts:10-56` 的 `SSE_EVENT_TYPES` 加 `matter.run.step`；`frontend/tests/shared/api/sseEventTypes.contract.test.ts:36-58` 的固定发布文件表加新的发布文件，下限 1；`frontend/src/shared/api/types/events.ts:9` 注释提到的 `docs/reference/integrations/sse-events.md` 仓库里不存在，不补。

### 6.5 Gateway

**拿到工具起止的位置**：`agentRun.ts:883-899` 的排空循环。现在只处理 `text-delta` 和 `error`；工具片段的形状以 `agui/eventMapper.ts:177-231` 的处理为准。

| 片段 | 动作 |
|---|---|
| `tool-input-available`（参数完整，工具即将执行） | 记下开始时刻；上报 `start`，带 `tool_name` 和按白名单取的 `caption` |
| `tool-output-available` | 上报 `end`，`ok: true`，带耗时；**不读 `output`** |
| `tool-output-error`、`tool-output-denied` | 上报 `end`，`ok: false`，带耗时；不读 `errorText` |
| `tool-input-start`、`tool-input-delta`、`tool-input-error`、`tool-approval-request` | 不上报（参数没生成完，或工具没有执行） |

需要审批的工具也会先出 `tool-input-available`，所以会报一次开始、没有结束。行动项运行停在审批上时按失败收敛（`src/agents/run_worker.py:433`），这一步在快照里读成 `stopped`。行动项运行的工具面只有只读类、交付通道、网页和电脑操作，这种情况少见。

**回调签名**：`RunHeadlessAgentOpts`（`agentRun.ts:118-123`）加可选的 `onToolEvent?: (e: HeadlessToolEvent) => void`，其中 `HeadlessToolEvent = { phase: 'start'; callId: string; toolName: string; input: unknown } | { phase: 'end'; callId: string; ok: boolean }`。循环里用 `try { opts.onToolEvent?.(e) } catch {}` 调用，不 `await`。

**谁来接**：`routes/agentRoutes.ts:215-330` 的 `handleAgentRun`。只有 `spec.runKind === 'matter_item_run'`（`agentRun.ts:109`）、锚点完整（`agentRun.ts:313-330` 返回 `{matterId, publicId, itemId, dispatchId}`）、配置里有上报钩子时才建上报器，传进 `runHeadlessAgent`（`:317`）。其他运行种类不传，行为和现在逐字节一致。

**上报器**（新文件 `ai-gateway/stepReporter.ts`）：

- 每个调用 id 记开始时刻，`end` 时算 `duration_ms`。
- 按白名单从参数里取工作说明：表里登记「工具名到一个字符串参数名」，取到后去掉控制字符、折叠空白、截到 80 个字符；不在表里的工具不带 `caption`。初始表只登记只读的检索类工具的查询参数（Q8）。
- 每一轮一条串行队列：上一个请求结束（成功或失败）才发下一个，保证到达顺序。队列里等待的请求超过 64 个时丢弃新的。每个请求 2 秒超时。
- 发送走 `python/clientMatters.ts` 新增的 `reportMatterStep(publicId, dispatchId, body, signal)`，经 `clientCore.ts` 带本地令牌头（`python/clientCore.ts:35-36`）；配置钩子在 `config.ts` 加可选字段，由 `frontend/src/electron/main/ai_gateway_lifecycle.ts` 提供，写法同 `fetchAgentRunSpec`（`python/clientAgents.ts:176-188`，`config.ts:842-847`）。
- 所有错误吞掉，每轮最多记一条调试日志。运行结束时不等队列排空，给 worker 的响应不被推迟。
- `call_id` 不符合 6.3 的字符集时，这次调用不上报。

**各种结局发什么**：Gateway 不发任何终态上报。

| 结局 | Gateway | 界面看到的 |
|---|---|---|
| 正常完成 | 只有逐次调用的起止 | 派发变成 `proposed`、`done` 或 `awaiting_input`，快照 `outcome` 是 `completed` 或 `awaiting_input` |
| 出错 | 同上；没收到结束的调用就停在开始 | 派发 `failed`，没结束的步骤读成 `stopped` |
| 被停止（`E_RUN_STOPPED`） | 同上 | 派发 `canceled`，`outcome` 为 `stopped` |
| 超时（`E_BUDGET_TIME`） | 同上 | 派发 `failed`，`error_code` 为 `E_BUDGET_TIME` |

模型回退链（`agentRun.ts:1010-1046`）只在一次尝试什么都没产出时重跑；重跑沿用同一个任务号，步骤接着记在同一轮里。前一次尝试留下的未结束调用读成 `stopped`。

### 6.6 前端

- **查询键**：`qk.matters.runSteps(publicId) = ['matters', 'run-steps', publicId]`。不挂在 `['matters', 'detail', id]` 前缀下；`refreshMatter` 的清单里单独列了它（2.5），网页版没有 SSE，点击之后靠它刷新。运行过程中事项被改会让快照重取，重取和步骤事件的先后由下面「SSE 写缓存」的第 5 步处理。在 `components/matters/` 里失效这个键要经辅助函数 `matterRunStepsKey(pid)`，不在同一行写 `qk.matters.`（`matterRefreshGate.test.ts` 的匹配规则）。
- **首次加载**：`useMatterRunSteps(publicId)` 取 `GET .../run-steps`，用适配函数把每个快照转成 `{ run: ActivityRun, dispatchId, itemId, outcome, errorCode }`。`ActivityRun.phase`：`queued` 为 `idle`；`running` 恒为 `running`（整轮的结局只看派发状态：一次工具调用就是一步，单个工具失败后助手通常接着做，失败只标在那一步上；SSE 归并后写回缓存前同样处理）；`completed`、`awaiting_input` 为 `done`；`failed` 为 `failed`；`stopped` 为 `stopped`。`summary` 按 `outcome` 和 `error_code` 取界面文案。保鲜时间 30 秒，不轮询，实时性靠 SSE。
- **SSE 写缓存**：`hooks/useEventBridge.ts` 新增 `matter.run.step` 分支，**不走防抖**：
  1. 这件事项的缓存不存在（事项页没开）：忽略。
  2. 缓存里没有这个 `run_id`：让这个键失效，整份重取。
  3. 逐条转成 `ActivityEvent` 交给 `reduceActivity`（`agent-activity/activity.ts:144-159`）：`applied` 继续；`duplicate` 跳过；`gap` 让这个键失效、停止处理本条消息；`foreign` 不会出现。
  4. `setQueryData` 写回。
  5. 写回时这个键如果正在重取，再让它失效一次（默认会取消途中的那次、重新发起）。途中的那次重取发在这条事件之前，返回的快照不含这一步，落地时会整份盖掉刚写的缓存，这一步就从界面上消失，要等下一条事件才补回来；服务端先提交再发事件，重新发起的请求一定含这一步。不在重取时不多发请求。
- **终态和新一轮**：`matter.item.dispatch.changed` 分支（`useEventBridge.ts:246-257`）加一条 `debounceInvalidate('matters:run-steps:{pid}', …)`。
- **跑完以后**：`ActivityStepList` 的 `collapseWhenDone` 用缺省的 `true`，跑完收成一行摘要；结束 15 分钟后快照里不再有它，下次重取时消失。`awaiting_input` 的摘要行带「去回答」，把 `dispatch:{id}` 提到「需要我」最前。
- **步骤标题**：`toolTitle(tool_name, t)`（`components/chat/tool_steps.ts:221-229`）。认得的工具用 `chat.toolTitle.*` 的中英文，认不出的显示机器名；机器名按纯文本显示。语言切换后要等下一次重取才换，不单独处理。
- **工作说明**：作为 `ActivityStep.work` 显示；纯文本，超长用省略号截断（S5）。
- **流光和循环**：步骤流自己认领流光（共享层契约 2.4），1B 不另外处理。

### 6.7 定时跟进不在 1B

**结论：`matter_run`（定时跟进）的步骤不在 1B 做。** 理由：验收门只要求「执行行动项时」；定时跟进的账本是 `matter_run`（`sync_store_schema.py:373-396`），不经派发，读取范围、终态推导都要另写一套；它在「运行」标签里已有自己的记录和浮层。表结构已经给它留了位（`item_id`、`dispatch_id` 可空），阶段 3 加进来时 Gateway 只要把 `matter_followup` 也接上上报器，后端按 `matter_run.async_job_id` 校验（Q2）。

---

## 7. 助手标记（E）

### 7.1 八种状态在 1B 的数据

| 状态 | 1B 有没有数据 | 来源 |
|---|---|---|
| 休息 | 有 | 缺省 |
| 查看中 | 没有 | 简报、查看、分诊是阶段 2 |
| 执行中 | 有 | 执行中的派发（7.4 的查询）；事项页的步骤快照 |
| 写稿中 | 没有 | 1B 的步骤都标 `activity: 'running'`，不按工具区分写稿 |
| 等我 | 有 | `qk.decisions` 里 `waiting` 的卡数；任务行看派发是否 `awaiting_input` |
| 完成 | 有，只在事项页 | 步骤快照从运行中变成 `done`，标记的 `autoRest` 负责回到休息 |
| 卡住 | 有，只在事项页 | 派发被取消（`outcome='stopped'`），按共享层契约 Q7 显示卡住；「步骤超时没有进展」的判断是阶段 3 |
| 出错 | 有，只在任务行 | 派发 `failed` |

### 7.2 三个位置

| 位置 | 尺寸 | 状态的取法 | 数据 |
|---|---|---|---|
| 外壳一处（Q3） | 16 | 有待决卡为「等我」并带数字；否则有执行中的派发为「执行中」；否则休息 | `useDecisionQueue({})`（和「今天」页同一个键，共用缓存）；`useRunningItemDispatches()` |
| 「今天」牌堆头 | 22 | 牌堆自带（`decisions/DecisionDeck.tsx:865-871`，有卡「等我」，没卡休息） | 不用另接 |
| 事项页任务行 | 16 | 有这一轮的步骤快照时用 `deriveAssistantState(run)`（`agent-activity/activity.ts:163-184`）；没有快照时按派发状态：`queued` 休息、`running` 执行中、`awaiting_input` 等我、`failed` 出错、`canceled` 卡住、其余休息 | `useMatterRunSteps`；派发列表 |

- 外壳标记点一下去「今天」页。
- 外壳标记用到的决策查询每 90 秒请求一次 `GET /api/decisions`，从此变成全应用常驻（现在只在「今天」页开着时请求）。读模型每次会向 Gateway 探测聊天审批，开销在本机。默认接受（Q15）。

### 7.3 只有一个在循环

标记自己认领循环（共享层契约 2.4）：只有执行中、查看中、写稿中参与，最晚认领的赢。外壳标记最早挂载，打开事项页后任务行的标记接过循环，外壳变静帧；离开事项页后认领释放，外壳重新循环。不需要额外接线。验收要在真机上看一遍：外壳和任务行同时处于执行中时只有一个在转。

### 7.4 侧栏圆点

核实：侧栏「事项」格的圆点（`components/layout/Sidebar.tsx:270-277`，`navigation/registry.ts:121-123`、`:317`）数的是 `useLiveItemDispatches()` 的条数；这个查询不传状态，用服务端缺省的「等我回答」和「挂了」两态（`components/matters/hooks.ts:437-449`，`src/matters/service_dispatch.py:56-59`）。注释写「进行中」，读屏文案是「有行动项正在执行」（`core.json:638`），和数据不一致。

**结论：1B 修。** `components/matters/hooks.ts` 新增 `useRunningItemDispatches()`，传 `states: ['queued', 'running']`，键为 `[...qk.matters.itemDispatches(), 'running']`。它在 `qk.matters.itemDispatches()` 前缀下，现有的 SSE 失效（`useEventBridge.ts:246-257`）和 `refreshMatter` 都覆盖得到。侧栏圆点和外壳标记都用它。等回答的派发已经进「需要我」，挂了的派发在「助手正在做」，不再需要这颗圆点提示（Q9）。

---

## 8. 拆包和路径分配（F）

### 8.1 包

| 包 | 目标 | 只许改 | 不许改 | 依赖 | 档 |
|---|---|---|---|---|---|
| **1B-1 步骤后端** | 6.1 到 6.4 的表、迁移、写入和读取接口、SSE 发布 | `src/mail/sync_store.py`、`sync_store_schema.py`、`sync_store_migrations.py`；新文件 `src/matters/run_steps.py`；`src/api/routers/matter_agent.py`；新文件 `src/api/routers/matter_steps.py`；`src/api/app.py`（只加路由登记）；`src/api/schemas/` 下新增或追加模式；`frontend/src/shared/api/types/events.ts`；`frontend/tests/shared/api/sseEventTypes.contract.test.ts`；`frontend/src/electron/main/backend_lifecycle.ts`（只改 `EXPECTED_DB_VERSION`）；生成的类型文件；`tests/` 下新测试；`tests/matters/test_matters_contract_parity.py`（如需登记新表） | `src/agents/run_worker.py`、`src/matters/service_dispatch.py`、`src/matters/run_service.py`、`src/api/routers/matters.py`；任何 Gateway 和前端界面文件 | 无 | Opus |
| **1B-2 步骤上报** | 6.5 | `ai-gateway/agentRun.ts`、新文件 `ai-gateway/stepReporter.ts`、`ai-gateway/routes/agentRoutes.ts`、`ai-gateway/python/clientMatters.ts`、`ai-gateway/python/domainTypes.ts`、`ai-gateway/config.ts`、`frontend/src/electron/main/ai_gateway_lifecycle.ts`；`frontend/tests/` 下新测试 | `ai-gateway/security/`、审批相关文件、`chatRun.ts`、`approvalResume.ts` | 无（按本文的接口形状写，测试用假接口） | Opus |
| **1B-3 数据接线** | 第 2 节全部；6.6 的数据层；`step-add` 事件 | `lib/queryKeys.ts`、`hooks/useEventBridge.ts`、`decisions/useDecisionQueue.ts`（只换键）、`agent-activity/types.ts` 和 `activity.ts`（只加 `step-add`）、`components/matters/navigation.ts`（只加 `reviewUpdateId`）；新目录 `components/matters/decisions/`、`components/matters/steps/`；`i18n/locales/*/decisions.json`；对应测试；`shared-layer-contract.md` 补 `step-add` 一行 | `components/matters/hooks.ts`、任何页面组件、`decisions/` 其余文件、`assistant/` | 1B-1 合入（用到 `SSE_EVENT_TYPES` 的新名字和生成的类型） | Opus |
| **1B-6 外壳标记** | 7.2 外壳位置、7.4 | `components/layout/TitleBar.tsx`、`components/layout/Sidebar.tsx`、新文件 `components/layout/ShellAssistantMark.tsx`、`components/matters/hooks.ts`（只加 `useRunningItemDispatches`）、`i18n/locales/*/core.json`；对应测试 | `navigation/registry.ts`（圆点的 kind 不变，只换数据）、`IconRail.tsx` | 无 | Sonnet |
| **1B-4 「今天」页和看板** | 第 4 节全部 | `components/today/` 下全部文件、新目录 `components/today/workbench/`、`state/today-section.ts`、`components/today/TodayNavPanel.tsx`（按 Q4 的结论；它在 `components/today/` 下，已含在前一项里）、`keymap.ts`、`frontend/tests/helpers/keymapSites.ts`、`components/matters/MatterFocus.tsx`、`i18n/locales/*/today.json`、`core.json`（快捷键说明）；对应测试 | `assistant/`、`components/matters/` 下除 `MatterFocus.tsx` 以外的文件、`useMatterShortcuts.ts`、`attention.tsx` | 1B-3 | Opus |
| **1B-5 事项页** | 第 5 节全部；6.6 的界面；任务行标记 | `components/matters/MatterDetail.tsx`、`MatterItemDispatchBlock.tsx`、`detail/MatterItemGroups.tsx`（如需传参）、`MattersWorkspace.tsx`、`useMatterShortcuts.ts`（只改 `run` 的让路判断）、新目录 `components/matters/assistant/`、`i18n/locales/*/matters.json`；对应测试 | `MatterUpdateReview.tsx`、`MatterFocus.tsx`、`attention.tsx`、`keymap.ts`、`hooks.ts` | 1B-3；任务行标记的派发状态映射不依赖 1B-6 | Sonnet |
| **1B-7 收尾** | 删孤儿和过时测试 | 删除 `attention.tsx` 里不再使用的 `AttentionActions`、`AttnBand`；`keymap.ts` 的 `mattersSignalResolve`、`mattersSignalSnooze`、`mattersSignalDismiss` 三条键位；`MatterFocus` 的 `onSignal`、`onReview` 属性和 `MattersWorkspace` 里对应的传参；`hooks.ts` 的 `useAttentionAction`（确认没有调用方后）；对应测试 | 其余 | 1B-4、1B-5 | Sonnet |

### 8.2 轮次

| 轮 | 并行的包 | 两包之间没有共享文件的核对 |
|---|---|---|
| 1 | 1B-1 ∥ 1B-2 | 后端加三个前端文件（`events.ts`、SSE 契约测试、`backend_lifecycle.ts`）对 Gateway 文件 |
| 2 | 1B-3 ∥ 1B-6 | `hooks.ts`、`core.json` 只归 1B-6；1B-3 只引用 `hooks.ts` 的现有导出 |
| 3 | 1B-4 ∥ 1B-5 | `keymap.ts`、`MatterFocus.tsx`、`today.json` 归 1B-4；`MatterDetail.tsx`、`MattersWorkspace.tsx`、`useMatterShortcuts.ts`、`matters.json` 归 1B-5。1B-5 的键 R 只改行为、不改键位表 |
| 4 | 1B-7 | |

第 3 轮两个包都在 `main` 工作区里改，任何一包的中间状态都要能通过类型检查：1B-4 不删 `useBoardSignalKeys` 和 `MatterFocus` 的属性，1B-5 不删 `attention.tsx` 的导出，统一留给 1B-7。（验收返工时两包都已交回，`useBoardSignalKeys` 没有调用方，提前由 1B-5 删掉，让键位表的接线测试通过。）

### 8.3 现状地图列的十四处碰撞文件归属

| 编号 | 文件 | 归属 |
|---|---|---|
| 1 | `keymap.ts`、`keymap-palette-coverage.test.ts`、`keymapSites.ts` | 1B-4 |
| 2 | `useEventBridge.ts` | 1B-3；`events.ts`、`sseEventTypes.contract.test.ts` 归 1B-1 |
| 3 | `lib/queryKeys.ts` | 1B-3 |
| 4 | `TodaySurface`、`TodayItemRow`、`useTodayData`、`useTodaySections`、`todayGroups`、`todaySections` | 1B-4 |
| 5 | `components/matters/hooks.ts` | 1B-6；`useAttentionAction` 的删除归 1B-7 |
| 6 | `MatterDetail.tsx` 及 `MatterItemGroups`、`MatterItemDispatchBlock`、`MattersWorkspace` | 1B-5；`MatterUpdateReview` 不改 |
| 7 | 两个 `DispatchAnswerForm` | `TodayItemRow` 的归 1B-4，`MatterItemDispatchBlock` 的归 1B-5 |
| 8 | `agentRun.ts`、`agentRoutes.ts`、`clientMatters.ts`、`domainTypes.ts` | 1B-2；`matter_agent.py` 归 1B-1；`domainClient.ts` 不改 |
| 9 | `sync_store.py`、`sync_store_schema.py`、`sync_store_migrations.py`、`test_matters_contract_parity.py` | 1B-1 |
| 10 | `service_dispatch.py`、`run_service.py`、`src/agents/run_worker.py` | 都不改 |
| 11 | `src/api/app.py`、`matters.py` | `app.py` 归 1B-1（只加登记）；`matters.py` 不改 |
| 12 | `AppShell`、`TitleBar`、`IconRail`、`Sidebar`、`registry` | `TitleBar`、`Sidebar` 归 1B-6；其余不改 |
| 13 | i18n | `decisions.json` 归 1B-3；`core.json` 第 2 轮归 1B-6、第 3 轮归 1B-4；`today.json` 归 1B-4；`matters.json` 归 1B-5 |
| 14 | `TrayPopoverApp` | 不改（阶段 5） |

### 8.4 做完的标准

每个包交回时分开写「亲眼跑通的」和「没有验证的」（`handoff.md` 第 6 节）。

- **1B-1**：从 v78 的库原地升级到 v79 并通过迁移测试；新库从零建到 v79；写入接口无本地令牌返回 403、带 `output` 字段返回 422、任务号不对返回 409；序号连续；快照的 `outcome` 和读成 `stopped` 的规则有测试；`./venv/bin/python -m pytest tests/config tests/agent_eval -q` 和新增的测试通过；`tests/config/test_openapi_gen_in_sync.py` 通过；前端 SSE 契约测试通过。
- **1B-2**：非 `matter_item_run` 的运行不创建上报器；上报钩子抛错、返回失败的 Promise、永不返回三种情况下，运行结果和不接上报器时相同，响应不被推迟；上报的请求体里没有 `output`、`errorText`；`pnpm --dir frontend typecheck && pnpm --dir frontend lint` 通过；新测试用 `(cd frontend && ./node_modules/.bin/vitest run <files>)` 通过。
- **1B-3**：第 9 节 1B-3 的测试全部通过；`decisions/` 的现有测试全部通过；`matterRefreshGate`、`matterMutationGate` 通过；三道类型检查和 lint 通过。
- **1B-4**：渲染「今天」页时，四类卡的任何作答控件都只出现在牌堆里；没有 `PendingApprovalPanel`；键盘分流测试通过；键位覆盖测试通过；真机看一遍深色、浅色、减少动效。
- **1B-5**：事项页没有横幅、提醒条、回答框；「回答」「审阅」把卡提到最前；跑一次真实的行动项派发，事项页实时出现步骤、跑完收成一行；刷新后能看到同样的步骤；真机看一遍深色、浅色、减少动效。
- **1B-6**：圆点只数排队中和执行中；外壳标记三种状态切换正确；外壳和任务行同时执行中时只有一个在转。
- **1B-7**：`grep` 不到删掉的导出；全部相关测试通过。

### 8.5 要做安全审查的包

| 包 | 查什么 |
|---|---|
| 1B-1 | 写入接口只挂本地令牌腿；请求体模式禁止多余字段；任务号和派发状态校验；工作说明的清洗和长度；SSE 载荷里没有工具输出；读取接口的鉴权和 `matters.router` 同档 |
| 1B-2 | 只读工具片段的调用 id、工具名、参数里白名单的那一个字段；不读 `output`、`errorText`；不 `await`、不抛错；只对 `matter_item_run`；不碰 `security/` 和审批暂存 |
| 1B-3 | 出口里没有审批作答的路径；批准类卡只走「打开」；出口只调用 `answer_via` 的四条路线；失败后不自动重试 |
| 1B-4 | 删掉内嵌审批卡后，「今天」页没有别的批准入口；提醒行只读；不可信文字按纯文本 |

---

## 9. 测试清单（G）

### 9.1 新增的行为测试

**1B-1（后端）**

- 写入：无本地令牌 403；请求体多一个 `output` 字段被拒；派发不属于事项 404；任务号不是派发当前一轮 409；派发不在执行中时 `start` 被拒、`end` 对已有行仍接受。
- 序号：一次 `start` 加一次 `end` 分配 1 到 5；两轮调用交错时序号仍连续；先 `end` 后 `start` 产生五个事件、之后的 `start` 不产生事件；重复写入 `applied: false`。
- 工作说明：控制字符、双向文字控制符被去掉；超过 120 个字符被截断；`<b>` 之类原样存成文字。
- 保留：新一轮第一条 `start` 删掉同一派发旧一轮的行；超过 200 行后丢弃。
- 快照：派发各状态到 `outcome` 的对应；这一轮已结束时 `running` 读成 `stopped`；15 分钟窗口的边界；排队中的派发 `steps` 为空。
- 迁移：v78 原地升级；v79 新建；回退说明里的 `DROP TABLE` 后旧代码照常启动。
- SSE：写入提交后才发布；载荷字段只有 6.4 列出的那些。

**1B-2（Gateway）**

- 模拟一条带两次工具调用的流：上报器收到两对 `start`、`end`，顺序正确，耗时非负。
- 上报钩子同步抛错、返回失败、永不返回：`runHeadlessAgentOnce` 的结果和不接上报器时相同；返回不被推迟（用假时钟或计时断言）。
- 请求体只有 6.3 列出的字段；`tool-output-available` 的 `output` 带上一个特殊字符串，断言它不出现在任何请求里。
- 非 `matter_item_run` 的规格、锚点不完整的规格：不创建上报器。
- 白名单：表里的工具取到截断后的说明；不在表里的工具没有 `caption`。
- 队列：超过 64 个等待的请求时丢弃新的，不影响运行。

**1B-3（数据接线）**

- 出口：按 2.4 的表，逐个错误码断言返回 `ok`、`conflict` 还是 `failed`；`E_VERSION_CONFLICT` 返回 `failed` 并让 `qk.decisions` 失效。
- `expected_version`：缓存里的版本比卡片新时用缓存里的。
- 批准类卡：选「打开」时没有任何网络请求，调用了 `requestOpenAgentSession`；没有 `session_id` 时只出提示。
- 成功后的失效：按 2.5 的表断言失效了哪些键。
- 卸载：牌堆释放后出口失败或冲突，出全局提示；别的牌堆「已交出、还没刷新」的卡不进新牌堆。
- 同一个 id 再出现：派发卡回答成功、读模型去掉它之后带着新问题回来，牌堆显示新问题；读模型一直列着时不重新出现。
- 运行中有一步失败：整轮仍是执行中，失败只标在那一步上。
- StrictMode 下挂载两次：只有一个活着的 store，窗口里的作答只交出一次。
- SSE 和 IPC：五个事件和 `chat:turn-persisted` 都让 `qk.decisions` 失效（经防抖）；`matter.run.step` 不让它失效。
- 步骤缓存：`applied` 写回；`duplicate` 不变；`gap` 让键失效；缓存没有这个运行时让键失效；缓存不存在时什么都不做；写缓存是同步的（不经计时器）。
- `step-add`：追加步骤；同 id 再追加不重复；在 `plan` 之后追加不打乱已有步骤。
- 线上事件到 `ActivityEvent` 的适配：`tool-end` 没有 `result`；未知工具名的标题是原名。

**1B-4（「今天」页和看板）**

- 用四类卡和已失效卡的样例渲染：牌堆外没有接受、拒绝、处理、改期、忽略、回答框、批准按钮；页面里没有 `PendingApprovalPanel`。
- 「已失效」只有「打开」；「临期事项」行只读。
- 键盘：焦点在牌堆里按 J，牌堆换卡、列表焦点不动；焦点在列表里按 J，列表移动、牌堆不动；焦点在牌堆里按 Z 是撤销、不是改期；按 1 在牌堆里选第一个选项、在列表里跳到第一节；焦点在 `<body>` 时牌堆响应。
- 看板：提醒行没有三个动作按钮，E、Z、D 不注册。
- 来自邮件的提醒原因带 `<a href>` 字样时按文字显示。

**1B-5（事项页）**

- 没有横幅、提醒条、回答框。
- 「回答」「审阅」按钮把对应卡提到牌堆最前并把焦点移过去；键 R 同样。
- 牌面「打开」提案打开审阅弹窗；弹窗打开时按 J、K、数字键，牌堆不动。
- 步骤流：喂一组事件后显示步骤、跑完收成一行；工作说明里的标记按文字显示；刷新（重新挂载）后显示同一份快照。

**1B-6（外壳标记）**

- 圆点只数 `queued`、`running`，不数 `awaiting_input`、`failed`。
- 外壳标记：有待决卡为「等我」并带数字；没有待决、有执行中为「执行中」；都没有为休息。
- 外壳和任务行同时执行中：只有一个标记在循环。

### 9.2 要改或删的现有测试

| 文件 | 原因 | 处理 | 包 |
|---|---|---|---|
| `frontend/tests/shared/todayGroups.test.ts` | 删掉提案、提醒来源和 `waiting`、`expired` 分组 | 删对应用例，留运行和派发失败的用例 | 1B-4 |
| `frontend/tests/shared/todaySections.test.ts` | 「等你拍板」和「临期事项」改由读模型提供 | 改 | 1B-4 |
| `frontend/tests/shared/TodaySurface.test.tsx` | 行内审批、回答框、提醒菜单、E/Z/D 下线 | 改 | 1B-4 |
| `frontend/tests/shared/todayLocaleParity.test.ts` | `TODAY_GROUP_IDS` 缩减 | 改 | 1B-4 |
| `frontend/tests/shared/todayTimelineRows.test.ts` | `TodayGroup` 类型和「需要我」不再进时间线 | 改 | 1B-4 |
| `frontend/tests/shared/keymap.test.ts`、`keymap-palette-coverage.test.ts` | 删五个键位 | 改 | 1B-4 |
| `frontend/tests/eslint-rules.test.ts:1018` | 用例代码里写了 `mattersSignalResolve`；要核实规则是否校验键位 id 存在 | 必要时换成仍存在的 id | 1B-4 |
| `frontend/tests/components/matters/MatterFocusTiles.test.tsx` | 提醒按钮和审阅弹窗入口下线 | 改 | 1B-4 |
| `frontend/tests/components/matters/MatterItemDispatch.test.tsx` | 回答框删除 | 改 | 1B-5 |
| `frontend/tests/components/matters/MatterDetailWrites.test.tsx:484` 一带 | 横幅的「审阅」按钮删除 | 改 | 1B-5 |
| `frontend/tests/shared/MattersP5Renderer.test.tsx:70-71` | `AttnBand` 删除 | 删用例 | 1B-7 |
| `frontend/tests/shared/attentionActionUndo.test.tsx` | `useAttentionAction` 没有调用方后删除 | 删 | 1B-7 |
| `frontend/tests/shared/decisions/useDecisionQueue.test.tsx` | 键改由 `qk.decisions` 提供 | 改 | 1B-3 |
| `frontend/tests/shared/api/sseEventTypes.contract.test.ts` | 新事件和新发布文件 | 改 | 1B-1 |
| `tests/mail/` 下 DB 版本相关测试（如 `test_sync_store_v78_contact_merge.py`） | 版本号断言 | 核实，必要时改 | 1B-1 |

`MatterUpdateReviewKeys.test.tsx`、`MatterUpdateReviewStale.test.tsx`、`pending_approval_panel.test.tsx` 不受影响：审阅弹窗和审批卡都不改。

---

## 10. 不在 1B 做的事

- 决策物理表和 `POST /api/decisions/{id}/answer`（任务书定下的事第 1 条）。
- 牌面上直接批准（共享层契约 Q3）。
- `confirmOutbound`、`stopRest`、`rejudge`、`ask`、`undo` 出口（第 3 节）。
- 计划、并行、断点、步骤卡住的判断（阶段 3）。
- 定时跟进的步骤（6.7）。
- 「今天」页「助手正在做」的实时步骤（Q10）。
- 简报条、快速添加（阶段 2）。
- 聊天侧改动：`shared/assistant/` 只读、只复用。
- 托盘弹窗和迷你窗（阶段 5）。
- 写稿中、查看中两个标记状态的数据。

---

## 11. 对不上的地方

| 来源 A | 来源 B | 以谁为准 | 处理 |
|---|---|---|---|
| 任务书和现状地图写归并函数叫 `reduceRun` | 共享层的函数是 `reduceActivity`（`agent-activity/activity.ts:144`）；`reduceRun` 是原型的名字 | 代码 | 本文统一写 `reduceActivity` |
| 共享层契约 2.3：步骤由事件归并得到 | 归并函数没有「追加步骤」，`step-start` 只改已有步骤（`activity.ts:42-48`、`:75-83`） | 本文 | 加 `step-add`（Q1），1B-3 同步共享层契约 |
| `decisions/types.ts` 注释：`conflict` 包括版本冲突 | 版本冲突重取即可再答，归 `conflict` 会永久撤下（`store.ts:374-403`） | 本文 | 版本冲突归 `failed`（Q5） |
| `handoff.md:69`：「待确认」一拍是 1B 交付 | 任务书第 3 条：1B 不提供 `confirmOutbound` | 任务书 | 第 3 节 |
| `handoff.md` 第 3 节：1B 删除 `todayGroups.ts` | 「助手正在做」还要用它的运行分组 | 本文 | 只缩减（4.5，Q14） |
| 设计方案 7.2：`matter_step.run_id` | 1B 的行动项运行没有 `matter_run` 行 | 本文 | 用 `job_id` 标识一轮（6.1） |
| 设计方案 7.5：Gateway 在步骤开始、结束和每次工具调用时回调 | 1B 一次调用就是一步；终态不由 Gateway 回调 | 本文 | 6.3、6.5 |
| 验收门：四类待办只在决策队列作答 | 任务书：保留逐项审阅界面作为「去事项页逐项看」的落点，弹窗里能接受、拒绝 | 任务书 | 弹窗定义为牌面的展开页（5.2，Q6） |
| 侧栏圆点注释和文案：进行中、正在执行 | 数据：等我回答和挂了（`hooks.ts:437-449`） | 文案 | 改数据（7.4） |
| `TitleBar.tsx:73-75` 注释：铃铛是外壳上唯一的告警、待办入口；`:151` 展开态右侧零常驻控件 | 任务书要求外壳上放一个助手标记 | 待所有者 | Q3 |
| `events.ts:9` 注释提到 `docs/reference/integrations/sse-events.md` | 仓库里没有这个文件 | 代码 | 不补 |
| 现状地图：`toUIMessageStream` 在 `agentRun.ts:851` | 实际在 `:853` | 代码 | |
| 现状地图把 `run_worker.py` 列在事项域文件里 | 实际路径是 `src/agents/run_worker.py` | 代码 | |
| 现状地图：键位表「今天」在 `:1276-1333`、牌堆在 `:1344-1400` | 实际「今天」`:1274-1339`，牌堆 `:1340-1406` | 代码 | |

---

## 12. 待定问题（H）

每一项都给了默认值，各包按默认值先做。标「问所有者」的，第一段是可以直接转述的大白话。

**Q1 共享步骤流加 `step-add` 事件。**
默认加：`{type: 'step-add'; step: {id: string; title: string; lane?: string}}`，步骤不存在时追加一个 `pending` 步骤，存在时只推进序号。改动在 `agent-activity/types.ts` 和 `activity.ts`，原型不受影响（它总是先发 `plan`）。另一个办法是让 `step-start` 带可选 `title`、步骤不存在时创建，改动更小，但一个事件有两种语义。**编排者已同意按默认值加 `step-add`**，1B-3 同步共享层契约和类型文件。

**Q2 定时跟进的步骤放到哪一阶段。**
默认阶段 3，理由见 6.7。

**Q3 外壳上的助手标记放在哪里。（问所有者）**
问的是：应用最上面一栏要放一个小的助手头像，有事等着处理时带数字，助手在干活时转圈，点一下去「今天」页。放在左上角搜索、铃铛那一组里，还是放在左边图标栏的「事项」格上（替换现在那颗小圆点）。默认放在铃铛左边，尺寸 16。这和「铃铛是唯一的提醒入口」「右侧不放常驻控件」两条现有约定有冲突；放在图标栏上不冲突，但要改导航角标的写法。

**Q4 「今天」页的分节顺序和二级栏。（问所有者）**
问的是：「今天」页改成工作台后，从上到下是「需要我」「助手正在做」「今天的会」「待回邮件」「临期事项」，左边的二级栏也按这个顺序。默认就这样排：「需要你」一组放「需要我」「助手正在做」，「今天」一组放会、邮件、临期。不改顺序的话，「助手正在做」会留在页面最底下，和设计方案不一致。

**Q5 版本冲突归「没成功」。**
默认归 `failed`，并把 `decisions/types.ts` 里 `conflict` 的注释改成「已被别处处理、来源已没了、审批已失效」。**编排者已同意**，注释由 1B-3 改。

**Q6 提案审阅弹窗保留作答能力。**
默认保留，只能从牌面打开。如果验收门要按字面执行，弹窗要改成只读，用户勾选后回到牌面作答，工作量大一截，也和任务书「保留逐项审阅界面」冲突。**编排者已同意按默认值做**，阶段 1 汇报时告诉所有者。

**Q7 跑完的运行在「助手正在做」里留多久。**
默认 15 分钟。太短会让刚跑完、还没来得及看的结果在刷新后消失；太长会让这一节堆满已结束的行。

**Q8 工作说明的白名单。**
默认只登记只读检索类工具的查询参数，截到 80 个字符。参数来自模型，可能夹带邮件里的文字；按纯文本显示、只取一个字段、只取检索词，风险可控。表留空也可以，步骤只显示工具名。**已定**：登记九个只读检索工具的检索词（邮件全文、附件全文、资料库、通讯录、事项、KOS 两个、聊天记录、Teams 消息），表在 `ai-gateway/stepReporter.ts`；`web_search` 的检索词会发往外部，不登记。

**Q9 侧栏圆点改成只数执行中。**
默认改（7.4）。

**Q10 「今天」页「助手正在做」不显示实时步骤。**
默认不显示，只显示行和标记。显示的话要为每件事项各订一份步骤快照，或者新增跨事项的步骤读取接口。

**Q11 「待确认」一拍在哪一阶段接线。**
默认阶段 4；阶段 3 如果出现要发出的草稿卡，提前到阶段 3（第 3 节）。

**Q12 两处没有核实的运行时事实。**
一是 `im`、`team`、`group` 来源的会话能否用 `requestOpenAgentSession` 打开并看到审批卡；二是切换主标签时「今天」页和事项页是否保持挂载（影响牌堆的键盘认领）。默认：前者按能打开处理，1B-3 实现时在真机上核实，打不开就提示「去对话页查看」；后者按会保持挂载处理，牌堆的 `keyboard` 传「本页可见」。

**Q13 「今天」页不再能取消等回答的派发。（问所有者）**
问的是：助手停下来问问题的那件事，以前在「今天」页可以直接取消，改版后只能回答，要取消得去事项页。默认就这样，因为牌面上只放回答的选项。也可以在牌面上加一个「不做了」选项，但读模型现在没有这个出口。

**Q14 `todayGroups.ts` 整文件删除的时机。**
默认等「助手正在做」定型（阶段 2 设计「助手做了什么」时）再删，1B 只缩减。

**Q15 外壳标记让决策查询常驻。**
默认接受：每 90 秒一次本机请求，窗口获得焦点时再请求一次。不接受的话，外壳标记只显示执行中，不显示「等我」。
