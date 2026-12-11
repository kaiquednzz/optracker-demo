"""Análises do painel (estilo Power BI): filtros, período, rankings, motivos de perda e comparação.

Regras (combinadas com o usuário):
- Desempenho = perda % (perda ÷ produzida do Produção). "Melhor" = menor perda; "pior" = maior.
- Rankings de perda % só consideram quem produziu pelo menos `ranking_producao_minima` (configuração),
  para 3 peças com 100% de perda não liderarem.
- O PERÍODO corta as LINHAS do Produção pela data (produção e perda). A SITUAÇÃO
  (Excedida/Quebra/Dentro da margem) continua sendo a da OP inteira: o planejado é do total, e cortar
  a produção ao meio criaria Quebras falsas. Entram as OPs com alguma linha no período.
- O STATUS (Aberta/Encerrada/Cancelada, do ERP) é o que a tela usa para filtrar e contar OPs; a situação
  continua disponível na API, mas sem destaque.
- O Apontamentos (apontamento) não entra aqui: tudo vem do Produção.
"""
import re
from dataclasses import dataclass, replace
from datetime import date, timedelta

import numpy as np
import pandas as pd

from backend import config
from backend.services import materiais, regras, setores, unidades
from backend.services.maquinas import PLANTAS, planta_da_maquina, planta_do_filtro
from backend.services.indice import (FILTRO_STATUS, STATUS_DENTRO, STATUS_EXCEDIDA, STATUS_PENDENTE, STATUS_QUEBRA,
                                     contar_status, mascara_status)
from backend.utils.numeros import normalizar_op
from backend.utils.texto import normalizar_texto


# O dia da empresa = o dia de produção, das 06:00 às 06:00 (decisão do usuário, 2026-11-10): o `_dia` de toda tela.
# As linhas do Produção já vêm com ele do banco (dia/mes/ano da view, consultas.Produção); aqui é para quem só tem o instante.
INICIO_DO_DIA = timedelta(hours=6)


def dia_de_producao(instantes):
    """Série de instantes -> o dia de produção de cada um (antes das 06:00 ainda é o dia anterior)."""
    return (pd.to_datetime(instantes, errors="coerce") - INICIO_DO_DIA).dt.normalize()


def horas_do_dia(trechos):
    """Em que hora do dia de produção cai o tempo dos trechos (inicio, fim), somando todos os dias do recorte:
    24 minutos totais, posição 0 = 06:00–07:00. Cada trecho conta no dia em que começou; o que passa das 06:00
    seguintes fica de fora (contado em `alem`)."""
    if not len(trechos):
        return {"minutos": [0.0] * 24, "alem": 0}
    inicio = pd.to_datetime(trechos["inicio"], errors="coerce")
    base = dia_de_producao(inicio) + INICIO_DO_DIA
    a = ((inicio - base).dt.total_seconds() / 60).to_numpy(dtype=float)
    b = ((pd.to_datetime(trechos["fim"], errors="coerce") - base).dt.total_seconds() / 60).to_numpy(dtype=float)
    a, b = np.nan_to_num(a), np.nan_to_num(b)
    minutos = [round(float(np.clip(np.minimum(b, (h + 1) * 60) - np.maximum(a, h * 60), 0, None).sum()), 1) for h in range(24)]
    return {"minutos": minutos, "alem": int(round(float(np.clip(b - 24 * 60, 0, None).sum())))}


class ErroAnalise(ValueError):
    """Parâmetro inválido (vira 400 com a mensagem em português)."""


class ItemNaoEncontrado(LookupError):
    """Item pedido para comparar não existe (vira 404)."""


# Sem "operador": no Produção a perda e as peças boas vêm lançadas por operadores diferentes (no banco, 99,99% da perda com
# um operador sem nenhuma GoodPieces na mesma OP × máquina × dia × turno; auditoria de 2026-11-10). O filtro operador=
# continua (só corta linhas); a quantidade de perda lançada por operador fica na tela Perdas.
DIMENSOES = {"faca": "Faca", "op": "OP", "maquina": "Máquina", "cliente": "Cliente", "produto": "Produto",
             "turno": "Turno", "turma": "Turma"}
SEM_RANKING_POR_OPERADOR = ("Não há ranking por operador: no Produção a perda e as peças boas vêm lançadas por "
                            "operadores diferentes.")

# medida -> (rótulo, "menor é melhor"?)
MEDIDAS = {
    "perda_pct": ("Perda %", True),
    "perda": ("Perda (peças)", True),
    "producao": ("Produzida", False),
    "pecas_boas": ("Peças boas", False),
    "quebras": ("OPs em Quebra", True),
    "excedidas": ("OPs Excedidas", True),
}

PERIODOS = {"7d": 7, "30d": 30, "90d": 90}


def _hoje():
    return date.today()


def _mes_passado(hoje):
    fim = hoje.replace(day=1) - timedelta(days=1)
    return fim.replace(day=1), fim


# Períodos pelo calendário de hoje (e não pelo último dia com dados, como os "últimos N dias"):
# "ontem" é ontem mesmo, ainda que o Produção não tenha nada nesse dia. Semana = segunda a domingo.
PERIODOS_DO_CALENDARIO = {
    "hoje": lambda hoje: (hoje, hoje),
    "ontem": lambda hoje: (hoje - timedelta(days=1),) * 2,
    "anteontem": lambda hoje: (hoje - timedelta(days=2),) * 2,
    "semana": lambda hoje: (hoje - timedelta(days=hoje.weekday()), hoje),
    "semana_passada": lambda hoje: (hoje - timedelta(days=hoje.weekday() + 7), hoje - timedelta(days=hoje.weekday() + 1)),
    "mes_passado": _mes_passado,
}
FILTRO_SITUACAO = {"excedidas": STATUS_EXCEDIDA, "quebras": STATUS_QUEBRA, "dentro": STATUS_DENTRO,
                   "pendentes": STATUS_PENDENTE, "sem_planejamento": STATUS_PENDENTE}   # sem_planejamento: links antigos
