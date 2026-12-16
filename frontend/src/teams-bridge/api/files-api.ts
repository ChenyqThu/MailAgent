import { DEFAULT_FILES_PAGE_SIZE } from '../constants'
import { createError, type BridgeError } from '../types/errors'
import { err, ok, type Result } from '../types/result'
import { DEFAULT_SUBSTRATE_BASE_URL } from '../utils/api-config'
import {
  getTenantId,
  handleSubstrateError,
  requireMessageAuth,
  requireSubstrateTokenAsync
} from '../utils/auth-guards'
import { httpRequest } from '../utils/http'
import { extractObjectId } from '../utils/parsers-identifiers'

export async function getSharedFiles(
  conversationId: string,
  options: { pageSize?: number; skipToken?: string } = {}
): Promise<Result<Record<string, unknown>, BridgeError>> {
  const authResult = requireMessageAuth()
  if (!authResult.ok) return authResult
  const tokenResult = await requireSubstrateTokenAsync()
  if (!tokenResult.ok) return tokenResult

  const userId = extractObjectId(authResult.value.userMri)
  const tenantId = getTenantId()
  if (!userId || !tenantId) {
    return err(createError('AUTH_REQUIRED', 'Missing user or tenant ID for shared files lookup'))
  }

  const pageSize = options.pageSize ?? DEFAULT_FILES_PAGE_SIZE
  const userPrincipal = `OID:${userId}@${tenantId}`
  const params = new URLSearchParams()
  params.set('ThreadId', conversationId)
  params.set('ItemTypes', 'File')
  params.append('ItemTypes', 'Link')
  params.set('PageSize', String(pageSize))
  if (options.skipToken) params.set('$skiptoken', options.skipToken)

  const url = `${DEFAULT_SUBSTRATE_BASE_URL}/AllFiles/api/users('${encodeURIComponent(userPrincipal)}')/AllShared?${params.toString()}`
  const response = await httpRequest<Record<string, unknown>>(url, {
    method: 'GET',
    priority: 'P1_DELTA',
    headers: {
      Authorization: `Bearer ${tokenResult.value}`,
      Accept: 'application/json',
      'Content-Type': 'application/json'
    }
  })
  if (!response.ok) return handleSubstrateError(response)
  return ok(response.value.data)
}
