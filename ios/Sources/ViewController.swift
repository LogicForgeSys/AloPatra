import UIKit
import WebKit
import UniformTypeIdentifiers

/// Hosts the AloPatra reader in a WKWebView and lends it iOS files, sharing and printing.
/// Everything the reader owns lives in the app's Documents folder, which the Files app shows
/// under "On My iPhone/iPad" > AloPatra.
final class ViewController: UIViewController, WKScriptMessageHandlerWithReply, WKURLSchemeHandler,
                            WKNavigationDelegate, UIDocumentPickerDelegate {
    private static let scheme = "alopatra"

    private var web: WKWebView!
    private var webBottom: NSLayoutConstraint!
    private var pageReady = false
    private var pendingOpen: [String] = []
    private var pickReply: ((Any?, String?) -> Void)?
    private var pickWasImages = false
    private var staged = Data()
    private var darkSymbols = true

    private let fm = FileManager.default
    private lazy var documents: URL = fm.urls(for: .documentDirectory, in: .userDomainMask)[0].standardizedFileURL
    private lazy var temp: URL = fm.temporaryDirectory.appendingPathComponent("alopatra", isDirectory: true).standardizedFileURL
    private lazy var support: URL = {
        let base = fm.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0].appendingPathComponent("AloPatra", isDirectory: true)
        try? fm.createDirectory(at: base, withIntermediateDirectories: true)
        return base
    }()

    // MARK: setup

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = UIColor(red: 0.96, green: 0.98, blue: 0.97, alpha: 1)

        let config = WKWebViewConfiguration()
        config.setURLSchemeHandler(self, forURLScheme: ViewController.scheme)
        config.userContentController.addScriptMessageHandler(self, contentWorld: .page, name: "alo")
        let device = UIDevice.current.userInterfaceIdiom == .pad ? "iPad" : "iPhone"
        config.userContentController.addUserScript(WKUserScript(
            source: "window.__aloDevice = '\(device)';", injectionTime: .atDocumentStart, forMainFrameOnly: true))
        config.allowsInlineMediaPlayback = true
        config.mediaTypesRequiringUserActionForPlayback = []

        web = WKWebView(frame: .zero, configuration: config)
        web.navigationDelegate = self
        web.translatesAutoresizingMaskIntoConstraints = false
        web.allowsLinkPreview = false
        web.scrollView.isScrollEnabled = false
        web.scrollView.bounces = false
        web.scrollView.contentInsetAdjustmentBehavior = .never
        web.scrollView.pinchGestureRecognizer?.isEnabled = false
        web.isOpaque = false
        web.backgroundColor = .clear
        web.scrollView.backgroundColor = .clear
        if #available(iOS 16.4, *) { web.isInspectable = true }
        view.addSubview(web)
        webBottom = web.bottomAnchor.constraint(equalTo: view.safeAreaLayoutGuide.bottomAnchor)
        NSLayoutConstraint.activate([
            web.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor),
            web.leadingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.leadingAnchor),
            web.trailingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.trailingAnchor),
            webBottom,
        ])
        NotificationCenter.default.addObserver(self, selector: #selector(keyboardChanged(_:)),
                                               name: UIResponder.keyboardWillChangeFrameNotification, object: nil)
        web.load(URLRequest(url: URL(string: "\(ViewController.scheme)://app/index.html")!))
    }

    override var preferredStatusBarStyle: UIStatusBarStyle { darkSymbols ? .darkContent : .lightContent }

    // Shrink the page while the keyboard is up so the field being typed in stays visible
    @objc private func keyboardChanged(_ note: Notification) {
        guard let end = (note.userInfo?[UIResponder.keyboardFrameEndUserInfoKey] as? NSValue)?.cgRectValue else { return }
        let frame = view.convert(end, from: nil)
        let overlap = max(0, view.bounds.maxY - frame.minY - view.safeAreaInsets.bottom)
        webBottom.constant = -overlap
        UIView.animate(withDuration: 0.25) { self.view.layoutIfNeeded() }
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { webView.reload() }

    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        if let url = navigationAction.request.url, url.scheme != ViewController.scheme, url.scheme != "about" {
            UIApplication.shared.open(url)
            return decisionHandler(.cancel)
        }
        decisionHandler(.allow)
    }

    // MARK: files that arrive from other apps

    func receive(_ url: URL) {
        guard url.isFileURL else { return }
        let scoped = url.startAccessingSecurityScopedResource()
        defer { if scoped { url.stopAccessingSecurityScopedResource() } }
        guard let path = importFile(url) else { return }
        if pageReady { emit("open-path", path) } else { pendingOpen.append(path) }
    }

    private func emit(_ channel: String, _ value: String) {
        guard let data = try? JSONSerialization.data(withJSONObject: [value]),
              let json = String(data: data, encoding: .utf8) else { return }
        web.evaluateJavaScript("window.__alo && window.__alo.emit('\(channel)', \(json)[0])", completionHandler: nil)
    }

    // MARK: paths. The reader sees paths relative to Documents; "tmp/…" is scratch space for sharing and printing.

    private func resolve(_ path: String) -> URL? {
        let isTemp = path.hasPrefix("tmp/")
        let base = isTemp ? temp : documents
        let url = base.appendingPathComponent(isTemp ? String(path.dropFirst(4)) : path).standardizedFileURL
        return url.path.hasPrefix(base.path + "/") ? url : nil
    }

    private func relative(_ url: URL) -> String? {
        let full = url.standardizedFileURL.path, root = documents.path + "/"
        return full.hasPrefix(root) ? String(full.dropFirst(root.count)) : nil
    }

    /// A name that does not clash with a file already in the folder: "Report.pdf", "Report 2.pdf", …
    private func uniqueURL(_ name: String, in folder: URL) -> URL {
        let clean = name.replacingOccurrences(of: "/", with: "-").replacingOccurrences(of: ":", with: "-")
        let stem = (clean as NSString).deletingPathExtension, ext = (clean as NSString).pathExtension
        var candidate = folder.appendingPathComponent(clean), n = 2
        while fm.fileExists(atPath: candidate.path) {
            candidate = folder.appendingPathComponent(ext.isEmpty ? "\(stem) \(n)" : "\(stem) \(n).\(ext)")
            n += 1
        }
        return candidate
    }

    /// Brings a file picked or received from outside into Documents, unless it is already there.
    private func importFile(_ url: URL) -> String? {
        if let inside = relative(url) { return inside }
        let target = uniqueURL(url.lastPathComponent, in: documents)
        do { try fm.copyItem(at: url, to: target) } catch { return nil }
        return relative(target)
    }

    // MARK: serving the app and files to the page

    func webView(_ webView: WKWebView, start task: WKURLSchemeTask) {
        guard let url = task.request.url else { return task.didFailWithError(URLError(.badURL)) }
        var rel = url.path
        if rel.hasPrefix("/") { rel.removeFirst() }
        if rel.isEmpty { rel = "index.html" }
        var file: URL?
        if rel == "_file" {
            let p = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems?.first { $0.name == "p" }?.value
            file = p.flatMap { resolve($0) }
        } else if let www = Bundle.main.url(forResource: "www", withExtension: nil)?.standardizedFileURL {
            let candidate = www.appendingPathComponent(rel).standardizedFileURL
            if candidate.path.hasPrefix(www.path + "/") { file = candidate }
        }
        let headers: [String: String]
        let data: Data?
        if let file = file, let bytes = try? Data(contentsOf: file, options: .mappedIfSafe) {
            data = bytes
            headers = ["Content-Type": mime(file.pathExtension), "Content-Length": String(bytes.count)]
        } else {
            data = nil
            headers = ["Content-Type": "text/plain", "Content-Length": "0"]
        }
        var all = headers
        all["Access-Control-Allow-Origin"] = "*"
        all["Cache-Control"] = "no-store"
        let response = HTTPURLResponse(url: url, statusCode: data == nil ? 404 : 200, httpVersion: "HTTP/1.1", headerFields: all)!
        task.didReceive(response)
        if let data = data { task.didReceive(data) }
        task.didFinish()
    }

    func webView(_ webView: WKWebView, stop task: WKURLSchemeTask) {}

    private func mime(_ ext: String) -> String {
        switch ext.lowercased() {
        case "html": return "text/html; charset=utf-8"
        case "js", "mjs": return "text/javascript; charset=utf-8"
        case "css": return "text/css; charset=utf-8"
        case "json": return "application/json"
        case "svg": return "image/svg+xml"
        case "png": return "image/png"
        case "jpg", "jpeg": return "image/jpeg"
        case "woff2": return "font/woff2"
        case "wasm": return "application/wasm"
        case "pdf": return "application/pdf"
        default: return "application/octet-stream"
        }
    }

    // MARK: messages from the page

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage,
                               replyHandler: @escaping (Any?, String?) -> Void) {
        guard let body = message.body as? [String: Any], let cmd = body["cmd"] as? String else { return replyHandler(nil, nil) }
        let path = body["path"] as? String ?? ""
        switch cmd {
        case "ready":
            pageReady = true
            let args = pendingOpen
            pendingOpen = []
            replyHandler(["args": args], nil)

        case "storeGet":
            replyHandler((try? String(contentsOf: support.appendingPathComponent("store.json"), encoding: .utf8)) ?? "{}", nil)

        case "storeSet":
            if let value = body["value"] as? String {
                try? value.write(to: support.appendingPathComponent("store.json"), atomically: true, encoding: .utf8)
            }
            replyHandler(nil, nil)

        case "pick":
            pick(images: body["images"] as? Bool ?? false, multiple: body["multi"] as? Bool ?? true, reply: replyHandler)

        case "newFolder":
            let stamp = DateFormatter()
            stamp.dateFormat = "yyyy-MM-dd HH.mm.ss"
            let folder = documents.appendingPathComponent("Exports/" + stamp.string(from: Date()), isDirectory: true)
            try? fm.createDirectory(at: folder, withIntermediateDirectories: true)
            replyHandler(relative(folder), nil)

        case "newPath":
            replyHandler(relative(uniqueURL(body["name"] as? String ?? "Document.pdf", in: documents)), nil)

        case "write":
            replyHandler(write(path: path, base64: body["data"] as? String ?? "",
                               first: body["first"] as? Bool ?? true, last: body["last"] as? Bool ?? true), nil)

        case "exists":
            replyHandler(resolve(path).map { fm.fileExists(atPath: $0.path) } ?? false, nil)

        case "share":
            share(path: path)
            replyHandler(nil, nil)

        case "print":
            printFile(path: path)
            replyHandler(nil, nil)

        case "copy":
            UIPasteboard.general.string = body["text"] as? String ?? ""
            replyHandler(nil, nil)

        case "open":
            if let text = body["url"] as? String, let url = URL(string: text) { UIApplication.shared.open(url) }
            replyHandler(nil, nil)

        case "bars":
            if let hex = body["color"] as? String { view.backgroundColor = color(hex) }
            darkSymbols = body["dark"] as? Bool ?? true
            setNeedsStatusBarAppearanceUpdate()
            replyHandler(nil, nil)

        default:
            replyHandler(nil, nil)
        }
    }

    private func color(_ hex: String) -> UIColor {
        var s = hex.trimmingCharacters(in: CharacterSet(charactersIn: "#"))
        if s.count == 3 { s = s.map { "\($0)\($0)" }.joined() }
        var v: UInt64 = 0
        Scanner(string: s).scanHexInt64(&v)
        return UIColor(red: CGFloat((v >> 16) & 255) / 255, green: CGFloat((v >> 8) & 255) / 255, blue: CGFloat(v & 255) / 255, alpha: 1)
    }

    /// Receives a file in pieces; the file only replaces the old one when the last piece has arrived.
    private func write(path: String, base64: String, first: Bool, last: Bool) -> String? {
        guard let url = resolve(path) else { return "That location cannot be written." }
        if first { staged = Data() }
        guard let part = Data(base64Encoded: base64) else { return "The file data was damaged on the way." }
        staged.append(part)
        guard last else { return nil }
        do {
            try fm.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
            try staged.write(to: url, options: .atomic)
            staged = Data()
            return nil
        } catch {
            staged = Data()
            return "Could not save the file: \(error.localizedDescription)"
        }
    }

    // MARK: picker, sharing, printing

    private func pick(images: Bool, multiple: Bool, reply: @escaping (Any?, String?) -> Void) {
        guard pickReply == nil, presentedViewController == nil else { return reply([String](), nil) }
        pickReply = reply
        pickWasImages = images
        let types: [UTType] = images ? [.png, .jpeg] : [.pdf]
        let picker = UIDocumentPickerViewController(forOpeningContentTypes: types, asCopy: true)
        picker.allowsMultipleSelection = multiple
        picker.delegate = self
        present(picker, animated: true)
    }

    func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) {
        let paths = urls.compactMap { importFile($0) }
        pickReply?(paths, nil)
        pickReply = nil
    }

    func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) {
        pickReply?([String](), nil)
        pickReply = nil
    }

    /// Files saved into an export folder go out together; everything else goes out one file at a time.
    private func share(path: String) {
        guard let url = resolve(path) else { return }
        var items = [url]
        if path.hasPrefix("Exports/") {
            let siblings = (try? fm.contentsOfDirectory(at: url.deletingLastPathComponent(), includingPropertiesForKeys: nil)) ?? []
            if !siblings.isEmpty { items = siblings.sorted { $0.lastPathComponent.localizedStandardCompare($1.lastPathComponent) == .orderedAscending } }
        }
        let sheet = UIActivityViewController(activityItems: items, applicationActivities: nil)
        sheet.popoverPresentationController?.sourceView = view
        sheet.popoverPresentationController?.sourceRect = CGRect(x: view.bounds.midX, y: view.bounds.midY, width: 1, height: 1)
        sheet.popoverPresentationController?.permittedArrowDirections = []
        (presentedViewController ?? self).present(sheet, animated: true)
    }

    private func printFile(path: String) {
        guard let url = resolve(path), UIPrintInteractionController.canPrint(url) else { return }
        let info = UIPrintInfo(dictionary: nil)
        info.outputType = .general
        info.jobName = url.lastPathComponent
        let controller = UIPrintInteractionController.shared
        controller.printInfo = info
        controller.printingItem = url
        controller.present(animated: true, completionHandler: nil)
    }
}
