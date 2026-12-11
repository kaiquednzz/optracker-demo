"""Colunas inteiras -> listas prontas para o JSON (as listas detalhadas das telas: até 2.000 linhas).

Formatar coluna por coluna é várias vezes mais rápido do que linha por linha (itertuples + uma função por
célula), e as listas eram de 25 a 40% do tempo das telas de análise. Os valores saem IGUAIS aos das funções
por valor que elas substituem (`_texto`, `_quando`, `_min`... de cada tela); vazio = None.
"""
import numpy as np


def textos(serie):
    """Como `_texto`: None no vazio, o texto (str) no resto."""
    vazios = serie.isna().tolist()
    return [None if vazio else (v if v.__class__ is str else str(v))
            for v, vazio in zip(serie.to_numpy(dtype=object), vazios)]


def _datas(serie, unidade):
    # O numpy escreve as datas em C (o strftime do pandas vai uma a uma): "2026-10-14T06:30" / "NaT".
    textos = np.datetime_as_string(serie.to_numpy(dtype=f"datetime64[{unidade}]"), unit=unidade).tolist()
    return [None if t == "NaT" else t for t in textos]


def quando(serie):
    """Como `_quando`: data e hora até os minutos ("2026-10-14T06:30")."""
    return _datas(serie, "m")


def dias(serie):
    """A data ("2026-10-14")."""
    return _datas(serie, "D")


def arredondados(serie, casas=1):
    """Como `_min`: número com `casas` decimais."""
    vazios = serie.isna().tolist()
    return [None if vazio else round(float(v), casas) for v, vazio in zip(serie.tolist(), vazios)]


def com(funcao, serie):
    """`funcao` aplicada a cada valor (as regras de peças, sim/não...)."""
    return [funcao(v) for v in serie.tolist()]


def linhas(colunas):
    """{"nome": lista, ...} -> [{"nome": valor, ...}, ...] (as listas têm o mesmo tamanho)."""
    nomes = list(colunas)
    return [dict(zip(nomes, valores)) for valores in zip(*colunas.values())]
