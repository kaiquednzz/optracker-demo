"""Ranking de perdas por motivo e por OP."""

from backend.services.dados import OPS


def ranking_por_motivo():
    por_motivo = {}
    for op in OPS:
        if op["status"] == "Encerrada":
            por_motivo[op["motivo_perda"]] = por_motivo.get(op["motivo_perda"], 0) + op["perdas"]
    ranking = sorted(por_motivo.items(), key=lambda x: x[1], reverse=True)
    return ranking, sum(v for _, v in ranking) or 1


def ops_maior_perda(n=10):
    return sorted(OPS, key=lambda o: o["perda_pct"], reverse=True)[:n]
