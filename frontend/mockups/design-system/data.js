// 全部是编造的示例数据
const MAILS = [
  { id: 'm1', from: 'Ada Lin', time: '14:49', unread: 1, flag: 1, sub: 'Q1 发布清单，周四前请确认', pre: '附件是整理好的清单，有两处需要你拍板', cc: 'team', matter: 't1',
    body: ['附件是整理好的 Q1 发布清单。大部分已经和研发对过，还有两处需要你拍板：', '1. 新手引导是跟首发一起上，还是晚一周单独上。\n2. 价格页的英文版要不要等法务看完再放。', '周四下午要锁定排期，所以希望在那之前收到你的意见。'], ai: 'Ada 需要你在周四前决定两件事：新手引导的上线时间、价格页英文版要不要等法务。', att: ['Q1 发布清单.xlsx'] },
  { id: 'm2', from: 'Ben Ortiz', time: '12:20', unread: 1, sub: '演示间预算，第二版', pre: '把投影换成了显示屏，总价低了一些', matter: 't2', body: ['把投影换成了显示屏，总价低了一些，安装也更快。', '你看一下新的明细，没有问题我就提交申请。'], att: ['预算明细 v2.pdf'] },
  { id: 'm3', from: 'Chloe Park', time: '10:05', sub: '设计稿第二版反馈', pre: '首页的留白好多了，按钮层级还可以再收', body: ['首页的留白好多了。', '按钮层级还可以再收一点，现在一屏里有三个看起来同样重要的按钮。'] },
  { id: 'm4', from: 'Dev Rao', time: '09:12', flag: 1, sub: 'Re: 供应商合同修改意见', pre: '第 7 条的赔偿上限，对方同意改了', matter: 't3', body: ['第 7 条的赔偿上限，对方同意按我们的写法改。', '还剩付款周期没有谈拢，他们希望维持 30 天。'] },
  { id: 'm5', from: 'Emma Novak', time: '昨天', sub: '周会纪要', pre: '三个结论，两个待办', body: ['三个结论，两个待办，都写在下面了。', '下次周会改到周三上午。'] },
  { id: 'm6', from: 'Felix Braun', time: '昨天', sub: '新版首页文案', pre: '主标题给了两个方向', body: ['主标题给了两个方向，一个直接说功能，一个说结果。我偏向后者。'] },
  { id: 'm7', from: 'Grace Osei', time: '周六', sub: '客户访谈时间', pre: '客户那边周一下午可以', body: ['客户那边周一下午 3:30 可以，线上进行，约 45 分钟。'] },
  { id: 'm8', from: 'Hiro Tanaka', time: '周五', sub: '接口限流的问题', pre: '压测时每分钟 600 次会触发限流', body: ['压测时每分钟 600 次会触发限流，想确认这是不是预期。'] }
]
// 邮件的其余属性：day 分组，box 所在邮箱，pri/cls/act 是 AI 标注
const MX = {
  m1: { day: '今天', pri: '重要', cls: '产品管理', act: '需要决策', proj: 'Q1 发布', imp: 1, pin: 1, sum: '清单已经和研发对过，剩两处要你定：引导是否晚一周、英文版是否等法务。', rep: '引导晚一周单独上，英文版等法务看完再放。排期按这个锁定就好。',
    th: [['我', '周五', '发布清单这周能给我一版吗？'], ['Ada Lin', '周五', '可以，周一上午发你。']] },
  m2: { day: '今天', pri: '一般', cls: '团队协作', act: '需要审阅', proj: '演示间', sum: '第二版预算把投影换成显示屏，总价更低，等你确认后提交申请。', rep: '明细没有问题，可以提交申请。' },
  m3: { day: '今天', pri: '一般', cls: '产品管理', act: '仅供参考', sum: '首页留白合适，按钮层级还要再收。' },
  m4: { day: '今天', pri: '紧急', cls: '外部沟通', act: '等待响应', ext: 1, why: '合同今天到期', sum: '赔偿上限已谈拢，付款周期还没定，对方希望维持 30 天。', rep: '付款周期我们希望是 45 天，方便今天下午通个电话吗？', nn: 1 },
  m5: { day: '昨天', pri: '一般', cls: '会议通知', act: '已完结', fl: 2, inv: 1, sum: '三个结论、两个待办，下次周会改到周三上午。' },
  m6: { day: '昨天', pri: '低', cls: '团队协作', act: '需要跟进', sum: '主标题两个方向，对方偏向直接说结果。' },
  m7: { day: '本周早些时候', pri: '一般', cls: '外部沟通', act: '需要会议', sum: '客户访谈定在周一下午 3:30，线上 45 分钟。' },
  m8: { day: '本周早些时候', pri: '较急', cls: '技术讨论', act: '需要回复', en: 1, ext: 1, sum: '压测每分钟 600 次触发限流，想确认是不是预期。', rep: '是预期，上限就是每分钟 600 次。需要更高可以提前申请。' }
}
MAILS.push(
  { id: 'o1', from: '日历通知', time: '08:00', sub: '今天有 3 场日程', pre: '发布同步、设计周会、客户访谈', body: ['发布同步、设计周会、客户访谈。'] },
  { id: 'o2', from: '产品周报', time: '周五', sub: '本周产品动态', pre: '三条更新', body: ['这一周有三条更新。'] },
  { id: 's1', from: ME, time: '11:30', sub: 'Re: 周会纪要', pre: '两个待办我来跟', body: ['两个待办我来跟，周三前给结果。'] },
  { id: 'd1', from: ME, time: '昨天', sub: 'Re: 新版首页文案', pre: '我也偏向后一个方向', body: ['我也偏向后一个方向。'] },
  { id: 'v1', from: 'Dev Rao', time: '12 月 9 日', sub: '供应商报价单', pre: '附件是盖章版', body: ['附件是盖章版报价单。'], att: ['报价单.pdf'] })
