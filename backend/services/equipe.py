"""O host da equipe (modo equipe, `config.PASTA_EQUIPE`): anúncio na rede, batimento no Drive e vigia contra dois hosts.

Roda no PROCESSO DO SERVIDOR (não no painel): fechar o painel não pode fazer os colegas acharem que o host caiu.

- Anúncio: UDP `config.PORTA_DESCOBERTA` (5055) responde `OPTRACKER?` com a identidade (`identidade()`).
- Batimento: `<_sistema>/registro/host_ativo.json` a cada BATIMENTO_S, válido por VALIDADE_S. É só PISTA (o Drive atrasa
  e não trava): quem decide é a rede (`perguntar` + `/api/saude`).
- Vigia: a cada VIGIA_S pergunta na rede; se outro host responde e vence o desempate (`vence`: quem subiu antes, depois o
  menor host_id), este sai. O vencedor nunca sai: dois hosts viram um só, sempre o mesmo.
- Enquanto hospeda, o Windows não suspende sozinho (SetThreadExecutionState; Win+L e desligar a tela continuam).
- Ao sair: apaga o host_ativo.json se ainda for o dele.
Design: docs/superpowers/specs/2026-11-30-optracker-equipe-drive-lan-design.md
"""
import atexit
import getpass
import json
import os
import socket
import threading
import time
import uuid
from datetime import datetime, timedelta
from pathlib import Path

from backend import config
from backend.registro import log

PERGUNTA = b"OPTRACKER?"
BATIMENTO_S = 20
VALIDADE_S = 90
VIGIA_S = 30
ES_CONTINUOUS, ES_SYSTEM_REQUIRED = 0x80000000, 0x00000001

_host_id = uuid.uuid4().hex[:12]
_iniciado_em = datetime.now().isoformat(timespec="milliseconds")
_parar = threading.Event()
_ligado = {"sim": False}


def host_id():
    return _host_id


def meu_ip():
    """O IP desta máquina na rede (o da interface que leva para fora; nada é enviado)."""
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
            s.connect(("10.255.255.255", 1))
            return s.getsockname()[0]
    except OSError:
        return "127.0.0.1"


def identidade():
    from backend.services import dados, painel
    try:
        estado = dados.status()["estado"]
    except Exception:   # noqa: BLE001
        estado = "inicial"
    return {"app": "optracker", "host_id": _host_id, "ip": meu_ip(), "porta": config.PORTA, "estado": estado,
            "versao": os.environ.get("OPTRACKER_VERSAO", "dev"), "maquina": config.maquina(),
            "iniciado_por": os.environ.get("OPTRACKER_INICIADO_POR") or getpass.getuser(),
            "iniciado_em": _iniciado_em, "usuarios_ativos": len(painel.computadores())}


def _chave(item):
    return (str(item.get("iniciado_em") or item.get("pedido_em") or ""), str(item.get("host_id") or ""))


def vence(a, b):
    """`a` fica e `b` sai: quem subiu (ou pediu para subir) antes; empate = o menor host_id."""
    return _chave(a) < _chave(b)


# ------------------------------------------------------------------ rede


def perguntar(porta=None, espera=0.3, endereco="<broadcast>"):
    """Quem responde OPTRACKER? na rede (lista de dicionários, cada um com `ip_de_quem_respondeu`)."""
    porta = porta or config.PORTA_DESCOBERTA
    respostas = []
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
            s.setsockopt(socket.SOL_SOCKET, socket.SO_BROADCAST, 1)
            s.settimeout(0.05)
            s.sendto(PERGUNTA, (endereco, porta))
            fim = time.monotonic() + espera
            while time.monotonic() < fim:
                try:
                    bruto, (ip, _) = s.recvfrom(4096)
                except socket.timeout:
                    continue
                try:
                    dado = json.loads(bruto.decode("utf-8"))
                except ValueError:
                    continue
                if isinstance(dado, dict) and dado.get("app") == "optracker":
                    dado["ip_de_quem_respondeu"] = ip
                    respostas.append(dado)
    except OSError as exc:
        log.debug(f"Descoberta: não foi possível perguntar na rede ({exc}).")
    return respostas


def responder(porta=None, quem=identidade, parar=_parar, pronto=None):
    """Responde OPTRACKER? até `parar`. Porta já ocupada = outro OPTracker nesta máquina: não responde."""
    porta = porta or config.PORTA_DESCOBERTA
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
        try:
            s.bind(("", porta))
        except OSError as exc:
            log.warning(f"Descoberta: a porta UDP {porta} está ocupada ({exc}); os colegas acham o host pelo Drive.")
            return
        s.settimeout(0.5)
        if pronto:
            pronto.set()
        while not parar.is_set():
            try:
                bruto, origem = s.recvfrom(256)
            except socket.timeout:
                continue
            except OSError:
                continue
            if bruto.strip() == PERGUNTA:
                try:
                    s.sendto(json.dumps(quem(), ensure_ascii=False).encode("utf-8"), origem)
                except OSError:
                    pass


