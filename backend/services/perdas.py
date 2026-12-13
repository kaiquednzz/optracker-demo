"""Análise de perdas (tela "Perdas"): quanto se perdeu, por qual motivo, onde e quando.

Regras (design em docs/superpowers/specs/2026-10-08-analise-de-perdas-design.md):
- A perda é a soma das linhas de motivo (DescDet = SETUP, VIRANDO...), como no sistema de produção. Scrap sem motivo não é perda (só desconta das peças boas) e é avisado em
  `qualidade.fora_da_perda`; motivo acima do Scrap é perda.
- O motivo só filtra as perdas; a produção (para a perda %) é a do recorte sem o motivo.
- Tempo por motivo ainda não existe: falta confirmar o que dtinicio/dtfim significam nas linhas de
  motivo. Por isso as medidas são peças, % e OPs afetadas.
"""
from datetime import timedelta

import numpy as np
import pandas as pd

from backend import config
from backend.services import regras, unidades
from backend.services.analises import (NAO_IDENTIFICADO, ErroAnalise, aplicar_filtros,  # noqa: F401
                                       operador_exibido, preparar_producao, resolver_periodo, turno_exibido, valores)
from backend.services.analises import (etapa_da_compmatrizo, ops_envolvidas, periodo_anterior, primeiro_dia,
                                       primeiro_dia_do_producao, so_da_etapa)
from backend.services.indice import eh_motivo, scrap_sem_motivo
from backend.utils import colunas

OUTROS = "Outros motivos"
LIMITE_LANCAMENTOS = 2000
TOP_TENDENCIA = 5
MATRIZ_LINHAS, MATRIZ_COLUNAS = 8, 12

_CHAVE = ["op", "maquina", "_dia", "turno", "turma", "operador", "faca"]
_INFO = ["cliente", "cliente_producao", "produto"]

# dimensão -> coluna da tabela de perdas (e do sistema de produção preparado)
DIMENSOES = {"maquina": "maquina", "faca": "faca", "op": "op", "cliente": "cliente", "produto": "produto",
             "turno": "_turno", "operador": "_operador"}
DIMENSOES_MATRIZ = ("maquina", "faca", "turno", "operador", "cliente")
MEDIDAS_RANKING = ("perda", "perda_pct")
MEDIDAS_PARETO = ("perda", "ops")
AGRUPAMENTOS = ("auto", "dia", "semana", "mes")


# ------------------------------------------------------------------ tabela de perdas por motivo

def montar_tabela(producao):
    """Linhas do sistema de produção -> tabela de perdas por motivo: uma linha por motivo lançado, peças positivas em "perda".

    A perda é a soma dos motivos (indice.eh_motivo), a mesma do resto do sistema. Função pura.
    """
    tipo = producao["status_detalhe"].fillna("").astype(str).str.strip()
    qtd = pd.to_numeric(producao["qtd_produzida"], errors="coerce").abs()
    usar = eh_motivo(tipo.str.casefold()) & qtd.notna() & (qtd != 0)

    colunas = [c for c in (*_CHAVE, *_INFO) if c in producao.columns and c != "_dia"]
    tabela = producao.loc[usar, colunas].copy()
    tabela["_dia"] = (producao.loc[usar, "_dia"] if "_dia" in producao.columns
                      else pd.to_datetime(producao.loc[usar, "data"], errors="coerce").dt.normalize())
    tabela["motivo"] = tipo[usar]
    tabela["perda"] = qtd[usar]
    tabela["_turno"] = turno_exibido(tabela["turno"])
    tabela["_operador"] = operador_exibido(tabela["operador"])
    return tabela.reset_index(drop=True)


def _montada(indice):
    if "perdas" not in indice.derivados:
        # O índice é trocado inteiro a cada recarga: a tabela guardada nele nunca fica velha.
        indice.derivados["perdas"] = montar_tabela(preparar_producao(indice))
    return indice.derivados["perdas"]


def tabela_de_perdas(indice):
    return _montada(indice)


# ------------------------------------------------------------------ números

def _int(valor):
    return int(round(float(valor))) if pd.notna(valor) else 0


def _num(valor):
    """Peças de um lançamento: inteiro quando é inteiro (o sistema de produção às vezes tem frações, ex.: 4,4)."""
    valor = float(valor)
    return int(valor) if valor.is_integer() else round(valor, 2)


