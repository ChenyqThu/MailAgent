import UIKit

/// 事项和任务的改动。勾掉一条先在手机上变，过了能撤销的几秒再写回 Mac。
@MainActor
enum TaskBook {
    static let changed = Notification.Name("TaskBook.changed")
    /// 手机上改过、Mac 给的列表里还是旧样子的
    private static var edits: [Int: String] = [:]

    static func apply(_ tasks: [MatterTask]) -> [MatterTask] {
        tasks.map { task in
            var task = task
            if let status = edits[task.id], status != task.status {
                task.status = status
                task.completed_at = status == "done" ? Date.now.timeIntervalSince1970 * 1000 : nil
            }
            return task
        }
    }

    static func toggle(_ task: MatterTask, in matter: String) {
        let next = task.status == "done" ? "open" : "done", id = task.id
        let set = { (status: String?) in
            edits[id] = status
            NotificationCenter.default.post(name: changed, object: nil)
        }
        set(next)
        UINotificationFeedbackGenerator().notificationOccurred(.success)
        Undo.shared.offer(next == "done" ? "做完了「\(task.title)」" : "改回没做完", commit: {
            do {
                try await write(matter, "/items/\(id)", ["status": next, "completed_at": next == "done" ? Int(Date.now.timeIntervalSince1970 * 1000) : NSNull()], method: "PATCH")
                // 等各页重新取到新的列表，再放下手机上的这份
                NotificationCenter.default.post(name: changed, object: nil, userInfo: ["saved": true])
                try? await Task.sleep(for: .seconds(8))
                if edits[id] == next { edits[id] = nil }
            } catch {
                set(nil)
                Undo.shared.tell("没有改成：\(error.localizedDescription)")
            }
        }, undo: { set(nil) })
    }

    /// 写之前先取事项当前的版本号；正好有别人也在改，就取新的再写一次。
    static func write(_ matter: String, _ path: String, _ fields: [String: Any], method: String = "POST") async throws {
        let base = "/api/matters/\(matter.segment)"
        for isLast in [false, true] {
            let now: MatterDetail = try await API.shared.get(base)
            do { return try await API.shared.mutate(base + path, fields, method: method, version: now.matter.version) } catch API.Failure.server(code: "E_VERSION_CONFLICT", _) where !isLast {}
        }
    }
}
