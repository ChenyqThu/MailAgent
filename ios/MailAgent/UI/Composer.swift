import UIKit

/// 聊天和助手共用的输入框。跟着文字长高，最多六行。
final class Composer: UIView, UITextViewDelegate {
    let input = UITextView()
    private let hint = UILabel("", .text(.body), Theme.fg3)
    private let button = UIButton(configuration: .filled())
    private var height: NSLayoutConstraint!
    var onSend: ((String) -> Void)?
    var onStop: (() -> Void)?
    var isRunning = false { didSet { refresh() } }

    var text: String {
        get { input.text }
        set { input.text = newValue; textViewDidChange(input) }
    }

    init(_ placeholder: String) {
        super.init(frame: .zero)
        let glass = UIVisualEffectView(effect: {
            let effect = UIGlassEffect(style: .regular)
            effect.isInteractive = true
            return effect
        }())
        glass.cornerConfiguration = .corners(radius: 24)
        fill(glass)

        input.font = .text(.body)
        input.adjustsFontForContentSizeCategory = true
        input.backgroundColor = .clear
        input.textColor = Theme.fg
        input.delegate = self
        input.isScrollEnabled = false
        input.textContainerInset = .init(top: 13, left: 0, bottom: 13, right: 0)
        input.textContainer.lineFragmentPadding = 0
        input.accessibilityLabel = placeholder
        hint.text = placeholder
        hint.isAccessibilityElement = false

        button.configuration?.cornerStyle = .capsule
        button.configuration?.baseBackgroundColor = Theme.fill
        button.configuration?.contentInsets = .zero
        button.addAction(UIAction { [weak self] _ in self?.tap() }, for: .touchUpInside)

        for view in [input, hint, button] as [UIView] {
            view.translatesAutoresizingMaskIntoConstraints = false
            glass.contentView.addSubview(view)
        }
        height = input.heightAnchor.constraint(equalToConstant: 48)
        NSLayoutConstraint.activate([
            height,
            input.topAnchor.constraint(equalTo: glass.contentView.topAnchor),
            input.bottomAnchor.constraint(equalTo: glass.contentView.bottomAnchor),
            input.leadingAnchor.constraint(equalTo: glass.contentView.leadingAnchor, constant: 18),
            input.trailingAnchor.constraint(equalTo: button.leadingAnchor, constant: -8),
            hint.leadingAnchor.constraint(equalTo: input.leadingAnchor),
            hint.topAnchor.constraint(equalTo: input.topAnchor, constant: 13),
            button.trailingAnchor.constraint(equalTo: glass.contentView.trailingAnchor, constant: -6),
            button.bottomAnchor.constraint(equalTo: glass.contentView.bottomAnchor, constant: -6),
            button.widthAnchor.constraint(equalToConstant: 40),
            button.heightAnchor.constraint(equalToConstant: 36)
        ])
        refresh()
    }

    required init?(coder: NSCoder) { fatalError() }

    override func layoutSubviews() { super.layoutSubviews(); fit() }

    func textViewDidChange(_ textView: UITextView) {
        refresh()
        fit()
    }

    private func fit() {
        guard input.bounds.width > 0 else { return }
        let wanted = input.sizeThatFits(CGSize(width: input.bounds.width, height: .greatestFiniteMagnitude)).height
        let limit = (input.font?.lineHeight ?? 22) * 6 + 26
        let next = max(48, min(wanted, limit).rounded(.up))
        input.isScrollEnabled = wanted > limit
        if height.constant != next { height.constant = next }
    }

    private func refresh() {
        let empty = input.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        hint.isHidden = !input.text.isEmpty
        button.isEnabled = isRunning || !empty
        button.configuration?.image = .symbol(isRunning ? "stop.fill" : "arrow.up", .callout, .bold)
        button.accessibilityLabel = isRunning ? "停止" : "发送"
    }

    private func tap() {
        if isRunning { onStop?(); return }
        let value = input.text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !value.isEmpty else { return }
        text = ""
        onSend?(value)
    }
}
