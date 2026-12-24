import UIKit

/// 助手的名字和形象。上面的预览一直在，往下选什么都马上看得到；和 Mac 上是同一份。
final class LookController: UIViewController, UICollectionViewDataSource, UICollectionViewDelegate, UITextFieldDelegate {
    private enum Part: Int, CaseIterable {
        case presets, shapes, colors, expressions, states, reset

        var title: String? {
            switch self {
            case .presets: "现成的形象"
            case .shapes: "形状"
            case .colors: "颜色"
            case .expressions: "表情"
            case .states: "做事时的样子"
            case .reset: nil
            }
        }
        var columns: Int { switch self { case .shapes: 5; case .colors: 6; case .reset: 1; default: 4 } }
        var height: CGFloat { switch self { case .shapes, .presets: 64; case .colors: 52; case .reset: 50; default: 82 } }
    }

    private let choices = BotEngine.shared.choices, identity = Identity.shared
    private let preview = BotView(104, pace: .lively), name = UITextField(), style = UISegmentedControl()
    private var list: UICollectionView!, rest: Task<Void, Never>?

    init() { super.init(nibName: nil, bundle: nil) }
    required init?(coder: NSCoder) { fatalError() }

    override func viewDidLoad() {
        super.viewDidLoad()
        title = "名字和形象"
        view.backgroundColor = Theme.canvas

        name.font = .text(.title2, .bold)
        name.adjustsFontForContentSizeCategory = true
        name.textColor = Theme.fg
        name.textAlignment = .center
        name.attributedPlaceholder = NSAttributedString(string: "助手", attributes: [.foregroundColor: Theme.fg3])
        name.backgroundColor = Theme.card
        name.layer.cornerRadius = 14
        name.layer.cornerCurve = .continuous
        name.returnKeyType = .done
        name.delegate = self
        name.accessibilityLabel = "助手的名字"
        for (i, item) in choices.styles.enumerated() {
            style.insertSegment(action: UIAction(title: item.name) { [weak self] _ in self?.edit { $0.style = item.id } }, at: i, animated: false)
        }
        style.size(200)
        let top = UIStackView(.vertical, 14, .center, [preview, name, style])
        name.size(240)
        name.heightAnchor.constraint(greaterThanOrEqualToConstant: 44).isActive = true

        list = UICollectionView(frame: .zero, collectionViewLayout: UICollectionViewCompositionalLayout { index, _ in Self.section(Part(rawValue: index)!) })
        list.backgroundColor = .clear
        list.dataSource = self
        list.delegate = self
        // 形象换了以后只更新看得见的格子，没露出来的等露出来再取
        list.isPrefetchingEnabled = false
        list.keyboardDismissMode = .onDrag
        list.register(ChoiceCell.self, forCellWithReuseIdentifier: "c")
        list.register(PartHeader.self, forSupplementaryViewOfKind: UICollectionView.elementKindSectionHeader, withReuseIdentifier: "h")

        for child in [top, list!] { child.translatesAutoresizingMaskIntoConstraints = false; view.addSubview(child) }
        NSLayoutConstraint.activate([
            top.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor, constant: 18),
            top.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            top.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            list.topAnchor.constraint(equalTo: top.bottomAnchor, constant: 14),
            list.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            list.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            list.bottomAnchor.constraint(equalTo: view.bottomAnchor)
        ])
        NotificationCenter.default.addObserver(self, selector: #selector(refresh), name: Identity.changed, object: nil)
        refresh()
    }

    private static func section(_ part: Part) -> NSCollectionLayoutSection {
        let item = NSCollectionLayoutItem(layoutSize: .init(widthDimension: .fractionalWidth(1 / CGFloat(part.columns)), heightDimension: .fractionalHeight(1)))
        let height = part == .expressions || part == .states ? UIFontMetrics(forTextStyle: .footnote).scaledValue(for: 18) + 64 : part.height
        let group = NSCollectionLayoutGroup.horizontal(layoutSize: .init(widthDimension: .fractionalWidth(1), heightDimension: .absolute(height)), subitems: [item])
        let section = NSCollectionLayoutSection(group: group)
        section.contentInsets = .init(top: 4, leading: 14, bottom: 18, trailing: 14)
        guard part.title != nil else { return section }
        section.boundarySupplementaryItems = [.init(layoutSize: .init(widthDimension: .fractionalWidth(1), heightDimension: .estimated(28)), elementKind: UICollectionView.elementKindSectionHeader, alignment: .top)]
        return section
    }

    // MARK: 选

    private var hasPhoto: Bool { identity.photo != nil }

