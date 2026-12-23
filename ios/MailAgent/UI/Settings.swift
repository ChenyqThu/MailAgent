import UIKit

final class SettingsController: UITableViewController {
    private let account = Account.load()
    private var rows: [(String, String)] {
        API.shared.isDemo ? [("数据", "示例")] : [
            ("Mac", account?.host ?? ""),
            ("邮箱", account?.email ?? "未知"),
            ("状态", API.shared.health?.localizedDescription ?? "已连接"),
            ("登录到期", account?.expires.map { $0.formatted(.dateTime.month().day().hour().minute().locale(Locale(identifier: "zh_CN"))) } ?? "未知")
        ]
    }

    init() { super.init(style: .insetGrouped) }
    required init?(coder: NSCoder) { fatalError() }

    override func viewDidLoad() {
        super.viewDidLoad()
        title = "连接"
        navigationItem.rightBarButtonItem = UIBarButtonItem(systemItem: .done, primaryAction: UIAction { [weak self] _ in self?.dismiss(animated: true) })
        tableView.register(UITableViewCell.self, forCellReuseIdentifier: "c")
    }

    override func numberOfSections(in tableView: UITableView) -> Int { 2 }
    override func tableView(_ tableView: UITableView, numberOfRowsInSection section: Int) -> Int { section == 0 ? rows.count : 1 }
    override func tableView(_ tableView: UITableView, titleForFooterInSection section: Int) -> String? {
        if section == 0 { return nil }
        return API.shared.isDemo ? "示例里的归档、发送都不会真的发生。" : "断开会删掉手机上的登录凭证和缓存，Mac 上的内容不受影响。"
    }

    override func tableView(_ tableView: UITableView, cellForRowAt path: IndexPath) -> UITableViewCell {
        let cell = tableView.dequeueReusableCell(withIdentifier: "c", for: path)
        var config = UIListContentConfiguration.valueCell()
        if path.section == 0 {
            (config.text, config.secondaryText) = rows[path.row]
            cell.selectionStyle = .none
        } else {
            config.text = API.shared.isDemo ? "退出示例，连接我的 Mac" : "断开这台 Mac"
            config.textProperties.color = API.shared.isDemo ? Theme.accent : .systemRed
        }
        cell.contentConfiguration = config
        return cell
    }

    override func tableView(_ tableView: UITableView, didSelectRowAt path: IndexPath) {
        tableView.deselectRow(at: path, animated: true)
        guard path.section == 1 else { return }
        let leave = { [weak self] in self?.dismiss(animated: true) { SceneDelegate.current?.leave() } ?? () }
        if API.shared.isDemo { leave() } else {
            confirm("断开这台 Mac？", "以后要重新登录才能连上。", "断开", destructive: true, leave)
        }
    }
}
