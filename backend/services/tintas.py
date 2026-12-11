"""Tintas (tela "Tintas"): quais tintas e artes as OPs usaram, com os filtros das telas de análise.

Regras (pedido do usuário, 2026-10-16: "filtrar as OPs por período, faca, cliente... e puxar quais tintas e artes cada
uma usou, com a imagem da arte, e exportar para Excel"):
- Tudo vem da fonte opcional "materiais" (materiais.py; só o banco tem, o demo tem a sua):
  * a ARTE da OP = a estrutura (OrdensProducao.CodEstrutura), que é o nome da imagem na pasta das artes;
  * "NA ARTE" = as tintas e o verniz cadastrados na estrutura da arte (EstrMateriais, grupos TIN/TIN_INT/VERN), com a
    torre (posição) e o lado. É o cadastro: o ERP não diz quanto de cada tinta a OP gasta;
  * "REQUISITADA" = a OP tem requisição da tinta no ERP (RMP + RME − DMP, com a OP no documento), com a quantidade e os
    lotes. A maior parte da tinta sai para a máquina (centro de custo), sem dizer a OP: NÃO requisitada não quer dizer
    que a OP não usou (a tela diz isso). Tinta requisitada que não está na arte também aparece ("fora da arte").
- QUAIS OPs: escolhido um período, as que RODARAM nele (linhas do Produção no período), com os filtros do painel aplicados
  às linhas (planta e máquina = as linhas das máquinas escolhidas); em "Tudo", as OPs inteiras (como a tela Entregas),
  inclusive as que ainda não rodaram (com o status Abertas: o que vai rodar). Filtro próprio: tinta (código do item).
- É informação, não regra: não muda situação, perda, CPA nem status da OP.
"""
import pandas as pd

from backend.services import entregas, materiais, regras
from backend.services.analises import aplicar_filtros, resolver_periodo, valores
from backend.utils import colunas

LIMITE_OPS = 3000            # linhas da lista por OP (a tela e o Excel; acima disso, filtrar)
LIMITE_ARTES = 300           # cartões da galeria de artes (a tela mostra aos poucos)
SEM_POSICAO = 10**6


# ------------------------------------------------------------------ preparo (uma vez por índice)

def _ordem(posicao):
    return int(posicao) if posicao and str(posicao).isdigit() else SEM_POSICAO


def _posicoes(posicoes, lados):
    """"1 F · 3 F" (as torres da tinta na arte, em ordem); vazio = sem torre (verniz) ou fora da arte."""
    pares = sorted({(p, l) for p, l in zip(posicoes, lados) if p or l}, key=lambda x: (_ordem(x[0]), x[0] or "", x[1] or ""))
    return " · ".join(" ".join(v for v in par if v) for par in pares) or None


def preparar(indice):
    """Uma linha por OP × tinta (na arte e/ou requisitada para a OP), montada uma vez por índice a partir dos materiais
    já preparados (materiais.de_indice). None = a fonte não veio."""
    if "tintas" in indice.derivados:
        return indice.derivados["tintas"]
    m = materiais.de_indice(indice)
    if m is None:
        return None
    linhas = m["linhas"]
    planejado = linhas[(linhas["origem"] == "planejado") & linhas["_item"].notna()]
    planejado = planejado.drop_duplicates(["op", "_item", "posicao", "lado"])
    na_arte = (planejado.groupby(["op", "_item"], sort=False)
               .agg(item=("item", "first"), descricao=("descricao", "first"), grupo=("grupo", "first"),
                    posicao=("posicao", lambda s: min(s, key=_ordem)),
                    posicoes=("posicao", list), lados=("lado", list)))
    na_arte["posicoes"] = [_posicoes(p, l) for p, l in zip(na_arte["posicoes"], na_arte["lados"])]
    na_arte = na_arte.drop(columns="lados").assign(na_arte=True)

    tinta = linhas["grupo"].map(lambda g: isinstance(g, str) and materiais.tipo_do_grupo(g) is not None)
    consumido = linhas[(linhas["origem"] == "consumido") & linhas["_item"].notna() & tinta]
    requisitado = (consumido.groupby(["op", "_item"], sort=False)
                   .agg(item_req=("item", "first"), descricao_req=("descricao", "first"), grupo_req=("grupo", "first"),
                        quantidade=("quantidade", "sum"), unidade=("unidade", "first"), data=("data", "min"),
                        lotes=("lote", lambda s: ", ".join(dict.fromkeys(v for v in s if materiais.chave_lote(v))) or None)))
    t = na_arte.join(requisitado, how="outer").reset_index()
    t["na_arte"] = t["na_arte"].fillna(False).astype(bool)
    t["requisitada"] = t["item_req"].notna()
    for coluna in ("item", "descricao", "grupo"):          # tinta só requisitada: os dados vêm da requisição
        t[coluna] = t[coluna].where(t[coluna].notna(), t[f"{coluna}_req"])
    t = t.drop(columns=["item_req", "descricao_req", "grupo_req"])
    t["tipo"] = [materiais.tipo_do_grupo(g if isinstance(g, str) else None) or "tinta" for g in t["grupo"]]
    t["_ordem"] = [(not a, _ordem(p), i or "") for a, p, i in zip(t["na_arte"], t["posicao"], t["item"])]
    t = t.sort_values(["op", "_ordem"], kind="stable").drop(columns="_ordem").reset_index(drop=True)
    indice.derivados["tintas"] = t
    return t


