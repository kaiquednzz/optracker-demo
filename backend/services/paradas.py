"""Análise das paradas (tela "Paradas"): quanto tempo as máquinas ficaram paradas, por quê, onde e quando.

Regras (design em docs/superpowers/specs/2026-10-13-paradas-design.md):
- Parada = trecho de status do sistema de produção (fonte "tempos") que não é produção nem setup (o setup tem a tela dele).
  Minutos = fim − início; trecho sem fim (em andamento) ou com duração ≤ 0 fica fora e é contado em `qualidade`.
- Tipo = DescStatus (LIMPEZA, REFEICAO, MANUTENCAO MECANICA...); grupo = GrupoStatus (OPERACIONAL, MANUTENCAO,
  QUALIDADE...). O grupo genérico do sistema de produção ("Grupo de Status de Recurso") aparece como "GERAL".
- Classe = a Classificacao do sistema de produção: não planejada, planejada (I e II) e fora do turno. Por padrão entram só as
  paradas DENTRO do turno: "Tempo fora Turno" é a máquina sem turno programado (noites, fins de semana), não
  uma parada da produção; o filtro `classe` mostra só ela ou tudo junto.
- "Não identificada" = os códigos da regra paradas_setup.codigos_nao_identificados (a máquina parou e ninguém disse
  por quê).
- Dia = dia de produção (começa às 06:00) em que a parada começa. Parada mais longa que a regra
  paradas_setup.paradas_suspeita_min conta, mas é marcada. Nada é cortado nem estimado.
- As duas regras podem mudar na tela sem reler o banco: `reaplicar_limites` refaz as duas marcas na tabela já montada.
"""
from datetime import timedelta

from backend import config
from backend.services import regras
from backend.services.analises import ErroAnalise, aplicar_filtros, resolver_periodo, valores
from backend.services.analises import horas_do_dia, ops_envolvidas, periodo_anterior, primeiro_dia
from backend.services.contrato import mascara_setup
from backend.services.perdas import AGRUPAMENTOS, inteiros_que_fecham, recorrencia
from backend.services.setup import (DIMENSOES, DIMENSOES_MATRIZ, _int, _min, _pct, matriz,
                                    preparar_trechos, tendencia)
from backend.utils import colunas
from backend.utils.texto import normalizar_texto

LIMITE_LISTA = 2000
GRUPO_GERAL = "GERAL"
SEM_CODIGO = "(sem código)"     # o tipo do trecho sem código (nunca é "não identificada")
_GRUPO_GENERICO = normalizar_texto("Grupo de Status de Recurso")

# classe -> rótulo (as chaves são as do filtro `classe`; "" = as paradas dentro do turno).
CLASSES = {"nao_planejada": "Não planejada", "planejada": "Planejada", "fora_turno": "Fora do turno", "outra": "Sem classificação"}
FILTRO_CLASSE = ("", "nao_planejada", "planejada", "fora_turno", "todas")
DIMENSOES_RANKING = {**DIMENSOES, "grupo": "grupo"}
MEDIDAS_RANKING = ("total", "paradas", "media", "nao_identificada")
MEDIDAS_PARETO = ("minutos", "paradas")


class ParadasIndisponiveis(LookupError):
    """A fonte de tempos não foi lida (a mensagem diz por quê)."""


# ------------------------------------------------------------------ preparo

def _classe(classificacao):
    texto = normalizar_texto(classificacao) if isinstance(classificacao, str) else ""
    if texto == normalizar_texto(config.CLASSIFICACAO_FORA_DO_TURNO):
        return "fora_turno"
    if texto == normalizar_texto(config.CLASSIFICACAO_NAO_PLANEJADA):
        return "nao_planejada"
    if texto in {normalizar_texto(c) for c in config.CLASSIFICACOES_PLANEJADAS}:
        return "planejada"
    return "outra"


