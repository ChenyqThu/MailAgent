import UIKit

/// 全部事项。
final class MattersController: PageController, Placed, UICollectionViewDelegate {
    private enum Filter: String, CaseIterable { case running = "进行中", ended = "已结束", all = "全部" }
    private nonisolated enum Item: Hashable { case chips, matter(Matter) }

    private var filter = Filter.running, matters: [Matter] = []
    private var source: UICollectionViewDiffableDataSource<Int, Item>!

    var place: Place.Page { .matters }
    override var isEmpty: Bool { source.snapshot().numberOfItems <= 1 }
    override var emptyText: (icon: String, title: String, text: String) {
        ("number", filter == .ended ? "没有结束的事项" : "没有进行中的事项", filter == .ended ? "" : "在 Mac 上新建，或者让助手替你建一个。")
    }

    override func makeLayout() -> UICollectionViewLayout { .rows(headers: false, chips: true) }

    override func viewDidLoad() {
        super.viewDidLoad()
        title = "事项"
        navigationItem.largeTitleDisplayMode = .never
        list.delegate = self
        let chips = UICollectionView.CellRegistration<ChipsCell, Item> { [weak self] cell, _, _ in
            cell.show(Filter.allCases.map(\.rawValue), selected: self?.filter.rawValue ?? "") { name in
                self?.filter = Filter(rawValue: name)!
                UISelectionFeedbackGenerator().selectionChanged()
                self?.apply()
            }
        }
        let row = UICollectionView.CellRegistration<LineCell, Matter> { cell, _, m in
            cell.show(title: m.title, side: Dates.short(m.last_activity_at.map(Dates.ms)), text: m.current_summary?.plain ?? m.goal?.plain ?? "", note: m.stateLine)
        }
        source = .init(collectionView: list) { list, path, item in
            switch item {
            case .chips: list.dequeueConfiguredReusableCell(using: chips, for: path, item: item)
            case .matter(let m): list.dequeueConfiguredReusableCell(using: row, for: path, item: m)
            }
        }
    }

    override func load() async throws {
        try await API.shared.load("/api/matters", Matter.query, as: MatterList.self) { all, _ in
            matters = all.items.compactMap(\.value).filter { !$0.isInbox }.sorted { $0.last_activity_at ?? 0 > $1.last_activity_at ?? 0 }
            apply()
        }
    }

    private func apply() {
        var shot = NSDiffableDataSourceSnapshot<Int, Item>()
        shot.appendSections([0])
        shot.appendItems([.chips] + matters.filter { filter == .all || $0.isEnded == (filter == .ended) }.map(Item.matter))
        if source.snapshot().numberOfItems > 0 { shot.reconfigureItems([.chips]) }
        source.apply(shot, animatingDifferences: false)
        settle()
    }

    func collectionView(_ collectionView: UICollectionView, shouldHighlightItemAt path: IndexPath) -> Bool { path.item > 0 }

    func collectionView(_ collectionView: UICollectionView, didSelectItemAt path: IndexPath) {
        collectionView.deselectItem(at: path, animated: true)
        guard case .matter(let m) = source.itemIdentifier(for: path) else { return }
        push(MatterController(m.public_id, m.title), full: false)
    }
}

extension Matter {
    var stateLine: String {
        [state, warning, due_at.flatMap { isEnded ? nil : "\(Dates.short(Dates.ms($0)))到期" }].compactMap(\.self).joined(separator: " · ")
    }
}

/// 一件事项：到哪一步了、任务、进展、相关的邮件和消息，还有围绕它的对话。
final class MatterController: PageController, Placed, UICollectionViewDelegate {
    private nonisolated enum Section: Hashable {
        case head, tasks(MatterTask.Group), add, progress, links, talks
        var title: String? {
            switch self {
            case .head, .add: nil
            case .tasks(let group): group.rawValue
            case .progress: "进展"
            case .links: "相关的邮件和消息"
            case .talks: "这件事的对话"
            }
        }
    }
    private nonisolated enum Item: Hashable { case head(Matter), task(MatterTask), add, progress(Progress), link(Linked), rest(Int), talk(ChatSession) }

