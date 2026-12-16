export type PriorityLane = 'P0_INTERACTIVE' | 'P1_DELTA' | 'P2_BACKFILL'

export interface RegionConfig {
  region: string
  csaRegion: string
  partition: string
  regionPartition: string
  hasPartition: boolean
  middleTierUrl: string
  chatServiceUrl: string
  csaServiceUrl: string
  teamsBaseUrl: string
}

export interface MessageAuth {
  skypeToken: string
  authToken: string
  userMri: string
}

export interface UserProfile {
  id: string
  mri: string
  email: string
  displayName: string
  tenantId?: string
  givenName?: string
  surname?: string
}

export interface RawChatsvcMessage {
  id?: string
  version?: string | number
  conversationid?: string
  conversationId?: string
  from?: string
  fromNormalized?: string
  imdisplayname?: string
  displayName?: string
  messagetype?: string
  type?: string
  content?: string
  contenttype?: string
  originalarrivaltime?: string
  composetime?: string
  clientmessageid?: string
  rootMessageId?: string
  skypeeditedid?: string
  isFromMe?: boolean
  properties?: Record<string, unknown>
  annotationsSummary?: Record<string, unknown>
  [key: string]: unknown
}

export interface RawConversationSummary {
  id?: string
  version?: number
  properties?: Record<string, unknown>
  threadProperties?: Record<string, unknown>
  lastMessage?: RawChatsvcMessage
  [key: string]: unknown
}

export interface CalendarMeetingItem {
  objectId: string
  cleanGlobalObjectId: string | null
  iCalUid: string | null
  eventType: string
  isCancelled: boolean
  skypeTeamsData: string | null
  skypeTeamsMeetingUrl: string | null
  threadId: string | null
  startTime: string | null
  endTime: string | null
  myResponseType: string | null
  subject: string | null
  organizerName: string | null
  organizerAddress: string | null
  location: string | null
  isOnlineMeeting: boolean
  isOrganizer: boolean
  showAs: string | null
  lastModifiedTime: string | null
}

export interface TranscriptRawEntry {
  id?: string
  startOffset?: string
  endOffset?: string
  speakerDisplayName?: string
  speakerId?: string
  text?: string
  rawText?: string
  confidence?: number
  hasBeenEdited?: boolean
  spokenLanguageTag?: string
  roomId?: string
  speechServiceResultId?: string
}

export interface UserShortProfile {
  mri: string
  rawMri?: string
  displayName?: string
  givenName?: string
  surname?: string
  email?: string
  jobTitle?: string
  department?: string
  companyName?: string
  userType?: string
}
