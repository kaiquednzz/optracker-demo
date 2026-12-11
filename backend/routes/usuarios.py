"""Administração: usuários, cargos e pedidos de acesso. Todas as rotas exigem a permissão `usuarios` (porteiro)."""
from flask import Blueprint, g, jsonify, request

from backend.routes.sessao import _erro, corpo, indice_ou_none
from backend.services import acesso, cadastro_windows, identidade, usuarios
from backend.services.usuarios import ErroUsuario

bp = Blueprint("usuarios", __name__)


def _quem():
    return (g.get("usuario") or identidade.usuario_atual()).login


@bp.get("/usuarios")
def listar():
    try:
        lista = [u.publico() for u in usuarios.listar()]
    except ErroUsuario as erro:
        return _erro(erro)
    cargos = [{"id": id_, "nome": c["nome"]} for id_, c in acesso.CARGOS_PRONTOS.items()]
    return jsonify({"usuarios": lista, "cargos": cargos})


@bp.post("/usuarios")
def criar():
    dado = corpo()
    try:
        novo = usuarios.criar(dado.get("login"), dado.get("nome"), dado.get("senha"), dado.get("cargo"), _quem(),
                              provisoria=True)
    except ErroUsuario as erro:
        return _erro(erro)
    return jsonify(novo.publico()), 201


@bp.put("/usuarios/<login>")
def alterar(login):
    dado = corpo()
    try:
        alterado = usuarios.atualizar(login, _quem(), nome=dado.get("nome"), cargo=dado.get("cargo"),
                                      ativo=dado.get("ativo"))
    except ErroUsuario as erro:
        return _erro(erro)
    return jsonify(alterado.publico())


@bp.post("/usuarios/<login>/senha")
def redefinir_senha(login):
    try:
        alterado = usuarios.redefinir_senha(login, corpo().get("senha"), _quem())
    except ErroUsuario as erro:
        return _erro(erro)
    return jsonify(alterado.publico())


@bp.get("/pedidos")
def pedidos():
    try:
        aguardando = [u for u in usuarios.listar() if u.situacao == "aguardando"]
    except ErroUsuario as erro:
        return _erro(erro)
    aguardando.sort(key=lambda u: u.criado_em)
    return jsonify({"pedidos": [u.publico() for u in aguardando]})


@bp.post("/pedidos/<login>/aprovar")
def aprovar(login):
    try:
        aprovado = usuarios.aprovar(login, corpo().get("cargo"), _quem(), computador=request.remote_addr)
    except ErroUsuario as erro:
        return _erro(erro)
    return jsonify(aprovado.publico())


@bp.post("/pedidos/<login>/recusar")
def recusar(login):
    try:
        recusado = usuarios.recusar(login, _quem(), computador=request.remote_addr)
    except ErroUsuario as erro:
        return _erro(erro)
    return jsonify(recusado.publico())


@bp.get("/cadastro-windows")
def cadastro():
    indice = indice_ou_none()
    if indice is None:
        return jsonify({"pessoas": [], "disponivel": False})
    return jsonify({"pessoas": cadastro_windows.procurar(indice, request.args.get("q", "")),
                    "disponivel": cadastro_windows.disponivel(indice)})
