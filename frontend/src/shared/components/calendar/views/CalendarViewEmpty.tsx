// 日历视图的空态：「无日程」「被筛选藏起来了」「从未同步」「同步失败」四种意思，各给一个下一步按钮。
// 四个视图共用。
//
// 与 CalendarQueryError 的区别：那是日程查询本身失败；这里是查询成功但没有内容，由同步状态决定
// 「空」是什么意思：
//   1. 同步失败：pickSyncHead 选出的行 last_error 非空（与底部状态栏同一套选法）；
//   2. 从未同步：同步状态已加载，且没有行，或选中行两个同步时间都为空；
//   3. 被筛选藏起来：这段时间其实有日程，只是二级栏关掉了那几个日历；
//   4. 无日程：其余，含同步状态还在加载的时候（先不报错）。
//
// variant 'strip' 是浮在日 / 周 / 月网格顶部的一条提示（不占网格高度）：网格照常画，表头、时间轴和双击新建都还在。

import { useNavigate } from '@tanstack/react-router'
import { useTranslation } from 'react-i18next'

import type { AgendaSource } from '@shared/api/types'
import { EmptyState } from '@shared/components/feedback/EmptyState'
import { Calendar, EyeOff, RefreshCwIcon, TriangleAlert } from '@shared/components/icons'
import { Button } from '@shared/components/ui/button'
import { useCalendarView } from '@shared/state/calendar-view'
import {
  pickSyncHead,
  useCalendarSyncStatus,
  useCalendarSyncTrigger
} from '../hooks/useCalendarEvents'
import {
  calendarSyncErrorKind,
  calendarSyncErrorText,
  openAccountSettings
} from '../lib/calendarErrorText'

const ALL_SOURCES: readonly AgendaSource[] = ['mail', 'matter', 'agent']

interface Props {
  /** 「无日程」时的标题（视图各自的「这一周 / 这一天没有日程」）。 */
  emptyTitle: string
  /** 新建日程，默认用正在看的日期。不传 = 不能新建，不显示按钮。 */
  onCreate?: () => void
  /** 这段时间被二级栏筛掉的日程条数。 */
  hiddenCount?: number
  variant?: 'card' | 'strip'
}

export function CalendarViewEmpty({
  emptyTitle,
  onCreate,
  hiddenCount = 0,
  variant = 'card'
}: Props): React.ReactElement {
  const { t } = useTranslation()
  const setGroupAll = useCalendarView((s) => s.setGroupAll)
  const { data: syncStatus, isLoading } = useCalendarSyncStatus()
  const { trigger, isPending } = useCalendarSyncTrigger()
  const navigate = useNavigate()
  const head = pickSyncHead(syncStatus)
  const neverSynced =
    !isLoading &&
    syncStatus !== undefined &&
    (!head || (!head.last_full_sync_at_iso && !head.last_incremental_sync_at_iso))

  const show = (
    icon: React.ReactElement,
    title: string,
    hint: string | undefined,
    actions: React.ReactNode
  ): React.ReactElement =>
    variant === 'strip' ? (
      <div
        role="status"
        className="flex min-h-9 shrink-0 items-center gap-2 border-b border-[var(--hairline)] px-3 py-1.5"
      >
        <span className="shrink-0 text-ink-fg-3">{icon}</span>
        <span className="min-w-0 truncate text-aux">
          <span className="font-medium text-ink-fg-1">{title}</span>
          {hint && <span className="ml-2 text-ink-fg-3">{hint}</span>}
        </span>
        {actions && <span className="ml-auto flex shrink-0 items-center gap-1.5">{actions}</span>}
      </div>
    ) : (
      <EmptyState
        icon={icon}
        title={title}
        hint={hint}
        action={actions && <div className="flex items-center justify-center gap-1.5">{actions}</div>}
      />
    )

  const syncButton = (label: string): React.ReactElement => (
    <Button
      variant={variant === 'strip' ? 'secondary' : 'ghost'}
      size="sm"
      disabled={isPending}
      onClick={() => trigger({ full: true })}
    >
      {isPending ? t('calendar.empty.syncing', '同步中…') : label}
    </Button>
  )
  const createButton = onCreate && (
    <Button variant="ghost" size="sm" onClick={() => onCreate()}>
      {t('calendar.toolbar.newBtn', '新建日程')}
    </Button>
  )
  const iconSize = variant === 'strip' ? 14 : 20

  if (head?.last_error) {
    const cause = calendarSyncErrorText(head.last_error, t)
    // 登录失效时原因里已经写了去哪儿重新登录，按钮直接带过去；再同步一次只会再失败。
    return calendarSyncErrorKind(head.last_error) === 'auth'
      ? show(
          <TriangleAlert size={iconSize} strokeWidth={1.75} />,
          t('calendar.empty.syncFailed', '日历同步失败'),
          t('calendar.empty.syncFailedAuthHint', '最近一次同步没有成功：{cause}。', { cause }),
          <Button variant="secondary" size="sm" onClick={() => openAccountSettings(navigate)}>
            {t('calendar.error.reauth', '去重新登录')}
          </Button>
        )
      : show(
          <TriangleAlert size={iconSize} strokeWidth={1.75} />,
          t('calendar.empty.syncFailed', '日历同步失败'),
          t(
            'calendar.empty.syncFailedHint',
            '最近一次同步没有成功：{cause}。点「重新同步」重试。',
            { cause }
          ),
          syncButton(t('calendar.empty.actionResync', '重新同步'))
        )
  }
  if (neverSynced) {
    return show(
      <RefreshCwIcon size={iconSize} strokeWidth={1.75} />,
      t('calendar.empty.neverSynced', '日历尚未同步'),
      t('calendar.empty.neverSyncedHint', '日历还没同步过。点「立即同步」拉取 Exchange 日历。'),
      syncButton(t('calendar.empty.actionSyncNow', '立即同步'))
    )
  }
  if (hiddenCount > 0) {
    return show(
      <EyeOff size={iconSize} strokeWidth={1.75} />,
      t('calendar.empty.hiddenByFilter', '这段时间的 {n} 个日程被筛选隐藏了', { n: hiddenCount }),
      undefined,
      <>
        <Button
          variant="secondary"
          size="sm"
          onClick={() => ALL_SOURCES.forEach((source) => setGroupAll(source, true))}
        >
          {t('calendar.empty.showAll', '显示全部日历')}
        </Button>
        {createButton}
      </>
    )
  }
  return show(
    <Calendar size={iconSize} strokeWidth={1.75} />,
    emptyTitle,
    onCreate &&
      (variant === 'strip'
        ? t('calendar.empty.stripHint', '双击格子里的空白处，或点「新建日程」添加一个。')
        : t('calendar.empty.syncHint', '这段时间没有日程。可以点「新建日程」添加一个。')),
    createButton
  )
}
