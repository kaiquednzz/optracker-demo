from flask import Blueprint, jsonify, request

from backend.services import analisador, dados, respostas

bp = Blueprint("dashboard", __name__)


@bp.get("/dashboard")
@respostas.guardada
def dashboard():
    return jsonify(analisador.resumo_dashboard(request.args.get("planta", "")))


@bp.get("/diagnostico/maquinas")
def diagnostico_maquinas():
    return jsonify(analisador.diagnostico_maquinas())


@bp.get("/diagnostico/colunas")
def diagnostico_colunas():
    return jsonify(analisador.diagnostico_colunas())
