"""Arte, tintas e lotes de cada OP (fonte opcional "materiais"; só o banco tem, o demo tem os seus).

De onde vem cada coisa (consulta MATERIAIS em a fonte de dados; design em
docs/superpowers/specs/2026-10-15-arte-tintas-lotes-design.md):
- arte: a estrutura da OP, que é o nome da imagem em config.PASTA_ARTES (como no relatório do Apontamentos);
- planejado: as tintas e o verniz da arte, com a posição (torre) e o lado;
- consumido: requisições − devoluções da OP, por item × lote (cartão, tinta, caixa...);
- produzido: os lotes de produto acabado da OP (cada lote é de uma OP só).

Material (filtro material=) = a OP tem o item na arte OU consumiu o item. Lote (filtro lote=) = a OP produziu OU
consumiu o lote; o lote digitado sem os zeros à esquerda também acha ("754629" = "00754629"). "UNICO" não é lote.
Nada aqui muda situação, perda, CPA ou status da OP.
"""
import re
from pathlib import Path

import numpy as np
import pandas as pd

from backend import config
from backend.services.contrato import _por_valor
from backend.services.indice import _limpar_texto, _texto_limpo
from backend.utils.texto import normalizar_texto

GRUPOS_TINTA = {"TIN", "TIN_INT"}      # TIN = tinta comprada; TIN_INT = formulada na casa
GRUPOS_VERNIZ = {"VERN"}
NAO_E_LOTE = {"UNICO"}                 # palete retornável e outros itens sem controle de lote
SEM_FONTE = "Arte, tintas e lotes vêm só do banco (as planilhas não têm)."
# As imagens da pasta das artes (conferido em 2026-10-15): quase todas .jpg/.JPG, algumas .png e .bmp.
EXTENSOES_ARTE = (".jpg", ".JPG", ".jpeg", ".JPEG", ".png", ".PNG", ".bmp", ".BMP")
# O código da estrutura vira nome de arquivo: só letras, números, ponto, hífen e sublinhado (nada de "..", "\").
_ESTRUTURA_VALIDA = re.compile(r"^[A-Za-z0-9_-][A-Za-z0-9._-]{0,59}$")
_TEXTOS = ("op", "origem", "estrutura", "status_arte", "item", "descricao", "grupo", "posicao", "lado", "lote", "unidade",
           "tipo_material")


def chave_lote(valor):
    """Lote -> chave de comparação: sem espaços, maiúsculo e, se for número, sem os zeros à esquerda.
    None = não é lote (vazio, UNICO, 0)."""
    texto = _texto_limpo(valor)
    if not texto:
        return None
    texto = texto.upper()
    if texto in NAO_E_LOTE:
        return None
    if texto.isdigit():
        texto = texto.lstrip("0")
    return texto or None


def _codigo(valor):
    texto = _texto_limpo(valor)
    return texto.upper() if texto else None


def _numero(valor):
    """441000.0 -> 441000; 2.9320000001 -> 2.932; vazio -> None."""
    if valor is None or pd.isna(valor):
        return None
    valor = round(float(valor), 3)
    return int(valor) if valor.is_integer() else valor


def _dia(valor):
    return None if valor is None or pd.isna(valor) else pd.Timestamp(valor).strftime("%d/%m/%Y")


def tipo_do_grupo(grupo):
    """Grupo do item no estoque -> "tinta" / "verniz" / None (outro material)."""
    grupo = (grupo or "").upper()
    return "tinta" if grupo in GRUPOS_TINTA else "verniz" if grupo in GRUPOS_VERNIZ else None


