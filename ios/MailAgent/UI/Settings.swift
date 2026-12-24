import SafariServices
import UIKit

/// 设置。上面几项只管这台手机，「助手」那几项和 Mac 上是同一份。
final class SettingsController: UITableViewController {
    private struct Row {
        let title: String
        var image: UIImage?, value: String?, note: String?, accessory: UIView?
        var open: (() -> UIViewController)?
    }

    private var blocks: [(title: String?, note: String?, rows: [Row])] = []
    private var assistant: AssistantSettings?
    private lazy var paused = toggle { ["paused": $0] }
    private lazy var quiet = toggle { ["quiet_enabled": $0] }
    private lazy var from = clock("quiet_start")
    private lazy var until = clock("quiet_end")
    private lazy var brief = clock("brief_time")

    init() { super.init(style: .insetGrouped) }
    required init?(coder: NSCoder) { fatalError() }

    override func viewDidLoad() {
        super.viewDidLoad()
        title = "设置"
        navigationItem.rightBarButtonItem = UIBarButtonItem(systemItem: .done, primaryAction: UIAction { [weak self] _ in self?.dismiss(animated: true) })
        tableView.register(UITableViewCell.self, forCellReuseIdentifier: "c")
        paused.accessibilityLabel = "全部暂停"
        quiet.accessibilityLabel = "免打扰"
        (from.accessibilityLabel, until.accessibilityLabel, brief.accessibilityLabel) = ("免打扰开始", "免打扰结束", "每日简报")
        for name in [API.healthChanged, Identity.changed] { NotificationCenter.default.addObserver(self, selector: #selector(build), name: name, object: nil) }
    }

    override func viewIsAppearing(_ animated: Bool) {
        super.viewIsAppearing(animated)
        build()
        Identity.shared.load()
        Task {
            // 取不到就不显示这一组：Mac 没连上，或者版本较旧
            try? await API.shared.load("/api/assistant/settings", as: AssistantSettings.self) { now, _ in
                guard now != assistant else { return }
                assistant = now
                build()
            }
        }
    }

    // MARK: 内容

    @objc private func build() {
        let link = switch API.shared.mode { case .mac(let pairing): pairing.name; case .live(let host, _): host; case .demo: "示例" }
        let look = choice(Look.Style.allCases.map { ($0.name, nil) }, Look.Style.allCases.firstIndex(of: Look.style)!) { Look.style = Look.Style.allCases[$0] }
        blocks = [
            (nil, nil, [Row(title: "连接", value: API.shared.health?.localizedDescription ?? link) { ConnectionController() }]),
            (nil, nil, [Row(title: "外观", accessory: look), Row(title: "App 图标", value: Look.iconName) { IconController() }])
        ]
        let identity = Identity.shared
        var rows = identity.canEdit ? [Row(title: "名字和形象", image: BotView.image(28), value: identity.name) { LookController() }] : []
        if let assistant {
            if let level = assistant.autonomy {
                let levels = [("careful", "谨慎", "看到新的事先问你，点了头才动手。"), ("proactive", "主动", "有把握的先做，做完拿给你看。要发出去的，由你按发送。")]
                let now = levels.firstIndex { $0.0 == level } ?? 0
                rows.append(Row(title: "放手程度", note: levels[now].2, accessory: choice(levels.map { ($0.1, $0.2) }, now) { [weak self] in self?.save(["autonomy": levels[$0].0]) }))
            }
            paused.isOn = assistant.paused
            quiet.isOn = assistant.quiet_enabled
            for (picker, text) in [(from, assistant.quiet_start), (until, assistant.quiet_end), (brief, assistant.brief_time)] { picker.date = Self.time(text) }
            rows.append(Row(title: "全部暂停", note: "不看新消息，也不发简报和提醒。", accessory: paused))
            rows.append(Row(title: "每日简报", note: "工作日从这个时间起生成。", accessory: brief))
            rows.append(Row(title: "免打扰", note: "这段时间不主动提醒，可以跨午夜。", accessory: quiet))
            if assistant.quiet_enabled { rows += [Row(title: "开始", accessory: from), Row(title: "结束", accessory: until)] }
        }
        if !rows.isEmpty { blocks.append(("助手", "和 Mac 上是同一份设置，在哪边改都一样。", rows)) }
        let info = Bundle.main.infoDictionary ?? [:]
        blocks.append((nil, nil, [
            Row(title: "隐私政策") { SFSafariViewController(url: URL(string: "https://mailagent.chenge.ink/privacy/")!) },
            Row(title: "版本", value: "\(info["CFBundleShortVersionString"] ?? "")（\(info["CFBundleVersion"] ?? "")）")
        ]))
        tableView.reloadData()
    }

    /// 先改手机上的，再写回 Mac。没写成就恢复原样。
    private func save(_ change: [String: Any]) {
        Task {
            do { assistant = try await API.shared.put("/api/assistant/settings", change) } catch { Undo.shared.tell("没有存成：\(error.localizedDescription)") }
            build()
        }
    }

    // MARK: 控件

    private func toggle(_ change: @escaping (Bool) -> [String: Any]) -> UISwitch {
        let view = UISwitch()
        view.addAction(UIAction { [weak self, weak view] _ in view.map { self?.save(change($0.isOn)) } }, for: .valueChanged)
        return view
    }

    private func clock(_ key: String) -> UIDatePicker {
        let view = UIDatePicker()
        view.datePickerMode = .time
        view.preferredDatePickerStyle = .compact
        view.minuteInterval = 5
        view.locale = Locale(identifier: "zh_CN@hours=h23")
        // 收起选择器时才存，转动时不存
        view.addAction(UIAction { [weak self, weak view] _ in view.map { self?.save([key: Dates.clock($0.date)]) } }, for: .editingDidEnd)
        return view
    }

    private func choice(_ options: [(String, String?)], _ now: Int, _ pick: @escaping (Int) -> Void) -> UIButton {
        var config = UIButton.Configuration.plain()
        config.contentInsets = .init(top: 8, leading: 8, bottom: 8, trailing: 0)
        config.baseForegroundColor = Theme.fg2
        let button = UIButton(configuration: config)
        button.menu = UIMenu(options: .singleSelection, children: options.enumerated().map { i, option in
            UIAction(title: option.0, subtitle: option.1, state: i == now ? .on : .off) { _ in pick(i) }
        })
        button.showsMenuAsPrimaryAction = true
        button.changesSelectionAsPrimaryAction = true
        return button
    }

    private static func time(_ text: String) -> Date {
        let parts = text.split(separator: ":").compactMap { Int($0) }
        return Calendar.current.date(bySettingHour: parts.first ?? 0, minute: parts.count > 1 ? parts[1] : 0, second: 0, of: .now) ?? .now
    }

    // MARK: 表格

    override func numberOfSections(in tableView: UITableView) -> Int { blocks.count }
    override func tableView(_ tableView: UITableView, numberOfRowsInSection section: Int) -> Int { blocks[section].rows.count }
    override func tableView(_ tableView: UITableView, titleForHeaderInSection section: Int) -> String? { blocks[section].title }
    override func tableView(_ tableView: UITableView, titleForFooterInSection section: Int) -> String? { blocks[section].note }

    override func tableView(_ tableView: UITableView, cellForRowAt path: IndexPath) -> UITableViewCell {
        let cell = tableView.dequeueReusableCell(withIdentifier: "c", for: path), row = blocks[path.section].rows[path.row]
        var config = row.note == nil ? UIListContentConfiguration.valueCell() : .subtitleCell()
        config.image = row.image
        config.text = row.title
        config.secondaryText = row.note ?? row.value
        config.secondaryTextProperties.color = Theme.fg3
        cell.contentConfiguration = config
        row.accessory?.sizeToFit()
        cell.accessoryView = row.accessory
        cell.accessoryType = row.open == nil ? .none : .disclosureIndicator
        cell.selectionStyle = row.open == nil ? .none : .default
        return cell
    }

    override func tableView(_ tableView: UITableView, didSelectRowAt path: IndexPath) {
        tableView.deselectRow(at: path, animated: true)
        guard let page = blocks[path.section].rows[path.row].open?() else { return }
        if page is SFSafariViewController { present(page, animated: true) } else { navigationController?.pushViewController(page, animated: true) }
    }
}

/// 换 App 图标。和 Mac 上是同一套，各选各的。
final class IconController: UICollectionViewController {
    private var now = Look.icon

    init() {
        let item = NSCollectionLayoutItem(layoutSize: .init(widthDimension: .fractionalWidth(1 / 3), heightDimension: .estimated(130)))
        let group = NSCollectionLayoutGroup.horizontal(layoutSize: .init(widthDimension: .fractionalWidth(1), heightDimension: .estimated(130)), subitems: [item])
        let section = NSCollectionLayoutSection(group: group)
        section.interGroupSpacing = 20
        section.contentInsets = .init(top: 16, leading: 12, bottom: 24, trailing: 12)
        super.init(collectionViewLayout: UICollectionViewCompositionalLayout(section: section))
    }

    required init?(coder: NSCoder) { fatalError() }

    override func viewDidLoad() {
        super.viewDidLoad()
        title = "App 图标"
        collectionView.backgroundColor = .systemGroupedBackground
        collectionView.register(IconCell.self, forCellWithReuseIdentifier: "c")
    }

    override func collectionView(_ collectionView: UICollectionView, numberOfItemsInSection section: Int) -> Int { Look.icons.count }

    override func collectionView(_ collectionView: UICollectionView, cellForItemAt path: IndexPath) -> UICollectionViewCell {
        let cell = collectionView.dequeueReusableCell(withReuseIdentifier: "c", for: path) as! IconCell, icon = Look.icons[path.item]
        cell.show(icon.0, icon.1, isOn: icon.0 == now)
        return cell
    }

    override func collectionView(_ collectionView: UICollectionView, didSelectItemAt path: IndexPath) {
        let next = Look.icons[path.item].0, old = now
        guard next != now else { return }
        guard UIApplication.shared.supportsAlternateIcons else { return alert("这台设备不能换图标") }
        mark(next)
        UISelectionFeedbackGenerator().selectionChanged()
        Task {
            do { try await Look.use(icon: next) } catch {
                mark(old)
                alert("没有换成", error.localizedDescription)
            }
        }
    }

    private func mark(_ id: String) {
        now = id
        for path in collectionView.indexPathsForVisibleItems {
            (collectionView.cellForItem(at: path) as? IconCell)?.isOn = Look.icons[path.item].0 == id
        }
    }
}

final class IconCell: UICollectionViewCell {
    private let image = UIImageView(), ring = UIView(), name = UILabel("", .text(.footnote), Theme.fg2)

    var isOn = false {
        didSet {
            ring.layer.borderColor = isOn ? Theme.accent.resolvedColor(with: traitCollection).cgColor : UIColor.clear.cgColor
            name.font = .text(.footnote, isOn ? .semibold : .regular)
            name.textColor = isOn ? Theme.accent : Theme.fg2
            accessibilityTraits = isOn ? [.button, .selected] : .button
        }
    }

    override init(frame: CGRect) {
        super.init(frame: frame)
        image.layer.cornerRadius = 17
        image.layer.cornerCurve = .continuous
        image.clipsToBounds = true
        image.size(76, 76)
        ring.layer.cornerRadius = 22
        ring.layer.cornerCurve = .continuous
        ring.layer.borderWidth = 2.5
        ring.fill(image, .init(top: 5, leading: 5, bottom: 5, trailing: 5))
        contentView.fill(UIStackView(.vertical, 6, .center, [ring, name]))
        isAccessibilityElement = true
        registerForTraitChanges([UITraitUserInterfaceStyle.self]) { (self: Self, _) in self.isOn = self.isOn }
    }

    required init?(coder: NSCoder) { fatalError() }

    override var isHighlighted: Bool {
        didSet { UIView.animate(springDuration: 0.2) { self.ring.transform = self.isHighlighted ? CGAffineTransform(scaleX: 0.95, y: 0.95) : .identity } }
    }

    func show(_ id: String, _ title: String, isOn: Bool) {
        image.image = UIImage(named: "icon-\(id)")
        name.text = title
        accessibilityLabel = title
        self.isOn = isOn
    }
}
