import AppKit
import ApplicationServices

/// Reads the active window's toolbar and right-hand layout. The Node side verifies
/// the displayed title against the local route before it issues a switch token.
struct ChatTarget {
    private static let bundleID = "com.openai.codex"

    static var isTrusted: Bool { AXIsProcessTrusted() }

    static func hostRunning() -> Bool {
        NSRunningApplication.runningApplications(withBundleIdentifier: bundleID)
            .contains { !$0.isTerminated }
    }

    private static func attribute(_ element: AXUIElement, _ key: String) -> CFTypeRef? {
        var value: CFTypeRef?
        guard AXUIElementCopyAttributeValue(element, key as CFString, &value) == .success
        else { return nil }
        return value
    }

    private static func children(_ element: AXUIElement) -> [AXUIElement] {
        attribute(element, kAXChildrenAttribute) as? [AXUIElement] ?? []
    }

    private static func frame(_ element: AXUIElement) -> CGRect? {
        guard let origin = attribute(element, kAXPositionAttribute),
              let size = attribute(element, kAXSizeAttribute),
              CFGetTypeID(origin) == AXValueGetTypeID(), CFGetTypeID(size) == AXValueGetTypeID()
        else { return nil }
        var point = CGPoint.zero
        var dimensions = CGSize.zero
        guard AXValueGetValue(origin as! AXValue, .cgPoint, &point),
              AXValueGetValue(size as! AXValue, .cgSize, &dimensions)
        else { return nil }
        return CGRect(origin: point, size: dimensions)
    }