def preparar(materiais):
    """Linhas da fonte -> o que as consultas usam (uma vez por índice: ver de_indice)."""
    df = materiais.reset_index(drop=True).copy()
    # Cada valor DIFERENTE é limpo uma vez e as linhas repetidas apontam para o mesmo texto (no banco são ~290 mil
    # linhas: um texto novo por célula pesava ~150 MB a mais; medido em 2026-10-15). O resultado é o mesmo do .map.
    for coluna in _TEXTOS:
        texto = _limpar_texto(df[coluna]) if coluna in df else pd.Series(None, index=df.index, dtype=object)
        df[coluna] = texto.where(texto.notna(), None)   # vazio = None (não NaN): a tela recebe null
    df["origem"] = _por_valor(df["origem"], lambda v: v.lower() if isinstance(v, str) else v)
    df["grupo"] = _por_valor(df["grupo"], lambda v: v.upper() if isinstance(v, str) else v)
    df["quantidade"] = pd.to_numeric(df["quantidade"], errors="coerce")
    df["data"] = pd.to_datetime(df["data"], errors="coerce") if "data" in df else pd.NaT
    df["_item"] = _por_valor(df["item"], _codigo).astype(object)
    df["_lote"] = _por_valor(df["lote"], chave_lote).astype(object)
    # Requisitado e devolvido por inteiro (RMP − DMP = 0): a OP não usou o material.
    movimento = df["origem"].isin(["consumido", "produzido"])
    df = df[df["op"].notna() & (~movimento | (df["quantidade"] > 0))].reset_index(drop=True)

    arte = df[(df["origem"] == "arte") & df["estrutura"].notna()].drop_duplicates("op")
    com_item = df[df["origem"].isin(["planejado", "consumido"]) & df["_item"].notna()]
    com_lote = df[df["origem"].isin(["consumido", "produzido"]) & df["_lote"].notna()]
    return {
        "linhas": df,
        "por_op": df.groupby("op").indices,
        "arte": {r.op: {"estrutura": r.estrutura, "status": r.status_arte} for r in arte.itertuples()},
        "ops_por_item": _ops_por_chave(com_item["_item"], com_item["op"]),
        "ops_por_lote": _ops_por_chave(com_lote["_lote"], com_lote["op"]),
        "_com_item": com_item, "_com_lote": com_lote,
    }


def _ops_por_chave(chaves, ops):
    """Material (ou lote) -> OPs, sem um conjunto Python por chave: os pares (chave, OP) sem repetição, em ordem de
    chave, em dois vetores; a busca é por np.searchsorted (_ops_da_chave). Um conjunto por lote pesava ~19 MB na base
    de teste grande (medido em 16/10/2026); assim, ~16 bytes por par."""
    pares = pd.DataFrame({"chave": chaves.to_numpy(dtype=object), "op": ops.to_numpy(dtype=object)}).drop_duplicates()
    pares = pares.sort_values("chave", kind="stable")
    return pares["chave"].to_numpy(dtype=object), pares["op"].to_numpy(dtype=object)


def _ops_da_chave(por_chave, chave):
    chaves, ops = por_chave
    return set(ops[np.searchsorted(chaves, chave, "left"):np.searchsorted(chaves, chave, "right")])


def _tabelas_de_sugestao(m, ops_do_indice):
    """Materiais e lotes para a caixa de pesquisa, contando só as OPs que o sistema tem."""
    com_item = m.pop("_com_item")
    com_item = com_item[com_item["op"].isin(ops_do_indice)]
    itens = com_item.groupby("_item").agg(valor=("item", "first"), detalhe=("descricao", "first"), n=("op", "nunique"))
    itens = itens.reset_index(drop=True)
    itens["norm"] = (itens["valor"] + " " + itens["detalhe"].fillna("")).map(normalizar_texto)
    m["valores_material"] = itens.sort_values(["n", "valor"], ascending=[False, True]).reset_index(drop=True)

    com_lote = m.pop("_com_lote")
    com_lote = com_lote[com_lote["op"].isin(ops_do_indice)]
    lotes = com_lote.groupby("_lote").agg(valor=("lote", "first"), n=("op", "nunique")).reset_index()
    m["valores_lote"] = lotes.rename(columns={"_lote": "chave"})