def _pct(parte, todo, casas=1):
    return round(float(parte) / float(todo) * 100, casas) if todo and todo > 0 else None


def inteiros_que_fecham(valores_, total=None):
    """Arredonda cada parte para inteiro sem perder o total (maiores restos), para a soma bater na tela."""
    v = np.asarray(list(valores_), dtype=float)
    if not len(v):
        return []
    total = _int(v.sum()) if total is None else total
    base = np.floor(v)
    resto = int(total - base.sum())
    if resto > 0:
        base[np.argsort(-(v - base), kind="stable")[:resto]] += 1
    return [int(x) for x in base]


# ------------------------------------------------------------------ recorte

def _recorte(indice, f, motivos, excluidos, periodo):
    """(perdas por motivo, linhas do sistema de produção) que passam nos filtros.

    Os motivos escolhidos (`motivos`) e os tirados da análise (`excluidos`) só cortam as perdas: a
    produção (para a perda %) continua a do recorte inteiro.
    """
    perdas = aplicar_filtros(indice, f, periodo, linhas=tabela_de_perdas(indice))
    if motivos:
        perdas = perdas[perdas["motivo"].isin(motivos)]
    if excluidos:
        perdas = perdas[~perdas["motivo"].isin(excluidos)]
    return perdas, aplicar_filtros(indice, f, periodo)


def _principal(perdas, coluna):
    if perdas.empty:
        return None
    somas = perdas.groupby(coluna)["perda"].sum()
    nome = somas.idxmax()
    return {"nome": str(nome), "perda": _int(somas[nome]), "pct": _pct(somas[nome], somas.sum())}


def kpis(perdas, linhas, com_motivo, indice=None):
    """Sem filtro de motivo (nem motivo tirado), a perda é a do recorte (a mesma do painel e da OP).
    Com o índice, também por etapa (setor, na ordem do processo): a perda % só faz sentido dentro de uma etapa."""
    perda = float(perdas["perda"].sum()) if com_motivo else float(linhas["_perda"].sum())
    producao = float(linhas["_producao"].sum())
    dias = int(perdas.loc[perdas["perda"] > 0, "_dia"].nunique())
    return {
        "perda": _int(perda), "producao": _int(producao), "perda_pct": _pct(perda, producao, 2),
        "ops": int(linhas["op"].nunique()), "ops_com_perda": int(perdas["op"].nunique()),
        "motivo_principal": _principal(perdas, "motivo"), "maquina_principal": _principal(perdas, "maquina"),
        "dias_com_perda": dias, "media_dia": _int(perdas["perda"].sum() / dias) if dias else 0,
        "por_etapa": [] if indice is None else _por_etapa(indice, perdas, linhas, com_motivo),
    }


def _por_etapa(indice, perdas, linhas, com_motivo):
    """Perda e produção por etapa. Com motivo filtrado, a perda é a dos motivos que ficaram (a produção, a do recorte)."""
    if not com_motivo:
        return unidades.por_etapa(indice, linhas)
    base = linhas[["maquina", "_producao"]].assign(_perda=0.0)
    extra = perdas[["maquina", "perda"]].rename(columns={"perda": "_perda"}).assign(_producao=0.0)
    return unidades.por_etapa(indice, pd.concat([base, extra[["maquina", "_producao", "_perda"]]], ignore_index=True))


# ------------------------------------------------------------------ visuais

def pareto(perdas, producao, medida="perda"):
    """Motivos do maior para o menor, com a parte da perda, o acumulado e quanto custam da produção."""
    if perdas.empty:
        return {"medida": medida, "total": 0, "itens": []}
    g = perdas.groupby("motivo").agg(perda=("perda", "sum"), ops=("op", "nunique"), maquinas=("maquina", "nunique"))
    g = g.sort_values([medida, "perda"], ascending=False, kind="stable")
    total = float(g["perda"].sum())
    pecas = inteiros_que_fecham(g["perda"])
    itens, acumulado = [], 0.0
    for (nome, r), inteiro in zip(g.iterrows(), pecas):
        acumulado += r["perda"]
        itens.append({"nome": str(nome), "perda": inteiro, "pct": _pct(r["perda"], total),
                      "acumulado": _pct(min(acumulado, total), total), "pct_producao": _pct(r["perda"], producao, 2),
                      "ops": int(r["ops"]), "maquinas": int(r["maquinas"])})
    return {"medida": medida, "total": sum(pecas), "itens": itens}


