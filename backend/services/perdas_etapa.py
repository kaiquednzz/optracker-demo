"""Perdas por etapa (aba "Etapas" da tela Perdas): em que etapa a máquina estava quando a perda foi lançada.

Regras (design em docs/superpowers/specs/2026-10-09-perdas-por-etapa-design.md):
- Fonte opcional "perdas_etapa": um lançamento de perda por linha, com o código de status que a MÁQUINA estava
  rodando no instante do lançamento (o operador lança a perda em cima da etapa atual). Só o banco tem esse
  horário; nas bases, só o demo.
- Etapa (nível de cima): Setup = grupo SETUP ou código SETUP; Produção = classificação
  "Produção" do sistema de produção; Paradas = o resto (o grupo do sistema de produção fica como detalhe); Não identificada = sem código.
- O total sem filtro de etapa/código é o mesmo Scrap da aba Motivos (Conferido: peças = ABS(Qty)).
  A perda é a soma dos motivos (indice.py): `limitar_a_perda` corta o Scrap sem motivo dos lançamentos.
- O motivo não entra aqui: a etapa é o que importa.
"""
from datetime import timedelta

import numpy as np
import pandas as pd

from backend import config
from backend.services import regras
from backend.services.analises import (ErroAnalise, aplicar_filtros, operador_exibido, preparar_producao, resolver_periodo,
                                       turno_exibido, valores)
from backend.services.analises import dia_de_producao, periodo_anterior, primeiro_dia
from backend.services.indice import _limpar_texto
from backend.services.perdas import AGRUPAMENTOS, MESES, inicio_do_grupo, inteiros_que_fecham
from backend.utils import colunas
from backend.utils.texto import normalizar_texto

SETUP, PRODUCAO, PARADAS, NAO_IDENTIFICADA = "Setup", "Produção", "Paradas", "Não identificada"
ETAPAS = (SETUP, PRODUCAO, PARADAS, NAO_IDENTIFICADA)
SEM_CODIGO = "Sem código no horário"
LIMITE_LANCAMENTOS = 2000
MATRIZ_LINHAS, MATRIZ_COLUNAS = 8, 12

DIMENSOES = {"maquina": "maquina", "faca": "faca", "op": "op", "cliente": "cliente", "produto": "produto",
             "turno": "_turno", "operador": "_operador"}
DIMENSOES_MATRIZ = ("maquina", "faca", "turno", "operador", "cliente")
MEDIDAS_RANKING = ("perda", "setup")

_TEXTOS = ("maquina", "codigo", "grupo", "classificacao", "turma", "operador", "faca", "cliente", "produto")


class PerdasEtapaIndisponivel(LookupError):
    """A fonte de perdas por etapa não foi lida (a mensagem diz por quê)."""


# ------------------------------------------------------------------ etapa e preparo

def _chave(serie):
    return serie.map(lambda v: normalizar_texto(v) if isinstance(v, str) else "")


def etapas_de(codigo, grupo, classificacao):
    """Séries (código, grupo e classificação do sistema de produção) -> etapa de cada linha. Função pura."""
    cod, grp, cls = _chave(codigo), _chave(grupo), _chave(classificacao)
    grupos = {normalizar_texto(g) for g in config.GRUPOS_DE_TEMPO}
    codigos = {normalizar_texto(c) for c in config.CODIGOS_DE_SETUP}
    return pd.Series(np.select(
        [cod == "", grp.isin(grupos) | cod.isin(codigos), cls == normalizar_texto(config.CLASSIFICACAO_PRODUCAO)],
        [NAO_IDENTIFICADA, SETUP, PRODUCAO], PARADAS), index=codigo.index)


def etapa_de(codigo, grupo=None, classificacao=None):
    """A etapa de UM lançamento (para testes e leitura): ver etapas_de."""
    return etapas_de(pd.Series([codigo]), pd.Series([grupo]), pd.Series([classificacao])).iloc[0]


