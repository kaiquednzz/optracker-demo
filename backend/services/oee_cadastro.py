"""Cadastro do OEE (tela "OEE"): setores, máquinas, Standard e metas de cada base.

Todos os valores deste arquivo são FICTÍCIOS (demonstração). A chave da máquina é o nome na base.
"""
from dataclasses import dataclass, field, replace


@dataclass(frozen=True)
class Metas:
    """Metas de uma linha da base. Proporções (0,646 = 64,6%); setup em minutos. `*_limite` = o limite inferior do
    farol da base Apontamentos (abaixo dele, ☹); a base Produção não tem limite (abaixo da meta = abaixo)."""
    setup_min: float = None                # tempo médio de setup (meta)
    disponibilidade: float = None
    disponibilidade_limite: float = None
    meta_gerencial: float = None           # velocidade (peças/h; m/min na colagem) da "Meta Ger."
    performance: float = None
    performance_limite: float = None
    qualidade: float = None
    qualidade_limite: float = None
    oee: float = None
    oee_limite: float = None


@dataclass(frozen=True)
class Maquina:
    chave: str                             # nome na base (CodRecurso do sistema de produção ou do apontamento)
    nome: str                              # como a base chama a máquina
    standard: float = None                 # velocidade nominal (peças/h; m/min na colagem do Apontamentos)
    metas: Metas = field(default_factory=Metas)


@dataclass(frozen=True)
class Setor:
    nome: str
    maquinas: tuple
    metas: Metas = field(default_factory=Metas)
    standard: float = None                 # o Standard do setor que a base mostra (referência)
    sem_performance: bool = False          # base Produção, colagem: Standard em m/min sem os metros na base = "—"
    em_metros: bool = False                # base Apontamentos, colagem: performance em metros por minuto


@dataclass(frozen=True)
class Modelo:
    chave: str                             # "producao" / "apontamentos"
    nome: str                              # nome da aba na tela
    planilha: str                          # o modelo de OEE
    fonte: str                             # fonte de dados (dados.OPCIONAIS)
    linha: str                             # "turma" / "turno"
    setores: tuple


def _m(setup=None, disp=None, disp_lim=None, ger=None, perf=None, perf_lim=None, qual=None, qual_lim=None, oee=None,
       oee_lim=None):
    return Metas(setup, disp, disp_lim, ger, perf, perf_lim, qual, qual_lim, oee, oee_lim)


def _hm(texto):
    """"1:20" / "1:04:05" -> minutos."""
    partes = [float(p) for p in texto.split(":")]
    return partes[0] * 60 + partes[1] + (partes[2] / 60 if len(partes) > 2 else 0)


# ------------------------------------------------------------------ base Produção

def _producao(chave, std, ger, perf, setup, disp, qual, oee):
    return Maquina(chave, chave, std, _m(setup=_hm(setup), disp=disp, ger=ger, perf=perf, qual=qual, oee=oee))


