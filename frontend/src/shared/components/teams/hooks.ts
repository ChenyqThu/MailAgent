import { useEffect, useSyncExternalStore } from 'react'
import { useQuery, useQueryClient, type UseQueryResult } from '@tanstack/react-query'

import {
  getTeamsApi,
  getTeamsPreloadApi,
  type TeamsActivityState,
  type TeamsIpcStatus,
  type TeamsStatusResponse
} from '@shared/api/teams'
import { caps } from '@shared/lib/caps'
import { qk } from '@shared/lib/queryKeys'
import { selectRouteTarget, useTabWorkspace } from '@shared/state/tab-workspace'

/**
 * Pure Electron IPC status probe (ZERO network calls).
 * Subscribes to `teams:statusChanged` push events so enable/login/pause updates immediately.
 */
export function useTeamsIpcStatus(): UseQueryResult<TeamsIpcStatus, Error> {
  const qc = useQueryClient()
  const preload = getTeamsPreloadApi()

  useEffect(() => {
    if (!preload) return
    return preload.onStatusChanged((next) => {
      qc.setQueryData<TeamsIpcStatus>(qk.teams.ipcStatus(), next)
      void qc.invalidateQueries({ queryKey: qk.teams.status() })
    })
  }, [preload, qc])

  return useQuery({
    queryKey: qk.teams.ipcStatus(),
    queryFn: () => {
      if (!preload) throw new Error('Teams preload bridge unavailable')
      return preload.status()
    },
    enabled: preload !== null,
    staleTime: 15_000,
    retry: false
  })
}

/**
 * Opt-in gate evaluation for the `/teams` domain (Owner Decision D2).
 * Evaluates to `true` ONLY when Teams is explicitly enabled AND connected/configured.
 * When disabled or unconfigured: ZERO `/api/teams/*` network calls are triggered.
 */
export function useTeamsEnabled(): boolean {
  const preload = getTeamsPreloadApi()
  // Remote web build (envWrite=false) has no Electron IPC bridge, so only there
  // does it probe local serve-api /api/teams/status.
  const webMode = !caps.envWrite && preload === null

  const ipcQ = useTeamsIpcStatus()
  const webStatusQ = useQuery({
    queryKey: qk.teams.status(),
    queryFn: () => getTeamsApi().status(),
    enabled: webMode,
    staleTime: 30_000,
    retry: false
  })

  if (preload !== null) {
    const s = ipcQ.data
    return Boolean(s && s.enabled && (s.connected || s.hasSession))
  }

  if (webMode) {
    const s = webStatusQ.data
    return Boolean(s && s.enabled && (s.connected || s.account !== null))
  }

  return false
}

/**
 * Backend Teams status (`/api/teams/status`), gated by `enabled` option.
 * In Sidebar, pass `enabled: useTeamsEnabled()` so disabled/disconnected state makes 0 requests.
 * In Settings, pass `enabled: true` when user opens Teams settings to view/configure status.
 */
export function useTeamsStatus(opts?: {
  enabled?: boolean
  refetchIntervalMs?:
    | number
    | false
    | ((data: TeamsStatusResponse | undefined) => number | false)
}): UseQueryResult<TeamsStatusResponse, Error> {
  const enabled = opts?.enabled ?? false
  const intervalOpt = opts?.refetchIntervalMs ?? false
  return useQuery<TeamsStatusResponse>({
    queryKey: qk.teams.status(),
    queryFn: () => getTeamsApi().status(),
    enabled,
    staleTime: 15_000,
    refetchInterval:
      typeof intervalOpt === 'function' ? (query) => intervalOpt(query.state.data) : intervalOpt,
    refetchIntervalInBackground: false
  })
}

/** How often the open Teams page re-reads the local store (loopback SQLite, no Teams traffic). */
export const TEAMS_LOCAL_REFRESH_MS = 5_000

/** Half of the backend's expiry window (ACTIVITY_REPORT_TTL_MS), so one lost report is harmless. */
const ACTIVITY_HEARTBEAT_MS = 60_000

function subscribeVisibility(onChange: () => void): () => void {
  document.addEventListener('visibilitychange', onChange)
  return () => document.removeEventListener('visibilitychange', onChange)
}

export function usePageVisible(): boolean {
  return useSyncExternalStore(subscribeVisibility, () => !document.hidden)
}

/** Tells the backend what the user is looking at, so new messages arrive faster on the Teams page. */
export function useReportTeamsActivity(enabled: boolean): void {
  const visible = usePageVisible()
  const onTeamsPage = useTabWorkspace((s) => selectRouteTarget(s) === 'teams')
  const state: TeamsActivityState = !visible
    ? 'background'
    : onTeamsPage
      ? 'foreground_teams'
      : 'foreground_other'

  useEffect(() => {
    if (!enabled) return
    // Best effort: without a report the backend falls back to its background interval.
    const report = (): void => void getTeamsApi().reportActivity(state).catch(() => {})
    report()
    if (state === 'background') return
    const timer = window.setInterval(report, ACTIVITY_HEARTBEAT_MS)
    return () => window.clearInterval(timer)
  }, [enabled, state])
}
