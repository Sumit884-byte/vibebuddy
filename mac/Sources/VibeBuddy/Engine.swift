import AppKit
import Foundation

/// Starts and stops VibeBuddy's brain: the Python engine (vibebuddy.py) in the project folder.
/// If an engine is already running on the port (for example started from Terminal), it is reused.
@MainActor
final class Engine: ObservableObject {
    enum Phase: Equatable { case starting, ready, failed(String) }

    /// VIBEBUDDY_PORT lets a test copy run beside the real one.
    static let port = Int(ProcessInfo.processInfo.environment["VIBEBUDDY_PORT"] ?? "") ?? 8765
    @Published var phase: Phase = .starting
    @Published var detail = "Starting VibeBuddy…"

    private var process: Process?
    let root: URL
    let logURL: URL

    init() {
        let home = FileManager.default.homeDirectoryForCurrentUser
        if let path = Bundle.main.object(forInfoDictionaryKey: "VibeBuddyRoot") as? String, !path.isEmpty {
            root = URL(fileURLWithPath: (path as NSString).expandingTildeInPath)
        } else if let env = ProcessInfo.processInfo.environment["VIBEBUDDY_ROOT"] {
            root = URL(fileURLWithPath: env)
        } else {
            // Built by scripts/make_native_app.sh, the app always knows its folder (VibeBuddyRoot).
            root = home.appendingPathComponent("dev/VibeBuddy")
        }
        let logs = home.appendingPathComponent("Library/Logs/VibeBuddy")
        try? FileManager.default.createDirectory(at: logs, withIntermediateDirectories: true)
        logURL = logs.appendingPathComponent("server.log")
    }

    func start() {
        guard !running else { return }
        running = true
        Task {
            while true {
                await boot()
                guard phase == .ready else { break }
                await watch()
                detail = "Restarting VibeBuddy…" // the engine went away: start a fresh one
            }
            running = false
        }
    }

    private var running = false

    /// Returns when the engine has stopped answering for about 15 seconds.
    private func watch() async {
        var misses = 0
        while misses < 3 {
            try? await Task.sleep(nanoseconds: 5_000_000_000)
            misses = await Self.answers("http://127.0.0.1:\(Self.port)/") ? 0 : misses + 1
        }
        if let p = process, p.isRunning { p.terminate() }
        process = nil
    }

    private func boot() async {
        phase = .starting
        if await Self.answers("http://127.0.0.1:\(Self.port)/") {
            phase = .ready
            return
        }
        if !(await Self.answers("http://127.0.0.1:11434/api/tags")) {
            detail = "Starting Ollama…"
            let ollama = URL(fileURLWithPath: "/Applications/Ollama.app")
            if FileManager.default.fileExists(atPath: ollama.path) {
                NSWorkspace.shared.openApplication(at: ollama, configuration: {
                    let c = NSWorkspace.OpenConfiguration(); c.activates = false; return c
                }()) { _, _ in }
            }
        }

        let python = root.appendingPathComponent(".venv/bin/python")
        let script = root.appendingPathComponent("vibebuddy.py")
        guard FileManager.default.fileExists(atPath: python.path),
              FileManager.default.fileExists(atPath: script.path) else {
            phase = .failed("Couldn't find VibeBuddy's engine in \(root.path). Expected .venv/bin/python and vibebuddy.py there.")
            return
        }

        detail = "Loading the voice and hearing models…"
        if !FileManager.default.fileExists(atPath: logURL.path) {
            FileManager.default.createFile(atPath: logURL.path, contents: nil)
        }
        let log = try? FileHandle(forWritingTo: logURL)
        log?.seekToEndOfFile()
        log?.write("\n--- VibeBuddy (native) starting engine \(Date()) ---\n".data(using: .utf8)!)

        let p = Process()
        p.executableURL = python
        p.arguments = [script.path, "--no-browser", "--port", String(Self.port)]
        p.currentDirectoryURL = root
        var env = ProcessInfo.processInfo.environment
        env["PYTHONUNBUFFERED"] = "1"
        // Apps launched from Finder get a bare PATH; ffmpeg/ollama usually live in Homebrew.
        env["PATH"] = "/opt/homebrew/bin:/usr/local/bin:" + (env["PATH"] ?? "/usr/bin:/bin")
        p.environment = env
        if let log { p.standardOutput = log; p.standardError = log }
        do { try p.run() } catch {
            phase = .failed("Couldn't start the engine: \(error.localizedDescription)")
            return
        }
        process = p

        let deadline = Date().addingTimeInterval(900) // first run downloads models
        while Date() < deadline {
            if !p.isRunning {
                phase = .failed("The engine stopped while starting. Is Ollama installed and running? Details are in \(logURL.path).")
                return
            }
            if await Self.answers("http://127.0.0.1:\(Self.port)/") {
                phase = .ready
                return
            }
            try? await Task.sleep(nanoseconds: 500_000_000)
        }
        phase = .failed("The engine took too long to start. Details are in \(logURL.path).")
    }

    /// Stops the engine if this app started it.
    func stop() {
        guard let p = process, p.isRunning else { return }
        p.terminate()
        let pid = p.processIdentifier
        DispatchQueue.global().asyncAfter(deadline: .now() + 5) {
            if p.isRunning { kill(pid, SIGKILL) }
        }
        p.waitUntilExit()
        process = nil
    }

    func revealLog() {
        NSWorkspace.shared.activateFileViewerSelecting([logURL])
    }

    nonisolated static func answers(_ url: String) async -> Bool {
        guard let u = URL(string: url) else { return false }
        var req = URLRequest(url: u)
        req.timeoutInterval = 1.5
        do {
            let (_, resp) = try await URLSession.shared.data(for: req)
            return (resp as? HTTPURLResponse)?.statusCode == 200
        } catch { return false }
    }
}
