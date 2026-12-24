import UIKit

/// 助手的一条回复。按段落拆开，已经写完的整段淡入，不逐字跳。
final class AnswerView: UIStackView {
    private var shown: [String] = []

    init() {
        super.init(frame: .zero)
        axis = .vertical
        spacing = 10
    }

    required init(coder: NSCoder) { fatalError() }

    func show(_ text: String, done: Bool) {
        var blocks = Self.split(text)
        // 最后一段还在写：只显示到最近的句末，免得字一个个往外蹦
        if !done, let last = blocks.popLast() {
            if let end = last.lastIndex(where: { "。！？；.!?;\n".contains($0) }) { blocks.append(String(last[...end])) }
        }
        for (i, block) in blocks.enumerated() {
            if i < shown.count {
                if shown[i] != block { (arrangedSubviews[i] as? UITextView)?.attributedText = Self.style(block); shown[i] = block }
                continue
            }
            let view = UITextView()
            view.isEditable = false
            view.isScrollEnabled = false
            view.backgroundColor = .clear
            view.textContainerInset = .zero
            view.textContainer.lineFragmentPadding = 0
            view.adjustsFontForContentSizeCategory = true
            view.linkTextAttributes = [.foregroundColor: Theme.accent]
            view.attributedText = Self.style(block)
            addArrangedSubview(view)
            shown.append(block)
            if window != nil, !done { view.alpha = 0; UIView.animate(withDuration: 0.25) { view.alpha = 1 } }
        }
        while arrangedSubviews.count > blocks.count { arrangedSubviews.last!.removeFromSuperview(); shown.removeLast() }
    }

    /// 空行分段；代码块里的空行不算。
    private static func split(_ text: String) -> [String] {
        var blocks: [String] = [], current: [Substring] = [], code = false
        for line in text.split(separator: "\n", omittingEmptySubsequences: false) {
            if line.hasPrefix("```") { code.toggle() }
            if line.trimmingCharacters(in: .whitespaces).isEmpty, !code {
                if !current.isEmpty { blocks.append(current.joined(separator: "\n")); current = [] }
            } else { current.append(line) }
        }
        if !current.isEmpty { blocks.append(current.joined(separator: "\n")) }
        return blocks
    }

    private static func style(_ block: String) -> NSAttributedString {
        let result = NSMutableAttributedString()
        let paragraph = NSMutableParagraphStyle()
        paragraph.lineHeightMultiple = 1.12
        paragraph.paragraphSpacing = 4
        if block.hasPrefix("```") {
            let code = block.split(separator: "\n", omittingEmptySubsequences: false).filter { !$0.hasPrefix("```") }.joined(separator: "\n")
            return NSAttributedString(string: code, attributes: [.font: UIFontMetrics(forTextStyle: .footnote).scaledFont(for: .monospacedSystemFont(ofSize: 13, weight: .regular)), .foregroundColor: Theme.fg2, .paragraphStyle: paragraph])
        }
        for (n, raw) in block.split(separator: "\n").enumerated() {
            var line = String(raw), font = UIFont.text(.body), style = paragraph, color = Theme.fg
            let trimmed = line.trimmingCharacters(in: .whitespaces)
            // 表格的分隔行不显示，单元格之间用间隔号
            if trimmed.hasPrefix("|") {
                if trimmed.allSatisfy({ "|-: ".contains($0) }) { continue }
                line = trimmed.split(separator: "|").map { $0.trimmingCharacters(in: .whitespaces) }.joined(separator: "　·　")
            } else if let head = trimmed.firstMatch(of: /^#{1,6}\s+/) {
                line = String(trimmed[head.range.upperBound...])
                font = .text(.headline)
            } else if let quote = trimmed.firstMatch(of: /^>\s?/) {
                line = String(trimmed[quote.range.upperBound...])
                color = Theme.fg2
                style = paragraph.mutableCopy() as! NSMutableParagraphStyle
                style.firstLineHeadIndent = 16
                style.headIndent = 16
            } else if let mark = trimmed.firstMatch(of: /^([-*]|\d+\.)\s+/) {
                let sign = mark.1.first!.isNumber ? String(mark.1) : "•"
                let indent = CGFloat(line.prefix { $0 == " " }.count) * 5
                line = "\(sign)\t\(trimmed[mark.range.upperBound...])"
                style = paragraph.mutableCopy() as! NSMutableParagraphStyle
                style.firstLineHeadIndent = indent
                style.headIndent = indent + (sign == "•" ? 16 : 24)
                style.tabStops = [NSTextTab(textAlignment: .left, location: style.headIndent)]
            }
            // Markdown 不认「**标题：**正文」这种紧挨着汉字的写法，把两头的标点挪到星号外面
            line = line.replacing(/\*\*(\p{P}*)([^*]+?)([\p{P}&&[^*]]*)\*\*/) { "\($0.1)**\($0.2)**\($0.3)" }
            if n > 0, result.length > 0 { result.append(NSAttributedString(string: "\n")) }
            let parsed = (try? AttributedString(markdown: line, options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace))) ?? AttributedString(line)
            let piece = NSMutableAttributedString()
            for run in parsed.runs {
                let intent = run.inlinePresentationIntent ?? []
                var attributes: [NSAttributedString.Key: Any] = [.foregroundColor: color, .paragraphStyle: style]
                attributes[.font] = intent.contains(.stronglyEmphasized) ? UIFont.text(.body, .semibold) : intent.contains(.code) ? UIFontMetrics(forTextStyle: .body).scaledFont(for: .monospacedSystemFont(ofSize: 15, weight: .regular)) : font
                if let link = run.link { attributes[.link] = link }
                piece.append(NSAttributedString(string: String(parsed[run.range].characters), attributes: attributes))
            }
            result.append(piece)
        }
        return result
    }
}

