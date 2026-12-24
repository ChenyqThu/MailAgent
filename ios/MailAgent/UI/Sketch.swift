import UIKit

/// 照着形象脚本给出的图形画。写法和网页的 SVG 一样，只认它用到的那几种：
/// 分组、路径、圆、圆角矩形、贴图、遮罩和渐变描边。
struct Sketch {
    /// 画布的边长，中心是原点
    private static let span: CGFloat = 316, area = CGRect(x: -span / 2, y: -span / 2, width: span, height: span)

    /// 画布相对形象方框的位置，光环和头顶的点会伸出方框
    let frame: CGRect
    /// 要用到的贴图
    private(set) var textures: Set<String> = []
    private let parts: [Any], outline: CGPath?, ink: CGColor?
    private var named: [String: [Any]] = [:]

    init?(_ json: String?) {
        guard let json, let whole = try? JSONSerialization.jsonObject(with: Data(json.utf8)) as? [String: Any],
              let box = whole["frame"] as? [Double], let parts = whole["parts"] as? [Any] else { return nil }
        frame = CGRect(x: box[0], y: box[1], width: box[2], height: box[3])
        self.parts = parts
        outline = (whole["outline"] as? String).map(Self.path)
        ink = (whole["ink"] as? String).map(Self.color)
        parts.forEach { index($0) }
    }

    private mutating func index(_ node: Any) {
        guard let node = node as? [Any], let attributes = node[1] as? [String: Any], let kids = node[2] as? [Any] else { return }
        if let id = attributes["id"] as? String { named[id] = node }
        if let file = attributes["href"] as? String { textures.insert(file) }
        kids.forEach { index($0) }
    }

    /// - Parameter side: 画布在屏幕上的边长。`texture` 返回空时这张图不画。
    func draw(in c: CGContext, side: CGFloat, pixels: Int, _ texture: (String) -> CGImage?) {
        c.saveGState()
        c.scaleBy(x: side / Self.span, y: side / Self.span)
        c.translateBy(x: Self.span / 2, y: Self.span / 2)
        c.interpolationQuality = .high
        parts.forEach { paint($0, c, pixels, texture) }
        c.restoreGState()
    }

    /// 贴图还没准备好时，先画同色的剪影。
    func drawOutline(in c: CGContext, side: CGFloat) {
        guard let outline, let ink else { return }
        c.saveGState()
        c.scaleBy(x: side / Self.span, y: side / Self.span)
        c.translateBy(x: Self.span / 2, y: Self.span / 2)
        c.addPath(outline)
        c.setFillColor(ink)
        c.fillPath()
        c.restoreGState()
    }

