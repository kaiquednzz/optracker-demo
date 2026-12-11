"""Cadastro de usuários: pedidos de acesso, aprovação com cargo, senhas e proteção do último administrador.

Arquivo: `usuarios.json` em `config.PASTA_USUARIO` (`{"versao": 2, "usuarios": [...]}`). As senhas NUNCA são
gravadas: só um hash (werkzeug/scrypt). Cada mudança vai para o registro de alterações (`alteracoes.py`).
O que cada cargo pode fazer vive em `acesso.py`.
"""
import json
import os
import re
import threading
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path

from werkzeug.security import check_password_hash, generate_password_hash

from backend import config
from backend.registro import log
from backend.utils.copias import guardar_copia
from backend.services import acesso, alteracoes, protecao

NOME_ARQUIVO = "usuarios.json"
ARQUIVOS_ANTIGOS = (NOME_ARQUIVO, "chave_sessao.txt")
VERSAO = 2
LIMITE_NOME = 60
MAX_PEDIDOS = 200                 # pedidos aguardando, no total
MAX_PEDIDOS_POR_COMPUTADOR = 5    # e por computador que pediu
FORMATO_LOGIN = re.compile(r"^[a-z0-9._@-]{2,40}$")
FORMATO_NOME_SOBRENOME = re.compile(r"^[a-z0-9]+([._-][a-z0-9]+)+$")

_trava = threading.RLock()
_cache = {"chave": None, "registros": None}
# Conferido quando o login não existe, para a resposta demorar o mesmo tanto (não revela quem existe).
_HASH_FALSO = generate_password_hash("senha-que-nao-existe")


class ErroUsuario(ValueError):
    """Login recusado ou cadastro inválido. A mensagem pode ir direto para a tela."""


@dataclass(frozen=True)
class Usuario:
    login: str
    nome: str
    cargo: str | None
    situacao: str            # "aprovado" | "aguardando" | "recusado"
    ativo: bool
    trocar_senha: bool
    conferido_no_apontamentos: bool
    criado_em: str
    sessao_v: int = 0        # sobe quando as sessões abertas têm de cair (promoção, troca/redefinição de senha, desativação)

    def permissoes(self):
        """As do cargo, só para quem está ativo e aprovado."""
        if self.ativo and self.situacao == "aprovado":
            return acesso.permissoes_do_cargo(self.cargo)
        return frozenset()

    def publico(self):
        """O que pode ir para o navegador (nunca a senha)."""
        return {"login": self.login, "nome": self.nome, "cargo": self.cargo, "situacao": self.situacao,
                "ativo": self.ativo, "trocar_senha": self.trocar_senha,
                "conferido_no_apontamentos": self.conferido_no_apontamentos, "criado_em": self.criado_em,
                "permissoes": sorted(self.permissoes())}


def limpar_login(texto):
    """Login em minúsculas, sem espaços, sem `DOMINIO\\` à esquerda nem `@...` à direita."""
    texto = str(texto or "").strip()
    if "\\" in texto:
        texto = texto.rsplit("\\", 1)[1]
    if "@" in texto:
        texto = texto.split("@", 1)[0]
    return texto.strip().casefold()


# ------------------------------------------------------------------ arquivo

def _arquivo():
    return config.pasta_estado() / NOME_ARQUIVO


def _chave():
    try:
        return (str(_arquivo()), _arquivo().stat().st_mtime_ns)
    except OSError:
        return (str(_arquivo()), None)


def _ler():
    """{login: registro}. Relê o arquivo só quando ele muda.

    Falha de leitura NUNCA vira "sem usuários": devolve o que já estava guardado ou levanta ErroUsuario.
    """
    with _trava:
        chave = _chave()
        if _cache["chave"] == chave and _cache["registros"] is not None:
            return _cache["registros"]
        registros = {}
        if chave[1] is not None:
            try:
                bruto = json.loads(_arquivo().read_text(encoding="utf-8"))
                if not isinstance(bruto.get("usuarios"), list):
                    raise ValueError('"usuarios" não é uma lista')
                for r in bruto["usuarios"]:
                    if isinstance(r, dict) and r.get("login"):
                        registros[limpar_login(r["login"])] = r
            except (OSError, ValueError, AttributeError, TypeError) as erro:
                log.warning("Não foi possível ler %s (%s).", NOME_ARQUIVO, erro)
                if _cache["registros"] is not None:
                    return _cache["registros"]
                raise ErroUsuario("Não foi possível ler o cadastro de usuários.")
        _cache.update(chave=chave, registros=registros)
        return registros


