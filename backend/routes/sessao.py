"""Login, sessão e pedido de acesso. Toda a regra está em services/identidade.py e services/usuarios.py."""
from flask import Blueprint, g, jsonify, request

from backend import config
from backend.services import cadastro_windows, dados, identidade, usuarios
from backend.services.usuarios import ErroUsuario

bp = Blueprint("sessao", __name__)


def corpo():
    dado = request.get_json(silent=True)
    return dado if isinstance(dado, dict) else {}


def indice_ou_none():
    """O índice, ou None enquanto os dados carregam (ou se a carga falhou): "não conferido", nunca um erro."""
    try:
        return dados.obter_indice()
    except (dados.DadosCarregando, FileNotFoundError):
        return None


def _sessao(usuario=None):
    """Tudo que a tela precisa saber para decidir entre login, primeiro acesso e o sistema. Nunca levanta erro."""
    erro = None
    try:
        usuario = usuario or identidade.usuario_atual()
    except ErroUsuario as e:
        usuario, erro = None, str(e)
    primeiro = False
    try:
        primeiro = identidade.primeiro_acesso_pendente() and identidade.e_computador_do_servidor(request.remote_addr)
    except ErroUsuario as e:
        erro = erro or str(e)
    indice = indice_ou_none()
    resposta = {
        "logado": usuario is not None,
        "usuario": usuario.publico() if usuario else None,
        "exige_login": config.EXIGIR_LOGIN,
        "primeiro_acesso": primeiro,
        "modo_demo": config.MODO_DEMO,
        "usuarios_demo": list(identidade.USUARIOS_DEMO) if config.MODO_DEMO else [],
        "cadastro_conferido": bool(indice is not None and cadastro_windows.disponivel(indice)),
    }
    if erro:
        resposta["erro"] = erro
    return resposta


def _erro(erro, codigo=400):
    return jsonify({"erro": str(erro)}), codigo


@bp.get("/sessao")
def sessao():
    return jsonify(_sessao())


@bp.post("/login")
def login():
    dado = corpo()
    try:
        usuario = identidade.entrar(dado.get("login"), dado.get("senha"), bool(dado.get("manter")),
                                    request.remote_addr)
    except ErroUsuario as erro:
        return _erro(erro, 401)
    return jsonify(_sessao(usuario))


@bp.post("/logout")
def logout():
    identidade.sair()
    return jsonify(_sessao())


@bp.post("/primeiro-acesso")
def primeiro_acesso():
    dado = corpo()
    try:
        usuario = identidade.criar_primeiro_admin(dado.get("login"), dado.get("nome"), dado.get("senha"),
                                                  request.remote_addr)
    except ErroUsuario as erro:
        return _erro(erro)
    return jsonify(_sessao(usuario))


@bp.get("/pedir-acesso/nome")
def nome_do_pedido():
    """"Você é Fulano?": o nome do login ativo no cadastro do Apontamentos (None se não achar ou se ainda não carregou)."""
    indice = indice_ou_none()
    nome = cadastro_windows.nome_de(indice, request.args.get("login", "")) if indice is not None else None
    return jsonify({"nome": nome})


@bp.post("/pedir-acesso")
def pedir_acesso():
    dado = corpo()
    indice = indice_ou_none()
    nome = cadastro_windows.nome_de(indice, dado.get("login")) if indice is not None else None
    try:
        existente = usuarios.buscar(dado.get("login")) if dado.get("login") else None
        if existente is not None and existente.situacao == "aguardando":
            # Pedido repetido (a 1ª resposta pode ter se perdido): quem decide é o login de sempre, com o bloqueio
            # compartilhado; a senha nunca é comparada aqui.
            try:
                usuario = identidade.entrar(dado.get("login"), dado.get("senha"), False, request.remote_addr)
            except ErroUsuario as erro:
                if "Muitas tentativas" in str(erro):
                    raise
                raise ErroUsuario("Já existe um pedido ou uma conta para este usuário.") from None
            return jsonify(_sessao(usuario))
        usuarios.pedir_acesso(dado.get("login"), dado.get("senha"), nome, computador=request.remote_addr, so_com_admin=config.EXIGIR_LOGIN)
        usuario = identidade.entrar(dado.get("login"), dado.get("senha"), False, request.remote_addr)
    except ErroUsuario as erro:
        return _erro(erro)
    return jsonify(_sessao(usuario))


@bp.post("/minha-senha")
def minha_senha():
    dado = corpo()
    try:
        identidade.trocar_propria_senha(g.get("usuario") or identidade.usuario_atual(), dado.get("atual") or "",
                                        dado.get("nova"), request.remote_addr)
    except ErroUsuario as erro:
        return _erro(erro)
    return jsonify({"ok": True})
