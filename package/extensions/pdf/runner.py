"""Render an HTML file inside the workspace to PDF with headless Chromium (Playwright).

Full modern CSS is supported (flex/grid, web fonts, backgrounds, @page rules), so reports and
slide decks designed in HTML export faithfully. No model calls; no network access of its own
(only local file:// loading).
"""
from __future__ import annotations

import io
import json
import os
import sys
from pathlib import Path
from typing import Any, Dict

PAGE_SIZES = {"A4", "A3", "A5", "Letter", "Legal", "Tabloid"}
MAX_HTML_BYTES = 10 * 1024 * 1024


def _fail(message: Any) -> Dict[str, Any]:
    return {"status": "failed", "error": str(message)[:800]}


def _inside(root: str, path: str) -> bool:
    target = os.path.abspath(path)
    base = os.path.abspath(root)
    return target == base or target.startswith(base + os.sep)


def html_to_pdf(arguments: Dict[str, Any]) -> Dict[str, Any]:
    html_path = arguments.get("html_path")
    output_path = arguments.get("output_path")
    workspace_root = arguments.get("workspace_root")
    if not all(isinstance(value, str) and value for value in (html_path, output_path, workspace_root)):
        raise ValueError("缺少 html_path / output_path / workspace_root")
    if not _inside(workspace_root, html_path) or not os.path.isfile(html_path):
        raise ValueError("HTML 文件必须位于工作区内且存在")
    if os.path.getsize(html_path) > MAX_HTML_BYTES:
        raise ValueError("HTML 超过 10 MB 上限")
    if not _inside(workspace_root, output_path):
        raise ValueError("输出文件必须位于工作区内")
    page_size = str(arguments.get("page_size") or "A4")
    if page_size not in PAGE_SIZES:
        raise ValueError("不支持的纸张：{}".format(page_size))
    landscape = bool(arguments.get("landscape", False))
    print_background = bool(arguments.get("print_background", True))
    margin_mm = arguments.get("margin_mm", 12)
    if not isinstance(margin_mm, (int, float)) or margin_mm < 0 or margin_mm > 50:
        raise ValueError("margin_mm 必须在 0..50 之间")

    from playwright.sync_api import sync_playwright

    folder = os.path.dirname(output_path)
    if folder:
        os.makedirs(folder, exist_ok=True)
    margin = "{}mm".format(float(margin_mm))
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(args=["--no-sandbox"])
        try:
            page = browser.new_page()
            page.goto(Path(html_path).resolve().as_uri(), wait_until="load")
            page.evaluate(
                "() => (document.fonts && document.fonts.ready ? document.fonts.ready.then(() => true) : true)"
            )
            page.pdf(
                path=output_path,
                format=page_size,
                landscape=landscape,
                print_background=print_background,
                prefer_css_page_size=True,
                margin={"top": margin, "right": margin, "bottom": margin, "left": margin},
            )
        finally:
            browser.close()
    return {
        "path": os.path.relpath(output_path, workspace_root).replace(os.sep, "/"),
        "bytes": os.path.getsize(output_path),
        "page_size": page_size,
        "landscape": landscape,
        "print_background": print_background,
    }


PRINT_STYLES: Dict[str, Dict[str, str]] = {
    "report": {"accent": "#0f766e", "soft": "#e6f4f1", "ink": "#17212b", "muted": "#64748b", "rule": "#e2e8f0"},
    "academic": {"accent": "#1f4e8c", "soft": "#e8eff9", "ink": "#1a2233", "muted": "#5b6779", "rule": "#d9e2ef"},
    "plain": {"accent": "#222222", "soft": "#f2f2f2", "ink": "#111111", "muted": "#555555", "rule": "#cccccc"},
}


def _docx_document(fragment: str, style: str = "report") -> str:
    palette = PRINT_STYLES.get(style, PRINT_STYLES["report"])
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


def docx_to_pdf(arguments: Dict[str, Any]) -> Dict[str, Any]:
    """Word (.docx) -> HTML (mammoth, keeps headings/lists/tables/images) -> PDF (Chromium)."""
    import mammoth
    from playwright.sync_api import sync_playwright

    path = arguments.get("path")
    output_path = arguments.get("output_path")
    workspace_root = arguments.get("workspace_root")
    if not all(isinstance(value, str) and value for value in (path, output_path, workspace_root)):
        raise ValueError("缺少 path / output_path / workspace_root")
    if not _inside(workspace_root, path) or not os.path.isfile(path):
        raise ValueError("Word 文件必须位于工作区内且存在")
    if os.path.splitext(path)[1].lower() != ".docx":
        raise ValueError("docx_to_pdf 需要 .docx 文件")
    if os.path.getsize(path) > 50 * 1024 * 1024:
        raise ValueError("文件超过 50 MB 上限")
    if not _inside(workspace_root, output_path):
        raise ValueError("输出文件必须位于工作区内")
    style = str(arguments.get("style") or "report").lower()
    if style not in PRINT_STYLES:
        raise ValueError("不支持的样式：{}（可用：{}）".format(style, " / ".join(PRINT_STYLES)))
    page_size = str(arguments.get("page_size") or "A4")
    if page_size not in PAGE_SIZES:
        raise ValueError("不支持的纸张：{}".format(page_size))
    margin_mm = arguments.get("margin_mm", 16)
    if not isinstance(margin_mm, (int, float)) or margin_mm < 0 or margin_mm > 50:
        raise ValueError("margin_mm 必须在 0..50 之间")

    with open(path, "rb") as stream:
        result = mammoth.convert_to_html(io.BytesIO(stream.read()))
    fragment = result.value or ""
    if not fragment.strip():
        raise ValueError("Word 文档没有可转换的内容")
    html = _docx_document(fragment, style)

    folder = os.path.dirname(output_path)
    if folder:
        os.makedirs(folder, exist_ok=True)
    margin = "{}mm".format(float(margin_mm))
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(args=["--no-sandbox"])
        try:
            page = browser.new_page()
            page.set_content(html, wait_until="load")
            page.evaluate(
                "() => (document.fonts && document.fonts.ready ? document.fonts.ready.then(() => true) : true)"
            )
            page.pdf(
                path=output_path,
                format=page_size,
                print_background=True,
                prefer_css_page_size=False,
                margin={"top": margin, "right": margin, "bottom": margin, "left": margin},
            )
        finally:
            browser.close()
    return {
        "path": os.path.relpath(output_path, workspace_root).replace(os.sep, "/"),
        "bytes": os.path.getsize(output_path),
        "style": style,
        "page_size": page_size,
        "warnings": len(result.messages or []),
    }


TOOLS = {"html_to_pdf": html_to_pdf, "docx_to_pdf": docx_to_pdf}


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
    try:
        tool = request.get("tool")
        arguments = request.get("arguments") or {}
        if tool not in TOOLS:
            raise ValueError("未知工具: {}".format(tool))
        if not isinstance(arguments, dict):
            raise ValueError("arguments 必须是 JSON 对象")
        sys.stdout.write(json.dumps({"status": "completed", "result": TOOLS[tool](arguments)}, ensure_ascii=False))
    except Exception as exc:  # noqa: BLE001
        sys.stdout.write(json.dumps(_fail(exc), ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
