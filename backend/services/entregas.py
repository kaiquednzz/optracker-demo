"""Entregas (tela "Entregas"): OPs encerradas e lead time, e paletes sem nota fiscal.

Regras (design em docs/superpowers/specs/2026-10-13-entregas-design.md):
- Tudo é por OP (o resumo do índice), com as datas do ERP: emissão (DtEmissao) e encerramento (dtencerramento).
  Só o banco tem essas datas; nas planilhas a tela fica indisponível (o demo tem as suas).
- ENCERRADAS: OPs com status "Encerrada" no ERP cujo encerramento cai no período (data do calendário). O período
  é o da tela (os mesmos nomes do painel). Canceladas só entram pelo filtro de status.
- LEAD TIME (dias, uma casa, média): emissão -> encerramento. "Espera" = último dia com produção -> encerramento
  (quanto a OP esperou para ser encerrada). É uma medida, não um status: nada aqui vira atraso nem muda a
  situação da OP.
- PALETES SEM NF: OPs com CPA lançado em palete sem nota fiscal e ainda no estoque (o que já fica fora do CPA).
  "Desde" = o lançamento (EPA) mais antigo desses paletes; idade = dias até hoje. O período filtra por esse "desde".
- Filtros: planta (as OPs que passaram por ela, como na lista de OPs), máquina (a OP passou por ela), faca,
  cliente (os dois nomes), produto, OP e status. Turno e operador não se aplicam a uma OP inteira.
"""
from datetime import timedelta

import pandas as pd

from backend.services import analises, regras
from backend.services.analises import ErroAnalise, chave_da_planta, ops_das_maquinas, resolver_periodo, valores
from backend.services.analises import INICIO_DO_DIA, periodo_anterior
from backend.services.indice import FILTRO_STATUS, OP_ENCERRADA, mascara_status
from backend.services.perdas import AGRUPAMENTOS, MESES, inicio_do_grupo
from backend.utils.numeros import normalizar_op
from backend.utils.texto import normalizar_texto

LIMITE_LISTA = 3000
DIMENSOES = ("cliente", "faca", "maquina", "produto")
MEDIDAS_RANKING = ("media", "encerradas")
# Faixas do lead time (dias): [de, até).
FAIXAS_LEAD = ((0, 8, "até 7 dias"), (8, 15, "8–14 dias"), (15, 31, "15–30 dias"), (31, 61, "31–60 dias"),
               (61, None, "mais de 60 dias"))
# Faixas da idade do palete sem NF (dias): [de, até).
FAIXAS_IDADE = ((0, 4, "até 3 dias"), (4, 8, "4–7 dias"), (8, 16, "8–15 dias"), (16, 31, "16–30 dias"),
                (31, None, "mais de 30 dias"))


# ------------------------------------------------------------------ base

def _dias(fim, inicio):
    return (pd.to_datetime(fim) - pd.to_datetime(inicio)).dt.total_seconds() / 86400


def preparar(indice):
    """Resumo por OP com as datas e medidas da tela, calculado uma vez por índice."""
    if "entregas" not in indice.derivados:
        o = indice.ops.set_index("op", drop=False)
        t = pd.DataFrame({
            "op": o["op"], "cliente": o["cliente"], "cliente_producao": o["cliente_producao"], "faca": o["faca"],
            "produto": o["produto"], "status_op": o["status_op"], "plantas": o["plantas"], "planta": o["planta"],
            "maquinas": o["maquinas"], "qtd_solicitada": o["qtd_solicitada"], "qtd_entregue": o["qtd_entregue"],
            "qtd_sem_nf": o["qtd_sem_nf"], "paletes_sem_nf": o["paletes_sem_nf"],
            "emissao": pd.to_datetime(o["dt_emissao"], errors="coerce"),
            "encerramento": pd.to_datetime(o["dt_encerramento"], errors="coerce"),
            "ultima_producao": pd.to_datetime(o["ultima_producao"], errors="coerce"),
            "sem_nf_desde": pd.to_datetime(o["sem_nf_desde"], errors="coerce"),
        })
        t["lead"] = _dias(t["encerramento"], t["emissao"]).where(lambda d: d >= 0)
        # A data do Produção é o dia de produção: vai até as 06:00 do dia seguinte (encerrar antes disso = 0).
        t["pronta"] = _dias(t["encerramento"], t["ultima_producao"] + pd.Timedelta(days=1) + INICIO_DO_DIA).clip(lower=0)
        t["_dia_enc"] = t["encerramento"].dt.normalize()
        t["_dia_nf"] = t["sem_nf_desde"].dt.normalize()
        indice.derivados["entregas"] = t
    return indice.derivados["entregas"]


