# 今日：功能清单

源码根目录：`frontend/src/shared/`。行号来自盘点时的 `main`。
格式：`- [区域] 名称原文｜控件类型｜做什么、选项｜出现条件｜快捷键｜文件:行号`。没有的项写「无」。

## 1. 左侧次级导航（分区列表）

- 原型同名 [面板头] 今日｜文字信息｜导航面板标题｜一直显示｜无｜components/layout/DomainPanel.tsx:230
- 待人工对 [面板头] 收起导航栏｜图标按钮（悬停提示带快捷键）｜收起次级导航面板｜面板展开、且不是悬浮预览时｜`[`（`]` 展开并聚焦）｜components/layout/DomainPanel.tsx:234
- 原型同名 [分组] 需要你｜分组标题｜下面依次是「需要我」「助手正在做」｜一直显示｜无｜state/today-section.ts:20
- 原型同名 [分组] 今天｜分组标题｜下面依次是「今天的会」「待回邮件」「临期事项」｜一直显示｜无｜state/today-section.ts:21
- 原型同名 [分区行] 需要我｜导航行按钮｜选中并平滑滚动到这一节；不在今日页时先跳到今日页｜一直显示｜`1`｜components/today/TodayNavPanel.tsx:46
- 原型同名 [分区行] 助手正在做｜导航行按钮｜同上｜一直显示｜`2`｜components/today/TodayNavPanel.tsx:46
- 原型同名 [分区行] 今天的会｜导航行按钮｜同上｜一直显示｜`3`｜components/today/TodayNavPanel.tsx:46
- 原型同名 [分区行] 待回邮件｜导航行按钮｜同上｜一直显示｜`4`｜components/today/TodayNavPanel.tsx:46
- 原型同名 [分区行] 临期事项｜导航行按钮｜同上｜一直显示｜`5`｜components/today/TodayNavPanel.tsx:46
- 待人工对 [分区行] 数字计数｜文字信息｜这一节的条数｜条数大于 0｜无｜components/today/TodayNavPanel.tsx:72
- 原型同名 [分区行] 下一场 {time}｜副行文字｜「今天的会」行下方，下一场会的时刻｜今天还有未开始的会｜无｜components/today/todaySections.ts:364
- 原型同名 [分区行] 最久一封 {age}｜副行文字｜「待回邮件」行下方，等得最久的一封收到多久｜有待回邮件｜无｜components/today/todaySections.ts:374
- 待人工对 [分区行] 选中态｜状态｜当前分区高亮；正文对应节标题前有竖条标记｜一直有一个选中，初始为「需要我」｜无｜components/today/TodayNavPanel.tsx:47；components/today/TodaySurface.tsx:523

## 2. 页面头部

- 原型同名 [面包屑] 今日 / 当前分区名｜文字信息｜分区名取 需要我、助手正在做、今天的会、待回邮件、临期事项｜一直显示｜无｜components/today/TodayLayout.tsx:16
- 原型同名 [页头] {日期}｜文字信息｜月、日、星期，例如「12月21日周日」样式｜一直显示｜无｜components/today/TodaySurface.tsx:279
- 原型同名 [页头] 今天｜标题｜页面标题｜一直显示｜无｜components/today/TodaySurface.tsx:282
- 待人工对 [页头] 副标题｜文字信息｜「没有等你看的」或「{n} 条等你看一眼」；加载中「正在汇总…」；全部失败「部分内容没有加载出来」｜一直显示｜无｜components/today/TodaySurface.tsx:284

## 3. 离开期间提示与今天的简报