    private func edit(_ change: (inout BotLook) -> Void) {
        var next = identity.look
        change(&next)
        set(.init(type: "bot", shape: next.shape, color: next.color, style: next.style, expression: next.expression))
    }

    private func set(_ avatar: Identity.Record.Avatar?) {
        let save = { Identity.shared.save { $0.avatar = avatar } }
        guard hasPhoto else { return save() }
        confirm("换掉现在的照片？", "照片换掉以后，要在 Mac 上重新选才能用回来。", "换掉", save)
        refresh()
    }

    @objc private func refresh() {
        if !name.isEditing { name.text = identity.record.name }
        style.selectedSegmentIndex = hasPhoto ? UISegmentedControl.noSegment : choices.styles.firstIndex { $0.id == identity.look.style ?? "flat" } ?? 0
        guard list.numberOfSections > 0, list.numberOfItems(inSection: Part.states.rawValue) == count(.states) else { return list.reloadData() }
        for path in list.indexPathsForVisibleItems { (list.cellForItem(at: path) as? ChoiceCell).map { fill($0, path) } }
    }

    /// 在上面演一遍，过一会儿回到平时的样子。
    private func play(_ state: BotState) {
        rest?.cancel()
        preview.state = state
        rest = Task { [weak self] in
            try? await Task.sleep(for: .seconds(3))
            if !Task.isCancelled { self?.preview.state = .resting }
        }
    }

    // MARK: 名字

    func textFieldShouldReturn(_ field: UITextField) -> Bool { field.resignFirstResponder() }

    func textField(_ field: UITextField, shouldChangeCharactersIn range: NSRange, replacementString text: String) -> Bool {
        // 拼音还没选字时不拦
        field.markedTextRange != nil || ((field.text ?? "") as NSString).replacingCharacters(in: range, with: text).count <= 40
    }

    func textFieldDidEndEditing(_ field: UITextField) {
        let text = String((field.text ?? "").trimmingCharacters(in: .whitespacesAndNewlines).prefix(40))
        field.text = text
        identity.save { $0.name = text.isEmpty ? nil : text }
    }

    // MARK: 格子

    private func count(_ part: Part) -> Int {
        switch part {
        case .presets: choices.presets.count
        case .shapes: choices.shapes.count
        case .colors: choices.colors.count
        case .expressions: choices.expressions.count
        case .states: hasPhoto ? 0 : choices.states.count
        case .reset: 1
        }
    }

    func numberOfSections(in collectionView: UICollectionView) -> Int { Part.allCases.count }
    func collectionView(_ collectionView: UICollectionView, numberOfItemsInSection section: Int) -> Int { count(Part(rawValue: section)!) }

    func collectionView(_ collectionView: UICollectionView, cellForItemAt path: IndexPath) -> UICollectionViewCell {
        let cell = collectionView.dequeueReusableCell(withReuseIdentifier: "c", for: path) as! ChoiceCell
        fill(cell, path)
        return cell
    }

    func collectionView(_ collectionView: UICollectionView, viewForSupplementaryElementOfKind kind: String, at path: IndexPath) -> UICollectionReusableView {
        let view = collectionView.dequeueReusableSupplementaryView(ofKind: kind, withReuseIdentifier: "h", for: path) as! PartHeader
        let part = Part(rawValue: path.section)!
        view.label.text = count(part) == 0 ? nil : part.title
        return view
    }

    private func fill(_ cell: ChoiceCell, _ path: IndexPath) {
        var look = identity.look
        let now = look.expression ?? "neutral", i = path.item
        switch Part(rawValue: path.section)! {
        case .presets:
            let preset = choices.presets[i]
            look = preset.look
            look.style = identity.look.style
            cell.show(look, preset.name, isOn: !hasPhoto && identity.look.shape == look.shape && identity.look.color == look.color && now == look.expression ?? "neutral")
        case .shapes:
            look.shape = choices.shapes[i].id
            cell.show(look, choices.shapes[i].name, isOn: !hasPhoto && identity.look.shape == look.shape)
        case .colors:
            cell.show(choices.colors[i].color, choices.colors[i].name, isOn: !hasPhoto && identity.look.color == choices.colors[i].id)
        case .expressions:
            look.expression = choices.expressions[i].id
            cell.show(look, choices.expressions[i].name, isOn: !hasPhoto && now == look.expression, caption: true)
        case .states: cell.show(look, choices.states[i].name, state: BotState(rawValue: choices.states[i].id)!, isOn: nil, caption: true)
        case .reset: cell.show("恢复默认形象", isEnabled: identity.record.avatar != nil)
        }
    }

