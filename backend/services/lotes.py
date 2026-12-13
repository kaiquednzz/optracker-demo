"""Lotes: de onde veio e para onde foi cada lote, num catálogo montado uma vez por índice.

Junta duas fontes opcionais (só o banco tem; o demo tem as suas):
- "materiais": o que foi para cada OP (consumido = RMP + RME − DMP, por OP × item × lote) e os lotes que cada OP
  produziu (EPA);
- "lotes": a entrada de cada lote (NF de compra, fornecedor), as requisições e devoluções para máquina (RMC/DMI, por
  centro de custo, sem OP), as NFs de venda (REM), os outros lançamentos (pelo código, sem sinal) e o cadastro
  centro de custo -> máquina do ERP.
Design: docs/superpowers/specs/2026-10-15-rastreabilidade-design.md. Nada aqui muda situação, perda, CPA ou status.

Lote = `materiais.chave_lote` (sem zeros à esquerda; UNICO/vazio não é lote). NF = só o número (sem "Série", sem zeros).
Máquina do centro de custo = o nome do cadastro do ERP; o nome do sistema de produção vem de `maquinas.obter_nome_producao` (nunca
adivinhado). Centro com zero ou duas máquinas no cadastro não vira uma máquina.

Memória (medido com o banco real em 2026-10-15: 118 mil lotes, 550 mil linhas): nada de um objeto por lote. Os textos
são limpos uma vez por valor (as linhas repetidas apontam para o mesmo texto) e as buscas por lote, OP, NF e material
usam os valores em ordem + a posição das linhas (`_Ordem`, ~16 bytes por linha).
"""
import re

import numpy as np
import pandas as pd

from backend.services import materiais
from backend.services.contrato import _por_valor
from backend.services.indice import _limpar_texto, _texto_limpo
from backend.services.maquinas import obter_nome_producao, planta_da_maquina

SEM_FONTE = "As entradas, as requisições para máquina e as notas dos lotes vêm só do banco (as bases não têm)."
_TEXTOS = ("origem", "op", "item", "descricao", "grupo", "tipo_material", "lote", "unidade", "documento",
           "cod_parceiro", "parceiro", "detalhe", "transacao", "maquina", "setor")
_NUMERO = re.compile(r"\d+")
_OC = re.compile(r"\bOC:\s*([0-9A-Za-z][0-9A-Za-z./-]*)", re.IGNORECASE)
# O que cada tabela do catálogo guarda (além das colunas de _BASE, que todas têm).
_COLUNAS = {
    "entradas": ("documento", "nf", "parceiro", "cod_parceiro"),
    "consumos": ("op",),
    "producoes": ("op",),
    "maquinas": ("origem", "centro", "documento", "sinal", "transacao"),
    "faturas": ("documento", "nf", "parceiro", "cod_parceiro", "oc"),
    "outros": ("transacao", "documento", "cod_parceiro", "parceiro"),
}
_BASE = ("chave", "codigo", "lote", "item", "descricao", "grupo", "tipo_material", "unidade", "quantidade", "data")
# Ordem em que a identidade do lote (item, descrição, grupo...) é procurada: a entrada sabe mais sobre o item.
_ORDEM_IDENTIDADE = ("entradas", "producoes", "consumos", "maquinas", "faturas", "outros")
_IDENTIDADE = ("lote", "item", "descricao", "grupo", "tipo_material", "unidade")


