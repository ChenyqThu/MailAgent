import Foundation

/// 和助手的对话。放在界面外面，收起对话后回复继续进行，底部的条显示进度。
/// 回复是在 Mac 上写的：手机断开或退出，Mac 会接着写完并存好，手机回来后再取。
@MainActor
final class Assistant {
    static let shared = Assistant()
    static let changed = Notification.Name("Assistant.changed")

    /// 正在问的是哪件事。`anchor` 让这段对话在 Mac 上也归到那封邮件或那件事项下面。
    struct Context: Codable, Equatable {
        enum Anchor: Codable, Equatable { case mail(Int), matter(Int) }
        let name: String, note: String
        var hints: [String]
        var anchor: Anchor?

        static func matter(_ id: Int, _ publicId: String, _ name: String) -> Context {
            Context(name: name, note: "用户正在手机上看事项「\(name)」：public_id=\(publicId)。需要任务、进展和资料时用工具读取。",
                    hints: ["现在到哪一步了", "接下来该做什么"], anchor: .matter(id))
        }

        static func mail(_ id: Int, _ subject: String, from: String? = nil) -> Context {
            Context(name: subject, note: "用户正在手机上看这封邮件：internal_id=\(id)，主题「\(subject)」\(from.map { "，发件人 \($0)" } ?? "")。需要正文时用工具读取。",
                    hints: ["理一下这件事的来龙去脉", "帮我起草一封回复"], anchor: .mail(id))
        }
    }

    struct Turn: Identifiable, Equatable {
        /// `note` 是压缩过的旧对话，只发给模型，不显示。
        enum Role { case me, assistant, note }
        let id: String, role: Role
        var text: String
        var problem: String?
        /// Mac 上存的完整内容，带着助手查过什么。接着问的时候原样发回去。
        var raw: String?
        var isMe: Bool { role == .me }
    }

    private var log: [Turn] = []
    var turns: [Turn] { log.filter { $0.role != .note } }
    private(set) var status = ""
    /// 形象跟着换动作
    private(set) var state = BotState.resting
    /// 助手条和「问助手」按钮上的形象用这个：看过的回复不用再眨眼
    var ambient: BotState { state == .done && !hasNews ? .resting : state }
    private(set) var isRunning = false
    private(set) var isLoading = false
    private(set) var loadProblem: String?
    private(set) var session: Int?
    private(set) var title: String?
    private(set) var context: Context?
    /// 回复写完了，但对话页没开着
    private(set) var hasNews = false
    var isOnScreen = false { didSet { if isOnScreen, hasNews { (hasNews, state) = (false, .resting); post() } } }

    private var job: Task<Void, Never>?, lastPost = Date.distantPast
    /// 换对话时加一，旧任务据此知道自己已经过时
    private var era = 0

    // MARK: 换对话

    /// 开一段新的。上一段如果还在写，Mac 会写完，在历史里能找到。
    func reset(about context: Context? = nil) {
        job?.cancel()
        era += 1
        (log, session, title, status, loadProblem) = ([], nil, nil, "", nil)
        (isRunning, isLoading, hasNews, state) = (false, false, false, .resting)
        self.context = context
        post()
    }

    /// 从某个页面来问。还是同一件事就接着上次的，换了一件就另开一段。
    func turn(to context: Context) {
        if context.name == self.context?.name, context.anchor == self.context?.anchor { return }
        if log.isEmpty, !isLoading { self.context = context; post() } else { reset(about: context) }
    }

    func dropContext() { context = nil; post() }

    func open(_ row: ChatSession) {
        guard row.id != session || loadProblem != nil else { return }
        let about: Context? = if let id = row.anchor_id, let key = row.matter_public_id { .matter(id, key, row.matter_title ?? "事项") }
            else if let id = row.email_id { .mail(id, row.email_subject ?? "邮件") } else { nil }
        restore(row.id, row.name, about)
    }

    /// 取回一段以前的对话。Mac 上如果还在写，就接着等它写完。
    /// - Parameter waiting: 离开时还没写完，取回来以后要提醒一声。
    func restore(_ id: Int, _ title: String?, _ context: Context?, waiting: Bool = false) {
        reset(about: context)
        (session, self.title, isLoading, isRunning, state) = (id, title, true, waiting, waiting ? .checking : .resting)
        post()
        start { [self] in
            do {
                log = try await fetch(id)
                isLoading = false
                try await follow()
            } catch {
                if isLoading, !Task.isCancelled { loadProblem = error.localizedDescription }
                throw error
            }
        }
    }

