import { INBOX } from './matterData'
import type { BotState } from './types'

export type Level = 'careful' | 'active' | 'free'
export type Source = 'mail' | 'teams' | 'calendar' | 'me'
export type Group = 'need' | 'doing' | 'next' | 'wait' | 'later' | 'done'

export interface Step {
  id: string
  text: string
  state: 'todo' | 'doing' | 'done'
  /** 进行中时轮流显示的细节 */
  lines?: string[]
}

export interface Evidence {
  source: Source | 'file'
  label: string
  text: string
}

export interface ReplyProduct {
  kind: 'reply'
  via: 'mail' | 'teams'
  to: string
  /** 撤回提示里用的称呼 */
  short: string
  subject: string
  asked: string
  /** 改过的正文写回对应的一版，换说法再换回来不会丢 */
  drafts: string[]
  version: number
  rewriting?: boolean
  nudge?: boolean
}
export interface PrepProduct {
  kind: 'prep'
  title: string
  points: string[]
  questions: string[]
  full: { heading: string; lines: string[] }[]
  open?: boolean
}
export interface DecideProduct {
  kind: 'decide'
  title: string
  options: { id: string; label: string; reason: string; cost: string; lean?: string }[]
  chosen?: string
}
export interface ActionItem {
  text: string
  owner: 'me' | 'jarvis'
  on: boolean
}
export interface ActionsProduct {
  kind: 'actions'
  title: string
  items: ActionItem[]
}
export interface AskProduct {
  kind: 'ask'
  title: string
  text: string
  sim: SimKey
}
export type Product = ReplyProduct | PrepProduct | DecideProduct | ActionsProduct | AskProduct

export interface Wait {
  who: string
  days: number
  /** 第几天自动起草催办 */
  auto: number
  sim: 'nudge' | 'nudge2'
}

export interface Task {
  id: string
  title: string
  matter: string
  source: Source
  from: string
  group: Group
  /** 'me' 或助手 id */
  owner: string
  time: string
  /** 列表第二行末尾的「现在怎样」；正在做的任务用当前步骤代替 */
  now: string
  bot?: BotState
  startedAt?: number
  steps: Step[]
  /** 今日页里把步骤排成一行打勾 */
  trail?: boolean
  evidence: Evidence[]
  product?: Product
  wait?: Wait
  chat: { who: 'me' | 'bot'; text: string }[]
}

export interface Handled {
  id: string
  text: string
  undone?: boolean
  /** 发出去的消息过了撤回时间就撤不回来了 */
  final?: boolean
}

export interface ScriptStep {
  text: string
  ms: number
  bot: BotState
}
/** 外层依次执行，同一组里的并行 */
export type Script = ScriptStep[][]

export type SimKey =
  | 'mail'
  | 'teams'
  | 'meeting'
  | 'after'
  | 'nudge'
  | 'nudge2'
  | 'single'
  | 'known'

export interface Sim {
  key: SimKey
  taskId: string
  agent: string
  title: string
  matter: string
  source: Source
  from: string
  script: Script
  ask: { title: string; text: string }
  product: Product
  evidence: Evidence[]
  notice: { title: string; body: string }
  /** 会话里都是内部同事：「放手」档可以直接回 */
  internal?: boolean
}

const past = (...texts: string[]): Step[] =>
  texts.map((text, i) => ({ id: `p${i}`, text, state: 'done' }))

const step = (text: string, ms: number, bot: BotState): ScriptStep => ({ text, ms, bot })

