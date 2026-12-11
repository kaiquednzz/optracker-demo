"""Identidade: quem está fazendo o pedido. A porta de entrada única (`usuario_atual`).

Sessão no cookie assinado do Flask: `session["login"]` e `session["ate"]` (instante, em segundos desde 1970,
em que ela vence). 12 h por padrão; com "Manter conectado neste computador", 30 dias. Desativado ou recusado
depois de entrar = a próxima requisição já cai. Toda checagem de permissão parte daqui.
"""
import socket
import threading
import time

from flask import session

from backend import config
from backend.services import alteracoes, protecao, regras, usuarios
from backend.services.usuarios import ErroUsuario, Usuario

# Vale quando o login está desligado (OPTRACKER_LOGIN=0 e os testes de dados): tudo liberado.
USUARIO_LOCAL = Usuario(login="local", nome="Usuário local", cargo="admin", situacao="aprovado", ativo=True,
                        trocar_senha=False, conferido_no_apontamentos=False, criado_em="")
COMPUTADORES_DO_SERVIDOR = frozenset({"127.0.0.1", "::1"})
_enderecos_proprios = {"valor": None, "quando": 0.0}
TTL_ENDERECOS = 60   # segundos: o DHCP pode trocar o IP da máquina
USUARIOS_DEMO = ("admin", "excelencia", "lideranca", "operador")

_trava = threading.Lock()
_falhas = {}   # login -> (quantidade de erros seguidos, quando foi o último); o mais antigo primeiro
_avisados = {}  # login -> instante da falha em que o bloqueio já foi para o registro (uma vez por janela)
MAX_FALHAS = 5000


def usuario_atual():
    """Quem fez a requisição, ou None se não entrou, a sessão venceu ou a conta foi desativada/recusada.

    Futuro: o login integrado do Windows (autenticação Negotiate do IIS) entra AQUI, como outra forma de
    descobrir o login; o resto do sistema só chama esta função.
    """
    if not config.EXIGIR_LOGIN:
        return USUARIO_LOCAL
    login = session.get("login")
    if not login:
        return None
    if time.time() > float(session.get("ate") or 0):
        session.clear()
        return None
    usuario = usuarios.buscar(login)
    if usuario is None or not usuario.ativo or usuario.situacao == "recusado":
        session.clear()
        return None
    if int(session.get("sessao_v") or 0) != usuario.sessao_v:   # cookie antigo sem versão = 0
        session.clear()
        return None
    return usuario


def _abrir_sessao(usuario, manter):
    session.clear()
    session.permanent = True
    duracao = (regras.valor("sistema.dias_manter_conectado") * 86400 if manter
               else regras.valor("sistema.horas_sessao") * 3600)
    session["login"] = usuario.login
    session["ate"] = time.time() + duracao
    session["sessao_v"] = usuario.sessao_v


def manter_sessao(usuario):
    """Depois de a própria pessoa trocar a senha (a versão subiu): esta sessão continua, as outras caem."""
    session["sessao_v"] = usuario.sessao_v


def sair():
    session.clear()


def _bloqueado(login):
    """Segundos que faltam para poder tentar de novo (0 = livre)."""
    with _trava:
        erros, quando = _falhas.get(login, (0, 0.0))
        if erros < config.TENTATIVAS_LOGIN:
            return 0
        restante = config.MINUTOS_BLOQUEIO * 60 - (time.time() - quando)
        if restante <= 0:
            _falhas.pop(login, None)
            return 0
        return int(restante) + 1


def _registrar_falha(login):
    with _trava:
        agora = time.time()
        validade = config.MINUTOS_BLOQUEIO * 60
        for antigo in [l for l, (_, q) in _falhas.items() if agora - q > validade]:
            _falhas.pop(antigo, None)
            _avisados.pop(antigo, None)
        erros, _ = _falhas.pop(login, (0, 0.0))
        _falhas[login] = (erros + 1, agora)     # reinserido: a ordem do dicionário é a da idade
        while len(_falhas) > MAX_FALHAS:
            velho = next(iter(_falhas))
            _falhas.pop(velho)
            _avisados.pop(velho, None)


def _avisar_bloqueio(login, computador):
    """O bloqueio vai para o registro uma vez por janela, não a cada tentativa (o arquivo não pode crescer à toa)."""
    with _trava:
        quando = _falhas.get(login, (0, 0.0))[1]
        if _avisados.get(login) == quando:
            return
        _avisados[login] = quando
    alteracoes.registrar("login_bloqueado", login, computador=computador)