Object.assign(MX, {
  o1: { day: '今天', other: 1, pri: '低', cls: '系统通知', act: '仅供参考', sum: '今天三场日程。' }, o2: { day: '本周早些时候', other: 1, pri: '低', cls: '系统通知', act: '仅供参考', sum: '三条产品更新。' },
  s1: { day: '今天', box: '发件箱' }, d1: { day: '昨天', box: '草稿箱', draft: 1 }, v1: { day: '更早', box: '供应商', pri: '一般', cls: '外部沟通', act: '仅供参考', sum: '盖章版报价单。' }
})
MAILS.forEach((m) => Object.assign(m, MX[m.id]))
const MATTERS = [
  { id: 't1', name: 'Q1 发布', st: '进行中', g: '需要你推进', p: '紧急', due: '后天到期', next: '确认新手引导的上线时间', mail: 'm1', who: 'Ada Lin', bg: '把新版引导、价格页和发布公告一起上线。', goal: '1 月第二周完成首发，首周没有阻断级问题。',
    items: [['确认新手引导的上线时间', '我', '今天', 0], ['价格页英文版交法务', 'Ben Ortiz', '周三', 0], ['整理发布公告初稿', '周报助手', '周四', 0], ['锁定发布范围', '我', '', 1]] },
  { id: 't2', name: '演示间预算', st: '进行中', g: '需要你推进', p: '', due: '周五到期', next: '看第二版明细', mail: 'm2', who: 'Ben Ortiz', bg: '演示间需要更新显示设备。', goal: '月底前拿到批复。', items: [['看第二版明细', '我', '明天', 0], ['提交采购申请', 'Ben Ortiz', '周五', 0]] },
  { id: 't3', name: '供应商合同续签', st: '等待对方', g: '等待对方', p: '紧急', due: '今天到期', late: 1, next: '等对方确认付款周期', mail: 'm4', who: 'Dev Rao', bg: '现有合同月底到期。', goal: '赔偿上限和付款周期谈拢后续签一年。', items: [['等对方确认付款周期', 'Dev Rao', '今天', 0], ['修改第 7 条', '我', '', 1]] },
  { id: 't4', name: '招聘产品设计师', st: '等待对方', g: '等待对方', p: '', due: '12 月 24 日', next: '等候选人确认二面时间', mail: 'm3', who: 'Chloe Park', bg: '团队需要一位能独立负责的设计师。', goal: '1 月底前发出录用通知。', items: [['等候选人确认二面时间', 'Chloe Park', '周四', 0]] },
  { id: 't5', name: '安全问卷', st: '进行中', g: '等待对方', p: '', due: '12 月 28 日', next: '补第 12 到 18 题', mail: 'm8', who: 'Hiro Tanaka', bg: '客户采购流程要求填写。', goal: '一次通过，不再返工。', items: [['补第 12 到 18 题', 'Hiro Tanaka', '下周', 0]] }
]
// 事项的其余属性：no 编号，pr 优先级，hp 健康度，tg 标签，ty 类型，crit 完成标志，sum 当前状态，sig 关注信号
const T_ = {
  t1: { no: 'M-101', pr: 'P0', hp: '有风险', tg: ['发布', '产品'], ty: '产品', gd: '临近截止', upd: '10 分钟前', prop: 1, sum: '发布范围已锁定。剩两处待定：新手引导是否晚一周，价格页英文版是否等法务。公告初稿已写好。', crit: [['首发三项全部上线', 0], ['公告发出', 0], ['发布范围锁定', 1]], ppl: ['Ada Lin', 'Ben Ortiz', 'Emma Novak'] },
  t2: { no: 'M-102', pr: 'P2', hp: '正常', tg: ['采购'], ty: '内部', upd: '3 小时前', sum: '第二版预算换成显示屏，总价更低，等我确认明细。', crit: [['拿到批复', 0]], ppl: ['Ben Ortiz'] },
  t3: { no: 'M-103', pr: 'P0', hp: '偏离', tg: ['法务', '采购'], ty: '商务', gd: '等待逾期', upd: '6 小时前', wait: '付款周期的答复', sum: '赔偿上限已谈拢，付款周期对方希望维持 30 天，我们希望 45 天。', crit: [['合同双方已签署', 0]], ppl: ['Dev Rao', 'Hiro Tanaka'], st: '等待中' },
  t4: { no: 'M-104', pr: 'P1', hp: '正常', tg: ['招聘'], ty: '内部', upd: '昨天', wait: '二面时间', sum: '两位候选人进入二面，等确认时间。', crit: [['发出录用通知', 0]], ppl: ['Chloe Park'], st: '等待中' },
  t5: { no: 'M-105', pr: 'P1', hp: '未知', tg: ['客户'], ty: '客户交付', gd: '上下文缺口', upd: '周五', sum: '前 11 题已填完。', crit: [], ppl: ['Hiro Tanaka'] }
}
MATTERS.forEach((m) => Object.assign(m, T_[m.id]))
// Teams 会话。k 类型；pol 同步策略；消息第 5 位是附加信息：q 引用，f 附件，img 图片，re 表情，at 提到我，ed 已编辑，del 已删除，sys 系统事件，bot 机器人，hi 重要，rp 频道回复，t 帖子标题
const TEAMS = [
  { id: 'c1', name: 'Ada Lin', k: '单聊', time: '14:52', need: 1, un: 1, who: ['Ada Lin'], last: '引导如果晚一周，公告也要跟着改', mail: 'm1', msgs: [['Ada Lin', '14:50', '清单发你邮箱了，两处等你定', '', { f: 'Q1 发布清单.xlsx' }], ['Ada Lin', '14:52', '引导如果晚一周，公告也要跟着改', '', { hi: 'HIGH' }]] },
  { id: 'c2', name: '发布小组', k: '群聊', grp: 1, time: '13:40', un: 1, at: 1, ext: 1, who: ['Emma Novak', 'Grace Osei', 'Ben Ortiz', 'Ada Lin'], last: 'Ben Ortiz：价格页我来跟法务', msgs: [['', '13:30', 'Emma Novak 把 Ben Ortiz 加进了群聊', '', { sys: 1 }], ['Emma Novak', '13:31', '@我 发布公告谁来写初稿？', '', { at: 1 }], ['Grace Osei', '13:35', '可以让周报助手先出一版，我来改', '', { re: '👍 2' }], ['我', '13:38', '好，周四前给我看一眼', '', { q: ['Grace Osei', '可以让周报助手先出一版，我来改'] }], ['Ben Ortiz', '13:40', '价格页我来跟法务', '', { ed: 1 }]] },
  { id: 'c3', name: '产品 / 设计', k: '频道', ch: 1, time: '11:02', pol: '仅同步提及', who: ['Chloe Park', 'Felix Braun'], last: 'Chloe Park：第二版放上去了', msgs: [['Chloe Park', '11:02', '第二版放上去了，重点看按钮层级', '', { t: '首页第二版', img: 1, rp: [['Felix Braun', '11:10', '标题我偏向后一个'], ['Chloe Park', '11:15', '好，我再改一版']] }], ['构建通知', '11:20', '预览环境已更新', '', { bot: 1 }]] },
  { id: 'c4', name: 'Emma Novak', k: '单聊', time: '昨天', who: ['Emma Novak'], last: '周会改到周三上午，可以吗？', msgs: [['Emma Novak', '昨天', '周会改到周三上午，可以吗？'], ['Emma Novak', '昨天', '', '', { del: 1 }], ['我', '昨天', '可以']] },
  { id: 'c5', name: '设计周会', k: '会议', meet: 1, time: '昨天', who: ['Chloe Park', 'Felix Braun', 'Emma Novak'], last: '谢谢大家，纪要晚点发', msgs: [['', '昨天', '会议已结束', '', { sys: 1 }], ['Chloe Park', '昨天', '谢谢大家，纪要晚点发']] },
  { id: 'c6', name: '个人备忘', k: '备忘', time: '周五', who: [], last: '公告里别忘了致谢', msgs: [['我', '周五', '公告里别忘了致谢']] }
]
const CHATS = [
  { id: 'a1', name: '整理发布清单的待定项', time: '14:55', g: '置顶', pin: 1, star: 1, un: 1, n: 6 },
  { id: 'a2', name: '给法务的说明怎么写', time: '10:30', g: '今天', n: 4, kind: 'draft' },
  { id: 'a5', name: '发布公告要不要拆成两篇', time: '9:18', g: '今天', from: '飞书', n: 3, kind: 'short' },
  { id: 'a3', name: '合同第 7 条的改法', time: '昨天', g: '昨天', from: '事项', n: 8, kind: 'short' },
  { id: 'a4', name: '比较两版演示间预算', time: '周五', g: '更早', n: 5, kind: 'art' },
  { id: 'a6', name: '第 50 周周报', time: '12 月 11 日', g: '更早', ag: '周报助手', n: 9, kind: 'record' },
  { id: 'a8', name: '示例：全部审批卡和结果卡', time: '10:02', g: '今天', n: 40, kind: 'cards' },
  { id: 'a7', name: '旧版首页的问题清单', time: '11 月 20 日', g: '归档', arc: 1, n: 12, kind: 'old' }
]
const PEOPLE = [
  ['Ada Lin', 'Example Co', '产品部', '产品运营', '产品', '负责人', 'ada.lin@example.com', '今天', 'm1', 't1', 126, 48], ['Ben Ortiz', 'Example Co', '行政部', '办公行政', '采购', '专员', 'ben.ortiz@example.com', '今天', 'm2', 't2', 64, 20],
  ['Chloe Park', 'Example Co', '产品部', '设计师', '产品', '专员', 'chloe.park@example.com', '今天', 'm3', 't4', 88, 31], ['Dev Rao', 'Northwind', '商务部', '客户经理', '法务', '经理', 'dev.rao@example.com', '今天', 'm4', 't3', 52, 25],
  ['Emma Novak', 'Example Co', '产品部', '项目经理', '项目管理', '经理', 'emma.novak@example.com', '昨天', 'm5', 't1', 97, 40], ['Felix Braun', 'Example Co', '市场部', '文案', '产品', '专员', 'felix.braun@example.com', '昨天', 'm6', 't1', 33, 12],
  ['Grace Osei', 'Example Co', '客户部', '客户成功', '交付', '经理', 'grace.osei@example.com', '周六', 'm7', 't1', 41, 15], ['Hiro Tanaka', 'Northwind', '研发部', '工程师', '技术', '专员', 'hiro.tanaka@example.com', '周五', 'm8', 't5', 12, 3],
  ['日历通知', '', '', '', '系统', '', 'calendar@example.com', '今天', 'm5', '', 210, 0, '机器人'], ['产品周报', '', '', '', '邮件组', '', 'weekly@example.com', '周五', 'm5', '', 38, 0, '群发列表'], ['旧供应商', 'Fabrikam', '', '销售', '采购', '', 'old@example.com', '9 月', 'm4', '', 4, 1, '已隐藏']
].map(([name, org, dept, role, fn, lv, mail, last, m, t, n, sent, kind]) => ({ id: name, name, org, dept, role, fn, lv, mail, last, m, t, n, sent, kind: kind || '人' }))
const R1 = (id, at, t, st, x = '') => ({ id, at, t, st, x })
const AGENTS = [
  { id: 'g0', name: '通用 Agent', kind: 'main', st: '默认助手', on: 1, runs: [] },
  { id: 'g4', name: '事项跟进', kind: 'follow', st: '按事项规则', on: 1, runs: [R1('q1', '昨天', 'Q1 发布：跟进价格页法务进度', '已完成'), R1('q2', '周五', '供应商合同续签：起草催办', '已完成')] },
  { id: 'g5', name: '通讯录治理', kind: 'gov', st: '已启用', on: 1, runs: [R1('q3', '今天 5:00', '产出 3 条待审建议', '已完成')] },
  { id: 'g3', name: '联系人画像', kind: 'prof', st: '已停用', on: 0, runs: [R1('q4', '12 月 14 日', '更新 8 位联系人', '已完成')] },
  { id: 'g6', name: '邮件预处理', kind: 'pre', st: '工作中', on: 1, runs: [R1('q5', '14:49', 'Q1 发布清单，周四前请确认', '已分类', '重要 · 产品'), R1('q6', '12:20', '演示间预算，第二版', '已分类', '一般 · 行政'), R1('q7', '10:05', '设计稿第二版反馈', '失败')] },
  { id: 'g7', name: '日报', kind: 'rep', st: '已启用', on: 1, runs: [R1('q8', '今天 8:00', '12 月 20 日日报', '已就绪'), R1('q9', '昨天 8:00', '12 月 19 日日报', '无新内容')] },
  { id: 'g8', name: '项目进度同步', kind: 'proj', st: '已停用', on: 0, runs: [] },
  { id: 'g9', name: '邮件搜索助手', kind: 'find', st: '已启用', on: 1, runs: [] },
  { id: 'g1', name: '周报助手', kind: 'cus', st: '待你批准 1', on: 1, runs: [R1('u1', '今天 13:42', '起草发布公告初稿', '待批准', '定时'), R1('u2', '周五 17:00', '生成第 51 周周报', '已完成', '定时'), R1('u3', '12 月 11 日', '生成第 50 周周报', '已完成', '定时'), R1('u4', '12 月 10 日', '试写公告', '失败', '手动')] },
  { id: 'g2', name: '跟进助手', kind: 'cus', st: '已启用', on: 1, runs: [R1('u5', '今天 9:00', '检查 3 件等待中的事项', '已完成', '排程'), R1('u6', '周五 9:00', '起草给 Dev Rao 的催办', '已完成', '排程')] }
]
const GROUPS = [
  { id: 'r1', name: '发布讨论', who: ['周报助手', '跟进助手', '通用 Agent'], time: '13:50', last: '跟进助手：价格页交法务的事项已经建好', un: 1, live: 1, msgs: [['我', '13:44', '公告初稿放在哪里？'], ['周报助手', '13:45', '在报告里，标题是「Q1 发布公告初稿」。第二段的数据还需要确认。'], ['跟进助手', '13:50', '价格页交法务的事项已经建好，周三到期。']] },
  { id: 'r2', name: '合同谈判', who: ['跟进助手'], time: '昨天', last: '跟进助手：明天上午再提醒一次', msgs: [['跟进助手', '昨天', '对方还没回复付款周期，明天上午再提醒一次。']] },
  { id: 'r3', name: '付款周期', who: ['跟进助手', '通用 Agent'], sub: '合同谈判', time: '昨天', last: '2 名成员', msgs: [['通用 Agent', '昨天', '先把 30 天和 45 天两种写法都列出来。']] }
]
const REPORTS = [
  { id: 'p2', name: 'Q1 发布公告初稿', time: '今天 13:42', cad: '自定义', by: '周报助手', un: 1, st: '12 封', lead: '初稿按「新手引导、价格页、修复」三段写，第二段的数据待确认。' },
  { id: 'p4', name: '12 月 20 日日报', time: '今天 8:00', cad: '日报', by: '日报', st: '18 封 · 2 紧急 · 5 已回复', lead: '两封邮件要在今天回复，合同续签今天到期。' },
  { id: 'p1', name: '第 51 周周报', time: '周五', cad: '周报', by: '周报助手', st: '96 封 · 6 紧急 · 41 已回复', lead: '五件事项里两件需要你推进，合同续签今天到期。' },
  { id: 'p3', name: '第 50 周周报', time: '12 月 11 日', cad: '周报', by: '周报助手', st: '88 封 · 3 紧急 · 39 已回复', lead: '发布范围已经锁定，招聘进入二面。' },
  { id: 'p5', name: '11 月月报', time: '12 月 1 日', cad: '月报', by: '月报', st: '生成失败', fail: 1, lead: '' }
]
const FILES = [
  { id: 'f1', name: 'Q1 发布清单.xlsx', ic: 'file-spreadsheet', dir: '邮件附件', time: '今天', size: '48 KB', type: 'Office 文档', src: '邮件', by: 'Ada Lin' },
  { id: 'f2', name: '预算明细 v2.pdf', ic: 'file-text', dir: '邮件附件', time: '今天', size: '310 KB', type: 'PDF', src: '邮件', by: 'Ben Ortiz' },
  { id: 'f7', name: '发布公告初稿.md', ic: 'file-text', dir: 'Agent 文档', time: '今天', size: '6 KB', type: 'Markdown', src: 'Agent', by: '周报助手' },
  { id: 'f3', name: '合同修改意见.docx', ic: 'file-text', dir: '合同', time: '昨天', size: '86 KB', type: 'Office 文档', src: '你', by: '你' },
  { id: 'f4', name: '首页第二版.png', ic: 'image', dir: '设计', time: '昨天', size: '1.2 MB', type: '图片', src: '对话', by: 'Chloe Park' },
  { id: 'f5', name: '发布介绍.pptx', ic: 'presentation', dir: '我的文档', time: '周五', size: '5.4 MB', type: 'Office 文档', src: '你', by: '你' },
  { id: 'f8', name: '设计周会逐字稿.md', ic: 'file-text', dir: 'Agent 文档', time: '昨天', size: '22 KB', type: 'Markdown', src: '解析版', by: '通用 Agent', teams: 1 }
]
// 日程：day 0 是周一，at 是几点，src 是来源（mail 邮箱日历、matter 事项日历、agent Agent 日历）
const ev = (id, day, at, dur, name, src = 'mail', o = {}) => ({ id, day, at, dur, name, src, ...o })
const EVENTS = [
  ev('e1', 0, 9.5, 1, '设计评审', 'mail', { who: ['Chloe Park', 'Felix Braun'], loc: '3 楼会议室', rep: 1 }), ev('e2', 0, 15.5, 0.75, '客户访谈', 'mail', { who: ['Grace Osei'], link: 1 }), ev('e3', 0, 16.5, 0.5, '发布同步', 'mail', { who: ['Ada Lin', 'Ben Ortiz', 'Emma Novak'], link: 1, org: 'Ada Lin', rsvp: 1 }),
  ev('e4', 1, 10, 1, '1:1 Ada Lin', 'mail', { who: ['Ada Lin'], rep: 1 }), ev('e5', 1, 14, 1.5, '预算评审', 'mail', { who: ['Ben Ortiz'], org: 'Ben Ortiz', rsvp: 1, tent: 1 }), ev('e6', 2, 9.5, 1, '周会', 'mail', { who: ['Emma Novak', 'Ada Lin'], rep: 1, link: 1 }),
  ev('e7', 2, 13, 0.6, '价格页交法务', 'matter', { m: 't1' }), ev('e8', 3, 15, 1, '排期锁定', 'mail', { who: ['Emma Novak'] }), ev('e9', 3, 11, 0.6, '公告初稿', 'matter', { m: 't1' }), ev('e10', 4, 10, 1, '候选人二面', 'mail', { who: ['Chloe Park'], link: 1 }),
  ev('e11', 4, 17, 0.6, '提交采购申请', 'matter', { m: 't2' }), ev('e12', 4, 17, 0.5, '生成周报', 'agent', { ag: 'g1' }), ev('e13', 3, 9, 0.5, '检查等待中的事项', 'agent', { ag: 'g2' })
]
const hm = (h) => `${Math.floor(h)}:${String(Math.round((h % 1) * 60)).padStart(2, '0')}`
const ACCENTS = [['陶土', '#be4e18'], ['钴蓝', '#2f62c9'], ['青绿', '#0f766e'], ['玫红', '#b83268'], ['石板灰', '#55616f'], ['橄榄', '#5f6b22'], ['琥珀', '#93610a'], ['翡翠', '#23764a'], ['紫罗兰', '#7048b8']]

