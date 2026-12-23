import UIKit

/// 所有事项里的任务，按现在轮到谁分组。
final class TasksController: PageController, Placed, UICollectionViewDelegate {
    private var tasks: [MatterTask] = [], isLoaded = false
    private var source: UICollectionViewDiffableDataSource<MatterTask.Group, MatterTask>!

    var place: Place.Page { .tasks }
    override var isEmpty: Bool { source.snapshot().numberOfItems == 0 }
    override var emptyText: (icon: String, title: String, text: String) { ("checklist", "没有任务", "点右上角的加号记一条，会放进收集箱。") }

    override func makeLayout() -> UICollectionViewLayout { .rows(headers: true) }

    override func viewDidLoad() {
        super.viewDidLoad()
        title = "任务"
        navigationItem.largeTitleDisplayMode = .never
        let add = UIBarButtonItem(image: UIImage(systemName: "plus"), primaryAction: UIAction { [weak self] _ in self?.add() })
        add.accessibilityLabel = "加任务"
        navigationItem.rightBarButtonItem = add
        list.delegate = self
        let row = UICollectionView.CellRegistration<TaskCell, MatterTask> { cell, _, task in
            cell.show(task, matter: task.matterName ?? "")
            cell.onTick = { TaskBook.toggle(task, in: task.matter_public_id ?? "") }
        }
        source = .init(collectionView: list) { list, path, item in list.dequeueConfiguredReusableCell(using: row, for: path, item: item) }
        let header = UICollectionView.SupplementaryRegistration<HeaderView>(elementKind: UICollectionView.elementKindSectionHeader) { [weak self] view, _, path in
            view.label.text = self?.source.sectionIdentifier(for: path.section)?.rawValue
        }
        source.supplementaryViewProvider = { list, _, path in list.dequeueConfiguredReusableSupplementary(using: header, for: path) }
        NotificationCenter.default.addObserver(self, selector: #selector(edited), name: TaskBook.changed, object: nil)
    }

    @objc private func edited(_ note: Notification) { if note.userInfo != nil { reload() } else if isLoaded { apply() } }

    override func load() async throws {
        do {
            try await API.shared.load("/api/matters/tasks", as: TaskList.self) { all, _ in
                (tasks, isLoaded) = (all.items.compactMap(\.value), true)
                apply()
            }
        } catch API.Failure.server(let code, _) where code == "HTTP_404" || code.contains("NOT_FOUND") {
            throw API.Failure.server(code: code, message: "Mac 上的 MailAgent 版本较旧，更新后才能在这里看任务")
        }
    }

    private func apply() {
        var shot = NSDiffableDataSourceSnapshot<MatterTask.Group, MatterTask>()
        for (group, mine) in MatterTask.grouped(TaskBook.apply(tasks)) {
            shot.appendSections([group])
            shot.appendItems(mine)
        }
        source.apply(shot, animatingDifferences: list.window != nil && !isEmpty)
        settle()
    }

    private func add() {
        NoteController.open(from: self, "加任务", "要做什么") { text in
            let box: MatterList.Inbox = try await API.shared.post("/api/matters/inbox")
            try await TaskBook.write(box.matter.public_id, "/items", ["kind": "action", "title": text])
        } done: { [weak self] in
            Undo.shared.tell("已放进收集箱")
            self?.reload()
        }
    }

    func collectionView(_ collectionView: UICollectionView, didSelectItemAt path: IndexPath) {
        collectionView.deselectItem(at: path, animated: true)
        guard let task = source.itemIdentifier(for: path), let id = task.matter_public_id else { return }
        push(MatterController(id, task.matterName ?? ""), full: false)
    }
}

extension MatterTask {
    /// 分好组、排好序。没做完的，快到期的在前；做完的，刚做完的在前，只留最近十条。
    static func grouped(_ tasks: [MatterTask]) -> [(Group, [MatterTask])] {
        let groups = Dictionary(grouping: tasks.filter(\.isTask), by: \.group)
        return Group.allCases.compactMap { group in
            guard var mine = groups[group] else { return nil }
            if group == .done {
                mine = Array(mine.sorted { $0.completed_at ?? 0 > $1.completed_at ?? 0 }.prefix(10))
            } else {
                mine.sort { ($0.due_at ?? .infinity, -($0.created_at ?? 0)) < ($1.due_at ?? .infinity, -($1.created_at ?? 0)) }
            }
            return (group, mine)
        }
    }

