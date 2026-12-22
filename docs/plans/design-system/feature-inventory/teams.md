# Teams 功能清单

路径都相对 `frontend/src/shared/`。Teams 没有在 keymap.ts 登记专用快捷键，也没有往 ⌘K 注册自己的命令（⌘K 里只有「跳转到 Teams」这条导航命令）；下面写到的快捷键都是组件内处理。整个 Teams 区域没有任何右键菜单。
Teams 占用主标签：会话在页内切换，不为每个会话开标签。选中的会话重启后恢复。行号大多已用 grep 核对，个别可能差几行，按组件名和文案找。

## 1. 页面外壳

- 待人工对 [外壳] 列表栏 + 会话区双栏｜布局｜左边会话列表（可拖宽、可折叠，和邮件列表同一套机制），右边会话｜窗口 ≥1024｜`[` `]` 折叠 / 展开｜components/layout/TeamsLayout.tsx:62-118
- 原型同名 [外壳] 单栏｜布局｜先看列表，选中后会话盖住列表｜窗口 <1024｜无｜components/layout/TeamsLayout.tsx:66-118
- 原型同名 [外壳] 返回列表｜图标按钮（左箭头）｜取消选中，回到列表｜窗口 <1024 且已选会话｜无｜components/layout/TeamsLayout.tsx:86-100
- 待人工对 [外壳] 面包屑标题｜文字信息｜主标签标题显示当前会话名｜已选会话｜无｜components/layout/TeamsLayout.tsx:35
- 原型同名 [外壳] Microsoft Teams 尚未启用或连接｜整页空状态｜说明「Teams 集成默认关闭。请前往「设置 → 账户与同步」启用并登录 Microsoft Teams。」｜Teams 未启用时进到此页｜无｜components/layout/TeamsLayout.tsx:37-58
- 原型同名 [外壳] 前往 Teams 设置｜按钮｜打开设置的「账户与同步」｜同上｜无｜components/layout/TeamsLayout.tsx:45-54
- 原型同名 [外壳] 选择一个 Teams 会话｜空状态｜说明「从左侧列表选择单聊、群聊、频道或会议消息，也可通过搜索定位历史记录」｜没选会话｜无｜components/layout/TeamsLayout.tsx:108-115
- 待人工对 [外壳] 聊聊这个 Teams 对话｜右下角悬浮按钮｜打开 AI 对话并带上当前会话｜已选会话且 AI 对话没开｜⌘J｜assistant/modal/ChatModalFab.tsx:48；components/layout/TeamsLayout.tsx:119-120
- 原型同名 [外壳] AI 对话侧栏 / 浮窗｜面板｜按会话记住各自的 AI 会话；侧栏形态和「会话洞察」互斥，开一个会收起另一个｜打开后｜⌘J｜assistant/modal/AssistantChatModal.tsx:105-245
- 待人工对 [导航] Teams 导轨图标 + 待处理数徽标｜导航项｜进入 Teams；徽标是待处理项数｜启用并连接 Teams 后才出现，排在邮件下面｜无｜navigation/registry.ts:339-350
- 待人工对 [导航] Teams 悬停浮层｜浮层列表｜最近 30 个会话；每行有图标、名称（未读或待处理加粗）、待处理数或未读圆点、相对时间；点行打开；空时「暂无 Teams 会话」｜悬停导轨图标｜无｜components/layout/peek/TeamsPeekList.tsx:24-88

## 2. 会话列表头部

- 待人工对 [列表头] Teams + 数量徽标｜文字信息｜标题和已载入会话数｜数量在列表有内容时显示｜无｜components/teams/TeamsConversationList.tsx:380-395
- 原型同名 [列表头] 立即同步｜图标按钮｜触发一次同步，同步中转圈；提示「已触发 Teams 同步」/「触发 Teams 同步失败」｜未启用、已暂停、同步中禁用｜无｜components/teams/TeamsConversationList.tsx:397-412
- 原型同名 [列表头] 频道管理｜图标按钮（#，开关）｜展开 / 收起下方频道面板｜常驻｜无｜components/teams/TeamsConversationList.tsx:414-428
- 原型同名 [列表头] 暂停同步 / 恢复同步｜图标按钮（开关）｜提示「已暂停 Teams 同步（零出网请求）」「已恢复 Teams 同步」「切换 Teams 同步状态失败」；暂停时高亮｜常驻｜无｜components/teams/TeamsConversationList.tsx:325-329,430-450
- 原型同名 [列表头·提示条] Teams 登录已过期（或企业 30 天会话到期），请重新授权以恢复同步｜红色提示条｜文字信息｜登录已失效｜无｜components/teams/TeamsConversationList.tsx:454-490
- 原型同名 [列表头·提示条] Teams 登录即将到期（{status}）｜黄色提示条｜文字信息｜登录快到期｜无｜components/teams/TeamsConversationList.tsx:474
- 原型同名 [列表头·提示条] 重新登录授权｜按钮｜打开重新登录弹窗（第 13 节）｜上面两种提示条里｜无｜components/teams/TeamsConversationList.tsx:478-487
- 原型同名 [列表头·进度] 正在拉取 Teams 会话列表… / 同步中：{synced}/{total} 个会话 · {messages} 条消息｜文字 + 进度条｜还显示正在同步的会话名｜同步中｜无｜components/teams/TeamsConversationList.tsx:491-535
- 原型同名 [列表头·进度] 上次同步 {time} · {count} 个会话｜文字信息｜无操作｜不在同步且有上次同步时间｜无｜components/teams/TeamsConversationList.tsx:538-545

## 3. 频道面板（列表内嵌展开，不是浮层）

- 原型同名 [频道面板] Teams 频道关注｜文字信息｜面板标题｜点「频道管理」后｜无｜components/teams/TeamsChannelsPopover.tsx:59
- 原型同名 [频道面板] 同步远端频道｜按钮｜从 Teams 重新拉频道列表｜面板打开｜无｜components/teams/TeamsChannelsPopover.tsx:62-80
- 原型同名 [频道面板] 关闭｜图标按钮（×）｜收起面板｜面板打开｜无｜components/teams/TeamsChannelsPopover.tsx:82-92
- 原型同名 [频道面板] {团队} / {频道} + 同步策略｜列表行｜点行打开频道；策略值：全量同步、仅同步提及、仅同步元数据、已忽略｜有频道｜无｜components/teams/TeamsChannelsPopover.tsx:103-135
- 原型同名 [频道面板] 关注（全量同步） / 已关注｜行内按钮（开关）｜关注后全量同步，取消后只同步提及；提示「已关注频道（切换为全量同步）」「已取消关注（切换为仅同步提及）」「更新频道关注状态失败」｜每行｜无｜components/teams/TeamsChannelsPopover.tsx:39-45,136-150
- 原型同名 [频道面板] 暂无已加入的 Teams 频道 / 加载中… / 出错 + 重新加载｜状态｜出错时可重新加载｜对应状态｜无｜components/teams/TeamsChannelsPopover.tsx:92-102

