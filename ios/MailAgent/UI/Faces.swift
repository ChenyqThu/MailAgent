import UIKit

/// 首字圆标头像；有照片时盖在上面。
final class AvatarView: UIView {
    private let letter = UILabel("", .systemFont(ofSize: 15, weight: .semibold), .white)
    private let photo = UIImageView()
    private var task: Task<Void, Never>?

    init(_ side: CGFloat) {
        super.init(frame: .zero)
        size(side, side)
        clipsToBounds = true
        layer.cornerRadius = side / 2
        letter.adjustsFontForContentSizeCategory = false
        letter.font = .systemFont(ofSize: side * 0.4, weight: .semibold)
        letter.textAlignment = .center
        fill(letter)
        photo.contentMode = .scaleAspectFill
        fill(photo)
        isAccessibilityElement = false
    }

    required init?(coder: NSCoder) { fatalError() }

    func show(_ name: String, path: String? = nil) {
        letter.text = name.first(where: \.isLetter).map { String($0).uppercased() } ?? "#"
        let hue = CGFloat(name.unicodeScalars.reduce(7) { ($0 * 31 + Int($1.value)) % 360 }) / 360
        backgroundColor = UIColor(hue: hue, saturation: 0.42, brightness: 0.62, alpha: 1)
        task?.cancel()
        photo.image = nil
        guard let path else { return }
        task = Task { [weak self] in
            guard let data = try? await API.shared.file(path).data, let image = await UIImage(data: data)?.byPreparingThumbnail(ofSize: CGSize(width: 132, height: 132)),
                  !Task.isCancelled else { return }
            self?.photo.image = image
        }
    }
}

/// 助手的形象：橙色圆脸和两只眼睛。忙的时候变成三个点。
final class BotView: UIView {
    enum Mood { case idle, busy }
    private let face = CAShapeLayer(), eyes = CAShapeLayer()
    private let dots = (0..<3).map { _ in CAShapeLayer() }

    var mood = Mood.idle { didSet { if mood != oldValue { update() } } }

    init(_ side: CGFloat) {
        super.init(frame: CGRect(x: 0, y: 0, width: side, height: side))
        size(side, side)
        let scale = side / 220
        func place(_ path: UIBezierPath) -> CGPath {
            path.apply(CGAffineTransform(translationX: side / 2, y: side / 2).scaledBy(x: scale, y: scale))
            return path.cgPath
        }
        face.path = place(UIBezierPath(ovalIn: CGRect(x: -100, y: -100, width: 200, height: 200)))
        let pair = UIBezierPath()
        for t in [CGAffineTransform(a: 0.979, b: -0.203, c: 0.202, d: 0.969, tx: -2.4, ty: -13.6), CGAffineTransform(a: 0.853, b: -0.103, c: 0.202, d: 0.969, tx: 48.3, ty: -22.1)] {
            let eye = UIBezierPath(roundedRect: CGRect(x: -9.3, y: -20.6, width: 18.6, height: 41.2), cornerRadius: 9.3)
            eye.apply(t)
            pair.append(eye)
        }
        eyes.path = place(pair)
        layer.addSublayer(face)
        layer.addSublayer(eyes)
        for (i, dot) in dots.enumerated() {
            let r = 24 * scale
            dot.path = UIBezierPath(ovalIn: CGRect(x: -r, y: -r, width: 2 * r, height: 2 * r)).cgPath
            dot.position = CGPoint(x: side / 2 + CGFloat(i - 1) * 62 * scale, y: side / 2)
            dot.isHidden = true
            layer.addSublayer(dot)
        }
        paint()
        registerForTraitChanges([UITraitUserInterfaceStyle.self]) { (self: Self, _) in self.paint() }
    }

    required init?(coder: NSCoder) { fatalError() }

    private func paint() {
        face.fillColor = Theme.bot.resolvedColor(with: traitCollection).cgColor
        eyes.fillColor = UIColor.white.cgColor
        dots.forEach { $0.fillColor = face.fillColor }
    }

    override func didMoveToWindow() { super.didMoveToWindow(); update() }

    private func update() {
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        face.isHidden = mood == .busy
        eyes.isHidden = mood == .busy
        dots.forEach { $0.isHidden = mood == .idle; $0.removeAllAnimations() }
        CATransaction.commit()
        guard mood == .busy, window != nil else { return }
        for (i, dot) in dots.enumerated() {
            let pulse = CAKeyframeAnimation(keyPath: "opacity")
            pulse.values = [1, 0.25, 1]
            pulse.duration = 1.2
            pulse.repeatCount = .infinity
            pulse.beginTime = CACurrentMediaTime() - 1.2 + Double(i) * 0.18
            dot.add(pulse, forKey: "pulse")
        }
    }

    static func image(_ side: CGFloat) -> UIImage {
        let view = BotView(side)
        return UIGraphicsImageRenderer(size: CGSize(width: side, height: side)).image { view.layer.render(in: $0.cgContext) }.withRenderingMode(.alwaysOriginal)
    }
}
