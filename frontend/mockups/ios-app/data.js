// 全部是编造的示例数据。原型里的「现在」固定在 12 月 22 日 周二 8:05
const NOW = 8 + 5 / 60
const PEOPLE = {
  'Ada Lin': {
    org: 'Example Co · 产品部',
    role: '产品运营',
    mail: 'ada.lin@example.com',
    n: 126,
    h: 16,
    note: '发布相关的事都由 Ada 汇总，习惯在周四前定稿。'
  },
  'Ben Ortiz': {
    org: 'Example Co · 行政部',
    role: '办公行政',
    mail: 'ben.ortiz@example.com',
    n: 64,
    h: 190,
    note: '负责采购和场地，预算类邮件会附明细表。'
  },
  'Chloe Park': {
    org: 'Example Co · 产品部',
    role: '设计师',
    mail: 'chloe.park@example.com',
    n: 88,
    h: 326,
    note: '主导首页改版。'
  },
  'Dev Rao': {
    org: 'Northwind · 商务部',
    role: '客户经理',
    mail: 'dev.rao@example.com',
    n: 52,
    h: 222,
    note: '供应商合同的对接人，通常当天回复。'
  },
  'Emma Novak': {
    org: 'Example Co · 产品部',
    role: '项目经理',
    mail: 'emma.novak@example.com',
    n: 97,
    h: 96,
    note: '主持周会，发纪要。'
  },
  'Felix Braun': {
    org: 'Example Co · 市场部',
    role: '文案',
    mail: 'felix.braun@example.com',
    n: 33,
    h: 268,
    note: '写首页和公告的文案。'
  },
  'Grace Osei': {
    org: 'Example Co · 客户部',
    role: '客户成功',
    mail: 'grace.osei@example.com',
    n: 41,
    h: 150,
    note: '安排客户访谈。'
  },
  'Hiro Tanaka': {
    org: 'Northwind · 研发部',
    role: '工程师',
    mail: 'hiro.tanaka@example.com',
    n: 12,
    h: 48,
    note: '接口对接，写英文邮件。'
  }
}
const MAILS = [
  {
    id: 'm4',
    from: 'Dev Rao',
    at: '06:52',
    g: '夜里到的',
    un: 1,
    pri: '紧急',
    act: '需要回复',
    sub: 'Re: 供应商合同修改意见',
    cc: 2,
    sum: '赔偿上限已谈拢，付款周期对方想维持 30 天。',
    dig: '第 7 条的赔偿上限按你的写法改了。只剩付款周期：对方想维持 30 天，你们要的是 45 天。现有合同月底到期。',
    body: [
      '早上好，',
      '第 7 条的赔偿上限，我们同意按你们的写法改，修订版在附件里。',
      '付款周期还没有谈拢。财务这边希望维持 30 天，原因是其他客户也是这个周期。如果你们坚持 45 天，我需要今天再去争取一次。',
      '现有合同月底到期，最好这周能签。'
    ],
    att: [['合同修订版.docx', '86 KB']],
    old: [
      ['我', '12 月 18 日', '第 7 条的赔偿上限建议改成合同金额的一倍，付款周期改成 45 天。'],
      ['Dev Rao', '12 月 19 日', '收到，两条我都拿去和法务、财务确认。'],
      ['我', '昨天', '有结果了吗？我们想赶在月底前签。']
    ],
    draft:
      'Dev，\n\n赔偿上限就按修订版走，谢谢。\n\n付款周期我们还是希望 45 天，和其他供应商保持一致。今天下午方便的话，我们通 15 分钟电话定下来？',
    alt: {
      更短: 'Dev，赔偿上限没问题。付款周期我们需要 45 天，下午通个电话？',
      更正式:
        'Dev 您好，\n\n感谢确认第 7 条的修改，我方对修订版无异议。\n\n关于付款周期，我方仍希望定为 45 天，与现有供应商保持一致。如您今天下午方便，建议安排 15 分钟通话确认。',
      英文: 'Hi Dev,\n\nThe liability cap in the revised draft works for us, thank you.\n\nOn payment terms, we would still like 45 days, in line with our other suppliers. Could we take 15 minutes this afternoon to settle it?'
    }
  },
  {
    id: 'm8',
    from: 'Hiro Tanaka',
    at: '03:47',
    g: '夜里到的',
    un: 1,
    pri: '较急',
    act: '需要回复',
    sub: 'Rate limit on the sync API',
    cc: 0,
    sum: '压测每分钟 600 次触发限流，想确认是不是预期。',
    dig: '压测时每分钟 600 次请求会被限流。对方想确认这是不是预期，以及能不能提高到 1200 次。',
    body: [
      'Hi,',
      'We hit the rate limit at 600 requests per minute during load testing. Is this expected?',
      'If so, could we raise it to 1,200 for our account before the launch?'
    ],
    tr: [
      '你好，',
      '我们压测时，每分钟 600 次请求触发了限流。这是预期的吗？',
      '如果是，能不能在上线前把我们账号的上限提高到 1200 次？'
    ],
    draft:
      'Hi Hiro,\n\nYes, 600 requests per minute is the default limit. We can raise it to 1,200 for your account. I will confirm the date with our team today.',
    alt: {
      更短: 'Hi Hiro, yes, 600/min is the default. We can raise it to 1,200. Date to follow today.',
      更正式:
        'Dear Hiro,\n\nThank you for reporting this. The default limit is 600 requests per minute, so the behaviour is expected. We are able to raise it to 1,200 for your account, and I will confirm the effective date today.',
      中文: 'Hiro 你好，\n\n是预期的，默认上限就是每分钟 600 次。可以给你们提高到 1200 次，生效日期我今天和团队确认后告诉你。'
    }
  },
  {
    id: 'm1',
    from: 'Ada Lin',
    at: '01:20',
    g: '夜里到的',
    un: 1,
    pri: '重要',
    act: '需要决定',
    sub: 'Q1 发布清单，周四前请确认',
    cc: 3,
    sum: '剩两处要你定：引导是否晚一周，英文版是否等法务。',
    dig: '清单大部分已经和研发对过。还有两处要你决定：新手引导是否晚一周上线，价格页英文版要不要等法务。周四下午锁排期。',
    body: [
      '附件是整理好的 Q1 发布清单，大部分已经和研发对过，还有两处需要你拍板：',
      '1. 新手引导是跟首发一起上，还是晚一周单独上。\n2. 价格页的英文版要不要等法务看完再放。',
      '周四下午要锁定排期，希望在那之前收到你的意见。'
    ],
    att: [['Q1 发布清单.xlsx', '48 KB']],
    old: [
      ['我', '12 月 18 日', '发布清单这周能给我一版吗？'],
      ['Ada Lin', '12 月 18 日', '可以，周二早上之前发你。']
    ],
    draft:
      'Ada，\n\n两件事这样定：\n1. 新手引导晚一周单独上，先保证首发稳定。\n2. 价格页英文版等法务看完再放。\n\n排期按这个锁就好。',
    alt: {
      更短: 'Ada，引导晚一周单独上，英文版等法务。按这个锁排期。',
      更正式:
        'Ada 你好，\n\n关于清单中的两处待定项，我的意见如下：\n1. 新手引导延后一周单独上线。\n2. 价格页英文版待法务审阅后发布。\n\n请据此锁定排期。',
      英文: 'Hi Ada,\n\nLet us ship onboarding a week later on its own, and hold the English pricing page until legal has reviewed it. Please lock the schedule on that basis.'
    }
  },
  {
    id: 'm3',
    from: 'Chloe Park',
    at: '00:36',
    g: '夜里到的',
    un: 1,
    pri: '一般',
    act: '仅供参考',
    sub: '设计稿第二版反馈',
    sum: '首页留白合适，按钮层级还要再收。',
    dig: '首页留白已经合适。按钮层级还要再收，一屏里有三个看起来同样重要的按钮。',
    body: [
      '首页的留白好多了。',
      '按钮层级还可以再收一点，现在一屏里有三个看起来同样重要的按钮。今天评审时我们过一遍。'
    ],
    draft: '好，评审时一起看。',
    alt: {}
  },
  {
    id: 'm2',
    from: 'Ben Ortiz',
    at: '昨天 18:40',
    g: '昨天',
    pri: '重要',
    act: '需要审阅',
    sub: '演示间预算，第二版',
    cc: 1,
    sum: '投影换成显示屏，总价降到 8.4 万，等你确认。',
    dig: '投影换成了显示屏，总价从 9.6 万降到 8.4 万，安装也更快。你确认后 Ben 就提交申请。',
    body: ['把投影换成了显示屏，总价低了一些，安装也更快。明细如下：'],
    table: [
      ['项目', '型号', '数量', '单价', '小计', '备注'],
      ['显示屏', '86 寸商用', '2', '26,000', '52,000', '含支架'],
      ['音响', '吸顶式', '4', '3,500', '14,000', ''],
      ['会议主机', '一体式', '1', '12,000', '12,000', '三年保修'],
      ['安装', '', '1', '6,000', '6,000', '两天完成'],
      ['合计', '', '', '', '84,000', '']
    ],
    tail: ['没有问题的话，我今天就提交申请。'],
    att: [['预算明细 v2.pdf', '310 KB']],
    draft: 'Ben，明细没有问题，可以提交申请。',
    alt: {
      更短: '没问题，提交吧。',
      更正式: 'Ben 你好，明细已核对，无异议，请提交采购申请。',
      英文: 'Hi Ben, the breakdown looks good. Please go ahead and submit it.'
    }
  },
  {
    id: 'm7',
    from: 'Grace Osei',
    at: '昨天 17:05',
    g: '昨天',
    pri: '一般',
    act: '需要会议',
    sub: '客户访谈时间',
    cc: 0,
    sum: '客户下周一下午 3:30 可以，等你确认。',
    dig: '客户下周一下午 3:30 可以，线上进行，约 45 分钟。那个时段你没有别的安排。',
    body: ['客户那边下周一下午 3:30 可以，线上进行，约 45 分钟。', '你可以的话我就发邀请。'],
    draft: 'Grace，可以，发邀请吧。',
    alt: {}
  },
  {
    id: 'm5',
    from: 'Emma Novak',
    at: '昨天 16:10',
    g: '昨天',
    fl: 1,
    pri: '一般',
    act: '已完结',
    sub: '周会纪要',
    sum: '三个结论、两个待办，下次周会改到周三。',
    dig: '三个结论，两个待办。下次周会改到周三上午 9:30。',
    body: ['三个结论，两个待办，都写在下面了。', '下次周会改到周三上午。'],
    draft: '收到，谢谢。',
    alt: {}
  },
  {
    id: 'm6',
    from: 'Felix Braun',
    at: '昨天 11:22',
    g: '昨天',
    pri: '低',
    act: '仅供参考',
    sub: '新版首页文案',
    sum: '主标题两个方向，对方偏向直接说结果。',
    dig: '主标题给了两个方向，一个说功能，一个说结果。Felix 偏向后者。',
    body: ['主标题给了两个方向，一个直接说功能，一个说结果。我偏向后者。'],
    draft: '我也偏向后一个。',
    alt: {}
  },
  {
    id: 'o1',
    from: '构建通知',
    at: '昨天 09:30',
    g: '昨天',
    pri: '低',
    act: '仅供参考',
    sub: '预览环境已更新',
    sum: '预览环境更新成功，没有失败项。',
    dig: '预览环境更新成功。',
    body: ['预览环境已更新，全部检查通过。'],
    draft: '',
    alt: {},
    bot: 1
  }
]
const NEW_MAILS = [
  {
    id: 'n1',
    from: 'Emma Novak',
    at: '08:05',
    g: '刚到',
    un: 1,
    pri: '重要',
    act: '需要回复',
    sub: '明天周会要不要加发布议题',
    sum: '想把发布排期加进明天周会，问你要多久。',
    dig: 'Emma 想把发布排期加进明天的周会，问你需要多长时间。',
    body: ['明天的周会想加一个发布排期的议题，你需要多长时间？'],
    draft: '加上吧，15 分钟就够。',
    alt: {}
  },
  {
    id: 'n2',
    from: '产品周报',
    at: '08:04',
    g: '刚到',
    un: 1,
    pri: '低',
    act: '仅供参考',
    sub: '本周产品动态',
    sum: '三条更新，没有需要你处理的。',
    dig: '三条产品更新。',
    body: ['这一周有三条更新。'],
    draft: '',
    alt: {},
    bot: 1
  }
]
// 等你决定的卡片。k：send 发草稿，pick 二选一，approve 点开看完整内容再批
const DECKS = [
  {
    id: 'd1',
    k: 'send',
    who: 'Dev Rao',
    mail: 'm4',
    t: '回复 Dev Rao，争取 45 天付款',
    why: '合同月底到期，对方在等这一条'
  },
  {
    id: 'd2',
    k: 'pick',
    who: 'Ada Lin',
    mail: 'm1',
    t: '新手引导什么时候上线？',
    why: 'Ada 周四下午锁排期',
    opts: [
      ['晚一周单独上', '首发少一个变量，助手建议选这个'],
      ['跟首发一起上', '用户一来就能看到引导']
    ]
  },
  {
    id: 'd3',
    k: 'approve',
    who: '周报助手',
    t: '把公告初稿发到「发布小组」',
    why: '群里有 4 人，发出后所有人都能看到'
  }
]
const DRAFT_POST = [
  '大家好，Q1 发布的公告初稿写好了，请在周四前看一遍。',
  '一、新手引导。第一次打开时，分三步带用户连上邮箱、选好偏好、试一次搜索。',
  '二、价格页。换成新的三档结构，原有用户的价格不变。',
  '三、修复。解决了大附件上传中断、日历时区显示错误等 14 个问题。',
  '第二段里的价格还没有最终确认，发布前需要 Ben 再核对一次。'
]
// 日程。d 是日期，12 月 21 日为 21，1 月 1 日为 32
const EVENTS = [
  { id: 'e0', d: 21, a: 15.5, b: 16.25, t: '客户访谈', link: 1, who: ['Grace Osei'] },
  {
    id: 'e1',
    d: 22,
    a: 9.5,
    b: 10.5,
    t: '设计评审',
    loc: '3 楼会议室',
    who: ['Chloe Park', 'Felix Braun'],
    mail: ['m3', 'm6'],
    note: '看首页第二版。上次留下的问题是按钮层级。'
  },
  {
    id: 'e2',
    d: 22,
    a: 11,
    b: 11.5,
    t: '1:1 Ada Lin',
    link: 1,
    who: ['Ada Lin'],
    mail: ['m1'],
    note: 'Ada 在等你定两件事：引导上线时间，英文版是否等法务。'
  },
  {
    id: 'e3',
    d: 22,
    a: 14,
    b: 15.5,
    t: '预算评审',
    link: 1,
    who: ['Ben Ortiz', 'Emma Novak'],
    ask: 1,
    mail: ['m2'],
    note: '第二版预算总价 8.4 万，比上一版低 1.2 万。'
  },
  {
    id: 'e4',
    d: 22,
    a: 16.5,
    b: 17,
    t: '发布同步',
    link: 1,
    who: ['Ada Lin', 'Ben Ortiz', 'Emma Novak'],
    mail: ['m1']
  },
  {
    id: 'e5',
    d: 23,
    a: 9.5,
    b: 10.5,
    t: '周会',
    link: 1,
    who: ['Emma Novak', 'Ada Lin'],
    mail: ['m5']
  },
  { id: 'e6', d: 23, a: 13, b: 13.5, t: '价格页交法务', matter: 1, who: ['Ben Ortiz'] },
  {
    id: 'e7',
    d: 24,
    a: 15,
    b: 16,
    t: '锁定排期',
    loc: '线上',
    link: 1,
    who: ['Emma Novak', 'Ada Lin']
  },
  { id: 'e8', d: 25, all: 1, t: '圣诞节' },
  { id: 'e9', d: 28, a: 10, b: 11, t: '候选人二面', link: 1, who: ['Chloe Park'] },
  { id: 'e10', d: 30, a: 9.5, b: 10.5, t: '周会', link: 1, who: ['Emma Novak', 'Ada Lin'] },
  { id: 'e11', d: 32, all: 1, t: '元旦' }
]
const REPORTS = [
  {
    id: 'r1',
    t: '早间简报',
    at: '7:30',
    by: '助手',
    lead: '夜里 4 封，3 封要处理。合同今天要有结论。',
    body: [
      [
        '今天要有结论',
        '供应商合同。赔偿上限已经谈拢，只剩付款周期。Dev 说今天还能再争取一次，建议上午就回。'
      ],
      [
        '可以等到周四',
        'Q1 发布清单里的两处待定项。Ada 周四下午锁排期，11:00 的 1:1 正好可以当面定。'
      ],
      ['今天的会', '四场。9:30 设计评审前可以先看 Chloe 的反馈，14:00 预算评审还没有回应邀请。'],
      ['已经替你处理的', '归档了 9 封系统通知，没有需要你看的。']
    ]
  },
  {
    id: 'r2',
    t: '第 51 周周报',
    at: '周五',
    by: '周报助手',
    lead: '五件事项里两件要你推进。',
    body: [
      ['进展', '发布范围已锁定，公告初稿写好。演示间预算出了第二版。'],
      ['风险', '供应商合同月底到期，付款周期还没谈拢。'],
      ['下周', '周四锁排期，周五前提交采购申请。']
    ]
  }
]
const FILES = [
  ['Q1 发布清单.xlsx', 'm1'],
  ['合同修订版.docx', 'm4'],
  ['预算明细 v2.pdf', 'm2']
]
const MATTERS = [
  {
    t: 'Q1 发布',
    st: '进行中',
    sum: '发布范围已锁定，剩两处待定。',
    todo: [
      ['确认新手引导的上线时间', 0],
      ['价格页英文版交法务', 0],
      ['锁定发布范围', 1]
    ]
  },
  {
    t: '供应商合同续签',
    st: '等待对方',
    sum: '只剩付款周期没谈拢。',
    todo: [
      ['等对方确认付款周期', 0],
      ['修改第 7 条', 1]
    ]
  },
  {
    t: '演示间预算',
    st: '进行中',
    sum: '第二版明细等确认。',
    todo: [
      ['看第二版明细', 0],
      ['提交采购申请', 0]
    ]
  }
]
// Teams 会话。wait 是在等你回；dig 是助手的概括；draft 是助手写好的一句；msgs 的第四位是附加信息
const TEAMS = [
  {
    id: 't2',
    name: '发布小组',
    grp: 1,
    who: ['Emma Novak', 'Grace Osei', 'Ben Ortiz', 'Ada Lin'],
    at: '昨天 19:12',
    un: 1,
    me: 1,
    wait: 'Ben 问价格页能不能由他去跟法务',
    dig: '公告由周报助手先出初稿，Grace 来改。Ben 想接手价格页的法务审阅，在等你点头。',
    draft: '可以，价格页你来跟。周三前交给法务，有卡住的地方直接找我。',
    msgs: [
      ['Emma Novak', '18:40', '@我 发布公告谁来写初稿？'],
      ['Grace Osei', '18:46', '可以让周报助手先出一版，我来改', { re: '👍 2' }],
      [
        '我',
        '18:52',
        '好，周四前给我看一眼',
        { q: ['Grace Osei', '可以让周报助手先出一版，我来改'] }
      ],
      ['Ben Ortiz', '19:12', '@我 价格页我来跟法务，可以吗？']
    ]
  },
  {
    id: 't1',
    name: 'Ada Lin',
    who: ['Ada Lin'],
    at: '昨天 21:36',
    un: 2,
    wait: '引导如果晚一周，公告要不要一起改',
    dig: 'Ada 把清单发到了你的邮箱。她担心引导晚一周的话，公告里那段也要跟着改。',
    draft: '引导晚一周的话，公告里先删掉那一段，单独上线时再发一条。',
    msgs: [
      ['Ada Lin', '21:34', '清单发你邮箱了，两处等你定', { f: 'Q1 发布清单.xlsx' }],
      ['Ada Lin', '21:36', '引导如果晚一周，公告也要跟着改吗？']
    ]
  },
  {
    id: 't3',
    name: '产品 / 设计',
    ch: 1,
    who: ['Chloe Park', 'Felix Braun'],
    at: '昨天 17:20',
    dig: '首页第二版放上来了，Felix 偏向直接说结果的标题，Chloe 会再改一版。',
    msgs: [
      ['Chloe Park', '17:02', '首页第二版放上去了，重点看按钮层级'],
      ['Felix Braun', '17:10', '标题我偏向后一个'],
      ['Chloe Park', '17:20', '好，我再改一版']
    ]
  },
  {
    id: 't5',
    name: 'Hiro Tanaka',
    who: ['Hiro Tanaka'],
    at: '昨天 16:48',
    msgs: [
      [
        'Hiro Tanaka',
        '16:45',
        'Load test is done. I will send the numbers by email tonight.',
        { tr: '压测做完了，今晚把数据发到你邮箱。' }
      ],
      ['我', '16:48', 'Great, thanks.']
    ]
  },
  {
    id: 't4',
    name: 'Emma Novak',
    who: ['Emma Novak'],
    at: '昨天 11:05',
    msgs: [
      ['Emma Novak', '10:58', '周会改到周三上午，可以吗？'],
      ['我', '11:05', '可以']
    ]
  }
]
const CHATS = [
  ['合同第 7 条的改法', '昨天'],
  ['给法务的说明怎么写', '周一'],
  ['比较两版演示间预算', '周五'],
  ['客户访谈要问什么', '12 月 15 日']
]
// 助手的回答。step 是过程，out 是结果段落，src 是依据，go 是可以接着做的事
const ANSWERS = {
  理一下这件事的来龙去脉: {
    step: ['正在读 12 封往来邮件', '正在看事项「供应商合同续签」'],
    did: '读了 12 封邮件、1 件事项',
    out: [
      '这份合同从 12 月 11 日开始谈，原本有两处分歧，现在只剩一处。',
      '**已经谈拢：**第 7 条的赔偿上限，改成合同金额的一倍。Dev 今天早上确认，修订版在附件里。',
      '**还没谈拢：**付款周期。对方要 30 天，你们要 45 天。Dev 说今天还能再争取一次。',
      '**时间：**现有合同月底到期。留出签字的时间，最晚周四要定下来。'
    ],
    src: ['m4'],
    go: ['reply:m4', '看写好的回复']
  },
  今天最要紧的是什么: {
    step: ['正在看今天的邮件、日程和事项'],
    did: '看了 9 封邮件、4 场会、3 件事项',
    out: [
      '供应商合同。Dev 今天还能帮你争取一次付款周期，过了今天就很难在月底前签完。',
      '回复已经写好，发出去大约一分钟。',
      '其他的都能等：Ada 的两个问题可以在 11:00 的 1:1 里当面定，Ben 的预算 14:00 会上再确认。'
    ],
    src: ['m4', 'm1', 'm2'],
    go: ['reply:m4', '看写好的回复']
  },
  下午能空出一小时吗: {
    step: ['正在看今天下午的日程'],
    did: '看了 2 场会',
    out: [
      '可以，15:30 到 16:30 是空的，前后分别是预算评审和发布同步。',
      '如果要更早，只能把预算评审往后挪。那场会 Ben 和 Emma 都要参加，不建议动。'
    ],
    src: []
  },
  这封邮件要我做什么: { step: ['正在读这封邮件'], did: '读了这个会话', out: null, src: [] }
}
