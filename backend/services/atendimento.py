"""Cartão atendido (tela "Atendimento" e cartão na página da OP): quantas folhas de cartão o almoxarifado atendeu
para cada OP — a "Qtde Atendida" em FL do relatório "05 - Histórico da OP" do Apontamentos — somadas por OP, faca, cliente,
produto, cartão, máquina e período.

Regras (design em docs/superpowers/specs/2026-10-15-cartao-atendido-design.md; conferido com 2.370 relatórios 05):
- FOLHAS = lançamentos de cartão em folha (ItensEstoque.TipoDeMaterial PF, unidade FL) com a OP no DocumentoOrigem2.
  RMP e RME somam (atendido); DMP e DPCI subtraem (devolvido) — o débito/crédito da transação que o 05 usa.
  Líquido = atendido − devolvido. RME = REQUISIÇÃO EXTRA (confirmado pelo usuário no Apontamentos, 2026-10-19): o cartão
  pedido além da requisição normal (RMP). Continua somando no atendido e também aparece sozinha ("extras"); no banco,
  2026: cada RME tem requisição própria, 98% vêm depois da RMP da mesma OP, ~11% dela em média. 2.360 de 2.370 OPs batem com o total do 05; as 10 restantes são linhas que o próprio
  05 repete. É dado lançado no ERP: nada é estimado.
- EMBALAGENS (EMB) "pela estrutura" = folhas × fator do processo em que o cartão entra (EstrSaidas/EstrProcessos,
  como o 05). O 05 usa o processo do item da requisição, que o OPTracker não pode ler; aqui o processo é escolhido,
  nesta ordem: (1) o processo da OP em que ESTE cartão está cadastrado (EstrMateriais); (2) o processo cujo cartão
  cadastrado tem o MESMO FORMATO de folha (os números "850F730" do código); (3) o único processo da OP com saída.
  Mais de um fator possível = "sem conversão" (nunca um número escolhido no escuro). Conferido linha a linha com o
  05: 1.349 iguais, 11 diferentes (a requisição tinha "UF"/"QF" escrito na observação) e 93 sem conversão.
- Período = a data do movimento (DataLanc). Os outros filtros são da OP inteira (como a tela Entregas): planta = a
  OP passou por ela; máquina = a OP passou por ela. Uma OP conta em TODAS as máquinas por onde passou, então o
  ranking por máquina não soma o total (o ERP não diz em que máquina a folha entrou).
- É medida, não status: não muda situação, perda, CPA nem status da OP. Não existe "requisitado" aqui (a tabela das
  requisições não tem permissão de leitura).
"""
import re
from datetime import timedelta

import pandas as pd

from backend.services import regras
from backend.services.analises import ErroAnalise, chave_da_planta, ops_das_maquinas, resolver_periodo, valores
from backend.services.analises import periodo_anterior, primeiro_dia
from backend.services.indice import FILTRO_STATUS, _texto_limpo, mascara_status
from backend.services.perdas import AGRUPAMENTOS, MESES, inicio_do_grupo
from backend.utils import colunas
from backend.utils.numeros import normalizar_op
from backend.utils.texto import normalizar_texto

SEM_FONTE = "O cartão atendido vem só do banco (as planilhas não têm)."
# Débito (atendido, soma) e crédito (devolvido, subtrai), como o relatório 05 do Apontamentos.
SINAL = {"RMP": 1, "RME": 1, "DMP": -1, "DPCI": -1}
EXTRA = "RME"
# Filtro "Requisição extra": as OPs com (ou sem) requisição extra no período, com todos os lançamentos delas.
FILTRO_EXTRA = ("com", "sem")
LIMITE_LISTA = 3000
LIMITE_LANCAMENTOS = 3000
DIMENSOES = ("faca", "maquina", "cliente", "produto", "cartao")
MEDIDAS = ("folhas", "emb", "ops", "extras")
# Formato da folha no fim do código do cartão: "SZ225DPSPL850F730" -> 730 × 850 mm; "KL227DPKF72,0F93,0" (cm) ->
# 720 × 930 mm.
_FORMATO = re.compile(r"(\d+(?:,\d+)?)F(\d+(?:,\d+)?)$")


