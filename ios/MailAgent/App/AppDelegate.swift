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
        window.overrideUserInterfaceStyle = Look.style.trait
        self.window = window
        let defaults = UserDefaults.standard
        #if DEBUG
        if let style = defaults.string(forKey: "style") { window.overrideUserInterfaceStyle = style == "dark" ? .dark : .light }
        #endif
        if defaults.bool(forKey: "demo") {
            enter(.demo)
        } else if let saved {
            enter(saved)
        } else {
            leave()
        }
        window.makeKeyAndVisible()
        NotificationCenter.default.addObserver(self, selector: #selector(healthChanged), name: API.healthChanged, object: nil)
        open(options.urlContexts)
        #if DEBUG
        Bench.start(window)
        #endif
    }

    /// 扫过码就用直连，否则用网页登录。
    private var saved: API.Mode? {
        if let pairing = Pairing.load() { return .mac(pairing) }
        return Account.load().map { .live(host: $0.host, cookie: $0.cookie) }
    }

    func sceneDidEnterBackground(_ scene: UIScene) {
        remember()
        Link.shared.suspend()
    }

    func sceneWillEnterForeground(_ scene: UIScene) { Link.shared.resume(after: "回到前台") }

    /// 用系统相机扫码，或在别的 App 里点了配对链接。
    func scene(_ scene: UIScene, openURLContexts contexts: Set<UIOpenURLContext>) { open(contexts) }

    private func open(_ contexts: Set<UIOpenURLContext>) {
        guard let invite = contexts.first.flatMap({ Invite($0.url.absoluteString) }), var page = window?.rootViewController else { return }
        while let next = page.presentedViewController { page = next }
        page.confirm("连接这台 Mac？", "确认是你自己的 Mac 上刚显示的二维码再继续。", "连接") { page.present(PairController.wrapped(invite), animated: true) }
    }

    /// 在 Mac 上被断开：删掉手机上的内容，回到首次使用的画面。
    @objc private func healthChanged() {
        guard API.shared.health == .unpaired else { return }
        leave()
        window?.rootViewController?.alert("这台手机已经被断开", "手机上的内容已经删除。要继续用，在 Mac 上重新显示二维码再扫一次。")
    }

    static var current: SceneDelegate? {
        UIApplication.shared.connectedScenes.first?.delegate as? SceneDelegate
    }

    func enter(_ mode: API.Mode) {
        remember()
        API.shared.mode = mode
        Assistant.shared.reset()
        Identity.shared.start()
        swap(ShellController(Place.load()))
    }

    private func remember() { (window?.rootViewController as? ShellController)?.root.place.save() }

    /// 断开：删掉当前的凭证和手机上的缓存。断开直连后如果网页登录还在，就回到网页登录，否则回到首次使用的画面。
    func leave() {
        switch API.shared.mode {
        case .mac: Pairing.delete()
        case .live: Account.delete()
        case .demo: break
        }
        Task { await API.shared.cache.clear() }
        Identity.shared.forget()
        window?.rootViewController = nil
        Place.forget()
        if let saved { return enter(saved) }
        API.shared.mode = .demo
        swap(ConnectController())
    }

    private func swap(_ next: UIViewController) {
        guard let window else { return }
        let animated = window.isKeyWindow
        window.rootViewController = next
        if animated { UIView.transition(with: window, duration: 0.25, options: .transitionCrossDissolve) {} }
    }
}