def inicio_do_grupo(dias, agrupar):
    if agrupar == "semana":
        return dias - pd.to_timedelta(dias.dt.weekday, unit="D")
    if agrupar == "mes":
        return dias.dt.to_period("M").dt.to_timestamp()
    return dias


MESES = ("jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez")


def tendencia(perdas, linhas, inicio, fim, agrupar="auto"):
    """Perda por dia/semana/mês, empilhada pelos maiores motivos, com a perda % da produção."""
    dias = pd.concat([perdas["_dia"], linhas["_dia"]]).dropna()
    if dias.empty:
        return {"agrupar": "dia" if agrupar == "auto" else agrupar, "motivos": [], "pontos": []}
    ini = pd.Timestamp(inicio) if inicio else dias.min()
    fim_ = pd.Timestamp(fim) if fim else dias.max()
    if agrupar == "auto":
        duracao = (fim_ - ini).days + 1
        agrupar = "dia" if duracao <= 45 else "semana" if duracao <= 210 else "mes"
    passo = {"dia": "D", "semana": "7D", "mes": "MS"}[agrupar]
    grupos = pd.date_range(inicio_do_grupo(pd.Series([ini]), agrupar)[0],
                           inicio_do_grupo(pd.Series([fim_]), agrupar)[0], freq=passo)

    com_dia = perdas.dropna(subset=["_dia"])
    principais = com_dia.groupby("motivo")["perda"].sum().nlargest(TOP_TENDENCIA).index.tolist()
    motivo = com_dia["motivo"].where(com_dia["motivo"].isin(principais), OUTROS)
    tabela = (com_dia.assign(_g=inicio_do_grupo(com_dia["_dia"], agrupar), _m=motivo)
              .pivot_table(index="_g", columns="_m", values="perda", aggfunc="sum", fill_value=0)
              .reindex(grupos, fill_value=0))
    ordem = [m for m in principais + [OUTROS] if m in tabela.columns]
    tabela = tabela.reindex(columns=ordem, fill_value=0)
    producao = (linhas.dropna(subset=["_dia"]).groupby(inicio_do_grupo(linhas["_dia"].dropna(), agrupar))["_producao"]
                .sum().reindex(grupos, fill_value=0))

    totais = tabela.sum(axis=1)
    inteiros = inteiros_que_fecham(totais)
    pontos = []
    for (grupo, partes), total, inteiro in zip(tabela.iterrows(), totais, inteiros):
        if agrupar == "dia":
            fim_grupo, rotulo = grupo, grupo.strftime("%d/%m")
        elif agrupar == "semana":
            fim_grupo, rotulo = grupo + timedelta(days=6), grupo.strftime("%d/%m")
        else:
            fim_grupo, rotulo = grupo + pd.offsets.MonthEnd(0), f"{MESES[grupo.month - 1]}/{grupo.strftime('%y')}"
        pontos.append({
            "inicio": max(grupo, ini).date().isoformat(), "fim": min(fim_grupo, fim_).date().isoformat(),
            "rotulo": rotulo, "perda": inteiro, "producao": _int(producao[grupo]),
            "perda_pct": _pct(total, producao[grupo], 2),
            "partes": dict(zip(ordem, inteiros_que_fecham(partes.to_numpy(), inteiro))),
        })
    return {"agrupar": agrupar, "motivos": ordem, "pontos": pontos}


def matriz(perdas, dimensao="maquina"):
    """Mapa de calor: peças perdidas por motivo (linhas) × máquina/faca/turno/operador/cliente (colunas)."""
    coluna = DIMENSOES[dimensao]
    base = perdas.dropna(subset=[coluna])
    vazio = {"dimensao": dimensao, "linhas": [], "colunas": [], "celulas": []}
    if base.empty:
        return vazio
    linhas = base.groupby("motivo")["perda"].sum().nlargest(MATRIZ_LINHAS).index.tolist()
    colunas = base.groupby(coluna)["perda"].sum().nlargest(MATRIZ_COLUNAS).index.tolist()
    total = float(base["perda"].sum())
    somas = (base[base["motivo"].isin(linhas) & base[coluna].isin(colunas)]
             .groupby(["motivo", coluna])["perda"].sum())
    celulas = [[{"perda": _int(somas[(m, c)]), "pct": _pct(somas[(m, c)], total)} if (m, c) in somas.index else None
                for c in colunas] for m in linhas]
    return {"dimensao": dimensao, "linhas": [str(m) for m in linhas], "colunas": [str(c) for c in colunas],
            "celulas": celulas}


