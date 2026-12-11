"""Ponto de entrada do OPTracker."""
import os
import secrets
import time
from datetime import timedelta
from pathlib import Path

from flask import Flask, g, jsonify, render_template, request, send_file, session, send_from_directory
from werkzeug.exceptions import HTTPException, RequestEntityTooLarge

from backend import config, registro, servidor
from backend.registro import log
from backend.routes import (analises, configuracoes, dashboard, ops, painel as rotas_painel, rastreio, regras as rotas_regras,
                            sessao, status, turno, usuarios as rotas_usuarios)
from backend.services import acesso, dados, identidade, materiais, metricas, painel, protecao, respostas, usuarios
from backend.services.contrato import ErroFonte
from backend.services.usuarios import ErroUsuario


def _chave_secreta():
    """Chave que assina o cookie de sessão. Fica num arquivo para o login sobreviver a reinícios.

    Em vários servidores (ou na Vercel), defina OPTRACKER_CHAVE_SECRETA igual em todos.
    """
    if os.environ.get("OPTRACKER_CHAVE_SECRETA"):
        return os.environ["OPTRACKER_CHAVE_SECRETA"]
    if config.MODO_DEMO:
        # Demo (dados de mentira, usuários demo/demo): chave fixa, para a sessão valer em todas as
        # instâncias da Vercel, que não compartilham disco. Nunca vale para o sistema real.
        return "optracker-demo-sessao"
    arquivo = config.pasta_estado() / "chave_sessao.txt"   # modo equipe: a mesma em qualquer host (sessões sobrevivem)
    try:
        return arquivo.read_text(encoding="utf-8").strip() or 1 / 0
    except (OSError, ZeroDivisionError):
        chave = secrets.token_hex(32)
        try:
            arquivo.parent.mkdir(parents=True, exist_ok=True)
            arquivo.write_text(chave, encoding="utf-8")
        except OSError:
            pass   # sem disco gravável: vale só enquanto o servidor estiver de pé
        return chave


