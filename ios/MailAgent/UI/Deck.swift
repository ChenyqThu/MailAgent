import UIKit

/// 等你决定的一叠卡片，一次只看最上面一张。
///
/// 卡片跟着手指走，露出来的一侧写着松手会做什么：往右是这张卡的主要动作，往左是先放到最后。
/// 过了临界点图标变实心、手机轻震一下，这时松手才算数，没过就弹回来；飞到一半也能抓回来。
final class DeckView: UIView, UIGestureRecognizerDelegate {
    enum Verb: Equatable { case send, drop, answer(String), start(String), later, decline }

    private(set) var items: [Decision] = []
    private var cards: [String: DecisionCard] = [:]
    /// 卡片往哪边走的，撤销时从那边回来
    private var sides: [String: CGFloat] = [:]
    private var height: NSLayoutConstraint!, tall: CGFloat = 0
    private var flight: UIViewPropertyAnimator?
    private let pan = UIPanGestureRecognizer(), hint = MoveHint(), tick = UIImpactFeedbackGenerator(style: .medium)
    /// 最上面那张偏了多少、抓住时已经偏了多少
    private var shift: CGFloat = 0, grabbed: CGFloat = 0
    private var move: Move?, isArmed = false
    var onAct: ((Decision, Verb) -> Void)?

    /// 拖过这么远，松手才算数
    private var edge: CGFloat { min(140, bounds.width * 0.36) }

