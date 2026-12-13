"""Rastreabilidade (tela "Rastreabilidade"): o caminho de um lote, de uma NF, de um material e de uma OP.

Tudo sai do catálogo de `lotes.py` (lançamentos do ERP) e do índice (OP, cliente, perda e máquinas do sistema de produção). Regras
(design em docs/superpowers/specs/2026-10-15-rastreabilidade-design.md):
- Só dado lançado. A tela nunca afirma o que o ERP não registra: a cola que sai para a máquina (RMC) não diz a OP,
  então a "janela da máquina" lista quem RODOU na máquina enquanto o lote era o último requisitado para ela (fato),
  não quem o usou.
- Balanço do lote = entrou (entrada ou produção) − para OPs (RMP + RME − DMP) − para máquinas (RMC − DMI). As NFs de
  venda (REM) aparecem, mas NÃO entram na conta: a mesma caixa está em mais de uma NF (remessa e venda; OP 900001 no
  banco: 316.200 produzidas em NFs que somam 632.400); o destino físico do produto acabado é o palete (NF do palete).
  Os "outros" lançamentos (código sem significado confirmado) aparecem, mas não entram na conta. Sem saldo por lote no
  ERP (sem permissão): a diferença é a conta dos lançamentos listados. Unidades diferentes = sem conta.
- Genealogia: para frente (lote -> OPs que receberam -> lotes que produziram -> NFs e OPs seguintes) e para trás (lote
  produzido -> OP -> lotes que entraram nela -> entrada ou OP que produziu...), até config.RASTREIO_NIVEIS níveis,
  sem passar duas vezes pelo mesmo lote ou OP.
- Páginas de lote/NF/material/OP nunca são filtradas (planta, período): o lote vai onde foi.
"""
import re
from bisect import bisect_right

import numpy as np
import pandas as pd

from backend import config
from backend.services import lotes as catalogo
from backend.services import materiais, regras
from backend.services.maquinas import planta_da_maquina
from backend.utils.numeros import normalizar_op

LIMITE_OPS_JANELA = 300
LIMITE_LANCAMENTOS = 2000
LIMITE_LOTES_MATERIAL = 500
# NF digitada na pesquisa: "208987", "NF 208987", "208987 Série:0".
_NF_DIGITADA = re.compile(r"^(?:NF\s*)?\d+(?:\s*S[ée]rie:?\s*\d+)?$", re.IGNORECASE)
# Ponto de milhar entre dígitos: "313.389" -> "313389" (não mexe em "IB240.5" nem em "1.5").
_MILHAR = re.compile(r"(?<=\d)\.(?=\d{3}(?:\D|$))")


# ------------------------------------------------------------------ pequenos formatos

def _numero(valor):
    if valor is None or (not isinstance(valor, str) and pd.isna(valor)):
        return None
    return materiais._numero(float(valor))


def _iso(valor):
    """Data -> "AAAA-MM-DD" (a tela formata); None se vazia."""
    if valor is None or pd.isna(valor):
        return None
    return pd.Timestamp(valor).strftime("%Y-%m-%d")


def _texto(valor):
    if valor is None or (not isinstance(valor, str) and pd.isna(valor)):
        return None
    texto = str(valor).strip()
    return texto or None


def _unidade(tabela):
    unidades = tabela["unidade"].dropna()
    return unidades.iloc[0] if len(unidades) else None


def _info_op(indice, op):
    """Cliente, produto, status e perda % da OP (o resumo do índice); só o número se a OP não está nele."""
    try:
        r = indice.ops_por_numero.loc[op]
    except KeyError:
        return {"op": op, "cliente": None, "produto": None, "status_op": None, "perda_pct": None, "producao": None}
    producao, perda = float(r["producao_producao"] or 0), float(r["perda_total"] or 0)
    return {"op": op, "cliente": _texto(r["cliente"]), "produto": _texto(r["produto"]), "status_op": _texto(r["status_op"]),
            "perda_pct": round(perda / producao * 100, 1) if producao > 0 else None, "producao": _numero(producao)}


# ------------------------------------------------------------------ partes da página do lote

def _entradas(t, chave, codigo=None):
    tabela = catalogo.linhas(t, "entradas", chave, codigo).sort_values("data", kind="stable")
    return [{"nf": nf, "documento": doc, "fornecedor": parceiro, "cod_fornecedor": cod, "data": _iso(data),
             "quantidade": _numero(q), "unidade": un}
            for nf, doc, parceiro, cod, data, q, un in zip(tabela["nf"], tabela["documento"], tabela["parceiro"],
                                                           tabela["cod_parceiro"], tabela["data"], tabela["quantidade"],
                                                           tabela["unidade"])]


def _producoes(indice, t, chave, codigo=None):
    tabela = catalogo.linhas(t, "producoes", chave, codigo).sort_values("data", kind="stable")
    return [{**_info_op(indice, op), "quantidade": _numero(q), "unidade": un, "data": _iso(data)}
            for op, q, un, data in zip(tabela["op"], tabela["quantidade"], tabela["unidade"], tabela["data"])]


def _faturas(tabela):
    tabela = tabela.sort_values(["data", "nf"], kind="stable")
    return [{"nf": nf, "documento": doc, "cliente": parceiro, "cod_cliente": cod, "oc": oc, "data": _iso(data),
             "quantidade": _numero(q), "unidade": un}
            for nf, doc, parceiro, cod, oc, data, q, un in zip(
                tabela["nf"], tabela["documento"], tabela["parceiro"], tabela["cod_parceiro"], tabela["oc"],
                tabela["data"], tabela["quantidade"], tabela["unidade"])]


def _balanco(partes, indisponivel=None):
    """`indisponivel` = o motivo da falta da fonte "lotes": sem ela não se sabe a entrada nem a NF de venda, então
    não há conta de diferença (e o aviso diz por quê, não "fora do período"). Lote com NF de venda também fica sem a
    conta: a mesma caixa pode estar em mais de uma NF (remessa e venda), então nem a soma das NFs nem "entrou − OPs −
    máquinas" (que diria "sobrou tudo") são verdade; vai só o número de NFs, listadas uma a uma na página."""
    unidades = set()
    for nome in ("entradas", "producoes", "consumos", "maquinas"):
        unidades |= set(partes[nome]["unidade"].dropna())
    entrou = partes["entradas"]["quantidade"].sum() + partes["producoes"]["quantidade"].sum()
    para_ops = partes["consumos"]["quantidade"].sum()
    maquinas = partes["maquinas"]
    para_maquinas = (maquinas["quantidade"] * maquinas["sinal"].astype(float)).sum() if not maquinas.empty else 0.0
    nfs = int(partes["faturas"]["nf"].nunique())
    outros = [{"transacao": transacao, "quantidade": _numero(q)}
              for transacao, q in partes["outros"].groupby("transacao")["quantidade"].sum().items()]
    aviso, diferenca = None, None
    if indisponivel:
        aviso = indisponivel
    elif nfs:
        aviso = ("Lote com NF de venda: a mesma caixa pode estar em mais de uma NF (remessa e venda), então a soma das "
                 "NFs não é o que saiu e não há conta da diferença. As NFs estão abaixo, uma a uma.")
    elif len(unidades) > 1:
        aviso = f"Lançamentos em unidades diferentes ({', '.join(sorted(unidades))}): sem a conta da diferença."
    elif entrou <= 0:
        aviso = "A entrada deste lote não está no período lido do banco: sem a conta da diferença."
    else:
        diferenca = _numero(entrou - para_ops - para_maquinas)
    return {"unidade": next(iter(unidades)) if len(unidades) == 1 else None, "entrou": _numero(entrou),
            "para_ops": _numero(para_ops), "para_maquinas": _numero(para_maquinas), "nfs": nfs,
            "outros": outros, "diferenca": diferenca, "aviso": aviso}


