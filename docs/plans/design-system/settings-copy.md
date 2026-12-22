# 设置和运维文案改写表

规则见 [frontend/DESIGN.md](../../../frontend/DESIGN.md) 第 9、10 节。本表给「设置和运维」那一批迁移使用，产品里的文案还没改。

- 需要重写的 104 条列在下面，左边是现在的，右边是改后的。英文同步改。
- 另有 63 条只缺句号，补上即可，不单独列出。
- 单位从标题挪到输入框后面。默认值写进输入框的占位。先确认控件能显示，再删说明里的那句。
- 说明里删掉「重启后台服务后生效」之前，先确认改这一项会出现顶部的重启横幅。
- 从说明里拿掉的限制和技术细节没有作废，挪到「高级」或悬停提示。例如每个文件夹最多读取多少封，会影响更早邮件的标记和归档，这句要保留在悬停提示里。
- `ai.enabled`、`labs.groupAgents` 两组界面上已经没有引用，迁移时确认后删除，不用改写。
- 每改好一条，从 `frontend/tests/shared/settingsCopy.baseline.json` 里删掉对应的行。

键名都省略了开头的 `settings.`。


## 通用与外观、账户与同步

| 键 | 现在 | 改成 |
|---|---|---|
| `accounts.source.helper` | 选择 MailAgent 如何读写你的邮件。切换后需重启后台服务才生效。 | 选择 MailAgent 怎样读写你的邮件。 |
| `accounts.teams.enable.label` | 启用 Microsoft Teams 集成 | 同步 Teams |
| `accounts.teams.helper` | 作为一等本地信源同步单聊、群聊、频道与会议消息；默认关闭，需手动启用并登录。凭证仅保存在本机应用数据目录中。 | 把单聊、群聊、频道和会议消息同步到这台电脑，需要先登录。登录凭据只保存在这台电脑上。 |
| `accounts.teams.enable.helper` | 关闭时零后台进程、零出网请求，导轨与搜索入口完全隐藏。 | 关闭后不再连接 Teams，主菜单和搜索里也不再出现。 |
| `accounts.teams.autoMarkRead.helper` | 默认关闭：在 MailAgent 里查看消息只更新本地阅读位置，不会向对方发送已读回执或清除原生客户端未读数。 | 关闭时，在这里看消息不会发出已读回执，Teams 里的未读数也不变。 |
| `accounts.teams.messageLayout.helper` | 默认开启：采用左右分列气泡呈现（自己居右、他人居左）；关闭则恢复全部居左的紧凑时间线视图。 | 关闭后，所有消息都靠左排列。 |
| `accounts.teams.pauseSync.helper` | 一键停止所有 Teams 出网请求；本地已同步消息与全文检索仍可离线查看。 | 暂停后不再连接 Teams，已经同步的消息照常能看、能搜。 |
| `accounts.teams.retention.helper` | 留空则默认跟随服务端删除/撤回；填入天数（如 90）将定期清理早于该期限的本地消息与媒体缓存。 | 超过这个天数的本地消息和媒体会被清理。留空时跟随 Teams 上的删除和撤回。 |
| `accounts.davmail.advanced.helper` | 你自己运行的 DavMail 的地址和端口。默认地址 127.0.0.1，收信端口 1143，发信端口 1025，日历端口 1080。 | 连接你自己运行的 DavMail 时才需要填。 |
| `accounts.davmail.folderSizeLimit.label` | 每个文件夹最多读取（封） | 每个文件夹最多读取 |
| `accounts.davmail.folderSizeLimit.helper` | DavMail 每次只读取每个文件夹里最近的这么多封邮件。邮箱里有上万封邮件又不限制时，每次同步都要把整个文件夹读一遍，容易超时，新邮件会收不进来。代价是更早的邮件读不到：不会再同步进来，在这里标记或归档它们也不会同步到邮箱。已经保存在这台电脑上的邮件不受影响。默认 500；填 0 表示 MailAgent 不管这一项。 | 只读取每个文件夹里最近的这么多封，更早的不会同步进来。填 0 表示不由 MailAgent 控制。 |
| `accounts.davmail.readReconcile.helper` | 在 Outlook 或网页版 Outlook 里把邮件标为已读后，本地收件箱的未读数会跟着更新（仅收件箱，仅「未读→已读」单向，不影响已读→未读或旗标）。每 5 分钟检查一次，默认关闭。 | 在 Outlook 里标为已读后，这里的收件箱也会变成已读。每 5 分钟检查一次，反过来不生效。 |
| `accounts.calendar.caldav.enabled.label` | 启用 CalDAV 日历同步 | 同步 Exchange 日历 |
| `accounts.calendar.caldav.enabled.helper` | 开启后从 DavMail CalDAV 周期性拉取 Exchange 日历进本地。 | 通过 DavMail 读取日历。 |
| `accounts.calendar.caldav.poll.label` | 检查间隔（秒） | 检查间隔 |
| `accounts.calendar.reminderLead.label` | 会前提醒提前量（分钟） | 会前多久提醒 |
| `folder.section.helper` | 选择要同步进 MailAgent 的文件夹；邮件将享受 AI 分类、写入 Notion、全文搜索等完整能力。默认一个不选。 | 选中的文件夹也会同步进来，和收件箱一样能分类、搜索、写入 Notion。 |
| `folder.window.maxMessages.label` | 单文件夹上限（封） | 每个文件夹最多同步 |
| `sync.dateMode.helper` | 相对：只把最近 N 天的邮件写入 Notion，每天自动往后推；固定：只写入某一天之后的邮件。更早的邮件仍保存在这台电脑上。 | 「相对」只写入最近几天的邮件，「固定」只写入某一天之后的。更早的邮件仍保存在这台电脑上。 |

