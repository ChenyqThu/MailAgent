// 清单最上面固定的「收集箱」。它不是一件事项：不受搜索、筛选、分组影响，也不进任何计数。

import { Inbox } from 'lucide-react'
import { useTranslation } from 'react-i18next'

import { AssistantMark } from '@shared/agent-activity'
import { ListRow } from '@shared/components/ui/ListRow'
import { cn } from '@shared/lib/cn'

import { TASK_DROP_INBOX, TASK_DROP_OVER_CLASS, useTaskDrag } from './move/taskDrag'

/** 清单行离列的两边 6px，自己带圆角，行之间不画线。 */
export const MATTER_ROW_CLASS = 'mx-1.5 px-2.5 py-2.5 [&>[data-row-line]]:hidden'

export interface MatterInboxEntry {
  /** 还没用过时没有编号，点开那一下才建。 */
  publicId: string | null
  /** 没做完的任务数；还不知道时为 null。 */
  openCount: number | null
  /** 助手正在做里面的任务。 */
  working: boolean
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
    <div className="shrink-0 pb-2.5">
      <ListRow
        data-matter-inbox=""
        data-task-drop={TASK_DROP_INBOX}
        data-drop-over={over || undefined}
        title={t('matters.builtin.inbox')}
        leading={<Inbox size={16} strokeWidth={1.75} className="text-ink-fg-2" />}
        meta={
          count > 0 || entry.working ? (
            <>
              {entry.working ? (
                <span
                  role="img"
                  aria-label={t('matters.tasks.who.agentBusy')}
                  className="inline-flex"
                >
                  <AssistantMark state="running" size={16} autoRest />
                </span>
              ) : null}
              {count > 0 ? (
                <span className="text-ink-fg-3">
                  <span aria-hidden>{count}</span>
                  <span className="sr-only">{t('matters.inbox.openCount', { count })}</span>
                </span>
              ) : null}
            </>
          ) : undefined
        }
        selected={selected}
        onOpen={entry.onOpen}
        className={cn(MATTER_ROW_CLASS, over && TASK_DROP_OVER_CLASS)}
      />
    </div>
  )
}