def criar_app():
    frontend = config.RAIZ_PROJETO / "frontend"
    app = Flask(__name__, template_folder=str(frontend / "templates"), static_folder=str(frontend / "static"), static_url_path="/static")
    app.json.ensure_ascii = False
    # Antes de ler a chave: se o usuarios.json é do login antigo, ele e a chave velha saem juntos.
    apagados = usuarios.apagar_arquivos_antigos()
    if apagados:
        log.warning("Arquivos do login antigo apagados: %s", ", ".join(apagados))
    app.secret_key = _chave_secreta()
    # O cookie vale o MÁXIMO que a regra `sistema.dias_manter_conectado` aceita (30 dias): assim mudar a regra nunca
    # exige reiniciar; o prazo de cada sessão está em session["ate"] (lido da regra ao entrar).
    app.config.update(PERMANENT_SESSION_LIFETIME=timedelta(days=30),
                      SESSION_COOKIE_HTTPONLY=True, SESSION_COOKIE_SAMESITE="Lax",
                      SESSION_COOKIE_SECURE=config.USAR_HTTPS)
    # Corpo de pedido maior que isto nem é lido (413): sem limite, um POST gigante iria inteiro para a memória.
    app.config["MAX_CONTENT_LENGTH"] = config.CORPO_MAXIMO_MB * 2**20
    app.register_blueprint(sessao.bp, url_prefix="/api")
    app.register_blueprint(rotas_usuarios.bp, url_prefix="/api")
    app.register_blueprint(dashboard.bp, url_prefix="/api")
    app.register_blueprint(ops.bp, url_prefix="/api")
    app.register_blueprint(status.bp, url_prefix="/api")
    app.register_blueprint(configuracoes.bp, url_prefix="/api")
    app.register_blueprint(rotas_regras.bp, url_prefix="/api")
    app.register_blueprint(analises.bp, url_prefix="/api")
    app.register_blueprint(turno.bp, url_prefix="/api")
    app.register_blueprint(rastreio.bp, url_prefix="/api")
    app.register_blueprint(rotas_painel.bp, url_prefix="/api")   # painel do servidor: só local e com chave

    @app.before_request
    def medir_e_limitar():
        """Começa a contar o tempo do pedido e aplica o limite por pessoa (services/protecao.py)."""
        if not request.path.startswith("/api/") or request.path.startswith("/api/painel/"):
            return None   # o painel do servidor pergunta a cada poucos segundos: fora do registro e das métricas
        painel.registrar(request.remote_addr, request.path, login=session.get("login"))   # computadores conectados (painel do servidor)
        g.inicio = time.perf_counter()
        metricas.inicio_de_pedido()
        if not protecao.permitir(request.remote_addr):
            metricas.contar("limitado")
            espera = protecao.segundos_para_ficha()
            return (jsonify({"erro": "Muitos pedidos seguidos deste computador. Tentando de novo em instantes...",
                             "ocupado": True, "tentar_em": espera}), 429, {"Retry-After": str(espera)})
        return None

    @app.before_request
    def porteiro():
        """Aplica o mapa de permissões (services/acesso.py) a toda rota da /api e das /artes, ANTES da rota.

        Fica depois de medir_e_limitar: o limite por computador e as métricas valem também para quem é barrado.
        Como a checagem é feita aqui, uma resposta guardada (respostas.guardada) nunca chega a quem não pode ver.
        """
        regra = request.url_rule
        if regra is None or not (regra.rule.startswith("/api/") or regra.rule.startswith("/artes/")):
            return None   # rota que não existe (404 normal), a página e os arquivos estáticos
        exigida = acesso.exigencia(regra.rule)
        if exigida is None:
            log.error("Rota sem classificação em services/acesso.py: %s (negada)", regra.rule)
            return jsonify({"erro": "Seu cargo não tem acesso a esta parte do sistema.", "sem_permissao": True}), 403
        if exigida == acesso.LIVRE:
            return None
        try:
            usuario = identidade.usuario_atual()
        except ErroUsuario as erro:   # cadastro de usuários ilegível: nunca vira "sem usuários" nem libera
            return jsonify({"erro": str(erro)}), 503
        g.usuario = usuario    # o registro do pedido e as rotas reaproveitam (uma leitura por pedido)
        if usuario is None:
            return jsonify({"erro": "Entre com seu usuário para ver esta tela.", "login": True}), 401
        if usuario.trocar_senha and regra.rule != "/api/minha-senha":
            return jsonify({"erro": "Troque a senha provisória para continuar.", "trocar_senha": True}), 403
        if not acesso.pode(usuario.permissoes(), exigida):
            if usuario.situacao == "aguardando":
                return jsonify({"erro": "Seu acesso ainda está aguardando aprovação.", "aguardando": True}), 403
            return jsonify({"erro": "Seu cargo não tem acesso a esta parte do sistema.", "sem_permissao": True}), 403
        return None

    identidade.garantir_usuarios_demo()

    @app.get("/")
    def pagina_inicial():
        return render_template("index.html")

    @app.get("/<path:caminho>")
    def pagina_da_aplicacao(caminho):
        # Links sem "#": /busca, /op/900001... A SPA vive no "#", então qualquer caminho
        # que não seja API, estático, arte, manifesto ou service worker abre a mesma
        # página inicial e o roteador do front decide (ou mostra "não encontrada").
        # As rotas mais específicas (/api/*, /static/*, /artes/*, /sw.js) já venceram
        # esta antes; o guarda abaixo é só rede de segurança.
        # Sem a barra final ("/api", "/static", "/artes"), o caminho escapava do guarda e abria a SPA.
        if caminho in ("api", "static", "artes") or caminho.startswith(("api/", "static/", "artes/")) \
                or caminho in ("sw.js", "manifest.webmanifest", "favicon.ico"):
            return jsonify({"erro": "Não encontrado."}), 404
        return render_template("index.html")

    # Aplicativo instalável (PWA). O service worker precisa sair da raiz para valer no site inteiro.
    @app.get("/sw.js")
    def service_worker():
        return send_from_directory(frontend / "static", "sw.js", mimetype="application/javascript", max_age=0)

    @app.get("/manifest.webmanifest")
    def manifesto():
        return send_from_directory(frontend / "static", "manifest.webmanifest", mimetype="application/manifest+json", max_age=0)

    # A imagem de uma arte pelo código da estrutura (galeria da tela Tintas). Fora do /api: é como um arquivo estático
    # (o navegador guarda uma vez por arte, várias OPs repetem a mesma) e rolar a galeria não gasta o limite de pedidos
    # por computador. Só artes de OPs que estão nos dados lidos; o nome é conferido antes de virar caminho de arquivo.
    @app.get("/artes/<estrutura>")
    def arte_da_estrutura(estrutura):
        m = materiais.de_indice(dados.obter_indice())
        caminho = materiais.caminho_da_arte(estrutura) if materiais.arte_conhecida(m, estrutura) else None
        if caminho is None:
            return jsonify({"erro": f"Arte {estrutura} não encontrada."}), 404
        return send_file(caminho, max_age=3600)

    @app.errorhandler(404)
    def nao_encontrado(_erro):
        # Rede de segurança do catch-all: /api/*, arquivos estáticos e artes respondem JSON 404;
        # qualquer outro caminho abre a SPA e o roteador do front mostra "Página não encontrada".
        # (Sem isto, um /api/rota-inexistente que não casasse com nenhuma rota voltava o 404 HTML do Flask.)
        if request.path.startswith(("/api/", "/api", "/static/", "/artes/")) or request.path in ("/sw.js", "/manifest.webmanifest", "/favicon.ico"):
            return jsonify({"erro": "Não encontrado."}), 404
        return render_template("index.html")

    @app.errorhandler(dados.DadosCarregando)
    def carregando(_erro):
        # 503 + "carregando": a tela mostra o andamento e tenta de novo sozinha.
        return jsonify({"erro": "Carregando as planilhas...", "carregando": True,
                        "mensagem": dados.status()["mensagem"]}), 503

    @app.errorhandler(protecao.ServidorOcupado)
    def ocupado(erro):
        # 503 + "ocupado": a tela espera o Retry-After e pede de novo sozinha (api.js).
        metricas.contar("ocupado")
        return (jsonify({"erro": str(erro), "ocupado": True, "tentar_em": erro.tentar_em}), 503,
                {"Retry-After": str(erro.tentar_em)})

    @app.errorhandler(RequestEntityTooLarge)
    def grande_demais(_erro):
        return jsonify({"erro": f"Dados demais num pedido só (o máximo é {config.CORPO_MAXIMO_MB} MB): "
                                "filtre um período menor e tente de novo."}), 413

    @app.errorhandler(ErroFonte)   # planilha ou banco com problema
    def erro_fonte(erro):
        log.warning(f"Erro na fonte de dados em {request.path}: {str(erro).splitlines()[0] if str(erro) else erro}")
        return jsonify({"erro": str(erro)}), 500

    @app.errorhandler(FileNotFoundError)
    def arquivo_nao_encontrado(erro):
        return jsonify({"erro": str(erro)}), 500

    @app.errorhandler(Exception)
    def erro_inesperado(erro):
        """Qualquer outro erro: vai inteiro para o registro (com o rastro) e a tela recebe uma mensagem."""
        if isinstance(erro, HTTPException):
            return erro
        log.exception(f"Erro inesperado em {request.method} {request.full_path.rstrip('?')}")
        return jsonify({"erro": "Erro inesperado no servidor (registrado no log para conferência)."}), 500

    # Registrado ANTES dos outros after_request porque o Flask os roda de trás para frente: este roda por
    # último e mede o pedido inteiro, com a resposta já comprimida.
    @app.after_request
    def registrar_pedido(resposta):
        inicio = g.pop("inicio", None)
        if inicio is not None:
            ms = (time.perf_counter() - inicio) * 1000
            metricas.fim_de_pedido(resposta.status_code, ms)
            registro.pedido(request.method, request.path, request.query_string.decode("latin-1"),
                            resposta.status_code, ms, resposta.calculate_content_length(),
                            getattr(g.get("usuario"), "login", None), request.remote_addr)
        return resposta

    # Arquivos estáticos sem cache agressivo: ao atualizar o sistema, ninguém fica com tela velha.
    @app.after_request
    def sem_cache_estatico(resposta):
        if resposta.mimetype in {"text/css", "text/javascript", "application/javascript", "text/html"}:
            resposta.headers["Cache-Control"] = "no-cache"
        return resposta

    # gzip: as respostas (JSON das telas, JS, CSS) ficam ~10x menores na rede (Wi-Fi, celulares, TVs).
    app.after_request(respostas.comprimir)
    respostas.ligar(app)   # para recalcular as telas mais pedidas logo depois de cada atualização
    return app


