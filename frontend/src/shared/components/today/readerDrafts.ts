// 侧边里写了一半的回复。今日页的信没有标签可存现场，这里按原邮件记在内存里：换一封、关侧边、离开
// 今日页再回来都能接着写。退出应用后靠恢复槽（state/compose-recovery.ts）。

import type { ComposeTabDraft } from '@shared/components/email/compose/composeTabDraft'
import type { EmailDetailEmbed } from '@shared/components/email/detail/embed'
import { composePlaceKey, readRecoverySlot } from '@shared/state/compose-recovery'

interface Entry {
  slotKey: string
  draft: ComposeTabDraft
  /** 记下时恢复槽里也有一份。 */
  hadSlot: boolean
}

const entries = new Map<number, Entry>()

export const readerDrafts: EmailDetailEmbed['drafts'] = {
  read(internalId) {
    const entry = entries.get(internalId)
    if (entry === undefined) return null
    // 恢复槽在发出、丢弃、存成草稿时清掉。当时有、现在没了，说明已经在别处处理完。
    if (entry.hadSlot && readRecoverySlot(entry.slotKey) === null) {
      entries.delete(internalId)
      return null
    }
    return entry.draft
  },
  write(place, draft) {
    const slotKey = composePlaceKey(place)
    // 没写过的也不记：只是点开看了看，下次不用替用户打开。
    if (draft === null || (!draft.dirty && draft.lastSavedAtMs === undefined)) {
      if (entries.get(place.internalId)?.slotKey === slotKey) entries.delete(place.internalId)
      return
    }
    entries.set(place.internalId, { slotKey, draft, hadSlot: readRecoverySlot(slotKey) !== null })
  }
}

/** Test escape. */
export function __resetReaderDrafts(): void {
  entries.clear()
}