- 原型同名 [补课提示] 离开期间的 {count} 件新事｜提示条｜离开电脑一段时间再回来时出现｜后端给出 catch_up｜无｜components/today/assistant/CatchUpNote.tsx:64
- 原型同名 [补课提示] 逐张看｜按钮｜焦点移到「需要我」的牌堆并滚到可见｜同上｜无｜components/today/assistant/CatchUpNote.tsx:67
- 原型同名 [补课提示] 知道了｜按钮（提交中有等待态）｜标记为已看，提示消失；失败提示「没能标记为已看」｜同上｜无｜components/today/assistant/CatchUpNote.tsx:76
- 待人工对 [简报条] 助手主动功能已暂停｜文字信息｜整条简报只剩这一句和「去设置」｜主动功能处于暂停｜无｜components/today/assistant/TodayBriefStrip.tsx:91
- 原型同名 [简报条] 去设置｜按钮｜打开设置的「事项」页｜主动功能暂停，或今天没有简报但有异常提示｜无｜components/today/assistant/TodayBriefStrip.tsx:236
- 原型同名 [简报条·展开] 今天的简报｜标题｜简报标题｜今天有简报且未看过，或手动展开｜无｜components/today/assistant/TodayBriefStrip.tsx:153
- 原型同名 [简报条·展开] 需要我 {waiting} 件 · 助手建议 {suggestions} 条 · 今天到期 {due} 件｜文字信息｜三项计数｜同上｜无｜components/today/assistant/TodayBriefStrip.tsx:121
- 原型同名 [简报条·展开] 另有 {count} 件提醒没有单独通知，已并入｜文字信息｜说明并入的提醒数｜并入数大于 0｜无｜components/today/assistant/TodayBriefStrip.tsx:155
- 原型同名 [简报条] 今天的主动预算已用完（{limit}），{count} 条消息明天继续｜警示文字｜预算用完提示｜预算被拦住；有无简报都会显示｜无｜components/today/assistant/TodayBriefStrip.tsx:327
- 原型同名 [简报条] 分诊失败 {count} 次，稍后重试｜警示文字（后面可带错误代码）｜分诊失败提示｜今天有失败｜无｜components/today/assistant/TodayBriefStrip.tsx:335
- 原型同名 [简报条·展开] 收起｜按钮（有等待态）｜标记简报已看并收起；失败提示「没能收起简报」｜展开时｜无｜components/today/assistant/TodayBriefStrip.tsx:162
- 待人工对 [简报条·展开] 重点条目｜列表，最多 3 行｜每行：类型图标（助手建议、需要我、今天到期）、标题、副行「事项名 · 下一步：{step}」｜简报里有重点｜无｜components/today/assistant/TodayBriefStrip.tsx:245
- 原型同名 [简报条·展开] 打开｜行内按钮｜「今天到期」打开对应事项；另外两类把那张决策卡提到牌堆最前并聚焦；卡已不在时提示「这条已经处理或放到了稍后」｜每行一个｜无｜components/today/assistant/TodayBriefStrip.tsx:301
- 原型同名 [简报条·收起] 今天的简报：{计数}　展开｜整行按钮｜重新展开简报｜简报已看过｜无｜components/today/assistant/TodayBriefStrip.tsx:182

## 4. 下一个时间点

- 待人工对 [下一场] 时刻 + 标题 + 剩余时间｜整行按钮｜跳到日历并打开这场会的详情；没有日历标识时只打开日历页｜今天还有下一场日程｜无｜components/today/TodayNextHardPoint.tsx:44
- 原型同名 [下一场] 时刻｜文字信息｜几点几分，或「全天」｜同上｜无｜components/today/TodayNextHardPoint.tsx:38
- 原型同名 [下一场] 标题｜文字信息｜没有标题时「未命名日程」｜同上｜无｜components/today/TodayNextHardPoint.tsx:58
- 待人工对 [下一场] 剩余时间｜文字信息｜「还有 {n} 分钟」「还有 {h} 小时」「还有 {h} 小时 {m} 分」「已经开始」｜同上｜无｜components/today/todaySections.ts:405
- 原型同名 [下一场] 在那之前有 {count} 件要拍板｜文字信息｜除建议和关闭确认之外的待决定数｜数量大于 0｜无｜components/today/TodayNextHardPoint.tsx:63

## 5. 分区「需要我」

### 5.1 节头和快速添加

