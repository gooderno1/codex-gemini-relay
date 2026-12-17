import assert from "node:assert/strict";
import { access, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { exec } from "../plugins/agy/lib/process.mjs";
import { allowedAction, performFile, reviewDiff, reviewFile } from "../plugins/agy/lib/kiro-actions.mjs";

test("only a delimited task path is eligible, with no partial letter, directory or extension matches", () => {
  for (const candidate of ["AB.txt","aB.txt","内B.txt","a/B.txt","/B.txt","B.txtX","B.txt私有","B.txt.bak","B.txt/other"]) {
    assert.equal(allowedAction("仅查看 "+candidate,{op:"read",path:"B.txt"}),false,candidate);
  }
  for (const name of [".env","node_modules/lib.js","secrets.txt","x/.git/HEAD","../outside","a\0.txt"]) {
    assert.equal(allowedAction("只读 "+name,{op:"read",path:name}),false,name);
  }
  const task='--diff "目录/示例 文件.txt" 检查差异';
  const result=reviewFile(task);
  assert.deepEqual(result,{action:{op:"read",path:"目录/示例 文件.txt"},diff:true});
  assert.ok(allowedAction(task,result.action));
  assert.ok(allowedAction("修改「文件」中的 `src/read.js`。",{op:"write",path:"src/read.js",text:"ok"}));
  assert.ok(allowedAction("请核对“例子.md”。",{op:"read",path:"例子.md"}));
  assert.equal(reviewFile("文档中提到 --file a.md"),null);
});

test("invalid text, secrets and write requests disguised as a diff fail before approval or disk access", async () => {
  let visits=0;
  const seen=()=>{ visits++; };
  for (const text of ["x".repeat(48001),"\0","a\0b","\ud800","api_key=test","valid"]) {
    await assert.rejects(performFile({task:"写入 a.txt",action:{op:"write",path:"a.txt",text},
      dispatch:seen, policy:seen, valid:seen, mark:seen, diff:text==="valid"}), /仅允许/);
  }
  assert.equal(visits,0);
  assert.ok(allowedAction("写入 a.txt",{op:"write",path:"a.txt",text:"一".repeat(48000)}));
});

test("in-memory HEAD diffs are bounded, preserve EOF changes, and omit unrelated lines", () => {
  assert.throws(()=>reviewDiff("-----BEGIN PRIVATE KEY-----\na\nb\nc\nd","d"),/私钥/);
  const before="private\na\nb\nold\nc\nd\nhidden\ne\nf\nend";
  const after=before.replace("old","new").replace("end","last\n");
  const changes=reviewDiff(before,after);
  assert.match(changes,/@@ -2,5 \+2,5 @@\n a\n b\n-old\n\+new\n c\n d/);
  assert.match(changes,/@@ -8,3 \+8,3 @@\n e\n f\n-end\n\\ No newline at end of file\n\+last\n/);
  assert.doesNotMatch(changes,/private|hidden/);
  assert.match(reviewDiff("","new\n"),/@@ -0,0 \+1,1 @@\n\+new/);
  assert.match(reviewDiff("old\n",""),/@@ -1,1 \+0,0 @@\n-old/);
  assert.match(reviewDiff("a\r\n","a\n"),/CRLF/);
  assert.throws(()=>reviewDiff("a","a"),/没有/);
  assert.throws(()=>reviewDiff("a\0","b"),/文本/);
  assert.throws(()=>reviewDiff("a\n".repeat(1800),"b\n".repeat(1800)),/复杂/);
  assert.throws(()=>reviewDiff("a".repeat(30000),"b".repeat(30000)),/过长/);
});

test("Windows authorized file review reads a raw HEAD blob, never invokes Git filters and ignores redirected Git state",
  {skip:process.platform!=="win32"},async t=>{
    const parent=await realpath(tmpdir());
    const cwd=await mkdtemp(path.join(parent,"relay-review-"));
    const file="file.txt", canary=path.join(cwd,"ran");
    const full=path.join(cwd,file), env={...process.env};
    t.after(async ()=>{
      process.env=env;
      if (path.dirname(await realpath(cwd))===parent && path.basename(cwd).startsWith("relay-review-"))
        await rm(cwd,{recursive:true,force:true,maxRetries:3});
    });
    const childEnv=Object.fromEntries(Object.entries(env).filter(([k])=>!k.toUpperCase().startsWith("GIT_")));
    const git=(...args)=>exec("git",["-c","core.hooksPath=NUL",...args],{
      cwd,env:{...childEnv,GIT_CONFIG_NOSYSTEM:"1",GIT_CONFIG_GLOBAL:"NUL"},windowsHide:true});
    await git("init","-q");
    await writeFile(full,"before\n");
    await git("add","--",file);
    await git("-c","user.email=fixture@example.invalid","-c","user.name=fixture","commit","-qm","fixture");
    await writeFile(path.join(cwd,".gitattributes"),"file.txt filter=canary diff=canary\n");
    await git("config","filter.canary.clean","echo invoked > ran && cat");
    await git("config","diff.canary.textconv","echo invoked > ran && cat");
    await writeFile(full,"after\n");
    process.env.GIT_DIR=path.join(cwd,"untrusted");
    process.env.GIT_WORK_TREE=path.join(cwd,"outside");
    process.env.GIT_CONFIG_COUNT="invalid";
    const marks=[],task="--diff "+file+" 检查修改";
    const request={...reviewFile(task),task,turn:"test",policy:async()=>({cwd,approval_policy:"never",
      sandbox_policy:{type:"danger-full-access"},permission_profile:{type:"disabled"}}),
      valid:async()=>true,mark:stage=>marks.push(stage)};
    await assert.rejects(performFile({...request,dispatch:async()=>"stop"}),/已拒绝/);
    assert.deepEqual(marks,[]);
    const result=await performFile({...request,dispatch:async({toolCall})=>{
      assert.deepEqual(toolCall.rawInput,{Path:full,DiffAgainst:"HEAD"});
      return "run";
    }});
    assert.deepEqual(marks,["read-pending","read-verified"]);
    assert.match(result.text,/-before\n\+after/);
    assert.equal(await readFile(full,"utf8"),"after\n");
    await assert.rejects(access(canary),{code:"ENOENT"});
  });
