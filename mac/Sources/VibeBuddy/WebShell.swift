import AppKit
import SwiftUI
import WebKit

/// Shows VibeBuddy's own interface (the same page as the browser version) in a native WebKit view,
/// so the app looks exactly like the web UI. One shared view lives for the whole app run,
/// so VibeBuddy keeps listening when the window is closed and the menu-bar icon is on.
@MainActor
final class WebShell: NSObject, ObservableObject, WKUIDelegate, WKNavigationDelegate, WKScriptMessageHandler {
    @Published var state = "offline"
    @Published var muted = false
    @Published var connected = false
    @Published var started = false

    let webView: WKWebView
    private var url: URL { URL(string: "http://localhost:\(Engine.port)")! }

    override init() {
        let config = WKWebViewConfiguration()
        config.mediaTypesRequiringUserActionForPlayback = []
        let prefs = config.preferences
        // VibeBuddy's page is plain http://localhost; WebKit normally wants HTTPS for the mic.
        for key in ["mediaCaptureRequiresSecureConnection", "getUserMediaRequiresFocus"] {
            let setter = "_set" + key.prefix(1).uppercased() + key.dropFirst() + ":"
            if prefs.responds(to: NSSelectorFromString(setter)) { prefs.setValue(false, forKey: key) }
        }
        webView = WKWebView(frame: .zero, configuration: config)
        super.init()
        config.userContentController.add(self, name: "vibebuddy")
        webView.uiDelegate = self
        webView.navigationDelegate = self
        webView.setValue(false, forKey: "drawsBackground") // no white flash: the page is dark
        webView.underPageBackgroundColor = NSColor(red: 10 / 255, green: 10 / 255, blue: 10 / 255, alpha: 1)
        showLoading()
    }

    // MARK: Pages

    func showLoading() {
        webView.loadHTMLString(Self.loadingHTML(title: "Waking VibeBuddy up&hellip;", detail: "Loading speech and language models"), baseURL: nil)
    }

    func showFailure(_ why: String) {
        let safe = why.replacingOccurrences(of: "&", with: "&amp;").replacingOccurrences(of: "<", with: "&lt;")
        webView.loadHTMLString(Self.loadingHTML(title: "VibeBuddy couldn't start.", detail: safe, pulse: false), baseURL: nil)
    }

    func showVibeBuddy() {
        webView.load(URLRequest(url: url))
    }

    // MARK: Controls (menu bar, shortcut)

    func toggleMute() { call("toggleMute") }
    func interrupt() { call("interrupt") }
    func newChat() { call("newChat") }

    private func call(_ fn: String) {
        webView.evaluateJavaScript("window.vibebuddyNative && window.vibebuddyNative.\(fn)()", completionHandler: nil)
    }

    // MARK: WebKit

    nonisolated func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        MainActor.assumeIsolated {
            guard let body = message.body as? [String: Any] else { return }
            state = body["state"] as? String ?? state
            muted = body["muted"] as? Bool ?? muted
            let was = connected
            connected = body["connected"] as? Bool ?? connected
            if connected != was { NSLog("VibeBuddy: page %@ the engine", connected ? "connected to" : "disconnected from") }
            started = body["started"] as? Bool ?? started
        }
    }

    /// VibeBuddy's own page may use the mic (macOS still asks you once); other pages may not.
    func webView(_ webView: WKWebView, requestMediaCapturePermissionFor origin: WKSecurityOrigin,
                 initiatedByFrame frame: WKFrameInfo, type: WKMediaCaptureType,
                 decisionHandler: @escaping @MainActor (WKPermissionDecision) -> Void) {
        decisionHandler(["localhost", "127.0.0.1"].contains(origin.host) ? .grant : .deny)
    }

    /// Links from search cards open in your browser instead of replacing VibeBuddy.
    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping @MainActor (WKNavigationActionPolicy) -> Void) {
        if let u = action.request.url, let scheme = u.scheme, scheme.hasPrefix("http"),
           !["localhost", "127.0.0.1"].contains(u.host ?? "") {
            NSWorkspace.shared.open(u)
            return decisionHandler(.cancel)
        }
        decisionHandler(.allow)
    }

    /// target="_blank" links.
    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                 for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        if let u = action.request.url { NSWorkspace.shared.open(u) }
        return nil
    }

    /// The engine wasn't there when the page loaded (it restarted, or is still starting):
    /// show the waking-up screen and try again, instead of leaving the window blank.
    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!,
                 withError error: Error) {
        retryLoad()
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        retryLoad()
    }

    private var retrying = false

    private func retryLoad() {
        guard !retrying else { return }
        retrying = true
        showLoading()
        Task {
            while !(await Engine.answers(url.absoluteString)) {
                try? await Task.sleep(nanoseconds: 2_000_000_000)
            }
            retrying = false
            showVibeBuddy()
        }
    }

    /// If the page's process dies (rare), reload instead of showing a blank window.
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        showVibeBuddy()
    }

    static func loadingHTML(title: String, detail: String, pulse: Bool = true) -> String {
        """
        <!doctype html><html><body style="margin:0;height:100vh;display:grid;
        place-items:center;background:#0a0a0a;color:#a1a1aa;font:15px -apple-system,sans-serif">
        <div style="text-align:center;max-width:520px"><div style="width:96px;height:96px;margin:0 auto 24px;
        border-radius:50%;background:linear-gradient(135deg,#a78bfa,#f472b6,#7dd3fc);
        box-shadow:0 0 60px #d946ef88;\(pulse ? "animation:p 1.6s ease-in-out infinite" : "")"></div>
        \(title)<br><small style="opacity:.6">\(detail)</small></div>
        <style>@keyframes p{50%{transform:scale(.85);opacity:.7}}</style></body></html>
        """
    }
}

/// Puts the shared web view in a SwiftUI window.
struct WebView: NSViewRepresentable {
    let shell: WebShell
    func makeNSView(context: Context) -> WKWebView { shell.webView }
    func updateNSView(_ view: WKWebView, context: Context) {}
}
