"""Entregas (CPA) de cada OP, lançamento a lançamento, e o lote/OP de cada palete, lidos UMA vez por carga com o Tráfego.

Antes, cada OP aberta consultava o banco do Tráfego na hora (ENTREGAS_DA_OP), e cada palete pesquisado no Rastreio
também (LOTE_DO_PALETE). No teste ao vivo de 2026-10-20 (sistema real, até 500 usuários fictícios) foram 130 consultas
em 9 min, 1,6 s cada: mais tempo de banco que a carga inteira. Agora o 2º resultado da consulta TRAFEGO traz as
entradas (EPA) de todas as OPs e as duas telas leem daqui: o Tráfego só é lido nas cargas (partida, horários
automáticos e o botão Atualizar), por mais gente que use.

Memória: uma tabela só, ordenada pela OP, com textos repetidos em categoria; cada OP é um trecho dela achado por busca
binária, e cada palete, por um vetor de posições ordenado pelo número do palete (nada de um objeto por OP ou palete).
Os números e as regras da tela continuam em analisador.entregas_op e routes/rastreio.palete.
"""
import numpy as np
import pandas as pd

COLUNAS = ("data", "lancado_em", "quantidade", "status", "lote", "usuario", "palete", "nf", "saldo")
COLUNAS_DO_PALETE = ("lote", "item", "op", "data", "quantidade", "unidade")
LANCAMENTOS_POR_PALETE = 20          # como o TOP 20 da antiga consulta do palete


class Entregas:
    """As entradas de todas as OPs: `ops` (ordenado) e `tabela` na mesma ordem; `paletes` + `pos_paletes` = o número do
    palete de cada entrada válida (status P) em ordem, com a posição dela na tabela."""
    __slots__ = ("ops", "tabela", "paletes", "pos_paletes")

    def __init__(self, ops, tabela, paletes, pos_paletes):
        self.ops = ops
        self.tabela = tabela
        self.paletes = paletes
        self.pos_paletes = pos_paletes

    def da_op(self, op):
        chave = str(op).strip()
        inicio = int(np.searchsorted(self.ops, chave, side="left"))
        fim = int(np.searchsorted(self.ops, chave, side="right"))
        return self.tabela.iloc[inicio:fim][list(COLUNAS)]

    def do_palete(self, palete):
        """Entradas válidas do palete (lote, item, OP, data, quantidade, unidade), da mais antiga à mais nova."""
        numero = float(palete)
        inicio = int(np.searchsorted(self.paletes, numero, side="left"))
        fim = int(np.searchsorted(self.paletes, numero, side="right"))
        posicoes = np.sort(self.pos_paletes[inicio:fim])          # na ordem da tabela: OP, data, hora
        linhas = self.tabela.iloc[posicoes].assign(op=self.ops[posicoes])
        return linhas.sort_values("data", kind="mergesort").head(LANCAMENTOS_POR_PALETE)[list(COLUNAS_DO_PALETE)]

    def __len__(self):
        return len(self.tabela)


def _numeros(bruto, manter, coluna):
    if coluna not in bruto:
        return np.full(int(manter.sum()), np.nan)
    return pd.to_numeric(bruto.loc[manter, coluna], errors="coerce").to_numpy(dtype=float)


def _textos(bruto, manter, coluna):
    if coluna not in bruto:
        return pd.Categorical([None] * int(manter.sum()))
    return bruto.loc[manter, coluna].astype("category").to_numpy()


def preparar(bruto, ops_validas=None):
    """O 2º resultado do TRAFEGO -> Entregas. None (origem sem esse dado: planilhas) continua None.

    `ops_validas`: só as OPs que o sistema conhece (as outras nunca seriam abertas: não ocupam memória)."""
    if bruto is None:
        return None
    op = bruto["op"].astype(str).str.strip()
    manter = op.isin(ops_validas) if ops_validas is not None else pd.Series(True, index=bruto.index)
    tabela = pd.DataFrame({
        "op": op[manter].to_numpy(dtype=object),
        "data": pd.to_datetime(bruto.loc[manter, "data"], errors="coerce").to_numpy(),
        "lancado_em": pd.to_datetime(bruto.loc[manter, "lancado_em"], errors="coerce").to_numpy(),
        "quantidade": _numeros(bruto, manter, "quantidade"),
        "status": _textos(bruto, manter, "status"),
        "lote": _textos(bruto, manter, "lote"),
        "usuario": _textos(bruto, manter, "usuario"),
        "item": _textos(bruto, manter, "item"),
        "unidade": _textos(bruto, manter, "unidade"),
        "ordem": _numeros(bruto, manter, "ordem"),
        **{c: _numeros(bruto, manter, c) for c in ("palete", "nf", "saldo", "palete_epa")},
    })
    # A ordem da página (antes era o ORDER BY da consulta por OP): data, hora do lançamento, ordem no ERP.
    tabela = tabela.sort_values(["op", "data", "lancado_em", "ordem"], kind="mergesort", na_position="first",
                                ignore_index=True)
    ops = tabela.pop("op").to_numpy(dtype=object)
    tabela.pop("ordem")
    for coluna in ("status", "lote", "usuario", "item", "unidade"):
        tabela[coluna] = tabela[coluna].astype("category")
    # Paletes: só as entradas válidas (status P, como a antiga consulta), com o número do palete de toda entrada.
    palete = tabela.pop("palete_epa").to_numpy()
    validas = np.flatnonzero((tabela["status"].astype(str).str.strip().str.upper() == "P").to_numpy() & ~np.isnan(palete))
    ordem = np.argsort(palete[validas], kind="stable")
    return Entregas(ops, tabela, palete[validas][ordem], validas[ordem])


def da_op(indice, op):
    """Os lançamentos de CPA da OP (DataFrame com COLUNAS), ou None quando a origem não tem esse dado (planilhas)."""
    entregas = getattr(indice, "entregas_cpa", None)
    return None if entregas is None else entregas.da_op(op)


def do_palete(indice, palete):
    """As entradas do palete (DataFrame com COLUNAS_DO_PALETE), ou None quando a origem não tem esse dado (planilhas)."""
    entregas = getattr(indice, "entregas_cpa", None)
    return None if entregas is None else entregas.do_palete(palete)