def ranking(indice, perdas, linhas, dimensao="maquina", medida="perda", ordem="pior", limite=None):
    """Onde a perda acontece: cada item com peças, perda % da produção e o motivo principal."""
    coluna = DIMENSOES[dimensao]
    limite = max(1, min(int(limite or regras.valor("rankings.itens")), 50))
    tabela = pd.concat([perdas.groupby(coluna)["perda"].sum().rename("perda"),
                        linhas.groupby(coluna)["_producao"].sum().rename("producao"),
                        perdas.groupby(coluna)["op"].nunique().rename("ops")], axis=1).fillna(0)
    tabela = tabela[(tabela["perda"] > 0) | (tabela["producao"] > 0)]
    # Por operador, só a perda lançada: as peças boas vêm com outro operador (analises.SEM_RANKING_POR_OPERADOR),
    # então a produção e a perda % dele não existem.
    sem_producao = dimensao == "operador"
    if sem_producao:
        tabela = tabela[tabela["perda"] > 0].assign(producao=np.nan)
    with np.errstate(divide="ignore", invalid="ignore"):
        tabela["perda_pct"] = np.where(tabela["producao"] > 0, tabela["perda"] / tabela["producao"] * 100, np.nan)
    # Perda % (e qualquer "melhor") exige produção mínima: 3 peças com 3 perdidas não lideram nada.
    if not sem_producao and (medida == "perda_pct" or ordem == "melhor"):
        tabela = tabela[tabela["producao"] >= regras.valor("rankings.producao_minima")]
    tabela = tabela.dropna(subset=[medida])
    tabela = tabela.assign(_nome=tabela.index.astype(str)).sort_values(
        [medida, "perda", "_nome"], ascending=[ordem == "melhor", ordem == "melhor", True], kind="stable")

    escolhidos = tabela.head(limite)
    envolvidas = ops_envolvidas(perdas, coluna, escolhidos.index, "perda")
    por_motivo = perdas[perdas[coluna].isin(escolhidos.index)].groupby([coluna, "motivo"])["perda"].sum()
    itens = []
    for nome, r in escolhidos.iterrows():
        item = {"nome": str(nome), "perda": _int(r["perda"]), "producao": None if sem_producao else _int(r["producao"]),
                "perda_pct": None if pd.isna(r["perda_pct"]) else round(float(r["perda_pct"]), 2),
                "ops": int(r["ops"]), "motivo_principal": None, "ops_envolvidas": envolvidas.get(nome, [])}
        if r["perda"] > 0 and nome in por_motivo.index.get_level_values(0):
            motivos = por_motivo.loc[nome]
            item["motivo_principal"] = {"nome": str(motivos.idxmax()), "pct": _pct(motivos.max(), r["perda"])}
        if dimensao == "op" and nome in indice.ops_por_numero.index:
            cliente = indice.ops_por_numero.at[nome, "cliente"]
            item["detalhe"] = cliente if isinstance(cliente, str) else None
        itens.append(item)
    return {"dimensao": dimensao, "medida": medida, "ordem": ordem, "total": int(len(tabela)), "itens": itens}


RECORRENCIA_DIAS = 31      # a matriz mostra no máximo os últimos 31 dias do período
RECORRENCIA_LINHAS = 12


