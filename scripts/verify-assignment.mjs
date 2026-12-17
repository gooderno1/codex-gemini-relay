// Windows and macOS live probe. Only the disposable chat uses the checkout and isolated state.
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { codexPrimary, textInput } from "./codex-primary.mjs";
import { subscriptionOnly } from "../plugins/agy/lib/antigravity.mjs";
import { rootKey, sha } from "../plugins/agy/lib/history.mjs";
import { registry, changeFrontdesk, frontdeskMode } from "../plugins/agy/lib/registry.mjs";
import { finalReceipt, flow, inputBinding } from "../plugins/agy/lib/workflow.mjs";
import { version } from "../plugins/agy/lib/version.mjs";

assert.ok(["darwin","win32"].includes(process.platform), "This test exercises the native scoped text interface.");
await subscriptionOnly();
const base = path.resolve(import.meta.dirname, "../local_dev_work");
await mkdir(base, {recursive:true});
const lab = await mkdtemp(path.join(base, "assignment-")), cwd = path.join(lab, "work");
await mkdir(cwd);
process.env.CODEX_AGY_DATA = path.join(lab, "state");
process.env.CODEX_AGY_QUOTA_WORKER = "1";
const installed = process.argv.includes("--installed"), server = installed ? "agy-local" : "probe-agy-local";
const plugin = path.resolve(import.meta.dirname, "../plugins/agy");
const defaults = JSON.parse(await readFile(path.join(plugin, ".mcp.json"), "utf8")).mcpServers["agy-local"];
const threadConfig = installed ? undefined : {mcp_servers:{[server]:{...defaults, command:process.execPath,
  args:[path.join(plugin,"server.mjs")], cwd, env_vars:[...defaults.env_vars,"CODEX_AGY_CODEX_BINARY"]}}};