LIMITE_DISPERSAO = 40
MATRIZ_LINHAS, MATRIZ_COLUNAS = 8, 10
LIMITE_MOTIVOS = 8


# ------------------------------------------------------------------ filtros e período

@dataclass
class Filtros:
    planta: str = ""          # "matriz" / "filial"; vazio ou "ambas" = as duas
    periodo: str = ""
    periodo_de: str = ""
    periodo_ate: str = ""
    maquina: str = ""
    setor: str = ""           # Impressoras, Corte e vinco...: todas as máquinas do setor (setores.py)
    cliente: str = ""
    faca: str = ""
    produto: str = ""
    op: str = ""
    situacao: str = ""
    status: str = ""
    turno: str = ""
    operador: str = ""
    turma: str = ""
    material: str = ""        # tinta, verniz, cartão...: a OP tem na arte ou consumiu (códigos do estoque)
    lote: str = ""            # a OP produziu ou consumiu o lote


# Filtros que aceitam vários valores (como no Power BI), separados por "|": maquina=Impressora 02|Impressora 01|Impressora 03.
SEPARADOR = "|"


def valores(texto):
    """"A|B| A " -> ["A", "B"] (sem vazios nem repetidos, na ordem em que vieram)."""
    return list(dict.fromkeys(v.strip() for v in (texto or "").split(SEPARADOR) if v.strip()))


def filtros_de(args):
    """Filtros a partir da URL (mesmos nomes da tela)."""
    return Filtros(**{campo: (args.get(campo) or "").strip() for campo in Filtros.__dataclass_fields__})


# Datas aceitas nos filtros: nada antes disto nem mais de um ano à frente de hoje. Sem o limite, "0001-01-01" dava
# erro 500 e "1700-01-01" com a tendência por dia montava 119 mil pontos (resposta de 21 MB, 6,7 s de processador e
# +51 MB num pedido só, recalculado a cada vez porque não cabia no cache). Digitar o ano no campo de data passa
# por anos assim (0002, 0020, 0202...).
DATA_MINIMA = date(2000, 1, 1)


def _data(texto, nome):
    try:
        valor = date.fromisoformat(texto)
    except ValueError:
        raise ErroAnalise(f"Data inválida em {nome}: use o formato AAAA-MM-DD.") from None
    maxima = _hoje() + timedelta(days=366)
    if not DATA_MINIMA <= valor <= maxima:
        raise ErroAnalise(f"Data fora do intervalo em {nome}: use uma data entre {DATA_MINIMA:%d/%m/%Y} e "
                          f"{maxima:%d/%m/%Y}.")
    return valor


# Operador genérico dos monitores do Produção: não é uma pessoa (o mesmo critério dos Registros da OP).
_USUARIOS_GENERICOS = ("usuario padrao", "usuário padrão")
NAO_IDENTIFICADO = "Não identificado"


def _por_valor(serie, funcao):
    """Aplica `funcao` a cada valor DIFERENTE da coluna (rápido em colunas grandes e repetitivas)."""
    codigos, unicos = pd.factorize(serie, use_na_sentinel=False)
    resultado = np.array([funcao(v) for v in unicos] + [None], dtype=object)
    return pd.Series(resultado[codigos], index=serie.index)


def _texto_operador(valor):
    texto = "" if valor is None or (not isinstance(valor, str) and pd.isna(valor)) else str(valor).strip()
    return NAO_IDENTIFICADO if not texto or texto.casefold().startswith(_USUARIOS_GENERICOS) else texto


def _texto_turno(valor):
    if valor is None or (not isinstance(valor, str) and pd.isna(valor)):
        return None
    if isinstance(valor, float) and valor.is_integer():
        valor = int(valor)
    return str(valor).strip() or None


def operador_exibido(serie):
    """Operador para análise: vazio ou o usuário genérico dos monitores = "Não identificado"."""
    return _por_valor(serie, _texto_operador)


def turno_exibido(serie):
    """Turno como texto ("2", e não "2.0")."""
    return _por_valor(serie, _texto_turno)


def preparar_producao(indice):
    """Colunas derivadas usadas pelos filtros (dia, turno e operador), calculadas uma vez por índice.

    O índice é trocado inteiro a cada recarga, então o que é guardado nele nunca fica velho.
    """
    producao = indice.producao
    if "_dia" not in producao.columns:
        producao["_dia"] = pd.to_datetime(producao["data"], errors="coerce").dt.normalize()
    if "_turno" not in producao.columns:
        producao["_turno"] = turno_exibido(producao["turno"])
    if "_operador" not in producao.columns:
        producao["_operador"] = operador_exibido(producao["operador"])
    return producao


def _datas_do_producao(indice):
    return preparar_producao(indice)["_dia"]


def referencia(indice):
    """Último dia com linhas no Produção (pode ser o de hoje, ainda pela metade: a tela Agora na fábrica e o Resumo usam)."""
    ultimo = _datas_do_producao(indice).max()
    return ultimo.date() if pd.notna(ultimo) else date.today()


def dia_em_andamento():
    """O dia que ainda está sendo produzido: os números dele estão pela metade. É o de hoje, no mesmo calendário do
    `_dia` das linhas."""
    return _hoje()


def ultimo_dia_completo(indice):
    """Onde terminam os "últimos N dias" e o "este mês": o último dia com dados, sem o dia em andamento. Com a leitura
    das 7h, 12h e 15h o último dia com dados é o de hoje pela metade, e comparado com dias inteiros dava queda falsa
    (auditoria de 2026-11-10)."""
    return min(referencia(indice), dia_em_andamento() - timedelta(days=1))


def primeiro_dia(dias):
    """O 1º dia de uma coluna `_dia` (ou None): o começo da janela lida daquela fonte."""
    if dias is None or not len(dias):
        return None
    primeiro = pd.to_datetime(dias, errors="coerce").min()
    return primeiro.date() if pd.notna(primeiro) else None


def primeiro_dia_do_producao(indice):
    return primeiro_dia(_datas_do_producao(indice))


