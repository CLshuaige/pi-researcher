"""Chemistry and cheminformatics runner for pi-researcher.

Adapted from AI4S Tool Platform `chem-tools-server` local RDKit tools (no network
calls). One JSON request on stdin -> one JSON response on stdout:

    {"tool": "rdkit_descriptors", "arguments": {"smiles": "CCO"}}
    {"status": "completed", "result": {...}} | {"status": "failed", "error": "..."}

All tools are local RDKit computations and never touch the network.
"""
from __future__ import annotations

import base64
from io import BytesIO
import json
import sys
from typing import Any, Dict, List

MAX_SMILES_CHARS = 4096
MAX_TEXT_CHARS = 2_000_000


def _fail(message: str) -> Dict[str, Any]:
    return {"status": "failed", "error": str(message)[:800]}


def _text(arguments: Dict[str, Any], key: str, *, max_len: int = MAX_SMILES_CHARS, required: bool = True) -> str:
    value = arguments.get(key)
    if not isinstance(value, str):
        if not required and value is None:
            return ""
        raise ValueError("{} 必须是字符串".format(key))
    value = value.strip()
    if required and not value:
        raise ValueError("缺少必填参数：{}".format(key))
    if len(value) > max_len:
        raise ValueError("{} 长度不能超过 {} 个字符".format(key, max_len))
    return value


def _number(arguments: Dict[str, Any], key: str, *, default: float | None = None, minimum: float | None = None, maximum: float | None = None) -> float:
    value = arguments.get(key, default)
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise ValueError("{} 必须是数字".format(key))
    value = float(value)
    if minimum is not None and value < minimum:
        raise ValueError("{} 不能小于 {}".format(key, minimum))
    if maximum is not None and value > maximum:
        raise ValueError("{} 不能大于 {}".format(key, maximum))
    return value


def _integer(arguments: Dict[str, Any], key: str, *, default: int | None = None, minimum: int | None = None, maximum: int | None = None) -> int:
    value = arguments.get(key, default)
    if isinstance(value, bool) or not isinstance(value, int):
        raise ValueError("{} 必须是整数".format(key))
    if minimum is not None and value < minimum:
        raise ValueError("{} 不能小于 {}".format(key, minimum))
    if maximum is not None and value > maximum:
        raise ValueError("{} 不能大于 {}".format(key, maximum))
    return value


def _smiles_list(arguments: Dict[str, Any], key: str) -> List[str]:
    value = arguments.get(key)
    if isinstance(value, str):
        value = [value]
    if not isinstance(value, list) or not value:
        raise ValueError("{} 必须是非空的 SMILES 数组".format(key))
    result: List[str] = []
    for item in value:
        if not isinstance(item, str) or not item.strip():
            raise ValueError("{} 中包含无效的 SMILES".format(key))
        result.append(item.strip())
    return result


def _rdkit_modules():
    try:
        from rdkit import Chem
        from rdkit.Chem import AllChem, Crippen, Descriptors, Draw, Lipinski, rdFingerprintGenerator, rdMolDescriptors
    except ImportError as exc:  # pragma: no cover - depends on tool-env install
        raise RuntimeError("缺少 RDKit 依赖，请安装 chem 工具环境（package/extensions/chem/requirements.txt）") from exc
    return {
        "Chem": Chem,
        "AllChem": AllChem,
        "Crippen": Crippen,
        "Descriptors": Descriptors,
        "Draw": Draw,
        "Lipinski": Lipinski,
        "rdFingerprintGenerator": rdFingerprintGenerator,
        "rdMolDescriptors": rdMolDescriptors,
    }



def rdkit_smiles_validate(arguments: Dict[str, Any]) -> Dict[str, Any]:
    rdkit = _rdkit_modules()
    smiles = _text(arguments, "smiles")
    mol = rdkit["Chem"].MolFromSmiles(smiles)
    if mol is None:
        return {
            "is_valid": False,
            "input_smiles": smiles,
            "canonical_smiles": None,
            "formula": None,
            "exact_molecular_weight": None,
        }
    return {
        "is_valid": True,
        "input_smiles": smiles,
        "canonical_smiles": rdkit["Chem"].MolToSmiles(mol, canonical=True),
        "formula": rdkit["rdMolDescriptors"].CalcMolFormula(mol),
        "exact_molecular_weight": round(float(rdkit["Descriptors"].ExactMolWt(mol)), 6),
    }


