"""Análise do tempo de setup (tela "Setup"): quanto tempo vai em setup, onde, em que tipo e quando.

Regras (design em docs/superpowers/specs/2026-10-08-tempo-de-setup-design.md):
- Trecho = uma linha de status do sistema de produção (fonte "tempos") de setup: grupo SETUP ou código SETUP (a fonte também
  traz as paradas, que são da tela Paradas). Minutos = fim − início; trecho sem
  fim (em andamento) ou com duração ≤ 0 fica fora da conta e é contado em `qualidade`.
- Tipo = DescStatus (TROCA DE CHAPAS, ACERTO DE COR E REGISTRO...): faz o papel do motivo das Perdas.
- Troca = OP × máquina: a soma dos trechos daquela OP naquela máquina, dentro do
  recorte. As médias são POR TROCA. Trecho sem OP conta no tempo total, mas não forma troca.
  Na TELA a troca se chama "Bloco de Setup" e o trecho, "código lançado"; no código
  e na API continuam "trocas" e "trechos".
- Fora do turno (Classificacao "Tempo fora Turno") conta e é marcado (filtro `turno_producao`).
- Dia = dia de produção (começa às 06:00) em que o trecho começa.
- Trecho mais longo que a regra paradas_setup.setup_trecho_suspeito_min conta, mas é avisado. Nada é cortado nem
  escalado. A regra pode mudar na tela sem reler o banco (`reaplicar_limites`).
"""
from datetime import timedelta

import numpy as np
import pandas as pd

from backend import config
from backend.services import perdas_etapa, regras
from backend.services.contrato import mascara_setup
from backend.services.analises import (ErroAnalise, aplicar_filtros, operador_exibido, resolver_periodo,
                                       turno_exibido, valores)
from backend.services.analises import dia_de_producao, horas_do_dia, periodo_anterior, primeiro_dia
from backend.services.indice import _limpar_texto
from backend.services.perdas import AGRUPAMENTOS, MESES, inicio_do_grupo, inteiros_que_fecham
from backend.utils import colunas
from backend.utils.numeros import normalizar_op
from backend.utils.texto import normalizar_texto

OUTROS = "Outros tipos"
LIMITE_LISTA = 2000
TOP_TENDENCIA = 5
MATRIZ_LINHAS, MATRIZ_COLUNAS = 8, 12

DIMENSOES = {"maquina": "maquina", "faca": "faca", "op": "op", "cliente": "cliente", "produto": "produto",
             "turno": "_turno", "operador": "_operador"}
DIMENSOES_MATRIZ = ("maquina", "faca", "turno", "operador", "cliente")
MEDIDAS_RANKING = ("media", "total", "trocas")
MEDIDAS_PARETO = ("minutos", "trechos")
TURNO_PRODUCAO = ("", "dentro", "fora")
# Faixas da distribuição das trocas (minutos): [de, até).
FAIXAS = ((0, 15, "< 15 min"), (15, 30, "15–30 min"), (30, 60, "30–60 min"), (60, 120, "1–2 h"),
          (120, None, "> 2 h"))

_TEXTOS = ("maquina", "tipo", "grupo", "classificacao", "detalhe", "turma", "operador", "faca", "cliente", "produto")


class SetupIndisponivel(LookupError):
    """A fonte de tempos não foi lida (a mensagem diz por quê)."""


# ------------------------------------------------------------------ trechos e trocas