def _maquinas_por_op(indice):
    """OP -> as máquinas em que ela rodou no sistema de produção (nome do sistema de produção, planta, 1º e último dia), na ordem do 1º dia. Montado
    uma vez por índice. É fato do sistema de produção (a OP rodou ali), não o ERP dizendo em que máquina o lote entrou."""
    por_op = indice.derivados.get("rastreio_maquinas_op")
    if por_op is None:
        producao = indice.producao[["op", "maquina", "data"]].dropna(subset=["op", "maquina", "data"])
        producao = producao.assign(dia=pd.to_datetime(producao["data"]).dt.normalize())
        grupos = producao.groupby(["op", "maquina"], sort=False)["dia"].agg(["min", "max"]).reset_index()
        grupos = grupos.sort_values(["op", "min", "maquina"], kind="stable")
        por_op = {}
        for op, maquina, de, ate in zip(grupos["op"], grupos["maquina"], grupos["min"], grupos["max"]):
            por_op.setdefault(op, []).append({"maquina": maquina, "planta": planta_da_maquina(maquina),
                                              "de": _iso(de), "ate": _iso(ate)})
        indice.derivados["rastreio_maquinas_op"] = por_op
    return por_op


def _para_ops(indice, consumos):
    """As OPs que receberam o lote: quanto (requisição − devolução), a 1ª requisição e as máquinas em que a OP rodou."""
    if consumos.empty:
        return []
    grupos = consumos.groupby("op", sort=False).agg(quantidade=("quantidade", "sum"), unidade=("unidade", "first"),
                                                    data=("data", "min")).sort_values("data", kind="stable")
    maquinas = _maquinas_por_op(indice)
    return [{**_info_op(indice, op), "quantidade": _numero(r.quantidade), "unidade": r.unidade, "data": _iso(r.data),
             "maquinas": maquinas.get(op, [])}
            for op, r in zip(grupos.index, grupos.itertuples())]


def _requisicoes(t, maquinas):
    tabela = maquinas.sort_values("data", kind="stable")
    return [{"centro_custo": centro, "maquinas": t["centros"].get(centro, []), "data": _iso(data), "quantidade": _numero(q),
             "unidade": un, "requisicao": doc, "transacao": transacao, "devolucao": origem == "devolvido_maquina"}
            for centro, data, q, un, doc, transacao, origem in zip(
                tabela["centro"], tabela["data"], tabela["quantidade"], tabela["unidade"], tabela["documento"],
                tabela["transacao"], tabela["origem"])]


def _intervalos(linha_do_tempo, chave):
    """Os períodos (dias, inclusive) em que o lote era o último requisitado para a máquina: do dia da requisição dele
    até a véspera do próximo dia com requisição de outro lote (no mesmo dia, os dois valem). O último fica aberto."""
    dias, conjuntos = linha_do_tempo
    intervalos, inicio = [], None
    for dia, conjunto in zip(dias, conjuntos):
        if chave in conjunto:
            if inicio is None:
                inicio = dia
        elif inicio is not None:
            intervalos.append((inicio, dia - pd.Timedelta(days=1)))
            inicio = None
    if inicio is not None:
        intervalos.append((inicio, None))
    return intervalos


def _producao_da_maquina(indice, maquina):
    """Linhas do sistema de produção da máquina (nome do sistema de produção): OP e dia, em ordem de dia.

    Guardadas uma vez por índice só como as POSIÇÕES das linhas no sistema de produção (4 bytes por linha), em ordem de dia; a tabela
    (OP, dia) é montada só para a máquina pedida. Antes era uma cópia do sistema de produção por máquina (~15 MB na base de teste
    grande, medido em 16/10/2026)."""
    producao = indice.producao
    por_maquina = indice.derivados.get("rastreio_producao")
    if por_maquina is None:
        dias = _dias_do_producao(producao)
        validas = np.flatnonzero((producao["maquina"].notna() & dias.notna()).to_numpy())
        ordem = validas[np.argsort(dias.to_numpy()[validas], kind="stable")]
        maquinas = producao["maquina"].to_numpy(dtype=object)[ordem]
        por_maquina = {nome: ordem[posicoes].astype(np.int32)
                       for nome, posicoes in pd.Series(maquinas).groupby(maquinas, sort=False).indices.items()}
        indice.derivados["rastreio_producao"] = por_maquina
    posicoes = por_maquina.get(maquina)
    if posicoes is None:
        return None
    return pd.DataFrame({"op": producao["op"].to_numpy()[posicoes], "dia": _dias_do_producao(producao).to_numpy()[posicoes]})


def _dias_do_producao(producao):
    """O dia de cada linha do sistema de produção: a coluna _dia da carga (analises.preparar_producao) ou, sem ela, a data sem a hora."""
    return producao["_dia"] if "_dia" in producao.columns else pd.to_datetime(producao["data"], errors="coerce").dt.normalize()


def _ops_na_maquina(indice, maquina_producao, intervalos):
    linhas = _producao_da_maquina(indice, maquina_producao)
    if linhas is None or linhas.empty:
        return []
    dentro = pd.Series(False, index=linhas.index)
    for de, ate in intervalos:
        dentro |= (linhas["dia"] >= de) & ((linhas["dia"] <= ate) if ate is not None else True)
    escolhidas = linhas[dentro]
    if escolhidas.empty:
        return []
    grupos = escolhidas.groupby("op", sort=False)["dia"].agg(["min", "max"]).sort_values("min", kind="stable")
    resultado = []
    for op, de, ate in zip(grupos.index, grupos["min"], grupos["max"]):
        info = _info_op(indice, op)
        resultado.append({"op": op, "cliente": info["cliente"], "produto": info["produto"], "de": _iso(de), "ate": _iso(ate)})
    return resultado[:LIMITE_OPS_JANELA]


