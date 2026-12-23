import UIKit

/// 一个 Teams 会话。
final class ChatController: UIViewController, Placed, UICollectionViewDelegate {
    private nonisolated enum Item: Hashable { case digest(String), day(String), note(Int, String), new, message(Int) }
    private struct Pending { var message: Message; var outbound: String?; var state: String; var canUndo: Bool }

    private let id: String, name: String
    private var info: Conversation?
    private var messages: [Message] = [], pending: [Pending] = []
    private var seenThrough: Int?, cursor: Int?, hasOlder = false, digest: String?
    private var list: UICollectionView!
    private var source: UICollectionViewDiffableDataSource<Int, Item>!
    private let composer = Composer("发消息")
    private var poll: Task<Void, Never>?
    private var placed = false, loadingOlder = false

    init(id: String, name: String, info: Conversation? = nil) {
        self.id = id
        self.name = name
        self.info = info
        seenThrough = info?.localSeenThroughId
        super.init(nibName: nil, bundle: nil)
    }

    required init?(coder: NSCoder) { fatalError() }

    var place: Place.Page { .chat(id, name: name) }
    private var base: String { "/api/teams/conversations/\(id.segment)" }
    private var isGroup: Bool { info?.isGroup ?? (Set(messages.filter { !$0.isFromMe }.compactMap(\.senderName)).count > 1) }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = Theme.canvas
        title = name
        navigationItem.largeTitleDisplayMode = .never
        if let n = info?.memberCount, isGroup, n > 0 { navigationItem.subtitle = "\(n) 人" }
        let ask = UIBarButtonItem(image: BotView.image(26))
        ask.accessibilityLabel = "问助手"
        ask.primaryAction = UIAction(image: BotView.image(26)) { [weak self, weak ask] _ in
            guard let self else { return }
            let about = "用户正在手机上看 Teams 会话「\(name)」：conversation_id=\(id)。需要消息内容时用工具读取。"
            (tabBarController as? RootController)?.ask(about: .init(name: name, note: about, hints: ["这里在说什么", "帮我想一句回复"]), from: ask)
        }
        navigationItem.rightBarButtonItem = ask

        var config = UICollectionLayoutListConfiguration(appearance: .plain)
        config.showsSeparators = false
        config.backgroundColor = .clear
        list = UICollectionView(frame: .zero, collectionViewLayout: UICollectionViewCompositionalLayout.list(using: config))
        list.backgroundColor = .clear
        list.keyboardDismissMode = .interactive
        list.delegate = self
        list.contentInset.top = 8
        view.fill(list)
        setContentScrollView(list, for: .top)

        composer.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(composer)
        NSLayoutConstraint.activate([
            composer.leadingAnchor.constraint(equalTo: view.leadingAnchor, constant: 12),
            composer.trailingAnchor.constraint(equalTo: view.trailingAnchor, constant: -12),
            composer.bottomAnchor.constraint(equalTo: view.keyboardLayoutGuide.topAnchor, constant: -8)
        ])
        let edge = UIScrollEdgeElementContainerInteraction()
        edge.scrollView = list
        edge.edge = .bottom
        composer.addInteraction(edge)
        composer.onSend = { [weak self] in self?.send($0) }

