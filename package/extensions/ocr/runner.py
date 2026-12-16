"""OCR for images and scanned PDF pages using RapidOCR (onnxruntime, CPU, Chinese + English).

Tools:
- image_ocr: {"path": "inputs/scan.png"} -> recognized text lines with confidence
- pdf_ocr_text: {"path": "paper.pdf", "start_page": 1, "max_pages": 3} -> per-page text

Pure local inference, no network calls at run time.
"""
from __future__ import annotations

import json
import os
import sys
from typing import Any, Dict, List

MAX_IMAGE_BYTES = 20 * 1024 * 1024
MAX_TEXT_CHARS = 200_000
MAX_LINES = 500
IMAGE_EXTENSIONS = {".png", ".jpg", ".jpeg", ".bmp", ".webp", ".tif", ".tiff"}

_ENGINE = None


def _fail(message: Any) -> Dict[str, Any]:
    return {"status": "failed", "error": str(message)[:800]}


def _get_engine():
    global _ENGINE
    if _ENGINE is None:
        from rapidocr import RapidOCR

        _ENGINE = RapidOCR()
    return _ENGINE


def _run_ocr(image: Any) -> List[Dict[str, Any]]:
    engine = _get_engine()
    result = engine(image)
    if isinstance(result, tuple):  # legacy (list, elapse) shape
        items = result[0] or []
        pairs = [(item[1], item[2]) for item in items if isinstance(item, (list, tuple)) and len(item) >= 3]
    else:
        txts = getattr(result, "txts", None)
        scores = getattr(result, "scores", None)
        if txts is None:
            pairs = []
        else:
            pairs = [(text, score) for text, score in zip(txts, list(scores) if scores is not None else [None] * len(txts))]
    lines: List[Dict[str, Any]] = []
    for text, score in pairs:
        value = str(text).strip()
        if not value:
            continue
        lines.append(
            {
                "text": value,
                "confidence": round(float(score), 4) if score is not None else None,
            }
        )
    return lines


def _int_arg(arguments: Dict[str, Any], name: str, default: int, low: int, high: int) -> int:
    value = arguments.get(name, default)
    if isinstance(value, bool) or not isinstance(value, int):
        raise ValueError("字段 {} 必须是整数".format(name))
    if value < low or value > high:
        raise ValueError("字段 {} 必须在 {}..{} 之间".format(name, low, high))
    return value


def image_ocr(arguments: Dict[str, Any]) -> Dict[str, Any]:
    path = arguments.get("path")
    if not isinstance(path, str) or not path:
        raise ValueError("缺少图片路径")
    if not os.path.isfile(path):
        raise ValueError("图片不存在：{}".format(os.path.basename(path)))
    if os.path.splitext(path)[1].lower() not in IMAGE_EXTENSIONS:
        raise ValueError("不支持的图片格式：{}".format(os.path.splitext(path)[1] or "无扩展名"))
    if os.path.getsize(path) > MAX_IMAGE_BYTES:
        raise ValueError("图片超过 {} MB 上限".format(MAX_IMAGE_BYTES // (1024 * 1024)))
    lines = _run_ocr(path)
    text = "\n".join(item["text"] for item in lines)
    truncated = len(text) > MAX_TEXT_CHARS
    return {
        "text": text[:MAX_TEXT_CHARS],
        "lines": lines[:MAX_LINES],
        "line_count": len(lines),
        "characters": len(text),
        "lines_truncated": len(lines) > MAX_LINES,
        "truncated": truncated,
    }


def pdf_ocr_text(arguments: Dict[str, Any]) -> Dict[str, Any]:
    import numpy as np
    import pypdfium2 as pdfium
    from PIL import Image

    path = arguments.get("path")
    if not isinstance(path, str) or not path:
        raise ValueError("缺少 PDF 路径")
    if not os.path.isfile(path):
        raise ValueError("PDF 不存在：{}".format(os.path.basename(path)))
    start_page = _int_arg(arguments, "start_page", 1, 1, 5000)
    max_pages = _int_arg(arguments, "max_pages", 3, 1, 20)
    document = pdfium.PdfDocument(path)
    pages: List[Dict[str, Any]] = []
    chunks: List[str] = []
    try:
        total = len(document)
        first = min(start_page, total + 1) - 1
        last = min(total, first + max_pages)
        for index in range(first, last):
            image = document[index].render(scale=2.0).to_pil().convert("RGB")
            array = np.ascontiguousarray(np.array(image)[:, :, ::-1])  # RGB -> BGR for RapidOCR
            image.close()
            lines = _run_ocr(array)
            text = "\n".join(item["text"] for item in lines)
            pages.append({"page": index + 1, "text": text, "line_count": len(lines)})
            if text:
                chunks.append("第 {} 页\n{}".format(index + 1, text))
    finally:
        document.close()
    joined = "\n\n".join(chunks)
    truncated = len(joined) > MAX_TEXT_CHARS
    return {
        "page_count": total,
        "extracted_pages": len(pages),
        "start_page": first + 1,
        "pages": pages,
        "text": joined[:MAX_TEXT_CHARS],
        "truncated": truncated or last < total,
    }


TOOLS = {"image_ocr": image_ocr, "pdf_ocr_text": pdf_ocr_text}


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