    func retry() { if let session { restore(session, title, context) } }

    // MARK: 提问

    /// 正在写或者还没取回来时不收新问题，返回 false。
    @discardableResult
    func ask(_ question: String) -> Bool {
        guard !isRunning, !isLoading, loadProblem == nil else { return false }
        let reply = Turn(id: UUID().uuidString, role: .assistant, text: "")
        log += [Turn(id: UUID().uuidString, role: .me, text: question), reply]
        title = title ?? question
        isRunning = true
        (status, state) = ("正在想", .checking)
        post()
        start { [self] in
            do { try await send(reply.id) } catch {
                if Task.isCancelled || error is CancellationError { note(reply.id, "已停止") } else { note(reply.id, error.localizedDescription) }
            }
        } after: { [self] in try await learn() }
        return true
    }

    func stop() {
        job?.cancel()
        guard let session, isRunning else { return }
        Task { _ = try? await API.shared.gateway("POST", "/api/ai/run/stop", [:], ["sessionId": session]) }
    }

    private func start(_ work: @escaping () async throws -> Void, after: (() async throws -> Void)? = nil) {
        era += 1
        let mine = era
        job = Task {
            try? await work()
            guard era == mine else { return }
            let isDone = isRunning && log.last?.isMe == false && log.last?.text.isEmpty == false
            hasNews = isDone && !isOnScreen
            (isRunning, isLoading, status, state) = (false, false, "", isDone && log.last?.problem == nil ? .done : .resting)
            post()
            try? await after?()
        }
    }

    private func send(_ reply: String) async throws {
        if session == nil {
            var ask: [String: Any] = ["backendKind": "ai-sdk", "anchorType": "general"]
            switch context?.anchor {
            case .mail(let id): ask["anchorType"] = "email"; ask["emailId"] = id
            case .matter(let id): ask["anchorType"] = "matter"; ask["matterId"] = id
            case nil: break
            }
            let made: ChatSession = try await API.shared.post("/api/chat/sessions/new", ask)
            session = made.id
        }
        let messages: [[String: Any]] = log.compactMap { turn in
            if let raw = turn.raw, var whole = try? JSONSerialization.jsonObject(with: Data(raw.utf8)) as? [String: Any] {
                whole["id"] = turn.id
                return whole
            }
            return turn.text.isEmpty ? nil : ["id": turn.id, "role": turn.isMe ? "user" : "assistant", "parts": [["type": "text", "text": turn.text]]]
        }
        var body: [String: Any] = ["messages": messages, "sessionId": session!]
        if let context { body["injectedContext"] = context.note }
        var ended = false, missing = "这一条没有送到 Mac，再问一次试试。"
        let question = log.last { $0.isMe }
        do {
            for try await event in try await API.shared.events("/api/ai/chat", body) {
                try Task.checkCancellation()
                switch event["type"] as? String {
                case "text-delta":
                    edit(reply) { $0.text += event["delta"] as? String ?? "" }
                    (status, state) = ("正在写", .drafting)
                    post(often: false)
                case "text-start": edit(reply) { if !$0.text.isEmpty { $0.text += "\n\n" } }
                case "tool-input-start": tell(Self.doing(event["toolName"] as? String ?? ""))
                case "demo-step": tell(event["text"] as? String ?? "")
                case "tool-approval-request": note(reply, "有一步操作要你批准。请在 Mac 上打开这个对话，确认后继续。")
                case "error": ended = true; note(reply, event["errorText"] as? String ?? "助手没有回复成功")
                case "finish", "abort": ended = true
                default: break
                }
            }
        } catch API.Failure.server(code: "E_RUN_ACTIVE", _) {
            missing = "上一条还没写完，这一条没有问出去。再问一次试试。"
        } catch let error as API.Failure where error != .macOffline && error != .noNetwork {
            throw error
        } catch {
            // 手机这头断了。只要对话已经建好，Mac 可能还在写
            try Task.checkCancellation()
        }
        if !ended {
            try await follow()
            // Mac 上没有这一问，就把它留在页面上，免得白打一遍
            if let question, !log.contains(where: { $0.isMe && Self.bare($0.text) == Self.bare(question.text) }) {
                log.removeAll { $0.isMe == false && $0.text.isEmpty }
                log += [question, Turn(id: reply, role: .assistant, text: "", problem: missing)]
            }
            return
        }
        if let turn = log.first(where: { $0.id == reply }), turn.text.isEmpty, turn.problem == nil { note(reply, "助手没有回复内容，再问一次试试。") }
    }