        let bubble = UICollectionView.CellRegistration<BubbleCell, Int> { [weak self] cell, _, id in self?.fill(cell, id) }
        let line = UICollectionView.CellRegistration<UICollectionViewListCell, Item> { cell, _, item in
            cell.backgroundConfiguration = .clear()
            cell.contentView.subviews.forEach { $0.removeFromSuperview() }
            switch item {
            case .digest(let text):
                let box = UIView()
                box.backgroundColor = Theme.card
                box.layer.cornerRadius = 16
                box.layer.cornerCurve = .continuous
                box.fill(UIStackView(.horizontal, 10, .top, [BotView(22), UILabel(text, .text(.subheadline), Theme.fg2, lines: 0)]), .init(top: 12, leading: 14, bottom: 12, trailing: 14))
                cell.contentView.fill(box, .init(top: 4, leading: 16, bottom: 10, trailing: 16))
            case .day(let text), .note(_, let text):
                let label = UILabel(text, .text(.footnote), Theme.fg3, lines: 2)
                label.textAlignment = .center
                cell.contentView.fill(label, .init(top: 14, leading: 16, bottom: 8, trailing: 16))
            default:
                let label = UILabel("新消息", .text(.footnote, .semibold), Theme.accent), a = UIView(), b = UIView()
                label.hug()
                for v in [a, b] { v.backgroundColor = Theme.accent.withAlphaComponent(0.35); v.size(nil, 1) }
                let row = UIStackView(.horizontal, 10, .center, [a, label, b])
                a.widthAnchor.constraint(equalTo: b.widthAnchor).isActive = true
                cell.contentView.fill(row, .init(top: 12, leading: 16, bottom: 6, trailing: 16))
            }
        }
        source = .init(collectionView: list) { list, path, item in
            if case .message(let id) = item { return list.dequeueConfiguredReusableCell(using: bubble, for: path, item: id) }
            return list.dequeueConfiguredReusableCell(using: line, for: path, item: item)
        }
        contentUnavailableConfiguration = UIContentUnavailableConfiguration.loading()
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        poll?.cancel()
        poll = Task { [weak self] in
            await self?.start()
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(4))
                await self?.refresh(localOnly: true)
            }
        }
    }

    override func viewDidDisappear(_ animated: Bool) {
        super.viewDidDisappear(animated)
        poll?.cancel()
    }

    // 输入框变高或键盘升起时，内容跟着让开，停在底部的仍停在底部
    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        let space = view.bounds.maxY - composer.frame.minY + 10 - view.safeAreaInsets.bottom
        guard abs(list.contentInset.bottom - space) > 0.5 else { return }
        let stick = placed && nearBottom
        list.contentInset.bottom = space
        list.verticalScrollIndicatorInsets.bottom = space
        if stick { toBottom(false) }
    }

    private var bottomOffset: CGFloat { max(-list.adjustedContentInset.top, list.contentSize.height + list.adjustedContentInset.bottom - list.bounds.height) }
    private var nearBottom: Bool { bottomOffset - list.contentOffset.y < 80 }
    private func toBottom(_ animated: Bool) { list.setContentOffset(CGPoint(x: 0, y: bottomOffset), animated: animated) }

    // MARK: 数据

    private func start() async {
        Task {
            if let found: ItemList<Digest> = try? await API.shared.get("\(base)/digests", ["limit": "1"]), let text = found.items.first?.aiSummary, !text.isEmpty {
                digest = text
                apply()
            }
        }
        do {
            try await API.shared.load("\(base)/messages", ["limit": "40"], as: MessageList.self) { page, _ in take(page) }
            contentUnavailableConfiguration = nil
        } catch where messages.isEmpty && !Task.isCancelled {
            var config = UIContentUnavailableConfiguration.empty()
            config.text = "打不开这个会话"
            config.secondaryText = error.localizedDescription
            contentUnavailableConfiguration = config
        } catch {}
        // 只清 MailAgent 自己的未读数
        if let last = messages.last?.messageId { let _: Ignored? = try? await API.shared.post("\(base)/seen", ["messageId": last]) }
    }

    private nonisolated struct ItemList<T: Decodable & Sendable>: Decodable, Sendable { let items: [T] }

    private func refresh(localOnly: Bool) async {
        guard let page: MessageList = try? await API.shared.get("\(base)/messages", ["limit": "40", "localOnly": "\(localOnly)"]), !Task.isCancelled else { return }
        take(page)
    }

    private func take(_ page: MessageList) {
        let fresh = page.items.filter { $0.deletedAtMs == nil && $0.kind != "system" }.sorted { $0.sentAtMs < $1.sentAtMs }
        let first = fresh.first?.sentAtMs ?? 0
        let next = messages.filter { $0.sentAtMs < first } + fresh
        // 发出去的消息出现在列表里后，去掉占位的那条
        pending.removeAll { p in fresh.contains { $0.isFromMe && $0.sentAtMs > p.message.sentAtMs - 5000 && $0.contentText.trimmingCharacters(in: .whitespacesAndNewlines) == p.message.contentText } }
        if cursor == nil { cursor = page.oldestCursor; hasOlder = page.hasOlder ?? false }
        guard next != messages || !placed else { return }
        messages = next
        apply()
    }

    private func apply() {
        guard isViewLoaded, !messages.isEmpty || !pending.isEmpty else { return }
        contentUnavailableConfiguration = nil
        var items: [Item] = digest.map { [.digest($0)] } ?? []
        var day = ""
        var marked = seenThrough == nil
        for m in messages + pending.map(\.message) {
            let date = Dates.ms(m.sentAtMs)
            let name = Calendar.current.isDateInToday(date) ? "今天" : Dates.short(date)
            if name != day { items.append(.day(name)); day = name }
            if !marked, !m.isFromMe, m.messageId > seenThrough! { items.append(.new); marked = true }
            items.append(m.kind == "call" ? .note(m.messageId, "\(Dates.clock(date)) \(m.contentText)") : .message(m.messageId))
        }
        var shot = NSDiffableDataSourceSnapshot<Int, Item>()
        shot.appendSections([0])
        shot.appendItems(items)
        let had = Set(source.snapshot().itemIdentifiers), stick = nearBottom
        shot.reconfigureItems(items.filter(had.contains))
        source.apply(shot, animatingDifferences: false)
        list.layoutIfNeeded()
        if !placed {
            placed = true
            // 有没看过的就停在分隔线，没有就停在最后
            if let i = items.firstIndex(of: .new), items.count - i > 8 { list.scrollToItem(at: IndexPath(item: i, section: 0), at: .top, animated: false) } else { toBottom(false) }
        } else if stick { toBottom(true) }
    }

    func scrollViewDidScroll(_ scrollView: UIScrollView) {
        guard placed, hasOlder, !loadingOlder, let cursor, scrollView.contentOffset.y < 300 else { return }
        loadingOlder = true
        Task {
            defer { loadingOlder = false }
            guard let page: MessageList = try? await API.shared.get("\(base)/messages", ["limit": "40", "before": "\(cursor)"]) else { return }
            self.cursor = page.oldestCursor
            hasOlder = page.hasOlder ?? false
            let known = Set(messages.map(\.messageId))
            let older = page.items.filter { !known.contains($0.messageId) && $0.deletedAtMs == nil && $0.kind != "system" }.sorted { $0.sentAtMs < $1.sentAtMs }
            guard !older.isEmpty else { return }
            // 往前补消息时，正在看的那条留在原处
            let gap = list.contentSize.height - list.contentOffset.y
            messages = older + messages
            apply()
            list.contentOffset.y = list.contentSize.height - gap
        }
    }

    private func fill(_ cell: BubbleCell, _ id: Int) {
        let all = messages + pending.map(\.message)
        guard let i = all.firstIndex(where: { $0.messageId == id }) else { return }
        let m = all[i], before = i > 0 ? all[i - 1] : nil
        let follows = before.map { $0.isFromMe == m.isFromMe && $0.senderMri == m.senderMri && m.sentAtMs - $0.sentAtMs < 300_000 } ?? false
        let wait = pending.first { $0.message.messageId == id }
        cell.show(m, group: isGroup, follows: follows, state: wait?.state, undo: wait?.canUndo == true ? { [weak self] in self?.undo(id) } : nil)
    }

    // MARK: 发送

    private func send(_ text: String) {
        let count = info?.memberCount ?? 0
        guard isGroup, count > 10 || info?.hasExternalMembers == true else { return deliver(text) }
        composer.text = text
        let who = info?.hasExternalMembers == true ? "这个会话里有公司外部的人" : "这个会话有 \(count) 人"
        confirm("发到「\(name)」？", "\(who)，发出后他们都能看到。", "发送") { [weak self] in self?.composer.text = ""; self?.deliver(text) }
    }

    private func deliver(_ text: String) {
        let now = Date.now.timeIntervalSince1970 * 1000, key = -Int(now)
        let message = Message(messageId: key, isFromMe: true, sentAtMs: now, contentText: text, kind: "text", senderName: nil, senderMri: nil, quotedPreview: nil, deletedAtMs: nil, mentionsMe: nil, attachments: nil)
        pending.append(Pending(message: message, outbound: nil, state: "正在交给 Mac", canUndo: false))
        apply()
        toBottom(true)
        UIImpactFeedbackGenerator(style: .light).impactOccurred()
        Task {
            do {
                let sent: Outbound = try await API.shared.post("\(base)/send", ["bodyMarkdown": text, "delaySeconds": 10, "audienceConfirmed": true])
                update(key) { $0.outbound = sent.outboundId; $0.state = "10 秒后发出"; $0.canUndo = true }
                try? await Task.sleep(for: .seconds(10))
                update(key) { $0.state = "已发出"; $0.canUndo = false }
                try? await Task.sleep(for: .seconds(6))
                await settle(key, sent.outboundId)
            } catch {
                // 网络断开时说不准 Mac 收没收到，不自动重发
                update(key) { $0.state = "没有确认发出：\(error.localizedDescription)"; $0.canUndo = false }
                UINotificationFeedbackGenerator().notificationOccurred(.error)
            }
        }
    }

    /// 过了时间还没在会话里看到，就去问 Mac 发成没有。
    private func settle(_ key: Int, _ outbound: String) async {
        guard pending.contains(where: { $0.message.messageId == key }), let rows: ItemList<Outbound> = try? await API.shared.get("\(base)/outbound") else { return }
        guard let row = rows.items.first(where: { $0.outboundId == outbound }), row.status == "failed" || row.status == "unknown" else { return }
        update(key) { $0.state = row.status == "failed" ? "没有发出：\(row.errorMessage ?? "原因未知")" : "不确定有没有发出，去 Teams 里看一眼" }
        UINotificationFeedbackGenerator().notificationOccurred(.error)
    }

    private func update(_ key: Int, _ change: (inout Pending) -> Void) {
        guard let i = pending.firstIndex(where: { $0.message.messageId == key }) else { return }
        change(&pending[i])
        var shot = source.snapshot()
        guard shot.indexOfItem(.message(key)) != nil else { return }
        shot.reconfigureItems([.message(key)])
        source.apply(shot, animatingDifferences: false)
    }

    private func undo(_ key: Int) {
        guard let p = pending.first(where: { $0.message.messageId == key }), let outbound = p.outbound else { return }
        update(key) { $0.state = "正在撤回"; $0.canUndo = false }
        Task {
            do {
                let _: Ignored = try await API.shared.post("/api/teams/outbound/\(outbound.segment)/cancel")
                pending.removeAll { $0.message.messageId == key }
                messages.removeAll { $0.isFromMe && $0.contentText == p.message.contentText && $0.sentAtMs >= p.message.sentAtMs - 1000 }
                if composer.text.isEmpty { composer.text = p.message.contentText }
                apply()
            } catch { update(key) { $0.state = "没有撤回：\(error.localizedDescription)" } }
        }
    }

    func collectionView(_ collectionView: UICollectionView, shouldHighlightItemAt indexPath: IndexPath) -> Bool { false }

    func collectionView(_ collectionView: UICollectionView, contextMenuConfigurationForItemsAt paths: [IndexPath], point: CGPoint) -> UIContextMenuConfiguration? {
        guard let path = paths.first, case .message(let id) = source.itemIdentifier(for: path), let m = messages.first(where: { $0.messageId == id }) else { return nil }
        return UIContextMenuConfiguration(actionProvider: { _ in
            UIMenu(children: [UIAction(title: "复制", image: UIImage(systemName: "doc.on.doc")) { _ in UIPasteboard.general.string = m.contentText }])
        })
    }
}