def preparar_trechos(tempos, ops=None):
    """Fonte "tempos" padronizada -> (trechos válidos com as colunas dos filtros, qualidade). Função pura.

    `ops` (o resumo por OP do índice, indexado pela OP) completa cliente/faca/produto: o cliente principal
    do sistema é o do Apontamentos, como no resto das telas; o do sistema de produção fica em "cliente_producao".
    """
    t = tempos.reset_index(drop=True).copy()
    for coluna in _TEXTOS:
        t[coluna] = _limpar_texto(t[coluna]) if coluna in t else None
    inicio = pd.to_datetime(t["inicio"], errors="coerce")
    fim = pd.to_datetime(t["fim"], errors="coerce")
    minutos = (fim - inicio).dt.total_seconds() / 60
    sem_fim = inicio.notna() & fim.isna()
    invalido = inicio.notna() & fim.notna() & ~(minutos > 0)
    validos = inicio.notna() & (minutos > 0)

    t = t.assign(inicio=inicio, fim=fim, minutos=minutos)[validos].reset_index(drop=True)
    t["_dia"] = dia_de_producao(t["inicio"])
    t["fora_turno"] = (t["classificacao"].fillna("").map(normalizar_texto)
                       == normalizar_texto(config.CLASSIFICACAO_FORA_DO_TURNO))
    t["suspeito"] = t["minutos"] > regras.valor("paradas_setup.setup_trecho_suspeito_min")
    t["cliente_producao"] = t["cliente"]
    if ops is not None and len(ops):
        for coluna in ("cliente", "faca", "produto"):
            da_op = t["op"].map(ops[coluna]) if coluna in ops else None
            if da_op is not None:
                # Cliente: o principal (Apontamentos) vence; faca e produto: o do trecho, senão o da OP.
                t[coluna] = da_op.fillna(t[coluna]) if coluna == "cliente" else t[coluna].fillna(da_op)
    t["_turno"] = turno_exibido(t["turno"])
    t["_operador"] = operador_exibido(t["operador"])
    t["sem_op"] = t["op"].isna()
    qualidade = {"sem_fim": int(sem_fim.sum()), "duracao_invalida": int(invalido.sum())}
    return t, qualidade


def montar_trocas(trechos):
    """Trechos -> uma linha por troca (OP × máquina): minutos somados, nº de trechos, 1º dia. Função pura.

    Turno, operador, faca, cliente e produto = os do 1º trecho da troca. Trechos sem OP ficam de fora.
    """
    com_op = trechos[trechos["op"].notna()].sort_values(["inicio"], kind="stable")
    if com_op.empty:
        return pd.DataFrame(columns=["op", "maquina", "minutos", "trechos", "tipos", "maior_trecho", "tipo_maior_trecho",
                                     "inicio", "fim", "_dia", "fora_turno", "faca", "cliente", "cliente_producao", "produto",
                                     "_turno", "_operador", "tipo"])
    g = com_op.groupby(["op", "maquina"], sort=False)
    trocas = g.agg(minutos=("minutos", "sum"), trechos=("minutos", "size"), tipos=("tipo", "nunique"),
                   maior_trecho=("minutos", "max"), inicio=("inicio", "min"),
                   fim=("fim", "max"), _dia=("_dia", "min"), fora_turno=("fora_turno", "any"),
                   faca=("faca", "first"), cliente=("cliente", "first"), cliente_producao=("cliente_producao", "first"),
                   produto=("produto", "first"), _turno=("_turno", "first"), _operador=("_operador", "first"))
    por_tipo = com_op.groupby(["op", "maquina", "tipo"], sort=False)["minutos"].sum()
    principal = por_tipo.sort_values(ascending=False, kind="stable").reset_index().drop_duplicates(["op", "maquina"])
    trocas = trocas.join(principal.set_index(["op", "maquina"])["tipo"])
    maior = com_op.loc[com_op.groupby(["op", "maquina"], sort=False)["minutos"].idxmax()]
    trocas = trocas.join(maior.set_index(["op", "maquina"])["tipo"].rename("tipo_maior_trecho"))
    return trocas.reset_index()


def reaplicar_limites(derivado, trecho_suspeito_min):
    """A tabela do Setup (`(trechos, qualidade)`, como `preparar_trechos` devolve) com a marca `suspeito` refeita para
    outro limite: o MESMO resultado de `preparar_trechos` com esse valor, sem reler a fonte. Devolve um derivado NOVO
    (o recebido pode estar no índice publicado e não é alterado); a qualidade não depende do limite (vai a cópia)."""
    trechos, qualidade = derivado
    return trechos.assign(suspeito=trechos["minutos"] > trecho_suspeito_min), dict(qualidade)


def so_setup(tempos):
    """Só os trechos de setup da fonte "tempos" (que também traz as paradas, da tela Paradas)."""
    return tempos[mascara_setup(tempos)].reset_index(drop=True)


def _preparados(indice):
    if indice.tempos is None:
        raise SetupIndisponivel(indice.erro_tempos or "Os tempos de setup não foram lidos.")
    if "setup" not in indice.derivados:
        # O índice é trocado inteiro a cada recarga: o que é guardado nele nunca fica velho.
        indice.derivados["setup"] = preparar_trechos(so_setup(indice.tempos), indice.ops_por_numero)
    return indice.derivados["setup"]


