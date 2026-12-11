from flask import Blueprint, jsonify, request

from backend.services import dados, setores, turno
from backend.services.analisador import _planta
from backend.services.maquinas import planta_da_maquina
from backend.services.analises import ErroAnalise

bp = Blueprint("turno", __name__)


@bp.errorhandler(ErroAnalise)
def parametro_invalido(erro):
    return jsonify({"erro": str(erro)}), 400


@bp.get("/turno")
def agora_na_fabrica():
    """Tela "Turno": status de cada máquina e o dia de produção atual (ao vivo com o banco, com cache)."""
    indice = dados.obter_indice()
    planta = request.args.get("planta", "")
    resposta = turno.agora_na_fabrica(indice, planta=planta)
    if not resposta.get("carregando") and not resposta.get("erro"):
        # A tela abre sem login: os setores (nome e máquinas) vêm aqui, no lugar do /api/facetas, que agora exige login.
        resposta = {**resposta, "setores": [{"nome": s["nome"], "maquinas": s["maquinas"]} for s in
                                            setores.lista(indice, planta_da_maquina, _planta(planta))]}
    # 503 + carregando = a 1ª leitura do banco ainda não terminou: a tela tenta de novo sozinha (api.js).
    return jsonify(resposta), 503 if resposta.get("carregando") else 200
