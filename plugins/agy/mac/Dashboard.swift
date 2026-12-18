import SwiftUI
import AppKit

// Measure the document inside the vertical ScrollView. Its viewport is the
// result of fitting the panel and must never feed back into its own layout.
private struct PageSize:Equatable {
    let page:Board.Page
    let size:CGSize
}
private struct DocumentSize:PreferenceKey {
    static var defaultValue:PageSize? { nil }
    static func reduce(value:inout PageSize?, nextValue:()->PageSize?) {
        if let next = nextValue() { value = next }
    }
}

private let subtle = Color.primary.opacity(0.045)
private let rule = Color.primary.opacity(0.10)

private struct Hairline:View {
    var body:some View { Rectangle().fill(rule).frame(height:0.5) }
}

private struct ActionStyle:ButtonStyle {
    var primary = false
    @Environment(\.isEnabled) private var enabled
    func makeBody(configuration:Configuration) -> some View {
        configuration.label.font(.system(size:12,weight:.medium))
            .padding(.horizontal,10).frame(minHeight:25)
            .foregroundColor(primary ? Color(nsColor:.textBackgroundColor) : .primary)
            .background(primary ? Color.primary : subtle,in:RoundedRectangle(cornerRadius:7,style:.continuous))
            .opacity(!enabled ? 0.45 : configuration.isPressed ? 0.68 : 1)
    }
}

struct DragArea:NSViewRepresentable {
    final class Area:NSView {
        override func mouseDown(with event:NSEvent) { window?.performDrag(with:event) }
    }
    func makeNSView(context:Context) -> NSView { Area() }
    func updateNSView(_ view:NSView,context:Context) {}
}

private struct Checks: View {
    let rows:[JSON]
    var body: some View {
        ForEach(rows.indices,id:\.self) { i in
            let row = rows[i], status = row.string("status")
            HStack {
                Text(row.string("name")).fixedSize(horizontal:false,vertical:true)
                Spacer()
                Text(["ready":"已就绪","missing":"未登记","disabled":"未启用","review_required":"待审阅"][status] ?? "待核验").fixedSize()
                    .foregroundColor(status == "ready" ? .secondary : .orange)
            }.font(.system(size:12)).frame(minHeight:24)
        }
    }
}

struct Dashboard: View {
    @ObservedObject var model:Board
    // A narrow dock defaults to a summary without changing the independent
    // window's saved preference. Both views remain accessible at any width.
    // Standalone Command Line Tools can omit the @State macro plug-in.
    private typealias DockPreference = SwiftUI.State<Bool?>
    @DockPreference private var dockSummary: Bool? = nil
    private var attached: Bool { model.placement.isAttached }
    private var mode:JSON { model.mode }
    private var kiro:Bool { mode.flag("kiro") }
    private var provider:String { kiro ? "Kiro" : "agy" }
    private var ready:Bool { mode.string("hookState") == "ready" && (!kiro || mode.flag("kiroReady")) }
    private var pending:Bool { mode.flag("active") && !ready }
    private var label:String {
        if !model.targetIssue.isEmpty { return model.targetIssue }
        if ready { return "Hooks 已就绪 · 3/3" }
        if mode.flag("newChat") && mode.string("hookState").isEmpty { return "首条消息时核验 Hooks" }
        if !mode.string("hookLabel").isEmpty { return mode.string("hookLabel") }
        if !mode.string("label").isEmpty { return mode.string("label") }
        return ChatTarget.isTrusted ? "正在核对当前聊天…" : "聊天开关需要辅助功能权限"
    }
    private var next:String {
        if !mode.flag("available") { return "在目标聊天输入 /agy 或 /kiro 开启接待。" }
        if !model.canChange && !model.changing { return "只读 · 请切回目标聊天后重试" }
        if pending { return mode.flag("newChat") && mode.string("hookState").isEmpty ? "发送首条消息时确认项目" : "三项 Hooks 就绪后，普通消息才能自动转交。" }
        return (mode.flag("newChat") ? "首条消息" : "下一轮") + " · " + (!mode.flag("active") ? "Codex 直接回复" : mode.flag("fullExecution") ? provider + " 执行并验收" : "Codex 执行，" + provider + " 验收")
    }
    private func icon(_ symbol:String,_ label:String,_ run:@escaping ()->Void) -> some View {
        Button(action:run) { Image(systemName:symbol).frame(width:21,height:24).contentShape(Rectangle()) }
            .buttonStyle(.plain).foregroundColor(.secondary).help(label).accessibilityLabel(label)
    }