def trechos_de_setup(indice):
    return _preparados(indice)[0]


# ------------------------------------------------------------------ números

def _int(valor):
    """Minutos inteiros, meio para cima (92,5 -> 93), como a tela arredonda: o total e a média batem."""
    return int(np.floor(float(valor) + 0.5)) if pd.notna(valor) else 0


def _min(valor, casas=1):
    return round(float(valor), casas) if valor is not None and pd.notna(valor) else None


def _pct(parte, todo, casas=1):
    return round(float(parte) / float(todo) * 100, casas) if todo and todo > 0 else None


def _num(valor):
    """Peças: inteiro quando é inteiro (o sistema de produção às vezes tem frações)."""
    valor = round(float(valor), 2)
    return int(valor) if valor.is_integer() else valor


# ------------------------------------------------------------------ recorte

def _recorte(indice, f, tipos, excluidos, turno_producao, periodo):
    """(trechos, trocas) que passam nos filtros. As trocas são montadas com os trechos do recorte."""
    trechos = aplicar_filtros(indice, f, periodo, linhas=trechos_de_setup(indice))
    if tipos:
        trechos = trechos[trechos["tipo"].isin(tipos)]
    if excluidos:
        trechos = trechos[~trechos["tipo"].isin(excluidos)]
    if turno_producao == "dentro":
        trechos = trechos[~trechos["fora_turno"]]
    elif turno_producao == "fora":
        trechos = trechos[trechos["fora_turno"]]
    return trechos, montar_trocas(trechos)


def _principal(trechos, coluna):
    if trechos.empty:
        return None
    somas = trechos.groupby(coluna)["minutos"].sum()
    nome = somas.idxmax()
    return {"nome": str(nome), "minutos": _int(somas[nome]), "pct": _pct(somas[nome], somas.sum())}


def _maior_media(trocas, minimo):
    if trocas.empty:
        return None
    g = trocas.groupby("maquina")["minutos"].agg(["mean", "size"])
    g = g[g["size"] >= minimo]
    if g.empty:
        return None
    nome = g["mean"].idxmax()
    return {"nome": str(nome), "media": _min(g.at[nome, "mean"]), "trocas": int(g.at[nome, "size"])}


def kpis(trechos, trocas, minimo):
    total = float(trechos["minutos"].sum())
    dias = int(trechos["_dia"].nunique())
    return {
        "minutos": _int(total), "horas": _min(total / 60), "trechos": int(len(trechos)), "trocas": int(len(trocas)),
        "tipos": int(trechos["tipo"].nunique()),
        "media_troca": _min(trocas["minutos"].mean()) if len(trocas) else None,
        "ops": int(trocas["op"].nunique()) if len(trocas) else 0,
        "maquinas": int(trechos["maquina"].nunique()),
        "tipo_principal": _principal(trechos, "tipo"),
        "maquina_maior_media": _maior_media(trocas, minimo),
        "minutos_sem_op": _int(trechos.loc[trechos["sem_op"], "minutos"].sum()),
        "minutos_fora_turno": _int(trechos.loc[trechos["fora_turno"], "minutos"].sum()),
        "dias_com_setup": dias, "media_dia": _min(total / dias) if dias else None,
    }


# ------------------------------------------------------------------ visuais

def pareto(trechos, medida="minutos"):
    """Tipos do maior para o menor: minutos, nº de trechos, trocas em que aparece e o acumulado."""
    if trechos.empty:
        return {"medida": medida, "total": 0, "itens": []}
    com_op = trechos.dropna(subset=["op"])
    g = trechos.groupby("tipo").agg(minutos=("minutos", "sum"), trechos=("minutos", "size"),
                                     maquinas=("maquina", "nunique"), maior_trecho=("minutos", "max"))
    # Recorte só com trechos sem OP: com_op vazio (o apply devolvia uma tabela e a atribuição quebrava).
    g["trocas"] = (com_op.drop_duplicates(["tipo", "op", "maquina"]).groupby("tipo").size()
                   .reindex(g.index, fill_value=0))
    g = g.sort_values([medida, "minutos"], ascending=False, kind="stable")
    total = float(g["minutos"].sum())
    minutos = inteiros_que_fecham(g["minutos"])
    itens, acumulado = [], 0.0
    for (nome, r), inteiro in zip(g.iterrows(), minutos):
        acumulado += r["minutos"]
        itens.append({"nome": str(nome), "minutos": inteiro, "pct": _pct(r["minutos"], total),
                      "acumulado": _pct(min(acumulado, total), total), "trechos": int(r["trechos"]),
                      "trocas": int(r["trocas"]), "maquinas": int(r["maquinas"]),
                      "media_trecho": _min(r["minutos"] / r["trechos"]), "maior_trecho": _min(r["maior_trecho"])})
    return {"medida": medida, "total": sum(minutos), "itens": itens}