class _Ordem:
    """As linhas de uma tabela por um valor (lote, OP, NF, material) sem um objeto por valor: os valores em ordem e a
    posição de cada linha; a busca é por np.searchsorted."""
    __slots__ = ("valores", "posicoes")

    def __init__(self, serie):
        valores = serie.to_numpy(dtype=object)
        validas = np.flatnonzero(pd.notna(valores))
        ordem = validas[np.argsort(valores[validas], kind="stable")] if len(validas) else validas
        self.valores = valores[ordem]
        self.posicoes = ordem

    def __call__(self, valor):
        """Posições das linhas com o valor (vazio se não há)."""
        if valor is None or not len(self.valores):
            return self.posicoes[0:0]
        return self.posicoes[np.searchsorted(self.valores, valor, "left"):np.searchsorted(self.valores, valor, "right")]

    def __contains__(self, valor):
        if valor is None or not len(self.valores):
            return False
        i = np.searchsorted(self.valores, valor, "left")
        return i < len(self.valores) and self.valores[i] == valor


def chave_nf(valor):
    """Número da NF para comparar: "208987 Série:0" / "00208987" / "NF 61154" / 99032 -> "208987" / "208987" /
    "61154" / "99032". None sem número."""
    texto = _texto_limpo(valor)
    achado = _NUMERO.search(texto) if texto else None
    return (achado.group(0).lstrip("0") or None) if achado else None


def oc_da_nota(detalhe):
    """A OC (ordem de compra do cliente) escrita no texto da NF de venda ("... OC: 56555644 Nro Item: 1")."""
    texto = _texto_limpo(detalhe)
    achado = _OC.search(texto) if texto else None
    return achado.group(1) if achado else None


def _centro(valor):
    """Centro de custo como texto ("545"); None se vazio."""
    if valor is None or (not isinstance(valor, str) and pd.isna(valor)):
        return None
    try:
        return str(int(float(valor)))
    except (TypeError, ValueError):
        return _texto_limpo(valor)


def _vazia(nome):
    return pd.DataFrame(columns=[*_BASE, *_COLUNAS[nome]])


def _de_materiais(linhas, origem, nome):
    t = linhas[(linhas["origem"] == origem) & linhas["_lote"].notna()]
    t = t.rename(columns={"_lote": "chave", "_item": "codigo"})
    return t.reindex(columns=[*_BASE, *_COLUNAS[nome]]).reset_index(drop=True)


def _limpar_fonte(fonte):
    df = pd.DataFrame(index=fonte.index)
    for coluna in _TEXTOS:
        texto = _limpar_texto(fonte[coluna]) if coluna in fonte else pd.Series(None, index=fonte.index, dtype=object)
        df[coluna] = texto.where(texto.notna(), None)
    df["origem"] = _por_valor(df["origem"], lambda v: v.lower() if isinstance(v, str) else v)
    df["quantidade"] = pd.to_numeric(fonte["quantidade"], errors="coerce") if "quantidade" in fonte else np.nan
    df["data"] = pd.to_datetime(fonte["data"], errors="coerce") if "data" in fonte else pd.NaT
    df["chave"] = _por_valor(df["lote"], materiais.chave_lote).astype(object)
    df["codigo"] = _por_valor(df["item"], materiais._codigo).astype(object)
    df["centro"] = (_por_valor(fonte["centro_custo"], _centro).astype(object) if "centro_custo" in fonte
                    else pd.Series(None, index=fonte.index, dtype=object))
    return df.reset_index(drop=True)


def _da_fonte(df, origens, nome):
    t = df[df["origem"].isin(origens) & df["chave"].notna()].copy()
    if nome == "maquinas":
        t["sinal"] = np.where(t["origem"] == "maquina", 1, -1)
    if nome in ("entradas", "faturas"):
        t["nf"] = _por_valor(t["documento"], chave_nf).astype(object)
    if nome == "faturas":
        t["oc"] = _por_valor(t["detalhe"], oc_da_nota).astype(object)
    return t.reindex(columns=[*_BASE, *_COLUNAS[nome]]).reset_index(drop=True)


