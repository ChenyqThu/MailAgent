import UIKit

@main
final class AppDelegate: UIResponder, UIApplicationDelegate {
    func application(_ application: UIApplication, configurationForConnecting session: UISceneSession, options: UIScene.ConnectionOptions) -> UISceneConfiguration {
        UISceneConfiguration(name: "Main", sessionRole: session.role)
    }
}

final class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options: UIScene.ConnectionOptions) {
        guard let scene = scene as? UIWindowScene else { return }
        let window = UIWindow(windowScene: scene)
        window.tintColor = Theme.accent
        window.backgroundColor = Theme.canvas
        self.window = window
        let defaults = UserDefaults.standard
        #if DEBUG
        if let style = defaults.string(forKey: "style") { window.overrideUserInterfaceStyle = style == "dark" ? .dark : .light }
        #endif
        if defaults.bool(forKey: "demo") {
            enter(.demo)
        } else if let account = Account.load() {
            enter(.live(host: account.host, cookie: account.cookie))
        } else {
            leave()
        }
        window.makeKeyAndVisible()
        #if DEBUG
        Bench.start(window)
        #endif
    }

    static var current: SceneDelegate? {
        UIApplication.shared.connectedScenes.first?.delegate as? SceneDelegate
    }

    func enter(_ mode: API.Mode) {
        API.shared.mode = mode
        Assistant.shared.reset()
        swap(RootController())
    }

    /// 断开：删掉凭证和手机上的缓存，回到首次使用的画面。
    func leave() {
        Account.delete()
        Task { await API.shared.cache.clear() }
        API.shared.mode = .demo
        swap(ConnectController())
    }

    private func swap(_ next: UIViewController) {
        guard let window else { return }
        let animated = window.rootViewController != nil
        window.rootViewController = next
        if animated { UIView.transition(with: window, duration: 0.25, options: .transitionCrossDissolve) {} }
    }
}