Produção = Modelo("producao", "Base Produção", "base de OEE (fictícia)", "oee_producao",
             "turma", (
    Setor("IMPRESSÃO OFFSET 3B", (
        _producao("Impressora 03", 15000, 7110, 0.6, "0:15", 0.73, 0.99, 0.38),
        _producao("Impressora 04", 15000, 9100, 0.61, "2:45", 0.64, 0.97, 0.39),
        _producao("Impressora 05", 15000, 7080, 0.66, "2:15", 0.71, 0.99, 0.37),
    ), _m(setup=_hm("1:30"), disp=0.71, ger=7690, perf=0.58, qual=0.99, oee=0.38), standard=15000),
    Setor("IMPRESSÃO OFFSET VLF", (
        _producao("Impressora 01", 15000, 6980, 0.57, "1:30", 0.64, 0.99, 0.41),
        _producao("Impressora 02", 15000, 8480, 0.5, "1:30", 0.64, 0.97, 0.36),
    ), _m(setup=_hm("0:30"), disp=0.65, ger=8510, perf=0.6, qual=0.99, oee=0.43), standard=15000),
    Setor("CORTE E VINCO 3B", (
        _producao("Corte e Vinco 18", 8000, 4240, 0.6, "2:45", 0.74, 0.98, 0.38),
        _producao("Corte e Vinco 12", 8000, 4890, 0.62, "1:15", 0.74, 0.99, 0.43),
        _producao("Impressora 10", 8000, 3760, 0.62, "2:15", 0.65, 0.97, 0.43),
        _producao("Corte e Vinco 21", 8000, 3800, 0.64, "2:45", 0.74, 0.99, 0.34),
        _producao("Impressora 24", 8000, 4240, 0.7, "2:30", 0.64, 0.98, 0.42),
        _producao("Corte e Vinco 17", 8000, 3610, 0.53, "2:45", 0.74, 0.98, 0.44),
        _producao("Corte e Vinco 15", 8000, 4020, 0.6, "2:30", 0.66, 0.97, 0.42),
        _producao("Corte e Vinco 16", 8000, 4110, 0.68, "0:30", 0.69, 0.99, 0.34),
        _producao("Impressora 07", 8000, 5080, 0.54, "2:45", 0.65, 0.97, 0.4),
        _producao("Impressora 08", 8000, 5050, 0.57, "1:45", 0.72, 0.97, 0.37),
    ), _m(setup=_hm("0:45"), disp=0.71, ger=3620, perf=0.5, qual=0.97, oee=0.32), standard=8000),
    Setor("COLAGEM 300 M/MIN", (
        _producao("Colagem 08", 300, 138, 0.61, "1:45", 0.7, 0.98, 0.32),
        _producao("Colagem 09", 300, 154, 0.62, "2:45", 0.69, 0.97, 0.38),
        _producao("Colagem 01", 300, 163, 0.53, "1:15", 0.63, 0.97, 0.44),
        _producao("Corte e Vinco 13", 300, 182, 0.68, "1:45", 0.63, 0.97, 0.38),
    ), _m(setup=_hm("0:30"), disp=0.73, ger=147, perf=0.5, qual=0.97, oee=0.43), standard=300, sem_performance=True),
    Setor("COLAGEM 450 M/MIN", (
        _producao("Colagem 04", 400, 232, 0.69, "0:15", 0.65, 0.98, 0.4),
        _producao("Colagem 05", 400, 216, 0.68, "2:30", 0.66, 0.97, 0.32),
        _producao("Colagem 02", 400, 222, 0.59, "1:30", 0.67, 0.99, 0.41),
        _producao("Colagem 03", 400, 224, 0.51, "1:15", 0.68, 0.97, 0.37),
    ), _m(setup=_hm("0:15"), disp=0.68, ger=240, perf=0.54, qual=0.97, oee=0.42), standard=400, sem_performance=True),
    Setor("IMPRESSÃO OFFSET 3B · Planta Filial", (
        _producao("Impressora 16", 15000, 8300, 0.69, "1:45", 0.72, 0.98, 0.34),
        _producao("Impressora 17", 15000, 8350, 0.67, "2:30", 0.59, 0.97, 0.34),
        _producao("Impressora 18", 15000, 8240, 0.66, "2:30", 0.64, 0.98, 0.38),
    ), _m(setup=_hm("1:15"), disp=0.72, ger=8080, perf=0.61, qual=0.97, oee=0.3), standard=15000),
    Setor("IMPRESSÃO OFFSET VLF · Planta Filial", (
        _producao("Impressora 12", 15000, 7030, 0.59, "1:30", 0.66, 0.99, 0.33),
        _producao("Impressora 13", 15000, 6830, 0.67, "1:45", 0.69, 0.99, 0.33),
        _producao("Impressora 11", 15000, 8610, 0.56, "1:45", 0.61, 0.98, 0.4),
    ), _m(setup=_hm("0:30"), disp=0.58, ger=7150, perf=0.66, qual=0.99, oee=0.31), standard=15000),
    Setor("CORTE E VINCO 3B · Planta Filial", (
        _producao("Impressora 27", 8000, 4170, 0.66, "0:45", 0.61, 0.99, 0.43),
        _producao("Impressora 14", 8000, 4070, 0.56, "1:30", 0.56, 0.98, 0.43),
        _producao("Corte e Vinco 09", 8000, 5050, 0.55, "0:15", 0.57, 0.97, 0.35),
        _producao("Corte e Vinco 10", 8000, 3750, 0.61, "1:30", 0.71, 0.99, 0.39),
    ), _m(setup=_hm("2:30"), disp=0.67, ger=4740, perf=0.51, qual=0.99, oee=0.37), standard=8000),
    Setor("CORTE E VINCO VLF · Planta Filial", (
        _producao("Corte e Vinco 07", 8000, 5170, 0.68, "1:45", 0.69, 0.98, 0.36),
        _producao("Corte e Vinco 08", 8000, 5120, 0.57, "2:15", 0.61, 0.98, 0.34),
        _producao("Máquina 01", 8000, 5130, 0.66, "0:30", 0.7, 0.98, 0.39),
        _producao("Impressora 21", 8000, 3630, 0.69, "1:45", 0.56, 0.97, 0.32),
        _producao("Impressora 22", 8000, 3800, 0.51, "1:45", 0.68, 0.99, 0.35),
        _producao("Impressora 23", 8000, 4280, 0.53, "2:30", 0.63, 0.98, 0.4),
    ), _m(setup=_hm("0:45"), disp=0.69, ger=4840, perf=0.54, qual=0.99, oee=0.4), standard=8000),
    Setor("COLAGEM 300 M/MIN · Planta Filial", (
        _producao("Corte e Vinco 04", 300, 159, 0.55, "1:15", 0.55, 0.98, 0.38),
        _producao("Corte e Vinco 14", 300, 160, 0.69, "1:45", 0.67, 0.97, 0.38),
        _producao("Corte e Vinco 05", 300, 174, 0.69, "1:30", 0.68, 0.99, 0.35),
        _producao("Corte e Vinco 06", 300, 174, 0.5, "1:30", 0.56, 0.97, 0.4),
        _producao("Colagem 11", 300, 187, 0.69, "2:45", 0.75, 0.97, 0.38),
        _producao("Colagem 12", 300, 152, 0.67, "1:30", 0.64, 0.98, 0.38),
        _producao("Colagem 10", 300, 163, 0.66, "1:15", 0.58, 0.98, 0.32),
    ), _m(setup=_hm("2:15"), disp=0.68, ger=189, perf=0.69, qual=0.97, oee=0.34), standard=300, sem_performance=True),
    Setor("COLAGEM 450 M/MIN · Planta Filial", (
        _producao("Colagem 07", 400, 224, 0.55, "0:15", 0.66, 0.99, 0.39),
        _producao("Colagem 13", 400, 226, 0.69, "2:45", 0.74, 0.99, 0.42),
        _producao("Máquina 05", 400, 233, 0.69, "0:15", 0.58, 0.98, 0.35),
    ), _m(setup=_hm("1:15"), disp=0.73, ger=201, perf=0.51, qual=0.98, oee=0.38), standard=400, sem_performance=True),
))


