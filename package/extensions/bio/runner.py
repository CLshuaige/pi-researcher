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
import csv
from io import StringIO
from typing import Any, Dict, List
from urllib.parse import unquote

DNA_IUPAC = frozenset("ACGTRYSWKMBDHVN")
DNA_STRICT = frozenset("ACGT")
PROTEIN_STANDARD = frozenset("ACDEFGHIKLMNPQRSTVWY")
MAX_SEQUENCE_CHARS = 1_000_000
MAX_PEPTIDE_CHARS = 262_144
MAX_GFF3_CHARS = 2_000_000
CHARGE_CARRIER = 1.007276466621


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


def _normalize_peptide(value: Any, *, allow_empty: bool = False) -> str:
    if not isinstance(value, str):
        raise ValueError("sequence 必须是字符串")
    sequence = "".join(value.split()).upper()
    if not sequence and not allow_empty:
        raise ValueError("sequence 不能为空")
    if len(sequence) > MAX_PEPTIDE_CHARS:
        raise ValueError("sequence 不能超过 {} 个字符".format(MAX_PEPTIDE_CHARS))
    if sequence:
        invalid = sorted(set(sequence) - PROTEIN_STANDARD)
        if invalid:
            raise ValueError("sequence 含非标准氨基酸字母: {}".format(", ".join(invalid)))
    return sequence


def _pyteomics_import(module: str, name: str):
    try:
        imported = __import__(module, fromlist=[name])
        return getattr(imported, name)
    except ImportError as exc:
        raise RuntimeError("缺少 pyteomics 依赖，请更新 bio 工具环境（package/extensions/bio/requirements.txt）") from exc


def bio_peptide_monoisotopic_mass(arguments: Dict[str, Any]) -> Dict[str, Any]:
    sequence = _normalize_peptide(arguments.get("sequence"))
    fast_mass = _pyteomics_import("pyteomics.mass", "fast_mass")
    mass = float(fast_mass(sequence))
    return {
        "normalized_sequence": sequence,
        "length": len(sequence),
        "monoisotopic_mass_da": round(mass, 6),
    }


def bio_peptide_gravy(arguments: Dict[str, Any]) -> Dict[str, Any]:
    sequence = _normalize_peptide(arguments.get("sequence"))
    gravy_fn = _pyteomics_import("pyteomics.electrochem", "gravy")
    value = float(gravy_fn(sequence))
    return {
        "normalized_sequence": sequence,
        "length": len(sequence),
        "gravy": round(value, 6),
    }


def bio_peptide_decoy_sequence(arguments: Dict[str, Any]) -> Dict[str, Any]:
    sequence = _normalize_peptide(arguments.get("sequence"), allow_empty=True)
    if not sequence:
        return {"sequence": sequence, "decoy_sequence": "", "mode": "reverse"}
    decoy_fn = _pyteomics_import("pyteomics.fasta", "decoy_sequence")
    decoy = decoy_fn(sequence, mode="reverse")
    if not isinstance(decoy, str):
        decoy = str(decoy)
    return {"sequence": sequence, "decoy_sequence": decoy, "mode": "reverse"}


def _positive_int(arguments: Dict[str, Any], key: str) -> int:
    value = arguments.get(key)
    if isinstance(value, bool) or not isinstance(value, int):
        raise ValueError("{} 必须是整数".format(key))
    if value < 1:
        raise ValueError("{} 必须大于等于 1".format(key))
    return value


def _charge_carrier(arguments: Dict[str, Any]) -> float:
    value = arguments.get("charge_carrier", CHARGE_CARRIER)
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise ValueError("charge_carrier 必须是数字")
    if value <= 0:
        raise ValueError("charge_carrier 必须大于 0")
    return float(value)


def bio_peptide_mass_to_mz(arguments: Dict[str, Any]) -> Dict[str, Any]:
    neutral = arguments.get("neutral_mass")
    if isinstance(neutral, bool) or not isinstance(neutral, (int, float)) or neutral <= 0:
        raise ValueError("neutral_mass 必须是正数")
    z = _positive_int(arguments, "z")
    carrier = _charge_carrier(arguments)
    mass_charge_ratio = _pyteomics_import("pyteomics.mass", "mass_charge_ratio")
    mz = float(mass_charge_ratio(float(neutral), z, carrier))
    return {
        "neutral_mass": float(neutral),
        "z": z,
        "charge_carrier": carrier,
        "mz": round(mz, 6),
    }


def bio_peptide_mz_to_neutral_mass(arguments: Dict[str, Any]) -> Dict[str, Any]:
    mz = arguments.get("mz")
    if isinstance(mz, bool) or not isinstance(mz, (int, float)) or mz <= 0:
        raise ValueError("mz 必须是正数")
    z = _positive_int(arguments, "z")
    carrier = _charge_carrier(arguments)
    neutral_mass = _pyteomics_import("pyteomics.mass", "neutral_mass")
    mass = float(neutral_mass(float(mz), z, carrier))
    return {
        "mz": float(mz),
        "z": z,
        "charge_carrier": carrier,
        "neutral_mass": round(mass, 6),
    }


