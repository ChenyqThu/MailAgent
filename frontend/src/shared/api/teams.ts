// Microsoft Teams M1 REST + Preload IPC data layer.
// Zero Electron runtime imports (web build safe) — Electron preload bridge is read dynamically
// via `window.api.teams` when running inside Electron desktop.

import { resolveApiBaseUrl } from '@shared/lib/apiBaseUrl'
import type {
  TeamsAuthState,
  TeamsCircuitState,
  TeamsCleanupLegacyResult,
  TeamsIpcActionResult,
  TeamsIpcStatus,
  TeamsPreloadApi
} from '@shared/teamsBridgeContract'

import { request } from './http_client'

export type TeamsChatType = 'oneOnOne' | 'group' | 'meeting' | 'channel' | 'notes'
export type TeamsSyncPolicy = 'full' | 'mentions_only' | 'metadata_only' | 'ignored'
export type TeamsAiPolicy = 'enabled' | 'disabled'
export type TeamsMessageLayout = 'split' | 'left'
export const DEFAULT_TEAMS_DIGEST_MODEL = 'claude-haiku-5-5'
export type TeamsStatusFilter = 'all' | 'attention' | 'mentions' | 'unread'
export type TeamsChatTypeFilter = 'oneOnOne' | 'group' | 'channel' | 'meeting'
/** 接口一次只收一个值，状态和类型同时筛见 TeamsConversationList。 */
export type TeamsConversationFilter = TeamsStatusFilter | TeamsChatTypeFilter

export interface TeamsAccountDto {
  accountId: string
  tenantId: string
  userMri: string
  email: string | null
  displayName: string | null
  region: string | null
  teamsBaseUrl: string | null
  authState: string
  lastRefreshAtMs: number | null
}

export type TeamsSyncPhase =
  | 'idle'
  | 'discovering'
  | 'syncing_messages'
  | 'backfilling'
  | 'error'

export interface TeamsSyncProgressDto {
  phase: TeamsSyncPhase
  startedAtMs: number | null
  updatedAtMs: number | null
  conversationsTotal: number
  conversationsSynced: number
  messagesSynced: number
  currentConversation: string | null
  error: string | null
}

export interface TeamsStatusResponse {
  enabled: boolean
  connected: boolean
  authState: TeamsAuthState | string
  syncPaused: boolean
  circuitState: TeamsCircuitState | string
  circuitResetAtMs: number | null
  autoMarkReadOnView: boolean
  messageLayout?: TeamsMessageLayout
  retentionDays: number | null
  digestEnabled?: boolean
  digestModel?: string
  account: TeamsAccountDto | null
  attentionCount: number
  conversationCount?: number
  legacyDirExists: boolean
  lastSyncAtMs: number | null
  syncProgress?: TeamsSyncProgressDto | null
  interactiveAuthAtMs?: number | null
  authExpiresAtMs?: number | null
  authDaysLeft?: number | null
  bridgePort: number
  queueDepth: { p0: number; p1: number; p2: number } | null
}

/** What the user is looking at; decides how often the backend polls Teams. */
export type TeamsActivityState = 'foreground_teams' | 'foreground_other' | 'background'

export interface TeamsSyncNowResponse {
  triggered: boolean
  alreadyRunning: boolean
  syncProgress: TeamsSyncProgressDto | null
}

export interface TeamsSettingsUpdateBody {
  enabled?: boolean
  syncPaused?: boolean
  autoMarkReadOnView?: boolean
  messageLayout?: TeamsMessageLayout
  retentionDays?: number | null
  digestEnabled?: boolean
  digestModel?: string
  uiLanguage?: 'zh-CN' | 'en-US'
}

export interface TeamsSettingsUpdateResponse {
  enabled: boolean
  syncPaused: boolean
  autoMarkReadOnView: boolean
  messageLayout?: TeamsMessageLayout
  retentionDays: number | null
  digestEnabled?: boolean
  digestModel?: string
  bridgeSynced: boolean
}

export interface TeamsAvatarMemberDto {
  mri: string
  displayName: string | null
  avatarUrl: string | null
}

export interface TeamsConversationSummaryDto {
  accountId: string
  conversationId: string
  chatType: TeamsChatType
  topic: string | null
  displayName: string
  tenantId: string | null
  teamId: string | null
  teamName: string | null
  hasExternalMembers: boolean
  memberCount: number
  rosterKnown?: boolean
  serverReadHorizonId: number | null
  localSeenThroughId: number | null
  syncPolicyUser: TeamsSyncPolicy | null
  syncPolicyEffective: TeamsSyncPolicy
  aiPolicy: TeamsAiPolicy
  isMuted: boolean
  isPinned: boolean
  isFavorite: boolean
  isUnread: boolean
  openAttentionCount: number
  unreadMentionCount: number
  lastMessageId: number | null
  lastMessageAtMs: number | null
  lastMessagePreview: string | null
  lastSyncedAtMs: number | null
  accessStatus: 'ok' | 'forbidden' | 'not_found' | string
  updatedAtMs: number
  teamsWebUrl: string
  avatarUrl?: string | null
  avatarMembers?: TeamsAvatarMemberDto[]
  hasDraft?: boolean
  draftPreview?: string | null
}

export interface TeamsConversationListResponse {
  items: TeamsConversationSummaryDto[]
  total: number
  has_more: boolean
  next_cursor: string | null
}