## 模型与 AI

| 键 | 现在 | 改成 |
|---|---|---|
| `ai.enabledModels.label` | 启用模型列表 | 可选的模型 |
| `ai.apiBase.label` | 网关 base URL | 网关地址 |
| `ai.apiBase.helper` | （含网址，不抄录） | 兼容 Anthropic Messages 协议的地址。 |
| `ai.model.helper` | 对话和没有单独设置模型的后台 AI 任务默认使用（需重启）；邮件预处理的模型在团队页的预处理配置里单独设置 | 对话和没有单独设置模型的 AI 任务都用它。邮件预处理的模型在团队页设置。 |
| `ai.cache.enabled.label` | 启用提示词缓存 | 缓存提示词 |
| `ai.toolPrefs.helper` | 为每个工具选择审批方式：免审批（AI 直接执行）、需批准（先等你批准）或禁用。默认值是推荐设置（常用且能撤回的操作免审批）；只影响你在场的对话，定时 Agent 与飞书对话不受影响。 | 决定 AI 用每个工具前要不要等你批准。只影响你在场时的对话，定时 Agent 和飞书对话不受影响。 |
| `aiMemory.desc` | AI 会把对话中你的持久偏好与事实（如「回复邮件永远用中文」）整理进一份本机记忆文件，让之后的对话不用重复交代。记忆只存在这台电脑上。 | AI 从对话里记下你的长期偏好，以后不用重复交代。只保存在这台电脑上。 |
| `aiMemory.capture.helper` | 每轮对话结束后在后台提取值得长期记住的信息并合并进记忆。关闭后 AI 不再从对话中学到任何新东西（已有记忆保留，可在下方身份文档中查看或编辑）。默认开启。 | 关闭后，AI 不再从对话中记住新内容，已有的记忆保留。 |
| `aiMemory.retrieval.helper` | 每轮对话把记忆内容提供给 AI 作背景。关闭后 AI 立即「失忆」——不再参考任何已记住的偏好（记忆文件本身不删除）。保存即生效。默认开启。 | 关闭后，AI 回答时不再参考已有的记忆，记忆本身不删除。 |
| `memoryCaptureModel.helper` | 每记住一轮对话会调用一次这个模型，建议用快速便宜的小模型（如 claude-haiku-5-5）。留空时用默认的 Haiku。修改后需重启后台服务生效。 | 每记住一轮对话会调用一次，建议选便宜的小模型。留空时用默认的 Haiku。 |
| `userMdCompile.desc` | 将 AI 从对话中捕获的偏好类记忆合并进 user.md，手动触发后立即生效。 | 把 AI 从对话里记下的偏好合并进 user.md。 |
| `standingDocs.desc` | 查看并手动编辑 4 份身份文档（SOUL / AGENT / RULES / USER）与自动维护的记忆（memory）。修改立即生效于下一次对话。 | AI 每次对话都会读的 4 份身份文档，以及自动维护的记忆。 |
| `imageGenModel.desc` | 对话里生成或编辑图片时所用的模型。只能选 OpenAI 或 OpenAI 兼容协议的服务商。保存即生效，不需重启。 | 对话里生成或编辑图片时使用。 |
| `imageGenModel.helper` | 候选集 = 「模型服务商」里已启用的 OpenAI / OpenAI 兼容服务商的已启用模型。留空时，对话里请求画图会提示先来这里配置。 | 只列出 OpenAI 和 OpenAI 兼容服务商里已启用的模型。留空时不能在对话里画图。 |
| `execPolicy.helper` | 助手运行命令 / 读写文件默认每次都需你审批。这里是你经「总是允许」为精确操作建立的白名单：命中的操作免审批直接执行，其余仍每次询问。放宽某条规则请删除后重新创建（不支持原地编辑，避免悄悄变宽）。 | AI 运行命令或读写文件前都会问你。选过「总是允许」的操作列在这里，不再询问；要放宽某一条，删除后重新创建。 |
| `providers.helper` | 管理 AI 用到的模型服务商：官方 API、OpenAI 或 Anthropic 兼容的中转服务、本机模型可以同时添加。「默认」服务商沿用你之前在网关里填的配置，已选的模型不受影响。 | 官方 API、兼容的中转服务和本机模型可以同时添加。「默认」沿用你之前填的网关配置。 |
| `providers.keyPool.helper` | 每行一个备用 API Key。主 API Key 被限流时自动换用备用的，恢复后切回主 API Key，以便继续命中提示词缓存、节省费用。 | 每行一个。主 API Key 被限流时自动换用，恢复后换回主 API Key。 |
| `providers.test.label` | 连通性测试 | 测试连接 |
| `providers.privacyMask.helper` | 发给这个服务前，先在本机把 API Key、证件号、手机号、邮箱和自定义规则匹配到的内容换成占位符，回复到达后再自动换回。脱敏出错时，这次请求不会发出。 | 发送前先在这台电脑上把敏感信息换成占位符，收到回复再换回。脱敏出错时，这次请求不会发出。 |
| `privacyMask.helper` | 发给模型服务商前，在本机把敏感信息换成占位符，回复和工具参数里再自动还原。只对开启了「出站隐私脱敏」的服务商生效；这里只记录命中次数，不保存原文。 | 只对开启了这一项的服务商生效。这里只记录命中次数，不保存原文。 |
| `skillPacks.helper` | 从 GitHub 仓库（owner/repo 或链接）、npm 包（npm:@scope/pkg）、下载地址或本地路径安装第三方技能。先看预览、检查内容和声明，再确认安装。装好的技能会出现在上方的技能列表里。 | 可以从 GitHub 仓库、npm 包、下载地址或本地路径安装。先预览内容和声明，再确认安装。 |
| `usageDashboard.title` | AI 用量与缓存监控 | AI 用量 |
| `usageDashboard.helper` | 统一汇总对话、群聊、自动化与邮件处理的 Token 消耗、提示词缓存命中率、估算美元账单，以及最近 50 条连通性探测与调用失败日志。 | 对话、群聊、自动化和邮件处理的用量、缓存命中率和估算费用。 |
| `systemCapabilities.web.tavily.helper` | 留空时用 DuckDuckGo 搜索，在国内网络下无法使用；填入 Tavily API Key 后改用 Tavily，国内可以访问。多个 Key 用逗号隔开，额度用完自动换下一个。只保存在这台电脑上，保存后立即生效。 | 留空时用 DuckDuckGo 搜索，在中国大陆网络下无法使用。多个 Key 用逗号隔开，额度用完自动换下一个。 |
| `systemCapabilities.calendar.title` | 日历工具（聊天） | 对话里的日历工具 |
| `systemCapabilities.calendar.desc` | 让助手在聊天中读写日历（列出 / 查看 / 改期 / 回复邀请 / 删除）；与「技能」列表里的日历技能开关无关（那个只管对外提供的技能接口）。 | 让 AI 在对话中查看、改期、删除日程和回复邀请。和「技能」列表里的日历技能互不影响。 |
| `imFeishu.desc` | 在飞书私聊里与这台电脑上的 AI 助手对话（同一份记忆与人设）。这里看得到：连不连得上、绑定了谁、飞书里能用哪些工具、批过哪些操作。 | 在飞书私聊里和这台电脑上的 AI 对话，用的是同一份记忆。 |
| `imFeishu.tools.desc` | 飞书是权限收紧的一档场合（飞书账号被盗 ≠ 你的电脑被盗）。下面是固定规则，不是可改的设置。 | 飞书账号被盗时，别人也能用这里的工具，所以权限比桌面上更严。规则固定，不能修改。 |
| `imFeishu.web.desc` | 开启后 AI 在飞书里可以搜网页 / 读网页。默认关：网页内容不可信，且飞书账号被盗不等于你的电脑被盗。开启后每次调用仍要在卡片上批准。 | 开启后，AI 能在飞书对话里搜索和读取网页，每次都要在卡片上批准。网页内容不一定可信。 |

