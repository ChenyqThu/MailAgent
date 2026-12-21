// 在场感知：本机只算出一个枚举值（在桌前、离开），交给本机后端。
// 不读也不传前台应用名、窗口标题、键鼠内容；上报请求体整个只有 `{state}`。

import { powerMonitor } from 'electron'

import { getLocalApiToken, LOCAL_TOKEN_HEADER } from './local_token'

export type PresenceState = 'at_desk' | 'away'
export type IdleState = 'active' | 'idle' | 'locked' | 'unknown'

export const AWAY_IDLE_SECONDS = 300
export const IDLE_CHECK_INTERVAL_MS = 30_000
export const HEARTBEAT_INTERVAL_MS = 60_000

export function derivePresence(idleState: IdleState, suspended: boolean): PresenceState | null {
  if (suspended) return 'away'
  if (idleState === 'locked' || idleState === 'idle') return 'away'
  if (idleState === 'active') return 'at_desk'
  return null
}

export interface AssistantSettingsSlice {
  presence_enabled?: boolean
  global_shortcuts_enabled?: boolean
}

type FetchLike = (url: string, init?: RequestInit) => Promise<Response>

/** 读不到（后端没起来、返回非 2xx、形状不对）时返回 null，由调用方按缺省值运行。 */
export async function fetchAssistantSettings(
  apiPort: number,
  fetchImpl: FetchLike = fetch
): Promise<AssistantSettingsSlice | null> {
  try {
    const res = await fetchImpl(`http://127.0.0.1:${apiPort}/api/assistant/settings`, {
      headers: { [LOCAL_TOKEN_HEADER]: getLocalApiToken() }
    })
    if (!res.ok) return null
    const json = (await res.json()) as { data?: unknown } | null
    const body = (json && typeof json === 'object' && 'data' in json ? json.data : json) as Record<
      string,
      unknown
    > | null
    if (!body || typeof body !== 'object') return null
    const out: AssistantSettingsSlice = {}
    if (typeof body.presence_enabled === 'boolean') out.presence_enabled = body.presence_enabled
    if (typeof body.global_shortcuts_enabled === 'boolean') {
      out.global_shortcuts_enabled = body.global_shortcuts_enabled
    }
    return out
  } catch {
    return null
  }
}

/** `assistant.changed` 且 scope 为 settings。 */
export function isAssistantSettingsEvent(payload: unknown): boolean {
  if (!payload || typeof payload !== 'object') return false
  const p = payload as { event_type?: unknown; data?: { scope?: unknown } | null }
  return p.event_type === 'assistant.changed' && p.data?.scope === 'settings'
}

export interface RegisterPresenceOptions {
  resolveApiPort: () => number
  onSseEvent?: (listener: (payload: unknown) => void) => () => void
  fetchImpl?: FetchLike
}

export function registerPresence(opts: RegisterPresenceOptions): () => void {
  const fetchImpl = opts.fetchImpl ?? fetch
  let enabled = true
  let suspended = false
  // 锁屏事件到达时 getSystemIdleState 可能还报 active，所以另记一个标志。
  let screenLocked = false
  let lastReported: PresenceState | null = null
  let stopped = false

  const post = async (state: PresenceState): Promise<void> => {
    try {
      await fetchImpl(`http://127.0.0.1:${opts.resolveApiPort()}/api/assistant/presence`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', [LOCAL_TOKEN_HEADER]: getLocalApiToken() },
        body: JSON.stringify({ state })
      })
    } catch {
      // 失败不重试，等下一次
    }
  }

  const evaluate = (force: boolean): void => {
    if (stopped || !enabled) return
    const state = derivePresence(
      powerMonitor.getSystemIdleState(AWAY_IDLE_SECONDS),
      suspended || screenLocked
    )
    if (state === null) return
    if (!force && state === lastReported) return
    lastReported = state
    void post(state)
  }

  const refreshSettings = async (): Promise<void> => {
    const next = await fetchAssistantSettings(opts.resolveApiPort(), fetchImpl)
    if (stopped || next === null) return
    const nextEnabled = next.presence_enabled !== false
    if (nextEnabled === enabled) return
    enabled = nextEnabled
    lastReported = null
    if (enabled) evaluate(true)
  }

  const onLock = (): void => {
    screenLocked = true
    evaluate(false)
  }
  const onUnlock = (): void => {
    screenLocked = false
    evaluate(false)
  }
  const onSuspend = (): void => {
    suspended = true
    evaluate(false)
  }
  const onResume = (): void => {
    suspended = false
    evaluate(false)
  }
  powerMonitor.on('lock-screen', onLock)
  powerMonitor.on('unlock-screen', onUnlock)
  powerMonitor.on('suspend', onSuspend)
  powerMonitor.on('resume', onResume)

  const idleTimer = setInterval(() => evaluate(false), IDLE_CHECK_INTERVAL_MS)
  const heartbeatTimer = setInterval((): void => {
    void refreshSettings().then(() => evaluate(true))
  }, HEARTBEAT_INTERVAL_MS)
  idleTimer.unref?.()
  heartbeatTimer.unref?.()

  const unsubSse = opts.onSseEvent?.((payload): void => {
    if (isAssistantSettingsEvent(payload)) void refreshSettings()
  })

  void refreshSettings().then(() => evaluate(false))

  return (): void => {
    stopped = true
    clearInterval(idleTimer)
    clearInterval(heartbeatTimer)
    unsubSse?.()
    powerMonitor.removeListener('lock-screen', onLock)
    powerMonitor.removeListener('unlock-screen', onUnlock)
    powerMonitor.removeListener('suspend', onSuspend)
    powerMonitor.removeListener('resume', onResume)
  }
}
