import Foundation

/// 和助手的对话。放在界面外面，收起对话后回复继续进行，底部的条显示进度。
@MainActor
final class Assistant {
    static let shared = Assistant()
    static let changed = Notification.Name("Assistant.changed")

    struct Context: Equatable { let name: String, note: String; var hints: [String] }
    struct Turn: Identifiable, Equatable {
        let id: String, isMe: Bool
        var text: String
        var problem: String?
    }

    private(set) var turns: [Turn] = []
    private(set) var status = ""
    private(set) var isRunning = false
    var context: Context?
    private var session: Int?, job: Task<Void, Never>?, lastPost = Date.distantPast

    func reset() {
        job?.cancel()
        (turns, session, context, isRunning, status) = ([], nil, nil, false, "")
        post()
    }

    func stop() { job?.cancel() }

    func ask(_ question: String) {
        guard !isRunning else { return }
        turns.append(Turn(id: UUID().uuidString, isMe: true, text: question))
        let reply = Turn(id: UUID().uuidString, isMe: false, text: "")
        turns.append(reply)
        isRunning = true
        status = "正在想"
        post()
        job = Task {
            do { try await run(reply.id) } catch {
                if Task.isCancelled || error is CancellationError { note(reply.id, "已停止") } else { note(reply.id, error.localizedDescription) }
            }
            isRunning = false
            status = ""
            post()
        }
    }

    private func run(_ reply: String) async throws {
        if session == nil {
            let made: ChatSession = try await API.shared.post("/api/chat/sessions/new", ["anchorType": "general", "backendKind": "ai-sdk"])
            session = made.id
        }
        let messages: [[String: Any]] = turns.filter { !$0.text.isEmpty }.map { ["id": $0.id, "role": $0.isMe ? "user" : "assistant", "parts": [["type": "text", "text": $0.text]]] }
        var body: [String: Any] = ["messages": messages, "sessionId": session!]
        if let context { body["injectedContext"] = context.note }
        for try await event in try await API.shared.events("/api/ai/chat", body) {
            try Task.checkCancellation()
            switch event["type"] as? String {
            case "text-delta":
                edit(reply) { $0.text += event["delta"] as? String ?? "" }
                status = "正在写"
                post(often: false)
            case "text-start":
                edit(reply) { if !$0.text.isEmpty { $0.text += "\n\n" } }
            case "tool-input-start":
                status = Self.doing(event["toolName"] as? String ?? "")
                post()
            case "demo-step":
                status = event["text"] as? String ?? ""
                post()
            case "tool-approval-request":
                note(reply, "有一步操作要你批准。请在 Mac 上打开这个对话，确认后继续。")
            case "error":
                note(reply, event["errorText"] as? String ?? "助手没有回复成功")
            default: break
            }
        }
        if let turn = turns.first(where: { $0.id == reply }), turn.text.isEmpty, turn.problem == nil { note(reply, "助手没有回复内容，再问一次试试。") }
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
        guard let i = turns.firstIndex(where: { $0.id == id }) else { return }
        change(&turns[i])
    }

    private func note(_ id: String, _ text: String) { edit(id) { $0.problem = text }; post() }

    /// 文字到得很密，界面最多每 80 毫秒更新一次。
    private func post(often: Bool = true) {
        guard often || Date.now.timeIntervalSince(lastPost) > 0.08 else { return }
        lastPost = .now
        NotificationCenter.default.post(name: Self.changed, object: nil)
    }
}
