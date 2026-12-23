import Foundation
import Security

/// 网页登录的凭证，放在钥匙串。
nonisolated struct Account: Codable {
    var host: String
    var cookie: String

    /// 登录到期的时间和登录用的邮箱，从凭证里读出来，读不到就不显示。
    var expires: Date? { (claims?["exp"] as? Double).map(Date.init(timeIntervalSince1970:)) }
    var email: String? { claims?["email"] as? String }

    private var claims: [String: Any]? {
        guard let token = cookie.split(separator: "; ").first(where: { $0.hasPrefix("CF_Authorization=") }) else { return nil }
        let parts = token.dropFirst("CF_Authorization=".count).split(separator: ".")
        guard parts.count == 3 else { return nil }
        var body = parts[1].replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
        body += String(repeating: "=", count: (4 - body.count % 4) % 4)
        return Data(base64Encoded: body).flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] }
    }

    private static let slot = "ink.chenge.mailagent.account"
    static func load() -> Account? { Keychain.read(slot) }
    func save() { Keychain.write(self, Self.slot) }
    static func delete() { Keychain.delete(slot) }
}

/// 只存在这台手机上：不进备份，也不会同步到别的设备。
nonisolated enum Keychain {
    private static func query(_ slot: String) -> [CFString: Any] { [kSecClass: kSecClassGenericPassword, kSecAttrService: slot] }

    #if DEBUG && targetEnvironment(macCatalyst)
    /// Mac 窗口版没有正式签名，写不进钥匙串。检查「关掉再打开」时用 `-slots 目录` 换成放在文件里。
    private static func file(_ slot: String) -> URL? { UserDefaults.standard.string(forKey: "slots").map { URL(filePath: $0).appending(path: slot) } }
    #endif

    static func read<T: Decodable>(_ slot: String) -> T? {
        #if DEBUG && targetEnvironment(macCatalyst)
        if let file = file(slot) { return (try? Data(contentsOf: file)).flatMap { try? JSONDecoder().decode(T.self, from: $0) } }
        #endif
        var item: CFTypeRef?
        guard SecItemCopyMatching(query(slot).merging([kSecReturnData: true]) { $1 } as CFDictionary, &item) == errSecSuccess,
              let data = item as? Data else { return nil }
        return try? JSONDecoder().decode(T.self, from: data)
    }

    static func write(_ value: some Encodable, _ slot: String) {
        #if DEBUG && targetEnvironment(macCatalyst)
        if let file = file(slot) { return try! JSONEncoder().encode(value).write(to: file) }
        #endif
        delete(slot)
        let item = query(slot).merging([kSecValueData: try! JSONEncoder().encode(value),
                                        kSecAttrAccessible: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly]) { $1 }
        SecItemAdd(item as CFDictionary, nil)
    }

    static func delete(_ slot: String) {
        #if DEBUG && targetEnvironment(macCatalyst)
        if let file = file(slot) { try? FileManager.default.removeItem(at: file); return }
        #endif
        SecItemDelete(query(slot) as CFDictionary)
    }
}