    private func header(_ width:CGFloat) -> some View {
        let narrow = width < (attached ? 240 : 290)
        return HStack(spacing:narrow ? 4 : 7) {
            Text("订阅额度").font(.system(size:13,weight:.semibold)).fixedSize()
                .overlay { if !attached { DragArea() } }
            Spacer(minLength:0).frame(height:27).overlay { if !attached { DragArea() } }
            Menu(model.placement.title) {
                Button("独立窗口") { model.setDisplay(false) }
                Button("吸附在 Codex 内") { model.setDisplay(true) }
                if narrow {
                    Divider()
                    Button("使用帮助") { model.open(.help) }
                    Button("窗口设置") { model.open(.settings) }
                }
            }.menuStyle(.borderlessButton).fixedSize().controlSize(.small)
                .foregroundColor(.secondary).help("切换显示方式")
            Button("更新") { model.open(.update) }
                .font(.system(size:12,weight:.medium)).buttonStyle(.plain)
                .help("检查插件更新")
            if !narrow {
                icon("questionmark.circle","使用帮助") { model.open(.help) }
                icon("gearshape","窗口设置") { model.open(.settings) }
            }
            if !attached { icon("xmark","收回菜单栏") { model.hide() } }
        }.lineLimit(1)
    }

    private var navigation:some View {
        HStack(spacing:6) {
            icon("chevron.left","返回订阅额度") { model.open(.main) }
                .disabled(model.installing || model.saving)
            Text(model.page == .settings ? "窗口设置" : model.page == .update ? "插件更新" : "使用帮助")
                .font(.system(size:13,weight:.semibold))
            Spacer(minLength:0).frame(height:27).overlay { if !attached { DragArea() } }
            if !attached { icon("xmark","收回菜单栏") { model.hide() }.disabled(model.installing || model.saving) }
        }
    }

    private var chat:some View {
        let selection = kiro ? "kiro" : mode.flag("active") ? "agy" : "codex"
        let token = mode.string("token")
        return VStack(alignment:.leading,spacing:0) {
            Button {
                model.hooksOpen.toggle()
                if model.hooksOpen { model.action("refreshHooks") }
            } label: {
                HStack(spacing:6) {
                    Circle().fill(ready ? Color.green : Color.orange).frame(width:6,height:6)
                    Text(label).multilineTextAlignment(.leading)
                    Spacer(minLength:0)
                    Image(systemName:model.hooksOpen ? "chevron.up":"chevron.down")
                        .font(.system(size:10,weight:.medium)).foregroundColor(.secondary)
                }.frame(minHeight:25).contentShape(Rectangle())
            }.buttonStyle(.plain).help("查看三项 Hooks 并重新核验")
            if model.hooksOpen {
                VStack(alignment:.leading,spacing:4) {
                    Checks(rows:mode.rows("checks"))
                    if !mode.string("hint").isEmpty { Text(mode.string("hint")).foregroundColor(.secondary) }
                    if !ChatTarget.isTrusted { PermissionLink() }
                    Button("重新核验") { model.action("refreshHooks") }.buttonStyle(ActionStyle())
                }.padding(8).background(subtle,in:RoundedRectangle(cornerRadius:8)).padding(.vertical,4)
            }
            if mode.flag("available") {
                Picker("接待",selection:Binding(get:{ selection },set:{ choice in
                    guard choice != selection && token == mode.string("token") else { return }
                    let useKiro = choice == "kiro" || (choice == "codex" && kiro)
                    model.action(useKiro ? "kiro" : "reception")
                })) {
                    Text("Codex").tag("codex")
                    Text("agy").tag("agy")
                    Text("Kiro").tag("kiro")
                }.pickerStyle(.segmented).labelsHidden().disabled(!model.canChange)
                    .help("切换接待方后由 Codex 执行。Kiro 会收到本聊天后续开发任务和必要的执行证据。")
                if mode.flag("active") {
                    switchRow(pending && mode.flag("fullExecution") ? "全量执行 · 待生效" : provider + " 全量执行",
                              "fullExecution",kiro ? "kiroFull" : "fullExecution")
                }
                if kiro {
                    Menu {
                        ForEach(mode.rows("models").map { $0.string("id") },id:\.self) { id in
                            let item = mode.rows("models").first { $0.string("id") == id }
                            Button(item?.string("label") ?? id) {
                                guard token == mode.string("token") else { model.notice = "聊天已改变，请重新选择模型。"; return }
                                model.action("kiroModel:" + id)
                            }
                        }
                        Divider()
                        Button("刷新可用模型") { if token == mode.string("token") { model.action("kiroModels") } }
                    } label: {
                        Text(mode.string("model")).lineLimit(1).truncationMode(.middle)
                    }.disabled(!model.canChange).help("选择 Kiro 模型，显示上下文长度和消耗倍率")
                }
            }
            if kiro || !mode.string("credits").isEmpty || !model.kiroCredits.isEmpty {
                VStack(alignment:.leading,spacing:3) {
                    Text(mode.string("credits").isEmpty ? model.kiroCredits : mode.string("credits"))
                        .monospacedDigit().fixedSize(horizontal:false,vertical:true)
                    Link("Kiro 余额未获取 · 打开用量页",destination:URL(string:"https://app.kiro.dev/account/usage")!)
                }.font(.system(size:11.5)).padding(.vertical,5)
            }
            Text(model.changing ? "正在核对当前聊天…" : next).font(.system(size:11.5))
                .foregroundColor(.secondary).fixedSize(horizontal:false,vertical:true).padding(.vertical,3)
        }.toggleStyle(.switch).controlSize(.small).disabled(model.changing)
    }

