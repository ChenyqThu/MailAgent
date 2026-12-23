import UIKit

final class RootController: UITabBarController, UINavigationControllerDelegate {
    private let bar = AssistantBar()
    private lazy var accessory = UITabAccessory(contentView: bar)

    init() {
        super.init(nibName: nil, bundle: nil)
        func tab(_ title: String, _ icon: String, _ id: String, _ make: @escaping () -> UIViewController) -> UITab {
            UITab(title: title, image: UIImage(systemName: icon), identifier: id) { [weak self] _ in
                let nav = UINavigationController(rootViewController: make())
                nav.delegate = self
                nav.navigationBar.prefersLargeTitles = true
                return nav
            }
        }
        let search = UISearchTab { [weak self] _ in
            let nav = UINavigationController(rootViewController: SearchController())
            nav.delegate = self
            return nav
        }
        search.automaticallyActivatesSearch = true
        tabs = [
            tab("今日", "sun.max", "today") { TodayController() },
            tab("邮件", "envelope", "mail") { MailListController() },
            tab("Teams", "bubble.left.and.bubble.right", "teams") { TeamsController() },
            tab("日历", "calendar", "calendar") { CalendarController() },
            search
        ]
        tabBarMinimizeBehavior = .onScrollDown
        bottomAccessory = accessory
        bar.addAction(UIAction { [weak self] _ in self?.ask() }, for: .touchUpInside)
    }

    required init?(coder: NSCoder) { fatalError() }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = Theme.canvas
    }

    /// 读邮件和聊天时底部留给工具栏和输入框，助手条让开。
    private func showBar(for page: UIViewController, _ animated: Bool) {
        let wanted = page.hidesBottomBarWhenPushed ? nil : accessory
        if bottomAccessory !== wanted { setBottomAccessory(wanted, animated: animated) }
    }

    func navigationController(_ nav: UINavigationController, willShow page: UIViewController, animated: Bool) { showBar(for: page, animated) }
    // 侧滑返回到一半又松手时，以最终停下的页面为准
    func navigationController(_ nav: UINavigationController, didShow page: UIViewController, animated: Bool) { showBar(for: page, animated) }

    /// 从底部的条展开成整页对话。用系统的缩放转场，展开中途可以抓住，向下拖可以收回。
    func ask(about context: Assistant.Context? = nil, from item: UIBarButtonItem? = nil) {
        guard presentedViewController == nil else { return }
        let page = AssistantController(context)
        let nav = UINavigationController(rootViewController: page)
        nav.modalPresentationStyle = .fullScreen
        if let item {
            nav.preferredTransition = .zoom { _ in item }
        } else {
            nav.preferredTransition = .zoom { [weak self] _ in self?.bar }
        }
        present(nav, animated: true)
    }
}

/// 底部常驻的助手条。向下滚动时系统会把它和标签栏收成一行。
final class AssistantBar: UIControl {
    private let bot = BotView(26)
    private let label = UILabel("问助手…", .text(.callout), Theme.fg3)

    init() {
        super.init(frame: .zero)
        let row = UIStackView(.horizontal, 10, .center, [bot, label])
        row.isUserInteractionEnabled = false
        fill(row, .init(top: 0, leading: 14, bottom: 0, trailing: 16))
        isAccessibilityElement = true
        accessibilityTraits = .button
        accessibilityLabel = "问助手"
        NotificationCenter.default.addObserver(self, selector: #selector(refresh), name: Assistant.changed, object: nil)
    }

    required init?(coder: NSCoder) { fatalError() }

    @objc private func refresh() {
        let store = Assistant.shared
        bot.mood = store.isRunning ? .busy : .idle
        label.text = store.isRunning ? store.status : "问助手…"
        accessibilityValue = store.isRunning ? store.status : nil
    }

    override var isHighlighted: Bool {
        didSet { UIView.animate(springDuration: 0.2) { self.alpha = self.isHighlighted ? 0.6 : 1 } }
    }
}

/// 列表页共用的部分：下拉刷新、连接状态、空白和出错时的画面。
class PageController: UIViewController {
    private(set) var list: UICollectionView!
    private var job: Task<Void, Never>?
    private var shownAt: Date?
    /// 正常时大标题下面那行字
    var caption: String? { didSet { showHealth() } }

