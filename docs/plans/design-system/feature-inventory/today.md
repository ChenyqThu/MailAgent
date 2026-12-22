# 今日：功能清单

源码根目录：`frontend/src/shared/`。
格式：`- [区域] 名称原文｜控件类型｜做什么、选项｜出现条件｜快捷键｜文件`。没有的项写「无」。
「原型同名」指名称在 `frontend/mockups/design-system` 或 `frontend/mockups/assistant` 里能找到。

页面是单栏，自上而下：页首、提示行、需要我、待回复、正在做、已替你做的、接下来。除了「需要我」，没有内容的节不出现。没有次级导航和右侧时间线。

## 1. 页首

- 待人工对 [页首] 助手头像｜图形｜有事等着时 56 像素，否则 48 像素；助手在做事时是忙碌的样子，有事等着时带圆点，都没有时是打盹的表情（用上传图片作头像时不换表情）｜一直显示｜无｜components/today/TodayHeader.tsx
- 待人工对 [页首] 日期｜文字信息｜月、日、星期，例如「3月18日周三」｜一直显示｜无｜components/today/TodaySurface.tsx
- 待人工对 [页首] 准备好了 {ready} 件，{asks} 件等你决定｜标题｜另有「准备好了 {count} 件」「{count} 件等你决定」「没有要你决定的，{count} 条等你回复」「没有要你处理的」；加载中或决策队列没读出来时写「今天」｜一直显示｜无｜components/today/TodaySurface.tsx；components/today/useDeckCount.ts
- 原型同名 [页首] 从{since} 起，看了 {what}｜副标题｜列出邮件封数、Teams 会话数和今天的会；没有新消息时改用「从{since} 起没有新消息」一类的句子；没有要决定的事而助手还在做时，前面加「{name} 还在做 {count} 件。」；加载中「正在汇总…」；全部失败「部分内容没有加载出来」；读不出来「助手看过什么没有读出来」｜一直显示｜无｜components/today/TodaySurface.tsx；components/today/todayLooked.ts
- 原型同名 [页首] 看了什么｜文字按钮，带箭头｜展开或收起下面的明细｜内容已加载｜无｜components/today/TodayHeader.tsx
- 待人工对 [看了什么] 邮件、Teams、日程三行｜文字信息｜邮件和 Teams：「{n} 件成了任务」「{n} 件归进事项」「其余 {n} 件不用管」「{count} 件都不用管」「没有新的」；日程：「{left} 场都还没开完」「{ended} 场开完了，还剩 {left} 场」「{ended} 场都开完了」「今天没有会」；读不出来「没有读出来」｜展开时｜无｜components/today/assistant/TodayLooked.tsx；components/today/todayLooked.ts
- 原型同名 [看了什么] 今天的简报｜小标题｜展开后把简报标记为已看｜展开，且今天有简报｜无｜components/today/assistant/TodayLooked.tsx
- 原型同名 [看了什么] 需要我 {waiting} 件 · 助手建议 {suggestions} 条 · 今天到期 {due} 件｜文字信息｜三项计数｜同上｜无｜components/today/assistant/TodayLooked.tsx
- 原型同名 [看了什么] 另有 {count} 件提醒没有单独通知，已并入｜文字信息｜说明并入的提醒数｜并入数大于 0｜无｜components/today/assistant/TodayLooked.tsx
- 待人工对 [看了什么] 重点条目｜列表，最多 3 行｜类型图标（助手建议、需要我、今天到期）、标题、副行「事项名 · 下一步：{step}」｜简报里有重点｜无｜components/today/assistant/TodayLooked.tsx
- 原型同名 [看了什么] 打开｜行内按钮｜「今天到期」打开对应事项；另外两类把那张决策卡提到牌堆最前并聚焦；卡已不在时提示「这条已经处理或放到了稍后」｜每行一个｜无｜components/today/assistant/TodayLooked.tsx

## 2. 提示行