    private func switchRow(_ name:String,_ field:String,_ control:String) -> some View {
        let token = mode.string("token")
        return HStack {
            Text(name).fixedSize(horizontal:false,vertical:true)
            Spacer(minLength:4)
            Toggle(name,isOn:Binding(get:{ mode.flag(field) },set:{ _ in
                if token == mode.string("token") { model.action(control) }
            }))
                .labelsHidden().accessibilityLabel(name).disabled(!model.canChange)
        }.frame(minHeight:26)
    }

    private func refresh(_ width:CGFloat, summary:Bool) -> some View {
        let time = model.checked.map { QuotaGroup.local($0,"HH:mm") } ?? "尚未刷新"
        return HStack(spacing:5) {
            Button { model.refresh() } label: {
                HStack(spacing:4) {
                    Image(systemName:"arrow.clockwise")
                    Text(model.fetching ? "刷新中" : time).monospacedDigit()
                }.frame(minHeight:24).contentShape(Rectangle())
            }.disabled(model.fetching).accessibilityLabel("刷新额度")
                .help("上次刷新 " + time + "，每两分钟自动刷新。点击立即刷新。")
            Spacer(minLength:0)
            Button(summary ? (width < 238 ? "全部" : "全部额度窗口") : (width < 238 ? "摘要" : "最低剩余")) {
                if attached { dockSummary = !summary }
                else { model.prefs.compact.toggle(); model.persist() }
            }.accessibilityLabel(summary ? "全部额度窗口" : "查看最低剩余")
        }.buttonStyle(.plain).font(.system(size:11.5,weight:.medium)).foregroundColor(.secondary)
    }

    private func row(_ item:QuotaRow, _ now:Date, summary:Bool) -> some View {
        let reset = item.next(now)
        return ViewThatFits(in:.horizontal) {
            HStack(spacing:4) {
                Text(item.label).fixedSize()
                Spacer(minLength:0)
                Text(reset).foregroundColor(.secondary).frame(width:77,alignment:.leading)
                if !summary { Text(item.percent).fontWeight(.medium).frame(width:38,alignment:.trailing) }
            }
            VStack(alignment:.leading,spacing:1) {
                HStack(spacing:3) {
                    Text(item.label).fixedSize(horizontal:false,vertical:true)
                    Spacer(minLength:0)
                    if !summary { Text(item.percent).fontWeight(.medium).fixedSize() }
                }
                Text("下次重置 " + reset).font(.system(size:11)).foregroundColor(.secondary)
            }.padding(.vertical,3)
        }.monospacedDigit().frame(maxWidth:.infinity,minHeight:22,alignment:.leading)
            .padding(.horizontal,5).accessibilityElement(children:.combine)
    }

