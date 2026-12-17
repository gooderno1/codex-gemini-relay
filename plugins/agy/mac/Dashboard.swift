import SwiftUI
import AppKit

private let blue = Color(nsColor:.systemBlue)
private let teal = Color(nsColor:NSColor(name:nil) { appearance in
    appearance.bestMatch(from:[.darkAqua,.aqua]) == .darkAqua
        ? NSColor(srgbRed:0.34,green:0.88,blue:0.78,alpha:1)
        : NSColor(srgbRed:0.0,green:0.45,blue:0.40,alpha:1)
})
private let inset = Color(nsColor:.controlBackgroundColor)

struct Mark: View {
    var body: some View {
        ZStack {
            Circle().stroke(Color(red:0.03,green:0.31,blue:0.99),lineWidth:3.4).offset(x:-3.6,y:2.8)
            Circle().stroke(Color(red:0,green:0.81,blue:0.66),lineWidth:3.4).offset(x:3.6,y:-2.8)
        }.frame(width:14,height:14).frame(width:24,height:21).accessibilityHidden(true)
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
                Text(row.string("name"))
                Spacer()
                Text(["ready":"已就绪","missing":"未登记","disabled":"未启用","review_required":"待审阅"][status] ?? "待核验")
                    .foregroundColor(status == "ready" ? .secondary : .orange)
            }.font(.system(size:12)).padding(.vertical,4)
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
    private var ready:Bool { mode.string("hookState") == "ready" }
    private var pending:Bool { mode.flag("active") && !ready }
    private var label:String {
        if ready { return "Hooks 已就绪 · 3/3" }
        if mode.flag("newChat") && mode.string("hookState").isEmpty { return "首条消息时核验 Hooks" }
        if !mode.string("hookLabel").isEmpty { return mode.string("hookLabel") }
        if !mode.string("label").isEmpty { return mode.string("label") }
        return ChatTarget.isTrusted ? "暂未识别当前聊天" : "聊天开关需要辅助功能权限"
    }
    private var next:String {
        if !mode.flag("available") { return "在目标聊天输入 /agy 或 /agyoff 切换接待。" }
        if !model.canChange && !model.changing { return "只读 · 请切回目标聊天后重试" }
        if pending { return mode.flag("newChat") && mode.string("hookState").isEmpty ? "发送首条消息时确认项目" : "三项 Hooks 就绪后，普通消息才能自动转交。" }
        return (mode.flag("newChat") ? "首条消息" : "下一轮") + " · " + (!mode.flag("active") ? "Codex 直接回复" : mode.flag("fullExecution") ? "agy 执行并验收" : "Codex 执行，agy 验收")
    }
    private func icon(_ symbol:String,_ label:String,_ run:@escaping ()->Void) -> some View {
        Button(action:run) { Image(systemName:symbol).frame(width:21,height:24).contentShape(Rectangle()) }
            .buttonStyle(.plain).foregroundColor(.secondary).help(label).accessibilityLabel(label)
    }
    private var display:some View {
        Menu(model.placement.title) {
            Button("独立窗口") { model.setDisplay(false) }
            Button("吸附在 Codex 内") { model.setDisplay(true) }
        }.menuStyle(.borderlessButton).fixedSize().foregroundColor(.secondary)
    }
    @ViewBuilder private func header(_ width:CGFloat) -> some View {
        HStack(spacing:width < 325 ? 3 : 7) {
            if width >= 328 { Mark() }
            Text("订阅额度").font(.system(size:width < 320 ? 14:16,weight:.semibold))
                .overlay { if !model.placement.isAttached { DragArea() } }
            Spacer(minLength:0).frame(height:26).overlay { if !model.placement.isAttached { DragArea() } }
            display
            icon("questionmark.circle","使用帮助") { model.open(.help) }
            Button("更新") { model.open(.update) }.buttonStyle(.plain).foregroundColor(blue)
                .padding(.horizontal,7).padding(.vertical,4).background(blue.opacity(0.1),in:RoundedRectangle(cornerRadius:6)).help("检查插件更新")
            icon("gearshape","窗口设置") { model.open(.settings) }
            if !model.placement.isAttached { icon("xmark","收回菜单栏") { model.hide() } }
        }.lineLimit(1).fixedSize(horizontal:false,vertical:true)
    }

