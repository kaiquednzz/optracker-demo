"""Rotas da tela Rastreabilidade (só chamam services/rastreio.py).

Lote, NF, material, OP, palete e pesquisa dependem só do índice + URL: respostas guardadas por versão dos dados.
Nenhuma vai ao banco (o palete vem da carga do Tráfego, cpa_da_op).
"""
import pandas as pd
from flask import Blueprint, jsonify, request

from backend.services import cpa_da_op, dados, lotes, rastreio, respostas
from backend.services.analises import ErroAnalise
from backend.utils.numeros import normalizar_op

bp = Blueprint("rastreio", __name__)


@bp.errorhandler(ErroAnalise)
def parametro_invalido(erro):
    return jsonify({"erro": str(erro)}), 400


def _catalogo():
    """(índice, resposta de indisponível ou None)."""
    indice = dados.obter_indice()
    if lotes.de_indice(indice) is None:
        return indice, jsonify({"disponivel": False, "indisponivel": lotes.indisponivel(indice)})
    return indice, None


def _pagina(funcao, valor, nao_achou):
    indice, indisponivel = _catalogo()
    if indisponivel is not None:
        return indisponivel
    resultado = funcao(indice, valor)
    if resultado is None:
        return jsonify({"erro": nao_achou}), 404
    return jsonify({"disponivel": True, **resultado})


@bp.get("/rastreio/busca")
@respostas.guardada
def busca():
    indice, indisponivel = _catalogo()
    if indisponivel is not None:
        return indisponivel
    return jsonify({"disponivel": True, **rastreio.buscar(indice, request.args.get("q", ""))})


@bp.get("/rastreio/lote/<valor>")
@respostas.guardada
def lote(valor):
    # item= escolhe o item quando o mesmo número de lote está em mais de um (rastreio.lote).
    return _pagina(lambda indice, v: rastreio.lote(indice, v, request.args.get("item")), valor,
                   f"Lote {valor} não encontrado nos dados lidos do banco.")


@bp.get("/rastreio/nf/<valor>")
@respostas.guardada
def nf(valor):
    return _pagina(rastreio.nf, valor, f"NF {valor} não encontrada nos dados lidos do banco.")


@bp.get("/rastreio/material/<valor>")
@respostas.guardada
def material(valor):
    return _pagina(rastreio.material, valor, f"Material {valor} sem lotes nos dados lidos do banco.")


@bp.get("/rastreio/op/<valor>")
@respostas.guardada
def op(valor):
    return _pagina(rastreio.op, valor, f"OP {valor} não encontrada.")


@bp.get("/rastreio/indicadores")
@respostas.guardada
def indicadores():
    """Topo da tela: cobertura, lotes com perda acima, perda por fornecedor e divergências (planta = OP inteira)."""
    indice, indisponivel = _catalogo()
    if indisponivel is not None:
        return indisponivel
    return jsonify({"disponivel": True, **rastreio.indicadores(indice, request.args.get("planta", ""))})


@bp.get("/rastreio/divergencias/<tipo>")
@respostas.guardada
def divergencias(tipo):
    indice, indisponivel = _catalogo()
    if indisponivel is not None:
        return indisponivel
    resultado = rastreio.divergencias(indice, tipo, request.args.get("planta", ""))
    if resultado is None:
        return jsonify({"erro": f"Divergência desconhecida: {tipo}."}), 404
    return jsonify({"disponivel": True, **resultado})


@bp.get("/rastreio/tintas")
@respostas.guardada
def tintas():
    """Tintas e vernizes da arte das OPs com o status pedido (padrão: abertas). Não depende da fonte "lotes": só da de
    materiais (arte, tintas e requisições)."""
    resultado = rastreio.tintas_das_ops(dados.obter_indice(), request.args.get("status", "abertas") or "abertas")
    if resultado is None:
        return jsonify({"erro": "Status inválido: use abertas, encerradas, canceladas ou sem_status."}), 400
    return jsonify(resultado)


@bp.get("/rastreio/palete/<valor>")
@respostas.guardada
def palete(valor):
    """O lote e a OP de um palete (EPA do palete), lidos na carga com o Tráfego: não vai ao banco. Planilha =
    indisponível."""
    # Só os algarismos 0-9 (isdigit também aceita "²³" e outros dígitos Unicode) e no máximo 15 deles (o palete é
    # comparado como float: acima disso, perderia os últimos algarismos).
    if not (valor.isascii() and valor.isdigit()) or len(valor) > 15:
        return jsonify({"erro": "Palete inválido: use só os números."}), 400
    bruto = cpa_da_op.do_palete(dados.obter_indice(), valor)
    if bruto is None:
        return jsonify({"disponivel": False,
                        "indisponivel": "A busca por palete precisa do banco (as planilhas não têm os paletes)."})
    lancamentos = []
    for r in bruto.itertuples():
        data = pd.to_datetime(r.data, errors="coerce")
        lancamentos.append({"lote": None if pd.isna(r.lote) else str(r.lote).strip(),
                            "item": None if pd.isna(r.item) else str(r.item).strip(),
                            "op": normalizar_op(r.op), "data": None if pd.isna(data) else data.strftime("%Y-%m-%d"),
                            "quantidade": None if pd.isna(r.quantidade) else float(r.quantidade),
                            "unidade": None if pd.isna(r.unidade) else str(r.unidade).strip()})
    return jsonify({"disponivel": True, "palete": valor, "lancamentos": lancamentos})
