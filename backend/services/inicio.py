"""Início: o OEE da Base Produção de um setor, em horas, e onde olhar primeiro.

Pedido do usuário (2026-12-13): "a home ser um hub simples... usando o OEE como principal da tela... mostrando o
pior setor, pior máquina, piores motivos". Nada é calculado de novo: os números são os de `oee.analise` (os mesmos
da tela OEE, base de produção) e o motivo de perda é a soma da tabela de perdas da tela Perdas.

As horas: o tempo de carga do setor dividido no que se perdeu em cada fator do OEE.
    paradas + setup     = carga − horas produtivas          (o que tira a Disponibilidade)
    velocidade          = produtivas × (1 − Performance)     (Performance acima de 100% conta como 100% aqui)
    qualidade           = produtivas × Performance × (1 − Qualidade)
    efetivas            = o que sobra (= carga × OEE quando a Performance não passa de 100%)
"""
import pandas as pd

from backend.services import oee, perdas
from backend.services.analises import ErroAnalise, resolver_periodo
from backend.services.maquinas import obter_nome_producao

FATORES = ("disponibilidade", "performance", "qualidade")
PERIODOS = ("7d", "30d", "mes", "mes_passado")


def _r(valor, casas=2):
    return None if valor is None else round(float(valor), casas)


def horas_do_oee(t):
    """O tempo de carga dividido pelos três fatores do OEE (ver o topo do arquivo). `t` = um total de oee._numeros."""
    carga = t.get("carga") or 0.0
    produtivas = t.get("produtivo") or 0.0
    paradas = max(t.get("improdutivo") or 0.0, 0.0)
    setup = max(t.get("setup") or 0.0, 0.0)
    perf = t.get("performance")
    qual = t.get("qualidade")
    perf_teto = min(perf, 1.0) if perf is not None else None
    velocidade = produtivas * (1 - perf_teto) if perf_teto is not None else None
    qualidade = produtivas * (perf_teto if perf_teto is not None else 1.0) * (1 - qual) if qual is not None else None
    efetivas = carga - paradas - setup - (velocidade or 0.0) - (qualidade or 0.0) if perf is not None else None
    return {"carga": _r(carga), "produtivas": _r(produtivas), "paradas": _r(paradas), "setup": _r(setup),
            "velocidade": _r(velocidade), "qualidade": _r(qualidade), "efetivas": _r(efetivas),
            "performance_acima": bool(perf is not None and perf > 1)}


def _distancia(real, meta):
    return None if real is None or meta is None else meta - real


def _resumo_setor(s, anterior):
    t = s["total"] or {}
    meta = s["metas"].get("oee")
    antes = (anterior.get("setores") or {}).get(s["nome"], {}) if anterior else {}
    return {"nome": s["nome"], "oee": t.get("oee"), "meta": meta, "distancia": _r(_distancia(t.get("oee"), meta), 4),
            "anterior": antes.get("oee"), "sem_performance": s["sem_performance"], "maquinas": len(s["maquinas"])}


def _mais_longe_da_meta(setor, fator):
    """A máquina do setor mais abaixo da própria meta nesse fator (nenhuma, se todas estão na meta)."""
    pior = None
    for m in setor["maquinas"]:
        t = m["total"] or {}
        d = _distancia(t.get(fator), m["metas"].get(fator))
        if d is not None and d > 0 and (pior is None or d > pior[0]):
            pior = (d, m)
    return pior[1] if pior else None


def _codigo_que_mais_tirou(base, chave, inicio, fim):
    """O código lançado (setup ou improdutivo) com mais horas na máquina: o que mais tirou da Disponibilidade."""
    c = base.codigos
    c = c[(c["maquina"] == chave.upper()) & c["categoria"].isin(("Setup", "Improdutivo"))]
    if inicio is not None:
        c = c[(c["_dia"] >= inicio) & (c["_dia"] <= fim)]
    if c.empty:
        return None
    por = c.groupby(["codigo", "categoria"], sort=False)["horas"].sum().sort_values(ascending=False)
    (codigo, categoria), horas = next(iter(por.items()))
    return {"nome": codigo, "categoria": categoria, "horas": _r(horas)}


