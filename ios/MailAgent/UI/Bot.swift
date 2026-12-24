import Accelerate
import ImageIO
import JavaScriptCore
import UIKit

/// 形象的脚本，和 Mac 上是同一份（Avatar/avatar.js，由 frontend/scripts/ios-avatar/build.mjs 生成）。
/// 它算出每一刻画什么，BotView 照着画。没有形象在动时，计时器停着。
final class BotEngine: NSObject {
    static let shared = BotEngine()

    struct Options: Encodable { let look: BotLook, state: String, size: CGFloat, dark: Bool, paper: String, animated: Bool, calm: Bool }

    struct Choices: Decodable {
        struct Named: Decodable { let id: String, name: String }
        struct Preset: Decodable { let id: String, name: String, look: BotLook }
        struct Tone: Decodable {
            let id: String, name: String, light: String, dark: String
            var color: UIColor { Theme.rgb(UInt32(light.dropFirst(), radix: 16) ?? 0, UInt32(dark.dropFirst(), radix: 16) ?? 0) }
        }
        let styles: [Named], presets: [Preset], shapes: [Named], colors: [Tone], expressions: [Named], states: [Named]
    }

    private let script: JSValue
    private let views = NSMapTable<NSNumber, BotView>.strongToWeakObjects()
    private var link: CADisplayLink?, last = 0
    private(set) lazy var choices = try! JSONDecoder().decode(Choices.self, from: Data(script.forProperty("choices").toString().utf8))

    private override init() {
        let context = JSContext()!
        #if DEBUG
        context.exceptionHandler = { _, error in print("形象脚本出错：\(error?.toString() ?? "")") }
        #endif
        context.evaluateScript(try! String(contentsOf: Bundle.main.url(forResource: "avatar", withExtension: "js")!, encoding: .utf8))
        script = context.objectForKeyedSubscript("bloub")
        super.init()
    }

    private func call(_ name: String, _ arguments: Any...) -> JSValue? { script.invokeMethod(name, withArguments: arguments) }

    func next() -> Int { last += 1; return last }

    func set(_ id: Int, _ options: Options, for view: BotView) {
        views.setObject(view, forKey: id as NSNumber)
        set(id, options)
        run()
    }

    func blink(_ id: Int) {
        _ = call("blink", id)
        run()
    }

    private func run() {
        guard call("busy")?.toBool() == true else { return }
        if link == nil {
            let link = CADisplayLink(target: self, selector: #selector(tick))
            link.preferredFrameRateRange = .init(minimum: 24, maximum: 30, preferred: 30)
            link.add(to: .main, forMode: .common)
            self.link = link
        }
        link?.isPaused = false
    }

    private func set(_ id: Int, _ options: Options) { _ = call("set", id, String(decoding: try! JSONEncoder().encode(options), as: UTF8.self)) }
    func drop(_ id: Int) { _ = call("drop", id) }
    func draw(_ id: Int) -> Sketch? { Sketch(call("draw", id)?.toString()) }

    /// 静止的一帧，给设置行这类只收图片的地方。
    func still(_ options: Options) -> Sketch? {
        let id = next()
        set(id, options)
        defer { drop(id) }
        return draw(id)
    }

    func appearance(_ avatar: Identity.Record.Avatar?) -> (BotLook, UIImage?) {
        struct Appearance: Decodable { let look: BotLook, imageSrc: String? }
        let text = avatar.flatMap { try? JSONEncoder().encode($0) }.map { String(decoding: $0, as: UTF8.self) } ?? "null"
        guard let answer = call("appearance", text)?.toString(), let found = try? JSONDecoder().decode(Appearance.self, from: Data(answer.utf8)) else { return (BotLook(), nil) }
        let photo = found.imageSrc?.split(separator: ",").last.flatMap { Data(base64Encoded: String($0)) }.flatMap(UIImage.init)
        return (found.look, photo)
    }

    /// 给灰色贴图着色用的四张对照表：红、绿、蓝、透明度。
    func tint(_ hex: String, _ part: String) -> [[UInt8]] { (call("tint", hex, part)?.toArray() as? [[Int]] ?? []).map { $0.map(UInt8.init) } }

    @objc private func tick(_ link: CADisplayLink) {
        for id in call("tick", link.targetTimestamp * 1000)?.toArray() as? [Int] ?? [] { views.object(forKey: id as NSNumber)?.redraw() }
        if call("busy")?.toBool() != true { link.isPaused = true }
    }
}

/// 助手的形象。默认是 Mac 上选的那个样子；`side` 是身体的直径，光环和头顶的点会伸出去一点。
final class BotView: UIView {
    enum Pace {
        /// 一直不动，用在给人挑的格子里
        case still
        /// 忙着才动
        case working
        /// 忙着才动，闲着隔几秒眨一下眼，其余时间停住。用在常驻的小形象上
        case blinking
        /// 闲着也一直动，一页里只给一个
        case lively
    }

