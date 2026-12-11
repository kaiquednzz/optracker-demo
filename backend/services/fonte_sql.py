"""Fonte SQL removida no clone de demonstração.

O sistema real lê o banco da empresa; aqui só existem as planilhas
sintéticas de data/demo (ver fontes.py). Este módulo mantém a mesma
interface para o restante do código não mudar.
"""


def data_inicial(_fonte):
    return None


def carregar(*_a, **_k):
    raise RuntimeError("Fonte SQL indisponível na demonstração: use as planilhas sintéticas.")
