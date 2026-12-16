import { invalidateAccessToken } from '../auth/token-extractor'
import { createError, type BridgeError } from '../types/errors'
import { err, ok, type Result } from '../types/result'
import { assertAllowedCredentialHost, httpRequest } from '../utils/http'
import { requireGraphTokenAsync } from '../utils/auth-guards'

const SHAREPOINT_HOST = /\.sharepoint(?:-df|-mil)?\.(?:com|us|de|cn)$/

export function isSharePointUrl(url: string | undefined): url is string {
  if (!url) return false
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return false
  }
  return (
    parsed.protocol === 'https:' &&
    !parsed.username &&
    !parsed.password &&
    !parsed.port &&
    SHAREPOINT_HOST.test(parsed.hostname.toLowerCase())
  )
}

export function graphAuthError(
  error: BridgeError,
  token: string,
  subject: string
): BridgeError | null {
  if (error.code === 'AUTH_EXPIRED' || error.code === 'REAUTH_REQUIRED') {
    void invalidateAccessToken(token)
    return createError(
      'UPSTREAM_ERROR',
      'Microsoft Graph rejected its access token; it has been discarded.',
      { retryable: true }
    )
  }
  if (error.code === 'FORBIDDEN') {
    return createError('FORBIDDEN', `You do not have access to this ${subject}: ${error.message}`, {
      retryable: false
    })
  }
  return null
}

export async function resolveGraphDownloadUrl(
  url: string
): Promise<Result<{ downloadUrl: string; name: string; size?: number; mimeType?: string }, BridgeError>> {
  const allowed = assertAllowedCredentialHost(url)
  if (!allowed.ok) return allowed

  const tokenResult = await requireGraphTokenAsync()
  if (!tokenResult.ok) return tokenResult

  const driveItemUrl = url.startsWith('https://graph.microsoft.com/')
    ? url
    : `https://graph.microsoft.com/v1.0/shares/u!${Buffer.from(url).toString('base64url')}/driveItem`

  const params = new URLSearchParams({
    $select: 'name,size,file,currentUserRole,content.downloadUrl'
  })
  const meta = await httpRequest<{
    name?: string
    size?: number
    file?: { mimeType?: string }
    currentUserRole?: { blocksDownload?: boolean }
    '@microsoft.graph.downloadUrl'?: string
  }>(`${driveItemUrl}?${params.toString()}`, {
    method: 'GET',
    priority: 'P0_INTERACTIVE',
    headers: { Authorization: `Bearer ${tokenResult.value}`, Accept: 'application/json' }
  })
  if (!meta.ok) {
    const mapped = graphAuthError(meta.error, tokenResult.value, 'file')
    return err(mapped ?? meta.error)
  }

  const item = meta.value.data
  if (!item?.file) {
    return err(createError('INVALID_INPUT', 'This item is not a file'))
  }
  if (item.currentUserRole?.blocksDownload) {
    return err(createError('FORBIDDEN', 'The owner has blocked downloading this file'))
  }
  const downloadUrl = item['@microsoft.graph.downloadUrl']
  if (!isSharePointUrl(downloadUrl)) {
    return err(createError('UPSTREAM_ERROR', 'Graph did not return a valid SharePoint download URL'))
  }
  return ok({
    downloadUrl,
    name: item.name ?? '',
    size: item.size,
    mimeType: item.file.mimeType
  })
}
