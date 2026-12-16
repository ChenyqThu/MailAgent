import { isIP } from 'node:net'

import { invalidateAccessToken } from '../auth/token-extractor'
import { DOWNLOAD_INACTIVITY_TIMEOUT_MS } from '../constants'
import { classifyHttpError, createError, type BridgeError } from '../types/errors'
import { err, ok, type Result } from '../types/result'
import type { PriorityLane } from '../types/teams'
import { assertAllowedCredentialHost, getScheduler, httpRequest } from '../utils/http'
import { requireGraphTokenAsync } from '../utils/auth-guards'

const SHAREPOINT_HOST = /\.sharepoint(?:-df|-mil)?\.(?:com|us|de|cn)$/
export const GRAPH_DOWNLOAD_MAX_BYTES = 15 * 1024 * 1024
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308])
const MAX_DOWNLOAD_REDIRECTS = 2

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

export interface GraphDownloadOptions {
  shareUrl?: string
  siteId?: string
  driveId?: string
  itemId?: string
  maxBytes?: number
  priority?: PriorityLane
  timeoutMs?: number
}

export interface GraphDownloadResult {
  body: Buffer
  contentType: string
  size: number
}

export interface GraphDownloadError extends BridgeError {
  httpStatus?: number
}

/**
 * Validates a Graph 3xx `@microsoft.graph.downloadUrl` / SharePoint CDN redirect target.
 * Rejects non-HTTPS, userinfo, loopback/local hostnames, and all IP literals (public or private).
 */
export function assertSafeDownloadRedirectUrl(rawUrl: string): Result<URL, BridgeError> {
  let parsed: URL
  try {
    parsed = new URL(rawUrl)
  } catch {
    return err(createError('HOST_NOT_ALLOWED', 'Invalid redirect URL', { retryable: false }))
  }

  if (parsed.protocol !== 'https:') {
    return err(
      createError(
        'HOST_NOT_ALLOWED',
        `Non-HTTPS redirect scheme "${parsed.protocol}" rejected`,
        { retryable: false }
      )
    )
  }

  if (parsed.username !== '' || parsed.password !== '') {
    return err(
      createError('HOST_NOT_ALLOWED', 'Redirect URL userinfo rejected', { retryable: false })
    )
  }

  const rawHost = parsed.hostname.toLowerCase()
  const bareHost = rawHost.startsWith('[') && rawHost.endsWith(']') ? rawHost.slice(1, -1) : rawHost
  if (!bareHost || isIP(bareHost) !== 0) {
    return err(
      createError('HOST_NOT_ALLOWED', `IP literal redirect host "${bareHost}" rejected`, {
        retryable: false
      })
    )
  }

  if (
    bareHost === 'localhost' ||
    bareHost.endsWith('.localhost') ||
    bareHost.endsWith('.local') ||
    bareHost.endsWith('.internal') ||
    bareHost.endsWith('.arpa') ||
    !bareHost.includes('.')
  ) {
    return err(
      createError('HOST_NOT_ALLOWED', `Local/loopback redirect host "${bareHost}" rejected`, {
        retryable: false
      })
    )
  }

  return ok(parsed)
}

function buildGraphDownloadTargetUrl(opts: GraphDownloadOptions): Result<string, GraphDownloadError> {
  const shareUrl = opts.shareUrl?.trim()
  const siteId = opts.siteId?.trim()
  const driveId = opts.driveId?.trim()
  const itemId = opts.itemId?.trim()

  if (shareUrl) {
    const allowed = assertAllowedCredentialHost(shareUrl)
    if (!allowed.ok) return err(allowed.error)
    const encoded = Buffer.from(shareUrl, 'utf8').toString('base64url')
    return ok(`https://graph.microsoft.com/v1.0/shares/u!${encoded}/driveItem/content`)
  }

  if (driveId && itemId) {
    return ok(
      `https://graph.microsoft.com/v1.0/drives/${encodeURIComponent(driveId)}/items/${encodeURIComponent(itemId)}/content`
    )
  }

  if (siteId && itemId) {
    return ok(
      `https://graph.microsoft.com/v1.0/sites/${encodeURIComponent(siteId)}/drive/items/${encodeURIComponent(itemId)}/content`
    )
  }

  return err(
    createError('INVALID_INPUT', 'Either shareUrl or driveId+itemId is required', {
      retryable: false
    })
  )
}

async function readStreamWithMaxBytes(
  response: Response,
  maxBytes: number,
  controller?: AbortController
): Promise<Result<Buffer, GraphDownloadError>> {
  const clHeader = response.headers.get('content-length')
  if (clHeader !== null) {
    const cl = Number(clHeader.trim())
    if (Number.isFinite(cl) && cl > maxBytes) {
      await response.body?.cancel().catch(() => undefined)
      controller?.abort()
      return err({
        ...createError(
          'INVALID_INPUT',
          `File size (${cl} bytes) exceeds maxBytes cap (${maxBytes} bytes)`,
          { retryable: false }
        ),
        httpStatus: 413
      })
    }
  }

  if (!response.body) {
    const buf = Buffer.from(await response.arrayBuffer())
    if (buf.byteLength > maxBytes) {
      return err({
        ...createError(
          'INVALID_INPUT',
          `File size (${buf.byteLength} bytes) exceeds maxBytes cap (${maxBytes} bytes)`,
          { retryable: false }
        ),
        httpStatus: 413
      })
    }
    return ok(buf)
  }

  const reader = response.body.getReader()
  const chunks: Buffer[] = []
  let totalBytes = 0

  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      if (!value || value.byteLength === 0) continue
      totalBytes += value.byteLength
      if (totalBytes > maxBytes) {
        await reader.cancel('maxBytes exceeded').catch(() => undefined)
        controller?.abort()
        return err({
          ...createError(
            'INVALID_INPUT',
            `Streamed file exceeds maxBytes cap (${maxBytes} bytes)`,
            { retryable: false }
          ),
          httpStatus: 413
        })
      }
      chunks.push(Buffer.from(value.buffer, value.byteOffset, value.byteLength))
    }
  } catch (error) {
    return err(
      createError(
        'NETWORK_ERROR',
        `Stream read failed: ${error instanceof Error ? error.message : String(error)}`,
        { retryable: true }
      )
    )
  }

  return ok(Buffer.concat(chunks, totalBytes))
}

