# 主对话动效审计和差距表（C0a）

代码基线：`main` 的 `ffa390a6`（2026-12-19）。本文只读代码得出，没有改任何代码。路径相对仓库根目录；`assistant/` 指 `frontend/src/shared/assistant/`，`mockup/` 指 `frontend/mockups/matters-motion/`，`tests/` 指 `frontend/tests/`。只写文件名的引用（例如 `AssistantParts.tsx:55`、`approvalKeyboard.ts:153`），文件名在 `frontend/` 下唯一，按名查找即可；`states.ts`、`geometry.ts`、`store.ts` 有重名，以所在那一行说的部件为准。

## 结论

- **handoff 第 5 节对应表有三行需要改。** 步骤图标在聊天侧的对应物不是 `TurnProcessGroup`（它不画图标），而是 `ToolTraceCard` 的状态槽和 `PlanCard` 的步骤图标；`ToolTraceCard` 的 `animate-pulse` 是参数骨架占位，不是流光，聊天侧真正的流光在 `TurnPresence`、思考块和工具分组头三处；`scrollAnchor.ts` 管的是视口重挂后回到原位，和「新内容不抢焦点」无关。另补四行：`PlanCard`、审批操作条、发送审批卡的撤销倒计时、散落的字面量时长。
- **有五处原型和聊天侧的规矩直接冲突，需要所有者定。** ① 原型的流光用 `background-position` 扫光，聊天侧的 `ShimmerText` 文件头写明这种写法在 Electron 真机合成层里不动，只能用 transform；② 原型的撤销窗口是 `undo` 令牌 5 秒，聊天侧的发送撤销是 `SEND_UNDO_SECONDS = 10`，服务端按它排队；③ 设计方案和阶段 1B 都写了对外动作要有「待确认」一拍，handoff 第 5 节又写不能叠在发送审批卡上，两处适用范围没有写清；④ 减少动效时，原型的文案切换保留 120 ms 淡入淡出，聊天侧的 `RollSwap` 是直接替换、结构上没有第二层，并有回归测试；⑤ 原型的助手标记只有 16、22、32、48 四种尺寸，聊天侧回合头像是 28。
- **handoff 第 5 节列的五条规矩，四条出处属实，一条措辞要改。** 「`TurnPresence` 是唯一的实时计时」属实；「唯一的叙述位置」不属实：过程时间线的组头在运行中也用同一个叙述函数念当前工具（`TurnProcessGroup.tsx:182`、`:219-222`），测试也按「出现多次」断言（`TurnProcessGroup.test.tsx:108`）。建议改成「回合级秒表只有一处」。
- **风险最低、收益最明显的是两类改动。** 一是等值换令牌（三处，零视觉变化）；二是流光单点认领：同一回合里思考块、工具分组头和回合头像行可以同时流光，违反原型「全页最多一处流光」的规则。
- **审批相关的五条规矩（第 2.2 节）任何改法都不碰判定链。** 建议改动只换动效参数和图标，不改审批卡显示的字段、按钮的出现条件和焦点规则。
- **不建议动的部分**：流式正文、`ShimmerText` 的实现机制、发送撤销的时长、`CollapsibleRegion`、`BotAvatar` 表情引擎（第 3 节）。

三个表面：邮件侧栏对话（`assistant/components/message.tsx`）、Agent 对话（`frontend/src/shared/components/agents/AgentMessage.tsx`）、只读历史记录（`assistant/ReadOnlyTranscript.tsx`，经 `threadReadOnlyContext` 让 `TurnPresence` 不渲染，见 `TurnPresence.tsx:368-391`）。工具卡、过程时间线、审批牌堆三个表面都挂（`ToolTraceCard.tsx:3-8`、`AssistantParts.tsx`）；回合头像行只挂在前两个表面的最后一条消息上。

共享层现状：阶段 1A 的 `frontend/src/shared/agent-activity/` 和 `shared/decisions/` 在基线上还不存在。下文的「换成共享组件」指 1A 把原型部件搬过去之后的版本；lint 规则 `mailagent/no-literal-motion-timing` 只对 matters、today、decisions、agent-activity 四个目录生效（`frontend/eslint.config.mjs:205-215`），对 `assistant/` 不生效。

## 1. 逐项对照

每行六项：现状、原型、建议改法、会碰到的规矩、风险、改动量。改法分四类：换成共享组件、只换令牌、只调措辞、不改。

### 行 1　助手标记 ↔ 回合头像行

