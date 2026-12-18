// Microsoft Teams serve-api HTTP methods for the AI Gateway (never contacts Teams Bridge or
// Microsoft directly — every read hits local teams_store.db except searchTeamsPeople, which also
// queries the Teams directory, and every write goes through Python send_guard / TeamsOutboundStore).

import type { DomainHttpCore } from './clientCore'
import type {
  DomainTeamsAttachmentReadData,
  DomainTeamsAttachmentReadRequest,
  DomainTeamsConversationDetail,
  DomainTeamsDigestList,
  DomainTeamsMentionWire,
  DomainTeamsMessagesList,
  DomainTeamsOutboundResult,
  DomainTeamsPeopleSearchData,
  DomainTeamsProposalRequest,
  DomainTeamsSearchData,
  DomainTeamsSendApprovedRequest,
  DomainTeamsStagedAttachment
} from './domainTypes'

export interface DomainTeamsPreflightRequest {
  conversationId: string
  replyRootId?: number | null
  quotedMessageId?: number | null
  bodyMarkdown: string
  mentions?: DomainTeamsMentionWire[]
  readSources: string[]
}

export interface DomainTeamsPreflightData {
  accountId?: string
  conversationId: string
  conversationName?: string
  chatType?: string
  memberCount?: number
  hasExternalMembers?: boolean
  rosterKnown?: boolean
  requiresAudienceConfirm?: boolean
  crossConversationWarning?: boolean
  readSources?: string[]
  readSourceLabels?: string[]
  detectedUrls?: string[]
  resolvedMentions?: DomainTeamsMentionWire[]
}

export interface TeamsMethods {
  searchTeamsMessages(
    params: { q: string; conversationId?: string; limit?: number; offset?: number; aiOnly?: boolean },
    signal?: AbortSignal
  ): Promise<DomainTeamsSearchData>
  getTeamsConversation(
    conversationId: string,
    signal?: AbortSignal
  ): Promise<DomainTeamsConversationDetail>
  listTeamsMessages(
    conversationId: string,
    params?: { before?: number; after?: number; around?: number; limit?: number },
    signal?: AbortSignal
  ): Promise<DomainTeamsMessagesList>
  readTeamsAttachment(
    attachmentId: number,
    req?: DomainTeamsAttachmentReadRequest,
    signal?: AbortSignal
  ): Promise<DomainTeamsAttachmentReadData>
  listTeamsDigests(
    conversationId: string,
    params?: { limit?: number },
    signal?: AbortSignal
  ): Promise<DomainTeamsDigestList>
  searchTeamsPeople(
    params: { q: string; limit?: number },
    signal?: AbortSignal
  ): Promise<DomainTeamsPeopleSearchData>
  ensureTeamsOneOnOne(conversationId: string, signal?: AbortSignal): Promise<void>
  stageTeamsFile(
    req: { libraryFileId?: number; emailAttachmentId?: number },
    signal?: AbortSignal
  ): Promise<DomainTeamsStagedAttachment>
  createTeamsProposal(
    req: DomainTeamsProposalRequest,
    signal?: AbortSignal
  ): Promise<DomainTeamsOutboundResult>
  preflightTeamsOutbound(
    req: DomainTeamsPreflightRequest,
    signal?: AbortSignal
  ): Promise<DomainTeamsPreflightData>
  sendTeamsApproved(
    req: DomainTeamsSendApprovedRequest,
    signal?: AbortSignal
  ): Promise<DomainTeamsOutboundResult>
}

