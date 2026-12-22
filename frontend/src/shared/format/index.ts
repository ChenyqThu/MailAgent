// Intl wrapper. DESIGN.md §16.5: macOS local TZ for display, ISO8601 with
// offset on the wire. Relative-time threshold table per §16.5 sub-section.

export function formatDate(iso: string, locale: string = 'zh-CN'): string {
  return new Intl.DateTimeFormat(locale, {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit'
  }).format(new Date(iso))
}

export function formatRelativeTime(iso: string, locale: string = 'zh-CN'): string {
  const target = new Date(iso).getTime()
  const now = Date.now()
  const diffMs = target - now
  const absSec = Math.abs(diffMs) / 1000
  const rtf = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' })

  if (absSec < 60) return rtf.format(Math.round(diffMs / 1000), 'second')
  if (absSec < 3600) return rtf.format(Math.round(diffMs / 60000), 'minute')
  if (absSec < 86400) return rtf.format(Math.round(diffMs / 3600000), 'hour')
  // >24h → fall back to absolute date for clarity
  return formatDate(iso, locale)
}

/** 列表里的时间：一天内用相对时间；更早的今年只写月日，往年带上年份。 */
export function formatListTime(iso: string, locale: string = 'zh-CN'): string {
  const date = new Date(iso)
  if (Math.abs(date.getTime() - Date.now()) < 86_400_000) return formatRelativeTime(iso, locale)
  return new Intl.DateTimeFormat(locale, {
    year: date.getFullYear() === new Date().getFullYear() ? undefined : 'numeric',
    month: 'short',
    day: 'numeric'
  }).format(date)
}

export function formatFileSize(bytes: number, locale: string = 'zh-CN'): string {
  if (bytes < 1024) return `${bytes} B`
  const units = ['KB', 'MB', 'GB', 'TB']
  let value = bytes / 1024
  let i = 0
  while (value >= 1024 && i < units.length - 1) {
    value /= 1024
    i++
  }
  const fmt = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 })
  return `${fmt.format(value)} ${units[i]}`
}

/** 时长：zh「45秒」「3分钟12秒」、en「45s」「3m 12s」。单位跟随界面语言，不在代码里拼 s / m。
 *  `fractionDigits` 只作用于不满一分钟的情况（如耗时 1.2 秒）。 */
export function formatDuration(
  seconds: number,
  locale: string = 'zh-CN',
  fractionDigits: number = 0
): string {
  const unit = (n: number, u: 'minute' | 'second', digits = 0): string =>
    new Intl.NumberFormat(locale, {
      style: 'unit',
      unit: u,
      unitDisplay: 'narrow',
      maximumFractionDigits: digits
    }).format(n)
  if (Number(seconds.toFixed(fractionDigits)) < 60) return unit(seconds, 'second', fractionDigits)
  const total = Math.round(seconds)
  return new Intl.ListFormat(locale, { type: 'unit', style: 'narrow' }).format([
    unit(Math.floor(total / 60), 'minute'),
    unit(total % 60, 'second')
  ])
}