- **现状**：`assistant/components/TurnPresence.tsx`。28 px 的 `BotAvatar` 放在圆角方形外壳里（`:163`，外壳带 `overflow-hidden`，见 `frontend/src/shared/components/agents/avatarShell.ts:55-57`），状态只靠表情（`turnStageToBotState`，`frontend/src/shared/bot-avatar/states.ts:252-261`）。文案按阶段切换，切换是硬替换，进行中阶段的文案是 `ShimmerText shiny`（`:289-317`）。完成时换 `celebrate` 表情停 `CELEBRATE_HOLD_MS = 2500`，再用 `transition-opacity duration-slow` 淡出（`:92-95`、`:343-344`）；`CELEBRATE_FADE_MS = 380` 是手抄的 `DUR.slow`，不是从令牌取的。减少动效：不庆祝、不淡出，行直接消失（`:257-261`）；秒表不走（`TurnPresence.test.tsx:476`）。
- **原型**：`mockup/parts/AssistantMark/AssistantMark.tsx`。标记框恒等于尺寸，环、点、勾、笔、警示三角画在框外的覆盖层里（`:1-14`、`:594-640`）；位置和缩放用 `swap` 弹簧，透明度用 `morph`（`:473-476`）；文案换句用 `MarkLabel`，上移 6 px、`swap` 弹簧（`:387-409`）；减少动效只剩 120 ms 淡入淡出，循环停止（`:13-14`、`assistant-mark.css:1-7`）。
- **建议改法**：换成共享组件的「指示层」部分，不换整个标记。保留 `PresenceRow`、`BotAvatar` 表情和 celebrate 时序，只在外壳之外叠指示层；文案切换用共享的换句组件。`CELEBRATE_FADE_MS` 改为由 `DUR.slow` 换算（等值）。
- **会碰到的规矩**：「awaiting-approval 维持沉默（审批卡确实就是状态本身）」（`:17-18`，测试 `TurnPresence.test.tsx:146`、`:378`）；只有进行中阶段流光，stalled 和 error 是静态文字（`:19-23`，测试 `:152`、`:160`）；「DotMatrix 仍然不搬上来（owner：头像是消息流里唯一的动效载体）」（`:24`）；历史消息和只读线程零头像（`:26-29`，测试 `:434`、`:450`）；只庆祝真完成（`:31-36`，测试 `:225-254`）；秒表叶子必须整回合常驻（`:193-194`，测试 `:549`「审批门前后不清零」）；后台在场行与回合行共用 `PresenceRow`，两口秒表有意不合并（`:144-146`、`:428-432`）。
- **风险**：① 尺寸冲突：原型只有 16、22、32、48（`states.ts:39`、`geometry.ts:33-38`），28 没有几何表，要么 1A 补一档，要么回合行改到 32 或 22（会改版面）。② 覆盖层画在框外，放进 `avatarShellClass` 里会被裁掉，必须挂在外壳的兄弟层。③ 原型「等我」状态带文案「有事需要我」（`states.ts:52`），搬过来就违反 awaiting-approval 沉默；只能带圆点，不能带字。④ 文案换句时如果旧句仍是 `ShimmerText`，换句瞬间会有两处流光；原型的做法是离场的旧句改为静态文字（`mockup/scenes/run/StepList.tsx:218-221`）。影响邮件侧栏和 Agent 对话两个表面，只读历史不受影响。
- **改动量**：2 到 3 个文件（`TurnPresence.tsx`、它的测试、可能的 `avatarShell`），约 100 到 150 行。

### 行 2　步骤图标 ↔ 工具卡状态槽、过程时间线

- **现状**：`TurnProcessGroup.tsx` 本身不画步骤图标，每一步由子卡渲染（`:263-266`）。状态图标在 `ToolTraceCard.tsx`：运行中是 `Loader2` 加 `animate-spin`（`:136`），结束后用 `RollSwap` 滚成勾、叉、禁止或空圈（`:133-150`、`:383`）。时间线最多显示最近 3 步（`TurnProcessGroup.tsx:16`），超出时用 WAAPI 把剩余步骤从下往上滑，`FLIP_GLIDE_MS = 250`、曲线 `cubic-bezier(0.19, 1, 0.22, 1)`、幽灵层 `GHOST_CLEAR_MS = 180` 加 `duration-150`（`:16-18`、`:74-77`、`:251`），都是字面量；新步骤入场 `.timeline-step-enter` 是 180 ms（`frontend/src/electron/renderer/styles/chat-motion.css:197-199`）。减少动效：不滑动（`:58`、`:72`），入场动画由 CSS 关掉（`chat-motion.css:597`），`animate-spin` 没有 `motion-reduce` 分支（`ToolTraceCard.tsx:136`）。
- **原型**：`mockup/parts/StepIcon/StepIcon.tsx`，七种状态是同一组形状的连续变化，几何用 `morph` 补间（`:1-16`、`:79`）；`mockup/scenes/run/StepList.tsx` 的行用 `layout` 弹簧换位、按 `deal` 错开离场（`:103-113`）。减少动效：直接切换，环不转（`StepIcon.tsx:16`）。
- **建议改法**：`ToolTraceCard` 的状态槽换成共享 `StepIcon`（running、done、failed）；滚动窗口和「展开全部」逻辑不改；FLIP 滑动的时长和曲线只换令牌（WAAPI 不能跑弹簧，取 `DUR.base` 加 `EASE_OUT`）。
- **会碰到的规矩**：R5「`cancelled` 从 `denied` 里分出来（没人决定 ≠ 有人拒绝）」（`ToolTraceCard.tsx:98-105`，测试 `ToolTraceCardBeui.test.tsx:447-505`）；状态名留在不参与动画的外层 span（`:378-379`，测试 `:408`）；减少动效直接替换（测试 `:383`）；时间线测试钉死了 `duration: 250`（`TurnProcessGroup.test.tsx:283`）。
- **风险**：`StepIcon` 没有「已拒绝」和「已过期」两态，硬套 `stopped` 会把 R5 的区分抹掉；建议这两态继续用现有图标，只把 live、ok、error 换成 `StepIcon`。换时长要同步改 `TurnProcessGroup.test.tsx:283`。三个表面都受影响（只读历史里状态槽只显示终态）。
- **改动量**：`ToolTraceCard.tsx` 约 30 行，`TurnProcessGroup.tsx` 约 10 行，两份测试各若干行。

### 行 3　流光 ↔ 三处 `ShimmerText`

