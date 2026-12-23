import QuickLook
import UIKit
import WebKit

/// 一个邮件会话。整个会话是一张网页，每封信的样式互相隔离，邮件里的脚本一律不运行。
final class ThreadController: UIViewController, WKNavigationDelegate, WKURLSchemeHandler, QLPreviewControllerDataSource {
    private let id: Int, thread: String?, subject: String
    private var web: WKWebView!
    private var mails: [Mail] = [], files: [Int: Attachment] = [:]
    private var showImages = false, ready = false
    private var filled: [Int: String] = [:], digest: String?
    private var preview: URL?
    private var job: Task<Void, Never>?
    private var watch: NSKeyValueObservation?
    var onArchive: (() -> Void)?
    var onChange: (((inout Mail) -> Void) -> Void)?
    private static let world = WKContentWorld.world(name: "mailagent")

    init(id: Int, thread: String?, subject: String) {
        self.id = id
        self.thread = thread
        self.subject = subject
        super.init(nibName: nil, bundle: nil)
    }

    required init?(coder: NSCoder) { fatalError() }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = Theme.canvas
        navigationItem.largeTitleDisplayMode = .never
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        config.defaultWebpagePreferences.allowsContentJavaScript = false
        config.dataDetectorTypes = [.link, .phoneNumber]
        config.setURLSchemeHandler(self, forURLScheme: "ma-att")
        web = WKWebView(frame: view.bounds, configuration: config)
        web.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        web.isOpaque = false
        web.backgroundColor = .clear
        web.navigationDelegate = self
        web.isHidden = true
        view.addSubview(web)
        setContentScrollView(web.scrollView)
        contentUnavailableConfiguration = UIContentUnavailableConfiguration.loading()
        watch = web.scrollView.observe(\.contentOffset) { [weak self] scroll, _ in
            MainActor.assumeIsolated {
                let past = scroll.contentOffset.y + scroll.adjustedContentInset.top > 60
                if (self?.navigationItem.title != nil) != past { self?.navigationItem.title = past ? self?.subject : nil }
            }
        }
        load()
        // 邮件的颜色是按深浅色算好的，切换时重新算
        registerForTraitChanges([UITraitUserInterfaceStyle.self]) { (self: Self, _) in self.refill() }
    }

    override func viewWillAppear(_ animated: Bool) {
        super.viewWillAppear(animated)
        navigationController?.setToolbarHidden(false, animated: animated)
    }

    override func viewWillDisappear(_ animated: Bool) {
        super.viewWillDisappear(animated)
        if isMovingFromParent { navigationController?.setToolbarHidden(true, animated: animated); job?.cancel() }
    }

    private func buildToolbar() {
        guard let mail = mails.first(where: { $0.internal_id == id }) else { return }
        let archive = UIBarButtonItem(image: UIImage(systemName: "archivebox"), primaryAction: UIAction { [weak self] _ in self?.archive() })
        archive.accessibilityLabel = "归档"
        let flag = UIBarButtonItem(image: UIImage(systemName: mail.is_flagged ? "flag.fill" : "flag"), primaryAction: UIAction { [weak self] _ in self?.toggleFlag() })
        flag.accessibilityLabel = mail.is_flagged ? "取消标旗" : "标旗"
        let ask = UIBarButtonItem(image: BotView.image(26))
        ask.accessibilityLabel = "问助手"
        ask.primaryAction = UIAction(image: BotView.image(26)) { [weak self, weak ask] _ in
            guard let self else { return }
            let about = "用户正在手机上看这封邮件：internal_id=\(id)，主题「\(subject)」，发件人 \(mail.name)。需要正文时用工具读取。"
            (tabBarController as? RootController)?.ask(about: .init(name: subject, note: about, hints: ["理一下这件事的来龙去脉", "帮我起草一封回复"]), from: ask)
        }
        toolbarItems = mail.mailbox == "收件箱" ? [archive, .flexibleSpace(), flag, .flexibleSpace(), ask] : [flag, .flexibleSpace(), ask]
    }

    private func archive() {
        if let onArchive { onArchive() } else {
            let id = id
            Undo.shared.offer("已归档", commit: {
                do { let _: Ignored = try await API.shared.post("/api/email/\(id)/archive") } catch { Undo.shared.tell("没有归档成功：\(error.localizedDescription)") }
            }, undo: {})
        }
        navigationController?.popViewController(animated: true)
    }

    private func toggleFlag() {
        guard let i = mails.firstIndex(where: { $0.internal_id == id }) else { return }
        change(i, "isFlagged", !mails[i].is_flagged) { $0.is_flagged.toggle() }
    }

    private func change(_ i: Int, _ field: String, _ value: Bool, _ edit: @escaping (inout Mail) -> Void) {
        let target = mails[i].internal_id
        edit(&mails[i])
        if target == id { onChange?(edit) }
        buildToolbar()
        Task {
            do { let _: Ignored = try await API.shared.post("/api/email/\(target)/flag", [field: value]) } catch {
                if let i = mails.firstIndex(where: { $0.internal_id == target }) { edit(&mails[i]); if target == id { onChange?(edit) }; buildToolbar() }
                Undo.shared.tell("没有改成：\(error.localizedDescription)")
            }
        }
    }

    // MARK: 内容

    private func load() {
        job = Task { [weak self] in
            guard let self else { return }
            do {
                if let thread, !thread.isEmpty {
                    mails = try await API.shared.get("/api/email/thread/\(thread.segment)")
                }
                if !mails.contains(where: { $0.internal_id == self.id }) {
                    mails += try await API.shared.get("/api/email/list-enriched", ["internalIds": "\(id)"]) as [Mail]
                }
            } catch {
                guard !Task.isCancelled else { return }
                var config = UIContentUnavailableConfiguration.empty()
                config.text = "打不开这封邮件"
                config.secondaryText = error.localizedDescription
                config.button = .gray()
                config.button.title = "再试一次"
                config.buttonProperties.primaryAction = UIAction { [weak self] _ in self?.load() }
                contentUnavailableConfiguration = config
                return
            }
            buildToolbar()
            render()
            // 先取正在看的这封，其余的随后补上，同时最多三封
            await fetch(id)
            await summary()
            if let i = mails.firstIndex(where: { $0.internal_id == self.id }), !mails[i].is_read { change(i, "isRead", true) { $0.is_read.toggle() } }
            let rest = mails.map(\.internal_id).filter { $0 != self.id }.reversed()
            await withTaskGroup(of: Void.self) { group in
                for (n, mail) in rest.enumerated() {
                    if n >= 3 { await group.next() }
                    group.addTask { await self.fetch(mail) }
                }
            }
        }
    }

    private func fetch(_ mail: Int) async {
        async let detail: MailDetail? = try? await API.shared.get("/api/email/\(mail)", ["include": "attachments"])
        do {
            let body: MailBody = try await API.shared.get("/api/email/\(mail)/body", ["format": "html"])
            let attachments = (await detail)?.attachments ?? []
            attachments.forEach { files[$0.id] = $0 }
            let html = MailHTML.message(body.content ?? "", attachments, truncated: body.truncated ?? false)
            filled[mail] = html
            await put("b\(mail)", html)
        } catch where !Task.isCancelled {
            await put("b\(mail)", "<p class=\"tip\">没取到正文：\(MailHTML.escape(error.localizedDescription))</p>")
        } catch {}
    }

    private func summary() async {
        guard let map: [String: MailAI] = try? await API.shared.post("/api/email/ai-fields", ["internalIds": [id]]),
              let text = map["\(id)"]?.labels_raw?.ai_summary, !text.isEmpty else { return }
        digest = MailHTML.escape(text)
        await put("ai", digest!)
    }

    private func render() {
        ready = false
        web.loadHTMLString(MailHTML.page(subject, mails, open: id, images: showImages), baseURL: nil)
    }

    private func refill() {
        guard !filled.isEmpty else { return }
        render()
        Task {
            for (mail, html) in filled { await put("b\(mail)", html) }
            if let digest { await put("ai", digest) }
        }
    }

    /// 往页面里放一段内容。脚本跑在 App 自己的环境里，邮件碰不到。
    private func put(_ target: String, _ html: String) async {
        while !ready { try? await Task.sleep(for: .milliseconds(20)); if Task.isCancelled { return } }
        _ = try? await web.callAsyncJavaScript(MailHTML.put, arguments: ["id": target, "html": html], contentWorld: Self.world)
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        ready = true
        web.isHidden = false
        contentUnavailableConfiguration = nil
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
        guard action.navigationType == .linkActivated, let url = action.request.url else { return action.navigationType == .other ? .allow : .cancel }
        if url.scheme == "ma-att" { open(Int(url.lastPathComponent) ?? 0) }
        else if url.scheme == "ma-img" { showImages = true; refill() }
        else if ["http", "https", "mailto", "tel"].contains(url.scheme) { await UIApplication.shared.open(url) }
        return .cancel
    }

    private func open(_ file: Int) {
        guard let info = files[file] else { return }
        Undo.shared.tell("正在下载「\(info.filename)」")
        Task {
            do {
                let data = try await API.shared.file("/api/attachment/\(file)/download").data
                let folder = URL.temporaryDirectory.appending(path: "attachments/\(file)")
                try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
                let url = folder.appending(path: info.filename.replacingOccurrences(of: "/", with: "-"))
                try data.write(to: url, options: [.atomic, .completeFileProtection])
                preview = url
                let page = QLPreviewController()
                page.dataSource = self
                present(page, animated: true)
            } catch { Undo.shared.tell("没有下载成功：\(error.localizedDescription)") }
        }
    }

    func numberOfPreviewItems(in controller: QLPreviewController) -> Int { preview == nil ? 0 : 1 }
    func previewController(_ controller: QLPreviewController, previewItemAt index: Int) -> any QLPreviewItem { preview! as NSURL }

    // MARK: 正文里的内嵌图片

    private var serving: Set<ObjectIdentifier> = []

    func webView(_ webView: WKWebView, start task: any WKURLSchemeTask) {
        let key = ObjectIdentifier(task), url = task.request.url!
        serving.insert(key)
        Task {
            do {
                let (data, type) = try await API.shared.file("/api/attachment/\(url.lastPathComponent)/inline")
                guard serving.remove(key) != nil else { return }
                task.didReceive(URLResponse(url: url, mimeType: type ?? "image/png", expectedContentLength: data.count, textEncodingName: nil))
                task.didReceive(data)
                task.didFinish()
            } catch { if serving.remove(key) != nil { task.didFailWithError(error) } }
        }
    }

    func webView(_ webView: WKWebView, stop task: any WKURLSchemeTask) { serving.remove(ObjectIdentifier(task)) }
}