- 原型同名 [补课提示] 离开期间的 {count} 件新事｜提示条｜离开一段时间再回来时出现｜后端给出 catch_up｜无｜components/today/assistant/CatchUpNote.tsx
- 原型同名 [补课提示] 逐张看｜按钮｜焦点移到牌堆，不标记已看｜同上｜无｜components/today/assistant/CatchUpNote.tsx
- 原型同名 [补课提示] 知道了｜按钮（提交中有等待态）｜标记为已看，提示消失；失败提示「没能标记为已看」｜同上｜无｜components/today/assistant/CatchUpNote.tsx
- 待人工对 [助手状态] 助手主动功能已暂停｜提示条｜暂停时只写这一句，不写下面两句｜主动功能处于暂停｜无｜components/today/assistant/TodayNotices.tsx
- 原型同名 [助手状态] 今天的主动预算已用完（{limit}），{count} 条消息明天继续｜提示条｜预算用完提示｜预算被拦住｜无｜components/today/assistant/TodayNotices.tsx
- 原型同名 [助手状态] 分诊失败 {count} 次，稍后重试｜提示条，后面可带错误代码｜分诊失败提示｜今天有失败｜无｜components/today/assistant/TodayNotices.tsx
- 原型同名 [助手状态] 去设置｜按钮｜打开设置的「事项」页｜有以上三种提示之一｜无｜components/today/assistant/TodayNotices.tsx

## 3. 需要我

### 3.1 节头和快速添加

- 原型同名 [节头] 需要我｜节标题｜没有内容也显示｜一直显示｜无｜components/today/TodaySurface.tsx；components/today/TodaySection.tsx
- 原型同名 [节头] 已处理 {handled} · 还剩 {count}｜文字信息｜这次处理了几件｜处理过至少一件，且牌堆里还有｜无｜components/today/workbench/TodayNeedsMe.tsx；decisions/deckText.ts
- 待人工对 [节头] 操作反馈｜滚动换行的文字｜见 3.5｜刚有操作时｜无｜components/today/workbench/TodayNeedsMe.tsx
- 原型同名 [节头] 没加载出来｜警示标签｜说明这一节读取失败，五节通用｜这一节读取失败｜无｜components/today/TodaySection.tsx
- 原型同名 [节头] 快速添加｜按钮（带加号，可开合）｜展开或收起快速添加面板，展开后焦点进输入框｜一直显示｜无｜components/today/assistant/QuickAddButton.tsx
- 待人工对 [快速添加] 要添加的事｜多行输入，3 行高，最多 4000 字｜占位「一行一件事，或者直接写一段话」；提交中只读｜面板展开｜`⌘↩` 提交；`Esc` 关闭面板并把焦点还给按钮｜components/today/assistant/QuickAddPanel.tsx
- 原型同名 [快速添加] 拆成任务｜按钮，等待时「正在拆分」｜把文字交给助手拆成多件事；失败提示「没能拆成任务，写好的内容还在」｜输入为空时禁用｜`⌘↩`｜components/today/assistant/QuickAddPanel.tsx
- 待人工对 [拆分结果] 助手没能拆分，已按行拆开｜提示文字｜说明退回到按行拆分｜助手拆分失败｜无｜components/today/assistant/QuickAddResult.tsx
- 原型同名 [拆分结果] 没有拆出要做的事｜空状态文字｜没有结果｜结果为空｜无｜components/today/assistant/QuickAddResult.tsx
- 待人工对 [拆分结果] 结果行｜列表行｜标题；副行是所属事项名，或「新事项：{title}」｜每件事一行｜无｜components/today/assistant/QuickAddResult.tsx
- 原型同名 [拆分结果] 我来做 / 交给助手｜行内按钮，有等待态，完成后变「已开始」并禁用｜按助手推荐的负责人开始这一件；失败提示「没能开始这一件」｜每行一个，只显示推荐的那一种｜无｜components/today/assistant/QuickAddResult.tsx
- 原型同名 [拆分结果] 全部开始｜按钮（有等待态）｜逐件开始；提示「已开始 {count} 件」或「已开始 {ok} 件，{failed} 件没能开始」｜有结果；全部开始后禁用｜无｜components/today/assistant/QuickAddResult.tsx
- 原型同名 [拆分结果] 完成｜按钮｜关闭快速添加面板｜提交过一次｜无｜components/today/assistant/QuickAddResult.tsx

### 3.2 牌堆外框

