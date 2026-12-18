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
    private let windowEvents: DockObserving
    private var followed: DockWindow?
    private var windowGeneration: UInt64 = 0
    private var repositioning = false
    private var saveFrame:DispatchWorkItem?
    private var motionTimer:Timer?
    private var measured = [Board.Page:CGSize]()
    private var independentHome:CGRect?
    private var anchor:JSON?
    private var lastMovement:TimeInterval?
    var primaryDown: () -> Bool = { NSEvent.pressedMouseButtons & 1 != 0 }
    private var pidURL: URL { board.relay.home.appendingPathComponent("board.pid") }
    private var versionURL: URL { board.relay.home.appendingPathComponent("board.version") }
    init(_ relay:Relay, events:DockObserving = DockWindowEvents()) {
        board = Board(relay); windowEvents = events; super.init()
    }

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
        view.wantsLayer = true; view.layer?.cornerRadius = 12; view.layer?.cornerCurve = .continuous; view.layer?.masksToBounds = true
        panel.contentView = view
        panel.delegate = self
        board.onLayout = { [weak self] reset in self?.layout(reset:reset) }
        board.onMeasure = { [weak self] page,size in
            guard let stamp = self?.windowGeneration else { return }
            DispatchQueue.main.async {
                guard let self, self.windowGeneration == stamp else { return }
                self.fit(page,size)
            }
        }
        board.hide = { [weak self] in self?.hide() }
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
        ticking?.tolerance = 0.1
        if !session { present() }
    }
    private func observe(_ sig:Int32,_ call:@escaping ()->Void) {
        signal(sig,SIG_IGN)
        let source = DispatchSource.makeSignalSource(signal:sig,queue:.main)
        source.setEventHandler(handler:call); source.resume(); sources.append(source)
    }
    func applicationWillTerminate(_ notification: Notification) {
        ticking?.invalidate(); saveFrame?.cancel(); stopFollowing()
        if !board.prefs.dock && board.prefs.remember && board.prefs.frame != nil { board.persist() }
        try? FileManager.default.removeItem(at:pidURL)
        try? FileManager.default.removeItem(at:versionURL)
        NSStatusBar.system.removeStatusItem(bar)
    }
    func applicationShouldHandleReopen(_ sender:NSApplication, hasVisibleWindows:Bool) -> Bool { reveal(); return true }

    @objc private func switched() {
        board.invalidate()
        stopFollowing()
        if board.placement.isAttached { panel.orderOut(nil) }
        if showing { tick() }
    }
    @objc private func woke() {
        board.invalidate()
        if showing { board.refresh(); tick() }
    }
    @objc private func screens() { if showing { layout(reset:true, reveal:false) } }
    @objc private func pressed() {
        if NSApp.currentEvent?.type == .rightMouseUp || NSApp.currentEvent?.modifierFlags.contains(.control) == true {
            let menu = NSMenu()
            func item(_ text:String,_ action:Selector) {
                let it = menu.addItem(withTitle:text,action:action,keyEquivalent:"")
                it.target = self; it.isEnabled = !board.installing && !board.saving
            }
            menu.autoenablesItems = false
            if showing && board.wantsDock && !board.placement.hint.isEmpty {
                menu.addItem(withTitle:board.placement.hint,action:nil,keyEquivalent:"").isEnabled = false
                menu.addItem(.separator())
            }
            item("查看订阅额度",#selector(reveal))
            item("检查更新…",#selector(update))
            item(board.prefs.dock ? "切换到独立窗口" : "吸附在 Codex 内",#selector(toggleDisplay))
            item("窗口设置…",#selector(settings))
            menu.addItem(.separator())
            item("退出组件",#selector(quit))
            if let button = bar.button { menu.popUp(positioning:nil,at:NSPoint(x:0,y:button.bounds.maxY+4),in:button) }
        } else if !showing || !panel.isVisible { reveal() }
        else { hide() }
    }
    private func present() {
        showing = true
        layout(reset:true)
        board.refresh(force:false)
    }
    @objc func reveal() {
        if !board.installing && !board.saving { board.page = .main }
        present()
    }
    func hide() {
        guard !board.installing && !board.saving else { return }
        board.invalidate()
        showing = false; stopFollowing(); panel.orderOut(nil)
        bar.button?.toolTip = panel.title
    }
    @objc private func update() { reveal(); board.open(.update) }
    @objc private func settings() { reveal(); board.open(.settings) }
    @objc private func toggleDisplay() {
        guard !board.installing && !board.saving else { return }
        showing = true; board.page = .main; board.setDisplay(!board.prefs.dock)
    }
    @objc private func quit() {
        guard !board.installing && !board.saving else { return }
        try? Data().write(to:board.relay.home.appendingPathComponent("paused"),options:.atomic)
        NSApp.terminate(nil)
    }
    // Some hosts only send a move/resize notification on mouse-up. While
    // attached, sample the button state locally. Read geometry only during
    // a drag, and recheck the complete target on release.
    private func startMotionTimer() {
        let timer = Timer(timeInterval:0.1,repeats:true) { [weak self] timer in
            guard let self else { timer.invalidate(); return }
            if self.primaryDown() {
                if self.followMovement() {
                    timer.fireDate = Date(timeIntervalSinceNow:1.0/30)
                }
            } else if self.lastMovement != nil {
                self.lastMovement = nil
                self.tick()
            }
        }
        timer.tolerance = 0.008
        motionTimer = timer
        RunLoop.main.add(timer,forMode:.common)
    }
    private func stopMotion() {
        motionTimer?.invalidate()
        motionTimer = nil; anchor = nil; lastMovement = nil
    }
    private func stopFollowing() {
        windowGeneration &+= 1
        followed = nil
        windowEvents.stop()
        stopMotion()
        measured.removeAll()
    }
    private func follow(_ header:JSON?) {
        guard board.wantsDock || board.page == .main else { stopFollowing(); return }
        let next = DockWindow(header)
        if next != followed {
            stopFollowing()
            followed = next
            board.invalidate()
        }
        let stamp = windowGeneration
        windowEvents.changed = { [weak self] focus in
            guard let self, self.showing, self.windowGeneration == stamp else { return }
            if focus {
                self.board.invalidate()
                self.stopMotion()
            }
            // A movement can be the first notification after Cmd-`. Always
            // resample the focused window, never position from event bounds.
            if focus || self.board.wantsDock { self.tick() }
        }
        windowEvents.follow(next)
    }
    private func followMovement() -> Bool {
        guard showing && board.wantsDock && board.placement.isAttached,
              primaryDown(), var h = anchor, let rect = ChatTarget.movingFrame(matching:h)
        else { return false }
        let now = ProcessInfo.processInfo.systemUptime
        if h["x"] as? CGFloat == rect.minX && h["y"] as? CGFloat == rect.minY &&
           h["width"] as? CGFloat == rect.width && h["height"] as? CGFloat == rect.height {
            return lastMovement.map { now-$0 < 0.12 } ?? false
        }
        lastMovement = now
        h["x"] = rect.minX; h["y"] = rect.minY
        h["width"] = rect.width; h["height"] = rect.height
        // This path only moves the panel. It cannot update the chat binding.
        position(h,reset:false,reveal:false)
        return true
    }
    func tick() {
        if (automatic || session) && !board.login && board.loginKnown && !board.installing && !board.saving && !ChatTarget.hostRunning() {
            if goneAt == nil { goneAt = Date() }
            if let goneAt, Date().timeIntervalSince(goneAt)>12 { NSApp.terminate(nil) }
        } else { goneAt = nil }
        guard showing && (board.wantsDock || board.page == .main) else { return }
        if board.wantsDock && followMovement() { return }
        let header = board.readTarget(measureDock:board.wantsDock)
        follow(header)
        if board.page == .main { board.inspect(header) }
        if board.wantsDock { position(header,reset:false,reveal:false) }
        if panel.isVisible && board.page == .main { board.refresh(force:false) }
    }
    private func layout(reset:Bool, reveal:Bool = true) {
        guard showing else { return }
        let header = board.wantsDock || board.page == .main ? board.readTarget(measureDock:board.wantsDock) : nil
        follow(header)
        if board.page == .main { board.inspect(header) }
        position(header,reset:reset,reveal:reveal)
    }
    // SwiftUI reports the height of the padded document, not the viewport.
    // Ignore delayed measurements from a different page or column.
    private func fit(_ page:Board.Page, _ size:CGSize) {
        guard showing, board.page == page, abs(panel.frame.width-size.width)<0.5,
              size.height.isFinite, size.height>0, !board.placement.isHidden else { return }
        if board.placement.isAttached, let anchor {
            guard measured[page] != size else {return}
            // Focus can change before the next AX notification. A preference
            // callback must not pull the panel back to the previous window.
            guard ChatTarget.movingFrame(matching:anchor) != nil else { tick(); return }
            measured[page] = size
            position(anchor,reset:false,reveal:false)
        } else if page != .main {
            let frame = panel.frame
            let room = frame.maxY-(panel.screen?.visibleFrame.minY ?? frame.minY)
            let h = min(max(140,ceil(size.height)), max(140,room),panel.maxSize.height)
            if abs(frame.height-h) >= 0.5 {
                setFrame(CGRect(x:frame.minX,y:frame.maxY-h,width:frame.width,height:h))
            }
        }
    }
    private func position(_ header:JSON?, reset:Bool, reveal:Bool) {
        let previous = board.placement
        let next = previous.next(requested:board.wantsDock, reveal:reveal,
                                 trusted:ChatTarget.isTrusted, header:header,
                                 screens:NSScreen.screens.map { $0.visibleFrame }, contentSize:measured[board.page],
                                 targetIssue:board.targetIssue)
        if next != previous {
            board.placement = next
            bar.button?.toolTip = next.hint.isEmpty ? panel.title : next.hint
        }
        if next.isAttached {
            anchor = header
            if motionTimer == nil { startMotionTimer() }
        } else { stopMotion() }
        switch next {
        case .hidden:
            if panel.isVisible { panel.orderOut(nil) }
            return
        case .attached(let rect):
            if !previous.isAttached {
                saveFrame?.cancel(); independentHome = nil
                panel.minSize = NSSize(width:188,height:140)
                panel.hasShadow = false
                panel.styleMask.remove(.resizable)
                panel.level = .floating
            }
            if panel.frame != rect { setFrame(rect) }
            if reveal || !panel.isVisible { panel.orderFrontRegardless() }
            return
        case .independent, .waiting:
            if !reveal && !reset && !previous.isAttached && !previous.isHidden { return }
        }
        let restore = reset || previous.isAttached || previous.isHidden
        panel.level = board.prefs.pin ? .floating : .normal
        panel.hasShadow = true
        panel.minSize = NSSize(width:274,height:board.page == .main ? 254 : 140)
        if board.page == .main { panel.styleMask.insert(.resizable) }
        else { panel.styleMask.remove(.resizable) }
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
        if board.page == .main {
            if !restore, let independentHome { setFrame(independentHome) }
            independentHome = nil
        } else if independentHome == nil || restore {
            independentHome = panel.frame
        }
        panel.orderFrontRegardless()
    }
    private func setFrame(_ rect:NSRect) {
        repositioning = true; panel.setFrame(rect,display:true); repositioning = false
    }
    func windowDidMove(_ notification: Notification) { remember() }
    func windowDidEndLiveResize(_ notification:Notification) { remember() }
    private func remember() {
        guard showing && !repositioning && !board.prefs.dock && board.page == .main && board.prefs.remember else { return }
        // Capture the independent frame before a display switch can move it.
        board.prefs.frame = NSStringFromRect(panel.frame)
        saveFrame?.cancel()
        let work = DispatchWorkItem { [weak self] in
            guard let self, !self.board.prefs.dock && self.board.page == .main && self.board.prefs.remember else { return }
            self.board.persist()
        }
        saveFrame = work; DispatchQueue.main.asyncAfter(deadline:.now()+0.25,execute:work)
    }
}
