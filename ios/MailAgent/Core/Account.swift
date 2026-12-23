import Foundation
import Security

/// 这台手机和 Mac 的连接凭证，放在钥匙串，不进备份，也不会同步到别的设备。
struct Account: Codable {
    var host: String
    var cookie: String

    /// 登录到期的时间，从凭证里读出来，读不到就不显示。
    var expires: Date? {
        guard let token = cookie.split(separator: "; ").first(where: { $0.hasPrefix("CF_Authorization=") }) else { return nil }
        let parts = token.dropFirst("CF_Authorization=".count).split(separator: ".")
        guard parts.count == 3 else { return nil }
        var body = parts[1].replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
        body += String(repeating: "=", count: (4 - body.count % 4) % 4)
        guard let data = Data(base64Encoded: body),
              let claims = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let exp = claims["exp"] as? Double else { return nil }
        return Date(timeIntervalSince1970: exp)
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