# ------------------------------------------------------------------ base

def formato_da_folha(cartao):
    """Código do cartão -> (menor, maior) lado da folha em mm, ou None quando o código não traz o formato."""
    achado = _FORMATO.search(str(cartao or "").strip().upper())
    if not achado:
        return None

    def mm(texto):
        return round(float(texto.replace(",", ".")) * 10) if "," in texto else int(texto)

    return tuple(sorted((mm(achado.group(1)), mm(achado.group(2)))))


def _chave(valor):
    texto = _texto_limpo(valor)
    return str(texto).strip().upper() if texto else ""


def fatores(lancamentos, fator):
    """{(op, cartão): embalagens por folha ou None (sem conversão)} para cada par OP × cartão lançado.

    `fator` = as linhas "fator" da fonte (op, cartão cadastrado no processo ou vazio, processo, fator). Fator 0 = o
    processo não tem saída cadastrada: não conta como possibilidade."""
    por_processo, itens, processos = {}, {}, {}
    for op, item, processo, valor in zip(fator["op"], fator["_cartao"], fator["processo"], fator["fator"]):
        chave = (op, processo)
        processos.setdefault(op, {})[processo] = True
        if pd.notna(valor) and valor > 0:
            por_processo.setdefault(chave, set()).add(round(float(valor), 6))
        if item:
            itens.setdefault(chave, set()).add(item)

    def unico(op, lista):
        possiveis = set().union(*(por_processo.get((op, p), set()) for p in lista)) if lista else set()
        return next(iter(possiveis)) if len(possiveis) == 1 else None

    resultado = {}
    for op, cartao in set(zip(lancamentos["op"], lancamentos["cartao"])):
        lista = list(processos.get(op, {}))
        cadastrado = [p for p in lista if cartao in itens.get((op, p), ())]
        if cadastrado:                                   # (1) o processo do próprio cartão
            resultado[(op, cartao)] = unico(op, cadastrado)
            continue
        formato = formato_da_folha(cartao)
        if formato:                                      # (2) o processo do cartão de mesmo formato
            mesmo = [p for p in lista if any(formato_da_folha(i) == formato for i in itens.get((op, p), ()))]
            achado = unico(op, mesmo)
            if achado is not None:
                resultado[(op, cartao)] = achado
                continue
        resultado[(op, cartao)] = unico(op, lista)       # (3) o único processo com saída
    return resultado


def _codigo(valor):
    """Requisição/lote como texto ("687901", "00727586"); números do Excel sem o ".0"."""
    texto = _texto_limpo(valor)
    return str(texto).strip() if texto else None


