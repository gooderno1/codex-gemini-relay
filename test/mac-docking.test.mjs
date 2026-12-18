import test from "node:test";
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import path from "node:path";
import {fileURLToPath} from "node:url";
import {hasDeveloperTools} from "../plugins/agy/lib/mac-tools.mjs";

// Exercise the actual Swift placement policy without an Accessibility grant,
// a signed-in user, a GUI session or an active chat token.
test("Mac docking tracks the focused window across screens, blocked geometry and loss of focus", {
  skip:process.platform !== "darwin" || !hasDeveloperTools()
}, t => {
  const dir=mkdtempSync(path.join(tmpdir(),"relay-dock-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const main=path.join(dir,"main.swift"), binary=path.join(dir,"verify");
  writeFileSync(main, String.raw`
import AppKit
let screen = CGRect(x:0,y:0,width:1920,height:1080)
let secondary = CGRect(x:-1600,y:100,width:1600,height:900)
let host = CGRect(x:0,y:29,width:1440,height:903)
let outer = CGRect(x:1132,y:83,width:308,height:316)
let card = CGRect(x:1132,y:83,width:300,height:316)
let heading = CGRect(x:1132,y:93,width:300,height:28)
let rail = DockRail.locate(path:[host,outer,card,heading],window:host)!
precondition(rail.inset == 8 && rail.bottom == 370 && rail.width == 300)
precondition(DockRail.locate(path:[host,heading],window:host) == nil)
precondition(DockRail.locate(path:[host,card,heading],window:host) == nil)
precondition(DockRail.locate(path:[host,outer.offsetBy(dx:-360,dy:0),card.offsetBy(dx:-360,dy:0)],window:host) == nil)
let mac = rail.position(in:CGRect(x:0,y:0,width:1440,height:903))!
precondition(mac.minX == card.minX && mac.maxX == card.maxX)
precondition(903-mac.maxY == card.maxY-host.minY+12 && mac.minY >= 8)
let bounds = CGRect(x:0,y:0,width:1440,height:903)
for (measured,expected) in [(89.0,140.0),(183.5,184.0),(352.0,352.0),(880.0,513.0)] {
    let fitted = rail.position(in:bounds, contentSize:CGSize(width:300,height:measured))!
    precondition(fitted.minX == mac.minX && fitted.maxY == mac.maxY && fitted.height == expected)
    precondition(fitted.width == 300 && fitted.minY >= 8)
}
precondition(rail.position(in:bounds,contentSize:CGSize(width:188,height:151)) == mac)
let narrow = CGRect(x:0,y:0,width:1440,height:670)
let short = rail.position(in:narrow,contentSize:CGSize(width:188,height:181))!
precondition(short.width == 188 && short.height == 181 && short.maxY == narrow.maxY-382)
precondition(rail.position(in:CGRect(x:0,y:0,width:1440,height:649),
                           contentSize:CGSize(width:188,height:140)) == nil)
let target:JSON = ["x":CGFloat(30),"y":CGFloat(50),"width":CGFloat(1400),"height":CGFloat(850),
                   "dockRail":rail,"pid":99,"hwnd":"first","macFocusID":"A","canDock":true,"macWindowCount":1]
var state = Docking.independent
@discardableResult
func sample(_ header:JSON?, reveal:Bool = false, trusted:Bool = true, dock:Bool = true) -> Docking {
    state = state.next(requested:dock,reveal:reveal,trusted:trusted,header:header,screens:[screen,secondary])
    return state
}
func frame(_ placement:Docking) -> CGRect {
    guard case .attached(let rect) = placement else { fatalError("expected a docked window") }
    return rect
}
let first = frame(sample(target,reveal:true))
precondition(first.maxX == 30+1400-8 && first.maxY == 50+850-382)
var changed = target
changed["dockRail"] = DockRail(card:CGRect(x:1112,y:83,width:320,height:370),window:host)!
let lower = frame(sample(changed))
precondition(lower.maxX == first.maxX && lower.width == 320 && lower.maxY == first.maxY-54)
changed.removeValue(forKey:"dockRail")
precondition(sample(changed).isHidden)
precondition(sample(target).isAttached)
changed["dockRail"] = DockRail(card:CGRect(x:1132,y:83,width:300,height:628),window:host)!
precondition(sample(changed).isHidden)
precondition(sample(target).isAttached)
for _ in 0..<4 { precondition(frame(sample(target,reveal:true)) == first) }
var moved = target
moved["x"] = CGFloat(125); moved["y"] = CGFloat(75)
let followed = frame(sample(moved))
precondition(followed == first.offsetBy(dx:95,dy:25))
moved["width"] = CGFloat(1100)
let resized = frame(sample(moved))
precondition(resized.width == first.width && resized.maxX == 125+1100-8)
moved["height"] = CGFloat(693)
let small = frame(sample(moved))
precondition(small.width == 188 && small.maxX == resized.maxX && small.maxY == 75+693-382)
moved["x"] = CGFloat(-1540); moved["y"] = CGFloat(110)
precondition(secondary.contains(frame(sample(moved))))
var a = target, b = moved
a["macWindowCount"] = 2
b["macWindowCount"] = 2
b["macFocusID"] = "B"
// Distinct focused AX objects can share the same CFHash and title.
precondition(DockWindow(a) != DockWindow(b))
precondition(frame(sample(a)) == first)
let second = frame(sample(b))
precondition(secondary.contains(second) && second.width == 188)
var blockedB = b
blockedB["canDock"] = false
blockedB["dockBlocker"] = "focus"
precondition(sample(blockedB).isHidden && state.hint.contains("预览"))
precondition(frame(sample(b)) == second)
precondition(frame(sample(a)) == first)
precondition(frame(sample(target)) == first)
for unsupported in [["canDock":false],["macWindowCount":0],["pid":0],["hwnd":""],["width":CGFloat(830)],
                    ["height":CGFloat(470)],["x":CGFloat(1800)]] as [JSON] {
    let blocked = target.merging(unsupported) { _, new in new }
    precondition(sample(blocked).isHidden && !state.hint.isEmpty)
    precondition(!sample(blocked,reveal:true).hint.isEmpty)
    precondition(sample(target).isAttached)
}
precondition(sample(nil).isHidden)
precondition(sample(nil).isHidden)
var smallChat = target
smallChat["canDock"] = false
smallChat["dockBlocker"] = "content"
precondition(sample(smallChat).hint.contains("左侧栏"))
smallChat["dockBlocker"] = "sidebar"
precondition(sample(smallChat).hint.contains("右侧栏"))
precondition(sample(target).isAttached)
precondition(!sample(nil,reveal:true,trusted:false).hint.isEmpty)
precondition(sample(target).isAttached)
precondition(sample(target,dock:false) == .independent)
precondition(sample(nil,dock:false) == .independent)
precondition(sample(target,dock:false) == .independent)
print("ok")
`);
  const mac=fileURLToPath(new URL("../plugins/agy/mac/",import.meta.url));
  execFileSync("/usr/bin/xcrun",["swiftc","-warnings-as-errors",path.join(mac,"Relay.swift"),
    path.join(mac,"Docking.swift"),main,"-o",binary],{timeout:180000});
  assert.equal(execFileSync(binary,[],{encoding:"utf8",timeout:10000}).trim(),"ok");
});
