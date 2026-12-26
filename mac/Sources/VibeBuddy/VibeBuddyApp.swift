import AppKit
import Combine
import ServiceManagement
import SwiftUI

@main
struct VibeBuddyApp: App {
    @NSApplicationDelegateAdaptor(AppDelegate.self) private var delegate
    @AppStorage("showMenuBar") private var showMenuBar = true

    var body: some Scene {
        Window("VibeBuddy", id: "main") {
            WebView(shell: delegate.shell)
                .frame(minWidth: 900, minHeight: 600)
                .background(Color(red: 10 / 255, green: 10 / 255, blue: 10 / 255))
        }
        .defaultSize(width: 1280, height: 820)
        .commands {
            CommandGroup(replacing: .newItem) {
                Button("New Chat") { delegate.shell.newChat() }.keyboardShortcut("n")
            }
            CommandMenu("VibeBuddy") {
                Button("Mute / Unmute") { delegate.shell.toggleMute() }
                Button("Stop Talking") { delegate.shell.interrupt() }.keyboardShortcut(".")
                Button("Reload") { delegate.shell.showVibeBuddy() }.keyboardShortcut("r")
            }
        }

        MenuBarExtra(isInserted: $showMenuBar) {
            MenuBarMenu().environmentObject(delegate.shell)
        } label: {
            MenuBarIcon().environmentObject(delegate.shell)
        }
    }
}

@MainActor private func statusText(_ s: WebShell) -> String {
    if !s.connected { return "Waiting for the VibeBuddy server…" }
    if !s.started { return "Press “Start talking” in the VibeBuddy window" }
    if s.muted { return "Muted" }
    switch s.state {
    case "listening": return "Hearing you…"
    case "transcribing": return "Got it…"
    case "thinking": return "Thinking…"
    case "searching": return "Searching the web…"
    case "calculating": return "Working it out…"
    case "speaking": return "Speaking"
    default: return "Listening"
    }
}

struct MenuBarIcon: View {
    @EnvironmentObject var s: WebShell
    var body: some View {
        let name: String = {
            if !s.connected { return "waveform.slash" }
            if s.muted || !s.started { return "mic.slash" }
            switch s.state {
            case "speaking": return "waveform.circle.fill"
            case "listening", "transcribing": return "waveform.circle"
            case "thinking", "searching", "calculating": return "ellipsis.circle"
            default: return "waveform"
            }
        }()
        Image(systemName: name)
    }
}

struct MenuBarMenu: View {
    @EnvironmentObject var s: WebShell
    @Environment(\.openWindow) private var openWindow
    @AppStorage("showMenuBar") private var showMenuBar = true

    var body: some View {
        Text(statusText(s))
        Divider()
        Button(s.started ? (s.muted ? "Unmute" : "Mute") : "Start Talking") { s.toggleMute() }
        Button("Stop Talking") { s.interrupt() }.disabled(s.state != "speaking")
        Button("New Chat") { s.newChat() }
        Divider()
        Button("Open VibeBuddy") {
            openWindow(id: "main")
            NSApp.activate(ignoringOtherApps: true)
        }
        Toggle("Start at Login", isOn: Binding(
            get: { SMAppService.mainApp.status == .enabled },
            set: { on in try? on ? SMAppService.mainApp.register() : SMAppService.mainApp.unregister() }
        ))
        Toggle("Show in Menu Bar", isOn: $showMenuBar)
        Text("⌃⌥Space mutes from any app")
        Divider()
        Button("Quit VibeBuddy") { NSApp.terminate(nil) }.keyboardShortcut("q")
    }
}

@MainActor
final class AppDelegate: NSObject, NSApplicationDelegate {
    let engine = Engine()
    lazy var shell = WebShell()
    private var hotkey: Hotkey?
    private var watch: AnyCancellable?

    /// Keeps macOS from napping VibeBuddy in the background: it listens all the time, and App Nap
    /// stretched its timers so much that restarting the engine took minutes. Idle sleep still works.
    private var noNap: NSObjectProtocol?

    func applicationDidFinishLaunching(_ notification: Notification) {
        noNap = ProcessInfo.processInfo.beginActivity(
            options: [.userInitiatedAllowingIdleSystemSleep, .latencyCritical],
            reason: "VibeBuddy listens for your voice and keeps its engine running")
        hotkey = Hotkey { [weak self] in self?.shell.toggleMute() }
        watch = engine.$phase.sink { [weak self] phase in
            guard let self else { return }
            switch phase {
            case .starting: break
            case .ready: self.shell.showVibeBuddy()
            case .failed(let why): self.shell.showFailure(why)
            }
        }
        engine.start()
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool {
        // With the menu-bar icon VibeBuddy keeps listening in the background.
        UserDefaults.standard.object(forKey: "showMenuBar") as? Bool == false
    }

    func applicationWillTerminate(_ notification: Notification) {
        engine.stop()
    }
}
