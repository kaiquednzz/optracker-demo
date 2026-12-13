from flask import Blueprint, Response, g, jsonify, request

from backend.services import (analises, atendimento, dados, entregas, exportar, exportar_detalhado, identidade, inicio, oee,
                              paradas, pauta, perdas, perdas_etapa, performance, protecao, regras, respostas, resumo, setup, visuais_dia,
                              tintas)
from backend.services.analises import ErroAnalise, ItemNaoEncontrado

bp = Blueprint("analises", __name__)


@bp.errorhandler(ErroAnalise)
def parametro_invalido(erro):
    return jsonify({"erro": str(erro)}), 400


@bp.errorhandler(ItemNaoEncontrado)
def nao_encontrado(erro):
    return jsonify({"erro": str(erro)}), 404


@bp.get("/analise/painel")
@respostas.guardada
def painel():
    a = request.args
    return jsonify(analises.painel(
        dados.obter_indice(), analises.filtros_de(a),
        ranking_dimensao=a.get("ranking_dimensao", "faca"), ranking_medida=a.get("ranking_medida", "perda_pct"),
        ranking_ordem=a.get("ranking_ordem", "pior"), dispersao_dimensao=a.get("dispersao_dimensao", "maquina"),
        ranking_limite=a.get("ranking_limite", type=int), lista_por=a.get("lista_por", "op"), etapa=a.get("comparar", "")))


@bp.get("/analise/painel/opcoes")
@respostas.guardada
def opcoes_painel():
    return jsonify(analises.opcoes_do_inicio(dados.obter_indice()))


@bp.get("/analise/perdas")
@respostas.guardada
def analise_perdas():
    a = request.args
    return jsonify(perdas.analise(
        dados.obter_indice(), analises.filtros_de(a), motivo=a.get("motivo", ""),
        pareto_medida=a.get("pareto_medida", "perda"), tendencia_agrupar=a.get("tendencia_agrupar", "auto"),
        matriz_dimensao=a.get("matriz_dimensao", "maquina"), ranking_dimensao=a.get("ranking_dimensao", "maquina"),
        ranking_medida=a.get("ranking_medida", "perda"), ranking_ordem=a.get("ranking_ordem", "pior"),
        ranking_limite=a.get("ranking_limite", type=int), motivo_excluir=a.get("motivo_excluir", ""), etapa=a.get("comparar", "")))


@bp.get("/analise/perdas/opcoes")
@respostas.guardada
def opcoes_perdas():
    return jsonify(perdas.opcoes(dados.obter_indice()))


@bp.get("/analise/perdas/etapas")
@respostas.guardada
def analise_perdas_etapas():
    a = request.args
    return jsonify(perdas_etapa.analise(
        dados.obter_indice(), analises.filtros_de(a), etapa=a.get("etapa", ""), codigo=a.get("codigo", ""),
        codigo_excluir=a.get("codigo_excluir", ""), tendencia_agrupar=a.get("tendencia_agrupar", "auto"),
        matriz_dimensao=a.get("matriz_dimensao", "maquina"), ranking_dimensao=a.get("ranking_dimensao", "maquina"),
        ranking_medida=a.get("ranking_medida", "perda"), ranking_ordem=a.get("ranking_ordem", "pior"),
        ranking_limite=a.get("ranking_limite", type=int)))


@bp.get("/analise/perdas/etapas/opcoes")
@respostas.guardada
def opcoes_perdas_etapas():
    return jsonify(perdas_etapa.opcoes(dados.obter_indice()))


@bp.get("/analise/setup")
@respostas.guardada
def analise_setup():
    a = request.args
    return jsonify(setup.analise(
        dados.obter_indice(), analises.filtros_de(a), tipo=a.get("tipo", ""), tipo_excluir=a.get("tipo_excluir", ""),
        turno_producao=a.get("turno_producao", ""), pareto_medida=a.get("pareto_medida", "minutos"),
        tendencia_agrupar=a.get("tendencia_agrupar", "auto"), matriz_dimensao=a.get("matriz_dimensao", "maquina"),
        ranking_dimensao=a.get("ranking_dimensao", "maquina"), ranking_medida=a.get("ranking_medida", "media"),
        ranking_ordem=a.get("ranking_ordem", "pior"), ranking_limite=a.get("ranking_limite", type=int),
        bloco_op=a.get("bloco_op", ""), bloco_maquina=a.get("bloco_maquina", "")))


@bp.get("/analise/setup/opcoes")
@respostas.guardada
def opcoes_setup():
    return jsonify(setup.opcoes(dados.obter_indice()))