    private var chat: some View {
        VStack(alignment:.leading,spacing:0) {
            Button {
                model.hooksOpen.toggle()
                model.action("refreshHooks")
            } label: {
                HStack(spacing:6) {
                    Circle().fill(ready ? Color.green : Color.orange).frame(width:7,height:7)
                    Text(label).fontWeight(.medium).multilineTextAlignment(.leading)
                    Spacer(minLength:0)
                    if mode.flag("available") && !attached { Text(ready ? "当前项目" : "查看步骤").foregroundColor(.secondary) }
                    Image(systemName:model.hooksOpen ? "chevron.up":"chevron.down").foregroundColor(.secondary)
                }.font(.system(size:attached ? 11.5 : 12)).frame(minHeight:attached ? 23 : 35).contentShape(Rectangle())
            }.buttonStyle(.plain).help("查看三项 Hooks 并重新核验")
            if model.hooksOpen {
                Checks(rows:mode.rows("checks"))
                if !mode.string("hint").isEmpty { Text(mode.string("hint")).font(.caption).fixedSize(horizontal:false,vertical:true).padding(.bottom,6) }
                if !ChatTarget.isTrusted {
                    Button("打开辅助功能设置") {
                        if let url = URL(string:"x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility") { NSWorkspace.shared.open(url) }
                    }.padding(.bottom,7)
                }
                Button("重新核验") { model.action("refreshHooks") }.buttonStyle(.link).padding(.bottom,7)
            }
            if mode.flag("available") {
                Divider()
                switchRow(pending ? "接待已选 · 待生效" : mode.flag("newChat") ? "首条起由 agy 接待":"本聊天由 agy 接待",
                          "active","reception")
                Divider()
                switchRow(pending && mode.flag("fullExecution") ? "全量执行 · 待生效" : "agy 全量执行",
                          "fullExecution","fullExecution")
            }
            Text(model.changing ? "正在核对当前聊天…" : next).font(.system(size:attached ? 11 : 12)).foregroundColor(.secondary)
                .fixedSize(horizontal:false,vertical:true).padding(.bottom,attached ? 5 : 10)
        }.toggleStyle(.switch).controlSize(.small).disabled(model.changing)
        .padding(.horizontal,attached ? 7 : 11).background(inset,in:RoundedRectangle(cornerRadius:attached ? 8 : 11))
    }

