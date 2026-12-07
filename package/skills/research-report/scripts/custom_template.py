"""Safely extract a ZIP template and publish a filled Word or LaTeX document as PDF."""
import argparse
import json
import os
from pathlib import Path, PurePosixPath
import shutil
import stat
import subprocess
import tempfile
from zipfile import BadZipFile, ZipFile

MAX_EXPANDED = 128 * 1024 * 1024


def entries(archive: ZipFile):
    files = archive.infolist()
    if len(files) > 512 or sum(file.file_size for file in files) > MAX_EXPANDED:
        raise ValueError("模板包解压后超过 512 项或 128 MB")
    return files


def unpack(source: Path, destination: Path):
    destination.parent.mkdir(parents=True, exist_ok=True)
    with ZipFile(source) as archive, tempfile.TemporaryDirectory(dir=destination.parent) as temp:
        staged = Path(temp) / "files"
        staged.mkdir()
        for entry in entries(archive):
            name = PurePosixPath(entry.filename)
            kind = stat.S_IFMT(entry.external_attr >> 16)
            if (not name.parts or name.is_absolute() or ".." in name.parts
                    or "\\" in entry.filename or ":" in name.parts[0]
                    or kind not in (0, stat.S_IFREG, stat.S_IFDIR)):
                raise ValueError(f"ZIP 包含不安全的条目：{entry.filename}")
            if name.parts[0] == "__MACOSX" or name.name == ".DS_Store":
                continue
            file = staged.joinpath(*name.parts)
            if entry.is_dir():
                file.mkdir(parents=True, exist_ok=True)
            else:
                file.parent.mkdir(parents=True, exist_ok=True)
                with archive.open(entry) as member, file.open("xb") as output:
                    shutil.copyfileobj(member, output)
        staged.rename(destination)
    return {"ok": True, "directory": str(destination)}


def validate_word(source: Path):
    with ZipFile(source) as archive:
        files = entries(archive)
        names = archive.namelist()
        if "word/document.xml" not in names or "[Content_Types].xml" not in names:
            raise ValueError("Word 文件缺少正文或格式声明")
        types = archive.read("[Content_Types].xml").lower()
        if b"macroenabled" in types or any(
            "vbaproject" in file.filename.lower() or file.filename.lower().startswith("word/embeddings/")
            for file in files
        ):
            raise ValueError("Word 模板应移除宏和嵌入对象")


def render(command: list[str], cwd: Path, env=None):
    result = subprocess.run(command, cwd=cwd, env=env, stdout=subprocess.PIPE,
                            stderr=subprocess.STDOUT, text=True, errors="replace")
    if result.returncode:
        raise ValueError(f"{Path(command[0]).name} 返回 {result.returncode}：{result.stdout[-2000:]}")
    return result.stdout


def publish(source: Path, output: Path):
    output.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix=".template-build-", dir=output.parent) as temp:
        build = Path(temp)
        if source.suffix.lower() == ".docx":
            validate_word(source)
            office = shutil.which("libreoffice") or shutil.which("soffice")
            if not office:
                raise ValueError("缺少 LibreOffice Writer，无法将 DOCX 转为 PDF")
            command = [office, f"-env:UserInstallation={(build / 'profile').as_uri()}",
                       "--headless", "--convert-to", "pdf:writer_pdf_Export",
                       "--outdir", str(build), str(source)]
            log = render(command, build)
            pdf = build / (source.stem + ".pdf")
        elif source.suffix.lower() == ".tex":
            env = {**os.environ, "openin_any": "p", "openout_any": "p",
                   "TEXMFOUTPUT": str(build), "TEXMFVAR": str(build / "texmf-var")}
            command = ["xelatex", "-no-shell-escape", "-halt-on-error", "-interaction=nonstopmode",
                       f"-output-directory={build}", "./" + source.name]
            render(command, source.parent, env)
            pdf = build / (source.stem + ".pdf")
            aux = build / (source.stem + ".aux")
            if aux.exists() and r"\bibdata{" in aux.read_text(errors="replace"):
                for variable in ("BIBINPUTS", "BSTINPUTS"):
                    env[variable] = str(source.parent) + os.pathsep
                render(["bibtex", source.stem], build, env)
                render(command, source.parent, env)
            log = render(command, source.parent, env)
        else:
            raise ValueError("请提供填好的 DOCX 或 LaTeX 主文件")
        if not pdf.is_file():
            raise ValueError(f"转换未生成 PDF：{log[-2000:]}")
        with pdf.open("rb") as handle:
            if handle.read(5) != b"%PDF-":
                raise ValueError("转换没有生成有效的 PDF")
        pdf.replace(output)
    return {"ok": True, "pdf": str(output), "source": str(source)}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    for name in ("unpack", "publish"):
        command = commands.add_parser(name)
        command.add_argument("source", type=Path)
        command.add_argument("output", type=Path)
    args = parser.parse_args()
    try:
        action = {"unpack": unpack, "publish": publish}[args.command]
        print(json.dumps(action(args.source.resolve(), args.output.resolve()), ensure_ascii=False))
    except (OSError, ValueError, BadZipFile, RuntimeError) as error:
        parser.exit(1, f"自定义模板处理失败：{error}\n")


if __name__ == "__main__":
    main()
