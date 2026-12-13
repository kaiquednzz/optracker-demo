"""Equivalências entre os nomes de máquina do sistema de produção e do SQL Apontamentos.

COMO FUNCIONA
    O Produção e o Apontamentos chamam a mesma máquina de nomes diferentes. Este arquivo é o único lugar
    onde essa relação é definida:

        Produção  ->  Apontamentos

    - Nome com equivalência em MAPA_PRODUCAO_APONTAMENTOS usa o nome do Apontamentos correspondente.
    - Nome SEM equivalência é comparado como está (ex.: Corte e Vinco 12 se chama Corte e Vinco 12 nas duas
      fontes). Se mesmo assim não casar, o sistema AVISA na tela em vez de trocar um recurso
      por outro em silêncio.
    - Ao procurar o nome do sistema de produção no mapa, maiúsculas/minúsculas e espaços sobrando são ignorados
      ("imp-03 " é o mesmo que "Impressora 03"). Nada além disso é "adivinhado". O nome do Apontamentos
      escrito no mapa precisa ser igual ao da base.

COMO ADICIONAR UMA MÁQUINA NOVA
    1. Rode o sistema e abra Máquinas > "Manutenção" (ou /api/diagnostico/maquinas).
    2. Confirme com a produção que os dois nomes são o mesmo equipamento.
    3. Acrescente a linha em MAPA_PRODUCAO_APONTAMENTOS e reinicie o sistema, ou, sem mexer no código, ligue o par na tela de
       regras (Configurações > Máquinas, só o administrador): vale na próxima atualização dos dados.
    O teste de consistência (tests/) falha se um nome do Apontamentos ficar ligado a duas máquinas do sistema de produção.

ORIGEM DAS EQUIVALÊNCIAS
    - GRUPO 1 (cadastradas anteriormente): já estavam em uso no projeto.
    - GRUPO 2 (levantamento de out/2026): pares encontrados pelos dados reais, em que as mesmas OPs
      aparecem nas duas fontes com a MESMA quantidade (diferença de até 1%). Confiança alta
      (concordância de 80% a 100% das OPs).
    - GRUPO 3 (levantamento de out/2026, confiança MÉDIA): melhor candidato, mas com concordância
      menor (48% a 76% das OPs). Estão ativos porque o par é claramente o melhor, mas vale
      confirmar com a produção. Para desativar um deles, comente a linha.

PLANTAS (Planta Matriz × Planta Filial)
    PLANTA_DA_MAQUINA diz onde cada máquina fica. Máquina nova:
    além da equivalência, acrescente a planta dela; enquanto não tiver, as OPs dela só aparecem em "Ambas".
"""
from dataclasses import dataclass
from types import MappingProxyType
from typing import Mapping

from backend.utils.texto import normalizar_texto
from backend.utils.vigente import Vigente

MAPA_PRODUCAO_APONTAMENTOS = {
    # ---- GRUPO 1: cadastradas anteriormente -----------------------------------------------
    "Impressora 01": "IMP 01-A",
    "Impressora 02": "IMP 02-A",
    "Impressora 03": "IMP 03-A",
    "Impressora 04": "IMP 04-A",
    "Impressora 05": "IMP 05-A",
    "Colagem 01": "COL 01-A",
    "Colagem 02": "COL 02-A",
    "Colagem 03": "COL 03-A",
    "Colagem 04": "COL 04-A",
    "Colagem 05": "COL 05-A",
    "Corte e Vinco 01": "CV 01-A",
    "Impressora 06": "IMP 06-A",
    "Impressora 07": "IMP 07-A",
    "Impressora 08": "IMP 08-A",
    "Corte e Vinco 02": "CV 02-A",
    "Laminadora 01": "LAM 01-A",
    "Laminadora 02": "LAM 02-A",
    "Corte e Vinco 03": "CV 03-A",

    # ---- GRUPO 2: levantamento (confiança ALTA) -------------------------------------------
    "Corte e Vinco 04": "CV 04-A",
    "Corte e Vinco 05": "CV 05-A",
    "Corte e Vinco 06": "CV 06-A",
    "Impressora 09": "IMP 09-A",
    "Corte e Vinco 07": "CV 07-A",
    "Corte e Vinco 08": "CV 08-A",
    "Máquina 01": "MAQ 01-A",
    "Impressora 10": "IMP 10-A",
    "Destaque 01 01": "Destaque 01 01-A",
    "Colagem 06": "COL 06-A",
    "Colagem 07": "COL 07-A",
    "Impressora 11": "IMP 11-A",
    "Impressora 12": "IMP 12-A",
    "Impressora 13": "IMP 13-A",
    "Corte e Vinco 09": "CV 09-A",
    "Corte e Vinco 10": "CV 10-A",
    "Corte e Vinco 11": "CV 11-A",
    "Impressora 14": "IMP 14-A",

    # ---- GRUPO 3: levantamento (confiança MÉDIA: confirmar com a produção) ----------------
    "Impressora 15": "IMP 15-A",
    "Impressora 16": "IMP 16-A",
    "Impressora 17": "IMP 17-A",
    "Impressora 18": "IMP 18-A",
}

