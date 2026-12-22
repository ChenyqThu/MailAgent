// 哪些任务现在不能移到别的事项，以及为什么。口径和服务端的 `E_ITEM_MOVE_BLOCKED` 一致。

import type { MatterItem, MatterItemDispatch } from '@shared/api/types/matter'

/** `kind`：阻塞和待解问题说的是这件事项本身，服务端只移行动项。 */
export type MoveBlockReason = 'running' | 'awaiting_input' | 'pending_review' | 'kind'

export function moveBlockReason(
  item: Pick<MatterItem, 'kind'>,
  latest: Pick<MatterItemDispatch, 'state'> | undefined
): MoveBlockReason | null {
  if (item.kind !== 'action') return 'kind'
  switch (latest?.state) {
    case 'queued':
    case 'running':
      return 'running'
    case 'awaiting_input':
      return 'awaiting_input'
    case 'proposed':
      return 'pending_review'
    default:
      return null
  }
}