def preparar_paradas(tempos, ops=None):
    """Fonte "tempos" padronizada -> (paradas válidas com as colunas dos filtros, qualidade). Função pura.

    Tira o setup e o que for produção (a base traz tudo), mede cada trecho e acrescenta a classe, o grupo
    exibido e a marca de "não identificada".
    """
    t = tempos[~mascara_setup(tempos)]
    producao = t["classificacao"].map(lambda v: normalizar_texto(v) if isinstance(v, str) else "") \
        == normalizar_texto(config.CLASSIFICACAO_PRODUCAO)
    paradas, qualidade = preparar_trechos(t[~producao], ops)
    codigos = {normalizar_texto(c) for c in regras.valor("paradas_setup.codigos_nao_identificados")}
    tipo = paradas["tipo"].map(lambda v: normalizar_texto(v) if isinstance(v, str) else "")
    grupo = paradas["grupo"].map(lambda v: normalizar_texto(v) if isinstance(v, str) else "")
    paradas = paradas.assign(
        classe=paradas["classificacao"].map(_classe),
        grupo=paradas["grupo"].where((grupo != _GRUPO_GENERICO) & (grupo != ""), GRUPO_GERAL),
        nao_identificada=tipo.isin(codigos),
        suspeito=paradas["minutos"] > regras.valor("paradas_setup.paradas_suspeita_min"),
    )
    paradas["tipo"] = paradas["tipo"].fillna(SEM_CODIGO)
    return paradas, qualidade


def reaplicar_limites(derivado, suspeita_min, codigos):
    """A tabela das Paradas (`(paradas, qualidade)`, como `preparar_paradas` devolve) com as marcas `suspeito` e
    `nao_identificada` refeitas para outro limite e outros códigos: o MESMO resultado de `preparar_paradas` com esses
    valores, sem reler a fonte (que já saiu da memória). Devolve um derivado NOVO; o recebido não é alterado (ele pode
    estar no índice publicado). O trecho sem código virou SEM_CODIGO na carga e continua nunca sendo "não identificada"
    (a regra não aceita SEM_CODIGO na lista). A qualidade não depende das duas regras: vai como está (cópia)."""
    paradas, qualidade = derivado
    codigos = {normalizar_texto(c) for c in codigos}
    tipo = paradas["tipo"].map(lambda v: normalizar_texto(v) if isinstance(v, str) and v != SEM_CODIGO else "")
    novo = paradas.assign(nao_identificada=tipo.isin(codigos), suspeito=paradas["minutos"] > suspeita_min)
    return novo, dict(qualidade)


def _preparados(indice):
    if indice.tempos is None:
        raise ParadasIndisponiveis(indice.erro_tempos or "Os trechos de status do sistema de produção não foram lidos.")
    if "paradas" not in indice.derivados:
        # O índice é trocado inteiro a cada recarga: o que é guardado nele nunca fica velho.
        indice.derivados["paradas"] = preparar_paradas(indice.tempos, indice.ops_por_numero)
    return indice.derivados["paradas"]


def paradas_do_indice(indice):
    return _preparados(indice)[0]


def _recorte(indice, f, tipos, excluidos, grupos, classe, periodo):
    linhas = aplicar_filtros(indice, f, periodo, linhas=paradas_do_indice(indice))
    if tipos:
        linhas = linhas[linhas["tipo"].isin(tipos)]
    if excluidos:
        linhas = linhas[~linhas["tipo"].isin(excluidos)]
    if grupos:
        linhas = linhas[linhas["grupo"].isin(grupos)]
    if classe == "":
        linhas = linhas[linhas["classe"] != "fora_turno"]
    elif classe != "todas":
        linhas = linhas[linhas["classe"] == classe]
    return linhas


# ------------------------------------------------------------------ números

def _principal(p, coluna):
    if p.empty:
        return None
    somas = p.groupby(coluna)["minutos"].sum()
    nome = somas.idxmax()
    return {"nome": str(nome), "minutos": _int(somas[nome]), "pct": _pct(somas[nome], somas.sum())}


def kpis(p):
    total = float(p["minutos"].sum())
    dias = int(p["_dia"].nunique())
    nao_identificada = float(p.loc[p["nao_identificada"], "minutos"].sum())
    por_classe = p.groupby("classe")["minutos"].sum()
    return {
        "minutos": _int(total), "horas": _min(total / 60), "paradas": int(len(p)),
        "tipos": int(p["tipo"].nunique()), "maquinas": int(p["maquina"].nunique()),
        "media_parada": _min(p["minutos"].mean()) if len(p) else None,
        "nao_identificada": {"minutos": _int(nao_identificada), "pct": _pct(nao_identificada, total),
                             "paradas": int(p["nao_identificada"].sum())},
        "por_classe": {c: _int(por_classe.get(c, 0)) for c in CLASSES},
        "tipo_principal": _principal(p, "tipo"),
        "maquina_principal": _principal(p, "maquina"),
        "minutos_sem_op": _int(p.loc[p["sem_op"], "minutos"].sum()),
        "dias": dias, "media_dia": _min(total / dias) if dias else None,
    }


