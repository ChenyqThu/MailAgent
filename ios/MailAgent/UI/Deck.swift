import UIKit

/// 等你决定的一叠卡片。一次只看最上面一张，左右拖可以先放到最后；
/// 卡片飞到一半也能抓回来。
final class DeckView: UIView, UIGestureRecognizerDelegate {
    enum Verb: Equatable { case send, drop, answer(String), start(String), later, decline }

    private(set) var items: [Decision] = []
    private var cards: [String: DecisionCard] = [:]
    private var height: NSLayoutConstraint!
    private var flight: UIViewPropertyAnimator?
    private var grabbed = CGAffineTransform.identity
    var onAct: ((Decision, Verb) -> Void)?

    init() {
        super.init(frame: .zero)
        height = heightAnchor.constraint(equalToConstant: 0)
        height.priority = .init(999)
        height.isActive = true
        let pan = UIPanGestureRecognizer(target: self, action: #selector(drag))
        pan.delegate = self
        addGestureRecognizer(pan)
    }

    required init?(coder: NSCoder) { fatalError() }

    func show(_ next: [Decision]) {
        // 保留手上的先后顺序：先放着的卡刷新后不会又跑回最前面
        let ids = Set(next.map(\.id)), known = Set(items.map(\.id))
        let kept = items.compactMap { old in ids.contains(old.id) ? next.first { $0.id == old.id } : nil }
        items = kept + next.filter { !known.contains($0.id) }
        for (id, card) in cards where !ids.contains(id) { card.removeFromSuperview(); cards[id] = nil }
        arrange()
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        if flight == nil { arrange() }
    }

    private func card(_ item: Decision) -> DecisionCard {
        if let card = cards[item.id] { card.item = item; return card }
        let card = DecisionCard(item) { [weak self] verb in self?.act(item, verb) }
        cards[item.id] = card
        addSubview(card)
        return card
    }

    private func arrange() {
        guard bounds.width > 0 else { return }
        let visible = items.prefix(3)
        for (id, card) in cards where !visible.contains(where: { $0.id == id }) { card.removeFromSuperview(); cards[id] = nil }
        var top: CGFloat = 0
        for (i, item) in visible.enumerated() {
            let card = card(item)
            let h = card.systemLayoutSizeFitting(CGSize(width: bounds.width, height: 0), withHorizontalFittingPriority: .required, verticalFittingPriority: .fittingSizeLevel).height
            if i == 0 { top = h }
            let scale = 1 - CGFloat(i) * 0.045
            card.transform = .identity
            // 后面的卡裁到和最上面一样高，只露出底边
            card.frame = CGRect(x: 0, y: 0, width: bounds.width, height: i == 0 ? h : top)
            card.transform = CGAffineTransform(translationX: 0, y: CGFloat(i) * 11 + top * (1 - scale) / 2).scaledBy(x: scale, y: scale)
            card.isTop = i == 0
            sendSubviewToBack(card)
        }
        let total = items.isEmpty ? 0 : top + CGFloat(visible.count - 1) * 11
        if abs(height.constant - total) > 0.5 { height.constant = total }
    }

    // MARK: 手势

    override func gestureRecognizerShouldBegin(_ gesture: UIGestureRecognizer) -> Bool {
        guard let pan = gesture as? UIPanGestureRecognizer, items.count > 1 else { return false }
        let v = pan.velocity(in: self)
        return abs(v.x) > abs(v.y)
    }

    @objc private func drag(_ pan: UIPanGestureRecognizer) {
        guard let first = items.first, let card = cards[first.id] else { return }
        let shift = pan.translation(in: self).x
        switch pan.state {
        case .began:
            flight?.stopAnimation(true)
            flight = nil
            grabbed = card.transform
        case .changed:
            let x = grabbed.tx + shift
            card.transform = CGAffineTransform(translationX: x, y: 0).rotated(by: x / bounds.width * 0.12)
        case .ended, .cancelled:
            let x = card.transform.tx, v = pan.velocity(in: self).x
            let landing = x + v / 1000 * 0.998 / (1 - 0.998) * 0.25
            if pan.state == .ended, abs(landing) > bounds.width * 0.5 { throwAway(card, to: landing < 0 ? -1 : 1, velocity: v) { [weak self] in
                guard let self, let moved = items.first else { return }
                items.removeFirst()
                items.append(moved)
            } } else {
                let back = Theme.spring(damping: 0.85, velocity: CGVector(dx: x == 0 ? 0 : -v / x, dy: 0))
                back.addAnimations { card.transform = .identity }
                back.addCompletion { [weak self] _ in self?.flight = nil }
                back.startAnimation()
                flight = back
            }
        default: break
        }
    }

    /// 卡片飞走，后面一张接上来。`change` 改动顺序或删掉这张。
    private func throwAway(_ card: DecisionCard, to side: CGFloat, velocity: CGFloat = 0, _ change: @escaping () -> Void) {
        isUserInteractionEnabled = false
        let target = side * (bounds.width + 60)
        let distance = target - card.transform.tx
        let fly = Theme.spring(0.3, velocity: CGVector(dx: velocity / distance, dy: 0))
        fly.addAnimations {
            if Theme.calm { card.alpha = 0 } else { card.transform = CGAffineTransform(translationX: target, y: 0).rotated(by: side * 0.12) }
        }
        fly.startAnimation()
        // 不等飞完，后面的卡马上接上来
        change()
        let gone = items.first?.id
        cards = cards.filter { $0.value !== card }
        let rise = Theme.spring(0.35)
        rise.addAnimations { self.arrange(); self.superview?.layoutIfNeeded() }
        rise.addCompletion { [weak self] _ in
            card.removeFromSuperview()
            self?.flight = nil
            if gone != nil { self?.arrange() }
        }
        rise.startAnimation()
        flight = rise
        isUserInteractionEnabled = true
    }

    private func act(_ item: Decision, _ verb: Verb) {
        guard let card = cards[item.id], items.first?.id == item.id else { return }
        UIImpactFeedbackGenerator(style: .medium).impactOccurred()
        throwAway(card, to: verb == .drop || verb == .decline || verb == .later ? -1 : 1) { [weak self] in self?.items.removeFirst() }
        onAct?(item, verb)
    }
}

final class DecisionCard: UIView {
    var item: Decision
    /// 被压在下面的卡只露边，不显示内容
    var isTop = true { didSet { content.alpha = isTop ? 1 : 0; accessibilityElementsHidden = !isTop } }
    private let content = UIStackView(.vertical, 10, .fill, [])