@bp.get("/analise/paradas")
@respostas.guardada
def analise_paradas():
    a = request.args
    return jsonify(paradas.analise(
        dados.obter_indice(), analises.filtros_de(a), parada=a.get("parada", ""),
        parada_excluir=a.get("parada_excluir", ""), grupo=a.get("grupo", ""), classe=a.get("classe", ""),
        pareto_medida=a.get("pareto_medida", "minutos"), tendencia_agrupar=a.get("tendencia_agrupar", "auto"),
        matriz_dimensao=a.get("matriz_dimensao", "maquina"), ranking_dimensao=a.get("ranking_dimensao", "maquina"),
        ranking_medida=a.get("ranking_medida", "total"), ranking_ordem=a.get("ranking_ordem", "pior"),
        ranking_limite=a.get("ranking_limite", type=int)))


@bp.get("/analise/paradas/opcoes")
@respostas.guardada
def opcoes_paradas():
    return jsonify(paradas.opcoes(dados.obter_indice()))


@bp.get("/analise/performance")
@respostas.guardada
def analise_performance():
    """Performance: peças boas ÷ velocidade planejada do sistema de produção (RunSpeed) × horas em produção, com os filtros da tela."""
    a = request.args
    return jsonify(performance.analise(
        dados.obter_indice(), analises.filtros_de(a), turma=a.get("turma", ""),
        tendencia_agrupar=a.get("tendencia_agrupar", "auto"), ranking_dimensao=a.get("ranking_dimensao", "maquina"),
        ranking_medida=a.get("ranking_medida", "performance"), ranking_ordem=a.get("ranking_ordem", "pior"),
        ranking_limite=a.get("ranking_limite", type=int), maquina_excluir=a.get("maquina_excluir", "")))


@bp.get("/analise/performance/conta")
@respostas.guardada
def conta_performance():
    """A conta de uma OP numa máquina, passo a passo (página "Como é feita a conta"); sem op/maquina, um exemplo."""
    a = request.args
    return jsonify(performance.conta_do_par(dados.obter_indice(), a.get("op", ""), a.get("maquina", "")))


@bp.get("/regras/previa/performance")
def previa_performance():
    """Prévia das regras da Performance: ?fator_planejado=1,2&maxima=250 (ou o id inteiro, performance.maxima).
    Não salva, não troca o índice e não vai ao banco; não é guardada (os valores propostos mudam a cada tecla)."""
    propostos = {}
    for chave, valor in request.args.items(multi=True):
        nome = chave.removeprefix("performance.")
        if nome not in performance.REGRAS_DE_RECALCULO:
            return jsonify({"erro": f"Parâmetro desconhecido na prévia: {chave}."}), 400
        if nome in propostos:
            return jsonify({"erro": f"Valor repetido na prévia: {nome}."}), 400
        propostos[nome] = valor
    params = performance.parametros()
    if propostos:
        try:
            validados = regras.validar_mudancas("performance", {f"performance.{n}": v for n, v in propostos.items()})
        except regras.ErroRegra as erro:
            return jsonify({"erro": str(erro)}), 400
        params.update({id_.split(".", 1)[1]: v for id_, v in validados.items()})
    return jsonify(performance.previa(dados.obter_indice(), params))


@bp.get("/analise/performance/opcoes")
@respostas.guardada
def opcoes_performance():
    return jsonify(performance.opcoes(dados.obter_indice()))


@bp.get("/analise/oee")
@respostas.guardada
def analise_oee():
    """OEE de uma base (modelo=producao|apontamentos): as bases de OEE, por setor, máquina e turma/turno, no período."""
    a = request.args
    return jsonify(oee.analise(dados.obter_indice(), analises.filtros_de(a), modelo=a.get("modelo", "producao")))


@bp.get("/inicio")
@respostas.guardada
def inicio_oee():
    """Início: o OEE (base de produção) de um setor em horas e onde olhar primeiro (services/inicio.py)."""
    a = request.args
    return jsonify(inicio.analise(dados.obter_indice(), analises.filtros_de(a), setor=a.get("setor_oee", "")))


@bp.get("/analise/entregas")
@respostas.guardada
def analise_entregas():
    a = request.args
    return jsonify(entregas.analise_encerradas(
        dados.obter_indice(), analises.filtros_de(a), tendencia_agrupar=a.get("tendencia_agrupar", "auto"),
        ranking_dimensao=a.get("ranking_dimensao", "cliente"), ranking_medida=a.get("ranking_medida", "media"),
        ranking_ordem=a.get("ranking_ordem", "pior"), ranking_limite=a.get("ranking_limite", type=int)))


@bp.get("/analise/entregas/sem-nf")
@respostas.guardada
def analise_sem_nf():
    a = request.args
    return jsonify(entregas.analise_sem_nf(dados.obter_indice(), analises.filtros_de(a),
                                           ranking_dimensao=a.get("ranking_dimensao", "cliente")))


