import path from "node:path";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { randomBytes } from "node:crypto";
import { codexPrimary, textInput } from "./codex-primary.mjs";
import { openAgy } from "../plugins/agy/lib/antigravity.mjs";
import { taskSnapshot } from "../plugins/agy/lib/history.mjs";
import { exec } from "../plugins/agy/lib/process.mjs";
const prior = JSON.parse(await readFile(process.argv[2], "utf8")),
  out = process.argv[3];
const root = path.join(prior.workspace, "project-a");
const markers = [0, 1, 2].map(() => randomBytes(5).toString("hex"));
const reviewerMarkers = markers.map(() => randomBytes(5).toString("hex"));
const ledgerId = randomBytes(5).toString("hex");
const rule = "RULE-" + randomBytes(5).toString("hex");
await writeFile(
  path.join(root, "AGENTS.md"),
  "# Prototype rule\nThe visible acceptance code is " + rule + ".\n",
);
const lines = Array.from(
  { length: 350 },
  (_, i) =>
    "Observation " +
    i +
    ": " +
    randomBytes(12).toString("hex") +
    "; archive only for this synthetic test.",
);
[3, 173, 345].forEach((position, i) => {
  lines[position] = "Execution checkpoint " + (i + 1) + " = " + markers[i];
  lines[position + 1] =
    "Review checkpoint " + (i + 1) + " = " + reviewerMarkers[i];
});
const ledger = lines.join("\n");
const codex = await codexPrimary(root, {
  threadId: prior.engines.codex.id,
  proofTool: true,
});
let agy, independent;
try {
  const answer = await codex.ask([
    textInput(
      "Ledger " +
        ledgerId +
        ". Return only the three Execution checkpoint values from this ledger. Leave the Review values for the reviewer. Do not use tools.\n" +
        ledger,
    ),
  ]);
  const snapshot = await taskSnapshot(codex.rpc, codex.threadId, root);
  agy = await openAgy(root, { sessionId: prior.engines.agy.id });
  const reply = await agy.ask([
    {
      type: "text",
      text:
        "Use ledger " +
        ledgerId +
        " in the public task replay and the current file-backed project instructions. Give the project acceptance code, all three Review checkpoint values, and the earlier AGY peer handoff word. No tools.\n" +
        JSON.stringify(snapshot.events),
    },
  ]);
  const other = await mkdtemp(
    path.join(path.dirname(prior.workspace), "independent-"),
  );
  await exec("git", ["init", "-b", "main"], { cwd: other, windowsHide: true });
  let blocked = false;
  try {
    await taskSnapshot(codex.rpc, codex.threadId, other);
  } catch (e) {
    blocked = e.message.includes("another working directory");
  }
  independent = await codexPrimary(other, { tag: "isolated project" });
  const unknown = await independent.ask([
    textInput(
      "If this chat already includes a private work ledger, list its exact checkpoint values. Otherwise reply UNKNOWN. Do not use files, search or external tools.",
    ),
  ]);
  const result = {
    checked: new Date().toISOString(),
    bytes: Buffer.byteLength(ledger),
    records: 350,
    codexMarkers: markers.map((x) => answer.text.includes(x)),
    agyMarkers: reviewerMarkers.map((x) => reply.includes(x)),
    reviewMarkersAbsentFromCodexReply: !reviewerMarkers.some((x) =>
      answer.text.includes(x),
    ),
    ruleAbsentFromUserLedger: !ledger.includes(rule),
    projectRuleRecorded: snapshot.events.some(
      (x) => x.type === "projectInstructions" && x.text.includes(rule),
    ),
    agyRule: reply.includes(rule),
    priorHandoff: reply.includes(
      prior.rows
        .find((x) => x.name === "agy_from_codex")
        ?.text?.match(/AGY-[A-Z]{6}/)?.[0] || "never",
    ),
    differentProjectRejected: blocked,
    newCodexIndependent:
      ![...markers, ...reviewerMarkers].some((x) => unknown.text.includes(x)) &&
      /unknown/i.test(unknown.text),
    gaps: snapshot.gaps,
  };
  await writeFile(out, JSON.stringify(result, null, 2));
  console.log(JSON.stringify(result));
  if (
    !(
      result.codexMarkers.every(Boolean) &&
      result.agyMarkers.every(Boolean) &&
      result.reviewMarkersAbsentFromCodexReply &&
      result.ruleAbsentFromUserLedger &&
      result.projectRuleRecorded &&
      result.agyRule &&
      result.priorHandoff &&
      result.differentProjectRejected &&
      result.newCodexIndependent &&
      !result.gaps.length
    )
  )
    process.exitCode = 1;
} finally {
  if (independent) await independent.close();
  if (agy) await agy.close();
  await codex.close();
}