export const SIMS: Record<SimKey, Sim> = {
  mail: {
    key: 'mail',
    taskId: 'sim-mail',
    agent: 'jarvis',
    title: '回 Grace：周五来看演示间',
    matter: '演示间预算',
    source: 'mail',
    from: '来自 Grace 的邮件，刚刚',
    script: [
      [step('读 Grace 的来信', 1100, 'checking')],
      [step('查周五上午的日程', 1000, 'running')],
      [step('看上次往来', 1100, 'running')],
      [step('写回信', 1200, 'drafting')]
    ],
    ask: { title: 'Grace 来信，要我处理吗', text: '想周五上午来看演示间，带一位同事。' },
    product: {
      kind: 'reply',
      via: 'mail',
      to: 'Grace Osei',
      short: 'Grace',
      subject: '周五来看演示间',
      asked: '周五上午能不能来看演示间，还会带一位同事。',
      version: 0,
      drafts: [
        'Grace，你好：\n\n周五上午可以，10:30 到 11:30 我都在，带同事一起来没问题。\n\n到了在一楼前台报我的名字，我下去接你们。灯光周四刚装好，正好能看到完整效果。',
        'Grace，你好：\n\n周五 10:30 见，两位都欢迎。到一楼前台给我发消息，我来接。',
        'Grace，你好：\n\n欢迎过来。周五上午 10:30 开始比较合适，大约一小时能看完。\n\n方便的话把同事的姓名发我，我提前办好访客登记。'
      ]
    },
    evidence: [
      { source: 'mail', label: '原邮件', text: 'Grace 问周五上午能不能来看演示间，会带一位同事。' },
      {
        source: 'calendar',
        label: '你周五上午的日程',
        text: '9:30 到 10:15 有会，10:30 之后空着。'
      },
      { source: 'mail', label: '上次往来', text: 'Grace 上个月来过一次，当时灯光还没装。' }
    ],
    notice: { title: '回 Grace 的信写好了', body: '周五 10:30 可以，带同事一起来没问题。' }
  },
  teams: {
    key: 'teams',
    taskId: 'sim-teams',
    agent: 'jarvis',
    title: '回 Ben：发布说明谁定稿',
    matter: 'Q1 发布',
    source: 'teams',
    from: '来自 Teams「Q1 发布」，刚刚',
    internal: true,
    script: [
      [step('看 Ben 的消息', 1000, 'checking')],
      [step('翻今天的讨论', 1100, 'running')],
      [step('核对发布计划', 1000, 'running')],
      [step('写回复', 1100, 'drafting')]
    ],
    ask: { title: 'Ben 在 Teams 里 @你，要我处理吗', text: '问的是发布说明谁来定稿。' },
    product: {
      kind: 'reply',
      via: 'teams',
      to: 'Ben Ortiz',
      short: 'Ben',
      subject: 'Q1 发布',
      asked: '发布说明谁来定稿，今天能不能出。',
      version: 0,
      drafts: [
        '林岚定稿，今天 18:00 前发到群里。你 19:00 再更新页面就来得及。',
        '林岚。今天 18:00 前出终稿。',
        '定稿的是林岚，今天 18:00 前能给。你那边页面先留好位置，稿子到了直接贴。'
      ]
    },
    evidence: [
      {
        source: 'teams',
        label: '今天的讨论',
        text: '林岚 11:20 说定价一段补完就能定稿，18:00 前发。'
      },
      { source: 'file', label: '发布计划', text: '页面更新排在今天 19:00。' }
    ],
    notice: { title: '回 Ben 的话写好了', body: '林岚定稿，今天 18:00 前发到群里。' }
  },
  meeting: {
    key: 'meeting',
    taskId: 'sim-meeting',
    agent: 'meeting',
    title: '准备 14:30 预算评审',
    matter: '演示间预算',
    source: 'calendar',
    from: '来自日程，14:30 开始',
    script: [
      [step('看邀请和参会人', 1000, 'checking')],
      [step('找上次的结论', 1100, 'running')],
      [step('对三家报价', 1200, 'running')],
      [step('写材料', 1100, 'drafting')]
    ],
    ask: { title: '14:30 预算评审，要我准备材料吗', text: '还有 30 分钟开始，5 个人参加。' },
    product: {
      kind: 'prep',
      title: '14:30 预算评审，材料齐了',
      points: [
        '三家报价差 2.1 万元，差在灯光和布线',
        '上次定的上限是 18 万元，现在合计 17.4 万元',
        'Ada 昨天说搭建可以晚一周付款'
      ],
      questions: ['灯光选哪一家', '要不要留 6000 元备用'],
      full: [
        { heading: '谁参加', lines: ['你、Ada Lin、Ben Ortiz、林岚，还有搭建商一位。'] },
        {
          heading: '上次定的',
          lines: ['总价不超过 18 万元。', '显示屏单独采购，不算在搭建里。']
        },
        {
          heading: '三家报价',
          lines: [
            '甲 17.4 万元，含灯光。',
            '乙 16.2 万元，布线另算 1.5 万元。',
            '丙 18.3 万元，工期最短。'
          ]
        }
      ]
    },
    evidence: [
      { source: 'calendar', label: '会议邀请', text: '14:30 到 15:15，5 个人，3 号会议室。' },
      { source: 'file', label: '三份报价', text: '总价和分项都对过，乙没有包含布线。' },
      { source: 'teams', label: '上次结论', text: '上周二定了上限 18 万元。' }
    ],
    notice: { title: '14:30 预算评审，材料齐了', body: '三家报价差 2.1 万元，有两件事要当场定。' }
  },
  after: {
    key: 'after',
    taskId: 'sim-after',
    agent: 'meeting',
    title: '整理招聘周会的待办',
    matter: '招聘产品设计师',
    source: 'calendar',
    from: '来自招聘周会，刚结束',
    script: [
      [step('读会议转写', 1100, 'checking')],
      [step('挑出定下来的事', 1100, 'running')],
      [step('对一下谁来做', 1000, 'running')],
      [step('写成待办', 1000, 'drafting')]
    ],
    ask: { title: '招聘周会开完了，要我整理待办吗', text: '开了 28 分钟，有转写。' },
    product: {
      kind: 'actions',
      title: '招聘周会开完了，3 条待办',
      items: [
        { text: '约两位候选人周四二面', owner: 'jarvis', on: true },
        { text: '岗位描述里补上作品集要求', owner: 'jarvis', on: true },
        { text: '定二面的面试官', owner: 'me', on: true }
      ]
    },
    evidence: [
      {
        source: 'calendar',
        label: '会议转写',
        text: '28 分钟，提到 5 件事，其中 3 件定了人和时间。'
      },
      { source: 'mail', label: '候选人邮件', text: '两位都说周四下午有空。' }
    ],
    notice: { title: '招聘周会有 3 条待办', body: '两条我可以做，一条要你定。' }
  },
  nudge: {
    key: 'nudge',
    taskId: 'w1',
    agent: 'follow',
    title: '等 Dev Rao 的续签报价',
    matter: '供应商合同续签',
    source: 'mail',
    from: '来自你上周五发出的邮件',
    script: [
      [step('看 Dev 上次怎么说的', 1100, 'checking')],
      [step('查合同到期日', 1000, 'running')],
      [step('写催办', 1300, 'drafting')]
    ],
    ask: { title: 'Dev 3 天没回，要我催吗', text: '等的是供应商合同的续签报价。' },
    product: {
      kind: 'reply',
      via: 'mail',
      to: 'Dev Rao',
      short: 'Dev',
      subject: '催续签报价',
      asked: '报价等了 3 天，合同 12 月 31 日到期。',
      nudge: true,
      version: 0,
      drafts: [
        'Dev，你好：\n\n想跟进一下续签报价。合同 12 月 31 日到期，我们这边走流程要三个工作日，周四前收到就来得及。\n\n如果有哪一条还没定，先把定下来的部分发我也可以。',
        'Dev，你好：\n\n续签报价周四前能给到吗？合同月底到期，我们还要留三天走流程。',
        'Dev，你好：\n\n知道年底事情多。续签报价如果周四前有困难，告诉我一个你觉得合适的日子，我来协调这边的流程。'
      ]
    },
    evidence: [
      { source: 'mail', label: '上次往来', text: 'Dev 上周五说「下周初给」，之后没有消息。' },
      { source: 'file', label: '现有合同', text: '12 月 31 日到期，续签要提前三个工作日。' }
    ],
    notice: { title: 'Dev 3 天没回，催办写好了', body: '请 Dev 周四前给报价，合同月底到期。' }
  },
  nudge2: {
    key: 'nudge2',
    taskId: 'w2',
    agent: 'follow',
    title: '等 Ada 确认访谈名单',
    matter: '客户访谈',
    source: 'teams',
    from: '来自 Teams「客户访谈」，昨天 16:05',
    internal: true,
    script: [[step('看 Ada 上次怎么说的', 1000, 'checking')], [step('写催办', 1200, 'drafting')]],
    ask: { title: 'Ada 还没回，要我催吗', text: '等的是访谈名单。' },
    product: {
      kind: 'reply',
      via: 'teams',
      to: 'Ada Lin',
      short: 'Ada',
      subject: '客户访谈',
      asked: '名单昨天发给 Ada，还没有确认。',
      nudge: true,
      version: 0,
      drafts: [
        'Ada，访谈名单今天能确认吗？下周一就有第一场，我想明天把邀请发出去。',
        'Ada，名单看过了吗？没问题的话我明天发邀请。'
      ]
    },
    evidence: [
      {
        source: 'teams',
        label: '昨天的消息',
        text: '你 16:05 发了 6 个人的名单，Ada 回了「晚点看」。'
      }
    ],
    notice: { title: '催 Ada 的话写好了', body: '请 Ada 今天确认访谈名单。' }
  },
  single: {
    key: 'single',
    taskId: 'sim-single',
    agent: 'jarvis',
    title: '回 Omar：周三借一天投影仪',
    matter: INBOX,
    source: 'mail',
    from: '来自 Omar 的邮件，刚刚',
    script: [
      [step('读 Omar 的来信', 1100, 'checking')],
      [step('查投影仪周三有没有人用', 1300, 'running')],
      [step('写回信', 1200, 'drafting')]
    ],
    ask: { title: 'Omar 来信，要我处理吗', text: '想周三借一天投影仪。' },
    product: {
      kind: 'reply',
      via: 'mail',
      to: 'Omar Haddad',
      short: 'Omar',
      subject: '借投影仪',
      asked: '周三能不能借一天投影仪，当天还。',
      version: 0,
      drafts: [
        'Omar，你好：\n\n周三可以，那天没人用。上午 9 点后到 3 号会议室拿，下班前放回原处就行。',
        'Omar，周三可以借，9 点后来 3 号会议室拿，下班前还回来。',
        'Omar，你好：\n\n没问题，周三整天都空着。投影仪在 3 号会议室，转接头一起放在盒子里，用完放回去就好。'
      ]
    },
    evidence: [
      { source: 'mail', label: '原邮件', text: 'Omar 想周三借一天投影仪，当天还。' },
      { source: 'calendar', label: '3 号会议室周三的安排', text: '没有会，投影仪空着。' }
    ],
    notice: { title: '回 Omar 的信写好了', body: '周三可以借，9 点后来拿。' }
  },
  known: {
    key: 'known',
    taskId: 'sim-known',
    agent: 'jarvis',
    title: '回林岚：发布说明要不要放截图',
    matter: 'Q1 发布',
    source: 'teams',
    from: '来自 Teams「Q1 发布」，刚刚',
    script: [
      [step('看林岚的消息', 1000, 'checking')],
      [step('翻上一版发布说明', 1200, 'running')],
      [step('写回复', 1100, 'drafting')]
    ],
    ask: { title: '林岚在 Teams 里 @你，要我处理吗', text: '问的是发布说明要不要放截图。' },
    product: {
      kind: 'reply',
      via: 'teams',
      to: '林岚',
      short: '林岚',
      subject: 'Q1 发布',
      asked: '发布说明要不要放截图，放几张。',
      version: 0,
      drafts: [
        '放两张就够：新的首页和价格页。上一版也是两张，读起来不长。',
        '放两张，首页和价格页。',
        '建议放。首页一张、价格页一张，支付那部分等周四有结论再说。'
      ]
    },
    evidence: [
      { source: 'teams', label: '林岚的消息', text: '问要不要放截图，她今天 18:00 前定稿。' },
      { source: 'file', label: '上一版发布说明', text: '放了两张图，全文不到一页。' }
    ],
    notice: { title: '回林岚的话写好了', body: '放两张就够：新的首页和价格页。' }
  }
}