    init(_ item: Decision, _ act: @escaping (DeckView.Verb) -> Void) {
        self.item = item
        super.init(frame: .zero)
        backgroundColor = Theme.raise
        layer.cornerRadius = 20
        layer.cornerCurve = .continuous
        layer.shadowOpacity = 0.09
        layer.shadowRadius = 14
        layer.shadowOffset = CGSize(width: 0, height: 4)
        layer.borderWidth = 0.5
        paint()
        registerForTraitChanges([UITraitUserInterfaceStyle.self]) { (self: Self, _) in self.paint() }
        fill(content, .init(top: 16, leading: 18, bottom: 16, trailing: 18))
        // 被压住的卡高度由最上面那张决定，内容可以超出
        constraints.last { $0.firstAttribute == .bottom }?.priority = .defaultHigh
        clipsToBounds = false
        build(act)
    }

    required init?(coder: NSCoder) { fatalError() }

    private func paint() { layer.borderColor = Theme.line.resolvedColor(with: traitCollection).cgColor }

    override func layoutSubviews() {
        super.layoutSubviews()
        layer.shadowPath = UIBezierPath(roundedRect: bounds, cornerRadius: 20).cgPath
    }

    private func build(_ act: @escaping (DeckView.Verb) -> Void) {
        let words = item.words
        let kind = UILabel(words.kind, .text(.footnote, .semibold), item.urgency == "critical" ? Theme.critical : Theme.accent)
        let wait = UILabel("等了 \(Dates.waited(Date.now.timeIntervalSince1970 * 1000 - item.waiting_since_ms))", .text(.footnote), Theme.fg3)
        wait.hug()
        content.addArrangedSubview(UIStackView(.horizontal, 8, .firstBaseline, [kind, UIView(), wait]))
        content.addArrangedSubview(UILabel(words.title, .text(.title3, .semibold), lines: 3))
        if let why = words.why { content.addArrangedSubview(UILabel(why, .text(.subheadline), Theme.fg2, lines: 3)) }
        if let body = words.body {
            let box = UIView()
            box.backgroundColor = Theme.card
            box.layer.cornerRadius = 12
            box.layer.cornerCurve = .continuous
            box.fill(UILabel(body, .text(.subheadline), lines: 8), .init(top: 12, leading: 14, bottom: 12, trailing: 14))
            content.addArrangedSubview(box)
        }
        content.setCustomSpacing(16, after: content.arrangedSubviews.last!)

        func row(_ buttons: [UIButton]) {
            let row = UIStackView(.horizontal, 8, .fill, buttons)
            row.distribution = .fillProportionally
            content.addArrangedSubview(row)
        }
        switch item.kind {
        case "send":
            row([UIButton("发送", .primary, icon: "paperplane.fill") { act(.send) }, UIButton("不发", .plain) { act(.drop) }])
        case "answer":
            for option in item.answer?.options ?? [] {
                let button = UIButton(option, .plain) { act(.answer(option)) }
                button.contentHorizontalAlignment = .leading
                button.configuration?.cornerStyle = .fixed
                button.configuration?.background.cornerRadius = 12
                content.addArrangedSubview(button)
                content.setCustomSpacing(8, after: button)
            }
            if item.answer?.options.isEmpty ?? true { onMac("这个问题要打字回答，请在 Mac 上处理。") }
        case "start" where item.start?.suggestion_kind != "organize":
            let owner = item.start?.proposed_owner == "agent" ? "agent" : "me"
            row([UIButton(owner == "agent" ? "交给助手" : "记到任务", .primary) { act(.start(owner)) }, UIButton("稍后", .plain) { act(.later) }, UIButton("不需要", .plain) { act(.decline) }])
        default:
            onMac("这一类先在 Mac 上处理。")
        }
    }

