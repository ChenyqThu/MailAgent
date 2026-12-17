import {
  MAX_MESSAGE_ATTACHMENTS,
  MRI_BOT_PREFIX,
  MRI_ORGID_PREFIX,
  SELF_CHAT_ID,
  UPLOAD_ROOTS_ENV
} from '../constants'
import { createError, type BridgeError } from '../types/errors'
import { err, ok, type Result } from '../types/result'
import {
  assertOutboundSessionMatch,
  requireGraphTokenAsync,
  requireMessageAuthWithConfig,
  type ExpectedOutboundSession
} from '../utils/auth-guards'
import { openLocalUpload, parseUploadRoots, type OpenedLocalUpload } from '../utils/local-files'
import { extractOneOnOneMemberIds, getRosterRaw } from './chatsvc-messaging'
import { grantReadAccess, uploadChatFile, type UploadedDriveItem } from './graph-upload-api'

function fileExtension(name: string): string {
  const dot = name.lastIndexOf('.')
  return dot > 0 && dot < name.length - 1 ? name.slice(dot + 1).toLowerCase() : ''
}

export function buildChatFileEntry(item: UploadedDriveItem): Record<string, unknown> {
  const siteUrl = item.sharepointIds.siteUrl.endsWith('/')
    ? item.sharepointIds.siteUrl
    : `${item.sharepointIds.siteUrl}/`
  const type = fileExtension(item.name)
  return {
    '@type': 'http://schema.skype.com/File',
    version: 2,
    id: item.uniqueId,
    itemid: item.uniqueId,
    fileName: item.name,
    fileType: type,
    title: item.name,
    type,
    state: 'active',
    baseUrl: siteUrl,
    objectUrl: item.webUrl,
    fileInfo: {
      itemId: null,
      fileUrl: item.webUrl,
      siteUrl,
      serverRelativeUrl: '',
      shareUrl: null,
      shareId: null
    },
    fileChicletState: { serviceName: 'p2p', state: 'active' },
    permissionScope: 'users',
    sharepointIds: {
      listId: item.sharepointIds.listId ?? null,
      listItemUniqueId: item.uniqueId,
      siteId: item.sharepointIds.siteId ?? null,
      siteUrl: item.sharepointIds.siteUrl,
      webId: item.sharepointIds.webId ?? null
    }
  }
}

export function selectRecipients(
  members: string[],
  selfMri: string
): { objectIds: string[]; skipped: string[] } {
  const self = selfMri.toLowerCase()
  const objectIds = new Set<string>()
  const skipped: string[] = []
  for (const mri of members) {
    const lower = mri.toLowerCase()
    if (lower === self || lower.startsWith(MRI_BOT_PREFIX)) continue
    if (lower.startsWith(MRI_ORGID_PREFIX)) {
      objectIds.add(lower.slice(MRI_ORGID_PREFIX.length))
    } else {
      skipped.push(mri)
    }
  }
  return { objectIds: [...objectIds], skipped }
}

export async function prepareChatAttachments(
  conversationId: string,
  filePaths: string[],
  expectedSession?: ExpectedOutboundSession
): Promise<
  Result<
    {
      files: Array<Record<string, unknown>>
      uploaded: Array<{ path: string; name: string; size: number; webUrl: string; sharedWith: number }>
      warnings: string[]
    },
    BridgeError
  >
> {
  if (filePaths.length === 0 || filePaths.length > MAX_MESSAGE_ATTACHMENTS) {
    return err(
      createError('INVALID_INPUT', `Attachments count must be 1..${MAX_MESSAGE_ATTACHMENTS}`)
    )
  }

  const roots = parseUploadRoots(process.env[UPLOAD_ROOTS_ENV])
  if (!roots.ok) return roots

  const sessionCheck = assertOutboundSessionMatch(expectedSession)
  if (!sessionCheck.ok) return sessionCheck

  const authResult = requireMessageAuthWithConfig()
  if (!authResult.ok) return authResult
  const selfMri = authResult.value.auth.userMri

  if (/^19:.+@thread\.tacv2$/.test(conversationId)) {
    return err(createError('INVALID_INPUT', 'Channel file uploads are not supported yet'))
  }

  const opened: OpenedLocalUpload[] = []
  try {
    // Validate staging root & realpath containment BEFORE any outbound Teams/Graph request
    for (const p of filePaths) {
      const file = await openLocalUpload(p, { roots: roots.value })
      if (!file.ok) return file
      opened.push(file.value)
    }

    let members: string[] = []
    if (conversationId !== SELF_CHAT_ID) {
      const oneOnOne = extractOneOnOneMemberIds(conversationId)
      if (oneOnOne) {
        members = oneOnOne.map((id) => `${MRI_ORGID_PREFIX}${id}`)
      } else {
        const roster = await getRosterRaw(conversationId, 'P0_INTERACTIVE')
        if (!roster.ok) return roster
        if (roster.value.isChannel) {
          return err(createError('INVALID_INPUT', 'Channel file uploads are not supported yet'))
        }
        members = roster.value.members.map((m) => m.id)
      }
    }

    const warnings: string[] = []
    const { objectIds, skipped } = selectRecipients(members, selfMri)
    if (skipped.length > 0) {
      warnings.push(`Not shared with ${skipped.length} external/non-orgid member(s)`)
    }

    const tokenRes = await requireGraphTokenAsync()
    if (!tokenRes.ok) return tokenRes

    const files: Array<Record<string, unknown>> = []
    const uploaded: Array<{
      path: string
      name: string
      size: number
      webUrl: string
      sharedWith: number
    }> = []

    for (const file of opened) {
      const preUploadCheck = assertOutboundSessionMatch(expectedSession)
      if (!preUploadCheck.ok) return preUploadCheck
      const item = await uploadChatFile(file, tokenRes.value, expectedSession)
      if (!item.ok) return item
      let sharedWith = 0
      if (objectIds.length > 0) {
        const preShareCheck = assertOutboundSessionMatch(expectedSession)
        if (!preShareCheck.ok) return preShareCheck
        const grant = await grantReadAccess(item.value.id, objectIds, tokenRes.value, expectedSession)
        sharedWith = grant.granted.length
        if (grant.failed.length > 0) {
          warnings.push(`Failed sharing ${item.value.name} with ${grant.failed.length} member(s)`)
        }
      }
      uploaded.push({
        path: file.path,
        name: item.value.name,
        size: item.value.size,
        webUrl: item.value.webUrl,
        sharedWith
      })
      files.push(buildChatFileEntry(item.value))
    }

    return ok({ files, uploaded, warnings })
  } finally {
    await Promise.all(opened.map((f) => f.close().catch(() => undefined)))
  }
}