- **现状**：handoff 表里写的 `ToolTraceCard` `animate-pulse` 是参数还没到时的骨架块（`ToolTraceCard.tsx:360-366`、`:445-452`），注释明说「NOT a second spinner / shimmer on this row」（`:361-362`），不是流光。聊天侧的流光是 `frontend/src/shared/components/ShimmerText.tsx`，同一回合里有三处可能同时出现：回合头像行（`TurnPresence.tsx:293-317`）、思考块运行中的标题（`assistant/components/markdown-text.tsx:94-96`）、多工具分组运行中的组头（`ToolGroupCard.tsx:97-98`）。时长是字面量 1.8 s 和 2.6 s（`ShimmerText.tsx:44`、`chat-motion.css:98`、`:129`），曲线不是线性。减少动效：渲染静态文字（`ShimmerText.tsx:79-86`）。
- **原型**：`mockup/scenes/run/sim/shimmer.ts` 的 `useShimmerClaim`：全页同一时刻只有最近认领的一处拿到流光（`:1-8`）；扫光是 `background-position` 加 `background-clip: text`，周期 `shimmer` 令牌 1.6 s 线性（`mockup/scenes/run/run-scene.css:18-40`）。
- **建议改法**：引入共享的认领规则，挂在三处 `ShimmerText` 的调用方上，没拿到的退回静态文字；优先级建议回合头像行最高（它是回合的主叙述）。**流光的实现机制不换**：继续用 `ShimmerText` 的 transform 写法，只考虑把周期改为 `shimmer` 令牌（是否改由所有者定，见第 5 节对比 1）。骨架 `animate-pulse` 不改。
- **会碰到的规矩**：`ShimmerText.tsx:3-9`「background-position / mask-position 更新都不重新光栅化 → 文字在却不流光（真机实测…均失效）」；`chat-motion.css:52-55`、`:65-66`：文字类进行中标签统一用 `ShimmerText`；`TurnPresence.tsx:19`「shimmer 治理（三代 shimmer must stop）」；时间线组内不许有竞争的流光（测试 `TurnProcessGroup.test.tsx:167-194`）；分组组头运行中是流光（测试 `ToolGroupCard.test.tsx:122`）。
- **风险**：照搬原型的 `background-position` 写法会在真机上失效（代码注释里的实测结论，本次没有复测）。认领规则会改变 `ToolGroupCard.test.tsx:122` 的预期。思考块在时间线内运行时是否真的和头像行同时流光，是读代码推断的，没有跑起来看过。影响邮件侧栏和 Agent 对话。
- **改动量**：3 个调用方加 1 个认领钩子，约 40 到 60 行；测试 2 份。

### 行 4　清单收成一行摘要 ↔ 时间线和工具分组的自动收起

- **现状**：`TurnProcessGroup` 在正文开始或回合结束时收起，组头换成「已完成 N 步 · 工具名」（`:169-188`、zh-CN `chat.processTimeline.settledSummary`）；`ToolGroupCard` 整组完成时收起，组头「使用了 N 个工具」（`ToolGroupCard.tsx:46-54`、`:67-73`）。两者都用 `CollapsibleRegion`（grid-rows 0fr↔1fr，`duration-base` 加 standard，`frontend/src/shared/components/ui/collapsible.tsx:1-21`）。箭头是 `ChevronRight` 加 `rotate-90`、`duration-fast`（`TurnProcessGroup.tsx:212-218`、`ToolGroupCard.tsx:88-96`）。减少动效由 `CollapsibleRegion` 自带。
- **原型**：`mockup/scenes/run/RunPanel.tsx:3-11`：最后一步变勾，停一拍；清单的行按 40 ms 错开淡出；摘要「5 步 · 3 分钟 · 3 份产出」淡入；外框用 `layout` 弹簧一次落到最终高度。
- **建议改法**：措辞只调一处：`TurnProcessGroup` 的摘要已经带步数，原型多了耗时，聊天侧耗时在组头右侧单独显示（`:94-110`），不必并进文字。收起动画保持 `CollapsibleRegion`，只在收起前给可见步骤加错开淡出（用 `deal` 令牌）。`ToolGroupCard` 不改。
- **会碰到的规矩**：`ToolGroupCard.tsx:10-14` 两条红线（单工具裸渲染；含待审批或出错的组强制展开、不能折叠），测试 `ToolGroupCard.test.tsx:109-196`、`toolGroupSummary.test.ts:65-86`；`TurnProcessGroup` 的收起由回合状态驱动（测试 `TurnProcessGroup.test.tsx:85`）；`CollapsibleRegion` 的测试边界是所有者拍过板的（`collapsible.tsx:17-21`）。
- **风险**：错开淡出会推迟高度收起，如果正文这时开始流式输出，正文会先被推下再弹回。建议只在「回合结束」这一种收起上做，正文开始时照旧立即收起。只影响前两个表面；只读历史挂载即收起，不经过这段动画。
- **改动量**：`TurnProcessGroup.tsx` 约 30 到 50 行。

### 行 5　决策牌堆 ↔ 审批牌堆、审批面板