def etapa_da_compmatrizo(indice, linhas, pedida=""):
    """Em que etapa os gráficos que COMPARAM quantidades (motivos, rankings, tendência, dispersão, mapa) são feitos
    (R1 da evolução estratégica): a mesma folha passa por várias etapas e cada etapa conta numa unidade, então comparar
    peças entre itens só vale dentro de uma etapa. Devolve (escolhida ou None, [etapas do recorte]).
    None = o recorte tem uma etapa só (nada a escolher). Pedida inválida ou vazia = a etapa com mais OPs no recorte."""
    if linhas is None or linhas.empty:
        return None, []
    mapa = setores.de_indice(indice)["mapa"]
    setor = linhas["maquina"].astype(object).map(mapa)
    com = linhas.assign(_setor=setor)[setor.notna()]
    etapas = [e["setor"] for e in unidades.por_etapa(indice, com)] if not com.empty else []
    if len(etapas) <= 1:
        return None, etapas
    if pedida in etapas:
        return pedida, etapas
    ops = com.groupby("_setor")["op"].nunique()
    return max(etapas, key=lambda e: (int(ops.get(e, 0)), -etapas.index(e))), etapas


def so_da_etapa(indice, tabela, etapa):
    """As linhas de uma tabela com `maquina` só das máquinas da etapa (None = a tabela inteira)."""
    if etapa is None or tabela is None or tabela.empty:
        return tabela
    maquinas = set(setores.de_indice(indice)["maquinas"].get(etapa, []))
    return tabela[tabela["maquina"].isin(maquinas)]


OPS_ENVOLVIDAS = 5


def ops_envolvidas(base, coluna, nomes, medida, limite=OPS_ENVOLVIDAS):
    """As OPs que mais pesaram em cada item de um ranking (I3 da evolução estratégica: evidência por padrão).
    {nome do item: [{"op", "valor"}]} com as `limite` maiores pela `medida` (perda, minutos...). Na dimensão OP, nada."""
    if coluna == "op" or base is None or base.empty or "op" not in base:
        return {}
    b = base[base[coluna].isin(list(nomes)) & base["op"].notna()]
    if b.empty:
        return {}
    soma = b.groupby([coluna, "op"])[medida].sum()
    soma = soma[soma > 0]
    resultado = {}
    for nome, grupo in soma.groupby(level=0):
        maiores = grupo.droplevel(0).nlargest(limite)
        resultado[nome] = [{"op": str(op), "valor": int(round(float(v)))} for op, v in maiores.items()]
    return resultado


