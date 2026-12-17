import { spawn, execFile } from "node:child_process";
import { accessSync, constants, existsSync, statSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { promisify } from "node:util";
import { version } from "./version.mjs";

export const exec = promisify(execFile);

// GUI processes may inherit a shorter PATH than Terminal.
export function macExecutable(name) {
  const dirs = [
    ...(process.env.PATH || "").split(":").filter(dir => path.isAbsolute(dir)),
    path.dirname(process.execPath), path.join(homedir(), ".local/bin"),
    "/opt/homebrew/bin", "/usr/local/bin", "/usr/bin",
  ];
  if (name === "codex") for (const bundle of ["ChatGPT","Codex"]) {
    const base = "/Applications/" + bundle + ".app/Contents";
    dirs.push(base+"/Resources", base+"/Resources/codex-cli/CodexCLI.app/Contents/MacOS", base+"/Resources/CodexCLI.app/Contents/MacOS",
      base+"/Helpers/CodexCLI.app/Contents/MacOS");
  }
  for (const dir of dirs) {
    const file = path.join(dir, name);
    try {
      accessSync(file, constants.X_OK);
      if (statSync(file).isFile()) return file;
    } catch { /* Try the next installation directory. */ }
  }
  throw Error(name + " executable unavailable");
}

export function executable(name) {
  const override =
    process.env[name === "agy" ? "CODEX_AGY_BINARY" : "CODEX_AGY_CODEX_BINARY"];
  if (override && path.isAbsolute(override) && existsSync(override))
    return override;
  if (process.platform === "darwin") return macExecutable(name);
  if (process.platform !== "win32") return name;
  const arch = process.arch === "arm64" ? "aarch64" : "x86_64";
  const user = homedir();
  const candidates =
    name === "agy"
      ? [
          path.join(user, "AppData/Local/agy/bin/agy.exe"),
          path.join(process.env.LOCALAPPDATA || user, "agy/bin/agy.exe"),
        ]
      : [
          path.join(
            user,
            "AppData/Roaming/npm/node_modules/@openai/codex/node_modules/@openai",
            "codex-win32-" + process.arch,
            "vendor",
            arch + "-pc-windows-msvc/bin/codex.exe",
          ),
          ...(process.env.PATH || "")
            .split(";")
            .filter(Boolean)
            .map((dir) => path.join(dir, "codex.exe")),
        ];
  const result = candidates.find((candidate) => existsSync(candidate));
  if (!result) throw new Error(name + " executable unavailable");
  return result;
}

export class Rpc {
  constructor(binary, args, cwd, { onEvent = () => {}, onRequest, env } = {}) {
    this.pending = new Map();
    this.serial = 0;
    this.onEvent = onEvent;
    this.onRequest = onRequest;
    this.child = spawn(binary, args, {
      cwd,
      env,
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
    });
    this.child.stderr.on("data", () => {});
    this.child.stdin.on("error", (e) => this.abort(e));
    this.child.on("error", (e) => this.abort(e));
    this.child.on("exit", (code) => {
      this.abort(new Error("Protocol process exited (" + code + ")"));
      // Codex may leave a background Git process holding both output pipes.
      // After the RPC server exits, let the worker exit too, without closing
      // the streams early or terminating unrelated descendants.
      this.child.stdout.unref?.();
      this.child.stderr.unref?.();
    });
    this.lines = createInterface({ input: this.child.stdout });
    this.lines.on("line", (line) => this.receive(line));
    this.lines.on("close", () => this.abort(new Error("Protocol output closed")));
  }
  abort(error) {
    this.closed = true;
    for (const waiter of this.pending.values()) {
      clearTimeout(waiter.timer);
      waiter.reject(error);
    }
    this.pending.clear();
  }
  send(message) {
    if (this.closed) throw new Error("Protocol process closed");
    this.child.stdin.write(JSON.stringify(message) + "\n");
  }
  async receive(line) {
    let m;
    try {
      m = JSON.parse(line);
    } catch {
      return;
    }
    if (m.method && "id" in m) {
      let result;
      try {
        if (!this.onRequest) throw new Error("Unsupported client method");
        result = await this.onRequest(m.method, m.params);
      } catch {
        if (!this.closed)
          this.send({
            jsonrpc: "2.0",
            id: m.id,
            error: { code: -32601, message: "Client method unavailable" },
          });
        return;
      }
      if (!this.closed) this.send({ jsonrpc: "2.0", id: m.id, result });
      return;
    }
    if (m.method) {
      this.onEvent(m.method, m.params || {});
      return;
    }
    const w = this.pending.get(m.id);
    if (!w) return;
    clearTimeout(w.timer);
    this.pending.delete(m.id);
    if (m.error)
      w.reject(
        Object.assign(new Error(String(m.error.message)), {
          code: m.error.code,
        }),
      );
    else w.resolve(m.result);
  }
  request(method, params = {}, timeout = 35000) {
    if (this.closed)
      return Promise.reject(new Error("Protocol process closed"));
    const id = ++this.serial;
    return new Promise((resolve, reject) => {
      const waiter = {resolve, reject};
      this.pending.set(id, waiter);
      if (timeout !== null) waiter.timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(method + " timed out"));
      }, timeout);
      try {
        this.send({ jsonrpc: "2.0", id, method, params });
      } catch (error) {
        clearTimeout(waiter.timer);
        this.pending.delete(id);
        reject(error);
      }
    });
  }
  async close() {
    const child = this.child;
    if (this.closing) return this.closing;
    if (child.exitCode !== null || child.signalCode !== null || !child.pid) return;
    this.closing = new Promise((resolve) => child.once("exit", resolve));
    this.child.stdin.end();
    const timer = setTimeout(() => child.kill(), 850);
    timer.unref();
    await this.closing;
    clearTimeout(timer);
  }
}

export async function openCodex(cwd, handlers = {}) {
  const rpc = new Rpc(
    executable("codex"),
    ["app-server", "--listen", "stdio://"],
    cwd,
    handlers,
  );
  try {
    await rpc.request("initialize", {
      clientInfo: { name: "codex_agy", version },
      capabilities: { experimentalApi: true },
    });
    rpc.send({ method: "initialized", params: {} });
    return rpc;
  } catch (error) {
    await rpc.close();
    throw error;
  }
}
