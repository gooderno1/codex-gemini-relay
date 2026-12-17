import { createHash, randomBytes } from "node:crypto";
import { spawn } from "node:child_process";
import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { crewInstall, executeCrew, recoverCrew } from "./crew-runtime.mjs";
import { kiroEnvironment } from "./kiro-runtime.mjs";

const digest = (...parts) => createHash("sha256").update(JSON.stringify(parts)).digest("hex");
const labels = {queued:"已排队", running:"运行中", cancelling:"正在取消", cancelled:"已取消",
  failed:"失败", unknown:"待核对", succeeded:"已完成", approval:"等待授权（已停止）",
  timeout:"超时", budget:"达到预算"};
const validId = /^crew-[a-f0-9]{16}$/;
const workerFile = fileURLToPath(import.meta.url);
function dataDir() {
  return resolve(process.env.CODEX_AGY_DATA || join(homedir(),
    process.platform === "win32" ? "AppData/Local/codex-agy" : ".local/state/codex-agy"));
}

// A separate local ledger keeps the independent process out of chat leases.
// Persist neither the raw prompt nor the source checkout or the chat transcript.
function openLedger() {
  const dir = dataDir();
  mkdirSync(dir,{recursive:true,mode:0o700});
  const db = new DatabaseSync(join(dir,"crew-jobs.sqlite"));
  db.exec(`PRAGMA busy_timeout=5000;
    CREATE TABLE IF NOT EXISTS crew_jobs (
      id TEXT PRIMARY KEY, scope TEXT NOT NULL, turn TEXT NOT NULL, intent TEXT NOT NULL,
      model TEXT NOT NULL, budget REAL NOT NULL, timeout INTEGER NOT NULL,
      status TEXT NOT NULL, updated INTEGER NOT NULL, run_id TEXT, credits REAL, answer TEXT, note TEXT,
      UNIQUE(scope,turn)
    );
    CREATE TABLE IF NOT EXISTS crew_checkpoints (
      id TEXT PRIMARY KEY, folder TEXT NOT NULL, identity TEXT NOT NULL, seed TEXT NOT NULL
    );`);
  return db;
}

function failure(text) { return {status:"failed",text}; }
function describe(row) {
  if (!row) return failure("当前项目的本聊天中没有找到该 Crew 作业。");
  const {id:jobId,status,model,credits,run_id:runId,answer,note,budget,timeout} = row;
  const summary = "Crew " + jobId + " · " + labels[status] + " · " + model +
    (credits == null ? " · 用量未确认" : " · " + credits + " 点") +
    "（停止阈值 " + budget + " 点，限时 " + timeout + " 秒）";
  const text = [summary,note,["succeeded","unknown"].includes(status) && answer].filter(Boolean).join("\n\n");
  return {status,jobId,model,credits,runId,text};
}
function read(db,scope,id) {
  return id ? db.prepare("SELECT * FROM crew_jobs WHERE scope=? AND id=?").get(scope,id)
    : db.prepare("SELECT * FROM crew_jobs WHERE scope=? ORDER BY rowid DESC LIMIT 1").get(scope);
}

function lookup(db,scope,id) {
  const row=read(db,scope,id);
  if (row?.status!=="unknown" || row.answer) return describe(row);
  const binding=db.prepare("SELECT * FROM crew_checkpoints WHERE id=?").get(row.id);
  const native=recoverCrew(row,binding);
  if (!native) return describe(row);
  db.prepare(`UPDATE crew_jobs SET answer=?,run_id=?,credits=?,note=?
    WHERE id=? AND scope=? AND status='unknown' AND answer IS NULL`).run(
    native.answer,native.runId,native.credits,"仅找回原生回复，进程终态待核对。未自动重试。",row.id,scope);
  return describe(read(db,scope,row.id));
}

function commandInput(task, hash, model, budget, timeout) {
  return { task, hash, intent:digest(hash,task,model,budget,timeout) };
}

async function startWorker(id, {task,hash}) {
  const child = spawn(process.execPath,[workerFile,"--crew-worker",id], {
    cwd:dataDir(), detached:true, windowsHide:true, shell:false, stdio:["pipe","ignore","ignore"],
    env:{...kiroEnvironment(""),CODEX_AGY_DATA:dataDir(),CODEX_AGY_KIRO_BINARY:crewInstall().kiro},
  });
  try {
    await new Promise((resolve,reject)=>{
      child.once("error",reject);
      child.stdin.once("error",reject);
      child.stdin.end(JSON.stringify({task,hash}),resolve);
    });
  } finally { child.unref(); }
}

export async function crewCommand(options) {
  return dispatchCrew(options, startWorker);
}

