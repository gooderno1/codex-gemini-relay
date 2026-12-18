// macOS only. Run the actual Swift pipe client and the checkout's Node worker.
// The desktop, project, route log and Hooks RPC server are disposable fixtures.
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {randomUUID} from "node:crypto";
import {mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import path from "node:path";
import {DatabaseSync} from "node:sqlite";
import {fileURLToPath} from "node:url";

if (process.platform !== "darwin") {
  console.log("Skipping Mac relay verification on a non-macOS host.");
  process.exit(0);
}

const root = fileURLToPath(new URL("../",import.meta.url));
const home = realpathSync(mkdtempSync(path.join(tmpdir(),"relay-mac-chat-")));
try {
  const codex = path.join(home,".codex"), state = path.join(home,"state");
  const project = path.join(home,"Example"), board = path.join(home,"board");
  const otherProject = path.join(home,"Other"), other = randomUUID();
  const started = Date.now()-15000;
  const day = new Date(started).toISOString().slice(0,10).split("-");
  const logs = path.join(home,"Library/Logs/com.openai.codex",...day);
  for (const dir of [codex,state,project,otherProject,board,logs]) mkdirSync(dir,{recursive:true});
  const thread = randomUUID(), draft = "client-new-thread:"+randomUUID();
  const header = {macOS:true,macWindowCount:1,hwnd:"test",epoch:1,pid:7137,started,
    title:"Synthetic conversation",project:"Example",titleButton:true,canDock:true};
  const db = new DatabaseSync(path.join(codex,"state_5.sqlite"));
  try {
    db.exec("CREATE TABLE threads(id TEXT PRIMARY KEY,cwd TEXT,title TEXT);"+
      "CREATE TABLE projects(id,name); CREATE TABLE project_roots(project_id,position,path)");
    db.prepare("INSERT INTO threads VALUES(?,?,?)").run(thread,project,header.title);
    db.prepare("INSERT INTO threads VALUES(?,?,?)").run(other,otherProject,header.title);
    db.prepare("INSERT INTO projects VALUES(1,?)").run(header.project);
    db.prepare("INSERT INTO project_roots VALUES(1,0,?)").run(project);
  } finally { db.close(); }

  function row(offset,client,route,window=1) {
    return new Date(started+offset).toISOString()+" info IAB_LIFECYCLE received browser sidebar owner sync "+
      "conversationId="+client+" ownerRoutePath="+route+" windowId="+window+"\n";
  }
  const log = path.join(logs,"desktop-"+header.pid+"-t0-synthetic.log");
  writeFileSync(log,row(10,thread,"/local/"+thread));
  const input = {header,log,thread,other,draft,secondWindow:row(12,other,"/local/"+other,2),
    closeWindow:new Date(started+15).toISOString()+" info [browser-session-registry] IAB_LIFECYCLE removed browser session window windowId=2\n",
    firstDraft:row(20,draft,"/"),nextDraft:row(30,"client-new-thread:"+randomUUID(),"/")};

  // Keep the production hook-status path, including an initial partial frame,
  // but allow only two RPC methods and never invoke a user's installed CLI.
  const cli = path.join(home,"synthetic-codex.cjs");
  writeFileSync(cli,`#!/usr/bin/env node
const lines = require("node:readline").createInterface({input:process.stdin});
lines.on("line",line=>{
  const {method,id,params} = JSON.parse(line);
  const reply = result => console.log(JSON.stringify({id,result}));
  if (method === "initialize") reply({});
  else if (method === "hooks/list" && params.cwds.length === 1 && params.cwds[0] === process.cwd())
    setTimeout(()=>reply({data:[{hooks:[]}]}),95);
  else if (method !== "initialized") process.exit(2);
});
`,{mode:0o700});
  const main = path.join(home,"main.swift"), binary = path.join(home,"check");
  writeFileSync(main,String.raw`
import Foundation
import Darwin
import ApplicationServices

func check(_ ok: Bool, _ name: String) {
    if !ok { fputs("Mac verification failed: \(name)\n", stderr); exit(1) }
}
let input = try JSONSerialization.jsonObject(with: FileHandle.standardInput.readDataToEndOfFile()) as! JSON
guard let relay = Relay() else { exit(2) }
var header = input.object("header")

// Start before the old pipe test's preconstructed header. Exercise the same
// bounded traversal and name selection used by the live AX reader.
struct Element: HeaderElement {
    let role: String, subrole: String, title: String, label: String, value: String
    let descendants: [Element]
    let classes: [String]
    let address: String
    var bounds: CGRect? { nil }
    var pressed: Bool { false }
    init(_ role:String, subrole:String = "", title:String = "", label:String = "", value:String = "",
         classes:[String] = [], address:String = "", children:[Element] = []) {
        self.role = role; self.subrole = subrole; self.title = title; self.label = label
        self.value = value; self.classes = classes; self.descendants = children
        self.address = address
    }
    func string(_ key:String) -> String {
        switch key {
        case kAXRoleAttribute: return role
        case kAXSubroleAttribute: return subrole
        case kAXTitleAttribute: return title
        case kAXDescriptionAttribute: return label
        case kAXValueAttribute: return value
        case kAXURLAttribute, kAXDocumentAttribute: return address
        default: return ""
        }
    }
}
let name = header.string("title")
let screen = CGRect(x:0,y:0,width:1200,height:800)
func scan(_ items:[Element], _ title:String = name) -> ChatHeader<Element> {
    ChatHeader(Element("AXWindow",children:items),title:title,window:screen)
}
let classic = Element("AXToolbar",label:"聊天工具栏",children:[Element("AXStaticText",value:name)])
let banner = Element("AXGroup",subrole:"AXLandmarkBanner",children:[classic])
let main = Element("AXGroup",subrole:"AXLandmarkMain",children:[classic])
let sidebar = Element("AXGroup",subrole:"AXLandmarkNavigation",children:Array(repeating:classic,count:200))
let shell = scan([])
check(shell.needsAccessibility && shell.chatTitle == nil && !shell.draft, "cold Electron shell")
check(scan([banner,main]).chatTitle == name, "original banner and static text")
check(scan([sidebar,main]).chatTitle == nil, "ignore sidebar and transcript")
check(scan([banner,main,Element("AXSheet")]).chatTitle == nil, "sheet")
check(scan([banner,main],"Another").chatTitle == nil, "mismatched title")
check(scan([banner,classic,main]).chatTitle == nil, "two chat toolbars")
check(scan([banner,main,main]).chatTitle == nil, "two chat areas")
let truncated = scan([banner,main] + Array(repeating:Element("AXGroup"),count:180) + [Element("AXSheet")])
check(truncated.chatTitle == nil && !truncated.draft, "incomplete scan")
check(scan([main],"New chat").draft, "new draft")
let wrapped = Element("AXButton",children:[Element("AXStaticText",title:name)])
let alternate = Element("AXToolbar",title:"聊天工具列",children:[
    wrapped, Element("AXImage",title:"專案：Example"), Element("AXButton",title:"顯示分頁")])
let result = scan([sidebar,alternate,main])
check(result.chatTitle == name && result.project == "Example" && result.tabsClosed, "alternate chrome")
let back = Element("AXButton",title:"Back to Example",classes:["text-conversation-title","px-conversation-title-inline","text-secondary"])
let menu = Element("AXPopUpButton",label:"Project: Example",classes:["conversation-header-control","text-conversation-title"],
                   children:[Element("AXStaticText",value:name)])
let inline = Element("AXGroup",subrole:"AXLandmarkBanner",children:[back,menu])
check(scan([inline,main],"Codex").chatTitle == name, "marked title with generic window")
check(scan([inline,main],"Codex").project == "Example", "project description is not a title")
check(scan([banner,main],name + " — Codex").chatTitle == nil, "no prefix matches")
let prefixed = Element("AXToolbar",title:"Chat toolbar",children:[Element("AXButton",title:"项目：需求")])
check(scan([prefixed,main],"项目：需求").chatTitle == "项目：需求", "title beginning with a project label")
check(scan([inline,main],"Different").chatTitle == nil, "conflicting window")
check(scan([Element("AXToolbar",title:"Chat toolbar",children:[Element("AXButton",title:name)])]).chatTitle == name,
      "title attributes without banner")
header["title"] = result.chatTitle
header["project"] = result.project
let pathA = "/local/" + input.string("thread")
let pathB = "/local/" + input.string("other")
let area = Element("AXWebArea",address:"app://-" + pathA + "?hostId=local&tab=test",children:[banner,main])
let hashArea = Element("AXWebArea",address:"app://-/index.html#" + pathB,children:[banner,main])
check(scan([area]).document == .local(pathA), "local foreground document, query removed")
check(scan([hashArea]).document == .local(pathB), "fragment route")
let conflict = Element("AXWindow",address:"app://-" + pathB,children:[area])
check(ChatHeader(conflict,title:name,window:screen).document == .unsupported, "conflicting addresses")
let host = Element("AXWebArea",address:"app://-/index.html",children:[banner,main,area])
check(scan([host]).document == .shell, "nested preview is never the chat")
for invalid in ["https://example.invalid" + pathA,"app://-" + pathA + "?hostId=remote",
                "app://-/?hostId=remote#" + pathA,"app://-" + pathA + "?hostId=local&hostId=remote",
                "app://-/settings","app://-/local/partial","app://-/local/../" + pathA] {
    check(ChatDocument(invalid) == .unsupported, "non-local or ambiguous document")
}
let draftPath = "/local/" + input.string("draft")
check(ChatDocument("app://-" + draftPath) == .local(draftPath), "draft document")
func append(_ key: String) throws {
    let stream = try FileHandle(forWritingTo: URL(fileURLWithPath:input.string("log")))
    defer { try? stream.close() }
    try stream.seekToEnd()
    try stream.write(contentsOf:Data(input.string(key).utf8))
}
func request(_ view: JSON, _ binding: JSON? = nil, _ control: String = "", allow: Bool? = nil,
             change: Bool = false) -> JSON {
    var payload: JSON = ["kind":"mode","header":view,"control":control]
    if let binding {
        payload["prior"] = binding
        payload["token"] = binding.string("token")
    }
    var result: JSON?, calls = 0
    relay.run(.chat,payload,confirm:{
        calls += 1
        if change { do { try append("nextDraft") } catch { exit(3) } }
        return allow == true
    }) { result = $0 }
    let timeout = Date().addingTimeInterval(10)
    while result == nil && Date() < timeout { RunLoop.main.run(until:Date().addingTimeInterval(0.01)) }
    check(result?["mode"] != nil, "worker completed")
    check(calls == (allow == nil ? 0 : 1), "one confirmation per requested write")
    return result!
}

let first = request(header)
let prior = first.object("prior")
check(!prior.string("token").isEmpty && !first.object("mode").flag("active"), "initial binding")
check(first.object("mode").string("hookState") == "action_required", "final hook reply after partial frame")
let denied = request(header,prior,"reception",allow:false)
check(!denied.object("mode").flag("available"), "denied click")
check(!request(header).object("mode").flag("active"), "denied click left state untouched")
let accepted = request(header,prior,"reception",allow:true)
check(accepted.object("mode").flag("active") && !accepted.object("mode").flag("fullExecution"), "reception")
let replay = request(header,prior,"fullExecution").object("mode")
check(replay.flag("stale") && !replay.flag("fullExecution"), "replayed click")
let full = request(header,accepted.object("prior"),"fullExecution",allow:true).object("mode")
check(full.flag("active") && full.flag("fullExecution"), "full execution")

// Exercise the same Board actions as the segmented picker. Only the focused
// window is simulated. Re-read it on confirmation and after the RPC returns.
var foreground: JSON?
let board = Board(relay) { _, failed in
    if foreground == nil { failed(shell.issue) }
    return foreground
}
func waitForBoard(_ ready: () -> Bool, _ detail: String) {
    let deadline = Date().addingTimeInterval(10)
    while !ready() && Date() < deadline { RunLoop.main.run(until:Date().addingTimeInterval(0.01)) }
    check(ready(),detail)
}
board.action("refreshHooks")
check(!board.canChange && board.targetIssue == shell.issue, "missing accessibility tree")
foreground = header
board.action("refreshHooks")
waitForBoard({ board.canChange }, "board recovered")
check(board.targetIssue.isEmpty && board.mode.flag("active"), "existing agy selection")
board.action("reception")
waitForBoard({ board.canChange && !board.mode.flag("active") }, "picker returned to Codex")
board.action("reception")
waitForBoard({ board.canChange && board.mode.flag("active") }, "picker enabled agy")
check(!board.mode.flag("fullExecution"), "picker defaults to delegated execution")
board.action("fullExecution")
foreground = nil
waitForBoard({ !board.changing }, "lost window during write")
check(!board.canChange && board.mode.isEmpty, "drop stale picker")

// Both chats have the same title, and neither route updates on a focus switch.
// Start a read in A and switch to B before its delayed hook result can arrive.
try append("secondWindow")
var a = header
a["macWindowCount"] = 2
a["macFocusID"] = "focus-A"
var b = a
b["hwnd"] = "native-other"
b["macFocusID"] = "focus-B"
b["project"] = "Other"
guard case .local(let exactB) = scan([hashArea]).document else { exit(4) }
b["macDocumentRoute"] = exactB
foreground = a
board.action("refreshHooks")
foreground = b
board.inspect(b)
waitForBoard({ board.canChange && board.prior?.string("id") == input.string("other") }, "latest focus wins")
check(!board.mode.flag("active"), "other window starts in Codex")
board.action("fullExecution")
waitForBoard({ board.canChange && board.mode.flag("fullExecution") }, "enable only B")
foreground = a
board.inspect(a)
waitForBoard({ board.canChange && board.prior?.string("id") == input.string("thread") }, "return to A")
check(board.mode.flag("active") && !board.mode.flag("fullExecution"), "A preserved its own reception")
board.action("reception")
foreground = b
board.inspect(b)
waitForBoard({ board.canChange && board.prior?.string("id") == input.string("other") }, "switch during click")
check(board.mode.flag("fullExecution"), "old click cannot change B")
var ambiguous = a
ambiguous["project"] = ""
foreground = ambiguous
board.inspect(ambiguous)
waitForBoard({ !board.mode.isEmpty }, "ambiguous title completed")
check(!board.canChange && board.prior == nil, "no direct route or project, no token")
ambiguous["macDocumentRoute"] = pathA
foreground = ambiguous
board.inspect(ambiguous)
waitForBoard({ board.canChange && board.prior?.string("id") == input.string("thread") }, "address disambiguates")
check(board.mode.flag("active") && !board.mode.flag("fullExecution"), "A unchanged after stale click")
try append("closeWindow")

var draft = header
draft["epoch"] = 2
draft["titleButton"] = false
draft["title"] = ""
draft["newChat"] = true
try append("firstDraft")
let pending = request(draft).object("prior")
check(!pending.string("token").isEmpty, "draft binding")
let moved = request(draft,pending,"reception",allow:true,change:true).object("mode")
check(moved.flag("stale") && !moved.flag("available"), "route changed during confirmation")
let fresh = request(draft).object("prior")
let enabled = request(draft,fresh,"fullExecution",allow:true).object("mode")
check(enabled.flag("newChat") && enabled.flag("active") && enabled.flag("fullExecution"), "new draft")

let group = QuotaGroup(["name":"example","manualResetsRemaining":0,"rows":[
    ["label":"missing"], ["label":"high","value":98],
    ["label":"later","value":10,"reset":"2030-01-02T00:00:00Z"],
    ["label":"earlier","value":10,"reset":"2030-01-01T00:00:00.000Z"]
] as [JSON]])
check(group.lowest?.label == "earlier" && group.lowest?.value == 10, "lowest quota and reset tie")
check(group.manual == 0 && group.rows.first?.percent == "—", "missing and manual zero")
let zero = QuotaGroup(["rows":[["value":4],["value":0]] as [JSON]])
check(zero.lowest?.percent == "0%", "zero balance")
check(QuotaGroup(["rows":[["label":"missing"]]]).lowest == nil, "all values missing")

for (x,y,expectedY) in [(-1770.0,100.0,180.0),(1550.0,400.0,-120.0),(90.0,-1000.0,1280.0),(10.0,1100.0,-820.0)] {
    let bounds = CGRect(x:x,y:y,width:1280,height:800)
    let actual = ChatTarget.appKitFrame(bounds,primaryHeight:1080)
    check(actual == CGRect(x:x,y:expectedY,width:1280,height:800), "secondary screen coordinates")
}
print("verified")
`);
  execFileSync("/usr/bin/xcrun",["swiftc","-warnings-as-errors","plugins/agy/mac/Relay.swift",
    "plugins/agy/mac/ChatHeader.swift","plugins/agy/mac/ChatTarget.swift","plugins/agy/mac/Board.swift",
    "plugins/agy/mac/Docking.swift",main,"-o",binary],{cwd:root,timeout:180000});
  // Use an allowlist. In particular, do not inherit user state, NODE_OPTIONS,
  // model credentials, plugin paths, or an existing session ID.
  const env = {
    HOME:home,TMPDIR:home,PATH:"/usr/bin:/bin",CODEX_HOME:codex,CODEX_AGY_DATA:state,
    CODEX_AGY_MAC_DIR:board,CODEX_AGY_CARD_NODE:process.execPath,CODEX_AGY_ROOT:root,
    CODEX_AGY_CODEX_BINARY:cli,CODEX_AGY_BINARY:"/usr/bin/false",
  };
  const result = execFileSync(binary,[],{cwd:home,env,input:JSON.stringify(input),encoding:"utf8",timeout:45000});
  assert.equal(result.trim(),"verified");
  const saved = new DatabaseSync(path.join(state,"state.sqlite"),{readOnly:true});
  try {
    const changes = saved.prepare("SELECT root,thread,active,full_execution FROM frontdesk_switches ORDER BY rowid").all();
    assert.deepEqual(changes.map(r=>[r.root,r.thread,r.active,r.full_execution]),
      [[project,thread,1,0],[project,thread,1,1],[project,thread,0,0],[project,thread,1,0],[otherProject,other,1,1]]);
    const drafts = saved.prepare("SELECT root,client,active,full_execution FROM frontdesk_drafts").all();
    assert.equal(drafts.length,1);
    assert.equal(drafts[0].root,project);
    assert.ok(input.nextDraft.includes("conversationId="+drafts[0].client+" "));
    assert.deepEqual([drafts[0].active,drafts[0].full_execution],[1,1]);
  } finally { saved.close(); }
  console.log("Mac relay passed: AX document fixtures, multi-window Board actions, focus change during confirmation, delayed results, isolated switch history, drafts and 4 screen offsets.");
} finally {
  rmSync(home,{recursive:true,force:true});
}
