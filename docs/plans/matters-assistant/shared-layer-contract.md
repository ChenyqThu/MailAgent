# 共享层前端契约（步骤流、助手标记、决策牌堆）

- **状态**：冻结 v1。1A-1、1A-2a、1A-2b、1A-3 按本文实现；改动本文要经编排者同意，并同步两个类型文件。
- **代码基线**：`main` 的 `4da7ea0b`。
- **上游**：原型 `frontend/mockups/matters-motion/`（行为和视觉的依据）；`design.md`（设计方案）；`handoff.md`；`decision-read-model-contract.md`（读模型契约）；`chat-motion-audit.md`（聊天侧审计，本文引用处都已对代码核实）。
- **下游**：1A-1（助手标记、步骤图标、步骤流）、1A-2a（牌堆逻辑）、1A-2b（牌堆界面）、1A-3（原型改接共享层）；1B（「今天」页和事项页接入）；以后的聊天侧适配和后端步骤事件。
- **类型文件**：`frontend/src/shared/agent-activity/types.ts`、`frontend/src/shared/decisions/types.ts`。本文和两个文件对不上时以类型文件为准，并当作本文的缺陷修正。
- 行号依据写作 `路径:行号`。没有写目录前缀的：原型文件相对 `frontend/mockups/matters-motion/`，产品文件相对 `frontend/src/shared/`，文档相对 `docs/plans/matters-assistant/`。没有代码依据的判断标「推断」。
- 1A-3b 改接后，原型 `scenes/deck/` 下的 `store.ts`、`DecisionDeck.tsx`、`DecisionCardView.tsx`、`UndoBar.tsx`、`deck.css` 已删除。本文引用这五个文件的地方，指提交 `1f3f5616` 里的版本。

---

## 0. 结论

1. **步骤流的输入是一份快照 `ActivityRun`**，组件只认它。三个生产者（原型模拟器、聊天适配层、以后的事项运行 SSE）各自把数据整理成快照。
2. **更新方式是「事件加纯归并函数」，归并结果就是查询缓存里的快照。** 事件类型 `ActivityEvent` 已冻结；归并函数由 1A-1 实现。聊天适配层不走事件，每次从消息片段派生整份快照。
3. **「写稿中」不再靠文字前缀推断。** 快照带显式字段 `activity`，由生产者填写。
4. **两条全页规则由共享层负责。** 流光由 `useShimmerClaim` 认领，循环标记由 `useMarkLoopClaim` 认领，都是「最晚认领的赢」。（收尾批更正：流光认领加了优先级，优先级高的先赢，同一优先级里才是最晚认领的赢；聊天的回合头像行用高一档的优先级，它在流光时思考块标题和工具组头是静态字。循环标记的认领不变。）
5. **牌堆的视图模型是界面层的超集。** `kind` 用设计方案 6.5 的七种；草稿、改动、过期、产出、推荐理由、规则范围都是可选块。读模型映射在阶段 1 只产出四种、不填可选块。
6. **牌堆状态机保留原型的完整行为。** 原型里「假装后端」的定时器改成调用方实现的可选异步出口；没提供的出口，对应的选项和入口不显示。模拟实现留在原型，不进产品。
7. **`answerable` 不是 `yes` 时，牌面不出现任何作答类选项**（S4）。
8. **「待确认」一拍只给牌面上的对外动作**；聊天侧发送审批卡和 Teams 发送审批卡不叠这一拍（`handoff.md:328`）。
9. **对外动作的撤销窗口由出口返回值决定**，牌堆只显示倒数、不决定何时发出。普通作答的延迟提交时长是创建参数：产品取 `undo` 令牌（5 秒），原型取 0，保持现在的表现。
10. **共享流光沿用 `ShimmerText` 的 transform 写法**，给它加一个可选周期参数，步骤流传 `shimmer` 令牌的周期。
11. **减少动效时的换句，1A 按原型现状实现**（120 ms 淡变），改不改等所有者看过对比（Q8）。
12. **助手标记尺寸保持原型四档。** 28 一档等轨道 C 定了再加。（收尾批更正：几何表补了 28 一档，只给聊天回合头像行叠指示层用的 `MarkIndicator`；`AssistantMark` 本身仍是四档。所有者还没有在「补 28」和「版面改到 32」之间选，这是按改动最少的一边做的。）
13. **非核心动效参数用 `motion-tokens.ts` 的另外导出**，不进 `MOTION_TOKENS`。原型的调参面板经动效环境和组件参数继续对共享组件生效。
14. **1A-2 拆成两步**：1A-2a 只做逻辑，和 1A-1 并行；1A-2b 做界面，等 1A-1 完成。任何两个并行的包不改同一个文件。

---

## 1. 安全线

- **S4**：`answerable='unknown'` 时不得出现批准按钮（`decision-read-model-contract.md:596`）。本契约落实到选项生成（3.3）：`answerable` 不是 `yes` 时，选项里没有 `commit`、`outbound`、`edit-send`、`expand`、`select-items`、`rejudge`。
- **S5**：不可信字段只按纯文本渲染（`decision-read-model-contract.md:598`）。共享组件不解析 Markdown 或 HTML，不使用 `dangerouslySetInnerHTML`，不自动打开文本里的链接。牌面上的来源链接渲染成按钮，不带 `href` 属性，点击交给调用方的 `onOpenLink`；没有这个回调时只显示、不可点。视图模型和通知参数里的所有字符串、步骤流的 `work`、`detail`、`result`、`note`、`summary`、`headline` 都按纯文本处理。
- **对外动作只确认一次**，见 3.7。
- 本契约不改发送令牌、Teams 发送守卫和审批校验。产品的作答出口只调用读模型 `answer_via` 指向的现有接口（`decision-read-model-contract.md:592`）。

---

## 2. 步骤流

### 2.1 运行快照 `ActivityRun`

| 字段 | 说明 | 原型来源 |
|---|---|---|
| `id` | 运行标识 | 无（原型一次只有一个运行） |
| `phase` | 七种：idle、running、needs-me、stalled、stopped、failed、done | `RunPhase`（`scenes/run/sim/engine.ts:29-36`），原型的 `blocked` 改名为 `stopped` |
| `activity` | running 时在做的事属于哪一类：checking、running、drafting | 原型靠 `work.startsWith('正在写')` 推断（`scenes/run/sim/view.ts:100`） |
| `headline` | 运行级的一句当前说明，可不填 | `runLine`（`scenes/run/sim/view.ts:36`） |
| `steps`、`outputs`、`summary` | 步骤、产出、完成后的总结 | `RunState`（`fixtures/run.ts:187-196`） |
| `startedAt`、`endedAt` | 毫秒时间戳 | 原型用模拟时钟（`engine.ts:38-55`） |
| `seq` | 已归并的最后一个事件序号 | 无，新增 |

不进产品类型的原型字段：`variant`、`started`、`paused`、`epoch`（模拟器控制）；`focusId`、`focusIndex`（由组件派生，见 2.4）；`needsMe`、`blocked`（已经落在步骤的 `decisionId`、`note` 上）。原型的「暂停」只是实验台控制，产品没有对应阶段。

### 2.2 步骤 `ActivityStep` 和步骤图标

| 字段 | 说明 |
|---|---|
| `id`、`title` | 步骤标识和标题 |
| `status` | 七种，和 `StepIconState` 一一对应（见下表） |
| `work` | 正在做什么，一句纯文本 |
| `lane` | 并行关系：`lane` 相同的步骤同时执行；不填表示串行（原型 `RunStepDef.lane`，`fixtures/types.ts:153-161`） |
| `calls` | 工具调用 |
| `outputIds` | 本步产出的 id，指向 `ActivityRun.outputs`。原型把产出对象挂在步骤上（`fixtures/run.ts:172-185`），产品改成引用 |
| `note` | stalled、stopped、failed 时的说明 |
| `decisionId` | needs-me 时等待的决策卡 id |
| `lastActivityAt` | 最近一次有动静的时刻，用来挑焦点步骤 |

| `ActivityStepStatus` | `StepIconState` | 原型的对应（`scenes/run/StepList.tsx:39-54`） |
|---|---|---|
| pending | todo | pending → todo |
| running | running | running → running |
| needs-me | waiting | needs-me → waiting |
| stalled | stuck | stalled → stuck |
| stopped | stopped | blocked 且不是失败 → stopped |
| failed | failed | blocked 且 `failure:'error'` → failed |
| done | done | done → done |