- **现状**：`assistant/tools/generic/ApprovalDeck.tsx`。连续 2 张以上待审批才成堆（`AssistantParts.tsx:52-61`）；一次只露一张，下面两层静态幽灵卡（`:139-155`）；← / → 换牌，换牌用 WAAPI 平移 10 px，`DECK_TRANSITION_MS = 220` 加 `cubic-bezier(0.215, 0.61, 0.355, 1)`（`:13-14`、`:56-71`），字面量；计数「待批准 (1 / 3)」硬替换（`:101-105`）。批准或拒绝发生在卡片自己的按钮上，牌堆不做抛出，卡片结束后直接离开牌堆。`PendingApprovalPanel.tsx` 没有自己的进出场动画。减少动效：不平移（`:59`）。
- **原型**：`mockup/scenes/deck/`：按下 `press`、待确认 `arm`、抛出 `throw`（拖动继承速度，键盘 260 ms）、补位 `layout` 弹簧、撤销回来 `panel` 弹簧（`DecisionDeck.tsx:5-7`、`:285-326`、`:633-657`）；计数跳动用 `CountSwap`（`mockup/scenes/rhythm/CountSwap.tsx`）。
- **建议改法**：只换令牌加补位。换牌平移改用 `morph` 时长和 standard 曲线；一张审批结束后，剩下的牌用 `layout` 弹簧补位；计数换成共享的计数跳动。**不加**拖动作答、抛出和「待确认」：聊天牌堆里的卡是完整的审批卡，作答只能经卡上的按钮。
- **会碰到的规矩**：第 2.2 节 A1、A2、A4（审批按钮不能被藏、焦点不落在「批准」上、出现后 400 ms 内不接受批准）；`PendingApprovalPanel.tsx:7-9`「in-panel card is the PRIMARY approval surface」；测试 `ApprovalDeck.test.tsx:104-315`（其中 `:266` 钉死 220 ms 和曲线）、`approvalKeyboard.test.tsx:82-236`、`pending_approval_panel.test.tsx:949`。
- **风险**：① 补位动画期间如果新卡已经可点，误触保护靠 `useApproveGuard` 在按钮出现时重新计时（`approvalKeyboard.ts:153-155`），补位不能改成「先渲染再淡入」而让按钮提前挂载。② 牌堆的 key 是第一张的序号（`AssistantParts.tsx:55`），第一张批掉后 key 变化，整副牌堆会重挂、当前位置回到第一张（读代码推断，未运行验证），补位动画要先解决这一点才有意义。③ 改时长要同步改 `ApprovalDeck.test.tsx:306-309`。三个表面都挂牌堆，只读历史里没有待审批，不会成堆。
- **改动量**：`ApprovalDeck.tsx` 约 40 到 60 行，`AssistantParts.tsx` 约 5 行，测试 1 份。

### 行 6　换句、计数 ↔ `RollSwap`

- **现状**：`assistant/tools/generic/RollSwap.tsx`，只有一个调用方（`ToolTraceCard.tsx:383`）。`SPRING_SWAP`，位移 90%，`mode="popLayout"`（`:54-76`）。减少动效直接渲染子节点，不包 `AnimatePresence`（`:18-20`、`:46-52`）。
- **原型**：`mockup/scenes/run/SwapLine.tsx`（文字，上移 8 px，减少动效时 120 ms 淡入淡出，`:1-2`、`:39`）；`mockup/scenes/rhythm/CountSwap.tsx`（数字，按增减方向滚，减少动效直接换，`:1-2`、`:39-45`）。
- **建议改法**：合成一个共享实现，`RollSwap` 改为引用它。**减少动效的行为按 `RollSwap` 现状**：直接替换、没有第二层。
- **会碰到的规矩**：`RollSwap.tsx:4-8` 无 blur；`:18-20`「不是 duration:0 的 AnimatePresence…reduce 用户要的是结构上就没有第二层」，测试 `ToolTraceCardBeui.test.tsx:383`、`:396`。
- **风险**：原型 `SwapLine` 减少动效时保留 120 ms 淡变（第二层短暂存在），合并时如果取原型行为，会让 `:383` 的测试变红。需要所有者在两种减少动效语义里选一种。只影响工具卡状态槽。
- **改动量**：`RollSwap.tsx` 改为薄包装或删除，约 20 到 80 行。

### 行 7　节奏 ↔ 流式正文、完成后显现、滚动

- **现状**：流式正文由 `assistant/components/alluviumStream.tsx` 自己控制（90 ms 合批、380 ms 淡入、`cubic-bezier(0.165, 0.84, 0.44, 1)`，`:21-26`），减少动效渲染纯文本（测试 `alluviumStream.test.tsx:375`）。回答完成后，操作条和追问建议共用一次 380 ms 淡入（`completionReveal.ts:11-16`、`FollowupSuggestions.tsx:16-17`、`action-bar.tsx:84-85`），追问建议是一次整体出现，不错开。`scrollAnchor.ts:1-4` 只负责「加载更早消息后视口重挂时回到原位」。视口用 `turnAnchor="top"` 和 `scroll-smooth`（`thread.tsx:70-74`）。
- **原型**：`mockup/scenes/rhythm/Reveal.tsx`（按段显现，用户一动立即全显，`:1-4`）；`Stagger.tsx`（`deal` 错开，第 6 项起与第 5 项同时，`:1-4`）；`demos/CalmSection.tsx:1-2`（新内容只更新计数并给提示，点了才插入）。
- **建议改法**：流式正文不改。只有追问建议的几个按钮改用共享错开（`deal`），完成淡入的 380 ms 改为由 `DUR.slow` 换算（等值）。「新内容不抢焦点」在聊天侧没有对应物，不在这次范围。
- **会碰到的规矩**：`completionReveal.ts:15-16`「只给 isLast 那条用…非最新的 hover 路径逐字不动」；`FollowupSuggestions.tsx:16-17`「one shared animation, not a second one」；测试 `action_bar_reveal.test.tsx:95-110`。
- **风险**：追问建议错开会和操作条的整体淡入变成两套节奏，违反「one shared animation」的注释。建议只在所有者看过对比后再做。`scroll-smooth` 没有减少动效分支（`thread.tsx:73`），属于现有缺陷，列在第 6 节。
- **改动量**：约 10 到 20 行，或不改。

