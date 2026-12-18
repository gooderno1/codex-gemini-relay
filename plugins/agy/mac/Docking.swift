import AppKit

// The focused AX window may change without its process, title, frame or even
// CFHash changing. The reader supplies a fresh identifier on each transition.
struct DockWindow: Equatable {
    let pid: pid_t
    let key: String
    let focus: String

    init?(_ header: JSON?) {
        guard let h = header, let pid = h["pid"] as? Int, let id = pid_t(exactly:pid), id > 0,
              (h["macWindowCount"] as? Int ?? 0) > 0, !h.string("hwnd").isEmpty else { return nil }
        self.pid = id
        key = h.string("hwnd")
        focus = h.string("macFocusID")
    }
}

// AX and the host's right-hand card use top-left coordinates. Store the
// trailing inset so a window drag does not depend on a stale screen origin.
struct DockRail: Equatable {
    let inset:CGFloat
    let bottom:CGFloat
    let width:CGFloat

    init?(card:CGRect, window:CGRect) {
        guard window.width > 0, window.height > 0,
              card.width >= 100, card.width <= window.width * 0.48, card.height >= 28,
              card.minX >= window.midX, card.maxX <= window.maxX,
              card.maxX >= window.maxX-48, card.minY >= window.minY,
              card.minY < window.minY + min(270,window.height*0.55) else { return nil }
        inset = (window.maxX-card.maxX).rounded(.up)
        bottom = (card.maxY-window.minY).rounded(.up)
        width = card.width.rounded(.down)
    }

    // The inner group encloses all sections. Its immediate parent includes
    // the trailing gutter. A single section's header is never the anchor.
    static func locate(path:[CGRect], window:CGRect) -> DockRail? {
        for (parent,card) in zip(path,path.dropFirst()).reversed() {
            guard abs(parent.minX-card.minX) <= 2, abs(parent.minY-card.minY) <= 2,
                  abs(parent.maxY-card.maxY) <= 2, (2...30).contains(parent.maxX-card.maxX),
                  let rail = DockRail(card:card,window:window) else { continue }
            return rail
        }
        return nil
    }

    func position(in window:CGRect, contentSize:CGSize? = nil) -> CGRect? {
        let available = (window.height-bottom-12-8).rounded(.down)
        guard width >= 188, available >= 260, window.width-inset-width >= 540 else { return nil }
        let narrow = width < 260 || available < 345
        // Choose the column before fitting the content. A short page should
        // never change the width or flip a summary back to the full table.
        let w = narrow ? 188 : width
        let natural = contentSize.flatMap { abs($0.width-w)<0.5 ? ceil($0.height) : nil }
        let h = min(available,max(140,natural ?? (narrow ? 300 : 390)))
        return CGRect(x:window.maxX-inset-w,y:window.maxY-bottom-12-h,width:w,height:h)
    }
}

// The saved preference requests docking. A missing window or a blocked right
// edge only affects this sample. A chat write token never controls positioning.
enum Docking: Equatable {
    case independent
    case waiting(String)
    case attached(CGRect)
    case hidden(String)

    var title: String {
        switch self {
        case .independent: return "独立"
        case .waiting, .hidden: return "待吸附"
        case .attached: return "吸附"
        }
    }
    var isAttached: Bool {
        if case .attached = self { return true }
        return false
    }
    var isHidden: Bool {
        if case .hidden = self { return true }
        return false
    }
    var hint: String {
        switch self {
        case .waiting(let reason), .hidden(let reason): return reason
        default: return ""
        }
    }

    func next(requested: Bool, reveal: Bool, trusted: Bool, header: JSON?, screens: [CGRect],
              contentSize:CGSize? = nil, targetIssue:String = "") -> Docking {
        guard requested else { return .independent }
        func blocked(_ reason: String) -> Docking {
            // Yield to previews and other apps after attaching. An explicit
            // request may show the quota window while the target is unavailable.
            if !reveal && (isAttached || isHidden) { return .hidden(reason) }
            return .waiting(reason)
        }
        guard trusted else { return blocked("请为看板开启辅助功能权限，授权后会自动吸附。") }
        guard let h = header, let x = h["x"] as? CGFloat, let y = h["y"] as? CGFloat,
              let width = h["width"] as? CGFloat, let height = h["height"] as? CGFloat else {
            return blocked(targetIssue.isEmpty ? "正在核对 Codex 窗口，稍后自动重试。" : targetIssue)
        }
        guard DockWindow(h) != nil else {
            return blocked("请点回目标 Codex 窗口，确认后会自动吸附。")
        }
        guard h.flag("canDock") else {
            switch h.string("dockBlocker") {
            case "content": return blocked("聊天区域空间不足，请拉宽窗口或收起左侧栏。")
            case "sidebar": return blocked("请收起 Codex 右侧栏，等待聊天区域展开。")
            case "edge": return blocked("聊天区域没有延伸到窗口右侧，请关闭右侧面板。")
            case "focus": return blocked("请关闭图片预览或对话框，点回聊天区域。")
            default: return blocked("正在确认聊天区域，确认后会自动吸附。")
            }
        }
        guard let rail = h["dockRail"] as? DockRail else {
            return blocked("未找到右侧来源、更改或输出卡片，显示后会自动吸附。")
        }
        guard let rect = rail.position(in:CGRect(x:x,y:y,width:width,height:height),contentSize:contentSize) else {
            return blocked("右侧卡片下方空间不足，请收起部分内容或放大窗口。")
        }
        guard screens.contains(where:{ $0.contains(rect) }) else {
            return blocked("将 Codex 窗口右侧移回屏幕可见区域后会自动吸附。")
        }
        return .attached(rect)
    }
}
