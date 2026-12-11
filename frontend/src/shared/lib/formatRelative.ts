// 看板上的「多久以前」，文案在 core.json 的 `admin.timeAgo.*`。

/** 数字按 epoch 秒，字符串按 ISO 时间；没有值返回「—」，解析不了的原样返回。
 *  未来的时间（本机时钟比服务器慢）按 0 秒算。 */
export function formatRelative(
  value: string | number | null | undefined,
  t: (key: string, vars?: Record<string, unknown>) => string
): string {
  if (value == null) return '—'
  const ts = typeof value === 'number' ? value * 1000 : Date.parse(value)
  if (Number.isNaN(ts)) return String(value)
  const seconds = Math.max(0, Math.floor((Date.now() - ts) / 1000))
  if (seconds < 60) return t('admin.timeAgo.seconds', { n: seconds })
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return t('admin.timeAgo.minutes', { n: minutes })
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return t('admin.timeAgo.hours', { n: hours })
  return t('admin.timeAgo.days', { n: Math.floor(hours / 24) })
}