export function initialTasks(now: number): Task[] {
  return [
    {
      id: 'n1',
      title: '回 Grace：客户访谈时间',
      matter: '客户访谈',
      source: 'mail',
      from: '来自 Grace 的邮件，今天 9:12',
      group: 'need',
      owner: 'jarvis',
      time: '9:12',
      now: '回信写好了',
      steps: past('读 Grace 的来信', '查你下周一下午的日程', '看上次往来', '写回信'),
      evidence: [
        {
          source: 'mail',
          label: '原邮件',
          text: 'Grace 问下周一下午能不能聊 45 分钟，会带两位用户。'
        },
        {
          source: 'calendar',
          label: '你下周一下午的日程',
          text: '14:00 到 15:00 有会，15:00 之后空着。'
        },
        { source: 'mail', label: '上次往来', text: '11 月那次也是 45 分钟，你提前一天发了提纲。' }
      ],
      product: {
        kind: 'reply',
        via: 'mail',
        to: 'Grace Osei',
        short: 'Grace',
        subject: '客户访谈时间',
        asked: '下周一下午能不能聊 45 分钟，会带两位用户。',
        version: 0,
        drafts: [
          'Grace，你好：\n\n下周一下午可以，15:00 到 15:45 怎么样？两位用户一起来没问题。\n\n访谈提纲我周日发你，和上次一样分三部分。会议链接随邀请一起到。',
          'Grace，你好：\n\n下周一 15:00 可以，45 分钟够用。两位用户都欢迎，我现在就发邀请。',
          'Grace，你好：\n\n谢谢安排。下周一 15:00 之后我都空着，你和两位用户挑一个方便的时间就好。\n\n定下来我就发邀请，提纲提前一天给到。'
        ]
      },
      chat: []
    },
    {
      id: 'n2',
      title: '回林岚：灯光周四能不能进场',
      matter: '演示间预算',
      source: 'teams',
      from: '来自 Teams「演示间筹备」，今天 11:48',
      group: 'need',
      owner: 'jarvis',
      time: '11:48',
      now: '回复写好了',
      steps: past('看林岚的消息', '查物业的批复', '写回复'),
      evidence: [
        { source: 'teams', label: '会话', text: '林岚问灯光师傅周四能不能进场，今天要约人。' },
        { source: 'mail', label: '物业的批复', text: '周四 9:00 到 18:00 可以施工，前台领门禁卡。' }
      ],
      product: {
        kind: 'reply',
        via: 'teams',
        to: '林岚',
        short: '林岚',
        subject: '演示间筹备',
        asked: '灯光师傅周四能不能进场，今天要约人。',
        version: 0,
        drafts: [
          '可以，物业批了周四 9:00 到 18:00。让师傅在前台领门禁卡就行。',
          '周四可以进场，9 点以后。',
          '周四没问题，物业已经批了。最晚做到 18:00，做不完的话提前跟我说，我再去申请。'
        ]
      },
      chat: []
    },
    {
      id: 'n3',
      title: '准备 16:30 发布同步',
      matter: 'Q1 发布',
      source: 'calendar',
      from: '来自日程，今天 16:30',
      group: 'need',
      owner: 'meeting',
      time: '12:30',
      now: '材料齐了',
      steps: past('看邀请和参会人', '找上次的结论', '对进展', '写材料'),
      evidence: [
        { source: 'calendar', label: '会议邀请', text: '16:30 到 17:00，6 个人。' },
        {
          source: 'teams',
          label: '「Q1 发布」会话',
          text: '今天 34 条消息，主要在说发布说明和回调。'
        },
        { source: 'file', label: '发布计划', text: '1 月 13 日上线，还有 3 项没完成。' }
      ],
      product: {
        kind: 'prep',
        title: '16:30 发布同步，材料齐了',
        points: [
          '发布说明只差定价一段，林岚今天 18:00 前补完',
          '两个阻塞解决了一个，还剩支付回调',
          'Ben 想把首日放量从 5% 提到 20%'
        ],
        questions: ['首日放量定多少', '支付回调周四前修不完怎么办'],
        full: [
          { heading: '谁参加', lines: ['你、林岚、Ben Ortiz、Ada Lin，还有两位开发。'] },
          { heading: '上次定的', lines: ['1 月 13 日上线，不再加功能。', '发布说明由林岚定稿。'] },
          {
            heading: '现在到哪了',
            lines: [
              '12 项完成了 9 项。',
              '支付回调偶尔超时，开发说周四能给结论。',
              '帮助文档已经更新。'
            ]
          }
        ]
      },
      chat: []
    },
    {
      id: 'n4',
      title: '显示屏保修按几年算',
      matter: '演示间预算',
      source: 'mail',
      from: '来自显示屏供应商的邮件，今天 10:26',
      group: 'need',
      owner: 'jarvis',
      time: '10:26',
      now: '等你定',
      steps: past('读报价单', '查以前的保修记录', '算两种价格'),
      evidence: [
        { source: 'mail', label: '报价单', text: '三年比两年多 4800 元，今天确认就不涨价。' },
        {
          source: 'file',
          label: '以前的保修记录',
          text: '上一批屏幕第三年修过两次，花了 7200 元。'
        }
      ],
      product: {
        kind: 'decide',
        title: '显示屏保修按两年还是三年算',
        options: [
          {
            id: '3',
            label: '三年',
            reason: '上一批屏幕第三年修过两次，花了 7200 元。',
            cost: '多 4800 元',
            lean: '我倾向这个'
          },
          { id: '2', label: '两年', reason: '和其他设备一致，两年后也可能换新。', cost: '不加钱' }
        ]
      },
      chat: []
    },
    {
      id: 'd1',
      title: '核对供应商合同续签条款',
      matter: '供应商合同续签',
      source: 'mail',
      from: '来自 Dev 的邮件，今天 13:20',
      group: 'doing',
      owner: 'contract',
      time: '13:20',
      now: '',
      bot: 'running',
      startedAt: now - 134_000,
      steps: [
        ...past('读新旧两版合同'),
        {
          id: 's2',
          text: '逐条比较',
          state: 'doing',
          lines: ['比较第 4 条，付款期限', '比较第 7 条，违约金', '比较第 9 条，自动续约']
        },
        { id: 's3', text: '列出要改的地方', state: 'todo' }
      ],
      evidence: [{ source: 'file', label: '两版合同', text: '去年一版 11 条，今年一版 13 条。' }],
      chat: []
    },
    {
      id: 'd2',
      title: '比较三家搭建报价',
      matter: '演示间预算',
      source: 'mail',
      from: '来自三封报价邮件，今天 13:31',
      group: 'doing',
      owner: 'jarvis',
      time: '13:31',
      now: '',
      bot: 'running',
      startedAt: now - 71_000,
      steps: [
        ...past('读三份报价'),
        {
          id: 's2',
          text: '拆成同样的分项',
          state: 'doing',
          lines: ['核对灯光和布线', '乙没写布线，去邮件里找', '换算成含税价']
        },
        { id: 's3', text: '写一张对比表', state: 'todo' }
      ],
      evidence: [
        { source: 'mail', label: '三封报价', text: '甲 17.4 万元，乙 16.2 万元，丙 18.3 万元。' }
      ],
      chat: []
    },
    {
      id: 'd3',
      title: '收集本周周报素材',
      matter: 'Q1 发布',
      source: 'teams',
      from: '来自每周安排，今天 13:00',
      group: 'doing',
      owner: 'weekly',
      time: '13:00',
      now: '',
      bot: 'checking',
      startedAt: now - 312_000,
      steps: [
        ...past('看这周的邮件'),
        {
          id: 's2',
          text: '看这周的 Teams',
          state: 'doing',
          lines: ['看「Q1 发布」的讨论', '看「客户访谈」的讨论', '看「演示间筹备」的讨论']
        },
        { id: 's3', text: '周五写成周报', state: 'todo' }
      ],
      evidence: [{ source: 'mail', label: '这周的邮件', text: '挑出 8 封和进展有关的。' }],
      chat: []
    },
    {
      id: 'x1',
      title: '看完发布说明终稿',
      matter: 'Q1 发布',
      source: 'teams',
      from: '来自 Teams「Q1 发布」，今天 11:20',
      group: 'next',
      owner: 'me',
      time: '今天 18:00',
      now: '等林岚发出来',
      steps: [],
      evidence: [{ source: 'teams', label: '林岚的消息', text: '定价一段补完就发，18:00 前。' }],
      chat: []
    },
    {
      id: 'x2',
      title: '给访谈提纲补三个问题',
      matter: '客户访谈',
      source: 'me',
      from: '你自己记的，昨天 17:40',
      group: 'next',
      owner: 'me',
      time: '明天',
      now: '还没开始',
      steps: [],
      evidence: [{ source: 'file', label: '现有提纲', text: '分三部分，共 11 个问题。' }],
      chat: []
    },
    {
      id: 'x3',
      title: '把访谈录音整理成要点',
      matter: '客户访谈',
      source: 'calendar',
      from: '来自今天 10:00 的客户访谈',
      group: 'next',
      owner: 'jarvis',
      time: '明天',
      now: '等录音转写完',
      steps: [
        { id: 's1', text: '等转写完成', state: 'todo' },
        { id: 's2', text: '按三个主题分段', state: 'todo' },
        { id: 's3', text: '写一页要点', state: 'todo' }
      ],
      evidence: [{ source: 'calendar', label: '今天 10:00 的访谈', text: '48 分钟，两位用户。' }],
      chat: []
    },
    {
      id: 'w1',
      title: SIMS.nudge.title,
      matter: SIMS.nudge.matter,
      source: 'mail',
      from: SIMS.nudge.from,
      group: 'wait',
      owner: 'follow',
      time: '2 天',
      now: '等 Dev 回信',
      steps: [],
      evidence: SIMS.nudge.evidence,
      wait: { who: 'Dev Rao', days: 2, auto: 3, sim: 'nudge' },
      chat: []
    },
    {
      id: 'w2',
      title: SIMS.nudge2.title,
      matter: SIMS.nudge2.matter,
      source: 'teams',
      from: SIMS.nudge2.from,
      group: 'wait',
      owner: 'follow',
      time: '1 天',
      now: '等 Ada 回复',
      steps: [],
      evidence: SIMS.nudge2.evidence,
      wait: { who: 'Ada Lin', days: 1, auto: 3, sim: 'nudge2' },
      chat: []
    },
    {
      id: 'l1',
      title: '清点演示间剩余物料',
      matter: '演示间预算',
      source: 'me',
      from: '你自己记的，上周四',
      group: 'later',
      owner: 'jarvis',
      time: '下周一',
      now: '下周一开始',
      steps: [],
      evidence: [{ source: 'file', label: '采购清单', text: '一共 26 项，到货 21 项。' }],
      chat: []
    },
    {
      id: 'l2',
      title: '想好下一轮访谈找谁',
      matter: '客户访谈',
      source: 'me',
      from: '你自己记的，上周五',
      group: 'later',
      owner: 'me',
      time: '1 月',
      now: '不急',
      steps: [],
      evidence: [{ source: 'file', label: '上一轮名单', text: '6 个人，其中 4 位是老用户。' }],
      chat: []
    },
    {
      id: 'o1',
      title: '发出 10:00 访谈的纪要',
      matter: '客户访谈',
      source: 'calendar',
      from: '来自今天 10:00 的客户访谈',
      group: 'done',
      owner: 'meeting',
      time: '11:05',
      now: '已发给 4 个人',
      steps: past('读会议转写', '写纪要', '你看过后发出'),
      evidence: [{ source: 'calendar', label: '会议转写', text: '48 分钟，两位用户。' }],
      chat: []
    },
    {
      id: 'o2',
      title: '约产品设计师候选人一面',
      matter: '招聘产品设计师',
      source: 'mail',
      from: '来自候选人邮件，昨天 15:10',
      group: 'done',
      owner: 'jarvis',
      time: '昨天',
      now: '三位都约好了',
      steps: past('读三封邮件', '对你的日程', '发出邀请'),
      evidence: [{ source: 'mail', label: '三封邮件', text: '三位都确认了时间。' }],
      chat: []
    },
    {
      id: 'b1',
      title: '回 Nora：周六停电要不要留人',
      matter: INBOX,
      source: 'mail',
      from: '来自 Nora 的邮件，今天 13:02',
      group: 'need',
      owner: 'jarvis',
      time: '13:02',
      now: '回信写好了',
      steps: past('读 Nora 的来信', '查周六有没有人来', '写回信'),
      evidence: [
        { source: 'mail', label: '原邮件', text: '周六 8:00 到 12:00 停电检修，要不要留人开门。' },
        { source: 'calendar', label: '周六的日程', text: '没有人订会议室，也没有访客。' }
      ],
      product: {
        kind: 'reply',
        via: 'mail',
        to: 'Nora Weiss',
        short: 'Nora',
        subject: '周六停电检修',
        asked: '周六上午停电检修，要不要留人开门。',
        version: 0,
        drafts: [
          'Nora，你好：\n\n周六没有人来，不用留人。门禁停电后会自动打开，麻烦检修结束后请保安看一眼有没有锁好。',
          'Nora，周六没人来，不用留人。结束后请保安确认门锁好就行。'
        ]
      },
      chat: []
    },
    {
      id: 'b2',
      title: '查去东京的签证要带什么',
      matter: INBOX,
      source: 'me',
      from: '你自己记的，今天 12:10',
      group: 'doing',
      owner: 'jarvis',
      time: '12:10',
      now: '',
      bot: 'checking',
      startedAt: now - 48_000,
      steps: [
        ...past('看领事馆的说明'),
        {
          id: 's2',
          text: '核对你手上有的材料',
          state: 'doing',
          lines: ['找去年的在职证明', '看护照有效期', '查照片尺寸']
        },
        { id: 's3', text: '列一张清单', state: 'todo' }
      ],
      evidence: [{ source: 'file', label: '领事馆的说明', text: '一共 6 样，照片要近三个月的。' }],
      chat: []
    },
    {
      id: 'b3',
      title: '问清客户培训有几个人参加',
      matter: INBOX,
      source: 'teams',
      from: '来自 Teams「客户支持」，今天 10:40',
      group: 'next',
      owner: 'me',
      time: '10:40',
      now: '还没开始',
      steps: [],
      evidence: [{ source: 'teams', label: '会话', text: 'Ben 说对方大概来十个人，还没定。' }],
      chat: []
    },
    {
      id: 'b4',
      title: '补交 11 月的打车发票',
      matter: INBOX,
      source: 'mail',
      from: '来自财务的邮件，今天 9:30',
      group: 'next',
      owner: 'me',
      time: '9:30',
      now: '周五前交',
      steps: [],
      evidence: [{ source: 'mail', label: '财务的邮件', text: '少两张，一共 86 元，周五前补上。' }],
      chat: []
    },
    {
      id: 'b5',
      title: '给客户培训订一间会议室',
      matter: INBOX,
      source: 'calendar',
      from: '来自昨天的客户周会',
      group: 'next',
      owner: 'jarvis',
      time: '昨天',
      now: '等人数定下来',
      steps: [{ id: 's1', text: '人数定了就订', state: 'todo' }],
      evidence: [
        { source: 'calendar', label: '会议转写', text: '说好 1 月第二周，要能坐十个人。' }
      ],
      chat: []
    },
    {
      id: 'b6',
      title: '把灯光师傅的电话存下来',
      matter: INBOX,
      source: 'teams',
      from: '来自 Teams「演示间筹备」，昨天 17:20',
      group: 'next',
      owner: 'me',
      time: '昨天',
      now: '还没开始',
      steps: [],
      evidence: [{ source: 'teams', label: '林岚的消息', text: '师傅姓高，电话在群文件里。' }],
      chat: []
    },
    {
      id: 'b7',
      title: '约年底体检',
      matter: INBOX,
      source: 'me',
      from: '你自己记的，上周五',
      group: 'later',
      owner: 'me',
      time: '下周一',
      now: '下周一再提',
      steps: [],
      evidence: [],
      chat: []
    },
    {
      id: 'b8',
      title: '给门口换一块新的指示牌',
      matter: INBOX,
      source: 'me',
      from: '你自己记的，昨天',
      group: 'done',
      owner: 'me',
      time: '昨天',
      now: '做完了',
      steps: [],
      evidence: [],
      chat: []
    }
  ]
}