final class BubbleCell: UICollectionViewListCell {
    private let avatar = AvatarView(32), who = UILabel("", .text(.caption1), Theme.fg3), box = UIView()
    private let quote = UILabel("", .text(.footnote), Theme.fg3, lines: 2), text = UILabel("", .text(.body), lines: 0)
    private let pictures = UIStackView(.vertical, 6, .leading, []), state = UILabel("", .text(.caption1), Theme.fg3, lines: 2)
    private let undo = UIButton(configuration: .plain())
    private var left: NSLayoutConstraint!, right: NSLayoutConstraint!, top: NSLayoutConstraint!
    private var column: UIStackView!, foot: UIStackView!
    private var jobs: [Task<Void, Never>] = [], onUndo: (() -> Void)?

    override init(frame: CGRect) {
        super.init(frame: frame)
        backgroundConfiguration = .clear()
        box.layer.cornerRadius = 19
        box.layer.cornerCurve = .continuous
        box.fill(UIStackView(.vertical, 5, .leading, [quote, text]), .init(top: 9, leading: 14, bottom: 9, trailing: 14))
        var config = UIButton.Configuration.plain()
        config.contentInsets = .init(top: 6, leading: 8, bottom: 6, trailing: 0)
        config.attributedTitle = AttributedString("撤销", attributes: .init([.font: UIFont.text(.footnote, .semibold)]))
        undo.configuration = config
        undo.addAction(UIAction { [weak self] _ in self?.onUndo?() }, for: .touchUpInside)
        foot = UIStackView(.horizontal, 0, .center, [state, undo])
        column = UIStackView(.vertical, 3, .leading, [who, box, pictures, foot])
        for v in [avatar, column] as [UIView] { v.translatesAutoresizingMaskIntoConstraints = false; contentView.addSubview(v) }
        left = column.leadingAnchor.constraint(equalTo: contentView.leadingAnchor, constant: 16)
        right = column.trailingAnchor.constraint(equalTo: contentView.trailingAnchor, constant: -16)
        top = column.topAnchor.constraint(equalTo: contentView.topAnchor, constant: 8)
        NSLayoutConstraint.activate([
            top, contentView.bottomAnchor.constraint(equalTo: column.bottomAnchor),
            column.widthAnchor.constraint(lessThanOrEqualTo: contentView.widthAnchor, multiplier: 0.78),
            avatar.leadingAnchor.constraint(equalTo: contentView.leadingAnchor, constant: 14),
            avatar.topAnchor.constraint(equalTo: box.topAnchor, constant: 2)
        ])
    }