def _met(chave, nome, std=None, ger=None, perf_lim=None, setup=None, disp=None, disp_lim=None, qual=None, qual_lim=None,
         oee=None, oee_lim=None):
    perf = round(ger / std, 4) if ger and std else None
    return Maquina(chave, nome, std, _m(setup=_hm(setup) if setup else None, disp=disp, disp_lim=disp_lim, ger=ger,
                                        perf=perf, perf_lim=perf_lim, qual=qual, qual_lim=qual_lim, oee=oee,
                                        oee_lim=oee_lim))


def _met_setor(std, ger, perf_lim, setup, disp, disp_lim, qual, qual_lim, oee, oee_lim):
    return _m(setup=_hm(setup) if setup else None, disp=disp, disp_lim=disp_lim, ger=ger,
              perf=round(ger / std, 4) if ger and std else None, perf_lim=perf_lim, qual=qual, qual_lim=qual_lim,
              oee=oee, oee_lim=oee_lim)


APONTAMENTOS = Modelo("apontamentos", "Base Apontamentos", "base de OEE (fictícia)", "oee_apontamentos",
                 "turno", (
    Setor("CORTE E VINCO", (
        _met("IMP 15-A", "IMP 15-A", 8000, 4170, 0.55, "1:45", 0.68, 0.6, 0.99, 0.99, None, 0.4),
        _met("IMP 06-A", "IMP 06-A", 8000, 5100, 0.55, "1:45", 0.65, 0.6, 0.97, 0.97, None, 0.35),
    ), _met_setor(8000, 4500, 0.55, "1:45", 0.68, 0.6, 0.98, 0.98, 0.36, 0.34), standard=8000),
    Setor("ACABAMENTO", (_met("Acopladora 01", "Acopladora 01"),)),
    Setor("ABASTECIMENTO", (
        _met("LAM 01-A", "Laminadora 1"), _met("LAM 02-A", "Laminadora 2"),
        _met("CV 02-A", "Corte e Vinco 02"), _met("CV 03-A", "Cortadeira 01"),
    )),
    Setor("Destaque 01 02", (_met("Destaque 01 01-A", "Destaque 01 Fil"),)),
    Setor("CODIFICADORA", (_met("Codificadora 01", "Codificadora"),)),
    Setor("COLAGEM 450 M/MIN", (
        _met("COL 06-A", "Colagem 06", 400, 240, 0.5, "1:00", 0.8, 0.75, 0.98, 0.98, 0.45, 0.4),
    ), _met_setor(400, 240, 0.5, "1:00", 0.8, 0.75, 0.98, 0.98, 0.45, 0.4), standard=400, em_metros=True),
))

