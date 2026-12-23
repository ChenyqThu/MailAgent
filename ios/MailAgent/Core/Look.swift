import UIKit

/// 外观和 App 图标。只管这台手机，不影响 Mac。
@MainActor
enum Look {
    enum Style: String, CaseIterable {
        case system, light, dark
        var name: String { switch self { case .system: "跟随系统"; case .light: "浅色"; case .dark: "深色" } }
        var trait: UIUserInterfaceStyle { switch self { case .system: .unspecified; case .light: .light; case .dark: .dark } }
    }

    static var style: Style {
        get { UserDefaults.standard.string(forKey: "look").flatMap(Style.init) ?? .system }
        set {
            UserDefaults.standard.set(newValue.rawValue, forKey: "look")
            for window in UIApplication.shared.connectedScenes.compactMap({ $0 as? UIWindowScene }).flatMap(\.windows) {
                UIView.transition(with: window, duration: 0.25, options: .transitionCrossDissolve) { window.overrideUserInterfaceStyle = newValue.trait }
            }
        }
    }

    /// 编号和图片由 frontend/scripts/app-icons/build.py 生成，和 Mac 上是同一套。
    static let icons = [
        ("classic", "经典"), ("graphite", "石墨"), ("terracotta", "陶土"), ("ocean", "海蓝"), ("matcha", "抹茶"), ("dusk", "黄昏"),
        ("mono", "墨线"), ("blueprint", "蓝图"), ("plush", "毛绒"), ("papercut", "剪纸"), ("pixel", "像素"), ("embroidery", "刺绣")
    ]

    static var icon: String { UIApplication.shared.alternateIconName.map { String($0.dropFirst("AppIcon-".count)) } ?? "classic" }
    static var iconName: String { icons.first { $0.0 == icon }?.1 ?? "经典" }

    static func use(icon id: String) async throws {
        try await UIApplication.shared.setAlternateIconName(id == "classic" ? nil : "AppIcon-\(id)")
    }
}
