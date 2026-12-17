import {
  GRAPH_INVITE_BATCH_SIZE,
  GRAPH_SIMPLE_UPLOAD_MAX_BYTES,
  GRAPH_UPLOAD_CHUNK_BYTES,
  GRAPH_UPLOAD_REQUEST_TIMEOUT_MS,
  TEAMS_CHAT_FILES_FOLDER
} from '../constants'
import { createError, type BridgeError } from '../types/errors'
import { err, ok, type Result } from '../types/result'
import { GRAPH_API } from '../utils/api-config'
import { httpRequest } from '../utils/http'
import type { OpenedLocalUpload } from '../utils/local-files'
import {
  assertOutboundSessionMatch,
  type ExpectedOutboundSession
} from '../utils/auth-guards'
import { graphAuthError, isSharePointUrl } from './graph-files-api'

const CONFLICT_BEHAVIOR = 'rename'
const UPLOADED_ITEM_SELECT = 'id,name,size,webUrl,eTag,sharepointIds'

export interface UploadedDriveItem {
  id: string
  name: string
  size: number
  webUrl: string
  uniqueId: string
  sharepointIds: {
    listId?: string
    siteId?: string
    siteUrl: string
    webId?: string
  }
}

function bearer(token: string): Record<string, string> {
  return { Authorization: `Bearer ${token}`, Accept: 'application/json' }
}

function graphFailure(error: BridgeError, token: string, action: string): BridgeError {
  const mapped = graphAuthError(error, token, 'OneDrive')
  const base = mapped ?? error
  return { ...base, message: `${action}: ${base.message}` }
}

export function uniqueIdFromETag(eTag?: string): string | undefined {
  const match = /\{([0-9a-fA-F-]{36})\}/.exec(eTag ?? '')
  return match ? match[1].toLowerCase() : undefined
}

export async function uploadChatFile(
  file: OpenedLocalUpload,
  token: string,
  expectedSession?: ExpectedOutboundSession
): Promise<Result<UploadedDriveItem, BridgeError>> {
  const uploaded =
    file.size <= GRAPH_SIMPLE_UPLOAD_MAX_BYTES
      ? await simpleUpload(file, token, expectedSession)
      : await sessionUpload(file, token, expectedSession)
  if (!uploaded.ok) return uploaded

  const item = await getUploadedItem(uploaded.value.id, token)
  if (item.ok) return item

  await httpRequest(GRAPH_API.driveItem(uploaded.value.id), {
    method: 'DELETE',
    priority: 'P0_INTERACTIVE',
    headers: bearer(token),
    beforeDispatch: () => assertOutboundSessionMatch(expectedSession)
  }).catch(() => undefined)
  return item
}

async function simpleUpload(
  file: OpenedLocalUpload,
  token: string,
  expectedSession?: ExpectedOutboundSession
): Promise<Result<{ id: string; webUrl?: string }, BridgeError>> {
  let body: Buffer
  try {
    body = await file.read(0, file.size)
  } catch (error) {
    return err(
      createError(
        'INVALID_INPUT',
        `Reading ${file.path} failed: ${error instanceof Error ? error.message : String(error)}`
      )
    )
  }
  const params = new URLSearchParams({ '@microsoft.graph.conflictBehavior': CONFLICT_BEHAVIOR })
  const response = await httpRequest<{ id?: string; webUrl?: string }>(
    `${GRAPH_API.driveUploadContent(TEAMS_CHAT_FILES_FOLDER, file.name)}?${params.toString()}`,
    {
      method: 'PUT',
      priority: 'P0_INTERACTIVE',
      headers: { ...bearer(token), 'Content-Type': 'application/octet-stream' },
      body: new Uint8Array(body),
      timeoutMs: GRAPH_UPLOAD_REQUEST_TIMEOUT_MS,
      beforeDispatch: () => assertOutboundSessionMatch(expectedSession)
    }
  )
  if (!response.ok) return err(graphFailure(response.error, token, `Uploading ${file.name} failed`))
  if (!response.value.data?.id) {
    return err(createError('UPSTREAM_ERROR', `Graph returned no item id for ${file.name}`))
  }
  return ok({ id: response.value.data.id, webUrl: response.value.data.webUrl })
}