    required init?(coder: NSCoder) { fatalError() }

    func show(_ m: Message, group: Bool, follows: Bool, state note: String?, undo action: (() -> Void)?) {
        let me = m.isFromMe, faces = group && !me
        jobs.forEach { $0.cancel() }
        jobs = []
        avatar.isHidden = !faces || follows
        if !avatar.isHidden { avatar.show(m.senderName ?? "", path: m.senderMri.flatMap { API.shared.isDemo ? nil : "/api/teams/avatars/user?mri=\($0.segment)" }) }
        who.isHidden = !faces || follows
        who.text = "\(m.senderName ?? "")  \(Dates.clock(Dates.ms(m.sentAtMs)))"
        let files = m.attachments ?? []
        text.text = m.contentText.isEmpty && files.isEmpty ? "（这条消息要在 Teams 里看）" : m.contentText
        text.textColor = me ? .white : Theme.fg
        box.isHidden = m.contentText.isEmpty && !files.isEmpty
        quote.text = m.quotedPreview
        quote.textColor = me ? .white.withAlphaComponent(0.78) : Theme.fg3
        quote.isHidden = (m.quotedPreview ?? "").isEmpty
        box.backgroundColor = me ? Theme.fill : Theme.card
        column.alignment = me ? .trailing : .leading
        left.constant = faces ? 54 : 16
        left.isActive = !me
        right.isActive = me
        top.constant = follows ? 3 : 10
        state.text = note
        onUndo = action
        undo.isHidden = action == nil
        foot.isHidden = note == nil
        pictures.arrangedSubviews.forEach { $0.removeFromSuperview() }
        pictures.isHidden = files.isEmpty
        files.forEach(attach)
        accessibilityLabel = "\(me ? "我" : m.senderName ?? "")：\(text.text ?? "")。\(note ?? "")"
        accessibilityCustomActions = action.map { run in [UIAccessibilityCustomAction(name: "撤销") { _ in run(); return true }] }
    }

    private func attach(_ file: Message.File) {
        guard file.kind.contains("image"), let path = file.mediaUrl, path.hasPrefix("/") else {
            let chip = UILabel(file.name ?? "附件", .text(.subheadline, .medium), lines: 2), box = UIView()
            box.backgroundColor = Theme.card
            box.layer.cornerRadius = 12
            box.fill(UIStackView(.horizontal, 8, .center, [{ let v = UIImageView(image: .symbol("doc", .subheadline)); v.tintColor = Theme.fg3; v.hug(); return v }(), chip]), .init(top: 11, leading: 14, bottom: 11, trailing: 14))
            pictures.addArrangedSubview(box)
            return
        }
        let image = UIImageView()
        image.backgroundColor = Theme.card
        image.layer.cornerRadius = 14
        image.layer.cornerCurve = .continuous
        image.clipsToBounds = true
        image.contentMode = .scaleAspectFill
        image.size(220, 160)
        pictures.addArrangedSubview(image)
        jobs.append(Task { [weak image] in
            guard let data = try? await API.shared.file(path).data, !Task.isCancelled else { return }
            image?.image = await UIImage(data: data)?.byPreparingForDisplay()
        })
    }
}