app = criar_app()

if config.NA_VERCEL:
    registro.configurar(arquivo=False)
    # Função serverless: uma thread em segundo plano pode ser congelada entre as requisições.
    # Como as planilhas de demonstração são pequenas (~2 s), lê tudo já na partida a frio.
    try:
        dados.carregar_dados()
    except Exception as exc:  # o erro fica no estado e a tela mostra a mensagem
        print(f"Falha ao carregar os dados de demonstração: {exc}")

if __name__ == "__main__":
    registro.configurar()
    if config.MODO_DEMO:
        log.info("*** MODO DEMONSTRAÇÃO: usando planilhas de exemplo em data/demo ***")
    if config.PASTA_EQUIPE:       # modo equipe: abre com o retrato do Drive, se houver (segundos em vez de minutos)
        dados.partida_da_equipe()
    else:
        dados.iniciar_carregamento()  # começa a ler as planilhas já na abertura
    dados.vigiar_partida()        # se a 1ª leitura falhar (banco em restauração...), tenta de novo a cada 10 min
    dados.iniciar_agendador()     # atualização automática (config.ATUALIZACAO_AUTOMATICA)
    protocolo = "https" if config.USAR_HTTPS else "http"
    print(f"Abra: {protocolo}://127.0.0.1:{config.PORTA}")
    servidor.rodar(app, config.HOST, config.PORTA)
