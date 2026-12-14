// Lane C (#5) — 拖拽落手之后的提交链，一条路走到底:
//
//   落手 → 本地乐观 override → pushCalendarUndo (延迟提交, 撤销窗口 CALENDAR_UNDO_MS)
//        → 窗口结束才真发 PATCH /calendar/events/{uid}
//        → 撤销 = 还原 override, 请求从未发出
//        → PATCH 失败 = 还原 override (块弹回) + 失败提示带「重试」
//
// 提交写在延迟提交的闭包里, 不用 useMutation: 撤销窗口内用户完全可能切视图或离开日历。
//
// 周期实例恒走「改这一次」(detached override, recurrenceId = 该次原始 dtstart):
// 拖一个块改掉整条系列不是拖拽该有的语义, 「改整系列 / 改未来」留在编辑弹窗。

import { useCallback } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import { useMailApi } from '@shared/hooks/useMailApi'
import { qk } from '@shared/lib/queryKeys'
import { CALENDAR_UNDO_MS, pushCalendarUndo } from '@shared/state/calendar-undo'
import {
  dropOverrideAtStart,
  useCalendarTimeOverrides,
  type CalendarTimeOverride
} from '@shared/state/calendar-time-override'
import { toastSuccess } from '@shared/state/toast'
import type { CalendarEventOccurrence, EventUpdateOpts } from '@shared/api/types'

import type { EventRescheduleInput } from '../EventBlock'
import { calendarErrorText, toastCalendarFailure } from '../lib/calendarErrorText'
import { isSameDay, timeRangeText } from '../lib/format'
import { isSeriesMember, occurrenceKey, occurrenceOriginIso } from '../lib/occurrence-key'

import { syncQuietly } from './syncQuietly'
import { CALENDAR_EVENTS_KEY } from './useCalendarEvents'

/** 还没发出的改期在 deferCommit 里登记的 scope，id 是 occurrenceKey。没有列表按它隐藏，只给
 *  `commitDeferredFor` 找人用：编辑同一场之前要先把改期发出去。 */
export const RESCHEDULE_PENDING_SCOPE = 'calendar-reschedule'

/** 已经撤销或失败的改期，值是它之前的样子。同一块连拖两次时，后一次要退回的「之前」可能正是
 *  已经作废的前一次，顺着往回找到还算数的那一个。 */
const voided = new WeakMap<CalendarTimeOverride, CalendarTimeOverride | undefined>()

export function useEventReschedule(): (
  occ: CalendarEventOccurrence,
  next: EventRescheduleInput
) => void {
  const { t } = useTranslation()
  const mailApi = useMailApi()
  const qc = useQueryClient()

  return useCallback(
    (occ: CalendarEventOccurrence, next: EventRescheduleInput): void => {
      // key 取**原始** occurrence: 连拖两次时覆盖同一条 override, 且周期实例的
      // recurrenceId 仍是它真正的原始 dtstart (override 后的时间不是系列成员)。
      const key = occurrenceKey(occ)
      const store = useCalendarTimeOverrides.getState
      const recurring = isSeriesMember(occ)
      const opts: EventUpdateOpts = {
        icalUid: occ.ical_uid,
        startIso: next.startIso,
        endIso: next.endIso,
        ...(recurring ? { recurrenceId: occurrenceOriginIso(occ) } : {})
      }

      const title = (occ.summary || t('calendar.shared.untitled', '未命名日程')).slice(0, 30)
      const undoTitle =
        next.mode === 'resize'
          ? recurring
            ? t('calendar.undo.resizedOnce', '已调整「{title}」时长（仅这一场）', { title })
            : t('calendar.undo.resized', '已调整「{title}」时长', { title })
          : recurring
            ? t('calendar.undo.rescheduledOnce', '已改期「{title}」（仅这一场）', { title })
            : t('calendar.undo.rescheduled', '已改期「{title}」', { title })

      const start = (): ReturnType<typeof pushCalendarUndo> => {
        // 之前编辑过标题、或刚拖过一次时, 撤销和失败只退回到那时的样子。
        const previous = store().overrides[key]
        const ours = { ...previous, startIso: next.startIso, endIso: next.endIso }
        const restore = (): void => {
          voided.set(ours, previous)
          if (store().overrides[key] !== ours) return
          let back: CalendarTimeOverride | undefined = previous
          while (back && voided.has(back)) back = voided.get(back)
          if (back) store().set(key, back)
          else store().clear(key)
        }
        if (!occ.is_recurrence_instance) dropOverrideAtStart(occ.id, next.startIso)
        store().set(key, ours)

        return pushCalendarUndo({
          title: undoTitle,
          subtitle: t(
            'calendar.undo.rescheduledSubtitle',
            '{range} · {seconds} 秒后同步到 Exchange',
            {
              range: timeRangeText(
                next.startIso,
                next.endIso,
                !isSameDay(new Date(next.startIso), new Date(occ.occurrence_start_iso)),
                t
              ),
              seconds: CALENDAR_UNDO_MS / 1000
            }
          ),
          hide: { scope: RESCHEDULE_PENDING_SCOPE, ids: [key] },
          onCommit: async () => {
            // 悬停会暂停撤销窗口, 可能把它拉得比 override 的有效期还长: 真正提交时重新计时,
            // 让 override 盖住之后的本地回填。同一块又被拖过 (override 已是更新的值) 时不动它。
            const current = store().overrides[key]
            if (!current || current === ours) store().set(key, ours)
            await mailApi.calendar.eventUpdate(opts)
            // override 有意**不在这里清**: PATCH 只写 CalDAV, 本地行要等下一轮同步才变, 立刻清
            // 会让块弹回旧位、几十秒后再跳到新位 (见 calendar-time-override 文件头)。
            void qc.invalidateQueries({ queryKey: CALENDAR_EVENTS_KEY })
            void qc.invalidateQueries({ queryKey: qk.calendar.event() })
            void syncQuietly(mailApi, qc, occ.calendar_name || undefined)
          },
          onUndo: () => {
            restore()
            toastSuccess(t('calendar.undo.rescheduleReverted', '已撤销改期，时间已恢复'))
          },
          onError: (error) => {
            restore()
            toastCalendarFailure({
              title: t('calendar.undo.rescheduleFailed', '没能改期「{title}」，已恢复原时间', {
                title
              }),
              detail: calendarErrorText(error, t),
              error,
              t,
              onRetry: () => void start().commitNow()
            })
          }
        })
      }
      start()
    },
    [t, mailApi, qc]
  )
}
