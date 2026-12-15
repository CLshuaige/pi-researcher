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


TOOLS = {
    "pdf_text_extract": pdf_text_extract,
    "docx_text_extract": docx_text_extract,
    "xlsx_to_csv": xlsx_to_csv,
    "pptx_text_extract": pptx_text_extract,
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
