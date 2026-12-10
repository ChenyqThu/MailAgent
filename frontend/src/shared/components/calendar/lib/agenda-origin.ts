// 刚改过时间的条目：startIso / endIso 已换成新值（pendingWrites.overlayEntries），原来的起止留在
// 这里。零依赖叶子模块，monthGrid 和 pendingWrites 都要用，放在任何一边都会成环。

import type { AgendaEntry } from '@shared/api/types'

export interface AgendaOrigin {
  startIso: string
  endIso: string | null
}

export type OverlaidEntry = AgendaEntry & { origin?: AgendaOrigin }

/** 条目被改之前的起止。按起点和 occurrence 对应时用它，不要用 entry.startIso。 */
export function agendaOrigin(entry: AgendaEntry): AgendaOrigin {
  return (entry as OverlaidEntry).origin ?? entry
}