原型把受阻和失败合并成 `blocked`（`fixtures/run.ts:161`），再按变体区分；产品拆成两个状态，映射变成恒等。

工具调用 `ActivityToolCall`：`id`；`name`（机器名）；`label`（显示名，由生产者按界面语言给出，原型中英文混写的 `ToolName` 不进产品，`fixtures/types.ts:36-43`）；`detail`（原型的 `action`）；`status`（running、done、failed，原型没有失败状态，靠 `failedCallId` 推出，`StepList.tsx:89`）；`startedAt`、`durationMs`（都可选：聊天侧网关不提供耗时）；`result`；`live`（`browser` 或 `computer`，有值时运行中提供「实时观看」入口，原型按工具名判断，`StepList.tsx:56`）。

### 2.3 更新方式

**结论：用事件加纯归并函数，归并结果写进查询缓存。整份快照只在首次加载和序号断档时整体替换。**

理由：设计方案 7.9 要求步骤流的 SSE 直接写查询缓存（`design.md:554-560`），这需要一个「旧快照加事件得到新快照」的纯函数；原型已经是这个模式（`reduceRun`，`fixtures/run.ts:219-276`）；只用整份快照替换，每一步都要推整份状态，也没法表达「这次调用结束了」这样的瞬时事件。

| `type` | 作用 | 原型的对应（`fixtures/types.ts:170-181`） |
|---|---|---|
| `plan` | 给出步骤列表 | plan |
| `step-add` | 追加一个 `pending` 步骤；同 id 的步骤已存在时只推进序号。给一次一步、事先没有计划的运行用（阶段 1B 契约 Q1） | 无 |
| `step-start`、`step-work` | 步骤开始、更新工作说明，可带 `activity` | step-start、step-work |
| `tool-start`、`tool-end` | 工具调用起止；`tool-end` 带 `ok` | tool-start、tool-end |
| `output` | 新产出 | output |
| `step-done` | 步骤完成 | step-done |
| `step-needs-me`、`step-resume` | 停在决策卡上；作答后继续 | step-needs-me；原型的继续由 `answerRun` 完成 |
| `step-stalled`、`step-stopped`、`step-failed` | 卡住、受阻、失败 | step-stalled、step-blocked |
| `run-done` | 运行完成 | run-done |

共有字段是 `runId`、`seq`、`at`。序号规则：只接受 `event.seq === run.seq + 1` 的事件并推进 `run.seq`；`event.seq <= run.seq` 的丢弃；断档时不归并，失效这条查询，重新取整份快照。设计方案 7.2 的 `matter_step` 表已有 `seq` 列（`design.md:470`），7.5 和 7.8 有 SSE `matter.run.step`（`design.md:510`、`:548`）；事件按运行严格递增、断档重取这两条是推断。

工具行最短显示和焦点停留是**显示层**规则，不进归并函数。两个值的缺省和调参见 4.1。

### 2.4 焦点、流光和循环标记

- **焦点步骤**由组件派生：在 running 的步骤里取 `lastActivityAt` 最大的一个；切换前至少停留 `run.focusDwell`。原型做法在 `engine.ts:106-113`、`:385-402`。 外面已经算好焦点时（同一页别处还要显示「第 n 步」，或像原型那样由模拟器按虚拟时钟算），经 `ActivityStepListProps.focusStepId` 传进来，传了就以它为准。
- **流光**：全页最多一处（`README.md:303`）。只有焦点步骤的流光行认领，key 是 `${claimKey}:${stepId}`。原型实现是模块级注册表，最晚认领的赢（`scenes/run/sim/shimmer.ts:48-73`），1A-1 把它搬进 `agent-activity/`。
- **循环中的助手标记**：全页最多一个（`README.md:303`）。原型让调用方逐处传 `still`（如 `scenes/run/TaskRow.tsx:80`），产品改为标记自己认领：内部调用 `useMarkLoopClaim(key, wanted)`，没认领到就按静帧渲染。只有 checking、running、drafting 三个活动状态参与认领（`wanted` 是「没传 `still`、没有减少动效、画出来的状态是这三个之一」）：其余五个状态本身没有循环动画，如果也参与认领，后挂载的休息中标记会把循环从执行中的标记手里拿走。其余状态没有循环动画；状态切换的过渡不受认领影响。调用方仍可传 `still` 强制静帧，原型现有的 `still` 传法不用改。
- **认领可以关掉，只给原型和演示页用**：动效环境的可选项 `markLoop`，缺省 `claim`（上面的规则）；`manual` 时标记不认领，没传 `still`、没有减少动效、状态是那三个之一的都循环，由调用方自己用 `still` 管。原型的桥接组件传 `manual`：原型的演示页本来就有同一处多个标记一起循环的画面（状态矩阵的一行五个尺寸、运行面板和下面的任务行），各场景已经用 `still` 管好了「同一时刻只有一处在动」。产品不提供环境时走缺省，仍是全页最多一个。
- **头像表情默认不动**：标记里的头像（`BotAvatar`）只有传了 `alive` 才动（休息时偶尔眨眼），和原型一致（原型注释：默认静态，避免抢戏）。`alive` 的标记在查看中、执行中、写稿中还要正在循环才动；其余状态只要没有 `still`、没有减少动效就动。一页里只给代表助手本人的那一个标记，新增位点要过性能评估（`BotAvatar` 的 `animated` 本来就有这条要求）。 产品缺省下，没在循环、也没传 `alive` 的标记是不眨眼的静帧；`manual` 下头像只在 `still` 或减少动效时冻住，所以演示页里没传 `alive` 的标记仍像原型那样偶尔眨眼。
- 两个注册表同一窗口内全局生效。托盘和迷你窗是不同渲染进程，各算各的（推断）。
- 减少动效时不认领流光和循环（原型 `AssistantMark.tsx:463`）。

### 2.5 三方映射

| 共享层 | 原型模拟器 | 聊天侧（适配层，不在 1A 做） | 以后的后端步骤事件（推断） |
|---|---|---|---|
| `id` | 固定值 | 回合的消息 id | 运行 id |
| `phase` | `derivePhase`（`engine.ts:96-103`） | awaiting-approval 对应 needs-me，stalled 对应 stalled，error 对应 failed，其余对应 running；回合结束对应 done | 运行状态 |
| `activity` | 原型适配层保留按「正在写」前缀判断的做法（只在原型里） | thinking、connecting 对应 checking；calling-tool 对应 running；writing 对应 drafting | 步骤事件的 `activity` |
| `steps` | `RunState.steps` | 有 `plan_update` 计划时取计划的步骤（`assistant/plan.ts:3-18`）；没有计划时每次工具调用自成一步 | `matter_step` 行 |
| 步骤状态 | 见 2.2 | 计划步骤 pending、in_progress、done、blocked、unavailable 依次对应 pending、running、done、stopped、stopped | 步骤状态 |
| 工具调用状态 | `RunToolCall.status` 加 `failedCallId` | `ToolPhase`（`assistant/runtime/toolPhase.ts:29`）：streaming-args、executing、awaiting 对应 running；done 对应 done；error 对应 failed | 工具调用起止事件 |
| `decisionId` | 决策卡 id | 不填，审批卡本身就是状态 | 决策读模型的卡片 id |
| 计时 | 模拟时钟 | **不填**。回合级的实时秒表只有 `TurnPresence` 一处（`handoff.md:136`） | 运行起止时刻 |
| 更新方式 | 模拟器按时间发 `ActivityEvent` | 每次从消息片段派生整份快照 | SSE 事件经归并写进查询缓存 |

聊天侧特有、留在适配层的东西：`TurnStagePart`（`assistant/runtime/useTurnStage.ts:34-46`）、停滞两档（`:172-173`）、`data-turn-status` 提示（`:103-118`）、工具片段的审批、拒绝、取消判断（`toolPhase.ts:70-76` 及其后）、富卡片工具名单和折叠规则（`assistant/tools/generic/turnProcessSegments.ts`）。

### 2.6 `TurnStage` 对八种状态的核对

`TurnStage` 在 `assistant/runtime/useTurnStage.ts:21-29`，设计方案的表在 `design.md:583-592`。

