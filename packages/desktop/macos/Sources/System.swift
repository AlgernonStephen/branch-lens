import AppKit
import Darwin
import Foundation

enum DesktopSystem {
    static let defaultPort = 4950
    static let bundleId = "com.branchlens.desktop"

    static var dataHome: URL {
        let home = ProcessInfo.processInfo.environment["BRANCH_LENS_HOME"]
        if let home, !home.isEmpty {
            return URL(fileURLWithPath: home, isDirectory: true).resolvingSymlinksInPath()
        }
        return FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent(".branch-lens", isDirectory: true)
    }

    static func commandOutput(_ executable: String, _ arguments: [String]) -> String? {
        let process = Process()
        let output = Pipe()
        process.executableURL = URL(fileURLWithPath: executable)
        process.arguments = arguments
        process.standardOutput = output
        process.standardError = FileHandle.nullDevice
        do {
            try process.run()
        } catch {
            return nil
        }
        let data = output.fileHandleForReading.readDataToEndOfFile()
        process.waitUntilExit()
        guard process.terminationStatus == 0 else { return nil }
        return String(decoding: data, as: UTF8.self).trimmingCharacters(in: .whitespacesAndNewlines)
    }

    static func findNode() -> String? {
        let fm = FileManager.default
        let env = ProcessInfo.processInfo.environment
        let nvm = fm.homeDirectoryForCurrentUser.appendingPathComponent(".nvm/versions/node")
        let versions = ((try? fm.contentsOfDirectory(atPath: nvm.path)) ?? []).sorted {
            $0.compare($1, options: .numeric) == .orderedDescending
        }
        var candidates = [env["BRANCH_LENS_NODE_BIN"],
                          "/opt/homebrew/bin/node", "/usr/local/bin/node"].compactMap { $0 }
        candidates += versions.map { nvm.appendingPathComponent($0).appendingPathComponent("bin/node").path }
        candidates.append("/usr/bin/node")
        candidates += (env["PATH"] ?? "").split(separator: ":").map { "\($0)/node" }

        func supported(_ bin: String) -> Bool {
            guard bin.hasPrefix("/"), fm.isExecutableFile(atPath: bin),
                  let version = commandOutput(bin, ["--version"]), version.first == "v",
                  let dot = version.firstIndex(of: "."), let major = Int(version.dropFirst()[..<dot])
            else { return false }
            return major >= 20
        }

        if let node = candidates.first(where: supported) { return node }
        guard let loginShell = env["SHELL"] ?? getpwuid(getuid()).map({ String(cString: $0.pointee.pw_shell) }),
              let output = commandOutput(loginShell, ["-lc", "/usr/bin/which node"]),
              let fallback = output.split(separator: "\n").last.map(String.init), supported(fallback) else { return nil }
        return fallback
    }

    static func findBrowser() -> URL? {
        let env = ProcessInfo.processInfo.environment
        let home = env["HOME"].flatMap { $0.isEmpty ? nil : URL(fileURLWithPath: $0) }
            ?? FileManager.default.homeDirectoryForCurrentUser
        let directories = [URL(fileURLWithPath: "/Applications"), home.appendingPathComponent("Applications")]
        let browsers = ["Google Chrome", "Google Chrome Canary", "Microsoft Edge", "Brave Browser", "Arc", "Chromium"]
        let installed = browsers.flatMap { name in
            directories.map { $0.appendingPathComponent("\(name).app/Contents/MacOS/\(name)") }
        }
        let override = env["BRANCH_LENS_CHROME_PATH"].map { URL(fileURLWithPath: $0) }
        return ([override].compactMap { $0 } + installed).first { executable in
            var info = stat()
            return stat(executable.path, &info) == 0 && (info.st_mode & S_IFMT) == S_IFREG && access(executable.path, X_OK) == 0
        }
    }

    static func repoPaths(_ paths: [String]) -> [String] {
        paths.compactMap { value in
            var directory: ObjCBool = false
            guard FileManager.default.fileExists(atPath: value, isDirectory: &directory), directory.boolValue else { return nil }
            return URL(fileURLWithPath: value, isDirectory: true).standardizedFileURL.path
        }
    }

    static func lockShell(at home: URL) throws -> FileHandle? {
        let file = home.appendingPathComponent("desktop-shell.lock")
        let descriptor = open(file.path, O_CREAT | O_RDWR | O_CLOEXEC | O_NOFOLLOW, 0o600)
        guard descriptor >= 0 else { throw DesktopFailure("无法打开枝镜桌面实例锁") }
        if flock(descriptor, LOCK_EX | LOCK_NB) == 0 { return FileHandle(fileDescriptor: descriptor, closeOnDealloc: true) }
        let code = errno
        close(descriptor)
        if code == EWOULDBLOCK { return nil }
        throw DesktopFailure("无法获取枝镜桌面实例锁")
    }

    static func stopServer(_ process: Process, grace: Duration = .seconds(6)) async {
        process.terminate()
        let forceStop = Task {
            try await Task.sleep(for: grace)
            if process.isRunning { kill(process.processIdentifier, SIGKILL) }
        }
        await Task.detached { process.waitUntilExit() }.value
        forceStop.cancel()
    }

    static func printInfo() throws {
        let info: [String: Any] = [
            "version": Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? BuildInfo.version,
            "bundleId": Bundle.main.bundleIdentifier ?? bundleId,
            "nodePath": findNode() as Any? ?? NSNull(),
            "browserPath": findBrowser()?.path as Any? ?? NSNull()
        ]
        let data = try JSONSerialization.data(withJSONObject: info, options: [.sortedKeys])
        print(String(decoding: data, as: UTF8.self))
    }
}