## 工具与 MCP

| 键 | 现在 | 改成 |
|---|---|---|
| `connectors.managed.desktopModes.cua_driver.desc` | 复用已签名的 CuaDriver.app 在后台投递事件，支持跨桌面空间读窗、后台点击输入与浏览器标签页状态读取，不抢夺鼠标和窗口焦点。 | 通过 CuaDriver 在后台操作其他应用的窗口，不抢鼠标和焦点。 |
| `connectors.managed.desktopModes.agent_desktop.desc` | 使用内置 agent-desktop 通过系统无障碍接口操作可见桌面窗口（兼容旧配置）。 | 只能操作当前看得见的窗口，用来兼容旧配置。 |
| `connectors.managed.modes.isolated_profile.desc` | 由 MailAgent 托管的独立持久化浏览器配置，后台静默运行且零 Chrome 远程调试弹窗；支持一键从已有 Chrome 导入登录态或打开专属窗口手动登录。 | 在后台使用一个单独的浏览器，不影响你正在用的 Chrome。可以从 Chrome 导入登录状态，也可以打开窗口手动登录。 |
| `mcp.page.intro` | 让外部 Agent（如 Notion Custom Agent、Claude Code）通过 MCP 协议读取邮件、日历、报告等内容。每个外部 Agent 用一个单独的访问密钥，权限按密钥分配。 | 让 Notion、Claude Code 等外部 Agent 使用这里的邮件、日历和报告。每个 Agent 用单独的访问密钥。 |
| `mcp.guide.intro` | Notion 等云端 Agent 只能访问公网 HTTPS 地址，必须配置公网地址；Claude Code、Cursor 等本机客户端可以直接用本机地址。 | Notion 等云端 Agent 要用公网地址，Claude Code 等本机客户端用本机地址就行。 |
| `mcp.localUrl.label` | 本机 Streamable HTTP 地址 | 本机地址 |
| `mcp.sseUrl.label` | 本机 HTTP+SSE 地址 | 本机地址（旧版客户端用） |
| `mcp.tools.helper` | 外部 Agent 能看到的工具，按所需权限分组。每个密钥只能看到自己权限内的那部分；写入类工具建议在客户端设为「需批准」。 | 每个密钥只能看到自己权限内的工具。会修改内容的工具，建议在客户端设为「需批准」。 |
| `mcp.editScopes.desc` | 保存后立即生效。密钥本身不变，已配置的客户端不用更换。 | 密钥本身不变，已配置的客户端不用更换。 |
| `mcp.scopes.teams_write.desc` | 高危权限：直接向 Teams 发送消息（含 10 秒撤销窗口与显式确认约束）。建议在客户端保持「需批准」。 | 真实发出消息，只有 10 秒可以撤销。建议在客户端保持「需批准」。 |
| `mcp.scopes.matters_write.label` | 事项写 | 修改事项 |
| `mcp.scopes.calendar_write.label` | 日历写 | 修改日程 |