export async function downloadGraphFile(
  opts: GraphDownloadOptions
): Promise<Result<GraphDownloadResult, GraphDownloadError>> {
  if (opts.maxBytes !== undefined) {
    if (typeof opts.maxBytes !== 'number' || !Number.isFinite(opts.maxBytes) || opts.maxBytes <= 0) {
      return err(
        createError('INVALID_INPUT', 'maxBytes must be a positive number', { retryable: false })
      )
    }
  }
  const effectiveMaxBytes = Math.min(
    Math.floor(opts.maxBytes ?? GRAPH_DOWNLOAD_MAX_BYTES),
    GRAPH_DOWNLOAD_MAX_BYTES
  )
  const priority: PriorityLane = opts.priority ?? 'P2_BACKFILL'
  const timeoutMs = opts.timeoutMs ?? DOWNLOAD_INACTIVITY_TIMEOUT_MS

  const targetRes = buildGraphDownloadTargetUrl(opts)
  if (!targetRes.ok) return targetRes

  const tokenResult = await requireGraphTokenAsync()
  if (!tokenResult.ok) return tokenResult

  const scheduler = getScheduler()
  const graphRes = await scheduler.fetchRaw(targetRes.value, {
    method: 'GET',
    priority,
    timeoutMs,
    allowRedirectStatus: true,
    headers: {
      Authorization: `Bearer ${tokenResult.value}`,
      Accept: '*/*'
    },
    rebuildHeaders: async () => {
      const fresh = await requireGraphTokenAsync()
      return fresh.ok ? { Authorization: `Bearer ${fresh.value}`, Accept: '*/*' } : { Accept: '*/*' }
    }
  })

  if (!graphRes.ok) {
    if (graphRes.error.code === 'AUTH_EXPIRED' || graphRes.error.code === 'REAUTH_REQUIRED') {
      void invalidateAccessToken(tokenResult.value)
    }
    return err(graphRes.error)
  }

  let currentResponse = graphRes.value
  let activeController: AbortController | undefined

  if (REDIRECT_STATUSES.has(currentResponse.status)) {
    const fetchFn = scheduler.getFetchFn()
    let redirects = 0
    while (REDIRECT_STATUSES.has(currentResponse.status)) {
      redirects += 1
      if (redirects > MAX_DOWNLOAD_REDIRECTS) {
        await currentResponse.body?.cancel().catch(() => undefined)
        return err(createError('UPSTREAM_ERROR', 'Too many download redirects', { retryable: false }))
      }
      const location = currentResponse.headers.get('location')
      await currentResponse.body?.cancel().catch(() => undefined)
      if (!location) {
        return err(
          createError('UPSTREAM_ERROR', `Graph ${currentResponse.status} missing Location header`, {
            retryable: false
          })
        )
      }
      const validatedUrl = assertSafeDownloadRedirectUrl(location)
      if (!validatedUrl.ok) return validatedUrl

      // Fetch pre-authenticated CDN URL with ZERO Microsoft credentials (no Authorization/Authentication/Cookie/skypetoken)
      const controller = new AbortController()
      activeController = controller
      const timer = setTimeout(() => controller.abort(), timeoutMs)
      try {
        currentResponse = await fetchFn(validatedUrl.value.toString(), {
          method: 'GET',
          redirect: 'manual',
          headers: {},
          signal: controller.signal
        })
        clearTimeout(timer)
      } catch (error) {
        clearTimeout(timer)
        if (error instanceof Error && (error.name === 'AbortError' || error.name === 'TimeoutError')) {
          return err(createError('TIMEOUT', `Download timed out after ${timeoutMs}ms`, { retryable: true }))
        }
        return err(
          createError(
            'NETWORK_ERROR',
            `CDN download failed: ${error instanceof Error ? error.message : String(error)}`,
            { retryable: true }
          )
        )
      }
    }

    if (!currentResponse.ok) {
      const errText = await currentResponse.text().catch(() => '')
      const code = classifyHttpError(currentResponse.status, errText)
      return err(
        createError(code, `Download HTTP ${currentResponse.status}: ${errText || currentResponse.statusText}`, {
          retryable: code === 'TIMEOUT' || code === 'NETWORK_ERROR' || code === 'THROTTLED'
        })
      )
    }
  }

  const contentType = currentResponse.headers.get('content-type') || 'application/octet-stream'
  const bodyRes = await readStreamWithMaxBytes(currentResponse, effectiveMaxBytes, activeController)
  if (!bodyRes.ok) return bodyRes

  return ok({
    body: bodyRes.value,
    contentType,
    size: bodyRes.value.byteLength
  })
}
