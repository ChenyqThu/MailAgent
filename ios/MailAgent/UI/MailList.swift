import UIKit

final class MailListController: PageController, UICollectionViewDelegate {
    private enum Filter: String, CaseIterable { case need = "需要处理", all = "全部", unread = "未读", flagged = "标旗" }
    private nonisolated enum Item: Hashable { case chips, mail(Int) }

    private var filter = Filter.need
    private var mails: [Int: Mail] = [:]
    private var order: [Int] = []
    private var loaded = false, more = true, loadingMore = false
    /// 已归档但还能撤销的，先从列表里拿掉
    private var hidden: Set<Int> = []
    private var source: UICollectionViewDiffableDataSource<Int, Item>!
    private let page = 80

    override var isEmpty: Bool { !loaded }

    override func makeLayout() -> UICollectionViewLayout {
        var config = UICollectionLayoutListConfiguration(appearance: .plain)
        config.backgroundColor = .clear
        config.separatorConfiguration.color = Theme.line
        config.itemSeparatorHandler = { path, separator in
            var separator = separator
            if path.item == 0 { separator.topSeparatorVisibility = .hidden; separator.bottomSeparatorVisibility = .hidden }
            return separator
        }
        config.trailingSwipeActionsConfigurationProvider = { [weak self] in self?.swipe($0, trailing: true) }
        config.leadingSwipeActionsConfigurationProvider = { [weak self] in self?.swipe($0, trailing: false) }
        return UICollectionViewCompositionalLayout.list(using: config)
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        title = "邮件"
        list.delegate = self
        let chips = UICollectionView.CellRegistration<ChipsCell, Item> { [weak self] cell, _, _ in
            cell.show(Filter.allCases.map(\.rawValue), selected: self?.filter.rawValue ?? "") { name in self?.choose(Filter(rawValue: name)!) }
        }
        let row = UICollectionView.CellRegistration<MailCell, Int> { [weak self] cell, _, id in
            if let mail = self?.mails[id] { cell.show(mail) }
        }
        source = .init(collectionView: list) { list, path, item in
            switch item {
            case .chips: list.dequeueConfiguredReusableCell(using: chips, for: path, item: item)
            case .mail(let id): list.dequeueConfiguredReusableCell(using: row, for: path, item: id)
            }
        }
    }

    private func query(_ offset: Int) -> [String: String] {
        var q = ["mailbox": "收件箱", "offset": "\(offset)", "limit": filter == .need ? "300" : "\(page)"]
        if filter == .unread { q["isRead"] = "false" }
        if filter == .flagged { q["isFlagged"] = "true" }
        return q
    }

    override func load() async throws {
        let asked = filter
        try await API.shared.load("/api/email/list-enriched", query(0), as: [Mail].self) { rows, cached in
            guard asked == filter else { return }
            more = rows.count == page && filter != .need
            let first = keep(rows)
            // 已经往下翻过的，保留后面几页，只更新第一页
            let rest = cached || order.count <= page ? [] : order.dropFirst(page).filter { !first.contains($0) }
            order = first + rest
            loaded = true
            apply()
        }
    }

    private func keep(_ rows: [Mail]) -> [Int] {
        rows.forEach { mails[$0.internal_id] = $0 }
        return rows.filter { filter != .need || $0.needsMe }.map(\.internal_id)
    }

    private func apply(animated: Bool = true) {
        var shot = NSDiffableDataSourceSnapshot<Int, Item>()
        shot.appendSections([0])
        shot.appendItems([.chips] + order.filter { !hidden.contains($0) }.map(Item.mail))
        let had = Set(source.snapshot().itemIdentifiers)
        shot.reconfigureItems(shot.itemIdentifiers.filter(had.contains))
        source.apply(shot, animatingDifferences: animated && list.window != nil && had.count > 1)
        settle()
        if shot.numberOfItems == 1 {
            var config = UIContentUnavailableConfiguration.empty()
            config.text = ["需要处理": "没有要处理的邮件", "未读": "没有未读", "标旗": "没有标旗的邮件"][filter.rawValue] ?? "没有邮件"
            contentUnavailableConfiguration = config
        }
    }