def preparar(tabela, ops=None):
    """Fonte "perdas_etapa" padronizada -> lançamentos com etapa e as colunas dos filtros. Função pura.

    `ops` (o resumo por OP do índice, indexado pela OP) troca o cliente pelo principal (o do Apontamentos), como
    no resto das telas; o do sistema de produção fica em "cliente_producao". Faca e produto vazios vêm da OP.
    """
    t = tabela.reset_index(drop=True).copy()
    for coluna in _TEXTOS:
        t[coluna] = _limpar_texto(t[coluna]) if coluna in t else None
    t["perda"] = pd.to_numeric(t["perda"], errors="coerce").abs()
    t["lancado_em"] = pd.to_datetime(t["lancado_em"], errors="coerce")
    t = t[t["lancado_em"].notna() & (t["perda"] > 0)].reset_index(drop=True)
    # Dia = o dia de produção (06:00–06:00) do lançamento, o mesmo das linhas do sistema de produção.
    dia = pd.to_datetime(t["data"], errors="coerce").dt.normalize() if "data" in t else None
    pelo_horario = dia_de_producao(t["lancado_em"])
    t["_dia"] = dia.fillna(pelo_horario) if dia is not None else pelo_horario
    t["etapa"] = etapas_de(t["codigo"], t["grupo"], t["classificacao"])
    t["codigo"] = t["codigo"].fillna(SEM_CODIGO)
    t["cliente_producao"] = t["cliente"]
    if ops is not None and len(ops):
        for coluna in ("cliente", "faca", "produto"):
            if coluna in ops:
                da_op = t["op"].map(ops[coluna])
                t[coluna] = da_op.fillna(t[coluna]) if coluna == "cliente" else t[coluna].fillna(da_op)
    t["_turno"] = turno_exibido(t["turno"])
    t["_operador"] = operador_exibido(t["operador"])
    return t


_CHAVE_TETO = ["op", "maquina", "_dia", "_turno"]


def limitar_a_perda(t, producao):
    """Lançamentos preparados -> só as peças que são perda (Scrap sem motivo sai). Função pura.

    Os lançamentos não dizem qual Scrap tem motivo: o teto de cada OP × máquina × dia × turno é a perda do
    Produção (`_perda`, a soma dos motivos), coberto na ordem dos lançamentos; o que passa dele sai. Sem par no
    Produção, fica como veio. (Motivo acima do Scrap não tem lançamento para mostrar: aí a aba fica abaixo.)
    """
    if t.empty or "_perda" not in producao:
        return t
    linhas = producao[(producao["_perda"] > 0) | (producao["_scrap"] > 0)]   # só Scrap sem motivo = teto 0
    teto = linhas.groupby([linhas[c] for c in _CHAVE_TETO], dropna=False)["_perda"].sum()
    t = t.sort_values("lancado_em", kind="stable")
    chave = pd.MultiIndex.from_frame(t[_CHAVE_TETO])
    limite = pd.Series(teto.reindex(chave).to_numpy(), index=t.index).fillna(np.inf)
    antes = t.groupby(_CHAVE_TETO, dropna=False)["perda"].cumsum() - t["perda"]
    t = t.assign(perda=np.minimum(t["perda"], (limite - antes).clip(lower=0)))
    return t[t["perda"] > 0].sort_index().reset_index(drop=True)


def _preparadas(indice):
    if indice.perdas_etapa is None:
        raise PerdasEtapaIndisponivel(indice.erro_perdas_etapa or "As perdas por etapa não foram lidas.")
    if "perdas_etapa" not in indice.derivados:
        # O índice é trocado inteiro a cada recarga: o que é guardado nele nunca fica velho.
        indice.derivados["perdas_etapa"] = limitar_a_perda(preparar(indice.perdas_etapa, indice.ops_por_numero),
                                                           preparar_producao(indice))
    return indice.derivados["perdas_etapa"]


def lancamentos_com_etapa(indice):
    """Todos os lançamentos preparados, ou None se a fonte não está disponível (Raio-X do setup)."""
    try:
        return _preparadas(indice)
    except PerdasEtapaIndisponivel:
        return None


