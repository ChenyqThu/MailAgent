// 设置拆页小样：在 design-system 原型上加「每页开头的说明」和按现状调整过的分页。
// 示例数据都是编造的。

const node = (i, on) => `<span class="node ${on ? 'on' : ''}">${ic(i, 17)}</span>`
const wire = (k, d = 0) => `<span class="wire ${k === '|' ? 'stop' : ''}">${k === '<' || k === '<>' ? `<i class="dotm back" style="--d:${d + (k === '<>' ? 0.5 : 0)}s"></i>` : ''}${k === '>' || k === '<>' ? `<i class="dotm" style="--d:${d}s"></i>` : ''}</span>`
// 写法：'图标 > *图标 > 图标'，带 * 的是这一页配置的东西
const flow = (s) => s.split(' ').map((x, i) => (/^[<>|]+$/.test(x) ? wire(x, i * 0.18) : node(x.replace('*', ''), x[0] === '*'))).join('')

// 每一页：图标、插图、一句说明、只参与搜索的说法
const INTRO = {
  'general/look': ['palette', '<span class="w1"><i></i><i></i><i></i></span>', '界面长什么样：主题、强调色、应用图标、界面语言和窗口材质。', '深色 浅色 夜间 颜色 磨砂 english 换图标'],
  'general/body': ['baseline', '<span class="lines"><i></i><i></i><i></i><i></i></span>', '看邮件和写邮件时，正文用什么字体、多大的字、多宽的行距。列表和其他界面文字不受影响。', '字太小 字号 行距 看不清'],
  'general/tabs': ['app-window', '<span class="tabsv"><i></i><i></i><i></i></span>', '点开一封邮件时，接着用当前标签还是新开一个，以及最多同时开几个。', '标签页 新标签'],
  'general/about': ['download', 'cloud-upload > *app-window', '看当前版本、检查更新。出问题时，可以在这里导出诊断包。', '版本 升级 日志 诊断'],
  'accounts/mail': ['mail', 'mail <> *database', 'MailAgent 从哪里收发你的邮件：Mac 自带的「邮件」、Outlook，或内置的 DavMail。', '邮箱 登录 exchange outlook davmail 收不到邮件 重新登录'],
  'accounts/folders': ['folder', 'folder-open > *list-checks', '哪些文件夹要同步过来，它们在列表里怎么排、用什么图标。', '文件夹 草稿箱 发件箱 归档 排序'],
  'accounts/sync': ['refresh-cw', 'mail > *refresh-cw > calendar', '同步多久以前的邮件、隔多久检查一次，还有日历同步和补回漏掉的历史邮件。', '同步 慢 漏邮件 日历 间隔 caldav'],
  'accounts/teams': ['messages-square', 'messages-square > *app-window', '把 Teams 的聊天同步到这台电脑上看。在这里登录、暂停，或决定要不要回传已读。', 'teams 聊天 登录 已读'],
  'accounts/notion': ['notebook-text', 'mail > *notebook-text', '把邮件和会议写进你自己的 Notion 数据库。在这里授权，并选写到哪个数据库。', 'notion 授权 数据库 token'],
  'accounts/sign': ['signature', 'file-pen > *signature', '写邮件时点「签名」插入的那段落款，支持纯文本和 HTML。', '签名 落款'],
  'ai/models': ['cpu', 'message-square > *cpu', '对话、翻译、起标题、画图分别用哪个模型，以及对话太长时怎么处理。', '模型 换模型 翻译 省钱 费用 缓存 压缩 摘要'],
  'ai/providers': ['cloud-upload', 'key > *globe > bot', '模型从哪里来。官方 API、中转服务和本机模型可以同时添加，各用各的密钥。', 'api key 密钥 openai anthropic ollama 中转'],
  'ai/mask': ['shield-check', '<span class="swap"><span class="a">138 0000 0000</span><span class="b">[PHONE_1]</span></span>', '内容发给模型之前，先在这台电脑上把手机号、密钥这类信息换成占位符，收到回复再换回来。只记命中次数，不存原文。', '隐私 脱敏 手机号 身份证 泄露 安全'],
  'ai/rules': ['circle-check', 'bot | *user > send', 'AI 动手之前，哪些事要先问你、哪些可以直接做。你定过的规则和临时授权都在这里查看和撤销。', '老是问我 免审批 授权 允许 命令 白名单 撤回'],
  'ai/skills': ['blocks', 'blocks > *bot', '给 AI 加上一套现成的做事方法，比如整理会议纪要。可以安装、停用，或发布 AI 自己写的草稿。', '技能 插件 安装'],
  'ai/memory': ['brain', 'message-square > *brain', 'AI 记住了你的哪些偏好，以及它的身份、规矩和口吻是怎么写的。', '记忆 偏好 人设 忘记 soul user'],
  'ai/system': ['wand-sparkles', 'globe > *bot < library', 'AI 自带的本领：联网、翻看旧对话、查知识库等。看清哪些能关，哪些一直开着。', '联网 搜索 tavily'],
  'ai/feishu': ['smartphone', 'smartphone <> *bot', '人不在电脑前时，在飞书私聊里找这台电脑上的 AI 帮忙。先建一个飞书机器人，再绑定你的账号。', '飞书 手机 机器人 绑定'],
  'connectors/conn': ['plug-zap', 'bot <> *plug-zap <> globe', '让 AI 用上 Notion、Linear 这类外部服务里的工具，并决定每个工具要不要先问你。', 'mcp 连接 notion linear github 浏览器 电脑操作'],
  'connectors/tools': ['sliders-horizontal', 'bot > *sliders-horizontal > mail', 'MailAgent 自带的工具，逐个决定免审批、需批准，还是禁用。', '工具 免审批 禁用'],
  'connectors/mcp': ['plug', 'mail < *plug < bot-message-square', '让其他 AI 应用反过来读取 MailAgent 里的邮件、日历和事项。每个应用发一把密钥，随时可以吊销。', 'mcp 密钥 claude cursor 对外'],
  'matters/autonomy': ['shield-check', '<span class="lvl"><b>谨慎</b><b>主动</b></span>', '助手看出有事要办时，先问你，还是先做完再拿给你看。', '自动 放手 先问我 主动 谨慎'],
  'matters/proactive': ['alarm-clock', 'clock > *bot > bell', '助手什么时候自己看新消息、发简报和提醒，一天最多提醒几次、花多少钱。', '简报 提醒 预算 免打扰 工作日 太吵'],
  'matters/routines': ['repeat', 'calendar > *repeat', '所有会自己开跑的任务，都列在这里方便查看。要改，点「打开」回到原来的地方。', '定时 自动 例行'],
  'matters/global': ['bookmark', 'bookmark > *briefcase-business', '所有事项共用的两样东西：标签，和负责跟进的系统 Agent。', '标签 跟进 agent'],
  'notifications/system': ['app-window', 'app-window > *bell', '这台电脑上看得到的提醒：菜单栏图标、Dock 上的未读数，和不想被打扰的时候。', '菜单栏 dock 角标 打扰'],
  'notifications/scenes': ['bell-ring', 'mail > *bell-ring < calendar', '新邮件、会议、事项和故障，哪些要提醒你，提醒弹在哪里。', '会议提醒 会前准备 邮件通知 太多通知'],
  'notifications/feishu': ['megaphone', 'mail > *megaphone > smartphone', '把提醒发到飞书。这里有两个机器人：一个推重要邮件，一个只发故障告警。', '飞书 告警 webhook'],
  'integrations/kos': ['brain', 'mail > *brain > bot', '接上你自己部署的知识大脑（KOS）。邮件存进去以后，AI 能按意思找回旧内容，也能找到该问谁。', '知识库 gbrain 入库 找专家'],
  'integrations/other': ['paperclip', 'paperclip > *text-search', '附件里的图片和扫描件要不要识别文字，以及命令行工具用的访问密钥。', 'ocr 图片 扫描件 cli 命令行'],
  'realtime/library': ['library', 'folder > *library < search', '把电脑上的文件夹挂进资料库，搜索和 AI 都能用到里面的文件。', '资料库 文件夹 挂载 语义'],
  'realtime/live': ['activity', 'mail > *activity > app-window', '新内容多快出现在界面上，邮件正文存在哪里，以及同步时要不要阻止 Mac 休眠。', '实时 刷新 数据位置 redis 休眠 日志'],
  'realtime/remote': ['globe', 'smartphone > *lock > app-window', '出门在外时，用手机或别的电脑的浏览器打开这台 Mac 上的 MailAgent。', '远程 手机 cloudflare 外网 浏览器'],
  'labs/labs': ['flask-conical', 'flask-conical > *bot', '还没定型的功能。以后可能会改，也可能会去掉。', '实验 beta']
}
const OPSI = {
  sync: ['activity', 'mail > *activity > notebook-text', '邮件、Teams 和 Notion 之间有没有卡住。红点的那几项需要处理，点左边可以直接跳过去。'],
  ai: ['chart-no-axes-column', 'message-square > *cpu > chart-no-axes-column', 'AI 处理了多少内容、用了多少 token、有没有失败，以及知识库收进了多少邮件。']
}