def _filtrar(indice, t, f):
    """As OPs que passam nos filtros de OP (o período é aplicado por quem chama)."""
    m = pd.Series(True, index=t.index)
    planta = chave_da_planta(f.planta) if f.planta else None
    if planta:
        m &= t["op"].isin(indice.ops_por_planta.get(planta, set()))
    ops = ops_das_maquinas(indice, f)
    if ops is not None:
        m &= t["op"].isin(ops)
    if f.op:
        m &= t["op"].isin({normalizar_op(v) for v in valores(f.op)})
    for campo in ("cliente", "faca", "produto"):
        if getattr(f, campo):
            procurados = {normalizar_texto(v) for v in valores(getattr(f, campo))}
            casa = t[campo].fillna("").map(normalizar_texto).isin(procurados)
            if campo == "cliente":
                casa |= t["cliente_producao"].fillna("").map(normalizar_texto).isin(procurados)
            m &= casa
    if f.status:
        if f.status not in FILTRO_STATUS:
            raise ErroAnalise("Status inválido. Use abertas, encerradas, canceladas ou sem_status.")
        m &= mascara_status(t["status_op"], f.status)
    return t[m]


def _no_periodo(serie_dia, inicio, fim):
    if inicio is None:
        return serie_dia.notna()
    return (serie_dia >= pd.Timestamp(inicio)) & (serie_dia <= pd.Timestamp(fim))


# ------------------------------------------------------------------ números

def _d(valor, casas=1):
    return round(float(valor), casas) if valor is not None and pd.notna(valor) else None


def _int(valor):
    return int(round(float(valor))) if valor is not None and pd.notna(valor) else 0


def _pct(parte, todo):
    return round(float(parte) / float(todo) * 100, 1) if todo else None


def _quando(valor):
    return valor.isoformat(timespec="minutes") if pd.notna(valor) else None


def _dia(valor):
    return valor.date().isoformat() if pd.notna(valor) else None


def _texto(valor):
    return None if valor is None or (not isinstance(valor, str) and pd.isna(valor)) else str(valor)


def _faixas(serie, faixas):
    total = int(serie.notna().sum())
    saida = []
    for de, ate, rotulo in faixas:
        dentro = serie >= de
        if ate is not None:
            dentro &= serie < ate
        saida.append({"rotulo": rotulo, "de": de, "ate": ate, "ops": int(dentro.sum()), "pct": _pct(dentro.sum(), total)})
    return {"total": total, "faixas": saida}


# ------------------------------------------------------------------ encerradas e lead time

def _encerradas(indice, f, inicio, fim):
    t = _filtrar(indice, preparar(indice), f)
    t = t[t["encerramento"].notna() & _no_periodo(t["_dia_enc"], inicio, fim)]
    if not f.status:                                   # canceladas só pelo filtro de status
        t = t[t["status_op"] == OP_ENCERRADA]
    return t


def kpis_encerradas(t):
    return {
        "encerradas": int(len(t)),
        "lead_media": _d(t["lead"].mean()), "espera_media": _d(t["pronta"].mean()),
        "com_lead": int(t["lead"].notna().sum()),
        "solicitada": _int(t["qtd_solicitada"].sum()), "entregue": _int(t["qtd_entregue"].sum()),
        "clientes": int(t["cliente"].nunique()),
    }


def tendencia_encerradas(t, inicio, fim, agrupar="auto"):
    """OPs encerradas por dia/semana/mês, com o lead time médio de cada grupo."""
    dias = t["_dia_enc"].dropna()
    if dias.empty:
        return {"agrupar": "dia" if agrupar == "auto" else agrupar, "pontos": []}
    ini = pd.Timestamp(inicio) if inicio else dias.min()
    fim_ = pd.Timestamp(fim) if fim else dias.max()
    if agrupar == "auto":
        duracao = (fim_ - ini).days + 1
        agrupar = "dia" if duracao <= 45 else "semana" if duracao <= 210 else "mes"
    passo = {"dia": "D", "semana": "7D", "mes": "MS"}[agrupar]
    grupos = pd.date_range(inicio_do_grupo(pd.Series([ini]), agrupar)[0],
                           inicio_do_grupo(pd.Series([fim_]), agrupar)[0], freq=passo)
    g = t.assign(_g=inicio_do_grupo(t["_dia_enc"], agrupar)).groupby("_g")
    contagem, media = g.size().reindex(grupos, fill_value=0), g["lead"].mean().reindex(grupos)
    pontos = []
    for grupo in grupos:
        if agrupar == "dia":
            fim_grupo, rotulo = grupo, grupo.strftime("%d/%m")
        elif agrupar == "semana":
            fim_grupo, rotulo = grupo + timedelta(days=6), grupo.strftime("%d/%m")
        else:
            fim_grupo, rotulo = grupo + pd.offsets.MonthEnd(0), f"{MESES[grupo.month - 1]}/{grupo.strftime('%y')}"
        pontos.append({"inicio": max(grupo, ini).date().isoformat(), "fim": min(fim_grupo, fim_).date().isoformat(),
                       "rotulo": rotulo, "encerradas": int(contagem[grupo]), "lead_media": _d(media[grupo])})
    return {"agrupar": agrupar, "pontos": pontos}


