/** 今日页开头「看了多少」的句子 —— **纯模块**。 */

import type { TFunction } from 'i18next'

import type { AssistantActivityData } from '@shared/api/assistant'

const DAY_MS = 24 * 60 * 60 * 1000

export interface TodayLooked {
  sinceMs: number
  email: AssistantActivityData['looked']['email']
  teams: AssistantActivityData['looked']['teams']
}

export interface TodayMeetings {
  total: number
  left: number
}

/** 「昨天 18:00」「周五 18:00」。起点是上一个工作日的下班时刻。 */
function sinceText(sinceMs: number, todayStartMs: number, t: TFunction, locale: string): string {
  const time = new Date(sinceMs).toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' })
  if (sinceMs >= todayStartMs) return t('today.looked.today', { time })
  // 换令时那天不是 24 小时，按日历上的前一天算。
  const yesterday = new Date(todayStartMs - DAY_MS / 2)
  if (new Date(sinceMs).toDateString() === yesterday.toDateString()) {
    return t('today.looked.yesterday', { time })
  }
  const day = new Intl.DateTimeFormat(locale, { weekday: 'short' }).format(sinceMs)
  return t('today.looked.weekday', { day, time })
}

/** 「从昨天 18:00 起，看了 31 封邮件、9 个 Teams 会话和今天 4 场会」。数字为 0 的部分不写。
 *  meetings 为 null = 日历没读出来，不提会议。 */
export function lookedSentence(
  looked: TodayLooked,
  meetings: TodayMeetings | null,
  todayStartMs: number,
  t: TFunction,
  locale: string
): string {
  const since = sinceText(looked.sinceMs, todayStartMs, t, locale)
  const meet = meetings?.total ?? 0
  const messages = [
    ...(looked.email.seen > 0 ? [t('today.looked.emails', { count: looked.email.seen })] : []),
    ...(looked.teams.seen > 0 ? [t('today.looked.chats', { count: looked.teams.seen })] : [])
  ]
  if (messages.length === 0) {
    if (meetings === null) return t('today.looked.noMessages', { since })
    return meet > 0
      ? t('today.looked.onlyMeetings', { since, count: meet })
      : t('today.looked.nothing', { since })
  }
  const parts = meet > 0 ? [...messages, t('today.looked.meetings', { count: meet })] : messages
  return t('today.looked.sentence', {
    since,
    what: new Intl.ListFormat(locale, { type: 'conjunction' }).format(parts)
  })
}

/** 「看了什么」里的一行：多少件成了任务、多少件归进事项、其余不用管。 */
export function lookedLine({ seen, tasks, attached }: TodayLooked['email'], t: TFunction): string {
  if (seen === 0) return t('today.looked.none')
  const handled = tasks + attached
  if (handled === 0) return t('today.looked.allFine', { count: seen })
  return t('today.looked.split', { tasks, attached, rest: seen - handled })
}