    private static func text(_ element: AXUIElement, _ key: String) -> String {
        (attribute(element, key) as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private struct NativeElement: HeaderElement {
        let node: AXUIElement
        func string(_ key: String) -> String {
            if key == kAXURLAttribute || key == kAXDocumentAttribute {
                let raw = ChatTarget.attribute(node,key)
                return (raw as? URL)?.absoluteString ?? (raw as? String) ?? ""
            }
            return ChatTarget.text(node, key)
        }
        var bounds: CGRect? { ChatTarget.frame(node) }
        var descendants: [NativeElement] { ChatTarget.children(node).map { NativeElement(node: $0) } }
        var pressed: Bool { (ChatTarget.attribute(node, kAXValueAttribute) as? NSNumber)?.boolValue == true }
        var classes: [String] { ChatTarget.attribute(node, "AXDOMClassList") as? [String] ?? [] }
    }

    // A trusted reader may initially see just the native Electron shell.
    // Request its web accessibility tree and let the next foreground poll
    // read it. Never prompt for trust, disable AX or reuse a previous header.
    private static var lastRequest: (pid: pid_t, started: Date, time: TimeInterval)?
    private static func requestWebTree(_ ax: AXUIElement, pid: pid_t, started: Date) {
        let now = ProcessInfo.processInfo.systemUptime
        if let last = lastRequest, last.pid == pid, last.started == started, now - last.time < 10 { return }
        guard isTrusted, NSWorkspace.shared.frontmostApplication?.processIdentifier == pid else { return }
        lastRequest = (pid, started, now)
        AXUIElementSetAttributeValue(ax, "AXManualAccessibility" as CFString, true as CFTypeRef)
    }

    // AX uses the top left of the primary display as the global origin.
    // Secondary screens retain their signed offsets, including above and left.
    static func appKitFrame(_ bounds: CGRect, primaryHeight: CGFloat) -> CGRect {
        CGRect(x: bounds.minX, y: primaryHeight - bounds.maxY, width: bounds.width, height: bounds.height)
    }

    // Check roles on the focus path, never text or the contents of the chat.
    // A web lightbox may live inside the main landmark or in a separate portal.
    private static func unobstructedFocus(_ app: AXUIElement, in window: AXUIElement) -> Bool {
        var node = attribute(app, kAXFocusedUIElementAttribute)
        var inChat = false
        for _ in 0..<50 {
            guard let value = node, CFGetTypeID(value) == AXUIElementGetTypeID() else { return false }
            let element = value as! AXUIElement
            if CFEqual(element, window) { return inChat }
            let role = text(element, kAXRoleAttribute)
            let subrole = text(element, kAXSubroleAttribute)
            if ChatHeader<NativeElement>.isDialog(role, subrole) || role == "AXImage" || role == "AXWindow" { return false }
            if subrole == "AXLandmarkMain" || subrole == "AXLandmarkBanner" { inChat = true }
            node = attribute(element, kAXParentAttribute)
        }
        return false
    }

    // AX hashes can collide. Keep the actual focused element on the main
    // run loop and issue a new identity on every observed window change.
    private static var focus: (window:AXUIElement, id:String)?
    private static func focusID(_ window: AXUIElement) -> String {
        if let focus, CFEqual(focus.window,window) { return focus.id }
        let id = UUID().uuidString
        focus = (window,id)
        return id
    }

    // Only refresh geometry for a previously identified window. No cached
    // frame is ever used to grant a chat action or select another window.
    static func movingFrame(matching header: [String: Any]) -> CGRect? {
        guard let app = NSWorkspace.shared.frontmostApplication,
              app.bundleIdentifier == bundleID, isTrusted,
              let pid = header["pid"] as? Int, pid == Int(app.processIdentifier),
              let launch = app.launchDate,
              header["started"] as? Int64 == Int64(launch.timeIntervalSince1970 * 1000) else { return nil }
        let ax = AXUIElementCreateApplication(app.processIdentifier)
        AXUIElementSetMessagingTimeout(ax,0.06)
        guard let focused = attribute(ax,kAXFocusedWindowAttribute),
              CFGetTypeID(focused) == AXUIElementGetTypeID(),
              String(CFHash(focused)) == header["hwnd"] as? String,
              let focus, focus.id == header["macFocusID"] as? String,
              CFEqual(focused,focus.window) else { return nil }
        let window = focused as! AXUIElement
        guard (attribute(window,kAXMinimizedAttribute) as? Bool) == false,
              text(window,kAXTitleAttribute) == header["windowTitle"] as? String,
              let bounds = frame(window) else { return nil }
        return appKitFrame(bounds,primaryHeight:CGDisplayBounds(CGMainDisplayID()).height)
    }

    static func current(measureDock: Bool = false, onFailure: (String) -> Void = { _ in }) -> [String: Any]? {
        func failed(_ reason: String) -> [String: Any]? { onFailure(reason); return nil }
        guard isTrusted else { return failed("请在系统设置中为看板开启辅助功能权限。") }
        guard let app = NSWorkspace.shared.frontmostApplication, app.bundleIdentifier == bundleID,
              let launched = app.launchDate else { return failed("请点回 Codex 中的目标聊天。") }
        let pid = app.processIdentifier
        let ax = AXUIElementCreateApplication(pid)
        AXUIElementSetMessagingTimeout(ax, 0.15)
        guard let focused = attribute(ax, kAXFocusedWindowAttribute),
              CFGetTypeID(focused) == AXUIElementGetTypeID() else {
            requestWebTree(ax, pid:pid, started:launched)
            return failed("未读到 Codex 当前窗口，请点回聊天区域后重试。")
        }
        let window = focused as! AXUIElement
        guard text(window, kAXSubroleAttribute) == kAXStandardWindowSubrole,
              (attribute(window, kAXMinimizedAttribute) as? Bool) == false,
              let bounds = frame(window), bounds.width > 200, bounds.height > 120
        else { return failed("请恢复 Codex 主窗口并关闭对话框。") }
        let title = text(window, kAXTitleAttribute)
        let windows = attribute(ax, kAXWindowsAttribute) as? [AXUIElement] ?? []
        let standard = windows.filter { text($0, kAXSubroleAttribute) == kAXStandardWindowSubrole }
        guard standard.contains(where:{ CFEqual($0,window) }) else {
            return failed("正在确认前台 Codex 窗口，稍后自动重试。")
        }
        let header = ChatHeader(NativeElement(node:window), title:title, window:bounds)
        if header.needsAccessibility { requestWebTree(ax, pid:pid, started:launched) }
        let chatTitle = header.chatTitle
        let draft = header.draft
        guard chatTitle != nil || draft else { return failed(header.issue) }
        let mainFrame = header.main?.bounds
        let focusedInChat = unobstructedFocus(ax,in:window)
        let rail = measureDock && header.tabsClosed && focusedInChat
            ? header.main.flatMap { measureRail($0.node,window:bounds) } : nil
        guard NSWorkspace.shared.frontmostApplication?.processIdentifier == pid,
              let current = attribute(ax, kAXFocusedWindowAttribute), CFEqual(current, window),
              text(window, kAXTitleAttribute) == title, let latest = frame(window)
        else { return failed("Codex 正在切换窗口或聊天，稍后自动重试。") }
        let started = Int64(launched.timeIntervalSince1970 * 1000)
        let key = String(CFHash(window))
        let rect = appKitFrame(latest, primaryHeight: CGDisplayBounds(CGMainDisplayID()).height)
        let blocker: String
        if mainFrame == nil { blocker = "layout" }
        else if !header.tabsClosed { blocker = "sidebar" }
        else if let main = mainFrame, main.width < 760 || main.height < latest.height * 0.7 { blocker = "content" }
        else if let main = mainFrame, abs(main.maxX-latest.maxX) > 8 { blocker = "edge" }
        else if !focusedInChat { blocker = "focus" }
        else { blocker = "" }
        var result: [String:Any] = [
            "macOS": true, "pid": Int(pid), "started": started, "hwnd": key,
            "epoch": key, "macFocusID":focusID(window), "macWindowCount": standard.count, "title": chatTitle ?? "",
            "titleButton": chatTitle != nil, "project": header.project, "newChat": draft,
            "canDock": blocker.isEmpty, "dockBlocker":blocker, "windowTitle":title,
            "x": rect.minX, "y": rect.minY,
            "width": rect.width, "height": rect.height
        ]
        switch header.document {
        case .shell: break
        case .local(let path): result["macDocumentRoute"] = path
        case .unsupported: result["macDocumentRoute"] = "unsupported"
        }
        if let rail, latest == bounds, blocker.isEmpty { result["dockRail"] = rail }
        return result
    }

    // Follow only containers that reach the outer edge of the chat. Match
    // section buttons inside a card, never message values or editor text.
    private static func measureRail(_ main:AXUIElement, window:CGRect) -> DockRail? {
        let headings:Set<String> = ["来源","來源","更改","变更","變更","输出内容","輸出內容","Sources","Changes","Outputs"]
        var budget = 72
        func visit(_ node:AXUIElement, _ depth:Int, _ path:[CGRect]) -> DockRail? {
            guard depth < 20, budget > 0 else {return nil}
            budget -= 1
            let role = text(node,kAXRoleAttribute)
            let button = role == "AXButton" || role == "AXDisclosureTriangle"
            guard button || ["AXGroup","AXSplitGroup","AXScrollArea","AXToolbar"].contains(role),
                  let r = frame(node), r.intersects(window) else {return nil}
            if button {
                guard r.midX > window.midX, let rail = DockRail.locate(path:path,window:window),
                      headings.contains(text(node,kAXDescriptionAttribute)) || headings.contains(text(node,kAXTitleAttribute))
                else {return nil}
                return rail
            }
            guard r.maxX >= window.maxX-64, r.width >= 100, r.minY <= window.minY+300 else {return nil}
            // The host puts the rail after the transcript. Inside the rail,
            // visit the topmost headings before any potentially long lists.
            let items = children(node)
            let candidates = r.minX >= window.midX ? Array(items.prefix(12)) : Array(items.suffix(12).reversed())
            for child in candidates {
                if let result = visit(child,depth+1,path+[r]) {return result}
            }
            return nil
        }
        return visit(main,0,[])
    }
}
