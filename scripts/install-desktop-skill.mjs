import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
import { homedir } from "node:os";
import path from "node:path";

const inspect = process.argv.includes("--inspect");
const states = [];
const priorPrompt = "---\ndescription: 打开 agy 对话，也可以在命令后输入任务\n---\n/agy\n";
const priorPrompt25 = "---\ndescription: 选中后按回车，打开 agy 任务页\nargument-hint: 打开任务页\n---\n/agy\n";

function isPrior(current, previous) {
  return previous.includes(current) || previous.includes(createHash("sha256").update(current).digest("hex"));
}

async function install(source, target, previous = []) {
  const data = await readFile(new URL(source, import.meta.url));
  if (inspect) {
    let current;
    try {
      current = (await readFile(target, "utf8")).replaceAll("\r\n", "\n");
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
      states.push("missing");
      return;
    }
    if (current === data.toString("utf8").replaceAll("\r\n", "\n")) states.push("ready");
    else if (isPrior(current, previous)) states.push("upgrade");
    else states.push("conflict");
    return;
  }
  await mkdir(path.dirname(target), { recursive: true });
  try {
    await writeFile(target, data, { flag: "wx" });
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
    const current = (await readFile(target, "utf8")).replaceAll("\r\n", "\n");
    if (current === data.toString("utf8").replaceAll("\r\n", "\n")) return;
    if (!isPrior(current, previous)) {
      throw new Error(`已存在不同内容，已保留原文件：${target}`);
    }
    const staged = target + "." + randomUUID() + ".tmp";
    await writeFile(staged, data, { flag: "wx" });
    try {
      if ((await readFile(target, "utf8")).replaceAll("\r\n", "\n") !== current)
        throw new Error(`安装期间文件已变更：${target}`);
      await rename(staged, target);
    } finally {
      await rm(staged, { force: true });
    }
  }
}

const root = path.join(homedir(), ".agents", "skills", "agy");
for (const name of ["SKILL.md", "agents/openai.yaml"]) {
  await install("../desktop-skills/agy/" + name, path.join(root, name), name === "SKILL.md"
    ? ["e5cd45966350390f2b676179f0592c6a71c278e3e294feb979c86b20ec88f9cc","d6dd613655540c3e12aba914ad0aab1249beef3551cfd87204ec1bbe9c822243","eb8d70043d31c7789f9d2ebfda4645a1c592a6bcf25b90be0d98b1d4a25ae976"] : ["d3cab28efc38e01a32c00f13121f198e2d72afdeacc40d24133cc22c854a320b"]);
}
const codexHome = process.env.CODEX_HOME || path.join(homedir(), ".codex");
await install("../desktop-prompts/agy.md", path.join(codexHome, "prompts", "agy.md"), [priorPrompt, priorPrompt25]);
await install("../desktop-prompts/agyoff.md", path.join(codexHome, "prompts", "agyoff.md"));
for (const name of ["kiro","crew"]) {
  const dest=path.join(homedir(),".agents","skills",name);
  await install("../plugins/agy/skills/"+name+"/SKILL.md",path.join(dest,"SKILL.md"));
  await install("../desktop-skills/"+name+"/agents/openai.yaml",path.join(dest,"agents/openai.yaml"));
}
for (const name of ["kiro","kirooff","crew"])
  await install("../desktop-prompts/"+name+".md",path.join(codexHome,"prompts",name+".md"));
console.log(inspect ? JSON.stringify(states) : "已安装 agy、Kiro 和 Crew 入口");