def preparar(indice):
    """Lançamentos de cartão em folha com o sinal, o fator e os dados da OP, montados uma vez por índice.
    None = a fonte não veio (a tela mostra o motivo)."""
    if "atendimento" in indice.derivados:
        return indice.derivados["atendimento"]
    bruto = getattr(indice, "atendimento", None)
    if bruto is None:
        return None
    origem = bruto["origem"].fillna("").astype(str).str.strip().str.lower()
    lanc = bruto[origem == "lancamento"].copy()
    lanc["transacao"] = lanc["transacao"].map(_chave)
    unidade = lanc["unidade"].map(_chave)
    lanc = lanc[lanc["transacao"].isin(list(SINAL)) & unidade.isin(["FL", ""]) & lanc["quantidade"].notna()]
    lanc["cartao"] = lanc["item"].map(_chave)
    fator = bruto[origem == "fator"].copy()
    fator["_cartao"] = fator["item"].map(_chave)
    por_par = fatores(lanc, fator)

    sinal = lanc["transacao"].map(SINAL).astype(float)
    quantidade = lanc["quantidade"].astype(float)
    data = pd.to_datetime(lanc["data"], errors="coerce")
    t = pd.DataFrame({
        "op": lanc["op"].to_numpy(), "cartao": lanc["cartao"].to_numpy(),
        "descricao": lanc["descricao"].map(_texto_limpo).to_numpy(),
        "transacao": lanc["transacao"].to_numpy(), "requisicao": lanc["requisicao"].map(_codigo).to_numpy(),
        "lote": lanc["lote"].map(_codigo).to_numpy(), "data": data.to_numpy(), "_dia": data.dt.normalize().to_numpy(),
        "folhas": (sinal * quantidade).to_numpy(),
        "atendidas": quantidade.where(sinal > 0, 0.0).to_numpy(),
        "devolvidas": quantidade.where(sinal < 0, 0.0).to_numpy(),
        "extras": quantidade.where(lanc["transacao"] == EXTRA, 0.0).to_numpy(),
    })
    t["fator"] = pd.Series([por_par.get(par) for par in zip(t["op"], t["cartao"])], index=t.index, dtype=float)
    t["emb"] = t["folhas"] * t["fator"]
    o = indice.ops.set_index("op")
    for coluna in ("cliente", "cliente_producao", "faca", "produto", "status_op", "planta", "plantas", "maquinas",
                   "qtd_solicitada", "qtd_entregue"):
        t[coluna] = t["op"].map(o[coluna]) if coluna in o.columns else None
    indice.derivados["atendimento"] = t
    return t


def indisponivel(indice):
    """Por que o cartão atendido não está disponível (texto para a tela)."""
    erro = getattr(indice, "erro_atendimento", None)
    return str(erro).split("\n")[0] if erro else SEM_FONTE


def _filtrar(indice, t, f, cartao=""):
    """Os lançamentos das OPs que passam nos filtros de OP e do cartão (o período é aplicado por quem chama)."""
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
    if cartao:
        m &= t["cartao"].isin({_chave(v) for v in valores(cartao)})
    return t[m]


def _com_extra(t, extra):
    """Só as OPs com (extra="com") ou sem ("sem") requisição extra em `t`, com todos os lançamentos delas."""
    if not extra:
        return t
    tem = t["op"].isin(set(t.loc[t["extras"] > 0, "op"]))
    return t[tem] if extra == "com" else t[~tem]


def _no_periodo(t, inicio, fim):
    if inicio is None:
        return t
    return t[(t["_dia"] >= pd.Timestamp(inicio)) & (t["_dia"] <= pd.Timestamp(fim))]


# ------------------------------------------------------------------ números

def _int(valor):
    return int(round(float(valor))) if valor is not None and pd.notna(valor) else 0


def _talvez(valor):
    return None if valor is None or pd.isna(valor) else int(round(float(valor)))


def _fator(valor):
    if valor is None or pd.isna(valor):
        return None
    valor = round(float(valor), 3)
    return int(valor) if valor.is_integer() else valor


def _texto(valor):
    return None if valor is None or (not isinstance(valor, str) and pd.isna(valor)) else str(valor)


def _dia(valor):
    return pd.Timestamp(valor).date().isoformat() if valor is not None and pd.notna(valor) else None


def _pct(parte, todo):
    return round(float(parte) / float(todo) * 100, 1) if todo else None


def _sem_conversao(t):
    """Folhas (líquidas) cujo par OP × cartão não tem fator."""
    return t.loc[t["fator"].isna(), "folhas"].sum()


def kpis(t):
    sem = _sem_conversao(t)
    return {
        "folhas": _int(t["folhas"].sum()), "atendidas": _int(t["atendidas"].sum()),
        "devolvidas": _int(t["devolvidas"].sum()), "ops": int(t["op"].nunique()),
        "extras": _int(t["extras"].sum()), "ops_com_extra": int(t.loc[t["extras"] > 0, "op"].nunique()),
        "pct_extra": _pct(t["extras"].sum(), t["atendidas"].sum()) if len(t) else None,
        "cartoes": int(t["cartao"].nunique()), "lancamentos": int(len(t)),
        "emb": _int(t["emb"].sum()), "folhas_sem_conversao": _int(sem),
        "ops_sem_conversao": int(t.loc[t["fator"].isna(), "op"].nunique()),
        "pct_sem_conversao": _pct(sem, t["folhas"].sum()) if len(t) else None,
    }


