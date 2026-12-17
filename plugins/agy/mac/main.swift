import AppKit
import SwiftUI
import Darwin

final class FloatingPanel: NSPanel {
    override var canBecomeKey: Bool { false }
    override var canBecomeMain: Bool { false }
}

final class Desktop: NSObject, NSApplicationDelegate, NSWindowDelegate {
    let board: Board
    let bar = NSStatusBar.system.statusItem(withLength:NSStatusItem.squareLength)
    let panel = FloatingPanel(contentRect:NSRect(x:0,y:0,width:392,height:552),
                              styleMask:[.borderless,.nonactivatingPanel,.resizable],backing:.buffered,defer:false)
    private let automatic = CommandLine.arguments.contains("--auto")
    private let session = CommandLine.arguments.contains("--session")
    private var sources = [DispatchSourceSignal]()
    private var ticking: Timer?
    private var goneAt:Date?
    private var showing = false
    private var previouslyDocked = false
    private var repositioning = false
    private var saveFrame:DispatchWorkItem?
    private var pidURL: URL { board.relay.home.appendingPathComponent("board.pid") }
    private var versionURL: URL { board.relay.home.appendingPathComponent("board.version") }
    init(_ relay:Relay) { board = Board(relay); super.init() }

    func applicationDidFinishLaunching(_ notification: Notification) {
        guard let button = bar.button else { NSApp.terminate(nil); return }
        if let path = Bundle.main.path(forResource:"relay",ofType:"png"), let image = NSImage(contentsOfFile:path) {
            image.size = NSSize(width:19,height:19)
            button.image = image
        } else { button.title = "agy" }
        button.toolTip = "Codex Gemini Relay · 订阅额度"
        button.target = self; button.action = #selector(pressed)
        button.sendAction(on:[.leftMouseUp,.rightMouseUp])
        panel.title = "Codex Gemini Relay · 订阅额度"
        panel.setAccessibilityLabel(panel.title)
        panel.isReleasedWhenClosed = false
        panel.isOpaque = false; panel.backgroundColor = .clear; panel.hasShadow = true
        panel.hidesOnDeactivate = false; panel.isMovableByWindowBackground = false
        panel.minSize = NSSize(width:274,height:254); panel.maxSize = NSSize(width:690,height:1300)
        panel.collectionBehavior = [.fullScreenAuxiliary,.moveToActiveSpace]
        let view = NSHostingView(rootView:Dashboard(model:board))
        view.sizingOptions = []
        view.wantsLayer = true; view.layer?.cornerRadius = 16; view.layer?.masksToBounds = true
        view.layer?.borderWidth = 1; view.layer?.borderColor = NSColor.separatorColor.cgColor
        panel.contentView = view
        panel.delegate = self
        board.onLayout = { [weak self] reset in self?.layout(reset:reset) }
        board.hide = { [weak self] in self?.hide() }
        board.onChecked = { [weak self] in self?.positionIfDocked() }
        board.checkLogin()
        observe(SIGUSR1) { [weak self] in self?.reveal() }
        observe(SIGTERM) { NSApp.terminate(nil) }
        try? Data(board.relay.version.utf8).write(to:versionURL,options:.atomic)
        try? Data(String(getpid()).utf8).write(to:pidURL,options:.atomic)
        let nc = NSWorkspace.shared.notificationCenter
        nc.addObserver(self,selector:#selector(switched),name:NSWorkspace.didActivateApplicationNotification,object:nil)
        nc.addObserver(self,selector:#selector(woke),name:NSWorkspace.didWakeNotification,object:nil)
        NotificationCenter.default.addObserver(self,selector:#selector(screens),name:NSApplication.didChangeScreenParametersNotification,object:nil)
        ticking = Timer.scheduledTimer(withTimeInterval:1,repeats:true) { [weak self] _ in self?.tick() }
        ticking?.tolerance = 0.18
        if !session { present() }
    }
    private func observe(_ sig:Int32,_ call:@escaping ()->Void) {
        signal(sig,SIG_IGN)
        let source = DispatchSource.makeSignalSource(signal:sig,queue:.main)
        source.setEventHandler(handler:call); source.resume(); sources.append(source)
    }
    func applicationWillTerminate(_ notification: Notification) {
        ticking?.invalidate(); saveFrame?.cancel()
        try? FileManager.default.removeItem(at:pidURL)
        try? FileManager.default.removeItem(at:versionURL)
        NSStatusBar.system.removeStatusItem(bar)
    }
    func applicationShouldHandleReopen(_ sender:NSApplication, hasVisibleWindows:Bool) -> Bool { reveal(); return true }

    @objc private func switched() {
        if NSWorkspace.shared.frontmostApplication?.bundleIdentifier != "com.openai.codex" {
            board.invalidate()
            if board.docked { panel.orderOut(nil) }
        }
        if showing { tick() }
    }
    @objc private func woke() {
        board.invalidate()
        if showing { board.refresh(); tick() }
    }
    @objc private func screens() { if showing { layout(reset:true) } }
    @objc private func pressed() {
        if NSApp.currentEvent?.type == .rightMouseUp || NSApp.currentEvent?.modifierFlags.contains(.control) == true {
            let menu = NSMenu()
            func item(_ text:String,_ action:Selector) {
                let it = menu.addItem(withTitle:text,action:action,keyEquivalent:"")
                it.target = self; it.isEnabled = !board.installing
            }
            menu.autoenablesItems = false
            item("查看订阅额度",#selector(reveal))
            item("检查更新…",#selector(update))
            item(board.prefs.dock ? "切换到独立窗口" : "吸附在 Codex 内",#selector(toggleDisplay))
            item("窗口设置…",#selector(settings))
            menu.addItem(.separator())
            item("退出组件",#selector(quit))
            if let button = bar.button { menu.popUp(positioning:nil,at:NSPoint(x:0,y:button.bounds.maxY+4),in:button) }
        } else if !showing || !panel.isVisible || board.docked { reveal() }
        else { hide() }
    }
    private func present() {
        showing = true
        layout(reset:true)
        board.refresh(force:false); tick()
    }
    @objc func reveal() {
        if board.prefs.dock { board.temporary = true }
        if !board.installing && !board.saving { board.page = .main }
        present()
    }
    private func hide() {
        guard !board.installing else { return }
        board.invalidate()
        if board.temporary {
            board.temporary = false; board.page = .main; layout(reset:true)
        } else { showing = false; panel.orderOut(nil) }
    }
    @objc private func update() { reveal(); board.open(.update) }
    @objc private func settings() { reveal(); board.open(.settings) }
    @objc private func toggleDisplay() {
        guard !board.installing else { return }
        showing = true; board.page = .main; board.setDisplay(!board.prefs.dock); tick()
    }
    @objc private func quit() {
        guard !board.installing else { return }
        try? Data().write(to:board.relay.home.appendingPathComponent("paused"),options:.atomic)
        NSApp.terminate(nil)
    }
    private func tick() {
        if (automatic || session) && !board.login && board.loginKnown && !board.installing && !ChatTarget.hostRunning() {
            if goneAt == nil { goneAt = Date() }
            if let goneAt, Date().timeIntervalSince(goneAt)>12 { NSApp.terminate(nil) }
        } else { goneAt = nil }
        guard showing else { return }
        if board.page == .main {
            let header = ChatTarget.current()
            board.inspect(header)
            if board.docked { dock(header) }
            if panel.isVisible { board.refresh(force:false) }
        }
    }
    private func positionIfDocked() { if showing && board.docked { dock(ChatTarget.current()) } }
    private func layout(reset:Bool) {
        guard showing else { return }
        if board.docked {
            if !ChatTarget.isTrusted {
                board.temporary = true
                board.dockHint = "尚未获得辅助功能权限，临时使用独立窗口。"
            } else {
                board.dockHint = ""
                let header = ChatTarget.current()
                board.inspect(header)
                dock(header)
                if header == nil || header?.flag("canDock") != true ||
                    (header?["width"] as? CGFloat ?? 0) < 1060 || (header?["height"] as? CGFloat ?? 0) <= 470 {
                    if !previouslyDocked {
                        board.temporary = true
                        board.dockHint = "请拉宽目标 Codex 窗口，收起侧栏或图片预览，再切换为吸附。"
                    } else { return }
                } else { return }
            }
        } else if !board.temporary { board.dockHint = "" }
        let restore = reset || previouslyDocked
        previouslyDocked = false
        panel.level = board.prefs.pin ? .floating : .normal
        panel.styleMask.insert(.resizable)
        if restore {
            let screen = bar.button?.window?.screen ?? NSScreen.main ?? NSScreen.screens.first
            if let screen {
                let visible = screen.visibleFrame
                var rect = NSRect(x:visible.maxX-414,y:visible.maxY-520,width:392,height:500)
                if board.prefs.remember, let stored = board.prefs.frame {
                    let saved = NSRectFromString(stored)
                    if saved.width>=274 && saved.height>=254 && NSScreen.screens.contains(where:{ $0.visibleFrame.contains(saved) }) { rect = saved }
                }
                if !NSScreen.screens.contains(where:{ $0.visibleFrame.contains(rect) }) { rect = panel.constrainFrameRect(rect,to:screen) }
                setFrame(rect)
            }
        }
        panel.orderFrontRegardless()
    }
    private func dock(_ header:JSON?) {
        guard let h = header, h.flag("canDock"), board.mode.flag("available"), board.mode.flag("canDock"), !board.mode.flag("readOnly"),
              let x = h["x"] as? CGFloat, let y = h["y"] as? CGFloat, let w = h["width"] as? CGFloat, let height = h["height"] as? CGFloat,
              w >= 1060, height > 470 else {
            if !previouslyDocked && !board.mode.isEmpty && !board.mode.flag("available") {
                board.temporary = true
                board.dockHint = "无法唯一确认目标聊天，暂用独立窗口。"
                layout(reset:true)
            } else { panel.orderOut(nil) }
            return
        }
        let width = min(380,max(278,(w-760)*0.72))
        let rect = NSRect(x:x+w-width-13,y:y+height-80-min(560,height-165),width:width,height:min(560,height-165))
        guard NSScreen.screens.contains(where:{ $0.visibleFrame.contains(rect) }) else {
            panel.orderOut(nil); return
        }
        if !previouslyDocked {
            panel.styleMask.remove(.resizable); panel.level = .floating; previouslyDocked = true
        }
        if panel.frame != rect { setFrame(rect) }
        if !panel.isVisible { panel.orderFrontRegardless() }
    }
    private func setFrame(_ rect:NSRect) {
        repositioning = true; panel.setFrame(rect,display:true); repositioning = false
    }
    func windowDidMove(_ notification: Notification) { remember() }
    func windowDidEndLiveResize(_ notification:Notification) { remember() }
    private func remember() {
        guard showing && !repositioning && !previouslyDocked && board.prefs.remember else { return }
        saveFrame?.cancel()
        let work = DispatchWorkItem { [weak self] in
            guard let self, !self.previouslyDocked && self.board.prefs.remember else { return }
            self.board.prefs.frame = NSStringFromRect(self.panel.frame); self.board.persist()
        }
        saveFrame = work; DispatchQueue.main.asyncAfter(deadline:.now()+0.25,execute:work)
    }
}

signal(SIGPIPE,SIG_IGN)
guard let relay = Relay() else { fputs("Mac 看板缺少安装配置。\n",stderr); exit(1) }
let lockFile = relay.home.appendingPathComponent("board.lock")
let descriptor = open(lockFile.path,O_CREAT|O_RDWR|O_CLOEXEC|O_NOFOLLOW,0o600)
guard descriptor >= 0 else { exit(1) }
guard flock(descriptor,LOCK_EX|LOCK_NB) == 0 else {
    if !CommandLine.arguments.contains("--auto") {
        for app in NSRunningApplication.runningApplications(withBundleIdentifier:Bundle.main.bundleIdentifier ?? "")
          where app.processIdentifier != getpid() && app.bundleURL == Bundle.main.bundleURL { kill(app.processIdentifier,SIGUSR1) }
    }
    exit(0)
}
let app = NSApplication.shared
app.setActivationPolicy(.accessory)
let desktop = Desktop(relay)
app.delegate = desktop
app.run()
