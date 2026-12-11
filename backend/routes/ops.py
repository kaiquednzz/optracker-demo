"""Rotas de consulta de ordens de produção."""

from flask import Blueprint, abort, render_template, request

from backend.services.dados import OPS
from backend.services.materiais import RASTREABILIDADE

bp = Blueprint("ops", __name__)


@bp.route("/ops")
def lista():
    busca = request.args.get("q", "").strip().lower()
    status = request.args.get("status", "")
    resultado = OPS
    if busca:
        resultado = [o for o in resultado if busca in str(o["numero"])
                     or busca in o["cliente"].lower()
                     or busca in o["produto"].lower()
                     or busca in o["maquina"]["nome"].lower()]
    if status:
        resultado = [o for o in resultado if o["status"] == status]
    return render_template("ops.html", ops=resultado, busca=busca, status=status)


@bp.route("/ops/<int:numero>")
def detalhe(numero):
    op = next((o for o in OPS if o["numero"] == numero), None)
    if op is None:
        abort(404)
    eventos = [e for e in RASTREABILIDADE if e["op"] == numero]
    return render_template("op_detalhe.html", op=op, eventos=eventos)