    private let id: String, name: String
    private var detail: MatterDetail?, talks: [ChatSession] = []
    private var source: UICollectionViewDiffableDataSource<Section, Item>!

    init(_ id: String, _ name: String) {
        (self.id, self.name) = (id, name)
        super.init(nibName: nil, bundle: nil)
    }

    required init?(coder: NSCoder) { fatalError() }

    var place: Place.Page { .matter(id, title: detail?.matter.name ?? name) }
    override var isEmpty: Bool { detail == nil }

    override func makeLayout() -> UICollectionViewLayout {
        UICollectionViewCompositionalLayout { [weak self] index, environment in
            let section = self?.source?.sectionIdentifier(for: index)
            var config = UICollectionLayoutListConfiguration(appearance: .plain)
            config.backgroundColor = .clear
            config.separatorConfiguration.color = Theme.line
            config.showsSeparators = section != .head && section != .add
            config.headerMode = section?.title == nil ? .none : .supplementary
            config.headerTopPadding = 0
            let layout = NSCollectionLayoutSection.list(using: config, layoutEnvironment: environment)
            layout.boundarySupplementaryItems.forEach { $0.pinToVisibleBounds = false }
            layout.contentInsets.bottom = section == .head ? 0 : 10
            return layout
        }
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        navigationItem.largeTitleDisplayMode = .never
        let add = UIBarButtonItem(image: UIImage(systemName: "plus"), menu: UIMenu(children: [
            UIAction(title: "加任务", image: UIImage(systemName: "checklist")) { [weak self] _ in self?.addTask() },
            UIAction(title: "记进展", image: UIImage(systemName: "text.append")) { [weak self] _ in self?.addProgress() }
        ]))
        add.accessibilityLabel = "添加"
        navigationItem.rightBarButtonItem = add
        list.delegate = self

        let head = UICollectionView.CellRegistration<MatterHeadCell, Matter> { cell, _, m in cell.show(m) }
        let task = UICollectionView.CellRegistration<TaskCell, MatterTask> { [weak self] cell, _, task in
            cell.show(task)
            cell.onTick = { self.map { TaskBook.toggle(task, in: $0.id) } }
        }
        let line = UICollectionView.CellRegistration<LineCell, Item> { cell, _, item in
            switch item {
            case .progress(let p): cell.show(title: p.title, side: Dates.short(Dates.ms(p.happened_at)), text: p.body ?? "", note: p.actor_kind == "user" ? "你记的" : nil, lines: 0)
            case .link(let l): cell.show(title: l.title, side: "", text: "", note: l.target?.label)
            case .rest(let n): cell.show(title: "另有 \(n) 份资料", side: "", text: "文件和笔记在 Mac 上看。", note: nil)
            case .talk(let t): cell.show(title: t.name, side: Dates.short(t.date), text: t.last_message?.content?.plain ?? "", note: nil)
            default: break
            }
        }
        let button = UICollectionView.CellRegistration<UICollectionViewListCell, Item> { cell, _, _ in
            var config = UIListContentConfiguration.cell()
            config.text = "加任务"
            config.image = .symbol("plus", .callout)
            config.textProperties.font = .text(.callout)
            config.textProperties.color = Theme.accent
            config.imageProperties.tintColor = Theme.accent
            config.directionalLayoutMargins = .init(top: 12, leading: 22, bottom: 12, trailing: 20)
            cell.contentConfiguration = config
            cell.backgroundConfiguration = .clear()
            cell.accessibilityTraits = .button
        }
        source = .init(collectionView: list) { list, path, item in
            switch item {
            case .head(let m): list.dequeueConfiguredReusableCell(using: head, for: path, item: m)
            case .task(let t): list.dequeueConfiguredReusableCell(using: task, for: path, item: t)
            case .add: list.dequeueConfiguredReusableCell(using: button, for: path, item: item)
            default: list.dequeueConfiguredReusableCell(using: line, for: path, item: item)
            }
        }
        let header = UICollectionView.SupplementaryRegistration<HeaderView>(elementKind: UICollectionView.elementKindSectionHeader) { [weak self] view, _, path in
            view.label.text = self?.source.sectionIdentifier(for: path.section)?.title
        }
        source.supplementaryViewProvider = { list, _, path in list.dequeueConfiguredReusableSupplementary(using: header, for: path) }
        NotificationCenter.default.addObserver(self, selector: #selector(edited), name: TaskBook.changed, object: nil)
    }

    @objc private func edited(_ note: Notification) { if note.userInfo != nil { reload() } else { apply() } }

    // MARK: 内容

    override func load() async throws {
        let api = API.shared
        try await api.load("/api/matters/\(id.segment)", ["include": "items,progress,resources"], as: MatterDetail.self) { got, _ in
            detail = got
            if about == nil { about = .matter(got.matter.id, id, got.matter.name) }
            apply()
        }
        guard let matter = detail?.matter.id else { return }
        // 对话取不到不影响看事项
        try? await api.load("/api/chat/sessions/all", ["matterId": "\(matter)", "limit": "10"], as: [Lossy<ChatSession>].self) { all, _ in
            talks = all.compactMap(\.value).filter(\.isUsable)
            apply()
        }
    }

    private func apply() {
        guard let detail else { return }
        var shot = NSDiffableDataSourceSnapshot<Section, Item>()
        func add(_ section: Section, _ items: [Item]) {
            guard !items.isEmpty else { return }
            shot.appendSections([section])
            shot.appendItems(items)
        }
        add(.head, [.head(detail.matter)])
        let groups = MatterTask.grouped(TaskBook.apply((detail.items ?? []).compactMap(\.value)))
        for (group, tasks) in groups where group != .done { add(.tasks(group), tasks.map(Item.task)) }
        add(.add, [.add])
        for (group, tasks) in groups where group == .done { add(.tasks(group), tasks.map(Item.task)) }
        add(.progress, (detail.progress ?? []).compactMap(\.value).sorted { $0.happened_at > $1.happened_at }.prefix(8).map(Item.progress))
        let linked = (detail.resources ?? []).compactMap(\.value), usable = linked.filter { $0.target != nil }
        add(.links, usable.prefix(12).map(Item.link) + (linked.count > usable.count ? [.rest(linked.count - usable.count)] : []))
        add(.talks, talks.map(Item.talk))
        source.apply(shot, animatingDifferences: list.window != nil && source.snapshot().numberOfItems > 0)
        settle()
    }

    func scrollViewDidScroll(_ scrollView: UIScrollView) {
        let past = scrollView.contentOffset.y + scrollView.adjustedContentInset.top > 44
        if (navigationItem.title != nil) != past { navigationItem.title = past ? detail?.matter.name ?? name : nil }
    }

    // MARK: 添加

    private func addTask() {
        NoteController.open(from: self, "加任务", "要做什么") { [id] in try await TaskBook.write(id, "/items", ["kind": "action", "title": $0]) } done: { [weak self] in self?.reload() }
    }

    private func addProgress() {
        NoteController.open(from: self, "记进展", "发生了什么") { [id] text in
            // 第一行当标题，其余是正文
            let parts = text.split(separator: "\n", maxSplits: 1).map(String.init)
            var fields: [String: Any] = ["kind": "progress", "title": String(parts[0].prefix(200))]
            let rest = (parts[0].count > 200 ? parts[0] + "\n" : "") + (parts.count > 1 ? parts[1] : "")
            if !rest.isEmpty { fields["body"] = String(rest.prefix(4000)) }
            try await TaskBook.write(id, "/progress", fields)
        } done: { [weak self] in self?.reload() }
    }

    // MARK: 点击

    func collectionView(_ collectionView: UICollectionView, shouldHighlightItemAt path: IndexPath) -> Bool {
        switch source.itemIdentifier(for: path) { case .add, .link, .talk: true; default: false }
    }

    func collectionView(_ collectionView: UICollectionView, didSelectItemAt path: IndexPath) {
        collectionView.deselectItem(at: path, animated: true)
        switch source.itemIdentifier(for: path) {
        case .add: addTask()
        case .link(let link): link.target.map { open($0, link.title) }
        case .talk(let talk):
            Assistant.shared.open(talk)
            let cell = collectionView.cellForItem(at: path)
            (tabBarController as? RootController)?.ask(row: { [weak cell] in cell?.window == nil ? nil : cell })
        default: break
        }
    }

    private func open(_ target: Linked.Target, _ title: String) {
        switch target {
        case .mail(let id): push(ThreadController(id: id, thread: nil, subject: title))
        case .chat(let id): push(ChatController(id: id, name: title))
        case .web(let url): UIApplication.shared.open(url)
        case .thread(let id):
            Task {
                do {
                    let mails: [Mail] = try await API.shared.get("/api/email/thread/\(id.segment)")
                    guard let last = mails.max(by: { $0.date ?? .distantPast < $1.date ?? .distantPast }) else { return Undo.shared.tell("这些邮件已经不在了") }
                    push(ThreadController(id: last.internal_id, thread: id, subject: last.subject))
                } catch { Undo.shared.tell("打不开：\(error.localizedDescription)") }
            }
        }
    }
}

extension Linked {
    enum Target {
        case mail(Int), thread(String), chat(String), web(URL)
        var label: String { switch self { case .mail, .thread: "邮件"; case .chat: "Teams"; case .web(let url): url.host() ?? "网页" } }
    }