def tendencia(trechos, trocas, inicio, fim, agrupar="auto"):
    """Minutos de setup por dia/semana/mês, empilhados pelos maiores tipos, com a média por troca."""
    dias = trechos["_dia"].dropna()
    if dias.empty:
        return {"agrupar": "dia" if agrupar == "auto" else agrupar, "tipos": [], "pontos": []}
    ini = pd.Timestamp(inicio) if inicio else dias.min()
    fim_ = pd.Timestamp(fim) if fim else dias.max()
    if agrupar == "auto":
        duracao = (fim_ - ini).days + 1
        agrupar = "dia" if duracao <= 45 else "semana" if duracao <= 210 else "mes"
    passo = {"dia": "D", "semana": "7D", "mes": "MS"}[agrupar]
    grupos = pd.date_range(inicio_do_grupo(pd.Series([ini]), agrupar)[0],
                           inicio_do_grupo(pd.Series([fim_]), agrupar)[0], freq=passo)

    principais = trechos.groupby("tipo")["minutos"].sum().nlargest(TOP_TENDENCIA).index.tolist()
    tipo = trechos["tipo"].where(trechos["tipo"].isin(principais), OUTROS)
    tabela = (trechos.assign(_g=inicio_do_grupo(trechos["_dia"], agrupar), _t=tipo)
              .pivot_table(index="_g", columns="_t", values="minutos", aggfunc="sum", fill_value=0)
              .reindex(grupos, fill_value=0))
    ordem = [t for t in principais + [OUTROS] if t in tabela.columns]
    tabela = tabela.reindex(columns=ordem, fill_value=0)
    if len(trocas):
        por_grupo = trocas.groupby(inicio_do_grupo(trocas["_dia"], agrupar))["minutos"]
        n_trocas, media = por_grupo.size().reindex(grupos, fill_value=0), por_grupo.mean().reindex(grupos)
    else:
        n_trocas, media = pd.Series(0, index=grupos), pd.Series(np.nan, index=grupos)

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
            "rotulo": rotulo, "minutos": inteiro, "trocas": int(n_trocas[grupo]), "media_troca": _min(media[grupo]),
            "partes": dict(zip(ordem, inteiros_que_fecham(partes.to_numpy(), inteiro))),
        })
    return {"agrupar": agrupar, "tipos": ordem, "pontos": pontos}


def matriz(trechos, dimensao="maquina"):
    """Mapa de calor: minutos de setup por tipo (linhas) × máquina/faca/turno/operador/cliente (colunas)."""
    coluna = DIMENSOES[dimensao]
    base = trechos.dropna(subset=[coluna])
    vazio = {"dimensao": dimensao, "linhas": [], "colunas": [], "celulas": []}
    if base.empty:
        return vazio
    linhas = base.groupby("tipo")["minutos"].sum().nlargest(MATRIZ_LINHAS).index.tolist()
    colunas = base.groupby(coluna)["minutos"].sum().nlargest(MATRIZ_COLUNAS).index.tolist()
    total = float(base["minutos"].sum())
    somas = base[base["tipo"].isin(linhas) & base[coluna].isin(colunas)].groupby(["tipo", coluna])["minutos"].sum()
    celulas = [[{"minutos": _int(somas[(t, c)]), "pct": _pct(somas[(t, c)], total)} if (t, c) in somas.index else None
                for c in colunas] for t in linhas]
    return {"dimensao": dimensao, "linhas": [str(t) for t in linhas], "colunas": [str(c) for c in colunas],
            "celulas": celulas}


