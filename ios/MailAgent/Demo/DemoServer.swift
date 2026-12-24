import Foundation

/// 示例模式的「后端」：拦下请求，用随 App 附带的虚构数据回答。
/// 界面走的请求和解析与真实模式完全一样，所以示例里能用的，连上 Mac 也能用。
nonisolated final class DemoServer: URLProtocol, @unchecked Sendable {
    static let host = "demo.invalid"

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    private var stopped = false

    override func startLoading() {
        let url = request.url!
        if url.path == "/api/ai/chat" { return stream(DemoStore.shared.answer(to: body)) }
        let result = DemoStore.shared.respond(request.httpMethod ?? "GET", url, body)
        let payload: [String: Any] = result.map { ["status": "success", "data": $0] }
            ?? ["status": "error", "error": ["code": "E_NOT_FOUND", "message": "示例里没有这项内容"]]
        head(result == nil ? 404 : 200, "application/json")
        client?.urlProtocol(self, didLoad: try! JSONSerialization.data(withJSONObject: payload))
        client?.urlProtocolDidFinishLoading(self)
    }

    override func stopLoading() { stopped = true }

    private var body: [String: Any] { (try? JSONSerialization.jsonObject(with: request.sentBody) as? [String: Any]) ?? [:] }

    private func head(_ status: Int, _ type: String) {
        let response = HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: ["Content-Type": type])!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
    }

    private func stream(_ answer: (steps: [String], text: String)) {
        head(200, "text/event-stream")
        var events: [(Double, [String: Any])] = answer.steps.map { (0.9, ["type": "demo-step", "text": $0]) }
        events.append((0.9, ["type": "text-start", "id": "1"]))
        var rest = Substring(answer.text)
        while !rest.isEmpty { events.append((0.03, ["type": "text-delta", "id": "1", "delta": String(rest.prefix(3))])); rest = rest.dropFirst(3) }
        events.append((0.05, ["type": "finish"]))
        send(events[...])
    }

    private func send(_ events: ArraySlice<(Double, [String: Any])>) {
        guard !stopped else { return }
        guard let (wait, event) = events.first else { client?.urlProtocolDidFinishLoading(self); return }
        nonisolated(unsafe) let rest = events.dropFirst()
        let line = "data: \(String(decoding: try! JSONSerialization.data(withJSONObject: event), as: UTF8.self))\n\n"
        client?.urlProtocol(self, didLoad: Data(line.utf8))
        let timer = Timer(timeInterval: wait, repeats: false) { [self] _ in send(rest) }
        RunLoop.current.add(timer, forMode: .common)
    }
}

