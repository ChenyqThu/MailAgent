import Foundation

/// 和 Mac 上的后端通信。界面只通过这里取数据，示例数据也走同一条路（见 DemoServer）。
@MainActor
final class API {
    static let shared = API()

    enum Failure: LocalizedError, Equatable {
        case needsLogin, notAllowed, unpaired, noNetwork, macOffline
        case server(code: String, message: String)
        case unreadable(String)

        var errorDescription: String? {
            switch self {
            case .needsLogin: "需要重新登录"
            case .notAllowed: "这个邮箱不在 Mac 的允许名单里"
            case .unpaired: "这台手机已经被断开"
            case .noNetwork: "手机没有网络"
            case .macOffline: "连不上你的 Mac"
            case .server(_, let message): message
            case .unreadable: "Mac 返回的内容看不懂，可能要更新 App"
            }
        }
    }

    /// `mac` 是扫码直连，`live` 是网页登录。
    enum Mode { case mac(Pairing), live(host: String, cookie: String), demo }

    /// 连接状态变化时发出，界面据此显示顶部提示。
    static let healthChanged = Notification.Name("API.healthChanged")
    private(set) var health: Failure? {
        didSet { if health != oldValue { NotificationCenter.default.post(name: Self.healthChanged, object: nil) } }
    }

    var mode: Mode = .demo {
        didSet {
            if case .mac(let pairing) = mode { Link.shared.use(pairing) } else { Link.shared.use(nil) }
            session = Self.makeSession(mode)
            health = nil
        }
    }
    private lazy var session = Self.makeSession(mode)
    let cache = ResponseCache()

    var isDemo: Bool { if case .demo = mode { true } else { false } }

    // MARK: 请求

    /// 先回缓存（有的话），再回网络结果。列表页用它做到打开就有内容。
    func load<T: Decodable & Sendable>(_ path: String, _ query: [String: String] = [:], as type: T.Type = T.self,
                                       show: @MainActor (T, _ fromCache: Bool) -> Void) async throws {
        let request = makeRequest("GET", path, query)
        if let data = await cache.read(request.url!), let old: T = try? await Self.decode(data) { show(old, true) }
        try Task.checkCancellation()
        let data = try await perform(request)
        let fresh: T = try await Self.decode(data)
        await cache.write(data, for: request.url!)
        show(fresh, false)
    }

    func get<T: Decodable & Sendable>(_ path: String, _ query: [String: String] = [:]) async throws -> T {
        try await Self.decode(try await perform(makeRequest("GET", path, query)))
    }

    @discardableResult
    func post<T: Decodable & Sendable>(_ path: String, _ body: [String: Any] = [:], headers: [String: String] = [:]) async throws -> T {
        try await Self.decode(try await perform(makeRequest("POST", path, [:], body: body, headers: headers)))
    }

    func put<T: Decodable & Sendable>(_ path: String, _ body: [String: Any]) async throws -> T {
        try await Self.decode(try await perform(makeRequest("PUT", path, [:], body: body)))
    }

    /// 事项类写接口要带一份变更说明和防重复编号，改事项里的内容还要带事项当前的版本号。
    func mutate(_ path: String, _ fields: [String: Any] = [:], method: String = "POST", version: Int? = nil) async throws {
        let key = UUID().uuidString.lowercased()
        var body = fields
        body["mutation"] = ["source": "desktop_ui", "idempotency_key": key, "expected_version": version ?? NSNull(), "reason": NSNull()] as [String: Any]
        let _: Ignored = try await Self.decode(try await perform(makeRequest(method, path, [:], body: body, headers: ["Idempotency-Key": key])))
    }

    /// 助手网关的回答不带外层包装，自己解析。
    func gateway(_ method: String, _ path: String, _ query: [String: String] = [:], _ body: [String: Any]? = nil) async throws -> [String: Any] {
        try JSONSerialization.jsonObject(with: await perform(makeRequest(method, path, query, body: body))) as? [String: Any] ?? [:]
    }

    func file(_ path: String) async throws -> (data: Data, type: String?) {
        let request = makeRequest("GET", path, [:])
        if let hit = await cache.read(request.url!) { return (hit, nil) }
        let (data, response) = try await raw(request)
        await cache.write(data, for: request.url!)
        return (data, response.mimeType)
    }