- 原型同名 [节头] 需要我｜节标题｜这一节没有内容也显示｜一直显示｜无｜components/today/TodaySurface.tsx:362
- 原型同名 [节头] {count} 条｜文字信息｜待决定数量｜大于 0｜无｜components/today/TodaySurface.tsx:536
- 原型同名 [节头] 没加载出来｜警示标签｜替代计数｜这一节读取失败｜无｜components/today/TodaySurface.tsx:532
- 原型同名 [节头] 快速添加｜按钮（带加号，可开合）｜展开或收起快速添加面板，展开后焦点进输入框｜一直显示｜无｜components/today/assistant/QuickAddButton.tsx:14
- 待人工对 [快速添加] 要添加的事｜多行输入，3 行高，最多 4000 字｜占位「一行一件事，或者直接写一段话」；提交中只读｜面板展开｜`⌘↩` 提交；`Esc` 关闭面板并把焦点还给按钮｜components/today/assistant/QuickAddPanel.tsx:84
- 原型同名 [快速添加] 拆成任务｜按钮，等待时「正在拆分」｜把文字交给助手拆成多件事；失败提示「没能拆成任务，写好的内容还在」｜输入为空时禁用｜`⌘↩`｜components/today/assistant/QuickAddPanel.tsx:107
- 原型同名 [拆分结果] 助手没能拆分，已按行拆开｜提示文字｜说明退回到按行拆分｜助手拆分失败｜无｜components/today/assistant/QuickAddResult.tsx:116
- 原型同名 [拆分结果] 没有拆出要做的事｜空状态文字｜没有结果｜结果为空｜无｜components/today/assistant/QuickAddResult.tsx:126
- 待人工对 [拆分结果] 结果行｜列表行｜标题；副行是所属事项名，或「新事项：{title}」｜每件事一行｜无｜components/today/assistant/QuickAddResult.tsx:150
- 原型同名 [拆分结果] 我来做 / 交给助手｜行内按钮，等待态，完成后变「已开始」并禁用｜按助手推荐的负责人开始这一件；失败提示「没能开始这一件」｜每行一个，只显示推荐的那一种｜无｜components/today/assistant/QuickAddResult.tsx:156
- 原型同名 [拆分结果] 全部开始｜按钮（有等待态）｜逐件开始；提示「已开始 {count} 件」或「已开始 {ok} 件，{failed} 件没能开始」｜有结果；全部开始后禁用｜无｜components/today/assistant/QuickAddResult.tsx:174
- 原型同名 [拆分结果] 完成｜按钮｜关闭快速添加面板｜有结果面板时｜无｜components/today/assistant/QuickAddResult.tsx:185

### 5.2 牌堆外框

- 待人工对 [牌堆头] 状态文字｜带数量的助手标志 + 文字｜「没有事情在等」「{count} 件事需要我」「已处理 {handled} · 还剩 {count}」｜一直显示｜无｜decisions/DecisionDeck.tsx:887；decisions/deckText.ts:245
- 待人工对 [牌堆头] 操作反馈｜滚动换行的文字｜见 5.5｜刚有操作时，右侧｜无｜decisions/DecisionDeck.tsx:910
- 待人工对 [牌堆] 叠放的卡片｜可拖动的卡片堆，最前一张可操作，后面几张露边｜翻到下一张、上一张｜有卡｜`J` 下一张，`K` 上一张｜decisions/DecisionDeck.tsx:1121
- 待人工对 [牌堆] 向右拖｜拖动手势｜等于执行推荐项；松手前显示选项名和说明：「松手即作答，Z 可撤销」「松手即打开，不会作答」「松手后重新获取这张卡」「再拖远一点」｜最前的卡有推荐项｜`↩` 等效｜decisions/DecisionDeck.tsx:538
- 待人工对 [牌堆] 向左拖｜拖动手势｜等于放一边（建议卡等于「稍后」，提醒卡等于「改期」）；说明「松手即放一边，Z 可撤销」「再拖远一点」｜最前的卡｜`S` 等效｜decisions/DecisionDeck.tsx:556
- 原型同名 [牌堆底] 切换 · 拖动牌面：向右{作答、打开或重试}，向左放一边｜提示文字，带 J K 键帽｜没有推荐项时改为「切换 · 拖动牌面：向左放一边」｜有卡｜无｜decisions/DecisionDeck.tsx:1164
- 原型同名 [牌堆底] 后面还有 {count} 张｜文字信息｜露边之外的数量｜卡多于可见张数｜无｜decisions/DecisionDeck.tsx:1180
- 原型同名 [牌堆空] 没有事情在等｜空状态｜副文案「新的决策卡会出现在这里」或「今天已处理 {handled} 件，新的决策卡会出现在这里」｜牌堆为空｜无｜decisions/DecisionDeck.tsx:1212

### 5.3 卡片共有部分