/// 助手对话页。
final class AssistantController: UIViewController, UIScrollViewDelegate {
    private let store = Assistant.shared
    private let scroll = UIScrollView(), column = UIStackView(.vertical, 18, .fill, [])
    private let composer = Composer("问点什么"), chip = UIButton(configuration: .gray()), latest = UIButton(configuration: .glass())
    private let busy = UIStackView(.horizontal, 10, .center, []), bot = BotView(28), busyText = UILabel("", .text(.subheadline), Theme.fg3)
    private var wink: Task<Void, Never>?
    private let hints = UIStackView(.vertical, 8, .leading, [])
    private var answers: [String: AnswerView] = [:], follow = true

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = Theme.canvas
        navigationItem.leftBarButtonItem = UIBarButtonItem(image: UIImage(systemName: "chevron.down"), primaryAction: UIAction { [weak self] _ in self?.dismiss(animated: true) })
        navigationItem.leftBarButtonItem?.accessibilityLabel = "收起"
        let fresh = UIBarButtonItem(image: UIImage(systemName: "square.and.pencil"), primaryAction: UIAction { [weak self] _ in
            self?.store.reset()
            self?.composer.input.becomeFirstResponder()
        })
        fresh.accessibilityLabel = "新对话"
        let history = UIBarButtonItem(image: UIImage(systemName: "clock.arrow.circlepath"), primaryAction: UIAction { [weak self] _ in
            self?.navigationController?.pushViewController(HistoryController { talk in
                self?.follow = true
                self?.store.open(talk)
                self?.navigationController?.popViewController(animated: true)
            }, animated: true)
        })
        history.accessibilityLabel = "历史对话"
        navigationItem.rightBarButtonItems = [fresh, history]

        scroll.delegate = self
        scroll.alwaysBounceVertical = true
        scroll.keyboardDismissMode = .interactive
        view.fill(scroll)
        setContentScrollView(scroll, for: .top)
        column.translatesAutoresizingMaskIntoConstraints = false
        scroll.addSubview(column)
        busy.addArrangedSubview(bot)
        busy.addArrangedSubview(busyText)

        chip.configuration?.cornerStyle = .capsule
        chip.configuration?.image = .symbol("xmark", .caption1)
        chip.configuration?.imagePlacement = .trailing
        chip.configuration?.imagePadding = 6
        chip.configuration?.titleLineBreakMode = .byTruncatingMiddle
        chip.addAction(UIAction { [weak self] _ in self?.store.dropContext() }, for: .touchUpInside)
        latest.configuration?.image = .symbol("arrow.down", .subheadline)
        latest.accessibilityLabel = "回到最新"
        latest.alpha = 0
        latest.addAction(UIAction { [weak self] _ in self?.follow = true; self?.toBottom(true) }, for: .touchUpInside)