    private func switchRow(_ name:String,_ field:String,_ control:String) -> some View {
        HStack {
            Text(name)
            Spacer(minLength:4)
            Toggle(name,isOn:Binding(get:{ mode.flag(field) },set:{ _ in model.action(control) }))
                .labelsHidden().accessibilityLabel(name).disabled(!model.canChange)
        }.frame(minHeight:attached ? 24 : 36)
    }
    private func line(_ name:String,_ reset:String,_ value:String,_ color:Color,_ small:Bool = false) -> some View {
        HStack(spacing:4) {
            Text(name).frame(maxWidth:.infinity,alignment:.leading).fixedSize(horizontal:false,vertical:true)
            Text(reset).foregroundColor(.secondary).frame(width:84,alignment:.leading).font(.system(size:12))
            Text(value).foregroundColor(color).fontWeight(small ? .regular : .semibold).frame(width:44,alignment:.trailing)
        }.font(.system(size:small ? 12 : 13)).monospacedDigit().padding(.horizontal,10).padding(.vertical,7)
    }
    private func quota(_ compact:Bool, _ now:Date) -> some View {
        VStack(spacing:0) {
            if compact {
                HStack { Text("最低剩余"); Spacer(); Text("手动重置") }.font(.system(size:12)).foregroundColor(.secondary).padding(9)
            } else { line("额度窗口","下次重置","剩余",.secondary,true).foregroundColor(.secondary) }
            ForEach(model.groups) { group in
                let color = group.id == "agy" ? blue : teal
                HStack(spacing:6) {
                    Text(group.id).fontWeight(.semibold)
                    if compact { Text(group.lowest?.percent ?? "—").bold() }
                    Spacer(minLength:0)
                    Text(group.manual.map { (compact ? "" : "可手动重置 ") + "\($0) 次" } ?? (compact ? "未提供":"手动重置次数未提供"))
                        .font(.system(size:12))
                }.foregroundColor(color).padding(.vertical,6).padding(.horizontal,10).background(color.opacity(0.10))
                if compact {
                    if let row = group.lowest {
                        Text(row.label + " · 下次重置 " + row.next(now)).frame(maxWidth:.infinity,alignment:.leading).font(.system(size:12)).padding(9)
                    } else { Text(group.rows.first?.label ?? "暂无额度窗口").font(.caption).padding(9) }
                } else {
                    ForEach(group.rows) { row in
                        if row.id > 0 { Divider() }
                        if row.value == nil && group.rows.count == 1 && row.reset == nil {
                            Text(row.label + " · —").frame(maxWidth:.infinity,alignment:.leading).padding(10).foregroundColor(.secondary)
                        } else { line(row.label,row.next(now),row.percent,color) }
                    }
                }
            }
            if model.groups.isEmpty {
                Text(model.fetching ? "正在读取两端订阅额度…" : "暂无额度数据").foregroundColor(.secondary).padding(25)
            }
        }.background(inset).clipShape(RoundedRectangle(cornerRadius:11))
    }

    private func dockHeader(_ width:CGFloat) -> some View {
        HStack(spacing:4) {
            if width >= 276 { Mark() }
            Text("订阅额度").font(.system(size:13,weight:.semibold))
            Spacer(minLength:0)
            Menu("吸附") {
                Button("独立窗口") { model.setDisplay(false) }
                if width < 238 {
                    Button("使用帮助") { model.open(.help) }
                    Button("窗口设置") { model.open(.settings) }
                }
            }.menuStyle(.borderlessButton).fixedSize().help("切换显示方式")
            Button("更新") { model.open(.update) }.buttonStyle(.plain).foregroundColor(blue)
                .padding(.horizontal,5).padding(.vertical,3)
                .background(blue.opacity(0.1),in:RoundedRectangle(cornerRadius:5)).help("检查插件更新")
            if width >= 238 {
                icon("questionmark.circle","使用帮助") { model.open(.help) }
                icon("gearshape","窗口设置") { model.open(.settings) }
            }
        }.controlSize(.small).frame(minHeight:23)
    }

    private func dockRefresh(_ width:CGFloat, summary:Bool) -> some View {
        HStack(spacing:4) {
            Text(model.checked.map { QuotaGroup.local($0,"HH:mm") } ?? "尚未刷新")
                .monospacedDigit().foregroundColor(.secondary).help("上次刷新时间，每两分钟自动刷新")
            Button { model.refresh() } label: {
                HStack(spacing:3) {
                    Image(systemName:"arrow.clockwise")
                    Text(model.fetching ? "刷新中" : "刷新")
                }
            }.disabled(model.fetching).accessibilityLabel("刷新额度")
            Spacer(minLength:0)
            Button(summary ? (width < 238 ? "明细" : "全部额度窗口") : (width < 238 ? "摘要" : "最低剩余")) {
                dockSummary = !summary
            }.accessibilityLabel(summary ? "全部额度窗口" : "查看最低剩余")
        }.buttonStyle(.link).font(.system(size:11.5)).frame(minHeight:19)
    }