## 4. 搜索与筛选

- 原型同名 [列表搜索] 搜索本地 Teams 消息…｜输入｜搜本机已同步的消息，边输边搜｜常驻｜无｜components/teams/TeamsConversationList.tsx:560-575
- 原型同名 [列表搜索] 清除｜图标按钮（×）｜清空搜索，回到会话列表｜有输入｜无｜components/teams/TeamsConversationList.tsx:575-584
- 待人工对 [筛选] 会话筛选｜横排单选胶囊（可横向滚动）｜8 项：全部、待处理、提及我、未读、单聊、群聊、频道、会议｜没在搜索时｜无｜components/teams/TeamsConversationList.tsx:50-60,586-612
- 原型同名 [搜索结果] {count} 条本地结果 / 正在搜索…｜文字信息｜无操作｜搜索中｜无｜components/teams/TeamsConversationList.tsx:620-626
- 原型同名 [搜索结果] 在 Teams 上搜更早消息｜按钮｜改为查 Teams 服务端历史；结果区上方和空状态里各有一个｜有搜索词｜无｜components/teams/TeamsConversationList.tsx:628-638,662-671
- 原型同名 [搜索结果] 中文检索至少需要 2 个字｜文字信息｜无操作｜只输了 1 个中文字｜无｜components/teams/TeamsConversationList.tsx:641-643
- 待人工对 [搜索结果] 结果行｜列表行｜会话名、相对时间、「发件人: 片段」；点了打开会话并定位到那条消息｜有结果｜无｜components/teams/TeamsConversationList.tsx:675-705
- 原型同名 [搜索结果] 没有匹配的本地消息｜空状态｜说明「可点击上方「在 Teams 上搜更早消息」查询服务端历史」｜没有结果｜无｜components/teams/TeamsConversationList.tsx:656-672
- 原型同名 [搜索结果] 搜索失败 / 请稍后重试｜错误状态 + 按钮「重新加载」｜重新搜索｜搜索出错｜无｜components/teams/TeamsConversationList.tsx:648-655
- 待人工对 [搜索结果] 骨架 5 行｜加载状态｜无操作｜第一次取结果时｜无｜components/teams/TeamsConversationList.tsx:644-647

## 5. 会话行

- 待人工对 [会话行] 整行｜列表行｜点了在右侧打开会话；当前会话高亮｜有会话｜无｜components/teams/TeamsConversationList.tsx:80-110
- 原型同名 [会话行] 头像｜图形｜单聊圆形头像或姓名首字；群聊最多 4 人拼图；频道 #、会议日历、备忘书本图标；未读时右上圆点（「有未读消息」）｜每行｜无｜components/teams/TeamsConversationList.tsx:112-124；components/teams/TeamsAvatar.tsx:72-184
- 待人工对 [会话行] 会话名｜文字信息｜未读或待处理时加粗；没名字时用：私聊会话、未命名群聊、未命名频道、未命名会议、个人备忘、未命名 Teams 会话｜每行｜无｜components/teams/TeamsConversationList.tsx:80-140
- 待人工对 [会话行] 相对时间｜文字信息｜最后一条消息的时间｜每行｜无｜components/teams/TeamsConversationList.tsx:135-143
- 原型同名 [会话行] 消息预览 / [草稿]｜文字信息｜有草稿时显示「[草稿]」加草稿内容；没消息时「暂无消息预览」｜每行｜无｜components/teams/TeamsConversationList.tsx:144-155
- 原型同名 [会话行] {count} 条待回复｜标记｜无操作｜有待处理项｜无｜components/teams/TeamsConversationList.tsx:158-166
- 待人工对 [会话行] @ + 未读提及数｜标记｜无操作｜有未读提及｜无｜components/teams/TeamsConversationList.tsx:167-176
- 原型同名 [会话行] 仅同步提及 / 仅同步元数据｜标记｜说明这个会话只同步了一部分｜策略不是全量｜无｜components/teams/TeamsConversationList.tsx:177-188
- 待人工对 [列表状态] 骨架 7 行｜加载状态｜无操作｜第一次载入｜无｜components/teams/TeamsConversationList.tsx:700-708
- 原型同名 [列表状态] 无法加载 Teams 会话 / 请检查后台服务连接后重试｜错误状态 + 按钮「重新加载」｜重新加载｜载入出错｜无｜components/teams/TeamsConversationList.tsx:709-716
- 原型同名 [列表状态] 暂无 Teams 会话 / 同步完成后，符合筛选条件的对话会显示在这里｜空状态 + 按钮「立即同步」｜触发同步；同步中标题换成「正在拉取 Teams 会话列表…」｜列表为空｜无｜components/teams/TeamsConversationList.tsx:717-736

## 6. 会话头部

- 待人工对 [会话头] 头像 + 会话名｜文字信息｜无操作｜常驻｜无｜components/teams/TeamsConversationView.tsx:1221-1232
- 待人工对 [会话头] 类型徽标｜标记｜单聊、群聊、频道、会议、备忘｜常驻｜无｜components/teams/TeamsConversationView.tsx:1233-1235
- 待人工对 [会话头] 同步策略徽标｜标记｜仅同步提及、仅同步元数据、已忽略｜策略不是「全量同步」｜无｜components/teams/TeamsConversationView.tsx:1236-1243
- 原型同名 [会话头] 含外部成员｜标记｜悬停提示「此会话包含外部租户或访客成员」｜有外部成员｜无｜components/teams/TeamsConversationView.tsx:1244-1252
- 原型同名 [会话头] {count} 位成员｜文字按钮｜打开成员浮层（第 12 节）；备忘不可点｜成员数大于 0｜无｜components/teams/TeamsConversationView.tsx:1255-1269
- 待人工对 [会话头] 同步新鲜度｜文字信息｜取值：实时同步已连接、刚刚同步、{n} 秒前同步、{n} 分钟前同步、{n} 小时前同步、{n} 天前同步、Teams 同步已暂停、请求被限流，同步已暂时降频、登录状态已失效，请前往设置重新登录｜常驻｜无｜components/teams/TeamsConversationView.tsx:936-965,1270-1282
- 原型同名 [会话头·右 1] 刷新会话消息与头像｜图标按钮｜重取会话、消息、发送队列和头像｜常驻｜无｜components/teams/TeamsConversationView.tsx:1286-1306
- 原型同名 [会话头·右 2] 搜索本会话消息｜图标按钮（开关）｜展开 / 收起会话内搜索条｜常驻｜无｜components/teams/TeamsConversationView.tsx:1308-1322
- 原型同名 [会话头·右 3] 会话成员｜图标按钮（开关）｜打开成员浮层（第 12 节）｜不是备忘｜无｜components/teams/TeamsConversationView.tsx:1324-1371
- 原型同名 [会话头·右 4] 同步已读｜图标按钮｜把已读位置写回 Teams；提示「已标为已读并同步到 Teams」「已更新本地已读位置」「标为已读失败」｜有已载入的消息｜无｜components/teams/TeamsConversationView.tsx:1373-1387
- 原型同名 [会话头·右 5] 在 Teams 打开｜图标按钮｜在 Teams 客户端 / 网页打开这个会话｜会话有链接｜无｜components/teams/TeamsConversationView.tsx:1389-1403
- 原型同名 [会话头·右 6] 在 Teams 标签页打开｜带文字按钮｜从抽屉跳到 Teams 页并选中这个会话｜只在抽屉里（第 15 节）｜无｜components/teams/TeamsConversationView.tsx:1405-1418
- 原型同名 [会话头·右 7] 会话洞察｜图标按钮（开关）+ 数量徽标｜打开 / 收起右侧洞察栏；徽标 = 未处理的建议草稿 + 待处理项，超过 99 显示 99+｜常驻；徽标只在洞察栏关着且数量大于 0 时出现｜无｜components/teams/TeamsConversationView.tsx:1420-1440