def rdkit_descriptors(arguments: Dict[str, Any]) -> Dict[str, Any]:
    rdkit = _rdkit_modules()
    smiles = _text(arguments, "smiles")
    mol = rdkit["Chem"].MolFromSmiles(smiles)
    if mol is None:
        raise ValueError("无效的 SMILES：{}".format(smiles))
    return {
        "canonical_smiles": rdkit["Chem"].MolToSmiles(mol, canonical=True),
        "molecular_formula": rdkit["rdMolDescriptors"].CalcMolFormula(mol),
        "molecular_weight": round(float(rdkit["Descriptors"].MolWt(mol)), 6),
        "exact_molecular_weight": round(float(rdkit["Descriptors"].ExactMolWt(mol)), 6),
        "logp": round(float(rdkit["Crippen"].MolLogP(mol)), 6),
        "tpsa": round(float(rdkit["rdMolDescriptors"].CalcTPSA(mol)), 6),
        "h_bond_donors": int(rdkit["Lipinski"].NumHDonors(mol)),
        "h_bond_acceptors": int(rdkit["Lipinski"].NumHAcceptors(mol)),
        "rotatable_bonds": int(rdkit["Lipinski"].NumRotatableBonds(mol)),
        "heavy_atom_count": int(rdkit["Lipinski"].HeavyAtomCount(mol)),
        "ring_count": int(rdkit["rdMolDescriptors"].CalcNumRings(mol)),
    }


def rdkit_similarity(arguments: Dict[str, Any]) -> Dict[str, Any]:
    rdkit = _rdkit_modules()
    from rdkit import DataStructs

    query_smiles = _text(arguments, "query_smiles")
    candidates = _smiles_list(arguments, "candidate_smiles")
    if len(candidates) > 500:
        raise ValueError("candidate_smiles 最多 500 个")
    generator = rdkit["rdFingerprintGenerator"].GetMorganGenerator(radius=2, fpSize=2048)
    query_mol = rdkit["Chem"].MolFromSmiles(query_smiles)
    if query_mol is None:
        raise ValueError("无效的查询 SMILES：{}".format(query_smiles))
    query_fp = generator.GetFingerprint(query_mol)
    scores = []
    for smiles in candidates:
        if len(smiles) > MAX_SMILES_CHARS:
            raise ValueError("候选 SMILES 过长")
        mol = rdkit["Chem"].MolFromSmiles(smiles)
        if mol is None:
            scores.append({"smiles": smiles, "is_valid": False, "tanimoto": None})
            continue
        fp = generator.GetFingerprint(mol)
        scores.append(
            {
                "smiles": smiles,
                "canonical_smiles": rdkit["Chem"].MolToSmiles(mol, canonical=True),
                "is_valid": True,
                "tanimoto": round(float(DataStructs.TanimotoSimilarity(query_fp, fp)), 6),
            }
        )
    scores.sort(key=lambda item: item["tanimoto"] if item["tanimoto"] is not None else -1, reverse=True)
    return {
        "query_smiles": query_smiles,
        "canonical_query_smiles": rdkit["Chem"].MolToSmiles(query_mol, canonical=True),
        "candidate_count": len(scores),
        "fingerprint": "morgan_radius2_2048",
        "scores": scores,
    }


def rdkit_substructure_match(arguments: Dict[str, Any]) -> Dict[str, Any]:
    rdkit = _rdkit_modules()
    smiles = _text(arguments, "smiles")
    smarts = _text(arguments, "smarts")
    mol = rdkit["Chem"].MolFromSmiles(smiles)
    if mol is None:
        raise ValueError("无效的 SMILES：{}".format(smiles))
    pattern = rdkit["Chem"].MolFromSmarts(smarts)
    if pattern is None:
        raise ValueError("无效的 SMARTS：{}".format(smarts))
    matches = [list(match) for match in mol.GetSubstructMatches(pattern)]
    return {
        "matched": len(matches) > 0,
        "match_count": len(matches),
        "atom_indices": matches[:1000],
        "truncated": len(matches) > 1000,
        "canonical_smiles": rdkit["Chem"].MolToSmiles(mol, canonical=True),
    }