export interface TeamsConversationMemberDto {
  mri: string
  displayName: string | null
  email: string | null
  role: string | null
  isExternal: boolean
  isBot: boolean
  resolvedAtMs: number
}

export interface TeamsConversationDetailDto extends TeamsConversationSummaryDto {
  composerDraft: string | null
  backfillFloorMs: number | null
  isWatched?: boolean
  members: TeamsConversationMemberDto[]
}

export interface TeamsConversationPolicyResponse {
  conversationId: string
  syncPolicyUser: TeamsSyncPolicy | null
  syncPolicyEffective: TeamsSyncPolicy
  aiPolicy: TeamsAiPolicy
}

export interface TeamsMessageMentionDto {
  ordinal: number
  mentionType: string
  targetMri: string | null
  displayText: string
}

export interface TeamsAttachmentDto {
  id: number
  ordinal: number
  kind: 'image' | 'file' | 'card' | 'sticker' | 'recording' | 'link' | string
  name: string | null
  mime: string | null
  sizeBytes: number | null
  cacheState: 'remote' | 'cached' | 'gone' | string
  mediaUrl: string | null
  libraryFileId?: number | null
  libraryPath?: string | null
}

export interface TeamsMessageDto {
  id: number
  accountId: string
  conversationId: string
  messageId: number
  version: number
  clientMessageId: string | null
  threadRootId: number | null
  kind: 'user' | 'system' | 'call' | 'card' | 'bot' | string
  messageType: string
  senderMri: string | null
  senderName: string | null
  isFromMe: boolean
  sentAtMs: number
  editedAtMs: number | null
  deletedAtMs: number | null
  subject: string | null
  importance: string | null
  contentText: string
  contentHtml: string | null
  quotedMessageId: number | null
  quotedPreview: string | null
  mentionsMe: boolean
  hasAttachments: boolean
  mentions: TeamsMessageMentionDto[]
  attachments: TeamsAttachmentDto[]
  reactions: unknown
  replies: TeamsMessageDto[]
  replyCount: number
  teamsWebUrl: string
}

export interface TeamsMessagesResponse {
  conversationId: string
  chatType: TeamsChatType
  items: TeamsMessageDto[]
  total: number
  has_more: boolean
  next_cursor: string | null
  hasOlder: boolean
  hasNewer: boolean
  oldestCursor: number | null
  newestCursor: number | null
  fetchedFromBridge: boolean
  bridgeStatus: string | null
}

export interface TeamsMarkSeenResponse {
  conversationId: string
  localSeenThroughId: number | null
  serverReadHorizonId: number | null
  syncedToTeams: boolean
}

export type TeamsOutboundStatus =
  | 'draft'
  | 'proposed'
  | 'queued'
  | 'sending'
  | 'sent'
  | 'unknown'
  | 'failed'
  | 'cancelled'
  | 'discarded'

export type TeamsOutboundMentionType =
  | 'person'
  | 'everyone'
  | 'team'
  | 'channel'
  | 'tag'
  | 'bot'

export interface TeamsOutboundMentionInput {
  mentionType?: TeamsOutboundMentionType
  mri: string
  displayName: string
}

export interface TeamsOutboundAttachmentRef {
  stageId: string
  sha256?: string
  filename?: string
  size?: number
  mime?: string
}

export interface TeamsStagedAttachmentDto {
  stageId: string
  filename: string
  size: number
  mime: string
  sha256: string
}

export interface TeamsOutboundItemDto {
  outboundId: string
  clientMessageId: string | null
  conversationId: string
  replyRootId: number | null
  quotedMessageId: number | null
  bodyMarkdown: string
  mentions: TeamsOutboundMentionInput[]
  attachments?: TeamsOutboundAttachmentRef[]
  origin: 'user' | 'ai_draft' | 'ai_auto' | string
  status: TeamsOutboundStatus
  approvedAtMs?: number | null
  sendAtMs: number | null
  serverMessageId: number | null
  errorCode: string | null
  errorMessage: string | null
  createdAtMs: number
  updatedAtMs: number
  readSources?: string[]
  readSourceLabels?: string[]
  crossConversationWarning?: boolean | string | null
  detectedUrls?: string[]
  requiresAudienceConfirm?: boolean
  rosterKnown?: boolean
  memberCount?: number
  hasExternalMembers?: boolean
}

export interface TeamsOutboundListResponse {
  conversationId: string
  items: TeamsOutboundItemDto[]
  total: number
  has_more: boolean
  next_cursor: string | null
}

export interface TeamsSaveDraftResponse {
  conversationId: string
  draft: string | null
  updatedAtMs: number
}

export interface TeamsSendMessageBody {
  bodyMarkdown: string
  replyRootId?: number | null
  quotedMessageId?: number | null
  mentions?: TeamsOutboundMentionInput[]
  attachments?: Array<{ stageId: string }>
  delaySeconds?: number | null
  audienceConfirmed?: boolean
  consumedProposalId?: string | null
}

export interface TeamsDeleteMessageResponse {
  conversationId: string
  messageId: number
  deleted: boolean
  deletedAtMs: number
}

export interface TeamsDigestTopicDto {
  title?: string
  summary?: string
  messageIds?: number[]
  [key: string]: unknown
}

