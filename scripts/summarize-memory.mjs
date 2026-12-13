import {readFile} from "node:fs/promises";

// Each row represents the interval up to the next sample. Report all work
// as well as the resident processes so a short CLI peak cannot go unnoticed.
const round=n=>Number(n.toFixed(3));
for (const file of process.argv.slice(2)) {
  const [header,...lines]=(await readFile(file,"utf8")).trim().split(/\r?\n/);
  const names=header.split(",");
  const rows=lines.map(line=>Object.fromEntries(line.split(",").map((v,i)=>[names[i],i?Number(v):v])));
  if (rows.length<2 || !rows.every(r=>r.core>0&&r.resident>=r.core&&r.links>0&&r.total>=r.resident))
    throw Error("Empty or incomplete measurement");
  const seconds=rows.at(-1).sec-rows[0].sec;
  const spans=rows.map((r,i)=>i+1===rows.length?0:rows[i+1].sec-r.sec);
  const within=condition=>round(rows.reduce((n,r,i)=>n+(condition(r)?spans[i]:0),0));
  function distribution(get) {
    const sorted=rows.map(get).sort((a,b)=>a-b);
    const percentile=p=>sorted[Math.ceil(sorted.length*p)-1];
    return {median:percentile(.5),p95:percentile(.95),peak:sorted.at(-1),
      mean:round(rows.reduce((sum,r,i)=>sum+get(r)*spans[i],0)/seconds)};
  }
  const report={samples:rows.length,seconds:round(seconds),start:rows[0].time,end:rows.at(-1).time,
    links:[...new Set(rows.map(r=>r.links))],residentAbove30Seconds:within(r=>r.resident>30),
    totalAbove30Seconds:within(r=>r.total>30),agySeconds:within(r=>r.agy>0)};
  for(const key of ["core","mcp","resident","total"])report[key]=distribution(r=>r[key]);
  report.withoutConnections=distribution(r=>round(r.total-r.mcp));
  console.log(JSON.stringify(report));
}