# Máquinas que existem SÓ no Apontamentos: o levantamento não achou par no sistema de produção (nenhuma OP delas tem
# quantidade igual a de uma máquina do sistema de produção). Ficam registradas aqui para o diagnóstico não tratá-las
# como "esquecidas". Se o sistema de produção passar a registrá-las, mova para MAPA_PRODUCAO_APONTAMENTOS.
SO_NO_APONTAMENTO = {
    "Destaque 01 02",
    "Destaque 01 05",
    "Destaque 01 06",
    "Destaque 01 07",
    "Codificadora 01",
    "Codificadora 02",
    "Acabamento 01",
    "Revisão 03",
    "Prep. Tintas 01",
}

# ---- PLANTAS: onde cada máquina fica ------------------------------------------------------
# A empresa tem duas plantas; uma OP pode rodar nas duas. Respostas do usuário, máquina por máquina
# (out/2026). A chave é o nome do sistema de produção (ou o do apontamento, para as que só existem lá); o nome do
# apontamento de uma máquina do mapa acha a planta pelo nome do sistema de produção. Máquina fora desta lista não tem
# planta: as OPs dela aparecem só em "Ambas" e a área técnica (Ctrl+Shift+M) a lista para cadastrar.
PLANTAS = {"matriz": "Planta Matriz", "filial": "Planta Filial"}

PLANTA_DA_MAQUINA = {
    # Planta Matriz
    "Impressora 01": "matriz",
    "Impressora 02": "matriz",
    "Impressora 03": "matriz",
    "Impressora 04": "matriz",
    "Impressora 05": "matriz",
    "Impressora 06": "matriz",
    "Impressora 15": "matriz",
    "Impressora 07": "matriz",
    "Impressora 10": "matriz",
    "Impressora 08": "matriz",
    "Corte e Vinco 12": "matriz",
    "Colagem 02": "matriz",
    "Colagem 03": "matriz",
    "Colagem 04": "matriz",
    "Colagem 05": "matriz",
    "Colagem 01": "matriz",
    "Corte e Vinco 11": "matriz",
    "Corte e Vinco 02": "matriz",
    "Corte e Vinco 03": "matriz",
    "Laminadora 01": "matriz",
    "Laminadora 02": "matriz",
    "Destaque 01 01": "matriz",
    "Codificadora 01": "matriz",       # só no apontamento
    "Prep. Tintas 01": "matriz",         # só no apontamento
    # 2026-10-13
    "Colagem 08": "matriz",
    "Colagem 09": "matriz",
    "Corte e Vinco 13": "matriz",
    "Corte e Vinco 15": "matriz",
    "Corte e Vinco 16": "matriz",
    "Corte e Vinco 17": "matriz",
    "Corte e Vinco 18": "matriz",
    "Corte e Vinco 21": "matriz",
    "Acopladora 01": "matriz",
    "Impressora 24": "matriz",
    "Codificadora 03": "matriz",

    # Planta Filial
    "Impressora 12": "filial",
    "Impressora 13": "filial",
    "Impressora 11": "filial",
    "Impressora 16": "filial",
    "Impressora 17": "filial",
    "Impressora 18": "filial",
    "Impressora 09": "filial",
    "Corte e Vinco 07": "filial",
    "Corte e Vinco 08": "filial",
    "Máquina 01": "filial",
    "Impressora 14": "filial",
    "Corte e Vinco 04": "filial",
    "Corte e Vinco 05": "filial",
    "Corte e Vinco 06": "filial",
    "Corte e Vinco 09": "filial",
    "Corte e Vinco 10": "filial",       # corrigido pelo usuário em 2026-11-11 (estava como Planta Matriz)
    "Colagem 06": "filial",
    "Colagem 07": "filial",
    "Colagem 13": "filial",     # corrigido pelo usuário em 2026-10-19 (estava como Planta Matriz)
    "Corte e Vinco 01": "filial",
    "Destaque 01 02": "filial",                # só no apontamento
    "Destaque 01 05": "filial",             # só no apontamento
    "Destaque 01 06": "filial",            # só no apontamento
    "Destaque 01 07": "filial",             # só no apontamento
    "Codificadora 02": "filial",            # só no apontamento
    "Acabamento 01": "filial",                  # só no apontamento
    "Revisão 03": "filial",               # só no apontamento
    # 2026-10-13
    "Impressora 25": "filial",
    "Máquina 02": "filial",                 # nome no apontamento
    "Impressora 26": "filial",
    "Máquina 03": "filial",                 # nome no apontamento
    "Corte e Vinco 14": "filial",
    "Colagem 11": "filial",
    "Colagem 12": "filial",
    "Colagem 10": "filial",
    "Máquina 04": "filial",
    "Impressora 19": "filial",                 # nome no apontamento
    "Impressora 27": "filial",
    "Impressora 20": "filial",                 # nome no apontamento
    "Impressora 21": "filial",
    "Impressora 22": "filial",
    "Impressora 23": "filial",
    "Destaque 01 03": "filial",
    "Destaque 01 04": "filial",                 # nome no apontamento
    "Máquina 05": "filial",
    "Máquina 36": "filial",
    "Corte e Vinco 20": "filial",
    "Corte e Vinco 19": "filial",                 # nome no apontamento
    "Máquina 37": "filial",
    "Revisão 01": "filial",
    "Revisão 02": "filial",
    "Revisão 04": "filial",                 # nome no apontamento
    "Máquina 38": "filial",
    "Máquina 39": "filial",
}


