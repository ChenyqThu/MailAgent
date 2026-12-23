import CryptoKit
import Foundation
import IrohLib
import Network
import Synchronization

/// 配对后存在手机上的东西：Mac 的公钥和这台手机自己的密钥。
nonisolated struct Pairing: Codable, Sendable {
    var mac: String
    var relay: String?
    /// 上面那台中继不通时再试的
    var backup: String?
    var key: Data
    var name = "MailAgent"

    private static let slot = "ink.chenge.mailagent.pairing"
    static func load() -> Pairing? { Keychain.read(slot) }
    func save() { Keychain.write(self, Self.slot) }
    static func delete() { Keychain.delete(slot) }
}

/// 二维码或配对链接里的内容。
nonisolated struct Invite: Sendable {
    let mac: String, relay: String?, backup: String?, code: String

    init?(_ text: String) {
        guard let parts = URLComponents(string: text.trimmingCharacters(in: .whitespacesAndNewlines)),
              parts.scheme == "mailagent", parts.host == "pair" else { return nil }
        let values = Dictionary((parts.queryItems ?? []).map { ($0.name, $0.value ?? "") }) { $1 }
        guard let id = values["id"], (try? EndpointId.fromString(s: id)) != nil, let code = values["code"], !code.isEmpty else { return nil }
        func relay(_ name: String) -> String? { values[name].flatMap { $0.isEmpty ? nil : $0 } }
        (mac, self.relay, backup, self.code) = (id, relay("relay"), relay("backup"), code)
    }
}

