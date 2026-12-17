// Explicit opt-in: one synthetic development task on the logged-in personal plan.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as sleep } from "node:timers/promises";
import { crewCommand } from "../plugins/agy/lib/crew-jobs.mjs";

const scope = {root:"synthetic-review",thread:"local-receipt",turn:"probe",hash:"test-only"};
if (process.argv[2]==="--submit" && process.env.CODEX_AGY_DATA && process.argv[3]===process.env.CODEX_AGY_DATA) {
  const response = await crewCommand({...scope,action:"run",budget:0.4,timeout:120,
    task:"Review the test expression 7 * 13. Reply with only its two digit result. No tools."});
  assert.equal(response.status,"queued",response.text);
  process.stdout.write(response.jobId);
} else if (process.argv.length===3 && process.argv[2]==="--live") {
  const data = await mkdtemp(join(tmpdir(),"crew-verify-"));
  process.env.CODEX_AGY_DATA = data;
  let safe = false;
  try {
    // The submitting host exits before any status check. Do not keep its pipes open.
    const sent = spawnSync(process.execPath,[fileURLToPath(import.meta.url),"--submit",data],{
      encoding:"utf8",windowsHide:true,timeout:15000
    });
    assert.equal(sent.status,0,sent.stderr);
    const jobId=sent.stdout;
    assert.match(jobId,/^crew-[a-f0-9]{16}$/);
    async function lookup(id,action="status") { return crewCommand({...scope,action,jobId:id}); }
    for (let i=0;i<160;i++) {
      const state=await lookup(jobId);
      if (["queued","running"].includes(state.status)) { await sleep(1000); continue; }
      safe=true;
      assert.equal(state.status,"succeeded",state.status);
      assert.ok(state.text.endsWith("\n\n91"));
      assert.ok(state.runId && state.credits>0);
      console.log("Detached Crew reply 91 verified after submitter exit. Credits",state.credits);
      break;
    }
    assert.ok(safe,"No verified reply within expected time");
    safe=false;
    const other=await crewCommand({...scope,action:"run",turn:"cancel",budget:0.4,
      timeout:60,task:"Review test 2+2, no tools."});
    await sleep(1200);
    const cancel=await lookup(other.jobId,"cancel");
    assert.ok(["cancelling","cancelled"].includes(cancel.status));
    for (let i=0;i<40;i++) {
      const state=await lookup(other.jobId);
      if (state.status==="cancelled") {safe=true; break;}
      await sleep(500);
    }
    assert.ok(safe,"No confirmed cancellation");
    console.log("Cancellation verified");
  } finally {
    if (safe) await rm(data,{recursive:true,force:true,maxRetries:8,retryDelay:150});
  }
} else {
  console.log("Use --live to run the isolated Windows Kiro Crew check using subscription credits.");
}
