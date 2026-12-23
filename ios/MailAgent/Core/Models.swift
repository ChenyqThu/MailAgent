import Foundation

// 只写界面用到的字段。后端多给的字段会被忽略，可能缺的字段都是可选。

nonisolated struct Today: Decodable, Sendable {
    struct Reply: Decodable, Sendable, Hashable {
        struct Link: Decodable, Sendable, Hashable { let internalId: Int }
        let id: String, title: String, action: String, meta: String, atIso: String, waitedMs: Double
        let threadId: String?
        let link: Link
    }
    let reply: [Reply]
    let nextHardPoint: AgendaEntry?
    let teamsAttention: [Attention]
}

nonisolated struct Attention: Decodable, Sendable, Hashable {
    let id: Int, conversationId: String, conversationDisplayName: String, reason: String
    let chatType: String?, triggerSenderName: String?, triggerPreview: String?, triggerSentAtMs: Double?
}

nonisolated struct AgendaEntry: Decodable, Sendable, Hashable {
    let id: String, source: String, title: String, startIso: String, allDay: Bool
    let endIso: String?, calendarName: String?
    var start: Date { Dates.parse(startIso) ?? .distantPast }
    var end: Date { endIso.flatMap(Dates.parse) ?? start }
}

nonisolated struct DecisionList: Decodable, Sendable { let items: [Lossy<Decision>] }

nonisolated struct Decision: Decodable, Sendable, Hashable {
    struct Matter: Decodable, Sendable, Hashable { let public_id: String; let title: String; let builtin: String? }
    struct Via: Decodable, Sendable, Hashable { let matter_public_id: String?; let dispatch_id: Int?; let suggestion_id: Int?; let draft_id: Int? }
    struct Review: Decodable, Sendable, Hashable { let summary: String?; let change_count: Int }
    struct Reminder: Decodable, Sendable, Hashable { let attention_kind: String }
    struct Answer: Decodable, Sendable, Hashable { let item_title: String; let question: String?; let options: [String] }
    struct Approve: Decodable, Sendable, Hashable { let tool_name: String?; let agent_title: String?; let session_title: String? }
    struct Start: Decodable, Sendable, Hashable {
        let suggestion_kind: String, title: String, proposed_owner: String, source_kind: String
        let why: String?, next_step: String?
    }
    struct Close: Decodable, Sendable, Hashable {
        struct Item: Decodable, Sendable, Hashable { let item_title: String }
        let items: [Item]
    }
    struct Send: Decodable, Sendable, Hashable {
        let item_title: String, channel: String, to: [String], cc: [String], body: String
        let subject: String?, conversation_name: String?, source_sender: String?, source_excerpt: String?
    }
    let id: String, kind: String, urgency: String, waiting_since_ms: Double
    let matter: Matter?, answer_via: Via
    let review: Review?, reminder: Reminder?, answer: Answer?, approve: Approve?, start: Start?, close: Close?, send: Send?
}

nonisolated struct Mail: Decodable, Sendable, Hashable {
    let internal_id: Int, subject: String, sender: String, is_important: Bool?
    let thread_id: String?, sender_name: String?, date_received: String?, mailbox: String?, snippet: String?
    let ai_priority: String?, ai_action: String?, attach_count: Int?, processing_status: String?
    var is_read: Bool, is_flagged: Bool

    var name: String {
        if let sender_name, !sender_name.isEmpty { return sender_name }
        return sender.split(separator: "<").first.map { $0.trimmingCharacters(in: CharacterSet(charactersIn: " \"")) } ?? sender
    }
    var date: Date? { date_received.flatMap(Dates.parse) }
    /// 后端的值带表情或是英文，统一成四档。
    var priority: String? {
        guard let p = ai_priority else { return nil }
        return if p.contains("紧急") || p == "critical" { "紧急" } else if p.contains("重要") || p == "urgent" || p == "important" { "重要" } else { nil }
    }
    var needsMe: Bool { processing_status != "已完成" && ["需要回复", "需要决策", "需要Review", "需要会议", "需要跟进"].contains(ai_action ?? "") }
}

nonisolated struct MailDetail: Decodable, Sendable {
    let attachments: [Attachment]?
}

nonisolated struct Attachment: Decodable, Sendable, Hashable {
    let id: Int, filename: String, is_inline: Bool
    let size_bytes: Int?, content_id: String?, derived_from: Int?
}

nonisolated struct MailBody: Decodable, Sendable { let content: String?; let truncated: Bool? }

