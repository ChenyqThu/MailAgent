import UIKit

/// 左侧抽屉：新对话、任务、收集箱、进行中的事项、最近的对话，底部是连接状态和设置。
final class DrawerController: UIViewController, UICollectionViewDelegate {
    private nonisolated enum Section: Hashable { case top, matters, talks }
    private nonisolated enum Item: Hashable { case fresh, tasks, inbox, matter(Matter), talk(ChatSession) }

    private var matters: [Matter] = [], inbox: MatterList.Inbox?, tasks: [MatterTask] = [], talks: [ChatSession] = []
    private var list: UICollectionView!
    private var source: UICollectionViewDiffableDataSource<Section, Item>!
    private let dot = UIView(), mac = UILabel("", .text(.subheadline, .medium)), state = UILabel("", .text(.footnote), Theme.fg3)
    private var job: Task<Void, Never>?

    private var shell: ShellController? { parent as? ShellController }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = Theme.back
        view.accessibilityViewIsModal = true

        let layout = UICollectionViewCompositionalLayout { [weak self] index, environment in
            var config = UICollectionLayoutListConfiguration(appearance: .plain)
            config.backgroundColor = .clear
            config.showsSeparators = false
            config.headerTopPadding = 0
            config.headerMode = self?.source?.sectionIdentifier(for: index) == .top ? .none : .supplementary
            let section = NSCollectionLayoutSection.list(using: config, layoutEnvironment: environment)
            section.boundarySupplementaryItems.forEach { $0.pinToVisibleBounds = false }
            return section
        }
        list = UICollectionView(frame: .zero, collectionViewLayout: layout)
        list.backgroundColor = .clear
        list.delegate = self
        list.contentInset = .init(top: 8, left: 0, bottom: 12, right: 0)