MODELOS = {"producao": Produção, "apontamentos": APONTAMENTOS}

# ------------------------------------------------------------------ regras das bases
# Base Produção: o grupo de cada código é o GrupoStatus da view com o NOME trocado pelo CÓDIGO do grupo, como na aba "Códigos"
# da base (a view traz o nome; a base comparava o código).
CODIGO_DO_GRUPO = {"PARADA PLANEJADA": "PARADA PLAN", "PARADA NAO PLANEJADA": "PARADA NAO PLAN"}
GRUPO_GENERICO = "GRUPO DE STATUS DE RECURSO"     # o código é o próprio grupo (FORA DE TURNO, SETUP, PRODUCAO...)
# Forçar o grupo de um código (DescStatus -> grupo), se a produção quiser contar diferente do cadastro do sistema de produção. Vazio =
# o cadastro do sistema de produção de hoje vale. Ex.: a base (cópia antiga do cadastro) contava 0232 MANUTENCAO PREVENTIVA como
# parada planejada; no sistema de produção de hoje ela é do grupo MANUTENCAO: {"MANUTENCAO PREVENTIVA": "PARADA PLAN"}.
GRUPO_DO_CODIGO = {}
GRUPO_FORA_DE_TURNO = "FORA DE TURNO"
GRUPO_PARADA_PLANEJADA = "PARADA PLAN"
GRUPO_SETUP = "SETUP"
# Tempo de carga = horas − Fora de Turno − Parada Planejada I, pela CLASSIFICAÇÃO do código no sistema de produção. A Parada
# Planejada II (setup, refeição) continua na carga.
CLASSIFICACAO_FORA_DE_TURNO = "Tempo fora Turno"
CLASSIFICACAO_PLANEJADA_I = "Parada Planejada I"
# Códigos que também saem do tempo de carga (coluna "Ociosidade"); a ociosidade saiu do OEE (chefia, 2026-11-23).
# Regra editável `oee.codigos_fora_da_carga`: lista vazia = a ociosidade volta a contar como improdutivo.
CODIGOS_FORA_DA_CARGA = ("OCIOSIDADE",)
CODIGO_SETUP = "SETUP"                 # a quantidade de setups conta os trechos com este código
CLASSIFICACAO_PRODUTIVA = "Produção"  # = Classificacao3 PRODUTIVO em todos os trechos de status (conferido)