    var title: String { resource.title.flatMap { $0.isEmpty ? nil : $0 } ?? target?.label ?? "资料" }

    /// 在手机上能打开的。编号的写法见 src/matters/resource_identity.py。
    var target: Target? {
        let parts = resource.external_key.split(separator: ":", maxSplits: 1).map(String.init)
        if parts.count == 2 {
            if resource.provider == "msteams" {
                // 会话编号自己也可能带斜杠，只去掉最后的消息编号
                return .chat(parts[0] == "conv" ? parts[1] : parts[1].components(separatedBy: "/").dropLast().joined(separator: "/"))
            }
            if parts[0] == "email", let id = Int(parts[1]) { return .mail(id) }
            if parts[0] == "thread" { return .thread(parts[1]) }
        }
        guard let url = resource.canonical_url.flatMap(URL.init(string:)), ["http", "https"].contains(url.scheme) else { return nil }
        return .web(url)
    }
}

/// 事项页最上面：名字、状态、现在到哪一步、目标。
final class MatterHeadCell: UICollectionViewListCell {
    private let title = UILabel("", .text(.title2, .bold), lines: 0), state = UILabel("", .text(.subheadline, .medium), Theme.fg3, lines: 0)
    private let summary = UILabel("", .text(.body), lines: 0), goal = UILabel("", .text(.subheadline), Theme.fg2, lines: 0)

    override init(frame: CGRect) {
        super.init(frame: frame)
        let stack = UIStackView(.vertical, 8, .fill, [title, state, summary, goal])
        stack.setCustomSpacing(4, after: title)
        contentView.fill(stack, .init(top: 4, leading: 20, bottom: 12, trailing: 20))
        backgroundConfiguration = .clear()
        title.accessibilityTraits = .header
    }

    required init?(coder: NSCoder) { fatalError() }

    func show(_ m: Matter) {
        title.text = m.name
        state.text = m.isInbox ? "还没归到事项里的任务" : m.stateLine
        state.textColor = m.warning == nil || m.isEnded ? Theme.fg3 : Theme.important
        summary.text = m.current_summary?.trimmingCharacters(in: .whitespacesAndNewlines)
        goal.text = m.goal.map { "目标：\($0.trimmingCharacters(in: .whitespacesAndNewlines))" }
        for label in [summary, goal] { label.isHidden = (label.text ?? "").isEmpty || m.isInbox }
    }
}