/// 和 Mac 的加密直连。每个请求占一条流：4 字节长度 + JSON 头 + 内容，回复的格式相同。
actor Link {
    static let shared = Link()

    enum Failure: LocalizedError {
        case unpaired, unreachable, refused(String)
        var errorDescription: String? {
            switch self {
            case .unpaired: "这台手机已经被断开"
            case .unreachable: "连不上你的 Mac"
            case .refused(let text): text
            }
        }
    }

    struct Status: Sendable { let direct: Bool, delay: Int }
    struct Head: Decodable, Sendable { let status: Int, type: String }

    /// 连不上之后又连上时发出，页面据此自己刷新。
    nonisolated static let restored = Notification.Name("Link.restored")
    private static let alpn = Data("mailagent/1".utf8)

    /// 界面随时会改的两样，放在锁里，改完立刻对下一个请求生效。
    private struct Wanted { var pairing: Pairing?, asleep: ContinuousClock.Instant?, doubt = false, moved = false }
    private let wanted = Mutex(Wanted())

    private var pairing: Pairing?
    private var endpoint: Endpoint?
    private var live: Connection?
    private var dialing: Task<Connection, Error>?
    private var probing: Task<Void, Never>?
    private var retrying: Task<Void, Never>?
    private(set) var recovery: Double?
    /// 最近一次恢复时，问旧连接和重新接通各用了几秒。
    private var spent = (asking: 0.0, dialing: 0.0)
    private let network = NWPathMonitor()

    private init() {
        let last = Mutex<String?>(nil)
        network.pathUpdateHandler = { path in
            let kind = path.status != .satisfied ? "没有网络" : path.usesInterfaceType(.cellular) ? "手机流量" : "Wi-Fi"
            let old = last.withLock { last in defer { last = kind }; return last }
            if path.status == .satisfied, let old, old != kind { Link.shared.resume(after: "换了网络", moved: true) }
        }
        network.start(queue: .global())
    }

    nonisolated var hasNetwork: Bool { network.currentPath.status != .unsatisfied }

    /// 换成另一台 Mac，或者传空断开。
    nonisolated func use(_ next: Pairing?) {
        wanted.withLock { $0 = Wanted(pairing: next) }
        Task { await settle() }
    }

    /// 切到后台时系统可能收走端口，之后的第一个请求要先确认连接还活着。
    nonisolated func suspend() { wanted.withLock { ($0.asleep, $0.doubt) = (.now, true) } }

    /// 回到前台或换了网络：马上确认连接，不等它自己超时，也不等用户去刷新。
    nonisolated func resume(after event: String, moved: Bool = false) {
        wanted.withLock { if moved { $0.moved = true } else { $0.doubt = true } }
        Task { await recover(event) }
    }

    var status: Status? {
        guard let live, live.closeReason() == nil, let path = live.paths().first(where: \.isSelected) else { return nil }
        return Status(direct: !path.isRelay, delay: Int(path.rttMs))
    }

    // MARK: 连接

    private func settle() {
        let next = wanted.withLock { $0.pairing }
        guard next?.key != pairing?.key || next?.mac != pairing?.mac else { return }
        dialing?.cancel()
        probing?.cancel()
        retrying?.cancel()
        (dialing, probing, retrying, recovery) = (nil, nil, nil, nil)
        hangUp()
        pairing = next
    }

    private func hangUp() {
        if let endpoint { Task { try? await endpoint.close() } }
        (endpoint, live) = (nil, nil)
    }

    private func connection() async throws -> Connection {
        settle()
        let now = wanted.withLock { wanted in
            defer { (wanted.asleep, wanted.doubt, wanted.moved) = (nil, false, false) }
            return wanted
        }
        if now.moved || now.asleep.map({ $0.duration(to: .now) > .seconds(20) }) == true {
            // 换了网络，旧连接要十几秒才发现自己断了；离开久了，Mac 已经挂断。直接重连都比先问一声快
            probing?.cancel()
            probing = nil
            hangUp()
        } else if now.doubt, let live {
            probing = Task {
                let start = ContinuousClock.now
                if (try? await within(1.5) { try await Self.ping(live, note: "") }) == nil, self.live === live { hangUp() }
                spent.asking = start.duration(to: .now) / .seconds(1)
            }
        }
        if let probing { await probing.value; self.probing = nil }
        if let live, live.closeReason() == nil { return live }
        if let dialing { return try await dialing.value }
        let task = Task { try await dial() }
        dialing = task
        defer { if dialing == task { dialing = nil } }
        do { return try await task.value } catch {
            if !(error is CancellationError) { retry() }
            throw error
        }
    }

    /// 每次都换新的本机端口重连，原来的可能已经被系统收走。
    private func dial() async throws -> Connection {
        guard let pairing else { throw Failure.unreachable }
        hangUp()
        let start = ContinuousClock.now
        let mac = try EndpointId.fromString(s: pairing.mac)
        // 只登记二维码里的主中继，平时不去连备用的
        let relay = try pairing.relay.map { try RelayMode.customFromUrls(urls: [$0]) }
        let options = EndpointOptions(preset: relay == nil ? presetN0() : presetMinimal(), secretKey: pairing.key, relayMode: relay)
        let fresh = try await Endpoint.bind(options: options)
        // 2 秒没通就同时从备用中继找 Mac。找到后下面那次连接会自己走过去，这里的结果不用
        let spare = pairing.backup.map { backup in
            Task {
                try await Task.sleep(for: .seconds(2))
                _ = try await fresh.connect(addr: EndpointAddr(id: mac, relayUrl: backup, addresses: []), alpn: Self.alpn)
            }
        }
        defer { spare?.cancel() }
        do {
            let found = try await within(8) { try await fresh.connect(addr: EndpointAddr(id: mac, relayUrl: pairing.relay, addresses: []), alpn: Self.alpn) }
            try Task.checkCancellation()
            (endpoint, live) = (fresh, found)
            spent.dialing = start.duration(to: .now) / .seconds(1)
            watch(found)
            return found
        } catch {
            Task { try? await fresh.close() }
            throw error is CancellationError ? error : Failure.unreachable
        }
    }

    /// 每 5 秒确认一次对方还在。Mac 突然关掉时，连接自己要 30 秒才发现。
    private func watch(_ connection: Connection) {
        Task { _ = await connection.closed(); lost(connection) }
        Task {
            while live === connection {
                try? await Task.sleep(for: .seconds(5))
                guard live === connection else { return }
                if (try? await within(5) { try await Self.ping(connection, note: "") }) == nil { lost(connection) }
            }
        }
    }

    private func lost(_ connection: Connection) {
        guard live === connection else { return }
        hangUp()
        retry()
    }

    /// 断线或连不上时自己重试，Mac 回来后页面自动刷新。
    private func retry() {
        guard retrying == nil else { return }
        retrying = Task {
            defer { retrying = nil }
            for wait in [0.5, 2, 3, 5, 8] + Array(repeating: 15, count: 100) {
                do { try await Task.sleep(for: .seconds(wait)) } catch { return }
                let online = (try? await connection()) != nil
                guard !Task.isCancelled else { return }
                await Self.tell(online: online)
                if online { return }
            }
        }
    }

    @MainActor private static func tell(online: Bool) {
        API.shared.linkChanged(online: online)
        if online { NotificationCenter.default.post(name: restored, object: nil) }
    }

    private func recover(_ event: String) async {
        let start = ContinuousClock.now
        guard let pairing = wanted.withLock({ $0.pairing }) else { return }
        spent = (0, 0)
        async let system = Self.reach(pairing.relay)
        guard let connection = try? await connection() else { return }
        try? await Self.ping(connection, note: "")
        let time = start.duration(to: .now) / .seconds(1)
        recovery = time
        if let retrying {
            retrying.cancel()
            self.retrying = nil
            await Self.tell(online: true)
        }
        guard let status else { return }
        let path = network.currentPath
        let net = (path.usesInterfaceType(.cellular) ? "手机流量" : "Wi-Fi") + (path.supportsIPv4 ? "" : "（只有 IPv6）")
        let note = String(format: "%@后 %.2f 秒恢复，%@，%@，来回 %d 毫秒", event, time, net, status.direct ? "直连" : "经中继", status.delay)
        let parts = String(format: "；问旧连接 %.2f，接通 %.2f，系统连中继 ", spent.asking, spent.dialing)
        let reached = await system.map { String(format: "%.2f", $0) } ?? "失败"
        try? await Self.ping(connection, note: note + parts + reached)
    }

    /// 用系统的网络连一次中继，和直连的用时对比，分清是网络慢还是连接库慢。
    private static func reach(_ relay: String?) async -> Double? {
        guard var parts = relay.flatMap({ URLComponents(string: $0) }), let host = parts.host else { return nil }
        parts.host = host.trimmingCharacters(in: ["."])
        let start = ContinuousClock.now
        let session = URLSession(configuration: .ephemeral)
        defer { session.finishTasksAndInvalidate() }
        guard let url = parts.url, (try? await session.data(for: URLRequest(url: url, timeoutInterval: 8))) != nil else { return nil }
        return start.duration(to: .now) / .seconds(1)
    }

    private static func ping(_ connection: Connection, note: String) async throws {
        _ = try await exchange(connection, ["method": "GET", "path": "/ping", "note": note], Data()).rest()
    }

    // MARK: 请求

    struct Reply: Sendable {
        let head: Head
        let stream: RecvStream
        /// 读下一段，读完返回空。
        func next() async throws -> Data? {
            let data = try await stream.read(sizeLimit: 65_536)
            return data.isEmpty ? nil : data
        }
        func rest() async throws -> Data {
            var all = Data()
            while let part = try await next() { all.append(part) }
            return all
        }
    }

    func send(_ method: String, _ path: String, headers: [String: String], _ body: Data) async throws -> Reply {
        let connection = try await connection()
        do {
            return try await Self.exchange(connection, ["method": method, "path": path, "headers": headers], body)
        } catch {
            throw Self.reason(connection)
        }
    }

    private static func exchange(_ connection: Connection, _ head: [String: Any], _ body: Data) async throws -> Reply {
        let head = try JSONSerialization.data(withJSONObject: head)
        let stream = try await connection.openBi()
        try await stream.send().writeAll(buf: withUnsafeBytes(of: UInt32(head.count).bigEndian) { Data($0) } + head + body)
        try await stream.send().finish()
        let size = try await stream.recv().readExact(size: 4).reduce(0) { $0 << 8 | UInt32($1) }
        guard size < 65_536 else { throw Failure.unreachable }
        return Reply(head: try JSONDecoder().decode(Head.self, from: try await stream.recv().readExact(size: size)), stream: stream.recv())
    }

    private static func reason(_ connection: Connection) -> Failure {
        connection.closeReason()?.contains("unpaired") == true ? .unpaired : .unreachable
    }

    // MARK: 配对

    /// 连上 Mac 并等用户点「允许」。`show` 收到两边要核对的六位数字。
    func pair(_ invite: Invite, name: String, model: String?, show: @MainActor @Sendable (String) -> Void) async throws -> Pairing {
        var pairing = Pairing(mac: invite.mac, relay: invite.relay, backup: invite.backup, key: SecretKey.generate().toBytes())
        let phone = try SecretKey.fromBytes(bytes: pairing.key).public().toBytes()
        use(pairing)
        do {
            let body = try JSONSerialization.data(withJSONObject: ["code": invite.code, "name": name, "model": model ?? ""])
            var misses = 0
            while true {
                let connection: Connection
                do { connection = try await self.connection() } catch {
                    try Task.checkCancellation()
                    misses += 1
                    if misses > 2 { throw error }
                    continue
                }
                try Task.checkCancellation()
                await show(Self.digits(mac: connection.remoteId().toBytes(), phone: phone, code: invite.code))
                // 等待时切到别的 App 会断线，回来后用同一个码接着等
                let data = await withTaskCancellationHandler {
                    try? await Self.exchange(connection, ["method": "POST", "path": "/pair"], body).rest()
                } onCancel: {
                    // 告诉 Mac 不用再等，它随即答复，这里也就结束
                    Task { await self.leave() }
                }
                guard let data else {
                    try Task.checkCancellation()
                    if case .unpaired = Self.reason(connection) { throw Failure.refused("二维码已经失效") }
                    hangUp()
                    continue
                }
                try Task.checkCancellation()
                let answer = try JSONDecoder().decode(Envelope<Welcome>.self, from: data)
                guard let welcome = answer.data else { throw Failure.refused(answer.error?.message ?? "没有配对成功") }
                pairing.name = welcome.name
                return pairing
            }
        } catch {
            use(nil)
            throw error
        }
    }

    private struct Welcome: Decodable, Sendable { let name: String }

    /// 手机这边主动断开时告诉 Mac，让它也删掉记录。
    func unpair() async {
        await leave()
        use(nil)
    }

    /// 连不上就算了。
    private func leave() async {
        if let live { _ = try? await within(2) { try await Self.exchange(live, ["method": "POST", "path": "/unpair"], Data()) } }
    }

    /// 两边各自算出的六位数字，一样才说明没有别的设备抢先扫码。算法和 Mac 端一致。
    static func digits(mac: Data, phone: Data, code: String) -> String {
        let hash = SHA256.hash(data: Data("mailagent/pair\0".utf8) + mac + phone + Data(code.utf8))
        let value = hash.prefix(8).reduce(UInt64(0)) { $0 << 8 | UInt64($1) } % 1_000_000
        return String(format: "%06llu", value)
    }

    /// iroh 的调用不响应取消，到时间就不再等它，让它自己在后面结束。
    private func within<T: Sendable>(_ seconds: Double, _ work: @escaping @Sendable () async throws -> T) async throws -> T {
        let (results, box) = AsyncThrowingStream.makeStream(of: T.self)
        Task { do { box.yield(try await work()); box.finish() } catch { box.finish(throwing: error) } }
        Task { try? await Task.sleep(for: .seconds(seconds)); box.finish(throwing: Failure.unreachable) }
        for try await result in results { return result }
        throw CancellationError()
    }
}

