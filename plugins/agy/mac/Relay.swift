import Foundation
import AppKit

typealias JSON = [String: Any]
extension Dictionary where Key == String, Value == Any {
    func string(_ k: String) -> String { self[k] as? String ?? "" }
    func flag(_ k: String) -> Bool { self[k] as? Bool == true }
    func object(_ k: String) -> JSON { self[k] as? JSON ?? [:] }
    func rows(_ k: String) -> [JSON] { self[k] as? [JSON] ?? [] }
}

struct Relay {
    let env: [String:String]
    let root: URL
    let home: URL
    let node: URL
    let version: String

    init?() {
        let inherited = ProcessInfo.processInfo.environment
        let folder = Bundle.main.bundleURL.deletingLastPathComponent()
        var config = inherited
        if inherited["CODEX_AGY_MAC_DIR"] == nil {
            guard let data = try? Data(contentsOf: folder.appendingPathComponent("launch.json")),
                  let launch = try? JSONDecoder().decode([String:String].self, from:data) else { return nil }
            config.merge(launch) { _, saved in saved }
        }
        guard let nodePath = config["CODEX_AGY_CARD_NODE"], nodePath.hasPrefix("/"),
              let checkout = config["CODEX_AGY_ROOT"], checkout.hasPrefix("/"),
              let dir = config["CODEX_AGY_MAC_DIR"], dir.hasPrefix("/") else { return nil }
        node = URL(fileURLWithPath:nodePath)
        root = URL(fileURLWithPath:checkout, isDirectory:true)
        home = URL(fileURLWithPath:dir, isDirectory:true)
        config["CODEX_AGY_QUOTA_WORKER"] = "1"
        config["GIT_TERMINAL_PROMPT"] = "0"
        for key in ["CODEX_THREAD_ID","CODEX_AGY_SESSION_ID","PLUGIN_ROOT","PLUGIN_DATA"] { config[key] = nil }
        config["PATH"] = [node.deletingLastPathComponent().path,"/usr/bin","/bin","/usr/sbin","/sbin",config["PATH"] ?? ""].joined(separator:":")
        env = config
        version = Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "—"
    }

    // Only the installed scripts are executable. Chat text and session identifiers
    // stay off argv, logs, files and listening sockets.
    enum Entry {
        case quota, chat, updater(String?), login(String), restart
        var args: [String] {
            switch self {
            case .quota, .chat: return ["plugins/agy/overlay/native-data.mjs"]
            case .updater(let target): return ["scripts/update.mjs","--json",target.map { "--expected-version="+$0 } ?? "--check"]
            case .login(let op): return ["scripts/install-mac.mjs","login-"+op]
            case .restart: return ["scripts/install-mac.mjs","restart"]
            }
        }
        var timeout: Double {
            switch self { case .updater(let v): return v == nil ? 110 : 420
            case .quota: return 65
            default: return 40 }
        }
    }

    func run(_ entry: Entry, _ message: JSON? = nil, confirm: (() -> Bool)? = nil,
             completion: @escaping (JSON) -> Void) {
        DispatchQueue.global(qos:.userInitiated).async {
            let task = Process(), input = Pipe(), output = Pipe()
            task.executableURL = self.node
            task.arguments = ["--no-warnings"] + entry.args
            task.environment = self.env
            task.currentDirectoryURL = self.root
            task.standardInput = input
            task.standardOutput = output
            task.standardError = FileHandle.nullDevice
            let writer = input.fileHandleForWriting
            func send(_ obj: JSON) throws {
                var data = try JSONSerialization.data(withJSONObject:obj)
                data.append(10)
                try writer.write(contentsOf:data)
            }
            var result: JSON = ["status":"error","message":"组件未能返回结果，请检查安装后重试。"]
            do {
                try task.run()
                let timeout = DispatchWorkItem { if task.isRunning { task.terminate() } }
                DispatchQueue.global().asyncAfter(deadline:.now()+entry.timeout,execute:timeout)
                defer { timeout.cancel() }
                if let message { try send(message) }
                if confirm == nil { try? writer.close() }
                var pending = Data()
                var confirmed = false
                while true {
                    let bytes = output.fileHandleForReading.availableData
                    pending.append(bytes)
                    if bytes.isEmpty && !pending.isEmpty { pending.append(10) }
                    if pending.count > 4*1024*1024 { throw CocoaError(.fileReadTooLarge) }
                    while let cut = pending.firstIndex(of:10) {
                        let line = pending[..<cut]
                        defer { pending.removeSubrange(...cut) }
                        guard let row = try? JSONSerialization.jsonObject(with:line) as? JSON else { continue }
                        if row.flag("confirm") {
                            let ok = !confirmed && DispatchQueue.main.sync { confirm?() == true }
                            confirmed = true
                            try send(["ok":ok])
                            try? writer.close()
                        } else if !row.flag("partial") { result = row }
                    }
                    if bytes.isEmpty { break }
                }
                task.waitUntilExit()
            } catch {
                if task.isRunning { task.terminate() }
            }
            try? writer.close()
            let answer = result
            DispatchQueue.main.async { completion(answer) }
        }
    }
}

struct QuotaRow: Identifiable {
    let id: Int
    let label: String
    let value: Int?
    let reset: Date?
    var percent: String { value.map { "\($0)%" } ?? "—" }
    func next(_ now:Date) -> String {
        guard let time = reset else { return "未提供" }
        return time <= now ? "待更新" : QuotaGroup.local(time, "MM/dd HH:mm")
    }
}

struct QuotaGroup: Identifiable {
    let id: String
    let manual: Int?
    let rows: [QuotaRow]
    var lowest: QuotaRow? {
        rows.filter { $0.value != nil }.min {
            if $0.value == $1.value { return ($0.reset ?? .distantFuture) < ($1.reset ?? .distantFuture) }
            return ($0.value ?? Int.max) < ($1.value ?? Int.max)
        }
    }
    static func parse(_ text:String) -> Date? {
        let f = ISO8601DateFormatter()
        f.formatOptions.insert(.withFractionalSeconds)
        return f.date(from:text) ?? ISO8601DateFormatter().date(from:text)
    }
    static func local(_ date:Date, _ pattern:String) -> String {
        let f = DateFormatter()
        f.locale = Locale(identifier:"en_US_POSIX"); f.dateFormat = pattern
        return f.string(from:date)
    }
    init(_ group: JSON) {
        id = group.string("name")
        manual = group["manualResetsRemaining"] as? Int
        rows = group.rows("rows").enumerated().map { index, row in
            QuotaRow(id:index,label:row.string("label"),value:row["value"] as? Int,reset:Self.parse(row.string("reset")))
        }
    }
}
