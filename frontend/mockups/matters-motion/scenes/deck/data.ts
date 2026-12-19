// 只有牌堆场景用的额外假数据：新到的卡、过期剧本、「先问个问题」的回答。
// 共用的 11 张决策卡在 fixtures/，这里只补充，不改它。人名、公司名都是虚构的。

import { DECK_DECISIONS, type DecisionCard, decisionById } from '../../fixtures'
import type { DeckCard, RejudgeOutcome } from './model'

/** 「先问个问题」的回答。没有写的卡用通用回答 */
const REPLIES: Record<string, string> = {
  'dc-reply-lin':
    '安装服务单列是上周五和沈嘉禾在 Teams 里定的，草稿没有承诺具体安装日期，只写了明细表随后补发。',
  'dc-missing-data':
    '周报最近一次更新是上周五，里面有试点三家门店的客流，但口径是按周汇总，和方案第 4 页一致。',
  'dc-start-quote': '三版报价的差异集中在单价和五年维保条款，预计整理 3 分钟，产出一张对比表。',
  'dc-teams-su': 'v3 是 Library 里最新的一版，昨天 18:05 上传，v2 之后没有别的版本。',
  'dc-batch-pilot': '三封内容相同，只换了门店名和时段；时段按 Notion 上线计划里的顺序排的。',
  'dc-approve-browser': '只读周报看板上周的两张表，不点击任何按钮，读完就关掉页面。',
  'dc-review-contract': '截止时间按王立衡说的顺延到下周二；顾清和是法务，第 7 条的改动需要她确认。',
  'dc-remind-budget': '陈书瑶上次更新成本表是 12 天前，这周没有在日历上看到她请假。',
  'dc-close-pilot-list': '核对表里 3 家门店、共 46 台设备都和签收单一致，前天看过之后没有改动。'
}

/** 为什么推荐，一句话 */
const WHY: Record<string, string> = {
  'dc-reply-lin': '排期和计价口径都和上次商定的一致，草稿没有新增承诺。',
  'dc-missing-data':
    '周报里有试点三家门店的客流，口径和第 4 页一致；找到后先放进材料草稿，不直接改正式版。',
  'dc-start-quote': '三版的差异散在三封邮件里，并成一张表后，周四评审可以直接引用。',
  'dc-teams-su': 'v3 是 Library 里最新的一版，回复只附链接，不附文件本身。',
  'dc-batch-pilot': '三家门店的设备都已签收，上线时段按 Notion 计划里的顺序排，没有冲突。',
  'dc-nudge-wang': '已经等了 7 天，草稿只问一个具体问题。',
  'dc-approve-browser': '这一步只需要读一次看板；选「本任务内都可以」，任务结束后授权自动失效。',
  'dc-review-contract': '三处改动都来自王立衡今早的回信，原文可以点开核对。',
  'dc-remind-budget': '离截止还有两天，现在催一下，陈书瑶还来得及补。',
  'dc-close-pilot-list': '核对结果前天已经看过，之后没有新动静。',
  'dc-run-board': '方案第 4 页之前用的是按门店汇总，保持一致，前后数字能对上。'
}

/** 过期剧本：「让前牌过期」时用。没有写的卡用通用剧本 */
interface StaleScenario {
  stale: NonNullable<DecisionCard['stale']>
  rejudge: RejudgeOutcome
}

const STALE_REASON = '这张卡生成之后又来了新消息，可能已有答案'

const SCENARIOS: Record<string, StaleScenario> = {
  'dc-reply-lin': {
    stale: { reason: STALE_REASON, basis: '林若溪 09:05 又来了一封：安装服务希望按区域打包计价' },
    rejudge: {
      kind: 'update',
      reason: '草稿已按林若溪 09:05 的补充改写',
      patch: {
        question: '按改过的草稿回复林若溪吗',
        context: [
          '林若溪 09:05 补充：安装服务希望按区域打包计价，不再按门店。',
          '草稿改成按区域报价，首批 12 家门店分在 2 个区域，其余内容不变。'
        ],
        drafts: [
          {
            id: 'dr-lin-2',
            channel: '邮件',
            to: ['林若溪'],
            cc: ['沈嘉禾'],
            subject: 'Re: 门店网络升级 · 交付排期确认',
            body: '林经理好：\n\n1 月 8 日首批到货没有问题。\n\n安装服务按区域打包计价，首批 12 家门店分在华东一区和华东二区，报价明细由沈嘉禾今天补发。\n\n周明远'
          }
        ]
      }
    }
  },
  'dc-missing-data': {
    stale: { reason: STALE_REASON, basis: '苏蔓 09:20 在评审材料里补上了门店流量数据页' },
    rejudge: { kind: 'withdraw', reason: '苏蔓已经把数据页补进材料，这件事不用再决定' }
  },
  'dc-nudge-wang': {
    // fixtures 里这张本来就过期：王立衡今天回了信
    stale: decisionById('dc-nudge-wang')!.stale!,
    rejudge: {
      kind: 'withdraw',
      reason: '王立衡今天 08:12 已经回信，不用再催；回信已并入「供应商合同续签」'
    }
  }
}

function genericScenario(card: DecisionCard): StaleScenario {
  return {
    stale: {
      reason: STALE_REASON,
      basis: `「${card.source.matter}」在这张卡生成之后有了新消息`
    },
    rejudge: {
      kind: 'update',
      reason: '看过新消息，判断不变，卡片已刷新',
      patch: { source: { ...card.source, minutesAgo: 0 } }
    }
  }
}

