/**
 * Transcript API client (P0 #4, M0 S4).
 *
 * - Queries Substrate `WorkingSetFiles` (`TranscriptJson`, `DriveId`, `MeetingCallId`,
 *   `RecordingStartDateTime`, `RecordingEndDateTime`, `DocumentLink`).
 * - Preserves full `.fffffff` 7-digit fractional .NET TimeSpan offsets verbatim (never strips zeros).
 * - Falls back to meeting chat `amsTranscript` VTT via allowlisted `httpRequest` (never leaks
 *   skypetoken to non-allowlisted hosts).
 */
import { MAX_THREAD_LIMIT } from '../constants'
import { createError, type BridgeError } from '../types/errors'
import { err, ok, type Result } from '../types/result'
import type { PriorityLane, TranscriptRawEntry } from '../types/teams'
import { requireMessageAuth, requireSubstrateTokenAsync } from '../utils/auth-guards'
import { assertAllowedCredentialHost, httpRequest } from '../utils/http'
import { extractLinks } from '../utils/parsers-html'
import { getThreadMessagesRaw } from './chatsvc-messaging'

const WORKING_SET_FILES_URL = 'https://substrate.office.com/api/beta/me/WorkingSetFiles/'
const WORKING_SET_SELECT = [
  'SharePointItem',
  'Visualization',
  'ItemProperties/Default/MeetingCallId',
  'ItemProperties/Default/DriveId',
  'ItemProperties/Default/RecordingStartDateTime',
  'ItemProperties/Default/RecordingEndDateTime',
  'ItemProperties/Default/TranscriptJson',
  'ItemProperties/Default/DocumentLink'
].join(',')

export interface TranscriptResult {
  source: 'working_set_files' | 'ams_vtt'
  threadId: string
  meetingTitle?: string
  driveId?: string
  meetingCallId?: string
  documentLink?: string
  recordingStartTime?: string
  recordingEndTime?: string
  recordingStartDateTime?: string
  recordingEndDateTime?: string
  entries: TranscriptRawEntry[]
  speakers: string[]
  entryCount: number
  rawVtt?: string
  events?: unknown[]
}

function collectSpeakers(entries: readonly TranscriptRawEntry[]): string[] {
  const seen = new Set<string>()
  const speakers: string[] = []
  for (const e of entries) {
    const name = typeof e.speakerDisplayName === 'string' ? e.speakerDisplayName.trim() : ''
    if (name && !seen.has(name)) {
      seen.add(name)
      speakers.push(name)
    }
  }
  return speakers
}

function parseVttEntries(vtt: string): TranscriptRawEntry[] {
  const entries: TranscriptRawEntry[] = []
  for (const block of vtt.replace(/\r/g, '').split(/\n{2,}/)) {
    const lines = block.split('\n')
    const timingIdx = lines.findIndex((l) => l.includes('-->'))
    if (timingIdx === -1) continue
    const [startOffset, endOffset] = lines[timingIdx]
      .split('-->')
      .map((s) => s.trim().split(/\s/)[0])
    const body = lines.slice(timingIdx + 1).join(' ')
    const speakerDisplayName = body.match(/<v\s+([^>]+)>/)?.[1]?.trim() ?? ''
    const text = body.replace(/<[^>]*>/g, '').trim()
    if (text) {
      entries.push({ startOffset, endOffset, speakerDisplayName, text })
    }
  }
  return entries
}