def _cadastro(df):
    """centro -> [{"maquina" (nome no ERP), "maquina_producao", "planta", "setor"}], em ordem de nome, sem repetir."""
    centros = {}
    if df is None:
        return centros
    cadastro = df[(df["origem"] == "centro_custo") & df["centro"].notna() & df["maquina"].notna()]
    for centro, maquina, setor in zip(cadastro["centro"], cadastro["maquina"], cadastro["setor"]):
        lista = centros.setdefault(centro, [])
        if all(m["maquina"] != maquina for m in lista):
            lista.append({"maquina": maquina, "maquina_producao": obter_nome_producao(maquina), "planta": planta_da_maquina(maquina),
                          "setor": setor})
    for lista in centros.values():
        lista.sort(key=lambda m: m["maquina"])
    return centros


def _linhas_do_tempo(maquinas):
    """(centro, código do item) -> ([dias com requisição, em ordem], [lotes requisitados em cada dia]). Só as
    requisições (RMC): a devolução não troca o lote que está na máquina."""
    linhas = {}
    rmc = maquinas[(maquinas["origem"] == "maquina") & maquinas["centro"].notna() & maquinas["data"].notna()]
    if rmc.empty:
        return linhas
    agrupado = (rmc.assign(dia=rmc["data"].dt.normalize()).groupby(["centro", "codigo", "dia"])["chave"]
                .agg(lambda s: frozenset(s)))
    for (centro, codigo), grupo in agrupado.groupby(level=[0, 1], sort=False):
        grupo = grupo.droplevel([0, 1]).sort_index()
        linhas[(centro, codigo)] = (list(grupo.index), list(grupo.values))
    return linhas


def _identidade(tabelas):
    """Uma linha por lote (índice = chave, em ordem): o 1º valor preenchido de cada campo, na ordem _ORDEM_IDENTIDADE."""
    juntas = pd.concat([tabelas[nome][["chave", *_IDENTIDADE]] for nome in _ORDEM_IDENTIDADE], ignore_index=True)
    if juntas.empty:
        return pd.DataFrame(columns=list(_IDENTIDADE))
    return juntas.groupby("chave", sort=True).first()


def preparar(fonte, m, indisponivel=None):
    """O catálogo por lote a partir da fonte "lotes" (ou None) e do preparo dos materiais (`materiais.de_indice`)."""
    linhas = m["linhas"]
    tabelas = {"consumos": _de_materiais(linhas, "consumido", "consumos"),
               "producoes": _de_materiais(linhas, "produzido", "producoes")}
    df = _limpar_fonte(fonte) if fonte is not None else None
    for nome, origens in (("entradas", ["entrada"]), ("maquinas", ["maquina", "devolvido_maquina"]),
                          ("faturas", ["faturado"]), ("outros", ["outro"])):
        tabelas[nome] = _da_fonte(df, origens, nome) if df is not None else _vazia(nome)

    identidade = _identidade(tabelas)
    pares = pd.concat([tabelas[nome][["codigo", "chave"]] for nome in _ORDEM_IDENTIDADE], ignore_index=True)
    pares = pares.dropna().drop_duplicates().reset_index(drop=True)
    # O mesmo número de lote em mais de um item (no banco, 6 meses: 25 de 53.540, todos de produto acabado): lote ->
    # códigos dos itens, em ordem. Só esses lotes são separados por item (`linhas`/`identidade` com `codigo`).
    repetidos = pares[pares["chave"].duplicated(keep=False)]
    varios_itens = {chave: sorted(grupo) for chave, grupo in repetidos.groupby("chave")["codigo"]}
    centros = _cadastro(df)
    centros_da_maquina = {}
    for centro, lista in centros.items():
        if len(lista) == 1:
            centros_da_maquina.setdefault(lista[0]["maquina_producao"], []).append(centro)
    return {
        **tabelas,
        "por_lote": {nome: _Ordem(tabela["chave"]) for nome, tabela in tabelas.items()},
        "por_op": {nome: _Ordem(tabelas[nome]["op"]) for nome in ("consumos", "producoes")},
        "por_nf": {"venda": _Ordem(tabelas["faturas"]["nf"]), "compra": _Ordem(tabelas["entradas"]["nf"])},
        "identidade": identidade,
        "lotes_conhecidos": _Ordem(pd.Series(identidade.index, dtype=object)),
        "pares": pares,
        "por_codigo": _Ordem(pares["codigo"]),
        "varios_itens": varios_itens,
        "centros": centros,
        "centros_da_maquina": centros_da_maquina,
        "linhas_do_tempo": _linhas_do_tempo(tabelas["maquinas"]),
        "tem_lotes": df is not None,
        "indisponivel": None if df is not None else (indisponivel or SEM_FONTE),
    }