def pareto(p, medida="minutos"):
    """Tipos de parada do maior para o menor: minutos, nº de paradas, máquinas, grupo, classe e o acumulado."""
    if p.empty:
        return {"medida": medida, "total": 0, "itens": []}
    g = p.groupby("tipo").agg(minutos=("minutos", "sum"), paradas=("minutos", "size"), maquinas=("maquina", "nunique"),
                              maior=("minutos", "max"), grupo=("grupo", "first"), classe=("classe", "first"),
                              nao_identificada=("nao_identificada", "any"))
    g = g.sort_values([medida, "minutos"], ascending=False, kind="stable")
    total = float(g["minutos"].sum())
    minutos = inteiros_que_fecham(g["minutos"])
    itens, acumulado = [], 0.0
    for (nome, r), inteiro in zip(g.iterrows(), minutos):
        acumulado += r["minutos"]
        itens.append({"nome": str(nome), "minutos": inteiro, "pct": _pct(r["minutos"], total),
                      "acumulado": _pct(min(acumulado, total), total), "paradas": int(r["paradas"]),
                      "maquinas": int(r["maquinas"]), "media": _min(r["minutos"] / r["paradas"]), "maior": _min(r["maior"]),
                      "grupo": str(r["grupo"]), "classe": r["classe"], "nao_identificada": bool(r["nao_identificada"])})
    return {"medida": medida, "total": sum(minutos), "itens": itens}


def por_grupo(p):
    """Tempo de cada grupo do sistema de produção (OPERACIONAL, MANUTENCAO, QUALIDADE...), com o tipo que mais pesou nele."""
    if p.empty:
        return {"itens": []}
    g = p.groupby("grupo").agg(minutos=("minutos", "sum"), paradas=("minutos", "size")).sort_values("minutos", ascending=False)
    total = float(g["minutos"].sum())
    tipos = p.groupby(["grupo", "tipo"])["minutos"].sum()
    itens = []
    for nome, r in g.iterrows():
        do_grupo = tipos.loc[nome]
        itens.append({"nome": str(nome), "minutos": _int(r["minutos"]), "pct": _pct(r["minutos"], total),
                      "paradas": int(r["paradas"]),
                      "tipo_principal": {"nome": str(do_grupo.idxmax()), "pct": _pct(do_grupo.max(), do_grupo.sum())}})
    return {"itens": itens}


def tendencia_paradas(p, inicio, fim, agrupar="auto"):
    """Minutos parados por dia/semana/mês, empilhados pelos maiores tipos, com a média por parada.

    É a tendência do setup (setup.tendencia) com cada parada no lugar de um bloco: "trocas" = nº de paradas.
    """
    t = tendencia(p, p, inicio, fim, agrupar)
    for ponto in t["pontos"]:
        ponto["paradas"] = ponto.pop("trocas")
        ponto["media_parada"] = ponto.pop("media_troca")
    return t