def _motivo_que_mais_pesou(indice, maquina_producao, inicio, fim):
    """O motivo de perda lançado com mais peças na máquina (a mesma tabela da tela Perdas)."""
    t = perdas.tabela_de_perdas(indice)
    t = t[t["maquina"].fillna("").str.upper() == maquina_producao.upper()]
    if inicio is not None:
        t = t[(t["_dia"] >= inicio) & (t["_dia"] <= fim)]
    if t.empty:
        return None
    por = t.groupby("motivo", sort=False)["perda"].sum().sort_values(ascending=False)
    motivo, pecas = next(iter(por.items()))
    return {"nome": motivo, "pecas": int(round(pecas)), "pct": _r(pecas / por.sum(), 4) if por.sum() else None}


def _fator(indice, base, setor, fator, inicio, fim):
    t = setor["total"] or {}
    h = horas_do_oee(t)
    perdidas = {"disponibilidade": (h["paradas"] or 0) + (h["setup"] or 0), "performance": h["velocidade"],
                "qualidade": h["qualidade"]}[fator]
    item = {"fator": fator, "real": t.get(fator), "meta": setor["metas"].get(fator), "horas_perdidas": _r(perdidas),
            "maquina": None}
    if fator == "performance" and setor["sem_performance"]:
        item["sem_performance"] = True
        return item
    m = _mais_longe_da_meta(setor, fator)
    if m is None:
        return item
    tm = m["total"] or {}
    hm = horas_do_oee(tm)
    nome_producao = obter_nome_producao(m["chave"])
    maquina = {"nome": m["nome"], "nome_producao": nome_producao, "real": tm.get(fator), "meta": m["metas"].get(fator)}
    if fator == "disponibilidade":
        maquina["horas_perdidas"] = _r((hm["paradas"] or 0) + (hm["setup"] or 0))
        maquina["codigo"] = _codigo_que_mais_tirou(base, m["chave"], inicio, fim)
    elif fator == "performance":
        maquina["horas_perdidas"] = hm["velocidade"]
    else:
        maquina["horas_perdidas"] = hm["qualidade"]
        maquina["perdas"] = tm.get("perdas")
        maquina["motivo"] = _motivo_que_mais_pesou(indice, nome_producao, inicio, fim)
    item["maquina"] = maquina
    return item


def analise(indice, f, setor=""):
    """O Início: os setores da Base Produção com o OEE contra a meta e, do setor escolhido (padrão: o mais abaixo da meta),
    as horas perdidas em cada fator e a máquina mais longe da meta em cada um."""
    if f.periodo not in PERIODOS:
        raise ErroAnalise("Período inválido no Início. Use 7d, 30d, mes ou mes_passado.")
    d = oee.analise(indice, f, modelo="producao")
    if d.get("indisponivel"):
        return {"indisponivel": d["indisponivel"]}
    setores = [s for s in d["setores"] if s["total"]]
    resumo = [_resumo_setor(s, d.get("anterior")) for s in setores]
    if not setores:
        return {"periodo": d["periodo"], "setores": [], "setor": None}
    escolhido = next((s for s in setores if s["nome"] == setor), None)
    if escolhido is None:
        com_meta = [r for r in resumo if r["distancia"] is not None]
        nome = max(com_meta, key=lambda r: r["distancia"])["nome"] if com_meta else resumo[0]["nome"]
        escolhido = next(s for s in setores if s["nome"] == nome)
    inicio, fim = resolver_periodo(indice, f)
    ini = pd.Timestamp(inicio) if inicio is not None else None
    fim_ = pd.Timestamp(fim) if fim is not None else None
    base = oee._base(indice, "producao")
    t = escolhido["total"]
    return {
        "periodo": d["periodo"],
        "anterior": d["kpis"]["anterior"],
        "setores": resumo,
        "setor": {
            **_resumo_setor(escolhido, d.get("anterior")),
            "horas": horas_do_oee(t),
            "fatores": [_fator(indice, base, escolhido, x, ini, fim_) for x in FATORES],
        },
    }
