---
name: slides
description: 设计和导出漂亮的演示文稿（PPT）。用叙事与版式规范把研究结果、方案或汇报整理成单文件 HTML 幻灯片，再用 pptx_export 工具导出为可编辑的 PPTX。适用于学术答辩、工作汇报、项目路演和教学讲解。
---

# 演示文稿设计与导出

目标：**一页一个结论，讲清楚一件事**，并导出为可编辑的 PowerPoint 文件。

## 工作流程

1. **先定叙事**：明确听众、场景、时长与结论。默认 8–12 页：封面 → 目录/结论先行 → 3–6 个论据页 → 总结与下一步。
2. **写单文件 HTML**：所有样式内联或写在 `<style>` 中，不引用外部 CDN；每页一个 `<section class="slide" data-layout="...">`。
3. **桌面自查**：用浏览器打开 HTML 检查文字不溢出、图不模糊、字号一致（标题 ≥ 28pt、正文 ≥ 16pt 视觉等效）。
4. **导出**：调用工具 `pptx_export`，参数 `htmlPath` 指向工作区内的 HTML，选择 `theme`（与 HTML 中 `data-theme` 保持一致）和 `aspectRatio`。
5. **交付**：在回复中给出 HTML 与 PPTX 的相对路径、页数、以及需要人工确认的地方（数据口径、图片版权）。

## 版式契约（工具据此解析）

```html
<section class="slide" data-layout="cover" data-theme="academic">
  <h1>主标题</h1>
  <p class="subtitle">副标题 / 作者 / 日期</p>
</section>

<section class="slide" data-layout="bullets">
  <h1>标题就是这一页的结论</h1>
  <ul><li>要点一</li><li>要点二</li></ul>
  <footer>来源：……</footer>
</section>

<section class="slide" data-layout="chart">
  <h1>指标随迭代收敛</h1>
  <div data-chart='{"type":"line","labels":["1","2","3"],"values":[0.62,0.78,0.86],"title":"准确率"}'></div>
</section>

<section class="slide" data-layout="table">…<table>…</table>…</section>
<section class="slide" data-layout="image">…<img src="figures/result.png">…</section>
<section class="slide" data-layout="quote"><blockquote>…</blockquote></section>
<section class="slide" data-layout="end"><h1>谢谢</h1></section>
```

- `data-layout` 可选：`cover` / `section` / `bullets` / `two-column` / `chart` / `table` / `image` / `quote` / `end`；不写则自动推断。
- `data-theme` 可选：`academic` / `report` / `pitch`，要与工具参数一致。
- 图片路径相对 HTML 文件，必须在工作区内；图表用 `data-chart` JSON（`bar`/`line`/`pie`），不要截图贴图。
- 引用、数据口径放在 `<footer>`，不要塞进正文。

## 设计规则

- 标题写结论，不写主题词（“温度升高使误差增长 3 倍”，而不是“误差分析”）。
- 一页最多 5 条要点，每条不超过两行；超过就拆页。
- 数据优先用图：比较用柱状、趋势用折线、构成用饼图；图不超过 3 组系列。
- 颜色只用一个主色 + 一个强调色；正文与背景对比度要够。
- 每页留白 ≥ 8%；同一份文稿字号层级不超过 3 级。
- 中英文混排统一字体（默认微软雅黑 / Arial），不要每页换字体。

## 自检清单（导出前）

- [ ] 每页标题都表达结论，而不是章节名
- [ ] 没有文字溢出、没有整段拷贝
- [ ] 图表有单位、有标题、有数据来源
- [ ] 图片在工作区内、清晰、有图注
- [ ] 页数与讲解时长匹配（一页约 1 分钟）
- [ ] 已用 `pptx_export` 导出，并核对返回的页数与文件路径