| `TurnStage` | 设计方案 8.2 | 本契约 | `BotAvatar` 表情（`bot-avatar/states.ts:252-261`） |
|---|---|---|---|
| idle | 休息 | resting | idle |
| connecting、thinking | 查看中 | checking | waking、thinking |
| calling-tool | 执行中 | running | searching |
| writing | 写稿中 | drafting | writing |
| awaiting-approval | 等我 | waiting | notifying |
| stalled | 卡住 | stuck | drowsy |
| error | 出错 | error | sad |
| （无） | 完成 | done | 由 `TurnPresence` 的庆祝表现 |

结论：和设计方案 8.2 一致。聊天侧没有 done 阶段，完成由 `TurnPresence` 在真正完成时庆祝（`assistant/components/TurnPresence.tsx:251-266`），适配层只在同样条件下给出 done。`turnStageToBotState` 定义在 `bot-avatar/states.ts:264`，`types.ts` 只是转出口。

共享层从快照派生助手状态的缺省规则（纯函数，1A-1 实现）：idle 对应 resting；running 取 `activity`；needs-me 对应 waiting，`count` 为 needs-me 步骤数；stalled 对应 stuck；stopped 对应 stuck；failed 对应 error；done 对应 done，停留后回到 resting。

**原型不用这个缺省规则。** 原型运行场景受阻时标记是 error（`scenes/run/sim/view.ts:87-89`），暂停时是 resting（`:94-96`）。`useRunView` 留在原型，由原型适配层直接给标记状态；1A-3 改接后这两处必须保持现状。产品里受阻对应哪个状态见 Q7。

### 2.7 组件接口

见 `agent-activity/types.ts` 的 `AssistantMarkProps`、`StepIconProps`、`ActivityStepListProps`。和原型相比的取舍：

- `AssistantMarkProps.label` 沿用原型语义：传了才显示状态文字（`AssistantMark.tsx:686-687`），不传就沉默。聊天侧 awaiting-approval 要沉默（`TurnPresence.tsx:17-18`），以后接入时不传 `label` 即可。
- `AssistantMarkProps.alive` 沿用原型语义，缺省不动，见 2.4。聊天侧回合头像本来就是动的，以后接入时传 `alive`。
- `ActivityStepListProps` 不带 `chrome` 和实验台参数；原型 `RunPanel` 的外框属于场景。
- `renderStepExtra` 用来在步骤下插入原型的回答预览（`scenes/run/AnswerPeek.tsx`）。产品里「去回答」跳到牌堆。
- 产出卡片和总结行按 `deal` 错开出场（`scenes/run/OutputCard.tsx:1-2`），第一张产出卡等 `run.outputLead`。

---

## 3. 决策牌堆

### 3.1 视图模型：界面层的超集

视图模型 `DecisionCardModel` 覆盖原型 `DecisionCard` 和 `DeckCard` 的全部字段（`fixtures/types.ts:85-117`、`scenes/deck/model.ts:29-38`），另加读模型需要的 `bucket`、`urgency`、`answerable`、`answerableReason`、`dto`。原型卡片由 1A-3 的适配函数转换：`bucket='waiting'`、`urgency='info'`、`answerable='yes'`、`answerableReason=null`、`dto` 不填。

`kind` 用设计方案 6.5 的七种。读模型映射只产出 review、reminder、answer、approve。

可选块和它们在原型里的使用者（R1 要求每个扩展点都有使用者）：

| 可选块 | 原型使用者 |
|---|---|
| `drafts` | 牌堆场景的邮件回复卡 `dc-reply-lin`、Teams 卡 `dc-teams-su`、批量卡 `dc-batch-pilot`（`fixtures/decisions.ts:53`、`:145`、`:183`）；环境场景的卡（`scenes/ambient/data.ts`） |
| `changes` | 牌堆场景的审阅卡（`fixtures/decisions.ts:289`） |
| `stale` | 牌堆场景的过期卡（`fixtures/decisions.ts:235`、`scenes/deck/data.ts:48`）；牌堆场景让前牌过期（`scenes/deck/index.tsx:256`） |
| `outputs` | 「今天」场景的确认关闭卡（`scenes/today/store.ts:294`、`scenes/today/data.ts:47`） |
| `why` | 牌堆、「今天」、环境三个场景（`scenes/deck/data.ts:105`、`scenes/today/data.ts:69`、`scenes/ambient/data.ts:38`） |
| `ruleScope` | 牌堆场景的批准卡（`fixtures/decisions.ts:268`） |

原型的拼句函数（`describeDrafts`、`recipientLine`、`confirmLabel`，`scenes/deck/model.ts`）写死了中文，产品改由界面按 `t()` 组织，`zh-CN` 文字逐字沿用原型（4.2）。草稿的 `channel` 从原型的「邮件」「Teams」改为 `email`、`teams`。

### 3.2 选项作用

| `DecisionOptionRole` | 含义 | 原型的对应（`scenes/deck/model.ts:61-88`） | 原型使用者 |
|---|---|---|---|
| `commit` | 作答 | answer | 所有场景 |
| `outbound` | 对外动作，先「待确认」 | outbound（`send`、`send-all`） | 牌堆、「今天」、减少动效、环境 |
| `edit-send` | 改草稿再发 | edit-send | `dc-reply-lin` 等 |
| `expand` | 批量卡逐封查看 | expand（`one-by-one`） | `dc-batch-pilot`（`fixtures/decisions.ts:179`） |
| `select-items` | 审阅卡逐项选择 | pick | 审阅卡（`fixtures/decisions.ts:285`） |
| `rejudge` | 过期卡让助手重新判断 | rejudge | 过期卡 |
| `later` | 放一边 | later | 所有场景 |
| `open` | 去来源处理 | 无 | 只用于读模型映射（3.3） |
| `retry` | 重新请求读模型 | 无 | 只用于读模型映射，`answerable='unknown'` 时（S4） |

原型按选项 id 推断作用（`optionRole`）；产品把作用写进选项本身，由适配函数或读模型映射给出。三个通用出口「先问个问题」「改一下」「放一边」（`fixtures/decisions.ts:19-23`）不放进 `options`，由牌面按能力显示：「先问个问题」要有 `ask` 出口；「改一下」要卡上有草稿且有 `confirmOutbound` 出口，或者 `freeText` 为真；「放一边」总是显示。

### 3.3 读模型到视图模型

DTO 字段见 `types/openapi.gen.ts:3500-3620`。转换函数 `toDecisionCard(dto, t)` 是纯函数，由 1A-2a 实现：

| `kind` | `title` | `context` | 选项（按显示顺序） | 推荐 |
|---|---|---|---|---|
| review | `review.summary`；为空用通用文案（R-28） | 事项标题；按 `change_count`、`confidence` 组一句 | 接受（commit，accept）；不采纳（commit，reject，quiet）；去事项页逐项看（open） | 接受（`design.md:403-406` 的「全部接受」） |
| reminder | 事项标题（R-30） | 按 `reminder.reason` 组句；没有原因码时用类型文案 | 处理完了（commit，resolve）；改期（later，snooze）；忽略（commit，dismiss，quiet）；去事项页（open） | 无（读模型契约第 14 节） |
| answer | `answer.item_title`，回落事项标题（R-31） | `answer.question`，缺失用兜底文案 | `answer.options[]` 每项一个（commit，reply，带 `pickIndex`）；`freeText` 为真 | 无（读模型契约第 14 节） |
| approve | `agent_title` 或 `session_title`（R-32） | 工具显示名；破坏性提示；触发方式和时刻 | 见下 | 可作答时是 open（Enter 打开现有审批卡，不批准） |

- `bucket='expired'` 的卡不进牌堆，由 1B 放在「已失效」分组（R-34）。
- `answerable='no'`：只有 open，按原因码显示「已过期」或「已在别处处理」。
- `answerable='unknown'`：只有 retry 和 open，**不出批准按钮**，显示「无法确认还能不能批准」。
- `approve` 且 `answerable='yes'`：读模型的 S3 规定参数和批准都要由审批卡现场向 Gateway 取（`decision-read-model-contract.md:594`），牌面上没有参数。1B 首版的主选项是 open（打开现有审批卡）；是否在牌面上直接批准见 Q3。
- 原因码文案键：`decisions.reason.<answerable_reason>`。
- `answerable` 不是 `yes` 时：`freeText` 一律为假，「改一下」「先问个问题」不显示；「放一边」只在本地移走，不调用 `setAside` 出口。
- 阶段 1 的映射不产出 `links`（空数组），来源入口只有 open 选项。

