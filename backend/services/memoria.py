"""Quanto cada parte do índice ocupa na memória (Área técnica: GET /api/diagnostico/memoria).

Serve para decidir o que cortar com número, não com chute (pedido do usuário, 2026-10-21: "o optracker precisa ser
leve"). Cada objeto Python é contado UMA vez, mesmo que apareça em várias tabelas: os textos repetidos são
compartilhados (contrato.compartilhar_textos, sys.intern na leitura), e a conta do pandas (memory_usage(deep=True))
contaria o mesmo "Impressora 03" 40 mil vezes. Só lê; leva alguns segundos com os dados reais (não fica guardado).
"""
import dataclasses
import sys

import numpy as np
import pandas as pd


class _Medidor:
    def __init__(self):
        self.vistos = set()
        # Tudo o que foi contado fica vivo até o fim da medida: senão um vetor temporário (to_numpy) é apagado e o
        # próximo pode nascer no mesmo endereço (o mesmo id), e seria tomado por "já contado".
        self.vivos = []

    def _novo(self, objeto):
        """True na primeira vez que o objeto aparece (e passa a contar como visto)."""
        if id(objeto) in self.vistos:
            return False
        self.vistos.add(id(objeto))
        self.vivos.append(objeto)
        return True

    def _objeto(self, valor):
        """Bytes de um objeto Python pequeno (texto, número, data), uma vez só."""
        return sys.getsizeof(valor) if self._novo(valor) else 0

    def _vetor(self, vetor):
        if isinstance(vetor, pd.Categorical):
            return self._vetor(np.asarray(vetor.codes)) + self._vetor(np.asarray(vetor.categories, dtype=object))
        vetor = np.asarray(vetor)
        if not self._novo(vetor):
            return 0
        total = vetor.nbytes
        if vetor.dtype == object:
            total += sum(self._objeto(v) for v in vetor.ravel())
        return total

    def _coluna(self, serie):
        valores = serie.array
        if isinstance(valores, pd.Categorical):
            return self._vetor(valores)
        return self._vetor(serie.to_numpy())

    def medir(self, valor, profundidade=0):
        if valor is None or profundidade > 4:
            return 0
        if isinstance(valor, pd.DataFrame):
            if not self._novo(valor):
                return 0
            return sum(self._coluna(valor.iloc[:, i]) for i in range(valor.shape[1])) + self._indice(valor.index)
        if isinstance(valor, pd.Series):
            return self._coluna(valor) + self._indice(valor.index)
        if isinstance(valor, (np.ndarray, pd.Categorical)):
            return self._vetor(valor)
        if isinstance(valor, pd.Index):
            return self._indice(valor)
        if isinstance(valor, dict):
            if not self._novo(valor):
                return 0
            return sys.getsizeof(valor) + sum(self.medir(k, profundidade + 1) + self.medir(v, profundidade + 1)
                                              for k, v in valor.items())
        if isinstance(valor, (list, tuple, set, frozenset)):
            if not self._novo(valor):
                return 0
            return sys.getsizeof(valor) + sum(self.medir(v, profundidade + 1) for v in valor)
        if isinstance(valor, (str, bytes, int, float, bool)) or np.isscalar(valor):
            return self._objeto(valor)
        campos = _campos(valor)
        if campos is not None:
            if not self._novo(valor):
                return 0
            return sys.getsizeof(valor) + sum(self.medir(v, profundidade + 1) for v in campos.values())
        return self._objeto(valor)

    def _indice(self, indice):
        if isinstance(indice, pd.RangeIndex):
            return 0
        return self._vetor(indice.to_numpy())


def _campos(objeto):
    """Os atributos de um objeto do sistema (dataclass, __slots__ ou __dict__), ou None se não for um."""
    if not type(objeto).__module__.startswith("backend."):
        return None
    if hasattr(objeto, "__dict__"):           # inclui atributos postos depois (indice.entregas_cpa)
        return dict(vars(objeto))
    if dataclasses.is_dataclass(objeto) and not isinstance(objeto, type):
        return {f.name: getattr(objeto, f.name, None) for f in dataclasses.fields(objeto)}
    slots = getattr(type(objeto), "__slots__", None)
    return {s: getattr(objeto, s, None) for s in slots} if slots else None


def _linhas(valor):
    return len(valor) if isinstance(valor, (pd.DataFrame, pd.Series, np.ndarray, dict, list)) else None


def por_parte(indice):
    """[{parte, mb, linhas}] do índice, da maior para a menor. Os derivados (tabelas das telas) aparecem um a um."""
    medidor = _Medidor()
    partes = []
    campos = _campos(indice) or {}
    derivados = campos.pop("derivados", {}) or {}
    # As tabelas lidas primeiro, depois as das telas: o que uma tela reaproveita de uma lida (a mesma coluna, os mesmos
    # textos) fica com a lida, e cada tela mostra só o que é dela.
    for nome, valor in campos.items():
        bytes_ = medidor.medir(valor)
        if bytes_:
            partes.append({"parte": nome, "mb": bytes_ / 2**20, "linhas": _linhas(valor)})
    for nome, valor in derivados.items():
        partes.append({"parte": f"telas: {nome}", "mb": medidor.medir(valor) / 2**20, "linhas": _linhas(valor)})
    for parte in partes:
        parte["mb"] = round(parte["mb"], 1)
    return sorted(partes, key=lambda p: -p["mb"])
