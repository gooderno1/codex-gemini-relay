// Real Codex app-server and installed hooks. Pass --live for a real ACP peer.
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { appendFile, cp, mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { codexPrimary, textInput } from "./codex-primary.mjs";
import { exec, executable } from "../plugins/agy/lib/process.mjs";
import { openAgy } from "../plugins/agy/lib/antigravity.mjs";
import { rootKey, sha } from "../plugins/agy/lib/history.mjs";
import { registry, frontdeskMode, changeFrontdesk } from "../plugins/agy/lib/registry.mjs";
import { finalReceipt, inputBinding, flow } from "../plugins/agy/lib/workflow.mjs";
import { version } from "../plugins/agy/lib/version.mjs";

const failure = "\n⚠ agent executor error: generating and executing: resolving message[17] media: mediaresolve: request inline media budget exceeded: request media exceeds limit 25165824\n";
const initialPrompt = "请核对本轮合成记录。";
const trace = lab => path.join(lab,"acp.jsonl");
async function events(lab) {
  const lines = await readFile(trace(lab),"utf8");
  return lines.split("\n").filter(Boolean).map(line=>JSON.parse(line));
}

async function acp(lab) {
  const send = data => process.stdout.write(JSON.stringify({jsonrpc:"2.0",...data})+"\n");
  const record = data => appendFile(trace(lab),JSON.stringify(data)+"\n");
  assert.ok(process.argv.includes("codex-agy-native-v1"));
  let sessionId;
  for await (const line of createInterface({input:process.stdin})) {
    const {id,method,params} = JSON.parse(line);
    let result = {};
    if (method==="initialize") {
      result = {protocolVersion:1,agentCapabilities:{sessionCapabilities:{resume:{}}}};
    } else if (method==="session/new" || method==="session/resume") {
      assert.equal(path.resolve(params.cwd),path.join(lab,"work"));
      sessionId = method==="session/new" ? randomUUID() : params.sessionId;
      assert.ok(sessionId);
      await record({method,sessionId});
      result = {sessionId};
    } else if (method==="session/prompt") {
      assert.equal(params.sessionId,sessionId);
      // Both the first session and its one allowed replacement exceed the limit.
      const broken = (await events(lab)).filter(e=>e.method==="session/new").slice(0,2).some(e=>e.sessionId===sessionId);
      const text = broken ? failure : JSON.stringify({kind:"message",text:randomBytes(9).toString("hex")});
      const hasOriginal = params.prompt.some(block=>block.type==="text" && block.text.includes(initialPrompt));
      await record({method,sessionId,text,hasOriginal});
      send({method:"session/update",params:{sessionId,update:{sessionUpdate:"agent_message_chunk",content:{type:"text",text}}}});
      result = {stopReason:"end_turn"};
    } else throw Error("Unexpected ACP method "+method);
    send({id,result});
  }
}

async function overLimit(cwd,plugin) {
  // Use only the checked-in public icon in a new disposable session.
  const icon = await readFile(path.join(plugin,"assets/relay.png"));
  const image = {type:"image",mimeType:"image/png",data:icon.toString("base64")};
  const count = Math.floor(24*1024*1024/icon.length)+1;
  const peer = await openAgy(cwd,{nativeFrontdesk:true});
  try {
    try {
      await peer.ask([{type:"text",text:"Do not call any tools. Reply OK."},...Array(count).fill(image)],90000);
      throw Error("This CLI accepts the historical payload. Use verify-recovery-once.mjs for deterministic injection.");
    } catch(error) { if(error.code!=="AGY_MEDIA_LIMIT")throw error; }
    return peer.sessionId;
  } finally { await peer.close(); }
}

async function verify(live,installed) {
  if (installed && !live) throw Error("--installed requires --live");
  const repo = fileURLToPath(new URL("../",import.meta.url));
  const base = path.join(repo,"local_dev_work");
  await mkdir(base,{recursive:true});
  const lab = await mkdtemp(path.join(base,"media-recovery-"));
  const cwd = path.join(lab,"work");
  await mkdir(cwd);
  const root = await rootKey(cwd);
  process.env.CODEX_AGY_DATA = path.join(lab,"state");
  process.env.CODEX_AGY_QUOTA_WORKER = "1";
  const report = {version,host:(await exec(executable("codex"),["--version"],{windowsHide:true})).stdout.trim(),
    acp:live?"live":"synthetic",installed,approvals:[],turns:[]};

  // Replace the child executable only in the disposable copy. Its ACP parsing,
  // decision handling, session binding and message delivery all run unchanged.
  const sourceRoot = path.join(repo,"plugins/agy");
  const plugin = live ? sourceRoot : path.join(lab,"agy");
  if (!live) {
    await cp(sourceRoot,plugin,{recursive:true});
    const file = path.join(plugin,"lib/antigravity.mjs");
    const source = await readFile(file,"utf8");
    const launch = 'new Rpc(executable("agy"), args, cwd,';
    const directory = 'path.join(homedir(), ".gemini", "config",';
    assert.ok(source.includes(launch) && source.includes(directory),"Check the ACP launch and agent directory before running");
    const args = JSON.stringify([fileURLToPath(import.meta.url),"--fixture-acp",lab]);
    await writeFile(file,source.replace(launch,()=>`new Rpc(process.execPath, [...${args},...args], cwd,`)
      .replace(directory,()=>`path.join(${JSON.stringify(lab)}, ".gemini", "config",`));
  }
  const server = installed ? "agy-local" : "probe-agy-local";
  const defaults = JSON.parse(await readFile(path.join(plugin,".mcp.json"),"utf8")).mcpServers["agy-local"];
  const config = {mcp_servers:{[server]:{...defaults,command:process.execPath,args:[path.join(plugin,"server.mjs")],
    cwd,env_vars:[...defaults.env_vars,"CODEX_AGY_CODEX_BINARY"]}}};
  const db = registry(true);
  const client = await codexPrimary(cwd,{
    fullAccessFixture:true,tag:path.basename(lab),threadConfig:installed ? undefined : config,
    developerInstructions:"Disposable integration test. Follow the agy reception hooks for every turn. " +
      "Use only " + server + " agy_submit and agy_status. Never use any other server, run commands, edit files or delegate. " +
      "Return the agy receipt verbatim once, with no commentary.",
    confirmTool(method,p) {
      const tool = p._meta?.tool_name;
      const allowed = method==="mcpServer/elicitation/request" && p.serverName===server && ["agy_submit","agy_status"].includes(tool);
      report.approvals.push({method,tool,allowed});
      return {action:allowed?"accept":"decline",content:allowed?{}:null};
    },
  });
  const {threadId,rpc} = client;
  try {
    changeFrontdesk(db,root,threadId,true,"card-"+randomUUID(),frontdeskMode(db,root,threadId),true);
    const status = await rpc.request("mcpServer/tool/call",{threadId,server,tool:"agy_status",arguments:{refresh:true}});
    report.mode = (status.result??status).structuredContent;
    assert.ok(report.mode.active && report.mode.fullExecution && report.mode.hooks.status==="ready");
    const code = randomBytes(8).toString("hex"), next = randomBytes(8).toString("hex");
    const prompts = [initialPrompt+"不要使用任何工具。合成校验码为 "+code,
      "不要调用任何工具，只回复第一条用户消息中的十六进制校验码。",
      "不要调用任何工具，只回复新的校验码 "+next];
    if (live) {
      const broken = await overLimit(cwd,plugin);
      db.prepare("INSERT INTO native_frontdesk_sessions(agy) VALUES(?)").run(broken);
      db.prepare("INSERT INTO sessions(root,thread,agy) VALUES(?,?,?)").run(root,threadId,broken);
      report.broken = broken;
    }
    for (const prompt of prompts) {
      let error;
      const response = await client.ask([textInput(prompt)]).catch(e=>{error=e;});
      const turn = (await rpc.request("thread/turns/list",{threadId,limit:1,sortDirection:"desc",itemsView:"full"})).data[0];
      const key = [root,threadId,turn.id];
      const messages = turn.items.filter(i=>i.type==="agentMessage");
      const calls = turn.items.filter(i=>i.type==="mcpToolCall").map(({server,tool,status})=>({server,tool,status}));
      const state = flow(db,key), receipt = finalReceipt(db,key);
      const row = {messages,calls,hook:inputBinding(db,key)?.hook_hash===sha(prompt),phase:state?.phase,
        error:state?.error,answer:receipt?.answer,gaps:JSON.parse(receipt?.gaps ?? "[]")};
      report.turns.push(row);
      const index = report.turns.length-1;
      console.log("Turn",index+1,{messages:messages.length,hook:row.hook,phase:row.phase,calls:calls.map(c=>c.tool)});
      if (error) throw error;
      assert.equal(response.turnId,turn.id);
      assert.ok(row.hook);
      assert.equal(row.phase,"final");
      assert.equal(messages.length,1);
      assert.notEqual(messages[0].phase,"commentary");
      assert.equal(messages[0].text,response.text);
      assert.equal(row.answer,response.text);
      assert.ok(!turn.items.some(i=>["commandExecution","fileChange"].includes(i.type)));
      assert.ok(calls.every(c=>c.server===server && c.status==="completed" && ["agy_submit","agy_status"].includes(c.tool)));
      assert.equal(calls.filter(c=>c.tool==="agy_submit").length,1);
      row.session = db.prepare("SELECT agy FROM sessions WHERE root=? AND thread=?").get(root,threadId).agy;
      const log = !live && await events(lab);
      if (!live) {
        assert.deepEqual(log.map(e=>e.method),["session/new","session/prompt","session/new","session/prompt","session/new","session/prompt","session/resume","session/prompt"].slice(0,2*index+4));
        assert.ok(log.at(-1).hasOriginal,"The new session must still see the first user message");
      }
      if (!index && live) {
        assert.ok(row.session && row.session!==report.broken);
        assert.ok(!row.gaps.includes("AGY_MEDIA_LIMIT"));
        const saved = await rpc.request("mcpServer/tool/call",{threadId,server,tool:"agy_message",arguments:{receipt:receipt.id}});
        assert.equal((saved.result??saved).structuredContent?.diagnostic?.recoveries,1);
      } else if (!index) {
        assert.match(response.text,/24\s*MiB/i);
        assert.ok(row.gaps.includes("AGY_MEDIA_LIMIT"));
        assert.equal(row.session,null);
      } else {
        assert.ok(row.session && row.session !== (live ? report.broken : log[0].sessionId));
        assert.equal(row.session,report.turns[live?0:1].session);
        if (!live) assert.equal(row.session,log.at(-1).sessionId);
        assert.equal(response.text,live ? (index===1 ? code : next) : JSON.parse(log.at(-1).text).text);
      }
    }
    assert.ok(report.approvals.every(a=>a.allowed) && !client.approvals.length);
    report.passed = true;
  } catch (error) {
    report.error = error.stack;
    process.exitCode = 1;
  } finally {
    await rpc.request("thread/archive",{threadId}).catch(()=>{});
    await client.close();
    db.close();
    report.events = await events(lab).catch(()=>[]);
    await writeFile(path.join(lab,"report.json"),JSON.stringify(report,null,2));
    console.log({lab,passed:report.passed,error:report.error});
  }
}

if (process.argv[2]==="--fixture-acp") await acp(process.argv[3]);
else await verify(process.argv.includes("--live"),process.argv.includes("--installed"));