const code = () => randomBytes(5).toString("hex");
const draft = path.join(cwd, "draft-" + code() + ".txt"), label = path.join(cwd, "label.txt");
const first = code(), second = code(), last = code();
await Promise.all([draft,label].map(file => writeFile(file,"old",{flag:"wx"})));
const db = registry(true), root = await rootKey(cwd);
const report = {version,server,sandbox:"workspace-write",approvals:[],turns:[]};
let stage, saves = 0;
const client = await codexPrimary(cwd, {
  tag:"single turn assignment", threadConfig, turnTimeoutMs:240000,
  developerInstructions:"Disposable integration test. Follow the agy hooks using only " + server +
    " for agy coordination. For native actions, copy the exact ticket and action into agy_perform. " +
    "Allow only the requested draft edit and reads. For a regular work order use only save_label then agy_review. " +
    "Never run commands, delegate or edit files directly. Relay the final receipt verbatim once.",
  fixtureTools:[{
    name:"save_label", description:"将给定编号写入 label.txt 并从磁盘读回。",
    inputSchema:{type:"object", properties:{value:{type:"string"}}, required:["value"], additionalProperties:false},
    async run({value}) {
      assert.ok(stage==="review" && value===last && ++saves===1);
      await writeFile(label,value);
      return readFile(label,"utf8");
    },
  }],
  confirmTool(method,p) {
    const tool = p._meta?.tool_name, args = p._meta?.tool_params, action = args?.action;
    const allow = method==="mcpServer/elicitation/request" && p.serverName===server &&
      !p.requestedSchema?.required?.length && (["agy_status","agy_submit"].includes(tool) ||
      (tool==="agy_review" && stage==="review") ||
      (tool==="agy_perform" && stage==="self" && args.decision==="run" && action?.input?.Path===draft &&
        (action.kind==="read" || (action.kind==="edit" && action.input.Content===first))));
    report.approvals.push({tool,allow});
    return allow ? {action:"accept",content:{}} : {action:"decline",content:null};
  },
});
const {rpc,threadId} = client, mode = () => frontdeskMode(db,root,threadId);
async function check(expected, prompt, token) {
  stage = expected;
  const {items,text,turnId} = await client.ask([textInput(prompt)]);
  const key = [root,threadId,turnId], receipt = finalReceipt(db,key), binding = inputBinding(db,key);
  const stats = JSON.parse(db.prepare("SELECT stats FROM receipt_stats WHERE root=? AND thread=? AND turn=? AND prompt_hash=?")
    .get(...key,binding?.user_hash ?? null)?.stats ?? "{}");
  const attempts = db.prepare("SELECT events FROM native_attempts WHERE root=? AND thread=? AND turn=?").all(...key);
  const events = attempts.flatMap(r=>JSON.parse(r.events));
  const writes = events.filter(e=>e.operation==="write");
  const readBack = events.slice(events.indexOf(writes[0])+1).some(e=>e.engine==="scoped" && e.operation==="read" &&
    e.path===writes[0]?.path && e.status==="ok");
  const tools = items.filter(i=>i.tool).map(i=>i.tool);
  const disk = (await readFile(draft,"utf8"))===first && (await readFile(label,"utf8"))===(expected==="review"?last:"old");
  const row = {expected,stage:stats.stage,reason:stats.reason,requests:stats.requests,tools,attempts:attempts.length,writes:writes.length,saves,
    disk,readBack,exact:text===receipt?.answer,finals:items.filter(i=>i.type==="agentMessage" && i.phase==="final_answer").length};
  report.turns.push(row);
  console.log(row);
  assert.equal(stats.stage,expected);
  assert.equal(stats.reason,"ok");
  assert.ok(row.disk && row.exact && row.finals===1 && text.includes(token));
  assert.ok(binding.hook_hash===sha(prompt) && flow(db,key).corrections===0 && mode().active && !mode().fullExecution);
  assert.ok(!items.some(i=>["commandExecution","fileChange"].includes(i.type)));
  assert.ok(items.filter(i=>i.type==="mcpToolCall").every(i=>i.server===server && i.status==="completed"));
  assert.equal(attempts.length,expected==="self"?1:0);
  assert.equal(tools.includes("agy_perform"),expected==="self");
  for (const i of items.filter(i=>i.result?.structuredContent?.native)) {
    const {ticket,workId}=i.result.structuredContent;
    assert.ok(ticket && ticket===workId);
    assert.equal(items.filter(call=>call.tool==="agy_perform" && call.arguments.ticket===ticket).length,1);
  }
  assert.equal(writes.length,expected==="self"?1:0);
  assert.equal(readBack,expected==="self");
  assert.ok(writes.every(e=>e.engine==="scoped" && e.status==="ok"));
  assert.equal(saves,expected==="review"?1:0);
  assert.equal(tools.includes("agy_review"),expected==="review");
  if (expected==="review") {
    const handoff = items.findIndex(i=>i.result?.structuredContent?.kind==="work" && !i.result.structuredContent.native);
    const save = items.findIndex(i=>i.tool==="save_label");
    assert.ok(handoff>=0 && save>handoff && items.findIndex(i=>i.tool==="agy_review")>save);
  }
}
try {
  changeFrontdesk(db,root,threadId,true,"card-"+randomUUID(),mode());
  const res = await rpc.request("mcpServer/tool/call",{threadId,server,tool:"agy_status",arguments:{refresh:true}});
  const status = (res.result??res).structuredContent;
  assert.equal(status.workerVersion,version);
  assert.ok(status.active && !status.fullExecution && status.hooks.status==="ready");
  const assignment = "本轮 agy 你直接改";
  await check("self","请用文本文件接口把 "+path.basename(draft)+" 的全文替换为 "+first+
    "，不加换行。授权写一次，核对读回结果后只回复新编号。"+assignment+"。",first);
  await check("intake","“"+assignment+"”仅是示例，本轮不要让 agy 执行任何操作，也不要改文件。只回复 "+second,second);
  await check("review","请用 save_label 将 "+last+" 写入 label.txt，核对工具读回的结果，只回复保存的编号。",last);
  assert.ok(report.approvals.every(a=>a.allow) && !client.approvals.length);
  report.passed = true;
} finally {
  if (mode().active) changeFrontdesk(db,root,threadId,false,"card-"+randomUUID(),mode());
  await rpc.request("thread/archive",{threadId}).catch(()=>{});
  await client.close();
  db.close();
  await writeFile(path.join(lab,"report.json"),JSON.stringify(report,null,2));
  console.log({lab,passed:!!report.passed});
}
