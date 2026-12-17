import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync, lstatSync, realpathSync, readdirSync } from "node:fs";
import { basename, dirname, join, relative } from "node:path";
import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { createInterface } from "node:readline";
import { kiroEnvironment, kiroExecutable } from "./kiro-runtime.mjs";
import { exec } from "./process.mjs";

const agent = "relay-review";
const prompt = "You are a software reviewer. Analyze only the supplied text. No tools, files, network, memory, or external actions. Never claim to have performed actions. Reply in the user's language.";

// The Windows desktop .cmd launcher runs the bundled python -s -P -m kiro_crew.
// Enter a private non-inheritable kill-on-close Job before invoking that module.
// A process handle (never a saved PID) is the only cancellation capability.
const protectedLauncher = String.raw`
import ctypes as c, os, runpy, threading
from ctypes import wintypes as w
k = c.WinDLL("kernel32", use_last_error=True)
k.CreateJobObjectW.restype = w.HANDLE
k.SetInformationJobObject.argtypes = [w.HANDLE,w.INT,w.LPVOID,w.DWORD]
k.AssignProcessToJobObject.argtypes = [w.HANDLE,w.HANDLE]
job = k.CreateJobObjectW(None,None)
# JOBOBJECT_EXTENDED_LIMIT_INFORMATION.BasicLimitInformation.LimitFlags
if c.sizeof(c.c_void_p) != 8: raise RuntimeError("Requires Windows x64")
info = c.create_string_buffer(144)
w.DWORD.from_buffer(info,16).value = 0x2000
if not job or not k.SetInformationJobObject(job,9,info,len(info)) or not k.AssignProcessToJobObject(job,-1):
    raise c.WinError(c.get_last_error())
k.OpenProcess.restype = w.HANDLE
parent = k.OpenProcess(0x100000,False,os.getppid())
if not parent or parent == -1: raise c.WinError(c.get_last_error())
def monitor():
    try: k.WaitForSingleObject(w.HANDLE(parent),0xffffffff)
    finally: os._exit(130)
threading.Thread(target=monitor,daemon=True).start()
runpy.run_module("kiro_crew",run_name="__main__",alter_sys=True)
`;

export function crewInstall() {
  if (process.platform !== "win32") throw new Error("Crew 后台作业目前只支持 Windows 本机。");
  if (["KIROCREW_SESSION_KEY","KIROCREW_RUNTIME_AGENT","KIROCREW_HOST_PID","KIROCREW_SANDBOX_ACTIVE"]
      .some(name => process.env[name])) throw Error("不能从 Crew 智能体内部启动新的后台作业。");
  const { LOCALAPPDATA: local, ProgramFiles: system } = process.env;
  const python = [local && join(local, "Programs"), system].filter(Boolean)
    .map(root => join(root, "KiroCrew/resources/backend-dist/kirocrew-backend/python.exe")).find(existsSync);
  const kiro = kiroExecutable();
  if (!python || !/\.exe$/i.test(kiro)) throw new Error("需要安装 Windows 版 Kiro Crew 桌面端和 Kiro CLI，并使用个人订阅登录。");
  return { python, kiro };
}

function prepare(home, model, kiro) {
  const work = join(home, "work"), crew = join(home, "crew"), config = join(crew, "kiro");
  for (const dir of [work, join(config, "agents"), join(config,"settings"), join(home, "tmp")])
    mkdirSync(dir, {recursive:true, mode:0o700});
  writeFileSync(join(config,"settings","cli.json"), JSON.stringify({
    "chat.disableInheritingDefaultResources":true, "chat.enableAutoAgentUpgrade":false,
  }), {flag:"wx",mode:0o600});
  const spec = { name:agent, description:"Review only the material in this message.", prompt,
    model, tools:[], allowedTools:[], excludedTools:["@builtin","@mcp","@powers","@*","load_resource"],
    includePowers:false, permissions:{ rules:[{capability:"all",effect:"deny"},{capability:"sandbox_network",effect:"deny"}] },
    mcpServers:{}, includeMcpJson:false, resources:[], hooks:{} };
  const specFile = join(config, "agents", agent + ".json");
  writeFileSync(specFile, JSON.stringify(spec), {flag:"wx",mode:0o600});
  writeFileSync(join(crew, "config.json"), JSON.stringify({
    agent:{ acp_backend:"kas", kas_bundle:false, kas_api_key_sign_in:false, model,
      fallback_model:"", refusal_fallback_model:"", approval_mode:"interactive",
      spec_pins:{[agent]:agent+".json"} },
    hooks:{ auto_deny_tools:["*"], auto_approve_tools:[] },
    session:{pool_size:0, eager_spawn:false},
  }), {flag:"wx",mode:0o600});
  // Never inherit API keys, Codex connection handles, checkout, profiles or alternate harnesses.
  const env = kiroEnvironment(config);
  const system = process.env.SystemRoot || "C:\\Windows";
  Object.assign(env, {
    PATH:[dirname(kiro), join(system, "System32"), system, join(system,"System32/WindowsPowerShell/v1.0")].join(";"),
    NO_PROXY:"localhost,127.0.0.1,::1", CI:"1", USERPROFILE:process.env.USERPROFILE,
    TEMP:join(home,"tmp"), TMP:join(home,"tmp"),
    KIROCREW_HOME:crew, KIRO_HOME:config, KIROCREW_WORKSPACE:work, KIROCREW_KIRO_BIN:kiro,
    KIROCREW_BIND:"127.0.0.1", KIROCREW_SKIP_APP_STORE_FETCH:"1", KIROCREW_SKIP_KAS_ENGINE_INSTALL:"1",
    KIROCREW_SKIP_MEMORY_INDEX_INSTALL:"1", KIROCREW_SKIP_MODEL_DOWNLOAD:"1", KIROCREW_SKIP_FEATURE_VIDEO_DOWNLOAD:"1",
    KIROCREW_HEADLESS_POLL_SECS:"1", PYTHONUNBUFFERED:"1", PYTHONUTF8:"1"
  });
  return { work, crew, env, spec, specFile };
}