export const INITIAL_DECK = ['n1', 'n2', 'n3', 'n4', 'b1']

export const INITIAL_HANDLED: Handled[] = [
  { id: 'h1', text: '把 Ada 的来信归到「Q1 发布」' },
  { id: 'h2', text: '给 3 封系统通知打了标并归档' },
  { id: 'h3', text: '记下「法务周三回复」' },
  { id: 'h4', text: '把上午访谈的两条结论记到「客户访谈」' },
  { id: 'h5', text: '给「看完发布说明终稿」加了截止时间，今天 18:00' },
  { id: 'h6', text: '把三份搭建报价存进资料库' },
  { id: 'h7', text: '归档了两封重复的会议通知' }
]

export const UPCOMING = [
  { time: '14:30', text: '演示间预算评审', note: '开始前 30 分钟给你材料' },
  { time: '16:30', text: '发布同步', note: '材料齐了' },
  { time: '18:00', text: '看完发布说明终稿', note: '今天到期' }
]

/** 手写任务：前三步并行 */
export function planFor(title: string): Script {
  const day = /周[一二三四五六日天]|明天|后天|今天/.exec(title)?.[0]
  return [
    [
      step('找相关的邮件', 1300, 'checking'),
      step('翻 Teams 里的讨论', 1900, 'checking'),
      step(day ? `查${day}的日程` : '查这周的日程', 1000, 'checking')
    ],
    [step('理出要点', 1200, 'running')],
    [step('写第一版', 1300, 'drafting')]
  ]
}