    private func choose(_ next: Filter) {
        guard next != filter else { return }
        filter = next
        order = []
        UISelectionFeedbackGenerator().selectionChanged()
        apply(animated: false)
        contentUnavailableConfiguration = UIContentUnavailableConfiguration.loading()
        reload()
    }

    func collectionView(_ collectionView: UICollectionView, willDisplay cell: UICollectionViewCell, forItemAt path: IndexPath) {
        guard more, !loadingMore, path.item > order.count - 25 else { return }
        loadingMore = true
        let asked = filter
        Task {
            defer { loadingMore = false }
            guard let rows: [Mail] = try? await API.shared.get("/api/email/list-enriched", query(order.count)), asked == filter else { return }
            more = rows.count == page
            let known = Set(order)
            order += keep(rows).filter { !known.contains($0) }
            apply(animated: false)
        }
    }

    func collectionView(_ collectionView: UICollectionView, shouldHighlightItemAt path: IndexPath) -> Bool { path.item > 0 }

    func collectionView(_ collectionView: UICollectionView, didSelectItemAt path: IndexPath) {
        collectionView.deselectItem(at: path, animated: true)
        guard case .mail(let id) = source.itemIdentifier(for: path), let mail = mails[id] else { return }
        let page = ThreadController(id: id, thread: mail.thread_id, subject: mail.subject)
        page.onArchive = { [weak self] in self?.archive(id) }
        page.onChange = { [weak self] change in
            guard let self else { return }
            change(&mails[id]!)
            refresh(id)
        }
        push(page)
    }

    private func refresh(_ id: Int) {
        var shot = source.snapshot()
        guard shot.indexOfItem(.mail(id)) != nil else { return }
        shot.reconfigureItems([.mail(id)])
        source.apply(shot, animatingDifferences: false)
    }

    // MARK: 滑动

    private func swipe(_ path: IndexPath, trailing: Bool) -> UISwipeActionsConfiguration? {
        guard case .mail(let id) = source.itemIdentifier(for: path), let mail = mails[id] else { return nil }
        if trailing {
            let archive = UIContextualAction(style: .destructive, title: "归档") { [weak self] _, _, done in self?.archive(id); done(true) }
            archive.image = UIImage(systemName: "archivebox.fill")
            archive.backgroundColor = Theme.archive
            let flag = UIContextualAction(style: .normal, title: mail.is_flagged ? "取消标旗" : "标旗") { [weak self] _, _, done in
                self?.set(id, "isFlagged", !mail.is_flagged) { $0.is_flagged.toggle() }
                done(true)
            }
            flag.image = UIImage(systemName: mail.is_flagged ? "flag.slash.fill" : "flag.fill")
            flag.backgroundColor = Theme.fill
            return UISwipeActionsConfiguration(actions: [archive, flag])
        }
        let read = UIContextualAction(style: .normal, title: mail.is_read ? "未读" : "已读") { [weak self] _, _, done in
            self?.set(id, "isRead", !mail.is_read) { $0.is_read.toggle() }
            done(true)
        }
        read.image = UIImage(systemName: mail.is_read ? "envelope.badge.fill" : "envelope.open.fill")
        read.backgroundColor = .systemBlue
        return UISwipeActionsConfiguration(actions: [read])
    }

    private func set(_ id: Int, _ field: String, _ value: Bool, _ change: (inout Mail) -> Void) {
        let old = mails[id]!
        change(&mails[id]!)
        refresh(id)
        Task {
            do { let _: Ignored = try await API.shared.post("/api/email/\(id)/flag", [field: value]) } catch {
                mails[id] = old
                refresh(id)
                Undo.shared.tell("没有改成：\(error.localizedDescription)")
            }
        }
    }

    private func archive(_ id: Int) {
        hidden.insert(id)
        apply()
        let restore = { [weak self] in _ = self?.hidden.remove(id); self?.apply() }
        Undo.shared.offer("已归档「\(mails[id]?.subject ?? "")」", commit: {
            do { let _: Ignored = try await API.shared.post("/api/email/\(id)/archive") } catch {
                restore()
                Undo.shared.tell("没有归档成功：\(error.localizedDescription)")
            }
        }, undo: { restore() })
    }
}

