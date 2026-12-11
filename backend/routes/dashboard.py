"""Rotas do painel inicial, resumo do dia e agora na fábrica."""

from flask import Blueprint, render_template

from backend.services.dados import OPS
from backend.services.maquinas import agora_na_fabrica
from backend.services.oee import OEE, oee_medio
from backend.services.resumo import resumo_do_dia

bp = Blueprint("dashboard", __name__)


@bp.route("/")
def inicio():
    return render_template(
        "inicio.html",
        abertas=sum(1 for o in OPS if o["status"] == "Aberta"),
        encerradas=sum(1 for o in OPS if o["status"] == "Encerrada"),
        oee_medio=oee_medio(OEE),
        maior_perda=max(OPS, key=lambda o: o["perda_pct"]),
        ops=OPS[:8],
    )


@bp.route("/resumo-do-dia")
def resumo():
    return render_template("resumo.html", **resumo_do_dia())


@bp.route("/agora-na-fabrica")
def fabrica():
    return render_template("fabrica.html", setores=agora_na_fabrica())