- 待人工对 [卡片] 类型标签｜图标 + 文字｜审阅改动、处理提醒、回答问题、批准动作、开始建议、确认关闭｜每张卡｜无｜decisions/DecisionCardView.tsx:1031
- 待人工对 [卡片] 来源行｜文字信息｜「事项名 · 来源说明 · 等了多久」。来源说明取：助手提议的修改、事项提醒、行动项在等回答、智能体运行在等批准、对话在等批准、助手建议 · 来自邮件、助手建议 · 来自 Teams 消息、快速添加、助手提议关闭。时间取：刚刚、{n} 分钟前、{n} 小时前、{n} 天前｜每张卡｜无｜decisions/DecisionCardView.tsx:1035；decisions/toDecisionCard.ts:250
- 原型同名 [卡片] 标题｜文字信息｜见各类卡｜每张卡｜无｜decisions/DecisionCardView.tsx:1049
- 待人工对 [卡片] 说明行｜文字信息，一到多行｜见各类卡｜有内容｜无｜decisions/DecisionCardView.tsx:1061
- 原型同名 [卡片] 推荐项｜主按钮，带「推荐」角标和 `↩` 键帽｜执行推荐选项｜卡有推荐项｜`↩`｜decisions/DecisionCardView.tsx:1122
- 待人工对 [卡片] 其余选项｜按钮，带数字键帽｜执行第 n 个选项｜有其余选项｜`1` 到 `9`｜decisions/DecisionCardView.tsx:1142
- 原型同名 [卡片] 改一下｜文字按钮｜把焦点移到自由输入框｜「回答问题」卡｜`E`｜decisions/DecisionCardView.tsx:897
- 原型同名 [卡片] 放一边｜文字按钮｜先不处理：建议卡记为「稍后」；提醒卡推迟 3 天；其余只在本次把卡移走｜每张卡｜`S`｜decisions/DecisionCardView.tsx:900；components/matters/decisions/decisionActions.ts:291
- 待人工对 [卡片] 自由输入｜单行输入，占位「或者写一句给助手的话，回车交给助手」｜把写的话作为回答交给助手，最多 4000 字；超出提示「回答超过 4000 字，没有发出」｜「回答问题」卡｜`↩` 提交，`Esc` 清空并退出｜decisions/DecisionCardView.tsx:937

### 5.4 各类卡片

- 原型同名 [审阅改动] 标题｜文字信息｜提案摘要；没有时「助手提议了一份修改，等待审阅」｜kind 为 review｜无｜decisions/toDecisionCard.ts:99
- 原型同名 [审阅改动] 说明｜文字信息｜事项名；「{count} 项变更 · 置信度 {percent}%」｜同上｜无｜decisions/toDecisionCard.ts:94
- 原型同名 [审阅改动] 接受｜推荐按钮｜接受整份提案｜可作答｜`↩` 或 `1`｜decisions/toDecisionCard.ts:102
- 原型同名 [审阅改动] 不采纳｜按钮｜拒绝整份提案｜可作答｜`2`｜decisions/toDecisionCard.ts:103
- 原型同名 [审阅改动] 去事项页逐项看｜按钮｜打开事项并直接打开这份提案的审阅窗口｜一直有｜`3`｜decisions/toDecisionCard.ts:78
- 待人工对 [处理提醒] 标题与说明｜文字信息｜事项名（没有时「事项提醒」）；原因文案见事项清单的「需关注信号」｜kind 为 reminder｜无｜decisions/toDecisionCard.ts:110
- 原型同名 [处理提醒] 处理完了｜按钮｜把提醒标为已解决｜可作答｜`1`｜decisions/toDecisionCard.ts:120
- 原型同名 [处理提醒] 改期｜按钮｜推迟 3 天｜可作答｜`2` 或 `S`｜decisions/toDecisionCard.ts:121
- 原型同名 [处理提醒] 忽略｜按钮｜忽略这条提醒｜可作答｜`3`｜decisions/toDecisionCard.ts:122
- 原型同名 [处理提醒] 去事项页｜按钮｜打开事项｜一直有｜`4`｜decisions/toDecisionCard.ts:81
- 待人工对 [回答问题] 标题与问题｜文字信息｜行动项名（没有时事项名）；助手的问题，没有时「助手有一个问题等待回答」｜kind 为 answer｜无｜decisions/toDecisionCard.ts:129
- 待人工对 [回答问题] 助手给出的候选回答｜一组按钮，文字由助手给｜选一条作为回答｜助手给了候选｜`1` 到 `9`｜decisions/toDecisionCard.ts:134
- 待人工对 [批准动作] 标题与说明｜文字信息｜智能体名或对话名（没有时「有一个动作等待批准」）；「要执行：{tool}」；「这个动作会修改或删除数据」；「由「{trigger}」触发 · {at}」，触发方式：手动、定时、排程、邮件规则、日历变化、会前提醒、自动触发｜kind 为 approve｜无｜decisions/toDecisionCard.ts:142
- 原型同名 [批准动作] 打开审批卡｜推荐按钮｜跳到对话页，在会话里批准；没有会话时提示「这次运行没有会话记录，打不开审批卡」｜一直有｜`↩`｜decisions/toDecisionCard.ts:74；components/matters/decisions/openDecisionTarget.ts:30
- 待人工对 [开始建议] 标题与说明｜文字信息｜建议标题；「新事项：{title}」；理由；「下一步：{step}」｜kind 为 start｜无｜decisions/toDecisionCard.ts:172
- 原型同名 [开始建议] 我来做｜按钮，助手推荐时带「推荐」｜由本人做，建立行动项或新事项｜可作答｜数字键或 `↩`｜decisions/toDecisionCard.ts:174
- 原型同名 [开始建议] 交给助手｜按钮，助手推荐时带「推荐」并排第一｜交给助手执行｜可作答｜数字键或 `↩`｜decisions/toDecisionCard.ts:175
- 原型同名 [开始建议] 不需要｜按钮｜拒绝这条建议｜可作答｜数字键｜decisions/toDecisionCard.ts:197
- 原型同名 [开始建议] 稍后｜按钮｜放到稍后｜一直有｜数字键或 `S`｜decisions/toDecisionCard.ts:198
- 原型同名 [开始建议] 去事项页｜按钮｜打开已有事项｜建议属于已有事项（任务类建议）｜数字键｜decisions/toDecisionCard.ts:71
- 待人工对 [确认关闭] 标题与说明｜文字信息｜一件：「「{title}」可以关闭了吗？」和「结果已经看过，之后没有新动静」；多件：「这 {count} 件任务可以关闭了吗？」，列前 3 件，另写「还有 {count} 件」｜kind 为 close｜无｜decisions/toDecisionCard.ts:212
- 原型同名 [确认关闭] 关闭 / 全部关闭｜推荐按钮｜把任务标为完成｜可作答｜`↩` 或 `1`｜decisions/toDecisionCard.ts:227
- 原型同名 [确认关闭] 不用了｜按钮｜不关闭｜可作答｜`2`｜decisions/toDecisionCard.ts:234
- 原型同名 [确认关闭] 去事项页 / 逐个看｜按钮｜打开事项；多件时叫「逐个看」｜一直有｜`3`｜decisions/toDecisionCard.ts:79
- 待人工对 [不可作答] 原因行｜文字信息｜已过期；已在别处处理；无法确认还能不能批准：助手服务没有响应；无法确认还能不能批准：检查没有成功；无法确认还能不能批准：待批准的动作对不上；无法确认还能不能批准：找不到对应的会话；无法确认还能不能批准：这次没有检查｜卡不能作答｜无｜decisions/toDecisionCard.ts:304
- 原型同名 [不可作答] 重试｜按钮｜重新读取｜状态未知时｜数字键｜decisions/toDecisionCard.ts:312

