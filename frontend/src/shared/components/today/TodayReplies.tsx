// 「待回复」：邮件和 Teams 两种行。

import { useRef } from 'react'

import { LeavingRow } from '@shared/components/ui/LeavingRow'
import { useExitingRows } from '@shared/hooks/useExitingRows'

import { TodayReplyActions } from './TodayReplyActions'
import { TodayReplyThreadRow } from './TodayReplyThreadRow'
import { TodaySectionRow } from './TodaySectionRow'
import type { TodaySectionItem } from './todaySections'
import { useElementWidth } from './useElementWidth'

/** 窄于这个宽度，行尾的按钮只留图标。 */
const COMPACT_BELOW = 560

export function TodayReplies({
  items,
  selectedId,
  onOpen,
  onReply,
  onDone,
  onDismiss
}: {
  items: readonly TodaySectionItem[]
  /** 侧边正开着的那一行。 */
  selectedId: string | null
  onOpen(item: TodaySectionItem): void
  onReply(item: TodaySectionItem): void
  onDone(item: TodaySectionItem): void
  onDismiss(item: TodaySectionItem): void
}): React.ReactElement {
  const shown = useExitingRows(items, (item) => item.id)
  const listRef = useRef<HTMLDivElement>(null)
  const width = useElementWidth(listRef)
  const compact = width !== null && width < COMPACT_BELOW
  return (
    <div ref={listRef}>
      {shown.map(({ key, item, leaving }) => {
        const common = { item, compact, selected: item.id === selectedId && !leaving, onOpen }
        const row = item.reply ? (
          <TodayReplyThreadRow
            key={key}
            {...common}
            onReply={onReply}
            onDone={onDone}
            onDismiss={onDismiss}
          />
        ) : (
          <TodaySectionRow
            key={key}
            {...common}
            actions={
              item.actionable && (
                <TodayReplyActions compact={compact} onReply={() => onReply(item)} />
              )
            }
          />
        )
        return leaving ? <LeavingRow key={key}>{row}</LeavingRow> : row
      })}
    </div>
  )
}
