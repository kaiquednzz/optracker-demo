"""Fonte de dados EXCEL (a atual): lê as três planilhas das unidades de rede.

É uma das duas implementações de fonte; quem escolhe qual usar é `fontes.py`. A outra, para o
futuro, é `fonte_sql.py`. As duas entregam o mesmo DataFrame (ver `contrato.py`).

O Dados Trafego é um .xls antigo e, por isso, usamos python-calamine para as
três fontes. Isso evita depender do Excel instalado na máquina.
"""
from pathlib import Path

import pandas as pd
from python_calamine import load_workbook

from backend import config
from backend.services import cache
from backend.services.contrato import ErroFonte, padronizar

# Nome antigo mantido para quem já importava daqui (testes e scripts).
_padronizar = padronizar


class ErroPlanilha(ErroFonte):
    pass


def ler_planilha(caminho, aba, linha_cabecalho=0):
    """Lê uma aba Excel usando calamine e devolve um DataFrame bruto."""
    try:
        workbook = load_workbook(caminho)
    except Exception as exc:
        raise ErroPlanilha(f"Não foi possível abrir a planilha:\n{caminho}\n\nDetalhe: {exc}") from exc

    try:
        sheet = workbook.get_sheet_by_name(aba)
    except Exception as exc:
        raise ErroPlanilha(f"A aba '{aba}' não foi encontrada em:\n{caminho}") from exc

    rows = sheet.to_python()
    if len(rows) <= linha_cabecalho:
        raise ErroPlanilha(f"A aba '{aba}' não possui linhas suficientes para o cabeçalho.")

    cabecalho = rows[linha_cabecalho]
    dados = rows[linha_cabecalho + 1:]
    return pd.DataFrame(dados, columns=cabecalho)


def _parametros(fonte):
    if fonte == "trafego":
        return config.DADOS_TRAFEGO, config.ABA_TRAFEGO, config.LINHA_CABECALHO_TRAFEGO
    if fonte in ("producao", "tempos"):   # os tempos (trechos de setup) estão na mesma aba do Produção
        return config.BASE_PRODUCAO, config.ABA_PRODUCAO, config.LINHA_CABECALHO_PRODUCAO
    if fonte == "apontamentos":
        return config.SQL_APONTAMENTOS, config.ABA_APONTAMENTOS, config.LINHA_CABECALHO_APONTAMENTOS
    if fonte == "perdas_etapa":      # só a Base Produção de demonstração tem esta aba
        return config.BASE_PRODUCAO, config.ABA_PERDAS_ETAPA, 0
    if fonte == "materiais":         # idem (arte, tintas e lotes)
        return config.BASE_PRODUCAO, config.ABA_MATERIAIS, 0
    if fonte == "lotes":             # idem (entradas, máquinas e NF de venda dos lotes)
        return config.BASE_PRODUCAO, config.ABA_LOTES, 0
    if fonte == "atendimento":       # idem (cartão atendido para as OPs)
        return config.BASE_PRODUCAO, config.ABA_ATENDIMENTO, 0
    if fonte == "usuarios_windows":  # idem (cadastro de usuários do Windows)
        return config.BASE_PRODUCAO, config.ABA_USUARIOS_WINDOWS, 0
    if fonte == "oee_producao":           # idem (OEE, base Produção: a view agregada)
        return config.BASE_PRODUCAO, config.ABA_OEE_PRODUCAO, 0
    if fonte == "oee_apontamentos":       # só a planilha de apontamentos de demonstração (OEE, base Apontamentos)
        return config.SQL_APONTAMENTOS, config.ABA_OEE_APONTAMENTOS, 0
    raise ValueError(f"Fonte desconhecida: {fonte}")


def verificar_acesso(nomes):
    """Erro claro se alguma planilha não está acessível (unidade de rede desconectada)."""
    faltantes = [f"{nomes[f]}: {_parametros(f)[0]}" for f in nomes if not Path(_parametros(f)[0]).exists()]
    if faltantes:
        raise FileNotFoundError(
            "Não foi possível localizar as planilhas reais.\n\n" + "\n".join(faltantes)
            + "\n\nConfira se as unidades de rede (S:, Q:, P:) estão conectadas."
        )


def descricao(fonte):
    """O que aparece na tela de status como origem dos dados."""
    return _parametros(fonte)[0]


def assinatura_fonte(fonte):
    """Assinatura (data + tamanho) do arquivo atual da fonte; None se não der para ler."""
    caminho, aba, linha = _parametros(fonte)
    try:
        return cache.assinatura(caminho, aba, linha)
    except OSError:
        return None


# A aba do Produção serve a duas fontes (producao e tempos). Ler o arquivo é a parte cara, então a leitura bruta
# do Produção fica guardada aqui até os tempos a usarem (eles são lidos logo depois, na mesma carga).
_bruto_compartilhado = {}
_COMPARTILHAM = {"producao": "tempos"}


def _bruto(fonte, caminho, aba, linha, sig):
    chave = (caminho, aba, linha, sig)
    guardado = _bruto_compartilhado.pop(chave, None)
    if guardado is not None and sig is not None:
        return guardado
    bruto = ler_planilha(caminho, aba, linha)
    if fonte in _COMPARTILHAM and sig is not None:
        _bruto_compartilhado.clear()
        _bruto_compartilhado[chave] = bruto
    return bruto


def descartar_leitura_compartilhada():
    """Solta a leitura bruta guardada (a carga terminou sem os tempos precisarem dela)."""
    _bruto_compartilhado.clear()


def carregar_fonte(fonte, usar_cache=True):
    """Lê a fonte e devolve (DataFrame padronizado, veio_do_cache, assinatura)."""
    caminho, aba, linha = _parametros(fonte)
    sig = assinatura_fonte(fonte)
    if usar_cache and sig is not None:
        guardado = cache.ler(fonte, sig)
        if guardado is not None:
            return guardado, True, sig
    try:
        bruto = _bruto(fonte, caminho, aba, linha, sig)
    except ErroPlanilha as exc:
        if fonte == "perdas_etapa":
            raise ErroPlanilha("As planilhas não têm a etapa de cada perda: só o banco tem o horário de cada "
                               "lançamento (use o sistema ligado ao banco).") from exc
        if fonte == "materiais":
            raise ErroPlanilha("As planilhas não têm a arte, as tintas e os lotes das OPs: só o banco tem "
                               "(use o sistema ligado ao banco).") from exc
        if fonte == "lotes":
            raise ErroPlanilha("As planilhas não têm as entradas, as requisições e as notas dos lotes: só o banco "
                               "tem (use o sistema ligado ao banco).") from exc
        if fonte == "atendimento":
            raise ErroPlanilha("As planilhas não têm o cartão atendido para as OPs: só o banco tem (use o sistema "
                               "ligado ao banco).") from exc
        if fonte == "usuarios_windows":
            raise ErroPlanilha("As planilhas não têm o cadastro de usuários do Windows: só o banco tem (use o "
                               "sistema ligado ao banco).") from exc
        if fonte in ("oee_producao", "oee_apontamentos"):
            raise ErroPlanilha("As planilhas não têm o OEE: só o banco tem as horas e as peças por máquina, turma e "
                               "dia (use o sistema ligado ao banco).") from exc
        raise
    dados = padronizar(bruto, fonte)
    if sig is not None:
        cache.gravar(fonte, sig, dados)
    return dados, False, sig
