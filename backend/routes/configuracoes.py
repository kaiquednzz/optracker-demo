from flask import Blueprint, g, jsonify, request

from backend.services import configuracao, identidade
from backend.services.configuracao import ErroConfiguracao

bp = Blueprint("configuracoes", __name__)


def _quem():
    """Quem alterou, para o histórico: "Nome (login)" (sem login, o usuário local)."""
    usuario = g.get("usuario") or identidade.usuario_atual()
    return f"{usuario.nome} ({usuario.login})"


def _resposta(c):
    return {
        "valores": c.valores(),
        "padroes": configuracao.padroes(),
        "limites": configuracao.limites(),
        "historico": list(c.historico),
    }


# Salvar passa pelo registro de regras (services/regras.py), que descarta as respostas guardadas: as configurações são
# lidas a cada cálculo de tela e nenhuma parte do índice depende delas, então não há o que refazer nos dados.

@bp.get("/configuracoes")
def ler():
    return jsonify(_resposta(configuracao.com_historico()))


@bp.put("/configuracoes")
def gravar():
    novos = request.get_json(silent=True)
    if not isinstance(novos, dict):
        return jsonify({"erro": "Envie as configurações em JSON."}), 400
    try:
        c = configuracao.salvar(novos, _quem(), request.remote_addr)
    except ErroConfiguracao as erro:
        return jsonify({"erro": str(erro)}), 400
    return jsonify(_resposta(c))


@bp.post("/configuracoes/restaurar")
def restaurar():
    return jsonify(_resposta(configuracao.restaurar(_quem(), request.remote_addr)))
