# 邮件与撰写：现有功能清单

- 源码根：`frontend/src/shared/`，下面的「文件:行号」都相对这个目录。CSS 在 `frontend/src/electron/renderer/styles/`。
- 行格式：`[区域] 名称原文｜控件类型｜做什么、选项｜出现条件｜快捷键｜文件:行号`。没有快捷键写「无」。
- 文案是 zh-CN 语言包原词；`{…}` 是变量。
- 撤销窗口：一般操作 8 秒，发信 10 秒。

## 0. 整体布局与列表头部布局（先看这一节）

列表列顶部固定两行，两行都在**邮箱列表这一列里**，不在应用顶栏。

第一行，从左到右：
1. 邮箱选择器（图标 + 当前邮箱名 + 下箭头）
2. 弹性空白
3. 固定的邮箱图标按钮，0 到 4 个（28px 纯图标，未读时右上小红点）
4. 细分隔线（有固定按钮时才有）
5. 「有 {n} 封没发出」（有没发出去的信时才有）
6. 「写邮件」实心按钮

第二行，从左到右：
1. 「重点 / 其他」分段（只在收件箱）
2. 「{n} 未读 · 总计 {n}」
3. 「清除筛选」（有筛选时）
4. 弹性空白
5. 多选（批量模式）图标按钮
6. 筛选图标按钮

宽度变化：头部没有断点。列宽 280 到 420px 可拖，窄的时候只有邮箱名被截断，其他按钮都不隐藏。窗口小于 1024px 时列表占满内容区，头部两行不变。

「四个快捷邮箱按钮」是用户自己固定出来的：上限 4 个，默认一个都没有；可以固定五个内建邮箱视图或任意自定义文件夹。

- 待人工对 [布局] 列表列 + 详情列｜双栏布局｜左列表右详情；列表列可拖宽 280 到 420px，默认 336px；列宽会记住｜窗口 ≥1024px｜无｜components/layout/InboxLayout.tsx:7-12,67-88
- 原型同名 [布局] 折叠 / 展开列表列｜快捷键操作｜把列表列收成 0 宽，再展开并把焦点放回列表｜窗口 ≥1024px｜`[` 折叠、`]` 展开｜components/layout/InboxLayout.tsx:67-78；keymap.ts:1028,1038
- 待人工对 [布局] 单栏模式｜布局变化｜未选中邮件时列表占满；选中后详情整块覆盖列表，工具栏左端多出「返回列表」｜窗口 <1024px｜无｜components/layout/InboxLayout.tsx:35-37,79-86
- 待人工对 [布局] AI 对话窗｜浮窗或侧栏｜浮窗模式不占位；侧栏模式在详情右侧占一列、可调宽，挤压正文；可最小化｜在邮件页可用｜⌘J 开关｜components/layout/InboxLayout.tsx:93；keymap.ts:783
- 待人工对 [布局] AI 悬浮按钮｜圆形图标按钮｜右下角入口，点开 AI 对话窗｜对话窗最小化时｜⌘J｜components/layout/InboxLayout.tsx:100
- 待人工对 [布局] 深链打开指定邮箱｜路由参数｜`/?view=…` 直接切到对应邮箱视图｜从其他页面跳入时｜无｜components/layout/InboxLayout.tsx:47

## 1. 导航栏折叠时的「邮件」预览浮层

- 原型同名 [导航浮层] 邮件｜浮层标题｜导航栏收起时，悬停或点开邮件图标弹出｜导航栏折叠｜无｜components/layout/peek/MailPeekList.tsx:69
- 原型同名 [导航浮层] 邮箱｜分段标题 + 行列表｜收件箱、发件箱、草稿箱、已标旗、所有邮件；每行图标 + 名称 + 计数；点行切换并关浮层；没有图钉｜导航栏折叠｜无｜components/layout/peek/MailPeekList.tsx:75
- 原型同名 [导航浮层] 文件夹｜分段标题 + 行列表｜已同步的自定义文件夹，图标 + 名称 + 计数｜有自定义文件夹｜无｜components/layout/peek/MailPeekList.tsx:100
- 待人工对 [导航浮层] 这个列表没加载出来｜出错状态｜带「重新加载」按钮；加载中显示 8 行骨架｜读取失败 / 加载中｜无｜components/layout/peek/PeekChrome.tsx

## 2. 列表头第一行

- 原型同名 [列表头·第一行] {当前邮箱名}（悬停「切换文件夹」）｜下拉按钮｜打开邮箱菜单（见第 3 节）；名称过长截断｜始终｜无｜components/email/EmailListHeader.tsx:509-528
- 原型同名 [列表头·第一行] {邮箱名}（有未读时「{name}（有未读）」）｜图标按钮，0 到 4 个｜一键切到这个邮箱；当前邮箱高亮；有未读时右上小红点｜用户在邮箱菜单里固定过；默认没有｜无｜components/email/EmailListHeader.tsx:530-565；state/pinned-folders.ts:23,74-92
- 原型同名 [列表头·第一行] 分隔线｜装饰｜隔开固定按钮和右侧操作｜有固定按钮时｜无｜components/email/EmailListHeader.tsx:566-568
- 原型同名 [列表头·第一行] 有 {n} 封没发出｜红色文字按钮｜把没发出去的信放回撰写窗口；提示「点一下放回撰写窗口」｜有发送失败的信，并且失败提示已被关掉｜无｜components/email/EmailListHeader.tsx:569-580；components/email/compose/unsentSends.ts
- 原型同名 [列表头·第一行] 写邮件｜实心主按钮（图标 + 文字）｜打开写新邮件浮窗｜始终｜⌘N（网页版 ⌥N）｜components/email/EmailListHeader.tsx:581-591；keymap.ts:181

## 3. 邮箱菜单（点邮箱选择器后弹出）

宽 292px，最高 420px，超出滚动；Esc 或点外面关闭。

- 原型同名 [邮箱菜单] 邮箱｜分段标题｜下面依次：收件箱、发件箱、草稿箱、已标旗、所有邮件｜始终｜无｜components/email/FolderMenu.tsx:228-249；navigation/registry.ts:248-305
- 原型同名 [邮箱菜单] 文件夹｜分段标题｜下面是已同步的自定义文件夹：层级缩进、自定义图标、按用户在设置里排的顺序｜有自定义文件夹时｜无｜components/email/FolderMenu.tsx:250-280
- 待人工对 [邮箱菜单] 邮箱行｜菜单行｜图标 + 名称 + 计数；计数是未读数，草稿箱是总数，大于 0 才显示；点行切换；当前项高亮｜始终｜无｜components/email/FolderMenu.tsx:104-108
- 原型同名 [邮箱菜单] 固定到列表头 / 取消固定｜行尾图钉图标按钮｜把这个邮箱加到列表头第一行，或取消｜每一行都有｜无｜components/email/FolderMenu.tsx:111-131
- 原型同名 [邮箱菜单] 列表头最多固定 {count} 个文件夹｜提示条｜固定第 5 个时出现（上限 4）｜超出上限｜无｜components/email/FolderMenu.tsx:111-131

## 4. 列表头第二行

- 原型同名 [列表头·第二行] 重点 / 其他｜分段（2 项）｜重点、其他；「其他」是 🔔 系统通知类或机器人发件人的邮件｜只在收件箱；其他邮箱里消失但行高不变｜无｜components/email/EmailListHeader.tsx:596-624
- 原型同名 [列表头·第二行] {n} 未读 · 总计 {n}｜文字信息｜当前视图的未读数和总数｜始终｜无｜components/email/EmailListHeader.tsx:625-632
- 原型同名 [列表头·第二行] 清除筛选｜文字链按钮｜清掉全部筛选条件｜有筛选时｜无｜components/email/EmailListHeader.tsx:633-644
- 原型同名 [列表头·第二行] 进入批量模式 / 退出批量模式｜图标开关按钮｜切换多选；开启时高亮｜始终｜X 进入并选中当前行，Esc 退出｜components/email/EmailListHeader.tsx:647-668；keymap.ts:537,562
- 原型同名 [列表头·第二行] 筛选邮件｜图标按钮｜打开筛选与排序菜单；有筛选时高亮｜始终｜无｜components/email/EmailListHeader.tsx:669-686

## 5. 筛选与排序菜单

各条件同时生效（取交集）。

- 原型同名 [筛选菜单] 筛选依据｜分段标题｜下面是各筛选项｜始终｜无｜components/email/EmailListHeader.tsx:331-501
- 原型同名 [筛选菜单] 未读｜勾选项（带计数）｜只看未读｜始终｜⇧⌘O｜components/email/EmailListHeader.tsx:331-501；keymap.ts:492
- 待人工对 [筛选菜单] 旗标 ▸｜子菜单，单选，再点一次取消｜已标旗、已完成｜始终｜已标旗 ⌥⌘O｜components/email/EmailListHeader.tsx:331-501；keymap.ts:501
- 原型同名 [筛选菜单] 收件人是我｜勾选项｜只看收件人里有自己的｜没有用户邮箱时禁用｜无｜components/email/EmailListHeader.tsx:331-501
- 原型同名 [筛选菜单] 有附件｜勾选项｜只看带附件的｜始终｜⇧⌘A｜components/email/EmailListHeader.tsx:331-501；keymap.ts:510
- 待人工对 [筛选菜单] 优先级 ▸｜子菜单，多选｜全选 / 清除、紧急、较急、重要、一般、低；每项有色点和计数；没全选时父项提示 {n}/5｜始终｜无｜components/email/EmailListHeader.tsx:331-501
- 待人工对 [筛选菜单] 类别 ▸｜子菜单，多选｜全选 / 清除、💼 产品管理、🤝 会议通知、🛠️ 技术讨论、👥 团队协作、📊 项目管理、🔔 系统通知、🌐 外部沟通；没全选时父项提示 {n}/7｜始终｜无｜components/email/EmailListHeader.tsx:331-501
- 原型同名 [筛选菜单] 未写入 Notion｜勾选项｜只看没写进 Notion 的｜始终｜无｜components/email/EmailListHeader.tsx:331-501
- 原型同名 [筛选菜单] 排序依据｜单选组｜日期、发件人、主题、重要性｜始终｜无｜components/email/EmailListHeader.tsx:331-501
- 原型同名 [筛选菜单] 方向｜单选组（2 项，随排序依据变）｜日期：由新到旧 / 由旧到新；发件人和主题：Z → A / A → Z；重要性：由高到低 / 由低到高｜始终｜无｜components/email/EmailListHeader.tsx:331-501
- 原型同名 [筛选菜单] 清除筛选｜菜单项｜清掉全部筛选条件｜有筛选时可用｜无｜components/email/EmailListHeader.tsx:331-501

