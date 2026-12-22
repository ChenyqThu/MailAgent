# 任务：功能清单

源码根目录：`frontend/src/shared/`。
格式：`- [区域] 名称原文｜控件类型｜做什么、选项｜出现条件｜快捷键｜文件`。没有的项写「无」。
「原型同名」指名称在 `frontend/mockups/design-system` 或 `frontend/mockups/assistant` 里能找到。

页面分两栏：左边是所有事项的任务列表，右边是选中那一条的详情。窗口不超过 880 像素时只显示一栏。事项功能关闭时这一页不显示内容。

## 1. 列表顶部

- 待人工对 [新建] 写一件事，回车交给助手｜单行输入｜加进收集箱；选「我来做」时占位改为「写一件事，回车加上」；没写完的字会保留；写入期间列表里先出现一行「正在添加…」，失败提示「没有加上」并把字放回｜一直显示｜`A` 聚焦，`↩` 添加，`Esc` 离开｜components/tasks/TaskAddInput.tsx；components/tasks/useQuickAdd.ts
- 原型同名 [新建] 交给助手 / 我来做｜文字按钮，悬停「换谁来做」｜在两种之间切换，记住上次的选择｜助手功能开启｜无｜components/tasks/TaskAddInput.tsx
- 原型同名 [筛选] 全部 / 我的 / 助手的｜分段切换｜按任务归谁做筛选｜一直显示｜无｜components/tasks/TaskListPane.tsx
- 待人工对 [分组] 按状态、按事项、按来源｜菜单按钮｜打开分组菜单，按钮上写当前方式｜一直显示｜无｜components/tasks/TaskListPane.tsx
- 原型同名 [分组·菜单] 按状态 / 按事项 / 按来源｜单选菜单项｜换分组方式；「已完成」不管怎么分都在最后一组｜菜单打开｜无｜components/tasks/TaskListPane.tsx；components/tasks/taskRows.ts
- 原型同名 [分组·菜单] 多选｜菜单项｜进入多选｜能移动的任务多于一条，且不在多选中，否则禁用｜无｜components/tasks/TaskListPane.tsx

## 2. 列表

- 原型同名 [组头] 需要我 / 正在做 / 接下来 / 等别人 / 稍后 / 已完成｜可开合的标题 + 计数｜展开或收起这一组；「已完成」默认收起，助手刚做完的仍露在外面｜按状态分组，组里有内容｜无｜components/tasks/TaskGroupHead.tsx；components/tasks/taskRows.ts
- 待人工对 [组头] 事项名｜文字链接 + 计数｜打开事项；收集箱排第一，没有事项的写「还没归到事项」｜按事项分组｜无｜components/tasks/TaskGroupHead.tsx；components/tasks/MatterLink.tsx
- 待人工对 [组头] 折叠或展开该分组｜图标按钮｜展开或收起这一组｜按事项分组｜无｜components/tasks/TaskGroupHead.tsx
- 原型同名 [组头] 邮件 / Teams / 日程 / 自己写的 / 其他｜可开合的标题 + 计数｜展开或收起这一组｜按来源分组｜无｜components/tasks/TaskGroupHead.tsx
- 原型同名 [任务行] 做完：{title}｜勾选框｜标成做完或改回没做完；勾选后先划掉、留在原位一小会儿｜行动项。阻塞和待解问题只有圆点，没有勾选框｜无｜components/matters/detail/MatterTaskRow.tsx
- 待人工对 [任务行] 标题｜按钮｜选中并在右边打开详情；阻塞和待解问题前面写明类型｜每行｜`↩`｜components/matters/detail/MatterTaskRow.tsx
- 待人工对 [任务行] 第二行｜文字信息｜「{事项名} · {来源} · {状况}」。状况取：待开始、进行中、等前面的任务、等待中、受阻、等 {name}、助手在做或现在这一步、排队中、等你回答、已交提案、助手等你决定、回信写好了、执行失败 · {原因}、正在停下、助手做完了、已取消｜每行｜无｜components/tasks/TaskListRowView.tsx；components/matters/detail/MatterTaskRow.tsx
- 原型同名 [任务行] 去看提案｜行内按钮｜打开审阅窗口｜已交提案，但不在决策队列里｜无｜components/matters/detail/MatterTaskRow.tsx
- 原型同名 [任务行] 撤销｜行内按钮｜撤掉助手做完的这一条，写进来的结果一起撤销｜助手做完的任务｜无｜components/matters/detail/MatterTaskRow.tsx；components/matters/detail/useUndoTaskResult.ts
- 待人工对 [任务行] 到期或等了多久｜文字信息｜近的到期日，逾期用警示色；没有到期日时，「需要我」组写等了多久｜有到期日，或在「需要我」组｜无｜components/matters/detail/MatterTaskRow.tsx
- 待人工对 [任务行] 谁在做｜小头像，悬停有说明｜「你来做」「交给助手」「助手在做」「助手等你决定」或「等 {name}」｜每行｜无｜components/matters/detail/MatterTaskRow.tsx
- 待人工对 [决策行] 单独成行的决定｜列表行｜没有对应任务的决策卡：建议、提醒、关闭确认、整理提议。图标、标题、事项名、来源、等了多久｜决策队列里有｜`↩`｜components/tasks/TaskListRowView.tsx；components/tasks/PlainTaskRow.tsx
- 待人工对 [稍后行] 放到稍后的建议｜列表行｜钟表图标、标题、事项名、来源、什么时候再提｜有放到稍后的建议｜`↩`｜components/tasks/TaskListRowView.tsx；components/tasks/PlainTaskRow.tsx
- 待人工对 [列表底] 没做完的任务太多，这里只列出一部分。｜文字信息｜说明列表不完整｜后端只返回一部分｜无｜components/tasks/TasksBoard.tsx