def indisponivel(indice):
    """Por que o catálogo inteiro não está disponível (sem os materiais não há rastreio)."""
    return materiais.indisponivel(indice)


def de_indice(indice):
    """O catálogo do índice carregado (montado uma vez e guardado nele); None sem a fonte "materiais"."""
    m = materiais.de_indice(indice)
    if m is None:
        return None
    t = indice.derivados.get("lotes")
    if t is None:
        erro = getattr(indice, "erro_lotes", None)
        t = preparar(getattr(indice, "lotes", None), m, str(erro).split("\n")[0] if erro else None)
        indice.derivados["lotes"] = t
        # O catálogo já tem tudo: a tabela lida do banco sai da memória (~45 MB com o banco real, medido em
        # 2026-10-15). Primeiro o catálogo fica guardado, depois a tabela sai (outro pedido ao mesmo tempo acha o catálogo).
        indice.lotes = None
    return t


# ------------------------------------------------------------------ consultas ao catálogo

def linhas(t, nome, chave, codigo=None):
    """As linhas da tabela `nome` do catálogo que são do lote (chave). Com `codigo`, só as desse item quando o mesmo
    número de lote está em mais de um item (`itens_do_lote`); nos outros lotes o código não muda nada."""
    tabela = t[nome].iloc[t["por_lote"][nome](chave)]
    if codigo is not None and chave in t.get("varios_itens", {}):
        tabela = tabela[tabela["codigo"] == codigo]
    return tabela


def itens_do_lote(t, chave):
    """Os códigos dos itens do lote quando o mesmo número está em mais de um item; [] no caso normal (um item)."""
    return t.get("varios_itens", {}).get(chave, [])


def linhas_da_op(t, nome, op):
    """As linhas de consumos/produções da OP."""
    return t[nome].iloc[t["por_op"][nome](op)]


def linhas_da_nf(t, tipo, nf):
    """As linhas da NF de venda (faturas) ou de compra (entradas)."""
    return t["faturas" if tipo == "venda" else "entradas"].iloc[t["por_nf"][tipo](nf)]


def tem_lote(t, chave):
    return chave in t["lotes_conhecidos"]


def identidade(t, chave, codigo=None):
    """{lote, item, descricao, grupo, tipo_material, unidade} do lote; None se o lote não existe. Com `codigo` (lote
    em mais de um item), a identidade daquele item."""
    if codigo is not None and chave in t.get("varios_itens", {}):
        juntas = pd.concat([linhas(t, nome, chave, codigo)[list(_IDENTIDADE)] for nome in _ORDEM_IDENTIDADE])
        if not juntas.empty:
            linha = juntas.bfill().iloc[0]
            return {campo: (None if pd.isna(linha[campo]) else linha[campo]) for campo in _IDENTIDADE}
    posicoes = t["lotes_conhecidos"](chave)
    if not len(posicoes):
        return None
    linha = t["identidade"].iloc[posicoes[0]]          # a identidade está na mesma ordem dos lotes conhecidos
    return {campo: (None if pd.isna(linha[campo]) else linha[campo]) for campo in _IDENTIDADE}


def lotes_do_codigo(t, codigo):
    """As chaves dos lotes do material (código do item)."""
    return list(dict.fromkeys(t["pares"]["chave"].iloc[t["por_codigo"](codigo)]))