    private func onMac(_ text: String) {
        let icon = UIImageView(image: .symbol("macbook", .subheadline))
        icon.tintColor = Theme.fg3
        icon.hug()
        content.addArrangedSubview(UIStackView(.horizontal, 8, .center, [icon, UILabel(text, .text(.subheadline), Theme.fg3, lines: 2)]))
    }
}

extension Decision {
    var words: (kind: String, title: String, why: String?, body: String?) {
        let place = matter.flatMap { $0.builtin == "inbox" ? nil : $0.title }
        switch kind {
        case "send":
            let to = send?.channel == "teams" ? "Teams · \(send?.conversation_name ?? "")" : "邮件 · 发给 \(send?.to.joined(separator: "、") ?? "")"
            let cc = send.map { $0.cc.isEmpty ? "" : "，抄送 \($0.cc.count) 人" } ?? ""
            return ("写好的回信", send?.item_title ?? "", to + cc, send?.body)
        case "answer": return ("助手有个问题", answer?.question ?? "", answer?.item_title, nil)
        case "start": return ("助手发现一件事", start?.title ?? "", start?.why, start?.next_step.map { "下一步：\($0)" })
        case "approve": return ("等你批准", approve?.agent_title ?? approve?.session_title ?? "助手要执行一步操作", approve?.tool_name.map { "要用的工具：\($0)" }, nil)
        case "review": return ("看看改动", review?.summary ?? "助手更新了 \(review?.change_count ?? 0) 处", place, nil)
        case "close": return ("可以关掉了", close?.items.map(\.item_title).joined(separator: "、") ?? "", place, nil)
        case "reminder":
            let text = ["wait_overdue": "等对方的事过期了", "action_overdue": "有任务过期了", "deadline_near": "快到截止时间了", "health_down": "进展变慢了",
                        "needs_review": "有内容等你看", "run_failed": "助手有一步没做成", "context_gap": "缺少信息"][reminder?.attention_kind ?? ""] ?? "需要留意"
            return ("提醒", place ?? text, place == nil ? nil : text, nil)
        default: return ("等你决定", place ?? "", nil, nil)
        }
    }
}