def perda_nos_trechos(lancamentos, maquina, inicios, fins):
    """Peças lançadas na máquina durante cada trecho [início, fim). None se não há a fonte."""
    if lancamentos is None:
        return [None] * len(inicios)
    da_maquina = lancamentos[lancamentos["maquina"] == maquina]
    return [float(da_maquina.loc[(da_maquina["lancado_em"] >= ini) & (da_maquina["lancado_em"] < fim), "perda"].sum())
            for ini, fim in zip(inicios, fins)]


# ------------------------------------------------------------------ números

def _int(valor):
    return int(round(float(valor))) if pd.notna(valor) else 0


def _num(valor):
    """Peças de um lançamento: inteiro quando é inteiro (o sistema de produção às vezes tem frações)."""
    valor = float(valor)
    return int(valor) if valor.is_integer() else round(valor, 2)


def _pct(parte, todo, casas=1):
    return round(float(parte) / float(todo) * 100, casas) if todo and todo > 0 else None


def _texto(valor):
    return None if valor is None or (not isinstance(valor, str) and pd.isna(valor)) else str(valor)


# ------------------------------------------------------------------ recorte

def _recorte(indice, f, etapas, codigos, excluidos, periodo):
    t = aplicar_filtros(indice, f, periodo, linhas=_preparadas(indice))
    if etapas:
        t = t[t["etapa"].isin(etapas)]
    if codigos:
        t = t[t["codigo"].isin(codigos)]
    if excluidos:
        t = t[~t["codigo"].isin(excluidos)]
    return t


def _principal(t, coluna):
    if t.empty:
        return None
    somas = t.groupby(coluna)["perda"].sum()
    nome = somas.idxmax()
    item = {"nome": str(nome), "perda": _int(somas[nome]), "pct": _pct(somas[nome], somas.sum())}
    if coluna == "codigo":
        item["etapa"] = str(t.loc[t["codigo"] == nome, "etapa"].iloc[0])
    return item


def kpis(t):
    total = float(t["perda"].sum())
    por_etapa = t.groupby("etapa")["perda"].sum()
    dias = int(t["_dia"].nunique())
    etapas = {e: {"perda": _int(por_etapa.get(e, 0)), "pct": _pct(por_etapa.get(e, 0), total),
                  "lancamentos": int((t["etapa"] == e).sum())} for e in ETAPAS}
    return {
        "perda": _int(total), "lancamentos": int(len(t)), "etapas": etapas,
        "pct_setup": etapas[SETUP]["pct"], "pct_producao": etapas[PRODUCAO]["pct"], "pct_paradas": etapas[PARADAS]["pct"],
        "codigos": int(t["codigo"].nunique()), "ops": int(t["op"].nunique()), "maquinas": int(t["maquina"].nunique()),
        "dias_com_perda": dias, "media_dia": _int(total / dias) if dias else None,
        "codigo_principal": _principal(t, "codigo"), "codigo_setup_principal": _principal(t[t["etapa"] == SETUP], "codigo"),
        "maquina_principal": _principal(t, "maquina"),
    }


# ------------------------------------------------------------------ visuais

def composicao(t):
    """A perda repartida pelas etapas (na ordem fixa: Setup, Produção, Paradas, Não identificada)."""
    total = float(t["perda"].sum())
    g = t.groupby("etapa").agg(perda=("perda", "sum"), lancamentos=("perda", "size"), codigos=("codigo", "nunique"))
    g = g.reindex([e for e in ETAPAS if e in g.index])
    inteiros = inteiros_que_fecham(g["perda"])
    return {"total": sum(inteiros), "itens": [
        {"nome": str(e), "perda": n, "pct": _pct(r["perda"], total), "lancamentos": int(r["lancamentos"]),
         "codigos": int(r["codigos"])} for (e, r), n in zip(g.iterrows(), inteiros)]}


