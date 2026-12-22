// 清单最上面固定的「收集箱」。它不是一件事项：不受搜索、筛选、分组影响，也不进任何计数。

import { Inbox } from 'lucide-react'
import { useTranslation } from 'react-i18next'

import { ListRow } from '@shared/components/ui/ListRow'
import { cn } from '@shared/lib/cn'

import { TASK_DROP_INBOX, useTaskDrag } from './move/taskDrag'

export interface MatterInboxEntry {
  /** 还没用过时没有编号，点开那一下才建。 */
  publicId: string | null
  /** 没做完的任务数；还不知道时为 null。 */
  openCount: number | null
  onOpen(): void
}

export function MatterInboxRow({
  entry,
  selected
}: {
  entry: MatterInboxEntry
  selected: boolean
}): React.ReactElement {
  const { t } = useTranslation()
  const over = useTaskDrag((state) => state.over === TASK_DROP_INBOX)
  const count = entry.openCount ?? 0
  return (
    <div className="shrink-0 border-b border-ink-border">
      <ListRow
        data-matter-inbox=""
        data-task-drop={TASK_DROP_INBOX}
        data-drop-over={over || undefined}
        title={t('matters.builtin.inbox')}
        leading={<Inbox size={16} strokeWidth={1.75} className="text-ink-fg-2" />}
        meta={
          count > 0 ? (
            <>
              <span aria-hidden>{count}</span>
              <span className="sr-only">{t('matters.inbox.openCount', { count })}</span>
            </>
          ) : undefined
        }
        selected={selected}
        onOpen={entry.onOpen}
        className={cn(over && 'bg-coral/10 ring-2 ring-inset ring-coral/70')}
      />
    </div>
  )
}