def ranking_encerradas(t, dimensao="cliente", medida="media", ordem="pior", limite=None):
    """Lead time por cliente/faca/máquina/produto. "Pior" = mais demorado. A média exige
    `setup_trocas_minimas` OPs (uma OP só não diz nada)."""
    limite = max(1, min(int(limite or regras.valor("rankings.itens")), 50))
    base = t.explode("maquinas").rename(columns={"maquinas": "maquina"}) if dimensao == "maquina" else t
    base = base.dropna(subset=[dimensao])
    if base.empty:
        return {"dimensao": dimensao, "medida": medida, "ordem": ordem, "total": 0, "itens": []}
    tabela = base.groupby(dimensao).agg(encerradas=("op", "nunique"), media=("lead", "mean"), espera=("pronta", "mean"))
    if medida != "encerradas" or ordem == "melhor":
        tabela = tabela[tabela["encerradas"] >= regras.valor("rankings.entregas_minimas")]
    tabela = tabela.dropna(subset=[medida]) if medida != "encerradas" else tabela
    tabela = tabela.assign(_nome=tabela.index.astype(str)).sort_values(
        [medida, "encerradas", "_nome"], ascending=[ordem == "melhor", False, True], kind="stable")
    itens = [{"nome": str(nome), "encerradas": int(r["encerradas"]), "media": _d(r["media"]),
              "espera": _d(r["espera"])} for nome, r in tabela.head(limite).iterrows()]
    return {"dimensao": dimensao, "medida": medida, "ordem": ordem, "total": int(len(tabela)), "itens": itens}


def lista_encerradas(t, limite=LIMITE_LISTA):
    ordenado = t.sort_values("encerramento", ascending=False, kind="stable").head(limite)
    itens = [{"op": r.op, "cliente": _texto(r.cliente), "faca": _texto(r.faca), "produto": _texto(r.produto),
              "planta": _texto(r.planta), "status": _texto(r.status_op), "emissao": _quando(r.emissao),
              "ultima_producao": _dia(r.ultima_producao),
              "encerramento": _quando(r.encerramento), "lead": _d(r.lead),
              "espera": _d(r.pronta), "solicitada": _int(r.qtd_solicitada),
              "entregue": None if pd.isna(r.qtd_entregue) else _int(r.qtd_entregue)}
             for r in ordenado.itertuples()]
    return {"total": int(len(t)), "itens": itens}


def analise_encerradas(indice, f, tendencia_agrupar="auto", ranking_dimensao="cliente", ranking_medida="media",
                       ranking_ordem="pior", ranking_limite=None):
    if tendencia_agrupar not in AGRUPAMENTOS:
        raise ErroAnalise("Agrupamento da tendência inválido.")
    if ranking_dimensao not in DIMENSOES:
        raise ErroAnalise(f"Dimensão do ranking inválida. Use: {', '.join(DIMENSOES)}.")
    if ranking_medida not in MEDIDAS_RANKING:
        raise ErroAnalise(f"Medida do ranking inválida. Use: {', '.join(MEDIDAS_RANKING)}.")
    if ranking_ordem not in ("pior", "melhor"):
        raise ErroAnalise("Ordem do ranking inválida. Use pior ou melhor.")
    if preparar(indice)["encerramento"].isna().all():
        return {"indisponivel": "As datas de encerramento das OPs só vêm do banco (o sistema está lendo as planilhas)."}
    inicio, fim = resolver_periodo(indice, f)
    t = _encerradas(indice, f, inicio, fim)
    atual = kpis_encerradas(t)
    anterior = None
    if periodo_anterior(inicio, fim):
        ant_ini, ant_fim = periodo_anterior(inicio, fim)
        anterior = kpis_encerradas(_encerradas(indice, f, ant_ini, ant_fim))
        anterior["inicio"], anterior["fim"] = ant_ini.isoformat(), ant_fim.isoformat()
    return {
        "periodo": {"inicio": inicio.isoformat() if inicio else None, "fim": fim.isoformat() if fim else None},
        "kpis": {"atual": atual, "anterior": anterior},
        "tendencia": tendencia_encerradas(t, inicio, fim, tendencia_agrupar),
        "ranking": ranking_encerradas(t, ranking_dimensao, ranking_medida, ranking_ordem, ranking_limite),
        "distribuicao": _faixas(t["lead"], FAIXAS_LEAD),
        "lista": lista_encerradas(t),
        "minimo_ops": regras.valor("rankings.entregas_minimas"),
    }


