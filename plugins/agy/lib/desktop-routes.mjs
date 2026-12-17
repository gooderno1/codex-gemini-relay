import { openSync, closeSync, fstatSync, readSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

// Only accept routes emitted by the current desktop process, after it started.
export function updateRoutes(routes, lines, since, observe) {
  for (const line of lines.split("\n")) {
    if (!line.includes("IAB_LIFECYCLE received browser sidebar owner sync ")) continue;
    const time = Date.parse(line.split(" ", 1)[0]);
    const window = /\bwindowId=(\d+)\b/.exec(line)?.[1];
    if (!window || !(time >= since) || (routes.get(window)?.time ?? 0) > time) continue;
    const route = /\bownerRoutePath=(\S+)/.exec(line)?.[1];
    const match = /^\/local\/([\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12})(?:\?([^#]*))?$/i.exec(route ?? "");
    const host = match && new URLSearchParams(match[2]).get("hostId");
    const client = /\bconversationId=(client-new-thread:[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12})\s/i.exec(line)?.[1];
    const draft = client && route?.split("?")[0];
    const draftHost = new URLSearchParams(route?.split("?")[1]).get("hostId");
    const pending = !!client && (draft === "/" || draft === "/local/"+client) && (!draftHost || draftHost==="local");
    const row = {time, window, client, pending, id:match && (!host || host === "local") ? match[1] : null};
    routes.set(window,row);
    observe?.(row);
  }
}

export const logs = path.join(homedir(), process.platform === "darwin"
  ? "Library/Logs/com.openai.codex"
  : "AppData/Local/Packages/OpenAI.Codex_2p2nqsd0c76g0/LocalCache/Local/Codex/Logs");
export function routeReader(directory = logs, observe) {
  let processKey, positions, routes;
  function entries(header) {
    const key = header.pid + "/" + header.started;
    if (key !== processKey) {
      processKey = key;
      positions = new Map();
      routes = new Map();
    }
    // Include the launch day for a desktop left open overnight.
    const days = new Set([header.started, Date.now()-86400000, Date.now()].flatMap(ms => {
      const d = new Date(ms);
      return [d.toISOString().slice(0,10), [d.getFullYear(),String(d.getMonth()+1).padStart(2,"0"),String(d.getDate()).padStart(2,"0")].join("-")];
    }));
    for (const day of [...days].sort()) {
      const dir = path.join(directory, ...day.split("-"));
      let files;
      try { files = readdirSync(dir); } catch (e) { if (e.code === "ENOENT") continue; throw e; }
      for (const name of files.filter(f => f.includes("-"+header.pid+"-t0-") && f.endsWith(".log")).sort()) {
        const file = path.join(dir,name);
        const fd = openSync(file,"r");
        try {
          const size = fstatSync(fd).size;
          let offset = positions.get(file) ?? 0;
          if (offset > size) { positions.clear(); routes.clear(); return []; }
          if (size === offset) continue;
          // An old rotated file may be large. Keep only complete records.
          let fragment = "";
          while (offset < size) {
            const buf = Buffer.alloc(Math.min(size-offset,262144));
            const count = readSync(fd,buf,0,buf.length,offset);
            if (!count) break;
            offset += count;
            fragment += buf.toString("latin1",0,count);
            const last = fragment.lastIndexOf("\n") + 1;
            updateRoutes(routes,fragment.slice(0,last),header.started,observe);
            fragment = fragment.slice(last);
          }
          positions.set(file,offset-fragment.length);
        } finally { closeSync(fd); }
      }
    }
    return [...routes.values()];
  }
  const read = header => entries(header).map(r=>r.id).filter(Boolean);
  read.entries = entries;
  return read;
}


export function selectedDraft(header, read) {
  if (!header.hwnd || !Number.isSafeInteger(header.pid) || header.pid<=0 ||
      !Number.isSafeInteger(header.started) || header.started<=0) return null;
  const direct = header.documentRoute?.split("?")[0]?.split("/local/")[1];
  const open = read.entries(header).filter(r=>r.pending && (!direct || r.client===direct));
  return open.length===1 ? open[0] : null;
}