## 7. 会话内搜索条

- 原型同名 [会话搜索] 搜索本会话消息…｜输入｜在当前会话里搜｜打开搜索条后｜无｜components/teams/TeamsConversationView.tsx:1445-1462
- 原型同名 [会话搜索] 含云端历史｜勾选框｜同时查 Teams 服务端历史｜同上｜无｜components/teams/TeamsConversationView.tsx:1463-1470
- 原型同名 [会话搜索] 关闭会话搜索｜图标按钮（×）｜收起搜索条｜同上｜无｜components/teams/TeamsConversationView.tsx:1471-1483
- 原型同名 [会话搜索] {count} 条匹配｜文字信息｜无操作｜有结果｜无｜components/teams/TeamsConversationView.tsx:1503
- 待人工对 [会话搜索] 结果行｜列表行｜发件人、片段、时间；点了跳到那条消息并高亮｜有结果｜无｜components/teams/TeamsConversationView.tsx:1505-1530
- 原型同名 [会话搜索] 此会话中未找到匹配消息 / 加载中… / 会话内搜索失败 + 重新加载｜状态｜出错可重新加载｜对应状态｜无｜components/teams/TeamsConversationView.tsx:1486-1502

## 8. 会话顶部提示与会议条

- 原型同名 [提示条] 无权限访问此外部会话或会议聊天（已停止同步重试）｜文字信息｜无操作｜会话被拒绝访问｜无｜components/teams/TeamsConversationView.tsx:1535-1541
- 待人工对 [会议条] 会议名 + 时间｜文字信息｜无操作｜会议聊天，且有关联日程或逐字稿｜无｜components/teams/TeamsConversationView.tsx:1545-1580
- 原型同名 [会议条] {count} 份逐字稿｜标记｜无操作｜有逐字稿｜无｜components/teams/TeamsConversationView.tsx:1564
- 原型同名 [会议条] 在日历中查看｜按钮｜打开日历并展开对应日程｜有关联日程｜无｜components/teams/TeamsConversationView.tsx:1582-1596
- 原型同名 [会议条] 查看逐字稿｜按钮｜打开逐字稿弹窗（第 14 节）｜有逐字稿｜无｜components/teams/TeamsConversationView.tsx:1597-1610

## 9. 消息流

- 待人工对 [消息流] 打开时的位置｜行为｜依次按：指定的消息、未读线、底部｜打开会话｜无｜components/teams/TeamsConversationView.tsx:600-900
- 待人工对 [消息流] 看过即记已读｜行为｜更新本机阅读位置；设置「查看时自动向 Teams 同步已读状态」开着时同时写回 Teams（默认关）｜消息已看到｜无｜components/teams/TeamsConversationView.tsx:880-932
- 原型同名 [消息流] 加载更早的历史消息｜按钮｜取更早一页；滚到顶也会自动取；失败提示「加载更早消息失败」｜还有更早消息｜无｜components/teams/TeamsConversationView.tsx:162-175,766
- 待人工对 [消息流] 日期分隔｜文字信息｜今天、昨天或日期｜跨天处｜无｜components/teams/TeamsConversationView.tsx:176-186
- 原型同名 [消息流] 以下为未读消息｜分隔线｜无操作｜有未读｜无｜components/teams/TeamsConversationView.tsx:187-198
- 原型同名 [消息流] 系统 / 通话事件｜居中胶囊｜单条直接显示内容；连续多条合成「{count} 条系统 / 通话事件」，点了展开 / 收起｜有这类事件｜无｜components/teams/TeamsMessageItem.tsx:197-265
- 待人工对 [消息流] 回到底部｜悬浮按钮｜滚到最新消息｜没在底部时｜无｜components/teams/TeamsConversationView.tsx:1690-1708
- 待人工对 [消息流] 跳转高亮｜行为｜被定位的消息高亮约 2.5 秒｜跳转后｜无｜components/teams/TeamsConversationView.tsx:160-240
- 待人工对 [消息流] 骨架｜加载状态｜无操作｜第一次载入｜无｜components/teams/TeamsConversationView.tsx:1640-1648
- 原型同名 [消息流] 暂无消息｜空状态｜说明二选一：「同步后将显示此会话的消息」「当前会话为「仅同步提及」策略，仅拉取提及你的消息」｜没有消息｜无｜components/teams/TeamsConversationView.tsx:1655-1665
- 原型同名 [消息流] 消息流加载失败 / 请重试或检查本地存储状态｜错误状态 + 按钮「重新加载」｜重新加载｜出错｜无｜components/teams/TeamsConversationView.tsx:1649-1654

### 9.1 单条消息