/// 把发给 Mac 的请求接到直连上。界面用的请求和解析与别的连接方式完全一样。
nonisolated final class LinkServer: URLProtocol, @unchecked Sendable {
    static let suffix = ".mac.invalid"

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    private var job: Task<Void, Never>?

    override func startLoading() {
        let url = request.url!, body = request.sentBody, method = request.httpMethod ?? "GET"
        let path = url.path(percentEncoded: true) + (url.query(percentEncoded: true).map { "?" + $0 } ?? "")
        let headers = request.allHTTPHeaderFields ?? [:]
        let port = Port(server: self, loop: CFRunLoopGetCurrent())
        job = Task {
            do {
                let reply = try await Link.shared.send(method, path, headers: headers, body)
                let head = HTTPURLResponse(url: url, statusCode: reply.head.status, httpVersion: nil, headerFields: ["Content-Type": reply.head.type])!
                port.tell { $0.urlProtocol($1, didReceive: head, cacheStoragePolicy: .notAllowed) }
                while let part = try await reply.next(), !Task.isCancelled { port.tell { $0.urlProtocol($1, didLoad: part) } }
                if Task.isCancelled { try? await reply.stream.stop(errorCode: 0) }
                port.tell { $0.urlProtocolDidFinishLoading($1) }
            } catch {
                let code: URLError.Code = if case Link.Failure.unpaired = error { .userAuthenticationRequired }
                    else if Link.shared.hasNetwork { .cannotConnectToHost } else { .notConnectedToInternet }
                port.tell { $0.urlProtocol($1, didFailWithError: URLError(code)) }
            }
        }
    }

    override func stopLoading() { job?.cancel() }

    /// 系统要求在发起请求的那条线程上回话，`LinkServer` 只在那条线程上用。
    private struct Port: @unchecked Sendable {
        let server: LinkServer, loop: CFRunLoop

        func tell(_ work: @escaping (URLProtocolClient, LinkServer) -> Void) {
            CFRunLoopPerformBlock(loop, CFRunLoopMode.commonModes.rawValue) {
                if let client = server.client, server.job?.isCancelled != true { work(client, server) }
            }
            CFRunLoopWakeUp(loop)
        }
    }
}

nonisolated extension URLRequest {
    /// 系统会把请求内容换成数据流，读回来。
    var sentBody: Data {
        var data = httpBody ?? Data()
        guard let stream = httpBodyStream else { return data }
        stream.open()
        defer { stream.close() }
        var buffer = [UInt8](repeating: 0, count: 4096)
        while case let n = stream.read(&buffer, maxLength: buffer.count), n > 0 { data.append(buffer, count: n) }
        return data
    }
}