## 3. 任务行菜单

右键、行上「更多」按钮、`⇧F10` 打开的是同一个菜单。

- 原型同名 [行] 更多｜图标按钮（三点）｜打开菜单｜指着或聚焦这一行，且不在多选中｜无｜components/matters/detail/MatterTaskRow.tsx
- 待人工对 [行菜单] 移到事项…｜菜单项｜打开选事项的浮层｜不能移时禁用并写原因：助手正在做、助手在等你回答、有改动等你审、阻塞和待解问题不能单独移走｜无｜components/matters/detail/taskMenuItems.ts
- 待人工对 [行菜单] 选择多个任务｜菜单项｜进入多选，并选中这一条｜有能移动的任务｜无｜components/matters/detail/taskMenuItems.ts
- 待人工对 [行菜单] 标为完成 / 改回没做完｜菜单项｜同勾选框｜行动项｜无｜components/matters/detail/taskMenuItems.ts
- 原型同名 [行菜单] 编辑标题｜菜单项｜在行内改标题｜一直有｜`↩` 保存，`Esc` 取消｜components/matters/detail/taskMenuItems.ts；components/matters/detail/MatterTaskRow.tsx
- 原型同名 [行菜单] 删除条目｜菜单项（警示色）｜删除这条任务，可撤销｜一直有｜无｜components/matters/detail/taskMenuItems.ts

## 4. 多选、拖动和移到事项

- 待人工对 [多选] 选中一行｜点行｜选中或取消；`⌘` 点一行直接进入多选，`⇧` 点延伸；不能移的行变淡并写原因｜多选中，或按着 `⌘`、`⇧`｜无｜components/matters/detail/MatterTaskRow.tsx
- 原型同名 [多选条] 选了 {count} 件｜文字信息｜选中的数量｜多选中｜无｜components/matters/detail/TaskSelectionBar.tsx
- 待人工对 [多选条] 移到事项…｜按钮（有等待态）｜打开选事项的浮层｜一件没选时禁用｜无｜components/matters/detail/TaskSelectionBar.tsx
- 原型同名 [多选条] 取消｜按钮｜退出多选｜多选中｜无｜components/matters/detail/TaskSelectionBar.tsx
- 待人工对 [拖动] 拖到另一个事项｜拖动手势｜把任务移到放下的那个事项；多选时一起移｜按事项分组｜无｜components/tasks/TasksBoard.tsx；components/tasks/taskDrop.ts
- 原型同名 [移到事项] 归到哪个事项｜搜索输入框｜按名字找事项；候选读不出来时有错误说明和重试｜浮层打开｜`↑` `↓` 选，`↩` 确认，`Esc` 退一层｜components/matters/move/MatterMovePicker.tsx
- 原型同名 [移到事项] 收集箱｜列表项｜移到收集箱｜任务不在收集箱里｜无｜components/matters/move/MatterMovePicker.tsx
- 待人工对 [移到事项] 事项名｜列表项｜移到这个事项；已完成和已取消的不列出｜有候选｜无｜components/matters/move/MatterMovePicker.tsx
- 原型同名 [移到事项] 新建事项 / 新建「{title}」｜列表项｜没有输入时先进入取名，预填任务标题；有输入时直接用它建事项并移过去｜一直有｜`↩`｜components/matters/move/MatterMovePicker.tsx
- 原型同名 [移到事项] 新事项的名字｜输入框｜给新事项取名｜点「新建事项」后｜`↩` 新建，`Esc` 退回｜components/matters/move/MatterMovePicker.tsx