## 6. 列表顶部提示条

- 原型同名 [列表提示条] 已离线，显示的是本机已有的邮件｜提示条｜只说明状态｜断网｜无｜components/email/EmailList.tsx:138-165
- 原型同名 [列表提示条] 邮箱登录已失效，新邮件暂停同步｜提示条 + 按钮「重新登录」｜打开重新认证弹窗（第 18 节）｜DavMail 登录过期｜无｜components/email/EmailList.tsx:138-165
- 原型同名 [列表提示条] 连不上 Exchange，新邮件暂停同步｜提示条 + 按钮「重新检查」「查看状态」｜重新探测；跳到运维看板的 DavMail 位置｜DavMail 连不上｜无｜components/email/EmailList.tsx:138-165
- 原型同名 [列表提示条] 刷新失败，显示的是 {time} 的数据｜提示条 + 按钮「重新加载」｜重新拉列表｜刷新失败但有旧数据｜无｜components/email/EmailList.tsx:358-364

## 7. 列表分组与滚动

- 原型同名 [分组] 已置顶、今天、昨天、本周早些时候、上周、更早｜分组标题（可折叠，带数量）｜点标题收起或展开这一组；「已置顶」前有图钉｜按日期排序时；空组不出现｜聚焦时 Enter 或空格｜components/email/emailListRows.ts:731-839；components/email/EmailListVirtualRow.tsx:62-92
- 待人工对 [分组] 已置顶 + 平铺｜列表结构｜按发件人、主题、重要性排序时只保留「已置顶」一组，其余不分组｜非日期排序｜无｜components/email/emailListRows.ts:731-839
- 待人工对 [分组] 置顶始终可见｜列表规则｜置顶的邮件不受筛选影响；在自定义文件夹里只显示这个文件夹的置顶｜有置顶时｜无｜components/email/emailListRows.ts:731-839
- 待人工对 [列表] 键盘移动｜快捷键｜下一封 / 上一封，同时打开｜列表页｜J / K｜components/email/EmailList.tsx；keymap.ts:388,397
- 待人工对 [列表] 线程折叠｜展开箭头｜同一会话合成一行，默认折叠；一次只展开一条线程；发件箱里以自己发出的那封为母行｜会话有多封｜→ 展开 / ← 收起｜components/email/EmailList.tsx:104-132,292-317；keymap.ts:520
- 原型同名 [列表] — 正在加载更多…｜列表末行文字｜滚到底自动加载，每页 100 封，最多 3000 封｜还有更多时｜无｜components/email/EmailListVirtualRow.tsx:51-61
- 待人工对 [列表] 正在看的邮件暂留｜列表规则｜正在看的那封因状态变化不再符合筛选时，先留在列表里｜有筛选时｜无｜components/email/emailListRows.ts

## 8. 列表行

行内从上到下：第一行 头像、发件人名、邮箱、EN 标、时间；第二行 主题、旗标、置顶、附件、重要；第三行 正文摘要；第四行 AI 标记条。

- 原型同名 [列表行] 展开线程（{n} 封）/ 收起线程｜行首箭头按钮｜展开或收起这条会话的子行｜会话有多封｜→ / ←｜components/email/EmailRow.tsx:360-393
- 待人工对 [列表行] 勾选框｜勾选框｜选中这一行｜批量模式｜X｜components/email/EmailRow.tsx:399
- 原型同名 [列表行] 头像｜文字信息｜发件人缩写；线程子行不显示头像，只留缩进｜始终｜无｜components/email/EmailRow.tsx:400-410
- 原型同名 [列表行] 发件人名、发件人邮箱、EN｜文字信息｜没有名字时显示邮箱；都没有时显示未知发件人；英文邮件带「EN」小标｜始终 / 英文邮件｜无｜components/email/EmailRow.tsx:414-427
- 原型同名 [列表行] 时间｜文字信息｜相对短时间｜始终｜无｜components/email/EmailRow.tsx:428
- 原型同名 [列表行] 主题｜文字信息｜没有主题时显示「（无主题）」；未读加粗｜始终｜无｜components/email/EmailRow.tsx:432
- 原型同名 [列表行] 标旗 / 标记完成 / 取消完成｜图标按钮（三态循环）｜未标旗 → 已标旗 → 已完成 → 未标旗；没激活时半透明，悬停这一行时变清楚｜始终显示｜S｜components/email/EmailRow.tsx:434-448；keymap.ts:441
- 原型同名 [列表行] 置顶 / 取消置顶｜图标按钮｜切换置顶；透明度规则同上｜始终显示｜P｜components/email/EmailRow.tsx:449-463；keymap.ts:528
- 待人工对 [列表行] 附件图标｜状态图标｜表示有附件｜有附件｜无｜components/email/EmailRow.tsx:464-471
- 待人工对 [列表行] 重要图标｜状态图标｜发件人标了重要｜标了重要｜无｜components/email/EmailRow.tsx:472-476
- 原型同名 [列表行] 摘要｜文字信息｜正文或 AI 摘要，一到两行｜有内容时｜无｜components/email/EmailRow.tsx:480
- 原型同名 [列表行] 优先级｜色点 + 文字｜紧急、较急、重要、一般、低｜AI 分析过｜无｜components/email/EmailRow.tsx:482-528
- 原型同名 [列表行] 处理方式｜文字标记｜需要回复、需要决策、需要审阅、需要会议、需要跟进、等待响应、仅供参考、已完结｜AI 分析过｜无｜components/email/EmailRow.tsx:482-528
- 原型同名 [列表行] 未写入 Notion｜状态标记（悬停说明原因）｜写入失败或还没写入，两种提示｜写入 Notion 失败或未完成｜无｜components/email/EmailRow.tsx:482-528
- 原型同名 [列表行] 新邮件｜短暂标记｜刚到的邮件显示约 2 秒｜新到邮件｜无｜components/email/EmailRow.tsx:482-528
- 待人工对 [列表行] 附件数｜数字｜标记条最右｜有附件｜无｜components/email/EmailRow.tsx:482-528
- 待人工对 [列表行] 点击行｜点击｜在详情打开；批量模式下是勾选；⇧ 点击扩选一段｜始终｜⇧ 点击 / ⇧J ⇧K 扩选｜components/email/EmailRow.tsx:276-283；keymap.ts:546-554
- 原型同名 [列表行] 未读、选中、已完成、线程子行｜行样式｜未读加粗；选中行高亮；已完成变淡；子行缩进并带浅底｜随状态｜U 切换已读｜components/email/EmailRow.tsx；inbox.css:550-599

## 9. 列表行右键菜单（邮件操作）

批量模式下右键不出菜单。草稿没有处理类条目，只有「在新标签页打开」「加入批量选择」。

- 原型同名 [行右键] 标为未读 / 标为已读｜右键项｜切换已读｜不是草稿｜U｜components/email/EmailRowMenu.tsx:82-90
- 原型同名 [行右键] 标旗 / 标记完成 / 取消完成｜右键项｜走旗标三态的下一步｜不是草稿｜S｜components/email/EmailRowMenu.tsx:91-98
- 原型同名 [行右键] 标记完成｜右键项｜直接标完成；正在回复这封时禁用｜不是草稿，并且还没标旗｜E｜components/email/EmailRowMenu.tsx:99-112
- 原型同名 [行右键] 置顶 / 取消置顶｜右键项｜切换置顶｜不是草稿｜P｜components/email/EmailRowMenu.tsx:113-120
- 原型同名 [行右键] 归档｜右键项｜移到归档；正在回复这封时禁用｜不是草稿，邮件源不是 Mail.app｜⇧E｜components/email/EmailRowMenu.tsx:121-132
- 原型同名 [行右键] 移到…｜右键项｜打开目标文件夹菜单（第 11 节）｜同上｜无｜components/email/EmailRowMenu.tsx:133-141
- 原型同名 [行右键] 重新写入 Notion｜右键项｜只补写缺的页面，不覆盖已有页面；成功和失败都有提示条｜写入 Notion 失败的邮件｜无｜components/email/EmailRowMenu.tsx:158-169
- 原型同名 [行右键] 在新标签页打开｜右键项｜开成一个保留标签｜始终｜无｜components/email/EmailRowMenu.tsx:171
- 原型同名 [行右键] 加入批量选择｜右键项｜进入批量模式并选中这一行｜始终｜X｜components/email/EmailRowMenu.tsx:172-184

## 10. 批量模式（列表底部浮动条）

- 原型同名 [批量条] 已选 {n} 封｜文字信息｜已选数量｜批量模式｜无｜components/email/BatchActionBar.tsx:432-563
- 原型同名 [批量条] 选择已加载的 {n} 封｜文字按钮｜全选已加载的｜没有全选时｜无｜components/email/BatchActionBar.tsx:432-563
- 原型同名 [批量条] 清除｜文字按钮｜清空选择，不退出批量模式｜有选中｜无｜components/email/BatchActionBar.tsx:432-563
- 原型同名 [批量条] 其中 {n} 封在折叠的分组里｜文字信息｜提醒有看不见的选中项｜选中的邮件在折叠分组里｜无｜components/email/BatchActionBar.tsx:432-563
- 原型同名 [批量条] 标为已读 / 标为未读｜按钮｜批量切换｜批量模式｜U｜components/email/BatchActionBar.tsx:432-563；keymap.ts:571
- 原型同名 [批量条] 标旗 / 取消标旗｜按钮｜批量切换｜批量模式｜S｜components/email/BatchActionBar.tsx:432-563
- 原型同名 [批量条] 标记完成｜按钮｜批量标完成｜批量模式｜E｜components/email/BatchActionBar.tsx:432-563
- 原型同名 [批量条] 归档｜按钮｜批量归档｜邮件源可以移动｜⇧E｜components/email/BatchActionBar.tsx:432-563
- 待人工对 [批量条] 移到… ▸｜下拉按钮｜选目标文件夹（第 11 节）｜邮件源可以移动｜无｜components/email/BatchActionBar.tsx:432-563
- 待人工对 [批量条] 更多 ▸｜下拉按钮｜置顶 / 取消置顶（P）、覆盖 Notion 页面…｜批量模式｜P｜components/email/BatchActionBar.tsx:432-563；keymap.ts:610
- 待人工对 [批量条] Esc 键帽 + ×｜图标按钮｜退出批量模式｜批量模式｜Esc｜components/email/BatchActionBar.tsx:432-563
- 待人工对 [批量条] 选择自动清空｜规则｜换邮箱或改筛选后清空选择｜批量模式｜无｜components/email/BatchActionBar.tsx
- 原型同名 [批量条] 覆盖 Notion 页面（进度）｜带进度条的提示条｜进行中显示进度；结果是「{op}：已处理 {n} 封」「{op}：{done}/{total} 完成，{failed} 失败」「已取消」「没能覆盖 Notion 页面」之一｜批量覆盖 Notion 时｜无｜state/resyncJob.ts

