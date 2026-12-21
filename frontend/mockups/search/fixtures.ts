// 全部虚构：人名、标题、正文、附件都不来自真实邮箱。
export interface Mail {
  id: number
  subject: string
  sender: string
  date: string
  body: string
  box?: '发件箱'
  file?: string
  /** 附件正文。只在这里命中算较弱匹配。 */
  fileText?: string
  thread?: ReadonlyArray<{ sender: string; date: string; line: string }>
}

const curated: Mail[] = [
  {
    id: 1,
    subject: '【审批】北区渠道整机套装报价方案',
    sender: '林越',
    date: '2026-11-03',
    body: '各位好，北区渠道整机套装报价方案已按上周评审意见调整。主要变化有三处：套装折扣从 12% 改为 10%；服务年限统一为三年；阶梯起订量从 50 台降到 30 台。请在周四前回复是否同意，逾期按同意处理。',
    file: '北区套装报价_v4.xlsx',
    thread: [
      { sender: '林越', date: '2026-11-03', line: '已按评审意见更新到第 4 版，请审批。' },
      { sender: '周子航', date: '2026-11-02', line: '折扣 10% 可以接受，服务年限需要法务确认。' },
      { sender: '何苗', date: '2026-10-30', line: '起订量建议再降一档，渠道反馈压力较大。' },
      { sender: '林越', date: '2026-10-28', line: '第 3 版报价见附件。' }
    ]
  },
  {
    id: 2,
    subject: '海外仓外包装模具第二轮报价',
    sender: '许嘉宁',
    date: '2026-12-17',
    body: '供应商第二轮报价已返回，单套模具下降约 8%，交期从 35 天缩短到 28 天。建议选择第二家，差异对比见附件。如果本周能定，元旦前可以开模。',
    file: '模具报价对比.xlsx',
    thread: [
      { sender: '许嘉宁', date: '2026-12-17', line: '第二轮报价已返回，建议选第二家。' },
      { sender: '沈亦凡', date: '2026-12-12', line: '第一轮偏高，请再谈一轮。' }
    ]
  },
  {
    id: 3,
    subject: 'Re: 年度云资源采购报价确认',
    sender: '沈亦凡',
    date: '2026-12-09',
    body: '三家云厂商的报价我核对过了，按三年预留计算第一家最低，但出口流量单独计费。请确认是否把流量费用也计入总价，再发给采购。',
    thread: [
      { sender: '沈亦凡', date: '2026-12-09', line: '流量费用是否计入总价？' },
      { sender: '我', date: '2026-12-08', line: '请按三年口径重新核对一遍。' }
    ]
  },
  {
    id: 4,
    subject: '展会搭建方案与预算',
    sender: '何苗',
    date: '2026-12-15',
    body: '搭建商给了两套方案，A 方案报价 18 万，B 方案 14 万但不含灯光。我倾向 A，时间更稳。',
    box: undefined
  },
  {
    id: 5,
    subject: '回复: 客户现场改造需求',
    sender: '我',
    date: '2026-12-11',
    box: '发件箱',
    body: '需求已经和现场确认，改造范围是三层和五层。请先按这个范围出一版报价，工期另算。'
  },
  {
    id: 6,
    subject: '翻译服务续约',
    sender: '顾言',
    date: '2026-12-02',
    body: '原供应商续约报价上涨 6%，理由是小语种译员成本增加。我另外问了两家，本周五前给对比。'
  },
  {
    id: 7,
    subject: '【周报】渠道销售 第 47 周',
    sender: '周子航',
    date: '2026-11-22',
    body: '本周新增商机 14 个，其中 5 个进入报价阶段。北区套装方案已批准，下周开始向渠道同步。',
    thread: [
      { sender: '周子航', date: '2026-11-22', line: '第 47 周渠道销售周报。' },
      { sender: '林越', date: '2026-11-23', line: '进入报价阶段的 5 个请补充预计签约时间。' }
    ]
  }
]

