/**
 * API endpoint configuration and header utilities.
 * Supports per-service DISCOVER-REGION-GTM URLs (M0 S1) and sanitized browser User-Agent.
 */
import { NOTIFICATIONS_ID } from '../constants'

export const DEFAULT_TEAMS_BASE_URL = 'https://teams.microsoft.com'
export const DEFAULT_SUBSTRATE_BASE_URL = 'https://substrate.office.com'

let activeUserAgent =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36'

export function setBridgeUserAgent(ua?: string): void {
  if (ua && ua.trim()) {
    activeUserAgent = ua
      .replace(/\s+Electron\/[^\s]+/gi, '')
      .replace(/\s+MailAgent\/[^\s]+/gi, '')
      .replace(/\s{2,}/g, ' ')
      .trim()
  }
}

export function getBridgeUserAgent(): string {
  return activeUserAgent
}

export const SUBSTRATE_API = {
  search: `${DEFAULT_SUBSTRATE_BASE_URL}/searchservice/api/v2/query`,
  suggestions: `${DEFAULT_SUBSTRATE_BASE_URL}/search/api/v1/suggestions`,
  frequentContacts: `${DEFAULT_SUBSTRATE_BASE_URL}/search/api/v1/suggestions?scenario=peoplecache`,
  peopleSearch: `${DEFAULT_SUBSTRATE_BASE_URL}/search/api/v1/suggestions?scenario=powerbar`,
  channelSearch: `${DEFAULT_SUBSTRATE_BASE_URL}/search/api/v1/suggestions?scenario=powerbar&setflight=TurnOffMPLSuppressionTeams,EnableTeamsChannelDomainPowerbar&domain=TeamsChannel`
}