def pareto(t):
    """Códigos do maior para o menor (com a etapa de cada um), a parte da perda e o acumulado."""
    if t.empty:
        return {"total": 0, "itens": []}
    g = t.groupby("codigo").agg(perda=("perda", "sum"), lancamentos=("perda", "size"), etapa=("etapa", "first"),
                                grupo=("grupo", "first"), maquinas=("maquina", "nunique"), ops=("op", "nunique"))
    g = g.sort_values(["perda", "lancamentos"], ascending=False, kind="stable")
    total = float(g["perda"].sum())
    inteiros = inteiros_que_fecham(g["perda"])
    itens, acumulado = [], 0.0
    for (nome, r), inteiro in zip(g.iterrows(), inteiros):
        acumulado += r["perda"]
        itens.append({"nome": str(nome), "etapa": str(r["etapa"]), "grupo": _texto(r["grupo"]), "perda": inteiro,
                      "pct": _pct(r["perda"], total), "acumulado": _pct(min(acumulado, total), total),
                      "lancamentos": int(r["lancamentos"]), "maquinas": int(r["maquinas"]), "ops": int(r["ops"])})
    return {"total": sum(inteiros), "itens": itens}


def tendencia(t, inicio, fim, agrupar="auto"):
    """Perda por dia/semana/mês, empilhada pelas etapas, com a % lançada no setup."""
    dias = t["_dia"].dropna()
    if dias.empty:
        return {"agrupar": "dia" if agrupar == "auto" else agrupar, "etapas": [], "pontos": []}
    ini = pd.Timestamp(inicio) if inicio else dias.min()
    fim_ = pd.Timestamp(fim) if fim else dias.max()
    if agrupar == "auto":
        duracao = (fim_ - ini).days + 1
        agrupar = "dia" if duracao <= 45 else "semana" if duracao <= 210 else "mes"
    passo = {"dia": "D", "semana": "7D", "mes": "MS"}[agrupar]
    grupos = pd.date_range(inicio_do_grupo(pd.Series([ini]), agrupar)[0],
                           inicio_do_grupo(pd.Series([fim_]), agrupar)[0], freq=passo)
    tabela = (t.assign(_g=inicio_do_grupo(t["_dia"], agrupar))
              .pivot_table(index="_g", columns="etapa", values="perda", aggfunc="sum", fill_value=0)
              .reindex(grupos, fill_value=0))
    ordem = [e for e in ETAPAS if e in tabela.columns]
    tabela = tabela.reindex(columns=ordem, fill_value=0)
    lancamentos = t.groupby(inicio_do_grupo(t["_dia"], agrupar)).size().reindex(grupos, fill_value=0)
    totais = tabela.sum(axis=1)
    inteiros = inteiros_que_fecham(totais)
    pontos = []
    for (grupo, partes), inteiro in zip(tabela.iterrows(), inteiros):
        if agrupar == "dia":
            fim_grupo, rotulo = grupo, grupo.strftime("%d/%m")
        elif agrupar == "semana":
            fim_grupo, rotulo = grupo + timedelta(days=6), grupo.strftime("%d/%m")
        else:
            fim_grupo, rotulo = grupo + pd.offsets.MonthEnd(0), f"{MESES[grupo.month - 1]}/{grupo.strftime('%y')}"
        pontos.append({
            "inicio": max(grupo, ini).date().isoformat(), "fim": min(fim_grupo, fim_).date().isoformat(),
            "rotulo": rotulo, "perda": inteiro, "lancamentos": int(lancamentos[grupo]),
            "pct_setup": _pct(partes.get(SETUP, 0), partes.sum()),
            "partes": dict(zip(ordem, inteiros_que_fecham(partes.to_numpy(), inteiro))),
        })
    return {"agrupar": agrupar, "etapas": ordem, "pontos": pontos}