const people = ['林越', '许嘉宁', '周子航', '沈亦凡', '何苗', '顾言', '贺知秋', '宋明远']
const places = ['', '（南区）', '（华东仓）', '（第二批）', '（补充）', '（明年）']
const topics: ReadonlyArray<[string, string]> = [
  [
    '仓储货架改造报价',
    '货架改造的报价分两档，差别在承重。按目前库存量，低一档够用，后续扩容再补。'
  ],
  ['实验室设备采购', '两台示波器的报价已经拿到，含三年校准。交期六周，需要本月内下单。'],
  ['渠道培训安排', '培训场地已定，讲师费用报价在预算内。请各区在周三前报名单。'],
  ['Re: 产品手册印刷', '印刷厂更新了报价，5000 册起单价降到 6.8 元。封面覆膜另计。'],
  ['办公区网络升级', '集成商报价包含布线和调试，不含交换机。设备由我们自己提供。'],
  ['【会议纪要】供应商季度沟通', '会上确认明年报价按季度更新，原材料波动超过 5% 时可以重议。'],
  ['样机运输保险', '保险公司报价按货值千分之三，跨境段单独计算。'],
  ['客户答疑：套装与单品差价', '客户问为什么套装报价低于单品合计，已说明包含服务折扣。']
]
const months: ReadonlyArray<[string, number]> = [
  ['2026-12', 3],
  ['2026-11', 4],
  ['2026-10', 6],
  ['2026-09', 4],
  ['2026-08', 1],
  ['2026-07', 2],
  ['2026-06', 3],
  ['2026-05', 1],
  ['2026-03', 5],
  ['2026-02', 2],
  ['2026-01', 1],
  ['2025-12', 2],
  ['2025-11', 1]
]
let n = 0
const generated: Mail[] = months.flatMap(([m, count]) =>
  Array.from({ length: count }, (): Mail => {
    const i = n++
    const [subject, body] = topics[i % topics.length]!
    const day = String(28 - ((i * 7) % 26)).padStart(2, '0')
    const d = m === '2026-12' ? String(4 + (i % 4)).padStart(2, '0') : day
    return {
      id: 100 + i,
      subject: subject + places[Math.floor(i / topics.length) % places.length]!,
      body,
      sender: people[(i * 3) % people.length]!,
      date: `${m}-${d}`
    }
  })
)
const weak: Mail[] = [
  ['2026-12-14', '项目进度汇总 12 月第 2 周'],
  ['2026-11-09', '项目进度汇总 11 月第 1 周'],
  ['2026-10-19', '研发例会材料'],
  ['2026-09-14', '项目进度汇总 9 月第 2 周'],
  ['2026-03-16', '年度预算底稿']
].map(([date, subject], i) => ({
  id: 300 + i,
  subject: subject!,
  sender: people[i]!,
  date: date!,
  file: `${subject}.pdf`,
  body: '材料见附件，请会前阅读。',
  fileText: '…第 6 项：外协件报价待确认，责任人采购部，计划本月完成…'
}))

export const MAILS: readonly Mail[] = [...curated, ...generated, ...weak]

export type Kind = 'mail' | 'teams' | 'matter' | 'file' | 'person'
export interface Item {
  id: string
  kind: Kind
  title: string
  /** 发件人、发言人、负责人；文件是所在文件夹。 */
  who: string
  /** 联系人没有日期，只会出现在最佳匹配或「联系人」里。 */
  date?: string
  text: string
  mail?: Mail
  messages?: ReadonlyArray<{ who: string; text: string }>
  todos?: ReadonlyArray<{ done: boolean; text: string }>
  rows?: ReadonlyArray<readonly string[]>
  role?: string
}

const fromMail = (m: Mail): Item => ({
  id: `mail-${m.id}`,
  kind: 'mail',
  title: m.subject,
  who: m.box ? '我' : m.sender,
  date: m.date,
  text: m.body,
  mail: m
})

