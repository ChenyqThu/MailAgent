import UIKit

final class SettingsController: UITableViewController {
    private var link: Link.Status?
    private var recovery: Double?

    private var rows: [(String, String)] {
        let state = API.shared.health?.localizedDescription ?? "已连接"
        switch API.shared.mode {
        case .demo: return [("数据", "示例")]
        case .mac(let pairing):
            var rows = [("Mac", pairing.name), ("状态", state)]
            if let link { rows += [("连接方式", link.direct ? "直连" : "经中继"), ("来回", "\(link.delay) 毫秒")] }
            if let recovery { rows.append(("上次恢复用时", String(format: "%.1f 秒", recovery))) }
            return rows
        case .live(let host, _):
            let account = Account.load()
            return [
                ("Mac", host), ("邮箱", account?.email ?? "未知"), ("状态", state),
                ("登录到期", account?.expires.map { $0.formatted(.dateTime.month().day().hour().minute().locale(Locale(identifier: "zh_CN"))) } ?? "未知")
            ]
        }
    }

    private var actions: [(String, UIColor, () -> Void)] {
        let leave = { [weak self] in self?.dismiss(animated: true) { SceneDelegate.current?.leave() } ?? () }
        let off = { [weak self] (then: @escaping () -> Void) in
            self?.confirm("断开这台 Mac？", "以后要重新扫码或登录才能连上。", "断开", destructive: true, then) ?? ()
        }
        return switch API.shared.mode {
        case .demo: [("退出示例，连接我的 Mac", Theme.accent, leave)]
        case .mac: [("断开这台 Mac", .systemRed, { off { Task { await Link.shared.unpair(); leave() } } })]
        case .live: [
            ("改用扫码连接", Theme.accent, { [weak self] in self.map(ScanController.open) }),
            ("粘贴配对链接", Theme.accent, { [weak self] in self.map(PairController.paste) }),
            ("断开这台 Mac", .systemRed, { off(leave) })
        ]
        }
    }

    init() { super.init(style: .insetGrouped) }
    required init?(coder: NSCoder) { fatalError() }

    override func viewDidLoad() {
        super.viewDidLoad()
        title = "连接"
        navigationItem.rightBarButtonItem = UIBarButtonItem(systemItem: .done, primaryAction: UIAction { [weak self] _ in self?.dismiss(animated: true) })
        tableView.register(UITableViewCell.self, forCellReuseIdentifier: "c")
        NotificationCenter.default.addObserver(self, selector: #selector(refresh), name: API.healthChanged, object: nil)
    }

    override func viewIsAppearing(_ animated: Bool) {
        super.viewIsAppearing(animated)
        Task { [weak self] in
            // 直连和中继会自己切换，打开这一页时跟着更新
            while let self, view.window != nil {
                (link, recovery) = await (Link.shared.status, Link.shared.recovery)
                refresh()
                try? await Task.sleep(for: .seconds(2))
            }
        }
    }

    @objc private func refresh() { tableView.reloadData() }

    override func numberOfSections(in tableView: UITableView) -> Int { 2 }
    override func tableView(_ tableView: UITableView, numberOfRowsInSection section: Int) -> Int { section == 0 ? rows.count : actions.count }
    override func tableView(_ tableView: UITableView, titleForFooterInSection section: Int) -> String? {
        if section == 0 { return nil }
        return API.shared.isDemo ? "示例里的归档、发送都不会真的发生。" : "断开会删掉手机上的凭证和缓存，Mac 上的内容不受影响。"
    }

    override func tableView(_ tableView: UITableView, cellForRowAt path: IndexPath) -> UITableViewCell {
        let cell = tableView.dequeueReusableCell(withIdentifier: "c", for: path)
        var config = UIListContentConfiguration.valueCell()
        if path.section == 0 {
            (config.text, config.secondaryText) = rows[path.row]
            cell.selectionStyle = .none
        } else {
            config.text = actions[path.row].0
            config.textProperties.color = actions[path.row].1
        }
        cell.contentConfiguration = config
        return cell
    }

    override func tableView(_ tableView: UITableView, didSelectRowAt path: IndexPath) {
        tableView.deselectRow(at: path, animated: true)
        if path.section == 1 { actions[path.row].2() }
    }
}
