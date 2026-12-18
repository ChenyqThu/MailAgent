import { UPLOAD_ROOTS_ENV } from '../constants'
import { createError, type BridgeError } from '../types/errors'
import { err, ok, type Result } from '../types/result'
import { getBridgeUserAgent } from '../utils/api-config'
import {
  assertOutboundSessionMatch,
  requireMessageAuthWithConfig,
  type ExpectedOutboundSession
} from '../utils/auth-guards'
import { httpRequest } from '../utils/http'
import { openLocalUpload, parseUploadRoots } from '../utils/local-files'
import { escapeHtmlChars } from '../utils/parsers-html'

// Teams keeps pasted images in its own media store ("AMS"), not in OneDrive: create an object
// readable by the conversation, PUT the bytes, then reference it from the message HTML.
// Request shapes follow purple-teams `teams_conversation_send_image` (teams_messages.c).

const MAX_INLINE_IMAGE_BYTES = 15 * 1024 * 1024
const UPLOAD_TIMEOUT_MS = 120_000
const OBJECT_ID_RE = /^[A-Za-z0-9-]{8,128}$/
const VIEW_URL_RE = /^https:\/\/[a-z]{2}-api\.asm\.skype\.com\/v1\/objects\/([A-Za-z0-9-]{8,128})\/views\/imgo$/

const MEDIA_REGION: Record<string, string> = { amer: 'us', emea: 'eu', apac: 'as' }

export interface InlineImageRef {
  objectId: string
  url: string
  name?: string
}

export async function uploadInlineImage(
  conversationId: string,
  filePath: string,
  expectedSession?: ExpectedOutboundSession
): Promise<Result<InlineImageRef, BridgeError>> {
  const roots = parseUploadRoots(process.env[UPLOAD_ROOTS_ENV])
  if (!roots.ok) return roots
  const sessionCheck = assertOutboundSessionMatch(expectedSession)
  if (!sessionCheck.ok) return sessionCheck
  const authResult = requireMessageAuthWithConfig()
  if (!authResult.ok) return authResult
  const { auth, region, baseUrl } = authResult.value

  const opened = await openLocalUpload(filePath, {
    roots: roots.value,
    maxBytes: MAX_INLINE_IMAGE_BYTES
  })
  if (!opened.ok) return opened
  const file = opened.value

  try {
    let bytes: Buffer
    try {
      bytes = await file.read(0, file.size)
    } catch (error) {
      return err(
        createError(
          'INVALID_INPUT',
          `Reading ${file.path} failed: ${error instanceof Error ? error.message : String(error)}`
        )
      )
    }

    const media = MEDIA_REGION[region] ?? 'us'
    const objects = `https://${media}-prod.asyncgw.teams.microsoft.com/v1/objects`
    const headers = {
      Authorization: `skype_token ${auth.skypeToken}`,
      Referer: `${baseUrl}/`,
      'User-Agent': getBridgeUserAgent()
    }
    const beforeDispatch = (): Result<void, BridgeError> =>
      assertOutboundSessionMatch(expectedSession)

    const created = await httpRequest<{ id?: string }>(`${objects}/`, {
      method: 'POST',
      priority: 'P0_INTERACTIVE',
      headers: { ...headers, Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        type: 'pish/image',
        permissions: { [conversationId]: ['read'] },
        filename: file.name,
        sharingMode: 'Inline'
      }),
      beforeDispatch
    })
    if (!created.ok) return created
    const objectId = created.value.data?.id ?? ''
    if (!OBJECT_ID_RE.test(objectId)) {
      return err(createError('UPSTREAM_ERROR', 'Teams media store returned no valid object id'))
    }

    const uploaded = await httpRequest(`${objects}/${objectId}/content/imgpsh`, {
      method: 'PUT',
      priority: 'P0_INTERACTIVE',
      headers: { ...headers, Accept: '*/*', 'Content-Type': 'application/octet-stream' },
      body: new Uint8Array(bytes),
      timeoutMs: UPLOAD_TIMEOUT_MS,
      beforeDispatch
    })
    if (!uploaded.ok) return uploaded

    return ok({
      objectId,
      url: `https://${media}-api.asm.skype.com/v1/objects/${objectId}/views/imgo`,
      name: file.name
    })
  } finally {
    await file.close().catch(() => undefined)
  }
}

/** Only references produced by `uploadInlineImage` are accepted. */
export function buildInlineImagesHtml(images: InlineImageRef[]): Result<string, BridgeError> {
  let html = ''
  for (const image of images) {
    if (VIEW_URL_RE.exec(image.url)?.[1] !== image.objectId) {
      return err(createError('INVALID_INPUT', 'Invalid inline image reference'))
    }
    html +=
      `<p><img itemscope="image" style="vertical-align:bottom" src="${image.url}" ` +
      `alt="${escapeHtmlChars(image.name ?? 'image')}" itemtype="http://schema.skype.com/AMSImage" ` +
      `height="250" id="${image.objectId}" itemid="${image.objectId}" href="${image.url}" ` +
      `target-src="${image.url}"></p>`
  }
  return ok(html)
}