def ranking(indice, trechos, trocas, dimensao="maquina", medida="media", ordem="pior", limite=None):
    """Onde o setup demora: por item, trocas, média e total por troca, e o tipo principal.

    "Pior" = mais tempo. Média (e qualquer "melhor") exigem `setup_trocas_minimas` trocas: uma faca
    que trocou uma vez só não lidera nada.
    """
    coluna = DIMENSOES[dimensao]
    limite = max(1, min(int(limite or regras.valor("rankings.itens")), 50))
    if trocas.empty:
        return {"dimensao": dimensao, "medida": medida, "ordem": ordem, "total": 0, "itens": []}
    tabela = trocas.dropna(subset=[coluna]).groupby(coluna)["minutos"].agg(
        trocas="size", media="mean", total="sum")
    if medida == "media" or ordem == "melhor":
        tabela = tabela[tabela["trocas"] >= regras.valor("rankings.blocos_minimos")]
    tabela = tabela.assign(_nome=tabela.index.astype(str)).sort_values(
        [medida, "total", "_nome"], ascending=[ordem == "melhor", ordem == "melhor", True], kind="stable")

    escolhidos = tabela.head(limite)
    por_tipo = trechos[trechos[coluna].isin(escolhidos.index)].groupby([coluna, "tipo"])["minutos"].sum()
    itens = []
    for nome, r in escolhidos.iterrows():
        item = {"nome": str(nome), "trocas": int(r["trocas"]), "media": _min(r["media"]),
                "total": _int(r["total"]), "tipo_principal": None}
        if nome in por_tipo.index.get_level_values(0):
            tipos = por_tipo.loc[nome]
            item["tipo_principal"] = {"nome": str(tipos.idxmax()), "pct": _pct(tipos.max(), tipos.sum())}
        if dimensao == "op" and nome in indice.ops_por_numero.index:
            cliente = indice.ops_por_numero.at[nome, "cliente"]
            item["detalhe"] = cliente if isinstance(cliente, str) else None
        itens.append(item)
    return {"dimensao": dimensao, "medida": medida, "ordem": ordem, "total": int(len(tabela)), "itens": itens}


def distribuicao(trocas):
    """Quantas trocas (e quanto tempo) caem em cada faixa de duração."""
    faixas = []
    for de, ate, rotulo in FAIXAS:
        dentro = trocas["minutos"] >= de
        if ate is not None:
            dentro &= trocas["minutos"] < ate
        faixas.append({"rotulo": rotulo, "de": de, "ate": ate, "trocas": int(dentro.sum()),
                       "minutos": _int(trocas.loc[dentro, "minutos"].sum()), "pct": _pct(dentro.sum(), len(trocas))})
    return {"total": int(len(trocas)), "faixas": faixas}


def _texto(valor):
    return None if valor is None or (not isinstance(valor, str) and pd.isna(valor)) else str(valor)


def _quando(valor):
    return valor.isoformat(timespec="minutes") if pd.notna(valor) else None


def lista_trocas(trocas, limite=LIMITE_LISTA):
    o = trocas.sort_values("inicio", ascending=False, kind="stable").head(limite)
    maiores = colunas.linhas({"tipo": colunas.textos(o["tipo_maior_trecho"]),
                              "minutos": colunas.arredondados(o["maior_trecho"])})
    itens = colunas.linhas({
        "inicio": colunas.quando(o["inicio"]), "fim": colunas.quando(o["fim"]), "dia": colunas.dias(o["_dia"]),
        "op": colunas.textos(o["op"]), "maquina": colunas.textos(o["maquina"]), "faca": colunas.textos(o["faca"]),
        "cliente": colunas.textos(o["cliente"]), "produto": colunas.textos(o["produto"]),
        "turno": colunas.textos(o["_turno"]), "operador": colunas.textos(o["_operador"]),
        "trechos": colunas.com(int, o["trechos"]), "tipos": colunas.com(int, o["tipos"]),
        "minutos": colunas.arredondados(o["minutos"]), "fora_turno": colunas.com(bool, o["fora_turno"]),
        "tipo_principal": colunas.textos(o["tipo"]), "maior_trecho": maiores})
    return {"total": int(len(trocas)), "minutos": _int(trocas["minutos"].sum()), "itens": itens}