# ------------------------------------------------------------------ Drive


def _arquivo_do_host(pasta=None):
    return Path(pasta or config.PASTA_EQUIPE) / "registro" / "host_ativo.json"


def bater(agora=None, quem=identidade):
    """Grava o batimento (troca inteira do arquivo)."""
    agora = agora or datetime.now()
    dado = dict(quem(), batido_em=agora.isoformat(timespec="seconds"),
                validade_ate=(agora + timedelta(seconds=VALIDADE_S)).isoformat(timespec="seconds"))
    arquivo = _arquivo_do_host()
    arquivo.parent.mkdir(parents=True, exist_ok=True)
    temporario = arquivo.with_name(f"host_ativo.{_host_id}.tmp")
    temporario.write_text(json.dumps(dado, ensure_ascii=False), encoding="utf-8")
    os.replace(temporario, arquivo)


def ler_host_ativo(pasta=None, agora=None):
    """O host do batimento, se ainda estiver dentro da validade (só pista: confirme com /api/saude)."""
    try:
        dado = json.loads(_arquivo_do_host(pasta).read_text(encoding="utf-8"))
        if datetime.fromisoformat(dado["validade_ate"]) >= (agora or datetime.now()):
            return dado
    except (OSError, ValueError, KeyError, TypeError):
        pass
    return None


def _apagar_batimento():
    try:
        arquivo = _arquivo_do_host()
        if json.loads(arquivo.read_text(encoding="utf-8")).get("host_id") == _host_id:
            arquivo.unlink()
    except (OSError, ValueError, TypeError):
        pass


# ------------------------------------------------------------------ ciclo


def _sem_suspender(ligar):
    if os.name != "nt":
        return
    try:
        import ctypes
        ctypes.windll.kernel32.SetThreadExecutionState(ES_CONTINUOUS | (ES_SYSTEM_REQUIRED if ligar else 0))
    except Exception:   # noqa: BLE001
        pass


def vigiar_uma_vez(sair, quem=identidade, perguntar=perguntar):
    """Se outro host vence o desempate, chama `sair` e devolve True."""
    eu = quem()
    for outro in perguntar():
        if outro.get("host_id") != eu["host_id"] and outro.get("estado") != "subindo" and vence(outro, eu):
            log.warning(f"Outro OPTracker já está no ar para a equipe ({outro.get('maquina') or outro.get('ip')}, "
                        f"desde {outro.get('iniciado_em')}): este sai para não ler o banco em dobro.")
            sair()
            return True
    return False


def _laco(sair):
    _sem_suspender(True)     # vale para esta thread, que dura enquanto o servidor hospeda
    proximo_vigia = time.monotonic() + 5
    while not _parar.is_set():
        try:
            bater()
        except OSError as exc:
            log.warning(f"Batimento no Drive falhou ({exc}); os colegas ainda acham o host pela rede.")
        if time.monotonic() >= proximo_vigia:
            proximo_vigia = time.monotonic() + VIGIA_S
            try:
                if vigiar_uma_vez(sair):
                    break
            except Exception as exc:   # noqa: BLE001
                log.warning(f"Vigia da equipe: {exc}")
        _parar.wait(min(BATIMENTO_S, max(1.0, proximo_vigia - time.monotonic())))
    _sem_suspender(False)


def iniciar(sair):
    """Liga anúncio, batimento e vigia (só no modo equipe). `sair` = encerrar este servidor."""
    if config.PASTA_EQUIPE is None or _ligado["sim"]:
        return False
    _ligado["sim"] = True
    _parar.clear()
    threading.Thread(target=responder, name="equipe-anuncio", daemon=True).start()
    threading.Thread(target=_laco, args=(sair,), name="equipe-batimento", daemon=True).start()
    atexit.register(encerrar)
    log.info(f"Modo equipe: hospedando para a equipe (host {_host_id}, {meu_ip()}:{config.PORTA}).")
    return True


def encerrar():
    """Handoff limpo: o batimento some ANTES de o servidor parar (os colegas não esperam a validade vencer)."""
    if not _ligado["sim"]:
        return
    _ligado["sim"] = False
    _parar.set()
    _apagar_batimento()
