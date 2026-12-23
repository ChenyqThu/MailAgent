import UIKit

final class TodayController: PageController, UICollectionViewDelegate {
    private nonisolated enum Section: Hashable { case brief, deck, mail, teams, events }
    private nonisolated enum Item: Hashable { case brief(String), deck, mail(Today.Reply), teams(Attention), event(AgendaEntry) }

    private var today: Today?
    private var decisions: [Decision] = []
    private var events: [AgendaEntry] = []
    private var source: UICollectionViewDiffableDataSource<Section, Item>!
    private let deck = DeckView()

    override var isEmpty: Bool { today == nil }

    override func makeLayout() -> UICollectionViewLayout {
        UICollectionViewCompositionalLayout { [weak self] index, environment in
            var config = UICollectionLayoutListConfiguration(appearance: .plain)
            config.backgroundColor = .clear
            let section = self?.source?.sectionIdentifier(for: index)
            let bare = section == .brief || section == .deck
            config.headerMode = bare ? .none : .supplementary
            config.showsSeparators = !bare
            config.separatorConfiguration.color = Theme.line
            let layout = NSCollectionLayoutSection.list(using: config, layoutEnvironment: environment)
            layout.contentInsets.bottom = bare ? 0 : 20
            layout.boundarySupplementaryItems.forEach { $0.pinToVisibleBounds = false }
            return layout
        }
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        title = "今日"
        caption = Date.now.formatted(.dateTime.month().day().weekday(.abbreviated).locale(Locale(identifier: "zh_CN")))
        navigationItem.rightBarButtonItem = UIBarButtonItem(image: UIImage(systemName: "laptopcomputer.and.iphone"), primaryAction: UIAction { [weak self] _ in
            self?.present(UINavigationController(rootViewController: SettingsController()), animated: true)
        })
        navigationItem.rightBarButtonItem?.accessibilityLabel = "连接"
        list.delegate = self
        // 换一张卡片，高度跟着变
        list.selfSizingInvalidation = .enabledIncludingConstraints

        let brief = UICollectionView.CellRegistration<UICollectionViewListCell, String> { cell, _, text in
            let row = UIStackView(.horizontal, 12, .top, [BotView(30), UILabel(text, .text(.body), lines: 0)])
            cell.backgroundConfiguration = .clear()
            cell.contentView.subviews.forEach { $0.removeFromSuperview() }
            cell.contentView.fill(row, .init(top: 4, leading: 20, bottom: 14, trailing: 20))
        }
        let deckCell = UICollectionView.CellRegistration<UICollectionViewCell, Item> { [deck] cell, _, _ in
            if deck.superview !== cell.contentView { cell.contentView.fill(deck, .init(top: 4, leading: 16, bottom: 14, trailing: 16)) }
        }
        let row = UICollectionView.CellRegistration<LineCell, Item> { cell, _, item in
            switch item {
            case .mail(let r): cell.show(title: r.meta, side: Dates.short(Dates.parse(r.atIso)), text: r.title, note: "\(r.action) · 等了 \(Dates.waited(r.waitedMs))")
            case .teams(let a):
                let who = a.chatType == "oneOnOne" ? "" : "\(a.triggerSenderName ?? "")："
                cell.show(title: a.conversationDisplayName, side: Dates.short(a.triggerSentAtMs.map(Dates.ms)), text: who + (a.triggerPreview ?? ""), note: nil)
            case .event(let e): cell.show(title: e.title, side: e.allDay ? "全天" : "\(Dates.clock(e.start)) – \(Dates.clock(e.end))", text: e.calendarName ?? "", note: nil)
            default: break
            }
        }
        source = .init(collectionView: list) { list, path, item in
            switch item {
            case .brief(let text): list.dequeueConfiguredReusableCell(using: brief, for: path, item: text)
            case .deck: list.dequeueConfiguredReusableCell(using: deckCell, for: path, item: item)
            default: list.dequeueConfiguredReusableCell(using: row, for: path, item: item)
            }
        }
        let header = UICollectionView.SupplementaryRegistration<HeaderView>(elementKind: UICollectionView.elementKindSectionHeader) { [weak self] view, _, path in
            view.label.text = switch self?.source.sectionIdentifier(for: path.section) { case .mail: "要回的邮件"; case .teams: "Teams 里等你回"; default: "接下来的会" }
        }
        source.supplementaryViewProvider = { list, _, path in list.dequeueConfiguredReusableSupplementary(using: header, for: path) }

        deck.onAct = { [weak self] in self?.act($0, $1) }
    }

    override func load() async throws {
        let api = API.shared, zone = TimeZone.current.identifier
        let end = Calendar.current.startOfDay(for: .now).addingTimeInterval(86400)
        async let a: Void = api.load("/api/decisions", as: DecisionList.self) { @MainActor list, _ in
            self.decisions = list.items.compactMap(\.value).filter { !Self.answered.contains($0.id) }
            self.apply()
        }
        async let b: Void = api.load("/api/calendar/agenda", ["fromIso": Calendar.current.startOfDay(for: .now).ISO8601Format(), "toIso": end.ISO8601Format(), "tz": zone], as: [AgendaEntry].self) { @MainActor list, _ in
            self.events = list.filter { $0.source == "mail" && ($0.allDay || $0.end > .now) }
            self.apply()
        }
        try await api.load("/api/today", ["tz": zone], as: Today.self) { self.today = $0; _ = $1; self.apply() }
        _ = try? await (a, b)
    }

    /// 已经处理、但 Mac 还没来得及更新的卡，不再显示。
    private static var answered: Set<String> = []