def matriz(t, dimensao="maquina"):
    """Mapa de calor: peças perdidas por código (linhas) × máquina/faca/turno/operador/cliente (colunas)."""
    coluna = DIMENSOES[dimensao]
    base = t.dropna(subset=[coluna])
    if base.empty:
        return {"dimensao": dimensao, "linhas": [], "etapas": [], "colunas": [], "celulas": []}
    linhas = base.groupby("codigo")["perda"].sum().nlargest(MATRIZ_LINHAS).index.tolist()
    colunas = base.groupby(coluna)["perda"].sum().nlargest(MATRIZ_COLUNAS).index.tolist()
    total = float(base["perda"].sum())
    somas = base[base["codigo"].isin(linhas) & base[coluna].isin(colunas)].groupby(["codigo", coluna])["perda"].sum()
    etapa = base.drop_duplicates("codigo").set_index("codigo")["etapa"]
    celulas = [[{"perda": _int(somas[(c, k)]), "pct": _pct(somas[(c, k)], total)} if (c, k) in somas.index else None
                for k in colunas] for c in linhas]
    return {"dimensao": dimensao, "linhas": [str(c) for c in linhas], "etapas": [str(etapa[c]) for c in linhas],
            "colunas": [str(k) for k in colunas], "celulas": celulas}


def ranking(indice, t, dimensao="maquina", medida="perda", ordem="pior", limite=None):
    """Onde a perda é lançada: por item, peças perdidas, quanto disso foi no setup e o código principal."""
    coluna = DIMENSOES[dimensao]
    limite = max(1, min(int(limite or regras.valor("rankings.itens")), 50))
    base = t.dropna(subset=[coluna])
    if base.empty:
        return {"dimensao": dimensao, "medida": medida, "ordem": ordem, "total": 0, "itens": []}
    tabela = base.groupby(coluna).agg(perda=("perda", "sum"), lancamentos=("perda", "size"))
    tabela["setup"] = base[base["etapa"] == SETUP].groupby(coluna)["perda"].sum()
    tabela["setup"] = tabela["setup"].fillna(0)
    tabela = tabela.assign(_nome=tabela.index.astype(str)).sort_values(
        [medida, "perda", "_nome"], ascending=[ordem == "melhor", ordem == "melhor", True], kind="stable")
    escolhidos = tabela.head(limite)
    por_codigo = base[base[coluna].isin(escolhidos.index)].groupby([coluna, "codigo"])["perda"].sum()
    itens = []
    for nome, r in escolhidos.iterrows():
        codigos = por_codigo.loc[nome]
        item = {"nome": str(nome), "perda": _int(r["perda"]), "setup": _int(r["setup"]),
                "pct_setup": _pct(r["setup"], r["perda"]), "lancamentos": int(r["lancamentos"]),
                "codigo_principal": {"nome": str(codigos.idxmax()), "pct": _pct(codigos.max(), codigos.sum())}}
        if dimensao == "op" and nome in indice.ops_por_numero.index:
            cliente = indice.ops_por_numero.at[nome, "cliente"]
            item["detalhe"] = cliente if isinstance(cliente, str) else None
        itens.append(item)
    return {"dimensao": dimensao, "medida": medida, "ordem": ordem, "total": int(len(tabela)), "itens": itens}


def lancamentos(t, limite=LIMITE_LANCAMENTOS):
    """Cada perda lançada, da mais recente para a mais antiga, com a etapa e o código em que foi lançada."""
    o = t.sort_values("lancado_em", ascending=False, kind="stable").head(limite)
    itens = colunas.linhas({
        "lancado_em": colunas.quando(o["lancado_em"]), "dia": colunas.dias(o["_dia"]), "op": colunas.textos(o["op"]),
        "maquina": colunas.textos(o["maquina"]), "perda": colunas.com(_num, o["perda"]), "etapa": colunas.textos(o["etapa"]),
        "codigo": colunas.textos(o["codigo"]), "grupo": colunas.textos(o["grupo"]), "turno": colunas.textos(o["_turno"]),
        "operador": colunas.textos(o["_operador"]), "faca": colunas.textos(o["faca"]), "cliente": colunas.textos(o["cliente"]),
        "produto": colunas.textos(o["produto"])})
    return {"total": int(len(t)), "perda": _int(t["perda"].sum()), "itens": itens}


# ------------------------------------------------------------------ tela

