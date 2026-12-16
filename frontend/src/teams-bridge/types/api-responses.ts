import type { RawChatsvcMessage, RawConversationSummary } from './teams'

export interface ChatsvcMessagesResponse {
  messages?: RawChatsvcMessage[]
  _metadata?: {
    backwardLink?: string
    syncState?: string
    lastCompleteSegmentStartTime?: number
    lastCompleteSegmentEndTime?: number
    [key: string]: unknown
  }
}

export interface ChatsvcConversationsResponse {
  conversations?: RawConversationSummary[]
  _metadata?: {
    backwardLink?: string
    syncState?: string
    totalCount?: number
    [key: string]: unknown
  }
}

export interface CalendarViewResponse {
  value?: Array<Record<string, unknown>>
  '@odata.count'?: number
}