# Base Apontamentos: horas destes códigos ficam fora do OEE.
CODIGOS_FORA_DO_OEE = ("0025", "0044", "0045", "0350", "0500")
CODIGO_QTD_SETUP = "QA"                # a quantidade de setups conta os apontamentos com este código
CODIGO_SEM_VIRANDO = "AG"              # o desperdício virando deste código não entra
# classificacao3 -> classe da base (sem diferenciar maiúsculas, como o SUMIFS)
CLASSES_APONTAMENTOS = {"produtivo": "produtivo", "setup": "setup", "improdutivo": "improdutivo",
                   "parada planejada": "planejada", "ociosidade": "ociosidade"}

# Grupo das horas improdutivas da base Apontamentos (aba "Aux." da base: classificação do código -> grupo dos gráficos).
GRUPO_DA_CLASSIFICACAO = {
    "acerto": "-", "acerto de cor": "-", "ag preparação": "DEMAIS", "ag. atend. manut": "MANUTENÇÃO",
    "ag. codigos inkjet": "DEMAIS", "ag. hot stamping": "AG. CV", "aguardando bobina": "DEMAIS",
    "aguardando corte e vinco": "AG. CV", "aguardando destaque": "AG. Destaque 01 02", "aguardando offset": "AG. OFFSET",
    "ajuste de cor na pré-impressão": "DEMAIS", "ajuste de registro - variação": "DEMAIS", "aprovar maquina": "DEMAIS",
    "cortando padrão de cores": "DEMAIS", "escolha/revisão": "DEMAIS", "falha no corte": "DEMAIS",
    "falta de energia": "DEMAIS", "falta informação": "DEMAIS", "falta material": "MATERIAL", "falta pessoal": "DEMAIS",
    "fita riscando - ajuste": "DEMAIS", "lav. cont. press": "DEMAIS", "lavag (em proces": "DEMAIS",
    "lavag blanqueta": "DEMAIS", "lavagem de coleiro programada": "DEMAIS", "limpeza": "DEMAIS",
    "manutenção eletr": "MANUTENÇÃO", "manutenção mecan": "MANUTENÇÃO", "máq. parada (pcp)": "DEMAIS",
    "montagem faca": "DEMAIS", "organização p/ troca de serviço": "DEMAIS", "padrão de cor": "DEMAIS",
    "pingo de verniz": "DEMAIS", "prob destacador": "ACESSÓRIOS", "problema acerto": "ACESSÓRIOS",
    "problema borrach": "DEMAIS", "problema cartão": "CARTÃO", "problema chapa": "CHAPAS",
    "problema clichês": "ACESSÓRIOS", "problema com a cola": "DEMAIS", "problema com a logística": "DEMAIS",
    "problema com caída": "DEMAIS", "problema com máq. codificação": "DEMAIS", "problema com separador": "ACESSÓRIOS",
    "problema de faca": "DEMAIS", "problema margeação (ent/saída)": "DEMAIS", "problema na ar": "MANUTENÇÃO",
    "problema tinta": "DEMAIS", "problema verniz": "DEMAIS", "problemas com aparas": "DEMAIS",
    "procurando servi": "PROC. SERV", "quebra da fita": "DEMAIS", "quebra de emenda": "DEMAIS", "refeição": "DEMAIS",
    "regulagem do grupo impressor": "REGULAGEM", "regulagem no cartoon pack": "REGULAGEM",
    "regulagem no coleiro (disco/hhs)": "REGULAGEM", "regulagem no sistema de molha": "REGULAGEM",
    "regulagem no sistema de verniz": "REGULAGEM", "regulagem sistema de alimentaç": "REGULAGEM",
    "regulagem sistema de recepção": "REGULAGEM", "regulagem sistema de secagem": "REGULAGEM",
    "regulagem transporte de folhas": "REGULAGEM", "res. bor. verviz": "DEMAIS", "retrabalh": "DEMAIS",
    "serviços diversos (apoio aos outros setores)": "DEMAIS", "troca calço blan": "DEMAIS", "troca da fita": "DEMAIS",
    "troca de correia": "DEMAIS",
}