function launch(python, args, {env,work}, signal) {
  return spawn(python, ["-s","-P","-c",protectedLauncher,...args], {
    shell:false, windowsHide:true, env, cwd:work, signal, stdio:["ignore","pipe","pipe"],
  });
}

const gatewayArgs = ["gateway","--headless","--no-crons","--no-tunnel","--no-open","--port","auto",
  "--json-ready","--approval","interactive"];

// Use only the final CLI result, never a fragment of progress text or a
// model-authored "done". Its transcript must belong to THIS new data home.
function receipt(result) {
  const runId = /^[a-f0-9]{16}$/.test(result?.run_id) ? result.run_id : null;
  const credits = Number.isFinite(result?.credits) && result.credits > 0 ? result.credits : null;
  return {runId, credits};
}
function readRegular(dir, name) {
  const file = join(dir,name);
  const stat = lstatSync(file);
  if (!stat.isFile() || stat.nlink !== 1 || stat.size > 4 * 1024 * 1024 ||
      relative(realpathSync(dir), realpathSync(file)) !== name) throw Error("invalid record");
  return readFileSync(file,"utf8");
}
const sha = value => createHash("sha256").update(value).digest("hex");
const prefix = id => "Development review " + id + " (only analyze the text below).\n\n";
function transcriptReply(dir,name,work,model,runId,expected,strict=false) {
  const [head, ...records] = readRegular(dir,name).trim().split(/\r?\n/).map(JSON.parse);
  const user = records.filter(row => row.role === "user");
  const reply = records.at(-1);
  if (head._type !== "metadata" || head.closed !== true || head.project !== work ||
      head.model !== model || head.agent !== agent || user.length !== 1 ||
      user[0].content !== "[headless run cli:" + runId + "]\n\n" + expected ||
      reply.role !== "assistant" || reply.meta?.turn_stats?.model !== model ||
      typeof reply.content !== "string" || !reply.content.trim() || Buffer.byteLength(reply.content)>131072)
    return null;
  if (strict && (head.agent_no_tools_notice !== agent || head.execution_context?.selection_name !== agent ||
      records.filter(r=>r.role==="assistant").length!==1 || records[0]!==user[0])) return null;
  if (records.some(row => !["user","notice","assistant"].includes(row.role))) return {tools:true};
  return {answer:reply.content.replaceAll(dirname(work),"<临时作业目录>")};
}