def recorrencia(tabela, linhas, inicio, fim, coluna="motivo", medida="perda"):
    """Problemas que voltam: o mesmo motivo (ou tipo de parada) na mesma máquina em vários dias. Uma linha por
    máquina × motivo com dias_com (dias com o problema), dias_trabalhados (dias em que a máquina produziu, no sistema de produção, ou
    teve o problema), a maior sequência de dias TRABALHADOS seguidos com ele e o valor de cada dia. Só entra o que
    apareceu em 2 dias ou mais; ordem = nº de dias, depois o total. `linhas` = as do sistema de produção do mesmo recorte."""
    dias_t = pd.to_datetime(tabela["_dia"])
    if fim is None:
        fim = dias_t.max().date() if len(tabela) else None
    vazio = {"dias": [], "linhas": [], "total": 0, "cortado": False}
    if fim is None:
        return vazio
    ini = max(inicio, fim - timedelta(days=RECORRENCIA_DIAS - 1)) if inicio else fim - timedelta(days=RECORRENCIA_DIAS - 1)
    ini_ts, fim_ts = pd.Timestamp(ini), pd.Timestamp(fim)
    t = tabela[(dias_t >= ini_ts) & (dias_t <= fim_ts) & (tabela[medida] > 0)]
    por = t.groupby(["maquina", coluna, "_dia"])[medida].sum()
    if por.empty:
        return {**vazio, "dias": [d.date().isoformat() for d in pd.date_range(ini_ts, fim_ts)]}
    l = linhas[(linhas["_dia"] >= ini_ts) & (linhas["_dia"] <= fim_ts) & (linhas["_producao"] > 0)]
    produziu = l.groupby("maquina")["_dia"].agg(lambda s: set(s))
    itens = []
    for (maquina, nome), serie in por.groupby(level=[0, 1]):
        com = {d for d in serie.index.get_level_values(2)}
        if len(com) < 2:
            continue
        trabalhados = sorted(set(produziu.get(maquina, set())) | com)
        seq = melhor = 0
        for d in trabalhados:
            seq = seq + 1 if d in com else 0
            melhor = max(melhor, seq)
        itens.append({"maquina": str(maquina), "nome": str(nome), "dias_com": len(com), "dias_trabalhados": len(trabalhados),
                      "sequencia": melhor, "total": _int(serie.sum()),
                      "valores": {d.date().isoformat(): _int(v) for d, v in zip(serie.index.get_level_values(2), serie)},
                      "trabalhados": [d.date().isoformat() for d in trabalhados if d not in com]})
    itens.sort(key=lambda i: (-i["dias_com"], -i["total"], i["maquina"], i["nome"]))
    return {"dias": [d.date().isoformat() for d in pd.date_range(ini_ts, fim_ts)], "linhas": itens[:RECORRENCIA_LINHAS],
            "total": len(itens), "cortado": bool(inicio is None or inicio < ini)}


def _texto(valor):
    return None if valor is None or (not isinstance(valor, str) and pd.isna(valor)) else str(valor)


def lancamentos(perdas, limite=LIMITE_LANCAMENTOS):
    """Cada perda por motivo, da mais recente para a mais antiga (as maiores primeiro no mesmo dia)."""
    o = perdas.sort_values(["_dia", "perda"], ascending=[False, False], na_position="last", kind="stable").head(limite)
    itens = colunas.linhas({
        "data": colunas.dias(o["_dia"]), "op": colunas.textos(o["op"]), "maquina": colunas.textos(o["maquina"]),
        "faca": colunas.textos(o["faca"]), "cliente": colunas.textos(o["cliente"]), "produto": colunas.textos(o["produto"]),
        "turno": colunas.textos(o["_turno"]), "operador": colunas.textos(o["_operador"]), "motivo": o["motivo"].tolist(),
        "perda": colunas.com(_num, o["perda"])})
    return {"total": int(len(perdas)), "perda": _int(perdas["perda"].sum()), "itens": itens}


# ------------------------------------------------------------------ tela

def _validar(opcao, permitidas, nome):
    if opcao not in permitidas:
        raise ErroAnalise(f"{nome} inválido. Use: {', '.join(permitidas)}.")


