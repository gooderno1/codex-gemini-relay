import test from "node:test";
import assert from "node:assert/strict";
import { readFile, readdir, mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { packageHooks } from "../scripts/package-hooks.mjs";
import { route } from "../plugins/agy-hooks/hook.mjs";
import { hookPluginId } from "../plugins/agy/lib/routing.mjs";
import { rootKey } from "../plugins/agy/lib/history.mjs";
import { registry, changeFrontdesk, frontdeskMode } from "../plugins/agy/lib/registry.mjs";
import catalog from "../.agents/plugins/marketplace.json" with {type:"json"};
import companion from "../plugins/agy-hooks/.codex-plugin/plugin.json" with {type:"json"};
import main from "../plugins/agy/.codex-plugin/plugin.json" with {type:"json"};

test("only the dedicated plugin ships the three hooks and their local dependency snapshot", async () => {
  await packageHooks();
  assert.equal(hookPluginId, companion.name+"@"+catalog.name);
  assert.match(companion.version,/^\d+\.\d+\.\d+$/);
  assert.equal(catalog.plugins.find(p=>p.name===companion.name).source.path, "./plugins/agy-hooks");
  assert.equal(main.hooks, undefined);
  await assert.rejects(readFile(new URL("../plugins/agy/hooks/hooks.json",import.meta.url)),{code:"ENOENT"});
  const base=new URL("../plugins/agy-hooks/",import.meta.url);
  const {hooks}=JSON.parse(await readFile(new URL("hooks/hooks.json",base)));
  assert.deepEqual(Object.keys(hooks).sort(),["PreToolUse","Stop","UserPromptSubmit"]);
  for (const [group] of Object.values(hooks)) assert.match(group.hooks[0].command,/PLUGIN_ROOT,'hook\.mjs'/);
  for (const file of ["hook.mjs","delivery.mjs",...(await readdir(new URL("lib/",base))).map(n=>"lib/"+n)]) {
    const src = await readFile(new URL(file,base),"utf8");
    for (const [,spec] of src.matchAll(/\bfrom\s+["']([^"']+)["']/g)) {
      if (!spec.startsWith("node:")) assert.ok(new URL(spec,new URL(file,base)).href.startsWith(base.href),spec);
    }
  }
});

test("a disabled main plugin leaves even a selected chat alone and an enabled one recognizes its own skill", async () => {
  const cwd = await mkdtemp(path.join(tmpdir(),"hook-selection-"));
  process.env.CODEX_AGY_DATA=cwd;
  const key = await rootKey(cwd), session_id = randomUUID();
  const skill = path.join(cwd,"plugins","agy","skills","agy","SKILL.md");
  const input = {hook_event_name:"UserPromptSubmit",cwd,session_id,turn_id:randomUUID(),prompt:"[$agy]("+skill+")"};
  const off = async () => null;
  assert.deepEqual(await route(input,undefined,undefined,undefined,off),{});
  const chosen = await route(input,undefined,undefined,undefined,async()=>skill);
  assert.match(chosen.hookSpecificOutput.additionalContext,/agy_open/);
  const db = registry(true);
  try {
    changeFrontdesk(db,key,session_id,true,randomUUID(),frontdeskMode(db,key,session_id));
    for (const event of ["UserPromptSubmit","PreToolUse","Stop"]) {
      const result = await route({...input,hook_event_name:event,prompt:"fixture"},undefined,undefined,undefined,off);
      assert.deepEqual(result,{});
    }
    assert.equal(db.prepare("SELECT count(*) n FROM frontdesk_flow").get().n,0);
    assert.equal(frontdeskMode(db,key,session_id).active,true);
  } finally {db.close();}
});
