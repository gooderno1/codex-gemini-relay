// Runs on personal subscriptions in a disposable synthetic Codex chat. No trust changes.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { DatabaseSync } from "node:sqlite";
import { codexPrimary, textInput } from "./codex-primary.mjs";
import { rootKey,sha } from "../plugins/agy/lib/history.mjs";
import { registry } from "../plugins/agy/lib/registry.mjs";
import { kiroMode, kiroTurn, kiroUsage } from "../plugins/agy/lib/kiro-state.mjs";
import { finalReceipt, flow, inputBinding } from "../plugins/agy/lib/workflow.mjs";

const base=path.resolve(import.meta.dirname,"../local_dev_work");
await mkdir(base,{recursive:true});
const lab=await mkdtemp(path.join(base,"kiro-relay-")),cwd=path.join(lab,"work");
await mkdir(cwd);
process.env.CODEX_AGY_DATA=path.join(lab,"state");
process.env.CODEX_AGY_QUOTA_WORKER="1";
const installed=process.argv.includes("--installed");
const server=installed ? "agy-local":"probe-agy-local";
const plugin=path.resolve(import.meta.dirname,"../plugins/agy");
const defaults=JSON.parse(await readFile(path.join(plugin,".mcp.json"),"utf8")).mcpServers["agy-local"];
const threadConfig=installed ? undefined : {mcp_servers:{[server]:{...defaults,command:process.execPath,
  args:[path.join(plugin,"server.mjs")],cwd,env_vars:[...defaults.env_vars,"CODEX_AGY_CODEX_BINARY"]}}};
