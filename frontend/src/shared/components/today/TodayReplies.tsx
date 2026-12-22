// 「待回复」：邮件和 Teams 两种行。

import { LeavingRow } from '@shared/components/ui/LeavingRow'
import { useExitingRows } from '@shared/hooks/useExitingRows'

import { TodayReplyThreadRow } from './TodayReplyThreadRow'
import { TodaySectionRow } from './TodaySectionRow'
import type { TodaySectionItem } from './todaySections'

export function TodayReplies({
  items,
  onOpen,
  onReply,
  onDismissThread
}: {
  items: readonly TodaySectionItem[]
  onOpen(item: TodaySectionItem): void
  onReply(item: TodaySectionItem): void
  onDismissThread(item: TodaySectionItem): void
}): React.ReactElement {
  const shown = useExitingRows(items, (item) => item.id)
  return (
    <>
      {shown.map(({ key, item, leaving }) => {
        const row = item.reply ? (
          <TodayReplyThreadRow
            key={key}
            item={item}
            onOpen={onOpen}
            onReply={onReply}
            onDismissThread={onDismissThread}
          />
        ) : (
          <TodaySectionRow key={key} item={item} onOpen={onOpen} onAction={onReply} />
        )
        return leaving ? <LeavingRow key={key}>{row}</LeavingRow> : row
      })}
    </>
  )
}