# ------------------------------------------------------------------ normalização segura

def _chave(nome):
    """Maiúsculas e espaços padronizados: "  imp-03 " -> "Impressora 03". Só isso; nada de adivinhar."""
    return " ".join(str(nome).split()).upper()


# ------------------------------------------------------------------ o cadastro que vale (foto da carga)
# As constantes acima são o PADRÃO do código. A tela de regras (grupo "maquinas", só o administrador) pode ligar,
# trocar ou desligar um par e pôr ou tirar a planta de uma máquina: vale na PRÓXIMA carga. Cada carga tira uma foto das
# regras no começo (`aplicar_regras`), monta o índice com ela (`usando`) e a publica junto com o índice (`publicar`):
# as telas leem sempre a foto do índice que está no ar.

@dataclass(frozen=True)
class Cadastro:
    mapa: Mapping                  # Produção -> Apontamentos, com os nomes como foram escritos
    so_no_apontamentos: frozenset
    planta_da_maquina: Mapping     # nome -> "matriz" / "filial", como foi escrito
    producao_para_apontamentos: Mapping      # _chave(Produção) -> Apontamentos
    apontamentos_para_producao: Mapping      # _chave(Apontamentos) -> Produção
    so_no_apontamentos_chaves: frozenset
    planta: Mapping                # _chave(nome) -> planta


def montar_cadastro(mapa, so_no_apontamentos_, plantas):
    """O cadastro (imutável) a partir do mapa de pares, das máquinas só no apontamento e das plantas."""
    mapa = dict(mapa)
    plantas = dict(plantas)
    return Cadastro(mapa=MappingProxyType(mapa), so_no_apontamentos=frozenset(so_no_apontamentos_),
                    planta_da_maquina=MappingProxyType(plantas),
                    producao_para_apontamentos=MappingProxyType({_chave(p): m for p, m in mapa.items()}),
                    apontamentos_para_producao=MappingProxyType({_chave(m): p for p, m in mapa.items()}),
                    so_no_apontamentos_chaves=frozenset(_chave(n) for n in so_no_apontamentos_),
                    planta=MappingProxyType({_chave(n): p for n, p in plantas.items()}))


PADRAO = montar_cadastro(MAPA_PRODUCAO_APONTAMENTOS, SO_NO_APONTAMENTO, PLANTA_DA_MAQUINA)
_vigente = Vigente(PADRAO)


def cadastro():
    """O cadastro que vale aqui: o da carga em andamento (na thread dela) ou o do índice que está no ar."""
    return _vigente.atual()


def aplicar_regras():
    """A foto das regras do grupo "maquinas" para uma carga (não publica). Regras ilegíveis = o padrão do código."""
    try:
        from backend.services import regras
        return montar_cadastro(regras.valor("maquinas.producao_apontamentos"), regras.valor("maquinas.so_no_apontamentos"),
                               regras.valor("maquinas.planta"))
    except Exception as exc:   # noqa: BLE001 - a carga nunca cai por causa das regras
        from backend.registro import log
        log.warning("Máquinas: não foi possível ler as regras (%s). Vale o cadastro do código.", exc)
        return PADRAO


def usando(foto):
    return _vigente.usando(foto)


def publicar(foto):
    _vigente.publicar(foto)


def destinos_repetidos(mapa):
    """[(nome do Apontamentos, [nomes do sistema de produção])] dos nomes do Apontamentos ligados a mais de uma máquina do sistema de produção."""
    destinos = {}
    for producao, apontamentos in mapa.items():
        destinos.setdefault(_chave(apontamentos), []).append(producao)
    return [(apontamentos, origens) for apontamentos, origens in destinos.items() if len(origens) > 1]