## 事项、通知与常驻

| 键 | 现在 | 改成 |
|---|---|---|
| `proactive.helper` | 助手在后台整理新邮件和消息、提出建议，并在工作时段内发出简报和提醒。改动立即生效。 | 助手在后台整理新邮件和消息、提出建议，并在工作时段内发出简报和提醒。 |
| `proactive.taskBudget.helper` | 单位为美元，0.5 到 100，步长 0.5。管「交给助手的任务」：一个任务（含继续后的各轮）累计花到这个数就停下。和每日主动预算分开算，主动预算只管分诊。 | 一个任务累计花到这个数就停下，继续执行的部分也算在内。和「每日主动预算」分开算。 |
| `proactive.taskDaily.helper` | 单位为美元，1 到 500，步长 0.5。当天所有「交给助手的任务」合计花到这个数，当天不再开始新的任务。和每日主动预算分开算。 | 当天所有交给助手的任务合计花到这个数，就不再开始新任务。 |
| `standingRules.title` | 规则与放行 | 对外动作的规则 |
| `standingRules.window.title` | 放行窗口 | 发出前等待 |
| `standingRules.window.label` | 放行窗口（秒） | 发出前等待 |
| `standingRules.window.helper` | 被规则放行的邮件，发出前先等设定的秒数，期间可以在放行记录里撤回。没有「不问直接做」「通常不问」的规则时，这个值不起作用。 | 因规则免审批的邮件会先等这么久再发，期间可以撤回。 |
| `standingRules.hits.title` | 放行记录 | 免审批记录 |
| `notifications.desktop.helper` | 第一次使用系统通知时，需要在 macOS 里允许 MailAgent 发通知；想在通知上直接显示按钮，请在系统设置里把样式选为「提示」。 | 第一次使用时，要在 macOS 里允许通知。想在通知上直接显示按钮，在系统设置里把样式选为「提示」。 |
| `notifications.channels.title` | 分场景通知渠道与防重复 | 每种提醒发到哪里 |
| `notifications.channels.helper` | 按场景按需选择提醒渠道（不必全渠道轰炸），仅开启真正需要即时打断你的入口。 | 为每种提醒选择渠道，只开需要立刻知道的。 |
| `notifications.feishu.enabled.label` | 启用飞书通知 | 把重要邮件推送到飞书 |
| `notifications.feishu.appSecret.helper` | 只存在这台电脑上，重启后台服务后生效 | 只保存在这台电脑上。 |
| `notifications.alert.enabled.label` | 启用告警 | 出错时发到飞书群 |
| `keepAlive.helper` | 同步依赖这台 Mac 保持运行；合盖或休眠期间不会同步新邮件。只在通过 Mail.app 收信时有用；用 DavMail 连接邮箱时，这里的设置不生效。 | 这台 Mac 合盖或休眠时不会同步新邮件。只在通过 Mail.app 收信时有用。 |
| `keepAlive.enabled.helper` | 开启后同步服务运行期间阻止系统休眠，保证邮件持续同步。默认关闭（遵循系统节能设置）。 | 同步运行时，不让这台 Mac 自动休眠。 |
| `keepAlive.dim.helper` | 阻止休眠的同时把屏幕亮度调低省电。默认开启；仅在上方保活开启时生效。 | 阻止休眠时把屏幕调暗，减少耗电。 |