def indisponivel(indice):
    return materiais.indisponivel(indice)


# ------------------------------------------------------------------ recorte

def _ops_do_recorte(indice, f, inicio, fim):
    """As OPs que entram (DataFrame indexado pela OP: máquinas e 1º/último dia de produção no recorte).

    Com período: as que rodaram nele, com os filtros aplicados às linhas do Produção. Sem período: as OPs inteiras."""
    if inicio is not None:
        linhas = aplicar_filtros(indice, f, (inicio, fim))
        g = linhas.groupby("op", sort=False)
        tabela = g["_dia"].agg(["min", "max"]).rename(columns={"min": "de", "max": "ate"})
        tabela["maquinas"] = g["maquina"].agg(lambda s: list(dict.fromkeys(s.dropna())))
        return tabela
    base = entregas._filtrar(indice, entregas.preparar(indice), f)
    resumo = indice.ops_por_numero.reindex(base["op"])
    tabela = pd.DataFrame({"de": pd.to_datetime(resumo["primeira_producao"]).dt.normalize().to_numpy(),
                           "ate": pd.to_datetime(resumo["ultima_producao"]).dt.normalize().to_numpy(),
                           "maquinas": base["maquinas"].to_numpy()}, index=pd.Index(base["op"].to_numpy(), name="op"))
    return tabela


def _recorte(indice, f, tintas_filtro, periodo):
    """(OPs do recorte, linhas OP × tinta delas). Com o filtro de tinta, só as OPs que têm (na arte ou requisitada)
    alguma das tintas escolhidas; as linhas continuam com TODAS as tintas dessas OPs (a arte inteira)."""
    t = preparar(indice)
    ops = _ops_do_recorte(indice, f, *periodo)
    linhas = t[t["op"].isin(ops.index)]
    if tintas_filtro:
        escolhidas = {materiais._codigo(v) for v in tintas_filtro}
        com_tinta = set(linhas.loc[linhas["_item"].isin(escolhidas), "op"])
        ops = ops[ops.index.isin(com_tinta)]
        linhas = linhas[linhas["op"].isin(com_tinta)]
    return ops, linhas


# ------------------------------------------------------------------ números e listas

def _numero(valor):
    return materiais._numero(valor)


def _texto(valor):
    return None if valor is None or (not isinstance(valor, str) and pd.isna(valor)) else str(valor)


def _quantidades(tabela):
    """{"KG": 12.5, "L": 3} da quantidade requisitada (as unidades não se somam entre si)."""
    req = tabela[tabela["requisitada"] & tabela["quantidade"].notna()]
    if req.empty:
        return {}
    somas = req.groupby(req["unidade"].fillna("-"))["quantidade"].sum()
    return {str(u): _numero(q) for u, q in somas.items() if q}