- 待人工对 [牌堆] 叠放的卡片｜可拖动的卡片堆，最前一张可操作，后面几张露边｜翻到下一张、上一张｜有卡｜`J` 下一张，`K` 上一张｜decisions/DecisionDeck.tsx
- 待人工对 [牌堆] 向右拖｜拖动手势｜等于执行推荐项；松手前显示选项名和说明：「松手即作答，Z 可撤销」「松手即打开，不会作答」「松手后重新获取这张卡」「再拖远一点」｜最前的卡有推荐项，且不是「发送」｜`↩` 等效｜decisions/DecisionDeck.tsx
- 待人工对 [牌堆] 向左拖｜拖动手势｜等于放一边（建议卡等于「稍后」，提醒卡等于「改期」）；说明「松手即放一边，Z 可撤销」「再拖远一点」｜最前的卡｜`S` 等效｜decisions/DecisionDeck.tsx
- 待人工对 [牌堆底] 切换 · 拖动牌面：向右{作答、打开或重试}，向左放一边｜提示文字，带 J K 键帽｜不能向右拖时改为「切换 · 拖动牌面：向左放一边」｜有卡｜无｜decisions/DecisionDeck.tsx
- 原型同名 [牌堆底] 后面还有 {count} 张｜文字信息｜最前一张之外的数量｜不止一张卡｜无｜decisions/DecisionDeck.tsx
- 原型同名 [牌堆空] 没有事情在等｜空状态｜副文案「新的决策卡会出现在这里」或「今天已处理 {handled} 件，新的决策卡会出现在这里」｜牌堆为空｜无｜decisions/DecisionDeck.tsx

### 3.3 卡片共有部分

- 待人工对 [卡片] 类型标签｜图标 + 文字｜审阅改动、处理提醒、回答问题、批准动作、开始建议、发送草稿、确认关闭｜每张卡｜无｜decisions/DecisionCardView.tsx
- 待人工对 [卡片] 来源行｜文字信息｜「事项名 · 来源说明 · 等了多久」。来源说明取：助手提议的修改、事项提醒、行动项在等回答、智能体运行在等批准、对话在等批准、助手建议 · 来自邮件、助手建议 · 来自 Teams 消息、助手建议 · 来自会议、助手建议 · 整理收集箱、快速添加、助手提议关闭、助手写好了回信｜每张卡｜无｜decisions/DecisionCardView.tsx；decisions/toDecisionCard.ts
- 待人工对 [卡片] 标题｜文字信息｜见各类卡｜每张卡｜无｜decisions/DecisionCardView.tsx
- 待人工对 [卡片] 说明行｜文字信息，一到多行｜见各类卡｜有内容｜无｜decisions/DecisionCardView.tsx
- 待人工对 [卡片] 推荐项｜主按钮，带「推荐」角标和 `↩` 键帽｜执行推荐选项｜卡有推荐项｜`↩`｜decisions/DecisionCardView.tsx
- 待人工对 [卡片] 其余选项｜按钮，带数字键帽｜执行第 n 个选项｜有其余选项｜`1` 到 `9`｜decisions/DecisionCardView.tsx
- 原型同名 [卡片] 改一下｜文字按钮｜「回答问题」卡把焦点移到自由输入框；「发送草稿」卡把草稿正文变成可编辑｜这两类卡｜`E`｜decisions/DecisionCardView.tsx
- 原型同名 [卡片] 放一边｜文字按钮｜先不处理：建议卡记为「稍后」；提醒卡推迟 3 天；其余只在本次把卡移走｜每张卡｜`S`｜decisions/DecisionCardView.tsx；components/matters/decisions/decisionActions.ts
- 待人工对 [卡片] 自由输入｜单行输入，占位「或者写一句给助手的话，回车交给助手」｜把写的话作为回答交给助手，最多 4000 字；超出提示「回答超过 4000 字，没有发出」｜「回答问题」卡｜`↩` 提交，`Esc` 退出｜decisions/DecisionCardView.tsx

### 3.4 各类卡片

「去事项页」一类的按钮排在选项最后，数字键随位置变。