### 5.5 操作反馈和撤销

- 原型同名 [反馈] 已选「{label}」 · Z 撤销｜牌堆头文字｜作答先进入撤销窗口，窗口过后才真正发出；窗口内撤销则卡片回到最前｜作答后｜`Z`｜decisions/deckText.ts:141
- 待人工对 [反馈] 已交给助手：「{note}」 · Z 撤销｜同上｜自由输入作答后｜同上｜`Z`｜decisions/deckText.ts:136
- 原型同名 [反馈] 放一边 · Z 撤销｜同上｜放一边后｜同上｜`Z`｜decisions/deckText.ts:171
- 原型同名 [反馈] 已撤销：「{label}」，卡片回到最前｜同上｜撤销成功｜撤销后｜无｜decisions/deckText.ts:197
- 原型同名 [反馈] 不能撤销：这次作答已经交出｜同上｜撤销太晚｜撤销失败｜无｜decisions/deckText.ts:203
- 原型同名 [反馈] 没有可以撤销的作答｜同上｜没有可撤销项｜按 Z 但无历史｜无｜decisions/deckText.ts:205
- 原型同名 [反馈] 「{title}」已在别处处理或来源已变，卡片已撤下｜同上，可带原因｜冲突时撤下卡片｜冲突｜无｜decisions/deckText.ts:216
- 原型同名 [反馈] 「{title}」没有成功｜同上，可带原因｜失败，卡片回到最前｜失败｜无｜decisions/deckText.ts:221

### 5.6 状态和已失效

- 待人工对 [状态] 有些来源没有读到　重试｜提示条 + 按钮｜重新读取｜部分来源失败｜无｜components/today/workbench/TodayNeedsMe.tsx:55
- 待人工对 [状态] 需要你处理的事没有读出来　重试｜错误块 + 按钮｜重新读取｜全部失败且没有旧数据｜无｜components/today/workbench/TodayNeedsMe.tsx:45
- 原型同名 [已失效] 已失效｜小组标题｜列出过期的审批｜有过期审批｜无｜components/today/workbench/TodayNeedsMe.tsx:153
- 待人工对 [已失效] 过期审批行｜列表行｜标题、等了多久、「审批已过期」｜同上｜`J` / `K` 可移动到｜components/today/workbench/TodayNeedsMe.tsx:163
- 原型同名 [已失效] 打开｜行内按钮｜打开对应会话｜同上｜`↩`｜components/today/workbench/TodayNeedsMe.tsx:190