## 5. 详情

- 原型同名 [详情] 返回列表｜图标按钮｜回到列表｜窗口不超过 880 像素｜`Esc`｜components/tasks/TaskPane.tsx
- 待人工对 [详情] 标题｜文字，点击可改｜进入编辑，保存或取消｜每条任务｜`↩` 保存，`Esc` 取消｜components/tasks/TaskDetail.tsx
- 待人工对 [详情] 来源｜图标 + 文字，资料还在时是链接｜邮件、Teams、日程、自己写的、其他；链接打开那份资料｜每条任务｜无｜components/tasks/TaskDetail.tsx；components/tasks/TaskSourceLabel.tsx
- 待人工对 [详情] 所属事项｜文字链接｜打开事项并展开这一条｜每条任务｜无｜components/tasks/MatterLink.tsx
- 待人工对 [详情] 助手来做 / 我来做｜头像 + 文字｜说明现在谁在做｜每条任务｜无｜components/tasks/TaskDetail.tsx
- 原型同名 [详情] 在等 {name}，{count} 天了｜文字信息｜不满一天时写「等 {name}」｜在等一个有名字的人，且助手没在做｜无｜components/tasks/TaskDetail.tsx
- 待人工对 [详情] 写一封催的｜按钮｜打开这件事项的对话，请助手写一封催促的草稿，不发送｜同上，且助手功能开启｜无｜components/tasks/TaskDetail.tsx
- 原型同名 [详情] 和它说一句｜单行输入，固定在底部｜把话发到这件事项的对话里并带上这条任务，对话在右侧打开；没发的字会保留｜助手功能开启｜`↩` 发送，`Esc` 离开｜components/tasks/TaskSayBox.tsx；components/tasks/sayToAssistant.ts
- 待人工对 [详情] 发给助手｜图标按钮｜同上｜没有写字时禁用｜`↩`｜components/tasks/TaskSayBox.tsx

### 5.1 等你决定

选项、文案和今日页的牌堆相同，见[今日清单 3.4](today.md)，但「处理提醒」「确认关闭」「发送草稿」「开始建议」没有「去事项页」。这里只列不同的地方。

- 待人工对 [决定] 选项按钮｜一排按钮，推荐项为实色｜执行选项；悬停写「按 {key}」｜有等你决定的内容｜`1` 到 `9`，`↩` 选推荐项｜components/matters/assistant/MatterDecision.tsx
- 原型同名 [决定] 放一边｜文字按钮｜先不处理｜卡片自己没有「稍后」或「改期」｜`S`｜components/matters/assistant/MatterDecision.tsx
- 原型同名 [决定] 改一下｜文字按钮｜把写好的回信变成可编辑｜有写好的回信｜`E`，`Esc` 退出｜components/matters/assistant/MatterDecision.tsx；components/matters/assistant/MatterReplyDraft.tsx
- 待人工对 [决定] 自由输入｜单行输入，占位「或者写一句给助手的话，回车交给助手」｜把写的话作为回答｜「回答问题」｜`↩`｜components/matters/assistant/MatterDecision.tsx
- 原型同名 [决定] 逐项看｜文字按钮｜在任务页上打开审阅窗口，不跳到事项页｜助手提议了修改｜数字键｜decisions/toDecisionCard.ts；components/tasks/TaskReview.tsx
- 原型同名 [决定] 撤销｜文字按钮｜答完后换成一句结果和撤销｜撤销时间内｜`Z`｜components/matters/assistant/MatterDecision.tsx
- 待人工对 [审阅窗口] 逐项审阅｜对话框｜和事项页是同一个，细项见[事项清单](matters.md)｜点「逐项看」或「去看提案」｜无｜components/tasks/TaskReview.tsx