async function sessionUpload(
  file: OpenedLocalUpload,
  token: string,
  expectedSession?: ExpectedOutboundSession
): Promise<Result<{ id: string; webUrl?: string }, BridgeError>> {
  const session = await httpRequest<{ uploadUrl?: string }>(
    GRAPH_API.driveCreateUploadSession(TEAMS_CHAT_FILES_FOLDER, file.name),
    {
      method: 'POST',
      priority: 'P0_INTERACTIVE',
      headers: { ...bearer(token), 'Content-Type': 'application/json' },
      body: JSON.stringify({
        item: { '@microsoft.graph.conflictBehavior': CONFLICT_BEHAVIOR, name: file.name }
      }),
      beforeDispatch: () => assertOutboundSessionMatch(expectedSession)
    }
  )
  if (!session.ok) {
    return err(graphFailure(session.error, token, `Starting upload of ${file.name} failed`))
  }
  const uploadUrl = session.value.data?.uploadUrl
  if (!isSharePointUrl(uploadUrl)) {
    return err(createError('UPSTREAM_ERROR', `Graph did not return a valid SharePoint upload URL`))
  }

  for (let start = 0; start < file.size; start += GRAPH_UPLOAD_CHUNK_BYTES) {
    const end = Math.min(start + GRAPH_UPLOAD_CHUNK_BYTES, file.size) - 1
    const isLast = end === file.size - 1
    let chunk: Buffer
    try {
      chunk = await file.read(start, end - start + 1)
    } catch (error) {
      await httpRequest(uploadUrl, { method: 'DELETE', priority: 'P0_INTERACTIVE' }).catch(
        () => undefined
      )
      return err(
        createError(
          'INVALID_INPUT',
          `Reading ${file.path} failed: ${error instanceof Error ? error.message : String(error)}`
        )
      )
    }
    const response = await httpRequest<{ id?: string; webUrl?: string }>(uploadUrl, {
      method: 'PUT',
      priority: 'P0_INTERACTIVE',
      headers: {
        'Content-Range': `bytes ${start}-${end}/${file.size}`,
        'Content-Type': 'application/octet-stream'
      },
      body: new Uint8Array(chunk),
      timeoutMs: GRAPH_UPLOAD_REQUEST_TIMEOUT_MS,
      beforeDispatch: () => assertOutboundSessionMatch(expectedSession)
    })
    if (!response.ok) {
      if (!isLast) {
        await httpRequest(uploadUrl, { method: 'DELETE', priority: 'P0_INTERACTIVE' }).catch(
          () => undefined
        )
      }
      return err(response.error)
    }
    if (isLast && response.value.data?.id) {
      return ok({ id: response.value.data.id, webUrl: response.value.data.webUrl })
    }
  }
  return err(createError('UPSTREAM_ERROR', `Upload of ${file.name} did not complete`))
}

async function getUploadedItem(
  itemId: string,
  token: string
): Promise<Result<UploadedDriveItem, BridgeError>> {
  const params = new URLSearchParams({ $select: UPLOADED_ITEM_SELECT })
  const response = await httpRequest<{
    id?: string
    name?: string
    size?: number
    webUrl?: string
    eTag?: string
    sharepointIds?: {
      listId?: string
      listItemUniqueId?: string
      siteId?: string
      siteUrl?: string
      webId?: string
    }
  }>(`${GRAPH_API.driveItem(itemId)}?${params.toString()}`, {
    method: 'GET',
    priority: 'P0_INTERACTIVE',
    headers: bearer(token)
  })
  if (!response.ok) return err(graphFailure(response.error, token, 'Reading uploaded file failed'))
  const item = response.value.data
  const uniqueId = item.sharepointIds?.listItemUniqueId?.toLowerCase() ?? uniqueIdFromETag(item.eTag)
  const siteUrl = item.sharepointIds?.siteUrl
  if (!item.id || !item.name || !item.webUrl || !uniqueId || !siteUrl) {
    return err(createError('UPSTREAM_ERROR', 'Graph omitted SharePoint metadata for uploaded file'))
  }
  return ok({
    id: item.id,
    name: item.name,
    size: item.size ?? 0,
    webUrl: item.webUrl,
    uniqueId,
    sharepointIds: {
      listId: item.sharepointIds?.listId,
      siteId: item.sharepointIds?.siteId,
      siteUrl,
      webId: item.sharepointIds?.webId
    }
  })
}

export async function grantReadAccess(
  itemId: string,
  objectIds: string[],
  token: string,
  expectedSession?: ExpectedOutboundSession
): Promise<{ granted: string[]; failed: Array<{ objectId: string; error: BridgeError }> }> {
  const granted: string[] = []
  const failed: Array<{ objectId: string; error: BridgeError }> = []
  for (let i = 0; i < objectIds.length; i += GRAPH_INVITE_BATCH_SIZE) {
    const batch = objectIds.slice(i, i + GRAPH_INVITE_BATCH_SIZE)
    const response = await httpRequest(GRAPH_API.driveItemInvite(itemId), {
      method: 'POST',
      priority: 'P0_INTERACTIVE',
      headers: { ...bearer(token), 'Content-Type': 'application/json' },
      body: JSON.stringify({
        recipients: batch.map((objectId) => ({ objectId })),
        requireSignIn: true,
        sendInvitation: false,
        roles: ['read']
      }),
      beforeDispatch: () => assertOutboundSessionMatch(expectedSession)
    })
    if (response.ok) {
      granted.push(...batch)
    } else {
      const mapped = graphFailure(response.error, token, 'Granting access failed')
      for (const objectId of batch) {
        failed.push({ objectId, error: mapped })
      }
    }
  }
  return { granted, failed }
}
