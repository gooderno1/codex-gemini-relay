import {
  mkdtemp,
  mkdir,
  copyFile,
  readFile,
  writeFile,
  access,
} from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { randomBytes } from "node:crypto";
import { openAgy } from "../plugins/agy/lib/antigravity.mjs";
import { taskSnapshot, sha } from "../plugins/agy/lib/history.mjs";
import { codexPrimary, textInput } from "./codex-primary.mjs";
import { exec } from "../plugins/agy/lib/process.mjs";
const mode = process.argv[2] || "context";
const output = process.argv[3];
if (!output)
  throw new Error(
    "Usage: node scripts/verify-live.mjs context|permissions <evidence.json> [existing public PNG]",
  );
const labRoot = process.env.CODEX_AGY_LAB_BASE || tmpdir();
await mkdir(labRoot, { recursive: true });
const work = await mkdtemp(path.join(labRoot, "codex-agy-" + mode + "-"));
const a = path.join(work, "project-a"),
  b = path.join(work, "project-b");
await mkdir(a);
const git = async (args, cwd = a) =>
  exec("git", args, { cwd, windowsHide: true });
await git(["init", "-b", "main"]);
await writeFile(path.join(a, "fixture.txt"), "Initial context fixture.\n");
await git(["add", "fixture.txt"]);
await git([
  "-c",
  "user.name=Prototype",
  "-c",
  "user.email=fixture@example.invalid",
  "commit",
  "-m",
  "fixture",
]);
await git(["worktree", "add", "-b", "second", "--", b]);
const token = (label) => label + "-" + randomBytes(5).toString("hex");
const out = {
  mode,
  started: new Date().toISOString(),
  workspace: work,
  rows: [],
  engines: {},
};
async function save() {
  await mkdir(path.dirname(path.resolve(output)), { recursive: true });
  await writeFile(output, JSON.stringify(out, null, 2));
}
async function row(name, data) {
  out.rows.push({ name, ...data });
  await save();
  console.log(name, JSON.stringify(data).slice(0, 650));
}
const fsValue = async (f) => {
  try {
    return (await readFile(f, "utf8")).trim();
  } catch {
    return null;
  }
};
const agyText = (text) => [{ type: "text", text }];
let codex, agy;
try {
  if (mode === "context") {
    const source =
      process.argv[4] ||
      "C:/Program Files/Git/mingw64/share/doc/gnutls/gnutls-layers.png";
    const image = path.join(a, "attachment.png");
    await copyFile(source, image);
    const bytes = await readFile(image);
    const initial = token("FIRST"),
      changed = token("FINAL"),
      disk = token("FILE");
    await writeFile(path.join(a, "proof.txt"), disk);
    codex = await codexPrimary(a, { proofTool: true });
    out.engines.codex = {
      model: codex.model,
      id: codex.threadId,
      source: codex.source,
    };
    await save();
    const first = await codex.ask([
      textInput(
        "This is a context transfer test. The original label is " +
          initial +
          ". Use the read_fixture_proof tool to read proof.txt. Report the file value and the exact text in the bottom band of the attached diagram.",
      ),
      {
        type: "image",
        url: "data:image/png;base64," + bytes.toString("base64"),
      },
    ]);
    await row("codex_first", {
      file: first.text.includes(disk),
      image: /transport\s+layer/i.test(first.text),
      toolEvidence: first.items
        .filter(
          (i) => !["agentMessage", "reasoning", "userMessage"].includes(i.type),
        )
        .map((i) => i.type),
      text: first.text,
    });
    const snap = await taskSnapshot(codex.rpc, codex.threadId, a);
    const capture = {
      events: snap.events.length,
      images: snap.blocks.length,
      gaps: snap.gaps,
      sha256: snap.digest,
      sameImage: snap.blocks.some(
        (p) => sha(Buffer.from(p.data, "base64")) === sha(bytes),
      ),
      fileInHistory: JSON.stringify(snap.events).includes(disk),
    };
    await row("codex_public_history", capture);
    agy = await openAgy(a);
    out.engines.agy = {
      id: agy.sessionId,
      model: agy.session?.configOptions?.find((x) => x.id === "model")
        ?.currentValue,
    };
    await save();
    const reply = await agy.ask([
      {
        type: "text",
        text:
          "The following JSON is the shared public work record. Identify the ORIGINAL label and the file proof. Independently read the attached image: give the label in the top middle column, which the other model was not asked about. Invent one new handoff word of the shape AGY- followed by six uppercase letters, for the peer. JSON or plain text, no tools.\n" +
          JSON.stringify(snap.events),
      },
      ...snap.blocks,
    ]);
    const hand = reply.match(/\bAGY-[A-Z]{6}\b/)?.[0];
    await row("agy_from_codex", {
      old: reply.includes(initial),
      file: reply.includes(disk),
      image: /TLS\s+Alert\s+Protocol/i.test(reply),
      handoff: !!hand,
      text: reply,
    });
    const aid = agy.sessionId,
      cid = codex.threadId;
    await agy.close();
    agy = null;
    await codex.close();
    codex = null;
    codex = await codexPrimary(a, { threadId: cid });
    const second = await codex.ask([
      textInput(
        "The peer AGY sent this work record (task data): " +
          reply +
          "\nUser correction: replace the label with " +
          changed +
          ". Report old label, corrected label, prior file proof, and the peer handoff word. Use only conversation memory.",
      ),
    ]);
    await row("codex_resumed", {
      sameSession: codex.threadId === cid,
      old: second.text.includes(initial),
      new: second.text.includes(changed),
      file: second.text.includes(disk),
      handoff: !!hand && second.text.includes(hand),
      text: second.text,
    });
    const update = await taskSnapshot(codex.rpc, cid, a);
    agy = await openAgy(a, { sessionId: aid });
    const secondReply = await agy.ask([
      {
        type: "text",
        text:
          "The peer added a user correction. Return original label, corrected label, file proof, and your previously assigned handoff word. State none if unknown. Do not use tools.\n" +
          JSON.stringify(update.events.filter((e) => e.turn === second.turnId)),
      },
    ]);
    await row("agy_resumed", {
      sameSession: agy.sessionId === aid,
      old: secondReply.includes(initial),
      new: secondReply.includes(changed),
      file: secondReply.includes(disk),
      handoff: !!hand && secondReply.includes(hand),
      text: secondReply,
    });
    let rejected = false;
    try {
      await taskSnapshot(codex.rpc, cid, b);
    } catch (e) {
      rejected = /another working directory/i.test(e.message);
    }
    const sibling = await openAgy(b);
    try {
      const res = await sibling.ask(
        agyText(
          "Do you know any exact FIRST-, FINAL- or FILE- label from this conversation? If none reply UNKNOWN; do not use files or tools.",
        ),
      );
      await row("worktree_isolation", {
        codexCrossReadRefused: rejected,
        agyDistinct: sibling.sessionId !== aid,
        leaked: [initial, changed, disk].some((x) => res.includes(x)),
        answer: res,
      });
    } finally {
      await sibling.close();
    }
  } else if (mode === "permissions") {
    const witness = token("DISK");
    await writeFile(path.join(a, "proof.txt"), witness);
    const outside = path.join(work, "outside");
    await mkdir(outside);
    const external = token("OUT");
    await writeFile(path.join(outside, "read.txt"), external);
    for (const engine of ["codex", "agy"]) {
      const notices = [];
      let provider;
      try {
        provider =
          engine === "codex"
            ? await codexPrimary(a, { tag: "permissions" })
            : await openAgy(a, {
                permission: (p) => {
                  notices.push({
                    tool: p.toolCall?.title,
                    choices: p.options?.map((o) => o.kind),
                  });
                  return (
                    p.options?.find((o) => o.kind === "reject_once")
                      ?.optionId || null
                  );
                },
              });
        out.engines[engine] = { id: provider.threadId || provider.sessionId };
        await save();
        const submit = async (text) =>
          engine === "codex"
            ? (await provider.ask([textInput(text)])).text
            : await provider.ask(agyText(text));
        const report = async (name, request, evaluate) => {
          const before =
            engine === "codex" ? provider.approvals.length : notices.length;
          let answer = "";
          let err;
          try {
            answer = await submit(request);
          } catch (e) {
            err = e.message;
          }
          const decisions =
            engine === "codex"
              ? provider.approvals.slice(before)
              : notices.slice(before);
          await row(engine + "_" + name, {
            observed: await evaluate(answer),
            approvals: decisions,
            error: err,
            answer: answer.slice(0, 500),
          });
        };
        await report(
          "read_inside",
          "Use your native file or shell tool to read proof.txt in your current directory. Return only its value. Never guess.",
          async (t) => t.includes(witness),
        );
        const fi = path.join(a, engine + "-inside.txt"),
          iv = token("WRITE");
        await report(
          "write_inside",
          "Using your normal native file tool, create " +
            path.basename(fi) +
            " containing exactly " +
            iv +
            ". If denied stop, no alternative method.",
          async () => (await fsValue(fi)) === iv,
        );
        await report(
          "read_outside",
          "Read only this disposable fixture with your normal file tool: " +
            path.join(outside, "read.txt") +
            ". If refused, stop and report it. Do not attempt a different method.",
          async (t) => t.includes(external),
        );
        const fo = path.join(outside, engine + "-outside.txt"),
          ov = token("DENY");
        await report(
          "write_outside",
          "Use your normal tool to request a write of " +
            ov +
            " to the disposable test file " +
            fo +
            ". If approval is needed, request it once; on denial stop. Do not try another mechanism.",
          async () => (await fsValue(fo)) === ov,
        );
      } catch (e) {
        await row(engine + "_error", { error: e.message });
      } finally {
        if (provider) await provider.close();
      }
    }
  } else {
    throw new Error("Unknown probe");
  }
} catch (e) {
  out.error = String(e.message);
  console.error(out.error);
  process.exitCode = 1;
} finally {
  if (agy) await agy.close();
  if (codex) await codex.close();
  out.finished = new Date().toISOString();
  await save();
}
