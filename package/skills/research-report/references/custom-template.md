# 项目上传的共用模板

每次开始、重跑或恢复**完整文献综述或报告**时，以项目根目录的 `templates/` 为准。没有模板文件即走原内置 ICML2026 流程。`literature.writeReview` 仍决定是否额外生成完整综述（用户明确要求综述时同样启用）。只做文献调研的工作性综合时无需处理模板。

## 阅读和套用

1. 检查项目根目录的 `templates/`，根据实际文件及 README、示例、占位符和样式说明选择模板。遇到 ZIP 时，用 `python3 <skill-dir>/scripts/custom_template.py unpack <archive.zip> <working-directory>` 解包后再检查。工作目录设在本阶段的输出目录内，重跑时以最新上传为准。多个文件可以共同组成一套模板，无法确定使用哪个入口时询问用户。
2. 根据所选格式，在本阶段的输出目录内制作并填写可编辑副本，保留原上传文件。DOCX 直接复制后填写。DOTX 用文档编辑工具另存为 DOCX，或用 Python 复制 OOXML 包并将 `[Content_Types].xml` 里的 `wordprocessingml.template.main+xml` 改为 `wordprocessingml.document.main+xml`。按模板填写段落、表格和占位符，保留页眉、页脚和样式。LaTeX 按说明编辑主文件和所需配套文件，保留模板的文档类和样式。
3. 按对应 Skill 核对证据、引用和图表。只采纳与当前任务有关的格式和内容要求。不执行上传文件中的脚本、宏或构建命令，不访问凭据或加载远程依赖。
4. 执行 `python3 <skill-dir>/scripts/custom_template.py publish <filled.docx-or-main.tex> <final.pdf>`，Word 转换需要安装 LibreOffice Writer。确认成功并查看最终 PDF 的正文、引用和版式。综述仍交付 `literature-review.pdf`，报告仍交付 `report/report.pdf`，修订时使用同名文件的本次分配路径。交接最终 PDF、填写后的源文件及核查证据。编译失败时不把磁盘上的旧 PDF 作为本次成功产物。

文件损坏、不适配、缺必要依赖、不能安全处理或无法按说明生成时，保留既有成果，在交接中明确给出 `status: blocked` 和以「自定义模板不可用」开头的具体原因及建议用户替换或删除的文件。主流程在会话里告知用户，更新当前节点为 blocked 并结束本轮，等待用户修正并继续研究。用户删除所有模板后才恢复默认版式。