// 按现状调整原型里的分页
const subsOf = (a) => SET[a].subs
const swap = (a, b, x) => { const i = subsOf(a).findIndex((s) => s[0] === b); subsOf(a)[i] = x }
const RULE_ROWS = [['读邮件和 Teams、查资料', '直接做', '直接做'], ['把看出的任务加进清单，能代办的交给助手开工', '先问你', '有把握的直接做，可撤销'], ['助手做完任务后，把结果写进任务', '先问你', '直接做，可撤销'], ['处理任务时把回信存进草稿箱', '不做', '直接做'], ['回一句就能办完的事，先写好回信', '不做', '写好，等你按发送'], ['助手自己加的任务，看到你回过了就标成完成', '不做', '直接做，可撤销']]
subsOf('matters').unshift(['autonomy', '放手程度', () => {
  const lv = V('auto', '主动')
  return G('', rlist('auto', [['谨慎', '看到新的事先问你，点了头才动手。'], ['主动', '有把握的先做，做完拿给你看。要发出去的，由你按发送。']], '主动'))
    + G('这一档会怎么做', RULE_ROWS.map(([l, a, b]) => R(l, '', `<span class="s f3">${lv === '主动' ? b : a}</span>`)).join(''))
    + G('任何一档都要问你', ['发邮件和 Teams 消息', '改期、回应和删除日程', '在这台电脑上运行命令', '在网页上提交', '把内容交给外部 AI'].map((x) => R(x, '')).join(''))
    + G('单独设置', R('周报助手', '', sel('au1', ['跟随总设置', '谨慎', '主动'], '跟随总设置', '周报助手的放手程度')), '只管这个 Agent 自己的操作和交给它的任务。')
}])
subsOf('matters').push(subsOf('matters').splice(1, 1)[0])
subsOf('matters').find((s) => s[0] === 'global')[1] = '标签与跟进'
swap('integrations', 'other', ['other', '附件与命令行', () => G('附件处理', R('图片与扫描件文字识别（OCR）', '使用 macOS 自带的本地识别，内容不会离开这台电脑。关闭后图片和扫描件搜不到。', rsw('ku1', '图片与扫描件文字识别', 1))) + G('命令行访问密钥', secret('ku5', '访问密钥', '只保存在这台电脑上，App 和命令行工具共用', 0), '外部 Agent 通过命令行修改数据时，要用这个密钥')])
{
  const look = subsOf('general')[0], old = look[2]
  look[2] = () => old().replace('</section>', R('应用图标', '程序坞和访达里显示的图标', btn('更换…', 'toast:打开图标列表', 'sm')) + '</section>')
}