def de_indice(indice):
    """O preparo do índice carregado (guardado nele); None quando a fonte não veio (planilhas, banco fora do ar)."""
    if getattr(indice, "materiais", None) is None:
        return None
    m = indice.derivados.get("materiais")
    if m is None:
        m = preparar(indice.materiais)
        _tabelas_de_sugestao(m, set(indice.ops["op"]))
        indice.derivados["materiais"] = m
    return m


def indisponivel(indice):
    """Por que a arte, as tintas e os lotes não estão disponíveis (texto para a tela)."""
    erro = getattr(indice, "erro_materiais", None)
    return str(erro).split("\n")[0] if erro else SEM_FONTE


def nome_do_material(m, codigo):
    """Descrição do item no estoque ("Form Azul IBR PMS 280..."); None se o sistema não conhece o código."""
    if not m or not _codigo(codigo):
        return None
    linhas = m["linhas"]
    achado = linhas.loc[(linhas["_item"] == _codigo(codigo)) & linhas["descricao"].notna(), "descricao"]
    return achado.iloc[0] if len(achado) else None


def ops_do_material(m, codigo):
    return _ops_da_chave(m["ops_por_item"], _codigo(codigo)) if m and _codigo(codigo) else set()


def ops_do_lote(m, lote):
    chave = chave_lote(lote)
    return _ops_da_chave(m["ops_por_lote"], chave) if m and chave else set()


def _linhas_da_op(m, op):
    return m["linhas"].iloc[m["por_op"].get(op, [])]


def _soma(linhas, papel):
    unidades = linhas["unidade"].dropna()
    return {"papel": papel, "quantidade": _numero(linhas["quantidade"].sum()),
            "unidade": unidades.iloc[0] if len(unidades) else None}


def uso(m, op, material="", lote=""):
    """O que a OP fez com o lote / material do filtro: {"papel": produziu|consumiu|na_ficha, quantidade, unidade}."""
    linhas = _linhas_da_op(m, op)
    if lote:
        linhas = linhas[linhas["_lote"] == chave_lote(lote)]
        produzido = linhas[linhas["origem"] == "produzido"]
        if not produzido.empty:
            return _soma(produzido, "produziu")
        consumido = linhas[linhas["origem"] == "consumido"]
        return _soma(consumido, "consumiu") if not consumido.empty else None
    linhas = linhas[linhas["_item"] == _codigo(material)]
    consumido = linhas[linhas["origem"] == "consumido"]
    if not consumido.empty:
        return _soma(consumido, "consumiu")
    if (linhas["origem"] == "planejado").any():
        return {"papel": "na_ficha", "quantidade": None, "unidade": None}
    return None


def texto_do_uso(u):
    """Para o CSV: "consumiu 2,932 KG", "produziu 441000 UN", "na ficha"."""
    if not u:
        return ""
    if u["papel"] == "na_ficha":
        return "na ficha (sem requisição)"
    quantidade = str(u["quantidade"]).replace(".", ",") if u["quantidade"] is not None else ""
    return " ".join(p for p in (u["papel"], quantidade, u["unidade"] or "") if p)


def _ordem_da_tinta(t):
    posicao = t["posicao"]
    numero = int(posicao) if posicao and posicao.isdigit() else 10**6
    return (t["tipo"] == "verniz", numero, posicao or "", t["item"])


def _cartao(linhas):
    """O cartão a ser usado na OP: o da estrutura (antes de qualquer requisição) ou, sem ele, o já requisitado
    (folha PF ou bobina PB). A requisição ainda não atendida não é legível: sem os dois, nada."""
    estrutura = linhas[linhas["origem"] == "cartao"]
    de = "estrutura"
    if estrutura.empty:
        estrutura = linhas[(linhas["origem"] == "consumido") & linhas["tipo_material"].isin(["PF", "PB"])]
        de = "requisitado"
    return [{"item": r.item, "descricao": r.descricao, "de": de} for r in estrutura.drop_duplicates("_item").itertuples()]


