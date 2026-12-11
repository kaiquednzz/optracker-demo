from flask import Blueprint, jsonify, request

from backend import config
from backend.services import dados, identidade, metricas, protecao, regras, respostas, vida
from backend.services.usuarios import ErroUsuario

bp = Blueprint("status", __name__)


def _regras_da_tela():
    """Os limites de exibição do Agora na fábrica (TVs sem sessão também precisam): não são sensíveis."""
    return {"turno_parada_longa_min": regras.valor("telas.turno_parada_longa_min"),
            "turno_recarregar_seg": regras.valor("telas.turno_recarregar_seg")}


@bp.get("/status")
def status():
    """Nunca bloqueia: serve para a tela acompanhar o carregamento e avisar de planilhas novas."""
    situacao = dados.status()
    if config.EXIGIR_LOGIN and not _com_sessao():
        # Sem sessão (telas de entrada e Agora na fábrica): só o necessário para acompanhar a carga. Nada de texto de
        # erro (mensagens do driver, caminhos de rede) nem da lista de fontes.
        com_erro = bool(situacao["erro"])
        return jsonify({"estado": situacao["estado"], "mensagem": "" if com_erro else situacao["mensagem"],
                        "erro": True if com_erro else None, "erro_em": situacao["erro_em"],
                        "atualizado_em": situacao["atualizado_em"], "versao": situacao["versao"],
                        "completando": situacao["completando"], "modo_demo": situacao["modo_demo"],
                        "regras_da_tela": _regras_da_tela()})
    return jsonify({**situacao, "regras_da_tela": _regras_da_tela()})


def _com_sessao():
    try:
        return identidade.usuario_atual() is not None
    except ErroUsuario:
        return False


@bp.post("/recarregar")
def recarregar():
    """Relê as planilhas em segundo plano (os dados antigos continuam valendo até terminar).

    Se já houver uma leitura em andamento, não começa outra. Logo depois de uma leitura que deu certo, o botão fica
    `sistema.atualizacao_manual_min` minutos sem efeito (429 com o horário em que libera; a máquina do servidor não tem limite).
    Para scripts: POST /api/recarregar?aguardar=1 espera terminar antes de responder.
    """
    aguardar = request.args.get("aguardar", "") in {"1", "true", "sim"}
    liberado = None if request.remote_addr in protecao.ENDERECOS_LOCAIS else dados.liberado_para_atualizar()
    if liberado is not None and dados.status()["estado"] not in {"carregando", "recarregando"}:
        return jsonify({"erro": f"Os dados acabaram de ser atualizados. Para não pesar no banco, o botão libera de novo "
                                f"às {liberado:%H:%M}.", "liberado_em": liberado.isoformat(timespec="minutes")}), 429
    iniciado = dados.recarregar_dados(aguardar=aguardar)
    return jsonify({"ok": True, "iniciado": bool(iniciado), **dados.status()}), (200 if aguardar else 202)


@bp.get("/ping")
def ping():
    """Sinal de vida da janela aberta. Também identifica este sistema (usado pelo launcher)."""
    vida.registrar()
    return jsonify({"app": "analisador-ops", "ok": True})


@bp.get("/saude")
def saude():
    """Para o monitoramento da TI: 200 = no ar e com dados; 503 = ainda lendo ou sem dados.

    Não mostra nada dos dados nem das mensagens de erro (podem citar o servidor do banco).
    """
    situacao = dados.status()
    ok = situacao["estado"] in {"pronto", "recarregando"}
    return jsonify({"ok": ok, "estado": situacao["estado"], "atualizado_em": situacao["atualizado_em"],
                    "ultima_falha_em": situacao["erro_em"], "ligado_ha_s": metricas.situacao()["ligado_ha_s"]}),         (200 if ok else 503)