export function resultFor(title: string): { product: PrepProduct; evidence: Evidence[] } {
  const review = /评审|方案|会/.test(title)
  return {
    product: {
      kind: 'prep',
      title: `「${title}」第一版写好了`,
      points: review
        ? [
            '方案改到第三版，主要变了排期和预算',
            'Ben 担心支付部分来不及，林岚同意先不做',
            '上次评审留了两个问题，一个有了答案'
          ]
        : [
            '找到 4 封相关邮件和 1 个 Teams 会话，说法一致',
            '按你以前的做法写了一版，一页以内',
            '有一个日期没找到，先空着'
          ],
      questions: review ? ['排期要不要再留一周', '预算按哪一版讲'] : ['最晚哪天要'],
      full: [
        {
          heading: '第一版',
          lines: review
            ? ['先讲变了什么，再讲为什么，最后请大家定两件事。', '每部分五分钟，留十分钟讨论。']
            : ['先写结论，再写依据，最后列出没定的事。']
        },
        { heading: '没替你定的', lines: [review ? '预算有两版，差 1.2 万元。' : '截止日期。'] }
      ]
    },
    evidence: [
      { source: 'mail', label: '4 封邮件', text: '最早一封是上周三，最新一封是今天上午。' },
      { source: 'teams', label: '1 个会话', text: '昨天有 12 条相关消息。' }
    ]
  }
}

