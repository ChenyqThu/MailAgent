import UIKit

final class TeamsController: PageController, UICollectionViewDelegate {
    private enum Filter: String, CaseIterable { case wait = "等你回", all = "全部", unread = "未读" }
    private nonisolated enum Item: Hashable { case chips, row(String) }

    private var filter = Filter.wait
    private var rows: [String: Conversation] = [:], order: [String] = []
    private var waiting: [String: Attention] = [:]
    private var loaded = false, chosen = false
    private var source: UICollectionViewDiffableDataSource<Int, Item>!

    override var isEmpty: Bool { !loaded }

    override func makeLayout() -> UICollectionViewLayout {
        var config = UICollectionLayoutListConfiguration(appearance: .plain)
        config.backgroundColor = .clear
        config.showsSeparators = false
        return UICollectionViewCompositionalLayout.list(using: config)
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        title = "Teams"
        list.delegate = self
        let chips = UICollectionView.CellRegistration<ChipsCell, Item> { [weak self] cell, _, _ in
            cell.show(Filter.allCases.map(\.rawValue), selected: self?.filter.rawValue ?? "") { self?.choose(Filter(rawValue: $0)!) }
        }
        let row = UICollectionView.CellRegistration<ConversationCell, String> { [weak self] cell, _, id in
            if let c = self?.rows[id] { cell.show(c, self?.waiting[id]) }
        }
        source = .init(collectionView: list) { list, path, item in
            switch item {
            case .chips: list.dequeueConfiguredReusableCell(using: chips, for: path, item: item)
            case .row(let id): list.dequeueConfiguredReusableCell(using: row, for: path, item: id)
            }
        }
    }

    override func load() async throws {
        try? await API.shared.load("/api/teams/attention", ["state": "open"], as: Attentions.self) { list, _ in
            waiting = Dictionary(list.items.map { ($0.conversationId, $0) }) { a, _ in a }
        }
        try await API.shared.load("/api/teams/conversations", ["limit": "100"], as: ConversationList.self) { list, _ in
            rows = Dictionary(list.items.map { ($0.conversationId, $0) }) { a, _ in a }
            order = list.items.map(\.conversationId)
            // 没有人在等你回时，默认就看全部，不留空白页
            if !chosen { filter = order.contains { waiting[$0] != nil } ? .wait : .all }
            loaded = true
            apply()
        }
    }

    private nonisolated struct Attentions: Decodable, Sendable { let items: [Attention] }

    private func apply() {
        let shown = order.filter { id in
            switch filter { case .wait: waiting[id] != nil; case .unread: rows[id]?.isUnread ?? false; case .all: true }
        }
        var shot = NSDiffableDataSourceSnapshot<Int, Item>()
        shot.appendSections([0])
        shot.appendItems([.chips] + shown.map(Item.row))
        let had = Set(source.snapshot().itemIdentifiers)
        shot.reconfigureItems(shot.itemIdentifiers.filter(had.contains))
        source.apply(shot, animatingDifferences: false)
        settle()
        if shown.isEmpty {
            var config = UIContentUnavailableConfiguration.empty()
            config.text = filter == .wait ? "没有人在等你回" : filter == .unread ? "没有未读" : "没有会话"
            contentUnavailableConfiguration = config
        }
    }

    private func choose(_ next: Filter) {
        guard next != filter else { return }
        chosen = true
        filter = next
        UISelectionFeedbackGenerator().selectionChanged()
        apply()
    }

    func collectionView(_ collectionView: UICollectionView, shouldHighlightItemAt path: IndexPath) -> Bool { path.item > 0 }

    func collectionView(_ collectionView: UICollectionView, didSelectItemAt path: IndexPath) {
        collectionView.deselectItem(at: path, animated: true)
        guard case .row(let id) = source.itemIdentifier(for: path), let c = rows[id] else { return }
        push(ChatController(id: id, name: c.displayName, info: c))
    }
}

final class ConversationCell: UICollectionViewListCell {
    private let avatar = AvatarView(46), dot = UIView()
    private let name = UILabel("", .text(.callout, .semibold)), time = UILabel("", .text(.footnote), Theme.fg3), text = UILabel("", .text(.subheadline), Theme.fg2, lines: 2)

    override init(frame: CGRect) {
        super.init(frame: frame)
        dot.backgroundColor = Theme.accent
        dot.layer.cornerRadius = 4.5
        dot.size(9, 9)
        time.hug()
        let words = UIStackView(.vertical, 2, .fill, [UIStackView(.horizontal, 8, .firstBaseline, [name, UIView(), time]), UIStackView(.horizontal, 10, .center, [text, UIView(), dot])])
        contentView.fill(UIStackView(.horizontal, 12, .center, [avatar, words]), .init(top: 10, leading: 20, bottom: 10, trailing: 20))
    }

    required init?(coder: NSCoder) { fatalError() }

    func show(_ c: Conversation, _ wait: Attention?) {
        avatar.show(c.displayName, path: c.avatarUrl)
        name.text = c.displayName
        time.text = Dates.short(c.lastMessageAtMs.map(Dates.ms))
        dot.isHidden = !(c.isUnread ?? false)
        if let wait {
            let who = c.isGroup ? "\(wait.triggerSenderName ?? "")：" : ""
            text.text = who + (wait.triggerPreview ?? "")
            text.textColor = Theme.fg
        } else {
            text.text = c.lastMessagePreview
            text.textColor = Theme.fg3
        }
        text.numberOfLines = wait == nil ? 1 : 2
        accessibilityLabel = "\(dot.isHidden ? "" : "未读，")\(c.displayName)，\(text.text ?? "")"
    }

    override func updateConfiguration(using state: UICellConfigurationState) {
        var background = UIBackgroundConfiguration.clear()
        background.backgroundColor = state.isHighlighted || state.isSelected ? Theme.fg.withAlphaComponent(0.06) : .clear
        backgroundConfiguration = background
    }
}
