// 牌堆的数据类型与纯函数。fixtures 的 DecisionCard 是共用类型，这里只在它外面加牌堆需要的东西，
// 不改 fixtures/。

import {
  DECISION_EXITS,
  type DecisionCard,
  type DecisionOption,
  type OutboundDraft,
  type RunOutput,
  STALE_PRIMARY
} from '../../fixtures'

/** 重新判断的结果：卡片更新，或者自动撤下 */
export type RejudgeOutcome =
  | {
      kind: 'update'
      /** 写进事件记录的一句话，例如「草稿已按林若溪的补充改写」 */
      reason: string
      /** 更新后的卡片字段（stale 会被清掉） */
      patch: Partial<Omit<DecisionCard, 'id' | 'kind' | 'stale'>>
    }
  | {
      kind: 'withdraw'
      /** 撤下的原因，显示在牌堆顶部和事件记录里 */
      reason: string
    }

/** 牌堆里的一张卡：共用的 DecisionCard，加上重新判断的结果和「先问个问题」的回答 */
export interface DeckCard extends DecisionCard {
  /** 过期卡点「让助手重新判断」之后的结果；缺省时按「判断不变，刷新卡片」处理 */
  rejudge?: RejudgeOutcome
  /** 「先问个问题」时助手的回答 */
  reply?: string
  /** 为什么推荐这个选项，一句话 */
  why?: string
  /** 「确认关闭」卡：任务的产出。full 密度逐条列出，compact 只写「N 份产出」 */
  outputs?: RunOutput[]
}

/** 牌堆里的一次出现。同一张卡撤销后回来、或者被重新发出，key 都不同 */
export interface DeckEntry {
  key: string
  card: DeckCard
}

/** 作答方向：向右是作答，向左是放一边 */
export type DeckDirection = 'right' | 'left'

/** 作答从哪里来。auto 是外部驱动（自动演示），走的是同一套入口 */
export type DeckVia = 'key' | 'click' | 'drag' | 'auto'

/** 拖动松手时的状态，UI 用它让抛出从手松开的位置接着飞 */
export interface DragRelease {
  x: number
  rotate: number
  /** px/s，向右为正 */
  velocity: number
}

/** 选项的语义 */
export type OptionRole =
  /** 对外动作：多一拍待确认，之后有撤销窗口 */
  | 'outbound'
  /** 改草稿再发 */
  | 'edit-send'
  /** 批量卡逐封查看：展开，不作答 */
  | 'expand'
  /** 审阅卡逐项选择：切到勾选，不作答 */
  | 'pick'
  /** 过期卡的主按钮 */
  | 'rejudge'
  /** 普通作答（本地状态，可 Z 撤销） */
  | 'answer'
  /** 放一边 */
  | 'later'

export const OUTBOUND_OPTION_IDS = new Set(['send', 'send-all'])

export function optionRole(card: DecisionCard, option: DecisionOption): OptionRole {
  if (option.id === STALE_PRIMARY.id) return 'rejudge'
  // 卡片自带的「稍后」（开始建议卡）和通用出口「放一边」是同一个意思：向左，进入稍后
  if (option.id === 'later') return 'later'
  if (card.outbound && OUTBOUND_OPTION_IDS.has(option.id)) return 'outbound'
  if (option.id === 'edit-send') return 'edit-send'
  if (option.id === 'one-by-one') return 'expand'
  if (card.kind === 'review' && option.id === 'pick') return 'pick'
  return 'answer'
}

/** 按数字键顺序排好的选项：1 是主按钮（过期卡是「让助手重新判断」），其后是其余选项 */
export function orderedOptions(card: DecisionCard): DecisionOption[] {
  return [card.stale ? STALE_PRIMARY : card.recommended, ...card.options]
}

export const EXIT_ASK = DECISION_EXITS.find((o) => o.id === 'ask')!
export const EXIT_EDIT = DECISION_EXITS.find((o) => o.id === 'edit')!
export const EXIT_LATER = DECISION_EXITS.find((o) => o.id === 'later')!

export function findOption(card: DecisionCard, optionId: string): DecisionOption | undefined {
  if (optionId === STALE_PRIMARY.id) return STALE_PRIMARY
  if (optionId === card.recommended.id) return card.recommended
  return (
    card.options.find((o) => o.id === optionId) ?? DECISION_EXITS.find((o) => o.id === optionId)
  )
}

// ── 文案 ──────────────────────────────────────────────────────────────────

function names(list: string[]): string {
  return list.join('、')
}

/** 「发给林若溪的邮件」「在 Teams「季度方案评审」给苏蔓的回复」「3 封邮件（方语桐、乔子默、叶知秋）」 */
export function describeDrafts(drafts: readonly OutboundDraft[]): string {
  if (drafts.length === 0) return '这条消息'
  if (drafts.length > 1) {
    const channel = drafts.every((d) => d.channel === '邮件') ? '邮件' : '消息'
    return `${drafts.length} 封${channel}（${names(drafts.flatMap((d) => d.to))}）`
  }
  const d = drafts[0]!
  if (d.channel === 'Teams') {
    return `在 Teams「${d.conversation ?? '私聊'}」给${names(d.to)}的回复`
  }
  return `发给${names(d.to)}的邮件`
}

/** 待确认时那一行：收件人和渠道 */
export function recipientLine(drafts: readonly OutboundDraft[]): string {
  if (drafts.length === 0) return ''
  if (drafts.length > 1) {
    return `逐封发给 ${names(drafts.flatMap((d) => d.to))} · ${drafts[0]!.channel} · ${drafts.length} 封`
  }
  const d = drafts[0]!
  if (d.channel === 'Teams') {
    return `发到 Teams「${d.conversation ?? '私聊'}」 · 回复 ${names(d.to)}`
  }
  return `发给 ${names(d.to)}${d.cc?.length ? ` · 抄送 ${names(d.cc)}` : ''} · 邮件`
}

/** 主按钮在待确认时的文字 */
export function confirmLabel(drafts: readonly OutboundDraft[]): string {
  return drafts.length > 1 ? `确认发送 ${drafts.length} 封` : '确认发送'
}
