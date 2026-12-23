// 哪一条画成选中：邮箱日程看 Layout 传下来的 selectedKey，事项和 Agent 条目看详情里打开的那条。

import type { AgendaEntry } from '@shared/api/types'
import { useAgendaDetail } from '@shared/state/calendar-agenda-detail'

import { isAgendaEntrySelected } from '../lib/monthGrid'

export function useEntrySelected(selectedKey: string | null): (entry: AgendaEntry) => boolean {
  const opened = useAgendaDetail((s) => s.entry)
  // 事项和 Agent 条目打开时盖在邮箱日程的详情上面，这时只有它算选中。
  return (entry) => (opened ? entry.id === opened.id : isAgendaEntrySelected(entry, selectedKey))
}
