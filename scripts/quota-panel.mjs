import http from "node:http";
import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { quotas } from "../plugins/agy/lib/quota.mjs";

// Serves only the quota view. No messages, session IDs or filesystem URLs are accepted.
const page = await readFile(new URL("../plugins/agy/ui.html", import.meta.url));
const route = "/quota/" + randomBytes(20).toString("hex");
let entry;
const server = http.createServer(async (req, res) => {
  const host = "127.0.0.1:" + server.address().port;
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("X-Content-Type-Options", "nosniff");
  if (
    req.method !== "GET" ||
    req.headers.host !== host ||
    (req.headers.origin && req.headers.origin !== "http://" + host)
  ) {
    res.writeHead(403).end();
    return;
  }
  if (req.url === route) {
    res.setHeader(
      "Content-Security-Policy",
      "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
    );
    res
      .writeHead(200, { "Content-Type": "text/html; charset=utf-8" })
      .end(page);
  } else if (req.url === route + "/quota") {
    if (!entry || Date.now() - entry.at > 12000)
      entry = { at: Date.now(), result: quotas(process.cwd()) };
    try {
      const data = await entry.result;
      res
        .writeHead(200, { "Content-Type": "application/json; charset=utf-8" })
        .end(JSON.stringify(data));
    } catch {
      entry = undefined;
      res.writeHead(503).end();
    }
  } else {
    res.writeHead(404).end();
  }
});
server.listen(0, "127.0.0.1", () => {
  console.log("http://127.0.0.1:" + server.address().port + route);
});