## 11. 邮件相关弹窗与提示

- 待人工对 [移到菜单] 收件箱 + 已同步的文件夹｜弹出菜单｜列出能移到的文件夹，不列当前所在的；没有时显示「还没有同步其他文件夹」｜从右键、批量条、详情更多打开｜无｜components/email/MoveToMenu.tsx:52-70
- 原型同名 [弹窗] 覆盖 Notion 页面？｜确认弹窗（3 个按钮）｜说明「会用这封邮件的当前内容覆盖 Notion 页面。可以先试跑看看会改动什么（不写入），也可以直接覆盖。」；按钮：取消、先试跑（不写入）、覆盖 Notion 页面｜单封｜无｜components/email/ResyncConfirmDialog.tsx:75-120
- 原型同名 [弹窗] 用 {n} 封邮件的内容覆盖 Notion 页面？｜确认弹窗（2 个按钮）｜说明覆盖后不能还原；按钮：取消、覆盖 {n} 个页面｜批量｜无｜components/email/ResyncConfirmDialog.tsx:76-121
- 原型同名 [提示条] 已标记完成、已归档、已把 {n} 封移到「{folder}」｜提示条 + 按钮「撤销」｜8 秒内可撤销｜对应操作之后｜⌘Z｜hooks/useEmailFlagMutation.ts:350；hooks/useInboxActionShortcuts.ts:62；keymap.ts:298
- 原型同名 [提示条] 没能更新邮件状态，已恢复原样 / 归档失败 / {n} 封没能移走，已放回列表 / 没能更新置顶，请稍后再试｜出错提示条｜说明失败，部分带「复制详情」｜操作失败｜无｜components/email/BatchActionBar.tsx；components/email/EmailRowMenu.tsx

## 12. 列表空状态、加载、出错

- 原型同名 [列表空] 收件箱已清空｜空状态｜只有文字｜收件箱没有邮件｜无｜components/email/EmailList.tsx:168-231
- 原型同名 [列表空] 没有已标旗的邮件｜空状态｜只有文字｜已标旗视图为空｜无｜components/email/EmailList.tsx:168-231
- 原型同名 [列表空] 还没有邮件｜空状态 + 按钮「查看状态」｜跳到运维看板｜所有邮件为空｜无｜components/email/EmailList.tsx:168-231
- 原型同名 [列表空] 同步中断了，可能还有邮件没收下来｜空状态 + 按钮「查看状态」｜跳到运维看板｜同步异常｜无｜components/email/EmailList.tsx:168-231
- 原型同名 [列表空] 首次同步还没完成，邮件会陆续出现｜空状态 + 按钮「查看状态」｜跳到运维看板｜首次同步中｜无｜components/email/EmailList.tsx:168-231
- 原型同名 [列表空] 这个文件夹是空的｜空状态 + 按钮「回到收件箱」｜切回收件箱｜文件夹为空｜无｜components/email/EmailList.tsx:168-231
- 原型同名 [列表空] 没有符合当前筛选条件的邮件｜空状态 + 按钮「清除筛选」｜清筛选｜有筛选且结果为空｜无｜components/email/EmailList.tsx:168-231
- 原型同名 [列表空] 「重点」里暂时没有邮件｜空状态 + 按钮「查看「其他」」｜切到「其他」｜重点为空｜无｜components/email/EmailList.tsx:168-231
- 原型同名 [列表空] 「其他」里暂时没有邮件｜空状态｜只有文字｜其他为空｜无｜components/email/EmailList.tsx:168-231
- 待人工对 [列表加载] 骨架行｜加载状态｜占位行｜首次加载｜无｜components/email/EmailList.tsx:367
- 原型同名 [列表出错] 邮件列表没能加载｜出错状态 + 按钮「重新加载」「复制详情」｜重新拉；复制错误信息｜读取失败且没有旧数据｜无｜components/email/EmailList.tsx:368-375

## 13. 标签条里和邮件有关的部分

- 原型同名 [标签条] 邮件 / {当前邮箱}｜主标签（宽 168px）｜当前功能的主页面，不能关；显示域图标 + 两段面包屑｜始终｜⌘1｜components/tabs/TabStrip.tsx:560-600
- 原型同名 [标签条] {主题}｜对象标签（84 到 190px）｜打开的邮件或草稿；没有主题显示「未命名」；点开时恢复滚动位置和没写完的回复；鼠标中键关闭；可拖动排序｜打开过邮件｜⌘1 到 ⌘9、⌃⇥ 切换；⇧← / ⇧→ 移动｜components/tabs/TabStrip.tsx:602-625,680-800；keymap.ts:240-294,367-382
- 原型同名 [标签条] 保留标签 / 取消保留标签｜标签内图钉按钮｜保留后不会被下一封邮件替换｜邮件标签｜无｜components/tabs/TabStrip.tsx:763-768
- 原型同名 [标签条] 有未保存的修改 / 有未完成的工作，不会被自动关闭｜状态点｜两种点，悬停看说明｜草稿有改动 / 标签被锁定｜无｜components/tabs/TabStrip.tsx:783-785
- 原型同名 [标签条] 关闭标签｜× 图标按钮｜有没保存的内容时先自动存草稿｜对象标签｜⌘W；焦点在标签上时 ⌫｜components/tabs/TabStrip.tsx:790-797
- 原型同名 [标签条] 新标签页｜+ 图标按钮｜打开搜索页标签｜始终｜⌘T｜components/tabs/TabStrip.tsx:625-637
- 原型同名 [标签条右键] 保留标签 / 取消保留标签、关闭标签、向左移、向右移、关闭其他标签、关闭右侧标签、（分隔）、重新打开关闭的标签｜右键菜单（7 项）｜第一项只有邮件标签有；到头时「向左移 / 向右移」禁用；没有可关或可重开的也禁用｜在对象标签上右键｜关闭 ⌘W 或 ⌫，移动 ⇧← ⇧→，重新打开 ⇧⌘T｜components/tabs/TabStrip.tsx:409-472
- 原型同名 [标签条] 默认复用浏览标签｜规则｜点下一封邮件会替换当前没保留的浏览标签；保留的、正在编辑的不被替换。设置「每封邮件在新标签页打开」可以改掉｜始终｜无｜components/settings/tabs/GeneralTab.tsx:926-932
- 原型同名 [标签条] 标签已满，请先关闭一个标签或取消保留后继续浏览｜提示条｜标签数到上限｜标签满｜无｜语言包 core.json tabs.toast.full
- 原型同名 [标签条] 该邮件或草稿已不存在，已关闭它的标签｜提示条｜对象被删或移走｜目标不存在｜无｜语言包 core.json tabs.toast.targetGone

## 14. 详情工具栏

从左到右：返回列表、回复（分体按钮）、翻译、已读、旗标、置顶、重要、归档、标记完成、事项、更多、（空白）、上一封、下一封。工具栏宽度 ≥980px 时图标带文字；740 到 980px 只有主按钮带文字；<740px 全是图标，放不下时横向滚动。

- 原型同名 [工具栏] 返回列表｜图标按钮｜回到列表｜窗口 <1024px｜无｜components/email/EmailToolbar.tsx:925-936
- 原型同名 [工具栏] 回复｜分体按钮的主按钮｜在详情列打开回复；有没发的草稿时带小圆点，提示「有一封没发的草稿，接着写」｜始终｜R｜components/email/EmailToolbar.tsx:494-531；keymap.ts:406
- 原型同名 [工具栏] 选择回复方式｜分体按钮的箭头下拉｜回复（R）、回复全部（⇧R）、转发（F）；有草稿的那一项带「有草稿」｜始终｜R / ⇧R / F｜components/email/EmailToolbar.tsx:533-605；keymap.ts:406-423
- 原型同名 [工具栏] 翻译 / 翻译中… / 翻译失败 · 重试 / 显示原文｜按钮（随状态变）｜把英文正文翻成中文，译文插在原文段落后面；带「EN→中」小标；译文没存下来时提示「译文没存下来，重新打开要再翻一次」｜可翻译的邮件｜⌥T（网页版 ⇧⌥T）｜components/email/EmailToolbar.tsx:665-741,961；keymap.ts:477
- 原型同名 [工具栏] 标为已读 / 标为未读｜按钮｜切换已读；打开未读邮件停留约 1 秒自动变已读｜始终｜U｜components/email/EmailToolbar.tsx:965
- 原型同名 [工具栏] 标旗 / 已标旗 / 已完成｜按钮（三态）｜走旗标下一步；状态未知时禁用，提示「还不知道这封邮件是否已完成，暂时不能改旗标」｜始终｜S｜components/email/EmailToolbar.tsx:972-994
- 原型同名 [工具栏] 置顶｜开关按钮｜切换置顶｜始终｜P｜components/email/EmailToolbar.tsx:996-1013
- 原型同名 [工具栏] 重要｜只读图标｜提示「发件人把这封邮件标为「重要」（仅显示，不能修改）」｜标了重要的邮件｜无｜components/email/EmailToolbar.tsx:1018-1029
- 原型同名 [工具栏] 归档｜按钮｜归档后跳到相邻一封；邮件源是 Mail.app 时禁用，提示「邮件源为 Mail.app 时不能归档，可改用「标记完成」」｜始终显示｜⇧E｜components/email/EmailToolbar.tsx:1031-1041；keymap.ts:459
- 原型同名 [工具栏] 标记完成｜按钮｜标完成后跳到相邻一封｜始终｜E｜components/email/EmailToolbar.tsx:1042-1048；keymap.ts:450
- 原型同名 [工具栏] 事项 / 已在事项中｜按钮（关联后高亮，多件带数量徽标）｜打开事项浮层（第 15 节）；提示「创建事项、加入已有事项，或交给 AI 调研」｜事项功能开启｜无｜components/email/EmailToolbar.tsx:745-779,1055
- 待人工对 [工具栏] 更多 ▸ 移到…｜菜单项｜打开目标文件夹菜单｜邮件源可以移动｜无｜components/email/EmailToolbar.tsx:838-849
- 待人工对 [工具栏] 更多 ▸ 覆盖 Notion 页面…｜菜单项｜先弹确认；进行中显示「正在覆盖 Notion 页面…」并禁用｜始终｜无｜components/email/EmailToolbar.tsx:850-857
- 待人工对 [工具栏] 更多 ▸ 重新分析｜菜单项｜重新跑 AI 分析；进行中显示「正在分析…」并禁用｜始终｜无｜components/email/EmailToolbar.tsx:858-865
- 待人工对 [工具栏] 更多 ▸ 为这封邮件新建日程｜菜单项｜带邮件内容打开新建日程｜日历可用｜无｜components/email/EmailToolbar.tsx:866-876
- 待人工对 [工具栏] 更多 ▸ 在新窗口打开｜菜单项｜开成独立窗口｜桌面版主窗口｜无｜components/email/EmailToolbar.tsx:877-887
- 待人工对 [工具栏] 更多 ▸ 在 Notion 打开｜菜单项｜打开对应 Notion 页面；没有页面时禁用，说明「尚未同步」｜始终｜无｜components/email/EmailToolbar.tsx:888-897
- 待人工对 [工具栏] 进行中转圈｜状态图标｜有后台操作在跑｜覆盖 Notion 或重新分析中｜无｜components/email/EmailToolbar.tsx:1073-1083
- 原型同名 [工具栏] 上一封 / 下一封｜图标按钮（最右）｜切换；到头时禁用，提示「已经是第一封」「已经是最后一封」｜始终｜K / J｜components/email/EmailToolbar.tsx:1086-1103

