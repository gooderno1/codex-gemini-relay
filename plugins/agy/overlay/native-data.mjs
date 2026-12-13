// One private stdin/stdout exchange per change. Only the native card receives
// the binding. Neither the status pipe nor a renderer sees it.
import {createInterface} from "node:readline";
import {cardModes} from "./chat-mode.mjs";
import {hookStatus} from "../lib/routing.mjs";
import {quotas} from "../lib/quota.mjs";
import {displayQuota} from "./format.mjs";
import {fileURLToPath} from "node:url";

const input = createInterface({input:process.stdin});
const lines = input[Symbol.asyncIterator]();
async function read() {
  const {value, done} = await lines.next();
  if (done) throw Error("Card disconnected");
  return JSON.parse(value);
}
const request = await read();
if (request.kind === "quota") {
  console.log(JSON.stringify(displayQuota(await quotas(fileURLToPath(new URL(".",import.meta.url))))));
} else {
  let cache = request.cache;
  const inspect = cardModes({
    prior:request.prior,
    async checkHooks(root, _, refresh) {
      if (!refresh && cache?.root===root && Date.now()<cache.until) return cache.report;
      const report=await hookStatus(root);
      cache={root,report,until:Date.now()+(report.status==="unknown"?3000:30000)};
      return report;
    },
    async confirm() {
      console.log('{"confirm":true}');
      return (await read()).ok === true;
    },
  });
  try {
    const channel={cancelled:()=>false};
    const first=await inspect(request.header,request.token,request.control,channel);
    let mode=first;
    if(channel.finish) {
      const timer=setTimeout(()=>console.log(JSON.stringify({partial:true,mode:first})),60);
      try { mode=await channel.finish; } finally {clearTimeout(timer);}
    }
    console.log(JSON.stringify({mode,prior:inspect.binding(),cache}));
  } finally { inspect.close(); }
}
input.close();
