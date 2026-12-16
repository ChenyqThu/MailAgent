/**
 * Calendar API client for meeting operations (P0 #9, M0 S4).
 *
 * - Requests `cleanGlobalObjectId`, `iCalUid`, `eventType`, `isCancelled`, `skypeTeamsData`, etc.
 * - Does NOT include `isCancelled eq false` in `$filter` so cancelled events stay reconcilable.
 * - Uses middleTier URL from DISCOVER-REGION-GTM (`requireSkypeSpacesAuthWithConfig`).
 */
import { DEFAULT_MEETING_DAYS_AHEAD, DEFAULT_MEETING_LIMIT } from '../constants'
import type { CalendarViewResponse } from '../types/api-responses'
import type { BridgeError } from '../types/errors'
import { ok, type Result } from '../types/result'
import type { CalendarMeetingItem, PriorityLane } from '../types/teams'
import { CALENDAR_API, getTeamsHeaders } from '../utils/api-config'
import { requireSkypeSpacesAuthWithConfig } from '../utils/auth-guards'
import { httpRequest } from '../utils/http'

function getSelectFields(): string {
  return [
    'cleanGlobalObjectId',
    'endTime',
    'eventTimeZone',
    'eventType',
    'hasAttachments',
    'iCalUid',
    'isAllDayEvent',
    'isAppointment',
    'isCancelled',
    'isOnlineMeeting',
    'isOrganizer',
    'isPrivate',
    'lastModifiedTime',
    'location',
    'myResponseType',
    'objectId',
    'organizerAddress',
    'organizerName',
    'schedulingServiceUpdateUrl',
    'showAs',
    'skypeTeamsData',
    'skypeTeamsMeetingUrl',
    'startTime',
    'subject'
  ].join(',')
}

export function parseCalendarMeeting(raw: Record<string, unknown>): CalendarMeetingItem {
  const skypeTeamsData = typeof raw.skypeTeamsData === 'string' ? raw.skypeTeamsData : null
  const skypeTeamsMeetingUrl =
    typeof raw.skypeTeamsMeetingUrl === 'string' ? raw.skypeTeamsMeetingUrl : null
  let threadId: string | null = null
  if (skypeTeamsData) {
    try {
      const parsed = JSON.parse(skypeTeamsData) as { cid?: unknown }
      if (typeof parsed.cid === 'string' && parsed.cid.trim()) {
        threadId = parsed.cid.trim()
      }
    } catch {
      /* ignore malformed skypeTeamsData */
    }
  }
  if (!threadId && skypeTeamsMeetingUrl) {
    const match = /\/meetup-join\/([^/?]+)/i.exec(skypeTeamsMeetingUrl)
    if (match?.[1]) {
      try {
        const decoded = decodeURIComponent(match[1]).trim()
        if (decoded) threadId = decoded
      } catch {
        /* ignore invalid percent encoding */
      }
    }
  }

  const rawGoid =
    typeof raw.cleanGlobalObjectId === 'string' ? raw.cleanGlobalObjectId.trim().toLowerCase() : ''
  const rawIcal = typeof raw.iCalUid === 'string' ? raw.iCalUid.trim() : ''

  return {
    objectId: typeof raw.objectId === 'string' ? raw.objectId : '',
    cleanGlobalObjectId: rawGoid || null,
    iCalUid: rawIcal || null,
    eventType: typeof raw.eventType === 'string' ? raw.eventType : 'Single',
    isCancelled: raw.isCancelled === true,
    skypeTeamsData,
    skypeTeamsMeetingUrl,
    threadId,
    startTime: typeof raw.startTime === 'string' ? raw.startTime : null,
    endTime: typeof raw.endTime === 'string' ? raw.endTime : null,
    myResponseType: typeof raw.myResponseType === 'string' ? raw.myResponseType : null,
    subject: typeof raw.subject === 'string' ? raw.subject : null,
    organizerName: typeof raw.organizerName === 'string' ? raw.organizerName : null,
    organizerAddress: typeof raw.organizerAddress === 'string' ? raw.organizerAddress : null,
    location: typeof raw.location === 'string' ? raw.location : null,
    isOnlineMeeting: raw.isOnlineMeeting === true,
    isOrganizer: raw.isOrganizer === true,
    showAs: typeof raw.showAs === 'string' ? raw.showAs : null,
    lastModifiedTime: typeof raw.lastModifiedTime === 'string' ? raw.lastModifiedTime : null
  }
}

export async function getCalendarView(options: {
  startDate?: string
  endDate?: string
  limit?: number
  priority?: PriorityLane
} = {}): Promise<Result<{ count: number; meetings: CalendarMeetingItem[] }, BridgeError>> {
  const authResult = requireSkypeSpacesAuthWithConfig()
  if (!authResult.ok) return authResult
  const { regionConfig } = authResult.value

  const now = new Date()
  const defaultEnd = new Date(now)
  defaultEnd.setDate(defaultEnd.getDate() + DEFAULT_MEETING_DAYS_AHEAD)

  const startDate = options.startDate || now.toISOString()
  const endDate = options.endDate || defaultEnd.toISOString()
  const limit = Math.min(200, Math.max(1, options.limit ?? DEFAULT_MEETING_LIMIT))

  // P0 #9: do NOT include `isCancelled eq false` so cancelled occurrences stay reconcilable
  const params = new URLSearchParams({
    startDate,
    endDate,
    $top: String(limit),
    $count: 'true',
    $skip: '0',
    $orderby: 'startTime asc',
    $filter: 'isAppointment eq false and isAllDayEvent eq false',
    $select: getSelectFields()
  })

  const calendarUrl = CALENDAR_API.calendarView(
    regionConfig.regionPartition,
    regionConfig.hasPartition,
    regionConfig.teamsBaseUrl
  )
  const url = `${calendarUrl}?${params.toString()}`

  const buildHeaders = (): Record<string, string> => {
    const fresh = requireSkypeSpacesAuthWithConfig()
    if (!fresh.ok) return getTeamsHeaders(regionConfig.teamsBaseUrl)
    return {
      ...getTeamsHeaders(regionConfig.teamsBaseUrl),
      Authentication: `skypetoken=${fresh.value.skypeToken}`,
      Authorization: `Bearer ${fresh.value.spacesToken}`
    }
  }

  const response = await httpRequest<CalendarViewResponse>(url, {
    method: 'GET',
    priority: options.priority ?? 'P1_DELTA',
    headers: buildHeaders(),
    rebuildHeaders: buildHeaders
  })
  if (!response.ok) return response

  const rawMeetings = Array.isArray(response.value.data?.value) ? response.value.data.value : []
  const meetings = rawMeetings.map(parseCalendarMeeting)
  return ok({
    count: meetings.length,
    meetings
  })
}
