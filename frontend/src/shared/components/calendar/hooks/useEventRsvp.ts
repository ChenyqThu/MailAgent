// 回复会议邀请：点了界面立即换成新状态，撤销窗口结束才把回复发给组织者。详情抽屉和邮件里的
// 邀请卡共用。
//
// 同一个对象在窗口内改主意，只发最后一次：前一个待发的回复静默取消，不再弹提示。

import { useCallback } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import { useMailApi } from '@shared/hooks/useMailApi'
import { qk } from '@shared/lib/queryKeys'
import { useCalendarReplies, type CalendarReply } from '@shared/state/calendar-replies'
import { CALENDAR_UNDO_MS, pushCalendarUndo } from '@shared/state/calendar-undo'
import { toastSuccess } from '@shared/state/toast'
import type { CalendarEventSource, RsvpResponse } from '@shared/api/types'

import { calendarErrorText, toastCalendarFailure } from '../lib/calendarErrorText'
import { pendingReplyStatus } from '../lib/pendingWrites'

export type RsvpScope = 'this' | 'series'

export interface RsvpTarget {
  uid: string
  title: string
  source?: CalendarEventSource
  /** null = 非周期日程，不分范围。 */
  scope: RsvpScope | null
  /** 选中那一场的原始起点，scope 为 'this' 时必填。 */
  originIso: string | null
  /** 这一场现在的回复状态。 */
  serverStatus: string
}

const STATUS: Record<RsvpResponse, CalendarReply['status']> = {
  accept: 'ACCEPTED',
  tentative: 'TENTATIVE',
  decline: 'DECLINED'
}

/** 还在撤销窗口里的回复。`before` 是第一次点击之前的状态，中途改口也一直带着。 */
const waiting = new Set<{
  uid: string
  originMs: number | null
  before: string
  cancel: () => void
}>()

/** Test escape。 */
export function __resetPendingRsvps(): void {
  waiting.clear()
  useCalendarReplies.setState({ replies: [] })
}

export function useEventRsvp(): (target: RsvpTarget, response: RsvpResponse) => void {
  const { t } = useTranslation()
  const mailApi = useMailApi()
  const qc = useQueryClient()

  return useCallback(
    (target, response) => {
      const { uid, scope, originIso } = target
      const status = STATUS[response]
      const originMs = scope === 'this' && originIso ? Date.parse(originIso) : null
      const title = (target.title || t('calendar.shared.untitled', '未命名事件')).slice(0, 30)
      const { replies } = useCalendarReplies.getState()
      const current =
        pendingReplyStatus(replies, uid, originIso) ?? target.serverStatus.toUpperCase()

      // 单场和非周期日程的按钮状态就是回复对象的状态，再点一次已选中的没有新东西可发。整个系列
      // 不同：按钮显示的是这一场，别的场次可能不一样。
      if (scope !== 'series' && current === status) return
      const last = replies.findLast((r) => r.uid === uid)
      if (scope === 'series' && last?.originMs === null && last.status === status) return

      let before = current
      let replaced = false
      for (const entry of [...waiting]) {
        if (entry.uid !== uid || (originMs !== null && entry.originMs !== originMs)) continue
        if (entry.originMs === originMs) {
          before = entry.before
          replaced = true
        }
        entry.cancel()
      }
      // 又点回了原来的状态，等于撤销。
      if (replaced && scope !== 'series' && before === status) {
        toastSuccess(t('calendar.undo.rsvpReverted', '已撤销回复，没有发给组织者'))
        return
      }

      const doneTitle = {
        accept: t('calendar.drawer.rsvp.toastAccepted', '已接受邀请，回复已发给组织者'),
        tentative: t('calendar.drawer.rsvp.toastTentative', '已暂定，回复已发给组织者'),
        decline: t('calendar.drawer.rsvp.toastDeclined', '已拒绝邀请，回复已发给组织者')
      }[response]
      const stateLabel = {
        accept: t('calendar.drawer.resp.accepted', '已接受'),
        tentative: t('calendar.drawer.resp.tentative', '暂定'),
        decline: t('calendar.drawer.resp.declined', '已拒绝')
      }[response]
      const undoTitle =
        scope === 'this'
          ? t('calendar.undo.rsvpOnce', '{state}「{title}」（仅这一场）', {
              state: stateLabel,
              title
            })
          : scope === 'series'
            ? t('calendar.undo.rsvpSeries', '{state}「{title}」（整个系列）', {
                state: stateLabel,
                title
              })
            : t('calendar.undo.rsvp', '{state}「{title}」', { state: stateLabel, title })

      const start = (): ReturnType<typeof pushCalendarUndo> => {
        const replyId = useCalendarReplies.getState().add({ uid, originMs, status })
        let silent = false
        const entry = {
          uid,
          originMs,
          before,
          cancel: () => {
            silent = true
            handle.undo()
          }
        }
        const settle = (): void => void waiting.delete(entry)
        const handle = pushCalendarUndo({
          title: undoTitle,
          subtitle: t('calendar.undo.rsvpSubtitle', '{seconds} 秒后把回复发给组织者', {
            seconds: CALENDAR_UNDO_MS / 1000
          }),
          onCommit: async () => {
            settle()
            await mailApi.calendar.eventRsvp({
              icalUid: uid,
              response,
              scope: scope ?? 'series',
              recurrenceId: scope === 'this' ? originIso : undefined,
              source: target.source
            })
            useCalendarReplies.getState().expire(replyId)
            toastSuccess(doneTitle)
            void qc.invalidateQueries({ queryKey: qk.calendar.events() })
            void qc.invalidateQueries({ queryKey: qk.calendar.event() })
            // 邀请卡的数据按邮件 id 分开缓存，这里按前缀一起失效。
            void qc.invalidateQueries({ queryKey: qk.calendar.emailLinks() })
          },
          onUndo: () => {
            settle()
            useCalendarReplies.getState().remove(replyId)
            if (!silent) {
              toastSuccess(t('calendar.undo.rsvpReverted', '已撤销回复，没有发给组织者'))
            }
          },
          onError: (error) => {
            useCalendarReplies.getState().remove(replyId)
            toastCalendarFailure({
              title: t('calendar.drawer.rsvp.toastErr', '没能把回复发给组织者：{cause}', {
                cause: calendarErrorText(error, t)
              }),
              detail: undoTitle,
              error,
              t,
              onRetry: () => {
                // 失败之后又点过别的回复、还没发出：以这次重试为准。
                for (const other of [...waiting]) {
                  if (other.uid === uid && other.originMs === originMs) other.cancel()
                }
                void start().commitNow()
              }
            })
          }
        })
        waiting.add(entry)
        return handle
      }
      start()
    },
    [t, mailApi, qc]
  )
}
