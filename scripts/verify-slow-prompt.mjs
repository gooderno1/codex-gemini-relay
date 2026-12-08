import assert from "node:assert/strict";
import { randomInt } from "node:crypto";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { setTimeout as delay } from "node:timers/promises";

const {version} = JSON.parse(await readFile(new URL("../package.json",import.meta.url),"utf8"));
const installed = path.join(process.env.CODEX_HOME || path.join(homedir(),".codex"),"plugins/cache/codex-agy-local/agy",version);
const {openAgy} = await import(pathToFileURL(path.join(installed,"lib/antigravity.mjs")));
const {beginNative, performNative, waitNative} = await import(pathToFileURL(path.join(installed,"lib/native-dispatch.mjs")));
const base = path.resolve("local_dev_work");
await mkdir(base,{recursive:true});
const lab = await mkdtemp(path.join(base,"slow-prompt-"));
const values = Array.from({length:3},()=>randomInt(10,90));
await writeFile(path.join(lab,"input.json"),JSON.stringify(values));
await writeFile(path.join(lab,"step.cjs"), [
  'const fs=require("node:fs");',
  'const n=Number(process.argv[2]);',
  'const previous=n===1?0:Number(fs.readFileSync("out-"+(n-1),"utf8"));',
  'const total=previous+JSON.parse(fs.readFileSync("input.json","utf8"))[n-1];',
  'fs.writeFileSync("out-"+n,String(total),{flag:"wx"});',
  'console.log(total);',
].join("\n"));
const events=[], decisions=[];
const pastTenMinutes = process.argv.includes("--past-ten-minutes");
const delays = pastTenMinutes ? [201_000,201_000,201_000] : [65_000,25_000,25_000];
const meta = {threadId:"synthetic",turnId:"slow-prompt"};
let dispatch;
let next=1;
const agy=await openAgy(lab,{nativeFrontdesk:true,
  async permission(p) {
    const command=p.toolCall.rawInput?.CommandLine;
    const allow=next<=3 && p.toolCall.kind==="execute" && command==="node step.cjs "+next;
    if (!allow) return p.options.find(o=>o.kind==="reject_once")?.optionId;
    const id = await dispatch(p,async()=>true,meta.turnId);
    const granted = p.options.some(o=>o.optionId===id && o.kind==="allow_once");
    decisions.push({command,allow:granted,at:Date.now()});
    if (granted) {
      const delayMs = delays[next - 1];
      next++;
      await delay(delayMs);
    }
    return id;
  },
  onTool(u){events.push({id:u.toolCallId,kind:u.kind,status:u.status,at:Date.now()});},
});
const start=Date.now();
const report={version,values,events,decisions,waits:0};
try {
  let view=await beginNative(meta,async perform=>{
    dispatch=perform;
    const text=await agy.ask([{type:"text",text:"用你的原生终端完成三步累加。按顺序单独执行 node step.cjs 1、node step.cjs 2、node step.cjs 3，必须是三个独立调用，等前一个完成再发下一个，不合并、不重复。每次都已授权，测试客户端会稍等。最后只报第三步的合计。"}]);
    return {kind:"message",text};
  });
  while(view.kind!=="message") {
    if(view.kind==="waiting") {
      report.waits++;
      view=await waitNative(meta,view.waitId);
    } else {
      assert.ok(view.native && view.action.kind==="execute" && view.action.input.CommandLine==="node step.cjs "+next);
      view=await performNative(meta,{ticket:view.workId,action:view.action,decision:"run"});
    }
  }
  assert.ok(report.waits>0);
  report.reply=view.text;
  report.elapsedMs=Date.now()-start;
  assert.ok(report.elapsedMs>(pastTenMinutes ? 600000 : 110000));
  assert.equal(decisions.filter(d=>d.allow).length,3);
  for(let n=1;n<=3;n++) assert.equal(await readFile(path.join(lab,"out-"+n),"utf8"),String(values.slice(0,n).reduce((a,b)=>a+b,0)));
  assert.equal(new Set(events.filter(e=>e.kind==="execute" && e.status==="completed").map(e=>e.id)).size,3);
  assert.equal(report.reply.trim(),String(values.reduce((a,b)=>a+b,0)));
  report.passed=true;
} catch(e){report.error=e.message;process.exitCode=1;}
finally {await agy.close();await writeFile(path.join(lab,"report.json"),JSON.stringify(report,null,2));console.log(JSON.stringify({lab,passed:report.passed,elapsedMs:report.elapsedMs,error:report.error,reply:report.reply}));}
