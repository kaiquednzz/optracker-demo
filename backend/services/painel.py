"""O que o painel do servidor (painel.py, para a TI) lê do servidor e não existe em outro lugar.

- Computadores conectados: endereço de quem fez pedido à /api nos últimos `MINUTOS_ATIVO` minutos, com quem entrou
  (login da sessão → nome do cadastro), quantos pedidos a PESSOA fez nesses minutos (as atualizações automáticas da
  tela não contam), a última tela e o nome do computador (DNS reverso, resolvido fora do pedido). Só memória, com teto.
- Histórico de 24 h: um ponto por minuto (processador, memória, computadores, pedidos), só em memória; reiniciar zera.
- Chave do painel: arquivo `<PASTA_USUARIO>/painel.chave`. As rotas do painel exigem a chave E um pedido da própria
  máquina: nenhuma página da rede consegue chamar (a lista de computadores e o Encerrar nunca ficam abertos).
"""
import secrets
import socket
import threading
import time
from collections import deque
from pathlib import Path

from backend import config
from backend.services import metricas, protecao, usuarios

MINUTOS_ATIVO = 5
MAXIMO_DE_ENDERECOS = 5000
PONTOS_DO_HISTORICO = 1440          # 24 h, um por minuto
INTERVALO_AMOSTRA_S = 60
NOME_DO_SERVIDOR = "Este computador (servidor)"
_ROTAS_DO_PAINEL = ("/api/painel/", "/api/encerrar")
_SINAIS = {"/api/ping", "/api/status", "/api/saude", "/api/diagnostico/desempenho"}   # a tela pede sozinha
_ATUALIZA_SOZINHA = "/api/turno"   # Agora na fábrica se recarrega sozinho: repetir a mesma tela não é a pessoa
MOMENTOS_POR_ENDERECO = 1000       # teto da contagem dos últimos minutos (ninguém faz 1.000 pedidos em 5 min)

_trava = threading.Lock()
_vistos = {}                      # endereço -> {"momentos", "ultima_rota", "visto", "logins"}
_nomes = {}                       # endereço -> nome (ou None enquanto resolve / sem nome)
_a_resolver = deque()
_historico = deque(maxlen=PONTOS_DO_HISTORICO)
_amostrador = {"thread": None}
_resolvedor = {"thread": None}


def limpar():
    """Para os testes."""
    with _trava:
        _vistos.clear()
        _nomes.clear()
        _historico.clear()


def _automatico(caminho, ultima_rota):
    return caminho in _SINAIS or (caminho == _ATUALIZA_SOZINHA and ultima_rota == _ATUALIZA_SOZINHA)


