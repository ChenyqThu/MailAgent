// 日历视图的空态：「无日程」「从未同步」「同步失败」三种意思，各给一个下一步按钮。四个视图
// 共用。
//
// 与 CalendarQueryError 的区别：那是日程查询本身失败；这里是查询成功但没有内容，由同步状态决定
// 「空」是什么意思：
//   1. 同步失败：pickSyncHead 选出的行 last_error 非空（与底部状态栏同一套选法）；
//   2. 从未同步：同步状态已加载，且没有行，或选中行两个同步时间都为空；
//   3. 无日程：其余，含同步状态还在加载的时候（先不报错）。

import { AlertTriangle, Calendar as CalendarIcon, RefreshCw } from 'lucide-react'
import { useTranslation } from 'react-i18next'

import { EmptyState } from '@shared/components/feedback/EmptyState'
import {
  pickSyncHead,
  useCalendarSyncStatus,
  useCalendarSyncTrigger
} from '../hooks/useCalendarEvents'
import { calendarSyncErrorText } from '../lib/calendarErrorText'

interface Props {
  /** 「无日程」时的标题（视图各自的「本周/本日无日程」）。 */
  emptyTitle: string
  /** 新建日程，默认用正在看的日期。不传 = 不能新建，不显示按钮。 */
  onCreate?: () => void
}

export function CalendarViewEmpty({ emptyTitle, onCreate }: Props): React.ReactElement {
  const { t } = useTranslation()
  const { data: syncStatus, isLoading } = useCalendarSyncStatus()
  const { trigger, isPending } = useCalendarSyncTrigger()
  const head = pickSyncHead(syncStatus)
  const neverSynced =
    !isLoading &&
    syncStatus !== undefined &&
    (!head || (!head.last_full_sync_at_iso && !head.last_incremental_sync_at_iso))

  const syncButton = (label: string): React.ReactElement => (
    <button
      type="button"
      className="btn-ghost"
      disabled={isPending}
      onClick={() => trigger({ full: true })}
    >
      {isPending ? t('calendar.empty.syncing', '同步中…') : label}
    </button>
  )

  if (head?.last_error) {
    return (
      <EmptyState
        icon={<AlertTriangle size={20} strokeWidth={1.75} className="text-ink-fg-3" />}
        title={t('calendar.empty.syncFailed', '日历同步失败')}
        hint={t(
          'calendar.empty.syncFailedHint',
          '最近一次同步没有成功：{cause}。点「重新同步」再试一次。',
          { cause: calendarSyncErrorText(head.last_error, t) }
        )}
        action={syncButton(t('calendar.empty.actionResync', '重新同步'))}
      />
    )
  }
  if (neverSynced) {
    return (
      <EmptyState
        icon={<RefreshCw size={20} strokeWidth={1.75} className="text-ink-fg-3" />}
        title={t('calendar.empty.neverSynced', '日历尚未同步')}
        hint={t(
          'calendar.empty.neverSyncedHint',
          '日历还没同步过。点「立即同步」拉取 Exchange 日历。'
        )}
        action={syncButton(t('calendar.empty.actionSyncNow', '立即同步'))}
      />
    )
  }
  return (
    <EmptyState
      icon={<CalendarIcon size={20} strokeWidth={1.75} className="text-ink-fg-3" />}
      title={emptyTitle}
      hint={
        onCreate &&
        t('calendar.empty.syncHint', '这段时间没有日程。可以点「新建日程」添加一个。')
      }
      action={
        onCreate && (
          <button type="button" className="btn-ghost" onClick={() => onCreate()}>
            {t('calendar.toolbar.newBtn', '新建日程')}
          </button>
        )
      }
    />
  )
}