def _gravar(registros):
    pasta = config.pasta_estado()
    pasta.mkdir(parents=True, exist_ok=True)
    conteudo = {"versao": VERSAO, "usuarios": sorted(registros.values(), key=lambda r: str(r.get("nome") or r.get("login", "")).casefold())}
    temporario = _arquivo().with_suffix(".tmp")
    temporario.write_text(json.dumps(conteudo, ensure_ascii=False, indent=2), encoding="utf-8")
    guardar_copia(_arquivo())
    os.replace(temporario, _arquivo())     # troca inteira: nunca deixa o arquivo pela metade
    _cache.update(chave=_chave(), registros=registros)


def esquecer_cache():
    """Usado nos testes, ao trocar de pasta."""
    with _trava:
        _cache.update(chave=None, registros=None)


def apagar_arquivos_antigos():
    """Se `usuarios.json` é do login antigo (JSON válido sem "versao": 2), apaga ele e a chave de sessão.

    Arquivo ilegível ou com erro de leitura não é apagado (pode ser passageiro). Devolve os nomes apagados.
    """
    with _trava:
        arquivo = _arquivo()
        if not arquivo.exists():
            return []
        try:
            bruto = json.loads(arquivo.read_text(encoding="utf-8"))
        except (OSError, ValueError) as erro:
            log.warning("%s não foi lido (%s); nada foi apagado.", NOME_ARQUIVO, erro)
            return []
        if isinstance(bruto, dict) and bruto.get("versao") == VERSAO:
            return []
        if not isinstance(bruto, dict):
            log.warning("%s não tem o formato esperado; nada foi apagado.", NOME_ARQUIVO)
            return []
        apagados = []
        for nome in ARQUIVOS_ANTIGOS:
            alvo = config.pasta_estado() / nome
            try:
                alvo.unlink()
                apagados.append(nome)
            except OSError:
                pass
        esquecer_cache()
        return apagados


def _para_usuario(r):
    return Usuario(login=limpar_login(r["login"]), nome=r.get("nome") or r["login"], cargo=r.get("cargo"),
                   situacao=r.get("situacao", "aprovado"), ativo=bool(r.get("ativo", True)),
                   trocar_senha=bool(r.get("trocar_senha")),
                   conferido_no_apontamentos=bool(r.get("conferido_no_apontamentos")), criado_em=r.get("criado_em", ""),
                   sessao_v=int(r.get("sessao_v") or 0))


# ------------------------------------------------------------------ leitura

def buscar(login):
    r = _ler().get(limpar_login(login))
    return _para_usuario(r) if r else None


def listar():
    return [_para_usuario(r) for r in sorted(_ler().values(), key=lambda r: str(r.get("nome") or r.get("login", "")).casefold())]


def vazio():
    """Sem nenhum usuário. Arquivo que existe mas não pôde ser lido NÃO é vazio (ErroUsuario)."""
    return not _ler()


def sem_administrador():
    """Não há ninguém ativo, aprovado e com a permissão `usuarios` (cadastro vazio ou só com pedidos)."""
    return not _tem_admin(_ler())


def criar_ou_promover_admin(login, nome, senha, por):
    """O primeiro administrador, só enquanto não há nenhum. Se o login já existe (pedido aguardando, recusado,
    desativado ou outro cargo), a conta é promovida com a senha nova; os demais usuários não mudam. Atômico."""
    login = limpar_login(login)
    _validar_formato_login(login)
    nome = _validar_nome(nome)
    _validar_senha(senha)
    senha_hash = _hash(senha)
    with _trava:
        registros = dict(_ler())
        if _tem_admin(registros):
            raise ErroUsuario("Já existe um administrador. Entre com usuário e senha.")
        if login in registros:
            antigo = registros[login]
            # Quem está no servidor é a autoridade: o nome digitado vale e a conferência do Apontamentos é refeita.
            r = _novo(login, nome, senha_hash, "admin", "aprovado", por, False, False)
            r["criado_em"] = antigo.get("criado_em") or r["criado_em"]
            r["sessao_v"] = int(antigo.get("sessao_v") or 0)
            _subir_versao(r)   # sessões abertas antes (do pedido, por exemplo) não viram administrador
            r.update(alterado_em=_agora(), alterado_por=por)
        else:
            r = _novo(login, nome, senha_hash, "admin", "aprovado", por, False, False)
        registros[login] = r
        _gravar(registros)
        alteracoes.registrar("primeiro_admin", por or login, login=login, cargo="admin")
        return _para_usuario(r)


def autenticar(login, senha):
    """O usuário se a senha confere (mesmo aguardando aprovação); None se errada, inativo ou recusado."""
    r = _ler().get(limpar_login(login))
    senha = str(senha or "")
    if not r:
        check_password_hash(_HASH_FALSO, senha)
        return None
    if not check_password_hash(r.get("senha_hash", ""), senha):
        return None
    if not r.get("ativo", True) or r.get("situacao", "aprovado") == "recusado":
        return None
    return _para_usuario(r)


