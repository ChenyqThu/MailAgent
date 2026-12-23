import UIKit

enum Theme {
    static let accent = UIColor(named: "AccentColor")!
    static let fill = rgb(0xBE4E18, 0xBE4E18)
    static let bot = rgb(0xE36F3D, 0xFF8B5E)
    static let canvas = rgb(0xFFFFFF, 0x101113)
    /// 抽屉的底色，比前面那一页暗一点
    static let back = rgb(0xF1F1F3, 0x08090A)
    static let shade = UIColor { UIColor(white: 0, alpha: $0.userInterfaceStyle == .dark ? 0.45 : 0.1) }
    static let card = rgb(0xF4F4F5, 0x1C1E21)
    static let raise = rgb(0xFFFFFF, 0x1F2125)
    static let line = UIColor { $0.userInterfaceStyle == .dark ? UIColor(white: 1, alpha: 0.1) : UIColor(white: 0, alpha: 0.08) }
    static let fg = rgb(0x17181B, 0xF0F0F2)
    static let fg2 = rgb(0x4D515A, 0xB7BAC2)
    static let fg3 = rgb(0x656973, 0x969AA4)
    static let critical = rgb(0xB81C30, 0xFA7C8A)
    static let important = rgb(0x805C16, 0xF2D074)
    static let done = rgb(0x2E7A4E, 0x2E7A4E)
    static let archive = rgb(0x6B6F79, 0x5A5E68)

    static func rgb(_ light: UInt32, _ dark: UInt32) -> UIColor {
        func color(_ v: UInt32) -> UIColor {
            UIColor(red: CGFloat(v >> 16) / 255, green: CGFloat(v >> 8 & 0xFF) / 255, blue: CGFloat(v & 0xFF) / 255, alpha: 1)
        }
        let l = color(light), d = color(dark)
        return UIColor { $0.userInterfaceStyle == .dark ? d : l }
    }

    /// 面板和卡片移动用的弹簧。先算好阻尼，松手时把手指速度接上。
    static func spring(_ response: CGFloat = 0.35, damping: CGFloat = 1, velocity: CGVector = .zero) -> UIViewPropertyAnimator {
        let omega = 2 * .pi / response
        let timing = UISpringTimingParameters(mass: 1, stiffness: omega * omega, damping: 2 * damping * omega, initialVelocity: velocity)
        return UIViewPropertyAnimator(duration: 0, timingParameters: timing)
    }

    static var calm: Bool { UIAccessibility.isReduceMotionEnabled }
}

extension UIFont {
    /// 跟随系统字号设置的字体。
    static func text(_ style: TextStyle, _ weight: Weight = .regular) -> UIFont {
        let standard = UIFontDescriptor.preferredFontDescriptor(withTextStyle: style, compatibleWith: UITraitCollection(preferredContentSizeCategory: .large))
        return UIFontMetrics(forTextStyle: style).scaledFont(for: .systemFont(ofSize: standard.pointSize, weight: weight))
    }
}

extension UILabel {
    convenience init(_ text: String = "", _ font: UIFont = .text(.body), _ color: UIColor = Theme.fg, lines: Int = 1) {
        self.init()
        self.text = text
        self.font = font
        textColor = color
        numberOfLines = lines
        adjustsFontForContentSizeCategory = true
    }
}

extension UIStackView {
    convenience init(_ axis: NSLayoutConstraint.Axis, _ spacing: CGFloat = 0, _ align: Alignment = .fill, _ views: [UIView]) {
        self.init(arrangedSubviews: views)
        self.axis = axis
        self.spacing = spacing
        alignment = align
    }
}

extension UIView {
    func fill(_ child: UIView, _ insets: NSDirectionalEdgeInsets = .zero) {
        child.translatesAutoresizingMaskIntoConstraints = false
        addSubview(child)
        NSLayoutConstraint.activate([
            child.topAnchor.constraint(equalTo: topAnchor, constant: insets.top),
            child.leadingAnchor.constraint(equalTo: leadingAnchor, constant: insets.leading),
            trailingAnchor.constraint(equalTo: child.trailingAnchor, constant: insets.trailing),
            bottomAnchor.constraint(equalTo: child.bottomAnchor, constant: insets.bottom)
        ])
    }

    @discardableResult
    func size(_ width: CGFloat? = nil, _ height: CGFloat? = nil) -> Self {
        translatesAutoresizingMaskIntoConstraints = false
        if let width { widthAnchor.constraint(equalToConstant: width).isActive = true }
        if let height { heightAnchor.constraint(equalToConstant: height).isActive = true }
        return self
    }

    func hug(_ axis: NSLayoutConstraint.Axis = .horizontal) {
        setContentHuggingPriority(.required, for: axis)
        setContentCompressionResistancePriority(.required, for: axis)
    }
}

extension UIImage {
    static func symbol(_ name: String, _ style: UIFont.TextStyle = .body, _ weight: SymbolWeight = .medium) -> UIImage {
        UIImage(systemName: name, withConfiguration: SymbolConfiguration(font: .text(style), scale: .medium).applying(SymbolConfiguration(weight: weight)))!
    }
}

extension UIButton {
    enum Look { case primary, dark, plain, glass }

    convenience init(_ title: String, _ look: Look, icon: String? = nil, _ action: @escaping () -> Void) {
        var config: Configuration = switch look {
        case .primary: .filled()
        case .dark: .filled()
        case .plain: .gray()
        case .glass: .glass()
        }
        switch look {
        case .primary: config.baseBackgroundColor = Theme.fill; config.baseForegroundColor = .white
        case .dark: config.baseBackgroundColor = Theme.fg; config.baseForegroundColor = Theme.canvas
        case .plain: config.baseBackgroundColor = Theme.fg.withAlphaComponent(0.07); config.baseForegroundColor = Theme.fg
        case .glass: config.baseForegroundColor = Theme.fg
        }
        config.cornerStyle = .capsule
        config.contentInsets = .init(top: 12, leading: 18, bottom: 12, trailing: 18)
        config.image = icon.map { .symbol($0, .subheadline, .semibold) }
        config.imagePadding = 6
        config.attributedTitle = AttributedString(title, attributes: .init([.font: UIFont.text(.callout, .semibold)]))
        self.init(configuration: config, primaryAction: UIAction { _ in action() })
        titleLabel?.adjustsFontForContentSizeCategory = true
    }
}

extension UIViewController {
    func alert(_ title: String, _ message: String? = nil) {
        let box = UIAlertController(title: title, message: message, preferredStyle: .alert)
        box.addAction(UIAlertAction(title: "好", style: .default))
        present(box, animated: true)
    }

    func confirm(_ title: String, _ message: String?, _ button: String, destructive: Bool = false, _ action: @escaping () -> Void) {
        let box = UIAlertController(title: title, message: message, preferredStyle: .alert)
        box.addAction(UIAlertAction(title: "取消", style: .cancel))
        box.addAction(UIAlertAction(title: button, style: destructive ? .destructive : .default) { _ in action() })
        present(box, animated: true)
    }
}