- 待人工对 [审阅改动] 标题和说明｜文字信息｜标题是提案摘要，没有时「助手提议了一份修改，等待审阅」；说明是事项名和「{count} 项变更 · 置信度 {percent}%」｜kind 为 review｜无｜decisions/toDecisionCard.ts
- 原型同名 [审阅改动] 接受｜推荐按钮｜接受整份提案｜可作答｜`↩` 或 `1`｜decisions/toDecisionCard.ts
- 原型同名 [审阅改动] 不采纳｜按钮｜拒绝整份提案｜可作答｜`2`｜decisions/toDecisionCard.ts
- 原型同名 [审阅改动] 去事项页逐项看｜按钮｜打开事项并直接打开这份提案的审阅窗口｜一直有｜`3`｜decisions/toDecisionCard.ts
- 待人工对 [处理提醒] 标题和说明｜文字信息｜事项名（没有时「事项提醒」）；原因文案见事项清单的「需关注信号」｜kind 为 reminder｜无｜decisions/toDecisionCard.ts
- 原型同名 [处理提醒] 处理完了｜按钮｜把提醒标为已解决｜可作答｜`1`｜decisions/toDecisionCard.ts
- 原型同名 [处理提醒] 改期｜按钮｜推迟 3 天｜可作答｜`2` 或 `S`｜decisions/toDecisionCard.ts
- 原型同名 [处理提醒] 忽略｜按钮｜忽略这条提醒｜可作答｜`3`｜decisions/toDecisionCard.ts
- 原型同名 [处理提醒] 去事项页｜按钮｜打开事项｜一直有｜`4`｜decisions/toDecisionCard.ts
- 待人工对 [回答问题] 标题和问题｜文字信息｜行动项名（没有时事项名）；助手的问题，没有时「助手有一个问题等待回答」｜kind 为 answer｜无｜decisions/toDecisionCard.ts
- 待人工对 [回答问题] 助手给出的候选回答｜一组按钮，文字由助手给｜选一条作为回答｜助手给了候选｜`1` 到 `9`｜decisions/toDecisionCard.ts
- 待人工对 [批准动作] 标题和说明｜文字信息｜智能体名或对话名（没有时「有一个动作等待批准」）；「要执行：{tool}」；「这个动作会修改或删除数据」；「由「{trigger}」触发 · {at}」，触发方式：手动、定时、排程、邮件规则、日历变化、会前提醒、自动触发｜kind 为 approve｜无｜decisions/toDecisionCard.ts
- 原型同名 [批准动作] 打开审批卡｜推荐按钮｜跳到对话页，在会话里批准；没有会话时提示「这次运行没有会话记录，打不开审批卡」｜一直有｜`↩`｜decisions/toDecisionCard.ts
- 待人工对 [开始建议] 标题和说明｜文字信息｜建议标题；「新事项：{title}」；理由；「下一步：{step}」｜kind 为 start｜无｜decisions/toDecisionCard.ts
- 原型同名 [开始建议] 我来做｜按钮，助手推荐时带「推荐」并排第一｜由本人做，建立行动项或新事项｜可作答｜数字键或 `↩`｜decisions/toDecisionCard.ts
- 原型同名 [开始建议] 交给助手｜按钮，助手推荐时带「推荐」并排第一｜交给助手执行｜可作答｜数字键或 `↩`｜decisions/toDecisionCard.ts
- 原型同名 [开始建议] 不需要｜按钮｜拒绝这条建议｜可作答｜数字键｜decisions/toDecisionCard.ts
- 原型同名 [开始建议] 稍后｜按钮｜放到稍后，之后在任务页的「稍后」组里｜可作答｜数字键或 `S`｜decisions/toDecisionCard.ts
- 原型同名 [开始建议] 去事项页｜按钮｜打开已有事项｜建议属于已有事项，收集箱除外｜数字键｜decisions/toDecisionCard.ts
- 待人工对 [整理收集箱] 把「{title}」的 {count} 件任务归成一个事项｜标题｜说明里列前 3 件任务，其余写「还有 {count} 件」｜建议是整理类｜无｜decisions/toDecisionCard.ts
- 待人工对 [整理收集箱] 归成一个事项｜推荐按钮｜建新事项并把这几件任务移过去；另有「不需要」「稍后」｜可作答｜`↩` 或 `1`｜decisions/toDecisionCard.ts
- 待人工对 [发送草稿] 标题和说明｜文字信息｜标题是任务名；说明是对方原话「{sender}：{text}」；上次没发出时加「上次没有发出。{reason}」｜kind 为 send｜无｜decisions/toDecisionCard.ts
- 待人工对 [发送草稿] 草稿预览｜内容块，带「草稿」「已改」标记｜邮件写收件人、抄送、主题和正文；Teams 写对话名、回复谁和正文｜同上｜无｜decisions/DecisionCardView.tsx
- 待人工对 [发送草稿] 编辑正文｜多行输入，下方「退出编辑，改动保留」｜改过的正文随发送一起提交；空的或超过 8000 字时提示「正文是空的或超过 8000 字，没有发出」｜点「改一下」后｜`Esc` 退出编辑｜decisions/DecisionCardView.tsx；components/matters/decisions/decisionActions.ts
- 原型同名 [发送草稿] 发送｜推荐按钮｜排队后发出，排队期间可以撤销｜可作答｜`↩` 或 `1`｜decisions/toDecisionCard.ts；components/matters/decisions/decisionActions.ts
- 待人工对 [发送草稿] 不用这份｜按钮｜只作废回信，任务还在｜可作答｜`2`｜decisions/toDecisionCard.ts
- 原型同名 [发送草稿] 去事项页｜按钮｜打开事项｜一直有｜`3`｜decisions/toDecisionCard.ts
- 待人工对 [确认关闭] 标题和说明｜文字信息｜一件：「「{title}」可以关闭了吗？」和「结果已经写好，之后没有新动静」；多件：「这 {count} 件任务可以关闭了吗？」，列前 3 件，另写「还有 {count} 件」｜kind 为 close｜无｜decisions/toDecisionCard.ts
- 原型同名 [确认关闭] 关闭 / 全部关闭｜推荐按钮｜把任务标为完成｜可作答｜`↩` 或 `1`｜decisions/toDecisionCard.ts
- 原型同名 [确认关闭] 不用了｜按钮｜不关闭｜可作答｜`2`｜decisions/toDecisionCard.ts
- 原型同名 [确认关闭] 去事项页 / 逐个看｜按钮｜打开事项；多件时叫「逐个看」｜一直有｜`3`｜decisions/toDecisionCard.ts
- 待人工对 [不可作答] 原因行｜文字信息｜已过期；已在别处处理；无法确认还能不能批准，后面写原因：助手服务没有响应、检查没有成功、待批准的动作对不上、找不到对应的会话、这次没有检查｜卡不能作答｜无｜decisions/toDecisionCard.ts
- 原型同名 [不可作答] 重试｜按钮｜重新读取｜状态未知时｜数字键｜decisions/toDecisionCard.ts