final class MailCell: UICollectionViewListCell {
    private let dot = UIView(), name = UILabel("", .text(.callout, .semibold)), time = UILabel("", .text(.footnote), Theme.fg3)
    private let flag = UIImageView(image: .symbol("flag.fill", .caption1)), subject = UILabel("", .text(.subheadline))
    private let summary = UILabel("", .text(.subheadline), Theme.fg3, lines: 2), meta = UILabel("", .text(.footnote), Theme.fg3)

    override init(frame: CGRect) {
        super.init(frame: frame)
        dot.backgroundColor = Theme.accent
        dot.layer.cornerRadius = 4.5
        dot.size(9, 9)
        flag.tintColor = Theme.accent
        flag.hug()
        time.hug()
        let head = UIStackView(.horizontal, 6, .firstBaseline, [name, flag, UIView(), time])
        let stack = UIStackView(.vertical, 3, .fill, [head, subject, summary, meta])
        stack.setCustomSpacing(6, after: summary)
        contentView.fill(stack, .init(top: 12, leading: 28, bottom: 12, trailing: 20))
        contentView.addSubview(dot)
        NSLayoutConstraint.activate([
            dot.leadingAnchor.constraint(equalTo: contentView.leadingAnchor, constant: 11),
            dot.centerYAnchor.constraint(equalTo: name.centerYAnchor),
            separatorLayoutGuide.leadingAnchor.constraint(equalTo: contentView.leadingAnchor, constant: 28)
        ])
    }

    required init?(coder: NSCoder) { fatalError() }

    func show(_ mail: Mail) {
        dot.isHidden = mail.is_read
        name.text = mail.name
        time.text = Dates.short(mail.date)
        flag.isHidden = !mail.is_flagged
        subject.text = mail.subject.isEmpty ? "（没有主题）" : mail.subject
        subject.font = .text(.subheadline, mail.is_read ? .regular : .semibold)
        summary.text = mail.snippet
        summary.isHidden = (mail.snippet ?? "").isEmpty
        let line = NSMutableAttributedString()
        if let p = mail.priority {
            line.append(NSAttributedString(string: p, attributes: [.foregroundColor: p == "紧急" ? Theme.critical : Theme.important, .font: UIFont.text(.footnote, .semibold)]))
        }
        for text in [mail.ai_action, (mail.attach_count ?? 0) > 0 ? "\(mail.attach_count!) 个附件" : nil].compactMap({ $0 }) {
            line.append(NSAttributedString(string: (line.length > 0 ? " · " : "") + text))
        }
        meta.attributedText = line
        meta.isHidden = line.length == 0
        accessibilityLabel = "\(mail.is_read ? "" : "未读，")\(mail.name)，\(mail.subject)，\(time.text ?? "")"
    }

    override func updateConfiguration(using state: UICellConfigurationState) {
        var background = UIBackgroundConfiguration.clear()
        background.backgroundColor = state.isHighlighted || state.isSelected ? Theme.fg.withAlphaComponent(0.06) : .clear
        backgroundConfiguration = background
    }
}

/// 列表顶部的一排筛选。
final class ChipsCell: UICollectionViewCell {
    private let row = UIStackView(.horizontal, 8, .center, []), scroll = UIScrollView()

    override init(frame: CGRect) {
        super.init(frame: frame)
        scroll.showsHorizontalScrollIndicator = false
        scroll.contentInset = .init(top: 0, left: 20, bottom: 0, right: 20)
        contentView.fill(scroll)
        scroll.fill(row)
        NSLayoutConstraint.activate([
            row.heightAnchor.constraint(equalTo: scroll.heightAnchor),
            contentView.heightAnchor.constraint(equalToConstant: 52)
        ])
    }

    required init?(coder: NSCoder) { fatalError() }

    func show(_ names: [String], selected: String, _ pick: @escaping (String) -> Void) {
        row.arrangedSubviews.forEach { $0.removeFromSuperview() }
        for name in names {
            let button = UIButton(name, name == selected ? .dark : .plain) { pick(name) }
            button.configuration?.contentInsets = .init(top: 8, leading: 15, bottom: 8, trailing: 15)
            button.configuration?.attributedTitle?.font = UIFont.text(.subheadline, .medium)
            button.isSelected = name == selected
            button.configurationUpdateHandler = nil
            row.addArrangedSubview(button)
        }
    }
}
