"""Registro de alterações: quem mudou o quê e quando (pedidos de acesso, cargos, senhas, logins com erro).

Arquivo: `alteracoes.jsonl` em `config.PASTA_USUARIO`, uma linha JSON por evento. Nunca guarda senha nem hash.
Uma vez por dia (no primeiro registro do dia) as linhas com mais de 365 dias saem do arquivo.
"""
import json
import os
import threading
from datetime import datetime, timedelta
from pathlib import Path

from backend import config
from backend.registro import log

NOME_ARQUIVO = "alteracoes.jsonl"
DIAS_GUARDADOS = 365
_PROIBIDOS = ("senha", "senha_hash")

_trava = threading.RLock()
_limpo_em = {"chave": None}


def _arquivo():
    """O arquivo em que ESTA máquina grava. No modo equipe (estado no Drive), um por máquina: dois hosts nunca escrevem
    no mesmo arquivo e o Drive não gera conflito."""
    if config.PASTA_ESTADO is not None:
        return config.pasta_estado() / f"alteracoes_{_so_letras(config.maquina())}.jsonl"
    return config.pasta_estado() / NOME_ARQUIVO


def _so_letras(texto):
    return "".join(c if c.isalnum() or c in "-_" else "_" for c in texto)[:40] or "maquina"


def _arquivos_para_ler():
    """Todos os registros: o desta máquina e os das outras que já hospedaram (modo equipe)."""
    if config.PASTA_ESTADO is None:
        return [_arquivo()]
    return sorted(config.pasta_estado().glob("alteracoes*.jsonl"))


def _sem_senha(valor):
    if isinstance(valor, dict):
        return {k: _sem_senha(v) for k, v in valor.items() if k not in _PROIBIDOS}
    return valor


def _podar(arquivo):
    """Reescreve o arquivo sem as linhas com mais de DIAS_GUARDADOS dias. Devolve False se falhou."""
    limite = (datetime.now() - timedelta(days=DIAS_GUARDADOS)).isoformat(timespec="seconds")
    try:
        linhas = arquivo.read_text(encoding="utf-8").splitlines()
    except FileNotFoundError:
        return True
    except OSError as erro:
        log.warning("Registro de alterações: não foi possível ler para limpar (%s).", erro)
        return False
    ficam = []
    for linha in linhas:
        try:
            dado = json.loads(linha)
        except ValueError:
            continue
        if isinstance(dado, dict) and str(dado.get("quando", "")) >= limite:
            ficam.append(linha)
    if len(ficam) == len(linhas):
        return True
    try:
        temporario = arquivo.with_suffix(".tmp")
        temporario.write_text("".join(l + "\n" for l in ficam), encoding="utf-8")
        os.replace(temporario, arquivo)
    except OSError as erro:
        log.warning("Registro de alterações: não foi possível limpar o arquivo (%s).", erro)
        return False
    return True


def registrar(evento, quem, **dados):
    """Acrescenta o evento. Nunca levanta erro: a mudança já foi salva e não pode falhar por causa do registro."""
    try:
        agora = datetime.now()
        linha = {"quando": agora.isoformat(timespec="seconds"), "evento": evento, "quem": str(quem)[:60]}
        linha.update(_sem_senha(dados))
        if "login" in linha:
            linha["login"] = str(linha["login"])[:60]
        with _trava:
            arquivo = _arquivo()
            arquivo.parent.mkdir(parents=True, exist_ok=True)
            chave = (str(arquivo), agora.date().isoformat())
            if _limpo_em["chave"] != chave and _podar(arquivo):
                _limpo_em["chave"] = chave
            with arquivo.open("a", encoding="utf-8") as f:
                f.write(json.dumps(linha, ensure_ascii=False) + "\n")
    except Exception as erro:   # noqa: BLE001 - registro é "o que der"
        log.warning("Registro de alterações: não foi possível gravar %s (%s).", evento, erro)


def listar(limite=500, evento=None):
    """Os eventos mais novos primeiro (`evento`: só deste tipo; o limite conta depois do filtro)."""
    linhas = []
    with _trava:
        for arquivo in _arquivos_para_ler():
            try:
                linhas.extend(arquivo.read_text(encoding="utf-8").splitlines())
            except OSError:
                continue
    eventos = []
    for linha in linhas:
        try:
            dado = json.loads(linha)
        except ValueError:
            continue
        if isinstance(dado, dict) and (evento is None or dado.get("evento") == evento):
            eventos.append(dado)
    # Ordem estável pela data: com um arquivo só, empates ficam na ordem de gravação (o mais novo primeiro).
    eventos.reverse()
    eventos.sort(key=lambda d: str(d.get("quando", "")), reverse=True)
    return eventos[:limite]


def esquecer_cache():
    """Usado nos testes, ao trocar de pasta."""
    with _trava:
        _limpo_em["chave"] = None