## 知识库与集成、存储与远程、高级、实验室

| 键 | 现在 | 改成 |
|---|---|---|
| `integrations.kos.title` | 知识大脑 (KOS) | 知识大脑（KOS） |
| `integrations.kos.enabled.label` | 启用 KOS 工具 | 让 AI 查询知识大脑 |
| `integrations.kos.helper` | KOS 让 AI 在对话中跨邮件 / 产品知识检索、召回历史事实、找专家。需对接一套自部署的 gbrain 知识库服务：去  | 连接后，AI 能在对话中查找产品知识、历史事实和熟悉某个领域的人。需要先部署 gbrain 服务。 |
| `integrations.kos.ingest.label` | 推送邮件入库 | 把邮件存进知识大脑 |
| `integrations.kos.ingest.helper` | 邮件同步完成后自动存进知识大脑，方便日后搜索。默认关闭。 | 邮件同步完成后自动存入，方便日后搜索。 |
| `integrations.kos.priorityFloor.label` | 入库重要度门槛 | 只存这一档及以上的邮件 |
| `integrations.kos.priorityFloor.helper` | 只把 AI 判定重要度不低于这一档的邮件推进知识库，挡住广告、系统通知等低价值邮件。注意：AI 从未分类过的邮件会被当作「一般」看待——要把它们也挡掉，请开启下方「仅推送已标注的邮件」。 | 按 AI 判定的重要度筛选。没有分类过的邮件按「一般」算，想排除它们，打开下面一项。 |
| `integrations.kos.requireLabeled.label` | 仅推送已标注的邮件 | 跳过没有分类过的邮件 |
| `integrations.kos.requireLabeled.helper` | 关闭（默认）时，AI 从未分类过的邮件——包括你启用 AI 分类之前的全部历史邮件——都会被当作「一般」放行入库。开启后只推 AI 明确判定过优先级的邮件；未标注的会被跳过（不是丢弃，日后补跑分类会重新入库）。前置条件：依赖「AI 邮件预处理」在跑，否则不会有任何邮件被标注。 | 需要「AI 邮件预处理」在运行，否则不会存入任何邮件。跳过的邮件分类后会再存入。 |
| `integrations.kos.bulkClientId.helper` | 推送入库用的客户端 ID（gbrain_cl_ 前缀）。与上方对话读取用的 OAuth Client ID 是两套凭据，缺它则邮件推不进知识库。 | 存入邮件专用，和上面对话用的 OAuth Client ID 不是同一个。以 gbrain_cl_ 开头。 |
| `integrations.kos.l1.helper` | 对话开始时先从知识大脑取这位发件人的摘要给 AI 参考。默认关闭。 | 对话开始时，先取这位发件人的摘要给 AI 参考。 |
| `integrations.kos.timeDecay.helper` | 搜索知识大脑时，越新的内容排得越靠前，每过 14 天权重减半。默认开启。 | 越新的内容排得越靠前，每过 14 天权重减半。 |
| `integrations.kos.doctor.label` | 连接检查 | 测试连接 |
| `integrations.ocr.helper` | 识别图片附件和扫描版 PDF 里的中英文字，让它们能被全文搜索到。使用 macOS 内置的本地识别（Vision），内容不会离开这台电脑、不联网。关闭后图片和扫描件将无法被搜索。默认开启。 | 识别图片和扫描版 PDF 里的中英文字，全部在这台电脑上完成。关闭后，这些内容搜不到。 |
| `realtime.sse.enabled.label` | 启用实时更新 | 新邮件和状态变化立即显示 |
| `remote.page.intro` | 通过 Cloudflare Access 在外网安全访问邮件网页版。本机 API 服务只监听 127.0.0.1，外网请求由 Cloudflare 隧道转发。 | 通过 Cloudflare Access 在外网访问网页版。 |
| `remote.gate.helper` | 远程访问通过 Cloudflare 隧道，把外网请求转发到本机 API 服务。只在这台电脑上使用时，不需要填写下方的 Cloudflare 设置。 | 只在这台电脑上使用时，不用填下面的 Cloudflare 设置。 |
| `remote.enabled.label` | 启用本机 API 服务 | 运行本机 API 服务 |
| `remote.enabled.helper` | AI 对话、草稿写入和通知中心都依赖这个服务，关闭后这些功能都无法使用。服务只监听本机，没有 Cloudflare 隧道时外网无法访问。 | 关闭后，AI 对话、写草稿和通知中心都不能用。 |
| `remote.cf.helper` | 外网请求需要通过 Cloudflare Access 登录校验。不填 Audience 时外网请求会被拒绝，本机使用不受影响。 | 从外网访问要先通过 Cloudflare Access 登录，在这台电脑上使用不受影响。 |
| `remote.audience.helper` | Cloudflare Zero Trust → Access → 你的应用 → Overview 的 Audience (AUD) 标签 | 在 Cloudflare 的 Access 应用概览页复制 Audience (AUD)。不填时，外网请求会被拒绝。 |
| `remote.runbook.label` | 公网访问 (隧道) | 公网访问（隧道） |
| `envField.secretSet` | 已设置(留空保持不变) | 已设置（留空保持不变） |
| `advanced.outbox.poll.label` | 回写任务检查间隔（秒） | 回写检查间隔 |
| `advanced.stats.interval.label` | 看板上报间隔（秒） | 看板上报间隔 |
| `labs.advanced.helper` | 面向协议兼容与开发调试的低层能力。 | 给开发和兼容性测试用的功能。 |
| `labs.memoryLayers.helper` | 自动按身份、偏好、上下文、动态、经验五层分类抽取记忆，并隔离各层预算。 | 把记忆分成身份、偏好、上下文、动态、经验五类，各自限制长度。 |