def _janelas(indice, t, chave, codigo=None):
    rmc = catalogo.linhas(t, "maquinas", chave, codigo)
    rmc = rmc[(rmc["origem"] == "maquina") & rmc["centro"].notna()].sort_values("data", kind="stable")
    resultado, vistos = [], set()
    for centro, codigo, item in zip(rmc["centro"], rmc["codigo"], rmc["item"]):
        if (centro, codigo) in vistos or (centro, codigo) not in t["linhas_do_tempo"]:
            continue
        vistos.add((centro, codigo))
        intervalos = _intervalos(t["linhas_do_tempo"][(centro, codigo)], chave)
        maquinas = t["centros"].get(centro, [])
        janela = {"centro_custo": centro, "item": item, "maquinas": maquinas,
                  "intervalos": [{"de": _iso(de), "ate": _iso(ate)} for de, ate in intervalos],
                  "maquina": None, "maquina_producao": None, "planta": None, "ops": None}
        if len(maquinas) == 1:          # centro com 0 ou 2 máquinas: não dá para dizer qual rodou
            m = maquinas[0]
            janela.update(maquina=m["maquina"], maquina_producao=m["maquina_producao"], planta=m["planta"],
                          ops=_ops_na_maquina(indice, m["maquina_producao"], intervalos))
        resultado.append(janela)
    return resultado


def _lancamentos(indice, t, partes):
    itens = []

    def add(data, tipo, transacao, documento, quem, quantidade, unidade):
        itens.append({"data": _iso(data), "tipo": tipo, "transacao": transacao, "documento": documento, "quem": quem,
                      "quantidade": _numero(quantidade), "unidade": unidade})

    for r in partes["entradas"].itertuples():
        add(r.data, "Entrada (NF de compra)", "ENT", r.nf, r.parceiro, r.quantidade, r.unidade)
    for r in partes["producoes"].itertuples():
        add(r.data, "Produção da OP", "EPA", None, f"OP {r.op}", r.quantidade, r.unidade)
    for r in partes["consumos"].itertuples():
        add(r.data, "Para a OP (requisição − devolução)", "RMP/RME − DMP", None, f"OP {r.op}", r.quantidade, r.unidade)
    for r in partes["maquinas"].itertuples():
        nomes = ", ".join(m["maquina"] for m in t["centros"].get(r.centro, [])) or f"centro de custo {r.centro}"
        tipo = "Para a máquina (requisição)" if r.origem == "maquina" else "Devolução da máquina"
        add(r.data, tipo, r.transacao, r.documento, nomes, r.quantidade, r.unidade)
    for r in partes["faturas"].itertuples():
        add(r.data, "NF de venda", "REM", r.nf, r.parceiro, r.quantidade, r.unidade)
    for r in partes["outros"].itertuples():
        add(r.data, "Outro lançamento", r.transacao, r.documento, r.parceiro, r.quantidade, r.unidade)
    itens.sort(key=lambda i: (i["data"] or "", i["tipo"]))
    return itens[:LIMITE_LANCAMENTOS]


# ------------------------------------------------------------------ genealogia

def _identidade(t, chave, codigo=None):
    ident = catalogo.identidade(t, chave, codigo) or {}
    return {"lote": ident.get("lote") or chave, "item": ident.get("item"), "descricao": ident.get("descricao"),
            "grupo": ident.get("grupo")}


def _lotes_da_op(t, tabela, op):
    """Lotes (chave, quantidade, unidade) que a OP consumiu ou produziu, na ordem da data."""
    linhas = catalogo.linhas_da_op(t, tabela, op)
    if linhas.empty:
        return []
    grupos = linhas.groupby("chave", sort=False).agg(quantidade=("quantidade", "sum"), unidade=("unidade", "first"),
                                                     data=("data", "min")).sort_values("data", kind="stable")
    return list(zip(grupos.index, grupos["quantidade"], grupos["unidade"]))


def _item_na_op(t, tabela, op, chave):
    """O código do item do lote nas linhas da OP, só quando o mesmo número de lote está em mais de um item
    (`lotes.itens_do_lote`); None no caso normal (o lote inteiro)."""
    if not catalogo.itens_do_lote(t, chave):
        return None
    linhas = catalogo.linhas_da_op(t, tabela, op)
    codigos = linhas.loc[linhas["chave"] == chave, "codigo"].dropna()
    return codigos.iloc[0] if len(codigos) else None


def _frente(indice, t, chave, nivel, vistos, codigo=None):
    no = {"tipo": "lote", **_identidade(t, chave, codigo),
          "faturado": _faturas(catalogo.linhas(t, "faturas", chave, codigo)), "ops": []}
    if nivel >= config.RASTREIO_NIVEIS:
        no["corte"] = True
        return no
    consumos = catalogo.linhas(t, "consumos", chave, codigo)
    for op, quantidade, unidade in _lotes_por_op(consumos):
        if op in vistos["ops"]:
            continue
        vistos["ops"].add(op)
        no_op = {"tipo": "op", **_info_op(indice, op), "quantidade": _numero(quantidade), "unidade": unidade, "lotes": []}
        for filho, q, un in _lotes_da_op(t, "producoes", op):
            if filho in vistos["lotes"]:
                continue
            vistos["lotes"].add(filho)
            no_filho = _frente(indice, t, filho, nivel + 1, vistos, _item_na_op(t, "producoes", op, filho))
            no_filho.update(quantidade=_numero(q), unidade=un)
            no_op["lotes"].append(no_filho)
        no["ops"].append(no_op)
    return no


def _lotes_por_op(consumos):
    if consumos.empty:
        return []
    grupos = consumos.groupby("op", sort=False).agg(quantidade=("quantidade", "sum"), unidade=("unidade", "first"),
                                                    data=("data", "min")).sort_values("data", kind="stable")
    return list(zip(grupos.index, grupos["quantidade"], grupos["unidade"]))


def _resumo_frente(arvore):
    ops, nfs, clientes, lotes = set(), set(), set(), set()

    def visitar(no):
        if no["tipo"] == "op":
            ops.add(no["op"])
            for filho in no["lotes"]:
                visitar(filho)
            return
        lotes.add(no["lote"])
        for f in no["faturado"]:
            nfs.add(f["nf"])
            if f["cliente"]:
                clientes.add(f["cliente"])
        for filho in no["ops"]:
            visitar(filho)

    visitar(arvore)
    # Sem somar quantidades das NFs: a mesma caixa pode estar em mais de uma (remessa e venda).
    return {"ops": len(ops), "clientes": len(clientes), "nfs": len(nfs), "lotes_produzidos": len(lotes) - 1}