/// 虚构数据和它的改动。归档、标旗、发消息都会真的改这里，退出 App 后复原。
nonisolated final class DemoStore: @unchecked Sendable {
    static let shared = DemoStore()
    private let lock = NSLock()
    private var data: [String: Any]

    private init() {
        let url = Bundle.main.url(forResource: "demo", withExtension: "json")!
        // 数据里的时间写成「@D-1T18:40」（相对今天的天数），毫秒数写成「@M…」
        let text = try! String(contentsOf: url, encoding: .utf8).replacing(/"@(M?)D(-?\d+)T(\d\d):(\d\d)"/) { m in
            let day = Calendar.current.date(byAdding: .day, value: Int(m.2)!, to: Calendar.current.startOfDay(for: .now))!
            let date = day.addingTimeInterval(Double(Int(m.3)! * 3600 + Int(m.4)! * 60))
            return m.1.isEmpty == false ? "\(Int(date.timeIntervalSince1970 * 1000))" : "\"\(date.ISO8601Format())\""
        }
        data = try! JSONSerialization.jsonObject(with: Data(text.utf8)) as! [String: Any]
        let bulk = UserDefaults.standard.integer(forKey: "bulk")
        if bulk > 0 {
            let mails = rows("mails").filter { $0["hidden"] == nil }
            data["mails"] = (0..<bulk).map { i in mails[i % mails.count].merging(["internal_id": 100_000 + i]) { $1 } }
        }
    }

    private func rows(_ key: String) -> [[String: Any]] { data[key] as! [[String: Any]] }

    private func update(_ key: String, where match: ([String: Any]) -> Bool, _ change: (inout [String: Any]) -> Void) {
        data[key] = rows(key).map { row in var row = row; if match(row) { change(&row) }; return row }
    }

    func respond(_ method: String, _ url: URL, _ body: [String: Any]) -> Any? {
        lock.withLock {
            let path = url.pathComponents.dropFirst(2).map { $0 }
            let query = Dictionary(uniqueKeysWithValues: (URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems ?? []).map { ($0.name, $0.value ?? "") })
            switch path.first {
            case "today": return ["reply": rows("reply"), "teamsAttention": rows("attention"), "nextHardPoint": NSNull()]
            case "decisions": return ["items": rows("decisions")]
            case "agent" where path == ["agent", "assistant-identity"]:
                if method == "PUT" { data["identity"] = body }
                return data["identity"] ?? ["name": NSNull(), "avatar": NSNull()]
            case "assistant": return assistant(method, Array(path.dropFirst()), body)
            case "matters": return matters(method, Array(path.dropFirst()), body)
            case "calendar": return rows("events").filter { ($0["startIso"] as! String) >= query["fromIso"] ?? "" && ($0["startIso"] as! String) < query["toIso"] ?? "~" }
            case "email": return email(method, Array(path.dropFirst()), query, body)
            case "teams": return teams(method, Array(path.dropFirst()), query, body)
            case "search": return search(query["q"] ?? "")
            case "chat": return chat(Array(path.dropFirst()), query, body)
            default: return nil
            }
        }
    }

    private func email(_ method: String, _ path: [String], _ query: [String: String], _ body: [String: Any]) -> Any? {
        if path == ["list-enriched"] {
            var list = rows("mails").filter { $0["hidden"] == nil && $0["mailbox"] as? String == "收件箱" }
            if let read = query["isRead"] { list = list.filter { $0["is_read"] as! Bool == (read == "true") } }
            if let flag = query["isFlagged"] { list = list.filter { $0["is_flagged"] as! Bool == (flag == "true") } }
            return Array(list.dropFirst(Int(query["offset"] ?? "") ?? 0).prefix(Int(query["limit"] ?? "") ?? 100))
        }
        if path.first == "thread", path.count == 2 {
            return rows("mails").filter { $0["thread_id"] as? String == path[1] }.sorted { ($0["date_received"] as! String) < ($1["date_received"] as! String) }
        }
        if path == ["ai-fields"] {
            let ids = (body["internalIds"] as? [Int] ?? []).map(String.init)
            let ai = data["ai"] as! [String: String]
            return Dictionary(uniqueKeysWithValues: ids.map { ($0, ["labels_raw": ["ai_summary": ai[$0] as Any? ?? NSNull()]]) })
        }
        guard let first = path.first, let id = Int(first) else { return nil }
        let isIt = { (row: [String: Any]) in row["internal_id"] as? Int == id }
        switch path.dropFirst().first {
        case nil: return ["attachments": (data["atts"] as! [String: Any])[first] ?? []]
        case "body": return ["content": (data["bodies"] as! [String: String])[first] ?? "", "truncated": false]
        case "flag":
            update("mails", where: isIt) { row in
                if let read = body["isRead"] as? Bool { row["is_read"] = read }
                if let flag = body["isFlagged"] as? Bool { row["is_flagged"] = flag }
            }
            return ["ok": true]
        case "archive": update("mails", where: isIt) { $0["mailbox"] = "存档" }; return ["ok": true]
        default: return nil
        }
    }

    private func teams(_ method: String, _ path: [String], _ query: [String: String], _ body: [String: Any]) -> Any? {
        if path == ["conversations"] {
            var list = rows("convs")
            switch query["filter"] { case "unread": list = list.filter { $0["isUnread"] as! Bool }; default: break }
            return ["items": list.sorted { $0["lastMessageAtMs"] as! Int > $1["lastMessageAtMs"] as! Int }]
        }
        if path.first == "attention" {
            if path.count == 1 { return ["items": rows("attention")] }
            data["attention"] = rows("attention").filter { "\($0["id"]!)" != path[1] }
            return ["ok": true]
        }
        if path.first == "outbound", path.count == 3 {
            var all = data["msgs"] as! [String: [[String: Any]]]
            for (key, list) in all { all[key] = list.filter { $0["outbound"] as? String != path[1] } }
            data["msgs"] = all
            return ["outboundId": path[1], "status": "cancelled"]
        }
        guard path.first == "conversations", path.count == 3 else { return nil }
        let id = path[1], isIt = { (row: [String: Any]) in row["conversationId"] as? String == id }
        var all = data["msgs"] as! [String: [[String: Any]]]
        switch path[2] {
        case "messages":
            // 和真的一样，发出的消息过了撤销时间才出现在会话里
            let now = Int(Date.now.timeIntervalSince1970 * 1000)
            return ["items": (all[id] ?? []).filter { $0["outbound"] == nil || $0["sentAtMs"] as! Int + 10_000 < now }, "hasOlder": false]
        case "outbound": return ["items": []]
        case "digests": return ["items": rows("convs").filter(isIt).map { ["aiSummary": $0["digest"] ?? NSNull()] }]
        case "seen": update("convs", where: isIt) { $0["isUnread"] = false; $0["localSeenThroughId"] = body["messageId"] }; return ["ok": true]
        case "send":
            let key = UUID().uuidString, text = body["bodyMarkdown"] as? String ?? "", now = Int(Date.now.timeIntervalSince1970 * 1000)
            all[id, default: []].append(["messageId": now, "isFromMe": true, "senderName": "我", "sentAtMs": now, "contentText": text, "kind": "text", "outbound": key])
            data["msgs"] = all
            update("convs", where: isIt) { $0["lastMessagePreview"] = text; $0["lastMessageAtMs"] = now; $0["openAttentionCount"] = 0 }
            return ["outboundId": key, "status": "queued", "serverMessageId": now]
        default: return nil
        }
    }

    private func assistant(_ method: String, _ path: [String], _ body: [String: Any]) -> Any? {
        guard path == ["settings"] else { return ["ok": true] }
        let now = (data["assistant"] as! [String: Any]).merging(body) { $1 }
        data["assistant"] = now
        return now
    }

    private func matters(_ method: String, _ path: [String], _ body: [String: Any]) -> Any? {
        let all = rows("matters"), isInbox = { (row: [String: Any]) in row["builtin"] as? String == "inbox" }
        let isOpen = { (row: [String: Any]) in !["done", "canceled"].contains(row["status"] as! String) }
        let inbox = { [self] () -> [String: Any] in
            let box = all.first(where: isInbox)!
            return ["matter": box, "open_item_count": rows("tasks").count { $0["matter"] as? String == box["public_id"] as? String && isOpen($0) }]
        }
        if path.isEmpty { return ["items": all.filter { !isInbox($0) }, "inbox": inbox()] }
        if path == ["inbox"] { return inbox() }
        if path == ["tasks"] {
            return ["items": rows("tasks").compactMap { task -> [String: Any]? in
                guard let matter = all.first(where: { $0["public_id"] as? String == task["matter"] as? String }), isOpen(matter) else { return nil }
                return task.merging(["matter_public_id": matter["public_id"]!, "matter_title": matter["title"]!, "matter_builtin": matter["builtin"]!]) { $1 }
            }]
        }
        let id = path[0], isMine = { (row: [String: Any]) in row["matter"] as? String == id }
        guard let matter = all.first(where: { $0["public_id"] as? String == id }) else { return nil }
        if path.count == 1 { return ["matter": matter, "items": rows("tasks").filter(isMine), "progress": rows("progress").filter(isMine), "resources": rows("links").filter(isMine)] }
        let now = Int(Date.now.timeIntervalSince1970 * 1000)
        switch path[1] {
        case "items" where path.count == 3: update("tasks", where: { "\($0["id"]!)" == path[2] }) { $0["status"] = body["status"]; $0["completed_at"] = body["completed_at"] }
        case "items": data["tasks"] = rows("tasks") + [["id": now, "matter": id, "kind": "action", "title": body["title"]!, "status": "open", "owner_kind": "user", "created_at": now]]
        case "progress": data["progress"] = rows("progress") + [["id": now, "matter": id, "title": body["title"]!, "body": body["body"] ?? NSNull(), "happened_at": now, "actor_kind": "user"]]
        default: break
        }
        return ["ok": true]
    }

    private func chat(_ path: [String], _ query: [String: String], _ body: [String: Any]) -> Any? {
        guard path.first == "sessions", path.count > 1 else { return nil }
        let talks = rows("talks").sorted { $0["updated_at"] as! Int > $1["updated_at"] as! Int }
        let turns = data["turns"] as! [String: [[String: Any]]]
        let full = { (talk: [String: Any]) in talk.merging(["last_message": turns["\(talk["id"]!)"]?.last ?? NSNull()]) { $1 } }
        switch path[1] {
        case "all": return talks.filter { query["matterId"] == nil || query["matterId"] == ($0["anchor_id"] as? Int).map(String.init) }.map(full)
        case "search":
            return talks.compactMap { talk -> [String: Any]? in
                let hits = (turns["\(talk["id"]!)"] ?? []).filter { ($0["content"] as! String).localizedCaseInsensitiveContains(query["q"] ?? "") }
                return hits.isEmpty ? nil : ["session": full(talk), "snippets": hits.map { ["snippet": $0["content"]!] }]
            }
        case "new":
            let matter = rows("matters").first { $0["id"] as? Int == body["matterId"] as? Int }, mail = rows("mails").first { $0["internal_id"] as? Int == body["emailId"] as? Int }
            let id = (talks.map { $0["id"] as! Int }.max() ?? 0) + 1, none = NSNull()
            let talk: [String: Any] = [
                "id": id, "backend_kind": "ai-sdk", "updated_at": Int(Date.now.timeIntervalSince1970 * 1000), "anchor_id": body["matterId"] ?? none, "matter_public_id": matter?["public_id"] ?? none,
                "matter_title": matter?["title"] ?? none, "email_id": body["emailId"] ?? none, "email_subject": mail?["subject"] ?? none
            ]
            data["talks"] = rows("talks") + [talk]
            return talk
        default: return path.count == 3 && path[2] == "messages" ? turns[path[1]] ?? [] : nil
        }
    }

    private func search(_ q: String) -> Any {
        let mark = { (text: String) -> [[String: Any]] in
            guard let r = text.range(of: q, options: .caseInsensitive) else { return [["t": text]] }
            return [["t": String(text[..<r.lowerBound])], ["t": String(text[r]), "hit": true], ["t": String(text[r.upperBound...])]]
        }
        let has = { (row: [String: Any], keys: [String]) in keys.contains { (row[$0] as? String ?? "").localizedCaseInsensitiveContains(q) } }
        var items: [[String: Any]] = rows("mails").filter { $0["hidden"] == nil && has($0, ["subject", "sender_name", "snippet"]) }.map {
            ["id": "mail:\($0["internal_id"]!)", "kind": "mail", "who": $0["sender_name"]!, "title": mark($0["subject"] as! String), "snippet": mark($0["snippet"] as! String), "date": $0["date_received"]!, "ref": ["internal_id": $0["internal_id"]!]]
        }
        for (id, list) in data["msgs"] as! [String: [[String: Any]]] {
            let name = rows("convs").first { $0["conversationId"] as? String == id }?["displayName"] ?? ""
            items += list.filter { has($0, ["contentText", "senderName"]) }.map {
                ["id": "teams:\($0["messageId"]!)", "kind": "teams", "who": $0["senderName"]!, "chat_title": name, "title": mark($0["contentText"] as! String), "snippet": [],
                 "date": Dates.ms(Double($0["sentAtMs"] as! Int)).ISO8601Format(), "ref": ["conversation_id": id, "message_id": $0["messageId"]!]]
            }
        }
        return ["items": items, "total": items.count]
    }

    func answer(to body: [String: Any]) -> (steps: [String], text: String) {
        let last = (body["messages"] as? [[String: Any]])?.last?["parts"] as? [[String: Any]]
        let question = last?.first?["text"] as? String ?? ""
        return lock.withLock {
            let hit = (data["answers"] as! [String: [String: [String]]])[question]
            let text = hit?["out"]?.joined(separator: "\n\n") ?? "现在是示例数据，只准备了几个问题的回答。连上你的 Mac 之后，可以问任何事。"
            var turns = data["turns"] as! [String: [[String: Any]]]
            let id = body["sessionId"] as! Int, now = Int(Date.now.timeIntervalSince1970 * 1000)
            turns["\(id)", default: []] += [["id": now, "role": "user", "content": question], ["id": now + 1, "role": "assistant", "content": text]]
            data["turns"] = turns
            update("talks", where: { $0["id"] as? Int == id }) { $0["updated_at"] = now; if $0["first_user_message"] == nil { $0["first_user_message"] = question } }
            return (hit?["step"] ?? ["正在看相关的邮件和日程"], text)
        }
    }
}
