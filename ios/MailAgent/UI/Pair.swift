import AVFoundation
import UIKit
import VisionKit

#if targetEnvironment(macCatalyst)
/// 在 Mac 窗口里检查界面时没有取景组件。
enum ScanController {
    static func open(from page: UIViewController) { page.alert("这台设备不能扫码", "在 Mac 上点「复制配对链接」，再到这里粘贴。") }
}
#else
/// 扫 Mac 上的二维码。
final class ScanController: UIViewController, DataScannerViewControllerDelegate {
    private let camera = DataScannerViewController(recognizedDataTypes: [.barcode(symbologies: [.qr])], qualityLevel: .balanced, isHighlightingEnabled: true)
    private let hint = UILabel("对准 Mac 上的二维码", .text(.headline), .white)
    private var found = false

    /// 先问相机权限，再打开取景画面。不能用相机时改为粘贴链接。
    static func open(from page: UIViewController) {
        Task {
            guard DataScannerViewController.isSupported else { return page.alert("这台设备不能扫码", "在 Mac 上点「复制配对链接」，再到这里粘贴。") }
            guard await AVCaptureDevice.requestAccess(for: .video) else {
                return page.confirm("没有相机权限", "可以在 Mac 上点「复制配对链接」再到这里粘贴，也可以去系统设置里打开相机。", "去设置") {
                    UIApplication.shared.open(URL(string: UIApplication.openSettingsURLString)!)
                }
            }
            page.present(UINavigationController(rootViewController: ScanController()), animated: true)
        }
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .black
        overrideUserInterfaceStyle = .dark
        navigationItem.leftBarButtonItem = UIBarButtonItem(systemItem: .close, primaryAction: UIAction { [weak self] _ in self?.dismiss(animated: true) })
        camera.delegate = self
        addChild(camera)
        view.fill(camera.view)
        camera.didMove(toParent: self)
        let plate = UIVisualEffectView(effect: UIGlassEffect())
        plate.cornerConfiguration = .capsule()
        plate.contentView.fill(hint, .init(top: 12, leading: 20, bottom: 12, trailing: 20))
        plate.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(plate)
        NSLayoutConstraint.activate([
            plate.centerXAnchor.constraint(equalTo: view.centerXAnchor),
            plate.bottomAnchor.constraint(equalTo: view.safeAreaLayoutGuide.bottomAnchor, constant: -32)
        ])
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        try? camera.startScanning()
    }

    override func viewWillDisappear(_ animated: Bool) {
        super.viewWillDisappear(animated)
        camera.stopScanning()
    }

    func dataScanner(_ camera: DataScannerViewController, didAdd items: [RecognizedItem], allItems: [RecognizedItem]) {
        let texts = items.compactMap { if case .barcode(let code) = $0 { code.payloadStringValue } else { nil } }
        guard !found, !texts.isEmpty else { return }
        guard let invite = texts.lazy.compactMap(Invite.init).first else { hint.text = "这不是 MailAgent 的二维码"; return }
        found = true
        UINotificationFeedbackGenerator().notificationOccurred(.success)
        navigationController?.setViewControllers([PairController(invite)], animated: true)
    }
}
#endif

/// 连上 Mac，显示六位数字，等用户在 Mac 上点「允许」。
final class PairController: UIViewController {
    private let invite: Invite
    private var job: Task<Void, Never>?

    static func wrapped(_ invite: Invite) -> UIViewController { UINavigationController(rootViewController: PairController(invite)) }

    /// 从剪贴板读配对链接。
    static func paste(from page: UIViewController) {
        guard let invite = UIPasteboard.general.string.flatMap(Invite.init) else {
            return page.alert("剪贴板里没有配对链接", "在 Mac 上点「复制配对链接」，把它发到手机上，复制后再回来粘贴。")
        }
        page.present(wrapped(invite), animated: true)
    }

    init(_ invite: Invite) {
        self.invite = invite
        super.init(nibName: nil, bundle: nil)
    }

    required init?(coder: NSCoder) { fatalError() }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = Theme.canvas
        navigationController?.isModalInPresentation = true
        navigationItem.leftBarButtonItem = UIBarButtonItem(systemItem: .cancel, primaryAction: UIAction { [weak self] _ in self?.cancel() })
        start()
    }

    private func start() {
        var config = UIContentUnavailableConfiguration.loading()
        config.text = "正在连接 Mac"
        contentUnavailableConfiguration = config
        // 换 Mac 之前先记住现在连的，没配对成功就接着用
        let before = API.shared.mode
        job = Task {
            do {
                let pairing = try await Link.shared.pair(invite, name: UIDevice.current.name, model: UIDevice.modelName) { [weak self] in self?.show($0) }
                pairing.save()
                UINotificationFeedbackGenerator().notificationOccurred(.success)
                let next = { SceneDelegate.current?.enter(.mac(pairing)) ?? () }
                if let top = view.window?.rootViewController, top.presentedViewController != nil { top.dismiss(animated: true, completion: next) } else { next() }
            } catch {
                API.shared.mode = before
                if !(error is CancellationError), !Task.isCancelled { fail(error.localizedDescription) }
            }
        }
    }

    private func cancel() {
        job?.cancel()
        dismiss(animated: true)
    }

    private func show(_ digits: String) {
        contentUnavailableConfiguration = nil
        view.subviews.forEach { $0.removeFromSuperview() }
        let icon = UIImageView(image: UIImage(systemName: "desktopcomputer", withConfiguration: UIImage.SymbolConfiguration(pointSize: 52)))
        icon.tintColor = Theme.fg2
        let text = UILabel("Mac 会显示这台手机的名字和下面这组数字。两边一样再允许。", .text(.body), Theme.fg2, lines: 0)
        text.textAlignment = .center
        let split = stride(from: 0, to: 6, by: 2).map { String(digits.dropFirst($0).prefix(2)) }.joined(separator: " ")
        let code = UILabel(split, UIFontMetrics(forTextStyle: .largeTitle).scaledFont(for: .monospacedDigitSystemFont(ofSize: 48, weight: .semibold)))
        code.accessibilityLabel = digits.map(String.init).joined(separator: " ")
        let stack = UIStackView(.vertical, 12, .center, [icon, UILabel("在 Mac 上点「允许」", .text(.title1, .bold)), text, code])
        stack.setCustomSpacing(28, after: icon)
        stack.setCustomSpacing(28, after: text)
        stack.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(stack)
        let guide = view.safeAreaLayoutGuide
        NSLayoutConstraint.activate([
            stack.leadingAnchor.constraint(equalTo: guide.leadingAnchor, constant: 28),
            stack.trailingAnchor.constraint(equalTo: guide.trailingAnchor, constant: -28),
            stack.centerYAnchor.constraint(equalTo: guide.centerYAnchor, constant: -40)
        ])
    }

    private func fail(_ text: String) {
        view.subviews.forEach { $0.removeFromSuperview() }
        var config = UIContentUnavailableConfiguration.empty()
        config.image = UIImage(systemName: "wifi.exclamationmark")
        config.text = "没有连上"
        config.secondaryText = "\(text)。确认 Mac 开着、二维码还没过期，再试一次。"
        config.button = .gray()
        config.button.title = "再试一次"
        config.buttonProperties.primaryAction = UIAction { [weak self] _ in self?.start() }
        contentUnavailableConfiguration = config
    }
}