## 6. 分区「助手正在做」

- 原型同名 [节头] 助手正在做　{count} 条｜节标题 + 计数｜没有内容且没有失败时整节不显示｜有内容或失败｜无｜components/today/TodaySurface.tsx:355
- 待人工对 [报告行] 今天生成的报告｜列表行按钮｜标题（没有标题时用周期名）、生成时刻、副行「{cadence}，今天生成的」，周期：日报、周报、月报、自定义。点击打开报告｜今天生成过报告｜`↩`｜components/today/todaySections.ts:264
- 原型同名 [小组] 进行中 / 需要留意 / 最近结果｜小组标题带图标｜按状态分组：排队和运行中；失败；24 小时内完成、跳过、已批准、已拒绝，最多 20 条｜同时有两组以上才显示小组标题｜无｜components/today/TodaySurface.tsx:403；components/today/todayGroups.ts:89
- 待人工对 [智能体运行行] 智能体名｜列表行｜图标（排队、运行时是助手标志）、智能体名、状态标签、时间、副行「由「{trigger}」触发 · {at}」，触发方式：手动、定时、排程、邮件规则、日历变化、会前提醒、自动触发。点击打开这次运行的会话记录；没有会话时不可点｜有运行｜`↩`｜components/today/TodayItemRow.tsx:41
- 待人工对 [智能体运行行] 状态标签｜标签｜这里会出现：排队中、运行中、已完成、已跳过、已批准（已执行）、已拒绝（未执行）、失败｜有运行｜无｜components/agents/custom-agent/runStateVisual.ts:13
- 待人工对 [智能体运行行] 触发方式原文｜悬停提示｜未识别的触发类型显示原始代码｜触发类型未识别｜无｜components/today/TodayItemRow.tsx:168
- 待人工对 [行动项派发行] 行动项名｜列表行｜状态标签（排队中、执行中、执行失败）、时间、事项名、副行「这一轮没做完：{reason}」。点击打开所属事项｜事项功能开启且有派发｜`↩`｜components/today/todayGroups.ts:261
- 待人工对 [行动项派发行] 正在取消｜文字，替代状态标签｜取消还在撤销窗口内｜取消派发后｜无｜components/today/TodayItemRow.tsx:154
- 待人工对 [行动项派发行] 失败详情｜悬停提示｜错误代码和原始信息｜失败的派发｜无｜components/today/TodayItemRow.tsx:168
- 原型同名 [各行] 时间｜文字信息｜24 小时内显示「刚刚」「{n} 分钟前」「{n} 小时前」，更早显示月日｜有时间｜无｜components/today/TodayItemRow.tsx:59

## 7. 分区「今天的会」

- 原型同名 [节头] 今天的会　{count} 条｜节标题 + 计数｜没有内容且没有失败时不显示｜有会或失败｜无｜components/today/TodaySurface.tsx:362
- 原型同名 [会议行] 标题｜列表行按钮｜日历图标、标题（没有时「未命名日程」）、时刻或「全天」、副行「{time} 开始」或「{time} 已经开始」。点击跳到日历并打开详情｜今天的邮箱日历日程｜`↩`｜components/today/todaySections.ts:137；components/today/TodaySurface.tsx:188

## 8. 分区「待回邮件」