    private func quotas(_ now:Date, summary:Bool, width:CGFloat) -> some View {
        VStack(spacing:0) {
            if !summary && width >= 250 {
                HStack(spacing:4) {
                    Text("额度窗口")
                    Spacer(minLength:0)
                    Text("重置时间").frame(width:77,alignment:.leading).help("按本地时间显示")
                    Text("剩余").frame(width:38,alignment:.trailing)
                }.font(.system(size:11)).foregroundColor(.secondary).padding(.horizontal,5).frame(minHeight:20)
            }
            ForEach(model.groups) { group in
                let lowest = group.lowest
                let resets = group.manual.map { "\($0) 次" } ?? "—"
                HStack(spacing:4) {
                    Text(group.id).fontWeight(.semibold)
                    if summary { Text(lowest?.percent ?? "—").fontWeight(.medium).monospacedDigit() }
                    Spacer(minLength:0)
                    Text((width < 238 ? "手动 " : "手动重置 ") + resets)
                        .foregroundColor(.secondary).font(.system(size:11))
                        .help(group.manual == nil ? "服务未提供手动重置余次" : "手动重置余次 " + resets)
                }.padding(.horizontal,5).frame(minHeight:23)
                    .background(subtle,in:RoundedRectangle(cornerRadius:5,style:.continuous))
                    .padding(.top,group.id == model.groups.first?.id ? 2 : 5)
                if summary {
                    if let lowest { row(lowest,now,summary:true) }
                    else { Text(group.rows.first?.label ?? "暂无额度窗口").frame(maxWidth:.infinity,alignment:.leading).padding(5) }
                } else {
                    ForEach(group.rows) { item in
                        if item.value == nil && item.reset == nil && group.rows.count == 1 {
                            Text(item.label).fixedSize(horizontal:false,vertical:true)
                                .frame(maxWidth:.infinity,alignment:.leading).padding(5)
                        } else { row(item,now,summary:false) }
                    }
                }
            }
            if model.groups.isEmpty {
                Text(model.fetching ? "正在读取订阅额度…" : "暂无额度数据").foregroundColor(.secondary).padding(8)
            }
        }
    }

    private func main(_ width:CGFloat) -> some View {
        let summary = attached ? (dockSummary ?? (width < 250)) : model.prefs.compact
        return VStack(alignment:.leading,spacing:4) {
            if !model.placement.hint.isEmpty && model.targetIssue.isEmpty { Text(model.placement.hint).foregroundColor(.secondary) }
            chat
            Hairline().padding(.vertical,2)
            refresh(width,summary:summary)
            if !model.quotaError.isEmpty { Text(model.quotaError).foregroundColor(.orange) }
            TimelineView(.periodic(from:.now,by:30)) { timeline in
                quotas(timeline.date,summary:summary,width:width)
            }
        }
    }

    var body:some View {
        GeometryReader { outer in
            let width = outer.size.width
            let inset:CGFloat = width < 240 ? 8 : 12
            let bar:CGFloat = 37
            VStack(spacing:0) {
                Group {
                    if model.page == .main { header(width) } else { navigation }
                }.padding(.horizontal,inset).frame(height:bar)
                    .overlay(alignment:.bottom) { Hairline().padding(.horizontal,inset) }
                ScrollView {
                    VStack(alignment:.leading,spacing:8) {
                        switch model.page {
                        case .main: main(width)
                        case .settings: SettingsPage(model:model, narrow:width < 240)
                        case .update: UpdatePage(model:model, narrow:width < 240)
                        case .help: Guide()
                        }
                        if !model.notice.isEmpty { Text(model.notice).foregroundColor(.orange) }
                    }.font(.system(size:12))
                        .frame(maxWidth:.infinity,alignment:.leading)
                        .padding(.horizontal,inset).padding(.top,model.page == .main ? 4 : 10)
                        .padding(.bottom,model.page == .main ? 7 : 11)
                        .fixedSize(horizontal:false,vertical:true)
                        .background(GeometryReader { document in
                            Color.clear.preference(key:DocumentSize.self,value:PageSize(page:model.page,
                                size:CGSize(width:width,height:ceil(document.size.height+bar))))
                        })
                }.id(model.page)
            }
        }
        .onPreferenceChange(DocumentSize.self) { measurement in
            if let measurement { model.onMeasure(measurement.page,measurement.size) }
        }
        .background(Color(nsColor:.controlBackgroundColor))
        .overlay(RoundedRectangle(cornerRadius:12,style:.continuous).strokeBorder(rule,lineWidth:1).allowsHitTesting(false))
    }
}

