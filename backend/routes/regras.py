"""Regras editáveis: o catálogo com os valores (qualquer pessoa logada) e as alterações (por grupo).

O porteiro (app.py) deixa passar quem tem QUALQUER `editar_*`; aqui se confere a permissão do grupo da regra.
"""
from flask import Blueprint, g, jsonify, request

from backend.routes.sessao import corpo
from backend.services import identidade, regras
from backend.services.regras import ErroRegra

bp = Blueprint("regras", __name__)

SEM_PERMISSAO = ({"erro": "Seu cargo não pode editar este grupo de regras.", "sem_permissao": True}, 403)


def _usuario():
    return g.get("usuario") or identidade.usuario_atual()


def _quem():
    usuario = _usuario()
    return f"{usuario.nome} ({usuario.login})"


def _pode_editar(grupo):
    return regras.PERMISSAO_DO_GRUPO.get(grupo) in _usuario().permissoes()


def _regras_do_grupo(grupo):
    return [{**regras.definicao(r), **regras.info(r.id)} for r in regras.catalogo(grupo)]


def _recusa():
    return jsonify(SEM_PERMISSAO[0]), SEM_PERMISSAO[1]


def _regra_ou_404(id_):
    try:
        return regras._regra(id_), None
    except KeyError:
        return None, (jsonify({"erro": "Regra desconhecida."}), 404)


@bp.get("/regras")
def ler():
    grupos = []
    for id_, permissao in regras.PERMISSAO_DO_GRUPO.items():
        if not regras.catalogo(id_):
            continue
        grupos.append({"id": id_, "nome": regras.NOMES_DOS_GRUPOS[id_], "permissao": permissao,
                       "pode_editar": _pode_editar(id_), "regras": _regras_do_grupo(id_)})
    return jsonify({"grupos": grupos})


@bp.get("/regras/historico")
def ver_historico():
    try:
        limite = max(1, min(int(request.args.get("limite", 200)), 1000))
    except ValueError:
        return jsonify({"erro": "Limite inválido."}), 400
    pode = {g_ for g_ in regras.PERMISSAO_DO_GRUPO if _pode_editar(g_)}
    return jsonify({"eventos": regras.historico(request.args.get("id") or None, limite=limite, grupos=pode)})


@bp.put("/regras/<grupo>")
def alterar(grupo):
    if grupo not in regras.PERMISSAO_DO_GRUPO:
        return jsonify({"erro": "Grupo de regras desconhecido."}), 404
    if not _pode_editar(grupo):
        return _recusa()
    dado = corpo()
    try:
        resultado = regras.alterar(grupo, dado.get("mudancas"), dado.get("motivo"), _quem(), request.remote_addr)
    except ErroRegra as erro:
        return jsonify({"erro": str(erro)}), 400
    return jsonify({**resultado, "regras": _regras_do_grupo(grupo)})


def _voltar(id_, funcao):
    regra, erro = _regra_ou_404(id_)
    if erro:
        return erro
    if not _pode_editar(regra.grupo):
        return _recusa()
    try:
        resultado = funcao(id_, corpo().get("motivo"), _quem(), request.remote_addr)
    except ErroRegra as erro:
        return jsonify({"erro": str(erro)}), 400
    return jsonify({**resultado, "regras": _regras_do_grupo(regra.grupo)})


@bp.post("/regras/<id>/padrao")
def padrao(id):
    return _voltar(id, regras.voltar_ao_padrao)


@bp.post("/regras/padrao")
def padrao_do_grupo():
    """Volta várias regras ao padrão de uma vez ({"ids": [...], "motivo"}); cada uma pede a permissão do grupo dela."""
    dado = corpo()
    ids = dado.get("ids")
    if not isinstance(ids, list) or not ids:
        return jsonify({"erro": "Informe as regras a voltar ao padrão."}), 400
    grupos = set()
    for id_ in ids:
        regra, erro = _regra_ou_404(id_) if isinstance(id_, str) else (None, (jsonify({"erro": "Regra desconhecida."}), 404))
        if erro:
            return erro
        if not _pode_editar(regra.grupo):
            return _recusa()
        grupos.add(regra.grupo)
    try:
        resultado = regras.voltar_ao_padrao_do_grupo(ids, dado.get("motivo"), _quem(), request.remote_addr)
    except ErroRegra as erro:
        return jsonify({"erro": str(erro)}), 400
    return jsonify({**resultado, "regras": _regras_do_grupo(next(iter(grupos)))})


@bp.post("/regras/<id>/anterior")
def anterior(id):
    return _voltar(id, regras.voltar_ao_anterior)