export const CHATSVC_API = {
  messages: (
    region: string,
    conversationId: string,
    replyToMessageId?: string,
    baseUrl = DEFAULT_TEAMS_BASE_URL
  ): string => {
    const conversationPath = replyToMessageId
      ? `${conversationId};messageid=${replyToMessageId}`
      : conversationId
    return `${baseUrl}/api/chatsvc/${region}/v1/users/ME/conversations/${encodeURIComponent(conversationPath)}/messages`
  },
  conversation: (region: string, conversationId: string, baseUrl = DEFAULT_TEAMS_BASE_URL): string =>
    `${baseUrl}/api/chatsvc/${region}/v1/users/ME/conversations/${encodeURIComponent(conversationId)}`,
  messageMetadata: (
    region: string,
    conversationId: string,
    messageId: string,
    baseUrl = DEFAULT_TEAMS_BASE_URL
  ): string =>
    `${baseUrl}/api/chatsvc/${region}/v1/users/ME/conversations/${encodeURIComponent(conversationId)}/rcmetadata/${messageId}`,
  editMessage: (
    region: string,
    conversationId: string,
    messageId: string,
    baseUrl = DEFAULT_TEAMS_BASE_URL
  ): string =>
    `${baseUrl}/api/chatsvc/${region}/v1/users/ME/conversations/${encodeURIComponent(conversationId)}/messages/${messageId}`,
  deleteMessage: (
    region: string,
    conversationId: string,
    messageId: string,
    baseUrl = DEFAULT_TEAMS_BASE_URL
  ): string =>
    `${baseUrl}/api/chatsvc/${region}/v1/users/ME/conversations/${encodeURIComponent(conversationId)}/messages/${messageId}?behavior=softDelete`,
  consumptionHorizons: (
    region: string,
    threadId: string,
    baseUrl = DEFAULT_TEAMS_BASE_URL
  ): string =>
    `${baseUrl}/api/chatsvc/${region}/v1/threads/${encodeURIComponent(threadId)}/consumptionhorizons`,
  updateConsumptionHorizon: (
    region: string,
    conversationId: string,
    baseUrl = DEFAULT_TEAMS_BASE_URL
  ): string =>
    `${baseUrl}/api/chatsvc/${region}/v1/users/ME/conversations/${encodeURIComponent(conversationId)}/properties?name=consumptionhorizon`,
  activityFeed: (region: string, baseUrl = DEFAULT_TEAMS_BASE_URL): string =>
    `${baseUrl}/api/chatsvc/${region}/v1/users/ME/conversations/${encodeURIComponent(NOTIFICATIONS_ID)}/messages`,
  messageEmotions: (
    region: string,
    conversationId: string,
    messageId: string,
    baseUrl = DEFAULT_TEAMS_BASE_URL
  ): string =>
    `${baseUrl}/api/chatsvc/${region}/v1/users/ME/conversations/${encodeURIComponent(conversationId)}/messages/${messageId}/properties?name=emotions`,
  createThread: (region: string, baseUrl = DEFAULT_TEAMS_BASE_URL): string =>
    `${baseUrl}/api/chatsvc/${region}/v1/threads`,
  addMembers: (region: string, threadId: string, baseUrl = DEFAULT_TEAMS_BASE_URL): string =>
    `${baseUrl}/api/chatsvc/${region}/v1/threads/${encodeURIComponent(threadId)}/members`,
  singleMessage: (
    region: string,
    conversationId: string,
    messageId: string,
    baseUrl = DEFAULT_TEAMS_BASE_URL
  ): string =>
    `${baseUrl}/api/chatsvc/${region}/v1/users/ME/conversations/${encodeURIComponent(conversationId)}/messages/${messageId}`,
  conversations: (region: string, baseUrl = DEFAULT_TEAMS_BASE_URL): string =>
    `${baseUrl}/api/chatsvc/${region}/v1/users/ME/conversations?view=msnp24Equivalent&pageSize=200`,
  thread: (region: string, threadId: string, baseUrl = DEFAULT_TEAMS_BASE_URL): string =>
    `${baseUrl}/api/chatsvc/${region}/v1/threads/${encodeURIComponent(threadId)}?view=msnp24Equivalent`,
  drafts: (region: string, baseUrl = DEFAULT_TEAMS_BASE_URL): string =>
    `${baseUrl}/api/chatsvc/${region}/v1/users/ME/drafts`
}

export const CALENDAR_API = {
  calendarView: (
    regionPartition: string,
    hasPartition: boolean,
    baseUrl = DEFAULT_TEAMS_BASE_URL
  ): string =>
    hasPartition
      ? `${baseUrl}/api/mt/part/${regionPartition}/v2.1/me/calendars/calendarView`
      : `${baseUrl}/api/mt/${regionPartition}/v2.1/me/calendars/calendarView`
}

export const MT_API = {
  fetchShortProfile: (
    regionPartition: string,
    hasPartition: boolean,
    baseUrl = DEFAULT_TEAMS_BASE_URL
  ): string =>
    hasPartition
      ? `${baseUrl}/api/mt/part/${regionPartition}/beta/users/fetchShortProfile?isMailAddress=false&enableGuest=true&skypeTeamsInfo=true`
      : `${baseUrl}/api/mt/${regionPartition}/beta/users/fetchShortProfile?isMailAddress=false&enableGuest=true&skypeTeamsInfo=true`,
  userProfilePicture: (
    regionPartition: string,
    hasPartition: boolean,
    mriOrId: string,
    displayName?: string,
    baseUrl = DEFAULT_TEAMS_BASE_URL
  ): string => {
    const base = hasPartition
      ? `${baseUrl}/api/mt/part/${regionPartition}/beta/users/${encodeURIComponent(mriOrId)}/profilepicturev2?size=HR96x96`
      : `${baseUrl}/api/mt/${regionPartition}/beta/users/${encodeURIComponent(mriOrId)}/profilepicturev2?size=HR96x96`
    return displayName ? `${base}&displayname=${encodeURIComponent(displayName)}` : base
  }
}