def _tras(indice, t, chave, nivel, vistos, codigo=None):
    no = {"tipo": "lote", **_identidade(t, chave, codigo), "origem": {"entradas": _entradas(t, chave, codigo)},
          "produzido_por": []}
    if nivel >= config.RASTREIO_NIVEIS:
        no["corte"] = True
        return no
    producoes = catalogo.linhas(t, "producoes", chave, codigo)
    for op, quantidade, unidade in _lotes_por_op(producoes):
        if op in vistos["ops"]:
            continue
        vistos["ops"].add(op)
        no_op = {"tipo": "op", **_info_op(indice, op), "quantidade": _numero(quantidade), "unidade": unidade, "lotes": []}
        for filho, q, un in _lotes_da_op(t, "consumos", op):
            if filho in vistos["lotes"]:
                continue
            vistos["lotes"].add(filho)
            no_filho = _tras(indice, t, filho, nivel + 1, vistos, _item_na_op(t, "consumos", op, filho))
            no_filho.update(quantidade=_numero(q), unidade=un)
            no_op["lotes"].append(no_filho)
        no["produzido_por"].append(no_op)
    return no


# ------------------------------------------------------------------ páginas

def lote(indice, valor, item=None):
    """A página do lote; None se o lote não existe nos dados lidos.

    O mesmo número de lote pode estar em mais de um item (produto acabado; no banco, 25 de 53.540 em 6 meses): a página
    é então a de um item só (`item`, ou o primeiro), e `itens_do_lote` lista os outros para escolher. Nunca soma os dois."""
    t = catalogo.de_indice(indice)
    chave = materiais.chave_lote(valor)
    if t is None or chave is None or not catalogo.tem_lote(t, chave):
        return None
    codigos = catalogo.itens_do_lote(t, chave)
    codigo = None
    if codigos:
        pedido = materiais._codigo(item) if item else None
        codigo = pedido if pedido in codigos else codigos[0]
    partes = {nome: catalogo.linhas(t, nome, chave, codigo)
              for nome in ("entradas", "producoes", "consumos", "maquinas", "faturas", "outros")}
    frente = _frente(indice, t, chave, 0, {"lotes": {chave}, "ops": set()}, codigo)
    identidade = catalogo.identidade(t, chave, codigo)
    resposta = {
        "disponivel": True,
        **_identidade(t, chave, codigo),
        "tipo_material": identidade["tipo_material"],
        "itens_do_lote": [{"item": _identidade(t, chave, c)["item"], "descricao": _identidade(t, chave, c)["descricao"],
                           "escolhido": c == codigo} for c in codigos],
        "origem": {"entradas": _entradas(t, chave, codigo), "producoes": _producoes(indice, t, chave, codigo)},
        "balanco": _balanco(partes, None if t["tem_lotes"] else t["indisponivel"]),
        "para_ops": _para_ops(indice, partes["consumos"]),
        "maquinas": _requisicoes(t, partes["maquinas"]),
        "janelas": _janelas(indice, t, chave, codigo),
        "faturado": _faturas(partes["faturas"]),
        "outros": [{"transacao": r.transacao, "documento": r.documento, "parceiro": r.parceiro, "data": _iso(r.data),
                    "quantidade": _numero(r.quantidade), "unidade": r.unidade} for r in partes["outros"].itertuples()],
        "para_frente": {"arvore": frente, "resumo": _resumo_frente(frente)},
        "para_tras": ({"arvore": _tras(indice, t, chave, 0, {"lotes": {chave}, "ops": set()}, codigo)}
                      if not partes["producoes"].empty else None),
        "lancamentos": _lancamentos(indice, t, partes),
    }
    if not t["tem_lotes"]:
        resposta["indisponivel_lotes"] = t["indisponivel"]
    return resposta


def nf(indice, valor):
    """NF de venda (cliente, lotes e a OP de cada um) e/ou de compra (fornecedor, lotes); None se não achar."""
    t = catalogo.de_indice(indice)
    chave = catalogo.chave_nf(valor)
    if t is None or chave is None:
        return None
    vendas, compras = [], []
    tabela = catalogo.linhas_da_nf(t, "venda", chave)
    if not tabela.empty:
        for documento, grupo in tabela.groupby("documento", sort=False):
            itens = []
            for r in grupo.sort_values("data", kind="stable").itertuples():
                produtores = _lotes_por_op(catalogo.linhas(t, "producoes", r.chave))
                itens.append({"lote": _identidade(t, r.chave)["lote"], "item": r.item, "quantidade": _numero(r.quantidade),
                              "unidade": r.unidade, "oc": r.oc, "data": _iso(r.data),
                              "op": produtores[0][0] if produtores else None})
            vendas.append({"nf": chave, "documento": documento, "cliente": _texto(grupo["parceiro"].iloc[0]),
                           "cod_cliente": _texto(grupo["cod_parceiro"].iloc[0]), "data": _iso(grupo["data"].min()),
                           "itens": itens})
    tabela = catalogo.linhas_da_nf(t, "compra", chave)
    if not tabela.empty:
        # O número da NF se repete entre fornecedores: cada fornecedor é uma nota (antes viravam uma só).
        for (documento, _), grupo in tabela.groupby(["documento", "cod_parceiro"], sort=False, dropna=False):
            itens = []
            for r in grupo.sort_values("data", kind="stable").itertuples():
                consumos = catalogo.linhas(t, "consumos", r.chave)
                maquinas = catalogo.linhas(t, "maquinas", r.chave)
                itens.append({"lote": _identidade(t, r.chave)["lote"], "item": r.item, "descricao": r.descricao,
                              "grupo": r.grupo, "quantidade": _numero(r.quantidade), "unidade": r.unidade,
                              "ops": int(consumos["op"].nunique()), "maquinas": int(maquinas["centro"].nunique())})
            compras.append({"nf": chave, "documento": documento, "fornecedor": _texto(grupo["parceiro"].iloc[0]),
                            "cod_fornecedor": _texto(grupo["cod_parceiro"].iloc[0]), "data": _iso(grupo["data"].min()),
                            "itens": itens})
    if not vendas and not compras:
        return None
    return {"nf": chave, "vendas": vendas, "compras": compras}


def _perda_das_ops(indice, ops):
    """(perda %, produção) das OPs juntas (Produção, OP inteira); perda % None sem produção."""
    if not ops:
        return None, 0.0
    resumo = indice.ops_por_numero.reindex(list(ops))
    producao = float(pd.to_numeric(resumo["producao_producao"], errors="coerce").fillna(0).sum())
    perda = float(pd.to_numeric(resumo["perda_total"], errors="coerce").fillna(0).sum())
    return (round(perda / producao * 100, 1) if producao > 0 else None), producao