def analise(indice, f, motivo="", pareto_medida="perda", tendencia_agrupar="auto", matriz_dimensao="maquina",
            ranking_dimensao="maquina", ranking_medida="perda", ranking_ordem="pior", ranking_limite=None,
            motivo_excluir="", etapa=""):
    """Tudo o que a tela "Perdas" mostra, para os filtros dados (os do painel + motivo/turno/operador).
    `etapa` = em que etapa os gráficos que comparam peças são feitos (analises.etapa_da_compmatrizo); os indicadores
    e a lista de lançamentos seguem o recorte inteiro.

    `motivo` = só estes motivos; `motivo_excluir` = tirar estes motivos da análise (vários com "|").
    """
    _validar(pareto_medida, MEDIDAS_PARETO, "Medida do Pareto")
    _validar(tendencia_agrupar, AGRUPAMENTOS, "Agrupamento da tendência")
    _validar(matriz_dimensao, DIMENSOES_MATRIZ, "Dimensão do mapa")
    _validar(ranking_dimensao, tuple(DIMENSOES), "Dimensão do ranking")
    _validar(ranking_medida, MEDIDAS_RANKING, "Medida do ranking")
    _validar(ranking_ordem, ("pior", "melhor"), "Ordem do ranking")
    if ranking_dimensao == "operador" and ranking_medida == "perda_pct":
        raise ErroAnalise("Por operador, só as peças perdidas: no sistema de produção a perda e as peças boas vêm lançadas por "
                          "operadores diferentes.")

    inicio, fim = resolver_periodo(indice, f)
    motivos, excluidos = valores(motivo), valores(motivo_excluir)
    com_motivo = bool(motivos or excluidos)   # a perda deixa de ser o Scrap inteiro
    perdas, linhas = _recorte(indice, f, motivos, excluidos, (inicio, fim))
    atual = kpis(perdas, linhas, com_motivo, indice)
    anterior = None
    desde = primeiro_dia_do_producao(indice)
    if periodo_anterior(inicio, fim, desde):
        ant_ini, ant_fim = periodo_anterior(inicio, fim, desde)
        anterior = kpis(*_recorte(indice, f, motivos, excluidos, (ant_ini, ant_fim)), com_motivo, indice)
        anterior["inicio"], anterior["fim"] = ant_ini.isoformat(), ant_fim.isoformat()

    escolhida, etapas = etapa_da_compmatrizo(indice, linhas, etapa)
    p_cmp, l_cmp = so_da_etapa(indice, perdas, escolhida), so_da_etapa(indice, linhas, escolhida)
    producao = float(l_cmp["_producao"].sum())
    return {
        "periodo": {"inicio": inicio.isoformat() if inicio else None, "fim": fim.isoformat() if fim else None},
        "kpis": {"atual": atual, "anterior": anterior},
        "compmatrizo": {"etapa": escolhida, "etapas": etapas, "unidade": unidades.do_setor(indice, escolhida) if escolhida else None,
                       "perda": _int(p_cmp["perda"].sum()) if escolhida else None},
        "pareto": pareto(p_cmp, producao, pareto_medida),
        "tendencia": tendencia(p_cmp, l_cmp, inicio, fim, tendencia_agrupar),
        "matriz": matriz(p_cmp, matriz_dimensao),
        "ranking": ranking(indice, p_cmp, l_cmp, ranking_dimensao, ranking_medida, ranking_ordem, ranking_limite),
        "lancamentos": lancamentos(perdas),
        "recorrencia": recorrencia(p_cmp, l_cmp, inicio, fim),
        # Scrap lançado sem motivo no recorte: não é perda (como no sistema de produção), só desconta das peças boas.
        # Mala = folha separada passando: fora da perda e das %, só a sombra para saber que teve.
        "qualidade": {"fora_da_perda": _int(scrap_sem_motivo(linhas)), "mala": _int(linhas["_mala"].sum())},
        "ranking_producao_minima": regras.valor("rankings.producao_minima"),
    }


def _ordem_natural(texto):
    return (not texto.isdigit(), int(texto) if texto.isdigit() else 0, texto)


def opcoes(indice):
    """Listas dos segmentadores próprios da tela: motivos e operadores (dos que mais perdem) e turnos."""
    t = tabela_de_perdas(indice)
    motivos = t.groupby("motivo")["perda"].sum().sort_values(ascending=False)
    operadores = t.groupby("_operador")["perda"].sum().sort_values(ascending=False)
    turnos = sorted(preparar_producao(indice)["_turno"].dropna().unique().tolist(), key=_ordem_natural)
    return {
        "motivos": [{"nome": str(m), "perda": _int(v)} for m, v in motivos.items()],
        "operadores": [{"nome": str(o)} for o in operadores.index],
        "turnos": [{"nome": str(t_)} for t_ in turnos],
    }