    /// AI 回复是一行一条的事件流，逐条交给调用方。
    func events(_ path: String, _ body: [String: Any]) async throws -> AsyncThrowingStream<[String: Any], Error> {
        var request = makeRequest("POST", path, [:], body: body)
        request.timeoutInterval = 600
        let bytes: URLSession.AsyncBytes, response: URLResponse
        do { (bytes, response) = try await session.bytes(for: request, delegate: NoRedirect.shared) } catch { throw fail(error) }
        let http = response as! HTTPURLResponse
        guard http.statusCode == 200 else {
            var data = Data()
            for try await byte in bytes { data.append(byte); if data.count > 20_000 { break } }
            throw refuse(http, data)
        }
        health = nil
        return AsyncThrowingStream { continuation in
            let task = Task { @MainActor in
                do {
                    for try await line in bytes.lines where line.hasPrefix("data: ") {
                        let payload = line.dropFirst(6)
                        if payload == "[DONE]" { break }
                        if let event = try? JSONSerialization.jsonObject(with: Data(payload.utf8)) as? [String: Any] {
                            nonisolated(unsafe) let sent = event
                            continuation.yield(sent)
                        }
                    }
                    continuation.finish()
                } catch { continuation.finish(throwing: error) }
            }
            continuation.onTermination = { _ in task.cancel() }
        }
    }

    // MARK: 内部

    private func makeRequest(_ method: String, _ path: String, _ query: [String: String],
                             body: [String: Any]? = nil, headers: [String: String] = [:]) -> URLRequest {
        var parts = URLComponents()
        parts.scheme = "https"
        parts.host = switch mode {
        case .mac(let pairing): pairing.mac.prefix(16) + LinkServer.suffix
        case .live(let host, _): host
        case .demo: DemoServer.host
        }
        // 头像这类地址由后端给出，自带查询参数
        let pieces = path.split(separator: "?", maxSplits: 1).map(String.init)
        parts.percentEncodedPath = pieces[0]
        if pieces.count == 2 { parts.percentEncodedQuery = pieces[1] }
        if !query.isEmpty {
            parts.queryItems = query.sorted { $0.key < $1.key }.map { URLQueryItem(name: $0.key, value: $0.value) }
            // URLComponents 不转义加号，后端会把它读成空格，时区偏移就错了
            parts.percentEncodedQuery = parts.percentEncodedQuery?.replacingOccurrences(of: "+", with: "%2B")
        }
        var request = URLRequest(url: parts.url!, timeoutInterval: 30)
        request.httpMethod = method
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        if case .live(_, let cookie) = mode { request.setValue(cookie, forHTTPHeaderField: "Cookie") }
        if let body {
            request.httpBody = try! JSONSerialization.data(withJSONObject: body)
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        }
        headers.forEach { request.setValue($1, forHTTPHeaderField: $0) }
        return request
    }

    private func perform(_ request: URLRequest) async throws -> Data { try await raw(request).0 }

    private func raw(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        let data: Data, response: URLResponse
        do { (data, response) = try await session.data(for: request, delegate: NoRedirect.shared) } catch { throw fail(error) }
        let http = response as! HTTPURLResponse
        guard (200..<300).contains(http.statusCode), http.mimeType != "text/html" else { throw refuse(http, data) }
        health = nil
        return (data, http)
    }

    /// 直连断了或连回来了。页面这时可能没在读数据，状态要单独更新。
    func linkChanged(online: Bool) {
        health = online ? nil : Link.shared.hasNetwork ? .macOffline : .noNetwork
    }

    private func fail(_ error: Error) -> Error {
        guard let error = error as? URLError else { return error }
        let failure: Failure
        switch error.code {
        case .cancelled: return CancellationError()
        case .notConnectedToInternet, .dataNotAllowed, .internationalRoamingOff: failure = .noNetwork
        case .userAuthenticationRequired: failure = .unpaired
        default: failure = .macOffline
        }
        // 发现被断开时，这一句就会清空内容、回到首次使用的画面，health 随之复位，不能再读它
        health = failure
        return failure
    }