    var dueText: String? {
        guard let due_at, !isEnded else { return nil }
        let calendar = Calendar.current, due = Dates.ms(due_at)
        let days = calendar.dateComponents([.day], from: calendar.startOfDay(for: .now), to: calendar.startOfDay(for: due)).day ?? 0
        return switch days {
        case ..<0: "已过期 \(-days) 天"
        case 0: "今天到期"
        case 1: "明天到期"
        default: "\(Dates.short(due))到期"
        }
    }
}

extension UICollectionViewLayout {
    /// 通栏的列表。
    /// - Parameter chips: 第一行是筛选条，上下不画线。
    static func rows(headers: Bool, chips: Bool = false) -> UICollectionViewLayout {
        UICollectionViewCompositionalLayout { _, environment in
            var config = UICollectionLayoutListConfiguration(appearance: .plain)
            config.backgroundColor = .clear
            config.separatorConfiguration.color = Theme.line
            if chips {
                config.itemSeparatorHandler = { path, line in
                    var line = line
                    if path.item == 0 { line.topSeparatorVisibility = .hidden; line.bottomSeparatorVisibility = .hidden }
                    if path.item == 1 { line.topSeparatorVisibility = .hidden }
                    return line
                }
            }
            config.headerMode = headers ? .supplementary : .none
            config.headerTopPadding = 0
            let section = NSCollectionLayoutSection.list(using: config, layoutEnvironment: environment)
            section.boundarySupplementaryItems.forEach { $0.pinToVisibleBounds = false }
            section.contentInsets.bottom = headers ? 14 : 0
            return section
        }
    }
}

/// 一条任务：左边的圆圈勾掉，点文字看所在的事项。
final class TaskCell: UICollectionViewListCell {
    private let tick = UIButton(configuration: .plain()), title = UILabel("", .text(.callout), lines: 0), note = UILabel("", .text(.footnote), Theme.fg3, lines: 2)
    var onTick: (() -> Void)?

    override init(frame: CGRect) {
        super.init(frame: frame)
        tick.configuration?.contentInsets = .zero
        tick.size(44, 44)
        tick.addAction(UIAction { [weak self] _ in self?.tap() }, for: .touchUpInside)
        let words = UIStackView(.vertical, 2, .fill, [title, note])
        for v in [tick, words] as [UIView] { v.translatesAutoresizingMaskIntoConstraints = false; contentView.addSubview(v) }
        NSLayoutConstraint.activate([
            tick.leadingAnchor.constraint(equalTo: contentView.leadingAnchor, constant: 9),
            tick.centerYAnchor.constraint(equalTo: title.firstBaselineAnchor, constant: -5),
            words.leadingAnchor.constraint(equalTo: tick.trailingAnchor, constant: 1),
            words.trailingAnchor.constraint(equalTo: contentView.trailingAnchor, constant: -20),
            words.topAnchor.constraint(equalTo: contentView.topAnchor, constant: 12),
            words.bottomAnchor.constraint(equalTo: contentView.bottomAnchor, constant: -12),
            separatorLayoutGuide.leadingAnchor.constraint(equalTo: words.leadingAnchor)
        ])
    }

    required init?(coder: NSCoder) { fatalError() }

    func show(_ task: MatterTask, matter: String? = nil) {
        draw(done: task.isEnded, text: task.title)
        tick.isUserInteractionEnabled = true
        tick.accessibilityLabel = (task.isEnded ? "改回没做完：" : "做完：") + task.title
        var parts = [matter, task.dueText]
        if task.kind == "question" { parts.append("有个问题要定") }
        if task.kind == "blocker" { parts.append("卡住了") }
        if !task.isEnded, let who = task.waiting_on_name { parts.append("等 \(who)") }
        if !task.isEnded, let state = task.latest_dispatch?.state {
            switch state {
            case "queued", "running": parts.append("助手正在做")
            case "failed": parts.append("助手没做成")
            case "done", "canceled": break
            default: parts.append("助手在等你")
            }
        }
        if task.status == "canceled" { parts.append("已取消") }
        // 事项自己的页面里写得下说明，跨事项的列表只写在哪件事里
        if matter == nil, let text = task.description?.plain { parts.append(text) }
        note.text = parts.compactMap(\.self).filter { !$0.isEmpty }.joined(separator: " · ")
        note.isHidden = note.text?.isEmpty ?? true
        note.textColor = task.dueText?.hasPrefix("已过期") == true ? Theme.critical : Theme.fg3
    }

