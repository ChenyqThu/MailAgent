import UIKit

final class SearchController: UIViewController, UICollectionViewDelegate, UISearchResultsUpdating {
    private nonisolated enum Section: String { case mail = "邮件", teams = "Teams" }
    private var list: UICollectionView!
    private var source: UICollectionViewDiffableDataSource<Section, SearchHit>!
    private var job: Task<Void, Never>?
    private var asked = ""

    override func viewDidLoad() {
        super.viewDidLoad()
        title = "搜索"
        view.backgroundColor = Theme.canvas
        let search = UISearchController()
        search.searchResultsUpdater = self
        search.obscuresBackgroundDuringPresentation = false
        search.searchBar.placeholder = "搜邮件和 Teams"
        navigationItem.searchController = search
        navigationItem.hidesSearchBarWhenScrolling = false

        var config = UICollectionLayoutListConfiguration(appearance: .plain)
        config.backgroundColor = .clear
        config.headerMode = .supplementary
        config.separatorConfiguration.color = Theme.line
        list = UICollectionView(frame: view.bounds, collectionViewLayout: UICollectionViewCompositionalLayout.list(using: config))
        list.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        list.backgroundColor = .clear
        list.keyboardDismissMode = .onDrag
        list.delegate = self
        view.addSubview(list)
        setContentScrollView(list)
        let row = UICollectionView.CellRegistration<HitCell, SearchHit> { cell, _, hit in cell.show(hit) }
        source = .init(collectionView: list) { list, path, hit in list.dequeueConfiguredReusableCell(using: row, for: path, item: hit) }
        let header = UICollectionView.SupplementaryRegistration<HeaderView>(elementKind: UICollectionView.elementKindSectionHeader) { [weak self] view, _, path in
            view.label.text = self?.source.sectionIdentifier(for: path.section)?.rawValue
        }
        source.supplementaryViewProvider = { list, _, path in list.dequeueConfiguredReusableSupplementary(using: header, for: path) }
        tell("搜邮件和 Teams", "可以加上人和时间，例如「上周 预算」。", icon: "magnifyingglass")
    }

    private func tell(_ title: String, _ text: String, icon: String) {
        var config = UIContentUnavailableConfiguration.empty()
        config.image = UIImage(systemName: icon)
        config.text = title
        config.secondaryText = text
        contentUnavailableConfiguration = config
    }

    func updateSearchResults(for controller: UISearchController) {
        let text = controller.searchBar.text?.trimmingCharacters(in: .whitespaces) ?? ""
        guard text != asked else { return }
        asked = text
        job?.cancel()
        guard !text.isEmpty else {
            source.apply(NSDiffableDataSourceSnapshot(), animatingDifferences: false)
            tell("搜邮件和 Teams", "可以加上人和时间，例如「上周 预算」。", icon: "magnifyingglass")
            return
        }
        job = Task { [weak self] in
            // 等拼音打完再搜，不为每个字母发一次请求
            try? await Task.sleep(for: .milliseconds(300))
            guard !Task.isCancelled, let self else { return }
            if source.snapshot().numberOfItems == 0 { contentUnavailableConfiguration = UIContentUnavailableConfiguration.loading() }
            do {
                let page: SearchPage = try await API.shared.get("/api/search", ["q": text, "kinds": "mail,teams", "limit": "60", "tz": TimeZone.current.identifier])
                guard !Task.isCancelled else { return }
                let hits = page.items.compactMap(\.value)
                var shot = NSDiffableDataSourceSnapshot<Section, SearchHit>()
                for section in [Section.mail, .teams] {
                    let mine = hits.filter { $0.kind == (section == .mail ? "mail" : "teams") }
                    if !mine.isEmpty { shot.appendSections([section]); shot.appendItems(mine) }
                }
                await source.apply(shot, animatingDifferences: false)
                if hits.isEmpty { tell("没有找到「\(text)」", "换个词，或者少写一个条件试试。", icon: "magnifyingglass") } else { contentUnavailableConfiguration = nil }
            } catch {
                guard !Task.isCancelled else { return }
                await source.apply(NSDiffableDataSourceSnapshot(), animatingDifferences: false)
                tell("没有搜成", error.localizedDescription, icon: "wifi.exclamationmark")
            }
        }
    }

    func collectionView(_ collectionView: UICollectionView, didSelectItemAt path: IndexPath) {
        collectionView.deselectItem(at: path, animated: true)
        guard let hit = source.itemIdentifier(for: path) else { return }
        let title = hit.title.map(\.t).joined()
        Task {
            let page: UIViewController
            if hit.kind == "mail", let id = hit.ref.internal_id {
                // 搜索结果不带会话编号，先问一次
                let rows: [Mail]? = try? await API.shared.get("/api/email/list-enriched", ["internalIds": "\(id)"])
                page = ThreadController(id: id, thread: rows?.first?.thread_id, subject: rows?.first?.subject ?? title)
            } else if let id = hit.ref.conversation_id {
                page = ChatController(id: id, name: hit.chat_title ?? hit.who)
            } else { return }
            page.hidesBottomBarWhenPushed = true
            navigationController?.pushViewController(page, animated: true)
        }
    }
}

final class HitCell: UICollectionViewListCell {
    private let title = UILabel("", .text(.callout, .medium)), side = UILabel("", .text(.footnote), Theme.fg3), who = UILabel("", .text(.footnote), Theme.fg2), text = UILabel("", .text(.subheadline), Theme.fg3, lines: 2)

    override init(frame: CGRect) {
        super.init(frame: frame)
        side.hug()
        contentView.fill(UIStackView(.vertical, 2, .fill, [UIStackView(.horizontal, 10, .firstBaseline, [title, side]), who, text]), .init(top: 11, leading: 20, bottom: 11, trailing: 20))
        separatorLayoutGuide.leadingAnchor.constraint(equalTo: contentView.leadingAnchor, constant: 20).isActive = true
    }

    required init?(coder: NSCoder) { fatalError() }

    func show(_ hit: SearchHit) {
        title.attributedText = mark(hit.title)
        side.text = Dates.short(hit.date.flatMap(Dates.parse))
        who.text = hit.chat_title.map { $0 == hit.who ? hit.who : "\(hit.who) · \($0)" } ?? hit.who
        text.attributedText = mark(hit.snippet)
        text.isHidden = hit.snippet.allSatisfy(\.t.isEmpty)
    }

    private func mark(_ parts: [SearchHit.Segment]) -> NSAttributedString {
        let all = NSMutableAttributedString()
        for p in parts { all.append(NSAttributedString(string: p.t, attributes: p.hit == true ? [.foregroundColor: Theme.accent] : [:])) }
        return all
    }

    override func updateConfiguration(using state: UICellConfigurationState) {
        var background = UIBackgroundConfiguration.clear()
        background.backgroundColor = state.isHighlighted || state.isSelected ? Theme.fg.withAlphaComponent(0.06) : .clear
        backgroundConfiguration = background
    }
}
