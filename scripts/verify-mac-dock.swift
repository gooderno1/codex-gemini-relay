import AppKit
import Darwin

#if !LIVE_DOCK
// Only the host and mouse input are simulated. The production Desktop,
// Dashboard, preference storage, run loop and floating NSPanel run unchanged.
struct ChatTarget {
    static var isTrusted = true
    static func hostRunning() -> Bool { true }
    static var sample: JSON?
    static var host: NSWindow?
    static func current(measureDock:Bool = false) -> JSON? { sample }
    static func movingFrame(matching header: JSON) -> CGRect? { host?.frame }
    static func updateHeader(bottom:CGFloat = 198) {
        guard let r = host?.frame else { sample = nil; return }
        let rail = DockRail(card:CGRect(x:r.width-308,y:54,width:300,height:bottom-54),
                            window:CGRect(origin:.zero,size:r.size))!
        sample = ["dockRail":rail,"x":r.minX, "y":r.minY, "width":r.width, "height":r.height,
                  "canDock":true, "macWindowCount":1]
    }
}
#endif

@main
struct VerifyDock {
    static func require(_ result: Bool, _ detail: String) {
        if !result { fputs("FAIL: " + detail + "\n", stderr); exit(1) }
    }

    #if LIVE_DOCK
    // Compare two independent measurements: the host's AX card and the
    // installed panel's WindowServer bounds. Report only relative distances.
    static func main() {
        guard CommandLine.arguments.count == 3, let pid = Int(CommandLine.arguments[2]),
              let sample = ChatTarget.current(measureDock:true), sample.flag("canDock"),
              let rail = sample["dockRail"] as? DockRail,
              let x = sample["x"] as? CGFloat, let y = sample["y"] as? CGFloat,
              let w = sample["width"] as? CGFloat, let h = sample["height"] as? CGFloat
        else { require(false,"Bring a Codex chat with a visible Sources, Changes or Outputs card to the foreground."); return }
        let host = CGRect(x:x,y:CGDisplayBounds(CGMainDisplayID()).height-y-h,width:w,height:h)
        let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly,.excludeDesktopElements],kCGNullWindowID) as? [JSON] ?? []
        let panels = list.compactMap { item -> CGRect? in
            guard item["kCGWindowOwnerPID"] as? Int == pid,
                  let bounds = item["kCGWindowBounds"] as? NSDictionary,
                  let r = CGRect(dictionaryRepresentation:bounds), r.width >= 188, r.height >= 254 else { return nil }
            return r
        }
        guard let b = panels.first, panels.count == 1 else { require(false,"Expected a visible board."); return }
        let gap = b.minY-(host.minY+rail.bottom)
        let trailing = (host.maxX-rail.inset)-b.maxX
        let leading = b.minX-(host.maxX-rail.inset-rail.width)
        let compact = rail.width < 260 || host.height-rail.bottom-20 < 345
        print("cardWidth=\(rail.width) panelWidth=\(b.width) gap=\(gap) leading=\(leading) trailing=\(trailing)")
        require(host.contains(b) && abs(gap-12)<1 && abs(trailing)<1 && leading >= -0.5
            && (compact ? b.width == 188 : abs(leading)<1),"The board overlaps or is misaligned with the native card.")
        print("PASS: native card and installed panel align without overlap")
    }
    #else
    static func main() {
        signal(SIGPIPE,SIG_IGN)
        NSApplication.shared.setActivationPolicy(.accessory)
        guard let relay = Relay(), relay.node.path == "/usr/bin/true",
              let screen = NSScreen.main?.visibleFrame, screen.width >= 720, screen.height >= 540
        else { require(false,"Use verify-mac-dock.mjs in a Mac desktop session."); return }
        let base = NSRect(x:screen.maxX-1250,y:screen.maxY-640,width:1200,height:620)
        let host = NSWindow(contentRect:base,styleMask:.borderless,backing:.buffered,defer:false)
        let desktop = Desktop(relay), panel = desktop.panel, board = desktop.board
        var dragging = false
        desktop.primaryDown = { dragging }
        panel.alphaValue = 0
        panel.ignoresMouseEvents = true
        board.prefs.dock = true
        desktop.applicationDidFinishLaunching(Notification(name:NSApplication.didFinishLaunchingNotification))
        defer { desktop.applicationWillTerminate(Notification(name:NSApplication.willTerminateNotification)) }
        func check(_ step:String, bottom:CGFloat = 198) {
            let h = host.frame, b = panel.frame
            require(board.placement.isAttached && panel.isVisible && !panel.styleMask.contains(.resizable)
                && abs(h.maxX-b.maxX-8)<1 && abs(h.maxY-b.maxY-bottom-12)<1,step)
        }
        require(panel.isVisible && !board.placement.hint.isEmpty,"initial wait")
        ChatTarget.host = host
        ChatTarget.updateHeader()
        desktop.tick()
        check("automatic recovery")
        ChatTarget.updateHeader(bottom:280)
        desktop.tick()
        check("expand native card",bottom:280)
        require(panel.frame.width == 188,"fit a compact summary in the same column")
        ChatTarget.updateHeader(bottom:370)
        desktop.tick()
        require(!panel.isVisible && board.placement.isHidden,"no space below native card")
        ChatTarget.updateHeader()
        desktop.tick()
        check("collapse native card")
        require(panel.frame.width == 300,"restore full card")
        dragging = true
        host.setFrame(base.offsetBy(dx:-30,dy:-10),display:false)
        RunLoop.main.run(until:Date(timeIntervalSinceNow:0.25))
        check("follow without AX notifications")
        for i in 0...60 {
            var r = base.offsetBy(dx:-CGFloat(i),dy:-CGFloat(i/2))
            r.size.width -= CGFloat(i*2)
            r.size.height -= CGFloat(i)
            host.setFrame(r,display:false)
            desktop.tick()
            check("drag sample \(i)")
        }
        ChatTarget.updateHeader()
        ChatTarget.sample?["canDock"] = false
        ChatTarget.sample?["dockBlocker"] = "sidebar"
        dragging = false
        RunLoop.main.run(until:Date(timeIntervalSinceNow:0.25))
        require(!panel.isVisible && board.placement.hint.contains("右侧栏"),"revalidate on release")
        ChatTarget.updateHeader()
        desktop.tick()
        check("recover after sidebar")
        board.open(.settings)
        require(!board.placement.isAttached,"open settings")
        board.open(.main)
        check("cancel settings")
        desktop.hide()
        desktop.tick()
        require(!panel.isVisible,"respect explicit hide")
        for _ in 0..<3 { desktop.reveal(); check("reveal") }
        board.setDisplay(false)
        let independent = NSRect(x:screen.maxX-385,y:screen.maxY-445,width:345,height:410)
        panel.setFrame(independent,display:false)
        desktop.windowDidMove(Notification(name:NSWindow.didMoveNotification,object:panel))
        board.setDisplay(true)
        check("switch immediately")
        board.setDisplay(false)
        require(panel.frame == independent && panel.styleMask.contains(.resizable),"restore independent frame")
        print("PASS: native panel, simulated host, timer, 61 movement samples, release, recovery, reopen and independent frame")
    }
    #endif
}
