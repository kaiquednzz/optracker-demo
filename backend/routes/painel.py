"""Rotas do painel do servidor (painel.py). Só a própria máquina e com a chave de `<PASTA_USUARIO>/painel.chave`."""
import os
from pathlib import Path

from flask import Blueprint, abort, jsonify, request

from backend import config
from backend.services import dados, metricas, painel, protecao, respostas

bp = Blueprint("painel", __name__)


@bp.before_request
def so_o_painel():
    if not painel.autorizado(request.remote_addr, request.headers.get("X-Painel-Chave")):
        abort(403)


@bp.get("/painel/estado")
def estado():
    """Tudo o que o topo e a Visão geral mostram, num pedido só (o painel pergunta a cada poucos segundos)."""
    return jsonify({"app": "optracker", "pid": os.getpid(), "porta": config.PORTA, "host": config.HOST,
                    "demo": config.MODO_DEMO, "supervisionado": os.environ.get("OPTRACKER_SUPERVISIONADO") == "1",
                    "computadores": len(painel.computadores()), "dados": dados.status(),
                    "desempenho": metricas.situacao(), "protecao": protecao.situacao(),
                    "respostas": respostas.situacao()})


@bp.get("/painel/computadores")
def computadores():
    return jsonify({"minutos": painel.MINUTOS_ATIVO, "computadores": painel.computadores()})


@bp.get("/painel/historico")
def historico():
    return jsonify({"intervalo_s": painel.INTERVALO_AMOSTRA_S, "pontos": painel.historico()})


@bp.get("/painel/checagem")
def checagem():
    """O que só o servidor sabe conferir: a conexão com cada banco e a pasta das artes (com as variáveis dele)."""
    itens = []
    if config.FONTE_DADOS == "sql":
        conexao = None  # sem banco na demonstração
        testadas = {}
        for fonte, nome in (("trafego", "Banco do ERP (Tráfego)"), ("producao", "Banco do sistema de produção"),
                            ("apontamentos", "Banco dos apontamentos (Apontamentos)")):
            texto = conexao.string_de_conexao(fonte)
            if not texto:
                itens.append({"nome": nome, "ok": False, "detalhe": "Sem conexão configurada.",
                              "resolver": "Conferir o .local\\conexao_sql.bat."})
                continue
            if texto not in testadas:
                try:
                    conexao.testar(fonte)
                    testadas[texto] = None
                except Exception as exc:   # a mensagem pode citar o servidor: só a 1ª linha, e só nesta máquina
                    testadas[texto] = str(exc).splitlines()[0][:200] if str(exc) else type(exc).__name__
            erro = testadas[texto]
            itens.append({"nome": nome, "ok": erro is None, "detalhe": "Conectou." if erro is None else erro,
                          "resolver": None if erro is None else "Conferir a rede, o usuário do banco e o "
                                                                ".local\\conexao_sql.bat."})
    else:
        itens.append({"nome": "Bancos", "ok": None, "detalhe": "Este servidor lê as planilhas "
                      + ("de demonstração." if config.MODO_DEMO else "(sem banco)."), "resolver": None})
    pasta = Path(config.PASTA_ARTES)
    try:
        existe = pasta.is_dir()
    except OSError:
        existe = False
    itens.append({"nome": "Pasta das artes", "ok": existe, "detalhe": str(pasta),
                  "resolver": None if existe else "Sem a pasta, o botão Ver arte fica indisponível. Na partida da "
                  "máquina as unidades mapeadas (S:) não existem: use o caminho de rede em OPTRACKER_PASTA_ARTES."})
    return jsonify({"itens": itens})


@bp.post("/encerrar")
def encerrar():
    """Encerra o servidor limpo: termina os pedidos em andamento e sai (o painel já gravou o aviso de parar)."""
    from backend import servidor
    servidor.pedir_encerramento()
    return jsonify({"ok": True, "mensagem": "Encerrando..."}), 202