def bloco(trechos, op, maquina, lancamentos=None):
    """Raio-X de um Bloco de Setup (uma OP numa máquina), com os trechos do recorte.

    Linha do tempo na ordem em que aconteceu, tempo por tipo, o tipo que mais consumiu e o trecho mais
    longo. `intervalo` = tempo entre o 1º início e o último fim que NÃO foi setup (produção, paradas...).
    `lancamentos` (as perdas com etapa, perdas_etapa.py) dá a perda lançada na máquina durante cada código;
    sem eles, "perda" fica None. None se a OP não teve setup nessa máquina no recorte.
    """
    t = trechos[(trechos["op"] == op) & (trechos["maquina"] == maquina)].sort_values("inicio", kind="stable")
    if t.empty:
        return None
    perdas = perdas_etapa.perda_nos_trechos(lancamentos, maquina, t["inicio"].tolist(), t["fim"].tolist())
    total = float(t["minutos"].sum())
    por_tipo = (t.groupby("tipo").agg(minutos=("minutos", "sum"), trechos=("minutos", "size"),
                                      maior=("minutos", "max"))
                .sort_values(["minutos", "trechos"], ascending=False, kind="stable"))
    maior = t.loc[t["minutos"].idxmax()]
    inicio, fim = t["inicio"].min(), t["fim"].max()
    janela = (fim - inicio).total_seconds() / 60
    primeiro = t.iloc[0]
    return {
        "op": _texto(op), "maquina": _texto(maquina), "faca": _texto(primeiro["faca"]),
        "cliente": _texto(primeiro["cliente"]), "produto": _texto(primeiro["produto"]),
        "inicio": _quando(inicio), "fim": _quando(fim), "minutos": _min(total), "janela": _min(janela),
        "intervalo": _min(max(janela - total, 0)), "trechos": int(len(t)), "tipos": int(len(por_tipo)),
        "minutos_fora_turno": _min(t.loc[t["fora_turno"], "minutos"].sum()),
        "perda": None if lancamentos is None else _num(sum(perdas)),
        "tipo_principal": {"nome": str(por_tipo.index[0]), "minutos": _min(por_tipo["minutos"].iloc[0]),
                           "pct": _pct(por_tipo["minutos"].iloc[0], total)},
        "maior_trecho": {"tipo": _texto(maior["tipo"]), "minutos": _min(maior["minutos"]), "inicio": _quando(maior["inicio"])},
        "por_tipo": [{"nome": str(n), "minutos": _min(r["minutos"]), "pct": _pct(r["minutos"], total),
                      "trechos": int(r["trechos"]), "maior": _min(r["maior"])} for n, r in por_tipo.iterrows()],
        "linha": [{"inicio": _quando(r.inicio), "fim": _quando(r.fim), "tipo": _texto(r.tipo), "detalhe": _texto(r.detalhe),
                   "minutos": _min(r.minutos), "turno": _texto(r.turno_), "operador": _texto(r.operador_),
                   "fora_turno": bool(r.fora_turno), "suspeito": bool(r.suspeito),
                   "perda": None if perda is None else _num(perda)}
                  for r, perda in zip(t.rename(columns={"_turno": "turno_", "_operador": "operador_"}).itertuples(), perdas)],
    }


def lista_trechos(trechos, limite=LIMITE_LISTA):
    o = trechos.sort_values("inicio", ascending=False, kind="stable").head(limite)
    itens = colunas.linhas({
        "inicio": colunas.quando(o["inicio"]), "fim": colunas.quando(o["fim"]), "dia": colunas.dias(o["_dia"]),
        "op": colunas.textos(o["op"]), "maquina": colunas.textos(o["maquina"]), "faca": colunas.textos(o["faca"]),
        "cliente": colunas.textos(o["cliente"]), "tipo": colunas.textos(o["tipo"]),
        "detalhe": colunas.textos(o["detalhe"]), "turno": colunas.textos(o["_turno"]),
        "operador": colunas.textos(o["_operador"]), "minutos": colunas.arredondados(o["minutos"]),
        "fora_turno": colunas.com(bool, o["fora_turno"]), "suspeito": colunas.com(bool, o["suspeito"])})
    return {"total": int(len(trechos)), "minutos": _int(trechos["minutos"].sum()), "itens": itens}


# ------------------------------------------------------------------ tela

def _validar(opcao, permitidas, nome):
    if opcao not in permitidas:
        raise ErroAnalise(f"{nome} inválido. Use: {', '.join(p for p in permitidas if p) or 'vazio'}.")