def _parse_gff3(gff3_text: Any) -> List[Dict[str, Any]]:
    if not isinstance(gff3_text, str):
        raise ValueError("gff3_text 必须是字符串")
    if not gff3_text.strip():
        raise ValueError("gff3_text 不能为空")
    if len(gff3_text) > MAX_GFF3_CHARS:
        raise ValueError("gff3_text 不能超过 {} 个字符".format(MAX_GFF3_CHARS))
    features: List[Dict[str, Any]] = []
    for line_number, line in enumerate(gff3_text.splitlines(), start=1):
        if line.startswith("##FASTA"):
            break
        if not line.strip() or line.startswith("#"):
            continue
        fields = line.split("\t")
        if len(fields) != 9:
            raise ValueError("第 {} 行应为 9 列制表符分隔的 GFF3 记录".format(line_number))
        seqid, source, kind, start_text, end_text, score, strand, phase, attribute_text = fields
        try:
            start, end = int(start_text), int(end_text)
        except ValueError as exc:
            raise ValueError("第 {} 行 start/end 必须是整数".format(line_number)) from exc
        if not seqid or not kind or start < 1 or end < start:
            raise ValueError("第 {} 行 seqid、type 或 1 起始区间无效".format(line_number))
        if strand not in {"+", "-", ".", "?"} or phase not in {"0", "1", "2", "."}:
            raise ValueError("第 {} 行 strand 或 phase 无效".format(line_number))
        attributes: Dict[str, str] = {}
        if attribute_text != ".":
            for entry in attribute_text.split(";"):
                if not entry:
                    continue
                if "=" not in entry:
                    raise ValueError("第 {} 行属性不是 key=value 形式".format(line_number))
                key, raw_value = entry.split("=", 1)
                if not key:
                    raise ValueError("第 {} 行存在空属性键".format(line_number))
                attributes[unquote(key)] = unquote(raw_value)
        features.append(
            {
                "seqid": unquote(seqid),
                "source": source,
                "type": kind,
                "start": start,
                "end": end,
                "score": score,
                "strand": strand,
                "phase": phase,
                "attributes": attributes,
            }
        )
    if not features:
        raise ValueError("未找到 GFF3 特征记录")
    return features


def bio_gff3_stats(arguments: Dict[str, Any]) -> Dict[str, Any]:
    features = _parse_gff3(arguments.get("gff3_text"))
    by_type = Counter(feature["type"] for feature in features)
    by_sequence = Counter(feature["seqid"] for feature in features)
    spans: Counter = Counter()
    for feature in features:
        spans[feature["type"]] += feature["end"] - feature["start"] + 1
    return {
        "feature_count": len(features),
        "type_counts": dict(sorted(by_type.items())),
        "sequence_counts": dict(sorted(by_sequence.items())),
        "summed_feature_span_bases": dict(sorted(spans.items())),
    }


def bio_gff3_to_tsv(arguments: Dict[str, Any]) -> Dict[str, Any]:
    features = _parse_gff3(arguments.get("gff3_text"))
    stream = StringIO(newline="")
    writer = csv.writer(stream, delimiter="\t", lineterminator="\n")
    writer.writerow(
        ["seqid", "source", "type", "start", "end", "score", "strand", "phase", "ID", "Name", "Parent"]
    )
    for feature in features:
        writer.writerow(
            [
                feature[key]
                for key in ("seqid", "source", "type", "start", "end", "score", "strand", "phase")
            ]
            + [feature["attributes"].get(key, "") for key in ("ID", "Name", "Parent")]
        )
    return {"row_count": len(features), "tsv": stream.getvalue()}


TOOLS = {
    "bio_sequence_stats": bio_sequence_stats,
    "bio_motif_search": bio_motif_search,
    "bio_reverse_complement": bio_reverse_complement,
    "bio_translate": bio_translate,
    "bio_protein_molecular_weight": bio_protein_molecular_weight,
    "bio_gff3_stats": bio_gff3_stats,
    "bio_gff3_to_tsv": bio_gff3_to_tsv,
    "bio_peptide_monoisotopic_mass": bio_peptide_monoisotopic_mass,
    "bio_peptide_gravy": bio_peptide_gravy,
    "bio_peptide_decoy_sequence": bio_peptide_decoy_sequence,
    "bio_peptide_mass_to_mz": bio_peptide_mass_to_mz,
    "bio_peptide_mz_to_neutral_mass": bio_peptide_mz_to_neutral_mass,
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