不可信字段（S5）：`matter.title`、`review.summary`、`answer.item_title`、`answer.question`、`answer.options[]`、`reminder.reason.params.title`、`approve.session_title`、`approve.agent_title`、`approve.tool_name`（`decision-read-model-contract.md:598`）。`tool_name` 先查显示名，查不到原样按纯文本显示。

读模型没有的东西：推荐理由、草稿正文、产出、规则范围、过期信息，阶段 1 一律不填，对应的块不显示。

### 3.4 作答出口

接口见 `DecisionActions`。只有 `answer` 必须提供，其余都是可选能力：

| 出口 | 没提供时 | 原型的模拟实现（用实验台时钟） | 产品 1B |
|---|---|---|---|
| `answer` | — | 立即返回 ok | 调用 `answer_via` 指向的接口 |
| `setAside` | 只在本地移走，牌堆生命周期内不再出现 | 立即返回 ok | reminder 调改期接口；其余不提供（Q6） |
| `undo` | 交给出口之后就不能撤销 | 取消模拟定时器，返回 ok | 不提供 |
| `confirmOutbound` | 不显示 outbound、edit-send、expand | 原型 `confirm` 加 `sendNext` 的计时（`scenes/deck/store.ts` 的 `tick`、`sendNext`）：返回 ok 和 `undoMs`，窗口结束后按 `batchGap` 逐封回报进度 | 只有 Q3 选 B 时才提供 |
| `stopRest` | 不显示「停止其余」 | 原型的 `stopRest` | 不提供 |
| `rejudge` | 不显示 rejudge 选项，过期卡的主按钮回到推荐项 | 等 `rejudgeMs` 后返回卡上的 `rejudge` 结果（`scenes/deck/data.ts:41-91`） | 不提供 |
| `ask` | 不显示「先问个问题」 | 等一会儿返回卡上的 `reply`（`scenes/deck/store.ts` 的 `submitNote`） | 不提供 |

原型的模拟数据 `rejudge`、`reply` 不进视图模型：原型适配层把它们留在原型自己的卡片对象里，模拟出口按卡片 id 查。

`DecisionResult` 有三种：`ok`（可带 `undoMs` 和 `receipt`）、`conflict`（来源已变，牌堆撤下这张卡并提示）、`failed`（卡片回到牌堆并提示）。

调用方接牌堆界面时要满足三件事：

- 提供 `confirmOutbound` 就要同时提供 `undo`。撤销条在排队窗口里总是显示「撤销」，没有 `undo` 出口时点了只能提示不能撤销。
- `onOpen`、`onRetry` 要传。打开类、重试类选项按下后牌堆只把这件事交给调用方，自己不调用任何出口；不传就是点了没反应。
- 作答后的通知写着「Z 撤销」。这句话只在「`answerDelayMs` 为 0 且没有 `undo` 出口」时不成立，产品缺省有撤销窗口，不要把两者同时关掉。

### 3.5 牌堆状态机

公开接口见 `DecisionDeckStore`，以原型 `DeckStore` 的方法表为起点（`scenes/deck/store.ts:191-243`）：

- **外部驱动**：`reset`、`append`、`promote`、`replaceCard`、`setTiming` 全部保留，另加 `sync(cards)`，规则见本节末尾。
- **真人操作入口**全部保留：`next`、`prev`、`choose`、`primary`、`pickIndex`、`setAside`、`edit`、`ask`、`setEditing`、`escape`、`confirm`、`undo`、`undoPending`、`stopRest`、`submitNote`、`setDraftBody`、`togglePick`、`dispose`。脚本演示和真人走同一批方法，用 `via` 区分。
- **状态**保留原型全部字段：前牌和队列、已处理数、待确认、编辑（草稿、自由输入、提问）、重新判断中、提问和回复、逐项选择、逐封查看、改过的草稿、撤销窗口和发送进度、撤销栈、通知。
- **事件**保留原型全部类型，另加 `commit`、`settled`（交给出口和出口返回）、`leave`（`sync` 撤下）。
- **通知**改为 `code` 加 `params`，文字由界面按 `t()` 组织。原型的通知文字写在 store 里（如 `store.ts:423` 的「待确认：……还没有发出」），1A-2b 把它们逐字搬进 `decisions.json`。
- 每个牌堆实例一份状态；时钟可注入。
- 状态机把创建时传入的出口原样挂在只读属性 `actions` 上。它只给界面的选择器判断显示哪些按钮用，界面不得直接调用其中的出口。

`sync(cards)` 的规则（查询每 90 秒和窗口获得焦点时都会重新请求，所以它会在撤销窗口里被调用）：

- 新卡加到底部，前牌不跳。
- 已经抛出的卡不加回：还在撤销窗口里的、正在提交的、本牌堆生命周期内已经提交成功的、本地放一边的。用户撤销，或出口返回 `failed`，卡才回到牌堆。
- 已经抛出、作答都已结束的卡（出口接下、`conflict` 撤下、放一边），某次 `sync` 里来源不再列出它，之后同一个 id 又出现，就是一张新卡：解除「已抛出」，从底部到达。产品里同一个 id 会再出现：派发回答后开新一轮再问，提醒改期后回来。来源一直列着它时仍不加回。还有作答没结束（撤销窗口里、提交中、逐封发送中）的卡不算消失过，免得来源抖动出两张。
- 上一次作答留下的已结束记录（`done`、`sent`、`stopped`、`undone`，以及发出过几封后的 `failed`）和撤销栈里这张卡的条目，在同 id 再次出现的那一刻去掉，已处理数不动；卡消失时不清，消失后上一次作答仍可撤销。
- 牌堆里的卡从查询结果里消失：撤下，发出 `leave`。
- 撤销窗口里的卡从查询结果里消失：取消这次作答，**不调用出口**，按 `conflict` 提示。
- 内容变了的卡原地替换（比较牌面可见字段和选项）。这张卡正处于「待确认」时退回待确认，不能把确认落在变了的内容上；正在写的自由输入保留。

`promote(cardId, fallback)` 点名把一张卡调到最前（事项页行动项行上的「回答」、步骤流里的「去回答」都走它）：

| 这张卡的状态 | `promote(cardId, fallback)` |
|---|---|
| 在牌堆里 | 提到最前，用牌堆里那张 |
| 不在牌堆里，没给 `fallback` | 不动 |
| 不在牌堆里，从没被抛出过 | 把 `fallback` 加到最前 |
| 被放一边：本地放一边，或经 `setAside` 出口放一边且出口已返回 ok | 解除放一边，把 `fallback` 作为新卡加到最前；已处理数减一，不低于 0；撤销栈里那次放一边去掉，Z 不再撤到它 |
| 有没结束的作答（撤销窗口里、提交中、逐封发送中） | 不动，不出第二张 |
| 已经作答并提交，或按冲突撤下（不是放一边） | 不动 |

读模型刷新前，行上的「回答」「审阅」还显示着，再点一次也不会出第二张卡。

时长 `DeckTiming`：

| 名称 | 产品缺省 | 原型 | 说明 |
|---|---|---|---|
| `answerDelayMs` | `MOTION_TOKENS.undo.duration`（5000，`lib/motion-tokens.ts:106`） | 0 | 普通作答交给出口前的撤销窗口 |
| `armMs` | 4000 | 旋钮 `armTimeout` | 「待确认」超时 |
| `armSettleMs` | 400 | 原型没有这一项，改接时传 0 或用产品缺省，见 3.7 | 进入「待确认」后多久才接受确认 |
| `lingerMs` | 2200 | 旋钮 `settledLinger` | 发完后撤销条停留 |

`armMs`、`armSettleMs`、`lingerMs` 的缺省值放在 `motion-tokens.ts` 的另外导出（4.1）。原型的 `rejudgeMs`、`batchGapMs`（`store.ts:48-54`）属于模拟出口，留在原型的模拟实现里。

### 3.6 普通作答的提交

产品（`answerDelayMs` 大于 0）：

1. 卡片立即抛出，记一条 `DeckPending`，阶段 `window`。
2. 窗口内按 Z：卡片回到前牌，**不调用出口**。
3. 窗口结束：阶段 `committing`，调用 `answer` 或 `setAside`。
4. 返回 ok：`done`。之后按 Z：有 `undo` 出口就调用，没有就提示「已经提交，不能撤销」。

