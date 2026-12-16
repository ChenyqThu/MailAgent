import { useEffect } from 'react'
import { useQuery, useQueryClient, type UseQueryResult } from '@tanstack/react-query'

import {
  getTeamsApi,
  getTeamsPreloadApi,
  type TeamsIpcStatus,
  type TeamsStatusResponse
} from '@shared/api/teams'
import { caps } from '@shared/lib/caps'
import { qk } from '@shared/lib/queryKeys'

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