export interface TeamsDigestCitationDto {
  messageId: number
  senderName?: string | null
  sentAtMs?: number | null
  snippet?: string | null
}

export interface TeamsDigestDto {
  id: number
  accountId: string
  conversationId: string
  firstMessageId: number
  lastMessageId: number
  memberMessageIds: number[]
  segmenterVersion: string
  digestKind?: 'unread' | 'today' | string
  status: 'open' | 'closed' | string
  aiSummary: string | null
  aiTopics: TeamsDigestTopicDto[]
  citations: TeamsDigestCitationDto[]
  createdAtMs: number
  updatedAtMs: number
}

export interface TeamsDigestListResponse {
  conversationId: string
  items: TeamsDigestDto[]
  total: number
  has_more: boolean
  next_cursor: string | null
}

export interface TeamsGenerateDigestsBody {
  unreadAfterId?: number | null
  kind?: 'unread' | 'today'
  todayStartMs?: number | null
  locale?: string
  force?: boolean
}

export type TeamsAttentionReason = 'mention' | 'direct_question' | 'ai_request' | string
export type TeamsAttentionState = 'open' | 'answered' | 'dismissed' | 'snoozed' | string

export interface TeamsAttentionItemDto {
  id: number
  accountId: string
  conversationId: string
  conversationDisplayName: string
  chatType: TeamsChatType
  triggerMessageId: number
  triggerThreadRootId: number | null
  triggerSenderMri: string | null
  triggerSenderName: string | null
  triggerPreview: string
  triggerSentAtMs: number
  reason: TeamsAttentionReason
  state: TeamsAttentionState
  answeredByMessageId: number | null
  snoozedUntilMs: number | null
  updatedAtMs: number
  teamsWebUrl: string
  avatarUrl?: string | null
  avatarMembers?: TeamsAvatarMemberDto[]
  hasDraft?: boolean
  draftPreview?: string | null
}

export interface TeamsAttentionListResponse {
  items: TeamsAttentionItemDto[]
  total: number
  has_more: boolean
  next_cursor: string | null
}

export interface TeamsCreateProposalBody {
  conversationId: string
  replyRootId?: number | null
  quotedMessageId?: number | null
  bodyMarkdown: string
  mentions?: TeamsOutboundMentionInput[]
  attachments?: unknown[]
  readSources?: string[]
  originRunId?: string | null
}

export interface TeamsApproveProposalBody {
  bodyMarkdown?: string
  delaySeconds?: number
  audienceConfirmed?: boolean
  crossConversationConfirmed?: boolean
}

export interface TeamsSendApprovedBody {
  conversationId: string
  replyRootId?: number | null
  quotedMessageId?: number | null
  bodyMarkdown: string
  mentions?: TeamsOutboundMentionInput[]
  attachments?: unknown[]
  readSources?: string[]
  originRunId?: string | null
  contentHash: string
  idempotencyKey: string
  approvalToken: string
  approvalContextHash?: string
  expiresAt: number
  audienceConfirmed: boolean
  crossConversationConfirmed?: boolean
  delaySeconds: number
}

export interface TeamsSendApprovedResponse extends TeamsOutboundItemDto {
  conversationName: string
  chatType: TeamsChatType
  memberCount: number
  hasExternalMembers: boolean
  rosterKnown?: boolean
  requiresAudienceConfirm: boolean
  crossConversationWarning: boolean | string | null
  detectedUrls: string[]
  resolvedMentions: TeamsOutboundMentionInput[]
  audienceConfirmed: boolean
  scheduled: boolean
  sent: boolean
  undoWindowSeconds: number
}

export interface TeamsProposalApproveResponse extends TeamsOutboundItemDto {
  conversationName?: string
  chatType?: TeamsChatType
  memberCount?: number
  hasExternalMembers?: boolean
  rosterKnown?: boolean
  requiresAudienceConfirm?: boolean
  crossConversationWarning?: boolean
  readSources?: string[]
  readSourceLabels?: string[]
  warnings?: string[]
  detectedUrls?: string[]
  resolvedMentions?: TeamsOutboundMentionInput[]
}

export interface TeamsOutboundPreflightBody {
  conversationId: string
  replyRootId?: number | null
  quotedMessageId?: number | null
  bodyMarkdown?: string
  mentions?: TeamsOutboundMentionInput[]
  readSources?: string[]
  proposedOutboundId?: string | null
}

export interface TeamsOutboundPreflightResponse {
  accountId?: string
  conversationId: string
  conversationName: string
  chatType: TeamsChatType | string
  memberCount: number
  hasExternalMembers: boolean
  rosterKnown: boolean
  requiresAudienceConfirm: boolean
  crossConversationWarning: boolean
  readSources: string[]
  readSourceLabels?: string[]
  detectedUrls: string[]
  resolvedMentions: TeamsOutboundMentionInput[]
  warnings: string[]
}

export interface TeamsWatchResponse {
  conversationId: string
  watched: boolean
  syncPolicyEffective: TeamsSyncPolicy
}

export type TeamsMeetingLinkSource = 'ics_xprop' | 'teams_goid' | 'manual' | string
export type TeamsMeetingAccessStatus = 'ok' | 'external_forbidden' | 'unknown' | string

