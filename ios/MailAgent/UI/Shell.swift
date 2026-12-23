import UIKit

/// 最外层：前面是标签页，后面是从左边露出来的抽屉。
final class ShellController: UIViewController, UIGestureRecognizerDelegate {
    let root = RootController()
    private lazy var drawer = DrawerController()
    private let front = UIView(), shade = UIControl(), pan = UIPanGestureRecognizer()
    private var motion: UIViewPropertyAnimator?
    private var start: CGFloat = 0
    private var talk = false
    private(set) var isOpen = false

    private var width: CGFloat { min(320, view.bounds.width * 0.82) }

    /// 前面那一页往右让开了多少。抽屉跟着慢一点移动。
    private var shift: CGFloat = 0 {
        didSet {
            front.transform = CGAffineTransform(translationX: shift, y: 0)
            let part = min(1, shift / width)
            shade.alpha = part
            drawer.view.transform = CGAffineTransform(translationX: (part - 1) * 48, y: 0)
        }
    }

    init(_ place: Place? = nil) {
        super.init(nibName: nil, bundle: nil)
        guard let place else { return }
        root.restore(place)
        talk = place.talk?.isOpen ?? false
    }

    required init?(coder: NSCoder) { fatalError() }

    override var childForStatusBarStyle: UIViewController? { root }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = Theme.back
        addChild(drawer)
        view.addSubview(drawer.view)
        drawer.didMove(toParent: self)
        drawer.view.isHidden = true

        view.addSubview(front)
        front.layer.cornerCurve = .continuous
        addChild(root)
        root.view.frame = front.bounds
        root.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        front.addSubview(root.view)
        root.didMove(toParent: self)
        shade.frame = front.bounds
        shade.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        shade.backgroundColor = Theme.shade
        shade.isHidden = true
        shade.isAccessibilityElement = true
        shade.accessibilityLabel = "关闭菜单"
        shade.accessibilityTraits = .button
        shade.addAction(UIAction { [weak self] _ in self?.close() }, for: .touchUpInside)
        front.addSubview(shade)

        pan.addTarget(self, action: #selector(drag))
        pan.maximumNumberOfTouches = 1
        pan.delegate = self
        view.addGestureRecognizer(pan)
    }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        front.bounds = view.bounds
        front.center = CGPoint(x: view.bounds.midX, y: view.bounds.midY)
        drawer.view.bounds = CGRect(x: 0, y: 0, width: width, height: view.bounds.height)
        drawer.view.center = CGPoint(x: width / 2, y: view.bounds.midY)
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        if talk { talk = false; root.ask(animated: false) }
    }

    // MARK: 打开和关上

    func open() {
        reveal()
        settle(true)
    }

    func close(animated: Bool = true) {
        if animated { return settle(false) }
        motion?.stopAnimation(true)
        isOpen = false
        shift = 0
        settled()
    }

    /// 从抽屉里打开一页。先在前面换好，再滑回来，看到的就是那一页。
    func show(_ page: UIViewController) {
        guard let nav = root.selectedViewController as? UINavigationController else { return }
        nav.setViewControllers([nav.viewControllers[0], page], animated: false)
        close()
    }

    private func reveal() {
        view.endEditing(true)
        guard drawer.view.isHidden else { return }
        drawer.view.isHidden = false
        drawer.refresh()
        shade.isHidden = false
        front.clipsToBounds = true
        front.layer.cornerRadius = 40
        front.layer.borderWidth = traitCollection.userInterfaceStyle == .dark ? 1 / traitCollection.displayScale : 0
        front.layer.borderColor = Theme.line.resolvedColor(with: traitCollection).cgColor
    }

    private func settle(_ open: Bool, _ speed: CGFloat = 0) {
        motion?.stopAnimation(true)
        isOpen = open
        let target = open ? width : 0, gap = target - shift
        if Theme.calm {
            UIView.transition(with: view, duration: 0.2, options: [.transitionCrossDissolve, .allowUserInteraction]) { self.shift = target } completion: { _ in self.settled() }
            return
        }
        // 接上手指的速度。关上时不能冲过头，否则右边会露出一条缝
        let carried = abs(gap) < 1 ? 0 : max(0, min(speed / gap, open ? 30 : 16))
        let motion = Theme.spring(0.35, damping: open && carried > 1 ? 0.85 : 1, velocity: CGVector(dx: carried, dy: 0))
        motion.addAnimations { self.shift = target }
        motion.addCompletion { if $0 == .end { self.settled() } }
        motion.startAnimation()
        self.motion = motion
    }

    private func settled() {
        motion = nil
        root.view.accessibilityElementsHidden = isOpen
        if !isOpen {
            drawer.view.isHidden = true
            shade.isHidden = true
            front.clipsToBounds = false
            front.layer.cornerRadius = 0
            front.layer.borderWidth = 0
        }
        UIAccessibility.post(notification: .screenChanged, argument: isOpen ? drawer.view : nil)
    }

    // MARK: 手势

    /// 关着时只有停在标签的第一页、从左边缘往右拖才打开。里面的页面左边缘留给返回。
    private var canOpen: Bool {
        guard presentedViewController == nil, let nav = root.selectedViewController as? UINavigationController else { return false }
        return nav.viewControllers.count == 1 && nav.topViewController is PageController
    }

    func gestureRecognizer(_ gesture: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
        isOpen || motion != nil || (canOpen && touch.location(in: view).x < 28)
    }

    func gestureRecognizerShouldBegin(_ gesture: UIGestureRecognizer) -> Bool {
        let speed = pan.velocity(in: view)
        return abs(speed.x) > abs(speed.y) && (isOpen || motion != nil || speed.x > 0)
    }

    /// 列表的滚动、左滑归档先让一让，确定不是在拖抽屉再开始。
    func gestureRecognizer(_ gesture: UIGestureRecognizer, shouldBeRequiredToFailBy other: UIGestureRecognizer) -> Bool { other is UIPanGestureRecognizer }

    @objc private func drag() {
        switch pan.state {
        case .began:
            // 滑到一半也能抓住：停在眼前的位置，从那里接着拖
            motion?.stopAnimation(true)
            motion = nil
            reveal()
            shift = front.transform.tx
            start = shift
            pan.setTranslation(.zero, in: view)
        case .changed:
            let x = start + pan.translation(in: view).x, over = x - width, whole = view.bounds.width
            shift = over > 0 ? width + over * whole * 0.55 / (whole + 0.55 * over) : max(0, x)
        case .ended, .cancelled, .failed:
            let speed = pan.velocity(in: view).x
            // 按松手的速度推算会停在哪，离哪边近就去哪边
            let end = shift + speed / 1000 * 0.998 / (1 - 0.998)
            settle(pan.state == .ended ? end > width / 2 : isOpen, speed)
        default: break
        }
    }
}
