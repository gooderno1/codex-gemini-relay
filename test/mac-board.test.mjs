import assert from "node:assert/strict";
import { constants } from "node:fs";
import { copyFile, mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { launchConfig } from "../scripts/install-mac.mjs";

test("the Mac launcher records only the installed client paths and supports either client", () => {
  const resolve = clients => name => {
    if (name !== "codex" && !clients.includes(name)) throw Error("optional");
    return path.join(path.dirname(process.execPath), name, "bin");
  };
  for (const clients of [["agy"],["kiro-cli"],["agy","kiro-cli"]]) {
    const config = launchConfig(resolve(clients));
    assert.equal("CODEX_AGY_BINARY" in config, clients.includes("agy"));
    assert.equal("CODEX_AGY_KIRO_BINARY" in config, clients.includes("kiro-cli"));
    for (const client of clients) assert.ok(config.PATH.includes(path.dirname(resolve(clients)(client))));
    assert.equal("KIRO_API_KEY" in config, false);
  }
  assert.throws(() => launchConfig(resolve([])), /Kiro CLI/);
});

// Keep this in the ordinary install suite. No Swift compilation, LaunchServices,
// real user profile, update service or network is involved.
test("Mac board upgrades, login and process lifetime stay bound to one profile",
  {skip:process.platform !== "darwin"}, async t => {
    const base = await mkdtemp(path.join(tmpdir(), "relay-board-"));
    const root = fileURLToPath(new URL("../",import.meta.url));
    const env = {...process.env};
    const worker = path.join(base,"stub.cjs");
    await writeFile(worker,`
      const fs = require("node:fs"), dir = process.env.CODEX_AGY_MAC_DIR;
      process.on("SIGUSR1", () => fs.writeFileSync(dir+"/revealed","1"));
      fs.writeFileSync(dir+"/board.version",process.env.CODEX_AGY_RELEASE);
      fs.writeFileSync(dir+"/board.pid",String(process.pid));
      setTimeout(() => process.exit(), 30000);
    `);
    Object.assign(process.env,{HOME:base,CODEX_AGY_BINARY:process.execPath,
      CODEX_AGY_CODEX_BINARY:process.execPath,CODEX_AGY_QUOTA_WORKER:"1",
      NODE_OPTIONS:'--require="'+worker+'"',DEVELOPER_DIR:path.join(base,"no-compiler")});
    const profiles = [];
    t.after(async () => {
      for (const p of profiles) await p.boardCommand("stop");
      process.env = env;
      await rm(base,{recursive:true,force:true});
    });

    async function checkout(version,profile) {
      process.env.CODEX_HOME = path.join(base,profile);
      const checkout = path.join(base,"root & "+version);
      const file = name => path.join(checkout,name);
      const url = name => pathToFileURL(file(name));
      for (const name of ["scripts/install-mac.mjs","plugins/agy/mac/control.mjs",
        "plugins/agy/lib/version.mjs","plugins/agy/lib/process.mjs","plugins/agy/lib/kiro-runtime.mjs"]) {
        await mkdir(path.dirname(file(name)),{recursive:true});
        await copyFile(path.join(root,name),file(name));
      }
      for (const name of ["plugins/agy/mac/main.swift","plugins/agy/assets/relay.png","plugins/agy/lib/MacTools.swift",
        "plugins/agy/.codex-plugin/plugin.json"]) {
        await mkdir(path.dirname(file(name)),{recursive:true});
        await writeFile(file(name),JSON.stringify({version}));
      }
      const control = await import(url("plugins/agy/mac/control.mjs"));
      const installer = await import(url("scripts/install-mac.mjs"));
      const build = async (stage,app,{digest}) => {
        const contents = path.join(app,"Contents");
        await mkdir(path.join(contents,"MacOS"),{recursive:true});
        await mkdir(path.join(contents,"Resources"));
        await writeFile(path.join(contents,"Resources/build.json"),
          JSON.stringify({identifier:control.identifier,version,digest}));
        await copyFile(process.execPath,path.join(contents,"MacOS",path.basename(control.binary)),constants.COPYFILE_FICLONE);
        await writeFile(path.join(stage,"MacTools"),"fixture",{mode:0o700});
      };
      profiles.push(control);
      return {...installer,...control,build};
    }

    const one = await checkout("1.0.1","A");
    await one.installBoard(one.build);
    assert.equal(await one.macBoardStatus(),"ready");
    assert.equal((await stat(one.launchFile)).mode & 0o777,0o600);
    assert.ok(!(await readFile(one.launchFile,"utf8")).includes("NODE_OPTIONS"));
    const first = await one.boardCommand("start");
    assert.equal((await one.boardCommand("start")).pid,first.pid);
    assert.equal((await one.boardCommand("status")).loadedVersion,"1.0.1");
    await one.boardCommand("login-on");
    const agents = path.join(base,"Library/LaunchAgents");
    const plist = path.join(agents,(await readdir(agents))[0]);
    assert.match(await readFile(plist,"utf8"),/root &amp; 1\.0\.1/);

    const two = await checkout("1.0.2","A");
    assert.equal(await two.macBoardStatus(),"upgrade-needs-compiler");
    await assert.rejects(two.installBoard(async () => { throw Error("build failed"); }),/build failed/);
    assert.equal((await two.boardCommand("status")).version,"1.0.1");
    await two.installBoard(two.build);
    const staged = await two.boardCommand("status");
    assert.equal(staged.version,"1.0.2");
    assert.equal(staged.loadedVersion,"1.0.1");
    assert.equal(staged.pid,first.pid);
    assert.equal(staged.login,true);
    assert.match(await readFile(plist,"utf8"),/root &amp; 1\.0\.2/);
    assert.notEqual((await two.boardCommand("restart")).pid,first.pid);
    assert.equal((await two.boardCommand("status")).loadedVersion,"1.0.2");

    const other = await checkout("1.0.3","B");
    await mkdir(other.bundle,{recursive:true});
    const note = path.join(other.bundle,"private");
    await writeFile(note,"keep");
    await assert.rejects(other.installBoard(other.build),/同名应用/);
    assert.equal(await readFile(note,"utf8"),"keep");
    await rm(other.bundle,{recursive:true});
    await writeFile(other.launchFile,"{}");
    await assert.rejects(other.installBoard(other.build),/配置/);
    assert.equal(await readFile(other.launchFile,"utf8"),"{}");
    await rm(other.launchFile);
    await other.installBoard(other.build);
    assert.equal((await other.boardCommand("status")).login,false);
    await other.boardCommand("login-on");
    assert.equal((await readdir(agents)).length,2);
    // A stale pid in profile B must not signal profile A.
    await writeFile(path.join(other.directory,"board.pid"),String((await two.boardCommand("status")).pid));
    await other.boardCommand("stop");
    assert.equal((await two.boardCommand("status")).running,true);
    await other.boardCommand("login-off");
    await writeFile(plist,"user-owned");
    await assert.rejects(two.boardCommand("login-off"),/自定义/);
    assert.equal(await readFile(plist,"utf8"),"user-owned");
    await two.boardCommand("stop");
    assert.equal(await two.startBoard(false,true),undefined);
    assert.equal(await two.boardPid(),null);
  });