// Separate launch boundary so tests never need a real account, a fake executable
// override in the environment or a running dashboard.
export async function dispatchCrew({action, task, jobId, root, thread, turn, hash,
  model="qwen3-coder-next", budget=1, timeout=300, signal}, launch) {
  if (![root,thread].every(s => typeof s==="string" && s.trim())) return failure("缺少 Crew 绑定的项目和聊天。");
  if (!["run","status","cancel"].includes(action) || (jobId != null && !validId.test(jobId)) ||
      (action==="cancel" && !jobId)) return failure("请使用 /crew run 任务、/crew status [作业号] 或 /crew cancel 作业号。");
  const scope = digest(root,thread);
  const db = openLedger();
  try {
    // Once a worker stops reporting we have no reliable evidence that it
    // completed. A recovered process can still publish its one original receipt.
    db.prepare(`UPDATE crew_jobs SET status='unknown',note='未收到作业进程的最新状态，未自动重试。'
      WHERE scope=? AND status IN ('running','queued','cancelling') AND updated<?`).run(scope,Date.now()-60000);
    if (action==="status") return lookup(db,scope,jobId);
    if (action==="cancel") {
      // A queued job cannot start after this compare-and-set. A running job is
      // only cancelled once the worker observes the request and closes its tree.
      db.prepare(`UPDATE crew_jobs SET status=CASE status WHEN 'queued' THEN 'cancelled' ELSE 'cancelling' END
        WHERE scope=? AND id=? AND status IN ('queued','running')`).run(scope,jobId);
      return describe(read(db,scope,jobId));
    }
    if (![turn,hash,task].every(s=>typeof s==="string" && s.trim()) || Buffer.byteLength(task)>65536 ||
        task.includes("\0") || /\[headless\s+run/i.test(task))
      return failure("请在原聊天明确提供开发任务及文本材料，限 64 KiB。Crew 不会自动读取仓库。");
    if (typeof model!=="string" || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,95}$/.test(model) ||
        typeof budget!=="number" || !(budget>0 && budget<=1) ||
        !Number.isInteger(timeout) || timeout<1 || timeout>300)
      return failure("Crew 模型、点数阈值（最多 1 点）或超时（最多 300 秒）无效。");
    task = task.replace(/\r\n?/g,"\n").trim();
    const input = commandInput(task,hash,model,budget,timeout);
    const ticket = digest(turn);
    const duplicate = () => {
      const row = db.prepare("SELECT * FROM crew_jobs WHERE scope=? AND turn=?").get(scope,ticket);
      if (!row) return null;
      return row.intent===input.intent ? describe(row) : failure("原回合已登记其他 Crew 作业，未再次提交。");
    };
    const prior = duplicate();
    if (prior) return prior;
    if (signal?.aborted) return failure("本轮已取消，未提交 Crew 作业。");
    if (launch===startWorker) {
      try { crewInstall(); } catch (e) { return failure(e.message); }
    }
    const id = "crew-"+randomBytes(8).toString("hex");
    const inserted = db.prepare(`INSERT INTO crew_jobs(id,scope,turn,intent,model,budget,timeout,status,updated)
      VALUES(?,?,?,?,?,?,?,'queued',?) ON CONFLICT(scope,turn) DO NOTHING`)
      .run(id,scope,ticket,input.intent,model,budget,timeout,Date.now());
    if (!inserted.changes) return duplicate();
    try { await launch(id,input); }
    catch {
      db.prepare(`UPDATE crew_jobs SET status='failed',note='后台进程未能接收作业。'
        WHERE id=? AND status='queued'`).run(id);
      return describe(read(db,scope,id));
    }
    return {status:"queued",jobId:id,text:"Crew 已提交 "+id};
  } finally { db.close(); }
}

export async function runCrewJob(id,{task,hash},execute=executeCrew) {
  const db = openLedger();
  try {
    const row = db.prepare("SELECT * FROM crew_jobs WHERE id=?").get(id);
    if (!row || commandInput(task,hash,row.model,row.budget,row.timeout).intent!==row.intent) return;
    const claimed = db.prepare("UPDATE crew_jobs SET status='running',updated=? WHERE id=? AND status='queued'")
      .run(Date.now(),id);
    if (!claimed.changes) return;
    const control = new AbortController();
    const pulse = db.prepare("UPDATE crew_jobs SET updated=? WHERE id=? AND status='running'");
    let lost=false;
    const watch = setInterval(()=>{
      try {
        if (!pulse.run(Date.now(),id).changes) {
          lost = db.prepare("SELECT status FROM crew_jobs WHERE id=?").get(id)?.status!=="cancelling";
          control.abort();
        }
      } catch { lost=true; control.abort(); }
    },500);
    let published=false;
    const lifecycle={
      checkpoint({folder,identity,seed}) {
        const registered=db.prepare(`INSERT INTO crew_checkpoints(id,folder,identity,seed)
          SELECT id,?,?,? FROM crew_jobs WHERE id=? AND status='running'`).run(folder,identity,seed,id);
        if (!registered.changes) throw Error("Crew submission no longer active");
      },
      publish(result) {
        if (published) return;
        if (lost && result.status==="cancelled")
          result = {...result,status:"unknown",note:"作业状态中断，已停止本地进程，未自动重试。"};
        db.prepare(`UPDATE crew_jobs SET status=?,updated=?,run_id=?,credits=?,answer=?,note=?
          WHERE id=? AND status IN ('running','cancelling','unknown') AND answer IS NULL`).run(
          result.status,Date.now(),result.runId??null,result.credits??null,result.answer??null,result.note??null,id);
        published=true;
        clearInterval(watch);
        db.prepare("DELETE FROM crew_checkpoints WHERE id=?").run(id);
      },
      cleanupWarning(note) {
        db.prepare("UPDATE crew_jobs SET note=? WHERE id=? AND status<>'unknown'").run(note,id);
      },
    };
    try { lifecycle.publish(await execute(row,task,control.signal,lifecycle)); }
    catch { lifecycle.publish({status:"unknown",note:"执行进程未返回完整回执，未自动重试。"}); }
    finally { clearInterval(watch); }
  } finally { db.close(); }
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href &&
    process.argv[2]==="--crew-worker" && validId.test(process.argv[3])) {
  let data = "";
  for await (const chunk of process.stdin.setEncoding("utf8")) data+=chunk;
  await runCrewJob(process.argv[3], JSON.parse(data));
}