def trocar_propria_senha(usuario, atual, nova, computador):
    """Troca a senha de quem está logado. Senha atual errada conta no MESMO bloqueio do login (cookie roubado
    não serve para adivinhar a senha) e a conta do scrypt espera a sua vez como no login. A sessão de quem trocou
    continua; as outras caem (a versão da sessão sobe)."""
    login = usuario.login
    espera = _bloqueado(login)
    if espera:
        _avisar_bloqueio(login, computador)
        raise ErroUsuario(f"Muitas tentativas erradas. Tente de novo em {espera} segundos.")
    with protecao.vaga_de_login():
        confere = usuarios.autenticar(login, atual) is not None
    if not confere:
        _registrar_falha(login)
        alteracoes.registrar("login_com_erro", login, computador=computador, motivo="trocar a própria senha")
        raise ErroUsuario("A senha atual não confere.")
    with _trava:
        _falhas.pop(login, None)
    usuarios.trocar_propria_senha(login, atual, nova, conferida=True)
    manter_sessao(usuarios.buscar(login))


def entrar(login, senha, manter, computador):
    """Confere login e senha e abre a sessão. Erro com mensagem amigável se não der."""
    login = usuarios.limpar_login(login)
    if not login or not senha:
        raise ErroUsuario("Informe o usuário e a senha.")
    if len(login) > 40 or not usuarios.FORMATO_LOGIN.match(login):
        # Nenhum usuário tem um login assim: nada é guardado (nem bloqueio, nem registro) com texto de estranho.
        raise ErroUsuario("Usuário ou senha incorretos.")
    espera = _bloqueado(login)
    if espera:
        _avisar_bloqueio(login, computador)
        raise ErroUsuario(f"Muitas tentativas erradas. Tente de novo em {espera} segundos.")
    # Conferir a senha (scrypt) gasta ~0,1 s de processador e 32 MB: muitos logins juntos esperam a vez (protecao.py).
    with protecao.vaga_de_login():
        usuario = usuarios.autenticar(login, senha)
    if usuario is None:
        _registrar_falha(login)
        alteracoes.registrar("login_com_erro", login, computador=computador)
        raise ErroUsuario("Usuário ou senha incorretos.")
    with _trava:
        _falhas.pop(login, None)
    _abrir_sessao(usuario, manter)
    return usuario


def limpar_tentativas():
    """Esquece os erros de login (usado nos testes)."""
    with _trava:
        _falhas.clear()
        _avisados.clear()


def _normalizar_endereco(endereco):
    """Tira o prefixo IPv4-mapeado (::ffff:127.0.0.1) e a zona (fe80::1%eth0)."""
    endereco = str(endereco or "").strip().split("%")[0]
    return endereco[7:] if endereco.lower().startswith("::ffff:") else endereco


def enderecos_do_servidor():
    """Os endereços da própria máquina (loopback + IPs da rede), levantados de novo a cada 60 s. Só biblioteca padrão."""
    if _enderecos_proprios["valor"] is None or time.time() - _enderecos_proprios["quando"] > TTL_ENDERECOS:
        achados = set(COMPUTADORES_DO_SERVIDOR)
        try:
            nome = socket.gethostname()
            try:
                achados.update(socket.gethostbyname_ex(nome)[2])
            except OSError:
                pass
            try:
                achados.update(i[4][0] for i in socket.getaddrinfo(nome, None))
            except OSError:
                pass
        except Exception:   # nome da máquina ilegível: ficam só os de loopback
            pass
        _enderecos_proprios["quando"] = time.time()
        _enderecos_proprios["valor"] = frozenset(_normalizar_endereco(a) for a in achados if a)
    return _enderecos_proprios["valor"]


def e_computador_do_servidor(endereco):
    """Se o pedido veio do próprio servidor (127.0.0.1, ::1 ou um IP da máquina). Use SÓ `request.remote_addr`:
    um endereço da própria máquina não pode ser forjado por outro computador."""
    endereco = _normalizar_endereco(endereco)
    return bool(endereco) and (endereco in COMPUTADORES_DO_SERVIDOR or endereco in enderecos_do_servidor())


def primeiro_acesso_pendente():
    """Ainda não há administrador ativo e aprovado (cadastro vazio OU só com pedidos): o primeiro nasce no servidor."""
    return bool(config.EXIGIR_LOGIN and usuarios.sem_administrador())


def criar_primeiro_admin(login, nome, senha, computador):
    """O primeiro administrador só nasce no computador do servidor (127.0.0.1 / ::1) e já entra."""
    if not primeiro_acesso_pendente():
        raise ErroUsuario("O primeiro administrador já foi criado. Entre com usuário e senha.")
    if not e_computador_do_servidor(computador):
        raise ErroUsuario("O primeiro acesso só pode ser feito no computador do servidor.")
    usuario = usuarios.criar_ou_promover_admin(login, nome, senha, por="primeiro acesso")
    # O evento "primeiro_admin" já é registrado por usuarios.criar_ou_promover_admin.
    _abrir_sessao(usuario, manter=False)
    return usuario


def garantir_usuarios_demo():
    """No demo, os quatro cargos têm um usuário pronto (senha "demo"). Fora do demo não faz nada."""
    if not config.MODO_DEMO:
        return
    for id_ in USUARIOS_DEMO:
        if usuarios.buscar(id_) is None:
            usuarios.criar(id_, id_.capitalize(), "demo", id_, por="demo", provisoria=False, validar_senha=False)