def periodo_anterior(inicio, fim, desde=None):
    """Com o que comparar o período: o mesmo número de dias logo antes, com os MESMOS dias da semana (fábrica de
    segunda não se compara com fim de semana): até 4 semanas, volta semanas inteiras (ontem = o mesmo dia da semana
    passada; seg–ter = seg–ter da semana passada); 28 dias ou mais, o período logo antes. None quando não há período
    ("tudo") ou quando ele tem o dia em andamento, que ainda está pela metade (a seta mentiria).

    `desde` = o 1º dia lido da fonte da tela (a janela é móvel: 6 meses, 3 para setup/paradas/performance). Se o
    período anterior começa antes dele, metade dele não está na base e a comparação seria falsa: None (R9 da evolução
    estratégica)."""
    if inicio is None or fim >= dia_em_andamento():
        return None
    dias = (fim - inicio).days + 1
    volta = dias if dias >= 28 else -(-dias // 7) * 7
    ant_ini, ant_fim = inicio - timedelta(days=volta), fim - timedelta(days=volta)
    if desde is not None and ant_ini < (desde.date() if hasattr(desde, "date") else desde):
        return None
    return ant_ini, ant_fim


def resolver_periodo(indice, f):
    """(início, fim) inclusivos, ou (None, None) para "tudo"."""
    if f.periodo_de or f.periodo_ate:
        inicio = _data(f.periodo_de, "periodo_de") if f.periodo_de else None
        fim = _data(f.periodo_ate, "periodo_ate") if f.periodo_ate else referencia(indice)
        inicio = inicio or fim - timedelta(days=29)
        if inicio > fim:
            raise ErroAnalise("O início do período é depois do fim.")
        return inicio, fim
    if f.periodo in ("", "tudo"):
        return None, None
    if f.periodo in PERIODOS_DO_CALENDARIO:
        return PERIODOS_DO_CALENDARIO[f.periodo](_hoje())
    fim = ultimo_dia_completo(indice)
    if f.periodo in PERIODOS:
        return fim - timedelta(days=PERIODOS[f.periodo] - 1), fim
    if f.periodo == "mes":
        return fim.replace(day=1), fim
    raise ErroAnalise("Período inválido. Use hoje, ontem, anteontem, semana, semana_passada, 7d, 30d, mes, "
                      "mes_passado, 90d, tudo ou datas.")


def _mesmo_texto(serie, valor):
    return serie.fillna("").map(normalizar_texto) == normalizar_texto(valor)


def _algum_texto(serie, lista):
    procurados = {normalizar_texto(v) for v in lista}
    return _por_valor(serie.fillna(""), lambda v: normalizar_texto(v) in procurados).astype(bool)


def aplicar_filtros(indice, f, periodo=None, linhas=None):
    """Linhas que passam nos filtros (o período vem já resolvido).

    Por padrão, as do Produção. `linhas` pode ser outra tabela com as mesmas colunas (op, maquina, cliente,
    faca, produto, _dia, _turno, _operador), como a tabela de perdas por motivo (perdas.py).
    """
    linhas = preparar_producao(indice) if linhas is None else linhas
    mascara = pd.Series(True, index=linhas.index)
    if f.planta:
        mascara &= _mascara_planta(indice, linhas, f.planta)
    inicio, fim = periodo if periodo else (None, None)
    if inicio is not None:
        dias = linhas["_dia"]
        mascara &= (dias >= pd.Timestamp(inicio)) & (dias <= pd.Timestamp(fim))
    maquinas = maquinas_do_filtro(indice, f)
    if maquinas is not None:
        mascara &= linhas["maquina"].isin(maquinas)
    if f.op:
        mascara &= linhas["op"].isin({normalizar_op(v) for v in valores(f.op)})
    for campo in ("cliente", "faca", "produto"):
        if getattr(f, campo):
            casa = _algum_texto(linhas[campo], valores(getattr(f, campo)))
            if campo == "cliente" and "cliente_producao" in linhas:      # o grupo do Produção também vale ("JBS")
                casa |= _algum_texto(linhas["cliente_producao"], valores(f.cliente))
            mascara &= casa
    if f.turno:
        mascara &= linhas["_turno"].isin(valores(f.turno))
    if f.operador:
        mascara &= _algum_texto(linhas["_operador"], valores(f.operador))
    if f.turma and "turma" in linhas:     # as tabelas sem turma (entregas, atendimento) não oferecem o filtro
        mascara &= _algum_texto(linhas["turma"], valores(f.turma))
    if f.material or f.lote:
        mascara &= linhas["op"].isin(ops_dos_materiais(indice, f))
    if f.situacao:
        if f.situacao not in FILTRO_SITUACAO:
            raise ErroAnalise("Situação inválida.")
        ops = indice.ops.loc[indice.ops["situacao"] == FILTRO_SITUACAO[f.situacao], "op"]
        mascara &= linhas["op"].isin(set(ops))
    if f.status:
        if f.status not in FILTRO_STATUS:
            raise ErroAnalise("Status inválido. Use abertas, encerradas, canceladas ou sem_status.")
        ops = indice.ops.loc[mascara_status(indice.ops["status_op"], f.status), "op"]
        mascara &= linhas["op"].isin(set(ops))
    return linhas[mascara]


def maquinas_do_filtro(indice, f):
    """As máquinas dos filtros máquina e setor juntos (os dois = as máquinas escolhidas que são do setor), ou None
    quando nenhum dos dois está ligado. Setor sem máquina conhecida = conjunto vazio (nada, nunca tudo)."""
    if not f.maquina and not f.setor:
        return None
    escolhidas = set(valores(f.maquina)) if f.maquina else None
    if f.setor:
        do_setor = setores.maquinas_dos_setores(indice, valores(f.setor))
        escolhidas = do_setor if escolhidas is None else escolhidas & do_setor
    return escolhidas


def ops_das_maquinas(indice, f):
    """As OPs que passaram por alguma máquina dos filtros máquina/setor (telas por OP inteira), ou None."""
    maquinas = maquinas_do_filtro(indice, f)
    if maquinas is None:
        return None
    return set().union(*(indice.ops_por_maquina.get(m, set()) for m in maquinas))


def ops_dos_materiais(indice, f):
    """OPs do filtro de material (tinta, verniz, cartão...: na arte OU consumiu) e de lote (produziu OU consumiu),
    as mesmas regras da lista de OPs (analisador). Vários valores = qualquer um deles; material e lote juntos =
    os dois. Sem a fonte de materiais (planilhas, banco fora do ar): nenhuma OP, nunca "todas"."""
    m = materiais.de_indice(indice)
    conjuntos = []
    if f.material:
        conjuntos.append(set().union(*(materiais.ops_do_material(m, v) for v in valores(f.material))))
    if f.lote:
        conjuntos.append(set().union(*(materiais.ops_do_lote(m, v) for v in valores(f.lote))))
    return set.intersection(*conjuntos) if conjuntos else set()


def chave_da_planta(valor):
    """Valor do filtro planta= -> "matriz"/"filial", ou None (as duas). Inválido = ErroAnalise (400)."""
    try:
        return planta_do_filtro(valor)
    except ValueError as erro:
        raise ErroAnalise(str(erro)) from None


def _mascara_planta(indice, linhas, valor):
    """Só as linhas das máquinas da planta (decisão do usuário, 2026-10-09: escolhida uma planta, nenhum número,
    gráfico ou ranking traz máquina da outra). Uma OP que rodou nas duas entra só com a parte desta planta;
    máquina sem planta cadastrada fica fora (só aparece em "Ambas")."""
    planta = chave_da_planta(valor)
    if planta is None:
        return pd.Series(True, index=linhas.index)
    return (_por_valor(linhas["maquina"], planta_da_maquina) == planta).astype(bool)


# ------------------------------------------------------------------ números

def _int(valor):
    return int(round(float(valor))) if pd.notna(valor) else 0


def _pct(perda, producao):
    return round(float(perda) / float(producao) * 100, 1) if producao and producao > 0 else None


def kpis(indice, linhas):
    producao, perda = float(linhas["_producao"].sum()), float(linhas["_perda"].sum())
    ops = linhas["op"].unique()
    situacoes = indice.ops_por_numero.loc[ops, "situacao"].value_counts() if len(ops) else pd.Series(dtype=int)
    status = indice.ops_por_numero.loc[ops, "status_op"] if len(ops) else pd.Series(dtype=object)
    return {
        "ops": int(len(ops)),
        "producao": _int(producao), "perda": _int(perda), "pecas_boas": _int(producao - perda),
        "perda_pct": _pct(perda, producao),
        # O recorte pode misturar folhas, cartuchos e kg: a tela mostra por unidade quando há mais de uma.
        "por_unidade": unidades.por_unidade(indice, linhas),
        # E por etapa (setor), na ordem do processo: a mesma folha passa por várias etapas, então a tela mostra cada
        # etapa na sua unidade e não um total da fábrica (R1 da evolução estratégica).
        "por_etapa": unidades.por_etapa(indice, linhas),
        "excedidas": int(situacoes.get(STATUS_EXCEDIDA, 0)), "quebras": int(situacoes.get(STATUS_QUEBRA, 0)),
        "dentro": int(situacoes.get(STATUS_DENTRO, 0)),
        "pendentes": int(situacoes.get(STATUS_PENDENTE, 0)),
        **contar_status(status),
    }


# Dimensão -> coluna das linhas do Produção. Turno como as outras telas o mostram (preparar_producao).
_COLUNA_DA_DIMENSAO = {"turno": "_turno"}


def _agregar(indice, linhas, dimensao):
    """Uma linha por valor da dimensão: produção, perda, OPs, quebras e excedidas."""
    coluna = _COLUNA_DA_DIMENSAO.get(dimensao, dimensao)
    base = linhas.dropna(subset=[coluna])
    if base.empty:
        return pd.DataFrame(columns=["nome", "producao", "perda", "ops", "quebras", "excedidas"])
    tabela = base.groupby(coluna).agg(producao=("_producao", "sum"), perda=("_perda", "sum"),
                                      ops=("op", "nunique"))
    if dimensao == "maquina":
        # Na máquina, a situação é a da própria máquina naquela OP.
        pares = base[["op", "maquina"]].drop_duplicates().merge(indice.maq[["op", "maquina", "status"]],
                                                               on=["op", "maquina"], how="left")
    else:
        pares = base[list(dict.fromkeys([coluna, "op"]))].drop_duplicates()   # na dimensão OP, só "op"
        pares = pares.assign(status=pares["op"].map(indice.ops_por_numero["situacao"]))
    contagem = pares.assign(quebras=pares["status"] == STATUS_QUEBRA,
                            excedidas=pares["status"] == STATUS_EXCEDIDA).groupby(coluna)[["quebras", "excedidas"]].sum()
    tabela = tabela.join(contagem).fillna(0).reset_index().rename(columns={coluna: "nome"})
    tabela["nome"] = tabela["nome"].astype(str)
    return tabela


def _itens(indice, tabela, dimensao, medida):
    resultado = []
    unidade = unidades.das_maquinas(indice) if dimensao == "maquina" else {}
    for r in tabela.itertuples():
        item = {"nome": r.nome, "ops": int(r.ops), "producao": _int(r.producao), "perda": _int(r.perda),
                "pecas_boas": _int(r.producao - r.perda), "perda_pct": _pct(r.perda, r.producao),
                "quebras": int(r.quebras), "excedidas": int(r.excedidas)}
        item["valor"] = item[medida]
        if dimensao == "maquina":
            item["unidade"] = unidade.get(r.nome)
        if dimensao == "op" and r.nome in indice.ops_por_numero.index:
            cliente = indice.ops_por_numero.at[r.nome, "cliente"]
            item["detalhe"] = cliente if isinstance(cliente, str) else None
        resultado.append(item)
    return resultado


def ranking(indice, linhas, dimensao, medida="perda_pct", ordem="pior", limite=None):
    if dimensao == "operador":
        raise ErroAnalise(SEM_RANKING_POR_OPERADOR)
    if dimensao not in DIMENSOES:
        raise ErroAnalise("Dimensão inválida. Use: " + ", ".join(DIMENSOES) + ".")
    if medida not in MEDIDAS:
        raise ErroAnalise("Medida inválida. Use: " + ", ".join(MEDIDAS) + ".")
    if ordem not in ("melhor", "pior"):
        raise ErroAnalise("Ordem inválida. Use melhor ou pior.")
    limite = max(1, min(int(limite or regras.valor("rankings.itens")), 50))
    tabela = _agregar(indice, linhas, dimensao)
    if tabela.empty:
        return {"dimensao": dimensao, "medida": medida, "ordem": ordem, "total": 0, "itens": []}
    with np.errstate(divide="ignore", invalid="ignore"):
        tabela["perda_pct"] = np.where(tabela["producao"] > 0, tabela["perda"] / tabela["producao"] * 100, np.nan)
    tabela["pecas_boas"] = tabela["producao"] - tabela["perda"]
    menor_e_melhor = MEDIDAS[medida][1]
    crescente = (ordem == "melhor") == menor_e_melhor
    # Perda % (e qualquer "menor é melhor" pedido como melhor) exige produção mínima: senão
    # quem fez 3 peças com 0 de perda, ou 3 com 3 de perda, ocuparia o topo.
    # Os que saem pelo mínimo são contados (e os primeiros nomeados): nada some calado.
    abaixo = []
    if medida == "perda_pct" or (menor_e_melhor and ordem == "melhor"):
        fora = tabela[(tabela["producao"] < regras.valor("rankings.producao_minima")) & (tabela["producao"] > 0)]
        abaixo = sorted(fora["nome"].astype(str))
        tabela = tabela[tabela["producao"] >= regras.valor("rankings.producao_minima")]
    tabela = tabela.dropna(subset=[medida])
    tabela = tabela.sort_values([medida, "producao", "nome"], ascending=[crescente, False, True], kind="stable")
    return {"dimensao": dimensao, "medida": medida, "ordem": ordem, "total": int(len(tabela)),
            "itens": _itens(indice, tabela.head(limite), dimensao, medida),
            "abaixo_do_minimo": len(abaixo), "abaixo_do_minimo_nomes": abaixo[:5]}


LIMITE_LISTA_OPS = 1000


def lista_ops(indice, linhas, todas_as_plantas=None, limite=LIMITE_LISTA_OPS):
    """As OPs dos filtros (as que mais produziram primeiro): produção e perda do recorte, situação da OP inteira.

    `todas_as_plantas` = as mesmas linhas sem o filtro de planta: as OPs são as que passaram pela planta, mas os
    números de cada uma somam as duas plantas (decisão do usuário, 2026-10-09: na lista, o total da OP)."""
    if linhas.empty:
        return {"total": 0, "itens": []}
    if todas_as_plantas is not None:
        linhas = todas_as_plantas[todas_as_plantas["op"].isin(set(linhas["op"]))]
    tabela = (linhas.groupby("op").agg(producao=("_producao", "sum"), perda=("_perda", "sum"))
              .sort_values("producao", ascending=False))
    total = len(tabela)
    topo = tabela.head(limite)
    etapas = _etapas_por_op(indice, linhas[linhas["op"].isin(set(topo.index))])
    # As colunas da OP de uma vez só (e não uma busca de linha por OP: era 70% do tempo do painel).
    info = indice.ops_por_numero.loc[topo.index, ["cliente", "faca", "situacao", "status_op", "ultima_producao"]]
    itens = []
    for numero, producao, perda, cliente, faca, situacao, status_op, ultima in zip(
            topo.index, topo["producao"].tolist(), topo["perda"].tolist(), info["cliente"].tolist(),
            info["faca"].tolist(), info["situacao"].tolist(), info["status_op"].tolist(), info["ultima_producao"].tolist()):
        itens.append({"op": str(numero), "cliente": cliente if isinstance(cliente, str) else None,
                      "faca": faca if isinstance(faca, str) else None, "situacao": situacao,
                      "status_op": status_op if isinstance(status_op, str) else None,
                      "ultima_producao": ultima.strftime("%d/%m/%Y") if not pd.isna(ultima) else None,
                      "producao": _int(producao), "perda": _int(perda),
                      "pecas_boas": _int(producao - perda), "perda_pct": _pct(perda, producao),
                      "etapas": etapas.get(str(numero), [])})
    return {"por": "op", "total": total, "itens": itens}


def _etapas_por_op(indice, linhas):
    """{op: [{setor, unidade, producao, pecas_boas, perda, perda_pct}]} na ordem do processo (R1 da evolução
    estratégica): a OP passa por várias etapas, e a mesma folha é contada em cada uma; a tela mostra etapa por etapa,
    e os totais da OP (producao/perda acima) ficam só na API, para quem já os usa."""
    if linhas.empty:
        return {}
    resultado = {}
    for op, grupo in linhas.groupby("op", sort=False):
        resultado[str(op)] = unidades.por_etapa(indice, grupo)
    return resultado


# A lista "OPs do filtro" vista por OP (padrão) ou por OP × Máquina (planejado × peças boas de cada máquina).
LISTA_POR = ("op", "maquina")


def andamento(planejado, boas, status):
    """Onde cada máquina está em relação ao planejado (só informação, sem cor de alerta: ver CLAUDE.md).
    sem_planejado / nao_produziu (planejado e nenhuma peça boa) / abaixo / dentro / acima (margem de referência)."""
    com_plano = planejado.notna() & (planejado > 0)
    return np.select([~com_plano, boas <= 0, status == STATUS_QUEBRA, status == STATUS_EXCEDIDA],
                     ["sem_planejado", "nao_produziu", "abaixo", "acima"], default="dentro")


def lista_op_maquina(indice, linhas, limite=LIMITE_LISTA_OPS):
    """Uma linha por OP × máquina que aparece nos filtros: planejado × peças boas (a comparação da página da OP).

    Os filtros (período, planta, máquina...) escolhem QUAIS máquinas aparecem; os números são os da OP inteira
    naquela máquina (`indice.maq`), porque o planejado é da OP inteira: boas só do período dariam um % falso.
    Ordem: o que menos foi feito do planejado primeiro (a OP programada que não rodou); sem planejado no fim.
    Não há total de planejado: cada máquina tem a sua unidade (folhas, caixas)."""
    margem = {"acima": config.MARGEM_ACEITAVEL, "abaixo": config.MARGEM_ACEITAVEL}
    pares = linhas.dropna(subset=["maquina"])[["op", "maquina"]].drop_duplicates()
    if pares.empty:
        return {"por": "maquina", "total": 0, "ops": 0, "margem": margem, "itens": []}
    maq = indice.maq.loc[~indice.maq["so_apontamentos"], ["op", "maquina", "qtd_planejada", "pecas_boas", "diferenca",
                                                       "percentual", "status"]]
    tabela = pares.astype(str).merge(maq, on=["op", "maquina"], how="left")
    tabela["andamento"] = andamento(tabela["qtd_planejada"], tabela["pecas_boas"].fillna(0), tabela["status"])
    tabela = tabela.assign(_sem=tabela["andamento"] == "sem_planejado").sort_values(
        ["_sem", "percentual", "op", "maquina"], ascending=[True, True, False, True], kind="stable")
    total = len(tabela)
    topo = tabela.head(limite)
    info = indice.ops_por_numero.loc[topo["op"], ["cliente", "faca", "status_op"]]
    itens = []
    for (numero, maquina, planejado, boas, diferenca, percentual, situacao, cliente, faca, status_op) in zip(
            topo["op"].tolist(), topo["maquina"].tolist(), topo["qtd_planejada"].tolist(), topo["pecas_boas"].tolist(),
            topo["diferenca"].tolist(), topo["percentual"].tolist(), topo["andamento"].tolist(),
            info["cliente"].tolist(), info["faca"].tolist(), info["status_op"].tolist()):
        itens.append({"op": numero, "maquina": maquina,
                      "cliente": cliente if isinstance(cliente, str) else None,
                      "faca": faca if isinstance(faca, str) else None,
                      "status_op": status_op if isinstance(status_op, str) else None,
                      "planejado": _int(planejado) or None, "pecas_boas": max(_int(boas), 0),
                      "diferenca": None if pd.isna(diferenca) else _int(diferenca),
                      "percentual": None if pd.isna(percentual) else round(float(percentual), 1),
                      "andamento": situacao})
    return {"por": "maquina", "total": total, "ops": int(tabela["op"].nunique()), "margem": margem, "itens": itens}


def motivos_perda(linhas, tabela=None, limite=LIMITE_MOTIVOS):
    """De onde vem a perda (Pareto): os motivos do Produção (SETUP, VIRANDO...), do maior para o menor.

    `tabela` = a tabela de perdas por motivo da tela Perdas (perdas.montar_tabela), com os mesmos filtros. A
    perda é a soma dos motivos (ver indice.py), então os itens fecham com o total. Sem `tabela`, ela é montada
    a partir das linhas (o painel passa a já guardada no índice, que é mais rápido).
    """
    total = float(linhas["_perda"].sum())
    if total <= 0:
        return {"total": 0, "itens": []}
    if tabela is None:
        from backend.services import perdas   # perdas.py importa este módulo
        tabela = perdas.montar_tabela(linhas)
    somas = tabela.groupby("motivo")["perda"].sum().sort_values(ascending=False, kind="stable")
    partes = [(str(motivo), float(valor)) for motivo, valor in somas.head(limite).items() if valor > 0]
    outros = float(somas.iloc[limite:].sum())
    if outros > 0:
        partes.append(("Outros motivos", outros))
    itens, acumulado = [], 0.0
    for motivo, valor in partes:
        acumulado += valor
        itens.append({"nome": motivo, "perda": _int(valor), "pct": _pct(valor, total),
                      "acumulado": _pct(min(acumulado, total), total)})
    return {"total": _int(total), "itens": itens}


def dispersao(indice, linhas, dimensao="maquina"):
    """Produzida × perda % (um ponto por máquina ou faca): volume grande com perda alta salta aos olhos."""
    tabela = _agregar(indice, linhas, dimensao)
    tabela = tabela[tabela["producao"] > 0].sort_values("producao", ascending=False).head(LIMITE_DISPERSAO)
    return [{"nome": r.nome, "producao": _int(r.producao), "perda": _int(r.perda),
             "perda_pct": _pct(r.perda, r.producao), "ops": int(r.ops)} for r in tabela.itertuples()]


def matriz(linhas):
    """Mapa de calor: perda % de cada máquina em cada faca (as que mais produziram)."""
    base = linhas.dropna(subset=["maquina", "faca"])
    if base.empty:
        return {"linhas": [], "colunas": [], "celulas": []}
    maquinas = base.groupby("maquina")["_producao"].sum().nlargest(MATRIZ_LINHAS).index.tolist()
    facas = base.groupby("faca")["_producao"].sum().nlargest(MATRIZ_COLUNAS).index.tolist()
    recorte = base[base["maquina"].isin(maquinas) & base["faca"].isin(facas)]
    somas = recorte.groupby(["maquina", "faca"]).agg(producao=("_producao", "sum"), perda=("_perda", "sum"))
    celulas = []
    for m in maquinas:
        linha = []
        for f in facas:
            if (m, f) in somas.index and somas.at[(m, f), "producao"] > 0:
                r = somas.loc[(m, f)]
                linha.append({"producao": _int(r["producao"]), "perda": _int(r["perda"]),
                              "perda_pct": _pct(r["perda"], r["producao"])})
            else:
                linha.append(None)
        celulas.append(linha)
    return {"linhas": [str(m) for m in maquinas], "colunas": [str(f) for f in facas], "celulas": celulas}


# ------------------------------------------------------------------ painel

def _perdas_do_recorte(indice, f, periodo):
    """Tabela de perdas por motivo (a da tela Perdas, guardada no índice) com os filtros do painel."""
    from backend.services import perdas   # perdas.py importa este módulo
    return aplicar_filtros(indice, f, periodo, linhas=perdas.tabela_de_perdas(indice))


def painel(indice, f, ranking_dimensao="faca", ranking_medida="perda_pct",
           ranking_ordem="pior", dispersao_dimensao="maquina", ranking_limite=None, lista_por="op", etapa=""):
    if lista_por not in LISTA_POR:
        raise ErroAnalise("Lista: use op ou maquina.")
    inicio, fim = resolver_periodo(indice, f)
    linhas = aplicar_filtros(indice, f, (inicio, fim))
    anterior = None
    desde = primeiro_dia_do_producao(indice)
    if periodo_anterior(inicio, fim, desde):
        anterior_ini, anterior_fim = periodo_anterior(inicio, fim, desde)
        anterior = kpis(indice, aplicar_filtros(indice, f, (anterior_ini, anterior_fim)))
        anterior["inicio"], anterior["fim"] = anterior_ini.isoformat(), anterior_fim.isoformat()
    atual = kpis(indice, linhas)
    if dispersao_dimensao not in ("maquina", "faca", "cliente"):
        raise ErroAnalise("Dispersão: use maquina, faca ou cliente.")
    # Motivos, ranking, dispersão e mapa comparam peças: dentro de UMA etapa (os indicadores e a lista seguem tudo).
    escolhida, etapas = etapa_da_compmatrizo(indice, linhas, etapa)
    comparar = so_da_etapa(indice, linhas, escolhida)
    perdas_recorte = so_da_etapa(indice, _perdas_do_recorte(indice, f, (inicio, fim)), escolhida)
    return {
        "periodo": {"inicio": inicio.isoformat() if inicio else None, "fim": fim.isoformat() if fim else None,
                    "referencia": referencia(indice).isoformat()},
        "kpis": {"atual": atual, "anterior": anterior},
        "situacoes": {chave: atual[chave] for chave in ("excedidas", "quebras", "dentro", "pendentes")},
        "status": {chave: atual[chave] for chave in FILTRO_STATUS},
        "compmatrizo": {"etapa": escolhida, "etapas": etapas,
                       "unidade": unidades.do_setor(indice, escolhida) if escolhida else None},
        "motivos": motivos_perda(comparar, perdas_recorte),
        "ranking": ranking(indice, comparar, ranking_dimensao, ranking_medida, ranking_ordem, ranking_limite),
        "dispersao": dispersao(indice, comparar, dispersao_dimensao),
        "matriz": matriz(comparar),
        # Por máquina, a planta vale por linha (só as máquinas dela), como no resto do painel.
        "lista_ops": lista_op_maquina(indice, linhas) if lista_por == "maquina" else
                     lista_ops(indice, linhas, aplicar_filtros(indice, replace(f, planta=""), (inicio, fim))
                               if f.planta else None),
        "opcoes": opcoes(indice, f.planta),
        "ranking_producao_minima": regras.valor("rankings.producao_minima"),
    }


def opcoes(indice, planta=""):
    """Listas dos segmentadores (máquinas, clientes e facas, das que mais aparecem para as que menos).
    Com planta, só as máquinas dela (o filtro ainda aceita qualquer nome digitado)."""
    maquinas = indice.maquinas
    planta = chave_da_planta(planta)
    if planta:
        maquinas = maquinas[maquinas["planta"] == planta]
    return {
        "maquinas": maquinas["nome"].tolist(),
        "clientes": indice.valores["cliente"]["valor"].head(3000).tolist(),
        "facas": indice.valores["faca"]["valor"].head(3000).tolist(),
    }


LIMITE_MATERIAIS_NA_LISTA = 2000


def opcoes_do_inicio(indice):
    """Listas dos filtros a mais do Início: turnos, operadores e turmas do Produção (operadores e turmas de quem mais
    produziu) e os materiais das OPs (tinta, verniz, cartão...; os mais usados, com a descrição). Lote se digita:
    são dezenas de milhares. `materiais_indisponivel` = por que não há materiais (a tela esconde o campo)."""
    producao = preparar_producao(indice)
    turnos = sorted(producao["_turno"].dropna().unique().tolist(), key=lambda t: [int(p) if p.isdigit() else p
                                                                            for p in re.split(r"(\d+)", str(t))])
    operadores = producao.groupby("_operador")["_producao"].sum().sort_values(ascending=False)
    turmas = pd.Series(dtype=float)
    if "turma" in producao:
        turma = _por_valor(producao["turma"], lambda v: (str(v).strip() or None) if pd.notna(v) else None)
        turmas = producao["_producao"].groupby(turma).sum().sort_values(ascending=False)
    m = materiais.de_indice(indice)
    lista = [] if m is None else [
        {"nome": str(r.valor), "detalhe": None if pd.isna(r.detalhe) else str(r.detalhe), "ops": int(r.n)}
        for r in m["valores_material"].head(LIMITE_MATERIAIS_NA_LISTA).itertuples()]
    return {
        "turnos": [{"nome": str(t)} for t in turnos],
        "operadores": [{"nome": str(o)} for o in operadores.index],
        "turmas": [{"nome": str(t)} for t in turmas.index],
        "materiais": lista,
        "materiais_indisponivel": None if m is not None else materiais.indisponivel(indice),
    }


# ------------------------------------------------------------------ comparar

TIPOS_COMPMATRIZO = {"op": "OP", "faca": "Faca", "maquina": "Máquina", "cliente": "Cliente"}
MAX_COMPARAR = 3


def _linhas_do_item(indice, tipo, item):
    producao = indice.producao
    if tipo == "op":
        numero = item.replace(".", "").replace(" ", "")
        return numero, producao[producao["op"] == numero]
    if tipo == "maquina":
        return item, producao[producao["maquina"] == item]
    return item, producao[_mesmo_texto(producao[tipo], item)]


def _por_maquina(indice, tipo, nome, linhas):
    tabela = linhas.groupby("maquina").agg(producao=("_producao", "sum"), perda=("_perda", "sum")).reset_index()
    situacao = {}
    if tipo == "op":
        maq = indice.maq[indice.maq["op"] == nome]
        situacao = dict(zip(maq["maquina"], maq["status"]))
    tabela = tabela.sort_values("producao", ascending=False)
    return [{"maquina": str(r.maquina), "producao": _int(r.producao), "perda": _int(r.perda),
             "pecas_boas": _int(r.producao - r.perda), "perda_pct": _pct(r.perda, r.producao),
             "situacao": situacao.get(r.maquina)} for r in tabela.itertuples()]


def comparar(indice, tipo, itens, planta=""):
    """Compara 2 ou 3 itens. Com planta, máquina/faca/cliente contam só as linhas das máquinas dela;
    OPs são escolhidas uma a uma e não são filtradas."""
    if tipo not in TIPOS_COMPMATRIZO:
        raise ErroAnalise("Tipo inválido. Compare op, faca, maquina ou cliente.")
    por_planta = chave_da_planta(planta)
    itens = [i.strip() for i in itens if i and i.strip()]
    if not 2 <= len(itens) <= MAX_COMPARAR:
        raise ErroAnalise(f"Escolha de 2 a {MAX_COMPARAR} itens para comparar.")
    resultado = []
    for item in itens:
        nome, linhas = _linhas_do_item(indice, tipo, item)
        if linhas.empty:
            raise ItemNaoEncontrado(f"{TIPOS_COMPMATRIZO[tipo]} {item} não encontrada no Produção.")
        if por_planta and tipo != "op":
            linhas = linhas[_mascara_planta(indice, linhas, por_planta)]
            if linhas.empty:
                raise ItemNaoEncontrado(f"{TIPOS_COMPMATRIZO[tipo]} {item} não tem produção em {PLANTAS[por_planta]}.")
        k = kpis(indice, linhas)
        detalhe = None
        if tipo == "op":
            resumo = indice.ops_por_numero.loc[nome]
            k["situacao"] = resumo["situacao"]
            k["status_op"] = resumo["status_op"] if isinstance(resumo["status_op"], str) else None
            k["solicitada"] = _int(resumo["qtd_solicitada"])
            detalhe = " · ".join(str(v) for v in (resumo["cliente"], resumo["produto"]) if isinstance(v, str))
        k["maquinas"] = int(linhas["maquina"].nunique())
        k["pct_fora"] = round((k["quebras"] + k["excedidas"]) / k["ops"] * 100, 1) if k["ops"] else None
        resultado.append({"nome": nome, "detalhe": detalhe, "kpis": k,
                          "por_maquina": _por_maquina(indice, tipo, nome, linhas)})

    def linha(chave, rotulo, formato="numero", melhor=None):
        valores = [i["kpis"].get(chave) for i in resultado]
        destaque = None
        validos = [(v, n) for n, v in enumerate(valores) if v is not None]
        if melhor == "menor" and len(validos) > 1 and len({v for v, _ in validos}) > 1:
            destaque = min(validos)[1]
        return {"chave": chave, "rotulo": rotulo, "formato": formato, "melhor": melhor,
                "valores": valores, "destaque": destaque}

    linhas_tabela = [linha("producao", "Produzida"), linha("pecas_boas", "Peças boas"), linha("perda", "Perda"),
                     linha("perda_pct", "Perda %", "pct", "menor"), linha("maquinas", "Máquinas")]
    if tipo == "op":
        linhas_tabela = [linha("status_op", "Status", "status"), linha("solicitada", "Solicitada")] + linhas_tabela
    else:
        linhas_tabela += [linha("ops", "OPs"), linha("abertas", "OPs abertas"), linha("encerradas", "OPs encerradas")]
    return {"tipo": tipo, "itens": resultado, "linhas": linhas_tabela}