        let bottom = UIStackView(.vertical, 8, .fill, [UIStackView(.horizontal, 0, .center, [chip, UIView()]), composer])
        for v in [bottom, latest] as [UIView] { v.translatesAutoresizingMaskIntoConstraints = false; view.addSubview(v) }
        NSLayoutConstraint.activate([
            column.topAnchor.constraint(equalTo: scroll.contentLayoutGuide.topAnchor, constant: 12),
            column.bottomAnchor.constraint(equalTo: scroll.contentLayoutGuide.bottomAnchor, constant: -16),
            column.leadingAnchor.constraint(equalTo: scroll.frameLayoutGuide.leadingAnchor, constant: 20),
            column.trailingAnchor.constraint(equalTo: scroll.frameLayoutGuide.trailingAnchor, constant: -20),
            bottom.leadingAnchor.constraint(equalTo: view.leadingAnchor, constant: 12),
            bottom.trailingAnchor.constraint(equalTo: view.trailingAnchor, constant: -12),
            bottom.bottomAnchor.constraint(equalTo: view.keyboardLayoutGuide.topAnchor, constant: -8),
            latest.trailingAnchor.constraint(equalTo: view.trailingAnchor, constant: -16),
            latest.bottomAnchor.constraint(equalTo: bottom.topAnchor, constant: -10)
        ])
        let edge = UIScrollEdgeElementContainerInteraction()
        edge.scrollView = scroll
        edge.edge = .bottom
        bottom.addInteraction(edge)
        dock = bottom

        composer.onSend = { [weak self] in self?.send($0) }
        composer.onStop = { [weak self] in self?.store.stop() }
        for name in [Assistant.changed, Identity.changed] { NotificationCenter.default.addObserver(self, selector: #selector(refresh), name: name, object: nil) }
        // 长回答的高度比页面布局晚一步才算出来
        sizing = scroll.observe(\.contentSize) { [weak self] _, _ in
            MainActor.assumeIsolated { if let self, self.follow, !self.scroll.isTracking { self.toBottom(false) } }
        }
        refresh()
    }

    private var dock: UIView!, sizing: NSKeyValueObservation?

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        store.isOnScreen = true
        if store.turns.isEmpty, !store.isLoading, store.loadProblem == nil { composer.input.becomeFirstResponder() }
    }