## 运维看板

| 键 | 现在 | 改成 |
|---|---|---|
| `admin.healthRow.dbDown / unreachable、admin.healthy / unhealthy、davmail.unknown` | 数据库不可读、不可达、健康、异常、未启动 | 按第 10 节四个状态词：正常、需要处理、已断开、没读到。具体原因写在旁边 |
| `admin.healthRow.davmail.warning / critical` | 警告、严重 | 需要处理，原因写在旁边 |
| `admin.outbox.title` | 派发队列 | 回写队列 |
| `admin.outbox.pending、admin.healthRow.outbox` | 待派发 | 等待回写 |
| `admin.outbox.processing` | 派发中 | 回写中 |
| `admin.outbox.ageDist` | 待派发年龄 | 等了多久 |
| `admin.outbox.ageHint` | 只统计还没派发的 | 只统计还没回写的 |
| `admin.healthRow.outboxHint` | 还没派发出去的操作有多少条，以及等得最久的一条等了多久 | 还有多少改动没写回邮箱或 Notion，以及最久的一条等了多久 |
| `admin.syncStore` | 同步存储 | 邮件数据库 |
| `admin.failureQueue、admin.failureQueueHint` | 失败队列；等待重试 + 已放弃重试 | 写入失败的邮件；包括等待重试和已放弃的 |
| `admin.teams.bridge` | 本机 Bridge 进程 | Teams 连接程序 |
| `admin.teams.rateLimitTitle` | 限流熔断与队列 | 请求限流 |
| `admin.teams.circuitOpen` | 已熔断降频 | 被 Teams 限流，已放慢请求 |
| `admin.teams.queueDepth` | 待发请求队列：{count} | 还有 {count} 个请求在排队 |
| `admin.healthRow.teams.reauthRequired` | 需重登录 | 需要重新登录 |
| `admin.davmail.throttleHint` | DavMail 日志里的限流记录（EWS / Graph throttling） | 来自 DavMail 日志里的限流记录 |
