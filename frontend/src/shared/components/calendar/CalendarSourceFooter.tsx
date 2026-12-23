// 来源栏最下面的两行小字：这段时间有多少日程、多少个周期会议；上次什么时候同步的。
// 同步失败的说明和「重试」在工具栏，这里只说上次成功是什么时候。

import { useMemo } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'

import { useMailApi } from '@shared/hooks/useMailApi'
import { qk } from '@shared/lib/queryKeys'
import type { CalendarView } from '@shared/router-instance'
import { useCalendarView } from '@shared/state/calendar-view'

import { useCalendarAgenda } from './hooks/useCalendarAgenda'
import {
  addDays,
  lastSyncDate,
  pickSyncHead,
  relativeTime,
  useCalendarSyncStatus,
  useNowTick
} from './hooks/useCalendarEvents'
import { ymd } from './lib/format'
import { keyNavWindow } from './lib/key-nav'
import { countInWindow, viewCountWindow, type ViewCountRange } from './lib/viewCount'

/** 「本周 N 个日程」：按视图说清数的是哪段时间。 */
function eventCountText(t: TFunction, range: ViewCountRange, n: number): string {
  switch (range) {
    case 'today':
      return t('calendar.statusbar.rangeCount.today', '今天 {n} 个日程', { n })
    case 'day':
      return t('calendar.statusbar.rangeCount.day', '这一天 {n} 个日程', { n })
    case 'thisWeek':
      return t('calendar.statusbar.rangeCount.thisWeek', '本周 {n} 个日程', { n })
    case 'week':
      return t('calendar.statusbar.rangeCount.week', '这一周 {n} 个日程', { n })
    case 'thisMonth':
      return t('calendar.statusbar.rangeCount.thisMonth', '本月 {n} 个日程', { n })
    case 'month':
      return t('calendar.statusbar.rangeCount.month', '这个月 {n} 个日程', { n })
    case 'agenda':
      return t('calendar.statusbar.rangeCount.agenda', '未来 14 天 {n} 个日程', { n })
  }
}

export function CalendarSourceFooter(): React.ReactElement {
  const { t } = useTranslation()
  const now = useNowTick()
  // 周期会议表不记成上次的视图，看着它时这里仍数刚才那段时间的日程。
  const view = useCalendarView((s) => s.lastView ?? 'week') as CalendarView
  const currentDate = useCalendarView((s) => s.currentDate)
  const sources = useCalendarView((s) => s.sources)
  const excluded = useCalendarView((s) => s.excluded)

  // 只读视图已经取回来的那份缓存，自己不发请求；还在读、或显示的还是上一段时间的数据时不显示。
  const win = keyNavWindow(view, currentDate)
  const agenda = useCalendarAgenda(
    { fromIso: win?.fromIso ?? '', toIso: win?.toIso ?? '' },
    sources,
    false,
    excluded
  )
  const countWindow = viewCountWindow(view, currentDate, new Date(now))
  const eventCount =
    countWindow && agenda.data && !agenda.isPlaceholderData
      ? eventCountText(t, countWindow.range, countInWindow(agenda.data, countWindow))
      : null

  const mailApi = useMailApi()
  const recurringSince = useMemo(() => ymd(addDays(new Date(), -90)), [])
  // query-optional: 读不到时只是不写有几个周期会议。
  const { data: recurring } = useQuery({
    queryKey: qk.calendar.recurringStatus90d(recurringSince),
    queryFn: () => mailApi.calendar.recurringDiscover({ since: recurringSince }),
    staleTime: 5 * 60_000
  })
  const recurringCount = recurring
    ? t('calendar.statusbar.recurringCount', '{n} 个周期会议', { n: recurring.length })
    : null

  const { data: syncStatus } = useCalendarSyncStatus({ poll: false })
  const head = pickSyncHead(syncStatus)
  const lastDate = lastSyncDate(head)

  return (
    <div className="shrink-0 px-4 pb-3 pt-2 text-aux leading-5 tabular-nums text-ink-fg-2">
      <div>{[eventCount, recurringCount].filter(Boolean).join(' · ')}</div>
      {syncStatus && (
        <div>
          {lastDate
            ? `${
                head?.last_error
                  ? t('calendar.statusbar.lastSync', '上次同步')
                  : t('calendar.statusbar.autoSync', '自动同步')
              } ${relativeTime(lastDate)}`
            : t('calendar.statusbar.noSync', '尚未同步')}
        </div>
      )}
    </div>
  )
}