- 待人工对 [节头] 待回邮件　近 7 天 · {count} 个线程｜节标题 + 计数｜没有内容且没有失败时不显示｜有内容或失败｜无｜components/today/TodaySurface.tsx:536
- 待人工对 [邮件线程行] 主体｜列表行按钮｜邮件图标、主题、发件人等附注、副行「{action} · {age}收到」，动作：需要回复、需要决策、需要审阅、需要会议、需要跟进、等待响应、仅供参考、已完结。点击打开这封邮件｜近 7 天的待回线程｜`↩`｜components/today/TodaySectionRow.tsx:69；components/today/todaySections.ts:228
- 原型同名 [邮件线程行] 去回复｜行内按钮｜打开邮件并打开回复框；已有回复草稿时按原来的方式（回复、回复全部、转发）打开｜需要动作的线程｜无｜components/today/TodaySurface.tsx:145
- 原型同名 [邮件线程行] {count} 封待回邮件｜展开按钮，带箭头｜展开或收起线程里的每一封｜线程里多于一封｜无｜components/today/TodayReplyThreadRow.tsx:35
- 原型同名 [邮件线程行] 待回邮件操作｜图标按钮（三点）｜打开菜单｜每个线程｜无｜components/today/TodayReplyThreadRow.tsx:46
- 原型同名 [邮件线程行·菜单] 这 {count} 封无需回复｜菜单项｜整个线程标为无需回复；提示「已标记无需回复」，可撤销；失败提示「没能标为无需回复」，可重试｜每个线程｜`E`（焦点在这一行）｜components/today/TodayReplyThreadRow.tsx:64
- 待人工对 [展开的单封] 附注 · 标题｜文字按钮｜打开这一封｜线程展开｜无｜components/today/TodayReplyThreadRow.tsx:81
- 原型同名 [展开的单封] 无需回复｜文字按钮｜只把这一封标为无需回复，可撤销｜线程展开｜无｜components/today/TodayReplyThreadRow.tsx:90
- 待人工对 [Teams 行] 主体｜列表行按钮｜对话图标、对话名、发送人、副行「发送人: 消息预览」；没有预览时「Teams {reason} · {age}收到」，原因：@提及你、向你提问、请求跟进。点击打开 Teams 对话侧窗｜有待处理的 Teams 消息｜`↩`｜components/today/todaySections.ts:191
- 原型同名 [Teams 行] 去回复｜行内按钮｜打开 Teams 对话侧窗｜每行｜无｜components/today/TodaySectionRow.tsx:99
- 说明：`E` 只对有邮件线程的行有效，Teams 行没有「无需回复」。依据 components/today/useTodayShortcuts.ts:112

## 9. 分区「临期事项」

- 原型同名 [节头] 临期事项　{count} 条｜节标题 + 计数｜没有内容且没有失败时不显示｜有内容或失败｜无｜components/today/TodaySurface.tsx:362
- 待人工对 [事项行] 主体｜列表行按钮，没有行内动作｜闹钟图标、事项名、等了多久、副行原因。只收三类提醒：临近截止、行动逾期、等待逾期。点击打开事项｜有这三类提醒｜`↩`｜components/today/todaySections.ts:237

## 10. 右侧「今天的时间线」

- 原型同名 [时间线] 今天的时间线｜标题｜把各分区里今天有时刻的条目按时间排成一列｜页面有内容，且窗口宽度不小于 1360 像素｜无｜components/today/TodayTimeline.tsx:63
- 原型同名 [时间线] 条目｜只读行｜时刻、标题、副行。包含会议、待回邮件、Teams、临期事项、报告、运行和派发，不含「需要我」的牌堆｜条目时间在今天｜无｜components/today/TodayTimeline.tsx:73；components/today/todayTimelineRows.ts:60
- 原型同名 [时间线] 现在 {time}｜横线标记｜标出当前时刻，每 30 秒更新｜有条目时｜无｜components/today/TodayTimeline.tsx:47
- 原型同名 [时间线] 今天还没有带时刻的条目｜空状态文字｜没有条目｜无｜无｜components/today/TodayTimeline.tsx:67

## 11. 浮层：Teams 对话证据

- 原型同名 [侧窗] Teams 对话证据｜从侧面出现的对话框标题｜在今日页内看 Teams 对话并定位到触发消息｜点 Teams 行｜无｜components/today/TodaySurface.tsx:444
- 原型同名 [侧窗] 关闭｜图标按钮；点遮罩也关闭｜关闭侧窗｜侧窗打开｜`Esc`｜components/today/TodaySurface.tsx:472
- 原型同名 [侧窗] 对话内容｜嵌入的 Teams 对话视图｜读消息和回复；细项属于 Teams 清单｜侧窗打开｜无｜components/today/TodaySurface.tsx:482
- 原型同名 [侧窗] 在 Teams 标签页打开｜视图内的按钮｜跳到 Teams 页的同一对话、同一条消息，并关闭侧窗｜侧窗打开｜无｜components/teams/TeamsConversationView.tsx:1406；components/today/TodaySurface.tsx:487

## 12. 加载和出错