### 3.5 操作反馈和撤销

- 原型同名 [反馈] 已选「{label}」 · Z 撤销｜节头文字｜作答先进入撤销窗口，窗口过后才真正提交；窗口内撤销则卡片回到最前｜作答后｜`Z`｜decisions/deckText.ts
- 待人工对 [反馈] 已交给助手：「{note}」 · Z 撤销｜节头文字｜同上｜自由输入作答后｜`Z`｜decisions/deckText.ts
- 原型同名 [反馈] 放一边 · Z 撤销｜节头文字｜同上｜放一边后｜`Z`｜decisions/deckText.ts
- 原型同名 [反馈] 已撤销：「{label}」，卡片回到最前｜节头文字｜撤销成功｜撤销后｜无｜decisions/deckText.ts
- 原型同名 [反馈] 不能撤销：这次作答已经交出｜节头文字｜撤销太晚；回信已经发出时写「不能撤销：{what}已经发出」｜撤销失败｜无｜decisions/deckText.ts
- 原型同名 [反馈] 没有可以撤销的作答｜节头文字｜没有可撤销项｜按 Z 但没有作答过｜无｜decisions/deckText.ts
- 原型同名 [反馈] 「{title}」已在别处处理或来源已变，卡片已撤下｜节头文字，可带原因｜冲突时撤下卡片｜冲突｜无｜decisions/deckText.ts
- 原型同名 [反馈] 「{title}」没有成功｜节头文字，可带原因｜卡片回到最前｜失败｜无｜decisions/deckText.ts
- 待人工对 [发送反馈] 已排队：{what}，{seconds} 秒后发送 · Z 撤销｜节头文字｜撤销后写「已撤销：{what}没有发出，什么都没有发生」｜点「发送」后｜`Z`｜decisions/deckText.ts
- 原型同名 [发送反馈] 已发送：{what}｜节头文字｜回信已经发出｜发送成功｜无｜decisions/deckText.ts

### 3.6 状态和已失效