def registrar(endereco, caminho, agora=None, login=None):
    """Chamado a cada pedido à /api (app.py), com o login da sessão. Os pedidos do próprio painel não contam."""
    if not endereco or caminho.startswith(_ROTAS_DO_PAINEL):
        return
    agora = time.time() if agora is None else agora
    with _trava:
        visto = _vistos.get(endereco)
        if visto is None:
            if len(_vistos) >= MAXIMO_DE_ENDERECOS:     # esquece quem está parado há mais tempo
                for antigo in sorted(_vistos, key=lambda e: _vistos[e]["visto"])[:len(_vistos) // 10 or 1]:
                    del _vistos[antigo]
            visto = _vistos[endereco] = {"momentos": deque(maxlen=MOMENTOS_POR_ENDERECO), "ultima_rota": None,
                                         "visto": agora, "logins": {}}
            if endereco not in _nomes:
                _nomes[endereco] = None
                _a_resolver.append(endereco)
        if not _automatico(caminho, visto["ultima_rota"]):
            visto["momentos"].append(agora)
        visto["visto"] = agora
        if login:
            visto["logins"][login] = agora
        if caminho not in _SINAIS:
            visto["ultima_rota"] = caminho


def computadores(agora=None, minutos=MINUTOS_ATIVO):
    """Quem pediu algo nos últimos `minutos`, do mais recente ao mais antigo."""
    agora = time.time() if agora is None else agora
    limite = agora - minutos * 60
    with _trava:
        ativos = [(e, {"pedidos": sum(1 for m in v["momentos"] if m >= limite), "ultima_rota": v["ultima_rota"],
                       "visto": v["visto"],
                       "logins": sorted((l for l, t in v["logins"].items() if t >= limite), key=lambda l: -v["logins"][l])})
                  for e, v in _vistos.items() if v["visto"] >= limite]
        nomes = dict(_nomes)
    ativos.sort(key=lambda par: -par[1]["visto"])
    return [{"endereco": e, "nome": NOME_DO_SERVIDOR if e in protecao.ENDERECOS_LOCAIS else nomes.get(e),
             "usuarios": [_quem(l) for l in v["logins"]],
             "pedidos": v["pedidos"], "ultima_rota": v["ultima_rota"], "visto_ha_s": round(agora - v["visto"])}
            for e, v in ativos]


def _quem(login):
    """{login, nome} com o nome do cadastro do OPTracker (o login sozinho se não achar)."""
    try:
        usuario = usuarios.buscar(login)
    except Exception:   # cadastro ilegível: o painel mostra o login, nunca cai
        usuario = None
    return {"login": login, "nome": (usuario.nome if usuario and usuario.nome else login)}


def amostrar(agora=None):
    """Um ponto do histórico (o amostrador chama a cada minuto)."""
    agora = time.time() if agora is None else agora
    minuto = int(agora // 60)
    with metricas._trava:
        pedidos = sum(p for m, p in metricas._por_minuto if m == minuto - 1 or m == minuto)
    ponto = {"t": round(agora), "cpu": metricas.cpu_percentual(), "memoria_mb": metricas.memoria_mb(),
             "computadores": len(computadores(agora)), "pedidos": pedidos}
    with _trava:
        _historico.append(ponto)
    return ponto


def historico():
    with _trava:
        return list(_historico)


def iniciar_amostrador():
    """Threads do histórico e dos nomes dos computadores (servidor.rodar; os testes não ligam)."""
    if _amostrador["thread"] is None:
        def amostrando():
            while True:
                try:
                    amostrar()
                except Exception:   # nunca derruba o servidor por causa do gráfico
                    pass
                time.sleep(INTERVALO_AMOSTRA_S)
        _amostrador["thread"] = threading.Thread(target=amostrando, name="painel-historico", daemon=True)
        _amostrador["thread"].start()
    if _resolvedor["thread"] is None:
        _resolvedor["thread"] = threading.Thread(target=_resolvendo, name="painel-nomes", daemon=True)
        _resolvedor["thread"].start()


def _resolvendo():
    """Nome do computador pelo DNS reverso, fora dos pedidos (pode levar segundos)."""
    while True:
        try:
            endereco = _a_resolver.popleft()
        except IndexError:
            time.sleep(2)
            continue
        try:
            nome = socket.gethostbyaddr(endereco)[0].split(".")[0].upper()
        except (OSError, UnicodeError):
            nome = None
        with _trava:
            _nomes[endereco] = nome
            if len(_nomes) > MAXIMO_DE_ENDERECOS * 2:
                for antigo in [e for e in _nomes if e not in _vistos]:
                    del _nomes[antigo]


def _arquivo_da_chave():
    return Path(config.PASTA_USUARIO) / "painel.chave"


def chave():
    """A chave do painel (criada na primeira vez). Quem lê o arquivo já está na máquina do servidor."""
    arquivo = _arquivo_da_chave()
    try:
        texto = arquivo.read_text(encoding="utf-8").strip()
        if len(texto) >= 32:
            return texto
    except OSError:
        pass
    texto = secrets.token_urlsafe(32)
    arquivo.parent.mkdir(parents=True, exist_ok=True)
    arquivo.write_text(texto, encoding="utf-8")
    return texto


def autorizado(endereco, chave_recebida):
    return endereco in protecao.ENDERECOS_LOCAIS and bool(chave_recebida) and secrets.compare_digest(
        str(chave_recebida), chave())
