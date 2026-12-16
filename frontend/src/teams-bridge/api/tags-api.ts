import { createError, type BridgeError } from '../types/errors'
import { err, ok, type Result } from '../types/result'
import { TAGS_API, getSkypeAuthHeaders } from '../utils/api-config'
import { requireSkypeSpacesAuthWithConfig } from '../utils/auth-guards'
import { httpRequest } from '../utils/http'

export async function listTeamTags(teamId: string): Promise<
  Result<
    {
      count: number
      tags: Array<{ id: string; displayName: string; memberCount: number; tagType: string }>
    },
    BridgeError
  >
> {
  if (!teamId.trim()) {
    return err(createError('INVALID_INPUT', 'teamId is required'))
  }
  const authResult = requireSkypeSpacesAuthWithConfig()
  if (!authResult.ok) return authResult
  const { regionConfig } = authResult.value

  const url = TAGS_API.teamTags(
    regionConfig.regionPartition,
    regionConfig.hasPartition,
    teamId,
    regionConfig.teamsBaseUrl
  )
  const buildHeaders = (): Record<string, string> => {
    const fresh = requireSkypeSpacesAuthWithConfig()
    if (!fresh.ok) return getSkypeAuthHeaders('', '', regionConfig.teamsBaseUrl)
    return getSkypeAuthHeaders(
      fresh.value.skypeToken,
      fresh.value.spacesToken,
      regionConfig.teamsBaseUrl
    )
  }

  const response = await httpRequest<{ value?: Array<Record<string, unknown>> }>(url, {
    method: 'GET',
    priority: 'P1_DELTA',
    headers: buildHeaders(),
    rebuildHeaders: buildHeaders
  })
  if (!response.ok) return response

  const data = response.value.data
  const rawTags = Array.isArray(data) ? data : (data?.value ?? [])
  const tags = rawTags.map((tag) => ({
    id: String(tag.id || ''),
    displayName: String(tag.displayName || ''),
    memberCount: Number(tag.memberCount || 0),
    tagType: String(tag.tagType || 'standard')
  }))
  return ok({ count: tags.length, tags })
}
