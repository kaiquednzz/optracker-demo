"""Rastreabilidade de materiais por ordem de produção."""

from datetime import timedelta

from backend.services.dados import MATERIAIS, OPS, rng

ETAPAS = ["Entrada de material", "Produção", "Inspeção de qualidade", "Expedição"]


def gerar_rastreabilidade():
    eventos = []
    for op in OPS[:12]:
        for etapa in ETAPAS:
            eventos.append({
                "op": op["numero"], "etapa": etapa,
                "material": f"{rng.choice(MATERIAIS)} {rng.randrange(1000, 9999)}",
                "data": op["data"] + timedelta(days=rng.randrange(0, 3)),
                "responsavel": rng.choice(["Operador A", "Operador B", "Operador C"]),
            })
    return eventos


RASTREABILIDADE = gerar_rastreabilidade()
