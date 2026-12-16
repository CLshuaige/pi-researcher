"""Document-processing runner for the pi-researcher docs tools.

One JSON request on stdin -> one JSON response on stdout:

    {"tool": "pdf_text_extract", "arguments": {"path": "inputs/a.pdf"}}
    {"status": "completed", "result": {...}} | {"status": "failed", "error": "..."}

The functions mirror ai4s-tool-platform/docs-tools-server/tools/document.py, but
read workspace files by path instead of base64 JSON, so large documents are not
bounded by an HTTP payload. Nothing here installs packages or touches the network.
"""
from __future__ import annotations

import io
import json
import os
import re
import sys
from typing import Any, Dict, List

MAX_FILE_BYTES = 50 * 1024 * 1024
MAX_TEXT_CHARS = 200_000


def _fail(message: str) -> Dict[str, Any]:
    return {"status": "failed", "error": str(message)[:600]}


def _read_path(arguments: Dict[str, Any]) -> bytes:
    path = arguments.get("path")
    if not isinstance(path, str) or not path.strip():
        raise ValueError("path 必须是非空字符串")
    if not os.path.isfile(path):
        raise ValueError("文件不存在或不是普通文件：{}".format(os.path.basename(path)))
    size = os.path.getsize(path)
    if size > MAX_FILE_BYTES:
        raise ValueError("文件超过 {} MB 上限".format(MAX_FILE_BYTES // (1024 * 1024)))
    with open(path, "rb") as stream:
        return stream.read()


def _text(value: str, limit: int = MAX_TEXT_CHARS) -> Dict[str, Any]:
    if len(value) <= limit:
        return {"text": value, "truncated": False}
    return {"text": value[:limit], "truncated": True}


def _int_arg(arguments: Dict[str, Any], name: str, default: int, low: int, high: int) -> int:
    value = arguments.get(name, default)
    if isinstance(value, bool) or not isinstance(value, int):
        raise ValueError("字段 {} 必须是整数".format(name))
    if value < low or value > high:
        raise ValueError("字段 {} 必须在 {}..{} 之间".format(name, low, high))
    return value


def pdf_text_extract(arguments: Dict[str, Any]) -> Dict[str, Any]:
    from pypdf import PdfReader

    data = _read_path(arguments)
    start_page = _int_arg(arguments, "start_page", 1, 1, 5000)
    max_pages = _int_arg(arguments, "max_pages", 20, 1, 500)
    reader = PdfReader(io.BytesIO(data))
    if reader.is_encrypted:
        try:
            reader.decrypt("")
        except Exception as exc:  # noqa: BLE001
            raise ValueError("PDF 已加密，无法在无密码模式下读取") from exc
    total = len(reader.pages)
    first = min(start_page, total + 1) - 1
    last = min(total, first + max_pages)
    chunks: List[str] = []
    for index in range(first, last):
        try:
            chunks.append(reader.pages[index].extract_text() or "")
        except Exception:  # noqa: BLE001
            chunks.append("")
    text = "\n\n".join(chunks).strip()
    body = _text(text)
    return {
        "page_count": total,
        "extracted_pages": last - first,
        "start_page": first + 1,
        "text": body["text"],
        "truncated": body["truncated"] or last < total,
        "characters": len(text),
    }


def docx_text_extract(arguments: Dict[str, Any]) -> Dict[str, Any]:
    from docx import Document

    data = _read_path(arguments)
    include_tables = arguments.get("include_tables", True)
    if include_tables not in (True, False):
        raise ValueError("字段 include_tables 必须是布尔值")
    document = Document(io.BytesIO(data))
    paragraphs = [item.text.strip() for item in document.paragraphs if item.text.strip()]
    tables: List[List[List[str]]] = []
    if include_tables:
        for table in document.tables:
            rows = []
            for row in table.rows:
                rows.append([cell.text.strip() for cell in row.cells])
            tables.append(rows)
    text_parts = list(paragraphs)
    for table in tables:
        for row in table:
            text_parts.append(" | ".join(row))
    body = _text("\n".join(text_parts))
    return {
        "text": body["text"],
        "truncated": body["truncated"],
        "paragraph_count": len(paragraphs),
        "table_count": len(tables),
        "tables": tables[:20],
    }


def xlsx_to_csv(arguments: Dict[str, Any]) -> Dict[str, Any]:
    import csv

    from openpyxl import load_workbook

    data = _read_path(arguments)
    max_rows = _int_arg(arguments, "max_rows", 200, 1, 2000)
    sheet_name = arguments.get("sheet")
    if sheet_name is not None and not isinstance(sheet_name, str):
        raise ValueError("字段 sheet 必须是字符串")
    workbook = load_workbook(io.BytesIO(data), read_only=True, data_only=True)
    try:
        if sheet_name:
            if sheet_name not in workbook.sheetnames:
                raise ValueError("工作表不存在: {}".format(sheet_name))
            sheet = workbook[sheet_name]
        else:
            sheet = workbook.worksheets[0]
        buffer = io.StringIO()
        writer = csv.writer(buffer)
        row_count = 0
        truncated = False
        for row in sheet.iter_rows(values_only=True):
            if row_count >= max_rows:
                truncated = True
                break
            writer.writerow(["" if value is None else value for value in row])
            row_count += 1
        title = sheet.title
    finally:
        workbook.close()
    body = _text(buffer.getvalue())
    return {
        "sheet": title,
        "csv": body["text"],
        "rows": row_count,
        "truncated": truncated or body["truncated"],
    }


def markdown_to_html(arguments: Dict[str, Any]) -> Dict[str, Any]:
    import markdown as markdown_lib

    value = arguments.get("markdown")
    if not isinstance(value, str) or not value.strip():
        raise ValueError("markdown 必须是非空字符串")
    if len(value) > MAX_TEXT_CHARS:
        raise ValueError("markdown 超过 {} 字符".format(MAX_TEXT_CHARS))
    html = markdown_lib.markdown(value, extensions=["tables", "fenced_code", "sane_lists"])
    body = _text(html)
    return {"html": body["text"], "truncated": body["truncated"], "length": len(html)}


def html_to_text(arguments: Dict[str, Any]) -> Dict[str, Any]:
    from bs4 import BeautifulSoup

    value = arguments.get("html")
    if not isinstance(value, str) or not value.strip():
        raise ValueError("html 必须是非空字符串")
    if len(value) > MAX_TEXT_CHARS:
        raise ValueError("html 超过 {} 字符".format(MAX_TEXT_CHARS))
    soup = BeautifulSoup(value, "html.parser")
    for tag in soup(["script", "style", "noscript"]):
        tag.decompose()
    title = soup.title.get_text(strip=True) if soup.title else None
    text = re.sub(r"\n{3,}", "\n\n", soup.get_text("\n")).strip()
    links = [
        {"text": anchor.get_text(strip=True), "href": anchor.get("href")}
        for anchor in soup.find_all("a")[:50]
        if anchor.get("href")
    ]
    body = _text(text)
    return {
        "text": body["text"],
        "truncated": body["truncated"],
        "title": title,
        "links": links,
        "characters": len(text),
    }


def pptx_text_extract(arguments: Dict[str, Any]) -> Dict[str, Any]:
    from pptx import Presentation

    data = _read_path(arguments)
    presentation = Presentation(io.BytesIO(data))
    slides = []
    for index, slide in enumerate(presentation.slides, start=1):
        texts = []
        for shape in slide.shapes:
            if getattr(shape, "has_text_frame", False):
                value = shape.text_frame.text.strip()
                if value:
                    texts.append(value)
        slides.append({"index": index, "texts": texts})
    joined = "\n\n".join(
        "第 {} 页\n{}".format(item["index"], "\n".join(item["texts"])) for item in slides if item["texts"]
    )
    body = _text(joined)
    return {
        "slide_count": len(slides),
        "slides": slides,
        "text": body["text"],
        "truncated": body["truncated"],
    }


def _workspace_root(arguments: Dict[str, Any]) -> str:
    root = arguments.get("workspace_root")
    if not isinstance(root, str) or not root:
        raise ValueError("缺少 workspace_root")
    return os.path.abspath(root)


def _ensure_inside(root: str, path: str, label: str) -> str:
    target = os.path.abspath(path)
    if target != root and not target.startswith(root + os.sep):
        raise ValueError("{}超出工作区范围".format(label))
    return target


def _output_path(arguments: Dict[str, Any], key: str = "output_path") -> tuple:
    root = _workspace_root(arguments)
    raw = arguments.get(key)
    if not isinstance(raw, str) or not raw:
        raise ValueError("缺少输出路径 {}".format(key))
    target = _ensure_inside(root, raw, "输出路径")
    parent = os.path.dirname(target)
    if parent:
        os.makedirs(parent, exist_ok=True)
    return root, target


def _relative(root: str, path: str) -> str:
    return os.path.relpath(path, root).replace(os.sep, "/")


def _parse_pages(spec: Any, total: int) -> List[int]:
    if spec is None or str(spec).strip() == "":
        return list(range(total))
    pages: List[int] = []
    for part in re.split(r"[,，\s]+", str(spec).strip()):
        if not part:
            continue
        if "-" in part:
            start_text, end_text = part.split("-", 1)
            if not start_text.isdigit():
                raise ValueError("页码范围格式无效：{}".format(part))
            start = int(start_text)
            end = total if end_text == "" else int(end_text) if end_text.isdigit() else -1
            if start < 1 or end < start or end > total:
                raise ValueError("页码范围超出总页数 {}：{}".format(total, part))
            pages.extend(range(start - 1, end))
        else:
            if not part.isdigit() or int(part) < 1 or int(part) > total:
                raise ValueError("页码超出总页数 {}：{}".format(total, part))
            pages.append(int(part) - 1)
    seen = set()
    unique = []
    for page in pages:
        if page not in seen:
            seen.add(page)
            unique.append(page)
    if not unique:
        raise ValueError("页码列表为空")
    return unique


def pdf_tables_extract(arguments: Dict[str, Any]) -> Dict[str, Any]:
    import pdfplumber

    path = arguments.get("path")
    _read_path(arguments)
    start_page = _int_arg(arguments, "start_page", 1, 1, 5000)
    max_pages = _int_arg(arguments, "max_pages", 20, 1, 500)
    max_tables = _int_arg(arguments, "max_tables", 50, 1, 500)
    tables: List[Dict[str, Any]] = []
    truncated = False
    with pdfplumber.open(path) as pdf:
        total = len(pdf.pages)
        first = min(start_page, total + 1) - 1
        last = min(total, first + max_pages)
        for index in range(first, last):
            if len(tables) >= max_tables:
                truncated = True
                break
            try:
                found = pdf.pages[index].extract_tables() or []
            except Exception:  # noqa: BLE001 - a broken table should not fail the page
                found = []
            for table in found:
                rows = [["" if cell is None else str(cell).strip() for cell in row] for row in table]
                if not any(any(cell for cell in row) for row in rows):
                    continue
                if len(tables) >= max_tables:
                    truncated = True
                    break
                tables.append(
                    {
                        "page": index + 1,
                        "rows": rows,
                        "row_count": len(rows),
                        "column_count": max((len(row) for row in rows), default=0),
                    }
                )
    return {
        "page_count": total,
        "extracted_pages": last - first,
        "table_count": len(tables),
        "tables": tables,
        "truncated": truncated or last < total,
    }


def pdf_render_pages(arguments: Dict[str, Any]) -> Dict[str, Any]:
    import pypdfium2 as pdfium

    path = arguments.get("path")
    _read_path(arguments)
    root = _workspace_root(arguments)
    start_page = _int_arg(arguments, "start_page", 1, 1, 5000)
    max_pages = _int_arg(arguments, "max_pages", 5, 1, 100)
    dpi = _int_arg(arguments, "dpi", 150, 72, 300)
    raw_dir = arguments.get("output_dir")
    if not isinstance(raw_dir, str) or not raw_dir:
        raise ValueError("缺少输出目录 output_dir")
    output_dir = _ensure_inside(root, raw_dir, "输出目录")
    os.makedirs(output_dir, exist_ok=True)
    files: List[str] = []
    document = pdfium.PdfDocument(path)
    try:
        total = len(document)
        first = min(start_page, total + 1) - 1
        last = min(total, first + max_pages)
        scale = dpi / 72.0
        for index in range(first, last):
            image = document[index].render(scale=scale).to_pil()
            target = os.path.join(output_dir, "page-{:03d}.png".format(index + 1))
            image.save(target, format="PNG")
            files.append(_relative(root, target))
            image.close()
    finally:
        document.close()
    return {
        "page_count": total,
        "rendered_pages": len(files),
        "start_page": first + 1,
        "dpi": dpi,
        "output_dir": _relative(root, output_dir),
        "files": files,
        "truncated": last < total,
    }


def pdf_merge(arguments: Dict[str, Any]) -> Dict[str, Any]:
    from pypdf import PdfWriter

    root, output = _output_path(arguments)
    inputs = arguments.get("inputs")
    if not isinstance(inputs, list) or not inputs:
        raise ValueError("inputs 必须是非空数组")
    if len(inputs) > 50:
        raise ValueError("一次最多合并 50 个 PDF")
    writer = PdfWriter()
    total_pages = 0
    try:
        for item in inputs:
            if isinstance(item, str):
                item = {"path": item}
            if not isinstance(item, dict) or not isinstance(item.get("path"), str):
                raise ValueError("inputs 的每一项需要 path")
            from pypdf import PdfReader

            _read_path({"path": item["path"]})
            reader = PdfReader(item["path"])
            pages = _parse_pages(item.get("pages"), len(reader.pages))
            for page_index in pages:
                writer.add_page(reader.pages[page_index])
                total_pages += 1
        writer.write(output)
    finally:
        writer.close()
    return {
        "path": _relative(root, output),
        "inputs": len(inputs),
        "pages": total_pages,
        "bytes": os.path.getsize(output),
    }


def pdf_extract_pages(arguments: Dict[str, Any]) -> Dict[str, Any]:
    from pypdf import PdfReader, PdfWriter

    root, output = _output_path(arguments)
    path = arguments.get("path")
    _read_path(arguments)
    reader = PdfReader(path)
    pages = _parse_pages(arguments.get("pages"), len(reader.pages))
    writer = PdfWriter()
    try:
        for page_index in pages:
            writer.add_page(reader.pages[page_index])
        writer.write(output)
    finally:
        writer.close()
    return {
        "path": _relative(root, output),
        "pages": len(pages),
        "page_count": len(reader.pages),
        "selected": [page + 1 for page in pages],
        "bytes": os.path.getsize(output),
    }


DOCX_PRINT_STYLES = {
    "report": {"accent": "#0f766e", "soft": "#e6f4f1", "ink": "#17212b", "muted": "#64748b", "rule": "#e2e8f0"},
    "academic": {"accent": "#1f4e8c", "soft": "#e8eff9", "ink": "#1a2233", "muted": "#5b6779", "rule": "#d9e2ef"},
    "plain": {"accent": "#222222", "soft": "#f2f2f2", "ink": "#111111", "muted": "#555555", "rule": "#cccccc"},
}


def _docx_print_document(fragment: str, style: str) -> str:
    palette = DOCX_PRINT_STYLES.get(style, DOCX_PRINT_STYLES["report"])
    return """<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>文档</title><style>
* { box-sizing: border-box; }
body { font-family: "Microsoft YaHei", "PingFang SC", "Noto Sans CJK SC", Arial, sans-serif;
       color: %(ink)s; font-size: 11pt; line-height: 1.75; margin: 0; }
h1 { font-size: 20pt; color: %(accent)s; border-bottom: 2px solid %(accent)s; padding-bottom: 6px; margin: 0 0 14px; }
h2 { font-size: 15pt; color: %(accent)s; margin: 20px 0 8px; }
h3 { font-size: 12.5pt; margin: 16px 0 6px; }
h4, h5, h6 { font-size: 11.5pt; margin: 14px 0 6px; }
p { margin: 0 0 8px; }
ul, ol { margin: 0 0 10px; padding-left: 22px; }
li { margin-bottom: 3px; }
table { width: 100%%; border-collapse: collapse; margin: 10px 0 14px; font-size: 10pt; page-break-inside: avoid; }
th { background: %(soft)s; color: %(accent)s; text-align: left; }
th, td { border: 1px solid %(rule)s; padding: 6px 8px; vertical-align: top; }
img { max-width: 100%%; height: auto; display: block; margin: 10px auto; }
blockquote { margin: 10px 0; padding: 6px 12px; border-left: 4px solid %(accent)s; background: %(soft)s; color: %(muted)s; }
code, pre { font-family: Consolas, "Courier New", monospace; font-size: 9.5pt; }
pre { background: #f6f8fa; padding: 10px; border-radius: 4px; white-space: pre-wrap; }
a { color: %(accent)s; text-decoration: none; }
</style></head><body>%(fragment)s</body></html>""" % {**palette, "fragment": fragment}


def docx_to_html(arguments: Dict[str, Any]) -> Dict[str, Any]:
    import mammoth

    data = _read_path(arguments)
    style = str(arguments.get("style") or "report").lower()
    if style not in DOCX_PRINT_STYLES:
        raise ValueError("不支持的样式：{}（可用：report / academic / plain）".format(style))
    output_path = arguments.get("output_path")
    if output_path is not None:
        root = _workspace_root(arguments)
        output_path = _ensure_inside(root, str(output_path), "输出路径")
        if os.path.splitext(output_path)[1].lower() != ".html":
            raise ValueError("输出文件扩展名必须是 .html")
    result = mammoth.convert_to_html(io.BytesIO(data))
    html = result.value or ""
    body = _text(html)
    messages = [str(item.message)[:200] for item in (result.messages or [])[:20]]
    payload: Dict[str, Any] = {
        "html": body["text"],
        "truncated": body["truncated"],
        "characters": len(html),
        "messages": messages,
    }
    if output_path is not None:
        folder = os.path.dirname(output_path)
        if folder:
            os.makedirs(folder, exist_ok=True)
        with open(output_path, "w", encoding="utf-8") as stream:
            stream.write(_docx_print_document(html, style))
        payload["path"] = _relative(root, output_path)
        payload["style"] = style
        payload["document_bytes"] = os.path.getsize(output_path)
    else:
        # Standalone print-ready document string for callers that want to style it themselves.
        payload["document"] = _docx_print_document(html, style)
    return payload


def _add_inline_runs(paragraph, text: str) -> None:
    pattern = re.compile(r"(\*\*[^*]+\*\*|`[^`]+`|\[[^\]]+\]\([^)]+\)|\*[^*\n]+\*)")
    position = 0
    for match in pattern.finditer(text):
        if match.start() > position:
            paragraph.add_run(text[position : match.start()])
        token = match.group(0)
        if token.startswith("**"):
            run = paragraph.add_run(token[2:-2])
            run.bold = True
        elif token.startswith("`"):
            run = paragraph.add_run(token[1:-1])
            run.font.name = "Consolas"
        elif token.startswith("["):
            label = re.match(r"\[([^\]]+)\]", token)
            paragraph.add_run(label.group(1) if label else token)
        else:
            run = paragraph.add_run(token[1:-1])
            run.italic = True
        position = match.end()
    if position < len(text):
        paragraph.add_run(text[position:])


def docx_from_markdown(arguments: Dict[str, Any]) -> Dict[str, Any]:
    from docx import Document
    from docx.shared import Pt

    root, output = _output_path(arguments)
    markdown = arguments.get("markdown")
    if not isinstance(markdown, str) or not markdown.strip():
        raise ValueError("markdown 必须是非空字符串")
    if len(markdown) > MAX_TEXT_CHARS:
        raise ValueError("markdown 超过 {} 字符".format(MAX_TEXT_CHARS))
    lines = markdown.replace("\r\n", "\n").replace("\r", "\n").split("\n")
    document = Document()
    counts = {"paragraphs": 0, "tables": 0, "headings": 0, "list_items": 0}
    index = 0
    while index < len(lines):
        line = lines[index]
        stripped = line.strip()
        if not stripped:
            index += 1
            continue
        fence = re.match(r"^\s*```", line)
        if fence:
            code_lines = []
            index += 1
            while index < len(lines) and not re.match(r"^\s*```\s*$", lines[index]):
                code_lines.append(lines[index])
                index += 1
            index += 1
            for code_line in code_lines:
                paragraph = document.add_paragraph()
                run = paragraph.add_run(code_line)
                run.font.name = "Consolas"
                run.font.size = Pt(9)
            counts["paragraphs"] += 1
            continue
        heading = re.match(r"^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$", line)
        if heading:
            document.add_heading(heading.group(2).strip(), level=len(heading.group(1)))
            counts["headings"] += 1
            index += 1
            continue
        if re.match(r"^\s{0,3}([-*_])(\s*\1){2,}\s*$", line):
            index += 1
            continue
        if "|" in line and index + 1 < len(lines) and re.match(r"^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)+\|?\s*$", lines[index + 1]):
            header = [cell.strip() for cell in line.strip().strip("|").split("|")]
            rows = []
            index += 2
            while index < len(lines) and lines[index].strip() and "|" in lines[index]:
                rows.append([cell.strip() for cell in lines[index].strip().strip("|").split("|")])
                index += 1
            columns = max([len(header)] + [len(row) for row in rows])
            table = document.add_table(rows=1 + len(rows), cols=columns)
            try:
                table.style = "Table Grid"
            except Exception:  # noqa: BLE001
                pass
            for column in range(columns):
                cell = table.cell(0, column)
                cell.text = header[column] if column < len(header) else ""
                for paragraph in cell.paragraphs:
                    for run in paragraph.runs:
                        run.bold = True
            for row_index, row in enumerate(rows, start=1):
                for column in range(columns):
                    table.cell(row_index, column).text = row[column] if column < len(row) else ""
            counts["tables"] += 1
            continue
        bullet = re.match(r"^(\s*)[-*+]\s+(.*)$", line)
        ordered = re.match(r"^(\s*)\d+[.)]\s+(.*)$", line)
        if bullet or ordered:
            match = bullet or ordered
            indent = len(match.group(1).expandtabs(4))
            level = min(2, indent // 2)
            style_name = ("List Bullet" if bullet else "List Number") + ("" if level == 0 else " {}".format(level + 1))
            try:
                paragraph = document.add_paragraph(style=style_name)
            except Exception:  # noqa: BLE001 - template may lack deeper list styles
                paragraph = document.add_paragraph(style="List Bullet" if bullet else "List Number")
            _add_inline_runs(paragraph, match.group(2).strip())
            counts["list_items"] += 1
            index += 1
            continue
        if stripped.startswith(">"):
            quote_lines = []
            while index < len(lines) and lines[index].strip().startswith(">"):
                quote_lines.append(lines[index].strip().lstrip(">").strip())
                index += 1
            try:
                paragraph = document.add_paragraph(style="Intense Quote")
            except Exception:  # noqa: BLE001
                paragraph = document.add_paragraph()
            _add_inline_runs(paragraph, " ".join(part for part in quote_lines if part))
            counts["paragraphs"] += 1
            continue
        paragraph_lines = [stripped]
        index += 1
        while index < len(lines):
            candidate = lines[index]
            if not candidate.strip():
                break
            if re.match(r"^\s*(```|#{1,6}\s|[-*+]\s|\d+[.)]\s|>)", candidate):
                break
            if "|" in candidate and index + 1 < len(lines) and re.match(r"^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)+\|?\s*$", lines[index + 1]):
                break
            paragraph_lines.append(candidate.strip())
            index += 1
        paragraph = document.add_paragraph()
        _add_inline_runs(paragraph, " ".join(paragraph_lines))
        counts["paragraphs"] += 1
    document.save(output)
    return {"path": _relative(root, output), **counts, "bytes": os.path.getsize(output)}


def xlsx_sheets(arguments: Dict[str, Any]) -> Dict[str, Any]:
    from openpyxl import load_workbook

    data = _read_path(arguments)
    workbook = load_workbook(io.BytesIO(data), read_only=True, data_only=True)
    try:
        sheets = []
        for worksheet in workbook.worksheets:
            preview = []
            for row in worksheet.iter_rows(min_row=1, max_row=5, max_col=10, values_only=True):
                preview.append(["" if value is None else str(value) for value in row])
            sheets.append(
                {
                    "name": worksheet.title,
                    "max_row": worksheet.max_row,
                    "max_column": worksheet.max_column,
                    "preview": preview,
                }
            )
        return {"sheet_count": len(sheets), "sheets": sheets}
    finally:
        workbook.close()


def _csv_cell(value: str) -> Any:
    text = value.strip()
    if re.fullmatch(r"[+-]?\d+", text):
        try:
            return int(text)
        except ValueError:
            return value
    if re.fullmatch(r"[+-]?(\d+\.\d*|\.\d+)([eE][+-]?\d+)?", text):
        try:
            return float(text)
        except ValueError:
            return value
    return value


def csv_to_xlsx(arguments: Dict[str, Any]) -> Dict[str, Any]:
    import csv

    from openpyxl import Workbook

    root, output = _output_path(arguments)
    csv_path = arguments.get("csv_path")
    data = _read_path({"path": csv_path})
    text = None
    for encoding in ("utf-8-sig", "gb18030"):
        try:
            text = data.decode(encoding)
            break
        except UnicodeDecodeError:
            continue
    if text is None:
        raise ValueError("无法识别 CSV 文件编码（支持 UTF-8 / GB18030）")
    delimiter = arguments.get("delimiter", ",")
    if not isinstance(delimiter, str) or len(delimiter) != 1:
        raise ValueError("delimiter 必须是单个字符")
    sheet_name = arguments.get("sheet_name") or "Sheet1"
    if not isinstance(sheet_name, str):
        raise ValueError("sheet_name 必须是字符串")
    sheet_name = re.sub(r"[\[\]:*?/\\]", "_", sheet_name).strip() or "Sheet1"
    sheet_name = sheet_name[:31]
    rows = list(csv.reader(io.StringIO(text), delimiter=delimiter))
    if len(rows) > 100_000:
        raise ValueError("CSV 行数超过 100000 行上限")
    workbook = Workbook()
    worksheet = workbook.active
    worksheet.title = sheet_name
    columns = 0
    for row in rows:
        columns = max(columns, len(row))
        worksheet.append([_csv_cell(value) for value in row])
    workbook.save(output)
    return {
        "path": _relative(root, output),
        "sheet": sheet_name,
        "rows": len(rows),
        "columns": columns,
        "bytes": os.path.getsize(output),
    }


def pptx_details_extract(arguments: Dict[str, Any]) -> Dict[str, Any]:
    from pptx import Presentation

    data = _read_path(arguments)
    presentation = Presentation(io.BytesIO(data))
    slides = []
    table_total = 0
    notes_total = 0
    for index, slide in enumerate(presentation.slides, start=1):
        tables = []
        for shape in slide.shapes:
            if getattr(shape, "has_table", False):
                rows = []
                for row in shape.table.rows:
                    rows.append([cell.text.strip() for cell in row.cells])
                tables.append(rows)
        notes = ""
        if slide.has_notes_slide:
            frame = slide.notes_slide.notes_text_frame
            notes = frame.text.strip() if frame is not None else ""
        if notes:
            notes_total += 1
        table_total += len(tables)
        slides.append({"index": index, "tables": tables, "notes": notes})
    return {"slide_count": len(slides), "table_count": table_total, "notes_count": notes_total, "slides": slides}


def pdf_inspect(arguments: Dict[str, Any]) -> Dict[str, Any]:
    from pypdf import PdfReader

    path = arguments.get("path")
    _read_path(arguments)
    reader = PdfReader(path)
    encrypted = bool(reader.is_encrypted)
    if encrypted:
        try:
            reader.decrypt("")
        except Exception:  # noqa: BLE001
            pass
    info = reader.metadata or {}
    metadata = {}
    for key, value in list(info.items())[:30]:
        metadata[str(key).lstrip("/")] = str(value)[:500]

    def collect_outline(items: List[Any], out: List[Dict[str, Any]]) -> None:
        for item in items:
            if len(out) >= 200:
                return
            if isinstance(item, list):
                collect_outline(item, out)
                continue
            try:
                page = reader.get_destination_page_number(item) + 1
            except Exception:  # noqa: BLE001
                page = None
            out.append({"title": str(getattr(item, "title", item))[:200], "page": page})

    outline: List[Dict[str, Any]] = []
    try:
        collect_outline(list(reader.outline or []), outline)
    except Exception:  # noqa: BLE001
        outline = []

    sizes = []
    total = len(reader.pages)
    for index in range(min(total, 5)):
        box = reader.pages[index].mediabox
        sizes.append(
            {
                "page": index + 1,
                "width_pt": round(float(box.width), 2),
                "height_pt": round(float(box.height), 2),
            }
        )
    return {
        "page_count": total,
        "encrypted": encrypted,
        "metadata": metadata,
        "outline_count": len(outline),
        "outline": outline,
        "page_sizes_preview": sizes,
    }


TOOLS = {
    "pdf_text_extract": pdf_text_extract,
    "pdf_inspect": pdf_inspect,
    "pdf_tables_extract": pdf_tables_extract,
    "pdf_render_pages": pdf_render_pages,
    "pdf_merge": pdf_merge,
    "pdf_extract_pages": pdf_extract_pages,
    "docx_text_extract": docx_text_extract,
    "docx_to_html": docx_to_html,
    "docx_from_markdown": docx_from_markdown,
    "xlsx_to_csv": xlsx_to_csv,
    "xlsx_sheets": xlsx_sheets,
    "csv_to_xlsx": csv_to_xlsx,
    "pptx_text_extract": pptx_text_extract,
    "pptx_details_extract": pptx_details_extract,
    "markdown_to_html": markdown_to_html,
    "html_to_text": html_to_text,
}


def run(request: Any) -> Dict[str, Any]:
    if not isinstance(request, dict):
        return _fail("请求必须是 JSON 对象")
    tool = request.get("tool")
    arguments = request.get("arguments") or {}
    if tool not in TOOLS:
        return _fail("未知工具: {}".format(tool))
    if not isinstance(arguments, dict):
        return _fail("arguments 必须是 JSON 对象")
    try:
        return {"status": "completed", "result": TOOLS[tool](arguments)}
    except ImportError as exc:
        return _fail(
            "缺少 Python 依赖 {}；请在文档工具虚拟环境安装 package/extensions/docs/requirements.txt".format(
                exc.name or ""
            )
        )
    except Exception as exc:  # noqa: BLE001 - contract failures are reported as data
        return _fail(str(exc))


def main() -> int:
    for stream in (sys.stdin, sys.stdout):
        reconfigure = getattr(stream, "reconfigure", None)
        if reconfigure is not None:
            reconfigure(encoding="utf-8")
    try:
        request = json.loads(sys.stdin.read() or "{}")
    except ValueError as exc:
        sys.stdout.write(json.dumps(_fail("请求不是合法 JSON: {}".format(exc)), ensure_ascii=False))
        return 0
    sys.stdout.write(json.dumps(run(request), ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