## 15. 事项浮层与从邮件创建事项

- 原型同名 [事项浮层] 事项｜浮层标题 + ×（关闭）｜宽 340px｜点工具栏「事项」或 ⌘K「关联到事项」｜Esc 关｜components/matters/MatterLinkPopover.tsx:294-305
- 原型同名 [事项浮层] 已关联事项｜分段 + 卡片｜每件：状态（收件、计划中、进行中、等待中、受阻、监控中、已完成、已取消）、标题、编号、订阅说明（整条会话已订阅，后续回复会自动进入事项 / 整条会话订阅已暂停）｜已关联时｜无｜components/matters/MatterLinkPopover.tsx:319-347
- 原型同名 [事项浮层] 暂停订阅 / 恢复订阅｜图标按钮｜开关整条会话的自动跟进｜关联的是整条会话｜无｜components/matters/MatterLinkPopover.tsx:354-363
- 原型同名 [事项浮层] 打开｜按钮｜去事项详情｜每件关联事项｜无｜components/matters/MatterLinkPopover.tsx:390
- 原型同名 [事项浮层] 解除关联｜按钮｜解除后提示「已解除关联 · 原始资料未删除」，可撤销｜每件关联事项｜无｜components/matters/MatterLinkPopover.tsx:406
- 原型同名 [事项浮层] AI 调研创建｜按钮｜带着这封邮件打开 AI 对话，由 AI 查重、调研并创建｜AI 可用｜无｜components/matters/MatterLinkPopover.tsx:423
- 原型同名 [事项浮层] 快速新建（没有 AI 时叫「创建新事项」）｜按钮｜打开「从邮件创建事项」弹窗｜始终｜无｜components/matters/MatterLinkPopover.tsx:432
- 原型同名 [事项浮层] 添加到已有事项｜分段标题 + 搜索框「搜索事项」+ 候选行｜没搜索时 4 条，搜索时最多 8 条；点行就关联，提示「已添加到事项「{title}」」带「打开」；空「没有可添加的进行中事项」；出错「可添加的事项没能加载」｜始终｜无｜components/matters/MatterLinkPopover.tsx:437-497,557-559
- 原型同名 [事项浮层] 为此线程建立跟进 Agent｜末位按钮（弱化）｜跳到团队页，预填一个跟进这条会话的 Agent｜触发器新版开启、有会话标识、不在独立窗口｜无｜components/matters/MatterLinkPopover.tsx:505-519；components/email/EmailDetail.tsx:651
- 原型同名 [创建事项弹窗] 从邮件创建事项｜弹窗标题 + ×｜字段完整细节见事项清单，这里只列邮件入口特有的｜从事项浮层打开｜无｜components/matters/MatterCreateDialog.tsx:500-506
- 待人工对 [创建事项弹窗] 已恢复上次没写完的草稿｜提示 + 按钮「清空草稿」｜恢复上次没提交的内容｜有草稿｜无｜components/matters/MatterCreateDialog.tsx:516-523
- 原型同名 [创建事项弹窗] {sender} · {time} · 会话 {count} 封｜文字信息｜来源邮件｜从邮件打开｜无｜components/matters/MatterCreateDialog.tsx:536
- 原型同名 [创建事项弹窗] 调研并预填 / 重新调研｜按钮 + 三步进度 + 结果｜AI 读会话并填好下面的字段；进度「正在读取邮件会话与成员…」「正在检索相关邮件与重复事项…」「正在整理文档、资源与干系人建议…」；完成「调研建议已预填」；失败「调研没有完成」；建议资源、建议干系人可逐条移除｜从邮件打开｜无｜components/matters/MatterCreateDialog.tsx:548-682
- 原型同名 [创建事项弹窗] 标题、类型、优先级、标签、背景、目标｜输入框、下拉、标签选择器、文本框｜类型含「未指定」、内建类型、「自定义…」（出现「输入自定义类型」输入框）｜始终｜无｜components/matters/MatterCreateDialog.tsx:699-846
- 原型同名 [创建事项弹窗] 关联范围｜分段（2 项）｜整条会话 · {count} 封、仅当前这封；没有会话时只能选当前这封｜从邮件打开｜无｜components/matters/MatterCreateDialog.tsx:795-819
- 原型同名 [创建事项弹窗] 可能已有这些事项｜列表｜每条：标题、相似 {value}%、理由（关联资料重叠、干系人重叠、主题与上下文相似、创建时间接近（30 天内））、按钮「添加到已有事项」「打开已有事项」｜查到相似事项｜无｜components/matters/MatterCreateDialog.tsx:853-920
- 原型同名 [创建事项弹窗] 取消 / 新建事项｜按钮｜创建中显示「正在创建…」｜始终｜⌘↩｜components/matters/MatterCreateDialog.tsx:931-942

## 16. 详情正文（从上到下）