def ranking(indice, p, dimensao="maquina", medida="total", ordem="pior", limite=None):
    """Onde mais se para: por item, tempo total, nº de paradas, média por parada, não identificada e o tipo
    que mais pesou. "Pior" = mais tempo. A média (e qualquer "melhor") exige `setup_trocas_minimas` paradas."""
    coluna = DIMENSOES_RANKING[dimensao]
    limite = max(1, min(int(limite or regras.valor("rankings.itens")), 50))
    base = p.dropna(subset=[coluna])
    if base.empty:
        return {"dimensao": dimensao, "medida": medida, "ordem": ordem, "total": 0, "itens": []}
    tabela = base.groupby(coluna).agg(total=("minutos", "sum"), paradas=("minutos", "size"), media=("minutos", "mean"))
    tabela["nao_identificada"] = base[base["nao_identificada"]].groupby(coluna)["minutos"].sum()
    tabela["nao_identificada"] = tabela["nao_identificada"].fillna(0)
    if medida == "media" or ordem == "melhor":
        tabela = tabela[tabela["paradas"] >= regras.valor("rankings.paradas_minimas")]
    tabela = tabela.assign(_nome=tabela.index.astype(str)).sort_values(
        [medida, "total", "_nome"], ascending=[ordem == "melhor", ordem == "melhor", True], kind="stable")
    escolhidos = tabela.head(limite)
    envolvidas = ops_envolvidas(base, coluna, escolhidos.index, "minutos")
    tipos = base[base[coluna].isin(escolhidos.index)].groupby([coluna, "tipo"])["minutos"].sum()
    itens = []
    for nome, r in escolhidos.iterrows():
        item = {"nome": str(nome), "total": _int(r["total"]), "paradas": int(r["paradas"]), "media": _min(r["media"]),
                "nao_identificada": _int(r["nao_identificada"]), "tipo_principal": None, "ops_envolvidas": envolvidas.get(nome, [])}
        if nome in tipos.index.get_level_values(0):
            do_item = tipos.loc[nome]
            item["tipo_principal"] = {"nome": str(do_item.idxmax()), "pct": _pct(do_item.max(), do_item.sum())}
        if dimensao == "op" and nome in indice.ops_por_numero.index:
            cliente = indice.ops_por_numero.at[nome, "cliente"]
            item["detalhe"] = cliente if isinstance(cliente, str) else None
        itens.append(item)
    return {"dimensao": dimensao, "medida": medida, "ordem": ordem, "total": int(len(tabela)), "itens": itens}


def lista(p, limite=LIMITE_LISTA):
    o = p.sort_values("inicio", ascending=False, kind="stable").head(limite)
    itens = colunas.linhas({
        "inicio": colunas.quando(o["inicio"]), "fim": colunas.quando(o["fim"]), "dia": colunas.dias(o["_dia"]),
        "op": colunas.textos(o["op"]), "maquina": colunas.textos(o["maquina"]), "faca": colunas.textos(o["faca"]),
        "cliente": colunas.textos(o["cliente"]), "tipo": colunas.textos(o["tipo"]), "grupo": colunas.textos(o["grupo"]),
        "classe": o["classe"].tolist(), "detalhe": colunas.textos(o["detalhe"]), "turno": colunas.textos(o["_turno"]),
        "operador": colunas.textos(o["_operador"]), "minutos": colunas.arredondados(o["minutos"]),
        "nao_identificada": colunas.com(bool, o["nao_identificada"]), "suspeito": colunas.com(bool, o["suspeito"])})
    return {"total": int(len(p)), "minutos": _int(p["minutos"].sum()), "itens": itens}


# ------------------------------------------------------------------ tela

def _validar(opcao, permitidas, nome):
    if opcao not in permitidas:
        raise ErroAnalise(f"{nome} inválido. Use: {', '.join(x for x in permitidas if x) or 'vazio'}.")