// 页头说明
// 这几页原来第一段说明和页头说的是同一件事，不再重复
const REPEAT = new Set(['general/body', 'ai/mask', 'ai/providers', 'matters/proactive', 'integrations/kos', 'realtime/remote'])
let lastPage = ''
const artOf = (x) => (x[0] === '<' ? x : flow(x))
const intro = (key, title, [icon, art, text]) => {
  const run = lastPage !== key + V('art', 'b') ? 'run' : ''
  lastPage = key + V('art', 'b')
  const pic = V('art', 'b') === 'a' ? `<button class="pic" tabindex="-1" aria-hidden="true" data-play>${ic(icon, 24)}</button>` : `<div class="scene ${run}" aria-hidden="true">${artOf(art)}</div>`
  return `<div class="intro">${pic}<div class="grow"><h1>${title}</h1><p>${text}</p></div></div>`
}
{
  const main = P.settings.main
  P.settings.main = () => {
    const f = sfind(S.id.settings), key = f.a + '/' + f.b, html = main()
    if (f.prov || f.conn || !INTRO[key]) { lastPage = ''; return html }
    return (REPEAT.has(key) ? html.replace(/<p class="xs f3" style="margin:-2px 0 6px">.*?<\/p>/, '') : html).replace(/<h1>.*?<\/h1>/, () => intro(key, P.settings.label(S.id.settings), INTRO[key]))
  }
  const title = P.settings.title
  P.settings.title = () => { const f = sfind(S.id.settings); return f.conn || f.prov ? title() : `<span class="f3">${f.s.name}</span>` }
  const om = P.ops.main
  P.ops.main = () => om().replace(/(<div class="pg wide">)/, () => '<div class="pg wide">' + intro('ops/' + S.id.ops, P.ops.label(S.id.ops), OPSI[S.id.ops]))
  P.ops.title = () => '<span class="s f3">更新于 15:52</span>'
}