- 待人工对 [消息] 消息排布｜布局｜两种：自己的消息居右、别人居左（默认）；全部居左。在设置「将「我发送的」Teams 消息置于右侧」里切换，会话页没有切换按钮｜按设置｜无｜components/teams/TeamsMessageItem.tsx:455-800；components/settings/TeamsSettingsSection.tsx:314-328
- 待人工对 [消息] 同一人连续消息合并｜行为｜后面几条不再显示头像和名字，悬停才显示时间｜同一人短时间内连发｜无｜components/teams/TeamsMessageItem.tsx:615-660
- 原型同名 [消息] 发件人头像、名字、时间｜文字信息｜没名字时「未知成员」；自己发的带「我」｜每组第一条｜无｜components/teams/TeamsMessageItem.tsx:319,700-776
- 原型同名 [消息] BOT｜标记｜机器人消息｜机器人发的｜无｜components/teams/TeamsMessageItem.tsx:741-745
- 原型同名 [消息] @我｜标记｜全部居左时整条还有左侧色条｜提到我｜无｜components/teams/TeamsMessageItem.tsx:746-753
- 原型同名 [消息] HIGH / URGENT｜标记｜重要程度｜对方设了重要程度｜无｜components/teams/TeamsMessageItem.tsx:754-761
- 原型同名 [消息] 已发送｜图标（勾）｜悬停提示「已发送」｜自己发的且没删｜无｜components/teams/TeamsMessageItem.tsx:636-645,762-770
- 原型同名 [消息] (已编辑)｜文字信息｜无操作｜消息编辑过｜无｜components/teams/TeamsMessageItem.tsx:628-632,771-783
- 原型同名 [消息] 该消息已被删除｜文字信息｜代替正文｜消息已删除｜无｜components/teams/TeamsMessageItem.tsx:344-348
- 待人工对 [消息] 频道帖标题｜文字信息｜无操作｜频道主帖有标题｜无｜components/teams/TeamsMessageItem.tsx:336-342
- 原型同名 [消息] 引用块｜可点区块｜显示被引用的人和内容，没有内容时「引用了一条消息」；点了跳到原消息｜消息引用了别的消息｜无｜components/teams/TeamsMessageItem.tsx:350-372
- 待人工对 [消息] 富文本正文｜内容｜链接、列表、代码、表情、正文内图片等按原样显示｜有正文｜无｜components/teams/TeamsMessageItem.tsx:374-392
- 待人工对 [消息] @ 提及标签｜标记｜正文里没体现的提及补在正文下｜有额外提及｜无｜components/teams/TeamsMessageItem.tsx:393-411
- 原型同名 [消息·图片] 图片｜可点缩略图｜悬停「查看大图」，点了开大图弹窗；取不到时「媒体已删除或不可用」｜有图片｜无｜components/teams/TeamsMessageItem.tsx:86-140
- 原型同名 [消息·图片] 已在资料库｜徽标按钮｜跳到资料库里的那个文件｜图片已收进资料库｜无｜components/teams/TeamsMessageItem.tsx:70-84,124-138
- 待人工对 [消息·附件] 附件条｜文字信息｜类型图标、文件名、类型：图片、文件、卡片、贴纸、会议录制、链接；不可用时「媒体已删除或不可用」｜有非图片附件｜无｜components/teams/TeamsMessageItem.tsx:143-170
- 原型同名 [消息·附件] 已在资料库 / 在 Teams 中打开此消息｜行内按钮｜前者跳到资料库文件；没进资料库时是后者，打开原消息｜每个附件｜无｜components/teams/TeamsMessageItem.tsx:165-195
- 待人工对 [消息] 表情回应｜标记｜表情 + 数量，只显示，不能点｜有回应｜无｜components/teams/TeamsMessageItem.tsx:439-453
- 原型同名 [消息·频道] 展开 {count} 条回复 / 收起 {count} 条回复｜文字按钮｜在主帖下展开回复列表｜频道主帖有回复｜无｜components/teams/TeamsMessageItem.tsx:665-720,800-845

### 9.2 消息悬停工具条（从左到右）

- 原型同名 [消息工具条] 引用回复｜图标按钮｜把这条放进输入区上方的引用条｜悬停或键盘聚焦；没删除｜无｜components/teams/TeamsMessageItem.tsx:488-500
- 原型同名 [消息工具条] 回复此主题｜图标按钮｜输入区改为回复这个频道主题｜频道主帖｜无｜components/teams/TeamsMessageItem.tsx:501-518
- 原型同名 [消息工具条] 复制消息｜图标按钮｜复制标题和正文；提示「已复制消息内容」｜有文字内容｜无｜components/teams/TeamsMessageItem.tsx:519-537
- 原型同名 [消息工具条] 用 AI 拟定回复｜图标按钮｜打开 AI 对话并自动发出起草请求（不直接发送）｜没删除｜无｜components/teams/TeamsMessageItem.tsx:538-550；components/teams/TeamsConversationView.tsx:1118-1130
- 原型同名 [消息工具条] 新建事项｜图标按钮｜打开新建事项弹窗（第 11 节）｜没删除｜无｜components/teams/TeamsMessageItem.tsx:551-568
- 原型同名 [消息工具条] 关联到已有事项｜图标按钮｜打开关联弹窗（第 11 节）｜没删除｜无｜components/teams/TeamsMessageItem.tsx:569-588
- 原型同名 [消息工具条] 撤回消息｜图标按钮｜先弹确认｜自己发的、没删除｜无｜components/teams/TeamsMessageItem.tsx:591-603
- 原型同名 [消息工具条] 在 Teams 中打开此消息｜图标按钮｜在 Teams 打开｜消息有链接；已删除的消息也保留这一个｜无｜components/teams/TeamsMessageItem.tsx:604-614

### 9.3 消息相关弹窗

- 原型同名 [大图弹窗] 查看大图｜弹窗｜放大看图，点外面或 Esc 关｜点图片｜Esc｜components/teams/TeamsConversationView.tsx:1810-1830
- 原型同名 [撤回确认] 撤回这条 Teams 消息？｜确认弹窗｜说明「将在 Microsoft Teams 中软删除此消息，本地会保留已删除标记且无法撤销。」；按钮「取消」「撤回消息」；提示「消息已撤回」「撤回消息失败」｜点撤回｜Esc 取消｜components/teams/TeamsConversationView.tsx:1086-1092,1833-1848

### 9.4 发送中的消息（排在消息流末尾）