    private func dockRow(_ row:QuotaRow, _ now:Date, color:Color, summary:Bool) -> some View {
        let reset = row.next(now)
        return ViewThatFits(in:.horizontal) {
            HStack(spacing:4) {
                Text(row.label).fixedSize()
                Spacer(minLength:0)
                Text(reset).foregroundColor(.secondary).frame(width:76,alignment:.leading)
                if !summary { Text(row.percent).foregroundColor(color).fontWeight(.semibold).frame(width:36,alignment:.trailing) }
            }
            VStack(alignment:.leading,spacing:1) {
                HStack(spacing:3) {
                    Text(row.label).fixedSize(horizontal:false,vertical:true)
                    Spacer(minLength:0)
                    if !summary { Text(row.percent).fontWeight(.semibold).foregroundColor(color).fixedSize() }
                }
                Text("下次重置 " + reset).foregroundColor(.secondary)
            }.padding(.vertical,2)
        }.monospacedDigit().frame(maxWidth:.infinity,minHeight:22,alignment:.leading)
            .padding(.horizontal,6).accessibilityElement(children:.combine)
    }

    private func dockQuotas(_ now:Date, summary:Bool, width:CGFloat) -> some View {
        VStack(spacing:0) {
            if !summary && width >= 250 {
                HStack(spacing:4) {
                    Text("额度窗口")
                    Spacer(minLength:0)
                    Text("重置时间").frame(width:76,alignment:.leading)
                    Text("剩余").frame(width:36,alignment:.trailing)
                }.foregroundColor(.secondary).padding(.horizontal,6).frame(minHeight:20)
            }
            ForEach(model.groups) { group in
                let color = group.id == "agy" ? blue : teal
                let lowest = group.lowest
                let resets = group.manual.map { "\($0) 次" } ?? "—"
                HStack(spacing:3) {
                    Text(group.id).fontWeight(.semibold)
                    if summary { Text("最低 " + (lowest?.percent ?? "—")).fontWeight(.semibold) }
                    Spacer(minLength:0)
                    Text((width < 238 ? "手动 " : "手动重置 ") + resets)
                        .font(.system(size:11)).accessibilityLabel("手动重置余次 " + resets)
                        .help("可手动重置的剩余次数，横线表示未提供")
                }.foregroundColor(color).padding(.horizontal,6).frame(minHeight:22).background(color.opacity(0.10))
                if summary, let lowest {
                    dockRow(lowest,now,color:color,summary:true)
                } else {
                    ForEach(group.rows) { row in
                        if row.id > 0 { Divider() }
                        if row.value == nil && group.rows.count == 1 && row.reset == nil {
                            Text(row.label).fixedSize(horizontal:false,vertical:true)
                                .frame(maxWidth:.infinity,alignment:.leading).padding(6)
                        } else { dockRow(row,now,color:color,summary:false) }
                    }
                }
            }
            if model.groups.isEmpty {
                Text(model.fetching ? "正在读取订阅额度…" : "暂无额度数据").foregroundColor(.secondary).padding(10)
            }
        }.background(inset).clipShape(RoundedRectangle(cornerRadius:8))
    }

    private func dockMain(_ width:CGFloat) -> some View {
        let summary = dockSummary ?? (width < 250)
        return VStack(spacing:5) {
            dockHeader(width)
            chat
            dockRefresh(width,summary:summary)
            if !model.quotaError.isEmpty { Text(model.quotaError).foregroundColor(.orange) }
            TimelineView(.periodic(from:.now,by:30)) { timeline in
                dockQuotas(timeline.date,summary:summary,width:width)
            }
            if width >= 250 {
                Text("本地时间 · 每 2 分钟自动刷新").font(.system(size:11)).foregroundColor(.secondary)
            }
        }.font(.system(size:11.5))
    }