- 原型同名 [详情·标题栏] {主题}｜粘顶标题｜没有主题显示「（无主题）」；英文邮件前有「EN」标｜始终｜无｜components/email/detail/EmailDetailHeader.tsx:242-255
- 原型同名 [详情·标题栏] 一键翻译此邮件为中文 / 显示译文｜文字按钮｜同工具栏翻译｜英文邮件，当前没显示译文｜⌥T｜components/email/detail/EmailDetailHeader.tsx:257-271
- 原型同名 [详情·标题栏] 显示原文、重新翻译｜文字按钮｜切回原文；丢掉旧译文重新翻｜正在显示译文｜⌥T｜components/email/detail/EmailDetailHeader.tsx:272-301
- 原型同名 [详情·标题栏] 翻译中…｜状态文字｜逐段出现译文｜翻译中｜无｜components/email/detail/EmailDetailHeader.tsx:302
- 待人工对 [详情·标题栏] 翻译出错条｜提示条｜按钮「重试」「复制详情」「×」；文案：还没有配置 AI 服务的访问密钥。请到「设置」里填写后再试。/ 无正文可翻译 / 译文已临时显示，但写入缓存失败（重新打开需重新翻译）/ 翻译失败 · 重试｜翻译出错｜无｜components/email/detail/EmailDetailHeader.tsx:145-204
- 原型同名 [详情·邮件信息] 发件人｜联系人芯片｜点开看联系人｜始终｜无｜components/email/detail/EmailDetailHeader.tsx:394
- 原型同名 [详情·邮件信息] 收件人、抄送｜联系人芯片列表｜超过 12 个先折叠，「展开 / 收起」；没有抄送不显示这一行｜始终 / 有抄送｜无｜components/email/detail/EmailDetailHeader.tsx:138,416-434
- 原型同名 [详情·邮件信息] 时间｜文字信息｜完整日期时间｜始终｜无｜components/email/detail/EmailDetailHeader.tsx:448
- 原型同名 [详情·邮件信息] 更多属性 · {n} / 收起属性｜折叠按钮｜展开后：所在文件夹、本地编号、邮件 ID（Message-ID）、Notion 页面（链接）｜始终｜无｜components/email/detail/EmailDetailHeader.tsx:345-389,461-497
- 原型同名 [详情·事项条] 这封邮件属于事项 {title}（多件时 +{n}）｜可点的一行｜副文字三种：整条会话已订阅，后续回复会自动进入事项 / 整条会话订阅已暂停 / 仅关联了这封邮件，未订阅整条会话；点了去事项｜已关联事项｜无｜components/matters/MatterBelongsCard.tsx:30-47；components/email/EmailDetail.tsx:740
- 原型同名 [详情·会议邀请] 会议邀请 / 会议已取消｜卡片标题 + 徽标｜徽标「周期会议」「本次例外」｜会议邀请邮件｜无｜components/calendar/MeetingInviteCard.tsx:310-330
- 原型同名 [详情·会议邀请] 与 {n} 场日程重叠 / 无冲突｜状态标记｜悬停列出前 3 场和「… 还有 {n} 场」｜读到日历时｜无｜components/calendar/MeetingInviteCard.tsx:137,344-355
- 原型同名 [详情·会议邀请] 时间、地点、组织者、与会人｜文字信息｜全天和跨天有专门写法；系列会议没有近期场次时注明「这个系列近期没有场次，显示的是第一场的时间」；与会人「{n} 人 · 前三名 +{n}」｜有对应信息｜无｜components/calendar/MeetingInviteCard.tsx:371-392
- 原型同名 [详情·会议邀请] 仅这一场 / 整个系列｜分段（2 项）｜选回复范围｜周期会议中的单场邀请｜无｜components/calendar/RsvpButtons.tsx:78-82
- 原型同名 [详情·会议邀请] 接受 / 暂定 / 拒绝｜三个按钮｜回复邀请，当前回复高亮；还没同步到日历时禁用并写「尚未同步到日历」｜不是取消，组织者不是自己｜无｜components/calendar/RsvpButtons.tsx:89-130；components/calendar/MeetingInviteCard.tsx:422-428
- 原型同名 [详情·会议邀请] 在日历中查看｜链接按钮｜去日历并打开这场日程｜日历里有这场｜无｜components/calendar/MeetingInviteCard.tsx:437
- 原型同名 [详情·会议邀请] 没读到这封邮件的会议信息｜出错状态 + 按钮「重新加载」｜重新读｜读取失败｜无｜components/calendar/MeetingInviteCard.tsx:247-253
- 原型同名 [详情·AI 分析] AI 分析｜区块标题｜状态「已分析 / 正在分析…」+ 模型名；加载时骨架；出错「AI 分析没能读取」+「重新加载」｜始终｜无｜components/ai/AIFieldsBlock.tsx:531-547；components/email/EmailDetail.tsx:752-795
- 原型同名 [详情·AI 分析] 还没有 AI 分析｜空状态 + 按钮「开始分析」｜跑 AI 分析｜没分析过｜无｜components/ai/AIFieldsBlock.tsx:517-523
- 原型同名 [详情·AI 分析] AI 没能分析这封邮件 / 分析失败，稍后会自动重试｜出错行 + 按钮「重新分析」「复制详情」｜悬停看原因，7 类：超时、额度用完、邮件太长、密钥问题、模型问题、未写入 Notion、其他｜分析失败｜无｜components/ai/AIFieldsBlock.tsx:547-590
- 原型同名 [详情·AI 分析] 摘要｜文字信息｜AI 摘要｜有结果｜无｜components/ai/AIFieldsBlock.tsx:598
- 原型同名 [详情·AI 分析] 建议回复｜可折叠小节｜标题可点展开 / 折叠；改过的带「· 已编辑」｜AI 给了建议回复｜无｜components/ai/AIFieldsBlock.tsx:265-283
- 原型同名 [详情·AI 分析] 建议回复：编辑 → 取消 / 保存｜图标按钮 → 文本框 + 两个按钮｜直接改建议回复的文字｜有建议回复｜无｜components/ai/AIFieldsBlock.tsx:293-314
- 原型同名 [详情·AI 分析] 建议回复：复制 / 已复制｜图标按钮｜复制全文｜有建议回复｜无｜components/ai/AIFieldsBlock.tsx:319-327
- 待人工对 [详情·AI 分析] 建议回复：更多 ▸ 存到草稿箱（邮件源是 Mail.app 时为「在 Mail.app 中新建草稿」）｜菜单项｜把建议回复存成草稿｜桌面版；网页版没有｜无｜components/ai/AIFieldsBlock.tsx:341-342
- 原型同名 [详情·AI 分析] 用此建议回复｜按钮｜打开回复并填好这段内容｜有建议回复｜无｜components/ai/AIFieldsBlock.tsx:360
- 原型同名 [详情·AI 分析] 优先级、处理方式、发件人重要程度、类别、相关项目、紧急原因｜字段（底部一行）｜只读｜有值的才显示｜无｜components/ai/AIFieldsBlock.tsx:464-504
- 原型同名 [详情·附件] 本线程附件 · {n}｜可折叠标题行｜整条会话所有附件｜会话里有附件｜无｜components/email/ThreadAttachmentBar.tsx:574-611
- 原型同名 [详情·附件] 全部下载（加载中显示「加载中…」）｜按钮｜存到「下载」文件夹，提示「已保存 {n} 个附件到「下载」文件夹」｜有附件｜无｜components/email/ThreadAttachmentBar.tsx:612-630
- 待人工对 [详情·附件] 附件卡片｜卡片｜缩略图或类型图标、文件名、类型（PDF、Word 文档、Excel 表格、PPT 演示文稿、图片、视频、音频、压缩包、文本、网页、日历邀请、邮件、文件）、大小、来源（「本封」或发件人 · 时间）；点卡片：图片放大预览，其他用系统程序打开，网页版下载｜有附件｜无｜components/email/ThreadAttachmentBar.tsx:654-764
- 原型同名 [详情·附件] 预览、打开、下载｜卡片上的图标按钮｜预览只有图片有；打开只有桌面版有｜悬停或聚焦卡片｜无｜components/email/ThreadAttachmentBar.tsx:768-812
- 待人工对 [详情·附件] {name} 的更多操作 ▸ 跳到这封邮件｜菜单项｜打开附件所在的那封｜附件来自会话里另一封｜无｜components/email/ThreadAttachmentBar.tsx:515
- 待人工对 [详情·附件] ▸ 在文件夹中显示｜菜单项｜在访达里选中｜桌面版｜无｜components/email/ThreadAttachmentBar.tsx:526
- 原型同名 [详情·附件] ▸ 下载转换后的 {format}（{size}）｜菜单项｜下载由系统转换出来的版本｜有转换结果｜无｜components/email/ThreadAttachmentBar.tsx:535
- 待人工对 [详情·附件] ▸ 存到资料库｜菜单项｜选文件夹存进资料库｜Mac 桌面版｜无｜components/email/ThreadAttachmentBar.tsx:547
- 待人工对 [详情·附件] 附件提示｜提示条｜已保存到「下载」文件夹：{name}（带「打开」「在文件夹中显示」）；为了安全，这类文件不能直接打开…；没能打开 / 没能在文件夹中显示 / 没能下载「{name}」；{n} 个附件没能下载；附件文件在磁盘上缺失。；无法加载预览。；文件过大，无法预览，请下载查看。；部分附件加载失败。｜对应操作后｜无｜components/email/ThreadAttachmentBar.tsx:340-497
- 原型同名 [详情·正文] 邮件正文｜内容区｜原样显示 HTML；链接用系统浏览器打开；宽表格可以横向滚动；字体、字号、行高随设置；有译文时译文插在每段后｜始终｜无｜components/email/EmailBodyFrame.tsx:338-341,857-870
- 原型同名 [详情·正文] 为保护隐私，已拦截 {n} 张远程图片。｜提示条 + 按钮「加载图片」｜加载这封的远程图片；失败「这次没能加载远程图片，可以点「加载图片」重新加载。」；部分失败「还有 {n} 张远程图片没能加载。」｜有远程图片且没加载｜无｜components/email/EmailBodyFrame.tsx:641-668
- 原型同名 [详情·正文] 正文较大，当前仅显示预览。｜提示条 + 按钮「显示完整正文 / 正在加载… / 重新加载」｜载入全文；失败「完整正文没能加载，当前显示的是预览。」｜正文过大｜无｜components/email/EmailBodyFrame.tsx:676-699
- 原型同名 [详情·正文] 这封邮件没有正文 / 正文没能加载 / 骨架｜空、出错、加载状态｜出错带「重新加载」「复制详情」｜对应状态｜无｜components/email/EmailBodyFrame.tsx:612-637
- 原型同名 [图片预览] 图片预览｜全屏浮层｜缩小、百分比、放大、旋转、重置、关闭；滚轮缩放、拖动移动、点背景关闭；出错「无法加载图片。」｜点正文图片或图片附件｜- / + / R / 0 / Esc｜components/email/EmailBodyFrame.tsx:1054-1248；keymap.ts:613-652

## 17. 详情的空、加载、出错状态与独立窗口

- 原型同名 [详情空] 选择一封邮件开始阅读｜空状态｜副文字「按 J / K 在列表中上下移动」｜没选中｜无｜components/email/EmailDetail.tsx:523-536
- 原型同名 [详情加载] 加载中…｜加载状态｜文字｜加载中｜无｜components/email/EmailDetail.tsx:538
- 原型同名 [详情出错] 这封邮件没能打开｜出错状态 + 按钮「重新加载」「返回列表」｜窄窗口才有「返回列表」｜读取失败｜无｜components/email/EmailDetail.tsx:547-566
- 原型同名 [详情] 这封草稿正在发出或删除｜占位状态｜副文字「想继续编辑，请在提示消失前点「撤销」。」｜草稿排队发送或等待删除｜无｜components/email/EmailDetail.tsx:572-581
- 待人工对 [详情] 草稿直接进入编辑｜规则｜打开草稿箱里的邮件，详情列就是「编辑草稿」｜草稿｜无｜components/email/EmailDetail.tsx:583-592
- 待人工对 [详情] 写信时覆盖｜规则｜回复、回复全部、转发时，撰写面板盖住整个详情列｜正在回复｜无｜components/email/EmailDetail.tsx:604-611
- 原型同名 [独立窗口] 邮件｜独立窗口（40px 标题条）｜只有一封邮件的完整详情；没有列表、标签条、导航栏；不能打开其他草稿｜桌面版「在新窗口打开」｜无｜components/layout/DetachedShell.tsx

## 18. 重新认证弹窗（DavMail）