def rdkit_reaction_apply(arguments: Dict[str, Any]) -> Dict[str, Any]:
    rdkit = _rdkit_modules()
    reaction_smarts = _text(arguments, "reaction_smarts", max_len=MAX_TEXT_CHARS)
    reactants = _smiles_list(arguments, "reactants")
    reaction = rdkit["AllChem"].ReactionFromSmarts(reaction_smarts)
    if reaction is None:
        raise ValueError("无效的反应 SMARTS：{}".format(reaction_smarts))
    mols = []
    for smiles in reactants:
        mol = rdkit["Chem"].MolFromSmiles(smiles)
        if mol is None:
            raise ValueError("无效的反应物 SMILES：{}".format(smiles))
        mols.append(mol)
    product_sets = reaction.RunReactants(tuple(mols))
    products = []
    seen = set()
    for product_tuple in product_sets:
        smiles_set = []
        for product in product_tuple:
            try:
                rdkit["Chem"].SanitizeMol(product)
            except Exception:
                pass
            product_smiles = rdkit["Chem"].MolToSmiles(product, canonical=True)
            smiles_set.append(product_smiles)
        key = ".".join(smiles_set)
        if key not in seen:
            seen.add(key)
            products.append(smiles_set)
            if len(products) >= 100:
                break
    return {
        "products": products,
        "product_set_count": len(products),
        "truncated": len(seen) >= 100 and len(product_sets) > 100,
        "reaction_smarts": reaction_smarts,
        "reactants": reactants,
    }


def molecule_render(arguments: Dict[str, Any]) -> Dict[str, Any]:
    rdkit = _rdkit_modules()
    smiles = _text(arguments, "smiles")
    image_format = str(arguments.get("image_format", "png")).strip().lower()
    if image_format != "png":
        raise ValueError("当前仅支持 png 输出")
    width = _integer(arguments, "width", default=400, minimum=64, maximum=1200)
    height = _integer(arguments, "height", default=300, minimum=64, maximum=1200)
    mol = rdkit["Chem"].MolFromSmiles(smiles)
    if mol is None:
        raise ValueError("无效的 SMILES：{}".format(smiles))
    image = rdkit["Draw"].MolToImage(mol, size=(width, height))
    buffer = BytesIO()
    image.save(buffer, format="PNG")
    return {
        "canonical_smiles": rdkit["Chem"].MolToSmiles(mol, canonical=True),
        "image_format": "png",
        "width": width,
        "height": height,
        "image_base64": base64.b64encode(buffer.getvalue()).decode("ascii"),
    }


TOOLS = {
    "rdkit_smiles_validate": rdkit_smiles_validate,
    "rdkit_descriptors": rdkit_descriptors,
    "rdkit_similarity": rdkit_similarity,
    "rdkit_substructure_match": rdkit_substructure_match,
    "rdkit_reaction_apply": rdkit_reaction_apply,
    "molecule_render": molecule_render,
}


def run(request: Any) -> Dict[str, Any]:
    if not isinstance(request, dict):
        return _fail("请求必须是 JSON 对象")
    tool = request.get("tool")
    arguments = request.get("arguments") or {}
    if tool not in TOOLS:
        return _fail("未知工具：{}".format(tool))
    if not isinstance(arguments, dict):
        return _fail("arguments 必须是 JSON 对象")
    try:
        return {"status": "completed", "result": TOOLS[tool](arguments)}
    except ImportError as exc:
        return _fail("缺少 Python 依赖 {}，请安装 chem 工具环境".format(exc.name or ""))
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
        sys.stdout.write(json.dumps(_fail("输入不是合法 JSON: {}".format(exc)), ensure_ascii=False))
        return 0
    sys.stdout.write(json.dumps(run(request), ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
