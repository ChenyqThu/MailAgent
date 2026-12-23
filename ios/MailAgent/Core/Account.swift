import Foundation
import Security

/// 这台手机和 Mac 的连接凭证，放在钥匙串，不进备份，也不会同步到别的设备。
struct Account: Codable {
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

    private static let query: [CFString: Any] = [kSecClass: kSecClassGenericPassword, kSecAttrService: "ink.chenge.mailagent.account"]

    static func load() -> Account? {
        var item: CFTypeRef?
        guard SecItemCopyMatching(query.merging([kSecReturnData: true]) { $1 } as CFDictionary, &item) == errSecSuccess,
              let data = item as? Data else { return nil }
        return try? JSONDecoder().decode(Account.self, from: data)
    }

    func save() {
        Self.delete()
        let item = Self.query.merging([kSecValueData: try! JSONEncoder().encode(self),
                                       kSecAttrAccessible: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly]) { $1 }
        SecItemAdd(item as CFDictionary, nil)
    }

    static func delete() { SecItemDelete(query as CFDictionary) }
}