    private func draw(done: Bool, text: String) {
        tick.configuration?.image = .symbol(done ? "checkmark.circle.fill" : "circle", .title3, .regular)
        tick.configuration?.baseForegroundColor = done ? Theme.done : Theme.fg3
        title.attributedText = NSAttributedString(string: text, attributes: done ? [.strikethroughStyle: NSUnderlineStyle.single.rawValue] : [:])
        title.textColor = done ? Theme.fg3 : Theme.fg
    }

    /// 先在原地勾上，看清楚了再换到别的组。
    private func tap() {
        let done = tick.accessibilityLabel?.hasPrefix("做完") ?? false
        tick.isUserInteractionEnabled = false
        draw(done: done, text: title.text ?? "")
        if !Theme.calm { tick.imageView?.addSymbolEffect(.bounce) }
        let act = onTick
        Task { try? await Task.sleep(for: .milliseconds(350)); act?() }
    }

    override func updateConfiguration(using state: UICellConfigurationState) {
        var background = UIBackgroundConfiguration.clear()
        background.backgroundColor = state.isHighlighted || state.isSelected ? Theme.fg.withAlphaComponent(0.06) : .clear
        backgroundConfiguration = background
    }
}

/// 从底部升起的小输入框：加任务、记进展。没存成功时文字留着。
final class NoteController: UIViewController {
    private let composer: Composer, save: (String) async throws -> Void, done: () -> Void
    private let note = UILabel("", .text(.footnote), Theme.critical, lines: 0)

    static func open(from page: UIViewController, _ title: String, _ hint: String, save: @escaping (String) async throws -> Void, done: @escaping () -> Void) {
        let me = NoteController(title, hint, save, done), nav = UINavigationController(rootViewController: me)
        nav.sheetPresentationController?.detents = [.custom { _ in 170 }, .large()]
        nav.sheetPresentationController?.prefersGrabberVisible = true
        page.present(nav, animated: true)
    }

    private init(_ title: String, _ hint: String, _ save: @escaping (String) async throws -> Void, _ done: @escaping () -> Void) {
        composer = Composer(hint)
        (self.save, self.done) = (save, done)
        super.init(nibName: nil, bundle: nil)
        self.title = title
    }

    required init?(coder: NSCoder) { fatalError() }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = Theme.canvas
        navigationItem.leftBarButtonItem = UIBarButtonItem(systemItem: .cancel, primaryAction: UIAction { [weak self] _ in self?.dismiss(animated: true) })
        note.isHidden = true
        let stack = UIStackView(.vertical, 8, .fill, [composer, note])
        stack.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(stack)
        NSLayoutConstraint.activate([
            stack.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor, constant: 12),
            stack.leadingAnchor.constraint(equalTo: view.leadingAnchor, constant: 16),
            stack.trailingAnchor.constraint(equalTo: view.trailingAnchor, constant: -16)
        ])
        composer.onSend = { [weak self] in self?.send($0) }
    }

    override func viewIsAppearing(_ animated: Bool) {
        super.viewIsAppearing(animated)
        composer.input.becomeFirstResponder()
    }

    private func send(_ text: String) {
        composer.isUserInteractionEnabled = false
        composer.alpha = 0.5
        composer.text = text
        note.isHidden = true
        Task {
            do {
                try await save(text)
                UIImpactFeedbackGenerator(style: .light).impactOccurred()
                dismiss(animated: true, completion: done)
            } catch {
                composer.isUserInteractionEnabled = true
                composer.alpha = 1
                note.text = "没有存成：\(error.localizedDescription)"
                note.isHidden = false
            }
        }
    }
}