原型（`answerDelayMs=0`）：作答立即交给模拟出口，模拟出口立即返回 ok；按 Z 调用模拟 `undo`，也立即返回 ok。表现和现在的「本地作答加撤销栈」相同：任何时候都能撤销最近一次（撤销栈保留最近 30 条，`store.ts` 的 `pushHistory`）。

普通作答的撤销窗口不进撤销条，撤销条只显示对外动作，和原型一致。紧凑密度例外（收尾批更正）：紧凑牌堆不显示顶部通知和按键提示，普通作答或放一边之后在牌堆下方另出一行「已放一边」或「已选……」加「撤销」按钮，和按 Z 是同一个动作，撤不回来时消失；完整密度不变。另加一条补位保护：一张牌换到前牌后的 `armSettleMs` 内，鼠标点它的作答按钮不算，键盘作答不受影响，第一次发牌的前牌不在此列。

牌堆卸载（`dispose`）时，窗口里还没交出的普通作答立即交给出口，不丢弃。应用直接退出、来不及交出的，读模型没有变化，下次打开卡片仍在牌堆里。`reset` 是换一副牌，会丢掉窗口里的作答，只给原型和测试用；产品只用 `sync`。

### 3.7 对外动作

1. 第一次按下进入「待确认」：按钮变成确认文案，`armMs` 内不确认就退回。这是牌面上**唯一**的一次确认。
   进入「待确认」后的 `armSettleMs` 内，确认一律不接受，牌堆保持待确认：按住 Enter 的按键重复、鼠标双击的第二下都不会把「待确认」和「确认」连成一次。点击、键盘、拖动、脚本走同一条规则。数值和聊天侧审批卡的防误触时长一致（`assistant/tools/approvalKeyboard.ts` 的 `APPROVE_ARM_MS`）。界面另外忽略按键重复（3.9）。
   只有再次选中**正在待确认的那一个选项**才算确认。同一张卡上选了另一个对外选项：先退出原来的待确认，再让新选的进入待确认并重新计时，任何出口都不调用。Enter 确认的始终是正在待确认的那一个。
2. 确认后立即调用 `confirmOutbound`，带上改过的草稿正文。
3. 返回 ok 且带 `undoMs`：阶段 `window`，撤销条从 `undoMs` 开始倒数。倒数只用于显示，**牌堆不决定何时发出**。
4. 出口经 `report` 回报 `sending`、`sent`、`stopped`、`failed`，牌堆据此更新阶段和通知。
   逐封发送中途回报 `failed`：一封都没发出时卡片回到牌堆；已经发出过的收不回，卡片不回牌堆，通知的 `params` 带 `sentCount`、`unsentCount`，整句写清发了几封、几封没有发出。
5. 撤销：阶段为 `window` 时调用 `undo`；已发出时拒绝，提示「已经发出」。停止其余：阶段为 `sending` 时调用 `stopRest`。
6. `confirmOutbound` 还没返回时按了撤销：记下这次请求。出口返回 ok 且有撤销窗口时接着调用 `undo`；如果出口先回报了 `sending`，立即按「停止其余」处理（有 `stopRest` 出口就调用，没有就提示不能撤销），不等出口返回。这时 `stopRest` 收到的凭据是空的（出口还没返回凭据），出口实现要能按卡片找到正在发的那一批。

产品里窗口长度来自发送侧撤销队列，目前是 `SEND_UNDO_SECONDS = 10`（`lib/outbound.ts:4`），撰写窗口发信、AI 代发和后台排队共用这个数（`lib/outbound.ts:3`）。原型的模拟出口返回 `undoMs` 取 `undo` 令牌（5000），保持原型现在的 5 秒。

和设计方案 3.3 的四拍（`design.md:158-165`）相比，产品里少了牌堆自己的本地窗口，因为发送侧已有撤销队列。聊天侧发送审批卡展示了完整内容，又有 10 秒撤销队列（`handoff.md:134`），不加「待确认」；牌堆的「待确认」只在牌面上一键对外时出现（`handoff.md:328`）。

### 3.8 `useDecisionQueue`

由 1A-2a 实现，1B 首次接入接口。

- **入参**：`DecisionQueryParams`（同读模型契约 8.1，`decision-read-model-contract.md:465-472`）。
- **返回**：`DecisionQueueResult`。`cards` 已经过 `toDecisionCard` 转换，只含 `bucket='waiting'`。任一来源 `status` 为 `failed` 或 `truncated=true` 时 `partial` 为真；功能开关关闭（`disabled`）不算不全。
- **查询键**：1A 先在 `decisions/` 内部定义 `['decisions', 'list', params]`，1B 迁入 `lib/queryKeys.ts` 的 `qk.decisions.list(params)`（`decision-read-model-contract.md:493`）。
- **重新请求**：`refetchInterval: 90_000`，`refetchOnWindowFocus: 'always'`，`staleTime: 4_000`（`decision-read-model-contract.md:502`）。SSE 和 IPC 的失效接线放在 1B。
- 1A-2a 要准备 DTO 形状的固定数据，覆盖四种类型、两种来源、`answerable` 三种取值，用于测试。

### 3.9 键盘

| 键 | 语义 |
|---|---|
| J、K | 下一张、上一张（只换前牌） |
| 1 到 9 | 选第 n 个选项 |
| Enter | 待确认时确认；过期卡重新判断；否则选推荐项；没有推荐项时不动 |
| E | 有草稿的卡改草稿，其余卡写自由输入；都不允许时不动 |
| S | 放一边 |
| Z | 撤销最近一次作答 |
| Esc | 退出待确认或编辑 |

语义和原型 `handleDeckKey` 一致（`scenes/deck/DecisionDeck.tsx:45-78`）；按住产生的重复按键忽略。牌堆处理了的按键同时拦下浏览器的默认动作（`preventDefault`）：E 和数字键会让输入框拿到焦点，不拦的话这个字符会跟着进输入框，在草稿卡上就是进了要发出的正文。Enter 落在按钮或链接上时牌堆不处理，也不拦。牌堆根节点另外拦掉按住 Enter 的重复：焦点停在按钮上时浏览器会把它当成反复点击，这副牌没拿到键盘时也要拦。其余按键（方向键、Tab、空格）的重复照常。

牌堆里没有卡时，J、K、数字、Enter、E、S 不处理、不拦默认动作，让给同一个键上先注册的处理函数（例如「今天」页的列表键）；Z 和 Esc 照常归牌堆，空牌堆上仍能撤回刚才的放一边或作答。有卡时不变，超出选项个数的数字键仍由牌堆拦下。

- **同屏只有一副牌接收键盘**：`keyboard` 为真的牌堆认领键盘，最晚认领的赢。
- 产品代码不能直接比较按键（lint 规则 `no-raw-shortcut-key`）。1A-2b 在 `keymap.ts` 加作用域 `decisions`，用 `useKeymapShortcut`（`hooks/useKeymapShortcut.ts:54`）注册，补齐两种语言的标签，通过 `keymap.test.ts`。
- `useKeymapShortcut` 不需要提供者：底层 `useShortcut` 在 `document` 上挂一个监听（`hooks/useShortcut.ts:322` 起），带 `root` 时只在焦点位于 `root` 内才触发（`rootOwnsTarget`，`:210-218`），输入框里的无修饰键自动让路（`:259-260`）。
- **原型的「舞台获得焦点才接键盘」这样保持**：牌堆的 `keyboardRoot` 参数缺省是牌堆自己的根节点；原型传舞台元素（实验台 `StageElementContext`，`lab/runtime.tsx:393-408` 的 `useStageKeydown` 用的同一个元素）。1A-3 在原型里提供一个取舞台元素 ref 的小 hook，传给 `keyboardRoot`。原型的 iframe 自带 `document`，`useShortcut` 的监听挂在 iframe 里，不受外壳影响。
- 和「今天」作用域冲突：「今天」已经占用 1 到 5、J、K、Enter、E、Z（`keymap.ts:1274-1320`）。1A 只在原型里挂牌堆，不冲突；1B 见 Q5。

---

## 4. 共用约定

### 4.1 动效参数和调参实验台

**核心令牌**：只有 `MOTION_TOKENS` 的 12 个（`lib/motion-tokens.ts:77-108`），不加新键。`tests/shared/lib/motionTokens.test.ts:39` 断言键集合固定；原型 `lab/tokens.ts:6-9` 按它生成调参面板。