export interface TeamsMeetingLinkDto {
  icalUid: string
  threadId: string
  rootMessageId: number | null
  joinUrl: string | null
  linkSource: TeamsMeetingLinkSource
  accessStatus: TeamsMeetingAccessStatus
  linkedAtMs: number
}

export interface TeamsTranscriptSummaryDto {
  id: number
  accountId: string
  threadId: string
  recordingStartMs: number
  recordingEndMs: number | null
  meetingTitle: string | null
  source: 'working_set_files' | 'ams_vtt' | string
  driveId: string | null
  meetingCallId: string | null
  documentLink: string | null
  speakers: string[]
  entryCount: number
  ingestedAtMs: number
  libraryFileId: number | null
}

export interface TeamsTranscriptEntryDto {
  ordinal: number
  startOffsetMs: number
  endOffsetMs: number
  speakerName: string
  text: string
}

export interface TeamsTranscriptDetailResponse extends TeamsTranscriptSummaryDto {
  entries: TeamsTranscriptEntryDto[]
}

export interface TeamsMeetingByEventResponse {
  icalUid: string
  linked: boolean
  link: TeamsMeetingLinkDto | null
  links: TeamsMeetingLinkDto[]
  conversation: TeamsConversationSummaryDto | null
  transcripts: TeamsTranscriptSummaryDto[]
}

export interface TeamsUnlinkMeetingResponse {
  icalUid: string
  threadId: string
  unlinked: boolean
}

export interface TeamsSyncMeetingsResponse {
  icsScanned: number
  icsLinked: number
  calendarViewFetched: number
  calendarViewMatched: number
  bridgeStatus: string | null
}

export interface TeamsSyncTranscriptsResponse {
  status: string
  threadId: string
  transcript: TeamsTranscriptSummaryDto | null
  transcripts: TeamsTranscriptSummaryDto[]
}

export interface TeamsChannelDto {
  accountId: string
  conversationId: string
  teamId: string | null
  teamName: string | null
  topic: string | null
  displayName: string
  isFavorite: boolean
  followed: boolean
  syncPolicyUser: TeamsSyncPolicy | null
  syncPolicyEffective: TeamsSyncPolicy
  accessStatus: string
  lastMessageAtMs: number | null
  updatedAtMs: number
  teamsWebUrl: string
  avatarUrl?: string | null
  avatarMembers?: TeamsAvatarMemberDto[]
  hasDraft?: boolean
  draftPreview?: string | null
}

export interface TeamsChannelListResponse {
  items: TeamsChannelDto[]
  syncedRemote: boolean
  bridgeStatus: string | null
  total: number
  has_more: boolean
  next_cursor: string | null
}

export interface TeamsFollowChannelResponse {
  conversationId: string
  followed: boolean
  isFavorite: boolean
  syncPolicyUser: TeamsSyncPolicy | null
  syncPolicyEffective: TeamsSyncPolicy
}

export interface TeamsContactDensityDto {
  email: string
  mri: string
  displayName: string | null
  jobTitle: string | null
  department: string | null
  companyName: string | null
  isExternal: boolean
  messageCount: number
  lastMessageAtMs: number | null
  conversationCount: number
}

export interface TeamsContactDensityListResponse {
  items: TeamsContactDensityDto[]
  total: number
  has_more: boolean
  next_cursor: string | null
}

export interface TeamsContactSuggestionCreatedDto {
  id: number
  contactId: number
  email: string
  type: string
  field: string
  value: string
  status: string
  evidenceFingerprint: string
}

export interface TeamsSyncContactSuggestionsResponse {
  scannedProfiles: number
  matchedContacts: number
  suggestionsCreated: number
  suggestionsSkipped: number
  suggestions: TeamsContactSuggestionCreatedDto[]
}

export interface TeamsSearchHitDto {
  conversationId: string
  conversationDisplayName: string
  chatType: TeamsChatType
  messageId: number
  threadRootId: number | null
  senderMri: string | null
  senderName: string | null
  sentAtMs: number
  subject: string | null
  contentText: string
  snippet: string
  source: string
  teamsWebUrl: string
}

export interface TeamsSearchResponse {
  query: string
  items: TeamsSearchHitDto[]
  total: number
  totalIndexed: number
  has_more: boolean
  next_cursor: string | null
  warnings: string[]
  remoteIncluded: boolean
  remoteStatus: string | null
}

export interface TeamsContactActivityConversationDto {
  conversationId: string
  displayName: string
  chatType: TeamsChatType
  messageCount: number
  lastMessageAtMs: number | null
  lastMessagePreview: string | null
  memberCount: number
  teamsWebUrl?: string | null
}

export interface TeamsContactActivityResponse {
  contactId: number
  emails: string[]
  primaryMri: string | null
  totalMessageCount: number
  lastMessageAtMs: number | null
  oneOnOneConversationId: string | null
  conversations: TeamsContactActivityConversationDto[]
}

export interface TeamsSaveToLibraryResponse {
  fileId: number
  virtualPath: string
  alreadyArchived: boolean
}

export interface TeamsLibraryProvenanceDto {
  kind: string
  sourceRef: string
  conversationId: string | null
  conversationTitle: string | null
  chatType: string | null
  messageId: number | null
  transcriptId: number | null
  attachmentId: number | null
}

export interface TeamsLibraryRefResponse {
  provenance: TeamsLibraryProvenanceDto | null
}

