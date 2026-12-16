"""Any supported document -> Markdown via Microsoft MarkItDown (MIT)."""
from __future__ import annotations

import json
import os
import sys
from typing import Any, Dict

MAX_FILE_BYTES = 50 * 1024 * 1024
MAX_TEXT_CHARS = 200_000


def _fail(message: Any) -> Dict[str, Any]:
    return {"status": "failed", "error": str(message)[:800]}


def doc_to_markdown(arguments: Dict[str, Any]) -> Dict[str, Any]:
    from markitdown import MarkItDown

    path = arguments.get("path")
    if not isinstance(path, str) or not path:
        raise ValueError("缺少文件路径")
    if not os.path.isfile(path):
        raise ValueError("文件不存在：{}".format(os.path.basename(path)))
    if os.path.getsize(path) > MAX_FILE_BYTES:
        raise ValueError("文件超过 {} MB 上限".format(MAX_FILE_BYTES // (1024 * 1024)))
    result = MarkItDown().convert(path)
    text = getattr(result, "text_content", "") or ""
    truncated = len(text) > MAX_TEXT_CHARS
    title = getattr(result, "title", None)
    return {
        "markdown": text[:MAX_TEXT_CHARS],
        "truncated": truncated,
        "characters": len(text),
        "title": title if isinstance(title, str) else None,
    }


TOOLS = {"doc_to_markdown": doc_to_markdown}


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