### 行 8（补）　计划卡 ↔ 步骤图标

- **现状**：`assistant/tools/generic/PlanCard.tsx:28-42`：五种步骤状态用五个 lucide 图标硬换；完成时 `plan-check-draw` 200 ms 回弹；进行中轨道段 `plan-rail-shimmer` 1.8 s 循环脉动（`chat-motion.css:201-232`），字面量。减少动效由 CSS 关掉（`chat-motion.css:598-599`）。
- **原型**：`StepIcon`，见行 2。
- **建议改法**：步骤图标换成共享 `StepIcon`（pending→todo、in_progress→running、done→done、blocked→failed）；`unavailable` 没有对应态，保留原图标。轨道段的循环脉动并入流光认领，或改为静态。
- **会碰到的规矩**：时间线内的计划卡是一行紧凑形态（测试 `PlanCard.test.tsx:34`）；完成步骤折叠（`:63-132`）。
- **风险**：`StepIcon` 的 running 也在转，和轨道脉动叠在一起是两处循环。三个表面都受影响。
- **改动量**：约 30 行。

### 行 9（补）　审批操作条 ↔ 按压令牌

- **现状**：`assistant/tools/_cardShell.tsx:278-452`。按钮 `whileTap` 缩到 0.97、`SPRING_PRESS`；操作条在审批结束后淡出，时长 0.22 s、`EASE_OUT`（`_cardShell.lib.ts:53-63`），0.97 和 0.22 是手抄的 `press.scale` 和 `DUR.base`。减少动效：不缩放、时长 0。这一个文件从 `motion/react` 取 `useReducedMotion`（`_cardShell.tsx:29`），其余 11 处从 `@shared/hooks/useReducedMotion` 取。
- **原型**：`press` 令牌（`motion-tokens.ts:78-83`）。
- **建议改法**：只换令牌（等值）：`MOTION_TOKENS.press.scale`、`DUR.base`。减少动效的钩子统一到共享钩子。
- **会碰到的规矩**：A5 只在宿主把操作条放在相位分支之外时才淡出（`_cardShell.tsx:271-277`）；`CardDetails` 待审批时恒展开（`:211-220`）；测试 `cardShell.test.tsx`、`approvalKeyboard.test.tsx`。
- **风险**：等值替换无视觉变化。换钩子后，motion 自带钩子首帧返回 `null`（代码里 `?? false`）的行为消失，需跑 `cardShell.test.tsx` 确认。
- **改动量**：约 5 到 10 行。

### 行 10（补）　发送撤销倒计时 ↔ 撤销条

- **现状**：`assistant/tools/mail/SendApprovalCard.tsx:274-419`。批准后进入发送队列，按服务端给的 `sendAt` 每秒刷新「N 秒后发出」，旁边是「撤销」文字按钮（`:336-341`、`:369-413`）；窗口长度来自 `SEND_UNDO_SECONDS = 10`（`frontend/src/shared/lib/outbound.ts:4`，Gateway 用同一常量排队，`frontend/src/ai-gateway/tools/send.ts:180`）。没有进度条，没有动画。
- **原型**：`mockup/scenes/deck/UndoBar.tsx:1-4`：底部 2 px 进度条，一次性线性 CSS 动画，时长 `undo` 令牌 5000 ms（`store.ts:49`、`useDeck.ts:45`）；减少动效只保留数字。
- **建议改法**：可选。若加进度条，只取 `undo` 的线性曲线，时长按 `sendAt - 挂载时刻` 算，不用 5000 ms；减少动效不画条。
- **会碰到的规矩**：A3（第 2.2 节）；测试 `SendApprovalCard.test.tsx:198-335`（「approved send waits 10 s and can be undone」等）。
- **风险**：如果把撤销窗口改成 5 秒去对齐令牌，等于改发送安全下限，不允许。重新打开的历史对话不再给撤销（测试 `:284`），进度条也不能出现。
- **改动量**：约 20 行。

### 行 11（补）　散落的字面量时长

聊天侧没有受 lint 约束，以下字面量建议在相应行改动时顺手换令牌。「等值」表示数值与令牌相同，换了没有视觉变化。

| 位置 | 字面量 | 对应令牌 | 等值 |
|---|---|---|---|
| `TurnPresence.tsx:95` | 380 ms | `DUR.slow` | 是 |
| `_cardShell.lib.ts:59-61` | 0.97、0.22 s | `press.scale`、`DUR.base` | 是 |
| `completionReveal.ts`（经 `duration-slow`） | 380 ms | `DUR.slow` | 已是令牌 |
| `TurnProcessGroup.tsx:17-18`、`:76`、`:251` | 250、180、150 ms，曲线 | `DUR.base`、`EASE_OUT` | 否 |
| `ApprovalDeck.tsx:13-14` | 220 ms，easeOutCubic | `morph`、standard | 时长是，曲线否 |
| `chat-motion.css:198`、`:245` | 180、200 ms | `DUR.base` 或 `reveal.segment` | 否 |
| `chat-motion.css:98`、`:129`、`ShimmerText.tsx:44` | 1.8 s、2.6 s | `shimmer.period` 1.6 s | 否 |
| `chat-motion.css:217`、`:231` | 1.8 s、200 ms | 无对应 | 否 |
| `chat-motion.css:374-375`（`.icon-swap`） | 120 ms standard | `arm` / `DUR.fast` | 是（CSS 侧手抄） |