export interface TeamsMeetingContextEventDto {
  eventId?: number | null
  icalUid: string
  summary: string | null
  dtstart: string | null
  dtend: string | null
  organizer: string | null
}

export interface TeamsMeetingContextResponse {
  linkedEvent: TeamsMeetingContextEventDto | null
  transcriptsCount: number
  latestTranscriptId: number | null
}

export interface TeamsEnsureOneOnOneBody {
  contactId?: number
  mri?: string
  email?: string
  displayName?: string
  conversationId?: string
}

export interface TeamsEnsureOneOnOneResponse {
  conversationId: string
  created: boolean
  conversation: TeamsConversationSummaryDto | null
}

export interface TeamsConversationMembersResponse {
  conversationId: string
  chatType: TeamsChatType
  rosterKnown: boolean
  memberCount: number
  hasExternalMembers: boolean
  syncedRemote: boolean
  items: TeamsConversationMemberDto[]
}

export interface TeamsPersonSuggestionDto {
  mri: string
  displayName: string
  email: string | null
  jobTitle: string | null
  department: string | null
  companyName: string | null
  isExternal: boolean
  avatarUrl: string | null
}

export interface TeamsPeopleSearchResponse {
  query: string
  remoteIncluded: boolean
  items: TeamsPersonSuggestionDto[]
  total: number
  has_more: boolean
  next_cursor: string | null
}

export interface TeamsAddMembersBody {
  mris: string[]
  shareHistoryMode?: 'all' | 'none' | 'days'
  shareHistoryDays?: number
}

export interface TeamsApi {
  status(): Promise<TeamsStatusResponse>
  syncNow(): Promise<TeamsSyncNowResponse>
  reportActivity(state: TeamsActivityState): Promise<{ state: TeamsActivityState }>
  updateSettings(body: TeamsSettingsUpdateBody): Promise<TeamsSettingsUpdateResponse>
  listConversations(opts?: {
    filter?: TeamsConversationFilter
    q?: string
    limit?: number
    offset?: number
    cursor?: string
  }): Promise<TeamsConversationListResponse>
  getConversation(conversationId: string): Promise<TeamsConversationDetailDto>
  updatePolicy(
    conversationId: string,
    body: { syncPolicyUser?: TeamsSyncPolicy | null; aiPolicy?: TeamsAiPolicy }
  ): Promise<TeamsConversationPolicyResponse>
  listMessages(
    conversationId: string,
    opts?: {
      before?: number
      after?: number
      around?: number
      limit?: number
      fetchOlder?: boolean
      localOnly?: boolean
    }
  ): Promise<TeamsMessagesResponse>
  markSeen(
    conversationId: string,
    body: { messageId: number; syncToTeams?: boolean }
  ): Promise<TeamsMarkSeenResponse>
  saveDraft(conversationId: string, draft: string | null): Promise<TeamsSaveDraftResponse>
  sendMessage(conversationId: string, body: TeamsSendMessageBody): Promise<TeamsOutboundItemDto>
  listOutbound(conversationId: string, opts?: { limit?: number }): Promise<TeamsOutboundListResponse>
  cancelOutbound(outboundId: string): Promise<TeamsOutboundItemDto>
  retryOutbound(
    outboundId: string,
    body?: { audienceConfirmed?: boolean }
  ): Promise<TeamsOutboundItemDto>
  discardOutbound(outboundId: string): Promise<TeamsOutboundItemDto>
  deleteMessage(conversationId: string, messageId: number): Promise<TeamsDeleteMessageResponse>
  listDigests(conversationId: string, opts?: { limit?: number }): Promise<TeamsDigestListResponse>
  generateDigests(
    conversationId: string,
    body?: TeamsGenerateDigestsBody
  ): Promise<TeamsDigestListResponse>
  listAttention(opts?: {
    state?: TeamsAttentionState | 'all'
    conversationId?: string
    limit?: number
    offset?: number
  }): Promise<TeamsAttentionListResponse>
  dismissAttention(attentionId: number): Promise<TeamsAttentionItemDto>
  resolveAttention(attentionId: number): Promise<TeamsAttentionItemDto>
  snoozeAttention(
    attentionId: number,
    body?: { snoozedUntilMs?: number; minutes?: number }
  ): Promise<TeamsAttentionItemDto>
  createProposal(body: TeamsCreateProposalBody): Promise<TeamsOutboundItemDto>
  preflightOutbound(body: TeamsOutboundPreflightBody): Promise<TeamsOutboundPreflightResponse>
  approveProposal(
    outboundId: string,
    body?: TeamsApproveProposalBody
  ): Promise<TeamsProposalApproveResponse>
  sendApproved(body: TeamsSendApprovedBody): Promise<TeamsSendApprovedResponse>
  setWatch(conversationId: string, watched: boolean): Promise<TeamsWatchResponse>
  getMeetingByEvent(icalUid: string): Promise<TeamsMeetingByEventResponse>
  linkMeeting(body: {
    icalUid: string
    threadId: string
    rootMessageId?: number | null
    joinUrl?: string | null
  }): Promise<TeamsMeetingLinkDto>
  unlinkMeeting(opts: { icalUid: string; threadId: string }): Promise<TeamsUnlinkMeetingResponse>
  syncMeetings(body?: {
    startDate?: string
    endDate?: string
    includeCalendarView?: boolean
  }): Promise<TeamsSyncMeetingsResponse>
  getTranscript(transcriptId: number): Promise<TeamsTranscriptDetailResponse>
  syncTranscripts(
    conversationId: string,
    body?: { meetingDate?: string; projectLibrary?: boolean; proposeMatterUpdate?: boolean }
  ): Promise<TeamsSyncTranscriptsResponse>
  stageAttachment(body: {
    filename: string
    contentBase64: string
  }): Promise<TeamsStagedAttachmentDto>
  /** 资料库文件或邮件附件直接作为 Teams 附件，不必先下载再上传。两个 id 二选一。 */
  stageExistingFile(body: {
    libraryFileId?: number
    emailAttachmentId?: number
  }): Promise<TeamsStagedAttachmentDto>
  listChannels(opts?: { syncRemote?: boolean; limit?: number }): Promise<TeamsChannelListResponse>
  followChannel(conversationId: string, followed: boolean): Promise<TeamsFollowChannelResponse>
  getContactDensity(opts?: {
    email?: string
    limit?: number
  }): Promise<TeamsContactDensityListResponse>
  syncContactSuggestions(body?: { email?: string }): Promise<TeamsSyncContactSuggestionsResponse>
  search(opts: {
    q: string
    conversationId?: string
    limit?: number
    offset?: number
    includeRemote?: boolean
  }): Promise<TeamsSearchResponse>
  getContactActivity(contactId: number): Promise<TeamsContactActivityResponse>
  saveAttachmentToLibrary(attachmentId: number): Promise<TeamsSaveToLibraryResponse>
  getLibraryRef(sourceRef: string): Promise<TeamsLibraryRefResponse>
  getMeetingContext(conversationId: string): Promise<TeamsMeetingContextResponse>
  ensureOneOnOne(body: TeamsEnsureOneOnOneBody): Promise<TeamsEnsureOneOnOneResponse>
  listMembers(conversationId: string, refresh?: boolean): Promise<TeamsConversationMembersResponse>
  searchPeople(q: string, limit?: number): Promise<TeamsPeopleSearchResponse>
  addMembers(
    conversationId: string,
    body: TeamsAddMembersBody
  ): Promise<TeamsConversationMembersResponse>
}