def tendencia(t, inicio, fim, agrupar="auto"):
    """Folhas atendidas (líquido) por dia/semana/mês, com quantas OPs receberam cartão em cada grupo."""
    dias = t["_dia"].dropna()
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
    g = t.assign(_g=inicio_do_grupo(t["_dia"], agrupar)).groupby("_g")
    folhas = g["folhas"].sum().reindex(grupos, fill_value=0)
    devolvidas = g["devolvidas"].sum().reindex(grupos, fill_value=0)
    extras = g["extras"].sum().reindex(grupos, fill_value=0)
    ops = g["op"].nunique().reindex(grupos, fill_value=0)
    pontos = []
    for grupo in grupos:
        if agrupar == "dia":
            fim_grupo, rotulo = grupo, grupo.strftime("%d/%m")
        elif agrupar == "semana":
            fim_grupo, rotulo = grupo + timedelta(days=6), grupo.strftime("%d/%m")
        else:
            fim_grupo, rotulo = grupo + pd.offsets.MonthEnd(0), f"{MESES[grupo.month - 1]}/{grupo.strftime('%y')}"
        pontos.append({"inicio": max(grupo, ini).date().isoformat(), "fim": min(fim_grupo, fim_).date().isoformat(),
                       "rotulo": rotulo, "folhas": _int(folhas[grupo]), "devolvidas": _int(devolvidas[grupo]),
                       "extras": _int(extras[grupo]), "ops": int(ops[grupo])})
    return {"agrupar": agrupar, "pontos": pontos}


def _resumo_por(base, coluna):
    """Folhas, embalagens e OPs por valor de `coluna` (tabela indexada pelo valor)."""
    return base.assign(_sem=base["folhas"].where(base["fator"].isna(), 0.0),
                       _op_extra=base["op"].where(base["extras"] > 0)).groupby(coluna).agg(
        folhas=("folhas", "sum"), atendidas=("atendidas", "sum"), devolvidas=("devolvidas", "sum"),
        extras=("extras", "sum"), emb=("emb", "sum"), sem=("_sem", "sum"), ops=("op", "nunique"),
        ops_extra=("_op_extra", "nunique"))


def ranking(t, dimensao="faca", medida="folhas", limite=None):
    """Onde vai o cartão: folhas, embalagens ou OPs por faca, máquina, cliente, produto ou cartão. Na máquina, cada OP
    conta em todas as máquinas por onde passou."""
    limite = max(1, min(int(limite or regras.valor("rankings.itens")), 50))
    if dimensao == "maquina":
        base = t.explode("maquinas").rename(columns={"maquinas": "maquina"})
    else:
        base = t
    base = base[base[dimensao].notna() & (base[dimensao].astype(str).str.strip() != "")]
    if base.empty:
        return {"dimensao": dimensao, "medida": medida, "total": 0, "itens": []}
    tabela = _resumo_por(base, dimensao)
    tabela = tabela.assign(_nome=tabela.index.astype(str)).sort_values(
        [medida, "folhas", "_nome"], ascending=[False, False, True], kind="stable")
    total = t["folhas"].sum()
    descricoes = (t.dropna(subset=["descricao"]).drop_duplicates("cartao").set_index("cartao")["descricao"]
                  if dimensao == "cartao" else None)
    itens = [{"nome": str(nome), "folhas": _int(r["folhas"]), "atendidas": _int(r["atendidas"]),
              "devolvidas": _int(r["devolvidas"]), "extras": _int(r["extras"]), "ops_extra": int(r["ops_extra"]),
              "emb": _int(r["emb"]), "sem_conversao": _int(r["sem"]), "ops": int(r["ops"]), "pct": _pct(r["folhas"], total),
              **({"descricao": _texto(descricoes.get(nome))} if descricoes is not None else {})}
             for nome, r in tabela.head(limite).iterrows()]
    return {"dimensao": dimensao, "medida": medida, "total": int(len(tabela)), "itens": itens}