export const LEVELS: { id: Level; name: string; text: string }[] = [
  { id: 'careful', name: '谨慎', text: '看到新的事先问你，点了头才动手。' },
  { id: 'active', name: '主动', text: '先做完，再拿给你看。发出去之前由你按一下。' },
  { id: 'free', name: '放手', text: '同事之间的回复直接发，60 秒内可以撤回。' }
]

type Rule = 'do' | 'tap' | 'send' | 'ask'
export const RULES: { action: string; by: Record<Level, [Rule, string]> }[] = [
  {
    action: '查资料，读邮件和 Teams，搜网页',
    by: { careful: ['do', '直接做'], active: ['do', '直接做'], free: ['do', '直接做'] }
  },
  {
    action: '起草回信，写会议材料',
    by: { careful: ['ask', '先问你要不要写'], active: ['do', '直接做'], free: ['do', '直接做'] }
  },
  {
    action: '归入事项，建任务，记进展',
    by: {
      careful: ['ask', '问你'],
      active: ['do', '直接做，可撤销'],
      free: ['do', '直接做，可撤销']
    }
  },
  {
    action: '给邮件打标、归档',
    by: {
      careful: ['ask', '问你'],
      active: ['do', '直接做，可撤销'],
      free: ['do', '直接做，可撤销']
    }
  },
  {
    action: '在原会话里回复同事',
    by: {
      careful: ['tap', '一键发'],
      active: ['tap', '一键发'],
      free: ['send', '直接发，60 秒内可撤回']
    }
  },
  {
    action: '回复有过往来的外部联系人',
    by: { careful: ['tap', '一键发'], active: ['tap', '一键发'], free: ['tap', '一键发'] }
  },
  {
    action: '接受不冲突的会议邀请',
    by: {
      careful: ['ask', '问你'],
      active: ['tap', '一键接受'],
      free: ['send', '直接接受，60 秒内可撤回']
    }
  }
]

export const ALWAYS_ASK = [
  '第一次联系的外部收件人、密送、认不出的地址',
  '删除邮件、文件、会议',
  '付款、签署、网页上的最后一次提交',
  '执行命令、装技能、改助手自己的权限',
  '一小时内自动发出超过 10 封'
]
