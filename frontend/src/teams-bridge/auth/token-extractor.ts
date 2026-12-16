/**
 * Token extraction from MemorySessionCache (P0 #1, P0 #5, M0 S1).
 * Preserves per-service DISCOVER-REGION-GTM URLs (chatsvc vs csa vs middleTier)
 * and normalizes all user MRIs to bare lowercase form.
 */
import type {
  TeamsAccountSummary,
  TeamsBridgeCapabilities,
  TeamsSessionState,
  TeamsStorageOrigin
} from '@shared/teamsBridgeContract'

import { GRAPH_AUDIENCES, MRI_ORGID_PREFIX, MRI_TYPE_PREFIX, ORGID_PREFIX } from '../constants'
import type { MessageAuth, RegionConfig, UserProfile } from '../types/teams'
import { normalizeMri } from '../utils/parsers-identifiers'
import { decodeJwtPayload, parseJwtProfile } from '../utils/parsers-people'
import {
  getTeamsOrigin,
  readSessionState,
  readTokenCache,
  writeSessionState,
  writeTokenCache
} from './session-store'

export { decodeJwtPayload }

function getJwtExpiryMs(token: string): number | null {
  const payload = decodeJwtPayload(token)
  if (!payload?.exp || typeof payload.exp !== 'number') return null
  return payload.exp * 1000
}

function isJwtToken(value: unknown): value is string {
  return typeof value === 'string' && value.startsWith('ey')
}

function teamsLocalStorage(state?: TeamsSessionState | null): TeamsStorageOrigin['localStorage'] {
  const sessionState = state ?? readSessionState()
  if (!sessionState) return []
  return getTeamsOrigin(sessionState)?.localStorage ?? []
}

export interface ExtractedJwt {
  token: string
  expiryMs: number
  expiry: Date
}

function bestJwt(
  state: TeamsSessionState | undefined | null,
  match: (entry: Record<string, unknown>, payload: Record<string, unknown>) => boolean
): ExtractedJwt | null {
  let best: ExtractedJwt | null = null
  for (const item of teamsLocalStorage(state)) {
    try {
      const entry = JSON.parse(item.value) as Record<string, unknown>
      if (!isJwtToken(entry.secret)) continue
      const payload = decodeJwtPayload(entry.secret)
      if (!payload || typeof payload.exp !== 'number' || !match(entry, payload)) continue
      const expiryMs = payload.exp * 1000
      if (expiryMs <= Date.now()) continue
      if (!best || expiryMs > best.expiryMs) {
        best = { token: entry.secret, expiryMs, expiry: new Date(expiryMs) }
      }
    } catch {
      continue
    }
  }
  return best
}

export function extractSubstrateToken(state?: TeamsSessionState | null): ExtractedJwt | null {
  return bestJwt(
    state,
    (entry) => typeof entry.target === 'string' && entry.target.toLowerCase().includes('substratesearch')
  )
}

export function getValidSubstrateToken(): string | null {
  const cache = readTokenCache()
  if (cache?.substrateToken && cache.substrateTokenExpiry && cache.substrateTokenExpiry > Date.now()) {
    return cache.substrateToken
  }
  const extracted = extractSubstrateToken()
  if (!extracted) return null
  writeTokenCache({
    substrateToken: extracted.token,
    substrateTokenExpiry: extracted.expiryMs,
    extractedAt: Date.now()
  })
  return extracted.token
}

export function extractGraphToken(state?: TeamsSessionState | null): ExtractedJwt | null {
  return bestJwt(
    state,
    (entry, payload) =>
      entry.credentialType === 'AccessToken' &&
      (GRAPH_AUDIENCES as readonly string[]).includes(String(payload.aud))
  )
}

export function getValidGraphToken(): string | null {
  return extractGraphToken()?.token ?? null
}

export function extractSkypeSpacesToken(state?: TeamsSessionState | null): string | null {
  return (
    bestJwt(
      state,
      (entry) => typeof entry.target === 'string' && entry.target.includes('api.spaces.skype.com')
    )?.token ?? null
  )
}

export function extractSkypeSpacesTokenEntry(state?: TeamsSessionState | null): ExtractedJwt | null {
  return bestJwt(
    state,
    (entry) => typeof entry.target === 'string' && entry.target.includes('api.spaces.skype.com')
  )
}

