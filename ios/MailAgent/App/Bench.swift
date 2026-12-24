#if DEBUG
import UIKit

/// 真机检查用的启动参数，只在调试版里有：
/// `-demo YES` 直接进示例，`-open teams` 打开某一页，`-open drawer/2/0` 打开抽屉再点第三组第一行，`-style dark` 指定深浅色，
/// `-bulk 5000` 造出很多行，`-scroll YES` 自动滚动并报告掉帧，
/// `-pair 配对链接` 等于粘贴链接，配对好以后再执行其他参数，
/// `-wake 30` 当作切到后台，三十秒后回到前台，检查重连和回到原处，`-wakeat 9` 指定第几秒切走，
/// `-tap 发送,撤销` 依次点按钮或列表里的一行，`-type 文字` 再往最上面的输入框写字并发出，`-shot 名字` 把画面存到临时目录。
@MainActor
enum Bench {
    private static var meter: Meter?

    private static func say(_ text: String) { FileHandle.standardError.write(Data((text + "\n").utf8)) }

    static func start(_ window: UIWindow) {
        let defaults = UserDefaults.standard
        #if targetEnvironment(macCatalyst)
        // 在 Mac 上按手机的尺寸和布局运行
        window.traitOverrides.horizontalSizeClass = .compact
        window.windowScene?.sizeRestrictions?.minimumSize = CGSize(width: 393, height: 852)
        window.windowScene?.sizeRestrictions?.maximumSize = CGSize(width: 393, height: 852)
        #endif
        if let name = defaults.string(forKey: "shot") {
            Task {
                try? await Task.sleep(for: .seconds(max(defaults.double(forKey: "after"), 4)))
                let window = top(window)
                let image = UIGraphicsImageRenderer(bounds: window.bounds).image { _ in window.drawHierarchy(in: window.bounds, afterScreenUpdates: true) }
                let file = URL.temporaryDirectory.appending(path: "\(name).png")
                try? image.pngData()?.write(to: file)
                say("SHOT \(file.path())")
            }
        }
        if defaults.double(forKey: "wake") > 0 {
            Task {
                try? await Task.sleep(for: .seconds(max(defaults.double(forKey: "wakeat"), 5)))
                guard let scene = window.windowScene, let delegate = SceneDelegate.current else { return }
                delegate.sceneDidEnterBackground(scene)
                try? await Task.sleep(for: .seconds(defaults.double(forKey: "wake")))
                delegate.sceneWillEnterForeground(scene)
            }
        }
        Task {
            if let invite = defaults.string(forKey: "pair").flatMap(Invite.init) {
                try? await Task.sleep(for: .seconds(0.5))
                window.rootViewController?.present(PairController.wrapped(invite), animated: false)
                while !(window.rootViewController is ShellController) { try? await Task.sleep(for: .seconds(0.2)) }
            }
            guard let shell = window.rootViewController as? ShellController else { return await taps(window) }
            let root = shell.root
            let parts = (defaults.string(forKey: "open") ?? "").split(separator: "/").map(String.init)
            try? await Task.sleep(for: .seconds(1))
            if let tab = parts.first.flatMap({ id in id == "search" ? root.tabs.last : root.tabs.first { $0.identifier == id } }) { root.selectedTab = tab }
            if parts.first == "ask" { root.ask() }
            switch parts.first {
            case "drawer":
                shell.open()
                try? await Task.sleep(for: .seconds(1.5))
                if parts.count == 3, let list = shell.children.lazy.compactMap({ $0 as? DrawerController }).first?.view.subviews.lazy.compactMap({ $0 as? UICollectionView }).first {
                    list.delegate?.collectionView?(list, didSelectItemAt: IndexPath(item: Int(parts[2])!, section: Int(parts[1])!))
                }
                return await taps(window)
            case "matters": shell.show(MattersController())
            case "tasks": shell.show(TasksController())
            case "history": shell.show(HistoryController())
            case "matter": shell.show(MatterController(parts.last!, ""))
            case "settings":
                let nav = UINavigationController(rootViewController: SettingsController())
                root.present(nav, animated: false)
                if parts.last == "icons" { nav.pushViewController(IconController(), animated: false) }
                if parts.last == "look" { nav.pushViewController(LookController(), animated: false) }
                if parts.last == "connection" { nav.pushViewController(ConnectionController(), animated: false) }
            default: break
            }
            try? await Task.sleep(for: .seconds(1.5))
            if parts.count > 1, let row = Int(parts[1]), let page = (root.selectedViewController as? UINavigationController)?.topViewController,
               let list = page.view.subviews.compactMap({ $0 as? UICollectionView }).first {
                let path = IndexPath(item: row, section: 0)
                list.delegate?.collectionView?(list, didSelectItemAt: path)
            }
            if parts.count > 2, let chat = (root.selectedViewController as? UINavigationController)?.topViewController as? ChatController {
                try? await Task.sleep(for: .seconds(1.5))
                chat.view.subviews.compactMap { $0 as? Composer }.first?.onSend?(parts[2])
            }
            if parts.first == "search", parts.count > 1 {
                (root.selectedViewController as? UINavigationController)?.topViewController?.navigationItem.searchController?.searchBar.text = parts[1]
            }
            if parts.first == "ask", parts.count > 1 {
                let assistant = Assistant.shared
                var tries = 0
                while !assistant.ask(parts[1]), tries < 20 { tries += 1; try? await Task.sleep(for: .seconds(0.5)) }
                if tries == 20 { say("没问出去：在写 \(assistant.isRunning)，在取 \(assistant.isLoading)，\(assistant.loadProblem ?? "没有报错")") }
            }
            await taps(window)
            if defaults.bool(forKey: "scroll"), let nav = root.selectedViewController as? UINavigationController,
               let list = nav.topViewController?.view.subviews.compactMap({ $0 as? UIScrollView }).first {
                try? await Task.sleep(for: .seconds(1))
                meter = Meter(list)
            }
        }
    }

