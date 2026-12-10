// 删除日程：日历上立即消失，撤销窗口结束才真正删除。周期会议按范围删（仅这一场 / 这一场及
// 以后 / 整个系列）。
//
// 提交写在延迟提交的闭包里，不用 useMutation：请求发出时抽屉早已关掉，日历页也可能已经离开。

import { useCallback } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import { useMailApi } from '@shared/hooks/useMailApi'
import { asWriteError } from '@shared/lib/ipcErrors'
import { qk } from '@shared/lib/queryKeys'
import { CALENDAR_UNDO_MS, pushCalendarUndo } from '@shared/state/calendar-undo'
import { toastSuccess } from '@shared/state/toast'
import type { AgendaEntry, CalendarEventOccurrence } from '@shared/api/types'

import { calendarErrorText, toastCalendarFailure } from '../lib/calendarErrorText'
import { occurrenceOriginIso } from '../lib/occurrence-key'
import {
  CALENDAR_HIDE_SCOPE,
  deleteHideId,
  dropDeletedEntries,
  dropDeletedOccurrences,
  type RecurrenceScope
} from '../lib/pendingWrites'

import { CALENDAR_EVENTS_KEY } from './useCalendarEvents'

export function useEventDelete(): (
  occ: CalendarEventOccurrence,
  /** 非周期日程传 null。 */
  scope: RecurrenceScope | null,
  onUndone?: () => void
) => void {
  const { t } = useTranslation()
  const mailApi = useMailApi()
  const qc = useQueryClient()

  return useCallback(
    (occ, scope, onUndone) => {
      const title = (occ.summary || t('calendar.shared.untitled', '未命名事件')).slice(0, 30)
      const originIso = occurrenceOriginIso(occ)
      const hideId = deleteHideId(occ.ical_uid, scope ?? 'series', originIso)
      const undoTitle = {
        this: t('calendar.undo.deletedOnce', '已删除「{title}」中的这一场', { title }),
        future: t('calendar.undo.deletedFuture', '已删除「{title}」这一场及以后的场次', { title }),
        series: t('calendar.undo.deletedSeries', '已删除整个系列「{title}」', { title })
      }

      const commit = async (): Promise<void> => {
        try {
          await mailApi.calendar.eventDelete({
            icalUid: occ.ical_uid,
            ...(scope ? { scope } : {}),
            ...(scope === 'this' || scope === 'future' ? { recurrenceId: originIso } : {})
          })
        } catch (err) {
          if (asWriteError(err).code !== 'E_NOT_FOUND') throw err
          // 服务端已经没有这场会，等于删成了；本地那一行要同步一轮才会清掉。
          await mailApi.calendar
            .syncTrigger({ full: true, calendarName: occ.calendar_name || undefined })
            .catch((syncErr: unknown) => console.error('[calendar] sync after delete', syncErr))
        }
        // 重拉失败、或别的时间窗口还留着旧缓存时，删掉的日程也不能再冒出来。
        const gone = new Set([hideId])
        qc.setQueriesData<CalendarEventOccurrence[]>({ queryKey: CALENDAR_EVENTS_KEY }, (rows) =>
          rows ? dropDeletedOccurrences(rows, gone) : rows
        )
        qc.setQueriesData<AgendaEntry[]>({ queryKey: qk.calendar.agenda() }, (rows) =>
          rows ? dropDeletedEntries(rows, gone) : rows
        )
        await Promise.all([
          qc.invalidateQueries({ queryKey: CALENDAR_EVENTS_KEY }),
          qc.invalidateQueries({ queryKey: qk.calendar.agenda() }),
          qc.invalidateQueries({ queryKey: qk.calendar.event() }),
          // 今日页页首的「下一个硬时间点」可能就是刚删掉的这一场。
          qc.invalidateQueries({ queryKey: qk.today.all() })
        ])
      }

      const start = (): ReturnType<typeof pushCalendarUndo> =>
        pushCalendarUndo({
          title: scope
            ? undoTitle[scope]
            : t('calendar.undo.deleted', '已删除「{title}」', { title }),
          subtitle: t('calendar.undo.deletedSubtitle', '{seconds} 秒后从 Exchange 日历删除', {
            seconds: CALENDAR_UNDO_MS / 1000
          }),
          hide: { scope: CALENDAR_HIDE_SCOPE, ids: [hideId] },
          onCommit: commit,
          onUndo: () => {
            onUndone?.()
            toastSuccess(t('calendar.undo.restored', '已撤销删除'))
          },
          onError: (error) =>
            toastCalendarFailure({
              title: t('calendar.undo.deleteFailed', '没能删除「{title}」：{cause}', {
                title,
                cause: calendarErrorText(error, t)
              }),
              error,
              t,
              // 重试不再给撤销窗口：用户已经等过一次，也明确点了重试。
              onRetry: () => void start().commitNow()
            })
        })
      start()
    },
    [t, mailApi, qc]
  )
}
