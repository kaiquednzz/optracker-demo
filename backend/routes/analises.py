"""Rotas de análise: OEE e perdas."""

from datetime import date

from flask import Blueprint, render_template

from backend.services.oee import OEE, piores
from backend.services.perdas import ops_maior_perda, ranking_por_motivo

bp = Blueprint("analises", __name__)


@bp.route("/oee")
def oee():
    return render_template(
        "oee.html", linhas=OEE, piores_maquinas=piores(OEE),
        piores_turnos=sorted(OEE, key=lambda l: (l["turno"], l["oee"]))[:3],
        data=date.today(),
    )


@bp.route("/perdas")
def perdas():
    ranking, total = ranking_por_motivo()
    return render_template("perdas.html", ranking=ranking, total=total,
                           ops=ops_maior_perda())
