// 原型牌堆卡的数据类型。fixtures 的 DecisionCard 是共用类型，这里只在它外面加原型的模拟数据，
// 不改 fixtures/。进牌堆前由 adapter.ts 转成共享层的 DecisionCardModel。

import type { DecisionCard, RunOutput } from '../../fixtures'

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