    private func main(_ width:CGFloat) -> some View {
        let compact = model.prefs.compact || width < 310
        return VStack(spacing:9) {
            header(width)
            if !model.placement.hint.isEmpty {
                Text(model.placement.hint).font(.caption).foregroundColor(.secondary).fixedSize(horizontal:false,vertical:true)
            }
            chat
            HStack(spacing:5) {
                Text(model.checked.map { "上次刷新 " + QuotaGroup.local($0,"HH:mm") } ?? "尚未刷新").monospacedDigit()
                if width >= 365 { Text("· 每 2 分钟自动刷新") }
                Spacer()
                Button { model.refresh() } label:{
                    Label(model.fetching ? "刷新中" : "刷新额度",systemImage:"arrow.clockwise")
                }.buttonStyle(.link).foregroundColor(blue).disabled(model.fetching).help("重新读取订阅额度")
            }.font(.system(size:12)).foregroundColor(.secondary).padding(.horizontal,3)
            if !model.quotaError.isEmpty { Text(model.quotaError).font(.caption).foregroundColor(.orange) }
            TimelineView(.periodic(from:.now,by:30)) { timeline in quota(compact,timeline.date) }
            HStack {
                Text("本地时间").foregroundColor(.secondary)
                Spacer()
                if width >= 310 {
                    Button(compact ? "全部额度窗口" : "查看最低剩余") { model.prefs.compact.toggle(); model.persist() }.buttonStyle(.link)
                } else { Text("拉宽查看明细").foregroundColor(.secondary) }
            }.font(.system(size:12)).padding(.horizontal,3)
        }
    }

    var body: some View {
        GeometryReader { geometry in
            ScrollView {
                VStack(alignment:.leading,spacing:10) {
                    if model.page == .main && attached { dockMain(geometry.size.width) }
                    else if model.page == .main { main(geometry.size.width) }
                    else {
                        HStack {
                            Button { model.open(.main) } label:{ Label("订阅额度",systemImage:"chevron.left") }
                                .buttonStyle(.link).disabled(model.installing || model.saving)
                            Spacer().frame(height:25).overlay(DragArea())
                            Text(model.page == .settings ? "窗口设置" : model.page == .update ? "插件更新" : "使用帮助").font(.headline)
                        }
                        switch model.page {
                        case .settings: SettingsPage(model:model)
                        case .update: UpdatePage(model:model)
                        default: Guide()
                        }
                    }
                    if !model.notice.isEmpty { Text(model.notice).foregroundColor(.orange).font(.caption) }
                }.padding(attached && model.page == .main ? 7 : 13).frame(maxWidth:.infinity,alignment:.leading)
            }
        }.background(Color(nsColor:.windowBackgroundColor))
    }
}

private struct SettingsPage: View {
    @ObservedObject var model:Board
    var body: some View {
        VStack(alignment:.leading,spacing:16) {
            Picker("显示方式", selection:$model.draft.dock) {
                Text("独立窗口").tag(false); Text("吸附在 Codex 内").tag(true)
            }
            Picker("运行方式", selection:$model.startup) {
                Text("随 Codex 启停").tag(false); Text("登录后常驻").tag(true)
            }.disabled(!model.loginKnown)
            if !ChatTarget.isTrusted {
                Text("额度和更新无需辅助功能权限。识别前台聊天和窗口位置需要你在系统设置中授权。").foregroundColor(.secondary)
                Button("打开辅助功能设置") {
                    if let url = URL(string:"x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility") { NSWorkspace.shared.open(url) }
                }
            }
            Divider()
            Group {
                Toggle("窗口置顶",isOn:$model.draft.pin)
                Toggle("记住位置",isOn:$model.draft.remember)
                Button(model.reset ? "保存后恢复默认位置":"恢复默认位置") { model.reset = true }
            }.disabled(model.draft.dock)
            HStack {
                Spacer()
                Button("取消") { model.open(.main) }
                Button("保存") { model.save(model.draft,model.startup,reset:model.reset) }.buttonStyle(.borderedProminent)
            }
        }.toggleStyle(.switch).padding(.vertical,10).disabled(model.saving)
    }
}

