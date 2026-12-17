import AppKit

// The saved preference requests docking. A missing window or a blocked right
// edge only affects this sample. A chat write token never controls positioning.
enum Docking: Equatable {
    case independent
    case waiting(String)
    case attached(CGRect)
    case hidden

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
    var hint: String {
        if case .waiting(let reason) = self { return reason }
        return ""
    }

    func next(requested: Bool, reveal: Bool, trusted: Bool, header: JSON?, screens: [CGRect]) -> Docking {
        guard requested else { return .independent }
        func blocked(_ reason: String) -> Docking {
            // Yield to previews and other apps after attaching. An explicit
            // request may show the quota window while the target is unavailable.
            if !reveal && (isAttached || self == .hidden) { return .hidden }
            return .waiting(reason)
        }
        guard trusted else { return blocked("请为看板开启辅助功能权限，授权后会自动吸附。") }
        guard let h = header, let x = h["x"] as? CGFloat, let y = h["y"] as? CGFloat,
              let width = h["width"] as? CGFloat, let height = h["height"] as? CGFloat else {
            return blocked("回到 Codex 聊天并关闭预览后，看板会自动吸附。")
        }
        guard h["macWindowCount"] as? Int == 1 else {
            return blocked("请只保留一个 Codex 窗口，看板会自动吸附。")
        }
        guard width >= 1060, height > 470 else {
            return blocked("请放大 Codex 窗口至至少 1060 × 471 点，看板会自动吸附。")
        }
        guard h.flag("canDock") else {
            return blocked("请收起右侧栏或图片预览，点回聊天区域后会自动吸附。")
        }
        let w = min(380,max(278,(width-760)*0.72)).rounded()
        let hgt = min(560,height-165)
        let rect = CGRect(x:x+width-w-13,y:y+height-80-hgt,width:w,height:hgt)
        guard screens.contains(where:{ $0.contains(rect) }) else {
            return blocked("将 Codex 窗口右侧移回屏幕可见区域后会自动吸附。")
        }
        return .attached(rect)
    }
}
