"""Cópia de segurança do estado compartilhado (usuarios.json, regras.json) antes de cada troca.

Só no modo equipe (`config.PASTA_ESTADO`): no Drive, um conflito de sincronização ou um arquivo estragado precisa ter
volta. Guarda as `config.COPIAS_DO_ESTADO` mais novas de cada arquivo em `<estado>/backups`. Nunca levanta erro: a
gravação principal não pode falhar por causa da cópia.
"""
import shutil
from datetime import datetime
from pathlib import Path

from backend import config


def guardar_copia(arquivo):
    if config.PASTA_ESTADO is None:
        return
    arquivo = Path(arquivo)
    try:
        if not arquivo.exists():
            return
        pasta = arquivo.parent / "backups"
        pasta.mkdir(parents=True, exist_ok=True)
        shutil.copy2(arquivo, pasta / f"{arquivo.stem}_{datetime.now():%Y%m%d-%H%M%S-%f}{arquivo.suffix}")
        copias = sorted(pasta.glob(f"{arquivo.stem}_*{arquivo.suffix}"))
        for velha in copias[:-config.COPIAS_DO_ESTADO]:
            velha.unlink(missing_ok=True)
    except OSError:
        from backend.registro import log
        log.warning("Não foi possível guardar a cópia de segurança de %s.", arquivo.name)