@MainActor
final class ShellInbox {
    private let home: URL
    private let directory: URL
    private var lock: FileHandle?
    private var forwarded: [URL] = []
    var isPrimary: Bool { lock != nil }

    init(home: URL) throws {
        self.home = home
        directory = home.appendingPathComponent("desktop-requests", isDirectory: true)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        lock = try DesktopSystem.lockShell(at: home)
    }

    func submit(_ paths: [String], at time: TimeInterval = Date.timeIntervalSinceReferenceDate) throws {
        let name = String(format: "%.6f", time) + "-" + UUID().uuidString + ".json"
        let file = directory.appendingPathComponent(name)
        try JSONEncoder().encode(paths).write(to: file, options: .atomic)
        if !isPrimary { forwarded.append(file) }
    }

    // 只有持锁者消费请求。它在确认前退出时，等待方会重新争锁并接手留下的文件。
    func claimOrForward() async throws -> Bool {
        while !isPrimary {
            if forwarded.allSatisfy({ !FileManager.default.fileExists(atPath: $0.path) }) { return false }
            lock = try DesktopSystem.lockShell(at: home)
            if !isPrimary { try await Task.sleep(for: .milliseconds(100)) }
        }
        return true
    }

    func pending() throws -> [URL] {
        try FileManager.default.contentsOfDirectory(at: directory, includingPropertiesForKeys: nil, options: .skipsHiddenFiles)
            .filter { $0.pathExtension == "json" }.sorted { $0.lastPathComponent < $1.lastPathComponent }
    }

    func observe(_ changed: @escaping @Sendable () -> Void) throws -> DispatchSourceFileSystemObject {
        let descriptor = open(directory.path, O_EVTONLY | O_CLOEXEC)
        guard descriptor >= 0 else { throw DesktopFailure("无法监听桌面打开请求") }
        let events = DispatchSource.makeFileSystemObjectSource(fileDescriptor: descriptor, eventMask: .write, queue: .main)
        events.setEventHandler(handler: changed)
        events.setCancelHandler { close(descriptor) }
        events.resume()
        return events
    }
}

struct DesktopFailure: LocalizedError {
    let errorDescription: String?
    init(_ message: String) { errorDescription = message }
}

private final class NoRedirects: NSObject, URLSessionTaskDelegate {
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping @Sendable (URLRequest?) -> Void) {
        completionHandler(nil)
    }
}

struct RuntimeClient {
    private struct Runtime: Decodable { let port: Int }
    struct Health: Decodable {
        let ok: Bool
        let name: String
        let apiLevel: Int
        let port: Int
        let dataHome: String
    }
    struct RecentRepo: Decodable { let path: String; let name: String? }
    struct Config: Decodable { let recentRepos: [RecentRepo] }
    struct Preview: Decodable { let status: String }

    static let session: URLSession = {
        let config = URLSessionConfiguration.ephemeral
        config.timeoutIntervalForRequest = 2
        config.urlCache = nil
        config.connectionProxyDictionary = [:]
        return URLSession(configuration: config, delegate: NoRedirects(), delegateQueue: nil)
    }()
    let home: URL

    static func url(_ port: Int, _ route: String) -> URL {
        URL(string: "http://127.0.0.1:\(port)\(route)")!
    }

    func request(_ port: Int, _ route: String, body: [String: Any]? = nil, timeout: TimeInterval = 2) async throws -> Data {
        var request = URLRequest(url: Self.url(port, route), timeoutInterval: timeout)
        if let body {
            request.httpMethod = "POST"
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = try JSONSerialization.data(withJSONObject: body)
        }
        let (data, response) = try await Self.session.data(for: request)
        guard let http = response as? HTTPURLResponse, (200..<300).contains(http.statusCode) else {
            let detail = (try? JSONSerialization.jsonObject(with: data) as? [String: Any])?["error"] as? String
            throw DesktopFailure(detail ?? "枝镜服务未能完成请求")
        }
        return data
    }

    func decode<T: Decodable>(_ type: T.Type, _ port: Int, _ route: String) async throws -> T {
        try JSONDecoder().decode(type, from: await request(port, route))
    }

    func probe(until deadline: ContinuousClock.Instant? = nil) async throws -> Int? {
        let runtime = try? Data(contentsOf: home.appendingPathComponent("runtime.json"))
        let candidate = runtime.flatMap { try? JSONDecoder().decode(Runtime.self, from: $0).port }
        var ports = [DesktopSystem.defaultPort]
        if let candidate, (1...65535).contains(candidate), candidate != DesktopSystem.defaultPort {
            ports.insert(candidate, at: 0)
        }
        for port in ports {
            let remaining = deadline.map { ContinuousClock().now.duration(to: $0).components }
            let timeout = remaining.map { min(2, Double($0.seconds) + Double($0.attoseconds) / 1e18) } ?? 2
            guard timeout > 0 else { return nil }
            guard let data = try? await request(port, "/api/health", timeout: timeout),
                  let health = try? JSONDecoder().decode(Health.self, from: data),
                  health.ok, health.name == "branch-lens", health.port == port,
                  URL(fileURLWithPath: health.dataHome).resolvingSymlinksInPath().path == home.resolvingSymlinksInPath().path
            else { continue }
            guard health.apiLevel == 1 else {
                throw DesktopFailure("正在运行的枝镜服务与桌面客户端不兼容，请先退出该服务。")
            }
            return port
        }
        return nil
    }
}
