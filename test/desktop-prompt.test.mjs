import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { requestedTask } from "../plugins/agy/lib/invocation.mjs";

test("install a discoverable slash prompt, preserve a user's same-name prompt", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "agy-slash-install-"));
  const codexHome = path.join(home, "codex-profile");
  const run = () => promisify(execFile)(process.execPath, [
    fileURLToPath(new URL("../scripts/install-desktop-skill.mjs", import.meta.url)),
  ], { env: { ...process.env, HOME: home, USERPROFILE: home, CODEX_HOME: codexHome } });
  await run();
  await run();
  const exitPrompt = await readFile(path.join(codexHome, "prompts", "agyoff.md"), "utf8");
  assert.equal(requestedTask([{type:"text", text:exitPrompt.split("---").at(-1).trim()}]), "off");
  assert.equal(requestedTask([{type:"text", text:"/agyoff 的意思是什么"}]), null);
  const target = path.join(codexHome, "prompts", "agy.md");
  const markdown = await readFile(target, "utf8");
  const [, hint, bodyText] = /^---\r?\ndescription: [^\r\n]+\r?\nargument-hint: ([^\r\n]+)\r?\n---\r?\n([\s\S]+)$/u.exec(markdown);
  const body = bodyText.trim();
  assert.equal(body, "/agy");
  assert.equal(hint, "【agy】");
  const parse = text => requestedTask([{ type: "text", text }]);
  assert.equal(parse(body + "\n" + hint), "");
  assert.equal(parse(body + "\n" + hint + " 查阅文件"), "查阅文件");
  assert.equal(parse(body + "\n" + hint + "查阅文件"), "查阅文件");
  assert.equal(parse(body + " 打开任务页的源码"), "打开任务页的源码");
  for (const task of ["", "第一行\n第二行", "off"]) {
    assert.equal(requestedTask([{ type: "text", text: [body, task].join("\n") }]).trimEnd(), task);
  }
  await writeFile(target, "---\r\ndescription: 打开 agy 对话，也可以在命令后输入任务\r\n---\r\n/agy\r\n");
  await run();
  assert.equal(await readFile(target, "utf8"), markdown);
  await writeFile(target, "我的提示");
  await assert.rejects(run, /已保留原文件/u);
  assert.equal(await readFile(target, "utf8"), "我的提示");
});
