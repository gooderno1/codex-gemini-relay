import AppKit
import ApplicationServices

// Read attributes lazily. In particular, never collect the web view's text,
// traverse the transcript or use a sidebar item to identify the current chat.
protocol HeaderElement {
    func string(_ key: String) -> String
    var bounds: CGRect? { get }
    var descendants: [Self] { get }
    var pressed: Bool { get }
    var conversationTitle: Bool { get }
}

struct ChatHeader<Node: HeaderElement> {
    private let window: CGRect
    private let title: String
    private var titles = Set<String>()
    private var projects = Set<String>()
    private var toolbarCount = 0
    private var sawBanner = false
    private var sawMain = false
    private(set) var main: Node?
    private(set) var tabsClosed = false
    private(set) var obscured = false
    private(set) var remaining = 160

    init(_ root: Node, title: String, window: CGRect) {
        self.title = title
        self.window = window
        inspect(root, depth: 0, inBanner: false, inToolbar: false)
    }

    var project: String { projects.first ?? "" }
    var needsAccessibility: Bool { !sawMain && !sawBanner && toolbarCount == 0 && !obscured }
    var chatTitle: String? {
        guard !obscured, projects.count <= 1, toolbarCount <= 1, titles.count == 1 else { return nil }
        return titles.first
    }
    var draft: Bool {
        !obscured && projects.count <= 1 && toolbarCount <= 1 && titles.isEmpty && main != nil &&
            ["", "Codex", "ChatGPT", "新建聊天", "新聊天", "New chat", "New Chat"].contains(title)
    }
    var issue: String {
        if obscured { return "请关闭 Codex 中的预览或对话框，再点回聊天。" }
        if needsAccessibility { return "未读到 Codex 界面，正在重试。若持续出现，请检查看板的辅助功能权限。" }
        if remaining == 0 { return "未读完聊天工具栏，请收起侧栏后重新核验。" }
        if toolbarCount == 0 { return "未找到聊天工具栏，请回到目标聊天后重新核验。" }
        return "无法核对聊天标题，请切到其他聊天后再切回。"
    }

    static func isDialog(_ role: String, _ subrole: String) -> Bool {
        role == "AXSheet" || role == "AXDialog" ||
            ["AXDialog", "AXSystemDialog", "AXApplicationAlert", "AXApplicationAlertDialog"].contains(subrole)
    }

    private mutating func inspect(_ element: Node, depth: Int, inBanner: Bool, inToolbar: Bool) {
        guard !obscured, depth < 32, remaining > 0 else { return }
        remaining -= 1
        let role = element.string(kAXRoleAttribute)
        let subrole = element.string(kAXSubroleAttribute)
        if Self.isDialog(role, subrole) { obscured = true; return }
        if subrole == "AXLandmarkMain" {
            main = sawMain ? nil : element
            sawMain = true
            return
        }
        if ["AXLandmarkComplementary","AXLandmarkNavigation","AXLandmarkSearch"].contains(subrole) ||
           ["AXTextArea","AXTextField","AXLink","AXList","AXOutline"].contains(role) { return }

        let banner = inBanner || subrole == "AXLandmarkBanner"
        if banner { sawBanner = true }
        if !banner && !inToolbar && role == "AXImage", let image = element.bounds,
           image.width >= window.width * 0.4 || image.height >= window.height * 0.4 {
            obscured = true
            return
        }
        // A named toolbar can be exposed as a sibling of the banner. Chromium
        // also maps the accessible name to AXTitle on some controls.
        var toolbar = inToolbar
        if role == "AXToolbar" || (banner && role == "AXGroup" && !inToolbar) {
            let names = ["聊天工具栏", "聊天工具列", "Chat toolbar", "Conversation toolbar"]
            toolbar = names.contains(element.string(kAXDescriptionAttribute)) ||
                      names.contains(element.string(kAXTitleAttribute))
            if toolbar { toolbarCount += 1 }
        }
        let control = ["AXImage","AXButton","AXCheckBox","AXPopUpButton"].contains(role)
        if (banner || toolbar) && (control || role == "AXStaticText") {
            let name = element.string(kAXDescriptionAttribute)
            let label = element.string(kAXTitleAttribute)
            let value = role == "AXStaticText" ? element.string(kAXValueAttribute) : ""
            let labels = Set([name,label,value].filter { !$0.isEmpty })
            let marked = role == "AXButton" && element.conversationTitle
            if marked && ["","Codex","ChatGPT"].contains(title) {
                // AXDescription can carry the project while AXTitle names the chat.
                let candidate = label.isEmpty ? name : label
                if !candidate.isEmpty { titles.insert(candidate) }
            }
            for item in labels {
                if control {
                    for prefix in ["项目：","项目:","專案：","專案:","Project:"] where item.hasPrefix(prefix) {
                        let project = String(item.dropFirst(prefix.count)).trimmingCharacters(in: .whitespaces)
                        if !project.isEmpty { projects.insert(project) }
                    }
                    if ["显示标签页","显示右侧栏","顯示分頁","顯示右側欄","Show tabs","Show right sidebar"].contains(item) {
                        tabsClosed = !element.pressed
                    }
                }
                guard toolbar || marked else { continue }
                if title == item || [" — Codex"," – Codex"," - Codex"].contains(where: { title == item + $0 }) {
                    titles.insert(item)
                }
            }
            // Buttons may wrap the static title instead of carrying it.
            if role != "AXButton" || !toolbar { return }
        }
        if role == "AXStaticText" || role == "AXImage" { return }
        if !banner && !toolbar && depth > 8, let region = element.bounds,
           region.minY > window.minY + 100 || region.width < 20 { return }
        for child in element.descendants {
            if remaining == 0 || obscured { break }
            inspect(child, depth: depth + 1, inBanner: banner, inToolbar: toolbar)
        }
    }
}