def da_op(indice, op):
    """O cartão "Arte, tintas e lotes" da página da OP."""
    m = de_indice(indice)
    if m is None:
        return {"disponivel": False, "indisponivel": indisponivel(indice)}
    linhas = _linhas_da_op(m, op)

    tintas = []
    planejado = linhas[linhas["origem"] == "planejado"].drop_duplicates(["_item", "posicao", "lado"])
    for r in planejado.itertuples():
        tintas.append({"item": r.item, "descricao": r.descricao, "posicao": r.posicao, "lado": r.lado,
                       "tipo": tipo_do_grupo(r.grupo) or "tinta"})
    tintas.sort(key=_ordem_da_tinta)

    produzidos = linhas[linhas["origem"] == "produzido"].sort_values(["data", "lote"], ascending=False)
    consumidos = linhas[linhas["origem"] == "consumido"].sort_values(["data", "item", "lote"],
                                                                      ascending=[False, True, True])
    return {
        "disponivel": True,
        "arte": m["arte"].get(op),
        "cartao": _cartao(linhas),
        "tintas": tintas,
        "produzidos": [{"lote": r.lote, "quantidade": _numero(r.quantidade), "unidade": r.unidade, "data": _dia(r.data)}
                       for r in produzidos.itertuples()],
        "consumidos": [{"item": r.item, "descricao": r.descricao, "tipo": tipo_do_grupo(r.grupo),
                        "lote": r.lote if chave_lote(r.lote) else None, "quantidade": _numero(r.quantidade),
                        "unidade": r.unidade, "data": _dia(r.data)} for r in consumidos.itertuples()],
    }


def sugerir(m, termo, limite):
    """Materiais (código ou nome) e lotes (número) que casam com o texto digitado: (materiais, lotes)."""
    if m is None:
        return [], []
    norm = normalizar_texto(termo)
    itens = m["valores_material"]
    achados = itens[itens["norm"].str.contains(norm, regex=False)] if norm else itens.iloc[0:0]
    achados = achados.assign(_c=~achados["norm"].str.startswith(norm)).sort_values("_c", kind="stable").head(limite)
    materiais = [{"valor": r.valor, "detalhe": r.detalhe, "n": int(r.n)} for r in achados.itertuples()]

    lotes = []
    chave = chave_lote(termo.replace(" ", ""))
    if chave and len(chave) >= 4:   # menos que isso casaria com milhares de lotes
        tabela = m["valores_lote"]
        casam = tabela[tabela["chave"].str.startswith(chave)]
        casam = casam.assign(_c=casam["chave"] != chave).sort_values(["_c", "chave"], kind="stable").head(limite)
        lotes = [{"valor": r.valor, "detalhe": None, "n": int(r.n)} for r in casam.itertuples()]
    return materiais, lotes


def arte_conhecida(m, estrutura):
    """A estrutura é a arte de alguma OP lida? (a imagem só é servida para artes que estão nos dados)"""
    if m is None:
        return False
    conhecidas = m.get("_estruturas")
    if conhecidas is None:
        conhecidas = m["_estruturas"] = frozenset(a["estrutura"] for a in m["arte"].values())
    return estrutura in conhecidas


def caminho_da_arte(estrutura):
    """Arquivo da imagem da arte (config.PASTA_ARTES/<estrutura>.jpg...) ou None."""
    texto = _texto_limpo(estrutura)
    if not texto or not _ESTRUTURA_VALIDA.match(texto) or ".." in texto:
        return None
    pasta = Path(config.PASTA_ARTES)
    for extensao in EXTENSOES_ARTE:
        caminho = pasta / f"{texto}{extensao}"
        if caminho.is_file():
            return caminho
    return None
