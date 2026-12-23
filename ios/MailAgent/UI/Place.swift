import UIKit

/// 能记住、下次还能打开的页面。
protocol Placed: UIViewController { var place: Place.Page { get } }

/// 离开时停在哪。系统收掉 App 以后再打开，按它回到原处。
nonisolated struct Place: Codable {
    enum Page: Codable {
        case mail(Int, thread: String?, subject: String), chat(String, name: String), matter(String, title: String), matters, tasks, history
    }

    struct Talk: Codable {
        let session: Int, title: String?, context: Assistant.Context?
        let isOpen: Bool, isRunning: Bool
    }

    let tab: String, pages: [Page], talk: Talk?
    var owner = "", date = Date.now

    // MARK: 存取

    /// 隔了这么久再打开，就当作重新开始，从「今日」看起。
    private static let limit: TimeInterval = 8 * 3600
    private static let file = URL.cachesDirectory.appending(path: "place")

    /// 换了一台 Mac，上次的位置就没有意义了。示例不记。
    @MainActor private static var owner: String? {
        switch API.shared.mode {
        case .mac(let pairing): pairing.mac
        case .live(let host, _): host
        case .demo: nil
        }
    }

    @MainActor static func load() -> Place? {
        guard let owner, let data = try? Data(contentsOf: file), let place = try? JSONDecoder().decode(Place.self, from: data) else { return nil }
        return place.owner == owner && place.date.timeIntervalSinceNow > -limit ? place : nil
    }

    @MainActor func save() {
        guard let owner = Self.owner else { return }
        var place = self
        place.owner = owner
        try? JSONEncoder().encode(place).write(to: Self.file, options: [.atomic, .completeFileProtection])
    }

    static func forget() { try? FileManager.default.removeItem(at: file) }
}

extension Place.Page {
    func open() -> UIViewController {
        let page: UIViewController
        switch self {
        case .mail(let id, let thread, let subject): page = ThreadController(id: id, thread: thread, subject: subject); page.hidesBottomBarWhenPushed = true
        case .chat(let id, let name): page = ChatController(id: id, name: name); page.hidesBottomBarWhenPushed = true
        case .matter(let id, let title): page = MatterController(id, title)
        case .matters: page = MattersController()
        case .tasks: page = TasksController()
        case .history: page = HistoryController()
        }
        return page
    }
}
