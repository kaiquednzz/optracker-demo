"""Registro (log) do servidor: o que aconteceu, quando e com quem, guardado em arquivo.

Arquivo: `<PASTA_USUARIO>/logs/optracker.log` (ou `OPTRACKER_PASTA_LOGS`), trocado a cada `config.LOG_MB` MB;
ficam os `config.LOG_ARQUIVOS` anteriores (optracker.log.1, .2...). O mesmo texto sai no terminal.

O que vai para o registro:
- partida do servidor (endereço, threads, prioridade) e cada leitura dos dados (quanto tempo, quantas OPs, erro);
- cada pedido à API: `GET /api/analise/perdas?periodo=30d 200 23ms 12KB usuario 127.0.0.15`
  (sem /api/ping e /api/status, que são sinais automáticos, a não ser que deem erro ou demorem);
- pedido lento (mais que `config.PEDIDO_LENTO_MS`) como AVISO; erro inesperado com o rastro completo.
"""
import logging
import sys
from logging.handlers import RotatingFileHandler
from pathlib import Path

from backend import config

log = logging.getLogger("optracker")
log.addHandler(logging.NullHandler())   # sem configurar (testes, import solto): não escreve nada
log.propagate = False
ROTAS_SILENCIOSAS = {"/api/ping", "/api/status", "/api/saude"}
_configurado = {"feito": False, "arquivo": None}


def pasta_dos_logs():
    return Path(config.PASTA_LOGS) if config.PASTA_LOGS else Path(config.PASTA_USUARIO) / "logs"


def configurar(arquivo=True):
    """Liga o registro (uma vez). Sem disco gravável, registra só no terminal."""
    if _configurado["feito"]:
        return _configurado["arquivo"]
    _configurado["feito"] = True
    log.setLevel(logging.INFO)
    formato = logging.Formatter("%(asctime)s %(levelname)s %(message)s", "%Y-%m-%d %H:%M:%S")
    if sys.stdout is not None:      # pythonw (modo aplicativo) não tem terminal
        terminal = logging.StreamHandler(sys.stdout)
        terminal.setFormatter(logging.Formatter("%(message)s"))
        log.addHandler(terminal)
    if arquivo:
        try:
            pasta = pasta_dos_logs()
            pasta.mkdir(parents=True, exist_ok=True)
            caminho = pasta / "optracker.log"
            gravador = RotatingFileHandler(caminho, maxBytes=config.LOG_MB * 2**20, backupCount=config.LOG_ARQUIVOS,
                                           encoding="utf-8", delay=True)
            gravador.setFormatter(formato)
            log.addHandler(gravador)
            _configurado["arquivo"] = str(caminho)
        except OSError as exc:
            log.warning(f"Registro só no terminal: não foi possível gravar em {pasta_dos_logs()} ({exc}).")
    return _configurado["arquivo"]


def pedido(metodo, caminho, consulta, status, ms, tamanho, usuario, endereco):
    """Uma linha por pedido à API."""
    lento = ms >= config.PEDIDO_LENTO_MS
    if caminho in ROTAS_SILENCIOSAS and status < 400 and not lento:
        return
    alvo = f"{caminho}?{consulta}" if consulta else caminho
    tempo = f"{ms:.1f}ms" if ms < 10 else f"{ms:.0f}ms"
    texto = (f"{metodo} {alvo} {status} {tempo} {_tamanho(tamanho)} {usuario or '-'} {endereco or '-'}"
             + (" LENTO" if lento else ""))
    if status >= 500 or lento:
        log.warning(texto)
    else:
        log.info(texto)


def _tamanho(n):
    if n is None:
        return "-"
    return f"{n / 1024:.0f}KB" if n >= 1024 else f"{n}B"