**非核心参数**：1A-1 在 `motion-tokens.ts` 里加另外的导出，值等于原型当前缺省值：

| 导出 | 字段 | 原型来源 |
|---|---|---|
| `ASSISTANT_MARK_MOTION` | `spinPeriod` 1200、`breathePeriod` 3600、`writePeriod` 1700、`writeAmp` 3.5、`popScale` 1.28、`handoff` 90、`doneHold` 1800 | `parts/AssistantMark/knobs.ts:10-64` |
| `STEP_ICON_MOTION` | `spinPeriod` 1100 | `parts/StepIcon/step-icon.css` 的 `si-spin` |
| `ACTIVITY_RUN_MOTION` | `focusDwell` 900、`toolMin` 400、`doneHold` 2400、`outputLead` 80 | `scenes/run/tokens.ts:6-33` |
| `DECK_TIMING_DEFAULTS` | `armMs` 4000、`armSettleMs` 400、`lingerMs` 2200 | `scenes/deck/tokens.ts:79`、`:106`；`armSettleMs` 是产品新增 |

牌堆的版面参数（牌宽 600、牌高 392、紧凑牌高 216、错位 10 和 0.04、拖动阈值 120、倾角 4、抛出距离 1.05，`scenes/deck/tokens.ts:7-70`）不是动效参数，缺省值放在 `decisions/` 里，由 1A-2b 定义。

**动效环境 `SharedMotionEnv`**（`agent-activity/types.ts`）：`reduced`、`speed`、`tokens`（12 个核心令牌的当前值）、`mark`、`stepIcon`、`run`。1A-1 提供上下文和缺省值：没有提供者时 `reduced` 取 `@shared/hooks/useReducedMotion`，`speed` 为 1，其余取上面的导出。1A-1 再提供一个纯函数，把环境换算成弹簧、补间、错开、淡入、瞬间切换，算法照搬原型 `createLabMotion`（`lab/runtime.tsx:128-186`：刚度乘速度的平方、阻尼乘速度、时长除以速度）。共享组件只从这个函数取动效，不直接读令牌常量。CSS 循环（转圈、呼吸）的周期由组件按环境算好，写成内联的 CSS 变量，CSS 文件里不出现 `--lab-speed`。

**原型怎样继续调参**：

| 实验台的东西 | 怎样进共享组件 | 1A-3 怎么接 |
|---|---|---|
| 外壳的减少动效三档开关 | 环境的 `reduced` | 取 `useLabMotion().reduced`（它已经按外壳开关算好，`lab/runtime.tsx:452-457`），不是系统设置 |
| 慢放 | 环境的 `speed` | 取 `useLabMotion()` 的速度 |
| 12 个令牌的滑杆 | 环境的 `tokens` | 取 `useLabMotion().tokens` |
| 标记旋钮 | 环境的 `mark` | `useKnobs(markKnobs)` |
| 步骤流旋钮 | 环境的 `run`，加 `stepIcon` | `useKnobs(runKnobs)` |
| 牌堆的版面旋钮 | 牌堆组件参数 `tuning` | 场景里 `useKnobs(knobs)` 后传进去 |
| 牌堆的时长旋钮 | `store.setTiming` | 原型 `useDeck` 现有做法不变（`scenes/deck/useDeck.ts`） |

1A-3 写一个原型侧的桥接组件，读上面几项、提供 `SharedMotionEnv`，挂在实验台外壳包住场景的那一层（`lab/Shell.tsx`），另外在每个强制指定减少动效的子树（`LabMotionScope`）里再套一层；桥接组件同时传 `markLoop: 'manual'`（2.4）。调参面板的分组是静态的，由 `lab/knobRegistry.ts` 从各场景的 `tokens.ts` 收集，和桥接组件挂在哪里无关。验收时逐个场景对比改接前后调参面板的分组，必须一致；拖标记、运行、牌堆三组旋钮，共享组件要跟着变；慢放和外壳三档开关也要对共享组件生效。

### 4.2 文案

- 共享组件自己用 `t()` 取文案，不从参数收文案。例外是数据字段（步骤标题、工作说明、工具显示名、卡片标题和选项文字）。
- **`zh-CN` 文案逐字沿用原型现有的界面文字，不改措辞。** `en-US` 由实现包翻译。
- 1A-1 改 `core.json`，加顶层键 `agentActivity`。1A-2a 新建 `decisions.json`（顶层键 `decisions`）、改两个 locale 的 `index.ts`，只放读模型映射用到的文案，这样映射用的键有测试保证存在；1A-2b 往 `decisions.json` 里加界面文案，并在 `core.json` 的 `shortcutHelp` 下加牌堆键位标签。1A-1 和 1A-2b 按顺序做，不并行改 `core.json`。
- 现在没有顶层键叫 `agentActivity` 或 `decisions`。
- 原型要在入口初始化 `@shared/i18n`，由 1A-3 做。
- TSX 里不能写中文字面量（lint 规则 `no-cjk-literal-in-jsx`）。

### 4.3 状态管理

- 牌堆：每个实例一个手写的 store，用 `useSyncExternalStore` 订阅，另有事件流，不用 zustand。理由：每个实例一份状态；事件流驱动动画；需要注入时钟。产品已有同类先例（`assistant/assistantIdentity.ts`、`state/compose-recovery.ts`）。
- 步骤流组件不持有运行状态，只持有显示层状态。
- 流光、循环、键盘三个认领注册表：模块级变量加 `useSyncExternalStore`。

### 4.4 样式和类名前缀

- 以 Tailwind 为主。转圈、呼吸、撤销倒计时条、主按钮配方、拖动描边放进 CSS 文件。
- 1A-1 建 `src/electron/renderer/styles/agent-activity.css`，前缀 `aa-`；1A-2b 建 `decisions.css`，前缀 `dk-`（沿用原型 `scenes/deck/deck.css` 的前缀）。原型的 `am-`、`si-`、`run-` 改为 `aa-`。现有 CSS 里没有这两个前缀。
- 两个文件由 `src/electron/renderer/index.css` 用 `@import` 引入：1A-1 加自己的一行，1A-2b 加自己的一行。组件里不 import 自己的 CSS，因为 `index.css` 由渲染进程、网页版和落地页三端共用。
- 不对 `filter` 做过渡。原型主按钮悬停用了 `filter: brightness(1.08)`（`scenes/deck/deck.css`），迁入时改成换底色（见 6.1）。

### 4.5 动效

#### 4.5.1 令牌对照

| 用途 | 令牌（`lib/motion-tokens.ts:77-108`） |
|---|---|
| 按下 | `press` |
| 换句、换数 | `swap` |
| 面板、外框、补位 | `panel`、`layout` |
| 依次出场 | `deal`（40 ms，最多 5 项，同 `design.md:637`） |
| 抛牌 | `throw` |
| 待确认的动画 | `arm`（120 ms） |
| 状态变形 | `morph` |
| 显现 | `reveal` |
| 流光周期 | `shimmer`（1600 ms） |
| 撤销条 | `undo`（5000 ms，线性） |
| 冲洗 | `wash` |

原型 `AssistantMark.tsx` 用了字面量曲线 `'easeInOut'`、`'easeOut'`（`:492`、`:524`、`:543`）和 `m.tokens.morph.duration * 1.4` 这样的倍数。lint 规则 `mailagent/no-literal-motion-timing` 对 `src/shared/agent-activity/**`、`src/shared/decisions/**` 生效（`frontend/eslint.config.mjs:206-215`），迁入时改成令牌曲线和令牌换算，不得往基线文件里加条目。

#### 4.5.2 流光

**写法沿用 `ShimmerText` 的 transform 抵消，周期取 `shimmer` 令牌。**

