import AppKit
import SwiftUI

struct Preferences: Codable {
    var dock = false
    var pin = false
    var remember = true
    var frame: String?
    var compact = false
}

final class Board: ObservableObject {
    enum Page { case main, settings, help, update }
    let relay: Relay
    private let readWindow: (Bool, (String) -> Void) -> JSON?
    @Published var prefs: Preferences
    @Published var draft = Preferences()
    @Published var startup = false
    @Published var reset = false
    @Published var page = Page.main
    @Published var placement: Docking = .independent
    @Published var groups = [QuotaGroup]()
    @Published var kiroCredits = ""
    @Published var checked: Date?
    @Published var fetching = false
    @Published var quotaError = ""
    @Published var mode: JSON = [:]
    @Published var targetIssue = ""
    @Published var hooksOpen = false
    @Published var changing = false
    @Published var notice = ""
    @Published var update: JSON = [:]
    @Published var checking = false
    @Published var installing = false
    @Published var login = false
    @Published var saving = false
    @Published var loginKnown = false
    var prior: JSON?, cache: JSON?
    private var inspecting = false
    private var lastInspect = Date.distantPast
    private var lastAttempt = Date.distantPast
    private var observed: Data?
    private var epoch = 0
    private var queuedRefresh = false
    var onLayout: (Bool)->Void = { _ in }
    var hide: ()->Void = {}
    var onLoaded: ()->Void = {}
    var onMeasure: (Page,CGSize)->Void = { _,_ in }
    var wantsDock: Bool { prefs.dock }
    var prefsFile: URL { relay.home.appendingPathComponent("preferences.json") }
    var canChange: Bool {
        mode.flag("available") && !mode.flag("readOnly") && !mode.string("token").isEmpty && !changing
    }
    init(_ relay:Relay, readWindow: @escaping (Bool, (String) -> Void) -> JSON? = ChatTarget.current) {
        self.relay = relay
        self.readWindow = readWindow
        let url = relay.home.appendingPathComponent("preferences.json")
        self.prefs = (try? JSONDecoder().decode(Preferences.self,from:Data(contentsOf:url))) ?? Preferences()
    }
    func persist() {
        do { try JSONEncoder().encode(prefs).write(to:prefsFile,options:.atomic) }
        catch { notice = "无法保存窗口设置。" }
    }
    func open(_ target:Page) {
        guard !installing && !saving else { return }
        notice = ""
        page = target
        onLayout(false)
        if target == .update { check() }
        if target == .settings { draft = prefs; startup = login; reset = false; checkLogin() }
    }
    func setDisplay(_ dock:Bool) {
        guard !saving && !installing else { return }
        prefs.dock = dock; persist()
        onLayout(true)
    }
    func checkLogin() {
        loginKnown = false
        relay.run(.login("status")) { [weak self] result in
            guard let self else { return }
            if let enabled = result["login"] as? Bool { self.login = enabled; self.startup = enabled; self.loginKnown = true }
            else { self.notice = "无法确认登录项状态，请检查组件安装。" }
        }
    }
    func save(_ next: Preferences, _ startup:Bool, reset:Bool) {
        func apply() {
            prefs = next
            if reset || !prefs.remember { prefs.frame = nil }
            persist(); page = .main; onLayout(true)
        }
        if startup == login { apply(); return }
        guard loginKnown else { notice = "请先核实登录项。"; return }
        saving = true
        relay.run(.login(startup ? "on":"off")) { result in
            self.saving = false
            guard result["login"] as? Bool == startup else {
                self.notice = "登录项未能保存，请检查系统设置中的登录项。"; return
            }
            self.login = startup; apply()
        }
    }
    func refresh(force:Bool = true) {
        let retry:Double = quotaError.isEmpty ? 120 : 15
        guard !fetching && (force || Date().timeIntervalSince(lastAttempt) >= retry) else { return }
        fetching = true; lastAttempt = Date()
        relay.run(.quota, ["kind":"quota"]) { result in
            self.fetching = false
            let next = result.rows("groups").map(QuotaGroup.init)
            if !next.isEmpty {
                self.groups = next
                self.kiroCredits = result.string("kiro")
                self.checked = QuotaGroup.parse(result.string("checked"))
                self.quotaError = ""
            } else {
                self.quotaError = self.groups.isEmpty ? "额度读取失败，请重试。" : "刷新失败，以下为上次成功的读数。"
            }
            self.onLoaded()
        }
    }

