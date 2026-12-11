"""Cache local das planilhas já lidas.

Ler um .xlsx grande de uma unidade de rede pode levar bastante tempo. Depois da primeira
leitura guardamos o resultado já padronizado em .cache/ e só lemos a planilha de novo se o
arquivo mudou (data de modificação ou tamanho). Se qualquer coisa der errado aqui, o sistema
simplesmente ignora o cache e lê a planilha normalmente.
"""
import os
import pickle

from backend import config


def assinatura(caminho, aba, linha_cabecalho):
    """Identifica a "versão" do arquivo de origem."""
    info = os.stat(caminho)
    return (str(caminho), info.st_mtime_ns, info.st_size, aba, linha_cabecalho, config.VERSAO_CACHE)


def _arquivo(fonte):
    return config.PASTA_CACHE / f"{fonte}.pkl"


def ler(fonte, sig):
    if not config.USAR_CACHE:
        return None
    try:
        with open(_arquivo(fonte), "rb") as f:
            guardado = pickle.load(f)
        if guardado.get("assinatura") == sig:
            return guardado["dados"]
    except Exception:
        pass
    return None


def gravar(fonte, sig, dados):
    if not config.USAR_CACHE:
        return
    try:
        config.PASTA_CACHE.mkdir(parents=True, exist_ok=True)
        temporario = _arquivo(fonte).with_suffix(".tmp")
        with open(temporario, "wb") as f:
            pickle.dump({"assinatura": sig, "dados": dados}, f, protocol=pickle.HIGHEST_PROTOCOL)
        os.replace(temporario, _arquivo(fonte))
    except Exception:
        pass