def material(indice, codigo):
    """Os lotes de um material: origem, quanto entrou, para onde foi e a perda % das OPs de cada lote × as dos outros
    lotes do mesmo material (comparação, não causa)."""
    t = catalogo.de_indice(indice)
    chave_item = materiais._codigo(codigo)
    chaves = catalogo.lotes_do_codigo(t, chave_item) if t is not None and chave_item else None
    if not chaves:
        return None
    ops_do_lote = {chave: set(catalogo.linhas(t, "consumos", chave)["op"]) for chave in chaves}
    todas = set().union(*ops_do_lote.values())
    lista = []
    for chave in chaves:
        entradas = catalogo.linhas(t, "entradas", chave)
        producoes = catalogo.linhas(t, "producoes", chave)
        maquinas = catalogo.linhas(t, "maquinas", chave)
        consumos = catalogo.linhas(t, "consumos", chave)
        primeira = entradas["data"].min() if not entradas.empty else producoes["data"].min()
        perda, producao = _perda_das_ops(indice, ops_do_lote[chave])
        perda_outros, _ = _perda_das_ops(indice, todas - ops_do_lote[chave])
        lista.append({
            "lote": _identidade(t, chave)["lote"],
            "fornecedor": _texto(entradas["parceiro"].iloc[0]) if not entradas.empty else None,
            "nf": _texto(entradas["nf"].iloc[0]) if not entradas.empty else None,
            "produzido_por": producoes["op"].iloc[0] if not producoes.empty else None,
            "entrada": _iso(primeira),
            "recebido": _numero(entradas["quantidade"].sum() + producoes["quantidade"].sum()),
            "unidade": _unidade(pd.concat([entradas, producoes, consumos, maquinas])),
            "para_ops": _numero(consumos["quantidade"].sum()),
            "para_maquinas": _numero((maquinas["quantidade"] * maquinas["sinal"].astype(float)).sum()) if not maquinas.empty else 0,
            "ops": len(ops_do_lote[chave]), "producao": _numero(producao), "perda_pct": perda, "perda_pct_outros": perda_outros,
        })
    lista.sort(key=lambda l: l["entrada"] or "", reverse=True)
    exemplo = _identidade(t, next(iter(chaves)))
    perda_geral, _ = _perda_das_ops(indice, todas)
    return {"material": {"codigo": exemplo["item"], "descricao": exemplo["descricao"], "grupo": exemplo["grupo"]},
            "perda_pct": perda_geral, "lotes": lista[:LIMITE_LOTES_MATERIAL], "total_lotes": len(lista)}


def _lotes_nas_maquinas_da_op(indice, t, op):
    """Para cada máquina em que a OP rodou (Produção): os lotes requisitados para ela (RMC, sem OP) que eram os últimos
    requisitados em algum dia em que a OP rodou ali — o mesmo critério da janela, visto do lado da OP."""
    producao = indice.producao
    linhas = producao[(producao["op"] == op) & producao["maquina"].notna() & producao["data"].notna()]
    resultado = []
    for maquina, grupo in linhas.groupby("maquina", sort=False):
        dias = sorted(set(pd.to_datetime(grupo["data"]).dt.normalize()))
        achados = {}
        for centro in t["centros_da_maquina"].get(maquina, []):
            for (c, codigo), (dias_req, conjuntos) in t["linhas_do_tempo"].items():
                if c != centro:
                    continue
                for dia in dias:
                    i = bisect_right(dias_req, dia) - 1
                    if i < 0:
                        continue
                    for chave in conjuntos[i]:
                        anterior = achados.get(chave)
                        if anterior is None or dias_req[i] < anterior:
                            achados[chave] = dias_req[i]
        lotes = []
        for chave, requisitado in sorted(achados.items(), key=lambda x: (x[1], x[0])):
            ident = _identidade(t, chave)
            lotes.append({**ident, "requisitado_em": _iso(requisitado)})
        resultado.append({"maquina_producao": maquina, "planta": planta_da_maquina(maquina), "de": _iso(dias[0]),
                          "ate": _iso(dias[-1]), "lotes": lotes})
    return resultado


def op(indice, numero):
    """A genealogia de uma OP: os lotes que entraram (com a origem de cada um), os que ela produziu (com as NFs e as
    OPs seguintes) e os lotes de cola/tinta requisitados para as máquinas dela enquanto ela rodava."""
    t = catalogo.de_indice(indice)
    op_ = normalizar_op(numero)
    if t is None or op_ is None or op_ not in indice.ops_por_numero.index:
        return None
    vistos_tras = {"lotes": set(), "ops": {op_}}
    tras = []
    for chave, q, un in _lotes_da_op(t, "consumos", op_):
        vistos_tras["lotes"].add(chave)
        no = _tras(indice, t, chave, 1, vistos_tras, _item_na_op(t, "consumos", op_, chave))
        no.update(quantidade=_numero(q), unidade=un)
        tras.append(no)
    vistos_frente = {"lotes": set(), "ops": {op_}}
    frente = []
    for chave, q, un in _lotes_da_op(t, "producoes", op_):
        vistos_frente["lotes"].add(chave)
        no = _frente(indice, t, chave, 1, vistos_frente, _item_na_op(t, "producoes", op_, chave))
        no.update(quantidade=_numero(q), unidade=un)
        frente.append(no)
    resumo = _resumo_frente({"tipo": "op", "op": op_, "lotes": frente})
    return {**_info_op(indice, op_), "para_tras": {"lotes": tras}, "para_frente": {"lotes": frente, "resumo": resumo},
            "maquinas": _lotes_nas_maquinas_da_op(indice, t, op_),
            **({"indisponivel_lotes": t["indisponivel"]} if not t["tem_lotes"] else {})}


# ------------------------------------------------------------------ indicadores (topo da tela)

LIMITE_DIVERGENCIAS = 500
LIMITE_LOTES_PERDA = 30   # a tela mostra 10 e "Mostrar todos"; a coluna Grupo filtra (cartão, tinta...)
# Cartão = em folha (PF) ou em bobina (PB): a OP de corte consome a bobina, então as duas contam como baixa de cartão.
TIPOS_CARTAO = {"PF", "PB"}
DIVERGENCIAS = {
    "producao_sem_cartao": ("Produção sem baixa de cartão",
                            "OP com produção no sistema de produção ou apontamento e nenhuma baixa líquida de cartão (requisição − "
                            "devolução), em folha ou em bobina."),
    "uso_antes_da_entrada": ("Lote usado antes da entrada",
                             "Requisição do lote (para a OP ou para a máquina) com data anterior à entrada dele no "
                             "estoque (NF de compra)."),
}


def _ops_da_planta(indice, planta):
    """OPs que passaram pela planta (OP inteira, como a lista de OPs), ou None para as duas. Inválida = 400."""
    from backend.services.analises import chave_da_planta
    chave = chave_da_planta(planta)
    return (chave, set(indice.ops_por_planta.get(chave, set()))) if chave else (None, None)


