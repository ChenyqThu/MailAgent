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