## 2. 聊天侧规矩清单

### 2.1 一般规矩

| # | 规矩 | 出处 | 守护测试 | 这次是否会碰到 |
|---|---|---|---|---|
| R1 | 单工具不加分组外壳；含待审批或出错工具的分组强制展开、不能折叠 | `ToolGroupCard.tsx:10-14`、`toolGroupSummary.ts:7-8`、`:19-21` | `ToolGroupCard.test.tsx:109-196`、`toolGroupSummary.test.ts:65-86` | 行 4 读到，不改 |
| R2 | 不对 `filter` 做过渡，包括 blur | `RollSwap.tsx:4-8`、`chat-motion.css:356-358` | `ToolTraceCardBeui.test.tsx:396` | 行 6 会碰 |
| R3 | 回合级实时秒表只有一处（`TurnPresence`）；工具卡自己的单次耗时秒表是有意并存的 | `TurnPresence.tsx:104-111`、`TurnProcessGroup.tsx:94-95` | `TurnPresence.test.tsx:472-600` | 行 1 会碰 |
| R4 | 流式正文的分块和渲染不在范围 | handoff 第 5 节（代码里没有对应注释） | `alluviumStream.test.tsx` 全部 | 不碰 |
| R5 | awaiting-approval 时头像行无文字、无秒表 | `TurnPresence.tsx:17-18`、`:110-111` | `TurnPresence.test.tsx:146`、`:378` | 行 1 会碰 |
| R6 | 只有进行中阶段流光；stalled、error 静态 | `TurnPresence.tsx:19-23` | `TurnPresence.test.tsx:152`、`:160` | 行 1、行 3 会碰 |
| R7 | 头像是消息流里唯一的动效载体，DotMatrix 不搬上来 | `TurnPresence.tsx:24` | 无 | 行 1 会碰 |
| R8 | 历史消息和只读线程零头像 | `TurnPresence.tsx:26-29`、`:368-369` | `TurnPresence.test.tsx:434`、`:450` | 行 1 会碰 |
| R9 | 只庆祝真完成；减少动效不庆祝、行直接消失 | `TurnPresence.tsx:31-36` | `TurnPresence.test.tsx:197-256` | 行 1 会碰 |
| R10 | 后台在场行与回合行共用一个展示壳，两口秒表不合并 | `TurnPresence.tsx:38-43`、`:428-436` | `background_run_presence.test.tsx` | 行 1 会碰 |
| R11 | 文字类进行中标签统一用 `ShimmerText`；流光只能用 transform 实现 | `chat-motion.css:52-66`、`ShimmerText.tsx:3-16` | `TurnPresence.test.tsx:101`、`ToolGroupCard.test.tsx:122` | 行 3 会碰 |
| R12 | 时间线组内不出现竞争的流光 | 仅测试 | `TurnProcessGroup.test.tsx:167-194` | 行 3 会碰 |
| R13 | 参数未到用块状骨架，不用第二个转圈或流光 | `ToolTraceCard.tsx:361-362` | `ToolTraceCard.test.tsx:154` | 不改 |
| R14 | 工具卡完成即收起是「转变」，挂载即运行的卡从折叠态起；失败不收 | `ToolTraceCard.tsx:218-227` | `ToolTraceCardBeui.test.tsx:144-212` | 行 2 读到，不改 |
| R15 | 状态槽减少动效时直接替换，结构上没有第二层；状态名在外层静态 span | `RollSwap.tsx:18-20`、`ToolTraceCard.tsx:378-379` | `ToolTraceCardBeui.test.tsx:383`、`:408` | 行 2、行 6 会碰 |
| R16 | 「已拒绝」与「已过期」分开，跨面同词 | `ToolTraceCard.tsx:98-128` | `ToolTraceCardBeui.test.tsx:447-505` | 行 2 会碰 |
| R17 | 完成显现只给最后一条消息；操作条和追问建议共用一次淡入 | `completionReveal.ts:11-16`、`FollowupSuggestions.tsx:16-17` | `action_bar_reveal.test.tsx:95-110` | 行 7 会碰 |
| R18 | 折叠统一用 `CollapsibleRegion`（纯 CSS grid-rows，带 `inert`），测试边界所有者已拍板 | `collapsible.tsx:1-21` | 本次没有找到专门的测试文件（`collapsible.tsx:17-21` 说的结构测试待查） | 不改 |

对 handoff 第 5 节五条的核对：R1 属实；发送审批卡一条见 A3，前半句属实，「不要再叠一拍待确认」在代码里没有出处，只出自 handoff 本身，且与设计方案冲突（见第 2.3 节）；R2 属实；「`TurnPresence` 是唯一的实时计时和叙述位置」计时部分属实，叙述部分不属实（结论第三条）；R4 是范围约定，代码里没有对应注释。

### 2.2 审批规矩（任何改法都不能让它们变弱）