def _inicio_da_janela(t):
    """O 1º dia com requisição ou produção lida (o que veio antes não está nos dados)."""
    datas = pd.concat([t["consumos"]["data"], t["producoes"]["data"]]).dropna()
    return datas.min().normalize() if len(datas) else None


def _cobertura(t, ops, chave_planta):
    consumos, maquinas = t["consumos"], t["maquinas"]
    if ops is not None:
        consumos = consumos[consumos["op"].isin(ops)]
        planta_do_centro = {c: lista[0]["planta"] for c, lista in t["centros"].items() if len(lista) == 1}
        maquinas = maquinas[maquinas["centro"].map(planta_do_centro) == chave_planta]
    rmc = maquinas[maquinas["origem"] == "maquina"]
    grupos = sorted(set(consumos["grupo"].dropna()) | set(rmc["grupo"].dropna()))
    lista = []
    for grupo in grupos:
        c = consumos[consumos["grupo"] == grupo]
        m = maquinas[maquinas["grupo"] == grupo]
        destinos_op = len(c[["chave", "op"]].drop_duplicates())
        destinos_maquina = len(m.loc[m["origem"] == "maquina", ["chave", "centro"]].drop_duplicates())
        total = destinos_op + destinos_maquina
        if total == 0:
            continue
        unidades = set(c["unidade"].dropna()) | set(m["unidade"].dropna())
        q_op = float(c["quantidade"].sum())
        q_maquina = float((m["quantidade"] * m["sinal"].astype(float)).sum()) if not m.empty else 0.0
        exemplo = pd.concat([c["descricao"], m["descricao"]]).dropna()
        lista.append({
            "grupo": grupo, "exemplo": exemplo.mode().iloc[0] if len(exemplo) else None,
            "destinos_op": destinos_op, "destinos_maquina": destinos_maquina,
            "pct_op": round(destinos_op / total * 100, 1),
            "unidade": next(iter(unidades)) if len(unidades) == 1 else None,
            "quantidade_op": _numero(q_op) if len(unidades) == 1 else None,
            "quantidade_maquina": _numero(q_maquina) if len(unidades) == 1 else None,
            "pct_quantidade_op": (round(q_op / (q_op + q_maquina) * 100, 1)
                                  if len(unidades) == 1 and q_op + q_maquina > 0 else None),
        })
    lista.sort(key=lambda g: g["destinos_op"] + g["destinos_maquina"], reverse=True)
    return lista


def _perda_por_op(indice):
    resumo = indice.ops_por_numero
    return (pd.to_numeric(resumo["perda_total"], errors="coerce").fillna(0),
            pd.to_numeric(resumo["producao_producao"], errors="coerce").fillna(0))


def _lotes_com_perda(indice, t, ops):
    """Lotes cujas OPs tiveram perda % acima da das OPs com outros lotes do mesmo material (OP inteira)."""
    minimo = regras.valor("rankings.producao_minima")
    minimo_ops = regras.valor("rankings.rastreio_minimo_ops")
    consumos = t["consumos"][["codigo", "chave", "op"]].dropna().drop_duplicates()
    if ops is not None:
        consumos = consumos[consumos["op"].isin(ops)]
    perda, producao = _perda_por_op(indice)
    consumos = consumos.assign(perda=consumos["op"].map(perda).fillna(0), producao=consumos["op"].map(producao).fillna(0))
    por_item = (consumos.drop_duplicates(["codigo", "op"]).groupby("codigo")
                .agg(perda=("perda", "sum"), producao=("producao", "sum"), ops=("op", "nunique")))
    por_lote = consumos.groupby(["codigo", "chave"]).agg(perda=("perda", "sum"), producao=("producao", "sum"),
                                                         ops=("op", "nunique")).reset_index()
    por_lote = por_lote.join(por_item, on="codigo", rsuffix="_item")
    por_lote["perda_outros"] = por_lote["perda_item"] - por_lote["perda"]
    por_lote["producao_outros"] = por_lote["producao_item"] - por_lote["producao"]
    por_lote["ops_outros"] = por_lote["ops_item"] - por_lote["ops"]
    validos = por_lote[(por_lote["ops"] >= minimo_ops) & (por_lote["ops_outros"] >= minimo_ops)
                       & (por_lote["producao"] >= max(minimo, 1)) & (por_lote["producao_outros"] >= max(minimo, 1))].copy()
    validos["pct"] = validos["perda"] / validos["producao"] * 100
    validos["pct_outros"] = validos["perda_outros"] / validos["producao_outros"] * 100
    validos["diferenca"] = validos["pct"] - validos["pct_outros"]
    validos = validos[validos["diferenca"] > 0].sort_values("diferenca", ascending=False).head(LIMITE_LOTES_PERDA)
    lista = []
    for r in validos.itertuples():
        entradas = catalogo.linhas(t, "entradas", r.chave)
        ident = _identidade(t, r.chave)
        lista.append({**ident, "fornecedor": _texto(entradas["parceiro"].iloc[0]) if not entradas.empty else None,
                      "ops": int(r.ops), "producao": _numero(r.producao), "perda_pct": round(r.pct, 1),
                      "ops_outros": int(r.ops_outros), "perda_pct_outros": round(r.pct_outros, 1),
                      "diferenca_pp": round(r.diferenca, 1)})
    return lista


def _fornecedores(indice, t, ops):
    """Perda % das OPs cujo cartão (folha ou bobina) veio todo de um fornecedor (com a entrada do lote conhecida)."""
    minimo = regras.valor("rankings.producao_minima")
    minimo_ops = regras.valor("rankings.rastreio_minimo_ops")
    cartao = t["consumos"][t["consumos"]["tipo_material"].isin(TIPOS_CARTAO)][["op", "chave"]].dropna().drop_duplicates()
    if ops is not None:
        cartao = cartao[cartao["op"].isin(ops)]
    entradas = t["entradas"]
    fornecedor = entradas.dropna(subset=["parceiro"]).drop_duplicates("chave").set_index("chave")["parceiro"]
    cartao = cartao.assign(fornecedor=cartao["chave"].map(fornecedor))
    por_op = cartao.groupby("op").agg(fornecedores=("fornecedor", "nunique"), sem=("fornecedor", lambda s: s.isna().sum()),
                                      fornecedor=("fornecedor", "first"))
    unicos = por_op[(por_op["fornecedores"] == 1) & (por_op["sem"] == 0)]
    perda, producao = _perda_por_op(indice)
    tabela = unicos.assign(perda=unicos.index.map(perda).fillna(0), producao=unicos.index.map(producao).fillna(0))
    grupos = tabela.groupby("fornecedor").agg(ops=("perda", "size"), perda=("perda", "sum"), producao=("producao", "sum"))
    grupos = grupos[(grupos["ops"] >= minimo_ops) & (grupos["producao"] >= max(minimo, 1))]
    lista = [{"fornecedor": nome, "ops": int(r.ops), "producao": _numero(r.producao),
              "perda_pct": round(r.perda / r.producao * 100, 1)} for nome, r in zip(grupos.index, grupos.itertuples())]
    lista.sort(key=lambda f: (-f["ops"], f["fornecedor"]))
    return lista