    /// 等 Mac 上那一段写完，再把整段对话取回来。没有在写就直接取。
    private func follow() async throws {
        guard let id = session else { return }
        var waited = false
        while true {
            try Task.checkCancellation()
            do {
                let live = try await API.shared.gateway("GET", "/api/ai/run/active", ["sessionId": "\(id)"])
                let stage = live["liveStage"] as? [String: Any]
                (isRunning, waited) = (true, true)
                switch stage?["stage"] as? String {
                case "writing": tell("正在写", .drafting)
                case "calling-tool": tell(Self.doing(stage?["toolName"] as? String ?? ""))
                default: tell("正在想", .checking)
                }
            } catch API.Failure.server { break } catch let error as API.Failure where error == .macOffline || error == .noNetwork {
                waited = true
                if isRunning { tell("等连上 Mac 再接着显示", .stuck) } else { throw error }
            }
            try await Task.sleep(for: .seconds(2))
        }
        if waited || isRunning {
            // 刚写完时最后一段可能还没存好
            try await Task.sleep(for: .milliseconds(500))
            log = try await fetch(id)
        }
        if let last = log.last, last.isMe { log.append(Turn(id: UUID().uuidString, role: .assistant, text: "", problem: "这次没有写完，再问一次试试。")) }
    }

    private func fetch(_ id: Int) async throws -> [Turn] {
        let rows: [ChatRow] = try await API.shared.get("/api/chat/sessions/\(id)/messages", ["limit": "200"])
        return rows.map(Self.turn)
    }

    /// 写完以后把 Mac 上存的完整内容补到刚才那两条上，下次接着问时助手还记得查过什么。
    private func learn() async throws {
        guard let session else { return }
        let mine = era
        try await Task.sleep(for: .seconds(1))
        var rows = try await fetch(session)
        guard era == mine else { return }
        for i in log.indices where log[i].raw == nil {
            guard let hit = rows.lastIndex(where: { $0.role == log[i].role && Self.bare($0.text) == Self.bare(log[i].text) }) else { continue }
            log[i].raw = rows.remove(at: hit).raw
        }
    }

    private static func bare(_ text: String) -> String { text.filter { !$0.isWhitespace } }

    private static func turn(_ row: ChatRow) -> Turn {
        let whole = row.ui_message_json.flatMap { try? JSONSerialization.jsonObject(with: Data($0.utf8)) as? [String: Any] }
        let parts = whole?["parts"] as? [[String: Any]] ?? []
        let text = parts.filter { $0["type"] as? String == "text" }.compactMap { $0["text"] as? String }.filter { !$0.isEmpty }.joined(separator: "\n\n")
        let role: Turn.Role = row.role == "user" ? .me : row.role == "assistant" ? .assistant : .note
        var turn = Turn(id: "\(row.id)", role: role, text: text.isEmpty ? row.content : text, raw: whole == nil ? nil : row.ui_message_json)
        if turn.text.isEmpty { turn.problem = "这一步没有文字，在 Mac 上能看到做了什么。" }
        return turn
    }

    private static func doing(_ tool: String) -> String {
        if tool.contains("teams") { return "正在看 Teams 消息" }
        if tool.contains("calendar") { return "正在看日程" }
        if tool.contains("matter") { return "正在看事项" }
        if tool.contains("contact") { return "正在查联系人" }
        if tool.contains("attachment") || tool.contains("library") { return "正在看文件" }
        if tool.contains("web") { return "正在查网页" }
        if tool.contains("email") || tool.contains("mail") || tool.contains("thread") { return "正在读邮件" }
        return "正在处理"
    }

    private func edit(_ id: String, _ change: (inout Turn) -> Void) {
        guard let i = log.firstIndex(where: { $0.id == id }) else { return }
        change(&log[i])
    }

    private func note(_ id: String, _ text: String) { edit(id) { $0.problem = text }; post() }
    private func tell(_ text: String, _ state: BotState = .running) { (status, self.state) = (text, state); post() }

    /// 文字到得很密，界面最多每 80 毫秒更新一次。
    private func post(often: Bool = true) {
        guard often || Date.now.timeIntervalSince(lastPost) > 0.08 else { return }
        lastPost = .now
        NotificationCenter.default.post(name: Self.changed, object: nil)
    }
}