# ------------------------------------------------------------------ cadastro

def _agora():
    return datetime.now().isoformat(timespec="seconds")


def _validar_nome(nome):
    nome = " ".join(str(nome or "").split())[:LIMITE_NOME]
    if not nome:
        raise ErroUsuario("Informe o nome da pessoa.")
    return nome


def _validar_senha(senha):
    if len(str(senha or "")) < config.SENHA_MINIMA:
        raise ErroUsuario(f"A senha precisa ter pelo menos {config.SENHA_MINIMA} caracteres.")
    return str(senha)


def _validar_cargo(cargo):
    if cargo not in acesso.CARGOS_PRONTOS:
        raise ErroUsuario("Escolha um cargo da lista.")
    return cargo


def _validar_formato_login(login):
    if not FORMATO_LOGIN.match(login):
        raise ErroUsuario("Usuário: use de 2 a 40 letras sem acento, números, ponto, hífen ou @ (sem espaços).")


def _tem_admin(registros):
    """Há alguém ativo, aprovado e com a permissão `usuarios`?"""
    return any(r.get("ativo", True) and r.get("situacao", "aprovado") == "aprovado"
               and "usuarios" in acesso.permissoes_do_cargo(r.get("cargo")) for r in registros.values())


def _exigir_administrador(antes, depois):
    if _tem_admin(antes) and not _tem_admin(depois):
        raise ErroUsuario("Precisa sobrar pelo menos um administrador ativo.")


def _subir_versao(r):
    """Derruba as sessões abertas desta conta (o cookie guarda a versão de quando entrou)."""
    r["sessao_v"] = int(r.get("sessao_v") or 0) + 1


def _hash(senha):
    """A conta do scrypt (~0,1 s) é feita SEMPRE antes de pegar a trava do cadastro (o `_ler` de todo pedido espera
    por ela) e esperando a vez, como a conferência do login (protecao.vaga_de_login)."""
    with protecao.vaga_de_login():
        return generate_password_hash(str(senha))


def _checar_tetos_de_pedidos(registros, computador):
    aguardando = [r for r in registros.values() if r.get("situacao") == "aguardando"]
    if len(aguardando) >= MAX_PEDIDOS:
        raise ErroUsuario("Há pedidos de acesso demais aguardando. Fale com o administrador.")
    if computador and sum(1 for r in aguardando if r.get("computador") == computador) >= MAX_PEDIDOS_POR_COMPUTADOR:
        raise ErroUsuario("Este computador já tem pedidos de acesso aguardando demais. Fale com o administrador.")


def _novo(login, nome, senha_hash, cargo, situacao, por, trocar_senha, conferido):
    return {"login": login, "nome": nome, "senha_hash": senha_hash, "cargo": cargo,
            "situacao": situacao, "ativo": True, "trocar_senha": trocar_senha,
            "conferido_no_apontamentos": conferido, "criado_em": _agora(), "criado_por": por,
            "alterado_em": None, "alterado_por": None}


def criar(login, nome, senha, cargo, por, *, provisoria=True, so_se_vazio=False, validar_senha=True):
    login = limpar_login(login)
    _validar_formato_login(login)
    nome = _validar_nome(nome)
    _validar_cargo(cargo)
    if validar_senha:
        _validar_senha(senha)
    senha_hash = _hash(senha)
    with _trava:
        registros = dict(_ler())
        if so_se_vazio and registros:
            raise ErroUsuario("Já existem usuários cadastrados. Entre com usuário e senha.")
        if login in registros:
            raise ErroUsuario(f"Já existe o usuário {login}.")
        registros[login] = _novo(login, nome, senha_hash, cargo, "aprovado", por, bool(provisoria), False)
        _gravar(registros)
        alteracoes.registrar("primeiro_admin" if so_se_vazio else "usuario_criado", por or login,
                             login=login, cargo=cargo)
        return _para_usuario(registros[login])