def _lista_divergencia(indice, t, tipo, ops, chave_planta):
    inicio = _inicio_da_janela(t)
    resumo = indice.ops_por_numero
    if ops is not None:
        resumo = resumo[resumo.index.isin(ops)]
    emitidas = resumo[pd.to_datetime(resumo["dt_emissao"], errors="coerce") >= inicio] if inicio is not None else resumo.iloc[0:0]
    itens = []
    if tipo == "producao_sem_cartao":
        com_producao = emitidas[(pd.to_numeric(emitidas["producao_producao"], errors="coerce").fillna(0) > 0)
                                | (pd.to_numeric(emitidas["qtd_apontada"], errors="coerce").fillna(0) > 0)]
        com_cartao = set(t["consumos"].loc[t["consumos"]["tipo_material"].isin(TIPOS_CARTAO), "op"])
        for op in sorted(set(com_producao.index) - com_cartao):
            info = _info_op(indice, op)
            itens.append({**info, "emissao": _iso(resumo.at[op, "dt_emissao"])})
    elif tipo == "uso_antes_da_entrada":
        entrada = t["entradas"].groupby("chave")["data"].min()
        usos = []
        consumos = t["consumos"] if ops is None else t["consumos"][t["consumos"]["op"].isin(ops)]
        for chave, data, op in zip(consumos["chave"], consumos["data"], consumos["op"]):
            usos.append((chave, data, f"OP {op}"))
        rmc = t["maquinas"][t["maquinas"]["origem"] == "maquina"]
        for chave, data, centro in zip(rmc["chave"], rmc["data"], rmc["centro"]):
            maquinas = t["centros"].get(centro, [])
            if ops is not None and not (len(maquinas) == 1 and maquinas[0]["planta"] == chave_planta):
                continue
            usos.append((chave, data, ", ".join(m["maquina"] for m in maquinas) or f"centro de custo {centro}"))
        primeiro = {}
        for chave, data, onde in usos:
            if chave in entrada.index and pd.notna(data) and (chave not in primeiro or data < primeiro[chave][0]):
                primeiro[chave] = (data, onde)
        for chave, (data, onde) in sorted(primeiro.items(), key=lambda x: x[1][0], reverse=True):
            if data.normalize() < entrada[chave].normalize():
                ident = _identidade(t, chave)
                entradas = catalogo.linhas(t, "entradas", chave)
                itens.append({**ident, "fornecedor": _texto(entradas["parceiro"].iloc[0]) if not entradas.empty else None,
                              "entrada": _iso(entrada[chave]), "primeiro_uso": _iso(data), "onde": onde})
    return itens


# Precisam da fonte "lotes" (NF de venda / entrada): sem ela, o número seria um 0 falso.
DIVERGENCIAS_DA_FONTE_LOTES = {"uso_antes_da_entrada"}


def _sem_dado(t, tipo):
    return not t["tem_lotes"] and tipo in DIVERGENCIAS_DA_FONTE_LOTES


def divergencias(indice, tipo, planta=""):
    """A lista de uma divergência (até LIMITE_DIVERGENCIAS); None se o tipo não existe. Sem a fonte de que ela
    depende, n = None e o motivo (nunca uma lista vazia que pareceria "nenhuma ocorrência")."""
    if tipo not in DIVERGENCIAS:
        return None
    t = catalogo.de_indice(indice)
    chave_planta, ops = _ops_da_planta(indice, planta)
    titulo, explicacao = DIVERGENCIAS[tipo]
    if _sem_dado(t, tipo):
        return {"tipo": tipo, "titulo": titulo, "explicacao": explicacao, "n": None, "itens": [],
                "indisponivel": t["indisponivel"]}
    itens = _lista_divergencia(indice, t, tipo, ops, chave_planta)
    return {"tipo": tipo, "titulo": titulo, "explicacao": explicacao, "n": len(itens), "itens": itens[:LIMITE_DIVERGENCIAS]}


def indicadores(indice, planta=""):
    """O topo da tela: cobertura da rastreabilidade, lotes com perda acima, perda por fornecedor e divergências.
    Sem a fonte "lotes" (requisições para máquina, entradas, NFs), a cobertura e as divergências que dependem dela
    ficam vazias / sem número: com só o consumo das OPs, tudo pareceria "100% por OP"."""
    t = catalogo.de_indice(indice)
    chave_planta, ops = _ops_da_planta(indice, planta)
    inicio = _inicio_da_janela(t)
    resposta = {
        "desde": _iso(inicio),
        "cobertura": _cobertura(t, ops, chave_planta) if t["tem_lotes"] else [],
        "lotes_perda": _lotes_com_perda(indice, t, ops),
        "fornecedores": _fornecedores(indice, t, ops) if t["tem_lotes"] else [],
        "divergencias": [{"tipo": tipo, "titulo": titulo, "explicacao": explicacao,
                          "n": None if _sem_dado(t, tipo) else len(_lista_divergencia(indice, t, tipo, ops, chave_planta))}
                         for tipo, (titulo, explicacao) in DIVERGENCIAS.items()],
    }
    if not t["tem_lotes"]:
        resposta["indisponivel_lotes"] = t["indisponivel"]
    return resposta


# ------------------------------------------------------------------ tintas das OPs (as que ainda vão rodar)

LIMITE_LINHAS_TINTAS = 6000


