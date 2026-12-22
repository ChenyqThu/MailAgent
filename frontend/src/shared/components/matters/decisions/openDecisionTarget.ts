// 牌面「打开」的落点（阶段 1B 契约 2.6）。不发任何请求：批准类卡片只打开会话页，
// 由那里的现有审批卡作答（S2）。

import type { DecisionCardModel } from '@shared/decisions/types'
import i18n from '@shared/i18n'
import { requestOpenAgentSession } from '@shared/state/ai-chat-panel'
import { toastInfo } from '@shared/state/toast'

import { useMatterNavigation } from '../navigation'

export type DecisionOpenRoute = '/matters' | '/sessions'

/** 牌堆所在的页面。事项页自己接住提案和行动项，不跳转 */
export type DecisionOpenPage =
  | { kind: 'today'; navigate: (to: DecisionOpenRoute) => void }
  | {
      kind: 'matter'
      navigate: (to: DecisionOpenRoute) => void
      /** 打开这份提案的审阅弹窗 */
      openReview: (updateId: number) => void
      /** 滚动到这条行动项 */
      revealItem: (itemId: number) => void
    }

export function openDecisionTarget(card: DecisionCardModel, page: DecisionOpenPage): void {
  const dto = card.dto
  if (!dto) return
  const via = dto.answer_via

  if (dto.kind === 'approve') {
    // im、team、group 来源的会话能否这样打开并看到审批卡还没在真机上核实（阶段 1B 契约 Q12）
    if (via.session_id === null) {
      toastInfo(i18n.t('decisions.open.noSession'))
      return
    }
    requestOpenAgentSession(via.session_id)
    page.navigate('/sessions')
    return
  }

  const pid = via.matter_public_id
  if (!pid) return
  if (page.kind === 'matter') {
    if (dto.kind === 'review' && via.update_id !== null) page.openReview(via.update_id)
    else if (dto.kind === 'answer' && dto.answer) page.revealItem(dto.answer.item_id)
    return
  }
  useMatterNavigation
    .getState()
    .open(
      pid,
      dto.kind === 'review' && via.update_id !== null
        ? { reviewUpdateId: via.update_id }
        : dto.kind === 'answer' && dto.answer
          ? { itemId: dto.answer.item_id }
          : undefined
    )
  page.navigate('/matters')
}
