// 日程落在哪几天。全天日程存的是 UTC 零点、结束不含当天，代表的是日期而不是时刻：按本地时区取
// 日期，美国会早一天开始，别的时区单日也会变成两天。所有视图、定位和表单都从这里取日期。

/** 某一刻属于哪一天（本地 00:00 的 Date）。全天日程取 UTC 日期，其余取本地日期。 */
export function eventDay(ms: number, isAllDay: boolean): Date {
  const d = new Date(ms)
  return isAllDay
    ? new Date(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate())
    : new Date(d.getFullYear(), d.getMonth(), d.getDate())
}

/** 覆盖的首日和末日（都含）。结束恰在零点的不占那一天；没有结束、零长或倒挂都只占首日。 */
export function eventDays(
  startIso: string,
  endIso: string | null,
  isAllDay: boolean
): { firstDay: Date; lastDay: Date } {
  const startMs = Date.parse(startIso)
  const endMs = endIso ? Date.parse(endIso) : startMs
  return {
    firstDay: eventDay(startMs, isAllDay),
    lastDay: eventDay(Math.max(endMs - 1, startMs), isAllDay)
  }
}

/** 排序、和现在比较用的起点：全天日程从本地当天 00:00 算起。 */
export function eventStartMs(startIso: string, isAllDay: boolean): number {
  const ms = Date.parse(startIso)
  return isAllDay ? eventDay(ms, true).getTime() : ms
}
