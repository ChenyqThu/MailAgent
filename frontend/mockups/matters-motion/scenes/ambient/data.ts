// 环境表面场景用的额外假数据：初始队列、三种紧急程度的来信、可以开始的任务。
// 共用的决策卡在 fixtures/ 和 scenes/deck/，这里只补充。人名、公司名都是虚构的。

import { decisionById } from '../../fixtures'
import { ARRIVALS, DECK_CARDS, type DeckCard, toDeckCard } from '../deck/api'
import type { RunVariantId } from '../run/api'
import type { Urgency } from '../rhythm/delivery'

function pick(list: readonly DeckCard[], id: string): DeckCard {
  const card = list.find((c) => c.id === id)
  if (!card) throw new Error(`缺少决策卡 ${id}`)
  return card
}

/** 一开始就在队列里的两张：一张对外（邮件），一张普通 */
export const INITIAL_CARDS: readonly DeckCard[] = [
  pick(DECK_CARDS, 'dc-reply-lin'),
  pick(DECK_CARDS, 'dc-missing-data')
]

const MEETING: DeckCard = {
  id: 'dc-amb-meeting',
  kind: 'answer',
  matterId: 'm-q-review',
  source: { matter: '季度方案评审', via: '会议开始前 15 分钟', minutesAgo: 0 },
  question: '评审会 15 分钟后开始，门店流量数据页还没补上',
  context: [
    '14:00 的季度方案评审还缺方案第 4 页的数据页。',
    'Notion 周报里有试点三家门店的客流，助手现在去取来得及。'
  ],
  links: [
    { label: '日历 · 季度方案评审 · 14:00', tool: '日历', href: 'mailagent://cal/evt/q-review' }
  ],
  recommended: { id: 'fetch', label: '让助手现在去取' },
  options: [{ id: 'oral', label: '评审时口头补充' }],
  outbound: false,
  reply: '周报里有三家门店最近四周的客流，口径按周汇总，和方案第 4 页一致，取回来大约 1 分钟。',
  why: '会议 15 分钟后开始，现在取回来还能放进材料。'
}

const WANG: DeckCard = {
  id: 'dc-amb-wang',
  kind: 'send',
  matterId: 'm-contract',
  source: { matter: '供应商合同续签', via: '王立衡回信后起草', minutesAgo: 0 },
  question: '按草稿回复王立衡的催办吗',
  context: [
    '王立衡说今天 17:00 前需要确认第 7 条的修改。',
    '草稿接受顾清和提出的两处措辞，其余保持原文。'
  ],
  links: [{ label: '邮件 · 王立衡 · 刚刚', tool: '邮件', href: 'mailagent://mail/thread/9051' }],
  recommended: { id: 'send', label: '发送' },
  options: [
    { id: 'edit-send', label: '编辑后发送' },
    { id: 'no', label: '不发', tone: 'danger' }
  ],
  outbound: true,
  drafts: [
    {
      id: 'dr-wang',
      channel: '邮件',
      to: ['王立衡'],
      cc: ['顾清和'],
      subject: 'Re: 供应商合同续签 · 第 7 条',
      body: '王工好：\n\n第 7 条按顾清和的两处措辞修改，其余保持原文。今天 17:00 前发出盖章版。\n\n周明远'
    }
  ],
  reply: '两处措辞都是顾清和上午在合同里批注的，草稿只接受这两处。',
  why: '截止时间在今天 17:00，草稿没有新增承诺。'
}

const SHEN: DeckCard = {
  id: 'dc-amb-shen',
  kind: 'send',
  matterId: 'm-store-net',
  source: { matter: '门店网络升级', via: '沈嘉禾在私聊里问后起草', minutesAgo: 0 },
  question: '按草稿在 Teams 回复沈嘉禾吗',
  context: [
    '沈嘉禾问首批 12 家门店的上线顺序是否按区域排。',
    '草稿按区域排：华东一区先上，二区隔一周。'
  ],
  links: [
    { label: 'Teams · 和沈嘉禾的私聊 · 刚刚', tool: 'Teams', href: 'mailagent://teams/chat/3307' }
  ],
  recommended: { id: 'send', label: '发送' },
  options: [
    { id: 'edit-send', label: '编辑后发送' },
    { id: 'no', label: '不发', tone: 'danger' }
  ],
  outbound: true,
  drafts: [
    {
      id: 'dr-shen',
      channel: 'Teams',
      to: ['沈嘉禾'],
      body: '上线顺序按区域排：华东一区先上，二区隔一周。排期表稍后放进群文件。'
    }
  ],
  reply: '区域划分沿用采购单里的写法，华东一区 7 家，二区 5 家。',
  why: '按区域排和采购单的分区一致，安装团队也好调度。'
}

/** 三种紧急程度各一组来信，取完从头再来。每组都有对外和不对外的 */
export const POOLS: Record<Urgency, readonly DeckCard[]> = {
  now: [pick(ARRIVALS, 'dc-new-han'), MEETING, WANG],
  today: [pick(ARRIVALS, 'dc-new-agenda'), SHEN, pick(ARRIVALS, 'dc-new-kos')],
  later: [
    pick(DECK_CARDS, 'dc-close-pilot-list'),
    pick(DECK_CARDS, 'dc-remind-budget'),
    pick(DECK_CARDS, 'dc-review-contract')
  ]
}

/** 同一张卡第 n 次出现时换个 id，牌堆和信号表都按卡 id 记 */
export function uniqueCard(card: DeckCard, n: number): DeckCard {
  return n === 0 ? card : { ...card, id: `${card.id}~${n}` }
}

/** 「开始一个任务」依次取这些；第二个会在中途问我 */
export const TASK_POOL: ReadonlyArray<{ title: string; variant: RunVariantId }> = [
  { title: '准备周四的方案评审', variant: 'normal' },
  { title: '整理北辰电子的三版报价对比', variant: 'ask' },
  { title: '起草评审会后的纪要模板', variant: 'normal' }
]

/** 运行脚本里「需要我」那张卡（dc-run-board），换成牌堆用的卡 */
export function runQuestionCard(taskId: string): DeckCard {
  const base = toDeckCard(decisionById('dc-run-board')!)
  return { ...base, id: `${base.id}~${taskId}` }
}