- 待人工对 [状态] 有些来源没有读到　重试｜提示条 + 按钮｜重新读取｜部分来源失败｜无｜components/today/workbench/TodayNeedsMe.tsx
- 待人工对 [状态] 需要你处理的事没有读出来　重试｜错误块 + 按钮｜重新读取｜全部失败且没有旧数据｜无｜components/today/workbench/TodayNeedsMe.tsx
- 原型同名 [已失效] 已失效｜小组标题｜列出过期的审批｜有过期审批｜无｜components/today/workbench/TodayNeedsMe.tsx
- 待人工对 [已失效] 过期审批行｜列表行｜标题、等了多久、「审批已过期」｜同上｜`J` / `K` 可移动到｜components/today/workbench/TodayNeedsMe.tsx
- 原型同名 [已失效] 打开｜行内按钮｜打开对应会话｜同上｜`↩`｜components/today/workbench/TodayNeedsMe.tsx

## 4. 待回复

- 原型同名 [节头] 待回复　近 7 天 · {count} 个线程｜节标题 + 计数｜没有内容且没有失败时不显示｜有内容或失败｜无｜components/today/TodaySurface.tsx
- 待人工对 [邮件线程行] 主体｜列表行按钮｜邮件图标、主题、发件人、副行「{action} · {age}收到」。点击打开这封邮件｜近 7 天的待回线程｜`↩`｜components/today/TodaySectionRow.tsx；components/today/todaySections.ts
- 原型同名 [邮件线程行] 去回复｜行内按钮｜打开邮件并打开回复框；已有回复草稿时按原来的方式（回复、回复全部、转发）打开｜需要动作的线程｜无｜components/today/TodaySurface.tsx
- 原型同名 [邮件线程行] {count} 封待回邮件｜展开按钮，带箭头｜展开或收起线程里的每一封｜线程里多于一封｜无｜components/today/TodayReplyThreadRow.tsx
- 原型同名 [邮件线程行] 待回邮件操作｜图标按钮（三点）｜打开菜单｜每个邮件线程｜无｜components/today/TodayReplyThreadRow.tsx
- 原型同名 [邮件线程行·菜单] 这 {count} 封无需回复｜菜单项｜整个线程标为无需回复；提示「已标记无需回复」，可撤销；失败提示「没能标为无需回复」，可重试｜每个邮件线程｜`E`（焦点在这一行）｜components/today/TodayReplyThreadRow.tsx；components/today/useReplyDismiss.ts
- 待人工对 [展开的单封] 发件人 · 标题｜文字按钮｜打开这一封｜线程展开｜无｜components/today/TodayReplyThreadRow.tsx
- 原型同名 [展开的单封] 无需回复｜文字按钮｜只把这一封标为无需回复，可撤销｜线程展开｜无｜components/today/TodayReplyThreadRow.tsx
- 待人工对 [Teams 行] 主体｜列表行按钮｜对话图标、对话名、发送人、副行「发送人: 消息预览」；没有预览时「Teams {reason} · {age}收到」。点击打开 Teams 对话侧窗｜有待处理的 Teams 消息｜`↩`｜components/today/todaySections.ts；components/today/TodaySectionRow.tsx
- 原型同名 [Teams 行] 去回复｜行内按钮｜打开 Teams 对话侧窗。Teams 行没有菜单，也没有「无需回复」｜每行｜无｜components/today/TodaySectionRow.tsx

## 5. 正在做

- 原型同名 [节头] 正在做｜节标题｜没有内容且没有失败时不显示｜有内容或失败｜无｜components/today/TodaySurface.tsx
- 原型同名 [小组] 需要留意｜小组标题｜失败的运行和派发放在这一组，排在进行中的后面｜有失败的｜无｜components/today/TodayDoing.tsx；components/today/todayGroups.ts
- 待人工对 [任务行] 主体｜列表行按钮｜执行者头像和状态、任务名、副行「{现在这一步} · {事项名}」。没有步骤时写「排队中」「进行中」；同一事项里有别的在跑时写「等同一事项里的另一个任务跑完」；失败写「这一轮没做完：{reason}」。点击打开任务页的这条任务｜事项功能开启且有派发｜`↩`｜components/today/TodayItemRow.tsx；components/today/todayGroups.ts
- 待人工对 [智能体运行行] 主体｜列表行按钮｜头像、智能体名、副行「进行中 · 由「{trigger}」触发 · {at}」。点击打开这次运行的会话记录；没有会话时不可点｜有运行｜`↩`｜components/today/TodayItemRow.tsx；components/today/todayGroups.ts
- 待人工对 [各行] 已用时间｜文字信息，每秒走字｜在跑的写已经跑了多久；其余写「{n} 小时前」，超过一天写月日｜每行｜无｜components/today/TodayItemRow.tsx
- 待人工对 [各行] 正在停下｜副行文字，替代现在这一步｜停下还在撤销时间内｜让助手停下后｜无｜components/today/TodayItemRow.tsx
- 待人工对 [各行] 原始信息｜悬停提示｜错误代码和原文，或没有认出的触发类型｜副行后面有原始信息｜无｜components/today/TodayItemRow.tsx

