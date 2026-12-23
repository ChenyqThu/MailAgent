import UIKit

/// 和助手的历史对话。可以按说过的话搜索。
final class HistoryController: PageController, Placed, UICollectionViewDelegate, UISearchResultsUpdating {
    private nonisolated struct Row: Hashable { let talk: ChatSession; let text: String }

    private var talks: [ChatSession] = [], found: [Row]?
    private var source: UICollectionViewDiffableDataSource<String, Row>!
    private var search: Task<Void, Never>?
    /// 从对话页里打开时，选中后回到那一页
    private let onPick: ((ChatSession) -> Void)?

    init(onPick: ((ChatSession) -> Void)? = nil) {
        self.onPick = onPick
        super.init(nibName: nil, bundle: nil)
    }

    required init?(coder: NSCoder) { fatalError() }

    var place: Place.Page { .history }
    override var isEmpty: Bool { source.snapshot().numberOfItems == 0 }
    override var emptyText: (icon: String, title: String, text: String) {
        found == nil ? ("bubble.left.and.text.bubble.right", "还没有对话", "和助手说过的话会留在这里，Mac 上的也在。") : ("magnifyingglass", "没有找到", "换个词试试。")
    }

    override func makeLayout() -> UICollectionViewLayout {
        var config = UICollectionLayoutListConfiguration(appearance: .plain)
        config.backgroundColor = .clear
        config.separatorConfiguration.color = Theme.line
        config.headerMode = .supplementary
        config.headerTopPadding = 0
        return UICollectionViewCompositionalLayout.list(using: config)
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        title = "历史对话"
        navigationItem.largeTitleDisplayMode = .never
        let box = UISearchController()
        box.searchResultsUpdater = self
        box.obscuresBackgroundDuringPresentation = false
        box.searchBar.placeholder = "搜说过的话"
        navigationItem.searchController = box
        navigationItem.preferredSearchBarPlacement = .stacked
        navigationItem.hidesSearchBarWhenScrolling = false
        list.delegate = self
        list.keyboardDismissMode = .onDrag
        let row = UICollectionView.CellRegistration<LineCell, Row> { cell, _, row in
            cell.show(title: row.talk.name, side: Dates.short(row.talk.date), text: row.text, note: row.talk.topic.map { "关于：\($0)" })
        }
        source = .init(collectionView: list) { list, path, item in list.dequeueConfiguredReusableCell(using: row, for: path, item: item) }
        let header = UICollectionView.SupplementaryRegistration<HeaderView>(elementKind: UICollectionView.elementKindSectionHeader) { [weak self] view, _, path in
            view.label.font = .text(.headline)
            view.label.text = self?.source.sectionIdentifier(for: path.section)
        }
        source.supplementaryViewProvider = { list, _, path in list.dequeueConfiguredReusableSupplementary(using: header, for: path) }
    }

    override func load() async throws {
        try await API.shared.load("/api/chat/sessions/all", ["limit": "200"], as: [Lossy<ChatSession>].self) { all, _ in
            talks = all.compactMap(\.value).filter(\.isUsable)
            if found == nil { apply() }
        }
    }

    private func apply() {
        var shot = NSDiffableDataSourceSnapshot<String, Row>()
        if let found {
            if !found.isEmpty { shot.appendSections(["搜到的对话"]); shot.appendItems(found) }
        } else {
            let calendar = Calendar.current, week = Date.now.addingTimeInterval(-7 * 86400)
            for talk in talks {
                let date = talk.date
                let day = calendar.isDateInToday(date) ? "今天" : calendar.isDateInYesterday(date) ? "昨天" : date > week ? "最近七天" : "更早"
                if shot.sectionIdentifiers.last != day {
                    // 列表本来就按时间倒着排，出现过的组不会再出现
                    guard !shot.sectionIdentifiers.contains(day) else { continue }
                    shot.appendSections([day])
                }
                shot.appendItems([Row(talk: talk, text: talk.last_message?.content?.plain ?? "")])
            }
        }
        source.apply(shot, animatingDifferences: false)
        settle()
    }

    func updateSearchResults(for box: UISearchController) {
        let text = box.searchBar.text?.trimmingCharacters(in: .whitespaces) ?? ""
        search?.cancel()
        guard !text.isEmpty else {
            if found != nil { found = nil; apply() }
            return
        }
        search = Task { [weak self] in
            // 等拼音打完再搜
            try? await Task.sleep(for: .milliseconds(300))
            guard !Task.isCancelled, let self else { return }
            // 标题和话题在手机上就能对上，说过的话要问 Mac
            var rows = talks.filter { "\($0.name) \($0.topic ?? "")".localizedCaseInsensitiveContains(text) }.map { Row(talk: $0, text: $0.last_message?.content?.plain ?? "") }
            do {
                let hits: [Lossy<ChatHit>] = try await API.shared.get("/api/chat/sessions/search", ["q": text, "limit": "20", "origin": "interactive"])
                let known = Set(rows.map(\.talk.id))
                rows += hits.compactMap(\.value).filter { $0.session.isUsable && !known.contains($0.session.id) }.map { Row(talk: $0.session, text: $0.snippets.first?.snippet.plain ?? "") }
            } catch {
                guard !Task.isCancelled else { return }
                if rows.isEmpty { found = []; apply(); return settle(error) }
            }
            guard !Task.isCancelled else { return }
            found = rows
            apply()
        }
    }

    func collectionView(_ collectionView: UICollectionView, didSelectItemAt path: IndexPath) {
        collectionView.deselectItem(at: path, animated: true)
        guard let talk = source.itemIdentifier(for: path)?.talk else { return }
        if let onPick { return onPick(talk) }
        Assistant.shared.open(talk)
        let cell = collectionView.cellForItem(at: path)
        (tabBarController as? RootController)?.ask(row: { [weak cell] in cell?.window == nil ? nil : cell })
    }
}
