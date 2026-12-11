"""Resumo do dia de produção."""

from datetime import date

from backend.services.dados import OPS


def resumo_do_dia():
    hoje = date.today()
    do_dia = [o for o in OPS if o["data"] == hoje] or OPS[:6]
    produzido = sum(o["produzido"] for o in do_dia)
    perdas = sum(o["perdas"] for o in do_dia)
    return {
        "data": hoje, "ops": do_dia, "produzido": produzido, "perdas": perdas,
        "perda_pct": round(perdas / produzido * 100, 1) if produzido else 0,
    }