def maquinas_do_modelo(modelo):
    """chave (maiúsculas) -> (setor, máquina) do cadastro."""
    return {m.chave.upper(): (s, m) for s in modelo.setores for m in s.maquinas}


# ------------------------------------------------------------------ regras editáveis (services/regras.py, grupo "oee")
# O Standard e as metas de cada máquina e de cada setor viram a regra "tabela" `oee.producao` / `oee.apontamentos` (linha =
# máquina, ou "Setor: nome"; campo = Standard ou uma meta). Os valores do código acima são o PADRÃO: o que foi salvo na
# tela vale por cima, na hora (a tela reaplica a cada cálculo). Quais máquinas pertencem a cada base é outra regra
# (`oee.maquinas_producao/apontamentos`, vale na próxima carga, porque o preparo da carga filtra a tabela lida).
PREFIXO_SETOR = "Setor: "
# campo da tabela -> atributo de Metas (as metas são proporções, 0,646 = 64,6%; setup em minutos)
CAMPO_DA_META = {"setup": "setup_min", "disp": "disponibilidade", "disp_lim": "disponibilidade_limite",
                 "ger": "meta_gerencial", "perf": "performance", "perf_lim": "performance_limite",
                 "qual": "qualidade", "qual_lim": "qualidade_limite", "oee": "oee", "oee_lim": "oee_limite"}
_PROPORCAO = (0, 1, "num")
# campo -> (mínimo, máximo, "pos" = maior que o mínimo | "num" = a partir do mínimo, rótulo)
_CAMPOS = {
    "standard": (0, 100000, "pos", "Standard"), "setup": (0, 600, "num", "Setup (min)"),
    "ger": (0, 100000, "pos", "Meta gerencial"),
    "disp": (*_PROPORCAO, "Disponibilidade"), "disp_lim": (*_PROPORCAO, "Disponibilidade (limite)"),
    "perf": (*_PROPORCAO, "Performance"), "perf_lim": (*_PROPORCAO, "Performance (limite)"),
    "qual": (*_PROPORCAO, "Qualidade"), "qual_lim": (*_PROPORCAO, "Qualidade (limite)"),
    "oee": (*_PROPORCAO, "OEE"), "oee_lim": (*_PROPORCAO, "OEE (limite)"),
}
# A base Produção não tem limite (abaixo da meta = abaixo); na base Apontamentos a Performance é DERIVADA (Meta Ger. ÷ Standard,
# como a base), então só o limite dela é editável.
CAMPOS_DA_BASE = {
    "producao": ("standard", "setup", "disp", "ger", "perf", "qual", "oee"),
    "apontamentos": ("standard", "setup", "disp", "disp_lim", "ger", "perf_lim", "qual", "qual_lim", "oee", "oee_lim"),
}


def campos_da_base(chave):
    return {c: _CAMPOS[c] for c in CAMPOS_DA_BASE[chave]}


def _linha_de(standard, metas, chave_base):
    """{campo: valor} só do que existe (None fica de fora), com os campos que a base edita."""
    linha = {}
    if standard is not None:
        linha["standard"] = standard
    for campo in CAMPOS_DA_BASE[chave_base]:
        atributo = CAMPO_DA_META.get(campo)
        valor = getattr(metas, atributo) if atributo else None
        if valor is not None:
            linha[campo] = valor
    return linha


def tabela_padrao(chave):
    """A tabela do código: máquina -> {campo: valor} e "Setor: nome" -> {...} (setor sem nada definido não entra)."""
    tabela = {}
    for setor in MODELOS[chave].setores:
        for m in setor.maquinas:
            tabela[m.chave] = _linha_de(m.standard, m.metas, chave)
        linha = _linha_de(setor.standard, setor.metas, chave)
        if linha:
            tabela[PREFIXO_SETOR + setor.nome] = linha
    return tabela


def todas_as_maquinas():
    """chave (maiúsculas) -> (base de origem, setor de origem, máquina do código), das duas bases."""
    return {m.chave.upper(): (modelo.chave, setor, m) for modelo in MODELOS.values()
            for setor in modelo.setores for m in setor.maquinas}