def kpis(indice, ops, linhas):
    arte = materiais.de_indice(indice)["arte"]
    com_arte = [op for op in ops.index if op in arte]
    estruturas = {arte[op]["estrutura"] for op in com_arte}
    novas = {arte[op]["estrutura"] for op in com_arte if "NOVA" in str(arte[op].get("status") or "").upper()}
    na_arte = linhas[linhas["na_arte"]]
    req = linhas[linhas["requisitada"]]
    return {
        "ops": int(len(ops)), "ops_com_arte": len(com_arte), "ops_sem_arte": int(len(ops) - len(com_arte)),
        "artes": len(estruturas), "artes_novas": len(novas),
        "tintas": int(na_arte["_item"].nunique()), "ops_com_tintas": int(na_arte["op"].nunique()),
        "ops_com_requisicao": int(req["op"].nunique()), "requisitado": _quantidades(linhas),
        "fora_da_arte": int((~linhas["na_arte"]).sum()),
    }


def por_tinta(linhas):
    """Cada tinta: em quantas OPs do recorte está na arte, em quantas foi requisitada e quanto. Todas (para o Excel);
    a tela mostra as mais usadas."""
    if linhas.empty:
        return []
    g = linhas.groupby("_item", sort=False)
    tabela = g.agg(item=("item", "first"), descricao=("descricao", "first"), tipo=("tipo", "first"),
                   ops=("op", "nunique"))
    tabela["ops_na_arte"] = linhas[linhas["na_arte"]].groupby("_item")["op"].nunique()
    tabela["ops_requisitada"] = linhas[linhas["requisitada"]].groupby("_item")["op"].nunique()
    tabela = tabela.fillna({"ops_na_arte": 0, "ops_requisitada": 0})
    tabela = tabela.sort_values(["ops_na_arte", "ops", "item"], ascending=[False, False, True], kind="stable")
    quantidades = {item: _quantidades(grupo) for item, grupo in linhas[linhas["requisitada"]].groupby("_item")}
    return [{"item": r.item, "descricao": _texto(r.descricao), "tipo": r.tipo, "ops": int(r.ops),
             "ops_na_arte": int(r.ops_na_arte), "ops_requisitada": int(r.ops_requisitada),
             "requisitado": quantidades.get(codigo, {})}
            for codigo, r in zip(tabela.index, tabela.itertuples())]


def _tintas_da_op(linhas):
    """OP -> as tintas dela, na ordem das torres: {item, posicoes, na_arte, requisitada[, quantidade, unidade, lotes]}.

    Enxuto de propósito: a descrição e o tipo de cada tinta vão uma vez só, na lista de tintas do recorte (por_tinta),
    e não repetidos em cada OP (a resposta de 30 dias caía de ~2,1 MB para ~0,6 MB)."""
    resultado = {}
    for r in linhas.itertuples():
        tinta = {"item": r.item, "posicoes": _texto(r.posicoes), "na_arte": bool(r.na_arte),
                 "requisitada": bool(r.requisitada)}
        if r.requisitada:
            tinta.update(quantidade=_numero(r.quantidade), unidade=_texto(r.unidade), lotes=_texto(r.lotes))
        resultado.setdefault(r.op, []).append(tinta)
    return resultado


def por_op(indice, ops, linhas, limite=None):
    """Uma linha por OP do recorte (as que rodaram mais recentemente primeiro), com a arte e as tintas."""
    if ops.empty:
        return {"total": 0, "itens": []}
    arte = materiais.de_indice(indice)["arte"]
    o = ops.assign(_op=ops.index.astype(str)).sort_values(["ate", "_op"], ascending=[False, False], na_position="last",
                                                          kind="stable")
    total, o = len(o), o.head(limite or LIMITE_OPS)
    resumo = indice.ops_por_numero.reindex(o.index)
    tintas = _tintas_da_op(linhas[linhas["op"].isin(o.index)])
    itens = colunas.linhas({
        "op": o.index.tolist(), "status": colunas.textos(resumo["status_op"]), "cliente": colunas.textos(resumo["cliente"]),
        "produto": colunas.textos(resumo["produto"]), "faca": colunas.textos(resumo["faca"]),
        "planta": colunas.textos(resumo["planta"]), "de": colunas.dias(o["de"]), "ate": colunas.dias(o["ate"]),
        "maquinas": [list(m) if isinstance(m, list) else [] for m in o["maquinas"]],
        "arte": [(arte.get(op) or {}).get("estrutura") for op in o.index],
        "status_arte": [(arte.get(op) or {}).get("status") for op in o.index],
        "tintas": [tintas.get(op, []) for op in o.index],
    })
    return {"total": int(total), "itens": itens}


