"""HTML slide deck -> editable PowerPoint (.pptx).

One JSON request on stdin -> one JSON response on stdout:

    {"html_path": "...", "output_path": "...", "workspace_root": "...",
     "theme": "academic", "aspect_ratio": "16:9"}
    {"status": "completed", "result": {...}} | {"status": "failed", "error": "..."}

Design rules live in package/common-skills/slides/SKILL.md. This runner only renders:
it never calls a model, never touches the network and never writes outside the workspace.
"""
from __future__ import annotations

import json
import os
import sys
from html import unescape
from typing import Any, Dict, List, Optional

from bs4 import BeautifulSoup
from PIL import Image
from pptx import Presentation
from pptx.chart.data import CategoryChartData
from pptx.dml.color import RGBColor
from pptx.enum.chart import XL_CHART_TYPE, XL_LEGEND_POSITION
from pptx.enum.shapes import MSO_SHAPE
from pptx.enum.text import MSO_ANCHOR, PP_ALIGN
from pptx.oxml.ns import qn
from pptx.util import Emu, Inches, Pt
from lxml import etree

MAX_HTML_BYTES = 5 * 1024 * 1024
MAX_SLIDES = 80
FONT = "Microsoft YaHei"

THEMES: Dict[str, Dict[str, str]] = {
    "academic": {
        "bg": "FFFFFF", "fg": "1A2233", "muted": "5B6779", "accent": "1F4E8C",
        "soft": "E8EFF9", "rule": "D9E2EF",
    },
    "report": {
        "bg": "FFFFFF", "fg": "17212B", "muted": "64748B", "accent": "0F766E",
        "soft": "E6F4F1", "rule": "E2E8F0",
    },
    "pitch": {
        "bg": "0E1117", "fg": "F2F5F9", "muted": "9AA7B8", "accent": "F5A524",
        "soft": "2A2416", "rule": "273040",
    },
}

LAYOUTS = {"cover", "section", "bullets", "two-column", "chart", "table", "image", "quote", "end"}


def _fail(message: Any) -> Dict[str, Any]:
    return {"status": "failed", "error": str(message)[:800]}


def _inside(root: str, path: str) -> bool:
    root_abs = os.path.abspath(root)
    path_abs = os.path.abspath(path)
    return path_abs == root_abs or path_abs.startswith(root_abs + os.sep)


def _rgb(theme: Dict[str, str], key: str) -> RGBColor:
    return RGBColor.from_string(theme[key])


def _set_run(run, size: int, bold: bool = False, color: RGBColor = None, italic: bool = False) -> None:
    run.font.name = FONT
    run.font.size = Pt(size)
    run.font.bold = bold
    run.font.italic = italic
    if color is not None:
        run.font.color.rgb = color
    rpr = run._r.get_or_add_rPr()
    for tag in ("a:ea", "a:cs"):
        element = rpr.find(qn(tag))
        if element is None:
            element = etree.SubElement(rpr, qn(tag))
        element.set("typeface", FONT)


def _text_frame(shape, paragraphs: List[Dict[str, Any]], align=PP_ALIGN.LEFT, anchor=MSO_ANCHOR.TOP) -> None:
    frame = shape.text_frame
    frame.word_wrap = True
    frame.vertical_anchor = anchor
    frame.margin_left = 0
    frame.margin_right = 0
    frame.margin_top = 0
    frame.margin_bottom = 0
    first = True
    for item in paragraphs:
        paragraph = frame.paragraphs[0] if first else frame.add_paragraph()
        first = False
        paragraph.alignment = item.get("align", align)
        paragraph.space_after = Pt(item.get("space_after", 6))
        paragraph.line_spacing = item.get("line_spacing", 1.15)
        if item.get("level"):
            paragraph.level = item["level"]
        if item.get("bullet"):
            ppr = paragraph._p.get_or_add_pPr()
            ppr.set("marL", str(Emu(Inches(0.28)).emu if not item.get("level") else Emu(Inches(0.56)).emu))
            ppr.set("indent", str(-Emu(Inches(0.28)).emu))
            bu = etree.SubElement(ppr, qn("a:buChar"))
            bu.set("char", item.get("bullet_char", "•"))
            if item.get("level"):
                bu_font = etree.SubElement(ppr, qn("a:buFont"))
                bu_font.set("typeface", "Arial")
        run = paragraph.add_run()
        run.text = item["text"]
        _set_run(
            run,
            item.get("size", 20),
            bold=item.get("bold", False),
            color=item.get("color"),
            italic=item.get("italic", False),
        )


