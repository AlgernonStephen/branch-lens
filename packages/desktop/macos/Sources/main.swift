import AppKit
import Darwin
import Foundation

@MainActor
final class DesktopShell: NSObject, NSApplicationDelegate, NSMenuDelegate {
    let client: RuntimeClient
    let browser: URL?
    private let inbox: ShellInbox
    private let launchTime: TimeInterval
    private var launchPaths: [String]?
    private var inboxEvents: DispatchSourceFileSystemObject?
    private var ownedServerProcess: Process?
    private var port: Int?
    private var statusItem: NSStatusItem?
    private let recentMenu = NSMenu(title: "最近打开")
    private var stopItem: NSMenuItem?
    private var signals: [DispatchSourceSignal] = []
    private var shuttingDown = false
    private var drainingPaths = false

    init(home: URL, inbox: ShellInbox, paths: [String], launchTime: TimeInterval) {
        self.client = RuntimeClient(home: home)
        self.inbox = inbox
        self.launchTime = launchTime
        self.launchPaths = paths
        self.browser = DesktopSystem.findBrowser()
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        signals = [SIGTERM, SIGINT].map { number in
            signal(number, SIG_IGN)
            let source = DispatchSource.makeSignalSource(signal: number, queue: .main)
            source.setEventHandler { NSApp.terminate(nil) }
            source.resume()
            return source
        }
        Task { await start() }
    }

    private func start() async {
        do {
            try inbox.submit(launchPaths!, at: launchTime)
            launchPaths = nil
            guard try await inbox.claimOrForward() else {
                NSApp.terminate(nil)
                return
            }
            NSApp.setActivationPolicy(.regular)
            buildMenus()
            inboxEvents = try inbox.observe { [weak self] in Task { await self?.openPendingPaths() } }

            var connected = try await client.probe()
            if connected == nil {
                guard let node = await Task.detached(operation: DesktopSystem.findNode).value else {
                    showNodeAlert()
                    NSApp.terminate(nil)
                    return
                }
                if shuttingDown { return }
                try launchServer(node)
            }
            let clock = ContinuousClock()
            let deadline = clock.now.advanced(by: .seconds(15))
            while connected == nil && clock.now < deadline && !shuttingDown {
                connected = try await client.probe(until: deadline)
                if connected == nil { try await clock.sleep(until: min(deadline, clock.now.advanced(by: .milliseconds(200)))) }
            }
            if shuttingDown { return }
            guard let connected else { throw DesktopFailure("枝镜服务未在 15 秒内就绪。请查看数据目录中的 desktop-server.log 后重试。") }
            if Bundle.main.bundleIdentifier == DesktopSystem.bundleId {
                do {
                    _ = try await client.request(connected, "/api/desktop/register-shell", body: [
                        "appBundlePath": Bundle.main.bundlePath, "shellPid": ProcessInfo.processInfo.processIdentifier
                    ])
                } catch {
                    throw DesktopFailure("无法向运行中的枝镜服务登记桌面客户端。请先退出该服务，然后重新打开枝镜。")
                }
            }
            port = connected
            await openPendingPaths()
        } catch {
            if shuttingDown { return }
            showError(error)
            NSApp.terminate(nil)
        }
    }

    private func launchServer(_ node: String) throws {
        guard let cli = Bundle.main.url(forResource: "cli", withExtension: "js") else {
            throw DesktopFailure("枝镜应用缺少服务端资源，请重新安装枝镜。")
        }
        let log = client.home.appendingPathComponent("desktop-server.log")
        if !FileManager.default.fileExists(atPath: log.path) {
            FileManager.default.createFile(atPath: log.path, contents: nil, attributes: [.posixPermissions: 0o600])
        }
        let logFile = try FileHandle(forWritingTo: log)
        defer { try? logFile.close() }
        try logFile.truncate(atOffset: 0)
        let process = Process()
        process.executableURL = URL(fileURLWithPath: node)
        process.arguments = [cli.path, "--port", String(DesktopSystem.defaultPort), "--no-open", "--host", "desktop"]
        process.currentDirectoryURL = client.home
        var env = ProcessInfo.processInfo.environment
        env["BRANCH_LENS_HOME"] = client.home.path
        env["BRANCH_LENS_APP_BUNDLE"] = Bundle.main.bundlePath
        env["BRANCH_LENS_SHELL_PID"] = String(ProcessInfo.processInfo.processIdentifier)
        let nodeDir = URL(fileURLWithPath: node).deletingLastPathComponent().path
        env["PATH"] = [nodeDir, "/opt/homebrew/bin", "/usr/local/bin", env["PATH"] ?? "/usr/bin:/bin:/usr/sbin:/sbin"]
            .joined(separator: ":")
        process.environment = env
        process.standardOutput = logFile
        process.standardError = logFile
        try process.run()
        ownedServerProcess = process
    }

