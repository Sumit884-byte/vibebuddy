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
    /// The engine shipped inside the app (downloaded release builds). It is copied to
    /// Application Support and set up there, since the engine writes its models and profile
    /// next to itself and an app bundle must stay unchanged.
    let bundled: URL?
    private let support: URL

    init() {
        let home = FileManager.default.homeDirectoryForCurrentUser
        // VIBEBUDDY_SUPPORT lets a test install go somewhere other than the real one.
        support = ProcessInfo.processInfo.environment["VIBEBUDDY_SUPPORT"].map { URL(fileURLWithPath: $0) }
            ?? home.appendingPathComponent("Library/Application Support/VibeBuddy")
        let shipped = Bundle.main.resourceURL?.appendingPathComponent("engine")
        var bundled: URL? = nil
        if let path = Bundle.main.object(forInfoDictionaryKey: "VibeBuddyRoot") as? String, !path.isEmpty {
            root = URL(fileURLWithPath: (path as NSString).expandingTildeInPath)
        } else if let env = ProcessInfo.processInfo.environment["VIBEBUDDY_ROOT"] {
            root = URL(fileURLWithPath: env)
        } else if let shipped, FileManager.default.fileExists(
                    atPath: shipped.appendingPathComponent("vibebuddy.py").path) {
            bundled = shipped
            root = support.appendingPathComponent("engine")
        } else {
            // Built by scripts/make_native_app.sh, the app always knows its folder (VibeBuddyRoot).
            root = home.appendingPathComponent("dev/VibeBuddy")
        }
        self.bundled = bundled
        let logs = home.appendingPathComponent("Library/Logs/VibeBuddy")
        try? FileManager.default.createDirectory(at: logs, withIntermediateDirectories: true)
        logURL = logs.appendingPathComponent("server.log")
    }

    func start() {
        guard !running else { return }
        running = true
        Task {
            var wait: UInt64 = 3
            while true {
                await boot()
                if phase == .ready {
                    wait = 3
                    await watch()
                    detail = "Restarting VibeBuddy…" // the engine went away: start a fresh one
                    continue
                }
                // Never give up for good: the failure page stays up while it retries, and the
                // window recovers by itself once an engine answers (Ollama started, port freed…).
                try? await Task.sleep(nanoseconds: wait * 1_000_000_000)
                wait = min(wait * 2, 30)
            }
        }
    }

    private var running = false

    /// Returns when the engine has gone away, so a fresh one can be started.
    private func watch() async {
        var misses = 0
        while true {
            // Check often once it has missed: that's when every second of waiting shows.
            try? await Task.sleep(nanoseconds: misses == 0 ? 5_000_000_000 : 2_000_000_000)
            if let p = process, !p.isRunning { // the engine this app started exited
                NSLog("VibeBuddy engine: engine exited, restarting")
                break
            }
            misses = await Self.answers("http://127.0.0.1:\(Self.port)/") ? 0 : misses + 1
            // An engine this app didn't start (still shutting down, or from Terminal) gets about
            // 4 seconds; its own engine gets about 12, since a busy engine can answer slowly.
            if misses >= (process == nil ? 2 : 6) {
                NSLog("VibeBuddy engine: engine stopped answering, restarting")
                break
            }
        }
        if let p = process, p.isRunning { p.terminate() }
        process = nil
    }

    private func boot() async {
        phase = .starting
        NSLog("VibeBuddy engine: checking port %d", Self.port)
        if await Self.answers("http://127.0.0.1:\(Self.port)/") {
            NSLog("VibeBuddy engine: reusing the engine already running")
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

        // Another engine still holds the port (one that's shutting down, or a stuck one): a new
        // engine couldn't start there, so wait for it to answer or to go away.
        var held = 0
        while Self.portInUse(Self.port) {
            if await Self.answers("http://127.0.0.1:\(Self.port)/") {
                phase = .ready
                return
            }
            held += 1
            if held == 1 { NSLog("VibeBuddy engine: port held by something not answering, waiting") }
            detail = "Waiting for the previous VibeBuddy to finish…"
            if held >= 40 { // 20 seconds
                phase = .failed("Another program is using port \(Self.port) and isn't answering. Quit any other VibeBuddy (or `uv run vibebuddy.py` in Terminal) and it will start by itself.")
                return
            }
            try? await Task.sleep(nanoseconds: 500_000_000)
        }

        if bundled != nil, !(await install()) { return }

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
        NSLog("VibeBuddy engine: started engine pid %d", p.processIdentifier)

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

    /// Release builds: copy the shipped engine to Application Support (again after an update)
    /// and install its Python packages with the bundled uv. Keeps .venv, models and profile.
    private func install() async -> Bool {
        guard let bundled else { return true }
        let fm = FileManager.default
        let stamp = root.appendingPathComponent(".installed")
        let want = (try? String(contentsOf: bundled.appendingPathComponent("RELEASE"), encoding: .utf8)) ?? "dev"
        let have = try? String(contentsOf: stamp, encoding: .utf8)
        let python = root.appendingPathComponent(".venv/bin/python")
        if have == want && fm.fileExists(atPath: python.path) { return true }

        detail = have == nil ? "Setting up VibeBuddy for the first time…" : "Updating VibeBuddy…"
        do {
            try fm.createDirectory(at: root, withIntermediateDirectories: true)
            for name in try fm.contentsOfDirectory(atPath: bundled.path) {
                let dest = root.appendingPathComponent(name)
                if fm.fileExists(atPath: dest.path) { try fm.removeItem(at: dest) }
                try fm.copyItem(at: bundled.appendingPathComponent(name), to: dest)
            }
        } catch {
            phase = .failed("Couldn't copy VibeBuddy's engine to \(root.path): \(error.localizedDescription)")
            return false
        }

        detail = "Installing VibeBuddy's Python packages (one time, a few minutes)…"
        guard let uv = Bundle.main.resourceURL?.appendingPathComponent("uv"),
              fm.isExecutableFile(atPath: uv.path) else {
            phase = .failed("This copy of VibeBuddy is missing its installer (uv). Download it again.")
            return false
        }
        if !fm.fileExists(atPath: logURL.path) { fm.createFile(atPath: logURL.path, contents: nil) }
        let log = try? FileHandle(forWritingTo: logURL)
        log?.seekToEndOfFile()
        log?.write("\n--- VibeBuddy setup \(Date()) (\(want.trimmingCharacters(in: .whitespacesAndNewlines))) ---\n".data(using: .utf8)!)
        let p = Process()
        p.executableURL = uv
        p.arguments = ["sync", "--frozen", "--no-dev"]
        p.currentDirectoryURL = root
        var env = ProcessInfo.processInfo.environment
        env["UV_PYTHON_INSTALL_DIR"] = support.appendingPathComponent("python").path
        env["UV_NO_PROGRESS"] = "1"
        env["PATH"] = "/opt/homebrew/bin:/usr/local/bin:" + (env["PATH"] ?? "/usr/bin:/bin")
        p.environment = env
        if let log { p.standardOutput = log; p.standardError = log }
        let status: Int32 = await withCheckedContinuation { done in
            p.terminationHandler = { done.resume(returning: $0.terminationStatus) }
            do { try p.run() } catch {
                p.terminationHandler = nil
                done.resume(returning: -1)
            }
        }
        guard status == 0 else {
            phase = .failed("Setting up VibeBuddy failed. Check your internet connection; it retries by itself. Details are in \(logURL.path).")
            return false
        }
        try? want.write(to: stamp, atomically: true, encoding: .utf8)
        return true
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

    /// Whether something is already listening on the port (so a new engine couldn't bind it).
    nonisolated static func portInUse(_ port: Int) -> Bool {
        let fd = socket(AF_INET, SOCK_STREAM, 0)
        guard fd >= 0 else { return false }
        defer { close(fd) }
        var addr = sockaddr_in()
        addr.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
        addr.sin_family = sa_family_t(AF_INET)
        addr.sin_port = in_port_t(UInt16(port).bigEndian)
        addr.sin_addr.s_addr = inet_addr("127.0.0.1")
        let result = withUnsafePointer(to: &addr) {
            $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {
                connect(fd, $0, socklen_t(MemoryLayout<sockaddr_in>.size))
            }
        }
        return result == 0
    }

    /// No cache: the shared session served the engine's page from its cache, so a dead engine
    /// looked alive for minutes and the window sat on "Waiting for server".
    nonisolated static let probe: URLSession = {
        let c = URLSessionConfiguration.ephemeral
        c.urlCache = nil
        c.requestCachePolicy = .reloadIgnoringLocalAndRemoteCacheData
        c.timeoutIntervalForRequest = 1.5
        return URLSession(configuration: c)
    }()

    nonisolated static func answers(_ url: String) async -> Bool {
        guard let u = URL(string: url) else { return false }
        var req = URLRequest(url: u, cachePolicy: .reloadIgnoringLocalAndRemoteCacheData)
        req.timeoutInterval = 1.5
        do {
            let (_, resp) = try await probe.data(for: req)
            return (resp as? HTTPURLResponse)?.statusCode == 200
        } catch { return false }
    }
}