private struct UpdatePage: View {
    @ObservedObject var model:Board
    var data:JSON { model.update }
    var status:String {
        if model.checking { return model.installing ? "正在安装并验证…" : "正在检查正式版…" }
        return ["current":"已是最新正式版","available":"发现新版本","updated":"已更新，请重新加载","ahead":"本机版本高于最新正式版"][data.string("status")] ?? "更新检查未完成"
    }
    func version(_ title:String,_ key:String) -> some View {
        VStack(spacing:5) {
            Text(title).font(.caption).foregroundColor(.secondary)
            Text(data.string(key).isEmpty ? "—":"v"+data.string(key)).font(.title3).fontWeight(.semibold)
        }.frame(maxWidth:.infinity)
    }
    var body: some View {
        let hooks = data.object("hooks")
        VStack(alignment:.leading,spacing:13) {
            VStack(spacing:7) {
                Mark().scaleEffect(1.6).padding(.vertical,8)
                Text(status).font(.headline)
                Text("Codex Gemini Relay · 看板 v"+model.relay.version).font(.caption).foregroundColor(.secondary)
            }.frame(maxWidth:.infinity)
            HStack { version("当前插件版本","installed"); Divider().frame(height:36); version("最新正式版","latest") }
                .padding(12).background(inset,in:RoundedRectangle(cornerRadius:10))
            Text("安装目录的 Hooks").font(.subheadline).foregroundColor(.secondary)
            if !hooks.rows("checks").isEmpty {
                VStack { Checks(rows:hooks.rows("checks")) }.padding(10).background(inset,in:RoundedRectangle(cornerRadius:10))
            } else { Text(model.checking ? "核验中…" : "未能核验").font(.caption) }
            ForEach(["message","cardNotice"],id:\.self) { key in
                if !data.string(key).isEmpty { Text(data.string(key)).foregroundColor(.orange).font(.caption).textSelection(.enabled) }
            }
            if !hooks.string("hint").isEmpty { Text(hooks.string("hint")).font(.caption) }
            if data.string("status") == "updated" || (!data.string("installed").isEmpty && data.string("installed") != model.relay.version) {
                Text("在 Codex 新建窗口加载新版，再核验当前项目的 Hooks。").font(.caption)
                Button("重新启动看板") { model.relay.run(.restart) { _ in model.notice = "请从菜单栏重新打开看板。" } }
                    .disabled(model.checking)
            }
            HStack {
                Spacer()
                Button("重新检查") { model.check() }
                if let target = model.installTarget {
                    Button("安装 v"+target) { model.check(target:target) }.buttonStyle(.borderedProminent)
                }
            }.disabled(model.checking)
        }.padding(.top,6).fixedSize(horizontal:false,vertical:true)
    }
}

private struct Guide:View {
    var body: some View {
        VStack(alignment:.leading,spacing:10) {
            Text("当前聊天").font(.headline)
            Text("接待开启后，agy 澄清、交办并验收，Codex 执行。全量执行从下一轮起让 agy 自己执行和验收。关闭接待会一并关闭全量执行。")
            Text("当前聊天可导出的历史、任务、支持的图片和相关工具记录会交给已登录的 agy。权限和拒绝决定仍由宿主控制。")
            Text("未识别聊天时，在原聊天输入 /agy 或 /agyoff。新聊天可用 /agy 加任务直接交办。")
            Text("订阅额度").font(.headline)
            Text("看板打开时约每两分钟刷新一次。重置时间按本地时间显示。手动重置余次由服务提供，只供查看。窄窗按每方最低余量显示。")
            Text("更新与窗口").font(.headline)
            Text("「更新」检查插件正式版，选择安装才会升级。更新页核验安装目录，首页核验当前项目。拖动标题栏移动独立窗口，拖动边缘调宽。")
        }.fixedSize(horizontal:false,vertical:true).padding(.vertical,8)
    }
}
