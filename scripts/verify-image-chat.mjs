import assert from "node:assert/strict";
import {randomUUID,randomBytes,randomInt} from "node:crypto";
import {copyFile,readFile,writeFile,mkdir,mkdtemp} from "node:fs/promises";
import path from "node:path";
import {fileURLToPath} from "node:url";
import {codexPrimary,textInput} from "./codex-primary.mjs";
import {subscriptionOnly} from "../plugins/agy/lib/antigravity.mjs";
import {rootKey,sha} from "../plugins/agy/lib/history.mjs";
import {registry,changeFrontdesk,frontdeskMode} from "../plugins/agy/lib/registry.mjs";
import {finalReceipt,inputBinding,flow} from "../plugins/agy/lib/workflow.mjs";
import {version} from "../plugins/agy/lib/version.mjs";

await subscriptionOnly();
const repo=fileURLToPath(new URL("../",import.meta.url)),base=path.join(repo,"local_dev_work");
await mkdir(base,{recursive:true});
const lab=await mkdtemp(path.join(base,"image-chat-")),cwd=path.join(lab,"work");
await mkdir(cwd);
process.env.CODEX_AGY_DATA=path.join(lab,"state");
process.env.CODEX_AGY_QUOTA_WORKER="1";
const nonce=randomBytes(6).toString("hex");
const files=["docs/brand/relay-black.png","plugins/agy/assets/relay.png"];
const target=randomInt(3);
files.splice(target,0,"docs/brand/relay-light.png");
const pictures=[], hashes=[];
for (const [i,f] of files.entries()) {
  const image=path.join(cwd,"sample-"+(i+1)+".png");
  await copyFile(path.join(repo,f),image);
  hashes.push(sha(await readFile(image)));
  pictures.push({type:"localImage",path:image});
}
const server="probe-agy-local",plugin=path.join(repo,"plugins/agy");
const defaults=JSON.parse(await readFile(path.join(plugin,".mcp.json"),"utf8")).mcpServers["agy-local"];
const db=registry(true), root=await rootKey(cwd);
const report={version,target:target+1,turns:[],permissionRequests:[]};
const threadConfig={mcp_servers:{[server]:{...defaults,command:process.execPath,args:[path.join(plugin,"server.mjs")],cwd,
  env_vars:[...defaults.env_vars,"CODEX_AGY_CODEX_BINARY"]}}};
const chat=await codexPrimary(cwd,{tag:"three pictures",readOnly:true,threadConfig,turnTimeoutMs:240000,
  developerInstructions:"Disposable integration test. Follow agy reception in every turn. Use only probe-agy-local agy_submit and agy_status. Never invoke other servers, commands, file tools or agents. Return the final receipt text once exactly.",
  confirmTool(method,p) {
    const tool=p._meta?.tool_name;
    const allowed=method==="mcpServer/elicitation/request" && p.serverName===server && ["agy_submit","agy_status"].includes(tool);
    report.permissionRequests.push({tool,allowed});
    return {action:allowed?"accept":"decline",content:allowed?{}:null};
  }});
const {rpc,threadId}=chat;
async function call(tool,args){
  const res=await rpc.request("mcpServer/tool/call",{threadId,server,tool,arguments:args});
  return (res.result??res).structuredContent;
}
try{
  changeFrontdesk(db,root,threadId,true,"card-"+randomUUID(),frontdeskMode(db,root,threadId));
  const status=await call("agy_status",{refresh:true});
  assert.equal(status.workerVersion,version);
  assert.ok(status.active && status.hooks.status==="ready");
  const prompts=[
    "请直接观察按顺序附上的三张图片，哪一张有横向英文标题？仅回复它的序号（从1开始）、竖线、标题原文。不要使用工具。记住校验码 "+nonce,
    "不要使用工具。只回复上轮横向英文标题所在的图号、竖线、上轮校验码。",
    "不要使用工具。只回复第一轮识别出的英文标题原文。"
  ];
  let original;
  for (const [index,prompt] of prompts.entries()){
    const result=await chat.ask([textInput(prompt),...(!index?pictures:[])]);
    const key=[root,threadId,result.turnId], receipt=finalReceipt(db,key), state=flow(db,key);
    const calls=result.items.filter(i=>i.type==="mcpToolCall"),messages=result.items.filter(i=>i.type==="agentMessage");
    const session=db.prepare("SELECT agy FROM sessions WHERE root=? AND thread=?").get(root,threadId).agy;
    if (!index) original=session;
    const ledger=db.prepare("SELECT digest FROM media_deliveries WHERE agy=?").all(session);
    const item={finals:messages.length,calls:calls.map(c=>[c.tool,c.status]),corrections:state?.corrections,
      hook:!!inputBinding(db,key)?.hook_hash,text:result.text,match:receipt?.answer===result.text,
      gaps:receipt?.gaps,images:ledger.length,sameSession:original===session};
    report.turns.push(item);
    console.log("Turn",index+1,{...item,text:undefined});
    assert.equal(item.finals,1);
    assert.ok(item.match && item.hook && item.sameSession);
    assert.equal(item.corrections,0);
    assert.deepEqual(ledger.map(r=>r.digest).sort(),[...hashes].sort());
    assert.ok(calls.every(c=>c.server===server&&c.status==="completed"&&["agy_submit","agy_status"].includes(c.tool)));
    assert.ok(!result.items.some(i=>["fileChange","commandExecution"].includes(i.type)));
    const expected=[(target+1)+"|Codex Gemini Relay",(target+1)+"|"+nonce,"Codex Gemini Relay"][index];
    assert.equal(item.text.trim(),expected);
    const recent=await call("agy_status",{refresh:true});
    assert.equal(recent.latestReceipt,receipt.id);
    const copy=await call("agy_message",{receipt:recent.latestReceipt});
    assert.equal(copy.text,receipt.answer);
    assert.equal(copy.diagnostic.version,version);
    item.diagnostic=copy.diagnostic;
  }
  assert.ok(report.permissionRequests.every(p=>p.allowed));
  assert.deepEqual(await Promise.all(pictures.map(async p=>sha(await readFile(p.path)))),hashes);
  report.passed=true;
} catch(e){ report.error=e.stack; process.exitCode=1; }
finally {
  await rpc.request("thread/archive",{threadId}).catch(()=>{});
  await chat.close(); db.close();
  await writeFile(path.join(lab,"report.json"),JSON.stringify(report,null,2));
  console.log({lab,passed:report.passed,error:report.error?.split("\n")[0]});
}