        dot.layer.cornerRadius = 4
        dot.size(8, 8)
        let who = UIStackView(.horizontal, 10, .center, [dot, UIStackView(.vertical, 1, .fill, [mac, state])])
        who.isAccessibilityElement = true
        let gear = UIButton(configuration: .plain(), primaryAction: UIAction(image: .symbol("gearshape", .title3, .regular)) { [weak self] _ in self?.settings() })
        gear.configuration?.baseForegroundColor = Theme.fg2
        gear.accessibilityLabel = "设置"
        gear.hug()
        let foot = UIStackView(.horizontal, 8, .center, [who, gear])
        who.addGestureRecognizer(UITapGestureRecognizer(target: self, action: #selector(settings)))
        let line = UIView().size(nil, 1 / max(1, traitCollection.displayScale))
        line.backgroundColor = Theme.line

        let head = UIStackView(.horizontal, 10, .center, [BotView(28, on: Theme.back), UILabel("MailAgent", .text(.title3, .bold))])
        for v in [head, list, line, foot] as [UIView] { v.translatesAutoresizingMaskIntoConstraints = false; view.addSubview(v) }
        let guide = view.safeAreaLayoutGuide
        NSLayoutConstraint.activate([
            head.topAnchor.constraint(equalTo: guide.topAnchor, constant: 10),
            head.leadingAnchor.constraint(equalTo: view.leadingAnchor, constant: 20),
            list.topAnchor.constraint(equalTo: head.bottomAnchor, constant: 8),
            list.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            list.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            list.bottomAnchor.constraint(equalTo: line.topAnchor),
            line.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            line.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            line.bottomAnchor.constraint(equalTo: foot.topAnchor, constant: -6),
            foot.leadingAnchor.constraint(equalTo: view.leadingAnchor, constant: 20),
            foot.trailingAnchor.constraint(equalTo: view.trailingAnchor, constant: -8),
            foot.heightAnchor.constraint(greaterThanOrEqualToConstant: 48),
            foot.bottomAnchor.constraint(equalTo: guide.bottomAnchor, constant: -2)
        ])

        let row = UICollectionView.CellRegistration<DrawerCell, Item> { [weak self] cell, _, item in
            guard let self else { return }
            switch item {
            case .fresh: cell.show("新对话", icon: "square.and.pencil")
            case .tasks: cell.show("任务", icon: "checklist", side: count(nil), note: "件需要你")
            case .inbox: cell.show("收集箱", icon: "tray", side: inbox.map(\.open_item_count) ?? 0, note: "件没做完")
            case .matter(let m): cell.show(m.title, icon: "number", side: count(m.public_id), note: "件需要你")
            case .talk(let t): cell.show(t.name, time: Dates.short(t.date))
            }
        }
        source = .init(collectionView: list) { list, path, item in list.dequeueConfiguredReusableCell(using: row, for: path, item: item) }
        let header = UICollectionView.SupplementaryRegistration<DrawerHeader>(elementKind: UICollectionView.elementKindSectionHeader) { [weak self] view, _, path in
            let isMatters = self?.source.sectionIdentifier(for: path.section) == .matters
            view.show(isMatters ? "事项" : "最近的对话") { self?.shell?.show(isMatters ? MattersController() : HistoryController()) }
        }
        source.supplementaryViewProvider = { list, _, path in list.dequeueConfiguredReusableSupplementary(using: header, for: path) }
        NotificationCenter.default.addObserver(self, selector: #selector(showState), name: API.healthChanged, object: nil)
        NotificationCenter.default.addObserver(self, selector: #selector(apply), name: TaskBook.changed, object: nil)
        apply()
    }

    override func accessibilityPerformEscape() -> Bool { shell?.close(); return true }

    // MARK: 内容

    /// 三块分别取，哪一块没取到就保持原样，不挡住别的。
    func refresh() {
        loadViewIfNeeded()
        showState()
        list.setContentOffset(CGPoint(x: 0, y: -list.adjustedContentInset.top), animated: false)
        job?.cancel()
        job = Task {
            let api = API.shared
            async let a: Void = api.load("/api/matters", Matter.query, as: MatterList.self) { @MainActor all, _ in
                self.matters = Matter.running(all.items.compactMap(\.value))
                self.inbox = all.inbox
                self.apply()
            }
            async let b: Void = api.load("/api/matters/tasks", as: TaskList.self) { @MainActor all, _ in self.tasks = all.items.compactMap(\.value); self.apply() }
            async let c: Void = api.load("/api/chat/sessions/all", ["limit": "30"], as: [Lossy<ChatSession>].self) { @MainActor all, _ in
                self.talks = all.compactMap(\.value).filter(\.isUsable)
                self.apply()
            }
            _ = try? await a
            _ = try? await b
            _ = try? await c
        }
    }

    private func count(_ matter: String?) -> Int {
        TaskBook.apply(tasks).count { $0.group == .mine && (matter == nil || $0.matter_public_id == matter) }
    }

    @objc private func apply() {
        var shot = NSDiffableDataSourceSnapshot<Section, Item>()
        shot.appendSections([.top])
        shot.appendItems([.fresh, .tasks, .inbox])
        if !matters.isEmpty { shot.appendSections([.matters]); shot.appendItems(matters.prefix(8).map(Item.matter)) }
        if !talks.isEmpty { shot.appendSections([.talks]); shot.appendItems(talks.prefix(6).map(Item.talk)) }
        let had = Set(source.snapshot().itemIdentifiers)
        shot.reconfigureItems(shot.itemIdentifiers.filter(had.contains))
        source.apply(shot, animatingDifferences: false)
    }

    @objc private func showState() {
        let health = API.shared.health
        mac.text = switch API.shared.mode { case .mac(let pairing): pairing.name; case .live(let host, _): host; case .demo: "示例数据" }
        state.text = API.shared.isDemo ? "还没有连接 Mac" : health?.localizedDescription ?? "已连接"
        dot.backgroundColor = API.shared.isDemo ? Theme.fg3 : health == nil ? Theme.done : Theme.critical
        dot.superview?.accessibilityLabel = "\(mac.text!)，\(state.text!)"
    }

    // MARK: 点击

    @objc private func settings() { shell?.present(UINavigationController(rootViewController: SettingsController()), animated: true) }

    func collectionView(_ collectionView: UICollectionView, didSelectItemAt path: IndexPath) {
        collectionView.deselectItem(at: path, animated: true)
        guard let item = source.itemIdentifier(for: path), let shell else { return }
        switch item {
        case .tasks: shell.show(TasksController())
        case .inbox:
            if let inbox { return shell.show(MatterController(inbox.matter.public_id, inbox.matter.name)) }
            // 第一次用收集箱，Mac 上还没有，先建好
            Task {
                do {
                    let made: MatterList.Inbox = try await API.shared.post("/api/matters/inbox")
                    shell.show(MatterController(made.matter.public_id, made.matter.name))
                } catch { Undo.shared.tell("打不开收集箱：\(error.localizedDescription)") }
            }
        case .matter(let m): shell.show(MatterController(m.public_id, m.title))
        case .fresh, .talk:
            if case .talk(let talk) = item { Assistant.shared.open(talk) } else { Assistant.shared.reset() }
            // 从点的这一行展开；展开以后抽屉已经关上，收起时回到底部的条
            let cell = collectionView.cellForItem(at: path)
            shell.root.ask(row: { [weak cell, weak shell] in shell?.isOpen == true ? cell : nil }) { [weak shell] in shell?.close(animated: false) }
        }
    }
}

final class DrawerCell: UICollectionViewListCell {
    private let icon = UIImageView(), title = UILabel("", .text(.callout)), side = UILabel("", .text(.footnote, .medium), Theme.fg3)

    override init(frame: CGRect) {
        super.init(frame: frame)
        icon.contentMode = .center
        icon.tintColor = Theme.fg2
        icon.size(24, 24)
        side.hug()
        let row = UIStackView(.horizontal, 12, .center, [icon, title, side])
        contentView.fill(row, .init(top: 11, leading: 20, bottom: 11, trailing: 20))
        isAccessibilityElement = true
        accessibilityTraits = .button
    }

    required init?(coder: NSCoder) { fatalError() }

    func show(_ text: String, icon name: String? = nil, side count: Int = 0, note: String = "", time: String? = nil) {
        icon.isHidden = name == nil
        icon.image = name.map { .symbol($0, .callout) }
        title.text = text
        side.text = time ?? (count > 0 ? "\(count)" : nil)
        side.isHidden = side.text == nil
        accessibilityLabel = [text, time ?? (count > 0 ? "\(count) \(note)" : nil)].compactMap(\.self).joined(separator: "，")
    }

    override func updateConfiguration(using state: UICellConfigurationState) {
        var background = UIBackgroundConfiguration.clear()
        background.backgroundColor = state.isHighlighted || state.isSelected ? Theme.fg.withAlphaComponent(0.07) : .clear
        background.cornerRadius = 12
        background.backgroundInsets = .init(top: 0, leading: 8, bottom: 0, trailing: 8)
        backgroundConfiguration = background
    }
}

final class DrawerHeader: UICollectionReusableView {
    private let label = UILabel("", .text(.footnote, .semibold), Theme.fg3), all = UIButton(configuration: .plain())
    private var action: (() -> Void)?

    override init(frame: CGRect) {
        super.init(frame: frame)
        label.accessibilityTraits = .header
        all.configuration?.contentInsets = .init(top: 10, leading: 12, bottom: 6, trailing: 12)
        all.configuration?.attributedTitle = AttributedString("全部", attributes: .init([.font: UIFont.text(.footnote, .medium)]))
        all.configuration?.baseForegroundColor = Theme.fg2
        all.addAction(UIAction { [weak self] _ in self?.action?() }, for: .touchUpInside)
        all.hug()
        fill(UIStackView(.horizontal, 8, .firstBaseline, [label, all]), .init(top: 10, leading: 20, bottom: 0, trailing: 8))
    }

    required init?(coder: NSCoder) { fatalError() }

    func show(_ text: String, _ action: @escaping () -> Void) {
        label.text = text
        all.accessibilityLabel = "全部\(text)"
        self.action = action
    }
}
