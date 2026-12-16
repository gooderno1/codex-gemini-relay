import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {createHash, randomUUID} from "node:crypto";
import {mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import path from "node:path";
import test from "node:test";
import {fileURLToPath} from "node:url";

const python = process.platform==="win32" ? "python" : "python3";
const script = fileURLToPath(new URL("../plugins/agy/lib/document-text.py", import.meta.url));
const run = (args, options={}) => spawnSync(python, ["-I", ...args],
  {windowsHide:true, encoding:"utf8", timeout:15000, ...options});
const skip = run(["-c","import sys; assert sys.version_info >= (3, 9)"]).status===0 ? false : "Python 3.9+ unavailable";
const hash = file => createHash("sha256").update(readFileSync(file)).digest("hex");

function fixture(t) {
  const cwd=mkdtempSync(path.join(tmpdir(),"agy-text-"));
  t.after(()=>rmSync(cwd,{recursive:true,force:true}));
  function office(name, parts) {
    const built=run(["-c",[
      "import json,sys,zipfile",
      "with zipfile.ZipFile(sys.argv[1],'w',compression=zipfile.ZIP_DEFLATED) as z:",
      "    for name,body in json.loads(sys.stdin.buffer.read().decode('utf-8')).items():",
      "        z.writestr(name,body if isinstance(body,str) else ' '*body)",
    ].join("\n"),name],{cwd,input:JSON.stringify(parts)});
    assert.equal(built.status,0,built.stderr);
  }
  function read(name,pages,expectedStatus=0,noSite=false) {
    const file=path.join(cwd,name), digest=hash(file), files=readdirSync(cwd);
    const result=run([...(noSite?["-S"]:[]),script,name,...(pages===undefined?[]:["--pages",pages])],{cwd});
    assert.equal(result.status,expectedStatus,result.stderr || result.error?.message);
    assert.equal(hash(file),digest);
    assert.deepEqual(readdirSync(cwd),files);
    if (!expectedStatus) return result.stdout;
    assert.equal(result.stdout,"","No partial text on failure");
    return result.stderr;
  }
  return {cwd,office,read};
}

test("local DOCX text and table rows stay in body order", {skip},t=>{
  const {office,read}=fixture(t), key=randomUUID();
  const p=text=>'<w:p><w:r><w:t>'+text+'</w:t></w:r></w:p>';
  office("合成 1.docx",{
    "word/document.xml":'<w:document xmlns:w="urn:word"><w:body>'+p("汇总")+
      "<w:tbl><w:tr><w:tc>"+p("工时")+"</w:tc><w:tc>"+p("135")+"</w:tc></w:tr></w:tbl>"+
      p(key)+"</w:body></w:document>",
    "word/vbaProject.bin":"not part of the body",
    "word/_rels/document.xml.rels":"ignored external references",
  });
  assert.equal(read("合成 1.docx"),"汇总\n工时\t135\n"+key+"\n");
  assert.match(read("合成 1.docx","1",2),/没有固定页码/);
});

test("PPTX numbering follows presentation relationships and reads only selected internal slides",{skip},t=>{
  const {office,read}=fixture(t), key=randomUUID();
  const parts={
    "ppt/presentation.xml":'<p:presentation xmlns:p="urn:p" xmlns:r="urn:r"><p:sldIdLst>'+
      [8,1,4].map(n=>'<p:sldId id="'+n+'" r:id="r'+n+'"/>').join("")+"</p:sldIdLst></p:presentation>",
    "ppt/_rels/presentation.xml.rels":"<Relationships>"+
      [1,4,8].map(n=>'<Relationship Id="r'+n+'" Type="urn:test/slide" Target="'+(n===8?"/ppt/":"")+'slides/slide'+n+'.xml"/>').join("")+
      "</Relationships>",
  };
  for (const n of [1,4,8]) parts["ppt/slides/slide"+n+".xml"]=
    '<p:sld xmlns:p="urn:p" xmlns:a="urn:a"><a:p><a:r><a:t>'+key+n+'</a:t></a:r></a:p></p:sld>';
  office("ordered.pptx",parts);
  const row=(n,id)=>"[第 "+n+" 页]\n"+key+id+"\n";
  assert.equal(read("ordered.pptx","1-2,3"),row(1,8)+row(2,1)+row(3,4));
  assert.equal(read("ordered.pptx","3,1"),row(1,8)+row(3,4));
  for (const pages of ["0","2-1","4","1,2,"]) assert.match(read("ordered.pptx",pages,2),/页码/);
  const rel="ppt/_rels/presentation.xml.rels";
  office("external.pptx",{...parts,[rel]:parts[rel].replace('Id="r1"','Id="r1" TargetMode="External"')});
  assert.equal(read("external.pptx","3"),row(3,4));
  assert.match(read("external.pptx","1-2",2),/内部幻灯片/);
});

test("document helper rejects excessive parts, unsafe XML and oversized output before printing",{skip},t=>{
  const {office,read}=fixture(t);
  for (const [name,xml,expect] of [
    ["compressed.docx",8*1024*1024+1,/解包超过上限/],
    ["doctype.docx",'<!DOCTYPE document><document/>',/不受支持/],
    ["verbose.docx","<document><body><p><t>"+"x".repeat(65537)+"</t></p></body></document>",/64 KiB/],
    ["macro.docm","<document/>",/仅支持本地/],
  ]) {
    office(name,{"word/document.xml":xml});
    assert.match(read(name,undefined,2),expect);
  }
});

// A synthetic PDF with one text page and one page with no text layer.
function pdf(key) {
  const content="BT /F1 12 Tf 10 50 Td ("+key+") Tj ET";
  const objects=[
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Count 2 /Kids [3 0 R 4 0 R] /MediaBox [0 0 612 792] >>",
    "<< /Type /Page /Parent 2 0 R /Resources << /Font << /F1 5 0 R >> >> /Contents 6 0 R >>",
    "<< /Type /Page /Parent 2 0 R /Resources << >> >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    "<< /Length "+content.length+" >>\nstream\n"+content+"\nendstream",
  ];
  let data="%PDF-1.4\n", xref="xref\n0 7\n0000000000 65535 f \n";
  for (const [i,obj] of objects.entries()) {
    xref+=String(data.length).padStart(10,"0")+" 00000 n \n";
    data+=(i+1)+" 0 obj\n"+obj+"\nendobj\n";
  }
  return data+xref+"trailer\n<< /Root 1 0 R /Size 7 >>\nstartxref\n"+data.length+"\n%%EOF\n";
}
test("PDF dependency is optional and missing libraries are reported without installation",{skip},t=>{
  const {cwd,read}=fixture(t);
  writeFileSync(path.join(cwd,"demo.pdf"),pdf("fixture"));
  assert.match(read("demo.pdf",undefined,3,true),/缺少.*pypdf/);
});
test("PDF text selection and blank-page recognition preserve the source",{skip},t=>{
  if (run(["-c","from pypdf import PdfReader"]).status!==0) return t.skip("optional pypdf unavailable");
  const {cwd,read}=fixture(t), key=randomUUID();
  writeFileSync(path.join(cwd,"demo.pdf"),pdf(key));
  assert.equal(read("demo.pdf","1").trim(),"[第 1 页]\n"+key);
  assert.match(read("demo.pdf","2"),/^\[第 2 页\]\n.*需识别/);
  assert.match(read("demo.pdf","3",2),/页码/);
});
