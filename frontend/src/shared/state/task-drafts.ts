// 任务里没保存的字存在哪个键下：说明写了一半，一句话框里还没发的话。字在 useDraft 的内存里。

import { readDraft } from '@shared/hooks/useDraft'

export const taskDescriptionDraftKey = (itemId: number): string => `task:${itemId}:description`

export const taskSayDraftKey = (itemId: number): string => `task:${itemId}:say`

export function hasTaskDraft(itemId: number): boolean {
  return [taskDescriptionDraftKey(itemId), taskSayDraftKey(itemId)].some(
    (key) => readDraft(key) !== undefined
  )
}
