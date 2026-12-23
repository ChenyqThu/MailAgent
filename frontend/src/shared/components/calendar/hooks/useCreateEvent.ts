// 没有与会者的新建：直接写进自己的日历。完整表单和拖动新建的小卡片共用。
// 带与会者的新建一写进去 Exchange 就发邀请，要先给撤销窗口，走 EventFormModal 的 scheduleCreate。

import { useMutation, useQueryClient, type UseMutationResult } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import { useMailApi } from '@shared/hooks/useMailApi'
import { asWriteError } from '@shared/lib/ipcErrors'
import { qk } from '@shared/lib/queryKeys'
import { usePendingCalendarCreates } from '@shared/state/calendar-pending-creates'
import { toastSuccess } from '@shared/state/toast'

import { calendarErrorText, toastCalendarFailure } from '../lib/calendarErrorText'
import type { EventFormDraft } from '../lib/eventFormDrafts'
import { createOptsOf } from '../lib/eventFormValues'

import { syncQuietly } from './syncQuietly'
import { CALENDAR_EVENTS_KEY } from './useCalendarEvents'

export function useCreateEvent(
  onCreated: () => void
): UseMutationResult<{ calendar_name?: string } | undefined, unknown, EventFormDraft> {
  const { t } = useTranslation()
  const mailApi = useMailApi()
  const qc = useQueryClient()

  return useMutation({
    mutationFn: async (values: EventFormDraft) =>
      (await mailApi.calendar.eventCreate(createOptsOf(values))) as
        | { calendar_name?: string }
        | undefined,
    onSuccess: (saved, values) => {
      const opts = createOptsOf(values)
      // 同步回来要几秒，这段时间日历先按填的内容显示它。
      const pending = usePendingCalendarCreates.getState()
      pending.expire(
        pending.add({
          title: opts.summary,
          startIso: opts.startIso,
          endIso: opts.endIso,
          allDay: values.isAllDay,
          calendarName: opts.calendarName
        })
      )
      toastSuccess(
        t('calendar.form.toastCreated', '已创建「{title}」', {
          title: values.summary.trim().slice(0, 30)
        }),
        t('calendar.shared.syncing', '同步中')
      )
      void qc.invalidateQueries({ queryKey: CALENDAR_EVENTS_KEY })
      void qc.invalidateQueries({ queryKey: qk.calendar.event() })
      void syncQuietly(mailApi, qc, saved?.calendar_name ?? opts.calendarName)
      onCreated()
    },
    // 失败时填的内容都还在，再点一次就是重试，提示里不另给按钮。
    onError: (error, values) => {
      // 没等到回应的写入可能已经生效，再做一次会多出一份，要先提醒去看日历。
      const maybeApplied = asWriteError(error).code === 'E_CALDAV'
      // 同步一次，用户去看的才是最新的日历。
      if (maybeApplied) void syncQuietly(mailApi, qc, values.calendarName || undefined)
      toastCalendarFailure({
        title: t('calendar.form.toastErrCreate', '没能创建「{title}」：{cause}', {
          title: values.summary.trim().slice(0, 30),
          cause: calendarErrorText(error, t)
        }),
        detail: maybeApplied
          ? t(
              'calendar.form.createCheckFirst',
              '再点「创建」之前，先看看日历里是不是已经有这场日程，免得建出两份。'
            )
          : undefined,
        error,
        t
      })
    }
  })
}
