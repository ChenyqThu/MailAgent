// 决策卡：11 张，覆盖 spec §6.5 的全部七种类型。
// 顺序即「需要我」牌堆的默认顺序（前三张对应 spec §6.7「早上」场景）。
//
// 文案注意：草稿正文也是界面文字，同样不用第二人称、不用感叹号。

import type { DecisionCard, DecisionKind, DecisionOption } from './types'

export const DECISION_KIND_LABEL: Record<DecisionKind, string> = {
  review: '审阅改动',
  answer: '回答问题',
  approve: '批准动作',
  send: '发送草稿',
  start: '开始建议',
  reminder: '处理提醒',
  close: '确认关闭'
}

/** 每张卡都有的三个出口（spec §6.5） */
export const DECISION_EXITS: readonly DecisionOption[] = [
  { id: 'ask', label: '先问个问题', tone: 'quiet' },
  { id: 'edit', label: '改一下', tone: 'quiet' },
  { id: 'later', label: '放一边', tone: 'quiet' }
]

/** 过期卡的主按钮 */
export const STALE_PRIMARY: DecisionOption = { id: 'rejudge', label: '让助手重新判断' }

export const DECISIONS: readonly DecisionCard[] = [
  {
    id: 'dc-reply-lin',
    kind: 'send',
    matterId: 'm-store-net',
    source: { matter: '门店网络升级', via: '昨晚林若溪回信后起草', minutesAgo: 11 * 60 + 20 },
    question: '按草稿回复林若溪吗',
    context: [
      '林若溪昨晚确认了交付排期：首批 40 台交换机 1 月 8 日到货。',
      '她问采购单里的安装服务是否单列。草稿按上次和沈嘉禾商定的口径回答：单列，按门店计价。'
    ],
    links: [
      { label: '邮件 · 林若溪 · 昨晚 21:40', tool: '邮件', href: 'mailagent://mail/thread/8812' },
      {
        label: 'Teams · 和沈嘉禾的私聊 · 上周五',
        tool: 'Teams',
        href: 'mailagent://teams/chat/3307'
      }
    ],
    recommended: { id: 'send', label: '发送' },
    options: [
      { id: 'edit-send', label: '编辑后发送' },
      { id: 'no', label: '不发', tone: 'danger' }
    ],
    outbound: true,
    drafts: [
      {
        id: 'dr-lin',
        channel: '邮件',
        to: ['林若溪'],
        cc: ['沈嘉禾'],
        subject: 'Re: 门店网络升级 · 交付排期确认',
        body: '林经理好：\n\n感谢昨晚确认排期，1 月 8 日首批到货没有问题。\n\n安装服务在采购单里单列，按门店计价，首批 12 家门店。明细表随后由沈嘉禾补发。\n\n如果排期还有变化，请随时告知。\n\n周明远'
      }
    ]
  },
  {
    id: 'dc-missing-data',
    kind: 'answer',
    matterId: 'm-q-review',
    source: { matter: '季度方案评审', via: '整理评审材料时发现', minutesAgo: 42 },
    question: '评审材料缺一页门店流量数据，怎么补',
    context: [
      '方案第 4 页引用了「试点门店客流变化」，但材料里没有对应的数据页。',
      'Notion 上「华东区试点周报」里可能有，最近一次更新是上周五。'
    ],
    links: [
      {
        label: 'Notion · 季度方案 v3 · 第 4 页',
        tool: 'Notion',
        href: 'mailagent://notion/page/q-plan-v3'
      },
      {
        label: 'Notion · 华东区试点周报',
        tool: 'Notion',
        href: 'mailagent://notion/page/pilot-weekly'
      }
    ],
    recommended: { id: 'find', label: '让助手去 Notion 里找' },
    options: [
      { id: 'self', label: '我自己补' },
      { id: 'drop', label: '这页先不放' }
    ],
    outbound: false
  },
  {
    id: 'dc-start-quote',
    kind: 'start',
    matterId: 'm-store-net',
    source: { matter: '门店网络升级', via: '助手建议 · 来自 Teams 消息', minutesAgo: 25 },
    question: '开始「整理北辰电子的三版报价对比」吗',
    context: [
      '韩亦舟在「门店网络升级」群里发了第三版报价，和前两版的差异散在三封邮件里。',
      '助手可以把三版并成一张对比表，标出单价和服务条款的变化。'
    ],
    links: [
      {
        label: 'Teams · 门店网络升级 · 韩亦舟 · 25 分钟前',
        tool: 'Teams',
        href: 'mailagent://teams/msg/9921'
      }
    ],
    recommended: { id: 'start', label: '开始' },
    options: [
      { id: 'later', label: '稍后', hint: '周四再提醒' },
      { id: 'no', label: '不需要', tone: 'quiet' }
    ],
    outbound: false
  },
  {
    id: 'dc-teams-su',
    kind: 'send',
    matterId: 'm-q-review',
    source: { matter: '季度方案评审', via: '苏蔓在群里要文档后起草', minutesAgo: 8 },
    question: '按草稿在 Teams 回复苏蔓吗',
    context: [
      '苏蔓在「季度方案评审」群里问方案文档的最新版。',
      '助手在 Library 里找到 v3（昨天 18:05 更新），草稿附上链接并说明和 v2 的差别。'
    ],
    links: [
      {
        label: 'Teams · 季度方案评审 · 苏蔓 · 8 分钟前',
        tool: 'Teams',
        href: 'mailagent://teams/msg/9934'
      },
      {
        label: 'Library · 季度方案 v3.pdf',
        tool: 'Library',
        href: 'mailagent://library/doc/q-plan-v3'
      }
    ],
    recommended: { id: 'send', label: '发送' },
    options: [
      { id: 'edit-send', label: '编辑后发送' },
      { id: 'no', label: '不发', tone: 'danger' }
    ],
    outbound: true,
    drafts: [
      {
        id: 'dr-su',
        channel: 'Teams',
        to: ['苏蔓'],
        conversation: '季度方案评审',
        body: '最新版是 v3，昨天 18:05 更新：季度方案 v3.pdf。和 v2 比主要改了第 4 页的试点数据和第 9 页的预算拆分。'
      }
    ]
  },
  {
    id: 'dc-batch-pilot',
    kind: 'send',
    matterId: 'm-pilot',
    source: { matter: '华东区门店试点', via: '设备到店后起草', minutesAgo: 35 },
    question: '发出三封试点门店的上线确认邮件吗',
    context: [
      '三家试点门店的设备昨天都已签收。',
      '草稿请各店长确认下周的上线时段，内容相同，只换了门店名和时段。'
    ],
    links: [
      {
        label: '邮件 · 物流签收通知 · 昨天 16:20',
        tool: '邮件',
        href: 'mailagent://mail/thread/8790'
      },
      {
        label: 'Notion · 华东区试点上线计划',
        tool: 'Notion',
        href: 'mailagent://notion/page/pilot-plan'
      }
    ],
    recommended: { id: 'send-all', label: '全部发送' },
    options: [
      { id: 'one-by-one', label: '逐封查看' },
      { id: 'no', label: '不发', tone: 'danger' }
    ],
    outbound: true,
    drafts: [
      {
        id: 'dr-fang',
        channel: '邮件',
        to: ['方语桐'],
        subject: '静安门店 · 网络设备上线时间确认',
        body: '方店长好：\n\n静安门店的网络设备已签收。计划下周二 22:00 到 24:00 上线，需要门店留一位同事配合断网切换。\n\n这个时段是否可行，烦请回复确认。\n\n苏蔓'
      },
      {
        id: 'dr-qiao',
        channel: '邮件',
        to: ['乔子默'],
        subject: '徐汇门店 · 网络设备上线时间确认',
        body: '乔店长好：\n\n徐汇门店的网络设备已签收。计划下周三 22:00 到 24:00 上线，需要门店留一位同事配合断网切换。\n\n这个时段是否可行，烦请回复确认。\n\n苏蔓'
      },
      {
        id: 'dr-ye',
        channel: '邮件',
        to: ['叶知秋'],
        subject: '浦东门店 · 网络设备上线时间确认',
        body: '叶店长好：\n\n浦东门店的网络设备已签收。计划下周四 22:00 到 24:00 上线，需要门店留一位同事配合断网切换。\n\n这个时段是否可行，烦请回复确认。\n\n苏蔓'
      }
    ]
  },
  {
    id: 'dc-nudge-wang',
    kind: 'send',
    matterId: 'm-contract',
    source: { matter: '供应商合同续签', via: '等待回复满 7 天', minutesAgo: 3 * 60 + 5 },
    question: '按草稿催一下王立衡吗',
    context: [
      '上周三把修订意见发给王立衡，至今 7 天没有回复。',
      '草稿只问第 7 条违约金比例的意见，语气平和。'
    ],
    links: [
      { label: '邮件 · 合同修订意见 · 上周三', tool: '邮件', href: 'mailagent://mail/thread/8655' }
    ],
    recommended: { id: 'send', label: '发送' },
    options: [
      { id: 'wait', label: '再等 3 天' },
      { id: 'teams', label: '改成 Teams 上问' }
    ],
    outbound: true,
    drafts: [
      {
        id: 'dr-wang',
        channel: '邮件',
        to: ['王立衡'],
        subject: 'Re: 合同修订意见',
        body: '王工好：\n\n上周发的修订意见里，第 7 条违约金比例想先听听青禾这边的看法，方便的话这周内回复一下。\n\n周明远'
      }
    ],
    stale: {
      reason: '这张卡生成之后又来了新消息，可能已有答案',
      basis: '王立衡今天 08:12 回复了「合同修订意见」这封邮件'
    }
  },
  {
    id: 'dc-approve-browser',
    kind: 'approve',
    matterId: 'm-q-review',
    source: { matter: '季度方案评审', via: '「准备周四的方案评审」第 4 步', minutesAgo: 2 },
    question: '允许助手用 Browser Use 打开内部看板吗',
    context: [
      '第 4 步要从「门店网络升级 · 周报看板」取上周的客流和故障数据。',
      '只读取页面，不会修改看板上的任何内容。'
    ],
    links: [
      {
        label: 'Browser Use · 周报看板（内网）',
        tool: 'Browser Use',
        href: 'mailagent://browser/board/weekly'
      }
    ],
    recommended: { id: 'task', label: '本任务内都可以' },
    options: [
      { id: 'once', label: '只这一次' },
      {
        id: 'always',
        label: '以后都这样',
        hint: '以后用 Browser Use 只读打开「周报看板」时不再询问'
      },
      { id: 'deny', label: '不允许', tone: 'danger' }
    ],
    outbound: false,
    ruleScope: '以后用 Browser Use 只读打开「门店网络升级 · 周报看板」时不再询问，可在设置里撤销'
  },
  {
    id: 'dc-review-contract',
    kind: 'review',
    matterId: 'm-contract',
    source: { matter: '供应商合同续签', via: '读了王立衡今早的回信', minutesAgo: 30 },
    question: '接受助手对「供应商合同续签」的 3 处更新吗',
    context: [
      '王立衡同意第 7 条改为 5%，但希望签署顺延到下周二。',
      '助手据此改了截止时间、现状，并把顾清和加为干系人。'
    ],
    links: [
      { label: '邮件 · 王立衡 · 今天 08:12', tool: '邮件', href: 'mailagent://mail/thread/8655' }
    ],
    recommended: { id: 'accept-all', label: '全部接受' },
    options: [
      { id: 'pick', label: '逐项选择' },
      { id: 'reject', label: '不采纳', tone: 'quiet' }
    ],
    outbound: false,
    changes: [
      { field: '截止', from: '本周五', to: '下周二' },
      { field: '现状', from: '等青禾科技回复修订意见', to: '青禾同意违约金改为 5%，签署顺延' },
      { field: '干系人', from: '王立衡', to: '王立衡、顾清和' }
    ]
  },
  {
    id: 'dc-remind-budget',
    kind: 'reminder',
    matterId: 'm-budget',
    source: { matter: '下季度预算编制', via: '截止前两天的提醒', minutesAgo: 60 },
    question: '预算初稿周五截止，成本表还没收到',
    context: [
      '陈书瑶负责的门店运维成本表还没交，上次更新是 12 天前。',
      '初稿需要这张表算第二季度的分摊。'
    ],
    links: [
      {
        label: 'Notion · 下季度预算 · 成本表',
        tool: 'Notion',
        href: 'mailagent://notion/page/budget-cost'
      }
    ],
    recommended: { id: 'nudge', label: '让助手催一下' },
    options: [
      { id: 'reschedule', label: '改期' },
      { id: 'ignore', label: '忽略', tone: 'quiet' }
    ],
    outbound: false
  },
  {
    id: 'dc-close-pilot-list',
    kind: 'close',
    matterId: 'm-pilot',
    source: { matter: '华东区门店试点', via: '傍晚的收尾查看', minutesAgo: 4 * 60 },
    question: '「核对试点设备清单」可以关闭了吗',
    context: [
      '三家门店的设备清单已经和签收单逐项核对，没有差异。',
      '结果前天已经看过，之后没有新动静。'
    ],
    links: [
      {
        label: 'Library · 试点设备核对表.xlsx',
        tool: 'Library',
        href: 'mailagent://library/doc/pilot-check'
      }
    ],
    recommended: { id: 'close', label: '关闭' },
    options: [{ id: 'keep', label: '再看看' }],
    outbound: false
  },
  {
    id: 'dc-run-board',
    kind: 'answer',
    matterId: 'm-q-review',
    source: { matter: '季度方案评审', via: '「准备周四的方案评审」第 4 步', minutesAgo: 1 },
    question: '看板数据用哪个口径',
    context: [
      '周报看板上客流有两个口径：按门店汇总，和按时段汇总。',
      '方案第 4 页之前用的是按门店汇总。'
    ],
    links: [
      {
        label: 'Browser Use · 周报看板（内网）',
        tool: 'Browser Use',
        href: 'mailagent://browser/board/weekly'
      }
    ],
    recommended: { id: 'by-store', label: '按门店汇总' },
    options: [
      { id: 'by-hour', label: '按时段汇总' },
      { id: 'both', label: '两个都放' }
    ],
    outbound: false
  }
]

export function decisionById(id: string): DecisionCard | undefined {
  return DECISIONS.find((d) => d.id === id)
}

/** 「需要我」牌堆的默认内容：去掉只在运行脚本「需要我」变体里出现的那张 */
export const DECK_DECISIONS: readonly DecisionCard[] = DECISIONS.filter((d) => d.id !== 'dc-run-board')