function seg(value: string): string {
  return encodeURIComponent(value)
}

export function createTeamsApi(baseUrl: string): TeamsApi {
  return {
    status() {
      return request<TeamsStatusResponse>(baseUrl, 'GET', '/teams/status')
    },
    syncNow() {
      return request<TeamsSyncNowResponse>(baseUrl, 'POST', '/teams/sync')
    },
    reportActivity(state) {
      return request(baseUrl, 'PUT', '/teams/activity', { body: { state } })
    },
    updateSettings(body) {
      return request<TeamsSettingsUpdateResponse>(baseUrl, 'POST', '/teams/settings', { body })
    },
    listConversations(opts = {}) {
      return request<TeamsConversationListResponse>(baseUrl, 'GET', '/teams/conversations', {
        query: {
          filter: opts.filter ?? 'all',
          q: opts.q,
          limit: opts.limit ?? 50,
          offset: opts.offset ?? 0,
          cursor: opts.cursor
        }
      })
    },
    getConversation(conversationId) {
      return request<TeamsConversationDetailDto>(
        baseUrl,
        'GET',
        `/teams/conversations/${seg(conversationId)}`
      )
    },
    updatePolicy(conversationId, body) {
      return request<TeamsConversationPolicyResponse>(
        baseUrl,
        'POST',
        `/teams/conversations/${seg(conversationId)}/policy`,
        { body }
      )
    },
    listMessages(conversationId, opts = {}) {
      return request<TeamsMessagesResponse>(
        baseUrl,
        'GET',
        `/teams/conversations/${seg(conversationId)}/messages`,
        {
          query: {
            before: opts.before,
            after: opts.after,
            around: opts.around,
            limit: opts.limit ?? 50,
            fetch_older: opts.fetchOlder,
            localOnly: opts.localOnly
          }
        }
      )
    },
    markSeen(conversationId, body) {
      return request<TeamsMarkSeenResponse>(
        baseUrl,
        'POST',
        `/teams/conversations/${seg(conversationId)}/seen`,
        { body }
      )
    },
    saveDraft(conversationId, draft) {
      return request<TeamsSaveDraftResponse>(
        baseUrl,
        'PUT',
        `/teams/conversations/${seg(conversationId)}/draft`,
        { body: { draft } }
      )
    },
    sendMessage(conversationId, body) {
      return request<TeamsOutboundItemDto>(
        baseUrl,
        'POST',
        `/teams/conversations/${seg(conversationId)}/send`,
        { body }
      )
    },
    listOutbound(conversationId, opts = {}) {
      return request<TeamsOutboundListResponse>(
        baseUrl,
        'GET',
        `/teams/conversations/${seg(conversationId)}/outbound`,
        { query: { limit: opts.limit ?? 50 } }
      )
    },
    cancelOutbound(outboundId) {
      return request<TeamsOutboundItemDto>(
        baseUrl,
        'POST',
        `/teams/outbound/${seg(outboundId)}/cancel`
      )
    },
    retryOutbound(outboundId, body) {
      return request<TeamsOutboundItemDto>(
        baseUrl,
        'POST',
        `/teams/outbound/${seg(outboundId)}/retry`,
        body ? { body } : undefined
      )
    },
    discardOutbound(outboundId) {
      return request<TeamsOutboundItemDto>(
        baseUrl,
        'POST',
        `/teams/outbound/${seg(outboundId)}/discard`
      )
    },
    deleteMessage(conversationId, messageId) {
      return request<TeamsDeleteMessageResponse>(
        baseUrl,
        'DELETE',
        `/teams/conversations/${seg(conversationId)}/messages/${seg(String(messageId))}`
      )
    },
    listDigests(conversationId, opts = {}) {
      return request<TeamsDigestListResponse>(
        baseUrl,
        'GET',
        `/teams/conversations/${seg(conversationId)}/digests`,
        { query: { limit: opts.limit ?? 20 } }
      )
    },
    generateDigests(conversationId, body = {}) {
      return request<TeamsDigestListResponse>(
        baseUrl,
        'POST',
        `/teams/conversations/${seg(conversationId)}/digests/generate`,
        { body }
      )
    },
    listAttention(opts = {}) {
      return request<TeamsAttentionListResponse>(baseUrl, 'GET', '/teams/attention', {
        query: {
          state: opts.state ?? 'open',
          conversation_id: opts.conversationId,
          limit: opts.limit ?? 50,
          offset: opts.offset ?? 0
        }
      })
    },
    dismissAttention(attentionId) {
      return request<TeamsAttentionItemDto>(
        baseUrl,
        'POST',
        `/teams/attention/${seg(String(attentionId))}/dismiss`
      )
    },
    resolveAttention(attentionId) {
      return request<TeamsAttentionItemDto>(
        baseUrl,
        'POST',
        `/teams/attention/${seg(String(attentionId))}/resolve`
      )
    },
    snoozeAttention(attentionId, body) {
      return request<TeamsAttentionItemDto>(
        baseUrl,
        'POST',
        `/teams/attention/${seg(String(attentionId))}/snooze`,
        { body: body ?? {} }
      )
    },
    createProposal(body) {
      return request<TeamsOutboundItemDto>(baseUrl, 'POST', '/teams/proposals', { body })
    },
    preflightOutbound(body) {
      return request<TeamsOutboundPreflightResponse>(baseUrl, 'POST', '/teams/outbound/preflight', {
        body
      })
    },
    approveProposal(outboundId, body) {
      return request<TeamsProposalApproveResponse>(
        baseUrl,
        'POST',
        `/teams/proposals/${seg(outboundId)}/approve`,
        { body: body ?? {} }
      )
    },
    sendApproved(body) {
      return request<TeamsSendApprovedResponse>(baseUrl, 'POST', '/teams/send-approved', {
        body
      })
    },
    setWatch(conversationId, watched) {
      return request<TeamsWatchResponse>(
        baseUrl,
        'POST',
        `/teams/conversations/${seg(conversationId)}/watch`,
        { body: { watched } }
      )
    },
    getMeetingByEvent(icalUid) {
      return request<TeamsMeetingByEventResponse>(
        baseUrl,
        'GET',
        `/teams/meetings/by-event/${seg(icalUid)}`
      )
    },
    linkMeeting(body) {
      return request<TeamsMeetingLinkDto>(baseUrl, 'POST', '/teams/meetings/link', { body })
    },
    unlinkMeeting(opts) {
      return request<TeamsUnlinkMeetingResponse>(baseUrl, 'DELETE', '/teams/meetings/link', {
        query: { icalUid: opts.icalUid, threadId: opts.threadId }
      })
    },
    syncMeetings(body) {
      return request<TeamsSyncMeetingsResponse>(baseUrl, 'POST', '/teams/meetings/sync', {
        body: body ?? {}
      })
    },
    getTranscript(transcriptId) {
      return request<TeamsTranscriptDetailResponse>(
        baseUrl,
        'GET',
        `/teams/transcripts/${seg(String(transcriptId))}`
      )
    },
    syncTranscripts(conversationId, body) {
      return request<TeamsSyncTranscriptsResponse>(
        baseUrl,
        'POST',
        `/teams/conversations/${seg(conversationId)}/transcripts/sync`,
        { body: body ?? {} }
      )
    },
    stageAttachment(body) {
      return request<TeamsStagedAttachmentDto>(baseUrl, 'POST', '/teams/attachments/stage', {
        body
      })
    },
    stageExistingFile(body) {
      return request<TeamsStagedAttachmentDto>(
        baseUrl,
        'POST',
        '/teams/attachments/stage-existing',
        { body }
      )
    },
    listChannels(opts = {}) {
      return request<TeamsChannelListResponse>(baseUrl, 'GET', '/teams/channels', {
        query: {
          sync_remote: opts.syncRemote ?? false,
          limit: opts.limit ?? 200
        }
      })
    },
    followChannel(conversationId, followed) {
      return request<TeamsFollowChannelResponse>(
        baseUrl,
        'POST',
        `/teams/channels/${seg(conversationId)}/follow`,
        { body: { followed } }
      )
    },
    getContactDensity(opts = {}) {
      return request<TeamsContactDensityListResponse>(
        baseUrl,
        'GET',
        '/teams/contacts/density',
        { query: { email: opts.email, limit: opts.limit ?? 200 } }
      )
    },
    syncContactSuggestions(body) {
      return request<TeamsSyncContactSuggestionsResponse>(
        baseUrl,
        'POST',
        '/teams/contacts/sync-suggestions',
        { body: body ?? {} }
      )
    },
    search(opts) {
      return request<TeamsSearchResponse>(baseUrl, 'GET', '/teams/search', {
        query: {
          q: opts.q,
          conversation_id: opts.conversationId,
          limit: opts.limit ?? 30,
          offset: opts.offset ?? 0,
          include_remote: opts.includeRemote ?? false
        }
      })
    },
    getContactActivity(contactId) {
      return request<TeamsContactActivityResponse>(
        baseUrl,
        'GET',
        `/teams/contacts/${seg(String(contactId))}/activity`
      )
    },
    saveAttachmentToLibrary(attachmentId) {
      return request<TeamsSaveToLibraryResponse>(
        baseUrl,
        'POST',
        `/teams/attachments/${seg(String(attachmentId))}/save-to-library`
      )
    },
    getLibraryRef(sourceRef) {
      return request<TeamsLibraryRefResponse>(baseUrl, 'GET', '/teams/library-ref', {
        query: { sourceRef }
      })
    },
    getMeetingContext(conversationId) {
      return request<TeamsMeetingContextResponse>(
        baseUrl,
        'GET',
        `/teams/conversations/${seg(conversationId)}/meeting-context`
      )
    },
    ensureOneOnOne(body) {
      return request<TeamsEnsureOneOnOneResponse>(
        baseUrl,
        'POST',
        '/teams/conversations/ensure-one-on-one',
        { body }
      )
    },
    listMembers(conversationId, refresh = false) {
      return request<TeamsConversationMembersResponse>(
        baseUrl,
        'GET',
        `/teams/conversations/${seg(conversationId)}/members`,
        { query: { refresh } }
      )
    },
    searchPeople(q, limit = 15) {
      return request<TeamsPeopleSearchResponse>(baseUrl, 'GET', '/teams/people/search', {
        query: { q, limit }
      })
    },
    addMembers(conversationId, body) {
      return request<TeamsConversationMembersResponse>(
        baseUrl,
        'POST',
        `/teams/conversations/${seg(conversationId)}/members`,
        { body }
      )
    }
  }
}