def pedir_acesso(login, senha, nome_do_apontamentos, computador=None, so_com_admin=False):
    login = limpar_login(login)
    conferido = nome_do_apontamentos is not None
    if conferido:
        _validar_formato_login(login)
    elif not FORMATO_NOME_SOBRENOME.match(login):
        raise ErroUsuario("Use o seu usuário no formato nome.sobrenome.")
    _validar_senha(senha)
    nome = _validar_nome(nome_do_apontamentos) if conferido else login
    atuais = _ler()
    if so_com_admin and not _tem_admin(atuais):
        raise ErroUsuario("Ainda não há administrador. Crie o primeiro acesso no computador do servidor.")
    if login in atuais:
        raise ErroUsuario("Já existe um pedido ou uma conta para este usuário.")
    _checar_tetos_de_pedidos(atuais, computador)   # antes do scrypt: quem já passou do teto não gasta processador
    senha_hash = _hash(senha)
    with _trava:
        registros = dict(_ler())
        if so_com_admin and not _tem_admin(registros):
            raise ErroUsuario("Ainda não há administrador. Crie o primeiro acesso no computador do servidor.")
        if login in registros:
            raise ErroUsuario("Já existe um pedido ou uma conta para este usuário.")
        _checar_tetos_de_pedidos(registros, computador)
        registros[login] = _novo(login, nome, senha_hash, None, "aguardando", login, False, conferido)
        registros[login]["computador"] = computador
        _gravar(registros)
        alteracoes.registrar("pedido_de_acesso", login, login=login, conferido_no_apontamentos=conferido, computador=computador)
        return _para_usuario(registros[login])


def _existente(registros, login):
    if login not in registros:
        raise ErroUsuario(f"Usuário {login} não encontrado.")
    return dict(registros[login])


def aprovar(login, cargo, por, computador=None):
    login = limpar_login(login)
    _validar_cargo(cargo)
    with _trava:
        registros = dict(_ler())
        r = _existente(registros, login)
        if r.get("situacao", "aprovado") == "aprovado":
            raise ErroUsuario("Este usuário já foi aprovado.")
        r.update(situacao="aprovado", cargo=cargo, ativo=True, alterado_em=_agora(), alterado_por=por)
        registros[login] = r
        _gravar(registros)
        alteracoes.registrar("pedido_aprovado", por, login=login, cargo=cargo, computador=computador)
        return _para_usuario(r)


def recusar(login, por, computador=None):
    login = limpar_login(login)
    with _trava:
        registros = dict(_ler())
        r = _existente(registros, login)
        if r.get("situacao", "aprovado") != "aguardando":
            raise ErroUsuario("Só um pedido aguardando pode ser recusado.")
        r.update(situacao="recusado", cargo=None, alterado_em=_agora(), alterado_por=por)
        _subir_versao(r)
        novos = {**registros, login: r}
        _exigir_administrador(registros, novos)
        _gravar(novos)
        alteracoes.registrar("pedido_recusado", por, login=login, computador=computador)
        return _para_usuario(r)


def atualizar(login, por, *, nome=None, cargo=None, ativo=None):
    """Muda só o que vier preenchido. Nunca deixa o sistema sem nenhum administrador ativo."""
    login = limpar_login(login)
    with _trava:
        registros = dict(_ler())
        r = _existente(registros, login)
        antes, depois = {}, {}
        for campo, valor in (("nome", None if nome is None else _validar_nome(nome)),
                             ("cargo", None if cargo is None else _validar_cargo(cargo)),
                             ("ativo", None if ativo is None else bool(ativo))):
            if valor is not None and r.get(campo) != valor:
                antes[campo], depois[campo] = r.get(campo), valor
                r[campo] = valor
        if not depois:
            return _para_usuario(r)
        novos = {**registros, login: r}
        _exigir_administrador(registros, novos)
        r["alterado_em"], r["alterado_por"] = _agora(), por
        if depois.get("ativo") is False:
            _subir_versao(r)
        _gravar(novos)
        alteracoes.registrar("usuario_alterado", por, login=login, antes=antes, depois=depois)
        return _para_usuario(r)


def redefinir_senha(login, provisoria, por):
    login = limpar_login(login)
    novo_hash = generate_password_hash(_validar_senha(provisoria))
    with _trava:
        registros = dict(_ler())
        r = _existente(registros, login)
        r.update(senha_hash=novo_hash, trocar_senha=True, alterado_em=_agora(), alterado_por=por)
        _subir_versao(r)
        registros[login] = r
        _gravar(registros)
        alteracoes.registrar("senha_redefinida", por, login=login)
        return _para_usuario(r)


def trocar_propria_senha(login, atual, nova, conferida=False):
    login = limpar_login(login)
    if not conferida and autenticar(login, atual) is None:
        raise ErroUsuario("A senha atual não confere.")
    nova = _validar_senha(nova)
    novo_hash = generate_password_hash(nova)
    with _trava:
        registros = dict(_ler())
        r = _existente(registros, login)
        r.update(senha_hash=novo_hash, trocar_senha=False, alterado_em=_agora(), alterado_por=login)
        _subir_versao(r)
        registros[login] = r
        _gravar(registros)
        alteracoes.registrar("senha_trocada", login, login=login)
        return _para_usuario(r)