| # | 规矩 | 出处 | 守护测试 | 建议改动是否碰到 |
|---|---|---|---|---|
| A1 | 审批按钮任何时候不能被藏起来：含待审批工具的分组强制展开；待审批的卡不折进时间线；审批卡的评审详情在待审批时恒展开 | `ToolGroupCard.tsx:13-14`、`turnProcessSegments.ts:65-67`、`:93`、`_cardShell.tsx:211-220` | `ToolGroupCard.test.tsx:152`、`turnProcessSegments.test.ts`、`cardShell.test.tsx` | 行 4、行 5 读到；建议的改动不改这些判断 |
| A2 | 新审批出现时焦点最多到卡片本身，不到「批准」；按钮出现或拿到焦点后 400 ms 内不接受批准；双击的第二下不算 | `approvalKeyboard.ts:1-4`、`:13-14`、`:141-190` | `approvalKeyboard.test.tsx:82-195`、`ApprovalDeck.test.tsx:145` | 行 5 补位会碰：按钮出现时刻必须是真实可点的时刻 |
| A3 | 发送审批卡是对外发送前的最后一道人工确认；批准后进 10 秒撤销队列；重开的历史不再给撤销 | `SendApprovalCard.tsx:3-11`、`outbound.ts:4`、`SendApprovalCard.tsx:288-290` | `SendApprovalCard.test.tsx:74-335` | 行 10 会碰；不加「待确认」一拍，不改窗口长度 |
| A4 | 审批卡显示的内容不能少：工具名、完整参数、破坏性操作红字、发送卡的收件人／主题／正文、外部收件人和敏感词警告、有效期倒计时 | `PendingApprovalPanel.tsx:7-9`、`SendApprovalCard.tsx:3-6`、`:172-233` | `pending_approval_panel.test.tsx:744-897`、`SendApprovalCard.test.tsx:75-105` | 行 5 会碰；牌堆只换动效，不换卡片组件 |
| A5 | 操作条只在相位离开 pending 之后退场；决策失败时卡片留下、按钮恢复 | `_cardShell.tsx:264-277`、`:312-325` | `pending_approval_panel.test.tsx:167-200`、`cardShell.test.tsx` | 行 9 只换令牌 |

### 2.3 规矩之间、规矩与原型之间的冲突

1. **「待确认」一拍的适用范围。** 设计方案第 3.3 节和第 6.1 节写「不可逆动作永远有缓冲…都经过『待确认 → 确认 → 可撤销』」（`design.md:158-166`、`:354`），handoff 第 4 节阶段 1B 也列了「对外动作的『待确认』一拍」（`handoff.md:69`）；handoff 第 5 节又写不要叠在发送审批卡上，只用在一键作答、没有展示完整内容的场合。建议在 handoff 第 5 节或设计方案里把这条写成明确的适用条件：展示了完整内容并有撤销队列的审批卡（发送审批卡、Teams 发送审批卡）不加；决策牌上的一键作答加。需要所有者确认。
2. **流光实现。** 原型和 README 写「扫光用 background-position」（`mockup/README.md` 动效规矩一节、`run-scene.css:18-40`），聊天侧注释写这种写法在真机合成层里失效（`ShimmerText.tsx:3-9`）。建议 1A 的共享流光沿用 `ShimmerText` 的 transform 写法；原型在浏览器里看起来正常，不能作为真机证据。
3. **撤销窗口长度。** `undo` 令牌 5 秒与 `SEND_UNDO_SECONDS` 10 秒。建议令牌只管曲线和视觉，窗口长度以发送侧常量为准。
4. **减少动效下的换句。** 见行 6。
5. **助手标记尺寸。** 见行 1。

## 3. 这次不建议改的部分

| 部分 | 理由 |
|---|---|
| 流式正文（`alluviumStream.tsx`） | handoff 第 5 节明确排除；它有自己的合批、突发绕过和减少动效分支，测试覆盖细（`alluviumStream.test.tsx:70-375`） |
| `ShimmerText` 的实现机制 | transform 抵消是真机问题的解法（`ShimmerText.tsx:3-16`）；只讨论周期和认领，不换写法 |
| 发送撤销的窗口长度和发送队列 | 属于对外发送的安全下限（A3），与动效无关 |
| 审批判定链、编辑参数、记住这类操作、拒绝理由 | `PendingApprovalPanel.tsx:23-34` 的「审批四维」，不是呈现层 |
| `BotAvatar` 表情引擎和 celebrate 时序 | 所有者确认过的头像设计（`TurnPresence.tsx:4-7`）；只加指示层 |
| `CollapsibleRegion` 机制 | 全仓统一原语，测试边界所有者已拍板（`collapsible.tsx:17-21`） |
| 审批牌堆的作答方式 | 聊天牌堆不加拖动、抛出、键盘作答；作答只经卡片按钮（A2、A4） |
| 工具卡输出区的滚动跟随（R2 段） | 与动效对齐无关，有专门的手势闸（`ToolTraceCard.tsx:264-308`） |
| `scrollAnchor.ts` | 管视口重挂后的位置恢复，与节奏无关 |
| 骨架 `animate-pulse` | 骨架是加载词汇之一，不是流光（R13） |

## 4. 建议的接入顺序

每项一个提交，可单独回退。每项之后都跑 `pnpm --dir frontend typecheck`、`pnpm --dir frontend lint`，再跑下面列出的测试（命令见共用说明第 6 节，前端测试一律带 `ELECTRON_RUN_AS_NODE=1`）。

