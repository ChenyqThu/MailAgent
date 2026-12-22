/** 放到什么时候：今天的只写几点，别的日子带上日期。 */
export function laterUntilText(until: number, now: number, locale: string): string {
  const date = new Date(until)
  const time = { hour: '2-digit', minute: '2-digit' } as const
  return date.toDateString() === new Date(now).toDateString()
    ? date.toLocaleTimeString(locale, time)
    : date.toLocaleString(locale, { month: 'numeric', day: 'numeric', ...time })
}