nonisolated struct MailAI: Decodable, Sendable {
    struct Labels: Decodable, Sendable { let ai_summary: String? }
    let labels_raw: Labels?
}

nonisolated struct ConversationList: Decodable, Sendable { let items: [Conversation] }

nonisolated struct Conversation: Decodable, Sendable, Hashable {
    let conversationId: String, chatType: String, displayName: String
    let isMuted: Bool?, isPinned: Bool?, isUnread: Bool?, openAttentionCount: Int?, memberCount: Int?, hasExternalMembers: Bool?
    let lastMessageAtMs: Double?, lastMessagePreview: String?, avatarUrl: String?, localSeenThroughId: Int?
    var isGroup: Bool { chatType != "oneOnOne" }
}

nonisolated struct MessageList: Decodable, Sendable {
    let items: [Message]
    let hasOlder: Bool?, oldestCursor: Int?
}

nonisolated struct Message: Decodable, Sendable, Hashable {
    struct File: Decodable, Sendable, Hashable { let id: Int; let kind: String; let name: String?; let mediaUrl: String? }
    let messageId: Int, isFromMe: Bool, sentAtMs: Double, contentText: String, kind: String
    let senderName: String?, senderMri: String?, quotedPreview: String?, deletedAtMs: Double?, mentionsMe: Bool?
    let attachments: [File]?
}

nonisolated struct Outbound: Decodable, Sendable { let outboundId: String; let status: String; let errorMessage: String?; let serverMessageId: Int? }

nonisolated struct Digest: Decodable, Sendable { let aiSummary: String? }

nonisolated struct ChatSession: Decodable, Sendable { let id: Int }

nonisolated struct SearchPage: Decodable, Sendable { let items: [Lossy<SearchHit>]; let total: Int }

nonisolated struct SearchHit: Decodable, Sendable, Hashable {
    struct Segment: Decodable, Sendable, Hashable { let t: String; let hit: Bool? }
    struct Ref: Decodable, Sendable, Hashable { let internal_id: Int?; let conversation_id: String?; let message_id: Int? }
    let id: String, kind: String, who: String, title: [Segment], snippet: [Segment], ref: Ref
    let date: String?, chat_title: String?
}

/// 列表里有一条读不出来时跳过它，不让整页空白。
nonisolated struct Lossy<T: Decodable & Sendable>: Decodable, Sendable {
    let value: T?
    init(from decoder: Decoder) throws { value = try? T(from: decoder) }
}

nonisolated enum Dates {
    static func parse(_ text: String) -> Date? {
        let text = text.replacingOccurrences(of: " ", with: "T")
        if let d = try? Date(text, strategy: .iso8601) { return d }
        if let d = try? Date(text, strategy: Date.ISO8601FormatStyle(includingFractionalSeconds: true)) { return d }
        // 没写时区的按本机时间
        return try? Date(text.prefix(19) + TimeZone.current.offsetText, strategy: .iso8601)
    }

    static func ms(_ value: Double) -> Date { Date(timeIntervalSince1970: value / 1000) }

    /// 今天只写时间，昨天写「昨天」，更早写日期。
    static func short(_ date: Date?) -> String {
        guard let date else { return "" }
        let calendar = Calendar.current
        if calendar.isDateInToday(date) { return clock(date) }
        if calendar.isDateInYesterday(date) { return "昨天" }
        let p = calendar.dateComponents([.year, .month, .day], from: date)
        return p.year == calendar.component(.year, from: .now) ? "\(p.month!)月\(p.day!)日" : "\(p.year!)/\(p.month!)/\(p.day!)"
    }

    static func clock(_ date: Date) -> String {
        let p = Calendar.current.dateComponents([.hour, .minute], from: date)
        return String(format: "%02d:%02d", p.hour!, p.minute!)
    }

    static func waited(_ ms: Double) -> String {
        let minutes = Int(ms / 60000)
        return minutes < 60 ? "\(max(minutes, 1)) 分钟" : minutes < 1440 ? "\(minutes / 60) 小时" : "\(minutes / 1440) 天"
    }
}

extension TimeZone {
    nonisolated var offsetText: String {
        let s = secondsFromGMT()
        return String(format: "%@%02d:%02d", s < 0 ? "-" : "+", abs(s) / 3600, abs(s) / 60 % 60)
    }
}

extension String {
    /// 用在地址里的一段，会话编号带冒号和 @，要转义。
    nonisolated var segment: String {
        addingPercentEncoding(withAllowedCharacters: .alphanumerics.union(CharacterSet(charactersIn: "-._~"))) ?? self
    }
}