- 待人工对 [发送状态] 状态标记｜标记｜消息流里会出现：即将发送、正在发送、已发送、确认发送状态中…、发送失败｜自己刚发的消息，直到同步回来｜无｜components/teams/TeamsOutboundItem.tsx:48-125；components/teams/teamsMessageHelpers.ts:431-437,548-575
- 原型同名 [发送状态] 将于 {seconds} 秒后发送 / 即将发出…｜文字 + 进度条｜倒计时，共 10 秒｜排队中｜无｜components/teams/TeamsOutboundItem.tsx:127-133,190-208
- 原型同名 [发送状态] 撤销｜按钮｜取消发送，内容放回输入框；提示「已撤销发送」「撤销发送失败」｜排队中｜无｜components/teams/TeamsOutboundItem.tsx:137-151；components/teams/TeamsConversationView.tsx:1041-1045
- 原型同名 [发送状态] 重试发送｜按钮｜重新排队；提示「已重新加入发送队列」「重试发送失败」｜发送失败｜无｜components/teams/TeamsOutboundItem.tsx:153-167
- 原型同名 [发送状态] 丢弃｜按钮｜丢弃这条；提示「已丢弃草稿」「丢弃失败」｜发送失败｜无｜components/teams/TeamsOutboundItem.tsx:169-183
- 原型同名 [发送状态] 引用 {sender} / 回复频道主题｜文字信息｜无操作｜带引用或回复主题｜无｜components/teams/TeamsOutboundItem.tsx:210-226
- 待人工对 [发送状态] 提及标签、附件标签｜标记｜无操作｜带提及或附件｜无｜components/teams/TeamsOutboundItem.tsx:228-262
- 待人工对 [发送状态] 错误码 + 原因｜文字信息｜无操作｜发送失败｜无｜components/teams/TeamsOutboundItem.tsx:262-274
- 原型同名 [发送状态] 正在向 Teams 确认发送结果，不会自动重发｜文字信息｜无操作｜结果未知｜无｜components/teams/TeamsOutboundItem.tsx:275-280

## 10. 输入区（会话底部）

- 原型同名 [输入区] 当前无权限向此会话发送消息｜文字信息｜输入停用｜没有发送权限｜无｜components/teams/TeamsComposer.tsx:1157-1163
- 原型同名 [输入区] 引用 {sender} / 回复频道主题｜上下文条｜显示要回复的内容；右侧 ×「取消引用或主题回复」｜点了引用回复或回复此主题｜无｜components/teams/TeamsComposer.tsx:1108-1155
- 原型同名 [输入区] 输入 Markdown 消息，输入 @ 提及成员…｜多行输入（自动增高）｜写消息；粘贴图片 / 文件会变成附件｜常驻｜⌘↩ 发送、⌘B 加粗、⌘I 斜体、⌘U 下划线、⇧⌘X 删除线、⌘K 插入链接（这里不开命令面板）｜components/teams/TeamsComposer.tsx:1420-1495
- 待人工对 [输入区] 松开以添加图片或附件｜拖放遮罩｜松手加为附件｜拖文件进来｜无｜components/teams/TeamsComposer.tsx:1048-1056
- 待人工对 [输入区] 提及会话成员｜候选列表｜每人「@姓名」、邮箱、「外部」「机器人」标记；没有结果「没有匹配的会话成员」｜输入 @ 或点 @ 按钮｜↑ ↓ 选择，↩ / Tab 选定，Esc 关｜components/teams/TeamsComposer.tsx:1057-1105,1435-1457

### 10.1 操作按钮（从左到右；没展开格式栏时和输入框同一行，展开后移到下方）

- 原型同名 [操作按钮] 格式工具栏｜图标按钮（开关）｜展开 / 收起 10.2 的格式栏｜常驻｜无｜components/teams/TeamsComposer.tsx:871-892
- 原型同名 [操作按钮] 表情符号｜图标按钮 → 浮层｜4 个分类：常用、表情、手势、办公；点一个插到光标处｜常驻｜无｜components/teams/TeamsComposer.tsx:894；components/teams/TeamsEmojiPicker.tsx:20-130
- 原型同名 [操作按钮] 添加附件或图片｜图标按钮（选文件，可多选）｜单个上限 15 MB；频道只收 PNG / JPEG / GIF / WebP；上传中「正在暂存…」；提示「单个附件不能超过 15 MB」「暂存附件失败」「频道暂只支持发送图片（PNG / JPEG / GIF / WebP）」｜常驻｜无｜components/teams/TeamsComposer.tsx:640-725,896-930
- 原型同名 [操作按钮] 从资料库选附件｜图标按钮｜打开资料库选文件弹窗（同 mail.md 第 28 节）｜Mac 桌面版｜无｜components/teams/TeamsComposer.tsx:931-945
- 原型同名 [操作按钮] 插入 @ 提及｜图标按钮｜打开成员候选｜有成员｜无｜components/teams/TeamsComposer.tsx:946-962
- 原型同名 [操作按钮] AI 帮写｜图标按钮（窄时只有图标，宽时带「AI 帮写」文字）｜打开 AI 对话侧栏并自动发出起草请求｜Teams 页；抽屉里没有｜无｜components/teams/TeamsComposer.tsx:964-990
- 原型同名 [操作按钮] ⌘↩ 发送｜文字信息｜快捷键提示｜Teams 页｜无｜components/teams/TeamsComposer.tsx:994-1001
- 原型同名 [操作按钮] 发送｜图标按钮｜进发送队列，10 秒内可撤销；提示「消息已进入发送队列」「发送消息失败」｜有正文或附件、没在上传时可点｜⌘↩｜components/teams/TeamsComposer.tsx:1003-1030

### 10.2 格式栏（展开后，从左到右）

- 原型同名 [格式栏] 加粗｜图标按钮｜对选中文字加 Markdown 标记｜格式栏展开｜⌘B｜components/teams/TeamsComposer.tsx:1172-1181
- 原型同名 [格式栏] 斜体｜图标按钮｜同上｜同上｜⌘I｜components/teams/TeamsComposer.tsx:1184-1193
- 原型同名 [格式栏] 下划线｜图标按钮｜同上｜同上｜⌘U｜components/teams/TeamsComposer.tsx:1196-1205
- 原型同名 [格式栏] 删除线｜图标按钮｜同上｜同上｜⇧⌘X｜components/teams/TeamsComposer.tsx:1208-1217
- 原型同名 [格式栏] 项目符号列表｜图标按钮｜同上｜同上｜无｜components/teams/TeamsComposer.tsx:1223-1232
- 原型同名 [格式栏] 编号列表｜图标按钮｜同上｜同上｜无｜components/teams/TeamsComposer.tsx:1235-1244
- 原型同名 [格式栏] 高亮文本｜图标按钮｜同上｜同上｜无｜components/teams/TeamsComposer.tsx:1250-1259
- 原型同名 [格式栏] 标题｜图标按钮｜同上｜同上｜无｜components/teams/TeamsComposer.tsx:1262-1271
- 原型同名 [格式栏] 清除选中格式｜图标按钮｜去掉选中文字的格式标记｜同上｜无｜components/teams/TeamsComposer.tsx:1274-1283
- 原型同名 [格式栏] 引用块｜图标按钮｜加引用标记｜同上｜无｜components/teams/TeamsComposer.tsx:1289-1298
- 原型同名 [格式栏] 插入链接｜图标按钮｜打开链接输入条｜同上｜⌘K｜components/teams/TeamsComposer.tsx:1301-1310
- 原型同名 [格式栏] 行内代码｜图标按钮｜加行内代码标记｜同上｜无｜components/teams/TeamsComposer.tsx:1313-1322
- 原型同名 [格式栏] 代码块｜图标按钮｜加代码块｜同上｜无｜components/teams/TeamsComposer.tsx:1325-1334
- 原型同名 [格式栏·右端] 切换实时预览｜图标按钮（开关）｜显示 / 隐藏「效果预览」，默认开｜同上｜无｜components/teams/TeamsComposer.tsx:1338-1352
- 原型同名 [格式栏·右端] 清空草稿｜图标按钮｜清掉正文和附件｜同上｜无｜components/teams/TeamsComposer.tsx:1355-1370
- 原型同名 [链接条] 文字框、网址框、确认、×｜输入 + 按钮｜文字框占位「插入链接」，网址框占位「请输入链接 URL（https://…）」，确认按钮写死为「OK」｜点插入链接后｜↩ 应用，Esc 关｜components/teams/TeamsComposer.tsx:1374-1418

