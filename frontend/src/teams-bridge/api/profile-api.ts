import { createError, type BridgeError } from '../types/errors'
import { err, ok, type Result } from '../types/result'
import type { PriorityLane, UserShortProfile } from '../types/teams'
import { MT_API, getBridgeUserAgent, getSkypeAuthHeaders } from '../utils/api-config'
import { requireGraphTokenAsync, requireSkypeSpacesAuthWithConfig } from '../utils/auth-guards'
import { assertAllowedCredentialHost, httpRequest } from '../utils/http'
import { extractObjectId, normalizeMri } from '../utils/parsers-identifiers'

export const MAX_PROFILE_BATCH = 100

export async function resolveProfiles(
  mris: string[],
  priority: PriorityLane = 'P2_BACKFILL'
): Promise<Result<{ profiles: UserShortProfile[]; unresolved: number }, BridgeError>> {
  if (mris.length === 0) {
    return ok({ profiles: [], unresolved: 0 })
  }
  if (mris.length > MAX_PROFILE_BATCH) {
    return err(
      createError(
        'INVALID_INPUT',
        `At most ${MAX_PROFILE_BATCH} MRIs per batch (received ${mris.length})`
      )
    )
  }

  const authResult = requireSkypeSpacesAuthWithConfig()
  if (!authResult.ok) return authResult
  const { regionConfig } = authResult.value

  const normalizedInput = [...new Set(mris.map((m) => normalizeMri(m)).filter(Boolean))]
  const url = MT_API.fetchShortProfile(
    regionConfig.regionPartition,
    regionConfig.hasPartition,
    regionConfig.teamsBaseUrl
  )

  const buildHeaders = (): Record<string, string> => {
    const fresh = requireSkypeSpacesAuthWithConfig()
    if (!fresh.ok) return getSkypeAuthHeaders('', '', regionConfig.teamsBaseUrl)
    return getSkypeAuthHeaders(fresh.value.skypeToken, fresh.value.spacesToken, regionConfig.teamsBaseUrl)
  }

  const response = await httpRequest<{ value?: Array<Record<string, unknown>> }>(url, {
    method: 'POST',
    priority,
    headers: buildHeaders(),
    body: JSON.stringify(normalizedInput)
  })
  if (!response.ok) return response

  const rawProfiles = Array.isArray(response.value.data?.value) ? response.value.data.value : []
  const profiles: UserShortProfile[] = []
  for (const p of rawProfiles) {
    const rawMri = typeof p.mri === 'string' ? p.mri : ''
    const mri = normalizeMri(rawMri)
    if (!mri) continue
    profiles.push({
      mri,
      rawMri,
      displayName: typeof p.displayName === 'string' ? p.displayName : undefined,
      givenName: typeof p.givenName === 'string' ? p.givenName : undefined,
      surname: typeof p.surname === 'string' ? p.surname : undefined,
      email:
        typeof p.email === 'string'
          ? p.email
          : typeof p.userPrincipalName === 'string'
            ? p.userPrincipalName
            : undefined,
      jobTitle: typeof p.jobTitle === 'string' ? p.jobTitle : undefined,
      department: typeof p.department === 'string' ? p.department : undefined,
      companyName:
        typeof p.companyName === 'string'
          ? p.companyName
          : typeof p.tenantName === 'string'
            ? p.tenantName
            : undefined,
      userType: typeof p.userType === 'string' ? p.userType : undefined
    })
  }

  return ok({
    profiles,
    unresolved: Math.max(0, normalizedInput.length - profiles.length)
  })
}

export async function fetchUserAvatar(options: {
  mri: string
  email?: string
  displayName?: string
  priority?: PriorityLane
}): Promise<Result<{ body: Buffer; contentType: string }, BridgeError>> {
  const mri = normalizeMri(options.mri)
  if (!mri) {
    return err(createError('INVALID_INPUT', 'Valid user MRI is required'))
  }

  const priority = options.priority ?? 'P1_DELTA'
  const authResult = requireSkypeSpacesAuthWithConfig()
  if (authResult.ok) {
    const { regionConfig } = authResult.value
    const targetId = mri
    const url = MT_API.userProfilePicture(
      regionConfig.regionPartition,
      regionConfig.hasPartition,
      targetId,
      options.displayName,
      regionConfig.teamsBaseUrl
    )
    const allowed = assertAllowedCredentialHost(url)
    if (allowed.ok) {
      const buildHeaders = (): Record<string, string> => {
        const fresh = requireSkypeSpacesAuthWithConfig()
        const sk = fresh.ok ? fresh.value.skypeToken : ''
        const sp = fresh.ok ? fresh.value.spacesToken : ''
        return {
          ...getSkypeAuthHeaders(sk, sp, regionConfig.teamsBaseUrl),
          Accept: 'image/avif,image/webp,image/png,image/jpeg,image/*,*/*;q=0.8'
        }
      }
      const res = await httpRequest<Buffer>(url, {
        method: 'GET',
        priority,
        responseType: 'buffer',
        maxGetRetries: 0,
        headers: buildHeaders(),
        rebuildHeaders: buildHeaders
      })
      if (res.ok && res.value.data.length > 0) {
        const ct = (res.value.headers.get('content-type') || '').toLowerCase()
        if (ct.startsWith('image/')) {
          return ok({ body: res.value.data, contentType: ct.split(';')[0].trim() })
        }
      }
    }
  }

  // Fallback to Microsoft Graph 96x96 photo when Graph token is available
  const graphTarget = extractObjectId(mri) || options.email?.trim()
  if (graphTarget) {
    const graphToken = await requireGraphTokenAsync()
    if (graphToken.ok) {
      const graphUrl = `https://graph.microsoft.com/v1.0/users/${encodeURIComponent(graphTarget)}/photos/96x96/$value`
      const allowedGraph = assertAllowedCredentialHost(graphUrl)
      if (allowedGraph.ok) {
        const res = await httpRequest<Buffer>(graphUrl, {
          method: 'GET',
          priority,
          responseType: 'buffer',
          maxGetRetries: 0,
          headers: {
            'User-Agent': getBridgeUserAgent(),
            Authorization: `Bearer ${graphToken.value}`,
            Accept: 'image/*'
          }
        })
        if (res.ok && res.value.data.length > 0) {
          const ct = (res.value.headers.get('content-type') || 'image/jpeg').toLowerCase()
          if (ct.startsWith('image/')) {
            return ok({ body: res.value.data, contentType: ct.split(';')[0].trim() })
          }
        }
      }
    }
  }

  return err(createError('NOT_FOUND', 'User avatar not available', { retryable: false }))
}
