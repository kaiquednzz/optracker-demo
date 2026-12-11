"""PONTO ÚNICO de escolha da origem dos dados: Excel (hoje) ou SQL (futuro).

    config.FONTE_DADOS = "excel" -> planilha.py  (as três planilhas das unidades S:, Q:, P:)
    config.FONTE_DADOS = "sql"   -> fonte_sql.py (as consultas de a fonte de dados)

As duas implementações têm as mesmas quatro funções e entregam o mesmo DataFrame (contrato.py).
Quem carrega os dados (`dados.py`) só fala com este arquivo, nunca direto com uma delas.
"""
from backend import config
from backend.services import protecao


def _implementacao():
    from backend.services import retrato
    if retrato.em_uso() is not None:   # partida do host da equipe: a última carga, do Drive (retrato.py)
        from backend.services import fonte_retrato
        return fonte_retrato
    if config.FONTE_DADOS == "sql":
        from backend.services import fonte_sql
        return fonte_sql
    if config.FONTE_DADOS == "excel":
        from backend.services import planilha
        return planilha
    raise ValueError(f"OPTRACKER_FONTE inválida: {config.FONTE_DADOS!r} (use 'excel' ou 'sql').")


def verificar_acesso(nomes):
    """Erro com explicação se a origem não está acessível (unidade desconectada, banco fora do ar)."""
    _implementacao().verificar_acesso(nomes)


def descricao(fonte):
    """Caminho da planilha ou nome da consulta (aparece no status)."""
    return _implementacao().descricao(fonte)


def assinatura_fonte(fonte):
    """Algo que muda quando os dados da fonte mudam (None = não dá para saber)."""
    return _implementacao().assinatura_fonte(fonte)


def carregar_fonte(fonte, usar_cache=True):
    """(DataFrame padronizado, veio_do_cache, assinatura)."""
    return _implementacao().carregar_fonte(fonte, usar_cache=usar_cache)


def tirar_extra(nome):
    """Resultado a mais da última leitura (as entregas, que vêm com o Tráfego), ou None quando a origem não tem."""
    implementacao = _implementacao()
    return implementacao.tirar_extra(nome) if hasattr(implementacao, "tirar_extra") else None


def turno_ao_vivo(dia):
    """Linhas do Produção do dia de produção, ao vivo (DataFrame), ou None quando a origem não é o banco."""
    implementacao = _implementacao()
    if not hasattr(implementacao, "turno_ao_vivo"):
        return None
    with protecao.vaga_no_banco():
        return implementacao.turno_ao_vivo(dia)


def fim_da_carga():
    """Avisa a origem que a carga terminou (a planilha solta a leitura bruta do Produção que guardava)."""
    implementacao = _implementacao()
    if hasattr(implementacao, "descartar_leitura_compartilhada"):
        implementacao.descartar_leitura_compartilhada()
