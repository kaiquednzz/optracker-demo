"""Visão das máquinas por setor, o agora na fábrica."""

from backend.services.dados import MAQUINAS, SETORES, rng
from backend.services.oee import OEE


def agora_na_fabrica():
    setores = []
    for setor in SETORES:
        maquinas = []
        for maquina in [m for m in MAQUINAS if m["setor"] == setor]:
            linhas = [l for l in OEE if l["maquina"]["id"] == maquina["id"]]
            maquinas.append({
                "maquina": maquina,
                "oee": round(sum(l["oee"] for l in linhas) / len(linhas), 1),
                "status": rng.choice(["Produzindo", "Produzindo", "Setup", "Parada"]),
            })
        setores.append({"nome": setor, "maquinas": maquinas})
    return setores