    private static func taps(_ window: UIWindow) async {
        for name in (UserDefaults.standard.string(forKey: "tap") ?? "").split(separator: ",") {
            try? await Task.sleep(for: .seconds(1.2))
            let found = button(String(name), in: top(window))
            if found == nil, row(String(name), in: top(window)) { continue }
            if found == nil { say("没找到按钮：\(name)") }
            if let toggle = found as? UISwitch { toggle.isOn.toggle(); toggle.sendActions(for: .valueChanged) } else { found?.sendActions(for: .touchUpInside) }
        }
        if let text = UserDefaults.standard.string(forKey: "type") {
            try? await Task.sleep(for: .seconds(1.2))
            composer(in: top(window))?.onSend?(text)
        }
    }

    private static func row(_ name: String, in view: UIView) -> Bool {
        if let list = view as? UICollectionView, let cell = list.visibleCells.first(where: { has(name, $0) }), let path = list.indexPath(for: cell) {
            list.delegate?.collectionView?(list, didSelectItemAt: path)
            return true
        }
        return view.subviews.reversed().contains { row(name, in: $0) }
    }

    private static func has(_ text: String, _ view: UIView) -> Bool { (view as? UILabel)?.text == text || view.subviews.contains { has(text, $0) } }

    private static func composer(in view: UIView) -> Composer? { view as? Composer ?? view.subviews.lazy.compactMap { composer(in: $0) }.first }

    /// Mac 上弹出的页面在另一个窗口里。
    private static func top(_ window: UIWindow) -> UIWindow { window.rootViewController?.presentedViewController?.view.window ?? window }

    private static func button(_ name: String, in view: UIView) -> UIControl? {
        for child in view.subviews.reversed() where !child.isHidden && child.alpha > 0 {
            if let hit = button(name, in: child) { return hit }
            if let button = child as? UIButton, button.title(for: .normal) == name || button.configuration?.title == name { return button }
            if let control = child as? UIControl, control.accessibilityLabel == name { return control }
        }
        return nil
    }

    /// 匀速往下滚八秒，统计每一帧的间隔。
    private final class Meter {
        private let list: UIScrollView
        private var link: CADisplayLink!, last: CFTimeInterval = 0, begin: CFTimeInterval = 0
        private var gaps: [Double] = []

        init(_ list: UIScrollView) {
            self.list = list
            link = CADisplayLink(target: self, selector: #selector(tick))
            link.preferredFrameRateRange = .init(minimum: 120, maximum: 120, preferred: 120)
            link.add(to: .main, forMode: .common)
        }

        @objc private func tick() {
            let now = link.timestamp
            defer { last = now }
            if begin == 0 { begin = now; return }
            gaps.append((now - last) * 1000)
            list.contentOffset.y += 3000 * (now - last)
            guard now - begin > 8 else { return }
            link.invalidate()
            let sorted = gaps.sorted(), late = gaps.filter { $0 > 12.5 }.count
            say(String(format: "BENCH 帧数 %d，平均每秒 %.1f 帧，最慢一帧 %.1f 毫秒，99%% 在 %.1f 毫秒内，掉帧 %d", gaps.count, Double(gaps.count) / (now - begin), sorted.last!, sorted[sorted.count * 99 / 100], late))
        }
    }
}
#endif