| 顺序 | 内容 | 对应行 | 依赖 | 之后跑的测试 |
|---|---|---|---|---|
| 1 | 等值换令牌：`TurnPresence` 淡出时长、审批操作条缩放和时长、减少动效钩子统一 | 行 1、行 9、行 11 | 无 | `TurnPresence.test.tsx`、`cardShell.test.tsx`、`pending_approval_panel.test.tsx`、`approvalKeyboard.test.tsx` |
| 2 | 流光单点认领（三处 `ShimmerText` 调用方） | 行 3 | 1A 的认领钩子 | `TurnPresence.test.tsx`、`turn_presence_integration.test.tsx`、`ToolGroupCard.test.tsx`、`TurnProcessGroup.test.tsx`、`reasoning_duration.test.tsx` |
| 3 | `RollSwap` 合并为共享换句组件 | 行 6 | 1A 的换句组件；所有者定减少动效语义 | `ToolTraceCardBeui.test.tsx`、`ToolTraceCard.test.tsx` |
| 4 | 工具卡状态槽换 `StepIcon`（live、ok、error 三态） | 行 2 | 1A 的 `StepIcon` | `ToolTraceCardBeui.test.tsx`、`ToolTraceCard.test.tsx`、`cardRunFailures.test.tsx` |
| 5 | 计划卡步骤图标换 `StepIcon` | 行 8 | 同上 | `PlanCard.test.tsx`（两份） |
| 6 | 变值换令牌：牌堆换牌、时间线滑动、步骤入场 | 行 2、行 5、行 11 | 无 | `ApprovalDeck.test.tsx`、`TurnProcessGroup.test.tsx`（要改钉死的数值） |
| 7 | 时间线回合结束时的错开收起 | 行 4 | 1A 的错开工具 | `TurnProcessGroup.test.tsx`、`ToolGroupCard.test.tsx` |
| 8 | 审批牌堆补位和计数跳动（先修 key 重挂） | 行 5 | 1A 的计数组件 | `ApprovalDeck.test.tsx`、`approvalKeyboard.test.tsx`、`pending_approval_panel.test.tsx` |
| 9 | 回合头像行加指示层和文案换句 | 行 1 | 1A 的标记指示层；所有者定尺寸 | `TurnPresence.test.tsx`、`turn_presence_integration.test.tsx`、`background_run_presence.test.tsx`、`own_run_remount.test.tsx` |
| 10 | 发送撤销进度条（可选） | 行 10 | 所有者同意 | `SendApprovalCard.test.tsx` |
| 不排 | 追问建议错开 | 行 7 | 所有者看过对比后再定 | `action_bar_reveal.test.tsx` |

全部做完后按 handoff 第 5 节 C2 走三个表面，减少动效开启再走一遍。

## 5. 前后对比方案

建议在原型里加一个「主对话」场景（`mockup/scenes/chat/`，order 在 rhythm 和 reduced 之间）。每处对比左右两栏：左栏「现在」直接引用聊天侧的展示组件或照抄它的 class，右栏「改后」用共享组件；两栏各套一个 `LabMotionScope`，下方一个「同屏看减少动效」开关。需要 assistant-ui 运行时的组件（`ToolGroupCard`、`TurnProcessGroup`）不直接挂，用同样的 class 和 `ShimmerText`、`CollapsibleRegion` 拼静态版本，以免把聊天运行时拉进原型。

1. **一个回合里的流光。** 现在：头像行「正在全文搜索邮件…」、思考块「思考中」、工具分组头「正在使用工具…」三处同时扫光。改后：只有头像行在扫，另两处是静态文字；周期分别用 1.8 s 和 `shimmer` 令牌 1.6 s 线性各演一遍，请所有者选。演示：脚本驱动阶段从 thinking 到 calling-tool 再到 writing，两栏同步走。
2. **工具卡状态槽。** 现在：`Loader2` 转圈，完成时向上滚出、勾从下滚入。改后：`StepIcon` 从转环变形成勾，失败变成方块；「已拒绝」「已过期」两态两栏相同。演示：一列五张卡，依次切到五种结束状态，可单步。
3. **审批牌堆批掉一张。** 现在：被批的那张直接消失，牌堆重挂回到第一张，计数硬换。改后：剩下的牌用 `layout` 弹簧补位，计数跳动，当前位置保持。两栏都展示「批准」按钮出现后 400 ms 内点击无效。演示：三张审批卡，点批准、点下一项，重复。
4. **回合头像行。** 现在：28 px 头像只换表情，文案硬切，完成时庆祝 2.5 s 后淡出。改后：头像外加指示层（在看、在做、卡住、出错），文案上移换句；等待审批时只有圆点，没有文字。演示：八个阶段的按钮加「自动走一遍」，两栏并排；若所有者要改尺寸，再加一栏 32 px。
5. **时间线收起。** 现在：回合结束时整块一次折叠，组头换成「已完成 N 步 · 工具名」。改后：可见步骤按 40 ms 错开淡出，再折叠。演示：五步时间线跑完，两栏同时收起。

## 6. 发现但不属于动效对齐的问题

- 审批牌堆的 key 用第一张的序号（`AssistantParts.tsx:55`），第一张被批后牌堆整副重挂，当前位置回到第一张（读代码推断，未运行验证）。
- 视口的 `scroll-smooth` 没有减少动效分支（`thread.tsx:73`）。
- `ToolTraceCard` 运行中的 `animate-spin` 没有 `motion-reduce` 分支（`ToolTraceCard.tsx:136`），全局 CSS 只关了 `.spin > *`（`chat-motion.css:591`）。
- 折叠箭头有两套写法：`collapsible.tsx:38-42` 说全仓统一用 `ChevronDown` 加 `-rotate-90`，`TurnProcessGroup`、`ToolGroupCard`、思考块仍用 `ChevronRight` 加 `rotate-90`、`duration-fast`。
- 多处注释引用 `docs/motion-gsap.md` 和 `DESIGN.md`（例如 `RollSwap.tsx:1-8`、`ToolTraceCard.tsx:361`），这两个文件不在 git 里，引用无法核对。
- `ToolGroupCard.tsx:6` 的注释里混进了一个俄文词「детали」。