    init() {
        super.init(frame: .zero)
        height = heightAnchor.constraint(equalToConstant: 0)
        height.priority = .init(999)
        height.isActive = true
        pan.addTarget(self, action: #selector(drag))
        pan.maximumNumberOfTouches = 1
        pan.delegate = self
        addGestureRecognizer(pan)
        hint.alpha = 0
        addSubview(hint)
    }

    required init?(coder: NSCoder) { fatalError() }

    func show(_ next: [Decision]) {
        // 保留手上的先后顺序：先放着的卡刷新后不会又跑回最前面
        let ids = Set(next.map(\.id)), known = Set(items.map(\.id)), first = items.first?.id
        let kept = items.compactMap { old in ids.contains(old.id) ? next.first { $0.id == old.id } : nil }
        items = kept + next.filter { !known.contains($0.id) }
        for (id, card) in cards where !ids.contains(id) { card.removeFromSuperview(); cards[id] = nil }
        if shift != 0, items.first?.id != first {
            // 正拖着的那张在 Mac 上处理掉了
            (shift, move) = (0, nil)
            hint.alpha = 0
            pan.isEnabled = false
            pan.isEnabled = true
        }
        arrange()
    }

    /// 撤销：从原来飞走的那一侧回到最上面。
    func restore(_ item: Decision) {
        guard !items.contains(where: { $0.id == item.id }) else { return }
        items.insert(item, at: 0)
        guard window != nil, bounds.width > 0 else { return arrange() }
        flight?.stopAnimation(true)
        let card = card(item), side = sides[item.id] ?? 1
        measure(card)
        if Theme.calm { card.alpha = 0 } else { card.transform = Self.turn(side * (bounds.width + 60), bounds.width) }
        bringSubviewToFront(card)
        let back = Theme.spring(0.35, damping: 0.85)
        back.addAnimations { self.arrange(); self.superview?.layoutIfNeeded() }
        settle(back)
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        if flight == nil { arrange() }
    }

    // MARK: 摆放

    private func card(_ item: Decision) -> DecisionCard {
        if let card = cards[item.id] { card.item = item; return card }
        let card = DecisionCard(item) { [weak self] verb in self?.act(item, verb) } later: { [weak self] in
            guard let self, items.count > 1, items.first?.id == item.id else { return false }
            putLast()
            return true
        }
        cards[item.id] = card
        addSubview(card)
        return card
    }

    private func measure(_ card: DecisionCard) {
        tall = card.systemLayoutSizeFitting(CGSize(width: bounds.width, height: 0), withHorizontalFittingPriority: .required, verticalFittingPriority: .fittingSizeLevel).height
        place(card)
    }

    private func place(_ card: DecisionCard) {
        card.bounds = CGRect(x: 0, y: 0, width: bounds.width, height: tall)
        card.center = CGPoint(x: bounds.midX, y: tall / 2)
    }

    private func arrange() {
        guard bounds.width > 0 else { return }
        let visible = items.prefix(3)
        for (id, card) in cards where !visible.contains(where: { $0.id == id }) { card.removeFromSuperview(); cards[id] = nil }
        for (i, item) in visible.enumerated() {
            let isNew = cards[item.id] == nil, card = card(item)
            if i == 0 { measure(card) }
            if isNew {
                // 新露出来的一张在原地淡入，不从别处飞过来
                UIView.performWithoutAnimation { place(card); pose(card, i); card.isTop = i == 0; card.alpha = 0 }
            }
            // 后面的卡裁到和最上面一样高，只露出底边
            if i > 0 { place(card) }
            pose(card, i)
            card.alpha = 1
            card.isTop = i == 0
            sendSubviewToBack(card)
        }
        if let first = visible.first.flatMap({ cards[$0.id] }) { insertSubview(hint, belowSubview: first) }
        let total = items.isEmpty ? 0 : tall + CGFloat(visible.count - 1) * 11
        if abs(height.constant - total) > 0.5 { height.constant = total }
    }

    private static func turn(_ x: CGFloat, _ width: CGFloat) -> CGAffineTransform {
        CGAffineTransform(translationX: x, y: 0).rotated(by: Theme.calm ? 0 : max(-1.2, min(1.2, x / width)) * 0.12)
    }

    /// 最上面那张跟着手指，后面的随着它让开一点点顶上来。
    private func pose(_ card: DecisionCard, _ index: Int) {
        guard index > 0 else { return card.transform = Self.turn(shift, bounds.width) }
        let depth = CGFloat(index) - (move?.isOpen == true ? min(1, abs(shift) / edge) : 0), scale = 1 - depth * 0.045
        card.transform = CGAffineTransform(translationX: 0, y: depth * 11 + tall * (1 - scale) / 2).scaledBy(x: scale, y: scale)
    }

    // MARK: 手势

    override func gestureRecognizerShouldBegin(_ gesture: UIGestureRecognizer) -> Bool {
        guard gesture === pan else { return super.gestureRecognizerShouldBegin(gesture) }
        let v = pan.velocity(in: self)
        return !items.isEmpty && abs(v.x) > abs(v.y)
    }

    @objc private func drag() {
        guard let first = items.first, let card = cards[first.id] else { return }
        switch pan.state {
        case .began:
            // 飞到一半也能抓住：停在眼前的位置，从那里接着拖
            flight?.stopAnimation(true)
            flight = nil
            grabbed = card.transform.tx
            isArmed = false
            hint.center.y = max(56, min(tall - 56, pan.location(in: self).y))
            tick.prepare()
        case .changed:
            let x = grabbed + pan.translation(in: self).x, next = first.move(x < 0 ? -1 : 1, hasMore: items.count > 1)
            if next != move { move = next; hint.move = next; isArmed = false }
            // 这一侧没有事可做时越拉越紧，松手就回来
            shift = next.isOpen ? x : x / (1 + abs(x) / 160)
            // 退回来一点再取消，免得在临界点上来回跳
            let armed = next.isOpen && abs(shift) > (isArmed ? edge - 14 : edge)
            if armed != isArmed {
                isArmed = armed
                tick.impactOccurred(intensity: armed ? 1 : 0.4)
            }
            hint.isArmed = isArmed
            hint.alpha = min(1, abs(shift) / 36)
            hint.center.x = shift > 0 ? max(46, shift / 2) : min(bounds.width - 46, bounds.width + shift / 2)
            for (i, item) in items.prefix(3).enumerated() { cards[item.id].map { pose($0, i) } }
        case .ended, .cancelled:
            let v = pan.velocity(in: self).x
            // 过了临界点但松手时正往回拉，算反悔
            if pan.state == .ended, isArmed, v * shift > -500 * abs(shift), let move {
                if let verb = move.verb { act(first, verb, speed: v) } else { putLast(speed: v) }
            } else {
                let back = Theme.spring(damping: 0.85, velocity: CGVector(dx: abs(shift) < 1 ? 0 : max(-20, min(20, -v / shift)), dy: 0))
                back.addAnimations {
                    (self.shift, self.hint.alpha) = (0, 0)
                    self.arrange()
                }
                settle(back)
            }
        default: break
        }
    }

    private func settle(_ motion: UIViewPropertyAnimator) {
        motion.addCompletion { [weak self, weak motion] _ in
            guard let self, flight === motion else { return }
            flight = nil
            arrange()
        }
        flight = motion
        motion.startAnimation()
    }

    /// 卡片飞走，后面一张接上来。`change` 改动顺序或删掉这张。
    private func throwAway(_ card: DecisionCard, to side: CGFloat, speed: CGFloat, _ change: () -> Void) {
        flight?.stopAnimation(true)
        sides[card.item.id] = side
        let target = side * (bounds.width + 60), width = bounds.width
        let fly = Theme.spring(0.3, velocity: CGVector(dx: max(0, min(20, speed / (target - card.transform.tx))), dy: 0))
        fly.addAnimations { if Theme.calm { card.alpha = 0 } else { card.transform = Self.turn(target, width) } }
        fly.addCompletion { _ in card.removeFromSuperview() }
        fly.startAnimation()
        // 不等飞完，后面的卡马上接上来
        change()
        cards = cards.filter { $0.value !== card }
        (shift, move) = (0, nil)
        let rise = Theme.spring(0.35)
        rise.addAnimations {
            self.hint.alpha = 0
            self.arrange()
            self.superview?.layoutIfNeeded()
        }
        settle(rise)
    }

    private func putLast(speed: CGFloat = 0) {
        guard let first = items.first, let card = cards[first.id] else { return }
        throwAway(card, to: -1, speed: speed) { items.append(items.removeFirst()) }
    }

    private func act(_ item: Decision, _ verb: Verb, speed: CGFloat = 0) {
        guard let card = cards[item.id], items.first?.id == item.id else { return }
        // 拖过临界点时已经震过了
        if !isArmed { tick.impactOccurred() }
        isArmed = false
        throwAway(card, to: verb == .drop || verb == .decline || verb == .later ? -1 : 1, speed: speed) { items.removeFirst() }
        onAct?(item, verb)
    }
}

/// 往一边拖会做什么。
struct Move: Equatable {
    let text: String, icon: String
    /// 空的表示放到最后
    var verb: DeckView.Verb?
    /// 这一侧现在能不能用
    var isOpen = true
}

extension Decision {
    /// 交给助手还是记到自己的任务里。只有「助手发现一件事」有。
    var owner: String? { kind == "start" && start?.suggestion_kind != "organize" ? (start?.proposed_owner == "agent" ? "agent" : "me") : nil }

