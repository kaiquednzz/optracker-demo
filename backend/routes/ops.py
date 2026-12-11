from flask import Blueprint, Response, g, jsonify, request, send_file

from backend.services import analisador, exportar, protecao, respostas
from backend.services.analises import ErroAnalise

bp = Blueprint("ops", __name__)


@bp.errorhandler(ErroAnalise)
def _parametro_invalido(exc):
    """Período ou data inválidos na lista de OPs: 400 com a mensagem em português."""
    return jsonify({"erro": str(exc)}), 400


def _filtros():
    """Lê da URL os filtros da pesquisa (mesmos nomes usados na tela de resultados)."""
    args = request.args
    return {
        "q": args.get("q", "").strip(),
        "maquina": args.get("maquina", "").strip(),
        "setor": args.get("setor", "").strip(),
        "cliente": args.get("cliente", "").strip(),
        "faca": args.get("faca", "").strip(),
        "situacao": args.get("situacao", "").strip(),
        "status": args.get("status", "").strip(),
        "planta": args.get("planta", "").strip(),
        "material": args.get("material", "").strip(),
        "lote": args.get("lote", "").strip(),
        "periodo": args.get("periodo", "").strip(),
        "periodo_de": args.get("periodo_de", "").strip(),
        "periodo_ate": args.get("periodo_ate", "").strip(),
        "data_tipo": args.get("data_tipo", "").strip(),
        "divergencia": args.get("divergencia", "") in {"1", "true", "sim"},
        "perda_min": args.get("perda_min", default=None, type=float),
        "ordem": args.get("ordem", "").strip(),
        "direcao": args.get("direcao", "").strip(),
    }


@bp.get("/ops/<numero>")
@respostas.guardada
def detalhe_op(numero):
    op = analisador.buscar_op(numero)
    if op is None:
        return jsonify({"erro": f"OP {numero} não encontrada."}), 404
    return jsonify(op)


@bp.get("/ops/<numero>/entregas")
@respostas.guardada
def entregas_op(numero):
    """CPA da OP lançamento a lançamento, lido na carga junto com o Tráfego (não vai ao banco na hora)."""
    entregas = analisador.entregas_op(numero)
    if entregas is None:
        return jsonify({"erro": f"OP {numero} não encontrada."}), 404
    return jsonify(entregas)


@bp.get("/ops/<numero>/arte")
def arte_op(numero):
    """A imagem da arte da OP (a mesma do relatório "Visualização da Arte" do Apontamentos)."""
    caminho, erro = analisador.arte_da_op(numero)
    if caminho is None:
        return jsonify({"erro": erro}), 404
    return send_file(caminho, max_age=3600)


@bp.get("/busca")
@respostas.guardada
def busca():
    pagina = request.args.get("pagina", 1, type=int)
    tamanho = request.args.get("tamanho", None, type=int)
    return jsonify(analisador.buscar(**_filtros(), pagina=pagina, tamanho=tamanho))


@bp.get("/busca.csv")
@respostas.guardada
def busca_csv():
    conteudo = analisador.exportar_csv(**_filtros())
    return Response(conteudo, mimetype="text/csv; charset=utf-8",
                    headers={"Content-Disposition": 'attachment; filename="ops.csv"'})


@bp.get("/busca.xlsx")
def busca_xlsx():
    """A lista de OPs filtrada em .xlsx (as mesmas linhas do CSV), com a aba Filtros."""
    with protecao.vaga_de_calculo():
        cabecalho, linhas = analisador.linhas_da_exportacao(**_filtros())
        filtros = [[chave, valor] for chave, valor in request.args.items() if valor and chave not in ("pagina", "tamanho")]
        conteudo, nome = exportar.planilha(
            {"titulo": "OPs", "arquivo": "ops", "filtros": filtros + [["OPs exportadas", len(linhas)]],
             "abas": [{"nome": "OPs", "cabecalho": cabecalho, "linhas": linhas}]},
            getattr(g.get("usuario"), "nome", None), confiavel=True)
    return Response(conteudo, mimetype="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                    headers={"Content-Disposition": f'attachment; filename="{nome}"', "Cache-Control": "no-store"})


@bp.get("/sugestoes")
@respostas.guardada
def sugestoes():
    return jsonify(analisador.sugestoes(request.args.get("q", ""), request.args.get("planta", "")))


@bp.get("/facetas")
@respostas.guardada
def facetas():
    return jsonify(analisador.facetas(request.args.get("planta", "")))