def tintas_das_ops(indice, status="abertas"):
    """As tintas e vernizes cadastrados na arte (estrutura) das OPs com o status pedido (padrão: abertas = as que
    ainda vão rodar ou estão rodando): por tinta, quantas OPs; e a lista OP × tinta com torre e lado. "Requisitada" =
    a OP já tem requisição dessa tinta no ERP (RMP/RME); não requisitada não quer dizer que não foi usada (a maior
    parte da tinta sai para a máquina, sem OP). É o cadastro da arte, não a quantidade: o ERP não tem quanto de cada
    tinta a OP vai gastar. None se o status é inválido; sem a fonte de materiais = {"disponivel": False}."""
    from backend.services.indice import FILTRO_STATUS, mascara_status
    if status not in FILTRO_STATUS:
        return None
    m = materiais.de_indice(indice)
    if m is None:
        return {"disponivel": False, "indisponivel": materiais.indisponivel(indice)}
    resumo = indice.ops_por_numero
    ops = set(resumo.index[mascara_status(resumo["status_op"], status)])
    linhas = m["linhas"]
    planejado = linhas[(linhas["origem"] == "planejado") & linhas["op"].isin(ops) & linhas["_item"].notna()]
    planejado = planejado.drop_duplicates(["op", "_item", "posicao", "lado"])
    consumido = linhas[(linhas["origem"] == "consumido") & linhas["op"].isin(ops) & linhas["_item"].notna()]
    requisitadas = set(zip(consumido["op"], consumido["_item"]))
    planejado = planejado.assign(requisitada=[(op, item) in requisitadas
                                              for op, item in zip(planejado["op"], planejado["_item"])])

    por_tinta = (planejado.groupby("_item", sort=False)
                 .agg(item=("item", "first"), descricao=("descricao", "first"), grupo=("grupo", "first"),
                      ops=("op", "nunique"), requisitadas=("requisitada", "sum")))
    por_tinta = por_tinta.sort_values(["ops", "item"], ascending=[False, True], kind="stable")
    tintas = [{"item": r.item, "descricao": r.descricao, "tipo": materiais.tipo_do_grupo(r.grupo) or "tinta",
               "ops": int(r.ops), "requisitadas": int(r.requisitadas)} for r in por_tinta.itertuples()]

    info = resumo.reindex(planejado["op"])
    tabela = planejado.assign(_emissao=info["dt_emissao"].to_numpy(), _cliente=info["cliente"].to_numpy(),
                              _produto=info["produto"].to_numpy(), _planta=info["planta"].to_numpy(),
                              _status=info["status_op"].to_numpy())
    tabela = tabela.assign(_ordem=[_ordem_da_posicao(p) for p in tabela["posicao"]])
    tabela = tabela.sort_values(["_emissao", "op", "_ordem", "item"], ascending=[False, True, True, True],
                                kind="stable", na_position="last")
    arte = m["arte"]
    lista = [{"op": op, "status_op": _texto(st), "emissao": _iso(em), "cliente": _texto(cl), "produto": _texto(pr),
              "planta": _texto(pl), "arte": (arte.get(op) or {}).get("estrutura"), "item": item, "descricao": de,
              "tipo": materiais.tipo_do_grupo(gr) or "tinta", "posicao": po, "lado": la, "requisitada": bool(rq)}
             for op, st, em, cl, pr, pl, item, de, gr, po, la, rq in zip(
                 tabela["op"], tabela["_status"], tabela["_emissao"], tabela["_cliente"], tabela["_produto"],
                 tabela["_planta"], tabela["item"], tabela["descricao"], tabela["grupo"], tabela["posicao"],
                 tabela["lado"], tabela["requisitada"])]
    com_tinta = set(planejado["op"])
    sem_tinta = ops - com_tinta
    # A arte e as tintas só são lidas para as OPs emitidas desde a data inicial dos materiais: as mais antigas ficam
    # sem tinta por falta de leitura, não por falta de cadastro (a tela diz quantas são).
    inicio = pd.to_datetime(_data_inicial_dos_materiais(), errors="coerce")
    emissao = pd.to_datetime(resumo["dt_emissao"].reindex(list(sem_tinta)), errors="coerce")
    antes = int((emissao < inicio).sum()) if pd.notna(inicio) else 0
    return {"disponivel": True, "status": status, "ops": len(ops), "ops_com_tintas": len(com_tinta),
            "ops_sem_tintas": len(sem_tinta) - antes, "ops_antes_do_inicio": antes,
            "lido_desde": _iso(inicio) if pd.notna(inicio) else None,
            "tintas": tintas, "total_linhas": len(lista), "linhas": lista[:LIMITE_LINHAS_TINTAS]}


def _data_inicial_dos_materiais():
    """A data inicial dos materiais (config.SQL_INICIO: "6" = últimos 6 meses, ou AAAA-MM-DD), ou None."""
    from backend.services import fonte_sql
    try:
        return fonte_sql.data_inicial("materiais")
    except Exception:
        return None


def _ordem_da_posicao(posicao):
    """Torre "1", "2"... em ordem de número; sem torre (verniz) por último."""
    return int(posicao) if posicao and str(posicao).isdigit() else 10**6


# ------------------------------------------------------------------ pesquisa

def buscar(indice, termo):
    """O que o texto digitado pode ser: lote, NF (venda/compra), OP, material ou palete. Mais de um = todas as opções
    (a tela abre direto quando só há uma)."""
    termo = (termo or "").strip()
    resposta = {"termo": termo, "resultados": []}
    t = catalogo.de_indice(indice)
    if not termo or t is None:
        return resposta
    resultados = resposta["resultados"]
    # Número colado do Excel vem com ponto de milhar ("313.389", "00.755.086"): para lote, NF, OP e palete, sem ele.
    numerico = _MILHAR.sub("", termo.replace(" ", ""))
    chave = materiais.chave_lote(numerico)
    if chave and catalogo.tem_lote(t, chave):
        ident = _identidade(t, chave)
        resultados.append({"tipo": "lote", "valor": ident["lote"], "titulo": f"Lote {ident['lote']}",
                           "detalhe": " · ".join(p for p in (ident["item"], ident["descricao"]) if p)})
    if _NF_DIGITADA.match(_MILHAR.sub("", termo)):
        numero = catalogo.chave_nf(_MILHAR.sub("", termo))
        for tipo, rotulo in (("venda", "NF de venda"), ("compra", "NF de compra")):
            linhas = catalogo.linhas_da_nf(t, tipo, numero)
            if not linhas.empty:
                resultados.append({"tipo": "nf", "valor": numero, "titulo": f"{rotulo} {numero}",
                                   "detalhe": _texto(linhas["parceiro"].iloc[0])})
    op_ = normalizar_op(numerico)
    if op_ in indice.ops_por_numero.index:
        info = _info_op(indice, op_)
        resultados.append({"tipo": "op", "valor": op_, "titulo": f"OP {op_}",
                           "detalhe": " · ".join(p for p in (info["cliente"], info["produto"]) if p)})
    codigo = materiais._codigo(termo)
    lotes_do_material = catalogo.lotes_do_codigo(t, codigo) if codigo else []
    if lotes_do_material:
        ident = _identidade(t, lotes_do_material[0])
        resultados.append({"tipo": "material", "valor": ident["item"] or termo, "titulo": f"Material {ident['item'] or termo}",
                           "detalhe": ident["descricao"]})
    # Palete só quando nada mais bate: ele é procurado na hora (não se sabe se existe), e oferecê-lo junto com a OP ou o
    # lote faria toda pesquisa abrir uma lista de opções em vez da página.
    if not resultados and numerico.isdigit() and len(numerico) >= 5 and config.FONTE_DADOS == "sql":
        resultados.append({"tipo": "palete", "valor": numerico, "titulo": f"Palete {numerico}", "detalhe": "procurar no banco"})
    return resposta