### 5.2 步骤

- 原型同名 [步骤] 步骤｜小标题｜下面是这一轮的目标和每一步的状态｜助手做过这条任务，且读得到步骤｜无｜components/tasks/TaskDetail.tsx；components/matters/detail/MatterTaskSteps.tsx
- 待人工对 [步骤] {count} 次工具调用｜可开合的按钮｜展开或收起这一步用过的工具｜步骤有工具调用｜无｜agent-activity/ActivityStepList.tsx
- 待人工对 [步骤] 展开步骤 / 收起步骤｜可开合的按钮｜跑完后步骤收成一行总结，可以再展开｜这一轮已经停下，且有总结｜无｜agent-activity/ActivityStepList.tsx
- 原型同名 [结束说明] 这一轮没有完成：{reason}。｜文字信息｜另有：已停下；花到上限；今天的任务预算用完；超过 30 分钟被截断；中断后结果不确定；没有开始｜这一轮没有正常结束｜无｜components/matters/assistant/DispatchEndNotice.tsx
- 原型同名 [结束说明] 重试 / 继续 / 重新开始｜按钮（有等待态）｜接着做这一轮；今天的预算用完时禁用，并写「明天 0 点后可以继续」｜后端说可以继续｜无｜components/matters/assistant/DispatchEndNotice.tsx
- 原型同名 [结束说明] 再给 {step}，继续｜按钮｜加一份预算再继续｜花到了每个任务的上限｜无｜components/matters/assistant/DispatchEndNotice.tsx
- 原型同名 [结束说明] 确认过了，继续｜按钮｜确认已看过记录，再继续｜结果不确定｜无｜components/matters/assistant/DispatchEndNotice.tsx
- 原型同名 [结束说明] 查看记录｜按钮｜打开这一轮的会话记录；找不到时禁用并写「没有找到这一轮的执行记录」｜失败或结果不确定｜无｜components/matters/assistant/DispatchEndNotice.tsx
- 原型同名 [结束说明] 去设置｜按钮｜打开设置的「事项」页｜今天的任务预算用完｜无｜components/matters/assistant/DispatchEndNotice.tsx

### 5.3 说明、事实和前置任务

- 待人工对 [说明] 补充说明｜文字｜外文可以翻译｜写过说明｜无｜components/matters/detail/MatterTaskBody.tsx
- 原型同名 [说明] 补充说明｜多行输入，带「取消」「保存」｜改说明；没保存的字会保留｜点「加说明」或「改说明」后｜`⌘↩` 保存；`Esc` 没改过时关闭，改过时只离开输入框｜components/matters/detail/MatterTaskBody.tsx
- 待人工对 [清单] 清单项｜只读列表｜做完的划掉｜任务带清单｜无｜components/matters/detail/MatterTaskBody.tsx
- 待人工对 [事实] 状态和时间｜文字信息｜进行中；「截止 {date}」；「{time}完成」；「前置任务已完成，可以开始」；「助手加的」「助手建议」「快速添加」｜各自有内容时｜无｜components/matters/detail/MatterTaskBody.tsx
- 待人工对 [事实] 结果已经写进这条任务　撤销｜文字 + 文字按钮｜撤销助手写进来的结果；后来改过的部分不动｜结果还能撤销｜无｜components/matters/detail/MatterTaskBody.tsx；components/matters/detail/useUndoTaskResult.ts
- 待人工对 [事实] 撤销添加｜文字按钮｜把助手自己加的任务去掉｜助手没有先问就加的任务，且没有结束｜无｜components/matters/detail/MatterTaskBody.tsx；components/matters/detail/useUndoAssistantTask.ts
- 原型同名 [前置任务] 前置任务 · {count}｜可开合的按钮｜列出前置任务和各自的状态：未完成、已完成、已取消｜有前置任务｜无｜components/matters/deps/ItemDepsSection.tsx
- 待人工对 [前置任务] 解除前置任务：{title}｜图标按钮｜去掉这一条；失败提示「没能解除前置任务」｜展开时每行一个｜无｜components/matters/deps/ItemDepsSection.tsx
- 待人工对 [前置任务] 选择一个前置任务｜一组候选按钮，带「收起候选」｜从同一事项的行动项里选；没有时写「没有可添加的行动项」；到上限时写「一条行动项最多 {count} 个前置任务」｜点「加前置任务」后｜无｜components/matters/deps/ItemDepsSection.tsx