    var state = BotState.resting { didSet { if state != oldValue { update() } } }
    /// 指定样子，不跟着助手走
    var look: BotLook? { didSet { if look != oldValue { update() } } }
    private let side: CGFloat, paper: UIColor, pace: Pace
    private let art = BotCanvas(), photo = UIImageView(), dot = UIView()
    private let id = BotEngine.shared.next()
    private var nextBlink: Timer?

    /// - Parameter paper: 放在什么底色上，眼睛就是什么颜色。
    init(_ side: CGFloat, on paper: UIColor = Theme.canvas, pace: Pace = .working) {
        (self.side, self.paper, self.pace) = (side, paper, pace)
        super.init(frame: CGRect(x: 0, y: 0, width: side, height: side))
        size(side, side)
        isUserInteractionEnabled = false
        addSubview(art)
        photo.contentMode = .scaleAspectFill
        photo.clipsToBounds = true
        photo.layer.cornerRadius = side * 0.28
        photo.layer.cornerCurve = .continuous
        fill(photo)
        let d = max(6, side * 0.23).rounded()
        dot.frame = CGRect(x: side * 0.88 - d / 2 - 2, y: side * 0.12 - d / 2 - 2, width: d + 4, height: d + 4)
        dot.backgroundColor = Theme.accent
        dot.layer.cornerRadius = d / 2 + 2
        dot.layer.borderWidth = 2
        dot.alpha = 0
        addSubview(dot)
        NotificationCenter.default.addObserver(self, selector: #selector(update), name: Identity.changed, object: nil)
        NotificationCenter.default.addObserver(self, selector: #selector(update), name: UIAccessibility.reduceMotionStatusDidChangeNotification, object: nil)
        registerForTraitChanges([UITraitUserInterfaceStyle.self]) { (self: Self, _) in self.update() }
    }

    required init?(coder: NSCoder) { fatalError() }

    override func didMoveToWindow() { super.didMoveToWindow(); update() }

    private static func options(_ look: BotLook, _ state: BotState, _ side: CGFloat, _ paper: UIColor, _ traits: UITraitCollection, animated: Bool) -> BotEngine.Options {
        .init(look: look, state: state.rawValue, size: side, dark: traits.userInterfaceStyle == .dark, paper: paper.resolvedColor(with: traits).hex,
              animated: animated, calm: Theme.calm)
    }

    @objc private func update() {
        let engine = BotEngine.shared, image = look == nil ? Identity.shared.photo : nil
        nextBlink?.invalidate()
        guard window != nil else { return engine.drop(id) }
        dot.layer.borderColor = paper.resolvedColor(with: traitCollection).cgColor
        UIView.animate(withDuration: 0.2) { self.dot.alpha = self.state == .waiting ? 1 : 0 }
        photo.image = image
        art.isHidden = image != nil
        guard image == nil else { return engine.drop(id) }
        let isBusy = [.checking, .running, .drafting].contains(state)
        engine.set(id, Self.options(look ?? Identity.shared.look, state, side, paper, traitCollection, animated: pace == .lively || pace != .still && isBusy), for: self)
        redraw()
        // 做完、等你、卡住时的眼睛有别的意思，不眨
        if pace == .blinking, state == .resting, !Theme.calm { blinkLater() }
    }

    private func blinkLater() {
        nextBlink = .scheduledTimer(withTimeInterval: .random(in: 4...8), repeats: false) { [weak self] _ in
            MainActor.assumeIsolated {
                guard let self else { return }
                BotEngine.shared.blink(self.id)
                self.blinkLater()
            }
        }
        nextBlink?.tolerance = 1
    }

    func redraw() {
        guard let sketch = BotEngine.shared.draw(id) else { return }
        if art.frame != sketch.frame { art.frame = sketch.frame }
        art.sketch = sketch
    }

    /// 只收图片的地方用，深浅色各一版。`side` 是身体的直径，四周按最宽的章鱼和最高的水滴留了位置。
    static func image(_ side: CGFloat) -> UIImage {
        let asset = UIImageAsset(), format = UIGraphicsImageRendererFormat.default()
        let body = CGRect(x: (side * 0.1).rounded(.up), y: (side * 0.18).rounded(.up), width: side, height: side)
        for style in [UIUserInterfaceStyle.light, .dark] {
            // 不写明屏幕倍数，取回来的图片会按一倍算，尺寸变成两三倍
            let traits = UITraitCollection { $0.userInterfaceStyle = style; $0.displayScale = format.scale }
            let image = UIGraphicsImageRenderer(size: CGSize(width: body.maxX + body.minX, height: body.maxY + body.minY), format: format).image { renderer in
                if let photo = Identity.shared.photo {
                    UIBezierPath(roundedRect: body, cornerRadius: side * 0.28).addClip()
                    return photo.draw(in: body)
                }
                guard let sketch = BotEngine.shared.still(options(Identity.shared.look, .resting, side, Theme.canvas, traits, animated: false)) else { return }
                let c = renderer.cgContext, pixels = Int(sketch.frame.width * c.ctm.a)
                c.translateBy(x: body.minX + sketch.frame.minX, y: body.minY + sketch.frame.minY)
                sketch.draw(in: c, side: sketch.frame.width, pixels: pixels) { BotTextures.now($0, pixels) }
            }
            asset.register(image, with: traits)
        }
        return asset.image(with: .current).withRenderingMode(.alwaysOriginal)
    }
}

private final class AskButton: UIButton {
    override var isHighlighted: Bool {
        didSet { UIView.animate(springDuration: 0.2) { self.alpha = self.isHighlighted ? 0.6 : 1 } }
    }
}

/// 导航栏和工具栏上的「问助手」。头像是活的，助手忙的时候跟着换动作。
final class AskItem: UIBarButtonItem {
    private let bot = BotView(24, pace: .blinking)

    init(_ ask: @escaping (UIBarButtonItem) -> Void) {
        super.init()
        let button = AskButton(primaryAction: UIAction { [weak self] _ in self.map(ask) }).size(36, 36)
        button.addSubview(bot)
        NSLayoutConstraint.activate([bot.centerXAnchor.constraint(equalTo: button.centerXAnchor), bot.centerYAnchor.constraint(equalTo: button.centerYAnchor)])
        customView = button
        for name in [Assistant.changed, Identity.changed] { NotificationCenter.default.addObserver(self, selector: #selector(refresh), name: name, object: nil) }
        refresh()
    }

    required init?(coder: NSCoder) { fatalError() }

    @objc private func refresh() {
        let store = Assistant.shared
        bot.state = store.ambient
        customView?.accessibilityLabel = "问\(Identity.shared.name)"
        customView?.accessibilityValue = store.isRunning ? store.status : nil
    }
}

/// 画布。毛绒款的贴图没加载好时先画剪影，好了再画一次。
private final class BotCanvas: UIView {
    var sketch: Sketch? { didSet { setNeedsDisplay() } }

    init() {
        super.init(frame: .zero)
        isOpaque = false
        contentMode = .redraw
    }

    required init?(coder: NSCoder) { fatalError() }

    override func draw(_ rect: CGRect) {
        guard let sketch, let c = UIGraphicsGetCurrentContext() else { return }
        let pixels = Int(bounds.width * contentScaleFactor)
        guard sketch.textures.allSatisfy({ BotTextures.ready($0, pixels) != nil }) else {
            sketch.drawOutline(in: c, side: bounds.width)
            return BotTextures.load(sketch.textures, pixels) { [weak self] in self?.setNeedsDisplay() }
        }
        sketch.draw(in: c, side: bounds.width, pixels: pixels) { BotTextures.ready($0, pixels) }
    }
}

/// 毛绒款的贴图：按要用的大小缩好，灰色的再着上颜色。
/// 名字由脚本给出：「文件」或「文件 颜色 部位」。
private enum BotTextures {
    private static let cache = NSCache<NSString, UIImage>()
    private static var waiting: [String: [() -> Void]] = [:]

    private static func key(_ name: String, _ pixels: Int) -> String { "\(pixels) \(name)" }
    static func ready(_ name: String, _ pixels: Int) -> CGImage? { cache.object(forKey: key(name, pixels) as NSString)?.cgImage }

    static func now(_ name: String, _ pixels: Int) -> CGImage? {
        if let hit = ready(name, pixels) { return hit }
        let (file, tables) = recipe(name), image = make(file, tables, pixels)
        if let image { cache.setObject(image, forKey: key(name, pixels) as NSString) }
        return image?.cgImage
    }

    /// 在后台准备，全部好了再回来说一声。
    static func load(_ names: Set<String>, _ pixels: Int, done: @escaping () -> Void) {
        let batch = key(names.sorted().joined(separator: "+"), pixels)
        guard waiting[batch] == nil else { waiting[batch]?.append(done); return }
        waiting[batch] = [done]
        let missing = names.filter { ready($0, pixels) == nil }.map { ($0, recipe($0)) }
        Task {
            var isWhole = true
            for (name, (file, tables)) in missing {
                if let image = await draw(file, tables, pixels) { cache.setObject(image, forKey: key(name, pixels) as NSString) } else { isWhole = false }
            }
            let calls = waiting.removeValue(forKey: batch) ?? []
            if isWhole { calls.forEach { $0() } }
        }
    }

    private static func recipe(_ name: String) -> (String, [[UInt8]]) {
        let parts = name.split(separator: " ").map(String.init)
        return (parts[0], parts.count == 3 ? BotEngine.shared.tint(parts[1], parts[2]) : [])
    }

    @concurrent nonisolated private static func draw(_ file: String, _ tables: [[UInt8]], _ pixels: Int) async -> UIImage? { make(file, tables, pixels) }

    nonisolated private static func make(_ file: String, _ tables: [[UInt8]], _ pixels: Int) -> UIImage? {
        let options: [CFString: Any] = [kCGImageSourceCreateThumbnailFromImageAlways: true, kCGImageSourceThumbnailMaxPixelSize: pixels]
        guard let url = Bundle.main.url(forResource: file, withExtension: nil), let source = CGImageSourceCreateWithURL(url as CFURL, nil),
              let image = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary) else { return nil }
        guard tables.count == 4 else { return UIImage(cgImage: image) }
        // 着色要在没有乘过透明度的颜色上做，否则绒毛边缘会发黑
        guard let format = vImage_CGImageFormat(bitsPerComponent: 8, bitsPerPixel: 32, colorSpace: CGColorSpace(name: CGColorSpace.sRGB)!,
                                                bitmapInfo: CGBitmapInfo(rawValue: CGImageAlphaInfo.last.rawValue)),
              var buffer = try? vImage_Buffer(cgImage: image, format: format) else { return nil }
        defer { buffer.free() }
        vImageTableLookUp_ARGB8888(&buffer, &buffer, tables[0], tables[1], tables[2], tables[3], vImage_Flags(kvImageNoFlags))
        return (try? buffer.createCGImage(format: format)).map { UIImage(cgImage: $0) }
    }
}

private extension UIColor {
    var hex: String {
        var (r, g, b): (CGFloat, CGFloat, CGFloat) = (0, 0, 0)
        getRed(&r, green: &g, blue: &b, alpha: nil)
        return String(format: "#%02x%02x%02x", Int((r * 255).rounded()), Int((g * 255).rounded()), Int((b * 255).rounded()))
    }
}