def analise(indice, f, tipo="", tipo_excluir="", turno_producao="", pareto_medida="minutos", tendencia_agrupar="auto",
            matriz_dimensao="maquina", ranking_dimensao="maquina", ranking_medida="media", ranking_ordem="pior",
            ranking_limite=None, bloco_op="", bloco_maquina=""):
    """Tudo o que a tela "Setup" mostra, para os filtros dados (os do painel + tipo/turno do sistema de produção).

    `tipo` = só estes tipos; `tipo_excluir` = tirar estes tipos da análise (vários com "|");
    `turno_producao` = "dentro" / "fora" do horário do turno (vazio = todos).
    `bloco_op` + `bloco_maquina` = abre o Raio-X desse Bloco de Setup (com os mesmos filtros).
    """
    _validar(pareto_medida, MEDIDAS_PARETO, "Medida do Pareto")
    _validar(tendencia_agrupar, AGRUPAMENTOS, "Agrupamento da tendência")
    _validar(matriz_dimensao, DIMENSOES_MATRIZ, "Dimensão do mapa")
    _validar(ranking_dimensao, tuple(DIMENSOES), "Dimensão do ranking")
    _validar(ranking_medida, MEDIDAS_RANKING, "Medida do ranking")
    _validar(ranking_ordem, ("pior", "melhor"), "Ordem do ranking")
    _validar(turno_producao, TURNO_PRODUCAO, "Turno do sistema de produção")

    try:
        _preparados(indice)
    except SetupIndisponivel as exc:
        return {"indisponivel": str(exc)}
    minimo = regras.valor("rankings.blocos_minimos")
    inicio, fim = resolver_periodo(indice, f)
    tipos, excluidos = valores(tipo), valores(tipo_excluir)
    trechos, trocas = _recorte(indice, f, tipos, excluidos, turno_producao, (inicio, fim))
    atual = kpis(trechos, trocas, minimo)
    anterior = None
    desde = primeiro_dia(trechos_de_setup(indice)["_dia"])
    if periodo_anterior(inicio, fim, desde):
        ant_ini, ant_fim = periodo_anterior(inicio, fim, desde)
        anterior = kpis(*_recorte(indice, f, tipos, excluidos, turno_producao, (ant_ini, ant_fim)), minimo)
        anterior["inicio"], anterior["fim"] = ant_ini.isoformat(), ant_fim.isoformat()

    return {
        "periodo": {"inicio": inicio.isoformat() if inicio else None, "fim": fim.isoformat() if fim else None},
        "kpis": {"atual": atual, "anterior": anterior},
        "pareto": pareto(trechos, pareto_medida),
        "tendencia": tendencia(trechos, trocas, inicio, fim, tendencia_agrupar),
        "matriz": matriz(trechos, matriz_dimensao),
        "ranking": ranking(indice, trechos, trocas, ranking_dimensao, ranking_medida, ranking_ordem, ranking_limite),
        "distribuicao": distribuicao(trocas),
        "horas": horas_do_dia(trechos),
        "trocas": lista_trocas(trocas),
        "trechos": lista_trechos(trechos),
        "bloco": (bloco(trechos, normalizar_op(bloco_op), bloco_maquina.strip(), perdas_etapa.lancamentos_com_etapa(indice))
                  if bloco_op and bloco_maquina else None),
        "qualidade": {"minutos_sem_op": atual["minutos_sem_op"],
                      "trechos_suspeitos": int(trechos["suspeito"].sum()),
                      "limite_suspeito": regras.valor("paradas_setup.setup_trecho_suspeito_min"), **_preparados(indice)[1]},
        "setup_trocas_minimas": minimo,
    }


def _ordem_natural(texto):
    return (not texto.isdigit(), int(texto) if texto.isdigit() else 0, texto)


def opcoes(indice):
    """Listas dos segmentadores próprios da tela: tipos (dos que mais consomem), operadores e turnos."""
    try:
        t = trechos_de_setup(indice)
    except SetupIndisponivel as exc:
        return {"indisponivel": str(exc), "tipos": [], "operadores": [], "turnos": []}
    tipos = t.groupby("tipo")["minutos"].sum().sort_values(ascending=False)
    operadores = t.groupby("_operador")["minutos"].sum().sort_values(ascending=False)
    turnos = sorted(t["_turno"].dropna().unique().tolist(), key=_ordem_natural)
    return {
        "tipos": [{"nome": str(n), "minutos": _int(v)} for n, v in tipos.items()],
        "operadores": [{"nome": str(o)} for o in operadores.index],
        "turnos": [{"nome": str(t_)} for t_ in turnos],
    }
