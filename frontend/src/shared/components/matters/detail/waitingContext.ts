/**
 * `waiting_context` 是没有固定字段的 JSON 对象，只显示认识的两项：`note`（等待条和后端归一都写
 * 它）和 Agent 常写的 `who`。别的字段对用户没有意义，不显示，保存时原样留着。
 */
const WAITING_TEXT_KEYS = ['who', 'note'] as const

export function waitingContextText(value: Record<string, unknown> | null): string | null {
  if (value === null) return null
  const parts = WAITING_TEXT_KEYS.map((key) => value[key])
    .filter((raw) => typeof raw === 'string' || typeof raw === 'number')
    .map((raw) => String(raw).trim())
    .filter(Boolean)
  return parts.length > 0 ? parts.join(' · ') : null
}

export function withWaitingText(
  current: Record<string, unknown> | null,
  text: string
): Record<string, unknown> {
  const rest = Object.fromEntries(
    Object.entries(current ?? {}).filter(
      ([key]) => !(WAITING_TEXT_KEYS as readonly string[]).includes(key)
    )
  )
  return { ...rest, note: text }
}