@bp.get("/analise/atendimento")
@respostas.guardada
def analise_atendimento():
    """Cartão em folha atendido para as OPs (a "Qtde Atendida" do relatório 05 do Apontamentos), com os filtros da tela."""
    a = request.args
    return jsonify(atendimento.analise(
        dados.obter_indice(), analises.filtros_de(a), cartao=a.get("cartao", ""), extra=a.get("extra", ""),
        tendencia_agrupar=a.get("tendencia_agrupar", "auto"), ranking_dimensao=a.get("ranking_dimensao", "faca"),
        ranking_medida=a.get("ranking_medida", "folhas"), ranking_limite=a.get("ranking_limite", type=int)))


@bp.get("/analise/atendimento/opcoes")
@respostas.guardada
def opcoes_atendimento():
    return jsonify(atendimento.opcoes(dados.obter_indice()))


@bp.get("/analise/tintas")
@respostas.guardada
def analise_tintas():
    """Tintas e artes das OPs (na arte e requisitadas), com os filtros da tela."""
    a = request.args
    return jsonify(tintas.analise(dados.obter_indice(), analises.filtros_de(a), tinta=a.get("tinta", ""),
                                  ranking_limite=a.get("ranking_limite", type=int)))


@bp.get("/analise/tintas/opcoes")
@respostas.guardada
def opcoes_tintas():
    return jsonify(tintas.opcoes(dados.obter_indice()))


@bp.post("/exportar.xlsx")
def exportar_xlsx():
    """O que a tela de análise está mostrando (já filtrado), em .xlsx: uma aba por visual e uma com os filtros. Não
    recalcula nada (não usa o cache de respostas: o corpo vem da tela)."""
    try:
        with protecao.vaga_de_calculo():
            conteudo, nome = exportar.planilha(request.get_json(silent=True), getattr(g.get("usuario"), "nome", None))
    except exportar.ErroExportar as erro:
        return jsonify({"erro": str(erro)}), 400
    return Response(conteudo, mimetype="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                    headers={"Content-Disposition": f'attachment; filename="{nome}"', "Cache-Control": "no-store"})


@bp.get("/exportar/detalhado.xlsx")
def exportar_detalhado_xlsx():
    """Todos os dados detalhados da tela (?tela=setup + os filtros dela), lidos do índice em memória (nunca o banco). O
    porteiro já conferiu `exportar`; aqui, a permissão de ver a tela. Sem cache de respostas (o arquivo é grande)."""
    usuario = g.get("usuario") or identidade.usuario_atual()
    if "ver_analises" not in usuario.permissoes():
        return jsonify({"erro": "Seu cargo não pode ver esta tela.", "sem_permissao": True}), 403
    try:
        with protecao.vaga_de_calculo():
            conteudo, nome = exportar_detalhado.planilha(dados.obter_indice(), request.args.get("tela", ""),
                                                         request.args, usuario.nome)
    except exportar.ErroExportar as erro:
        return jsonify({"erro": str(erro)}), 400
    return Response(conteudo, mimetype="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                    headers={"Content-Disposition": f'attachment; filename="{nome}"', "Cache-Control": "no-store"})


@bp.get("/resumo")
@respostas.guardada
def resumo_do_dia():
    """Resumo de um dia de produção (padrão: ontem): números e listas de perdas, setup, paradas e entregas."""
    a = request.args
    return jsonify(resumo.montar(dados.obter_indice(), a.get("dia", ""), a.get("planta", ""), a.get("setor", "")))


@bp.get("/resumo/pauta")
@respostas.guardada
def resumo_pauta():
    """Pauta da reunião diária no Resumo: medidores do OEE, problemas recorrentes, onde olhar, performance por máquina,
    piores OPs e maiores setups do dia (services/pauta.py)."""
    a = request.args
    return jsonify(pauta.montar(dados.obter_indice(), a.get("dia", ""), a.get("planta", ""), a.get("setor", ""),
                                a.get("turno", ""), a.get("maquina", "")))


@bp.get("/resumo/visuais")
@respostas.guardada
def resumo_visuais():
    """Visuais do dia do Resumo: fita, relógio 6h–6h, ponte dos cartuchos e ganho possível (services/visuais_dia.py)."""
    a = request.args
    return jsonify(visuais_dia.montar(dados.obter_indice(), a.get("dia", ""), a.get("planta", ""), a.get("setor", "")))


@bp.get("/analise/ranking")
@respostas.guardada
def ranking():
    a = request.args
    indice = dados.obter_indice()
    f = analises.filtros_de(a)
    linhas = analises.aplicar_filtros(indice, f, analises.resolver_periodo(indice, f))
    return jsonify(analises.ranking(indice, linhas, a.get("dimensao", "faca"), a.get("medida", "perda_pct"),
                                    a.get("ordem", "pior"), a.get("limite", type=int)))


@bp.get("/comparar")
@respostas.guardada
def comparar():
    a = request.args
    return jsonify(analises.comparar(dados.obter_indice(), a.get("tipo", ""), a.get("itens", "").split(","),
                                     a.get("planta", "")))
