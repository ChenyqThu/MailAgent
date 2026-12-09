import { useEffect } from 'react'

export const PREWARM_DEBOUNCE_MS = 250
export const PREWARM_COOLDOWN_MS = 12_000

const lastWarmedAtByKey = new Map<string, number>()

export interface DraftPrewarmOptions {
  gatewayBaseUrl: string | null
  model: string | null
  hasDraftText: boolean
  disabled?: boolean
}

export function resetDraftPrewarmCacheForTests(): void {
  lastWarmedAtByKey.clear()
}

export function scheduleDraftPrewarm(
  opts: DraftPrewarmOptions,
  fetchImpl?: typeof fetch
): () => void {
  if (opts.disabled || opts.gatewayBaseUrl === null || !opts.hasDraftText) {
    return () => undefined
  }
  const cacheKey = `${opts.gatewayBaseUrl}::${opts.model ?? ''}`
  const lastWarmedAt = lastWarmedAtByKey.get(cacheKey)
  if (lastWarmedAt !== undefined && Date.now() - lastWarmedAt < PREWARM_COOLDOWN_MS) {
    return () => undefined
  }
  const timer: ReturnType<typeof setTimeout> = setTimeout(() => {
    const now = Date.now()
    const latestWarmedAt = lastWarmedAtByKey.get(cacheKey)
    if (latestWarmedAt !== undefined && now - latestWarmedAt < PREWARM_COOLDOWN_MS) {
      return
    }
    lastWarmedAtByKey.set(cacheKey, now)
    const runFetch = fetchImpl ?? globalThis.fetch
    if (typeof runFetch !== 'function') return
    void Promise.resolve()
      .then(() =>
        runFetch(`${opts.gatewayBaseUrl}/api/ai/prepare-draft`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ model: opts.model ?? null })
        })
      )
      .catch(() => undefined)
  }, PREWARM_DEBOUNCE_MS)

  return () => {
    clearTimeout(timer)
  }
}

export function useDraftPrewarm(opts: DraftPrewarmOptions): void {
  const { gatewayBaseUrl, model, hasDraftText, disabled } = opts
  useEffect(
    () => scheduleDraftPrewarm({ gatewayBaseUrl, model, hasDraftText, disabled }),
    [gatewayBaseUrl, model, hasDraftText, disabled]
  )
}
