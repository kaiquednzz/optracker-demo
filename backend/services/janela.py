"""Quanto histórico o banco lê: a data inicial ("?") de cada consulta, a partir dos meses de histórico.

Os meses vêm da regra `sistema.meses_de_historico` (tela de regras, só o administrador; padrão = config.MESES_DE_HISTORICO,
a decisão de 2026-10-21 "o optracker precisa ser leve"). Vale na PRÓXIMA leitura do banco: cada carga tira uma foto dos
meses no começo (`aplicar_regras`) e todas as consultas dela usam a mesma (`usando`, também nas consultas que rodam em
paralelo); a foto é publicada com o índice (`publicar`), para as telas dizerem a janela dos dados que estão no ar.
Uma carga nunca mistura duas janelas.

A conta é a mesma do config.py (que continua montando `config.SQL_INICIO` com os meses do config, para quem já lia):
número = os últimos N meses; setup, paradas, performance e OEE, no máximo 3; a variável OPTRACKER_SQL_INICIO_<FONTE> de
cada fonte continua mandando nela. Este módulo não importa `regras` no topo (regras -> config; nada de volta).
"""
import os

from backend import config
from backend.utils.vigente import Vigente

_vigente = Vigente(None)    # None = nenhuma carga ainda: vale a regra de agora


def meses_da_regra():
    """Os meses que a regra manda agora (o padrão do config se o registro de regras não estiver disponível)."""
    try:
        from backend.services import regras
        return int(regras.valor("sistema.meses_de_historico"))
    except Exception:   # noqa: BLE001 - a leitura do banco nunca cai por causa das regras
        return config.MESES_DE_HISTORICO


def aplicar_regras():
    """A foto dos meses para uma carga (não publica)."""
    return meses_da_regra()


def usando(foto):
    return _vigente.usando(foto)


def publicar(foto):
    _vigente.publicar(foto)


def meses():
    """Os meses que valem aqui: os da carga em andamento (na thread dela), os dos dados no ar ou, antes da 1ª carga, os
    da regra."""
    m = _vigente.atual()
    return m if m is not None else meses_da_regra()


def calcular(meses_):
    """{fonte: data inicial} com `meses_` de histórico, com a MESMA conta do config.py (SQL_INICIO)."""
    ambiente = os.environ.get
    j = {"producao": ambiente("OPTRACKER_SQL_INICIO_PRODUCAO", str(meses_)),
         "apontamentos": ambiente("OPTRACKER_SQL_INICIO_APONTAMENTOS", str(meses_))}
    j["tempos"] = ambiente("OPTRACKER_SQL_INICIO_TEMPOS", str(min(3, meses_)))
    j["perdas_etapa"] = ambiente("OPTRACKER_SQL_INICIO_PERDAS_ETAPA", j["producao"])
    j["materiais"] = ambiente("OPTRACKER_SQL_INICIO_MATERIAIS", j["producao"])
    j["entregas"] = ambiente("OPTRACKER_SQL_INICIO_ENTREGAS", j["producao"])
    j["lotes"] = ambiente("OPTRACKER_SQL_INICIO_LOTES", j["materiais"])
    j["atendimento"] = ambiente("OPTRACKER_SQL_INICIO_ATENDIMENTO", j["materiais"])
    j["oee"] = ambiente("OPTRACKER_SQL_INICIO_OEE", str(min(3, meses_)))
    return j


def sql_inicio(chave):
    """A data inicial da fonte `chave` ("6" = últimos 6 meses, ou AAAA-MM-DD), ou None se a fonte não tem data.

    Com os meses do config (o padrão), é o próprio config.SQL_INICIO, igual ao de antes das regras (e o que um teste ou
    o script de comparação puser nele continua valendo)."""
    m = meses()
    if m == config.MESES_DE_HISTORICO:
        return config.SQL_INICIO.get(chave)
    return calcular(m).get(chave)