    override func viewDidDisappear(_ animated: Bool) {
        super.viewDidDisappear(animated)
        store.isOnScreen = false
    }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        let space = view.bounds.maxY - dock.frame.minY + 8 - view.safeAreaInsets.bottom
        if abs(scroll.contentInset.bottom - space) > 0.5 {
            scroll.contentInset.bottom = space
            scroll.verticalScrollIndicatorInsets.bottom = space
        }
        if follow, !scroll.isTracking { toBottom(false) }
    }

    private func send(_ text: String) {
        follow = true
        guard store.ask(text) else {
            composer.text = text
            return
        }
        UIImpactFeedbackGenerator(style: .light).impactOccurred()
    }

    @objc private func refresh() {
        chip.superview?.isHidden = store.context == nil
        if let name = store.context?.name {
            chip.configuration?.attributedTitle = AttributedString("关于：\(name)", attributes: .init([.font: UIFont.text(.footnote, .medium)]))
            chip.accessibilityLabel = "关于\(name)，点一下去掉"
        }
        composer.isRunning = store.isRunning && !store.isLoading
        title = store.title ?? Identity.shared.name
        contentUnavailableConfiguration = unavailable
        if store.turns.isEmpty {
            if contentUnavailableConfiguration == nil { return welcome() }
            column.arrangedSubviews.forEach { $0.removeFromSuperview() }
            answers = [:]
            return
        }
        hints.removeFromSuperview()
        let ids = Set(store.turns.map(\.id))
        for v in column.arrangedSubviews where v !== busy && !ids.contains(v.accessibilityIdentifier ?? "") { v.removeFromSuperview() }
        answers = answers.filter { ids.contains($0.key) }
        let known = Set(column.arrangedSubviews.compactMap(\.accessibilityIdentifier))
        for turn in store.turns {
            if !known.contains(turn.id) {
                let view = turn.isMe ? mine(turn.text) : answer(turn.id)
                view.accessibilityIdentifier = turn.id
                column.addArrangedSubview(view)
            }
            if !turn.isMe {
                let live = store.isRunning && turn.id == store.turns.last?.id
                answers[turn.id]?.show(turn.text, done: !live)
                let problem = column.arrangedSubviews.first { $0.accessibilityIdentifier == turn.id }?.viewWithTag(7) as? UILabel
                problem?.text = turn.problem
                problem?.isHidden = turn.problem == nil
            }
        }
        busyText.text = store.status
        let wasBusy = !busy.isHidden && busy.superview != nil
        if store.isRunning {
            wink?.cancel()
            wink = nil
            busy.alpha = 1
            bot.state = store.state
            column.addArrangedSubview(busy)
            busy.isHidden = false
        } else if store.state == .done, wasBusy {
            finish()
        } else { busy.isHidden = true }
        view.setNeedsLayout()
    }

    /// 写完了，眨一下眼再收起来。
    private func finish() {
        guard wink == nil else { return }
        bot.state = .done
        wink = Task { [weak self] in
            try? await Task.sleep(for: .seconds(1.4))
            guard !Task.isCancelled, let self else { return }
            UIView.animate(withDuration: 0.25) { self.busy.alpha = 0 } completion: { _ in
                guard !Task.isCancelled, !self.store.isRunning else { return }
                self.busy.isHidden = true
            }
        }
    }

    /// 旧对话还没取回来时的画面
    private var unavailable: UIContentUnavailableConfiguration? {
        if store.isLoading { return .loading() }
        guard let problem = store.loadProblem else { return nil }
        var config = UIContentUnavailableConfiguration.empty()
        config.image = UIImage(systemName: "wifi.exclamationmark")
        config.text = problem
        config.button = .gray()
        config.button.title = "再试一次"
        config.buttonProperties.primaryAction = UIAction { [weak self] _ in self?.store.retry() }
        return config
    }

    private func mine(_ text: String) -> UIView {
        let box = UIView(), row = UIStackView(.horizontal, 0, .fill, [UIView(), box])
        box.backgroundColor = Theme.card
        box.layer.cornerRadius = 19
        box.layer.cornerCurve = .continuous
        box.fill(UILabel(text, .text(.body), lines: 0), .init(top: 10, leading: 15, bottom: 10, trailing: 15))
        box.widthAnchor.constraint(lessThanOrEqualTo: row.widthAnchor, multiplier: 0.85).isActive = true
        return row
    }

    private func answer(_ id: String) -> UIView {
        let view = AnswerView(), problem = UILabel("", .text(.footnote), Theme.fg3, lines: 0)
        problem.tag = 7
        answers[id] = view
        return UIStackView(.vertical, 8, .fill, [view, problem])
    }

    private func welcome() {
        column.arrangedSubviews.forEach { $0.removeFromSuperview() }
        answers = [:]
        hints.arrangedSubviews.forEach { $0.removeFromSuperview() }
        let title = UILabel(store.context == nil ? "想问什么？" : "关于这个，想问什么？", .text(.title2, .bold))
        hints.addArrangedSubview(BotView(56, pace: .lively))
        hints.addArrangedSubview(title)
        hints.setCustomSpacing(14, after: hints.arrangedSubviews[0])
        hints.setCustomSpacing(16, after: title)
        for hint in store.context?.hints ?? ["今天最要紧的是什么", "下午能空出一小时吗"] {
            hints.addArrangedSubview(UIButton(hint, .plain) { [weak self] in self?.send(hint) })
        }
        column.addArrangedSubview(hints)
    }

    private func toBottom(_ animated: Bool) {
        let y = max(-scroll.adjustedContentInset.top, scroll.contentSize.height + scroll.adjustedContentInset.bottom - scroll.bounds.height)
        if abs(scroll.contentOffset.y - y) > 0.5 { scroll.setContentOffset(CGPoint(x: 0, y: y), animated: animated) }
    }

    /// 往上翻就停止自动跟随，出现「回到最新」。
    func scrollViewDidScroll(_ scrollView: UIScrollView) {
        let gap = scroll.contentSize.height + scroll.adjustedContentInset.bottom - scroll.bounds.height - scroll.contentOffset.y
        if scroll.isTracking || scroll.isDecelerating { follow = gap < 60 }
        let alpha: CGFloat = follow || gap < 60 ? 0 : 1
        if latest.alpha != alpha { UIView.animate(withDuration: 0.18) { self.latest.alpha = alpha } }
    }
}