### 10.3 输入框下方

- 原型同名 [输入区] 效果预览｜内容区｜按 Teams 发出后的样子显示正文｜格式栏展开、预览开着且有正文｜无｜components/teams/TeamsComposer.tsx:1500-1520
- 待人工对 [输入区] 附件条｜标签 + ×｜缩略图或图标、文件名、大小；×「移除附件 {name}」｜有附件｜无｜components/teams/TeamsComposer.tsx:1521-1562
- 原型同名 [输入区] 正在保存草稿… / 草稿已自动保存 / 草稿保存失败｜文字信息｜停止输入约 0.6 秒后自动存；切走再回来草稿和附件都在｜对应状态｜无｜components/teams/TeamsComposer.tsx:1563-1578
- 待人工对 [输入区] 支持 10 秒撤销｜文字信息｜无操作｜格式栏展开｜无｜components/teams/TeamsComposer.tsx:1579-1590

## 11. 会话洞察栏（右侧 288px；抽屉里在会话下方）

- 原型同名 [洞察栏] 会话洞察与事项｜文字信息 + 关闭 ×｜收起洞察栏｜栏打开；默认打开｜无｜components/teams/TeamsAiSidebar.tsx:383-399
- 原型同名 [洞察栏·快捷] 交给 Agent 处理｜按钮｜打开 AI 对话并自动发出请求；提示「已将此 Teams 会话上下文填入 AI 对话」｜常驻｜无｜components/teams/TeamsAiSidebar.tsx:358-371,404-414
- 原型同名 [洞察栏·快捷] 关联到事项｜按钮（开关）｜在按钮下展开关联面板｜常驻｜无｜components/teams/TeamsAiSidebar.tsx:416-426
- 原型同名 [洞察栏·快捷] 关注此群聊 / 已开启群关注｜按钮（开关）｜提示「已开启群聊自动跟进关注」「已取消群聊关注」「切换群聊关注失败」｜常驻，所有会话类型都有｜无｜components/teams/TeamsAiSidebar.tsx:255-270,428-443

### 11.1 关联面板

- 待人工对 [关联面板] 关联 Teams 对话到事项｜标题 + 关闭 ×｜收起面板｜点「关联到事项」后｜无｜components/teams/TeamsMatterLinkPopover.tsx:96-110
- 原型同名 [关联面板] 关联范围｜单选｜「整段会话」「仅引用消息 #{id}」｜有定位的消息或主题时｜无｜components/teams/TeamsMatterLinkPopover.tsx:112-134
- 原型同名 [关联面板] 搜索事项标题…｜输入｜过滤候选｜面板打开｜无｜components/teams/TeamsMatterLinkPopover.tsx:136-148
- 原型同名 [关联面板] 候选事项 + 关联 / 已关联｜列表行 + 按钮｜点「关联」；提示「已关联到事项「{title}」」「关联事项失败」；空「没有可关联的进行中事项」；加载中；出错可重新加载｜面板打开｜无｜components/teams/TeamsMatterLinkPopover.tsx:149-192

### 11.2 Agent 建议草稿

- 原型同名 [建议草稿] Agent 建议草稿（{count}）｜分区标题｜空时「暂无 Agent 建议回复」；有内容时说明「草稿由 Agent 起草，绝不自动发送」｜常驻｜无｜components/teams/TeamsAiSidebar.tsx:458-468
- 待人工对 [建议草稿] 草稿卡片｜卡片｜正文、附件标签｜有草稿｜无｜components/teams/TeamsAiSidebar.tsx:488-522
- 原型同名 [建议草稿] 已填入输入框 · 发送后自动移除｜标记｜卡片变淡｜填入过｜无｜components/teams/TeamsAiSidebar.tsx:497-507
- 原型同名 [建议草稿] 跨会话发送提醒：{detail}｜警告条｜说明二选一：「内容来源于其他已读会话（{sources}），未在目标会话中读取」「消息引用的信息未从当前目标会话读取，请注意勿外泄敏感内容」｜内容来自别的会话｜无｜components/teams/TeamsAiSidebar.tsx:524-542
- 原型同名 [建议草稿] 引用上下文来源（{count}）｜列表｜来源会话名｜有来源｜无｜components/teams/TeamsAiSidebar.tsx:544-563
- 原型同名 [建议草稿] 检测到外发链接（{count}）｜列表｜正文里的链接｜正文有链接｜无｜components/teams/TeamsAiSidebar.tsx:565-582
- 原型同名 [建议草稿] 填入输入框｜按钮｜正文、引用、提及、附件一起放进输入框；提示「已将建议草稿填入输入框」｜每张卡片｜无｜components/teams/TeamsAiSidebar.tsx:585-601
- 原型同名 [建议草稿] 批准并发送｜按钮（主）｜直接进发送队列，不再弹确认；提示「建议回复已加入发送队列」「批准发送失败」｜每张卡片｜无｜components/teams/TeamsAiSidebar.tsx:311-320,603-621
- 原型同名 [建议草稿] 丢弃｜按钮｜提示「已丢弃草稿」「丢弃失败」｜每张卡片｜无｜components/teams/TeamsAiSidebar.tsx:322-331,623-635

### 11.3 待我处理

