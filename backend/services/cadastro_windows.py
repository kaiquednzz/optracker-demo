"""Cadastro de usuários do Windows (Apontamentos): só login, nome e se está ativo.

Fonte opcional `usuarios_windows`, lida só nas cargas. Serve para a tela "Pedir acesso" mostrar "Você é Fulano?" e para
o administrador achar a pessoa pelo nome. Na memória fica um dicionário pequeno `login -> nome` só dos ativos
(`indice.derivados["usuarios_windows"]`); a tabela lida sai depois da carga. Sem a fonte, ninguém é conferido (nunca
um "sim" falso).
"""
from backend.services import usuarios
from backend.utils.texto import normalizar_texto

CHAVE = "usuarios_windows"


def preparar(indice):
    """login (minúsculo, sem domínio) -> nome, só dos usuários ativos. None = a fonte não veio."""
    if CHAVE in indice.derivados:
        return indice.derivados[CHAVE]
    bruto = getattr(indice, CHAVE, None)
    if bruto is None:
        return None
    ativo = bruto["ativo"].fillna("").astype(str).str.strip().str.lower().isin(["1", "true", "s", "sim"])
    cadastro = {}
    for login, nome in zip(bruto.loc[ativo, "login"], bruto.loc[ativo, "nome"]):
        chave = usuarios.limpar_login(login)
        if chave:
            cadastro[chave] = str(nome).strip() if isinstance(nome, str) and nome.strip() else chave
    indice.derivados[CHAVE] = cadastro
    return cadastro


def _cadastro(indice):
    return indice.derivados.get(CHAVE)


def disponivel(indice) -> bool:
    return _cadastro(indice) is not None


def nome_de(indice, login):
    """Nome da pessoa se o login está ativo no cadastro; None se não está ou se a fonte não chegou."""
    cadastro = _cadastro(indice)
    if cadastro is None:
        return None
    return cadastro.get(usuarios.limpar_login(login))


def procurar(indice, texto, limite=20):
    """[{"login", "nome"}] cujo nome ou login contém o texto (sem acento nem caixa), em ordem de nome."""
    cadastro = _cadastro(indice)
    busca = normalizar_texto(texto)
    if not cadastro or not busca:
        return []
    achados = [{"login": login, "nome": nome} for login, nome in cadastro.items()
               if busca in normalizar_texto(nome) or busca in login]
    achados.sort(key=lambda a: (normalizar_texto(a["nome"]), a["login"]))
    return achados[:limite]