export async function invalidateAccessToken(token: string): Promise<void> {
  const state = readSessionState()
  if (!state) return
  const origin = getTeamsOrigin(state)
  if (!origin) return
  origin.localStorage = origin.localStorage.filter((item) => {
    try {
      const parsed = JSON.parse(item.value) as { secret?: unknown }
      return parsed.secret !== token
    } catch {
      return true
    }
  })
  await writeSessionState(state)
}

/**
 * Extracts per-service region URLs from DISCOVER-REGION-GTM (M0 S1).
 * Preserves distinct regions across chatServiceAfd (chatsvc), chatSvcAggAfd (csa),
 * and middleTier (mt).
 */
export function extractRegionConfig(state?: TeamsSessionState | null): RegionConfig | null {
  for (const item of teamsLocalStorage(state)) {
    if (!item.name.includes('DISCOVER-REGION-GTM')) continue
    try {
      const data = JSON.parse(item.value) as {
        item?: {
          middleTier?: string
          chatServiceAfd?: string
          chatSvcAggAfd?: string
        }
      }
      const middleTierUrl = data.item?.middleTier ?? ''
      const chatServiceUrl = data.item?.chatServiceAfd ?? ''
      const csaServiceUrlRaw = data.item?.chatSvcAggAfd ?? ''
      if (!chatServiceUrl) continue

      let teamsBaseUrl = 'https://teams.microsoft.com'
      try {
        const parsed = new URL(chatServiceUrl)
        teamsBaseUrl = `${parsed.protocol}//${parsed.host}`
      } catch {
        /* use fallback */
      }

      const chatMatch = chatServiceUrl.match(/\/api\/chatsvc\/([a-z0-9-]+)$/i)
      if (!chatMatch) continue
      const region = chatMatch[1].toLowerCase()

      const csaServiceUrl = csaServiceUrlRaw || `${teamsBaseUrl}/api/csa/${region}`
      const csaMatch = csaServiceUrl.match(/\/api\/csa\/([a-z0-9-]+)$/i)
      const csaRegion = (csaMatch?.[1] ?? region).toLowerCase()

      let partition = ''
      let regionPartition = region
      let hasPartition = false
      if (middleTierUrl) {
        const partitionMatch = middleTierUrl.match(/\/api\/mt\/part\/([a-z]+)-(\d+)$/i)
        if (partitionMatch) {
          hasPartition = true
          partition = partitionMatch[2]
          regionPartition = `${partitionMatch[1].toLowerCase()}-${partition}`
        } else {
          const simpleMatch = middleTierUrl.match(/\/api\/mt\/([a-z0-9-]+)$/i)
          if (simpleMatch) {
            regionPartition = simpleMatch[1].toLowerCase()
          }
        }
      }

      return {
        region,
        csaRegion,
        partition,
        regionPartition,
        hasPartition,
        middleTierUrl,
        chatServiceUrl,
        csaServiceUrl,
        teamsBaseUrl
      }
    } catch {
      continue
    }
  }
  return null
}

function extractMriFromSkypeToken(token: string): string | null {
  const payload = decodeJwtPayload(token)
  if (typeof payload?.skypeid !== 'string') return null
  const skypeid = payload.skypeid
  if (skypeid.startsWith(MRI_TYPE_PREFIX)) return normalizeMri(skypeid)
  if (skypeid.startsWith(ORGID_PREFIX)) return normalizeMri(`${MRI_TYPE_PREFIX}${skypeid}`)
  return normalizeMri(skypeid)
}

function extractMriFromAuthToken(token: string): string | null {
  const payload = decodeJwtPayload(token)
  return typeof payload?.oid === 'string'
    ? normalizeMri(`${MRI_ORGID_PREFIX}${payload.oid}`)
    : null
}

export function extractMessageAuth(state?: TeamsSessionState | null): MessageAuth | null {
  const sessionState = state ?? readSessionState()
  if (!sessionState) return null
  const cookies = sessionState.cookies ?? []
  const teamsCookies = cookies.filter(
    (c) =>
      c.domain?.includes('teams.microsoft.com') ||
      c.domain?.includes('teams.cloud.microsoft') ||
      c.domain?.includes('asm.skype.com')
  )
  const skypeToken = teamsCookies.find((c) => c.name === 'skypetoken_asm')?.value ?? null
  const rawAuthToken = teamsCookies.find((c) => c.name === 'authtoken')?.value ?? null
  if (!skypeToken || !rawAuthToken) return null

  let authToken: string
  try {
    authToken = decodeURIComponent(rawAuthToken)
  } catch {
    authToken = rawAuthToken
  }
  if (authToken.startsWith('Bearer=')) {
    authToken = authToken.substring(7)
  }

  const userMri = extractMriFromSkypeToken(skypeToken) ?? extractMriFromAuthToken(authToken)
  if (!userMri) return null

  return { skypeToken, authToken, userMri }
}