- 原型同名 [重新认证] 重新认证 Exchange 账户｜弹窗｜说明「公司策略要求每 30 天重新登录一次。在浏览器里登录后，把回调地址贴回这里即可恢复邮件收发。」｜从列表提示条或设置打开｜无｜components/davmail/DavMailAuthFlow.tsx:149-155
- 待人工对 [重新认证] 在浏览器中打开登录页 → 再次打开登录页｜按钮｜生成链接并打开浏览器｜始终｜无｜components/davmail/DavMailAuthFlow.tsx:174-185
- 原型同名 [重新认证] 复制链接 / 已复制｜按钮｜复制登录链接｜链接已生成｜无｜components/davmail/DavMailAuthFlow.tsx:189
- 原型同名 [重新认证] 链接剩余有效期 {time} / 链接已过期，请重新获取｜文字信息｜倒计时｜链接已生成｜无｜components/davmail/DavMailAuthFlow.tsx:198-199
- 待人工对 [重新认证] 三条操作提示｜说明文字｜空白页是正常的；看不到 code= 时怎么办；授权码约 10 分钟有效｜链接已生成｜无｜components/davmail/DavMailAuthFlow.tsx:215-217
- 原型同名 [重新认证] 回调地址｜文本框｜占位「粘贴含 code= 的完整地址，或只贴授权码」；格式不对提示「没有在这段内容里找到授权码。…」｜链接已生成｜无｜components/davmail/DavMailAuthFlow.tsx:224-247
- 原型同名 [重新认证] 取消、重新获取链接、完成认证｜按钮｜底部操作｜进行中｜无｜components/davmail/DavMailAuthFlow.tsx:277-303
- 原型同名 [重新认证] 已恢复，邮件同步会自动继续。/ 无法生成登录链接：{error} / 提交失败：{error}｜结果状态｜成功后只剩「关闭」；失败带「复制详情」｜结束后｜无｜components/davmail/DavMailAuthFlow.tsx:155,206,260,270

## 19. ⌘K 命令面板里和邮件有关的命令

- 原型同名 [⌘K·邮件列表] 排序方向改为：{dir}、进入批量模式、回到收件箱｜命令｜「回到收件箱」不在收件箱时才有｜在邮件页｜⌘K 打开面板｜components/email/EmailListHeader.tsx:297-325
- 原型同名 [⌘K·邮件列表] 只看未读 / 已标旗 / 有附件的邮件（开启后变「不再只看未读邮件」「不再只看已标旗邮件」「不再只看有附件的邮件」）｜命令（3 条）｜切换筛选｜在邮件页｜⇧⌘O、⌥⌘O、⇧⌘A｜components/email/EmailListHeader.tsx:280-292
- 原型同名 [⌘K·选中的 {n} 封邮件] 标为已读、标为未读、标旗、取消旗标、标记完成、置顶、取消置顶、归档、移到…｜命令｜作用于选中的邮件，标为已读 / 未读等成对的只列当前能做的｜批量模式有选中｜对应单键｜components/email/BatchActionBar.tsx:320-399
- 原型同名 [⌘K·这封邮件] 回复、回复全部、转发、AI 起草回复、标为已读 / 未读、旗标下一步、标记完成、置顶 / 取消置顶、翻译 / 显示原文 / 显示译文、归档、移到…、关联到事项、问 AI、为这封邮件新建日程｜命令（14 条）｜「AI 起草回复」打开 AI 对话；正在回复时部分命令隐藏｜打开了非草稿邮件｜各自单键｜components/email/EmailDetail.tsx:384-521

---

# 撰写

## 20. 四种场景与外框

- 原型同名 [撰写] 回复 / 回复全部 / 转发｜面板，盖住详情列｜自动填收件人、主题、引用原文；转发带原附件｜从详情打开｜R / ⇧R / F｜components/email/compose/ComposePanel.tsx
- 原型同名 [撰写] 编辑草稿｜面板，占详情列｜接着写草稿箱里的草稿｜打开草稿｜无｜components/email/compose/ComposePanel.tsx；components/email/EmailDetail.tsx:583
- 原型同名 [撰写] 新邮件｜浮窗，740px 宽，高不超过 84vh｜标题栏可拖动，双击最大化；可带预填收件人、抄送、附件（来自通讯录、资料库）｜点「写邮件」等入口｜⌘N（网页版 ⌥N）｜components/email/compose/ComposeNewModal.tsx:151-169
- 原型同名 [新邮件浮窗] 最大化 / 还原｜图标按钮｜放大到 94vw × 88vh，或还原｜新邮件｜双击标题栏｜components/email/compose/ComposeNewModal.tsx:173-179
- 待人工对 [新邮件浮窗] ×（提示「存草稿并关闭」）｜图标按钮｜存草稿后关闭｜新邮件｜Esc｜components/email/compose/ComposeNewModal.tsx:192-199；keymap.ts:670
- 待人工对 [新邮件浮窗] 写了内容，点外面不会关闭。按 Esc 或点 × 存草稿并关闭。｜提示条｜写了内容后点遮罩时出现；没写内容时点遮罩直接关｜新邮件｜无｜components/email/compose/ComposeNewModal.tsx:71
- 待人工对 [撰写] 关闭时自动存草稿｜规则｜有改动时按 Esc、关标签都先存草稿再关；附件在上传时不让关，提示「附件还在上传，传完再关闭」｜始终｜Esc / ⌘W｜components/email/compose/ComposePanel.tsx:1077-1142
- 待人工对 [撰写] 松开以添加附件｜拖放遮罩｜拖文件到面板上任意位置加附件；全是 4 MB 以内的图片并且拖到正文里时，改为插进正文｜拖文件进来｜无｜components/email/compose/ComposePanel.tsx:1763；components/email/compose/editor-extensions.ts:530-560

## 21. 撰写顶部操作条（从左到右）

- 原型同名 [操作条] 发送｜主按钮｜需要确认时先弹确认框，否则进入 10 秒可撤销的排队；发不了时悬停说原因：正在处理上一个操作… / 内容还在加载，请稍候 / 还有 {n} 个附件在上传，传完才能发送 / 原邮件的附件还在加载，请稍候 / 附件总大小超过 20 MB，请先移除一些｜始终｜⌘↩｜components/email/compose/ComposeHeaderFields.tsx:436-460；keymap.ts:654
- 原型同名 [操作条] 丢弃 / 删除草稿｜按钮｜丢弃：提示「丢弃没保存的内容，8 秒内可撤销」；编辑草稿时是「删除草稿」，也能撤销｜始终｜无｜components/email/compose/ComposeHeaderFields.tsx:461-479
- 原型同名 [操作条] 存草稿并关闭｜按钮｜存完就关；提示里写明只存不关的键；不能存时说原因：还有 {n} 个附件在上传，传完才能保存 / 有 {n} 个附件上传失败，请重试或移除｜始终｜Esc 存并关；⌘S 只存不关｜components/email/compose/ComposeHeaderFields.tsx:480-500；keymap.ts:662
- 待人工对 [操作条] 等待 {n} 个附件上传｜状态文字｜上传进行中｜有附件在传｜无｜components/email/compose/ComposeHeaderFields.tsx:501-505
- 原型同名 [操作条] 已保存 {time}｜状态文字｜上次保存时间｜保存过｜无｜components/email/compose/ComposeHeaderFields.tsx:506-512
- 原型同名 [操作条] 签名｜按钮｜在光标处插入签名；没有签名时点了去「设置 → 账户与同步」｜始终；放不下收进「更多」｜无｜components/email/compose/ComposeHeaderFields.tsx:518-537
- 原型同名 [操作条] 附件｜按钮｜选文件，可多选｜始终；放不下收进「更多」｜⇧⌘A｜components/email/compose/ComposeHeaderFields.tsx:538-549；keymap.ts:678
- 原型同名 [操作条] 从资料库选附件｜按钮｜打开资料库选择弹窗（第 28 节）｜Mac 桌面版；放不下收进「更多」｜无｜components/email/compose/ComposeHeaderFields.tsx:550-560
- 原型同名 [操作条] 更多｜下拉按钮｜签名、附件、从资料库选附件｜宽度不够时代替上面三个按钮｜无｜components/email/compose/ComposeHeaderFields.tsx:396-430,514
- 待人工对 [操作条] AI ▸ 重新起草回复｜菜单项（带说明）｜让 AI 重新分析并起草，换掉正文，可撤销；忙时按钮显示「AI 起草中…」｜只有回复和回复全部｜无｜components/email/compose/ComposeHeaderFields.tsx:193-205,262
- 原型同名 [操作条] AI ▸ 润色、缩短、改得更正式、中英互译｜菜单项（4 条，上面有范围标签）｜范围标签「改写选中的文字」或「改写整封正文（签名和引用的原文不动）」；忙时「AI 改写中…」；不可用时写原因「正文里有链接、图片或表格，请先选中要改写的文字」「AI 改写只能在桌面端用。」｜桌面版｜无｜components/email/compose/ComposeHeaderFields.tsx:205-236
- 原型同名 [操作条] 回复方式｜下拉（最右）｜回复、回复全部、转发；切换会换收件人和引用；附件在传时不能切；编辑草稿时只显示「编辑草稿」；新邮件没有｜回复类场景｜无｜components/email/compose/ComposeHeaderFields.tsx:101-145,585-590
- 原型同名 [操作条] {主题}｜文字信息｜当前邮件主题，加载中显示「加载中…」｜始终｜无｜components/email/compose/ComposeHeaderFields.tsx:588

## 22. 撰写提示条（操作条下方）

- 原型同名 [提示条] 没能自动填好收件人和引用原文｜提示条 + 按钮「重新加载」｜副文字「可以自己填写收件人后照常发送，或点「重试」。」｜预填失败｜无｜components/email/compose/ComposePanel.tsx:1799
- 待人工对 [提示条] 没能打开这封草稿｜提示条 + 按钮「重新加载」｜草稿读取失败｜编辑草稿｜无｜components/email/compose/ComposePanel.tsx:1806
- 原型同名 [提示条] 已恢复上次没发出的内容｜提示条 + 按钮「丢弃恢复内容」+ ×｜另有三种文案：图片或部分格式没有保留；可能已经发出，请先到「已发送」确认；两者都有｜有没发出的内容｜无｜components/email/compose/ComposePanel.tsx:1816-1822
- 原型同名 [提示条] 有附件没能保留下来，请重新添加：{names}｜提示条 + 按钮「添加附件」｜重新选文件｜恢复时附件丢了｜无｜components/email/compose/ComposePanel.tsx:1832-1835
- 原型同名 [提示条] 你在 {time} 存过一封「{mode}」草稿｜提示条 + 按钮「接着写那一封」｜打开那封草稿｜这封邮件有旧草稿｜无｜components/email/compose/ComposePanel.tsx:1842-1852
- 原型同名 [提示条] 建议的回复已准备好。你已经开始输入，所以没有自动替换。｜提示条 + 按钮「插入建议回复」｜插入 AI 建议｜用户已经打字｜无｜components/email/compose/ComposePanel.tsx:1859-1860
- 原型同名 [提示条] AI 新起草的回复好了。你在等待期间改过正文，所以没有替换。｜提示条 + 按钮「替换正文」「插到末尾」｜决定怎么用新内容｜起草期间正文改过｜无｜components/email/compose/ComposePanel.tsx:1870-1876
- 原型同名 [提示条] 正文里有 AI 改写的内容，发送前请核对｜提示条 + 按钮「恢复原文」｜退回改写前｜用过 AI 改写｜无｜components/email/compose/ComposePanel.tsx:1886-1887
- 原型同名 [提示条] 以下是 AI 建议的回复，发送前请核对｜提示条 + 按钮「清空建议」｜清掉 AI 填的内容｜正文是 AI 填的｜无｜components/email/compose/ComposePanel.tsx:1896-1897

