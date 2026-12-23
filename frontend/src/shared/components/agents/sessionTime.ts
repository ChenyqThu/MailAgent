import type { TFunction } from 'i18next'

import { shortTime } from '@shared/components/calendar/lib/format'

import { reportTimeText } from './reportName'

/** 「14:55」「昨天」「周五」「12 月 11 日」。 */
export function sessionTimeText(ms: number, t: TFunction): string {
  const date = new Date(ms)
  return date.toDateString() === new Date().toDateString()
    ? shortTime(date.toISOString())
    : reportTimeText(ms, t)
}