export function getSkypeTokenExpiryMs(state?: TeamsSessionState | null): number | null {
  const sessionState = state ?? readSessionState()
  if (!sessionState) return null
  const skypeCookie = (sessionState.cookies ?? []).find(
    (c) =>
      c.name === 'skypetoken_asm' &&
      (c.domain?.includes('teams.microsoft.com') || c.domain?.includes('asm.skype.com'))
  )
  if (!skypeCookie) return null
  const jwtExp = getJwtExpiryMs(skypeCookie.value)
  if (jwtExp !== null) return jwtExp
  return typeof skypeCookie.expires === 'number' && skypeCookie.expires > 0
    ? skypeCookie.expires * 1000
    : null
}

export function extractCsaToken(state?: TeamsSessionState | null): string | null {
  const sessionState = state ?? readSessionState()
  if (!sessionState) return null
  for (const origin of sessionState.origins ?? []) {
    for (const item of origin.localStorage ?? []) {
      if (item.name.startsWith('tmp.')) continue
      if (!item.name.includes('chatsvcagg.teams.microsoft.com')) continue
      try {
        const entry = JSON.parse(item.value) as { secret?: unknown; expiresOn?: unknown }
        if (typeof entry.secret !== 'string' || !entry.secret) continue
        const expiryMs = getJwtExpiryMs(entry.secret) ?? Number(entry.expiresOn) * 1000
        if (expiryMs <= Date.now()) continue
        return entry.secret
      } catch {
        continue
      }
    }
  }
  return null
}

export function getUserProfile(state?: TeamsSessionState | null): UserProfile | null {
  for (const item of teamsLocalStorage(state)) {
    try {
      const entry = JSON.parse(item.value) as { secret?: unknown }
      if (!isJwtToken(entry.secret)) continue
      const payload = decodeJwtPayload(entry.secret)
      const profile = payload && parseJwtProfile(payload)
      if (profile) return profile
    } catch {
      continue
    }
  }
  return null
}

export function getUserDisplayName(state?: TeamsSessionState | null): string | null {
  for (const item of teamsLocalStorage(state)) {
    if (!item.value?.includes('displayName') && !item.value?.includes('givenName')) continue
    try {
      const entry = JSON.parse(item.value) as {
        displayName?: string
        name?: { displayName?: string }
      }
      if (entry.displayName) return entry.displayName
      if (entry.name?.displayName) return entry.name.displayName
    } catch {
      continue
    }
  }
  return getUserProfile(state)?.displayName ?? null
}

export function getAccountSummary(state?: TeamsSessionState | null): TeamsAccountSummary | null {
  const sessionState = state ?? readSessionState()
  if (!sessionState) return null
  const profile = getUserProfile(sessionState)
  const msgAuth = extractMessageAuth(sessionState)
  const regionCfg = extractRegionConfig(sessionState)
  const userMri = msgAuth?.userMri ?? (profile ? normalizeMri(profile.mri) : null)
  if (!profile && !userMri) return null
  return {
    tenantId: profile?.tenantId ?? null,
    userMri,
    email: profile?.email || null,
    displayName: getUserDisplayName(sessionState) ?? profile?.displayName ?? null,
    region: regionCfg?.region ?? null,
    teamsBaseUrl: regionCfg?.teamsBaseUrl ?? null
  }
}

export function getCapabilities(state?: TeamsSessionState | null): TeamsBridgeCapabilities {
  const sessionState = state ?? readSessionState()
  if (!sessionState) {
    return { messaging: false, calendar: false, substrate: false, graph: false }
  }
  const msgAuth = extractMessageAuth(sessionState)
  const skypeExp = getSkypeTokenExpiryMs(sessionState)
  const messaging = Boolean(msgAuth && (skypeExp === null || skypeExp > Date.now()))
  return {
    messaging,
    calendar: Boolean(messaging && extractSkypeSpacesToken(sessionState)),
    substrate: Boolean(extractSubstrateToken(sessionState)),
    graph: Boolean(extractGraphToken(sessionState))
  }
}