### 5.4 执行历史

- 原型同名 [执行历史] 执行历史 {count} 次｜可开合的按钮｜每一轮的状态、第几轮、时间、谁做的、失败原因｜交给过助手｜无｜components/matters/detail/TaskHistory.tsx
- 原型同名 [执行历史] 看这一轮｜文字按钮｜打开这一轮的会话记录｜这一轮有会话｜无｜components/matters/detail/TaskHistory.tsx
- 待人工对 [执行历史] 各轮的对话没有加载出来，暂时打不开　重新加载｜文字 + 按钮｜重新读取｜会话读取失败｜无｜components/matters/detail/TaskHistory.tsx

### 5.5 操作行

- 待人工对 [操作] 交给助手 / 重新交给助手｜文字按钮｜展开「由谁来做」「怎么做」｜行动项，没有结束，也没有在做的一轮；被前置任务挡住时禁用并写原因｜无｜components/matters/detail/MatterTaskBody.tsx；components/matters/detail/TaskHandoffPanel.tsx
- 原型同名 [操作] 停下｜文字按钮｜让助手停下，可撤销｜排队中或执行中｜无｜components/matters/detail/useTaskHandoff.ts
- 原型同名 [操作] 我来做｜文字按钮｜收回来自己做｜归助手，且没有在排队或执行；等我回答或审阅时也有｜无｜components/matters/detail/useTaskHandoff.ts
- 原型同名 [操作] 编辑标题｜文字按钮｜同点标题｜一直有｜无｜components/matters/detail/MatterTaskBody.tsx
- 待人工对 [操作] 加说明 / 改说明｜文字按钮｜打开说明输入框｜没在编辑说明｜无｜components/matters/detail/MatterTaskBody.tsx
- 待人工对 [操作] 加前置任务｜文字按钮｜展开候选｜行动项，且没到上限｜无｜components/matters/detail/MatterTaskBody.tsx
- 待人工对 [操作] 移到事项…｜文字按钮｜同行菜单｜不能移时禁用，悬停写原因｜无｜components/matters/detail/MatterTaskBody.tsx
- 原型同名 [操作] 删除条目｜文字按钮｜删除，可撤销｜一直有｜无｜components/matters/detail/MatterTaskBody.tsx
- 原型同名 [操作] 更多｜图标按钮（三点）｜放不下的操作收进这个菜单｜宽度不够，或上面有等你决定的内容｜无｜components/matters/detail/TaskActions.tsx
- 待人工对 [交给助手] 由谁来做｜下拉选择｜内置助手或自定义智能体｜点「交给助手」后｜无｜components/matters/detail/TaskHandoffPanel.tsx
- 原型同名 [交给助手] 怎么做｜下拉选择｜「只提案（我来采纳）」「自动采纳」，各有一句说明；没选过时按助手设置｜同上｜无｜components/matters/detail/TaskHandoffPanel.tsx
- 原型同名 [交给助手] 交给助手 / 取消｜两个按钮｜确认或收起｜同上｜`Esc` 收起｜components/matters/detail/TaskHandoffPanel.tsx

### 5.6 稍后的建议