# ------------------------------------------------------------------ paletes sem NF

def _sem_nf(indice, f, inicio, fim):
    t = _filtrar(indice, preparar(indice), f)
    t = t[t["qtd_sem_nf"] > 0]
    return t if inicio is None else t[_no_periodo(t["_dia_nf"], inicio, fim)]


def analise_sem_nf(indice, f, ranking_dimensao="cliente"):
    """Foto de agora: OPs com palete sem NF ainda no estoque. O período filtra pelo lançamento mais antigo."""
    if ranking_dimensao not in DIMENSOES:
        raise ErroAnalise(f"Dimensão do ranking inválida. Use: {', '.join(DIMENSOES)}.")
    if preparar(indice)["qtd_sem_nf"].isna().all():
        return {"indisponivel": "Os paletes sem nota fiscal só vêm do banco (o sistema está lendo as planilhas)."}
    inicio, fim = resolver_periodo(indice, f)
    t = _sem_nf(indice, f, inicio, fim)
    hoje = pd.Timestamp(analises._hoje())
    idade = ((hoje - t["_dia_nf"]).dt.days).clip(lower=0)
    t = t.assign(idade=idade)
    base = t.explode("maquinas").rename(columns={"maquinas": "maquina"}) if ranking_dimensao == "maquina" else t
    por = (base.dropna(subset=[ranking_dimensao]).groupby(ranking_dimensao)
           .agg(pecas=("qtd_sem_nf", "sum"), ops=("op", "nunique"), paletes=("paletes_sem_nf", "sum"), idade=("idade", "max"))
           .sort_values(["pecas", "ops"], ascending=False))
    ordenado = t.sort_values(["idade", "qtd_sem_nf"], ascending=False, kind="stable").head(LIMITE_LISTA)
    return {
        "periodo": {"inicio": inicio.isoformat() if inicio else None, "fim": fim.isoformat() if fim else None},
        "hoje": hoje.date().isoformat(),
        "kpis": {"atual": {
            "pecas": _int(t["qtd_sem_nf"].sum()), "ops": int(len(t)), "paletes": _int(t["paletes_sem_nf"].sum()),
            "clientes": int(t["cliente"].nunique()), "idade_maxima": _int(idade.max()) if len(t) else None,
            "encerradas": int((t["status_op"] == OP_ENCERRADA).sum()),
        }, "anterior": None},
        "ranking": {"dimensao": ranking_dimensao, "itens": [
            {"nome": str(n), "pecas": _int(r["pecas"]), "ops": int(r["ops"]), "paletes": _int(r["paletes"]), "idade": _int(r["idade"])}
            for n, r in por.head(15).iterrows()], "total": int(len(por))},
        "distribuicao": _faixas(idade, FAIXAS_IDADE),
        "lista": {"total": int(len(t)), "itens": [
            {"op": r.op, "cliente": _texto(r.cliente), "faca": _texto(r.faca), "produto": _texto(r.produto),
             "status": _texto(r.status_op), "planta": _texto(r.planta), "pecas": _int(r.qtd_sem_nf),
             "paletes": None if pd.isna(r.paletes_sem_nf) else _int(r.paletes_sem_nf), "desde": _quando(r.sem_nf_desde),
             "idade": None if pd.isna(r.idade) else int(r.idade), "entregue": None if pd.isna(r.qtd_entregue) else _int(r.qtd_entregue),
             "solicitada": _int(r.qtd_solicitada), "encerramento": _quando(r.encerramento)}
            for r in ordenado.itertuples()]},
    }


# ------------------------------------------------------------------ resumo diário

def resumo_do_dia(indice, dia, planta="", setor=""):
    """OPs encerradas num dia e a foto dos paletes sem NF, para o resumo diário. None sem as datas do ERP."""
    t = preparar(indice)
    if t["encerramento"].isna().all():
        return None
    f = analises.Filtros(planta=planta, setor=setor)
    enc = _encerradas(indice, f, dia, dia)
    sem_nf = _sem_nf(indice, f, None, None)
    hoje = pd.Timestamp(analises._hoje())
    idade = (hoje - sem_nf["_dia_nf"]).dt.days
    return {"encerradas": int(len(enc)), "lead_media": _d(enc["lead"].mean()),
            "sem_nf": {"ops": int(len(sem_nf)), "pecas": _int(sem_nf["qtd_sem_nf"].sum()),
                       "mais_de_7_dias": int((idade > 7).sum())}}

