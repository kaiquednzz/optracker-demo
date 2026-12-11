"""Rota de rastreabilidade de materiais."""

from flask import Blueprint, render_template, request

from backend.services.materiais import RASTREABILIDADE

bp = Blueprint("rastreio", __name__)


@bp.route("/rastreabilidade")
def rastreabilidade():
    busca = request.args.get("q", "").strip()
    eventos = RASTREABILIDADE
    if busca:
        eventos = [e for e in eventos if busca in str(e["op"])
                   or busca.lower() in e["material"].lower()]
    return render_template("rastreabilidade.html", eventos=eventos[:40], busca=busca)