export const TAGS_API = {
  teamTags: (
    regionPartition: string,
    hasPartition: boolean,
    teamId: string,
    baseUrl = DEFAULT_TEAMS_BASE_URL
  ): string =>
    hasPartition
      ? `${baseUrl}/api/mt/part/${regionPartition}/beta/teams/${encodeURIComponent(teamId)}/tags`
      : `${baseUrl}/api/mt/${regionPartition}/beta/teams/${encodeURIComponent(teamId)}/tags`
}

export const CSA_API = {
  conversationFolders: (
    region: string,
    baseUrl = DEFAULT_TEAMS_BASE_URL,
    folderId?: string
  ): string =>
    `${baseUrl}/api/csa/${region}/api/v1/teams/users/me/conversationFolders${folderId ? `/${encodeURIComponent(folderId)}` : ''}?supportsAdditionalSystemGeneratedFolders=true&supportsSliceItems=true`,
  teamsList: (region: string, baseUrl = DEFAULT_TEAMS_BASE_URL): string =>
    `${baseUrl}/api/csa/${region}/api/v3/teams/users/me?isPrefetch=false&enableMembershipSummary=true`,
  customEmojis: (region: string, baseUrl = DEFAULT_TEAMS_BASE_URL): string =>
    `${baseUrl}/api/csa/${region}/api/v1/customemoji/metadata`
}

const GRAPH_BASE_URL = 'https://graph.microsoft.com/v1.0'

export const GRAPH_API = {
  driveUploadContent: (folder: string, fileName: string): string =>
    `${GRAPH_BASE_URL}/me/drive/root:/${encodeURIComponent(folder)}/${encodeURIComponent(fileName)}:/content`,
  driveCreateUploadSession: (folder: string, fileName: string): string =>
    `${GRAPH_BASE_URL}/me/drive/root:/${encodeURIComponent(folder)}/${encodeURIComponent(fileName)}:/createUploadSession`,
  driveItem: (itemId: string): string =>
    `${GRAPH_BASE_URL}/me/drive/items/${encodeURIComponent(itemId)}`,
  driveItemInvite: (itemId: string): string =>
    `${GRAPH_BASE_URL}/me/drive/items/${encodeURIComponent(itemId)}/invite`
}

export function getTeamsHeaders(baseUrl = DEFAULT_TEAMS_BASE_URL): Record<string, string> {
  return {
    'Content-Type': 'application/json',
    Accept: 'application/json',
    Origin: baseUrl,
    Referer: `${baseUrl}/`,
    'User-Agent': activeUserAgent
  }
}

export function getBearerHeaders(
  token: string,
  baseUrl = DEFAULT_TEAMS_BASE_URL
): Record<string, string> {
  return {
    ...getTeamsHeaders(baseUrl),
    Authorization: `Bearer ${token}`
  }
}

export function getSkypeAuthHeaders(
  skypeToken: string,
  authToken: string,
  baseUrl = DEFAULT_TEAMS_BASE_URL
): Record<string, string> {
  return {
    ...getTeamsHeaders(baseUrl),
    Authentication: `skypetoken=${skypeToken}`,
    Authorization: `Bearer ${authToken}`
  }
}

export function getCsaHeaders(
  skypeToken: string,
  csaToken: string,
  baseUrl = DEFAULT_TEAMS_BASE_URL
): Record<string, string> {
  return {
    ...getTeamsHeaders(baseUrl),
    Authentication: `skypetoken=${skypeToken}`,
    Authorization: `Bearer ${csaToken}`
  }
}

export function getMessagingHeaders(
  skypeToken: string,
  authToken: string,
  baseUrl = DEFAULT_TEAMS_BASE_URL
): Record<string, string> {
  return {
    ...getSkypeAuthHeaders(skypeToken, authToken, baseUrl),
    'X-Ms-Client-Version': '1415/1.0.0.2025010401'
  }
}
