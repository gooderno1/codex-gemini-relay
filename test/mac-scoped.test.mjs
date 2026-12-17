import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { link, mkdir, mkdtemp, readFile, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { scopedFile, scopedTarget } from "../plugins/agy/lib/scoped-files.mjs";
import { beginNative, performNative } from "../plugins/agy/lib/native-dispatch.mjs";
import { version } from "../plugins/agy/lib/version.mjs";
import { macTools, hasDeveloperTools } from "../plugins/agy/lib/mac-tools.mjs";
import { documentCommand } from "../plugins/agy/lib/document-command.mjs";

function context(cwd, type = "workspace-write") {
  return {cwd,approval_policy:"on-request",sandbox_policy:{type,network_access:false},permission_profile:{
    type:"managed",network:"restricted",file_system:{type:"restricted",entries:[
      {access:"read",path:{type:"special",value:{kind:"root"}}},
      {access:"write",path:{type:"path",path:cwd}},
      {access:"none",path:{type:"path",path:path.join(cwd,"Secret")}},
    ]}}};
}
const read = file => ({op:"read",path:file});
const write = (file,text = "已确认") => ({op:"write",path:file,text});

test("macOS scoped text binds one approval to one local file", {skip:!hasDeveloperTools()},async t=>{
  const root = await mkdtemp(path.join(tmpdir(),"agy-mac-scope-"));
  const oldHome = process.env.CODEX_HOME;
  process.env.CODEX_HOME = path.join(root,"profile");
  t.after(async()=>{
    if (oldHome == null) delete process.env.CODEX_HOME; else process.env.CODEX_HOME = oldHome;
    await rm(root,{recursive:true,force:true});
  });
  const helper = path.join(process.env.CODEX_HOME,"codex-agy-mac","helpers",version,"MacTools");
  await mkdir(path.dirname(helper),{recursive:true});
  const src = fileURLToPath(new URL("../plugins/agy/lib/MacTools.swift",import.meta.url));
  execFileSync("/usr/bin/swiftc",["-swift-version","5",src,"-o",helper]);
  assert.equal(macTools("text").exe,helper);
  const cwd=path.join(root,"合成 workspace");
  await mkdir(cwd);
  const ctx=context(cwd);
  const target=path.join(cwd,"demo.txt");
  const outside=path.join(root,"private.txt");
  await writeFile(outside,"外部");
  await t.test("workspace write, read-only read, explicit refusal of write and undeclared roots",async()=>{
    const text = "第一行\n第二行🙂\n";
    const granted = {authorize: t.mock.fn(async()=>{})};
    assert.deepEqual(await scopedFile(ctx,write(target,text),granted),{status:"ok",text});
    assert.equal(await readFile(target,"utf8"),text);
    assert.deepEqual(await scopedFile(context(cwd,"read-only"),read("demo.txt"),granted),{status:"ok",text});
    assert.equal((await scopedFile(context(cwd,"read-only"),write(target),granted)).status,"outside");
    assert.equal((await scopedFile(ctx,read(outside),granted)).status,"outside");
    assert.equal((await scopedFile(ctx,write(outside),granted)).status,"outside");
    assert.equal(granted.authorize.mock.callCount(),2);
    assert.equal(await readFile(outside,"utf8"),"外部");
    const other=path.join(root,"extra");
    await mkdir(other);
    ctx.sandbox_policy.writable_roots=[other];
    const file=path.join(other,"report.txt");
    assert.equal(scopedTarget(ctx,write(file)),null);
    ctx.permission_profile.file_system.entries.push({access:"write",path:{type:"path",path:other}});
    assert.equal((await scopedFile(ctx,write(file))).status,"ok");
    assert.equal(await readFile(file,"utf8"),"已确认");
    for (const name of ["Secret/file","secret/file","SEcret/file",".git/index",".Códex/../file",".AGENTS/x",".codex/config","a\\b","../private.txt","C:/f"])
      assert.equal(scopedTarget(ctx,write(name)),null,name);
  });
  await t.test("denial and cancellation leave disk untouched, approved ticket is single-use",async()=>{
    const original=await readFile(target,"utf8");
    const meta={threadId:"synthetic",turnId:"turn"};
    const request={toolCall:{kind:"edit",rawInput:{Path:target,Content:"changed"}},
      options:[{kind:"allow_once",optionId:"allow"},{kind:"reject_once",optionId:"deny"}]};
    async function invoke(decision) {
      const pending=await beginNative(meta,async (dispatch,signal)=>scopedFile(ctx,write(target,"changed"),{
        signal,authorize:async()=>{
          if(await dispatch(request,async()=>true,meta.turnId)!=="allow") throw Error("denied");
        },
      }));
      assert.equal(await readFile(target,"utf8"),original);
      const args={ticket:pending.ticket,action:pending.action,decision};
      const result=performNative(meta,args);
      await assert.rejects(performNative(meta,args));
      return result;
    }
    await assert.rejects(invoke("stop"),/denied/);
    const controller = new AbortController();
    await assert.rejects(scopedFile(ctx,write(target),{signal:controller.signal,authorize:async()=>controller.abort()}));
    assert.equal(await readFile(target,"utf8"),original);
    assert.deepEqual(await invoke("run"),{status:"ok",text:"changed"});
    assert.equal(await readFile(target,"utf8"),"changed");
  });
  await t.test("reject aliases, hard links, symlinks and special files before requesting permission",async()=>{
    const noConsent = {authorize:t.mock.fn(async()=>{throw Error("unexpected")})};
    await symlink(outside,path.join(cwd,"linked"));
    await symlink(root,path.join(cwd,"redirect"));
    await link(outside,path.join(cwd,"hard"));
    execFileSync("/usr/bin/mkfifo",[path.join(cwd,"fifo")]);
    for (const name of ["linked","hard","redirect/private.txt","fifo","DEMO.txt"]) {
      await assert.rejects(scopedFile(ctx,read(name),noConsent));
      if (name !== "DEMO.txt") await assert.rejects(scopedFile(ctx,write(name),noConsent));
    }
    assert.equal(noConsent.authorize.mock.callCount(),0);
    assert.equal(await readFile(outside,"utf8"),"外部");
  });
  await t.test("revalidate the open parent, the final inode and absence across authorization",async()=>{
    const dir=path.join(cwd,"folder"),old=path.join(cwd,"moved"),file=path.join(dir,"f");
    await mkdir(dir);await writeFile(file,"first");
    await assert.rejects(scopedFile(ctx,write(file),{authorize:async()=>{
      await rename(dir,old);await mkdir(dir);await writeFile(file,"second");
    }}));
    assert.equal(await readFile(path.join(old,"f"),"utf8"),"first");
    assert.equal(await readFile(file,"utf8"),"second");
    await assert.rejects(scopedFile(ctx,write(file),{authorize:async()=>{
      await rename(file,file+".old");await writeFile(file,"other");
    }}));
    assert.equal(await readFile(file,"utf8"),"other");
    await assert.rejects(scopedFile(ctx,write(file+".new"),{authorize:()=>writeFile(file+".new","raced")}));
    assert.equal(await readFile(file+".new","utf8"),"raced");
  });
  await t.test("UTF-8 only and 256 KiB inclusive, refused overwrites preserve original bytes",async()=>{
    const bytes=Buffer.from([255,255,253]);
    await writeFile(target,bytes);
    await assert.rejects(scopedFile(ctx,write(target)));
    assert.deepEqual(await readFile(target),bytes);
    const limit="字".repeat(87381)+"!";
    await writeFile(target,"");
    assert.equal((await scopedFile(ctx,write(target,limit))).text,limit);
    assert.equal(scopedTarget(ctx,write(target,limit+"!")),null);
    assert.equal(scopedTarget(ctx,write(target,"\ud800")),null);
    await writeFile(target,limit+"!");
    await assert.rejects(scopedFile(ctx,read(target)));
    await assert.rejects(scopedFile(ctx,write(target)));
    assert.equal(await readFile(target,"utf8"),limit+"!");
  });
});

test("macOS document reader advertises the actual python3 executable", {skip:!hasDeveloperTools()},()=>{
  assert.match(documentCommand(),/^'\/.*\/python3' -I '.*\/document-text\.py'$/);
});
