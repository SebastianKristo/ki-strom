"""Hent nettselskapenes tariffer fra Strømkalkulators dso.py til lib/tariffer.json.

    python3 -I scripts/hent-tariffer.py <sti til dso.py> <commit eller versjon>

dso.py LESES som tekst og tolkes med ast — den kjøres aldri. Bare rene data
(tall, tekst, lister, ordbøker, float("inf") og navn som peker på slike) godtas;
alt annet stopper skriptet.
"""
import ast
import json
import sys
from pathlib import Path


def tolk(node, navn):
    if isinstance(node, ast.Constant):
        return node.value
    if isinstance(node, (ast.List, ast.Tuple)):
        return [tolk(e, navn) for e in node.elts]
    if isinstance(node, ast.Dict):
        return {tolk(k, navn): tolk(v, navn) for k, v in zip(node.keys, node.values)}
    if isinstance(node, ast.UnaryOp) and isinstance(node.op, ast.USub):
        return -tolk(node.operand, navn)
    if isinstance(node, ast.Call) and isinstance(node.func, ast.Name) and node.func.id == "float" \
            and len(node.args) == 1 and isinstance(node.args[0], ast.Constant) and node.args[0].value == "inf":
        return None                      # uendelig: siste trinn har ingen øvre grense
    if isinstance(node, ast.Name) and node.id in navn:
        return tolk(navn[node.id], navn)
    raise SystemExit(f"Kan ikke tolke {ast.dump(node)[:120]} på linje {getattr(node, 'lineno', '?')}")


def trinn(liste):
    """Kapasitetstrinn som [øvre kW-grense, kr/mnd], også når kilden bruker {min, max, pris}."""
    ut = []
    for t in liste:
        ut.append([t.get("max"), t["pris"]] if isinstance(t, dict) else list(t))
    return ut


def rydd(tariff):
    if "kapasitetstrinn" in tariff:
        tariff["kapasitetstrinn"] = trinn(tariff["kapasitetstrinn"])
    if "kapasitetstrinn_per_boligtype" in tariff:
        tariff["kapasitetstrinn_per_boligtype"] = {k: trinn(v) for k, v in tariff["kapasitetstrinn_per_boligtype"].items()}
    if "fastledd_sesongfaktor" in tariff:
        tariff["fastledd_sesongfaktor"] = {str(k): v for k, v in tariff["fastledd_sesongfaktor"].items()}
    for versjon in tariff.get("tariffversjoner", []):
        rydd(versjon)
    return tariff


def fusjoner(node):
    """DSO_MIGRATIONS er en liste med DSOFusjon(gammel=..., ny=...)."""
    ut = {}
    for kall in node.elts:
        if not (isinstance(kall, ast.Call) and isinstance(kall.func, ast.Name) and kall.func.id == "DSOFusjon"):
            raise SystemExit("Uventet innhold i DSO_MIGRATIONS")
        felt = {k.arg: k.value.value for k in kall.keywords if isinstance(k.value, ast.Constant)}
        ut[felt["gammel"]] = felt["ny"]
    return ut


def main():
    kilde, versjon = Path(sys.argv[1]), sys.argv[2]
    tre = ast.parse(kilde.read_text(encoding="utf-8"))
    navn = {}
    tariffelt = None
    for node in tre.body:
        maal = None
        if isinstance(node, ast.Assign) and len(node.targets) == 1 and isinstance(node.targets[0], ast.Name):
            maal, verdi = node.targets[0].id, node.value
        elif isinstance(node, ast.AnnAssign) and isinstance(node.target, ast.Name) and node.value is not None:
            maal, verdi = node.target.id, node.value
        if maal:
            navn[maal] = verdi
        if isinstance(node, ast.ClassDef) and node.name == "Tariffgrunnlag":
            tariffelt = [s.target.id for s in node.body if isinstance(s, ast.AnnAssign)]
    if tariffelt is None:
        raise SystemExit("Fant ikke Tariffgrunnlag i dso.py")
    nettselskap = {k: rydd(v) for k, v in tolk(navn["DSO_LIST"], navn).items()}
    ut = {
        "kilde": f"fredrik-lindseth/Stromkalkulator (MIT), dso.py ved {versjon}. Satsene kryssjekkes der mot kraftsystemet/fri-nettleie (CC-BY-4.0).",
        "satser_gjelder_aar": tolk(navn["SATSER_GJELDER_AAR"], navn) if "SATSER_GJELDER_AAR" in navn else 2026,
        # Feltene som til sammen er én tariff. En tariffversjon arver ikke fra versjonen før:
        # et felt som mangler, har standardverdien sin.
        "tariffelt": sorted(tariffelt),
        "fusjoner": fusjoner(navn["DSO_MIGRATIONS"]),
        "nettselskap": nettselskap,
    }
    json.dump(ut, sys.stdout, ensure_ascii=False, indent=1)
    sys.stdout.write("\n")


main()