    private func paint(_ node: Any, _ c: CGContext, _ pixels: Int, _ texture: (String) -> CGImage?) {
        guard let node = node as? [Any], let tag = node[0] as? String, let a = node[1] as? [String: Any], let kids = node[2] as? [Any],
              !["defs", "mask", "linearGradient"].contains(tag), a["visibility"] as? String != "hidden" else { return }
        func n(_ key: String, _ other: CGFloat = 0) -> CGFloat { Self.number(a[key]) ?? other }
        c.saveGState()
        defer { c.restoreGState() }
        if let text = a["transform"] as? String { c.concatenate(Self.transform(text)) }
        let style = a["style"] as? [String: String] ?? [:], alpha = n("opacity", 1)
        let box = CGRect(x: n("x"), y: n("y"), width: n("width"), height: n("height"))
        switch tag {
        case "g":
            if let mask = reference(a["mask"]), let image = shadow(mask, pixels) { c.clip(to: Self.area, mask: image) }
            let isLayer = alpha < 1 || style["isolation"] != nil
            if isLayer { c.setAlpha(alpha); c.beginTransparencyLayer(auxiliaryInfo: nil) }
            kids.forEach { paint($0, c, pixels, texture) }
            if isLayer { c.endTransparencyLayer() }
        case "svg":
            let view = (a["viewBox"] as? String ?? "").split(separator: " ").compactMap { Double($0) }
            guard view.count == 4, view[2] > 0, view[3] > 0 else { return }
            c.clip(to: box)
            // 眼睛的贴图切成几片拼起来，接缝处要相加才看不出来
            if style["mixBlendMode"] == "plus-lighter" { c.setBlendMode(.plusLighter) }
            c.translateBy(x: box.minX, y: box.minY)
            c.scaleBy(x: box.width / view[2], y: box.height / view[3])
            c.translateBy(x: -view[0], y: -view[1])
            kids.forEach { paint($0, c, pixels, texture) }
        case "image":
            guard let image = (a["href"] as? String).flatMap(texture) else { return }
            c.setAlpha(alpha)
            c.translateBy(x: box.minX, y: box.maxY)
            c.scaleBy(x: 1, y: -1)
            c.draw(image, in: CGRect(origin: .zero, size: box.size))
        default:
            let shape: CGPath
            switch tag {
            case "path": shape = Self.path(a["d"] as? String ?? "")
            case "circle": shape = CGPath(ellipseIn: CGRect(x: n("cx"), y: n("cy"), width: 0, height: 0).insetBy(dx: -n("r"), dy: -n("r")), transform: nil)
            case "rect":
                let r = min(n("rx"), box.width / 2, box.height / 2)
                shape = CGPath(roundedRect: box, cornerWidth: r, cornerHeight: r, transform: nil)
            default: return
            }
            c.setAlpha(alpha * n("fillOpacity", 1))
            if let fill = a["fill"] as? String, fill != "none" {
                c.addPath(shape)
                c.setFillColor(Self.color(fill))
                c.fillPath()
            }
            guard let stroke = a["stroke"] as? String else { return }
            c.addPath(shape)
            c.setLineWidth(n("strokeWidth", 1))
            c.setLineCap(.round)
            c.setLineJoin(.round)
            if let gradient = reference(stroke) { sweep(gradient, c) } else { c.setStrokeColor(Self.color(stroke)); c.strokePath() }
        }
    }

    private func reference(_ value: Any?) -> [Any]? {
        guard let text = value as? String, text.hasPrefix("url(#") else { return nil }
        return named[String(text.dropFirst(5).dropLast())]
    }

    /// 遮罩：白的地方留下，黑的地方挖掉。
    private func shadow(_ node: [Any], _ pixels: Int) -> CGImage? {
        guard let c = CGContext(data: nil, width: pixels, height: pixels, bitsPerComponent: 8, bytesPerRow: 0,
                                space: CGColorSpaceCreateDeviceGray(), bitmapInfo: CGImageAlphaInfo.none.rawValue) else { return nil }
        c.scaleBy(x: CGFloat(pixels) / Self.span, y: CGFloat(pixels) / Self.span)
        c.translateBy(x: Self.span / 2, y: Self.span / 2)
        (node[2] as? [Any])?.forEach { paint($0, c, pixels) { _ in nil } }
        return c.makeImage()
    }

    /// 用渐变描当前路径。
    private func sweep(_ node: [Any], _ c: CGContext) {
        guard let a = node[1] as? [String: Any], let kids = node[2] as? [[Any]] else { return }
        let stops = kids.compactMap { $0[1] as? [String: Any] }
        let colors = stops.map { Self.color($0["stopColor"] as? String ?? "") }, places = stops.map { Self.number($0["offset"]) ?? 0 }
        guard let gradient = CGGradient(colorsSpace: CGColorSpace(name: CGColorSpace.sRGB), colors: colors as CFArray, locations: places) else { return }
        c.replacePathWithStrokedPath()
        c.clip()
        c.drawLinearGradient(gradient, start: CGPoint(x: Self.number(a["x1"]) ?? 0, y: Self.number(a["y1"]) ?? 0),
                             end: CGPoint(x: Self.number(a["x2"]) ?? 0, y: Self.number(a["y2"]) ?? 0), options: [.drawsBeforeStartLocation, .drawsAfterEndLocation])
    }

    // MARK: 读写法

    private static func number(_ value: Any?) -> CGFloat? {
        (value as? NSNumber).map { CGFloat($0.doubleValue) } ?? (value as? String).flatMap(Double.init).map { CGFloat($0) }
    }

    private static var colors: [String: CGColor] = [:]

    private static func color(_ hex: String) -> CGColor {
        if let hit = colors[hex] { return hit }
        var digits = hex.dropFirst()
        if digits.count == 3 { digits = Substring(digits.flatMap { [$0, $0] }) }
        let v = UInt32(digits, radix: 16) ?? 0
        let color = Theme.rgb(v, v).cgColor
        colors[hex] = color
        return color
    }