- 待人工对 [加载] 列表骨架、时间线骨架｜占位｜列表 2 组、每组 3 行；右侧时间线 3 行｜首次加载｜无｜components/today/TodaySkeleton.tsx:44,99
- 待人工对 [出错] 这几节没加载出来：{sections} · 其余内容照常显示　重新加载｜提示条 + 按钮｜只重读失败的来源｜部分分区失败｜无｜components/today/TodaySurface.tsx:319
- 待人工对 [出错] 今天的内容没有加载出来　重新加载｜整页空状态 + 按钮｜说明「MailAgent 后台服务可能还在启动。这里是空的，不代表今天没有事。」｜有失败且一条内容都没有｜无｜components/today/TodaySurface.tsx:338

## 13. 命令面板（⌘K）里的今日命令

- 原型同名 [命令] 回复「{title}」｜命令｜打开邮件并回复｜焦点行是待回邮件｜无｜components/today/TodaySurface.tsx:229
- 原型同名 [命令] 「{title}」无需回复｜命令｜标为无需回复｜焦点行是待回邮件｜`E`｜components/today/TodaySurface.tsx:238
- 待人工对 [命令] 跳到下一节｜命令｜跳到下一个有内容的分区｜至少还有一节有内容｜无｜components/today/TodaySurface.tsx:247
- 待人工对 [命令] 重新加载没读出来的分区｜命令｜重读失败来源｜有分区失败｜无｜components/today/TodaySurface.tsx:259

## 14. 快捷键汇总

- 原型同名 [今日] 跳到第 1-5 个分区｜快捷键｜顺序：需要我、助手正在做、今天的会、待回邮件、临期事项；焦点在牌堆里时数字键改为选选项｜今日页｜`1` 到 `5`｜keymap.ts:1297
- 原型同名 [今日] 下一条 / 上一条｜快捷键｜在各行之间移动焦点｜焦点不在牌堆里｜`J` 或 `↓` / `K` 或 `↑`｜keymap.ts:1304
- 原型同名 [今日] 打开当前条目｜快捷键｜打开焦点行｜焦点在行上｜`↩`｜keymap.ts:1320
- 原型同名 [今日] 待回邮件标为无需回复｜快捷键｜同菜单项｜焦点在待回邮件行｜`E`｜keymap.ts:1329
- 原型同名 [决策牌堆] 下一张、上一张、选第 n 个选项、选推荐项、改一下、放一边、撤销最近一次作答、退出编辑｜快捷键｜焦点在牌堆内生效｜有牌堆｜`J`、`K`、`1` 到 `9`、`↩`、`E`、`S`、`Z`、`Esc`｜keymap.ts:1341

## 15. 未启用

- 决策卡「发送草稿」类型及其全部界面：草稿预览、「还没发出」「草稿」「已改」、确认发送、确认发送 {count} 封、排队倒计时、逐封发送、停止其余。依据：接口转卡片的函数没有 send 分支（decisions/toDecisionCard.ts:264），产品出口没有 confirmOutbound（components/matters/decisions/decisionActions.ts:285）。
- 决策卡「先问个问题」和「问：/助手：」问答块。依据：产品出口没有 ask（同上），按钮要求有 ask 才出现（decisions/selectors.ts:92）。
- 决策卡「助手正在重新判断」「这张卡过期了」。依据：产品出口没有 rejudge，也没有代码给卡片填 stale（decisions/selectors.ts:50）。
- 审阅卡内逐项勾选「接受所选 {count} 项」「完成选择」。依据：转换函数不填 changes（decisions/toDecisionCard.ts:92），逐项审阅在事项页的审阅窗口里做。
- 批准卡「以后都这样」和规则说明。依据：转换函数不填 ruleScope（decisions/toDecisionCard.ts:142）。
- 关闭卡「产出 · {count} 份」列表、「为什么推荐」一行、「来源」链接列表。依据：转换函数不填 outputs 和 why，links 固定为空（decisions/toDecisionCard.ts:278）。
- 紧凑版牌堆（「更多」菜单、「{count} 份产出」）不在今日页使用，今日页固定用完整版（components/today/workbench/TodayNeedsMe.tsx:72）。紧凑版用在菜单栏小窗（electron/renderer/tray/TrayNeedsMe.tsx:114）和事项页，后者见事项清单。
- 系统级快捷键「呼出「需要我」」`⌃⌥⌘M`、「呼出快速添加」`⌃⌥⌘A` 在 keymap.ts:219、228 标为未接线。它们由桌面主进程登记，不属于今日页内按键。

## 16. 待确认

- 「需要我」计数和「助手正在做」计数的取数范围由后端接口决定，只核对了前端取用方式，没有核对接口返回。
- Teams 对话侧窗内部的消息操作没有展开，属于 Teams 清单的范围。
