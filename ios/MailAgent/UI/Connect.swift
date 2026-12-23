import UIKit
import WebKit

/// 首次使用：先连上 Mac。
final class ConnectController: UIViewController {
    private var host = (Bundle.main.object(forInfoDictionaryKey: "MAServerHost") as? String ?? "").trimmingCharacters(in: .whitespaces)
    private let address = UIButton(configuration: .plain())

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = Theme.canvas
        let title = UILabel("先连上你的 Mac", .text(.title1, .bold), lines: 0)
        let text = UILabel("邮件、日历和 Teams 都由 Mac 上的 MailAgent 处理。手机连上它，就能看、能回，也能让助手接着干活。", .text(.body), Theme.fg2, lines: 0)
        let top = UIStackView(.vertical, 12, .leading, [BotView(76), title, text])
        top.setCustomSpacing(28, after: top.arrangedSubviews[0])

        address.contentHorizontalAlignment = .leading
        address.configuration?.contentInsets = .init(top: 12, leading: 0, bottom: 12, trailing: 0)
        address.addAction(UIAction { [weak self] _ in self?.edit() }, for: .touchUpInside)
        showAddress()
        top.addArrangedSubview(address)

        let bottom = UIStackView(.vertical, 6, .fill, [
            UIButton("登录并连接", .primary) { [weak self] in self?.connect() },
            UIButton("先用示例数据看看", .plain) { SceneDelegate.current?.enter(.demo) }
        ])
        for stack in [top, bottom] {
            stack.translatesAutoresizingMaskIntoConstraints = false
            view.addSubview(stack)
        }
        let guide = view.safeAreaLayoutGuide
        NSLayoutConstraint.activate([
            top.leadingAnchor.constraint(equalTo: guide.leadingAnchor, constant: 28),
            top.trailingAnchor.constraint(equalTo: guide.trailingAnchor, constant: -28),
            top.centerYAnchor.constraint(equalTo: guide.centerYAnchor, constant: -60),
            bottom.leadingAnchor.constraint(equalTo: guide.leadingAnchor, constant: 24),
            bottom.trailingAnchor.constraint(equalTo: guide.trailingAnchor, constant: -24),
            bottom.bottomAnchor.constraint(equalTo: guide.bottomAnchor, constant: -12)
        ])
    }

    private func showAddress() {
        var text = AttributedString(host.isEmpty ? "填写 Mac 的访问地址" : "连接到 \(host)")
        text.font = UIFont.text(.subheadline, .medium)
        address.configuration?.attributedTitle = text
        address.configuration?.image = .symbol("pencil", .footnote)
        address.configuration?.imagePlacement = .trailing
        address.configuration?.imagePadding = 6
    }

    private func edit() {
        let box = UIAlertController(title: "Mac 的访问地址", message: "就是在浏览器里打开 MailAgent 网页版用的域名。", preferredStyle: .alert)
        box.addTextField { [host] in
            $0.text = host
            $0.placeholder = "mail.example.com"
            $0.keyboardType = .URL
            $0.autocapitalizationType = .none
            $0.autocorrectionType = .no
        }
        box.addAction(UIAlertAction(title: "取消", style: .cancel))
        box.addAction(UIAlertAction(title: "好", style: .default) { [weak self, weak box] _ in
            let typed = box?.textFields?.first?.text?.trimmingCharacters(in: .whitespaces) ?? ""
            self?.host = URL(string: typed)?.host() ?? typed
            self?.showAddress()
        })
        present(box, animated: true)
    }

    private func connect() {
        if host.isEmpty { return edit() }
        present(LoginController.wrapped(host), animated: true)
    }
}

/// 打开登录页，用户自己输入邮箱和验证码。登录成功后取回凭证，验证能读到数据再进入。
final class LoginController: UIViewController, WKNavigationDelegate {
    private let host: String
    private let web: WKWebView
    private var checking = false

    static func wrapped(_ host: String) -> UIViewController { UINavigationController(rootViewController: LoginController(host)) }

    private init(_ host: String) {
        self.host = host
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        web = WKWebView(frame: .zero, configuration: config)
        super.init(nibName: nil, bundle: nil)
    }

    required init?(coder: NSCoder) { fatalError() }

    override func viewDidLoad() {
        super.viewDidLoad()
        title = "登录"
        view.backgroundColor = Theme.canvas
        web.frame = view.bounds
        web.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        view.addSubview(web)
        setContentScrollView(web.scrollView)
        web.navigationDelegate = self
        navigationItem.leftBarButtonItem = UIBarButtonItem(systemItem: .close, primaryAction: UIAction { [weak self] _ in self?.dismiss(animated: true) })
        contentUnavailableConfiguration = UIContentUnavailableConfiguration.loading()
        open()
    }

    /// 这个地址登录后只返回一小段状态，不会加载整个网页版。
    private func open() { web.load(URLRequest(url: URL(string: "https://\(host)/api/health")!)) }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        guard webView.url?.host() == host, webView.url?.path() == "/api/health" else {
            contentUnavailableConfiguration = nil
            return
        }
        guard !checking else { return }
        checking = true
        contentUnavailableConfiguration = UIContentUnavailableConfiguration.loading()
        Task {
            defer { checking = false }
            let cookies = await webView.configuration.websiteDataStore.httpCookieStore.allCookies().filter { host.hasSuffix($0.domain.trimmingPrefix(".")) }
            guard cookies.contains(where: { $0.name == "CF_Authorization" }) else { return fail("没有拿到登录凭证", "这个地址可能没有打开登录保护，或者不是 MailAgent。") }
            let account = Account(host: host, cookie: cookies.map { "\($0.name)=\($0.value)" }.joined(separator: "; "))
            let old = API.shared.mode
            API.shared.mode = .live(host: host, cookie: account.cookie)
            do {
                let _: Today = try await API.shared.get("/api/today")
                account.save()
                UINotificationFeedbackGenerator().notificationOccurred(.success)
                dismiss(animated: true) { SceneDelegate.current?.enter(API.shared.mode) }
            } catch API.Failure.notAllowed {
                API.shared.mode = old
                fail("Mac 不接受这个邮箱", "\(account.email.map { "你用 \($0) 登录，" } ?? "")它不在 MailAgent 的允许名单里。换成名单里的邮箱，或者在 Mac 的 MailAgent 设置里打开「远程访问」，把它加到「允许访问的邮箱」。", again: "换个邮箱登录", fresh: true)
            } catch {
                API.shared.mode = old
                fail("登录成功，但读不到数据", error.localizedDescription)
            }
        }
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        fail("打不开这个地址", error.localizedDescription)
    }

    /// `fresh` 会先退出刚才的登录，否则再试还是同一个邮箱。
    private func fail(_ title: String, _ text: String, again: String = "再试一次", fresh: Bool = false) {
        var config = UIContentUnavailableConfiguration.empty()
        config.background.backgroundColor = Theme.canvas
        config.image = UIImage(systemName: "wifi.exclamationmark")
        config.text = title
        config.secondaryText = text
        config.button = .gray()
        config.button.title = again
        config.buttonProperties.primaryAction = UIAction { [weak self] _ in
            guard let self else { return }
            contentUnavailableConfiguration = UIContentUnavailableConfiguration.loading()
            Task {
                if fresh { await web.configuration.websiteDataStore.removeData(ofTypes: WKWebsiteDataStore.allWebsiteDataTypes(), modifiedSince: .distantPast) }
                self.open()
            }
        }
        contentUnavailableConfiguration = config
    }
}