    /// 依次读出字母，数字由 `next` 往后取。
    private static func scan(_ text: String, _ step: (Character, _ next: () -> CGFloat) -> Void) {
        text.withCString { start in
            var p = UnsafeMutablePointer(mutating: start)
            func next() -> CGFloat {
                while p.pointee == 32 || p.pointee == 44 { p += 1 }
                var end: UnsafeMutablePointer<CChar>?
                let value = strtod(p, &end)
                p = end!
                return value
            }
            while p.pointee != 0 {
                let letter = Character(UnicodeScalar(UInt8(bitPattern: p.pointee)))
                p += 1
                if letter.isLetter { step(letter, next) }
            }
        }
    }

    static func path(_ text: String) -> CGPath {
        let path = CGMutablePath()
        scan(text) { letter, next in
            func point() -> CGPoint { let x = next(); return CGPoint(x: x, y: next()) }
            switch letter {
            case "M": path.move(to: point())
            case "L": path.addLine(to: point())
            case "H": path.addLine(to: CGPoint(x: next(), y: path.currentPoint.y))
            case "V": path.addLine(to: CGPoint(x: path.currentPoint.x, y: next()))
            case "Q": let control = point(); path.addQuadCurve(to: point(), control: control)
            case "C": let a = point(), b = point(); path.addCurve(to: point(), control1: a, control2: b)
            case "A":
                let rx = next(), ry = next(), tilt = next() * .pi / 180, large = next() != 0, sweep = next() != 0
                arc(path, rx, ry, tilt, large, sweep, to: point())
            case "Z": path.closeSubpath()
            default: break
            }
        }
        return path
    }

    /// 网页的椭圆弧只给两个端点，先算出圆心和起止角度再画。
    private static func arc(_ path: CGMutablePath, _ width: CGFloat, _ height: CGFloat, _ tilt: CGFloat, _ large: Bool, _ sweep: Bool, to end: CGPoint) {
        let start = path.currentPoint
        guard start != end, width > 0, height > 0 else { return path.addLine(to: end) }
        let c = cos(tilt), s = sin(tilt), dx = (start.x - end.x) / 2, dy = (start.y - end.y) / 2
        let x = c * dx + s * dy, y = c * dy - s * dx
        let grow = max(1, hypot(x / width, y / height)), rx = width * grow, ry = height * grow
        let gap = pow(rx * y, 2) + pow(ry * x, 2)
        let k = (large == sweep ? -1 : 1) * sqrt(max(0, pow(rx * ry, 2) - gap) / gap)
        let ux = k * rx * y / ry, uy = -k * ry * x / rx
        let place = CGAffineTransform(a: c * rx, b: s * rx, c: -s * ry, d: c * ry,
                                      tx: c * ux - s * uy + (start.x + end.x) / 2, ty: s * ux + c * uy + (start.y + end.y) / 2)
        path.addArc(center: .zero, radius: 1, startAngle: atan2((y - uy) / ry, (x - ux) / rx), endAngle: atan2((-y - uy) / ry, (-x - ux) / rx),
                    clockwise: !sweep, transform: place)
    }

    /// `translate(1,2) scale(0.5)` 这样的一串，左边的在外层。
    private static func transform(_ text: String) -> CGAffineTransform {
        text.split(separator: ")").reduce(.identity) { whole, piece in
            let parts = piece.split(separator: "("), v = parts.last?.split { $0 == "," || $0 == " " }.compactMap { Double($0) } ?? []
            guard parts.count == 2, let first = v.first else { return whole }
            let step: CGAffineTransform = switch parts[0].trimmingCharacters(in: .whitespaces) {
            case "matrix" where v.count == 6: .init(a: v[0], b: v[1], c: v[2], d: v[3], tx: v[4], ty: v[5])
            case "translate": .init(translationX: first, y: v.count > 1 ? v[1] : 0)
            case "scale": .init(scaleX: first, y: v.count > 1 ? v[1] : first)
            case "rotate": .init(rotationAngle: first * .pi / 180)
            default: .identity
            }
            return step.concatenating(whole)
        }
    }
}
