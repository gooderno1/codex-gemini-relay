"""Read text from one authorized local document. No Office automation or OCR."""
import sys

sys.dont_write_bytecode = True

import argparse
import logging
import os
from pathlib import Path
import re
import stat
from xml.etree import ElementTree as ET
from zipfile import ZipFile

MIB = 1024 * 1024
MAX_OUTPUT = 64 * 1024
MAX_PAGES = 200


def reject(message, code=2):
    print(message, file=sys.stderr)
    raise SystemExit(code)


def read_only(event, args):
    # Optional PDF decoders must not use a network service, spawn another
    # program or create temporary files.
    if event.startswith(("socket.", "subprocess.")) or event in ("os.system", "os.posix_spawn"):
        raise PermissionError
    if event == "open" and args[2] & (os.O_WRONLY | os.O_RDWR | os.O_CREAT | os.O_TRUNC | os.O_APPEND):
        raise PermissionError


def pages(spec, count):
    if count < 1:
        reject("文档没有可读取的页面。")
    if spec is None:
        spec = f"1-{count}"
    if len(spec) > 2048 or not re.fullmatch(r"[1-9]\d*(-[1-9]\d*)?(,[1-9]\d*(-[1-9]\d*)?)*", spec):
        reject("页码从 1 开始，例如 --pages 1,3-5。")
    selected = set()
    for span in spec.split(","):
        ends = span.split("-")
        start, end = int(ends[0]), int(ends[-1])
        if start > end or end > count:
            reject(f"页码无效，文档共 {count} 页。")
        if end - start >= MAX_PAGES:
            reject(f"一次最多读取 {MAX_PAGES} 页，请用 --pages 指定范围。")
        selected.update(range(start, end + 1))
        if len(selected) > MAX_PAGES:
            reject(f"一次最多读取 {MAX_PAGES} 页，请缩小范围。")
    return sorted(selected)


def paragraph(node):
    pieces = []
    for part in node.iter():
        tag = part.tag.rsplit("}", 1)[-1]
        if tag == "t":
            pieces.append(part.text or "")
        elif tag in ("tab", "br", "cr"):
            pieces.append("\t" if tag == "tab" else "\n")
    return "".join(pieces)


def word_lines(document):
    for block in document.find("{*}body"):
        tag = block.tag.rsplit("}", 1)[-1]
        if tag == "p":
            yield paragraph(block)
        elif tag == "tbl":
            for row in block.findall("{*}tr"):
                yield "\t".join(" / ".join(paragraph(p) for p in cell.iterfind(".//{*}p"))
                                for cell in row.findall("{*}tc"))


def office_text(source, kind, spec):
    # Read only the XML parts needed for the requested pages. Never unpack
    # embedded files, follow links, process fields, or open macro projects.
    with ZipFile(source) as archive:
        if len(archive.infolist()) > 20000:
            reject("文档内文件数量超过上限。")
        remaining = 32 * MIB

        def xml(name):
            nonlocal remaining
            entry = archive.getinfo(name)
            limit = min(8 * MIB, remaining)
            if entry.file_size > limit:
                reject("文档 XML 解包超过上限，请减少页数或拆分文档。")
            with archive.open(entry) as part:
                data = part.read(limit + 1)
            if len(data) > limit or re.search(br"<!DOCTYPE|<!ENTITY|\x00", data, re.I):
                reject("文档 XML 不受支持或解包超过上限。")
            remaining -= len(data)
            return ET.fromstring(data)

        if kind == ".docx":
            if spec is not None:
                reject("DOCX 没有固定页码，请省略 --pages。")
            yield None, "\n".join(word_lines(xml("word/document.xml")))
            return
        order = xml("ppt/presentation.xml").findall("{*}sldIdLst/{*}sldId")
        targets = {r.get("Id"): r.get("Target", "") for r in xml("ppt/_rels/presentation.xml.rels")
                   if r.get("TargetMode", "Internal") == "Internal" and r.get("Type", "").endswith("/slide")}
        for n in pages(spec, len(order)):
            rid = next(v for k, v in order[n-1].attrib.items() if k.endswith("}id"))
            target = targets.get(rid, "")
            if not re.fullmatch(r"(?:/ppt/)?slides/slide[0-9]+\.xml", target):
                reject(f"第 {n} 页没有可读取的内部幻灯片。")
            slide = xml(target[1:] if target.startswith("/") else "ppt/" + target)
            yield n, "\n".join(paragraph(p) for p in slide.iterfind(".//{*}p"))


