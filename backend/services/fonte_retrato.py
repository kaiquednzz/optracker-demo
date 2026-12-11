"""Fonte de dados = o retrato da última carga no Drive (retrato.py). A mesma cara de `fonte_sql.py`: `fontes.py` a escolhe
enquanto `retrato.usando(...)` vale (partida do host no modo equipe)."""
from backend.services import retrato
from backend.services.contrato import ErroFonte


def verificar_acesso(nomes):
    if retrato.em_uso() is None:
        raise ErroFonte("O retrato do Drive não está disponível.")


def descricao(fonte):
    manifesto = retrato.em_uso() or {}
    quando = manifesto.get("criado_em_dt")
    return "Retrato do Drive da equipe" + (f" (dados de {quando:%d/%m/%Y %H:%M})" if quando else "")


def assinatura_fonte(fonte):
    return None


def carregar_fonte(fonte, usar_cache=True):
    tabela = retrato.ler(fonte)
    if tabela is None:
        raise ErroFonte("Esta parte não veio no retrato do Drive: entra na próxima leitura do banco.")
    return tabela, False, None


def tirar_extra(nome):
    return retrato.ler(f"extra_{nome}")