- 原型同名 [待处理] 待我处理（{count}）｜分区标题｜空「当前没有待处理事项」；加载中…；出错「更新待处理状态失败」+ 重新加载｜常驻｜无｜components/teams/TeamsAiSidebar.tsx:644-664
- 待人工对 [待处理] 待处理卡片｜卡片｜原因标签（@提及你、向你提问、请求跟进）、时间、「发件人: 内容」两行｜有待处理｜无｜components/teams/TeamsAiSidebar.tsx:666-697
- 原型同名 [待处理] 定位消息｜按钮｜跳到那条消息｜每张卡片｜无｜components/teams/TeamsAiSidebar.tsx:699-708
- 原型同名 [待处理] 已解决｜按钮｜提示「已标记为已解决」｜每张卡片｜无｜components/teams/TeamsAiSidebar.tsx:709-721
- 原型同名 [待处理] 稍后（1小时）｜按钮｜固定推迟 1 小时；提示「已推迟 1 小时提醒」｜每张卡片｜无｜components/teams/TeamsAiSidebar.tsx:722-734
- 原型同名 [待处理] 忽略｜按钮｜提示「已忽略此待处理项」｜每张卡片｜无｜components/teams/TeamsAiSidebar.tsx:735-747
- 原型同名 [待处理] 新建事项｜按钮｜打开新建事项弹窗，带上这条消息｜每张卡片｜无｜components/teams/TeamsAiSidebar.tsx:748-770
- 原型同名 [待处理] 关联到已有事项｜按钮｜打开关联弹窗，带上这条消息｜每张卡片｜无｜components/teams/TeamsAiSidebar.tsx:771-793

### 11.4 对话摘要

- 原型同名 [摘要] 对话摘要｜分区标题｜无操作｜常驻｜无｜components/teams/TeamsAiSidebar.tsx:805
- 原型同名 [摘要] 生成摘要 / 刷新｜按钮｜有未读时做未读摘要（当天也有消息则连今日摘要一起做），否则做今日摘要；提示「已更新对话摘要」「生成对话摘要失败」｜自动摘要已开且 AI 可用｜无｜components/teams/TeamsAiSidebar.tsx:807-836
- 原型同名 [摘要] 摘要模型设置｜图标按钮｜打开设置的 AI 页并滚到 Teams 摘要那一项｜常驻｜无｜components/teams/TeamsAiSidebar.tsx:837-856
- 原型同名 [摘要] 尚未开启自动摘要。开启后默认使用轻量模型（Haiku）提炼未读与今日对话要点。｜说明 + 按钮「开启未读对话摘要」｜开启并马上生成｜没开自动摘要且没有摘要｜无｜components/teams/TeamsAiSidebar.tsx:870-887
- 原型同名 [摘要] 空状态｜文字信息｜二选一：「暂无未读或今日消息摘要，有新消息时将自动更新」（已开）、「暂无对话摘要（开启 AI 分析或有新消息后自动生成）」｜没有摘要｜无｜components/teams/TeamsAiSidebar.tsx:888-893
- 原型同名 [摘要] 正在生成摘要… / 加载中… / 出错 + 重新加载｜状态｜出错可重新加载｜对应状态｜无｜components/teams/TeamsAiSidebar.tsx:857-869,895-898
- 待人工对 [摘要] 摘要卡片｜卡片｜标签「未读摘要」或「今日摘要」、摘要正文、话题列表（标题: 内容）｜有摘要｜无｜components/teams/TeamsAiSidebar.tsx:899-940
- 原型同名 [摘要] 引用来源｜按钮组｜「{发件人} #{id}」或「跳转引用 #{id}」，点了跳到那条消息｜摘要有引用｜无｜components/teams/TeamsAiSidebar.tsx:941-954

### 11.5 从消息建事项 / 关联事项的弹窗

- 原型同名 [新建事项弹窗] 新建事项｜弹窗｜通用新建事项弹窗，标题按消息预填；建好后关联这条消息、把发件人加为干系人；提示「已新建事项「{title}」并关联 Teams 消息」+ 按钮「打开」、「新建事项失败」｜消息工具条或待处理卡片点「新建事项」｜Esc 关｜components/teams/TeamsMessageMatterActions.tsx:70-225
- 原型同名 [关联弹窗] 关联 Teams 消息到已有事项｜弹窗｜说明「将「{name}」作为证据关联到进行中的事项。」｜点「关联到已有事项」｜Esc 关｜components/teams/TeamsMessageMatterActions.tsx:227-325
- 原型同名 [关联弹窗] 搜索事项标题…｜输入｜过滤候选｜弹窗打开｜无｜components/teams/TeamsMessageMatterActions.tsx:328-340
- 原型同名 [关联弹窗] 候选行（状态、标题）+ 关联 / 已关联｜列表行 + 按钮｜提示「已关联到事项「{title}」」带「撤销」、「关联事项失败」；空「没有可关联的进行中事项」｜弹窗打开｜无｜components/teams/TeamsMessageMatterActions.tsx:180-200,342-392

## 12. 成员浮层

- 原型同名 [成员浮层] 会话成员（{count}）｜标题｜无操作｜点「会话成员」或「{count} 位成员」｜Esc 关｜components/teams/TeamsMembersPopover.tsx:183-189
- 原型同名 [成员浮层] 刷新成员列表｜图标按钮｜从 Teams 重取成员｜常驻｜无｜components/teams/TeamsMembersPopover.tsx:191-208
- 原型同名 [成员浮层] 添加成员｜按钮（开关）｜在成员列表和添加面板之间切换｜只有群聊｜无｜components/teams/TeamsMembersPopover.tsx:209-222
- 原型同名 [成员浮层] 筛选成员姓名或邮箱…｜输入｜过滤｜成员列表｜无｜components/teams/TeamsMembersPopover.tsx:366-382
- 待人工对 [成员浮层] 成员行｜列表行｜头像、姓名、邮箱；空「暂无已同步成员」；加载中…｜成员列表｜无｜components/teams/TeamsMembersPopover.tsx:384-411
- 原型同名 [成员浮层] @提及｜行内图标按钮｜在输入框加「@姓名」并关浮层｜每行｜无｜components/teams/TeamsMembersPopover.tsx:413-427
- 原型同名 [成员浮层] 发私信｜行内图标按钮｜打开（没有就建）和这个人的单聊；提示「已切换到单聊会话」「打开私聊失败」｜不是单聊｜无｜components/teams/TeamsMembersPopover.tsx:145-163,428-449
- 原型同名 [成员浮层] 在 Teams 中管理成员｜文字按钮｜在 Teams 打开会话｜不是群聊且有链接｜无｜components/teams/TeamsMembersPopover.tsx:455-466
- 原型同名 [添加面板] 搜索同事姓名或邮箱添加到群聊…｜输入 + 清除 ×｜搜公司通讯录，最多 15 条｜添加面板｜无｜components/teams/TeamsMembersPopover.tsx:226-255
- 待人工对 [添加面板] 已选的人｜标签 + ×「移除」｜取消选中｜选了人｜无｜components/teams/TeamsMembersPopover.tsx:257-277
- 原型同名 [添加面板] 候选人｜列表行（多选）｜姓名、邮箱；已在群里的停用并写「已在群中」；空「未找到匹配的联系人」；加载中；出错 + 重新加载｜有搜索词｜无｜components/teams/TeamsMembersPopover.tsx:279-335
- 原型同名 [添加面板] 共享全部聊天记录 / 不共享历史记录｜勾选框（文字随勾选变）｜默认勾选共享｜选了人｜无｜components/teams/TeamsMembersPopover.tsx:339-350
- 原型同名 [添加面板] 添加到群聊（{count}）｜按钮｜提示「已添加成员到群聊」「添加成员失败」｜选了人｜无｜components/teams/TeamsMembersPopover.tsx:351-361

