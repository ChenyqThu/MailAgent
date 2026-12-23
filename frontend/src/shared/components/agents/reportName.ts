import type { TFunction } from 'i18next'

import type { ReportListItem } from '@shared/api/types'
import { dayText, shortTime } from '@shared/components/calendar/lib/format'
import { weekdayLong } from '@shared/components/calendar/lib/weekdays'
import { formatDate } from '@shared/format'

/** 列表行和详情标题同款：自定义报告用它自己的标题，按周期生成的写「3 月 18 日日报」。 */
export function reportNameOf(
  item: ReportListItem,
  agentNames: Readonly<Record<string, string>>,
  t: TFunction
): string {
  if (item.cadence === 'custom') {
    return item.headline?.trim() || (agentNames[item.agent_id] ?? item.agent_id)
  }
  // 'YYYY-MM-DD' 直接交给 Date 会按 UTC 解析，西半球时区里早一天。
  const [y, m, d] = item.report_date.split('-').map(Number)
  const date = new Date(y!, m! - 1, d)
  if (Number.isNaN(date.getTime())) {
    return `${t(`agents.cadence.${item.cadence}`)} ${item.report_date}`
  }
  if (item.cadence === 'monthly') {
    const key = y === new Date().getFullYear() ? 'monthly' : 'monthlyWithYear'
    return t(`agents.reports.name.${key}`, { year: y, month: t(`calendar.month.${m}`) })
  }
  return t(`agents.reports.name.${item.cadence}`, { day: dayText(t, date) })
}

/** 执行记录里的报告：写它的概括，还没有概括时写是哪一天的。 */
export function reportRecordTitle(item: ReportListItem, t: TFunction): string {
  const headline = item.headline?.trim()
  if (headline) return headline
  return item.cadence === 'custom' ? item.report_date : reportNameOf(item, {}, t)
}

/** 「今天 08:31」「昨天」「周五」「3 月 16 日」；认不出的时间原样返回。 */
export function reportTimeText(value: string | number, t: TFunction): string {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return String(value)
  const midnight = (at: Date): number =>
    new Date(at.getFullYear(), at.getMonth(), at.getDate()).getTime()
  const days = Math.round((midnight(new Date()) - midnight(date)) / 86_400_000)
  if (days === 0) return t('agents.reports.today', { time: shortTime(date.toISOString()) })
  if (days === 1) return t('agents.reports.yesterday')
  if (days > 1 && days < 7) return weekdayLong(t, date.getDay())
  return dayText(t, date)
}

/** 悬停时看的完整时间；认不出的时间原样返回。 */
export function reportFullTime(value: string | number, locale: string): string {
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? String(value) : formatDate(date.toISOString(), locale)
}