/** 把共用决策卡转成牌堆卡：补上回答和重新判断的结果 */
export function toDeckCard(card: DecisionCard): DeckCard {
  const scenario = SCENARIOS[card.id]
  return {
    ...card,
    reply: REPLIES[card.id],
    why: WHY[card.id],
    rejudge: card.stale ? (scenario?.rejudge ?? genericScenario(card).rejudge) : undefined
  }
}

/** 让一张卡过期：返回带过期原因和重新判断结果的新卡 */
export function makeStale(card: DeckCard): DeckCard {
  const scenario = SCENARIOS[card.id] ?? genericScenario(card)
  return { ...card, stale: scenario.stale, rejudge: scenario.rejudge }
}

export const DECK_CARDS: readonly DeckCard[] = DECK_DECISIONS.map(toDeckCard)

/** 「来一张新卡」依次取这些；取完从头再来 */
export const ARRIVALS: readonly DeckCard[] = [
  {
    id: 'dc-new-han',
    kind: 'send',
    matterId: 'm-store-net',
    source: { matter: '门店网络升级', via: '韩亦舟在群里追问后起草', minutesAgo: 0 },
    question: '按草稿在 Teams 回复韩亦舟吗',
    context: [
      '韩亦舟问第三版报价里的五年维保是否含备件。',
      '草稿按合同附件 B 第 3 条回答：含备件，现场更换不另收费。'
    ],
    links: [
      {
        label: 'Teams · 门店网络升级 · 韩亦舟 · 刚刚',
        tool: 'Teams',
        href: 'mailagent://teams/msg/9940'
      },
      { label: 'Library · 采购合同附件 B.pdf', tool: 'Library', href: 'mailagent://library/doc/b' }
    ],
    recommended: { id: 'send', label: '发送' },
    options: [
      { id: 'edit-send', label: '编辑后发送' },
      { id: 'no', label: '不发', tone: 'danger' }
    ],
    outbound: true,
    drafts: [
      {
        id: 'dr-han',
        channel: 'Teams',
        to: ['韩亦舟'],
        conversation: '门店网络升级',
        body: '韩总好，五年维保含备件，现场更换不另收费，依据是采购合同附件 B 第 3 条。附件已放在群文件里。'
      }
    ],
    reply: '附件 B 第 3 条写的是「维保期内备件及现场更换费用由乙方承担」，草稿是照这条转述的。',
    why: '附件 B 第 3 条写得很明确，回复不涉及价格。'
  },
  {
    id: 'dc-new-kos',
    kind: 'approve',
    matterId: 'm-q-review',
    source: { matter: '季度方案评审', via: '「准备周四的方案评审」第 3 步', minutesAgo: 0 },
    question: '允许助手读取 KOS 里的历史评审决策吗',
    context: [
      '第 3 步要查过去两个季度评审会上被否决的方案和理由。',
      '只读取记录，不会修改 KOS 里的任何内容。'
    ],
    links: [{ label: 'KOS · 评审决策记录', tool: 'KOS', href: 'mailagent://kos/decisions' }],
    recommended: { id: 'task', label: '本任务内都可以' },
    options: [
      { id: 'once', label: '只这一次' },
      { id: 'always', label: '以后都这样', hint: '以后读取 KOS 的评审决策记录时不再询问' },
      { id: 'deny', label: '不允许', tone: 'danger' }
    ],
    outbound: false,
    ruleScope: '以后只读 KOS 里「季度方案评审」的历史决策时不再询问，可在设置里撤销',
    reply: '只读两个季度、共 6 次评审会的决策记录，不包括会议纪要正文。',
    why: '只读两个季度的记录；选「本任务内都可以」，任务结束后授权自动失效。'
  },
  {
    id: 'dc-new-agenda',
    kind: 'start',
    matterId: 'm-q-review',
    source: { matter: '季度方案评审', via: '助手建议 · 来自日历', minutesAgo: 0 },
    question: '开始「起草周四评审会的议程」吗',
    context: [
      '周四 14:00 的评审会还没有议程，参会 6 人。',
      '助手可以按材料目录和待决问题拟一版；发出之前会再来问一次。'
    ],
    links: [
      { label: '日历 · 季度方案评审 · 周四 14:00', tool: '日历', href: 'mailagent://cal/evt/q' }
    ],
    recommended: { id: 'start', label: '开始' },
    options: [
      { id: 'later', label: '稍后', hint: '明早再提醒' },
      { id: 'no', label: '不需要', tone: 'quiet' }
    ],
    outbound: false,
    reply: '议程会分三段：方案回顾、试点数据、待决问题，预计 2 分钟拟好。',
    why: '评审会就在明天，议程早一点发出，参会的人有时间准备。'
  },
  toDeckCard(decisionById('dc-run-board')!)
]

/** 批量发送停下后，没发的几封作为一张新卡回到牌堆 */
export function remainderCard(source: DeckCard, unsentIds: readonly string[]): DeckCard {
  const drafts = (source.drafts ?? []).filter((d) => unsentIds.includes(d.id))
  const who = drafts.flatMap((d) => d.to).join('、')
  return {
    ...source,
    id: `${source.id}-rest`,
    source: { ...source.source, via: '批量发送中途停下', minutesAgo: 0 },
    question: `发出剩下 ${drafts.length} 封上线确认邮件吗`,
    context: [`发给${who}的 ${drafts.length} 封停在了草稿，还没有发出。`, '内容没有改动。'],
    recommended: { id: 'send-all', label: drafts.length > 1 ? '全部发送' : '发送' },
    options: [{ id: 'no', label: '不发', tone: 'danger' }],
    drafts,
    stale: undefined,
    rejudge: undefined
  }
}