    private func buildMenus() {
        let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)
        if let url = Bundle.main.url(forResource: "trayTemplate", withExtension: "png"), let image = NSImage(contentsOf: url) {
            image.isTemplate = true
            item.button?.image = image
        } else {
            item.button?.title = "枝"
        }
        item.button?.toolTip = "枝镜"
        let menu = NSMenu()
        menu.delegate = self
        menu.addItem(actionItem("打开枝镜窗口", #selector(openWindow)))
        menu.addItem(actionItem("打开本地仓库…", #selector(pickRepo)))
        let recent = NSMenuItem(title: "最近打开", action: nil, keyEquivalent: "")
        recent.submenu = recentMenu
        menu.addItem(recent)
        if browser == nil {
            let fallback = NSMenuItem(title: "未找到 Chromium 浏览器，使用默认浏览器", action: nil, keyEquivalent: "")
            menu.addItem(fallback)
        }
        menu.addItem(.separator())
        menu.addItem(actionItem("检查并更新…", #selector(openUpdates)))
        let stop = actionItem("停止所有预览服务", #selector(stopPreviews))
        menu.addItem(stop)
        stopItem = stop
        menu.addItem(actionItem("打开数据目录", #selector(openDataDir)))
        menu.addItem(.separator())
        menu.addItem(actionItem("退出枝镜", #selector(quit)))
        item.menu = menu
        statusItem = item

        let applicationMenu = NSMenu()
        let root = NSMenuItem()
        let appActions = NSMenu(title: "枝镜")
        appActions.addItem(actionItem("打开枝镜窗口", #selector(openWindow)))
        appActions.addItem(actionItem("打开本地仓库…", #selector(pickRepo), key: "o"))
        appActions.addItem(.separator())
        appActions.addItem(actionItem("退出枝镜", #selector(quit), key: "q"))
        root.submenu = appActions
        applicationMenu.addItem(root)
        NSApp.mainMenu = applicationMenu
    }

    private func actionItem(_ title: String, _ action: Selector, key: String = "") -> NSMenuItem {
        let item = NSMenuItem(title: title, action: action, keyEquivalent: key)
        item.target = self
        return item
    }

    func menuWillOpen(_ menu: NSMenu) {
        menu.autoenablesItems = false
        recentMenu.removeAllItems()
        let pending = NSMenuItem(title: "正在读取…", action: nil, keyEquivalent: "")
        pending.isEnabled = false
        recentMenu.addItem(pending)
        stopItem?.isEnabled = false
        guard let port else {
            pending.title = "枝镜服务正在启动"
            return
        }
        Task {
            async let config = try? client.decode(RuntimeClient.Config.self, port, "/api/config")
            async let previews = try? client.decode([String: RuntimeClient.Preview].self, port, "/api/instances")
            let recent = await config?.recentRepos
            recentMenu.removeAllItems()
            for repo in recent ?? [] {
                let item = actionItem(repo.name ?? URL(fileURLWithPath: repo.path).lastPathComponent, #selector(openRecent(_:)))
                item.representedObject = repo.path
                item.toolTip = repo.path
                recentMenu.addItem(item)
            }
            if recentMenu.items.isEmpty {
                recentMenu.addItem(NSMenuItem(title: recent == nil ? "无法读取最近仓库" : "暂无记录", action: nil, keyEquivalent: ""))
            }
            stopItem?.isEnabled = await previews?.values.contains { ["preparing", "installing", "starting", "ready"].contains($0.status) } ?? false
        }
    }

    @objc private func openWindow() { showWindow() }
    @objc private func openUpdates() { showWindow(checkUpdates: true) }
    @objc private func quit() { NSApp.terminate(nil) }

    @objc private func pickRepo() {
        let panel = NSOpenPanel()
        panel.prompt = "打开仓库"
        panel.message = "选择要打开的 Git 项目文件夹"
        panel.canChooseDirectories = true
        panel.canChooseFiles = false
        panel.allowsMultipleSelection = false
        NSApp.activate(ignoringOtherApps: true)
        if panel.runModal() == .OK, let url = panel.url { queuePaths([url.path]) }
    }

    @objc private func openRecent(_ sender: NSMenuItem) {
        if let path = sender.representedObject as? String { queuePaths([path]) }
    }

    @objc private func stopPreviews() {
        guard let port else { return }
        Task {
            do {
                _ = try await client.request(port, "/api/instances/stop", body: ["all": true], timeout: 30)
            } catch { showError(error) }
        }
    }

    @objc private func openDataDir() {
        if !NSWorkspace.shared.open(client.home) { showError(DesktopFailure("无法在访达打开枝镜数据目录")) }
    }

    func application(_ sender: NSApplication, openFiles filenames: [String]) {
        queuePaths(DesktopSystem.repoPaths(filenames))
        sender.reply(toOpenOrPrint: .success)
    }

    func application(_ application: NSApplication, open urls: [URL]) {
        queuePaths(DesktopSystem.repoPaths(urls.filter(\.isFileURL).map(\.path)))
    }

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        queuePaths([])
        return false
    }

    private func queuePaths(_ paths: [String]) {
        if launchPaths != nil {
            launchPaths?.append(contentsOf: paths)
        } else {
            do { try inbox.submit(paths) }
            catch { showError(error) }
        }
    }

    private func openPendingPaths() async {
        guard let port, !drainingPaths else { return }
        drainingPaths = true
        defer { drainingPaths = false }
        var opened = false
        do {
            while !shuttingDown {
                let files = try inbox.pending()
                if files.isEmpty { break }
                for file in files {
                    for repoPath in try JSONDecoder().decode([String].self, from: Data(contentsOf: file)) {
                        if shuttingDown { return }
                        do {
                            _ = try await client.request(port, "/api/repo/select", body: ["repoPath": repoPath], timeout: 30)
                        } catch { if !shuttingDown { showError(error) } }
                    }
                    if shuttingDown { return }
                    try FileManager.default.removeItem(at: file)
                    opened = true
                }
            }
            if opened { showWindow() }
        } catch { showError(error) }
    }

    private func showWindow(checkUpdates: Bool = false) {
        guard let port, !shuttingDown else { return }
        let url = RuntimeClient.url(port, checkUpdates ? "/?host=desktop&action=check-updates" : "/?host=desktop")
        guard let browser else {
            if !NSWorkspace.shared.open(url) { showError(DesktopFailure("无法打开枝镜网页")) }
            return
        }
        let profile = client.home.appendingPathComponent("chrome-app-profile")
        let process = Process()
        process.executableURL = browser
        process.arguments = [
            "--user-data-dir=\(profile.path)", "--app=\(url.absoluteString)", "--window-size=1440,920",
            "--no-first-run", "--no-default-browser-check"
        ]
        process.standardOutput = FileHandle.nullDevice
        process.standardError = FileHandle.nullDevice
        do { try process.run() }
        catch { showError(DesktopFailure("无法启动本机 Chromium 应用窗口")) }
    }

    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        if shuttingDown { return .terminateLater }
        shuttingDown = true
        guard let ownedServerProcess, ownedServerProcess.isRunning else { return .terminateNow }
        Task {
            await DesktopSystem.stopServer(ownedServerProcess)
            sender.reply(toApplicationShouldTerminate: true)
        }
        return .terminateLater
    }

    func applicationWillTerminate(_ notification: Notification) {
        signals.forEach { $0.cancel() }
        inboxEvents?.cancel()
    }

    private func showNodeAlert() {
        NSApp.activate(ignoringOtherApps: true)
        let alert = NSAlert()
        alert.alertStyle = .warning
        alert.messageText = "枝镜需要 Node.js 20 或以上版本"
        alert.informativeText = "请安装 Node.js，然后重新打开枝镜。"
        alert.addButton(withTitle: "前往 nodejs.org 下载")
        alert.addButton(withTitle: "复制 brew install node")
        alert.addButton(withTitle: "关闭")
        switch alert.runModal() {
        case .alertFirstButtonReturn: NSWorkspace.shared.open(URL(string: "https://nodejs.org/")!)
        case .alertSecondButtonReturn:
            NSPasteboard.general.clearContents()
            NSPasteboard.general.setString("brew install node", forType: .string)
        default: break
        }
    }

    private func showError(_ error: Error) {
        NSApp.activate(ignoringOtherApps: true)
        let alert = NSAlert()
        alert.alertStyle = .warning
        alert.messageText = "枝镜无法完成操作"
        alert.informativeText = error.localizedDescription
        alert.addButton(withTitle: "好")
        alert.runModal()
    }
}

do {
    let arguments = Array(CommandLine.arguments.dropFirst())
    if arguments.contains("--print-info") {
        try DesktopSystem.printInfo()
    } else {
        let home = DesktopSystem.dataHome
        let launchTime = Date.timeIntervalSinceReferenceDate
        let inbox = try ShellInbox(home: home)
        let app = NSApplication.shared
        let shell = DesktopShell(home: home, inbox: inbox, paths: DesktopSystem.repoPaths(arguments), launchTime: launchTime)
        app.setActivationPolicy(inbox.isPrimary ? .regular : .prohibited)
        app.delegate = shell
        withExtendedLifetime(shell) { app.run() }
    }
} catch {
    let message = "枝镜启动失败：\(error.localizedDescription)\n"
    FileHandle.standardError.write(Data(message.utf8))
    if !CommandLine.arguments.contains("--print-info") {
        let alert = NSAlert()
        alert.messageText = "枝镜启动失败"
        alert.informativeText = error.localizedDescription
        alert.runModal()
    }
    exit(1)
}