def _add_textbox(slide, left, top, width, height, paragraphs, align=PP_ALIGN.LEFT, anchor=MSO_ANCHOR.TOP):
    shape = slide.shapes.add_textbox(left, top, width, height)
    _text_frame(shape, paragraphs, align=align, anchor=anchor)
    return shape


def _fill_background(slide, color: RGBColor) -> None:
    background = slide.background
    background.fill.solid()
    background.fill.fore_color.rgb = color


def _add_rect(slide, left, top, width, height, color: RGBColor, shape=MSO_SHAPE.RECTANGLE):
    item = slide.shapes.add_shape(shape, left, top, width, height)
    item.fill.solid()
    item.fill.fore_color.rgb = color
    item.line.fill.background()
    item.shadow.inherit = False
    return item


def _footer(slide, text: str, theme: Dict[str, str], width) -> None:
    if not text:
        return
    height = Inches(7.5) - Inches(0.62)
    rule = _add_rect(slide, Inches(0.62), height - Inches(0.08), width - Inches(1.24), Emu(9525), _rgb(theme, "rule"))
    rule.name = "footer-rule"
    _add_textbox(
        slide,
        Inches(0.62),
        height,
        width - Inches(1.24),
        Inches(0.42),
        [{"text": text, "size": 10, "color": _rgb(theme, "muted")}],
    )


def _title(slide, text: str, theme: Dict[str, str], size: int = 30, top=Inches(0.62), width=None) -> int:
    width = width or Inches(12.09)
    _add_textbox(
        slide,
        Inches(0.62),
        top,
        width,
        Inches(1.9),
        [{"text": text, "size": size, "bold": True, "color": _rgb(theme, "fg"), "line_spacing": 1.1}],
    )
    return int(top + Inches(1.05))