## 6. 已替你做的

- 原型同名 [节头] 已替你做的｜节标题｜没有内容且没有失败时不显示｜有内容或失败｜无｜components/today/TodaySurface.tsx
- 原型同名 [汇总] 今天 {count} 件，{n} 件能撤销｜文字按钮，带箭头｜展开或收起明细；撤销过的加「撤销了 {n} 件」｜有内容｜`↩`｜components/today/TodayDone.tsx
- 原型同名 [明细] 把「{title}」加进了「{matter}」｜文字按钮｜打开这条任务｜助手自己加的任务｜`↩`｜components/today/TodayDone.tsx；components/today/todayDoneRows.ts
- 待人工对 [明细] 把「{title}」标成完成｜文字按钮｜打开这条任务；知道原因时前面写「看到已经回过邮件」「看到已经在 Teams 回过」「看到已经答复会议邀请」「看到日程不再冲突」｜助手替人标完成的任务｜`↩`｜components/today/todayDoneRows.ts
- 原型同名 [明细] 做完了「{title}」｜文字按钮｜打开这条任务｜助手做完并写入结果的任务｜`↩`｜components/today/todayDoneRows.ts
- 待人工对 [明细] {action}，共 {count} 次 · {agent}｜文字信息｜智能体执行过的写操作；带任务编号时可点开｜有写操作｜无｜components/today/todayDoneRows.ts
- 待人工对 [明细] 「{agent}」跑完了一轮｜文字按钮｜打开这次运行的会话记录；没有会话时不可点｜今天跑完的运行｜`↩`｜components/today/todayDoneRows.ts
- 待人工对 [明细] 生成了报告「{title}」｜文字按钮｜打开报告；没有标题时用周期名｜今天生成的报告｜`↩`｜components/today/todayDoneRows.ts
- 原型同名 [明细] 撤销｜行内按钮｜撤掉这一件：加进来的任务去掉，标成完成的改回没做完，写入的结果撤回；失败提示「没能撤销」｜能撤销的行｜无｜components/today/useDoneUndo.ts
- 原型同名 [明细] 已撤销｜行内文字，标题划掉｜后来改过的部分没有跟着改回时，另写一行「你改过的{what}没有动」；离开这一页前一直留着｜撤销后｜无｜components/today/TodayDone.tsx；components/today/useDoneUndo.ts

## 7. 接下来

- 原型同名 [节头] 接下来｜节标题｜没有内容且没有失败时不显示｜有内容或失败｜无｜components/today/TodaySurface.tsx
- 待人工对 [会议行] 时刻、标题、说明｜列表行按钮｜时刻或「全天」；没有标题时「未命名日程」；最近一场写「还有 {n} 分钟」「还有 {h} 小时 {m} 分」或「已经开始」，后面可以加「在那之前有 {count} 件要拍板」。点击跳到日历并打开详情，没有日历标识时只打开日历｜今天还有没结束的日程｜`↩`｜components/today/TodayNext.tsx；components/today/todaySections.ts
- 待人工对 [事项行] 日期、事项名、原因｜列表行按钮｜日期写「今天」「{n} 天后」「已逾期」「等太久」。点击打开事项｜有临近截止、行动逾期或等待逾期的提醒｜`↩`｜components/today/TodayNext.tsx；components/today/todaySections.ts

## 8. 浮层：Teams 对话证据

