import type { Source, Task } from './data'

/** 没归类的任务，matter 就写这个名字 */
export const INBOX = '收集箱'

export interface Line {
  id: string
  who: 'me' | 'bot'
  text: string
  /** 说到的任务，点一下能过去 */
  task?: string
}
export interface Doc {
  source: Source | 'file'
  title: string
  note: string
}
export interface Person {
  name: string
  role: string
  note: string
}
export interface LogEntry {
  id: string
  time: string
  text: string
}

export interface Matter {
  id: string
  name: string
  /** 一句现状 */
  state: string
  goal?: string
  due?: string
  /** 主要由谁跟进 */
  agent: string
  /** 标题里有这些词的任务，推荐归到这里 */
  words: string[]
  docs: Doc[]
  people: Person[]
  log: LogEntry[]
  brief: string[]
  runs: LogEntry[]
  chat: Line[]
  done?: boolean
  archived?: boolean
}

const lines = (...items: [string, string][]): LogEntry[] =>
  items.map(([time, text], i) => ({ id: `l${i}`, time, text }))

export const INITIAL_MATTERS: Matter[] = [
  {
    id: 'launch',
    name: 'Q1 发布',
    state: '12 项做完 9 项，还差定价和支付回调',
    goal: '上线第一周没有阻断问题',
    due: '1 月 13 日',
    agent: 'jarvis',
    words: ['发布', '上线', '支付', '定价'],
    docs: [
      { source: 'file', title: '发布计划', note: '昨天更新' },
      { source: 'teams', title: 'Teams「Q1 发布」', note: '今天 34 条' },
      { source: 'mail', title: '支付回调超时的排查', note: '3 封邮件' },
      { source: 'file', title: '发布说明，第三稿', note: '差定价一段' }
    ],
    people: [
      { name: '林岚', role: '写发布说明', note: '今天 18:00 前定稿' },
      { name: 'Ben Ortiz', role: '更新网站', note: '等发布说明' },
      { name: 'Ada Lin', role: '审预算', note: '' }
    ],
    log: lines(
      ['今天 11:20', '林岚说定价一段补完就能定稿'],
      ['昨天', '帮助文档更新完了'],
      ['周五', '定了不再加新功能'],
      ['12 月 14 日', '上线日期定在 1 月 13 日']
    ),
    brief: ['发布说明由林岚定稿，别直接改', '首日放量没定之前，不要对外说比例'],
    runs: lines(
      ['12:30', '准备 16:30 发布同步，2 分 10 秒'],
      ['9:00', '早上看了一遍，没有新的阻塞，48 秒'],
      ['昨天 9:00', '发现支付回调偶尔超时，1 分 35 秒']
    ),
    chat: [
      { id: 'c1', who: 'me', text: '支付回调现在什么情况？' },
      {
        id: 'c2',
        who: 'bot',
        text: '还是偶尔超时，今天出现 2 次。开发说周四给结论，我周四上午再去问。'
      },
      { id: 'c3', who: 'bot', text: '16:30 的同步会材料齐了，有两件事要当场定。', task: 'n3' }
    ]
  },
  {
    id: 'booth',
    name: '演示间预算',
    state: '三家报价差 2.1 万元，灯光周四进场',
    goal: '总价不超过 18 万元',
    due: '12 月 25 日',
    agent: 'jarvis',
    words: ['演示间', '灯光', '搭建', '显示屏', '物业', '施工'],
    docs: [
      { source: 'file', title: '三份搭建报价', note: '16.2 到 18.3 万元' },
      { source: 'mail', title: '物业的施工批复', note: '周四 9:00 到 18:00' },
      { source: 'teams', title: 'Teams「演示间筹备」', note: '今天 12 条' },
      { source: 'file', title: '采购清单', note: '26 项到货 21 项' }
    ],
    people: [
      { name: 'Ada Lin', role: '批预算', note: '搭建可以晚一周付款' },
      { name: '林岚', role: '现场', note: '今天要约灯光师傅' }
    ],
    log: lines(
      ['今天 10:26', '显示屏供应商发来两种保修价'],
      ['昨天', 'Ada 同意搭建晚一周付款'],
      ['上周二', '总价上限定为 18 万元']
    ),
    brief: ['报价一律换成含税价再比', '显示屏单独采购，不算在搭建里'],
    runs: lines(
      ['13:31', '比较三家搭建报价，还在做'],
      ['11:49', '写好给林岚的回复，52 秒'],
      ['10:28', '算了两种保修价，1 分 4 秒']
    ),
    chat: [
      { id: 'c1', who: 'me', text: '乙家没写布线，找找是不是漏了。' },
      { id: 'c2', who: 'bot', text: '在找，邮件里提过一次布线另算。', task: 'd2' }
    ]
  },
  {
    id: 'interview',
    name: '客户访谈',
    state: '第二轮名单等 Ada 确认',
    agent: 'jarvis',
    words: ['访谈', '用户', '提纲'],
    docs: [
      { source: 'file', title: '访谈提纲', note: '三部分，11 个问题' },
      { source: 'file', title: '上一轮要点', note: '6 场' },
      { source: 'calendar', title: '今天 10:00 的录音', note: '48 分钟' }
    ],
    people: [
      { name: 'Grace Osei', role: '约用户', note: '等你回时间' },
      { name: 'Ada Lin', role: '定名单', note: '等 1 天了' }
    ],
    log: lines(
      ['今天 11:05', '上午的访谈纪要发给了 4 个人'],
      ['昨天 16:05', '6 个人的名单发给 Ada 了']
    ),
    brief: ['提纲提前一天发给对方', '每场不超过 45 分钟'],
    runs: lines(['9:14', '写好给 Grace 的回信，1 分 2 秒'], ['昨天', '整理名单，40 秒']),
    chat: [{ id: 'c1', who: 'bot', text: '录音还在转写，转好我就整理成要点。', task: 'x3' }]
  },
  {
    id: 'contract',
    name: '供应商合同续签',
    state: '等 Dev 的报价，合同月底到期',
    due: '12 月 31 日',
    agent: 'contract',
    words: ['合同', '续签', '条款', 'Dev'],
    docs: [
      { source: 'file', title: '去年的合同', note: '11 条' },
      { source: 'file', title: '今年的草稿', note: '13 条' }
    ],
    people: [{ name: 'Dev Rao', role: '对方商务', note: '等 2 天了' }],
    log: lines(['上周五', '请 Dev 给续签报价'], ['12 月 10 日', '收到新合同草稿']),
    brief: ['走流程要留三个工作日'],
    runs: lines(['13:20', '核对续签条款，还在做']),
    chat: []
  },
  {
    id: 'hiring',
    name: '招聘产品设计师',
    state: '三位候选人都约好了一面',
    agent: 'jarvis',
    words: ['招聘', '候选人', '面试', '二面'],
    docs: [{ source: 'file', title: '岗位描述', note: '上周改过' }],
    people: [{ name: '周然', role: '人事', note: '' }],
    log: lines(['昨天', '三位候选人都确认了时间']),
    brief: ['先看作品集，再约面试'],
    runs: lines(['昨天 15:12', '约好三位一面，2 分 40 秒']),
    chat: []
  },
  {
    id: 'network',
    name: '办公室网络升级',
    state: '12 月 4 日做完',
    agent: 'jarvis',
    words: ['网络'],
    docs: [{ source: 'file', title: '验收记录', note: '两层都通过' }],
    people: [],
    log: lines(['12 月 4 日', '两层楼都切到新网络']),
    brief: [],
    runs: [],
    chat: [],
    done: true
  }
]