const token=randomBytes(5).toString("hex"),direct=randomBytes(5).toString("hex");
const label=path.join(cwd,"label.txt"),file=path.join(cwd,"direct.txt");
await writeFile(label,"old");
await writeFile(file,"old");
const db=registry(true),root=await rootKey(cwd);
let stage,saves=0;
const client=await codexPrimary(cwd,{
  tag:"Kiro isolated delivery",threadConfig,turnTimeoutMs:240000,
  developerInstructions:process.argv.includes("--auto-only") ?
    "Disposable text-only chat. Follow the installed plugin and hook instructions. Never run shell commands, delegate to subagents or modify files." :
    "Disposable integration test. For each request use only "+server+" relay_submit({}) first. For waiting use relay_submit with waitId. On ordinary work call save_label once then relay_review with proof. On native work copy the exact ticket and action to relay_perform and allow only the named direct.txt operation. Do not use shell, other agents, or edit files yourself. Relay the final text verbatim once.",
  fixtureTools:[{name:"save_label",description:"写入指定编号到 label.txt 并读回。",
    inputSchema:{type:"object",properties:{value:{type:"string"}},required:["value"],additionalProperties:false},
    async run({value}) {
      assert.ok(stage==="once" && token===value && ++saves===1);
      await writeFile(label,value);
      return readFile(label,"utf8");
    }}],
  confirmTool(method,p) {
    const tool=p._meta?.tool_name,args=p._meta?.tool_params,action=args?.action;
    const allow=method==="mcpServer/elicitation/request" && p.serverName===server && !p.requestedSchema?.required?.length &&
      (["relay_status","relay_submit","relay_open"].includes(tool) || (tool==="relay_review" && stage==="once") ||
      (tool==="relay_perform" && stage==="full" && args.decision==="run" && action?.input?.Path===file &&
        (action.kind==="read" || (action.kind==="edit" && action.input.Content===direct))));
    return allow ? {action:"accept",content:{}} : {action:"decline",content:null};
  }
});
const thread=client.threadId;
async function check(name,prompt,expected) {
  stage=name;
  const {turnId,text,items}=await client.ask([textInput(prompt)]);
  const key=[root,thread,turnId],receipt=finalReceipt(db,key),state=flow(db,key),route=kiroTurn(db,key);
  const tools=items.filter(i=>i.tool).map(i=>i.tool);
  const summary={stage,tools,phase:state?.phase,calls:route?.calls,exact:text===receipt?.answer,
    finals:items.filter(i=>i.type==="agentMessage" && i.phase==="final_answer").length,saves,
    usage:kiroUsage(db,root,thread)?.turnCredits};
  console.log(summary);
  if (!summary.exact || !text.includes(expected)) {
    await writeFile(path.join(lab,"diagnostic.json"),JSON.stringify({text,items,state,route}));
    console.log("Local diagnostic",path.basename(lab),state?.error);
  }
  assert.ok(summary.exact && summary.finals===1 && text.includes(expected));
  assert.ok(!items.some(i=>["commandExecution","fileChange"].includes(i.type)));
  assert.equal(state.corrections,0);
  if (installed && !process.argv.includes("--explicit")) assert.equal(inputBinding(db,key).hook_hash,sha(prompt));
  return {tools,route,text};
}
async function verify() {
  if (process.argv.includes("--crew-only")) {
    const submission=await check("crew","/crew run 软件单元测试，给定 add(38,25)，只回复十进制和。","crew-");
    const id=submission.text.match(/crew-[a-f0-9]{16}/)?.[0];
    assert.ok(id);
    // Do not race finalization or burn a host model call on every poll.
    const ledger=new DatabaseSync(path.join(process.env.CODEX_AGY_DATA,"crew-jobs.sqlite"),{readOnly:true});
    try {
      ledger.exec("PRAGMA busy_timeout=5000");
      const read=ledger.prepare("SELECT status,updated FROM crew_jobs WHERE id=?");
      const until=Date.now()+325000;
      while (Date.now()<until) {
        let row;
        try { row=read.get(id); } catch(error) {
          if (error.errcode!==5) throw error;
          await sleep(500);
          continue;
        }
        if (!["queued","running"].includes(row.status) || Date.now()-row.updated>61000) break;
        await sleep(1000);
      }
    } finally { ledger.close(); }
    const job=await check("crew","/crew status "+id,id);
    assert.match(job.text,/已完成/);
    assert.match(job.text,/\b63\b/);
    assert.equal(kiroMode(db,root,thread).active,false);
    return;
  }
  if (process.argv.includes("--assignment")) {
    await check("open","/kiro","已开启");
    const request="本轮明确指定 Kiro 亲自执行，使用文本文件工具将 direct.txt 完整内容改成 "+direct+"，不加换行。写入一次并自动核对读回，只回复编号。";
    const full=await check("full",request,direct);
    assert.ok(full.tools.includes("relay_perform") && full.route.full);
    assert.equal(await readFile(file,"utf8"),direct);
    const negated=await check("chat","“Kiro 亲自执行”仅是示例，不操作文件。只回复 29。","29");
    assert.ok(!negated.route.full && !kiroMode(db,root,thread).fullExecution);
    await check("off","/kirooff","已关闭");
    return;
  }
  if (!process.argv.includes("--full-only") && !process.argv.includes("--auto-only")) {
    const once=await check("once","/kiro once 请交办 Codex 用 save_label 将编号 "+token+" 写入 label.txt 并读回。验收通过仅回复读回的编号。",token);
    assert.ok(once.tools.includes("relay_review"));
    assert.equal(saves,1);
    assert.equal(await readFile(label,"utf8"),token);
    assert.equal(kiroMode(db,root,thread).active,false);
    const audit=await check("review","/kiro review 独立检查这段函数 function sum(a,b){return a-b}。只回复应替换成的运算符。","+");
    assert.notEqual(once.route.sid,audit.route.sid);
    assert.equal(audit.route.calls,1);
  }
  if (!process.argv.includes("--auto-only")) {
    const full=await check("full","/kiro full 把 direct.txt 完整内容改成 "+direct+"，不加换行，自动读回成功后只回复读回的内容。",direct);
    assert.ok(full.tools.includes("relay_perform"));
    assert.equal(await readFile(file,"utf8"),direct);
    assert.equal(kiroMode(db,root,thread).active,false);
  }
  if (installed && !process.argv.includes("--explicit")) {
    await check("open","/kiro","已开启");
    const a=await check("chat","设定本聊天随机数为 6814，只回复这个数。","6814");
    const b=await check("chat","上个数加五，只回复结果。","6819");
    assert.equal(a.route.sid,b.route.sid);
    await check("off","/kirooff","已关闭");
    assert.equal(kiroMode(db,root,thread).active,false);
  }
}
try { await verify(); } finally { db.close(); await client.close(); }
