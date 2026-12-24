import UIKit

/// 助手在做什么。形象照着它换动作，和 Mac 上是同一张表。
enum BotState: String { case resting, checking, running, drafting, waiting, done, stuck, error }

/// 形象的样子。缺画法就是扁平，缺表情就是平静。
nonisolated struct BotLook: Codable, Hashable, Sendable {
    var shape = "circle", color = "orange"
    var style: String?, expression: String?
}

/// 助手的名字和形象。存在 Mac 上，手机和 Mac 改的是同一份。
@MainActor
final class Identity {
    nonisolated struct Record: Codable, Equatable, Sendable {
        /// `bot` 有形状和颜色，`image` 有图片。
        struct Avatar: Codable, Equatable, Sendable {
            var type: String
            var shape: String?, color: String?, style: String?, expression: String?
            var data: String?
        }
        var name: String?, avatar: Avatar?

        var body: [String: Any] {
            let avatar = avatar.flatMap { try? JSONSerialization.jsonObject(with: JSONEncoder().encode($0)) }
            return ["name": name ?? NSNull(), "avatar": avatar ?? NSNull()]
        }
    }

    static let shared = Identity()
    static let changed = Notification.Name("Identity.changed")
    private static let path = "/api/agent/assistant-identity", key = "identity"

    private(set) var record = Record()
    private(set) var look = BotLook()
    /// 在 Mac 上传了图片当头像
    private(set) var photo: UIImage?
    /// Mac 上的版本较旧时不给手机这一项，只用默认形象，也不能改
    private(set) var canEdit = false
    var name: String { record.name ?? "助手" }

    private var saved = Record(), job: Task<Void, Never>?
    /// 换连接时加一，旧请求据此知道自己已经过时
    private var era = 0

    private init() {
        for name in [UIApplication.willEnterForegroundNotification, Link.restored] {
            NotificationCenter.default.addObserver(self, selector: #selector(load), name: name, object: nil)
        }
    }

    /// 换了连接。先用手机上留的那份，免得打开时先闪一下默认形象。
    func start() {
        reset(API.shared.isDemo ? nil : UserDefaults.standard.data(forKey: Self.key).flatMap { try? JSONDecoder().decode(Record.self, from: $0) })
        load()
    }

    func forget() {
        UserDefaults.standard.removeObject(forKey: Self.key)
        reset(nil)
    }

    private func reset(_ record: Record?) {
        era += 1
        job?.cancel()
        (job, canEdit, saved) = (nil, false, record ?? Record())
        adopt(saved)
    }

    @objc func load() {
        let mine = era
        Task {
            do {
                let fresh: Record = try await API.shared.get(Self.path)
                // 正在存的时候，以手机上刚选的为准
                guard era == mine, job == nil else { return }
                canEdit = true
                keep(fresh)
                adopt(fresh)
            } catch API.Failure.server {
                if era == mine { canEdit = false }
            } catch {}
        }
    }

    /// 马上换上，再存到 Mac。连着选几次时只存最后一次；没存成就恢复原样。
    func save(_ change: (inout Record) -> Void) {
        var next = record
        change(&next)
        guard next != record else { return }
        adopt(next)
        guard job == nil else { return }
        let mine = era
        job = Task {
            while era == mine, record != saved {
                let sent = record
                do {
                    let stored: Record = try await API.shared.put(Self.path, sent.body)
                    guard era == mine else { return }
                    keep(stored)
                    if record == sent { adopt(stored) }
                } catch {
                    guard era == mine else { return }
                    adopt(saved)
                    Undo.shared.tell("没有存成：\(error.localizedDescription)")
                }
            }
            if era == mine { job = nil }
        }
    }

    private func keep(_ record: Record) {
        saved = record
        guard !API.shared.isDemo else { return }
        var light = record
        // 上传的图片可能有几百 KB，不放进偏好设置
        if light.avatar?.data != nil { light.avatar = nil }
        UserDefaults.standard.set(try? JSONEncoder().encode(light), forKey: Self.key)
    }

    private func adopt(_ next: Record) {
        record = next
        (look, photo) = BotEngine.shared.appearance(next.avatar)
        NotificationCenter.default.post(name: Self.changed, object: nil)
    }
}
