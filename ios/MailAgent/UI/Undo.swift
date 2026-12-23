import UIKit

/// 做完一件事后在底部出现的「撤销」。能撤回的动作先等几秒再真正提交；
/// App 进后台时立刻提交，不会因为切走而丢掉。
@MainActor
final class Undo {
    static let shared = Undo()
    private var commit: (() async -> Void)?
    private var timer: Task<Void, Never>?
    private var pill: UIView?

    private init() {
        NotificationCenter.default.addObserver(forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main) { _ in
            MainActor.assumeIsolated { Undo.shared.flush() }
        }
    }

    /// - Parameters:
    ///   - commit: 过了时间才执行；撤销就不执行。
    ///   - undo: 按下撤销时把界面恢复原样，已经提交过的动作也在这里撤回。
    func offer(_ text: String, seconds: Double = 5, commit: (() async -> Void)? = nil, undo: @escaping () -> Void) {
        flush()
        self.commit = commit
        let label = UILabel(text, .text(.subheadline, .medium))
        label.lineBreakMode = .byTruncatingMiddle
        let button = UIButton(configuration: .plain(), primaryAction: UIAction(title: "撤销") { [weak self] _ in
            self?.commit = nil
            self?.close()
            UIImpactFeedbackGenerator(style: .light).impactOccurred()
            undo()
        })
        button.hug()
        show(UIStackView(.horizontal, 4, .center, [label, button]))
        timer = Task { [weak self] in
            try? await Task.sleep(for: .seconds(seconds))
            if !Task.isCancelled { self?.flush() }
        }
        UIAccessibility.post(notification: .announcement, argument: "\(text)，可以撤销")
    }

    func tell(_ text: String) {
        flush()
        show(UIStackView(.horizontal, 0, .center, [UILabel(text, .text(.subheadline, .medium), lines: 2), UIView().size(12)]))
        timer = Task { [weak self] in
            try? await Task.sleep(for: .seconds(3))
            if !Task.isCancelled { self?.close() }
        }
        UIAccessibility.post(notification: .announcement, argument: text)
    }

    private func flush() {
        if let commit {
            self.commit = nil
            let id = UIApplication.shared.beginBackgroundTask()
            Task { await commit(); UIApplication.shared.endBackgroundTask(id) }
        }
        close()
    }

    private func close() {
        timer?.cancel()
        guard let old = pill else { return }
        pill = nil
        UIView.animate(springDuration: 0.25) { old.alpha = 0; old.transform = CGAffineTransform(scaleX: 0.94, y: 0.94) } completion: { _ in old.removeFromSuperview() }
    }

    private func show(_ content: UIStackView) {
        guard let window = UIApplication.shared.connectedScenes.compactMap({ ($0 as? UIWindowScene)?.keyWindow }).first,
              let root = (window.rootViewController as? ShellController)?.root else { return }
        let glass = UIVisualEffectView(effect: UIGlassEffect(style: .regular))
        glass.cornerConfiguration = .capsule()
        glass.contentView.fill(content, .init(top: 2, leading: 18, bottom: 2, trailing: 4))
        glass.translatesAutoresizingMaskIntoConstraints = false
        window.addSubview(glass)
        let hasToolbar = (root.selectedViewController as? UINavigationController)?.isToolbarHidden == false
        NSLayoutConstraint.activate([
            glass.centerXAnchor.constraint(equalTo: window.centerXAnchor),
            glass.widthAnchor.constraint(lessThanOrEqualTo: window.widthAnchor, constant: -32),
            glass.heightAnchor.constraint(greaterThanOrEqualToConstant: 48),
            glass.bottomAnchor.constraint(equalTo: hasToolbar ? window.safeAreaLayoutGuide.bottomAnchor : root.contentLayoutGuide.bottomAnchor, constant: hasToolbar ? -60 : -12)
        ])
        window.layoutIfNeeded()
        glass.alpha = 0
        glass.transform = Theme.calm ? .identity : CGAffineTransform(translationX: 0, y: 16)
        UIView.animate(springDuration: 0.3) { glass.alpha = 1; glass.transform = .identity }
        pill = glass
    }
}
