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
        bar.addAction(UIAction { [weak self] _ in self?.ask(about: self?.bar.about) }, for: .touchUpInside)
    }

    required init?(coder: NSCoder) { fatalError() }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = Theme.canvas
    }

    // MARK: 回到原处

    var place: Place {
        let pages = (selectedViewController as? UINavigationController)?.viewControllers.compactMap { ($0 as? Placed)?.place } ?? []
        let store = Assistant.shared
        let isOpen = (presentedViewController as? UINavigationController)?.viewControllers.first is AssistantController
        let talk = store.session.map { Place.Talk(session: $0, title: store.title, context: store.context, isOpen: isOpen, isRunning: store.isRunning) }
        return Place(tab: selectedTab?.identifier ?? "today", pages: pages, talk: talk)
    }

    func restore(_ place: Place) {
        loadViewIfNeeded()
        if let tab = tabs.first(where: { $0.identifier == place.tab }) { selectedTab = tab }
        if !place.pages.isEmpty, let nav = selectedViewController as? UINavigationController {
            nav.setViewControllers([nav.viewControllers[0]] + place.pages.map { $0.open() }, animated: false)
        }
        if let talk = place.talk { Assistant.shared.restore(talk.session, talk.title, talk.context, waiting: talk.isRunning) }
    }

    // MARK: 助手

    /// 读邮件和聊天时底部留给工具栏和输入框，助手条让开。
    func showBar(for page: UIViewController, _ animated: Bool) {
        bar.about = (page as? PageController)?.about
        let wanted = page.hidesBottomBarWhenPushed ? nil : accessory
        if bottomAccessory !== wanted { setBottomAccessory(wanted, animated: animated) }
    }

    func navigationController(_ nav: UINavigationController, willShow page: UIViewController, animated: Bool) { showBar(for: page, animated) }
    // 侧滑返回到一半又松手时，以最终停下的页面为准
    func navigationController(_ nav: UINavigationController, didShow page: UIViewController, animated: Bool) { showBar(for: page, animated) }

    /// 展开成整页对话。用系统的缩放转场，展开中途可以抓住，向下拖可以收回。
    /// - Parameter row: 从列表里的哪一行展开。返回空就从底部的条展开。
    func ask(about context: Assistant.Context? = nil, from item: UIBarButtonItem? = nil, row: (() -> UIView?)? = nil, animated: Bool = true, done: (() -> Void)? = nil) {
        guard presentedViewController == nil else { return }
        if let context { Assistant.shared.turn(to: context) }
        let nav = UINavigationController(rootViewController: AssistantController())
        nav.modalPresentationStyle = .fullScreen
        if let item {
            nav.preferredTransition = .zoom { _ in item }
        } else {
            nav.preferredTransition = .zoom { [weak self] _ in row?() ?? self?.bar }
        }
        present(nav, animated: animated, completion: done)
    }
}

/// 底部常驻的助手条。向下滚动时系统会把它和标签栏收成一行。
final class AssistantBar: UIControl {
    private let bot = BotView(26)
    private let label = UILabel("", .text(.callout), Theme.fg3)
    /// 停在某件事上时，点开就是问它
    var about: Assistant.Context? { didSet { refresh() } }

    init() {
        super.init(frame: .zero)
        let row = UIStackView(.horizontal, 10, .center, [bot, label])
        row.isUserInteractionEnabled = false
        fill(row, .init(top: 0, leading: 14, bottom: 0, trailing: 16))
        isAccessibilityElement = true
        accessibilityTraits = .button
        for name in [Assistant.changed, Identity.changed] { NotificationCenter.default.addObserver(self, selector: #selector(refresh), name: name, object: nil) }
        refresh()
    }

    required init?(coder: NSCoder) { fatalError() }

    @objc private func refresh() {
        let store = Assistant.shared
        let isOther = about != nil && about != store.context
        // 看过的回复不用再眨眼
        bot.state = store.state == .done && !store.hasNews ? .resting : store.state
        let name = Identity.shared.name
        accessibilityLabel = "问\(name)"
        label.text = if store.isRunning { store.status } else if store.hasNews { "\(name)回复好了" } else if isOther { "问这件事…" }
            else if let title = store.title { "接着聊：\(title)" } else { "问\(name)…" }
        label.textColor = store.hasNews ? Theme.accent : Theme.fg3
        accessibilityValue = label.text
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
    /// 在这一页问助手时带上的内容
    var about: Assistant.Context? { didSet { if navigationController?.topViewController === self { (tabBarController as? RootController)?.showBar(for: self, false) } } }
    private lazy var menu: UIBarButtonItem = {
        let item = UIBarButtonItem(image: UIImage(systemName: "line.3.horizontal"), primaryAction: UIAction { [weak self] _ in (self?.tabBarController?.parent as? ShellController)?.open() })
        item.accessibilityLabel = "菜单"
        return item
    }()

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
        showHealth()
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
        var items: [UIBarButtonItem] = []
        if tabBarController is RootController, navigationController?.viewControllers.first === self { items.append(menu) }
        if problem == .needsLogin { items.append(UIBarButtonItem(title: "重新登录", primaryAction: UIAction { [weak self] _ in self?.login() })) }
        navigationItem.leftItemsSupplementBackButton = true
        navigationItem.leftBarButtonItems = items
    }

    private func login() {
        guard let account = Account.load() else { return }
        present(LoginController.wrapped(account.host), animated: true)
    }

    /// - Parameter full: 邮件和聊天自己有工具栏或输入框，底部的标签和助手条都收起来。
    func push(_ page: UIViewController, full: Bool = true) {
        page.hidesBottomBarWhenPushed = full
        navigationController?.pushViewController(page, animated: true)
    }
}