def maquinas_da_base(chave):
    """As chaves das máquinas da base no código (o padrão da regra `oee.maquinas_<base>`)."""
    return [m.chave for s in MODELOS[chave].setores for m in s.maquinas]


def todas_as_chaves():
    """As máquinas das duas bases, na ordem do código (as que podem ser listadas numa base)."""
    return [m.chave for modelo in MODELOS.values() for s in modelo.setores for m in s.maquinas]


def _metas_da_linha(linha, chave_base, standard):
    valores = {atributo: linha.get(campo) for campo, atributo in CAMPO_DA_META.items()}
    if chave_base == "apontamentos":     # derivada, como na base: Meta Ger. ÷ Standard
        ger = valores["meta_gerencial"]
        valores["performance"] = round(ger / standard, 4) if ger and standard else None
    return Metas(**valores)


def _maquina_com(m, origem, linha):
    if linha is None:
        return m
    standard = linha.get("standard")
    return Maquina(m.chave, m.nome, standard, _metas_da_linha(linha, origem, standard))


def reaplicar(modelo, tabelas):
    """O mesmo modelo (as mesmas máquinas em cada setor) com o Standard e as metas das tabelas (`oee.producao` e
    `oee.apontamentos`, já com o que foi salvo). A máquina vale pela tabela da base em que ela existe no código; o setor,
    pela tabela do modelo. Linha que a tabela não tem fica como está."""
    origem = todas_as_maquinas()
    tabela_do_modelo = tabelas.get(modelo.chave, {})
    setores = []
    for setor in modelo.setores:
        maquinas = []
        for m in setor.maquinas:
            de = origem.get(m.chave.upper())
            maquinas.append(_maquina_com(m, de[0], tabelas.get(de[0], {}).get(m.chave)) if de else m)
        linha = tabela_do_modelo.get(PREFIXO_SETOR + setor.nome)
        if linha is not None:
            standard = linha.get("standard")
            setor = replace(setor, standard=standard, metas=_metas_da_linha(linha, modelo.chave, standard))
        setores.append(replace(setor, maquinas=tuple(maquinas)))
    return replace(modelo, setores=tuple(setores))


def montar_modelo(chave, lista, tabelas):
    """O modelo da base `chave` só com as máquinas de `lista` (as chaves, sem diferenciar maiúsculas), cada uma no setor
    em que está no código (a que vem da outra base vai para o setor de mesmo nome, criado se faltar), com as tabelas."""
    quer = {x.upper() for x in lista}
    base = MODELOS[chave]
    por_nome = {}
    candidatas = [(s, m) for s in base.setores for m in s.maquinas]
    candidatas += [(o[1], o[2]) for o in todas_as_maquinas().values() if o[0] != chave]
    for setor, m in candidatas:
        if m.chave.upper() not in quer:
            continue
        if setor.nome not in por_nome:
            do_modelo = next((s for s in base.setores if s.nome == setor.nome), None)
            por_nome[setor.nome] = (do_modelo or replace(setor, maquinas=(), metas=Metas(), standard=None), [])
        por_nome[setor.nome][1].append(m)
    nomes_do_modelo = [s.nome for s in base.setores]
    ordem = [n for n in nomes_do_modelo if n in por_nome] + [n for n in por_nome if n not in nomes_do_modelo]
    setores = tuple(replace(por_nome[n][0], maquinas=tuple(por_nome[n][1])) for n in ordem)
    return reaplicar(replace(base, setores=setores), tabelas)


def grupos_conhecidos():
    """Os grupos que o OEE conhece (os fixos da conta, os da aba Códigos e os da aba Aux. da base)."""
    return tuple(sorted({GRUPO_FORA_DE_TURNO, GRUPO_PARADA_PLANEJADA, GRUPO_SETUP, "PARADA NAO PLAN", "MANUTENCAO",
                         "PRODUCAO", *CODIGO_DO_GRUPO.values(), *GRUPO_DA_CLASSIFICACAO.values()}))