def obter_nome_apontamentos(nome_producao):
    """Nome da máquina no Apontamentos. Sem equivalência conhecida, devolve o próprio nome."""
    nome = " ".join(str(nome_producao).split())
    return cadastro().producao_para_apontamentos.get(_chave(nome), nome)


def obter_nome_producao(nome_apontamentos):
    """Nome da máquina no sistema de produção. Sem equivalência conhecida, devolve o próprio nome."""
    nome = " ".join(str(nome_apontamentos).split())
    return cadastro().apontamentos_para_producao.get(_chave(nome), nome)


def tem_mapeamento(nome_producao):
    """True se o nome do sistema de produção tem equivalência cadastrada (e diferente do próprio nome)."""
    return _chave(nome_producao) in cadastro().producao_para_apontamentos


def so_no_apontamentos(nome_apontamentos):
    """True se a máquina é conhecida por existir só no Apontamentos (sem par no sistema de produção)."""
    return _chave(nome_apontamentos) in cadastro().so_no_apontamentos_chaves


def planta_da_maquina(nome):
    """Chave da planta da máquina ("matriz"/"filial"), pelo nome do sistema de produção ou do apontamento; None se
    a máquina não tem planta no cadastro que vale (PLANTA_DA_MAQUINA + regras da tela)."""
    if not isinstance(nome, str):         # None / NaN (OP sem máquina)
        return None
    c = cadastro()                        # uma foto só: o par e a planta da mesma carga
    planta = c.planta.get(_chave(nome))
    if planta is not None:
        return planta
    nome_producao = c.apontamentos_para_producao.get(_chave(" ".join(nome.split())))
    return c.planta.get(_chave(nome_producao)) if nome_producao is not None else c.planta.get(_chave(nome))


def texto_das_plantas(plantas):
    """["matriz"] -> "Planta Matriz"; as duas -> "As duas"; nenhuma -> None (coluna "Planta" das listas)."""
    if not plantas:
        return None
    if len(plantas) == len(PLANTAS):
        return "As duas"
    return ", ".join(PLANTAS[p] for p in plantas)


def planta_do_filtro(valor):
    """Valor do filtro planta= (URL) -> chave da planta, ou None para as duas ("", "ambas").

    Aceita a chave ou o nome ("Planta Matriz"), sem diferenciar maiúsculas e acentos. Outro valor: ValueError.
    """
    texto = normalizar_texto(valor or "")
    if texto in ("", "ambas"):
        return None
    for chave, nome in PLANTAS.items():
        if texto in (chave, normalizar_texto(nome)):
            return chave
    raise ValueError(f"Planta inválida: use {', '.join(PLANTAS)} ou ambas.")


# ------------------------------------------------------------------ verificação de consistência

def validar_mapa(nomes_producao=(), nomes_apontamentos=()):
    """Confere o mapa contra as máquinas que realmente existem nas bases.

    Devolve uma lista de problemas (vazia = tudo certo):
      - dois nomes do sistema de produção apontando para o MESMO nome do Apontamentos (provável erro de digitação);
      - nome do mapa que não existe mais nas bases (só checa se as listas forem informadas);
      - máquina do sistema de produção sem par no Apontamentos e que não é idêntica a nenhuma do Apontamentos;
      - máquina do Apontamentos sem nenhuma máquina do sistema de produção ligada a ela e fora de SO_NO_APONTAMENTO.
    """
    problemas = []
    mapa = cadastro().mapa

    for apontamentos, origens in destinos_repetidos(mapa):
        problemas.append(f"Apontamentos «{apontamentos}» está ligado a mais de uma máquina do sistema de produção: {', '.join(origens)}")

    if nomes_producao and nomes_apontamentos:
        producao_existentes = {_chave(n) for n in nomes_producao}
        apontamentos_existentes = {_chave(n) for n in nomes_apontamentos}

        for producao, apontamentos in mapa.items():
            if _chave(producao) not in producao_existentes:
                problemas.append(f"Mapa: «{producao}» não aparece mais no sistema de produção")
            if _chave(apontamentos) not in apontamentos_existentes:
                problemas.append(f"Mapa: «{apontamentos}» (de «{producao}») não aparece no Apontamentos")

        for nome in sorted(nomes_producao):
            if _chave(obter_nome_apontamentos(nome)) not in apontamentos_existentes:
                problemas.append(f"Produção «{nome}» sem par no Apontamentos")

        alvos = {_chave(obter_nome_apontamentos(n)) for n in nomes_producao}
        for nome in sorted(nomes_apontamentos):
            if _chave(nome) not in alvos and not so_no_apontamentos(nome):
                problemas.append(f"Apontamentos «{nome}» sem máquina do sistema de produção ligada a ele")

    return problemas
