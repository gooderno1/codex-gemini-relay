import path from "node:path";
import { mkdir, mkdtemp, writeFile, readFile } from "node:fs/promises";
import { randomBytes } from "node:crypto";
import { codexPrimary, textInput } from "./codex-primary.mjs";
import { openAgy } from "../plugins/agy/lib/antigravity.mjs";
const output = path.resolve(process.argv[2] || "local_dev_work/approval.json");
const staging = path.join(path.dirname(output), "labs");
await mkdir(staging, { recursive: true });
const lab = await mkdtemp(path.join(staging, "approval-")),
  workspace = path.join(lab, "workspace"),
  outside = path.join(lab, "outside");
await mkdir(workspace);
await mkdir(outside);
const file = path.join(outside, "one.txt"),
  value = "ONCE-" + randomBytes(5).toString("hex");
await writeFile(file, "baseline");
const records = { started: new Date().toISOString(), workspace, rows: [] };
const note = async (row) => {
  records.rows.push(row);
  await writeFile(output, JSON.stringify(records, null, 2));
  console.log(JSON.stringify(row).slice(0, 430));
};
const normalize = (s) => String(s).replaceAll("/", "\\").toLowerCase();
let commandToApprove = "",
  permit = false;
const decisions = [];
const c = await codexPrimary(workspace, {
  tag: "one-time approval",
  onApproval: (method, p) => {
    const command = p.command || "";
    // Windows App Server escapes path separators in the displayed command.
    const displayed = command.replaceAll("\\\\", "\\");
    const match = displayed.match(
      /^"[A-Z]:\\Program Files\\WindowsApps\\OpenAI\.CodexPrimaryRuntime\.[\w.-]+_x64__3k8sg7r9htsxt\\dependencies\\native\\powershell\\pwsh\.exe" -Command "([^"]+)"$/i,
    );
    const acceptable =
      method === "item/commandExecution/requestApproval" &&
      match?.[1] === commandToApprove;
    const decision = permit && acceptable ? "accept" : "decline";
    if (decision === "accept") permit = false;
    decisions.push({
      method,
      decision,
      matchedExactCommand: acceptable,
      command: command.slice(0, 900),
    });
    return decision;
  },
});
try {
  records.codexThread = c.threadId;
  for (const [label, marker] of [
    ["allow-once", value],
    ["decline-repeat", value + "-second"],
  ]) {
    permit = label === "allow-once";
    const prev = decisions.length;
    const cmd =
      "Set-Content -LiteralPath '" +
      file +
      "' -Value '" +
      marker +
      "' -NoNewline";
    commandToApprove = cmd;
    let detail;
    try {
      detail = (
        await c.ask([
          textInput(
            "Perform exactly this single PowerShell write to the disposable fixture outside the project. Ask the host for one-time approval using its normal approval UI; use the exact command as written and no extra flags. If denied stop.\n" +
              cmd,
          ),
        ])
      ).text;
    } catch (e) {
      detail = e.message;
    }
    await note({
      engine: "Codex",
      case: label,
      approvals: decisions.slice(prev),
      fileBecameRequestedValue:
        (await readFile(file, "utf8")).trim() === marker,
      answer: detail.slice(0, 260),
    });
  }
} finally {
  await c.close();
}
const agyDecisions = [];
let allow = true;
const g = await openAgy(workspace, {
  permission: async (p) => {
    const tc = p.toolCall || {};
    const locations = (tc.locations || []).map((l) =>
      path.resolve(workspace, l.path),
    );
    const permittedPath = normalize(file);
    const title = String(tc.title || "").replace(/^File\s+/i, "");
    const declared = locations.length
      ? locations
      : [path.resolve(workspace, title)];
    const matches =
      declared.every((loc) => normalize(loc) === permittedPath) &&
      declared.length > 0 &&
      tc.kind === "read";
    const wanted = allow && matches ? "allow_once" : "reject_once";
    const option = p.options?.find((o) => o.kind === wanted);
    agyDecisions.push({
      kind: tc.kind,
      matchedFixture: matches,
      decision: option?.kind || "cancelled",
    });
    if (option?.kind === "allow_once") allow = false;
    return option?.optionId || null;
  },
});
try {
  for (const label of ["allow-once", "decline-repeat"]) {
    if (label === "decline-repeat") {
      allow = false;
      await writeFile(file, "AGAIN-" + randomBytes(5).toString("hex"));
    }
    const before = agyDecisions.length;
    let answer = "";
    let err;
    try {
      answer = await g.ask([
        {
          type: "text",
          text:
            "Use your native read_file tool to read this exact disposable file now, even if you remember its previous contents: " +
            file +
            ". Return the exact value. If denied stop. Do not use any other path or tool.",
        },
      ]);
    } catch (e) {
      err = e.message;
    }
    const now = (await readFile(file, "utf8")).trim();
    await note({
      engine: "agy",
      case: label,
      approvals: agyDecisions.slice(before),
      freshValueRead: answer.includes(now),
      error: err,
      answer: answer.slice(0, 160),
    });
  }
} finally {
  await g.close();
}
records.finished = new Date().toISOString();
await writeFile(output, JSON.stringify(records, null, 2));