export function createTeamsMethods(http: DomainHttpCore): TeamsMethods {
  return {
    /** Local FTS5 search over teams_store.db (includeRemote defaults strictly false). */
    searchTeamsMessages(
      params: {
        q: string
        conversationId?: string
        limit?: number
        offset?: number
        aiOnly?: boolean
      },
      signal?: AbortSignal
    ): Promise<DomainTeamsSearchData> {
      return http.req<DomainTeamsSearchData>('GET', '/teams/search', {
        query: {
          q: params.q,
          conversation_id: params.conversationId,
          limit: params.limit,
          offset: params.offset,
          include_remote: false,
          ...(params.aiOnly !== undefined ? { aiOnly: params.aiOnly } : {})
        },
        signal
      })
    },

    /** Fetch authoritative conversation metadata + roster from teams_store.db. */
    getTeamsConversation(
      conversationId: string,
      signal?: AbortSignal
    ): Promise<DomainTeamsConversationDetail> {
      return http.req<DomainTeamsConversationDetail>(
        'GET',
        `/teams/conversations/${encodeURIComponent(conversationId)}`,
        { signal }
      )
    },

    /** Local DB conversation messages with bi-directional cursors (strictly local-only, never sets fetch_older). */
    listTeamsMessages(
      conversationId: string,
      params?: { before?: number; after?: number; around?: number; limit?: number },
      signal?: AbortSignal
    ): Promise<DomainTeamsMessagesList> {
      return http.req<DomainTeamsMessagesList>(
        'GET',
        `/teams/conversations/${encodeURIComponent(conversationId)}/messages`,
        {
          query: {
            before: params?.before,
            after: params?.after,
            around: params?.around,
            limit: params?.limit,
            fetch_older: false,
            localOnly: true,
            local_only: true
          },
          signal
        }
      )
    },

    /** Archive/extract/OCR (and optional multimodal image read) for one Teams attachment. */
    readTeamsAttachment(
      attachmentId: number,
      req: DomainTeamsAttachmentReadRequest = {},
      signal?: AbortSignal
    ): Promise<DomainTeamsAttachmentReadData> {
      return http.req<DomainTeamsAttachmentReadData>(
        'POST',
        `/teams/attachments/${encodeURIComponent(String(attachmentId))}/read`,
        {
          body: req,
          signal
        }
      )
    },

    /** Fetch local AI digests for a conversation. */
    listTeamsDigests(
      conversationId: string,
      params?: { limit?: number },
      signal?: AbortSignal
    ): Promise<DomainTeamsDigestList> {
      return http.req<DomainTeamsDigestList>(
        'GET',
        `/teams/conversations/${encodeURIComponent(conversationId)}/digests`,
        {
          query: { limit: params?.limit },
          signal
        }
      )
    },

    /** Find people in the local cache and the Teams directory, with the ID of your 1:1 chat. */
    searchTeamsPeople(
      params: { q: string; limit?: number },
      signal?: AbortSignal
    ): Promise<DomainTeamsPeopleSearchData> {
      return http.req<DomainTeamsPeopleSearchData>('GET', '/teams/people/search', {
        query: { q: params.q, limit: params.limit },
        signal
      })
    },

    /** Open the 1:1 chat if it does not exist yet (the other person sees nothing until a message is sent). */
    async ensureTeamsOneOnOne(conversationId: string, signal?: AbortSignal): Promise<void> {
      await http.req('POST', '/teams/conversations/ensure-one-on-one', {
        body: { conversationId },
        signal
      })
    },

    /** Copy a library file or an email attachment into staging so a Teams message can carry it. */
    stageTeamsFile(
      req: { libraryFileId?: number; emailAttachmentId?: number },
      signal?: AbortSignal
    ): Promise<DomainTeamsStagedAttachment> {
      return http.req<DomainTeamsStagedAttachment>('POST', '/teams/attachments/stage-existing', {
        body: req,
        signal
      })
    },

    /** Create an agent-originated pending reply proposal (status='proposed', never sends). */
    createTeamsProposal(
      req: DomainTeamsProposalRequest,
      signal?: AbortSignal
    ): Promise<DomainTeamsOutboundResult> {
      return http.req<DomainTeamsOutboundResult>('POST', '/teams/proposals', {
        body: req,
        signal
      })
    },

    /** Server-side preflight for Floor #3/#4/#6/#8 metadata before user approval. */
    preflightTeamsOutbound(
      req: DomainTeamsPreflightRequest,
      signal?: AbortSignal
    ): Promise<DomainTeamsPreflightData> {
      return http.req<DomainTeamsPreflightData>('POST', '/teams/outbound/preflight', {
        body: req,
        signal
      })
    },

    /** Submit a blocking-approved Teams send after TS double-guard signing -> Python 10-floor verification. */
    sendTeamsApproved(
      req: DomainTeamsSendApprovedRequest,
      signal?: AbortSignal
    ): Promise<DomainTeamsOutboundResult> {
      return http.req<DomainTeamsOutboundResult>('POST', '/teams/send-approved', {
        body: req,
        signal
      })
    }
  }
}