def analise(indice, f, parada="", parada_excluir="", grupo="", classe="", pareto_medida="minutos",
            tendencia_agrupar="auto", matriz_dimensao="maquina", ranking_dimensao="maquina", ranking_medida="total",
            ranking_ordem="pior", ranking_limite=None):
    """Tudo o que a tela "Paradas" mostra, para os filtros dados (os do painel + tipo, grupo e classe).

    `parada` = só estes tipos; `parada_excluir` = tirar estes tipos da análise; `grupo` = só estes grupos
    (vários com "|"); `classe` = "" (paradas no turno), nao_planejada, planejada, fora_turno ou todas.
    """
    _validar(pareto_medida, MEDIDAS_PARETO, "Medida do Pareto")
    _validar(tendencia_agrupar, AGRUPAMENTOS, "Agrupamento da tendência")
    _validar(matriz_dimensao, DIMENSOES_MATRIZ, "Dimensão do mapa")
    _validar(ranking_dimensao, tuple(DIMENSOES_RANKING), "Dimensão do ranking")
    _validar(ranking_medida, MEDIDAS_RANKING, "Medida do ranking")
    _validar(ranking_ordem, ("pior", "melhor"), "Ordem do ranking")
    _validar(classe, FILTRO_CLASSE, "Classe da parada")

    try:
        _preparados(indice)
    except ParadasIndisponiveis as exc:
        return {"indisponivel": str(exc)}
    inicio, fim = resolver_periodo(indice, f)
    filtros = (valores(parada), valores(parada_excluir), valores(grupo), classe)
    p = _recorte(indice, f, *filtros, (inicio, fim))
    atual = kpis(p)
    anterior = None
    desde = primeiro_dia(paradas_do_indice(indice)["_dia"])
    if periodo_anterior(inicio, fim, desde):
        ant_ini, ant_fim = periodo_anterior(inicio, fim, desde)
        anterior = kpis(_recorte(indice, f, *filtros, (ant_ini, ant_fim)))
        anterior["inicio"], anterior["fim"] = ant_ini.isoformat(), ant_fim.isoformat()

    return {
        "periodo": {"inicio": inicio.isoformat() if inicio else None, "fim": fim.isoformat() if fim else None},
        "kpis": {"atual": atual, "anterior": anterior},
        "pareto": pareto(p, pareto_medida),
        "grupos": por_grupo(p),
        "tendencia": tendencia_paradas(p, inicio, fim, tendencia_agrupar),
        "matriz": matriz(p, matriz_dimensao),
        "ranking": ranking(indice, p, ranking_dimensao, ranking_medida, ranking_ordem, ranking_limite),
        "lista": lista(p),
        # Planejadas (refeição, preventiva) voltam todo dia de propósito: não são "problema que volta".
        "recorrencia": recorrencia(p[p["classe"] != "planejada"], aplicar_filtros(indice, f, (inicio, fim)), inicio, fim,
                                   "tipo", "minutos"),
        "horas": horas_do_dia(p),
        "qualidade": {"minutos_sem_op": atual["minutos_sem_op"], "paradas_suspeitas": int(p["suspeito"].sum()),
                      "limite_suspeito": regras.valor("paradas_setup.paradas_suspeita_min"), **_preparados(indice)[1]},
        "paradas_minimas": regras.valor("rankings.paradas_minimas"),
    }


def _ordem_natural(texto):
    return (not texto.isdigit(), int(texto) if texto.isdigit() else 0, texto)


def opcoes(indice):
    """Listas dos segmentadores próprios da tela: tipos de parada e grupos (dos que mais consomem), operadores e
    turnos. Só as paradas dentro do turno decidem a ordem."""
    try:
        p = paradas_do_indice(indice)
    except ParadasIndisponiveis as exc:
        return {"indisponivel": str(exc), "paradas": [], "grupos": [], "operadores": [], "turnos": []}
    no_turno = p[p["classe"] != "fora_turno"]
    tipos = no_turno.groupby("tipo")["minutos"].sum().sort_values(ascending=False)
    fora = [t for t in p["tipo"].unique() if t not in tipos.index]
    grupos = p.groupby("grupo")["minutos"].sum().sort_values(ascending=False)
    operadores = p.groupby("_operador")["minutos"].sum().sort_values(ascending=False)
    turnos = sorted(p["_turno"].dropna().unique().tolist(), key=_ordem_natural)
    return {
        "paradas": [{"nome": str(n), "minutos": _int(v)} for n, v in tipos.items()] + [{"nome": str(n), "minutos": 0} for n in sorted(fora)],
        "grupos": [{"nome": str(n), "minutos": _int(v)} for n, v in grupos.items()],
        "operadores": [{"nome": str(o)} for o in operadores.index],
        "turnos": [{"nome": str(t)} for t in turnos],
    }


def resumo_do_dia(indice, dia, planta="", setor=""):
    """Paradas de um dia de produção (dentro do turno), para o resumo diário: total, não identificada e os
    maiores tipos e máquinas. None se a fonte não foi lida."""
    from backend.services.analises import Filtros
    try:
        _preparados(indice)
    except ParadasIndisponiveis:
        return None
    p = _recorte(indice, Filtros(planta=planta, setor=setor), [], [], [], "", (dia, dia))
    k = kpis(p)
    tipos = p.groupby("tipo")["minutos"].sum().nlargest(3)
    maquinas = p.groupby("maquina")["minutos"].sum().nlargest(3)
    return {"minutos": k["minutos"], "paradas": k["paradas"], "nao_identificada": k["nao_identificada"],
            "tipos": [{"nome": str(n), "minutos": _int(v)} for n, v in tipos.items()],
            "maquinas": [{"nome": str(n), "minutos": _int(v)} for n, v in maquinas.items()]}