    func move(_ side: CGFloat, hasMore: Bool) -> Move {
        if side < 0 { return hasMore ? Move(text: "先放一放", icon: "rectangle.stack") : Move(text: "只剩\n这一张", icon: "rectangle.stack", isOpen: false) }
        if kind == "send" { return Move(text: "发送", icon: "paperplane.fill", verb: .send) }
        if let owner { return Move(text: owner == "agent" ? "交给助手" : "记到任务", icon: "checkmark", verb: .start(owner)) }
        if kind == "answer", answer?.options.isEmpty == false { return Move(text: "点选项\n来回答", icon: "hand.tap", isOpen: false) }
        return Move(text: "在 Mac\n上处理", icon: "macbook", isOpen: false)
    }
}

/// 卡片让开后露出来的提示：一个圆图标和一两行字。
private final class MoveHint: UIView {
    private let circle = UIView(), icon = UIImageView(), label = UILabel("", .text(.footnote, .semibold), Theme.fg3, lines: 2)

    var move: Move? {
        didSet {
            guard let move else { return }
            icon.image = .symbol(move.icon, .title3, .semibold)
            label.text = move.text
            paint()
        }
    }
    var isArmed = false {
        didSet {
            guard isArmed != oldValue else { return }
            UIView.animate(springDuration: 0.25, bounce: 0.3) {
                self.paint()
                self.circle.transform = self.isArmed && !Theme.calm ? CGAffineTransform(scaleX: 1.16, y: 1.16) : .identity
            }
        }
    }

    init() {
        super.init(frame: CGRect(x: 0, y: 0, width: 84, height: 100))
        isUserInteractionEnabled = false
        accessibilityElementsHidden = true
        circle.size(48, 48)
        circle.layer.cornerRadius = 24
        icon.translatesAutoresizingMaskIntoConstraints = false
        circle.addSubview(icon)
        label.textAlignment = .center
        let stack = UIStackView(.vertical, 8, .center, [circle, label])
        stack.translatesAutoresizingMaskIntoConstraints = false
        addSubview(stack)
        NSLayoutConstraint.activate([
            icon.centerXAnchor.constraint(equalTo: circle.centerXAnchor),
            icon.centerYAnchor.constraint(equalTo: circle.centerYAnchor),
            stack.centerXAnchor.constraint(equalTo: centerXAnchor),
            stack.centerYAnchor.constraint(equalTo: centerYAnchor)
        ])
    }

    required init?(coder: NSCoder) { fatalError() }

    private func paint() {
        circle.backgroundColor = isArmed ? (move?.verb == nil ? Theme.archive : Theme.fill) : Theme.fg.withAlphaComponent(0.07)
        icon.tintColor = isArmed ? .white : Theme.fg3
        label.textColor = isArmed ? Theme.fg : Theme.fg3
    }
}

final class DecisionCard: UIView {
    var item: Decision
    /// 被压在下面的卡只露边，不显示内容
    var isTop = true { didSet { content.alpha = isTop ? 1 : 0; accessibilityElementsHidden = !isTop } }
    private let content = UIStackView(.vertical, 10, .fill, [])

    /// - Parameter later: 旁白不方便拖，给它一个「先放一放」的动作；没有别的卡时返回假。
    init(_ item: Decision, _ act: @escaping (DeckView.Verb) -> Void, later: @escaping () -> Bool) {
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
        for view in content.arrangedSubviews { view.accessibilityCustomActions = [UIAccessibilityCustomAction(name: "先放一放") { _ in later() }] }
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
        case "start" where item.owner != nil:
            let owner = item.owner!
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