    func makeLayout() -> UICollectionViewLayout { fatalError() }
    /// 取数据并刷新界面，出错就抛出来
    func load() async throws {}
    var isEmpty: Bool { true }
    var emptyText: (icon: String, title: String, text: String) { ("tray", "没有内容", "") }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = Theme.canvas
        list = UICollectionView(frame: view.bounds, collectionViewLayout: makeLayout())
        list.backgroundColor = .clear
        list.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        view.addSubview(list)
        setContentScrollView(list)
        list.refreshControl = UIRefreshControl(frame: .zero, primaryAction: UIAction { [weak self] _ in self?.reload() })
        NotificationCenter.default.addObserver(self, selector: #selector(showHealth), name: API.healthChanged, object: nil)
        NotificationCenter.default.addObserver(self, selector: #selector(woke), name: UIApplication.willEnterForegroundNotification, object: nil)
        NotificationCenter.default.addObserver(self, selector: #selector(woke), name: Link.restored, object: nil)
        contentUnavailableConfiguration = UIContentUnavailableConfiguration.loading()
    }

    override func viewIsAppearing(_ animated: Bool) {
        super.viewIsAppearing(animated)
        reload()
    }

    @objc private func woke() { if viewIfLoaded?.window != nil { reload() } }

    func reload() {
        job?.cancel()
        job = Task { [weak self] in
            var problem: Error?
            do { try await self?.load(); self?.shownAt = .now } catch { problem = error }
            guard !Task.isCancelled, let self else { return }
            list.refreshControl?.endRefreshing()
            settle(problem)
        }
    }

    /// 根据有没有内容，决定显示列表、空白说明还是出错说明。
    func settle(_ problem: Error? = nil) {
        guard isEmpty else { contentUnavailableConfiguration = nil; return }
        var config = UIContentUnavailableConfiguration.empty()
        if let problem {
            config.image = UIImage(systemName: "wifi.exclamationmark")
            config.text = problem.localizedDescription
            if case API.Failure.macOffline = problem { config.secondaryText = "Mac 可能合上了、关机了，或者退出了 MailAgent。" }
            let relogin = problem as? API.Failure == .needsLogin
            config.button = .gray()
            config.button.title = relogin ? "重新登录" : "再试一次"
            config.buttonProperties.primaryAction = UIAction { [weak self] _ in
                if relogin { self?.login() } else { self?.contentUnavailableConfiguration = UIContentUnavailableConfiguration.loading(); self?.reload() }
            }
        } else {
            config.image = UIImage(systemName: emptyText.icon)
            config.text = emptyText.title
            config.secondaryText = emptyText.text
        }
        contentUnavailableConfiguration = config
    }

    @objc private func showHealth() {
        let problem = API.shared.health
        let note = problem.map { problem in
            let when = shownAt.map { "，这是 \(Dates.clock($0)) 的内容" } ?? "，这是上次的内容"
            return problem.localizedDescription + when
        }
        navigationItem.largeSubtitle = note ?? caption
        navigationItem.subtitle = note
        navigationItem.leftBarButtonItem = problem == .needsLogin
            ? UIBarButtonItem(title: "重新登录", primaryAction: UIAction { [weak self] _ in self?.login() }) : nil
    }

    private func login() {
        guard let account = Account.load() else { return }
        present(LoginController.wrapped(account.host), animated: true)
    }

    func push(_ page: UIViewController) {
        page.hidesBottomBarWhenPushed = true
        navigationController?.pushViewController(page, animated: true)
    }
}