def _fit_size(blocks: List[str], width_in: float, height_in: float, sizes=(22, 20, 18, 16, 14, 12)) -> int:
    for size in sizes:
        chars_per_line = max(8, int(width_in * 72 / (size * 0.62)))
        lines = sum(max(1, -(-len(text) // chars_per_line)) for text in blocks) + len(blocks)
        if lines * size * 1.25 / 72 <= height_in:
            return size
    return sizes[-1]


def _bullet_items(soup_section) -> List[Dict[str, Any]]:
    items: List[Dict[str, Any]] = []
    for ul in soup_section.find_all("ul", recursive=True):
        for li in ul.find_all("li", recursive=False):
            text = " ".join(li.get_text(" ", strip=True).split())
            if not text:
                continue
            items.append({"text": text, "bullet": True, "bullet_char": "•"})
            for nested in li.find_all("ul", recursive=False):
                for sub in nested.find_all("li", recursive=False):
                    sub_text = " ".join(sub.get_text(" ", strip=True).split())
                    if sub_text:
                        items.append(
                            {"text": sub_text, "bullet": True, "bullet_char": "–", "level": 1}
                        )
    return items


def _section_text(soup_section) -> str:
    paragraph_texts = []
    for p in soup_section.find_all("p", recursive=True):
        classes = p.get("class") or []
        if "subtitle" in classes:
            continue
        text = " ".join(p.get_text(" ", strip=True).split())
        if text:
            paragraph_texts.append(text)
    return "\n".join(paragraph_texts)


def _chart_data(soup_section) -> Optional[Dict[str, Any]]:
    holder = soup_section.find(attrs={"data-chart": True})
    if not holder:
        return None
    try:
        return json.loads(unescape(holder["data-chart"]))
    except (ValueError, TypeError) as exc:
        raise ValueError("data-chart 不是合法 JSON：{}".format(exc)) from exc


def _render_chart(slide, data: Dict[str, Any], theme: Dict[str, str], left, top, width, height) -> None:
    chart_type = str(data.get("type", "bar")).lower()
    labels = [str(label) for label in data.get("labels", [])]
    values = data.get("values", [])
    if not labels or not values:
        raise ValueError("图表需要 labels 与 values")
    chart_data = CategoryChartData()
    chart_data.categories = labels
    if data.get("series"):
        for series in data["series"]:
            chart_data.add_series(str(series.get("name", "系列")), series.get("values", []))
    else:
        chart_data.add_series(str(data.get("title", "数值")), values)
    kind = {
        "bar": XL_CHART_TYPE.COLUMN_CLUSTERED,
        "line": XL_CHART_TYPE.LINE_MARKERS,
        "pie": XL_CHART_TYPE.PIE,
    }.get(chart_type, XL_CHART_TYPE.COLUMN_CLUSTERED)
    frame = slide.shapes.add_chart(kind, left, top, width, height, chart_data)
    chart = frame.chart
    chart.has_title = bool(data.get("title"))
    if chart.has_title:
        chart.chart_title.text_frame.text = str(data["title"])
        for run in chart.chart_title.text_frame.paragraphs[0].runs:
            _set_run(run, 14, bold=True, color=_rgb(theme, "fg"))
    chart.has_legend = len(chart.series) > 1 or chart_type == "pie"
    if chart.has_legend:
        chart.legend.position = XL_LEGEND_POSITION.BOTTOM
        chart.legend.include_in_layout = False
        chart.font.size = Pt(11)
        chart.font.name = FONT


def _render_table(slide, soup_section, theme: Dict[str, str], left, top, width, max_height) -> None:
    table_tag = soup_section.find("table")
    if not table_tag:
        raise ValueError("table 版式缺少 <table>")
    rows = []
    for tr in table_tag.find_all("tr"):
        cells = [" ".join(cell.get_text(" ", strip=True).split()) for cell in tr.find_all(["th", "td"])]
        if cells:
            rows.append(cells)
    if not rows:
        raise ValueError("表格为空")
    columns = max(len(row) for row in rows)
    rows = [row + [""] * (columns - len(row)) for row in rows]
    rows = rows[:12]
    row_height = Emu(int(min(Inches(0.4), max_height / max(1, len(rows)))))
    shape = slide.shapes.add_table(len(rows), columns, left, top, width, row_height * len(rows))
    table = shape.table
    size = 13 if len(rows) <= 8 else 11
    for r, row in enumerate(rows):
        for c, value in enumerate(row):
            cell = table.cell(r, c)
            cell.text = ""
            paragraph = cell.text_frame.paragraphs[0]
            run = paragraph.add_run()
            run.text = value
            _set_run(run, size, bold=(r == 0), color=_rgb(theme, "fg" if r else "accent"))
            cell.margin_left = Inches(0.08)
            cell.margin_right = Inches(0.06)
            cell.margin_top = Inches(0.03)
            cell.margin_bottom = Inches(0.03)
            cell.fill.solid()
            cell.fill.fore_color.rgb = _rgb(theme, "soft") if r == 0 else _rgb(theme, "bg")
            if r == 0:
                cell.vertical_anchor = MSO_ANCHOR.MIDDLE


def _render_image(slide, path: str, theme: Dict[str, str], left, top, width, height) -> None:
    with Image.open(path) as image:
        img_w, img_h = image.size
    scale = min(width / img_w, height / img_h)
    draw_w = int(img_w * scale)
    draw_h = int(img_h * scale)
    draw_left = int(left + (width - draw_w) / 2)
    draw_top = int(top + (height - draw_h) / 2)
    slide.shapes.add_picture(path, Emu(draw_left), Emu(draw_top), Emu(draw_w), Emu(draw_h))


def _slide_layout(section, index: int) -> str:
    declared = (section.get("data-layout") or "").strip().lower()
    if declared in LAYOUTS:
        return declared
    if section.find(attrs={"data-chart": True}):
        return "chart"
    if section.find("table"):
        return "table"
    if section.find("blockquote"):
        return "quote"
    if section.find("img") and not section.find("li"):
        return "image"
    has_title = section.find(["h1", "h2"]) is not None
    has_list = section.find("ul") is not None
    if index == 0 and has_title and not has_list and len(section.get_text(strip=True)) < 140:
        return "cover"
    if has_list:
        return "bullets"
    return "section"


def build(html_path: str, output_path: str, workspace_root: str, theme_name: str, ratio: str) -> Dict[str, Any]:
    if not _inside(workspace_root, html_path):
        raise ValueError("HTML 文件必须位于工作区内")
    if not os.path.isfile(html_path):
        raise ValueError("HTML 文件不存在：{}".format(os.path.basename(html_path)))
    if os.path.getsize(html_path) > MAX_HTML_BYTES:
        raise ValueError("HTML 超过 5 MB 上限")
    if not _inside(workspace_root, output_path):
        raise ValueError("输出文件必须位于工作区内")

    theme = THEMES.get(theme_name, THEMES["academic"])
    with open(html_path, "r", encoding="utf-8", errors="replace") as stream:
        soup = BeautifulSoup(stream.read(), "html.parser")
    sections = soup.select("section.slide, div.slide")
    if not sections:
        raise ValueError("没有找到幻灯片：需要 <section class=\"slide\"> 或 <div class=\"slide\">")
    if len(sections) > MAX_SLIDES:
        raise ValueError("幻灯片数量超过 {} 页上限".format(MAX_SLIDES))

    presentation = Presentation()
    presentation.slide_width = Inches(13.333 if ratio != "4:3" else 10)
    presentation.slide_height = Inches(7.5)
    width = presentation.slide_width
    content_left = Inches(0.62)
    content_width = Inches(12.09) if ratio != "4:3" else Inches(8.76)

    layouts: Dict[str, int] = {}
    for index, section in enumerate(sections):
        kind = _slide_layout(section, index)
        layouts[kind] = layouts.get(kind, 0) + 1
        slide = presentation.slides.add_slide(presentation.slide_layouts[6])
        _fill_background(slide, _rgb(theme, "bg"))
        footer_tag = section.find("footer")
        footer_text = " ".join(footer_tag.get_text(" ", strip=True).split()) if footer_tag else ""
        heading = section.find("h1") or section.find("h2")
        title_text = " ".join(heading.get_text(" ", strip=True).split()) if heading else ""
        subtitle_tag = section.find("p", class_="subtitle") or section.find("h2")
        subtitle = " ".join(subtitle_tag.get_text(" ", strip=True).split()) if subtitle_tag and subtitle_tag is not heading else ""
        body = _section_text(section)

        if kind == "cover":
            _add_rect(slide, Inches(0.62), Inches(5.55), Inches(1.4), Inches(0.09), _rgb(theme, "accent"))
            _add_textbox(
                slide,
                content_left,
                Inches(2.0),
                content_width,
                Inches(2.6),
                [{"text": title_text or "演示文稿", "size": 46, "bold": True, "color": _rgb(theme, "fg"), "line_spacing": 1.1}],
            )
            details = [subtitle] if subtitle else []
            if details:
                _add_textbox(
                    slide,
                    content_left,
                    Inches(4.55),
                    content_width,
                    Inches(0.8),
                    [{"text": details[0], "size": 20, "color": _rgb(theme, "muted")}],
                )
        elif kind == "section":
            _add_rect(slide, Inches(0.62), Inches(2.55), Inches(0.12), Inches(1.55), _rgb(theme, "accent"))
            _add_textbox(
                slide,
                Inches(0.95),
                Inches(2.45),
                content_width - Inches(0.33),
                Inches(1.9),
                [{"text": title_text or body[:60], "size": 38, "bold": True, "color": _rgb(theme, "fg")}],
            )
        elif kind == "bullets":
            top = _title(slide, title_text, theme, size=30)
            items = _bullet_items(section)
            if not items and body:
                items = [{"text": line, "bullet": True} for line in body.split("\n") if line]
            size = _fit_size([item["text"] for item in items], 11.8, 4.6)
            for item in items:
                item["size"] = size
                item["color"] = _rgb(theme, "fg" if not item.get("level") else "muted")
            _add_textbox(slide, content_left, Emu(top), content_width, Inches(5.2), items)
        elif kind == "two-column":
            top = _title(slide, title_text, theme, size=28)
            columns = section.select(".col, .column")
            if len(columns) < 2:
                raise ValueError("two-column 版式需要两个 .col 或 .column 元素")
            half = Emu(int(content_width * 0.47))
            gap = Emu(int(content_width * 0.06))
            for column_index, column in enumerate(columns[:2]):
                column_title = column.find(["h2", "h3"])
                paragraphs = []
                if column_title:
                    paragraphs.append({"text": " ".join(column_title.get_text(" ", strip=True).split()), "size": 20, "bold": True, "color": _rgb(theme, "accent")})
                for item in _bullet_items(column) or [{"text": line, "bullet": True} for line in _section_text(column).split("\n") if line]:
                    item["size"] = 16
                    item["color"] = _rgb(theme, "fg")
                    paragraphs.append(item)
                _add_textbox(slide, Emu(int(content_left + column_index * (half + gap))), Emu(top), half, Inches(4.9), paragraphs)
        elif kind == "chart":
            data = _chart_data(section)
            if not data:
                raise ValueError("chart 版式缺少 data-chart")
            top = _title(slide, title_text, theme, size=28)
            _render_chart(slide, data, theme, content_left, Emu(top), content_width, Inches(4.8))
            if body:
                _add_textbox(slide, content_left, Inches(6.35), content_width, Inches(0.5), [{"text": body.split("\n")[0], "size": 14, "color": _rgb(theme, "muted")}])
        elif kind == "table":
            top = _title(slide, title_text, theme, size=28)
            _render_table(slide, section, theme, content_left, Emu(top), content_width, Inches(4.9))
        elif kind == "image":
            top = _title(slide, title_text, theme, size=28)
            image_tag = section.find("img")
            source = image_tag.get("src", "") if image_tag else ""
            if not source:
                raise ValueError("image 版式缺少 <img src>")
            image_path = os.path.abspath(os.path.join(os.path.dirname(html_path), source))
            if not _inside(workspace_root, image_path):
                raise ValueError("图片超出工作区范围：{}".format(source))
            if not os.path.isfile(image_path):
                raise ValueError("图片不存在：{}".format(source))
            caption = section.find("figcaption")
            height = Inches(4.75) if not caption else Inches(4.35)
            _render_image(slide, image_path, theme, content_left, Emu(top), content_width, height)
            if caption:
                _add_textbox(slide, content_left, Inches(6.35), content_width, Inches(0.4), [{"text": " ".join(caption.get_text(" ", strip=True).split()), "size": 12, "color": _rgb(theme, "muted")}])
        elif kind == "quote":
            quote = section.find("blockquote")
            text = " ".join(quote.get_text(" ", strip=True).split()) if quote else body
            _add_textbox(
                slide,
                Inches(0.9),
                Inches(2.2),
                content_width - Inches(0.56),
                Inches(2.6),
                [{"text": text, "size": 26, "italic": True, "color": _rgb(theme, "fg"), "line_spacing": 1.3}],
            )
            _add_rect(slide, Inches(0.62), Inches(2.2), Inches(0.08), Inches(2.2), _rgb(theme, "accent"))
        else:  # end
            _add_textbox(
                slide,
                content_left,
                Inches(2.4),
                content_width,
                Inches(1.6),
                [{"text": title_text or "谢谢", "size": 48, "bold": True, "color": _rgb(theme, "fg"), "align": PP_ALIGN.CENTER}],
            )
            if subtitle or body:
                _add_textbox(
                    slide,
                    content_left,
                    Inches(4.1),
                    content_width,
                    Inches(0.8),
                    [{"text": subtitle or body.split("\n")[0], "size": 20, "color": _rgb(theme, "muted"), "align": PP_ALIGN.CENTER}],
                )

        _footer(slide, footer_text, theme, width)

    folder = os.path.dirname(output_path)
    if folder:
        os.makedirs(folder, exist_ok=True)
    presentation.save(output_path)
    return {
        "pptx": output_path,
        "slides": len(sections),
        "theme": theme_name if theme_name in THEMES else "academic",
        "aspect_ratio": "4:3" if ratio == "4:3" else "16:9",
        "bytes": os.path.getsize(output_path),
        "layouts": layouts,
    }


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
        html_path = request.get("html_path")
        output_path = request.get("output_path")
        workspace_root = request.get("workspace_root")
        if not all(isinstance(value, str) and value for value in (html_path, output_path, workspace_root)):
            raise ValueError("缺少 html_path / output_path / workspace_root")
        theme = str(request.get("theme") or "academic").lower()
        ratio = str(request.get("aspect_ratio") or "16:9")
        result = build(html_path, output_path, workspace_root, theme, ratio)
        sys.stdout.write(json.dumps({"status": "completed", "result": result}, ensure_ascii=False))
    except Exception as exc:  # noqa: BLE001 - contract failures are reported as data
        sys.stdout.write(json.dumps(_fail(exc), ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