def por_op(t, limite=LIMITE_LISTA):
    """Uma linha por OP do recorte: folhas atendidas, devolvidas, líquido, embalagens (None se alguma folha da OP
    ficou sem conversão), fator(es), cartões e datas, com o status, a solicitada e o CPA da OP inteira."""
    if t.empty:
        return {"total": 0, "itens": []}
    tabela = _resumo_por(t, "op").join(t.groupby("op")["_dia"].agg(["min", "max"]))
    tabela = tabela.assign(_op=tabela.index.astype(str)).sort_values(["max", "folhas", "_op"],
                                                                      ascending=[False, False, True], kind="stable")
    total, tabela = len(tabela), tabela.head(limite)
    ops = tabela.index
    # Montado coluna a coluna (backend/utils/colunas.py): linha a linha, o ano inteiro levava 2,5 s (medido).
    dentro = t[t["op"].isin(ops)]
    cartoes = dentro[["op", "cartao"]].drop_duplicates().groupby("op", sort=False)["cartao"].agg(", ".join)
    fatores_op = (dentro[["op", "fator"]].dropna().drop_duplicates().sort_values("fator", kind="stable")
                  .groupby("op")["fator"].agg(list))
    o = dentro.drop_duplicates("op").set_index("op").reindex(ops)
    sem = (tabela["sem"].abs() > 0).tolist()
    itens = colunas.linhas({
        "op": ops.tolist(), "folhas": colunas.com(_int, tabela["folhas"]),
        "atendidas": colunas.com(_int, tabela["atendidas"]), "devolvidas": colunas.com(_int, tabela["devolvidas"]),
        "extras": colunas.com(_int, tabela["extras"]),
        "emb": [None if s else _int(v) for s, v in zip(sem, tabela["emb"].tolist())],
        "sem_conversao": [_int(v) if s else 0 for s, v in zip(sem, tabela["sem"].tolist())],
        "fatores": [[_fator(f) for f in fatores_op.get(op, [])] for op in ops],
        "cartoes": cartoes.reindex(ops).tolist(),
        "primeira": colunas.dias(tabela["min"]), "ultima": colunas.dias(tabela["max"]),
        "status": colunas.textos(o["status_op"]), "cliente": colunas.textos(o["cliente"]),
        "faca": colunas.textos(o["faca"]), "produto": colunas.textos(o["produto"]), "planta": colunas.textos(o["planta"]),
        "solicitada": colunas.com(_talvez, o["qtd_solicitada"]), "entregue": colunas.com(_talvez, o["qtd_entregue"]),
    })
    return {"total": int(total), "itens": itens}


def lancamentos(t, limite=LIMITE_LANCAMENTOS):
    """Cada lançamento (como o 05: requisição, cartão, data do movimento, quantidade, transação), do mais recente."""
    o = t.sort_values(["data", "op", "cartao", "lote"], ascending=[False, True, True, True], kind="stable").head(limite)
    itens = colunas.linhas({
        "data": colunas.dias(o["data"]), "op": o["op"].tolist(), "requisicao": colunas.textos(o["requisicao"]),
        "transacao": o["transacao"].tolist(), "cartao": o["cartao"].tolist(), "descricao": colunas.textos(o["descricao"]),
        "lote": colunas.textos(o["lote"]), "folhas": colunas.com(_int, o["folhas"]), "fator": colunas.com(_fator, o["fator"]),
        "emb": colunas.com(_talvez, o["emb"]), "faca": colunas.textos(o["faca"]), "cliente": colunas.textos(o["cliente"]),
    })
    return {"total": int(len(t)), "itens": itens}