/// 把邮件拼成一张网页。
enum MailHTML {
    static func escape(_ text: String) -> String {
        text.replacing("&", with: "&amp;").replacing("<", with: "&lt;").replacing(">", with: "&gt;").replacing("\"", with: "&quot;")
    }

    static func page(_ subject: String, _ mails: [Mail], open: Int, images: Bool) -> String {
        // 默认不加载远程图片，发件人就不知道邮件被打开过
        let policy = "default-src 'none'; style-src 'unsafe-inline'; img-src ma-att: data:\(images ? " https: http:" : "")"
        let rows = mails.map { mail in
            let me = mail.mailbox == "发件箱"
            return """
            <details \(mail.internal_id == open ? "open" : "") class="m"><summary><b>\(escape(me ? "我" : mail.name))</b><time>\(Dates.short(mail.date))</time><span class="s">\(escape(mail.snippet ?? ""))</span></summary>
            <div id="b\(mail.internal_id)"><p class="tip">正在读取…</p></div></details>
            """
        }.joined()
        return """
        <!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=4">
        <meta http-equiv="Content-Security-Policy" content="\(policy)"><style>\(style)</style></head>
        <body><h1>\(escape(subject.isEmpty ? "（没有主题）" : subject))</h1><div id="ai"></div>\(rows)</body></html>
        """
    }