- 已核实 `components/ShimmerText.tsx:3-9`：background-position 和 mask-position 的写法在 Electron macOS 真机的合成层里不重绘；transform 能保证逐帧更新。原型 `.run-shimmer` 用 background-position（`scenes/run/run-scene.css:18-40`），浏览器里正常，不能作为真机证据。
- 1A-1 给 `ShimmerText` 加一个可选参数 `periodMs`。不传时行为和现在逐字节相同，聊天侧三处不受影响。传了时：
  - 在 `.shimmer-text-win` 和 `.shimmer-text-hi` 两个 span 上写内联 `animationDuration`，覆盖 `chat-motion.css` 里写死的 1.8 秒和 2.6 秒（`src/electron/renderer/styles/chat-motion.css:98`、`:107`、`:129`、`:135`）。两条 keyframes 都是百分比位移，与时长无关（`:67-86`），只改时长就够。
  - 相位同步那段（`ShimmerText.tsx:44` 起，用 `performance.now() % durationMs` 对齐两个动画）改为用同一个周期值，并把它加进 effect 的依赖。
- 共享步骤流传 `env.tokens.shimmer.period / env.speed`，所以原型的 `shimmer` 滑杆和慢放继续生效。
- 留下的差别：`ShimmerText` 的扫光曲线是 `chat-motion.css` 里的 `cubic-bezier(0.714, 0.121, 0.211, 0.888)`，`shimmer` 令牌配的是线性（`motion-tokens.ts` 的 `MOTION_TOKEN_CURVE`）。1A 不改曲线，列入 6.1。
- 聊天侧三处是否也改用令牌周期见 Q2。

#### 4.5.3 减少动效时的换句

**1A 按原型现状实现**：共享 `SwapLine` 在减少动效时做 `fade`（120 ms 淡变），和原型 `scenes/run/SwapLine.tsx` 一致；原型「减少动效」场景的样子不变。

聊天侧 `RollSwap` 在减少动效时直接替换，结构上只有一层（`assistant/tools/generic/RollSwap.tsx:18-20`），两边不同。这一处行为集中在共享 `SwapLine` 一个地方，轨道 C 按所有者的选择决定是否改成和 `RollSwap` 一样（Q8）。

#### 4.5.4 助手标记尺寸

**保持原型四档 16、22、32、48**（`parts/AssistantMark/geometry.ts:33-38`）。聊天侧回合头像是 28 px（`assistant/components/TurnPresence.tsx:176`）；补 28 一档还是把回合头像行改到 32，所有者还没选，要等前后对比，留给轨道 C。

接口保证：尺寸只出现在 `AssistantMarkSize` 联合和几何表里。以后加一档，只需给联合加一个值、给几何表加一行，不改组件参数。原型的覆盖层画在标记框外面，聊天侧头像的外壳带 `overflow-hidden`，以后接入时覆盖层要挂在外壳的兄弟层。

#### 4.5.5 其他

- 只动 transform 和 opacity；动画进行中按键立即跳到终态（`README.md:371-377`）。
- 每个动画都有减少动效分支。`reduced` 一律从动效环境取（4.1），不在组件里直接调用 `useReducedMotion`；产品里环境的缺省值就是它。原型用 `MotionConfig reducedMotion="never"`，减少动效分支必须自己写。
- `gsap.ts` 现在只注册了 `standard`（`lib/gsap.ts:19`），handoff 提到 1A 用到进出场曲线时要补注册（`handoff.md:312`）。1A 的共享组件都不用 GSAP，所以 1A 不改 `gsap.ts`。

### 4.6 拆包和路径分配

顺序：**1A-1 和 1A-2a 并行 → 1A-2b → 1A-3**。

| 包 | 允许改的路径 |
|---|---|
| 1A-1 | `frontend/src/shared/agent-activity/**`（`types.ts` 只能按本契约补充）；`frontend/src/shared/lib/motion-tokens.ts`（只加 4.1 的四个另外导出）；`frontend/src/shared/components/ShimmerText.tsx`（只加可选的 `periodMs`）；`frontend/src/electron/renderer/styles/agent-activity.css`；`frontend/src/electron/renderer/index.css`（只加一行 `@import`）；`frontend/src/shared/i18n/locales/{zh-CN,en-US}/core.json`（只加 `agentActivity` 键）；`frontend/tests/shared/agent-activity/**`；`ShimmerText` 的现有测试（如需补用例） |
| 1A-2a | `frontend/src/shared/decisions/` 下的逻辑文件：状态机、`toDecisionCard`、`useDecisionQueue`、键盘认领、版面缺省值以外的常量（`types.ts` 只能按本契约补充）；`frontend/src/shared/i18n/locales/{zh-CN,en-US}/decisions.json`（新建，只放读模型映射的文案）和两个 `index.ts`；`frontend/tests/shared/decisions/**`。不碰组件、CSS、键位表、`core.json` |
| 1A-2b | `frontend/src/shared/decisions/` 下的组件文件（牌面、牌堆、撤销条、版面缺省值）；`frontend/src/electron/renderer/styles/decisions.css`；`index.css`（只加一行 `@import`）；`frontend/src/shared/i18n/locales/{zh-CN,en-US}/decisions.json`（加界面文案）；`core.json` 的 `shortcutHelp` 下新增的牌堆键；`frontend/src/shared/keymap.ts`（只加 `decisions` 作用域）；`frontend/tests/shared/decisions/**` 里的界面测试 |
| 1A-3 | `frontend/mockups/matters-motion/**`，**不含** `scenes/chat/`（另一个包正在写） |

并行的只有 1A-1 和 1A-2a：两者的路径不重叠。1A-2a 的状态机缺省时长要用 `DECK_TIMING_DEFAULTS`，而它由 1A-1 加进 `motion-tokens.ts`；1A-1 开工第一步先写这四个导出（两个包在同一个工作区，写完对方就能看到）；1A-2a 的测试一律显式传 `timing`，不依赖缺省值的具体数字。

两包共用的部件和归属：`AssistantMark`、`StepIcon`、`SwapLine`、`OutputCard`、动效环境和换算函数、流光和循环认领都归 1A-1；1A-2b 用 `AssistantMark`（牌堆头部和牌面来源行）、`SwapLine`（通知和撤销条文字）、`OutputCard`（确认关闭卡的产出）和动效环境。键盘认领归 1A-2a，写法照流光认领。

`frontend/src` 不得引用 `frontend/mockups/`；阶段 1A 期间 `frontend/src/shared/assistant/` 不改。

### 4.7 测试清单

1A-1：
- 归并函数：每种事件一个用例；重复序号丢弃；断档不归并并报告；`tool-end` 的 `ok=false` 使调用变为 failed。
- 步骤状态到图标的映射是恒等对应。
- 派生助手状态：八种都覆盖，`activity` 决定 checking、running、drafting。
- 流光和循环认领：两处同时请求只有最晚的拿到；释放后回到前一处。
- 动效环境：没有提供者时用缺省值；`speed` 改变弹簧和时长的换算。
- 减少动效：不认领流光和循环；`SwapLine` 走 `fade`。
- `ShimmerText`：不传 `periodMs` 时渲染结果和现在相同；传了时两个 span 带内联时长。
- 不可信文本按纯文本渲染（含 `<b>` 的字符串原样显示）。

1A-2a：
- `toDecisionCard`：四种类型、两种来源、`answerable` 三种取值各一个用例。
- **S4**：`answerable` 为 `unknown` 和 `no` 的卡上没有作答类选项。
- 状态机：J、K 只换前牌；`answerDelayMs` 大于 0 时窗口内撤销不调用出口、窗口结束调用一次；为 0 时立即调用、Z 调用 `undo`；`conflict` 和 `failed`；待确认超时退回；对外动作确认后撤销拒绝已发出的；停止其余；重新判断的更新和撤下；提问和回复；逐项选择、逐封查看、改草稿。
- 能力缺失：不提供某个出口时，对应选项和入口不出现，对应方法不动。
- `sync`：新卡加到底部前牌不跳；消失的卡撤下；`expired` 的卡被忽略；本地放一边的卡不加回；撤销窗口里、提交中、已提交的卡不加回；撤销窗口里的卡消失时取消作答且不调用出口；待确认的卡内容变了退回待确认。
- `dispose`：窗口里还没交出的作答立即交给出口。
- `answerable` 不是 `yes` 的卡「放一边」不调用出口。

1A-2b：
- 键盘：同屏两副牌只有一副响应；焦点不在 `keyboardRoot` 内时不响应；重复按键忽略；`keymap.test.ts` 通过。
- locale 对等测试通过（如 `tests/shared/localeDuplicateKeys.test.ts`）。
- 通知文案和原型逐字一致（抽查）。

1A-3：
- 原型八个场景行为不变（`handoff.md:67`）；调参面板分组改接前后一致；三组旋钮、慢放、外壳三档开关对共享组件生效。
- 原型 `tsc` 通过；`frontend/src` 不引用 `frontend/mockups/`。

