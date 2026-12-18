import AppKit
import Darwin

#if !LIVE_DOCK
// The host, AX notifications and mouse input are simulated. No observer is
// registered against another app or the runner's actual foreground window.
final class HostEvents: DockObserving {
    var changed: (Bool) -> Void = { _ in }
    private(set) var active: DockWindow?
    private(set) var stops = 0
    func follow(_ window: DockWindow?) { active = window }
    func stop() { active = nil; stops += 1 }
}

struct ChatTarget {
    static var isTrusted = true
    static func hostRunning() -> Bool { true }
    static var sample: JSON?
    static var host: NSWindow?
    static var reads = 0
    static func current(measureDock:Bool = false, onFailure:(String)->Void = { _ in }) -> JSON? {
        reads += 1
        if sample == nil { onFailure("未读到 Codex 界面") }
        return sample
    }
    static func movingFrame(matching header: JSON) -> CGRect? {
        guard DockWindow(header) == DockWindow(sample) else { return nil }
        return host?.frame
    }
    static func updateHeader(bottom:CGFloat = 198, width:CGFloat = 300, focus:String = "A", count:Int = 1) {
        guard let r = host?.frame else { sample = nil; return }
        let rail = DockRail(card:CGRect(x:r.width-width-8,y:54,width:width,height:bottom-54),
                            window:CGRect(origin:.zero,size:r.size))!
        sample = ["dockRail":rail,"x":r.minX, "y":r.minY, "width":r.width, "height":r.height,
                  "pid":42,"hwnd":"shared-hash","macFocusID":focus,"title":"Sample",
                  "canDock":true, "macWindowCount":count]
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
                  let r = CGRect(dictionaryRepresentation:bounds), r.width >= 188, r.height >= 140 else { return nil }
            return r
        }
        guard let b = panels.first, panels.count == 1 else { require(false,"Expected a visible board."); return }
        let gap = b.minY-(host.minY+rail.bottom)
        let trailing = (host.maxX-rail.inset)-b.maxX
        let leading = b.minX-(host.maxX-rail.inset-rail.width)
        let available = host.height-rail.bottom-20
        let compact = rail.width < 260 || available < 345
        print("cardWidth=\(rail.width) panelWidth=\(b.width) panelHeight=\(b.height) gap=\(gap) leading=\(leading) trailing=\(trailing)")
        require(available >= 260 && rail.width >= 188 && host.contains(b) && b.maxY <= host.maxY-7.5 && abs(gap-12)<1 && abs(trailing)<1 && leading >= -0.5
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
        let multi = CommandLine.arguments.contains("--multi-window")
        let w:CGFloat = multi ? min(screen.width-50,1100) : 1200
        let h:CGFloat = multi ? min(screen.height-34,620) : 620
        let base = NSRect(x:screen.maxX-w-(multi ? 10 : 50),y:screen.maxY-h-20,width:w,height:h)
        let host = NSWindow(contentRect:base,styleMask:.borderless,backing:.buffered,defer:false)
        let events = HostEvents()
        let desktop = Desktop(relay,events:events), panel = desktop.panel, board = desktop.board
        var dragging = false
        desktop.primaryDown = { dragging }
        panel.alphaValue = 0
        panel.ignoresMouseEvents = true
        board.prefs.dock = true
        desktop.applicationDidFinishLaunching(Notification(name:NSApplication.didFinishLaunchingNotification))
        desktop.bar.isVisible = false
        defer { desktop.applicationWillTerminate(Notification(name:NSApplication.willTerminateNotification)) }
        func check(_ step:String, bottom:CGFloat = 198) {
            guard let h = ChatTarget.host?.frame else { require(false,"no simulated host"); return }
            let b = panel.frame
            require(board.placement.isAttached && panel.isVisible && !panel.styleMask.contains(.resizable)
                && abs(h.maxX-b.maxX-8)<1 && abs(h.maxY-b.maxY-bottom-12)<1
                && b.height >= 140 && b.minY >= h.minY+7.5,step)
        }
        // SwiftUI publishes content measurements after the first layout pass.
        func settle() {
            panel.contentView?.layoutSubtreeIfNeeded()
            RunLoop.main.run(until:Date(timeIntervalSinceNow:0.14))
            panel.contentView?.layoutSubtreeIfNeeded()
        }
        func overflowingScrollView(_ view:NSView?) -> NSScrollView? {
            guard let view else { return nil }
            if let scroll = view as? NSScrollView, let document = scroll.documentView,
               scroll.documentVisibleRect.height > 0,
               document.bounds.height > scroll.documentVisibleRect.height+1 { return scroll }
            for child in view.subviews {
                if let found = overflowingScrollView(child) { return found }
            }
            return nil
        }
        func checkScroll(_ step:String) {
            guard let scroll = overflowingScrollView(panel.contentView), let document = scroll.documentView else {
                require(false,step + " has no scrollable content")
                return
            }
            let visible = scroll.documentVisibleRect
            let start = scroll.contentView.bounds.origin
            let end = document.bounds.maxY-visible.height
            let y = abs(visible.minY-end) > 1 ? end : document.bounds.minY
            scroll.contentView.scroll(to:NSPoint(x:start.x,y:y))
            scroll.reflectScrolledClipView(scroll.contentView)
            require(abs(scroll.documentVisibleRect.minY-visible.minY)>1,step + " cannot scroll")
            scroll.contentView.scroll(to:start)
            scroll.reflectScrolledClipView(scroll.contentView)
        }
        require(panel.isVisible && board.placement.hint == "未读到 Codex 界面","initial wait")
        if multi {
            // These off-stage NSWindows share a PID, title and hash. Select a
            // rail that fits the runner's screen, without changing its display.
            board.groups = [QuotaGroup(["name":"Sample","rows":(1...8).map { ["label":"Window \($0)"] }])]
            let other = NSWindow(contentRect:base.offsetBy(dx:-32,dy:-10),
                                 styleMask:.borderless,backing:.buffered,defer:false)
            let railWidth:CGFloat = min(300,w-548)
            require(railWidth >= 188,"the multi-window fixture needs a visible frame at least 786 points wide")
            func activate(_ window:NSWindow, _ focus:String, bottom:CGFloat) {
                ChatTarget.host = window
                ChatTarget.updateHeader(bottom:bottom,width:railWidth,focus:focus,count:2)
                events.changed(true)
                require(events.active?.focus == focus,"subscription must track " + focus)
                check("immediate focus " + focus,bottom:bottom)
            }
            activate(host,"A",bottom:100)
            settle()
            let oldEvent = events.changed
            let before = events.stops
            board.onMeasure(.main,CGSize(width:panel.frame.width,height:141))
            board.mode = ["available":true,"token":"old"]
            dragging = true
            activate(other,"B",bottom:136)
            require(events.stops > before && !board.canChange,"discard previous binding and subscription")
            let oldB = events.changed
            let reads = ChatTarget.reads
            host.setFrame(base.offsetBy(dx:-8,dy:-10),display:false)
            oldEvent(false)
            oldEvent(true)
            require(ChatTarget.reads == reads,"ignore queued notifications from first host")
            dragging = false
            settle()
            check("old movement and measurement ignored",bottom:136)
            require(panel.frame.height > 142,"ignore old short content on same-width switch")

            ChatTarget.sample?["canDock"] = false
            ChatTarget.sample?["dockBlocker"] = "sidebar"
            events.changed(false)
            require(!panel.isVisible && board.placement.isHidden,"yield to second window sidebar")
            activate(host,"A2",bottom:100)
            board.mode = ["available":true,"token":"fresh"]
            oldB(true)
            oldEvent(true)
            require(board.canChange,"stale A and B callbacks cannot invalidate the new A")
            board.mode = [:]
            ChatTarget.sample = nil
            events.changed(true)
            require(!panel.isVisible && board.placement.isHidden,"yield to obscuring sheet")
            activate(other,"B2",bottom:136)
            board.open(.help)
            activate(host,"A3",bottom:100)
            settle()
            check("follow focus on help page",bottom:100)
            require(board.page == .help,"retain page across focus change")
            board.open(.main)
            board.setDisplay(false)
            let standalone = panel.frame
            board.mode = ["available":true,"token":"stale"]
            ChatTarget.host = other
            ChatTarget.updateHeader(bottom:136,width:railWidth,focus:"B3",count:2)
            events.changed(true)
            require(events.active?.focus == "B3" && !board.canChange && panel.frame == standalone,
                    "independent board should recheck without moving")
            board.setDisplay(true)
            check("dock again on current host",bottom:136)
            let last = events.changed
            desktop.hide()
            last(true)
            require(!panel.isVisible && events.active == nil,"late events must respect explicit hide")
            print("PASS: native NSPanel, simulated focus A/B/A, stale callbacks, occlusion, help and independent mode")
            return
        }
        ChatTarget.host = host
        ChatTarget.updateHeader()
        desktop.tick()
        check("automatic recovery")
        require(board.targetIssue.isEmpty, "clear the failed probe after recovery")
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
        desktop.hide()
        desktop.tick()
        require(!panel.isVisible,"respect explicit hide")
        for _ in 0..<3 { desktop.reveal(); check("reveal") }

        // Establish a known independent frame. No docked navigation, resize or
        // focus transition may replace the saved location or display preference.
        board.setDisplay(false)
        let independent = NSRect(x:screen.maxX-385,y:screen.maxY-445,width:345,height:410)
        panel.setFrame(independent,display:false)
        desktop.windowDidMove(Notification(name:NSWindow.didMoveNotification,object:panel))
        board.setDisplay(true)
        check("switch immediately")
        let stored = board.prefs.frame
        require(stored.map { NSRectFromString($0) } == independent,"capture independent frame")
        host.setFrame(base,display:false)
        ChatTarget.updateHeader()
        desktop.tick()
        settle()

        func verifyPage(_ page:Board.Page, width:CGFloat, bottom:CGFloat = 198) {
            settle()
            let step = "\(page) at \(width) pt"
            require(board.page == page && board.prefs.dock && board.prefs.frame == stored,step + " changed preferences")
            check(step,bottom:bottom)
            require(abs(panel.frame.width-width)<1,step + " changed column width")
        }
        func navigate(width:CGFloat) {
            ChatTarget.updateHeader(width:width)
            desktop.tick()
            for page in [Board.Page.main,.settings,.update,.help] {
                if page != .main { board.open(page) }
                verifyPage(page,width:width)
                ChatTarget.sample = nil
                desktop.tick()
                require(!panel.isVisible && board.placement.isHidden && board.page == page,
                        "yield on focus loss from \(page)")
                ChatTarget.updateHeader(width:width)
                desktop.tick()
                verifyPage(page,width:width)
                if page == .settings { board.draft.dock = false }
                if page != .main {
                    board.open(.main)
                    verifyPage(.main,width:width)
                }
            }
        }
        navigate(width:300)
        // The same page must grow and shrink with async results. Make the
        // update response deliberately longer than the space below the card.
        board.open(.update)
        verifyPage(.update,width:300)
        require(!board.checking,"isolated update completion")
        let short:JSON = ["status":"current","installed":relay.version,"latest":relay.version]
        board.update = short
        verifyPage(.update,width:300)
        let shortHeight = panel.frame.height
        board.update["message"] = String(repeating:"Synthetic update detail\n",count:45)
        verifyPage(.update,width:300)
        let longHeight = panel.frame.height
        require(longHeight > shortHeight+1,"update did not grow with its content")
        checkScroll("long update")
        board.update = short
        verifyPage(.update,width:300)
        require(abs(panel.frame.height-shortHeight)<2,"update did not shrink after removing details")
        board.open(.main)
        verifyPage(.main,width:300)
        navigate(width:188)

        // Constrain the column independently of the selected page. A short
        // but usable rail must keep its anchor while the help text scrolls.
        ChatTarget.updateHeader(bottom:340,width:188)
        desktop.tick()
        board.open(.help)
        verifyPage(.help,width:188,bottom:340)
        require(panel.frame.height <= 260.5,"short rail overflow")
        checkScroll("short help")
        board.open(.main)
        verifyPage(.main,width:188,bottom:340)
        ChatTarget.updateHeader()
        desktop.tick()
        board.open(.settings)
        verifyPage(.settings,width:300)
        board.save(board.draft,board.login,reset:false)
        verifyPage(.main,width:300)
        board.setDisplay(false)
        settle()
        require(panel.frame == independent && panel.styleMask.contains(.resizable),"restore independent frame")
        board.open(.settings)
        settle()
        require(panel.frame.width == independent.width && panel.frame.maxY == independent.maxY
            && panel.frame.height < independent.height,"independent settings should fit their contents")
        board.open(.main)
        settle()
        require(panel.frame == independent && board.prefs.frame == stored,"restore standalone size after navigation")
        let saved = try? JSONDecoder().decode(Preferences.self,from:Data(contentsOf:board.prefsFile))
        require(!board.prefs.dock && board.prefs.frame == stored && saved?.dock == false && saved?.frame == stored,
                "preserve independent preference")
        print("PASS: native panel, simulated host, timer, 61 movement samples, release, recovery, all pages at 300/188 pt, scrolling, dynamic height, reopen and independent frame")
    }
    #endif
}