## 13. 重新登录弹窗

- 原型同名 [重新登录] 重新登录 Microsoft Teams｜弹窗｜说明「按企业安全策略（常见 30 天上限），授权过期后需重新完成一次交互登录；已有本地历史不受影响，登录成功后将自动续传最新会话。」｜点「重新登录授权」｜Esc 关｜components/teams/TeamsReauthDialog.tsx:80-89
- 原型同名 [重新登录] 当前账号、凭据状态、预计到期时间、上次静默刷新｜文字信息｜账号没有时「未记录账号」；状态为剩余时间或「已过期 / 需重新登录」；后两项有值才显示｜弹窗打开｜无｜components/teams/TeamsReauthDialog.tsx:91-124
- 待人工对 [重新登录] Teams 登录与管理仅在桌面客户端中可用｜文字信息｜登录按钮停用｜网页版｜无｜components/teams/TeamsReauthDialog.tsx:125-127
- 原型同名 [重新登录] 取消 / 打开 Teams 登录窗口｜按钮｜后者弹出登录窗口；提示「Teams 重新授权成功，正在同步最新消息」「Teams 重新授权失败」｜弹窗打开｜无｜components/teams/TeamsReauthDialog.tsx:50-72,128-146

## 14. 会议逐字稿弹窗

- 原型同名 [逐字稿] 会议名、时间 ·「{count} 条发言 · {speakers} 位发言人」｜标题｜没有会议名时「会议逐字稿」｜点「查看逐字稿」｜Esc 或点外面关｜components/teams/TeamsTranscriptViewer.tsx:101-130
- 原型同名 [逐字稿] 在资料库中打开｜按钮｜跳到资料库里的逐字稿文件｜逐字稿已在资料库｜无｜components/teams/TeamsTranscriptViewer.tsx:132-145
- 原型同名 [逐字稿] 搜索逐字稿内容…｜输入｜按内容或发言人过滤｜载入后｜无｜components/teams/TeamsTranscriptViewer.tsx:148-164
- 待人工对 [逐字稿] 发言人筛选｜单选胶囊｜「全部发言人」+ 每位发言人｜有发言人｜无｜components/teams/TeamsTranscriptViewer.tsx:166-203
- 待人工对 [逐字稿] 发言条目｜列表｜发言人（没有时「未知发言人」）、时间点、正文；点时间点会滚到并高亮这一条，不播放录音｜载入后｜无｜components/teams/TeamsTranscriptViewer.tsx:94-98,218-255
- 原型同名 [逐字稿] 没有匹配的发言记录 / 加载逐字稿失败 + 重新加载 / 骨架｜状态｜出错可重新加载｜对应状态｜无｜components/teams/TeamsTranscriptViewer.tsx:205-217

## 15. 「Teams 对话证据」抽屉（会话视图嵌在别的页面里）

- 原型同名 [抽屉] Teams 对话证据｜抽屉 + 关闭｜在今天页、日历日程详情、事项资料里直接看会话并定位到那条消息｜从这三处点开 Teams 来源｜Esc｜components/today/TodaySurface.tsx:460-500；components/calendar/CalendarTeamsSection.tsx:360-390；components/matters/ResourceDrawer.tsx:550-575
- 待人工对 [抽屉] 和 Teams 页的差别｜布局｜洞察栏在会话下方；多「在 Teams 标签页打开」；输入区没有「AI 帮写」和「⌘↩ 发送」提示；其余功能相同｜抽屉里｜无｜components/teams/TeamsConversationView.tsx:1205-1440；components/teams/TeamsComposer.tsx:964-1001

## 未启用（不要画进原型）

1. 会话头部的消息排布切换按钮：文案 header.layoutSplitTip / layoutLeftTip / layoutSplitSavedToast / layoutLeftSavedToast 源码没有引用，切换只在设置里。
2. 会话头部的「AI 助手」按钮：header.openAgent / openAgentTip 没有引用，入口是右下悬浮按钮。
3. 「查看新消息」按钮：stream.scrollToNewMessages 没有引用，只有「回到底部」。
4. 「立即发送」按钮：composer.sendImmediate 没有引用。
5. 附件「存入资料库」：attachment.saveToLibrary / savedToLibrary / openInLibraryTip / openInTeamsTip / savedToLibraryToast / alreadyInLibraryToast / saveToLibraryFailed 没有引用，消息附件只有「已在资料库」。
6. 向大群或含外部成员的会话发送前的勾选确认：proposals.audienceConfirmRequired / audienceConfirmLabel / audienceConfirmUnknownLabel、outbound.retryAudienceConfirm 没有引用；代码固定传「未确认」（TeamsAiSidebar.tsx:613），重试按钮也不带确认，后端也固定为不要求确认（src/teams/send_guard.py:682）。
7. 其他没有引用的文案：message.lightboxClose、composer.emojiQuickReactions、aiSidebar.actionsTitle、proposals.discardedCompleted。
8. 消息流里的「草稿」「待确认」「已撤销」「已丢弃」状态：组件会画，但进消息流的只有即将发送、正在发送、已发送、确认中、失败五种（teamsMessageHelpers.ts:431-437）。待确认的草稿只在洞察栏出现。

## 待确认

1. 「关注此群聊」在单聊、频道、会议、备忘里也会显示：代码没有按会话类型判断，文案却写群聊，不确定是不是有意的。
2. 链接输入条的确认按钮写死「OK」，没有中文文案。
3. 「刷新成员列表」失败时提示的是「添加成员失败」（TeamsMembersPopover.tsx:141），疑似用错文案。

## 相邻范围（不在本清单，提醒别漏）

- AI 对话里的 Teams 建议回复卡和发送审批卡（assistant/tools/teams/TeamsReplyProposalCard.tsx）属于 AI 对话清单。
- 日程详情里的「Teams 会议」区：打开会议聊天、解除关联、关联 Teams 聊天、获取逐字稿、查看逐字稿（components/calendar/CalendarTeamsSection.tsx）属于日历清单。
- Teams 的启用、登录、同步间隔、保留天数、消息排布、自动已读（components/settings/TeamsSettingsSection.tsx）属于设置清单。