def _validar(opcao, permitidas, nome):
    if opcao not in permitidas:
        raise ErroAnalise(f"{nome} inválido. Use: {', '.join(permitidas)}.")


def analise(indice, f, etapa="", codigo="", codigo_excluir="", tendencia_agrupar="auto", matriz_dimensao="maquina",
            ranking_dimensao="maquina", ranking_medida="perda", ranking_ordem="pior", ranking_limite=None):
    """Tudo o que a aba "Etapas" mostra, para os filtros dados (os da tela Perdas + etapa/código).

    `etapa` = só estas etapas; `codigo` = só estes códigos; `codigo_excluir` = tirar estes códigos (vários com "|").
    """
    _validar(tendencia_agrupar, AGRUPAMENTOS, "Agrupamento da tendência")
    _validar(matriz_dimensao, DIMENSOES_MATRIZ, "Dimensão do mapa")
    _validar(ranking_dimensao, tuple(DIMENSOES), "Dimensão do ranking")
    _validar(ranking_medida, MEDIDAS_RANKING, "Medida do ranking")
    _validar(ranking_ordem, ("pior", "melhor"), "Ordem do ranking")
    etapas = valores(etapa)
    for e in etapas:
        _validar(e, ETAPAS, "Etapa")

    try:
        _preparadas(indice)
    except PerdasEtapaIndisponivel as exc:
        return {"indisponivel": str(exc)}
    inicio, fim = resolver_periodo(indice, f)
    codigos, excluidos = valores(codigo), valores(codigo_excluir)
    t = _recorte(indice, f, etapas, codigos, excluidos, (inicio, fim))
    atual = kpis(t)
    anterior = None
    desde = primeiro_dia(_preparadas(indice)["_dia"])
    if periodo_anterior(inicio, fim, desde):
        ant_ini, ant_fim = periodo_anterior(inicio, fim, desde)
        anterior = kpis(_recorte(indice, f, etapas, codigos, excluidos, (ant_ini, ant_fim)))
        anterior["inicio"], anterior["fim"] = ant_ini.isoformat(), ant_fim.isoformat()
    return {
        "periodo": {"inicio": inicio.isoformat() if inicio else None, "fim": fim.isoformat() if fim else None},
        "kpis": {"atual": atual, "anterior": anterior},
        "composicao": composicao(t),
        "pareto": pareto(t),
        "tendencia": tendencia(t, inicio, fim, tendencia_agrupar),
        "matriz": matriz(t, matriz_dimensao),
        "ranking": ranking(indice, t, ranking_dimensao, ranking_medida, ranking_ordem, ranking_limite),
        "lancamentos": lancamentos(t),
        "qualidade": {"sem_codigo": _int(t.loc[t["etapa"] == NAO_IDENTIFICADA, "perda"].sum())},
    }


def _ordem_natural(texto):
    return (not texto.isdigit(), int(texto) if texto.isdigit() else 0, texto)


def opcoes(indice):
    """Listas dos segmentadores próprios da aba: etapas, códigos (dos que mais perdem), operadores e turnos."""
    try:
        t = _preparadas(indice)
    except PerdasEtapaIndisponivel as exc:
        return {"indisponivel": str(exc), "etapas": [], "codigos": [], "operadores": [], "turnos": []}
    codigos = t.groupby("codigo").agg(perda=("perda", "sum"), etapa=("etapa", "first")).sort_values("perda", ascending=False)
    operadores = t.groupby("_operador")["perda"].sum().sort_values(ascending=False)
    turnos = sorted(t["_turno"].dropna().unique().tolist(), key=_ordem_natural)
    presentes = set(t["etapa"])
    return {
        "etapas": [{"nome": e} for e in ETAPAS if e in presentes],
        "codigos": [{"nome": str(n), "etapa": str(r["etapa"]), "perda": _int(r["perda"])} for n, r in codigos.iterrows()],
        "operadores": [{"nome": str(o)} for o in operadores.index],
        "turnos": [{"nome": str(t_)} for t_ in turnos],
    }