/** 还没建成事项、但认得出来的主题 */
export const TOPICS: { name: string; words: string[] }[] = [
  { name: '客户培训', words: ['培训'] },
  { name: '东京出差', words: ['东京', '签证'] }
]
/** 同一主题攒到几件才提议 */
export const ENOUGH = 3

/** 「同主题的第三件」用的，不够三件时依次补上 */
export const TRAINING: Pick<Task, 'title' | 'source' | 'from'>[] = [
  {
    title: '把客户培训的讲稿改到 20 分钟',
    source: 'teams',
    from: '来自 Teams「客户支持」，刚刚'
  },
  { title: '给客户培训准备练习账号', source: 'mail', from: '来自 Nora 的邮件，刚刚' },
  { title: '定下客户培训在哪天', source: 'calendar', from: '来自今天的客户周会' }
]

// 逗号两边都是动词开头才算两件事，「回 Ada，说周四可以」还是一件
const VERB =
  /^(买|订|问|写|改|给|把|约|找|查|发|回|催|看|核对|确认|定|补|交|寄|取|还|提醒|整理|准备|更新|联系|安排|报销|打电话|预约|申请|续|帮我|让)/

const tidy = (text: string): string =>
  text
    .replace(/^\s*(?:[-*•·]|\d+[.、)）](?!\d))\s*/, '')
    .replace(/^\s*(?:还有|另外|然后|顺便|再)[，,、\s]*/, '')
    .replace(/[，,。；;\s]+$/, '')
    .trim()

/** 一次写了几件，拆成几条 */
export function splitTasks(text: string): string[] {
  return text
    .split(/[\n；;]+|\s+(?=\d+[.、)）](?!\d))/)
    .flatMap((line) => {
      const parts = line
        .split(/[，,。]/)
        .map(tidy)
        .filter(Boolean)
      return parts.length > 1 && parts.every((p) => VERB.test(p)) ? parts : [tidy(line)]
    })
    .filter(Boolean)
}