private struct PermissionLink:View {
    var body:some View {
        Button("打开辅助功能设置") {
            if let url = URL(string:"x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility") { NSWorkspace.shared.open(url) }
        }.buttonStyle(.link)
    }
}

private struct SettingsPage:View {
    @ObservedObject var model:Board
    let narrow:Bool

    private func choice(_ label:String,_ binding:Binding<Bool>,_ first:String,_ second:String) -> some View {
        let layout = narrow ? AnyLayout(VStackLayout(alignment:.leading,spacing:4)) : AnyLayout(HStackLayout(spacing:6))
        return layout {
            Text(label)
            if !narrow { Spacer(minLength:0) }
            Picker(label,selection:binding) {
                Text(first).tag(false)
                Text(second).tag(true)
            }.labelsHidden().controlSize(.small).frame(maxWidth:narrow ? .infinity : 158)
        }.frame(minHeight:27)
    }
    private func toggle(_ name:String, _ value:Binding<Bool>) -> some View {
        HStack {
            Text(name)
            Spacer()
            Toggle(name,isOn:value).labelsHidden().toggleStyle(.switch).controlSize(.small)
        }.frame(minHeight:24)
    }
    var body:some View {
        VStack(alignment:.leading,spacing:9) {
            choice("显示方式",$model.draft.dock,"独立窗口","吸附在 Codex 内")
            choice("运行方式",$model.startup,"随 Codex 启停","登录后常驻").disabled(!model.loginKnown)
            if model.draft.dock {
                if ChatTarget.isTrusted {
                    Text("跟随右侧卡片，空间不足时自动收起。")
                        .font(.system(size:11.5)).foregroundColor(.secondary)
                } else {
                    Text("吸附和识别聊天需要辅助功能权限。").foregroundColor(.secondary)
                    PermissionLink()
                }
            } else {
                Hairline()
                toggle("窗口置顶",$model.draft.pin)
                toggle("记住位置",$model.draft.remember)
                Button(model.reset ? "保存后恢复默认位置" : "恢复默认位置") { model.reset = true }
                    .buttonStyle(.plain).foregroundColor(.secondary).disabled(model.reset)
            }
            Hairline()
            HStack(spacing:7) {
                Spacer(minLength:0)
                Button("取消") { model.open(.main) }.buttonStyle(ActionStyle())
                Button(model.saving ? "保存中…" : "保存") {
                    model.save(model.draft,model.startup,reset:model.reset)
                }.buttonStyle(ActionStyle(primary:true))
            }
        }.disabled(model.saving)
    }
}