## 23. 收件人与表头字段

- 原型同名 [表头] 发件人｜只读芯片｜名字 + 地址；没有时「（未知账户）」｜始终｜无｜components/email/compose/ComposeHeaderFields.tsx:699-701
- 原型同名 [表头] 收件人｜收件人输入框｜占位「添加收件人 · 输入邮箱后回车」；最多显示约 3 行，再多内部滚动｜始终｜无｜components/email/compose/ComposeHeaderFields.tsx:708-710
- 原型同名 [表头] 抄送、密送｜收件人行右侧文字按钮（提示「显示抄送」「显示密送」）｜展开对应行｜对应行没展开｜⇧⌘C / ⌥⌘B｜components/email/compose/ComposeHeaderFields.tsx:729-747；keymap.ts:686-695
- 待人工对 [表头] 抄送行、密送行｜收件人输入框 + 行尾 ×｜× 的提示是「收起抄送」「收起密送」，有人时是「移除全部抄送人」「移除全部密送人」，移除后可以撤销｜展开后｜无｜components/email/compose/ComposeHeaderFields.tsx:758-790
- 原型同名 [表头] 主题｜输入框｜占位「（无主题）」｜始终｜无｜components/email/compose/ComposeHeaderFields.tsx:797-803
- 原型同名 [表头] 重要性｜下拉｜高、普通、低｜始终｜无｜components/email/compose/ComposeHeaderFields.tsx:40-84
- 待人工对 [收件人] 收件人芯片｜芯片｜头像 + 名字；公司外部的黄底黄点「外部联系人」；× 移除；点开看详情｜填了收件人｜← 或 ⌫ 选中，⌫ 删除，Enter 开详情｜components/email/compose/RecipientField.tsx:645-713
- 待人工对 [收件人] 联系人详情｜浮层｜头像、名字、邮箱、「外部联系人」或「内部联系人」；按钮：编辑、复制邮箱、移除｜点芯片｜无｜components/email/compose/recipient-detail.tsx:73-139
- 待人工对 [收件人] 联系人补全｜下拉列表｜头像、姓名、组织、邮箱，匹配的字高亮；末尾「添加「{email}」/ 用这个邮箱地址」｜输入时｜↑↓ 选，Enter 或 Tab 确定，Esc 关｜components/email/compose/RecipientField.tsx:821-839
- 待人工对 [收件人] 多种提交方式｜规则｜回车、逗号、分号、空格（内容含 @）都能提交；粘贴多个地址自动拆开｜始终｜无｜components/email/compose/RecipientField.tsx
- 待人工对 [收件人] 行内提示｜文字信息｜联系人查不到，可以直接输入完整邮箱 / 没有匹配的联系人 / 这是你自己的地址 / 已在{field}里（带按钮「移到这里」）/ 「{text}」不是完整的邮箱地址，请补全或删掉 / 请至少填写一个收件人 / 「收件人」一栏不能为空｜对应情况｜无｜components/email/compose/RecipientField.tsx:393-398,604-617,788；components/email/compose/ComposePanel.tsx:1932-1935

## 24. 格式工具栏

- 原型同名 [格式·第一排] 加粗、斜体、下划线｜图标开关｜文字样式｜始终｜⌘B / ⌘I / ⌘U｜components/email/compose/ComposeEditor.tsx:933-947；keymap.ts:704-775
- 原型同名 [格式·第一排] 无序列表、有序列表｜图标开关｜列表｜始终｜⇧⌘8 / ⇧⌘7｜components/email/compose/ComposeEditor.tsx:955-962
- 原型同名 [格式·第一排] 链接｜图标按钮 + 浮层｜输入「链接地址」，按钮「应用」；已有链接时还有「移除链接」；选中文字再粘贴网址也会变成链接｜始终｜无｜components/email/compose/ComposeEditor.tsx:970,1169-1182
- 原型同名 [格式·第一排] 插入图片｜图标按钮 + 浮层｜输入「图片地址」点「插入」，或「从文件选择图片」；超过 4 MB 提示「图片 {name} 超过 4MB，请改用附件发送」；截图可以直接粘贴｜始终｜无｜components/email/compose/ComposeEditor.tsx:976,861,1194-1205
- 原型同名 [格式·第一排] 提及联系人（@），并加到收件人｜图标按钮｜插入 @ 并弹出联系人菜单｜始终｜输入 @｜components/email/compose/ComposeEditor.tsx:985
- 待人工对 [格式·第一排] 表格 ▸｜下拉｜插入：上方插入行、下方插入行、左侧插入列、右侧插入列；单元格：切换标题行、合并单元格、拆分单元格；删除：删除当前行、删除当前列、删除表格｜光标在表格里｜无｜components/email/compose/ComposeEditor.tsx:549-628
- 原型同名 [格式·第一排] 更多格式｜折叠按钮（最右）｜展开第二排；开合状态会记住｜始终｜无｜components/email/compose/ComposeEditor.tsx:1003
- 原型同名 [格式·第二排] 标题格式｜下拉｜正文、标题 1、标题 2、标题 3｜展开「更多格式」｜无｜components/email/compose/ComposeEditor.tsx:1013-1037
- 原型同名 [格式·第二排] 字体｜下拉｜默认字体、系统、衬线、等宽；没单独设置时提示「未单独设置 · 跟随默认」｜同上｜无｜components/email/compose/ComposeEditor.tsx:1039-1052
- 原型同名 [格式·第二排] 字号｜下拉｜默认（14）、12、13、14、16、18、24、30｜同上｜无｜components/email/compose/ComposeEditor.tsx:1054-1071
- 原型同名 [格式·第二排] 行距｜下拉（整封生效）｜默认（{value}）、1.15、1.3、1.5、1.75、2.0｜同上｜无｜components/email/compose/ComposeEditor.tsx:1073-1088
- 原型同名 [格式·第二排] 删除线｜图标开关｜文字样式｜同上｜⇧⌘S｜components/email/compose/ComposeEditor.tsx:1091
- 原型同名 [格式·第二排] 字体颜色｜色板浮层｜「默认」、5 个中性色、24 个颜色、「更多颜色」（系统取色器）｜同上｜无｜components/email/compose/ComposeEditor.tsx:1097-1103
- 原型同名 [格式·第二排] 高亮｜色板浮层｜「无」、5 个中性色、18 个颜色、「更多颜色」｜同上｜无｜components/email/compose/ComposeEditor.tsx:1110-1118
- 原型同名 [格式·第二排] 引用块、代码块、行内代码｜图标开关｜段落和文字样式｜同上｜⇧⌘B / ⌥⌘C / ⌘E｜components/email/compose/ComposeEditor.tsx:1124-1138
- 原型同名 [格式·第二排] 分割线｜图标按钮｜插入横线｜同上｜无｜components/email/compose/ComposeEditor.tsx:1146
- 待人工对 [格式·第二排] 插入表格｜图标按钮 + 网格浮层｜8 × 8 网格选大小，提示「{rows} 行 × {cols} 列」｜光标不在表格里｜无｜components/email/compose/ComposeEditor.tsx:463-517
- 原型同名 [格式·第二排] 撤销、重做｜图标按钮（最右）｜编辑器撤销和重做｜同上｜⌘Z / ⇧⌘Z（编辑器自带）｜components/email/compose/ComposeEditor.tsx:1153-1159

## 25. 正文编辑区与输入菜单

- 原型同名 [正文] 撰写正文…｜富文本编辑区｜空时显示占位；加载时骨架；从 Excel 或表格软件粘贴会变成表格｜始终｜无｜components/email/compose/ComposeEditor.tsx:1294；components/email/compose/editor-extensions.ts:374-402
- 原型同名 [斜杠菜单] 基础块｜输入 / 弹出（图标 + 名称 + 说明）｜标题 1（大号章节标题）、标题 2（中号小标题）、标题 3（小标题）、无序列表（圆点项目符号）、有序列表（编号列表）、引用块（引用一段文字）、代码块（等宽代码）、分割线（水平分隔线）｜在正文输入 /｜↑↓ 选，Enter 确定，Esc 关；可以打中文、英文、拼音过滤｜components/email/compose/editor-extensions.ts:195-278
- 原型同名 [斜杠菜单] 撰写动作｜同一菜单的第二组｜表格（插入 3×3 表格）、签名（在这里插入签名）、附件（选择要附上的文件）、资料库（从资料库选文件作附件）、润色（AI 润色这一段或选中的文字）、缩短（AI 把这一段改得更简短）、改正式（AI 把这一段改得更正式）、翻译（AI 把这一段中英互译）；当前不能用的不列｜在正文输入 /｜同上｜components/email/compose/editor-extensions.ts:278-318
- 原型同名 [@菜单] 联系人｜下拉（头像 + 姓名 + 邮箱，最多 6 条）｜选中后插入 @姓名并加到收件人，提示「已把「{name}」加到收件人」可撤销，连续多个合并成「已把 {n} 人加到收件人」；没结果「没有匹配的联系人」；失败「联系人查不到，稍后再试」｜在正文输入 @｜↑↓ Enter Esc｜components/email/compose/editor-suggest.tsx:145-203；components/email/compose/useRecipientUndo.ts:100-101
- 原型同名 [AI 改写结果] 已用 AI 改写选中的文字 / 已用 AI 改写正文 / 已换成 AI 新起草的回复｜提示条｜其他结果：先写点内容，或选中要改写的文字；改写期间正文又改过，这次没有替换；AI 没能改写；还没有配置 AI 模型，到设置里配好后再试。；AI 这次没有给出结果，正文没有改动。；AI 没能起草回复；AI 这次没有给出回复建议，正文没有改动｜用过 AI 后｜无｜components/email/compose/ComposePanel.tsx:777-924

