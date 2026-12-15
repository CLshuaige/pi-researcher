"""Bioinformatics runner for the pi-researcher bio tools.

One JSON request on stdin -> one JSON response on stdout:

    {"tool": "bio_sequence_stats", "arguments": {"sequence": "ACGT"}}
    {"status": "completed", "result": {...}} | {"status": "failed", "error": "..."}

The functions mirror the AI4S tool platform's curated biology capabilities:
- `bio_sequence_stats` / `bio_motif_search` mirror bio-tools-server/tools/sequence.py
  (sequence_composition, sequence_motif_search).
- `bio_reverse_complement` / `bio_translate` / `bio_protein_molecular_weight` use
  Biopython (Bio.Seq, Bio.SeqUtils), the same library as the platform's reviewed
  biopython-gc recipe in deployment-recipes/biopython-gc.

Nothing here installs packages or touches the network.
"""
from __future__ import annotations

import json
import sys
from collections import Counter
from typing import Any, Dict

DNA_IUPAC = frozenset("ACGTRYSWKMBDHVN")
DNA_STRICT = frozenset("ACGT")
PROTEIN_STANDARD = frozenset("ACDEFGHIKLMNPQRSTVWY")
MAX_SEQUENCE_CHARS = 1_000_000


def _fail(message: str) -> Dict[str, Any]:
    return {"status": "failed", "error": str(message)[:600]}


def _normalize_dna(value: Any, field: str = "sequence", alphabet: frozenset = DNA_IUPAC) -> str:
    if not isinstance(value, str):
        raise ValueError("{} 必须是字符串".format(field))
    normalized = "".join(value.split()).upper()
    if not normalized:
        raise ValueError("{} 不能为空".format(field))
    if len(normalized) > MAX_SEQUENCE_CHARS:
        raise ValueError("{} 超过 {} 个字符上限".format(field, MAX_SEQUENCE_CHARS))
    invalid = sorted(set(normalized) - alphabet)
    if invalid:
        raise ValueError("{} 含有不支持的符号: {}".format(field, ", ".join(invalid)))
    return normalized


def bio_sequence_stats(arguments: Dict[str, Any]) -> Dict[str, Any]:
    sequence = _normalize_dna(arguments.get("sequence"))
    counts = Counter(sequence)
    length = len(sequence)
    gc_count = counts["G"] + counts["C"]
    at_count = counts["A"] + counts["T"]
    return {
        "normalized_sequence": sequence,
        "length": length,
        "counts": {symbol: counts[symbol] for symbol in sorted(counts)},
        "gc_count": gc_count,
        "gc_content": round(gc_count / length, 6),
        "at_count": at_count,
        "at_content": round(at_count / length, 6),
        "ambiguous_count": length - gc_count - at_count,
    }


def bio_motif_search(arguments: Dict[str, Any]) -> Dict[str, Any]:
    sequence = _normalize_dna(arguments.get("sequence"))
    motif = _normalize_dna(arguments.get("motif"), "motif")
    overlapping = arguments.get("overlapping", True)
    if not isinstance(overlapping, bool):
        raise ValueError("overlapping 必须是布尔值")
    positions_zero_based = []
    start = 0
    step = 1 if overlapping else len(motif)
    while start <= len(sequence) - len(motif):
        position = sequence.find(motif, start)
        if position < 0:
            break
        positions_zero_based.append(position)
        start = position + step
    return {
        "normalized_sequence": sequence,
        "motif": motif,
        "sequence_length": len(sequence),
        "motif_length": len(motif),
        "match_count": len(positions_zero_based),
        "positions_zero_based": positions_zero_based,
        "positions_one_based": [position + 1 for position in positions_zero_based],
        "overlapping": overlapping,
    }


def bio_reverse_complement(arguments: Dict[str, Any]) -> Dict[str, Any]:
    from Bio.Seq import Seq

    sequence = _normalize_dna(arguments.get("sequence"))
    complement = str(Seq(sequence).reverse_complement())
    return {"sequence": sequence, "reverse_complement": complement, "length": len(sequence)}


def bio_translate(arguments: Dict[str, Any]) -> Dict[str, Any]:
    from Bio.Seq import Seq

    sequence = _normalize_dna(arguments.get("sequence"), alphabet=DNA_STRICT)
    table = arguments.get("table", 1)
    if isinstance(table, bool) or not isinstance(table, int):
        raise ValueError("table 必须是整数")
    if table < 1 or table > 33:
        raise ValueError("table 必须在 1..33 之间（NCBI 遗传密码表编号）")
    protein = str(Seq(sequence).translate(table=table))
    return {"protein": protein, "length": len(protein), "table": table, "source_length": len(sequence)}


def bio_protein_molecular_weight(arguments: Dict[str, Any]) -> Dict[str, Any]:
    from Bio.SeqUtils import molecular_weight

    raw = arguments.get("sequence")
    if not isinstance(raw, str):
        raise ValueError("sequence 必须是字符串")
    sequence = "".join(raw.split()).upper()
    if not sequence:
        raise ValueError("sequence 不能为空")
    if len(sequence) > MAX_SEQUENCE_CHARS:
        raise ValueError("sequence 超过 {} 个字符上限".format(MAX_SEQUENCE_CHARS))
    invalid = sorted(set(sequence) - PROTEIN_STANDARD)
    if invalid:
        raise ValueError("sequence 含有非标准氨基酸符号: {}".format(", ".join(invalid)))
    weight = molecular_weight(sequence, seq_type="protein")
    return {
        "normalized_sequence": sequence,
        "length": len(sequence),
        "molecular_weight_da": round(float(weight), 3),
    }


TOOLS = {
    "bio_sequence_stats": bio_sequence_stats,
    "bio_motif_search": bio_motif_search,
    "bio_reverse_complement": bio_reverse_complement,
    "bio_translate": bio_translate,
    "bio_protein_molecular_weight": bio_protein_molecular_weight,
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
            "缺少 Python 依赖 {}；请在生物工具虚拟环境安装 package/extensions/bio/requirements.txt".format(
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