def pdf_text(source, spec):
    logging.disable(logging.CRITICAL)
    try:
        import pypdf
        from pypdf import PdfReader, filters
    except ImportError:
        reject("当前 Python 缺少可用的 pypdf，未读取 PDF，未安装任何依赖。", 3)
    # pypdf 7 rejects changes to the old module constants when opening a reader.
    if hasattr(pypdf, "overwrite_configuration") and hasattr(pypdf, "get_configuration"):
        current = pypdf.get_configuration()
        limits = {}
        for name in ("zlib_maximum_output_length", "lzw_maximum_output_length", "run_length_maximum_output_length",
                     "array_based_stream_maximum_output_length", "maximum_declared_stream_length"):
            limit = getattr(current, name, None)
            if isinstance(limit, int):
                limits[name] = min(16 * MIB, limit)
        pypdf.overwrite_configuration(**limits)
    else:
        for name in ("ZLIB_MAX_OUTPUT_LENGTH", "LZW_MAX_OUTPUT_LENGTH", "RUN_LENGTH_MAX_OUTPUT_LENGTH",
                     "MAX_ARRAY_BASED_STREAM_OUTPUT_LENGTH", "MAX_DECLARED_STREAM_LENGTH"):
            limit = getattr(filters, name, None)
            if isinstance(limit, int):
                setattr(filters, name, min(16 * MIB, limit))
    reader = PdfReader(source, strict=True)
    if reader.is_encrypted:
        reject("无法读取加密 PDF。")
    for n in pages(spec, len(reader.pages)):
        yield n, reader.pages[n-1].extract_text() or ""


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("file", type=Path)
    parser.add_argument("--pages", help="PPTX/PDF, e.g. 1,3-5")
    args = parser.parse_args()
    path = args.file
    if str(path).startswith(("//", "\\\\")) or path.suffix.lower() not in (".docx", ".pptx", ".pdf"):
        reject("仅支持本地 DOCX、PPTX、PDF 文件。")
    if os.name == "nt":
        import ctypes
        if ctypes.windll.kernel32.GetDriveTypeW(path.absolute().anchor) == 4:
            reject("不读取网络驱动器。")
    if path.is_symlink() or not path.is_file():
        reject("文件不存在或不是普通文件。")
    output = bytearray()
    with path.open("rb") as source:
        info = os.fstat(source.fileno())
        if not stat.S_ISREG(info.st_mode) or info.st_size > 128 * MIB:
            reject("仅支持不超过 128 MiB 的普通文件。")
        kind = path.suffix.lower()
        items = pdf_text(source, args.pages) if kind == ".pdf" else office_text(source, kind, args.pages)
        for number, text in items:
            heading = f"[第 {number} 页]\n" if number else ""
            if not text.strip():
                text = "未提取到文字，扫描件或图片内容需识别。"
            if len(text) > MAX_OUTPUT:
                reject("文字超过 64 KiB，请减少页数或拆分文档。")
            output.extend((heading + text + "\n").encode("utf-8"))
            if len(output) > MAX_OUTPUT:
                reject("文字超过 64 KiB，请减少页数或拆分文档。")
    sys.stdout.buffer.write(output)


if __name__ == "__main__":
    sys.stderr.reconfigure(encoding="utf-8")
    if not sys.flags.isolated:
        reject("请使用 Python 的 -I 隔离模式。")
    sys.addaudithook(read_only)
    try:
        main()
    except Exception:
        reject("文档无法读取，请核对文件格式、完整性和读取权限。")
