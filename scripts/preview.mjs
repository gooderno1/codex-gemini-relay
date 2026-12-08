import http from "node:http";
import { readFile } from "node:fs/promises";
import { randomBytes } from "node:crypto";
import { quotas } from "../plugins/agy/lib/quota.mjs";
const evidence = JSON.parse(
  await readFile(process.argv[2] || "local_dev_work/roundtrip-01.json", "utf8"),
);
const widget = await readFile(
  new URL("../plugins/agy/ui.html", import.meta.url),
);
const base = "/" + randomBytes(15).toString("hex");
const host = "127.0.0.1";
const page =
  '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>agy 组件验收</title><style>body{font:15px/1.5 system-ui;margin:24px;background:#f5f5f3;color:#17231e}h1{font-size:19px;font-weight:600}section{display:grid;grid-template-columns:minmax(0,2fr) minmax(240px,1fr);gap:16px}iframe{background:white;border:1px solid #d9dedb;border-radius:12px;width:100%;min-height:520px;box-sizing:border-box}@media(max-width:680px){section{grid-template-columns:1fr}iframe{min-height:300px}}</style><h1>agy 组件验收</h1><section><iframe title="agy 原文" id="message"></iframe><iframe title="订阅额度" id="quota"></iframe></section><script>const path=location.pathname;const frames=[...document.querySelectorAll("iframe")];const data=fetch(path+"/data").then(r=>r.json());window.addEventListener("message",async e=>{const frame=frames.find(f=>f.contentWindow===e.source);if(!frame||e.origin!==location.origin)return;const m=e.data;if(m?.method==="ui/initialize"){e.source.postMessage({id:m.id,jsonrpc:"2.0",result:{protocolVersion:"2026-01-26",hostInfo:{name:"local-verification",version:"1"},hostCapabilities:{}}},e.origin)}if(m?.method==="ui/notifications/initialized"){const d=await data;e.source.postMessage({jsonrpc:"2.0",method:"ui/notifications/tool-result",params:{structuredContent:d[frame.id]}},e.origin)}if(m?.method==="tools/call"&&m.params?.name==="agy_quota"){let q=await fetch(path+"/quota").then(r=>r.json());e.source.postMessage({jsonrpc:"2.0",id:m.id,result:{structuredContent:q}},e.origin)}});for(const f of frames)f.src=path+"/widget";</script></html>';
const s = http.createServer(async (req, res) => {
  const hostname = req.headers.host;
  if (hostname !== host + ":" + s.address().port || req.method !== "GET") {
    res.writeHead(403).end();
    return;
  }
  const h = {
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
  };
  try {
    switch (req.url) {
      case base:
        res
          .writeHead(200, { ...h, "Content-Type": "text/html;charset=utf-8" })
          .end(page);
        break;
      case base + "/widget":
        res
          .writeHead(200, { ...h, "Content-Type": "text/html;charset=utf-8" })
          .end(widget);
        break;
      case base + "/data":
        res
          .writeHead(200, { ...h, "Content-Type": "application/json" })
          .end(
            JSON.stringify({ message: evidence.view, quota: evidence.quota }),
          );
        break;
      case base + "/quota":
        res
          .writeHead(200, { ...h, "Content-Type": "application/json" })
          .end(JSON.stringify(await quotas(process.cwd())));
        break;
      default:
        res.writeHead(404).end();
    }
  } catch {
    res.writeHead(500).end();
  }
});
s.listen(0, host, () =>
  console.log("http://" + host + ":" + s.address().port + base),
);
const ttl = setTimeout(() => s.close(), 300000);
ttl.unref();