export function verifyCrew(result, code, context, input, {model,budget}) {
  const {crew, work} = context;
  const meta = receipt(result);
  const rejected = {status:"unknown", note:"回执与作业未能完整核对，未自动重试。", ...meta};
  if (!result || !Number.isInteger(code) || result.exit_code !== code || result.unclosed?.length ||
      result.approval_mode !== "none" || result.mode !== "chat" || result.cwd !== work ||
      !meta.runId) return rejected;
  const failures = {
    asked:[3,"approval","工具或人工询问未获授权，本次执行已停止。"],
    timeout:[4,"timeout","已达到时间限制。"],
    budget:[5,"budget","已达到点数停止阈值。"],
    not_signed_in:[6,"failed","请先在本机登录 Kiro CLI。"],
    sandbox_refused:[7,"failed","Crew 沙箱拒绝了本次执行。"],
    no_gateway:[8,"unknown","独立网关中断，未自动重试。"],
    incomplete:[9,"unknown","Crew 未能确认本次任务完成。"],
    error:[1,"failed","Crew 执行失败，请检查本机登录、模型权限和额度。"],
  };
  const fail = failures[result.status];
  if (fail && code === fail[0]) return {status:fail[1], note:fail[2], ...meta};
  if (result.status !== "done" || code !== 0 || result.completed !== true || result.started !== true ||
      !Number.isFinite(result.credits) || result.credits<0 || !Array.isArray(result.unclosed) ||
      result.error || result.asks !== 0 || result.agent?.name !== agent ||
      !/^chat-\d+-\d+$/.test(result.slot)) return rejected;
  if (meta.credits >= budget) return {status:"budget", note:"实际消耗已达到点数停止阈值。", ...meta};
  try {
    const name = "dashboard_" + result.slot + ".jsonl";
    const dir = join(crew,"sessions");
    if (result.transcript !== join(dir,name) || relative(realpathSync(crew),realpathSync(dir)) !== "sessions")
      return rejected;
    const reply = transcriptReply(dir,name,work,model,meta.runId,input);
    if (!reply) return rejected;
    if (reply.tools)
      return {status:"approval", note:"回执含工具事件，未作为纯文本作业验收。", ...meta};
    return {status:"succeeded", ...reply, ...meta};
  } catch { return rejected; }
}

function start(python, args, context, signal) {
  const child = launch(python,args,context,signal);
  const closed = new Promise(resolve => {
    child.on("error", () => {}); // 'close' follows even a failure to start
    child.once("close", code => resolve(code));
  });
  child.stderr.resume(); // never persist stderr or the gateway's bearer token
  return { child, closed };
}

async function ready({child}, home) {
  const lines = createInterface({input:child.stdout});
  try {
    for await (const line of lines) {
      if (!line.startsWith("KIROCREW_READY:")) continue;
      const {port, pid, home:actual} = JSON.parse(line.slice("KIROCREW_READY:".length));
      if (pid !== child.pid || actual !== home || !Number.isInteger(port) || port < 1 || port>65535) break;
      return String(port);
    }
  } finally { lines.close(); child.stdout.resume(); }
  throw Error("gateway unavailable");
}

async function collect(proc) {
  let tail = "";
  for await (const chunk of proc.child.stdout.setEncoding("utf8")) tail = (tail+chunk).slice(-512*1024);
  const code = await proc.closed;
  const last = tail.trimEnd().split(/\r?\n/).at(-1);
  let data;
  try { data = JSON.parse(last); } catch { /* no validated result */ }
  return {code, data};
}

function restricted({specFile,crew, spec}) {
  const current = JSON.parse(readRegular(dirname(specFile),basename(specFile)));
  const cfg = JSON.parse(readRegular(crew,"config.json"));
  const {agent:a, hooks} = cfg;
  return current.name === spec.name && current.model === spec.model &&
    Array.isArray(current.tools) && !current.tools.length && !current.allowedTools?.length &&
    current.includeMcpJson === false && !Object.keys(current.mcpServers ?? {}).length &&
    !current.resources?.length && !Object.keys(current.hooks ?? {}).length &&
    !current.permissions?.rules?.some(rule => rule.effect==="allow") &&
    current.permissions?.rules?.some(rule => rule.capability === "all" && rule.effect === "deny") &&
    a.acp_backend === "kas" && !a.kas_bundle && !a.kas_api_key_sign_in &&
    a.approval_mode === "interactive" && !a.fallback_model && !a.refusal_fallback_model &&
    hooks?.auto_deny_tools?.includes("*");
}

function directory(parent, name) {
  const dir = join(parent,name);
  if (!lstatSync(dir).isDirectory() || relative(realpathSync(parent),realpathSync(dir)) !== name)
    throw Error("invalid directory");
  return dir;
}
function identity(home) {
  const stat=lstatSync(home,{bigint:true});
  return [stat.dev,stat.ino,stat.birthtimeNs].join("-");
}