let _teamsApiInstance: { baseUrl: string; api: TeamsApi } | null = null

export function getTeamsApi(): TeamsApi {
  const baseUrl = resolveApiBaseUrl()
  if (_teamsApiInstance && _teamsApiInstance.baseUrl === baseUrl) return _teamsApiInstance.api
  const api = createTeamsApi(baseUrl)
  _teamsApiInstance = { baseUrl, api }
  return api
}

/**
 * Resolve a safe local media proxy URL for an attachment ID.
 * NEVER passes through remote AMS / SharePoint / external URLs to the renderer.
 */
export function resolveTeamsMediaUrl(
  mediaUrl: string | null | undefined,
  attachmentId: number
): string {
  const baseUrl = resolveApiBaseUrl().replace(/\/+$/, '')
  if (typeof mediaUrl === 'string' && mediaUrl.startsWith('/api/teams/media/')) {
    return `${baseUrl}${mediaUrl.slice('/api'.length)}`
  }
  return `${baseUrl}/teams/media/${encodeURIComponent(String(attachmentId))}`
}

/**
 * Resolve a safe local avatar proxy URL for a conversation or user MRI.
 * NEVER passes through remote Microsoft/AMS/Graph URLs directly to the renderer.
 */
export function resolveTeamsAvatarUrl(opts: {
  avatarUrl?: string | null
  mri?: string | null
  refreshNonce?: number
}): string | null {
  const baseUrl = resolveApiBaseUrl().replace(/\/+$/, '')
  let path: string | null = null
  if (typeof opts.avatarUrl === 'string' && opts.avatarUrl.startsWith('/api/teams/avatars/')) {
    path = `${baseUrl}${opts.avatarUrl.slice('/api'.length)}`
  } else if (typeof opts.mri === 'string') {
    const clean = opts.mri.trim().toLowerCase()
    if (clean && !clean.startsWith('19:') && !clean.startsWith('48:')) {
      path = `${baseUrl}/teams/avatars/user?mri=${encodeURIComponent(clean)}`
    }
  }
  if (!path) return null
  if (opts.refreshNonce && opts.refreshNonce > 0) {
    const sep = path.includes('?') ? '&' : '?'
    return `${path}${sep}refresh=true&v=${opts.refreshNonce}`
  }
  return path
}

/** Read Electron preload Teams bridge API if present (returns null in web build / tests). */
export function getTeamsPreloadApi(): TeamsPreloadApi | null {
  if (typeof window === 'undefined') return null
  const w = window as unknown as {
    api?: { teams?: TeamsPreloadApi }
    electronAPI?: { teams?: TeamsPreloadApi }
  }
  return w.api?.teams ?? w.electronAPI?.teams ?? null
}

export function unwrapTeamsIpcAction<T>(res: TeamsIpcActionResult<T>): T {
  if (res.ok) return res.data
  const err = new Error(res.error.message) as Error & { code?: string; retryable?: boolean }
  err.code = res.error.code
  err.retryable = res.error.retryable
  throw err
}

export type { TeamsIpcStatus, TeamsCleanupLegacyResult, TeamsPreloadApi }