    static func message(_ html: String, _ attachments: [Attachment], truncated: Bool) -> String {
        var html = html
        // 正文里的 cid 图片换成附件编号；编号对不上时按文件名找
        html.replace(/cid:([^"'\s>)]+)/.ignoresCase()) { match in
            let cid = match.1.lowercased(), stem = cid.split(separator: "@").first.map(String.init) ?? cid
            let hit = attachments.first { $0.content_id?.lowercased().trimmingCharacters(in: CharacterSet(charactersIn: "<>")) == cid }
                ?? attachments.first { $0.filename.lowercased() == stem || $0.filename.lowercased().hasPrefix(stem + ".") }
            return hit.map { "ma-att://file/\($0.id)" } ?? String(match.0)
        }
        let remote = html.contains(/<img[^>]+src\s*=\s*["']?https?:/.ignoresCase())
        let list = attachments.filter { !$0.is_inline && $0.derived_from == nil }.map { file in
            let size = file.size_bytes.map { ByteCountFormatter.string(fromByteCount: Int64($0), countStyle: .file) } ?? ""
            return "<a class=\"f\" href=\"ma-att://file/\(file.id)\"><b>\(escape(file.filename))</b><span>\(size)</span></a>"
        }.joined()
        return """
        \(remote ? "<p class=\"tip img\">图片没有加载，发件人不会知道你看过。<a href=\"ma-img://load\">加载图片</a></p>" : "")
        <div class="mail"><template shadowrootmode="open"><style>\(inner)</style><div class="fit">\(html)</div></template></div>
        \(truncated ? "<p class=\"tip\">正文太长，只显示了前面一部分。</p>" : "")\(list)
        """
    }

    /// 放进内容；深色模式下调整邮件自带的颜色；再处理太宽的内容。
    /// 颜色规则和电脑版一致：亮底去掉，深色字保持色相调亮，邮件自己成套的深底配色不动。
    static let put = """
    const box = document.getElementById(id); if (!box) return;
    box.setHTMLUnsafe(html);
    const roots = [...box.querySelectorAll('.mail')].map(host => host.shadowRoot?.querySelector('.fit')).filter(Boolean);

    const light = ([r, g, b]) => { const f = x => (x /= 255) <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
    const read = text => { const v = text.match(/[\\d.]+/g)?.map(Number); return !v || v[3] === 0 ? null : v; };
    // 一点点调亮，直到在深色背景上够清楚
    const lift = v => { let mix = 0, out = v; while ((light(out) + 0.05) / 0.0565 < 5.5 && mix < 1) { mix += 0.05; out = v.map((x, i) => i < 3 ? x + (240 - x) * mix : x); } return mix ? `rgb(${out.slice(0, 3).map(Math.round)})` : null; };
    if (matchMedia('(prefers-color-scheme: dark)').matches) for (const root of roots) {
      const todo = [], set = (el, name, value) => todo.push(() => el.style.setProperty(name, value, 'important'));
      const walk = (el, kept) => {
        const css = getComputedStyle(el), bg = read(css.backgroundColor), fg = read(css.color), pale = bg && light(bg) > 0.32;
        const marker = pale && el.matches('span, mark') && Math.max(...bg.slice(0, 3)) - Math.min(...bg.slice(0, 3)) > 60;
        if (!kept && pale && !marker) set(el, 'background-color', 'transparent');
        else if (bg || css.backgroundImage !== 'none') { if (!kept || pale) set(el, 'color', pale && light(fg) > 0.32 ? '#17181b' : css.color); kept = true; }
        if (!kept && fg) { const up = lift(fg); if (up) set(el, 'color', up); }
        for (const child of el.children) walk(child, kept);
      };
      walk(root, false); todo.forEach(run => run());
    }

    // 表格稍宽就缩小到正好放下；宽得多的保持能看清的大小，单独左右滑动，不连累整封信
    const fit = () => { for (const root of roots) {
      if (!root.clientWidth) continue;
      root.style.zoom = 1;
      const room = root.clientWidth;
      for (const table of root.querySelectorAll('table')) {
        if (table.parentElement.closest('table')) continue;
        let frame = table.parentElement;
        if (!frame.classList.contains('ma-wide')) {
          if (table.getBoundingClientRect().width <= room + 1) continue;
          frame = document.createElement('div'); frame.className = 'ma-wide'; table.replaceWith(frame); frame.append(table);
        }
        table.style.zoom = 1;
        const scale = frame.clientWidth / table.offsetWidth;
        table.style.zoom = scale >= 1 ? 1 : scale > 0.52 ? scale : 0.75;
      }
      const wide = root.scrollWidth; if (wide > room + 1) root.style.zoom = Math.max(room / wide, 0.6);
    } };
    fit(); box.closest('details')?.addEventListener('toggle', fit);
    for (const root of roots) for (const img of root.querySelectorAll('img')) img.addEventListener('load', fit, { once: true });
    """

    private static let style = """
    :root{color-scheme:light dark;--fg:light-dark(#17181b,#f0f0f2);--fg2:light-dark(#4d515a,#b7bac2);--fg3:light-dark(#656973,#969aa4);--card:light-dark(#f4f4f5,#1c1e21);--line:light-dark(rgb(0 0 0/.08),rgb(255 255 255/.1));--accent:light-dark(#be4e18,#f2925c)}
    *{box-sizing:border-box}body{margin:0;padding:4px 20px 28px;font:-apple-system-body;color:var(--fg);-webkit-text-size-adjust:none;overflow-wrap:anywhere}
    h1{font:-apple-system-title2;font-weight:700;margin:4px 0 14px;line-height:1.3}
    #ai:not(:empty){background:var(--card);border-radius:16px;padding:13px 16px;margin-bottom:14px;font:-apple-system-subheadline;line-height:1.5;color:var(--fg2)}
    .m{border-top:.5px solid var(--line)}summary{list-style:none;display:grid;grid-template-columns:1fr auto;gap:2px 10px;padding:13px 0;align-items:baseline;-webkit-tap-highlight-color:transparent}
    summary::-webkit-details-marker{display:none}summary b{font-weight:600}time{font:-apple-system-footnote;color:var(--fg3)}
    .s{grid-column:1/-1;font:-apple-system-subheadline;color:var(--fg3);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}[open]>summary .s{display:none}
    .mail{display:block;margin:2px 0 18px;line-height:1.55}
    .tip{font:-apple-system-footnote;color:var(--fg3);margin:4px 0 16px}a{color:var(--accent)}
    .f{display:flex;justify-content:space-between;gap:12px;background:var(--card);border-radius:12px;padding:13px 16px;margin-bottom:8px;text-decoration:none;color:var(--fg);font:-apple-system-subheadline}.f b{font-weight:500}.f span{color:var(--fg3);white-space:nowrap}.f:last-child{margin-bottom:18px}
    """

    private static let inner = """
    :host{all:initial;display:block;font:-apple-system-body;line-height:1.55;color:inherit;overflow:hidden}.fit{width:100%;overflow-x:auto;overflow-wrap:break-word}.ma-wide{max-width:100%;overflow-x:auto}img{max-width:100%;height:auto}img[src^="cid:" i]{display:none}p{margin:0 0 .8em}a{color:light-dark(#be4e18,#f2925c)}pre{white-space:pre-wrap}
    blockquote{margin:0 0 0 2px;padding-left:12px;border-left:2px solid rgb(128 128 128/.35)}
    """
}