    private func refuse(_ http: HTTPURLResponse, _ data: Data) -> Failure {
        if let body = try? JSONDecoder().decode(Envelope<Ignored>.self, from: data), let error = body.error, http.statusCode != 401 {
            // 403 有两种：邮箱不在名单里要换邮箱，其余是凭证失效
            if http.statusCode == 403, error.code == "E_AUTH_FAILED" {
                if error.message == "email not allowed" { return .notAllowed }
                health = .needsLogin
                return .needsLogin
            }
            if error.code == "E_UNPAIRED" { health = .unpaired; return .unpaired }
            if error.code == "E_BACKEND_DOWN" { health = .macOffline; return .macOffline }
            return .server(code: error.code, message: error.message ?? error.code)
        }
        // 助手网关的错误写法不同：{"error": "E_…", "hint": "…"}
        if let body = try? JSONDecoder().decode([String: String].self, from: data), let code = body["error"] {
            return .server(code: code, message: body["hint"] ?? code)
        }
        // 登录失效时 Cloudflare 会转到登录页；隧道断开时返回 5xx 的网页
        let failure: Failure = switch http.statusCode {
        case 300..<400, 401, 403: .needsLogin
        case 500...: .macOffline
        case 200..<300: .needsLogin
        default: .server(code: "HTTP_\(http.statusCode)", message: "Mac 没有接受这个请求（\(http.statusCode)）")
        }
        switch failure { case .needsLogin, .macOffline: health = failure; default: break }
        return failure
    }

    @concurrent nonisolated static func decode<T: Decodable & Sendable>(_ data: Data) async throws -> T {
        do {
            let envelope = try JSONDecoder().decode(Envelope<T>.self, from: data)
            if let value = envelope.data { return value }
            throw Failure.server(code: envelope.error?.code ?? "E_EMPTY", message: envelope.error?.message ?? "没有内容")
        } catch let error as DecodingError {
            throw Failure.unreadable(error.place)
        }
    }

    private static func makeSession(_ mode: Mode) -> URLSession {
        let config = URLSessionConfiguration.ephemeral
        config.httpShouldSetCookies = false
        config.httpCookieAcceptPolicy = .never
        config.urlCache = nil
        config.waitsForConnectivity = false
        switch mode {
        case .mac: config.protocolClasses = [LinkServer.self]
        case .live: break
        case .demo: config.protocolClasses = [DemoServer.self]
        }
        return URLSession(configuration: config)
    }
}

/// 不跟随跳转：跳到登录页就等于登录失效。
nonisolated final class NoRedirect: NSObject, URLSessionTaskDelegate {
    static let shared = NoRedirect()
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping @Sendable (URLRequest?) -> Void) { completionHandler(nil) }
}

nonisolated struct Envelope<T: Decodable & Sendable>: Decodable, Sendable {
    struct Problem: Decodable, Sendable { let code: String; let message: String? }
    let data: T?
    let error: Problem?
}

nonisolated struct Ignored: Decodable, Sendable { init(from decoder: Decoder) throws {} }

extension DecodingError {
    /// 只留字段路径，不带内容，方便排查又不泄露邮件。
    nonisolated var place: String {
        switch self {
        case .typeMismatch(let type, let c): "\(c.codingPath.map(\.stringValue).joined(separator: ".")) 不是 \(type)"
        case .valueNotFound(_, let c): "\(c.codingPath.map(\.stringValue).joined(separator: ".")) 为空"
        case .keyNotFound(let key, let c): "\((c.codingPath + [key]).map(\.stringValue).joined(separator: ".")) 缺失"
        case .dataCorrupted: "格式错误"
        @unknown default: "未知"
        }
    }
}

/// 最近看过的内容存一份，离线也能看。文件用系统加密，锁屏后读不到。
actor ResponseCache {
    private let folder = URL.cachesDirectory.appending(path: "responses")
    private var memory: [URL: Data] = [:]

    private func file(_ url: URL) -> URL {
        folder.appending(path: Data(url.absoluteString.utf8).reduce(into: UInt64(14_695_981_039_346_656_037)) { $0 = ($0 ^ UInt64($1)) &* 1_099_511_628_211 }.description)
    }

    func read(_ url: URL) -> Data? { memory[url] ?? (url.host == DemoServer.host ? nil : try? Data(contentsOf: file(url))) }

    func write(_ data: Data, for url: URL) {
        guard url.host != DemoServer.host else { return }
        memory[url] = data
        try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        #if os(iOS)
        try? data.write(to: file(url), options: [.atomic, .completeFileProtection])
        #else
        try? data.write(to: file(url), options: .atomic)
        #endif
    }

    func clear() {
        memory = [:]
        try? FileManager.default.removeItem(at: folder)
    }
}