def por_arte(indice, ops, linhas, limite=None):
    """A galeria: uma por arte (estrutura) das OPs do recorte, das mais usadas para as menos, com as tintas da arte
    (as da OP mais recente que a usou) e as OPs."""
    arte = materiais.de_indice(indice)["arte"]
    com_arte = [(op, arte[op]) for op in ops.index if op in arte]
    if not com_arte:
        return {"total": 0, "itens": []}
    tabela = pd.DataFrame({"op": [op for op, _ in com_arte], "estrutura": [a["estrutura"] for _, a in com_arte],
                           "status": [a.get("status") for _, a in com_arte]})
    tabela["ate"] = ops["ate"].reindex(tabela["op"]).to_numpy()
    tabela = tabela.sort_values(["ate", "op"], ascending=[False, False], na_position="last", kind="stable")
    g = tabela.groupby("estrutura", sort=False)
    resumo = g.agg(ops=("op", "nunique"), recente=("op", "first"), status=("status", "first"), ate=("ate", "first"))
    resumo["lista"] = g["op"].agg(list)
    resumo = resumo.assign(_e=resumo.index.astype(str)).sort_values(["ops", "ate", "_e"], ascending=[False, False, True],
                                                                     na_position="last", kind="stable")
    total, resumo = len(resumo), resumo.head(limite or LIMITE_ARTES)
    info = indice.ops_por_numero.reindex(resumo["recente"])
    tintas = _tintas_da_op(linhas[linhas["op"].isin(resumo["recente"]) & linhas["na_arte"]])
    itens = [{"estrutura": e, "status": _texto(r.status), "ops": int(r.ops), "lista_ops": r.lista[:12],
              "op_recente": r.recente, "ultima": None if pd.isna(r.ate) else pd.Timestamp(r.ate).date().isoformat(),
              "cliente": _texto(c), "produto": _texto(p), "tintas": tintas.get(r.recente, [])}
             for e, r, c, p in zip(resumo.index, resumo.itertuples(), info["cliente"], info["produto"])]
    return {"total": int(total), "itens": itens}


# ------------------------------------------------------------------ tela

def analise(indice, f, tinta="", ranking_limite=None):
    """Tudo o que a tela "Tintas" mostra, para os filtros dados (os do painel + tinta)."""
    if preparar(indice) is None:
        return {"indisponivel": indisponivel(indice)}
    inicio, fim = resolver_periodo(indice, f)
    ops, linhas = _recorte(indice, f, valores(tinta), (inicio, fim))
    limite = max(1, min(int(ranking_limite or regras.valor("rankings.itens")), 50))
    tintas = por_tinta(linhas)
    return {
        "periodo": {"inicio": inicio.isoformat() if inicio else None, "fim": fim.isoformat() if fim else None},
        "kpis": kpis(indice, ops, linhas),
        "tintas": {"total": len(tintas), "limite": limite, "itens": tintas},
        "artes": por_arte(indice, ops, linhas),
        # A lista OP × tinta (uma linha por tinta de cada OP, a melhor para filtrar no Excel) é montada na tela a
        # partir desta: mandar as duas dobrava a resposta.
        "lista": por_op(indice, ops, linhas),
    }


def opcoes(indice):
    """As tintas e vernizes que aparecem nas artes e requisições (para o filtro "Tinta"), das mais usadas às menos."""
    t = preparar(indice)
    if t is None:
        return {"tintas": []}
    tabela = t.groupby("_item").agg(item=("item", "first"), descricao=("descricao", "first"), ops=("op", "nunique"))
    tabela = tabela.sort_values(["ops", "item"], ascending=[False, True])
    return {"tintas": [{"nome": r.item, "descricao": _texto(r.descricao)} for r in tabela.itertuples()]}
