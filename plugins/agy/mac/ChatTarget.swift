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

    private struct Header {
        var titleMatches = false
        var chatToolbar = false
        var project = ""
        var tabsClosed = false
        var mainContent = false
        var mainFrame: CGRect?
        var main: AXUIElement?
        var obscured = false
        var remaining = 110
    }

    // AX uses the top left of the primary display as the global origin.
    // Secondary screens retain their signed offsets, including above and left.
    static func appKitFrame(_ bounds: CGRect, primaryHeight: CGFloat) -> CGRect {
        CGRect(x: bounds.minX, y: primaryHeight - bounds.maxY, width: bounds.width, height: bounds.height)
    }

    private static func isDialog(_ role: String, _ subrole: String) -> Bool {
        role == "AXSheet" || role == "AXDialog" ||
            ["AXDialog", "AXSystemDialog", "AXApplicationAlert", "AXApplicationAlertDialog"].contains(subrole)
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
            if isDialog(role, subrole) || role == "AXImage" || role == "AXWindow" { return false }
            if subrole == "AXLandmarkMain" || subrole == "AXLandmarkBanner" { inChat = true }
            node = attribute(element, kAXParentAttribute)
        }
        return false
    }

    // Walk the browser chrome and banner only. The chat transcript, sidebar
    // contents and text editor are deliberately excluded from the traversal.
    private static func inspect(_ element: AXUIElement, title: String, window: CGRect,
                                depth: Int, inBanner: Bool, inToolbar: Bool, header: inout Header) {
        guard depth < 25, header.remaining > 0 else { return }
        header.remaining -= 1
        let role = text(element, kAXRoleAttribute)
        let subrole = text(element, kAXSubroleAttribute)
        if isDialog(role, subrole) {
            header.obscured = true
            return
        }
        if subrole == "AXLandmarkMain" {
            header.mainFrame = header.mainContent ? nil : frame(element)
            header.main = header.mainContent ? nil : element
            header.mainContent = true
            return
        }
        if !inBanner && role == "AXImage", let image = frame(element),
           image.width >= window.width * 0.4 || image.height >= window.height * 0.4 {
            header.obscured = true
            return
        }
        if subrole == "AXLandmarkComplementary" || role == "AXTextArea" || role == "AXTextField" { return }
        let banner = inBanner || subrole == "AXLandmarkBanner"
        var toolbar = inToolbar
        if banner && role == "AXToolbar" {
            let label = text(element, kAXDescriptionAttribute)
            toolbar = ["聊天工具栏", "Chat toolbar", "Conversation toolbar"].contains(label)
            header.chatToolbar = header.chatToolbar || toolbar
        }
        if toolbar && role == "AXStaticText" {
            if !title.isEmpty && text(element, kAXValueAttribute) == title { header.titleMatches = true }
            return
        }
        if banner && ["AXImage", "AXButton", "AXCheckBox", "AXPopUpButton"].contains(role) {
            let label = text(element, kAXDescriptionAttribute)
            if toolbar && !title.isEmpty && label == title { header.titleMatches = true }
            for prefix in ["项目：", "项目:", "Project:"] where label.hasPrefix(prefix) {
                header.project = String(label.dropFirst(prefix.count)).trimmingCharacters(in: .whitespaces)
            }
            if ["显示标签页", "显示右侧栏", "Show tabs", "Show right sidebar"].contains(label) {
                // Electron may expose an empty AXValue; the action label
                // names the next action and changes to Hide when expanded.
                header.tabsClosed = (attribute(element, kAXValueAttribute) as? NSNumber)?.boolValue != true
            }
            return
        }
        if !banner && depth > 8, let region = frame(element),
           region.minY > window.minY + 100 || region.width < 20 { return }
        if role == "AXStaticText" || role == "AXLink" || role == "AXImage" { return }
        for child in children(element) {
            inspect(child, title: title, window: window, depth: depth + 1,
                    inBanner: banner, inToolbar: toolbar, header: &header)
        }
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
              String(CFHash(focused)) == header["hwnd"] as? String else { return nil }
        let window = focused as! AXUIElement
        guard (attribute(window,kAXMinimizedAttribute) as? Bool) == false,
              text(window,kAXTitleAttribute) == header["windowTitle"] as? String,
              let bounds = frame(window) else { return nil }
        return appKitFrame(bounds,primaryHeight:CGDisplayBounds(CGMainDisplayID()).height)
    }

    static func current(measureDock:Bool = false) -> [String: Any]? {
        guard let app = NSWorkspace.shared.frontmostApplication, app.bundleIdentifier == bundleID,
              let launched = app.launchDate, isTrusted else { return nil }
        let pid = app.processIdentifier
        let ax = AXUIElementCreateApplication(pid)
        AXUIElementSetMessagingTimeout(ax, 0.15)
        guard let focused = attribute(ax, kAXFocusedWindowAttribute),
              CFGetTypeID(focused) == AXUIElementGetTypeID() else { return nil }
        let window = focused as! AXUIElement
        guard text(window, kAXSubroleAttribute) == kAXStandardWindowSubrole,
              (attribute(window, kAXMinimizedAttribute) as? Bool) == false,
              let bounds = frame(window), bounds.width > 200, bounds.height > 120 else { return nil }
        let title = text(window, kAXTitleAttribute)
        let windows = attribute(ax, kAXWindowsAttribute) as? [AXUIElement] ?? []
        let count = windows.filter { text($0, kAXSubroleAttribute) == kAXStandardWindowSubrole }.count
        var header = Header()
        inspect(window, title: title, window: bounds, depth: 0, inBanner: false,
                inToolbar: false, header: &header)
        let focusedInChat = unobstructedFocus(ax,in:window)
        let rail = measureDock && count == 1 && header.tabsClosed && focusedInChat
            ? header.main.flatMap { measureRail($0,window:bounds) } : nil
        guard NSWorkspace.shared.frontmostApplication?.processIdentifier == pid,
              let current = attribute(ax, kAXFocusedWindowAttribute), CFEqual(current, window),
              text(window, kAXTitleAttribute) == title, !header.obscured,
              let latest = frame(window) else { return nil }
        let chat = header.chatToolbar && header.titleMatches
        let draft = !chat && header.mainContent &&
            ["", "Codex", "ChatGPT", "新建聊天", "新聊天", "New chat", "New Chat"].contains(title)
        guard chat || draft else { return nil }
        let started = Int64(launched.timeIntervalSince1970 * 1000)
        let key = String(CFHash(window))
        let rect = appKitFrame(latest, primaryHeight: CGDisplayBounds(CGMainDisplayID()).height)
        let blocker: String
        if header.remaining <= 0 || header.mainFrame == nil { blocker = "layout" }
        else if !header.tabsClosed { blocker = "sidebar" }
        else if let main = header.mainFrame, main.width < 760 || main.height < latest.height * 0.7 { blocker = "content" }
        else if let main = header.mainFrame, abs(main.maxX-latest.maxX) > 8 { blocker = "edge" }
        else if !focusedInChat { blocker = "focus" }
        else { blocker = "" }
        var result: [String:Any] = [
            "macOS": true, "pid": Int(pid), "started": started, "hwnd": key,
            "epoch": key, "macWindowCount": count, "title": chat ? title : "",
            "titleButton": chat, "project": header.project, "newChat": draft,
            "canDock": count == 1 && blocker.isEmpty, "dockBlocker":blocker, "windowTitle":title,
            "x": rect.minX, "y": rect.minY,
            "width": rect.width, "height": rect.height
        ]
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
