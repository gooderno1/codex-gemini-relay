import test from "node:test";
import assert from "node:assert/strict";
import { askDecision } from "../plugins/agy/lib/decision.mjs";
import { failureText } from "../plugins/agy/lib/turn-errors.mjs";
import { describeFailure } from "../plugins/agy/lib/receipt-info.mjs";

const work = {kind:"work",text:"核对合成样例",evidence:"tools"};
const self = {kind:"self"};
const never = () => assert.fail("unexpected repair or extra model request");
const decide = (response,userTask,mode="intake",confirmAssignment=never) => askDecision(
  async prompt => JSON.stringify(typeof response==="function" ? response(prompt) : response),
  never, "task\n"+userTask, {userTask,mode,confirmAssignment});
const reference = prompt => prompt.match(/"assignmentId":"([a-f0-9]+)"/)[1];

test("an explicit routing choice binds only to its request, regardless of vocabulary",async()=>{
  for (const task of ["校样 v2，agy 你直接改", "这稿就拜托您了，agy。", "Esta vez te toca a ti, agy."]) {
    let old;
    assert.deepEqual(await decide(prompt=>(old={...self,assignmentId:reference(prompt)}),task),self);
    await assert.rejects(decide({...old,instruction:task},task),{code:"AGY_ASSIGNMENT"});
    await assert.rejects(decide(old,task,"review"),{code:"AGY_MODE"});
    await assert.rejects(decide(old,task,"self"),{code:"AGY_MODE"});
  }
  await assert.rejects(decide(p=>({...self,assignmentId:reference(p)}),"  "),{code:"AGY_ASSIGNMENT"});
  assert.deepEqual(await decide(work,"普通样例"),work);
  const answer={kind:"message",text:"这是一个示例。"};
  assert.deepEqual(await decide(answer,"举个例子，‘这次请 agy 亲自改’是什么意思？"),answer);
});

test("legacy references require exact provenance and an isolated decision on the whole input",async()=>{
  const instruction="4. agy 这版归你改";
  const task="整理测试记录。\n"+instruction;
  const legacy={kind:"self",instruction};
  const check=(expected,value)=>async prompt=>{
    assert.deepEqual(JSON.parse(prompt.split("\n数据\n").at(-1)),expected);
    return JSON.stringify(value);
  };
  assert.deepEqual(await decide(legacy,task,"intake",check({userTask:task},{assigned:true})),self);
  for (const quote of ["","  ",null,{},"前一轮的内容"])
    await assert.rejects(decide({...self,instruction:quote},task),{code:"AGY_ASSIGNMENT"});
  for (const [quote,userTask] of [
    ["亲自执行","不要让 agy 亲自执行"],
    ["写个文件","写个文件"],
    [instruction,"只解释“"+instruction+"”的意思"],
    [instruction,task+"。更正，先不要改。"],
  ]) {
    await assert.rejects(decide({...self,instruction:quote},userTask,"intake",check({userTask},{assigned:false})),{code:"AGY_ASSIGNMENT"});
  }
  for (const reply of [{assigned:"true"},work,{assigned:true,kind:"work"},{}])
    await assert.rejects(decide(legacy,task,"intake",check({userTask:task},reply)),{code:"AGY_ASSIGNMENT"});
});

test("handoff needs its own reference, and full mode cannot delegate",async()=>{
  const task="这段审校归 Codex。";
  const choice=p=>({...work,assignmentId:reference(p)});
  assert.deepEqual(await decide(choice,task,"self",async()=>'{"assigned":true}'),work);
  await assert.rejects(decide(choice,"没有委托其他执行者。","self",async()=>'{"assigned":false}'),{code:"AGY_HANDOFF"});
  await assert.rejects(decide(choice,task),{code:"AGY_MODE"});
  await assert.rejects(decide(work,task,"full"),{code:"AGY_MODE"});
  await assert.rejects(decide(work,task,"self"),{code:"AGY_HANDOFF"});
  await assert.rejects(decide({...work,assignmentId:"stale",handoff:task},task,"self"),{code:"AGY_HANDOFF"});
  await assert.rejects(decide({...work,handoff:"交给 Codex"},"不要交给 Codex 处理","self",async()=>'{"assigned":false}'),{code:"AGY_HANDOFF"});
  assert.deepEqual(await decide({...work,handoff:task},task,"self",async prompt=>{
    assert.deepEqual(JSON.parse(prompt.split("\n数据\n").at(-1)),{userTask:task,step:work.text});
    return '{"assigned":true}';
  }),work);
});

test("diagnostics distinguish attribution, delegation, mode and invalid JSON without exposing input",()=>{
  for (const [code,stage,reason,pattern] of [
    ["AGY_ASSIGNMENT","intake","assignment",/指派/],
    ["AGY_HANDOFF","self","handoff",/亲自执行.*转交/],
    ["AGY_MODE","full","mode",/全量执行/],
    ["AGY_FORMAT","self","protocol",/格式/],
  ]) {
    const e=Object.assign(new Error("private details"),{code});
    assert.equal(describeFailure(e),reason);
    const text=failureText(e,"written",stage);
    assert.match(text,pattern);
    assert.match(text,/写入工具报告完成/);
    assert.doesNotMatch(text,/private details/);
    if (reason!=="protocol") assert.doesNotMatch(text,/格式/);
  }
});