const others: Item[] = [
  {
    id: 'teams-1',
    kind: 'teams',
    title: '许嘉宁',
    who: '许嘉宁',
    date: '2026-12-18',
    text: '模具报价我建议选第二家，交期更稳',
    messages: [
      { who: '我', text: '两家的差别主要在哪？' },
      { who: '许嘉宁', text: '模具报价我建议选第二家，交期更稳' },
      { who: '许嘉宁', text: '第一家便宜 2%，但上次晚了十天' }
    ]
  },
  {
    id: 'teams-2',
    kind: 'teams',
    title: '北区渠道群',
    who: '林越',
    date: '2026-11-03',
    text: '第 4 版报价已发邮件，大家今天看下',
    messages: [
      { who: '何苗', text: '起订量这次改了吗？' },
      { who: '林越', text: '第 4 版报价已发邮件，大家今天看下' },
      { who: '周子航', text: '收到，折扣这块我没问题' }
    ]
  },
  {
    id: 'teams-3',
    kind: 'teams',
    title: '采购协作',
    who: '沈亦凡',
    date: '2026-10-13',
    text: '云资源三家报价都到了，我先汇总',
    messages: [
      { who: '沈亦凡', text: '云资源三家报价都到了，我先汇总' },
      { who: '我', text: '按三年口径比' }
    ]
  },
  {
    id: 'matter-1',
    kind: 'matter',
    title: '敲定北区套装报价',
    who: '林越',
    date: '2026-12-10',
    text: '等法务确认三年服务条款，确认后同步渠道',
    todos: [
      { done: true, text: '折扣调整到 10%' },
      { done: true, text: '起订量降到 30 台' },
      { done: false, text: '法务确认三年服务条款' },
      { done: false, text: '向北区渠道同步' }
    ]
  },
  {
    id: 'file-1',
    kind: 'file',
    title: '模具报价对比.xlsx',
    who: '海外仓',
    date: '2026-12-17',
    text: '第二轮报价，两家供应商对比',
    rows: [
      ['供应商', '单套', '交期'],
      ['第一家', '46,000', '35 天'],
      ['第二家', '47,000', '28 天']
    ]
  },
  {
    id: 'file-2',
    kind: 'file',
    title: '北区套装报价_v4.xlsx',
    who: '渠道',
    date: '2026-11-03',
    text: '套装折扣 10%，服务三年，起订 30 台',
    rows: [
      ['项目', '第 3 版', '第 4 版'],
      ['套装折扣', '12%', '10%'],
      ['服务年限', '1 至 3 年', '3 年'],
      ['起订量', '50', '30']
    ]
  }
]

const roles = [
  '渠道产品经理',
  '采购主管',
  '北区销售',
  'IT 负责人',
  '市场活动',
  '本地化',
  '定价分析',
  '工厂接口人'
]
const persons: Item[] = people.map((name, i) => ({
  id: `person-${i}`,
  kind: 'person',
  title: name,
  who: roles[i]!,
  text: `${roles[i]!}，最近联系在 12 月`,
  role: roles[i]!
}))

export const ITEMS: readonly Item[] = [...MAILS.map(fromMail), ...others, ...persons]

const semanticMails: Mail[] = [
  {
    id: 502,
    subject: '回复: 出厂价同步与发布节奏',
    sender: '宋明远',
    date: '2026-12-16',
    body: '出厂价调整定在下周一生效，请在此之前通知各区。旧价格的订单按下单日期执行。'
  },
  {
    id: 503,
    subject: '付费服务定价讨论',
    sender: '林越',
    date: '2026-12-14',
    body: '服务部分建议单独标价，方便后续续费。上周的会上大家对年费 300 和 360 两档还有分歧。'
  },
  {
    id: 501,
    subject: '产品价格分级确认',
    sender: '贺知秋',
    date: '2026-09-18',
    body: '价格分为三级：标准价、渠道价、项目价。项目价需要单独审批，超过九折要总监签字。'
  },
  {
    id: 505,
    subject: 'Quotation for sample units',
    sender: 'Elena Marsh',
    date: '2026-08-06',
    body: 'Please find the revised quotation for 20 sample units. Lead time is three weeks after confirmation.'
  },
  {
    id: 504,
    subject: '渠道返点规则说明',
    sender: '周子航',
    date: '2026-10-21',
    body: '返点按季度结算，达到目标 80% 起算，超过 120% 后不再累加。'
  }
]
/** 意思相近：不含搜索词，但内容相关。按相近程度排列。 */
export const SEMANTIC: readonly Item[] = semanticMails.map(fromMail)

export const RECENT_SEARCHES = ['报价', '林越', '上周谁提到了价格调整', '展会 预算']
export const RECENT_IDS = [
  'mail-2',
  'matter-1',
  'teams-1',
  'file-2',
  'mail-4',
  'person-0',
  'mail-3'
]

export const PAGE_COMMANDS = [
  ['回复', 'R'],
  ['全部回复', '⇧R'],
  ['标记完成', 'E'],
  ['加入事项', ''],
  ['生成回复草稿', '']
] as const
export const GLOBAL_COMMANDS = [
  ['写邮件', 'C'],
  ['新建事项', ''],
  ['前往日历', ''],
  ['前往设置', '⌘,'],
  ['切换到浅色', ''],
  ['重新打开关闭的标签页', '⌘⇧T'],
  ['检查更新', '']
] as const
export const HINT_COMMANDS = ['回复', '写邮件', '新建事项'] as const