全部包：`pnpm --dir frontend typecheck`、`pnpm --dir frontend lint`（按 CI 的 `--max-warnings=0`）通过。

---

## 5. 不在 1A 做的事

- 产品的作答出口实现（调用 `answer_via` 指向的接口），放在 1B。
- 后端步骤事件：`matter_step` 表、SSE `matter.run.step`。
- 聊天侧改用共享层：`TurnPresence`、`TurnProcessGroup`、`PlanCard`、`ToolTraceCard` 都不改。
- 「今天」页和事项页接入，包括 `qk`、`useEventBridge` 的失效接线。
- 托盘和迷你窗。
- `gsap.ts` 补注册曲线；标记补 28 一档；减少动效换句改为直接替换。

---

## 6. 对不上的地方

### 6.1 来源之间的分歧

| 来源 A | 来源 B | 以谁为准 | 处理 |
|---|---|---|---|
| 原型流光用 background-position（`README.md:371-377`） | `ShimmerText.tsx:3-9`：真机上不动 | `ShimmerText` | 4.5.2 |
| 原型流光线性扫过 | `ShimmerText` 的扫光曲线是 `cubic-bezier(0.714, 0.121, 0.211, 0.888)`（`chat-motion.css:98`） | 1A 沿用 `ShimmerText` | 原型运行场景的流光样子会变：从整行背景扫光变成字形高光，节奏曲线也不同。周期不变 |
| 原型减少动效换句用 120 ms 淡变 | `RollSwap.tsx:18-20`：直接替换 | 1A 按原型 | 4.5.3，Q8 |
| 原型标记四档 | 聊天侧回合头像 28 px（`TurnPresence.tsx:176`） | 待所有者 | 4.5.4 |
| `undo` 令牌 5000 ms（`motion-tokens.ts:106`） | `SEND_UNDO_SECONDS = 10`（`lib/outbound.ts:4`） | 对外动作以发送侧为准 | 3.7，Q1 |
| 原型按「正在写」前缀推断写稿中（`view.ts:100`） | 设计方案 8.2 按事实区分 | 设计方案 | 显式 `activity` 字段 |
| 原型受阻时标记为 error（`view.ts:87-89`） | 设计方案 8.2 的「出错」是运行失败 | 原型保持现状；产品缺省另定 | 2.6，Q7 |
| 设计方案 6.5 回答问题「带推荐」、提醒「让助手催一下」（`design.md:403-414`） | 读模型契约第 14 节：都没有 | 读模型 | 3.3 |
| 设计方案 6.5 批准动作四个选项 | 读模型只给能否作答，参数要现场取 | 读模型 | 3.3，Q3、Q4 |
| 设计方案 3.3 四拍（`design.md:158-165`） | 审批卡不加「待确认」（`handoff.md:328`、`:134`） | handoff | 3.7 |
| 任务书说 `turnStageToBotState` 在 `bot-avatar/types.ts` | 定义在 `bot-avatar/states.ts:264` | 代码 | 2.6 |
| 原型受阻和失败合并为 `blocked`（`fixtures/run.ts:161`） | 步骤图标区分 stopped 和 failed | 步骤图标 | 2.2 |
| 原型主按钮悬停用 `filter`（`scenes/deck/deck.css`） | 不对 filter 做过渡（`handoff.md:135`、`:211`） | handoff | 改成换底色；悬停的亮度变化会略有不同 |

### 6.2 和原型不同的地方

- **普通作答的延迟提交**：产品在撤销窗口结束后才交给出口；原型 `answerDelayMs=0`，表现不变（3.6）。
- **对外动作的撤销窗口**：产品 10 秒，由发送侧决定；原型 5 秒，由模拟出口返回（3.7）。
- **通知文字**：从 store 里的中文字符串改为 `code` 加 `params`，`zh-CN` 逐字沿用，看起来不变。
- **选项作用**：原型按 id 推断，产品写进选项；原型适配函数按原来的规则给出，表现不变。
- **牌堆界面**：中文界面下牌面小字按产品字号规矩是 14 px（原型 12、11 px）；来源链接是不带 `href` 的按钮，传了 `onOpenLink` 才可点；草稿框里没有 ⌘↵「改完进入待确认」，只有 Esc，提示写「退出编辑，改动保留」（原型写「不改了」，实际两边按 Esc 都保留改动）；键位提示和页脚的 J、K 只在这副牌拿到键盘时显示；「推荐」徽标只在推荐项就是主选项时显示；自由输入只在卡片可作答且允许自由输入时显示，紧凑密度只在编辑时显示；向右拖的提示和页脚按主选项的作用写（打开类写「松手即打开，不会作答」，没有主选项时只写向左）；悬停不用 `filter`。
- **流光**：写法和曲线变化见 6.1。

### 6.3 原型保留自己实现的部分

- **模拟出口**：重新判断的结果、提问的回复、排队后逐封发出和停止其余的计时。按 R1 的要求模拟器不进产品，它们作为 `DecisionActions` 的模拟实现留在原型。
- **运行模拟器和 `useRunView`**：`scenes/run/sim/` 整个目录。原因同上；`useRunView` 还承载原型受阻时的标记状态（2.6）。
- **场景导演**：「今天」和环境场景的自动演示（`scenes/today/director.ts`、`scenes/ambient/hub.ts`）。它们调用共享状态机的公开方法，本身是场景。

除此之外没有保留的行为。

---

## 7. 待定问题

每一项都给了默认值。1A-1、1A-2a、1A-2b 按默认值先做，不等裁定。标「问所有者」的，第一段是可以直接转述的大白话。

**Q1 撤销窗口要不要统一成一样长。（问所有者）**
问的是：牌堆里普通作答（比如接受提案）可以撤销 5 秒，发邮件和 Teams 可以撤销 10 秒，要不要统一。默认不统一：普通作答 5 秒，发送 10 秒。统一成 10 秒，普通作答要多等 5 秒才真正提交；统一成 5 秒，要改发信窗口、AI 代发、后台排队三处共用的常量。

**Q2 聊天里的流光要不要和事项页同速。（问所有者）**
问的是：聊天里「正在思考」那行字的扫光现在 1.8 秒（或 2.6 秒）扫一次，事项页的步骤流光是 1.6 秒，要不要统一成 1.6 秒。默认不动聊天，两边各自现状。统一的话聊天里的流光会稍快，需要在真机上对比一下再定。

**Q3 能不能在牌面上直接批准工具调用。（问所有者）**
问的是：助手请求执行某个工具（比如发邮件、改文件）时，是在牌面上直接点「批准」，还是点一下打开原来的审批卡再批。默认打开审批卡。直接批准更快，但牌面上要先向助手现场取一次参数预览，取不到就不能批，工作量大一截，不在阶段 1。

**Q4 「以后都这样」。**
默认产品不提供：读模型没有规则范围，设计方案对它的限制（`design.md:415`）需要后端规则存储。原型照旧演示。

**Q5 「今天」页的快捷键和牌堆抢键怎么办。（问所有者）**
问的是：「今天」页已经用 J、K、Enter、E、Z 和数字键在列表里移动和处理，牌堆放进去后也要用这些键。默认是焦点在牌堆里时牌堆优先，焦点在列表里时列表优先。另一个办法是牌堆换一套键，但会和原型、设计方案不一致。1B 接入时才会遇到。

**Q6 「放一边」对哪些类型调用接口。**
默认：提醒调用改期接口；其余三类只在本地移走，牌堆生命周期内不再出现，下次打开页面会回来。设计方案 7.8 的 aside 接口还不存在（`design.md:548`）。

**Q7 产品里运行受阻时，助手标记显示什么。**
默认显示「卡住」：受阻还能继续，更接近卡住；「出错」留给运行失败。原型运行场景现在显示「出错」，1A-3 保持原型现状不变（2.6）。

**Q8 减少动效时，换一句话是直接替换还是快速淡变。（问所有者）**
问的是：系统打开「减少动态效果」后，助手的说明文字换句时，是瞬间换掉，还是用 0.12 秒淡出淡入。原型现在淡变，聊天里现在瞬间换。1A 先按原型淡变做，原型的「减少动效」场景不变；看过两边对比后再定，改起来只动共享 `SwapLine` 一处。