- 原型同名 [稍后] 放到 {time} 再提｜文字信息｜下面写理由和下一步｜选中「稍后」里的一条｜无｜components/tasks/TaskLaterDetail.tsx
- 原型同名 [稍后] 交给助手 / 我来做 / 不需要｜三个按钮（有等待态）｜现在就处理；前两个完成后可撤销，提示「已交给助手：{title}」或「已加到清单：{title}」｜同上；助手功能关闭时没有「交给助手」｜无｜components/tasks/TaskLaterDetail.tsx
- 待人工对 [稍后] 归成一个事项｜按钮｜按整理提议建事项｜整理类建议｜无｜components/tasks/TaskLaterDetail.tsx

## 6. 右侧对话

- 待人工对 [对话] 事项对话｜右侧栏，窄窗口里浮在详情上面｜带着这条任务说话；离开这一页时恢复原来的开合。细项见 [AI 对话清单](chats.md)｜说了一句，或打开对话后｜`Esc` 关闭浮着的对话｜components/tasks/TasksLayout.tsx

## 7. 空、加载和出错

- 原型同名 [空] 还没有任务｜空状态｜说明「新邮件、Teams 和日程里要做的事会出现在这里，也可以在左上角的输入框里写一件。」｜一条都没有｜无｜components/tasks/TasksBoard.tsx
- 待人工对 [空] 没有归你做的任务 / 没有交给助手的任务｜文字信息｜筛选后没有内容｜筛选后为空｜无｜components/tasks/TasksBoard.tsx
- 待人工对 [加载] 列表骨架、详情骨架｜占位｜首次读取｜加载中｜无｜components/tasks/TaskListPane.tsx；components/tasks/TasksBoard.tsx
- 待人工对 [出错] 任务没加载出来　重新加载｜整页错误 + 按钮｜重新读取｜读取失败且没有旧数据｜无｜components/tasks/TasksPage.tsx
- 待人工对 [出错] 数据可能过期｜提示条 + 按钮｜沿用旧列表，写上次读到的时间｜读取失败但有旧数据｜无｜components/tasks/TasksPage.tsx
- 待人工对 [出错] 需要你决定的事没有加载出来　重新加载｜提示行 + 按钮｜只重读决策队列，列表照常｜决策队列失败｜无｜components/tasks/TasksBoard.tsx
- 原型同名 [出错] 事项页没有加载出来　重新加载｜整页错误 + 按钮｜重新读取功能开关｜开关读取失败｜无｜components/tasks/TasksPage.tsx
- 待人工对 [出错] 找不到这条任务｜浮出提示｜「可能已经删掉，或者它的事项已经归档。」｜从别的页面点名打开，但任务不在｜无｜components/tasks/TasksBoard.tsx

## 8. 命令面板和快捷键

- 待人工对 [命令] 写一件新任务｜命令｜聚焦输入框，列表收起时先展开｜任务页｜`A`｜components/tasks/TasksBoard.tsx
- 待人工对 [快捷键] 下一条任务 / 上一条任务｜快捷键｜换一条；焦点在详情里时方向键用来滚动｜任务页｜`J` 或 `↓` / `K` 或 `↑`｜components/tasks/taskKeys.ts
- 待人工对 [快捷键] 进入任务详情｜快捷键｜焦点移到详情；有等你决定的内容时先到决定｜焦点在行上，或不在任何控件上｜`↩`｜components/tasks/taskKeys.ts
- 待人工对 [快捷键] 撤销刚做的决定｜快捷键｜撤销时间内有效｜刚答过｜`Z`｜components/tasks/taskKeys.ts
- 待人工对 [快捷键] 退一层｜快捷键｜依次：浮着的对话、详情、列表里的焦点｜任务页｜`Esc`｜components/tasks/TasksBoard.tsx

## 9. 从别处进来

- 原型同名 [入口] 任务｜主导航按钮｜打开任务页，回来时保留筛选、分组、选中和滚动位置｜事项功能开启｜无｜navigation/registry.ts；components/tasks/tasksStore.ts
- 待人工对 [入口] 指定一条任务｜链接｜从今日页的「正在做」「已替你做的」点进来，直接打开那一条，被筛掉时先切回「全部」｜带任务编号｜无｜components/tasks/TasksLayout.tsx；components/tasks/TasksBoard.tsx
