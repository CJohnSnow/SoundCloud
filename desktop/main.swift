import AppKit
import Foundation
import UniformTypeIdentifiers
import WebKit

final class PlayerApplication: NSObject, NSApplicationDelegate, WKUIDelegate, WKNavigationDelegate {
    private var window: NSWindow!
    private var web: WKWebView!
    private let status = NSTextField(labelWithString: "正在打开资料库…")
    private var service: Process?
    private let lifetime = Pipe()
    private var baseURL: URL?
    private var closing = false

    func applicationDidFinishLaunching(_ notification: Notification) {
        configureMenus()
        let style: NSWindow.StyleMask = [.titled, .closable, .miniaturizable, .resizable]
        let available = NSScreen.main?.visibleFrame.size ?? NSSize(width: 1340, height: 860)
        window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1340, height: 860),
                          styleMask: style, backing: .buffered, defer: false)
        window.setContentSize(NSSize(width: min(1340, available.width),
                                     height: min(860, available.height - window.frame.height + 860)))
        window.contentMinSize = NSSize(width: 820, height: 560)
        window.appearance = NSAppearance(named: .darkAqua)
        window.backgroundColor = NSColor(calibratedWhite: 0.078, alpha: 1)
        window.title = "声场"
        window.titleVisibility = .hidden
        window.isReleasedWhenClosed = false
        window.center()

        let configuration = WKWebViewConfiguration()
        configuration.mediaTypesRequiringUserActionForPlayback = []
        web = WKWebView(frame: .zero, configuration: configuration)
        web.uiDelegate = self
        web.navigationDelegate = self
        web.underPageBackgroundColor = window.backgroundColor
        window.contentView = web
        status.translatesAutoresizingMaskIntoConstraints = false
        status.textColor = .secondaryLabelColor
        web.addSubview(status)
        NSLayoutConstraint.activate([
            status.centerXAnchor.constraint(equalTo: web.centerXAnchor),
            status.centerYAnchor.constraint(equalTo: web.centerYAnchor)
        ])
        window.makeKeyAndOrderFront(nil)
        window.makeFirstResponder(web)
        NSApp.activate(ignoringOtherApps: true)
        startService()
    }

    private func configureMenus() {
        let main = NSMenu()
        func submenu(_ title: String) -> NSMenu {
            let root = main.addItem(withTitle: title, action: nil, keyEquivalent: "")
            let menu = NSMenu(title: title)
            root.submenu = menu
            return menu
        }
        let appMenu = submenu("声场")
        appMenu.addItem(withTitle: "关于声场", action: #selector(NSApplication.orderFrontStandardAboutPanel(_:)), keyEquivalent: "")
        appMenu.addItem(.separator())
        appMenu.addItem(withTitle: "隐藏声场", action: #selector(NSApplication.hide(_:)), keyEquivalent: "h")
        appMenu.addItem(withTitle: "退出声场", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        let edit = submenu("编辑")
        for (label, action, key) in [("撤销", "undo:", "z"), ("剪切", "cut:", "x"),
                                     ("复制", "copy:", "c"), ("粘贴", "paste:", "v"),
                                     ("全选", "selectAll:", "a")] {
            edit.addItem(withTitle: label, action: Selector(action), keyEquivalent: key)
        }
        let windows = submenu("窗口")
        windows.addItem(withTitle: "最小化", action: #selector(NSWindow.performMiniaturize(_:)), keyEquivalent: "m")
        windows.addItem(withTitle: "关闭窗口", action: #selector(NSWindow.performClose(_:)), keyEquivalent: "w")
        NSApp.windowsMenu = windows
        NSApp.mainMenu = main
    }

    private func startService() {
        guard let resources = Bundle.main.resourceURL else { return stopWithError("应用资源文件缺失。") }
        let process = Process()
        let output = Pipe()
        process.executableURL = Bundle.main.bundleURL.appendingPathComponent("Contents/Helpers/node")
        process.arguments = ["lifecycle.mjs"]
        process.currentDirectoryURL = resources
        process.environment = ProcessInfo.processInfo.environment.merging(["PORT": "0"]) { _, override in override }
        process.standardOutput = output
        process.standardInput = lifetime
        process.terminationHandler = { [weak self] _ in
            DispatchQueue.main.async {
                self?.stopWithError("本地音乐服务已停止。请重新打开声场。")
            }
        }
        service = process
        do {
            try process.run()
        } catch {
            return stopWithError(error.localizedDescription)
        }
        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
            let handle = output.fileHandleForReading
            var pending = Data()
            while true {
                let chunk = handle.availableData
                guard !chunk.isEmpty else { return }
                pending.append(chunk)
                while let end = pending.firstIndex(of: 10) {
                    let line = String(decoding: pending[..<end], as: UTF8.self)
                    pending.removeSubrange(...end)
                    guard let url = URL(string: line), url.scheme == "http", url.host == "127.0.0.1",
                          url.port != nil, url.path.isEmpty else { continue }
                    DispatchQueue.main.async { self?.openService(url) }
                }
            }
        }
    }

    private func openService(_ url: URL) {
        guard !closing, baseURL == nil else { return }
        baseURL = url
        web.load(URLRequest(url: url))
    }

    private func stopWithError(_ message: String) {
        guard !closing else { return }
        closing = true
        status.stringValue = message
        let alert = NSAlert()
        alert.messageText = "无法打开声场"
        alert.informativeText = message
        alert.addButton(withTitle: "退出")
        alert.beginSheetModal(for: window) { _ in NSApp.terminate(nil) }
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        status.removeFromSuperview()
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let url = action.request.url else { return decisionHandler(.cancel) }
        if let origin = baseURL, url.scheme == origin.scheme, url.host == origin.host, url.port == origin.port {
            decisionHandler(.allow)
        } else {
            if action.navigationType == .linkActivated, url.scheme == "https" {
                NSWorkspace.shared.open(url)
            }
            decisionHandler(.cancel)
        }
    }

    func webView(_ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping ([URL]?) -> Void) {
        let panel = NSOpenPanel()
        panel.title = "导入本地音乐"
        panel.prompt = "导入"
        panel.canChooseDirectories = false
        panel.allowsMultipleSelection = parameters.allowsMultipleSelection
        panel.allowedContentTypes = ["mp3", "m4a", "flac", "aac", "ogg", "aiff", "wav"].compactMap { UTType(filenameExtension: $0) }
        panel.beginSheetModal(for: window) { answer in
            completionHandler(answer == .OK ? panel.urls : nil)
        }
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }

    func applicationWillTerminate(_ notification: Notification) {
        closing = true
        try? lifetime.fileHandleForWriting.close()
        if service?.isRunning == true { service?.terminate() }
    }
}

let application = NSApplication.shared
let delegate = PlayerApplication()
application.setActivationPolicy(.regular)
application.delegate = delegate
application.run()