    private func apply() {
        guard let today else { return }
        deck.show(decisions)
        var shot = NSDiffableDataSourceSnapshot<Section, Item>()
        shot.appendSections([.brief])
        shot.appendItems([.brief(sentence(today))])
        if !decisions.isEmpty { shot.appendSections([.deck]); shot.appendItems([.deck]) }
        func add(_ section: Section, _ items: [Item]) {
            guard !items.isEmpty else { return }
            shot.appendSections([section])
            shot.appendItems(items)
        }
        add(.mail, today.reply.prefix(12).map(Item.mail))
        add(.teams, today.teamsAttention.map(Item.teams))
        add(.events, events.map(Item.event))
        source.apply(shot, animatingDifferences: list.window != nil && !source.snapshot().itemIdentifiers.isEmpty)
        settle()
    }

    private func sentence(_ today: Today) -> String {
        var parts: [String] = []
        if !decisions.isEmpty { parts.append("\(decisions.count) 件事等你决定") }
        if !today.reply.isEmpty { parts.append("\(today.reply.count) 封邮件要回") }
        if !today.teamsAttention.isEmpty { parts.append("Teams 里 \(today.teamsAttention.count) 条等你回") }
        let meeting = events.first { !$0.allDay && $0.start > .now }.map { "\(Dates.clock($0.start)) 有「\($0.title)」。" } ?? ""
        return (parts.isEmpty ? "今天没有等你处理的事。" : parts.joined(separator: "，") + "。") + meeting
    }

    func collectionView(_ collectionView: UICollectionView, shouldHighlightItemAt path: IndexPath) -> Bool {
        switch source.itemIdentifier(for: path) { case .mail, .teams: true; default: false }
    }

    func collectionView(_ collectionView: UICollectionView, didSelectItemAt path: IndexPath) {
        collectionView.deselectItem(at: path, animated: true)
        switch source.itemIdentifier(for: path) {
        case .mail(let r): push(ThreadController(id: r.link.internalId, thread: r.threadId, subject: r.title))
        case .teams(let a): push(ChatController(id: a.conversationId, name: a.conversationDisplayName))
        default: break
        }
    }

    // MARK: 决定

    private func act(_ item: Decision, _ verb: DeckView.Verb) {
        let api = API.shared, via = item.answer_via
        let place = decisions.firstIndex(of: item) ?? 0
        decisions.removeAll { $0.id == item.id }
        Self.answered.insert(item.id)
        apply()
        let restore = { [weak self] in
            Self.answered.remove(item.id)
            guard let self, !decisions.contains(item) else { return }
            decisions.insert(item, at: min(place, decisions.count))
            // 撤销回来的卡放在最上面
            deck.show([])
            apply()
        }
        let run = { (path: String, fields: [String: Any]) in
            do { try await api.mutate(path, fields) } catch {
                restore()
                Undo.shared.tell("没有成功：\(error.localizedDescription)")
            }
        }
        let suggestion = "/api/assistant/suggestions/\(via.suggestion_id ?? 0)", draft = "/api/assistant/item-drafts/\(via.draft_id ?? 0)"
        switch verb {
        case .send: Undo.shared.offer("回信 10 秒后发出", seconds: 10, commit: { await run("\(draft)/send", [:]) }, undo: restore)
        case .drop: Undo.shared.offer("这封不发", commit: { await run("\(draft)/drop", [:]) }, undo: restore)
        case .answer(let text):
            let path = "/api/matters/\((via.matter_public_id ?? "").segment)/item-dispatches/\(via.dispatch_id ?? 0)/answer"
            Undo.shared.offer("已选「\(text)」", commit: { await run(path, ["text": text]) }, undo: restore)
        case .start(let owner): Undo.shared.offer(owner == "agent" ? "已交给助手" : "已记到任务", commit: { await run("\(suggestion)/start", ["owner": owner]) }, undo: restore)
        case .later: Undo.shared.offer("稍后再提醒你", commit: { await run("\(suggestion)/later", [:]) }, undo: restore)
        case .decline: Undo.shared.offer("不再提这件事", commit: { await run("\(suggestion)/decline", [:]) }, undo: restore)
        }
    }
}

/// 两到三行的通用行：标题、右侧时间、内容、备注。
final class LineCell: UICollectionViewListCell {
    private let title = UILabel("", .text(.callout, .semibold)), side = UILabel("", .text(.footnote), Theme.fg3)
    private let text = UILabel("", .text(.subheadline), Theme.fg2, lines: 2), note = UILabel("", .text(.footnote), Theme.fg3)

    override init(frame: CGRect) {
        super.init(frame: frame)
        side.hug()
        let stack = UIStackView(.vertical, 3, .fill, [UIStackView(.horizontal, 10, .firstBaseline, [title, side]), text, note])
        contentView.fill(stack, .init(top: 12, leading: 20, bottom: 12, trailing: 20))
        separatorLayoutGuide.leadingAnchor.constraint(equalTo: contentView.leadingAnchor, constant: 20).isActive = true
    }

    required init?(coder: NSCoder) { fatalError() }

    func show(title: String, side: String, text: String, note: String?) {
        self.title.text = title
        self.side.text = side
        self.text.text = text
        self.text.isHidden = text.isEmpty
        self.note.text = note
        self.note.isHidden = note == nil
    }

    override func updateConfiguration(using state: UICellConfigurationState) {
        var background = UIBackgroundConfiguration.clear()
        background.backgroundColor = state.isHighlighted || state.isSelected ? Theme.fg.withAlphaComponent(0.06) : .clear
        backgroundConfiguration = background
    }
}

final class HeaderView: UICollectionReusableView {
    let label = UILabel("", .text(.title3, .bold))
    override init(frame: CGRect) {
        super.init(frame: frame)
        fill(label, .init(top: 14, leading: 20, bottom: 6, trailing: 20))
        label.accessibilityTraits = .header
    }
    required init?(coder: NSCoder) { fatalError() }
}
