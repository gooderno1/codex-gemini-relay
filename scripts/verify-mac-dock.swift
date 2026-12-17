import AppKit
import Darwin

// Only the host and mouse input are simulated. The production Desktop,
// Dashboard, preference storage, run loop and floating NSPanel run unchanged.
struct ChatTarget {
    static var isTrusted = true
    static func hostRunning() -> Bool { true }
    static var sample: JSON?
    static var host: NSWindow?
    static func current() -> JSON? { sample }
    static func movingFrame(matching header: JSON) -> CGRect? { host?.frame }
    static func updateHeader() {
        guard let r = host?.frame else { sample = nil; return }
        sample = ["x":r.minX, "y":r.minY, "width":r.width, "height":r.height,
                  "canDock":true, "macWindowCount":1]
    }
}

@main
struct VerifyDock {
    static func require(_ result: Bool, _ detail: String) {
        if !result { fputs("FAIL: " + detail + "\n", stderr); exit(1) }
    }

    // WindowServer coordinates start at the top. Keep window titles, chat
    // contents, absolute positions, and process identifiers out of the output.
    static func live(_ pid: Int) {
        let hosts = NSRunningApplication.runningApplications(withBundleIdentifier:"com.openai.codex")
            .map { Int($0.processIdentifier) }
        let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly,.excludeDesktopElements],kCGNullWindowID) as? [JSON] ?? []
        var panels = [CGRect](), windows = [CGRect]()
        for item in list {
            guard let id = item["kCGWindowOwnerPID"] as? Int, id == pid || hosts.contains(id),
                  let bounds = item["kCGWindowBounds"] as? NSDictionary,
                  let r = CGRect(dictionaryRepresentation:bounds), r.width > 250, r.height > 220 else { continue }
            if id == pid { panels.append(r) }
            else if item["kCGWindowLayer"] as? Int == 0 { windows.append(r) }
        }
        let matches = windows.filter { $0.width >= 1060 && $0.height > 470 }
        guard let h = matches.first, let b = panels.first, panels.count == 1 else {
            require(false,"Bring the Codex chat and the docked board to the foreground.")
            return
        }
        let right = h.maxX-b.maxX, top = b.minY-h.minY
        print("rightInset=\(right) topInset=\(top)")
        require(abs(right-13)<1 && abs(top-80)<1, "Unexpected board position.")
        print("PASS: live window geometry")
    }

    static func main() {
        if CommandLine.arguments.count == 3, CommandLine.arguments[1] == "--live",
           let pid = Int(CommandLine.arguments[2]) { live(pid); return }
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
        func check(_ step:String) {
            let h = host.frame, b = panel.frame
            require(board.placement.isAttached && panel.isVisible && !panel.styleMask.contains(.resizable)
                && abs(h.maxX-b.maxX-13)<1 && abs(h.maxY-b.maxY-80)<1,step)
        }
        require(panel.isVisible && !board.placement.hint.isEmpty,"initial wait")
        ChatTarget.host = host
        ChatTarget.updateHeader()
        desktop.tick()
        check("automatic recovery")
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
}