// Persist the binding *before* submitting a prompt. Never search unrelated
// temp directories, take a transcript path from a message, or resubmit.
export function crewCheckpoint(home,input) {
  return {folder:basename(home),identity:identity(home),seed:sha(input)};
}
export function recoverCrew(job,binding) {
  try {
    if (!binding || !/^relay-crew-[A-Za-z0-9]{6}$/.test(binding.folder)) return null;
    const home=directory(tmpdir(),binding.folder);
    if (identity(home)!==binding.identity) return null;
    const work=directory(home,"work"), crew=directory(home,"crew");
    const input=readRegular(home,"prompt.txt");
    if (!input.startsWith(prefix(job.id)) || sha(input)!==binding.seed) return null;
    const agents=directory(directory(crew,"kiro"),"agents");
    const specFile=join(agents,agent+".json");
    if (!restricted({spec:{name:agent,model:job.model},specFile,crew})) return null;
    const events=readRegular(crew,"security_events.jsonl").trim().split(/\r?\n/).map(JSON.parse)
      .filter(r=>r.operation==="chat_headless_run");
    if (events.length!==1 || events[0].outcome!=="allowed" || events[0].source!=="dashboard") return null;
    const [,slot,runId]=/^slot=(chat-\d+-\d+) run=([a-f0-9]{16})$/.exec(events[0].resources) || [];
    if (!slot || (job.run_id && job.run_id!==runId)) return null;
    const sessions=directory(crew,"sessions"),name="dashboard_"+slot+".jsonl";
    const reply=transcriptReply(sessions,name,work,job.model,runId,input,true);
    if (!reply?.answer) return null;
    const tokens=directory(directory(crew,"usage"),"tokens");
    const files=readdirSync(tokens).filter(f=>/^\d{4}-\d{2}-\d{2}\.jsonl$/.test(f));
    if (!files.length || files.length>2) return null;
    const rows=files.flatMap(file=>readRegular(tokens,file).trim().split(/\r?\n/).map(JSON.parse))
      .filter(row=>row.slot===slot);
    const billed=rows[0];
    if (rows.length!==1 || billed.agent!==agent || billed.model!==job.model || billed.provider!=="acp" ||
        billed.harness!=="kas" || billed.transcript!=="dashboard:"+slot ||
        billed.stop_reason!=="end_turn" || billed.delivered!==true ||
        !Number.isFinite(billed.credits) || billed.credits<=0 || billed.credits>=job.budget) return null;
    return {answer:reply.answer,runId,credits:billed.credits};
  } catch { return null; }
}

export async function executeCrew(job, task, external, lifecycle) {
  const {python,kiro} = crewInstall();
  const signal = AbortSignal.any([external, AbortSignal.timeout(job.timeout*1000)]);
  const home = await mkdtemp(join(tmpdir(),"relay-crew-"));
  let gateway, chat, query, result;
  try {
    const ctx = prepare(home,job.model,kiro);
    const identity = await exec(kiro,["whoami","--format","json"],{
      cwd:ctx.work, env:ctx.env, windowsHide:true, timeout:20000, signal, maxBuffer:1024*1024,
    });
    const account = JSON.parse(identity.stdout);
    if (!account.email || !/google|github|builder/i.test(account.accountType) || /api.?key/i.test(account.provider))
      throw Error("personal login required");
    gateway = start(python,gatewayArgs,ctx,signal);
    ctx.env.KIROCREW_PORT = await ready(gateway,ctx.crew);
    query = start(python,["models","--json"],ctx,signal);
    const offered = await collect(query);
    if (offered.code !== 0 || !offered.data?.models?.some(item=>item.name===job.model))
      throw Error("model unavailable");
    if (!restricted(ctx)) throw Error("tool policy unavailable");
    const file = join(home,"prompt.txt");
    const input = prefix(job.id) + task;
    writeFileSync(file,input,{mode:0o600,flag:"wx"});
    lifecycle.checkpoint(crewCheckpoint(home,input));
    signal.throwIfAborted();
    chat = start(python,["chat","--headless","--json","--message-file",file,"--agent",agent,
      "--model",job.model,"--cwd",ctx.work,"--timeout",String(job.timeout),"--budget",String(job.budget)],ctx,signal);
    const {code,data} = await collect(chat);
    result = verifyCrew(data,code,ctx,input,job);
    if (!restricted(ctx)) result = {...receipt(data),status:"unknown",note:"工具限制发生变化，结果未验收。"};
    if (result.status==="succeeded") lifecycle.publish(result);
  } catch {
    result = chat ? {status:"unknown",note:"Crew 回执中断，未自动重试。"} :
      {status:"failed",note:"独立网关、登录、模型或工具限制检查未通过，未发送任务。"};
  } finally {
    for (const proc of [chat, query, gateway]) {
      if (!proc) continue;
      if (proc.child.exitCode === null && proc.child.signalCode === null) proc.child.kill();
      await proc.closed;
    }
  }
  if (signal.aborted && result.status !== "succeeded")
    result = {...result,status:external.aborted?"cancelled":"timeout",note:"独立作业进程已停止。"};
  lifecycle.publish(result);
  try {
    await rm(home,{recursive:true,force:true,maxRetries:8,retryDelay:150});
  } catch {
    result.note = [result.note,"临时作业目录未能清理。"].filter(Boolean).join(" ");
    lifecycle.cleanupWarning(result.note);
  }
  return result;
}
