// 事项页的决策卡落在哪一行：对得上任务的在那条任务里处理，对不上的单独占一行。

import type { MatterItemDispatch } from '@shared/api/types/matter'
import type { DecisionCardModel } from '@shared/decisions/types'

/** 任务编号，或单独成行的卡片编号 */
export type DecisionRowKey = number | string

/** 这张卡说的是哪一条任务。说的是整件事项，或一次说了几条任务时返回 null。 */
export function decisionItemId(
  card: DecisionCardModel,
  dispatches: readonly MatterItemDispatch[]
): number | null {
  const dto = card.dto
  switch (dto?.kind) {
    case 'answer':
      return dto.answer?.item_id ?? null
    case 'review': {
      const updateId = dto.answer_via.update_id
      if (updateId === null) return null
      return dispatches.find((dispatch) => dispatch.update_id === updateId)?.item_id ?? null
    }
    case 'close': {
      const items = dto.close?.items ?? []
      return items.length === 1 ? items[0]!.item_id : null
    }
    case 'send':
      return dto.send?.item_id ?? null
    case 'reminder': {
      // 逾期、等太久这两种提醒说的是一条任务
      const itemId = dto.reminder?.reason?.params.item_id
      return typeof itemId === 'number' ? itemId : null
    }
    default:
      return null
  }
}

/**
 * 主句和补充。回答类和提醒类的卡片标题就是任务或事项的名字，主句取问题或提醒的原因；
 * 事项的名字在事项页上不重复。回信卡的主句是原消息，补充是上次没发出去的原因。
 */
export function decisionLines(card: DecisionCardModel): { lead: string; rest: string[] } {
  const lines = card.context.filter((line) => line !== card.source.matterTitle)
  if (card.kind === 'answer' || card.kind === 'reminder') {
    return { lead: lines.at(-1) ?? card.title, rest: lines.slice(0, -1) }
  }
  if (card.kind === 'send') return { lead: lines[0] ?? card.title, rest: lines.slice(1) }
  return { lead: card.title, rest: lines }
}