// 搜索：设置项、页名、每页的说明和口语说法都能搜到
const pageHits = (q) => Object.entries(INTRO).filter(([k, x]) => (sfind(k).sub[1] + x[2] + ' ' + x[3]).toLowerCase().includes(q)).map(([k]) => k)
P.settings.list = () => {
  const q = Q('q-set').trim(), f = sfind(S.id.settings)
  const strip = (h) => String(h).replace(/<[^>]+>/g, '')
  let body
  if (q) {
    const pages = pageHits(q), items = sindex().filter(([l, h, p]) => h !== '' || !pages.includes(p)).filter(([l, h]) => strip(l + h).toLowerCase().includes(q)).slice(0, 30)
    const line = (p, a, b) => `<div class="row nav1 hit" role="button" tabindex="0" data-row="settings:${p}"><span class="grow"><span class="blk">${a}</span><span class="blk xs f3">${b}</span></span></div>`
    body = pages.length + items.length === 0 ? empty('未找到匹配的设置项', '', `常用设置：${lnk('邮件签名', 'go:settings:accounts/sign')}　${lnk('模型服务商', 'go:settings:ai/providers')}`)
      : (pages.length ? '<p class="cap">页面</p>' + pages.map((k) => line(k, sfind(k).sub[1], sfind(k).s.name)).join('') : '')
      + (items.length ? '<p class="cap">设置项</p>' + items.map(([l, , p]) => { const x = sfind(p); return line(p, strip(l), `${x.s.name} · ${x.sub[1]}`) }).join('') : '')
  } else {
    body = Object.entries(SET).map(([k, s]) => {
      const open = f.a === k, many = s.subs.length > 1
      return `<div class="row nav1" role="button" tabindex="0" data-row="settings:${k}" ${open && !many ? 'aria-current="true"' : ''} ${many ? `aria-expanded="${open}"` : ''}>${ic(s.icon)}<span class="grow ${open ? 'b' : ''}">${s.name}</span>${many ? `<span class="chev">${ic('chevron-right', 13)}</span>` : ''}</div>`
        + (open && many ? s.subs.map(([b, n]) => `<div class="row nav1 sub" role="button" tabindex="0" data-row="settings:${k}/${b}" ${(f.conn ? 'conn' : f.b) === b ? 'aria-current="true"' : ''}><span class="grow">${n}</span></div>`).join('') : '')
    }).join('')
  }
  return lh('设置', '', search('q-set', '搜索设置 ⌘F')) + `<div class="scroll">${body}</div>`
}