@bp.get("/ajuda/bancos")
def bancos_da_ajuda():
    """Para as Perguntas frequentes dizerem de qual banco vem cada dado: SÓ o nome de cada banco (o DATABASE= da
    conexão), nunca o servidor, o usuário ou o resto da conexão. Fora do modo banco (planilhas, demo) = sem nomes."""
    from backend import config
    conexao = None  # sem banco na demonstração
    no_banco = config.FONTE_DADOS == "sql"
    nomes = {chave: (conexao.nome_do_banco(fonte) if no_banco else None)
             for chave, fonte in (("erp", "trafego"), ("producao", "producao"), ("apontamentos", "apontamentos"))}
    from backend.services import janela, maquinas
    # Os meses dos dados que estão no ar (a regra salva vale na próxima leitura do banco).
    tempos = str(janela.sql_inicio("tempos") or "")
    meses = {"historico": janela.meses(), "tempos": int(tempos) if tempos.isdigit() else None}
    cadastro = maquinas.cadastro()
    # Os valores que as respostas citam e que a tela de regras pode mudar (o texto fixo do FAQ é só o reserva).
    valores = {"producao_minima": regras.valor("rankings.producao_minima"),
               "horas_minimas": regras.valor("performance.horas_minimas"),
               **{nome: regras.valor(f"performance.{nome}")
                  for nome in ("fator_planejado", "trecho_max_h", "maxima", "maquina_max", "maquina_pares_min")},
               "turno_minutos_cache": regras.valor("sistema.turno_minutos_cache"),
               "atualizacao_manual_min": regras.valor("sistema.atualizacao_manual_min"),
               "atualizacao_automatica": regras.valor("sistema.atualizacao_automatica"),
               "horas_sessao": regras.valor("sistema.horas_sessao"),
               "dias_manter_conectado": regras.valor("sistema.dias_manter_conectado"),
               # pares Produção ↔ apontamento e máquinas com planta: os do cadastro dos dados no ar (código + regras)
               "pares": len(cadastro.mapa), "maquinas_com_planta": len(cadastro.planta_da_maquina)}
    return jsonify({"banco": no_banco, "bancos": nomes, "meses": meses, "regras": valores})


def login_sem_https():
    """Login ligado e servidor em HTTP puro: a senha passa sem criptografia na rede (aviso da área técnica)."""
    from backend import config
    return bool(config.EXIGIR_LOGIN and not config.USAR_HTTPS)


@bp.get("/diagnostico/desempenho")
def desempenho():
    """Processador, memória, pedidos, tempos de resposta, filas e respostas guardadas (área técnica e teste de carga).

    ?janela=60: segundos considerados nos tempos de resposta (10 a 3600).
    """
    try:
        janela = min(3600, max(10, int(request.args.get("janela", "60"))))
    except ValueError:
        janela = 60
    return jsonify({**metricas.situacao(janela), "protecao": protecao.situacao(), "respostas": respostas.situacao(),
                    "login_sem_https": login_sem_https()})


@bp.get("/diagnostico/banco")
def acessos_ao_banco():
    """Cada acesso aos bancos desde que o servidor ligou (teste ao vivo, scripts/teste_ao_vivo.py).

    ?depois=N: só os acessos com número maior que N na lista (os totais vêm sempre inteiros). Por conexão: o nome do
    banco (só o DATABASE=, como em /ajuda/bancos) e as consultas que usam cada uma.
    """
    from backend import config
    from backend.services import acessos_banco
    conexao = consultas = None  # sem banco na demonstração
    try:
        depois = max(0, int(request.args.get("depois", "0")))
    except ValueError:
        depois = 0
    no_banco = config.FONTE_DADOS == "sql"
    conexoes = {}
    for chave in ("trafego", "producao", "apontamentos"):
        da_carga = [f.upper() for f in consultas.DADOS if consultas.CONEXAO_DA_FONTE.get(f, f) == chave]
        conexoes[chave] = {"banco": conexao.nome_do_banco(chave) if no_banco else None, "consultas_da_carga": da_carga}
    conexoes["trafego"]["na_hora"] = []
    conexoes["producao"]["na_hora"] = ["TURNO"]
    conexoes["apontamentos"]["na_hora"] = []
    return jsonify({"no_banco": no_banco, "conexoes": conexoes,
                    "atualizacao_automatica": ",".join(regras.valor("sistema.atualizacao_automatica")),
                    "atualizacao_manual_minutos": regras.valor("sistema.atualizacao_manual_min"),
                    "turno_minutos_cache": regras.valor("sistema.turno_minutos_cache"),
                    **acessos_banco.situacao(depois)})


@bp.get("/diagnostico/memoria")
def memoria_por_parte():
    """Quanto cada tabela do índice ocupa (MB), da maior para a menor, e a memória do processo inteiro. Só lê; leva
    alguns segundos com os dados reais (cada objeto é contado uma vez: services/memoria.py)."""
    import time
    from backend.services import memoria
    if dados.status()["estado"] not in {"pronto", "recarregando"}:
        return jsonify({"erro": "Os dados ainda estão carregando."}), 503
    inicio = time.perf_counter()
    partes = memoria.por_parte(dados.obter_indice())
    medido = round(sum(p["mb"] for p in partes), 1)
    processo = metricas.memoria_mb()
    return jsonify({"processo_mb": processo, "indice_mb": medido,
                    "resto_mb": None if processo is None else round(processo - medido, 1),
                    "segundos": round(time.perf_counter() - inicio, 1), "partes": partes})


@bp.post("/diagnostico/limpar-respostas")
def limpar_respostas():
    """Descarta as respostas guardadas: simula o pior momento (logo depois de uma atualização dos dados).

    Usado pelo teste de carga (scripts/teste_de_carga.py --frio). Os números não mudam: só são recalculados.
    """
    respostas.limpar()
    return jsonify({"ok": True, **respostas.situacao()})