    // Only properties that identify a chat affect its activation epoch. A move or
    // resize should not make a click stale. Recheck again in the write handshake.
    static func identity(_ header:JSON?) -> Data? {
        guard let header else { return nil }
        let fields = header.filter { !["x","y","width","height","canDock","dockBlocker","dockRail","epoch"].contains($0.key) }
        return try? JSONSerialization.data(withJSONObject:fields,options:.sortedKeys)
    }
    func invalidate() {
        if observed != nil || !mode.isEmpty {
            epoch += 1; observed = nil; mode = [:]; prior = nil; hooksOpen = false
            lastInspect = .distantPast; notice = ""; queuedRefresh = false
        }
    }
    func inspect(_ header:JSON?, control:String = "") {
        let writing = ["reception","fullExecution","kiro","kiroFull","kiroModels"].contains(control) || control.hasPrefix("kiroModel:")
        if writing && !canChange { return }
        guard let identity = Self.identity(header), var h = header else {
            invalidate()
            if writing { notice = "请切回目标 Codex 聊天后重试。" }
            return
        }
        if observed != identity {
            invalidate(); observed = identity; epoch += 1
            if writing { notice = "聊天已切换，请确认目标后重试。"; inspect(h); return }
        }
        if inspecting {
            if writing { notice = "正在核对聊天，请稍后重试。" }
            else if !control.isEmpty { queuedRefresh = true }
            return
        }
        guard !control.isEmpty || Date().timeIntervalSince(lastInspect) > 4 else { return }
        inspecting = true; lastInspect = Date()
        let stamp = epoch
        h["epoch"] = stamp
        let payload = h.filter { !["windowTitle","dockBlocker","dockRail"].contains($0.key) }
        var request: JSON = ["header":payload,"kind":"mode","control":control]
        if let prior { request["prior"] = prior }
        if let cache { request["cache"] = cache }
        if writing {
            notice = ""; changing = true; request["token"] = mode.string("token")
        }
        relay.run(.chat, request, confirm:{ [weak self] in
            guard let self else { return false }
            return writing && self.epoch == stamp && Self.identity(self.readTarget()) == identity
        }) { result in
            self.inspecting = false; self.changing = false
            // Focus may change while the previous window is checking hooks.
            // Drain only the latest observation. Never replay its predecessor's
            // click, or clear a new window because an old response arrived.
            if self.epoch != stamp {
                if self.observed != nil && self.page == .main { self.inspect(self.readTarget()) }
                return
            }
            let latest = self.readTarget()
            guard Self.identity(latest) == identity else {
                self.invalidate()
                if writing { self.notice = "目标已切换，请返回原聊天核对结果。" }
                if latest != nil && self.page == .main { self.inspect(latest) }
                return
            }
            let next = result.object("mode")
            self.mode = next
            self.prior = result["prior"] as? JSON
            self.cache = result["cache"] as? JSON
            if next.flag("stale") || (writing && !next.flag("available")) { self.notice = "聊天状态已改变，请核对后重试。" }
            else if !next.string("warning").isEmpty { self.notice = next.string("warning") }
            else if next.isEmpty { self.notice = "暂时无法读取当前聊天。" }
            else if !writing { self.notice = "" }
            if self.queuedRefresh { self.queuedRefresh = false; self.inspect(h,control:"refreshHooks") }
        }
    }
    func readTarget(measureDock:Bool = false) -> JSON? {
        var issue = ""
        let header = readWindow(measureDock) { issue = $0 }
        if targetIssue != issue { targetIssue = issue }
        return header
    }
    func action(_ name:String) { inspect(readTarget(),control:name) }
    var installTarget:String? {
        let version = update.string("latest")
        return update.string("status") == "available" && version.range(of:#"^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$"#,options:.regularExpression) != nil ? version : nil
    }
    func check(target:String? = nil) {
        guard !checking && (target == nil || installTarget == target) else { return }
        checking = true; installing = target != nil
        relay.run(.updater(target)) { result in
            self.checking = false; self.installing = false
            self.update = result
        }
    }
}