    func collectionView(_ collectionView: UICollectionView, didSelectItemAt path: IndexPath) {
        collectionView.deselectItem(at: path, animated: true)
        UISelectionFeedbackGenerator().selectionChanged()
        let i = path.item
        switch Part(rawValue: path.section)! {
        case .presets: edit { let old = $0.style; $0 = choices.presets[i].look; $0.style = old }
        case .shapes: edit { $0.shape = choices.shapes[i].id }
        case .colors: edit { $0.color = choices.colors[i].id }
        case .expressions: edit { $0.expression = choices.expressions[i].id }
        case .states: play(BotState(rawValue: choices.states[i].id)!)
        case .reset: if identity.record.avatar != nil { set(nil) }
        }
    }
}

/// 一格：形象、色块，或者一行字。
private final class ChoiceCell: UICollectionViewCell {
    private let bot = BotView(40, pace: .still), swatch = UIView(), rim = UIView(), name = UILabel("", .text(.footnote), Theme.fg2), plate = UIView(), stack = UIStackView(.vertical, 6, .center, [])
    private var ring: UIColor? { didSet { rim.layer.borderColor = ring?.resolvedColor(with: traitCollection).cgColor } }

    override init(frame: CGRect) {
        super.init(frame: frame)
        plate.layer.cornerRadius = 14
        plate.layer.cornerCurve = .continuous
        contentView.fill(plate, .init(top: 2, leading: 2, bottom: 2, trailing: 2))
        swatch.layer.cornerRadius = 15
        swatch.size(30, 30)
        rim.layer.cornerRadius = 20
        rim.layer.borderWidth = 2.5
        rim.fill(swatch, .init(top: 5, leading: 5, bottom: 5, trailing: 5))
        for view in [bot, rim, name] { stack.addArrangedSubview(view) }
        stack.translatesAutoresizingMaskIntoConstraints = false
        contentView.addSubview(stack)
        NSLayoutConstraint.activate([stack.centerXAnchor.constraint(equalTo: contentView.centerXAnchor), stack.centerYAnchor.constraint(equalTo: contentView.centerYAnchor)])
        isAccessibilityElement = true
        registerForTraitChanges([UITraitUserInterfaceStyle.self]) { (self: Self, _) in self.ring = self.ring }
    }

    required init?(coder: NSCoder) { fatalError() }

    override var isHighlighted: Bool {
        didSet { UIView.animate(springDuration: 0.2) { self.stack.transform = self.isHighlighted ? CGAffineTransform(scaleX: 0.92, y: 0.92) : .identity } }
    }

    private func set(_ title: String, isOn: Bool?) {
        name.text = title
        name.textColor = Theme.fg2
        accessibilityLabel = title
        accessibilityTraits = isOn == true ? [.button, .selected] : .button
        ring = nil
        plate.backgroundColor = .clear
    }

    /// - Parameter isOn: 空的表示这一格不是用来选的，点了只在上面演一遍。
    func show(_ look: BotLook, _ title: String, state: BotState = .resting, isOn: Bool?, caption: Bool = false) {
        set(title, isOn: isOn)
        (bot.isHidden, rim.isHidden, name.isHidden) = (false, true, !caption)
        bot.look = look
        bot.state = state
        if isOn == true { plate.backgroundColor = Theme.fg.withAlphaComponent(0.09); name.textColor = Theme.fg }
    }

    func show(_ color: UIColor, _ title: String, isOn: Bool) {
        set(title, isOn: isOn)
        (bot.isHidden, rim.isHidden, name.isHidden) = (true, false, true)
        swatch.backgroundColor = color
        swatch.layer.borderWidth = 0.5
        swatch.layer.borderColor = Theme.line.resolvedColor(with: traitCollection).cgColor
        ring = isOn ? Theme.fg2 : .clear
    }

    func show(_ action: String, isEnabled: Bool) {
        set(action, isOn: nil)
        (bot.isHidden, rim.isHidden, name.isHidden) = (true, true, false)
        name.textColor = isEnabled ? Theme.accent : Theme.fg3
        if !isEnabled { accessibilityTraits = [.button, .notEnabled] }
    }
}

private final class PartHeader: UICollectionReusableView {
    let label = UILabel("", .text(.subheadline, .semibold), Theme.fg2)
    override init(frame: CGRect) {
        super.init(frame: frame)
        fill(label, .init(top: 4, leading: 6, bottom: 4, trailing: 6))
        label.accessibilityTraits = .header
    }
    required init?(coder: NSCoder) { fatalError() }
}