- 原型同名 [侧窗] Teams 对话证据｜从右侧出现的对话框｜在今日页内看 Teams 对话并定位到触发的消息｜点 Teams 行｜无｜components/today/TodaySurface.tsx
- 原型同名 [侧窗] 关闭｜图标按钮；点遮罩也关闭｜关闭侧窗｜侧窗打开｜`Esc`｜components/today/TodaySurface.tsx
- 待人工对 [侧窗] 对话内容｜嵌入的 Teams 对话视图｜读消息和回复；细项属于 Teams 清单｜侧窗打开｜无｜components/teams/TeamsConversationView.tsx
- 原型同名 [侧窗] 在 Teams 标签页打开｜视图内的按钮｜跳到 Teams 页的同一对话、同一条消息，并关闭侧窗｜侧窗打开｜无｜components/teams/TeamsConversationView.tsx

## 9. 加载和出错

- 待人工对 [加载] 列表骨架｜占位｜2 组，每组 3 行｜首次加载｜无｜components/today/TodaySkeleton.tsx
- 待人工对 [出错] 这几节没加载出来：{sections} · 其余内容照常显示　重新加载｜提示条 + 按钮｜只重读失败的来源｜部分节失败｜无｜components/today/TodaySurface.tsx
- 原型同名 [出错] 今天的内容没有加载出来　重新加载｜整页空状态 + 按钮｜说明「MailAgent 后台服务可能还在启动。这里是空的，不代表今天没有事。」｜有失败且一条内容都没有｜无｜components/today/TodaySurface.tsx

## 10. 命令面板（⌘K）里的今日命令

- 原型同名 [命令] 回复「{title}」｜命令｜打开邮件并回复｜焦点行是待回邮件｜无｜components/today/TodaySurface.tsx
- 原型同名 [命令] 「{title}」无需回复｜命令｜标为无需回复｜焦点行是待回邮件｜`E`｜components/today/TodaySurface.tsx
- 待人工对 [命令] 跳到下一节｜命令｜跳到下一个有内容的节｜至少还有一节有内容｜无｜components/today/TodaySurface.tsx
- 待人工对 [命令] 重新加载没读出来的分区｜命令｜重读失败来源｜有失败｜无｜components/today/TodaySurface.tsx

## 11. 快捷键汇总

- 待人工对 [今日] 跳到第 1 到 5 节｜快捷键｜顺序：需要我、待回复、正在做、已替你做的、接下来；焦点在牌堆里时数字键改为选选项｜今日页｜`1` 到 `5`｜keymap.ts；state/today-section.ts
- 待人工对 [今日] 下一条 / 上一条｜快捷键｜在各行之间移动焦点｜焦点不在牌堆里｜`J` 或 `↓` / `K` 或 `↑`｜components/today/useTodayShortcuts.ts
- 原型同名 [今日] 打开当前条目｜快捷键｜打开焦点行｜焦点在行上｜`↩`｜keymap.ts
- 原型同名 [今日] 待回邮件标为无需回复｜快捷键｜同菜单项，只对邮件线程行有效｜焦点在待回邮件行｜`E`｜components/today/useTodayShortcuts.ts
- 待人工对 [决策牌堆] 下一张、上一张、选第 n 个选项、选推荐项、改一下、放一边、撤销最近一次作答、退出编辑｜快捷键｜牌堆里有卡时归牌堆｜焦点在牌堆内，或不在任何控件上且刚用过牌堆｜`J`、`K`、`1` 到 `9`、`↩`、`E`、`S`、`Z`、`Esc`｜keymap.ts

## 12. 未启用

- 决策卡一次发多封回信：「已停止其余」「逐封发送」一类的文案。依据：转换函数每张卡只填一份草稿（decisions/toDecisionCard.ts）。
- 决策卡「先问个问题」和「问：/助手：」问答块。依据：产品出口没有 ask（components/matters/decisions/decisionActions.ts），按钮要求有 ask 才出现（decisions/selectors.ts）。
- 决策卡「助手正在重新判断」「这张卡过期了」。依据：产品出口没有 rejudge，也没有代码给卡片填 stale。
- 审阅卡内逐项勾选「接受所选 {count} 项」「完成选择」。依据：转换函数不填 changes，逐项审阅在审阅窗口里做。
- 批准卡「以后都这样」和规则说明。依据：转换函数不填 ruleScope。
- 关闭卡「产出 · {count} 份」列表、「为什么推荐」一行、「来源」链接列表。依据：转换函数不填 outputs 和 why，links 固定为空。

## 13. 待确认

- 各节计数的取数范围由后端接口决定，只核对了前端取用方式，没有核对接口返回。
- Teams 对话侧窗内部的消息操作没有展开，属于 Teams 清单的范围。