export async function getTranscriptContent(
  threadId: string,
  options: { meetingDate?: string; priority?: PriorityLane } = {}
): Promise<Result<TranscriptResult, BridgeError>> {
  const priority = options.priority ?? 'P0_INTERACTIVE'
  const tokenRes = await requireSubstrateTokenAsync()
  if (!tokenRes.ok) return tokenRes

  let dateFilter = ''
  if (options.meetingDate) {
    const date = new Date(options.meetingDate)
    if (!Number.isNaN(date.getTime())) {
      const dayBefore = new Date(date)
      dayBefore.setDate(dayBefore.getDate() - 1)
      const dayAfter = new Date(date)
      dayAfter.setDate(dayAfter.getDate() + 1)
      dateFilter = ` AND FileCreatedTime gt ${dayBefore.toISOString()} AND FileCreatedTime lt ${dayAfter.toISOString()}`
    }
  }

  const safeThreadId = threadId.replace(/'/g, "''")
  const filter = `ItemProperties/Default/MeetingThreadId eq '${safeThreadId}'${dateFilter}`
  const url = `${WORKING_SET_FILES_URL}?$filter=${encodeURIComponent(filter)}&$orderby=${encodeURIComponent('FileCreatedTime desc')}&$select=${encodeURIComponent(WORKING_SET_SELECT)}`

  const response = await httpRequest<{
    value?: Array<{
      Visualization?: { Title?: string }
      ItemProperties?: {
        Default?: {
          DriveId?: string
          MeetingCallId?: string
          RecordingStartDateTime?: string
          RecordingEndDateTime?: string
          TranscriptJson?: string
          DocumentLink?: string
        }
      }
    }>
  }>(url, {
    method: 'GET',
    priority,
    headers: {
      Authorization: `Bearer ${tokenRes.value}`,
      Accept: 'application/json',
      'Content-Type': 'application/json',
      Prefer:
        'substrate.flexibleschema,outlook.data-source="Substrate",exchange.behavior="SubstrateFiles"'
    }
  })
  if (!response.ok) return response

  const items = response.value.data?.value ?? []
  if (items.length === 0) {
    const fallback = await getTranscriptFromMeetingChat(threadId, priority)
    if (fallback) return fallback
    return err(createError('NOT_FOUND', 'No recording found for this meeting.'))
  }

  const item = items.find((it) => Boolean(it.ItemProperties?.Default?.TranscriptJson)) ?? items[0]
  const props = item.ItemProperties?.Default
  const viz = item.Visualization
  const transcriptJsonStr = props?.TranscriptJson
  if (!transcriptJsonStr) {
    const fallback = await getTranscriptFromMeetingChat(threadId, priority)
    if (fallback) return fallback
    return err(createError('NOT_FOUND', 'Recording found but no transcript available.'))
  }

  let transcriptData: { entries?: TranscriptRawEntry[]; events?: unknown[] }
  try {
    transcriptData = JSON.parse(transcriptJsonStr) as {
      entries?: TranscriptRawEntry[]
      events?: unknown[]
    }
  } catch (parseErr) {
    return err(
      createError(
        'UPSTREAM_ERROR',
        `Failed to parse TranscriptJson: ${parseErr instanceof Error ? parseErr.message : String(parseErr)}`
      )
    )
  }

  const entries = Array.isArray(transcriptData.entries) ? transcriptData.entries : []
  if (entries.length === 0) {
    return err(createError('NOT_FOUND', 'Transcript is empty.'))
  }

  return ok({
    source: 'working_set_files',
    threadId,
    meetingTitle: viz?.Title,
    driveId: props?.DriveId,
    meetingCallId: props?.MeetingCallId,
    documentLink: props?.DocumentLink,
    recordingStartTime: props?.RecordingStartDateTime,
    recordingEndTime: props?.RecordingEndDateTime,
    recordingStartDateTime: props?.RecordingStartDateTime,
    recordingEndDateTime: props?.RecordingEndDateTime,
    // Preserve full .fffffff 7-digit fractional ticks verbatim (M0 S4)
    entries,
    speakers: collectSpeakers(entries),
    entryCount: entries.length,
    events: transcriptData.events
  })
}

async function getTranscriptFromMeetingChat(
  threadId: string,
  priority: PriorityLane
): Promise<Result<TranscriptResult, BridgeError> | null> {
  const auth = requireMessageAuth()
  if (!auth.ok) return auth

  const thread = await getThreadMessagesRaw(threadId, { limit: MAX_THREAD_LIMIT, priority })
  if (!thread.ok) return thread

  let transcriptUrl: string | undefined
  let recordingEndTime: string | undefined
  for (const msg of thread.value.messages) {
    const content = typeof msg.content === 'string' ? msg.content : ''
    const links = extractLinks(content)
    const found = links.find((l) => l.contentType === 'amsTranscript')
    if (found) {
      transcriptUrl = found.url
      recordingEndTime = msg.originalarrivaltime
      break
    }
  }
  if (!transcriptUrl) return null

  // Explicit P0 #4 host check before passing auth headers to amsTranscript URL
  const hostCheck = assertAllowedCredentialHost(transcriptUrl)
  if (!hostCheck.ok) return hostCheck

  const response = await httpRequest<string>(transcriptUrl, {
    method: 'GET',
    priority,
    headers: { Authorization: `skype_token ${auth.value.skypeToken}` }
  })
  if (!response.ok) return response

  const rawVtt = String(response.value.data)
  const entries = parseVttEntries(rawVtt)
  if (entries.length === 0) {
    return err(createError('NOT_FOUND', 'VTT transcript is empty.'))
  }

  return ok({
    source: 'ams_vtt',
    threadId,
    recordingEndTime,
    recordingEndDateTime: recordingEndTime,
    entries,
    speakers: collectSpeakers(entries),
    entryCount: entries.length,
    rawVtt
  })
}
