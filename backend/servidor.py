"""Servidor de produção (cheroot, o servidor do CherryPy: Python puro, funciona no Windows e faz HTTPS).

Substitui o servidor de desenvolvimento do Flask (`app.run` / `make_server`), que não é feito para a rede
inteira usar: o cheroot tem um número fixo de threads (`config.THREADS_SERVIDOR`), põe os pedidos excedentes
numa fila em vez de abrir uma thread por pedido, e conexões paradas (navegador aberto sem fazer nada) não
ocupam thread nenhuma. Medido com 30 pessoas ao mesmo tempo (dados reais): resposta típica de 4 s -> 20 ms
(junto com as respostas guardadas, services/respostas.py).

Sem o cheroot instalado (máquina que ainda não rodou `pip install -r requirements.txt`), sobe o servidor
antigo e avisa, em vez de não abrir.
"""
import logging
import os
import threading
import time

from backend import config

_atual = {"servidor": None}


class _ServidorAntigo:
    """O servidor do Flask com a mesma cara do cheroot (prepare/serve/start/stop)."""

    def __init__(self, app, host, porta, https):
        from werkzeug.serving import make_server
        ssl = (config.CERTIFICADO, config.CHAVE_CERTIFICADO) if https else None
        self._servidor = make_server(host, porta, app, threaded=True, ssl_context=ssl)
        self.bind_addr = self._servidor.server_address

    def prepare(self):
        pass

    def serve(self):
        self._servidor.serve_forever()

    start = serve

    def stop(self):
        self._servidor.shutdown()


def criar(app, host, porta, https=None):
    https = config.USAR_HTTPS if https is None else https
    try:
        from cheroot import wsgi
    except ImportError:
        from backend.registro import log
        log.warning("AVISO: falta o servidor de produção (cheroot). Rode: .venv\\Scripts\\python.exe -m pip install "
                    "-r requirements.txt  -- até lá, o sistema usa o servidor antigo, mais lento com muita gente.")
        return _ServidorAntigo(app, host, porta, https)
    servidor = wsgi.Server((host, porta), app, numthreads=config.THREADS_SERVIDOR, request_queue_size=64,
                           server_name="OPTracker")
    # No Windows o cheroot só percebe um pedido novo numa conexão já aberta (o navegador reaproveita a conexão)
    # na volta seguinte do seu laço, que tem 50 ms: CADA clique esperava ~50 ms à toa (medido em 15/10/2026:
    # tela pronta em 2 ms numa conexão nova e 50-60 ms na conexão reaproveitada). Com 10 ms, a espera cai para
    # alguns milissegundos e o laço parado custa ~100 voltas por segundo (desprezível).
    servidor.expiration_interval = config.INTERVALO_CONEXOES
    if https:
        from cheroot.ssl.builtin import BuiltinSSLAdapter
        servidor.ssl_adapter = BuiltinSSLAdapter(config.CERTIFICADO, config.CHAVE_CERTIFICADO)
    return servidor


def rodar(app, host, porta):
    """Sobe e fica atendendo até Ctrl+C."""
    from backend.registro import log
    from backend.services import equipe, painel, protecao
    ajustes = protecao.ajustar_processo()     # prioridade baixa (e núcleos, se configurado)
    servidor = criar(app, host, porta)
    _atual["servidor"] = servidor
    painel.iniciar_amostrador()               # histórico de 24 h e nomes dos computadores (painel do servidor)
    equipe.iniciar(pedir_encerramento)        # modo equipe: anúncio na rede, batimento no Drive, vigia de 2 hosts
    log.info(f"Servidor em {host}:{porta} ({type(servidor).__module__.split('.')[0]}, "
             f"{config.THREADS_SERVIDOR} threads, prioridade {ajustes['prioridade']}"
             + (f", {ajustes['nucleos']} núcleos" if ajustes["nucleos"] else "")
             + f", até {config.CALCULOS_SIMULTANEOS} cálculos ao mesmo tempo).")
    try:
        servidor.start()
    except KeyboardInterrupt:
        pass
    finally:
        equipe.encerrar()
        servidor.stop()
        log.info("Servidor encerrado.")


def pedir_encerramento(atraso=0.5):
    """Encerra limpo (POST /api/encerrar, do painel do servidor): espera `atraso` para a resposta sair, para de aceitar
    pedidos, deixa os que estão em andamento terminarem (o cheroot espera as threads) e sai do processo. A saída é
    forçada no fim porque as threads de leitura dos dados e do agendador seguram o Python aberto."""
    from backend.registro import log

    def encerrando():
        time.sleep(atraso)
        log.info("Encerramento pedido pelo painel do servidor.")
        servidor = _atual["servidor"]
        try:
            from backend.services import equipe
            equipe.encerrar()                 # o batimento some antes: os colegas veem na hora que este saiu
            if servidor is not None:
                servidor.stop()
        finally:
            log.info("Servidor encerrado.")
            logging.shutdown()
            os._exit(0)

    threading.Thread(target=encerrando, name="encerrar", daemon=True).start()