# ------------------------------------------------------------------ tela

def analise(indice, f, cartao="", extra="", tendencia_agrupar="auto", ranking_dimensao="faca", ranking_medida="folhas",
            ranking_limite=None):
    if tendencia_agrupar not in AGRUPAMENTOS:
        raise ErroAnalise("Agrupamento da tendência inválido.")
    if ranking_dimensao not in DIMENSOES:
        raise ErroAnalise(f"Dimensão do ranking inválida. Use: {', '.join(DIMENSOES)}.")
    if ranking_medida not in MEDIDAS:
        raise ErroAnalise(f"Medida do ranking inválida. Use: {', '.join(MEDIDAS)}.")
    if extra and extra not in FILTRO_EXTRA:
        raise ErroAnalise("Filtro de requisição extra inválido. Use com ou sem.")
    t = preparar(indice)
    if t is None:
        return {"indisponivel": indisponivel(indice)}
    inicio, fim = resolver_periodo(indice, f)
    base = _filtrar(indice, t, f, cartao)
    atual = _com_extra(_no_periodo(base, inicio, fim), extra)
    anterior = None
    desde = primeiro_dia(t["_dia"])   # a tabela inteira (o filtro não muda onde a janela lida começa)
    if periodo_anterior(inicio, fim, desde):
        ant_ini, ant_fim = periodo_anterior(inicio, fim, desde)
        anterior = kpis(_com_extra(_no_periodo(base, ant_ini, ant_fim), extra))
        anterior["inicio"], anterior["fim"] = ant_ini.isoformat(), ant_fim.isoformat()
    return {
        "periodo": {"inicio": inicio.isoformat() if inicio else None, "fim": fim.isoformat() if fim else None},
        "kpis": {"atual": kpis(atual), "anterior": anterior},
        "cartao_principal": (ranking(atual, "cartao", "folhas", 1)["itens"] or [None])[0],
        "tendencia": tendencia(atual, inicio, fim, tendencia_agrupar),
        "ranking": ranking(atual, ranking_dimensao, ranking_medida, ranking_limite),
        "lista": por_op(atual),
        "lancamentos": lancamentos(atual),
    }


def opcoes(indice):
    """Os cartões que aparecem nos lançamentos (para o filtro "Cartão"), do mais atendido ao menos."""
    t = preparar(indice)
    if t is None:
        return {"cartoes": []}
    tabela = t.groupby("cartao").agg(folhas=("folhas", "sum"), descricao=("descricao", "first"))
    tabela = tabela.sort_values("folhas", ascending=False)
    return {"cartoes": [{"nome": str(nome), "descricao": _texto(r["descricao"])} for nome, r in tabela.iterrows()]}


# ------------------------------------------------------------------ página da OP

def da_op(indice, op):
    """O cartão "Cartão atendido" da página da OP: o total da OP inteira e cada lançamento."""
    t = preparar(indice)
    if t is None:
        return {"disponivel": False, "indisponivel": indisponivel(indice)}
    linhas = t[t["op"] == op]
    if linhas.empty:
        return {"disponivel": True, "tem": False}
    sem = _sem_conversao(linhas)
    return {
        "disponivel": True, "tem": True,
        "folhas": _int(linhas["folhas"].sum()), "atendidas": _int(linhas["atendidas"].sum()),
        "devolvidas": _int(linhas["devolvidas"].sum()), "extras": _int(linhas["extras"].sum()),
        "requisicoes_extras": int(linhas.loc[linhas["extras"] > 0, "requisicao"].nunique()),
        "emb": None if abs(sem) > 0 else _int(linhas["emb"].sum()), "folhas_sem_conversao": _int(sem),
        "fatores": [_fator(v) for v in sorted(set(linhas["fator"].dropna()))],
        "primeira": _dia(linhas["_dia"].min()), "ultima": _dia(linhas["_dia"].max()),
        "lancamentos": lancamentos(linhas, limite=500)["itens"],
    }