private struct UpdatePage:View {
    @ObservedObject var model:Board
    let narrow:Bool
    private var data:JSON { model.update }
    private var status:String {
        if model.checking { return model.installing ? "正在安装并验证…" : "正在检查正式版…" }
        return ["current":"已是最新正式版","available":"发现新版本","updated":"已更新，请重新加载","ahead":"本机版本高于最新正式版"][data.string("status")] ?? "更新检查未完成"
    }
    private func version(_ name:String,_ value:String) -> some View {
        HStack(spacing:6) {
            Text(name).foregroundColor(.secondary)
            Spacer(minLength:0)
            Text(value.isEmpty || value == "—" ? "—" : "v"+value).monospacedDigit().fontWeight(.medium)
        }.frame(minHeight:23)
    }
    private var result:some View {
        HStack(spacing:6) {
            if model.checking { ProgressView().controlSize(.small) }
            else if ["current","updated"].contains(data.string("status")) {
                Image(systemName:"checkmark.circle.fill").foregroundColor(.green)
            } else if model.installTarget != nil {
                Image(systemName:"arrow.down.circle").foregroundColor(.accentColor)
            } else { Image(systemName:"info.circle").foregroundColor(.secondary) }
            Text(status).fontWeight(.medium).fixedSize(horizontal:false,vertical:true)
        }
    }
    var body:some View {
        let hooks = data.object("hooks")
        let checks = hooks.rows("checks")
        VStack(alignment:.leading,spacing:10) {
            result
            VStack(spacing:0) {
                version("当前看板",model.relay.version)
                version("当前插件",data.string("installed"))
                version("最新正式版",data.string("latest"))
            }
            Hairline()
            VStack(alignment:.leading,spacing:2) {
                Text("安装目录的 Hooks").fontWeight(.medium).padding(.bottom,2)
                if !checks.isEmpty { Checks(rows:checks) }
                else { Text(model.checking ? "核验中…" : "未能核验").foregroundColor(.secondary) }
            }
            ForEach(["message","cardNotice"],id:\.self) { key in
                if !data.string(key).isEmpty {
                    Text(data.string(key)).foregroundColor(.orange).textSelection(.enabled)
                        .fixedSize(horizontal:false,vertical:true)
                }
            }
            if !hooks.string("hint").isEmpty { Text(hooks.string("hint")).foregroundColor(.secondary) }
            if data.string("status") == "updated" || (model.relay.version != "—" && !data.string("installed").isEmpty && data.string("installed") != model.relay.version) {
                Text("在 Codex 新建窗口加载新版，再核验当前项目的 Hooks。").foregroundColor(.secondary)
                Button("重新启动看板") { model.relay.run(.restart) { _ in model.notice = "请从菜单栏重新打开看板。" } }
                    .buttonStyle(ActionStyle(primary:true)).disabled(model.checking)
            }
            Hairline()
            let actions = narrow ? AnyLayout(VStackLayout(alignment:.trailing,spacing:6)) : AnyLayout(HStackLayout(spacing:7))
            actions {
                Button("重新检查") { model.check() }.buttonStyle(ActionStyle())
                if let target = model.installTarget {
                    Button("安装 v"+target) { model.check(target:target) }.buttonStyle(ActionStyle(primary:true))
                }
            }.frame(maxWidth:.infinity,alignment:.trailing).disabled(model.checking)
        }
    }
}

private struct Guide:View {
    private func section(_ title:String,_ body:String) -> some View {
        VStack(alignment:.leading,spacing:5) {
            Text(title).fontWeight(.semibold)
            Text(body).foregroundColor(.secondary).lineSpacing(2).fixedSize(horizontal:false,vertical:true)
        }
    }
    var body:some View {
        VStack(alignment:.leading,spacing:10) {
            section("当前聊天","选择 agy 或 Kiro 接待后，默认由 Codex 执行，接待方负责澄清、交办和验收。打开全量执行后，接待方从下一轮起执行和验收。切换或关闭接待也会关闭全量执行。")
            Text("agy 会收到当前聊天可导出的历史、任务、支持的图片和相关工具记录。Kiro 会收到开发任务和必要的执行证据。权限和拒绝决定仍由宿主控制。")
                .foregroundColor(.secondary).lineSpacing(2)
            Text("多窗口时，看板跟随当前 Codex 窗口。若同名聊天或草稿无法区分，请在目标聊天输入 /agy 或 /kiro 开启，输入 /agyoff 或 /kirooff 退出。").foregroundColor(.secondary)
            Hairline()
            section("订阅额度","时间按本地时区显示。首页约每两分钟刷新一次，点刷新图标可立即刷新。手动重置余次由服务提供。摘要显示各服务的最低剩余额度。")
            Hairline()
            section("更新与窗口","点「更新」检查正式版，选择安装才会升级。更新页核验安装目录，首页核验当前项目。独立窗口可拖动标题栏移动，拖动边缘调整大小。")
        }
    }
}