## 26. 附件区与引用区

- 原型同名 [附件区] {n} 个附件 · {size} / 20 MB（· {n} 个失败）｜可折叠摘要行｜附件多时默认折叠，有上传或失败的自动展开；接近上限变黄，超出变红｜有附件｜无｜components/email/compose/AttachmentTray.tsx:236-268
- 原型同名 [附件区] 添加｜文字按钮｜选文件｜有附件｜⇧⌘A｜components/email/compose/AttachmentTray.tsx:270-277
- 待人工对 [附件区] 附件卡片｜卡片｜图片缩略图或类型图标 + 扩展名、文件名、大小、「上传中」和进度条｜每个附件｜无｜components/email/compose/AttachmentTray.tsx:113-215
- 原型同名 [附件区] 移除 {name}｜卡片右上 × 按钮｜移除，提示「已移除「{name}」」可撤销｜悬停或聚焦卡片｜无｜components/email/compose/AttachmentTray.tsx:155-168
- 待人工对 [附件区] 上传失败 + 重试上传 / 需要重新添加｜卡片出错状态｜重新传；恢复出来却没有原文件的只能重新添加｜失败｜无｜components/email/compose/AttachmentTray.tsx:190-212
- 待人工对 [附件区] 附件超限提示｜提示条｜「{name}」超过 20 MB，无法作为附件发送 / 附件总大小不能超过 20 MB，加上「{name}」就会超出 / 「{name}」没能上传｜对应情况｜无｜components/email/compose/useComposeAttachments.ts:254-290
- 原型同名 [附件区] 原邮件的附件没能加载，重新加载成功之前不能发送｜出错条 + 按钮「重新加载」｜重新读原附件｜转发｜无｜components/email/compose/ComposePanel.tsx:1954-1965
- 原型同名 [引用区] 引用原文 / 转发内容 / 原文｜可折叠区｜回复默认展开，转发默认收起；草稿里的复杂原文带「复杂格式原文已保真保留，发送时自动附在新内容之后」｜有引用内容｜无｜components/email/compose/ComposePanel.tsx:1985-2035

## 27. 发送确认、发送中、草稿提示

- 原型同名 [发送确认] 发送给 {n} 位收件人？｜确认弹窗｜先写原因（其中 {n} 位是公司外部的地址。/ 共 {n} 位收件人，超过 10 位时会先请你确认。），再写「点发送后 10 秒内仍可撤销。」；按收件人、抄送、密送分组列地址，外部的标「外部」；先显示 8 位，「+{n} 位」展开全部；「含 {n} 个附件」「{n} 个附件没有上传成功，不会随信发出。」；按钮「取消」「发送给 {n} 人」（提交中「正在发送…」）｜有外部地址、总人数超过 10，或有附件上传失败｜⌘↩ 确认，Esc 取消｜components/email/compose/ComposeDialogs.tsx:23-205
- 原型同名 [发送后] 「{subject}」{n} 秒后发给 {name}｜倒计时提示条 + 按钮「撤销」｜10 秒内撤销，提示「已撤销发送，邮件放回了撰写窗口」｜发送后｜⌘Z｜components/email/compose/pendingSends.ts:286,310-322；components/email/compose/outboundTitle.ts
- 原型同名 [发送后] 「{subject}」已发给 {name}｜成功提示条｜只说明结果｜发送成功｜无｜components/email/compose/outboundTitle.ts
- 原型同名 [发送后] 「{subject}」没有发给 {name} / 不确定邮件有没有发出，请先到「已发送」确认，再决定是否重发｜出错提示条 + 按钮「重新打开」｜说明「关掉也不会丢，下次在这里写信时会接着写。」；关掉后列表头出现「有 {n} 封没发出」｜发送失败或结果不明｜无｜components/email/compose/pendingSends.ts:222-253
- 原型同名 [发送后] 邮件正在发出，来不及撤销了 / 邮件已经发出，来不及撤销了｜提示条｜撤销太晚｜撤销失败｜无｜components/email/compose/pendingSends.ts:293-294
- 待人工对 [发送后] 按规则自动放行的信被撤回｜提示条｜写明撤回原因（规则撤销、授权撤销、后台重启、应用退出、等待过久、原因不明）｜AI 按规则发的信被后台撤回｜无｜components/email/compose/pendingSends.ts:453-473
- 原型同名 [草稿] 已存为草稿｜提示条 + 按钮「打开草稿」「丢弃」｜「丢弃」只有刚新建的草稿才有｜存草稿并关闭后｜无｜components/email/compose/draftActions.ts:57-89
- 原型同名 [草稿] 草稿已保存到草稿箱｜提示条｜没关窗口的保存｜⌘S 后｜无｜components/email/compose/ComposePanel.tsx:1404
- 原型同名 [草稿] 草稿已删除 / 已丢弃未保存的更改｜提示条 + 按钮「撤销」｜8 秒内放回｜删除或丢弃后｜⌘Z｜components/email/compose/draftActions.ts:35-49；components/email/compose/ComposePanel.tsx:1442
- 原型同名 [草稿] 草稿没能保存，内容已保留｜出错提示条 + 按钮「重新打开」｜重新打开撰写｜保存失败｜无｜components/email/compose/ComposePanel.tsx:1167-1175
- 待人工对 [草稿] 保存时的补充说明｜提示条副文字｜{n} 个附件没有上传成功，没存进草稿 / 收件人框里没写完的「{text}」没有保存｜对应情况｜无｜components/email/compose/ComposePanel.tsx:1077,1142
- 待人工对 [草稿] 原来的位置正被占用，内容已经留着，下次写邮件时会接着写 / 没能放回撰写窗口，已存到草稿箱｜提示条（前者带按钮「写邮件」）｜撤销后内容放不回原位时的去处｜撤销发送或丢弃时位置被占｜无｜components/email/compose/draftActions.ts:117-150

## 28. 资料库选择弹窗（从撰写打开）

- 原型同名 [选附件弹窗] 从资料库选择｜弹窗（660px）｜说明「选中的文件会作为附件随邮件发出，原文件仍留在资料库里。」｜Mac 桌面版｜无｜components/library/LibraryFilePickerDialog.tsx:300-325
- 原型同名 [选附件弹窗] 按文件夹 / 搜索｜分段（2 项）｜切换两种找法，选中的文件跨页签累加｜始终｜无｜components/library/LibraryFilePickerDialog.tsx:327-335
- 原型同名 [选附件弹窗] 按文件夹｜左树右列表｜左边文件夹树，右边当前文件夹的文件（勾选框、图标、名称、路径），「加载更多」；空「这个文件夹里没有文件」；出错带「重新加载」｜按文件夹页签｜无｜components/library/LibraryFilePickerDialog.tsx:125-195,338-375
- 原型同名 [选附件弹窗] 搜索｜搜索框 + 结果列表｜边输边搜；空结果和出错各有说明｜搜索页签｜Esc 先清搜索框｜components/library/LibraryFilePickerDialog.tsx:197-260,376-385
- 原型同名 [选附件弹窗] 已选 {n} 个、取消、添加为附件｜文字信息 + 按钮｜没选中时「添加为附件」禁用；选了文件后点遮罩不关｜始终｜无｜components/library/LibraryFilePickerDialog.tsx:370-388

## 29. ⌘K 命令面板里和撰写有关的命令

- 原型同名 [⌘K·正在写的邮件 · {subject}] 发送、存草稿、AI 重新起草回复（换掉正文）、AI 改写：润色 / 缩短 / 改得更正式 / 中英互译、添加附件、从资料库添加附件、插入签名、显示抄送、显示密送、丢弃（草稿为删除草稿）｜命令｜条件和按钮一致｜正在写信｜同按钮｜components/email/compose/ComposePanel.tsx:1625-1724

## 未启用（不要画进原型）

1. 线程侧栏和线程合并视图：`components/email/ThreadSidebar.tsx`、`ThreadBundle.tsx` 全仓没有挂载。
2. 详情工具栏旧的「起草回复」主按钮和工具栏 AI 按钮：已退役（EmailToolbar.tsx:951-958），AI 入口是右下悬浮按钮和 ⌘J。
3. 删除邮件的快捷键 ⌘⌫：keymap.ts:468 标了 `wired: false`，按了没有反应。
4. 列表行悬停时的删除按钮：已退役（inbox.css:599 注释）。
5. 撰写窗口空附件时的大块拖放区：已移除（AttachmentTray.tsx 末尾注释），只有拖进来时的遮罩。
6. 撰写底部「{n} 个附件随转发一并带上」：组件里有（ComposePanel.tsx:2036-2040），但只在「不是转发」时才显示，而后端只给转发收原附件（mail_write.py:2055-2060），前端取预案时也不带附件，所以数量总是 0，不会出现。
7. 源码没有引用的文案（对应功能不存在）：
   - 批量条：batchbar.aiClassify（批量 AI 分析）、aiDraft（AI 批量起草）、translate（批量翻译）、estimate；batchToast 的 running、comingSoon、cancelTitle、cancelBody、cancelStop、cancelForce、cancelKeep
   - 搜索筛选：search.filter.allMailboxes、any、since7d、since30d
   - 详情：emailDetail.notionOpen、threadCount、viewSource、viewSourceBlocked；ai.compose；toolbar.more；translate.banner；llm.loading、llm.status.*
   - 撰写：compose.attachTray.showMore、showLess；compose.chars（字数）；compose.editor.bgColor
   - 其他：mailbox.inbox、mailbox.sent；toolbarToast.llmOkDry；davmailReauth.initial.triggerButton

## 待确认

1. 撰写预填失败的提示文案写「点「重试」」，按钮实际叫「重新加载」：文案和按钮不一致，不确定以哪个为准。
2. 斜杠菜单里「表格」归在「撰写动作」组：按代码如实写了，不确定是不是有意分在这组。
3. 正文撤销 / 重做 ⌘Z / ⇧⌘Z 是编辑器自带的，keymap.ts 没有登记，快捷键帮助里也就看不到；是否算产品承诺的快捷键待定。
4. 首次登录 Microsoft 365 授权（davmailReauth.initial.*）和邮件列表提示条「重新登录」用同一个弹窗组件，但出现在初次设置流程里；本清单只写了重新登录那一种，首次授权应由设置 / 初次设置清单覆盖。
