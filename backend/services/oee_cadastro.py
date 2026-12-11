"""Cadastro do OEE (tela "OEE"): setores, máquinas, Standard e metas de cada base, copiados das duas planilhas que a tela
substitui (outubro/2026). Design em docs/superpowers/specs/2026-10-21-oee-design.md.

- Base Produção  = "10-26_OEE Matriz_Mensal (Produção).xlsm" (abas OEE mensal/diário e METAS) e, para Planta Filial, "11.2026_OEE Mensal
  (Produção).xlsm" (mesmas abas; 2026-11-24). Linha = máquina × turma. Os setores de Planta Filial levam " · Planta Filial" no nome
  (os de Planta Matriz têm o mesmo nome: sem o sufixo, "Ambas" misturava os dois).
- Base Apontamentos = "OEE - Overall Equipment Effectiveness - mensal_10.2026.xlsb" (abas OEE-MÊS, OEE-Diário e Meta).
  Linha = máquina × turno.

O que foi corrigido em relação às planilhas está marcado com "Corrigido:" (decisão do usuário, 2026-10-21: "pode corrigir
os erros"). Máquina que saiu da fábrica (Impressora 25, Máquina 04; usuário, 2026-10-21) não entra. Meta vazia = a planilha não tem.

Mudar uma meta ou um Standard = mudar aqui (e reiniciar o servidor). A chave da máquina é o nome na base (Produção ou
apontamento), comparado sem diferenciar maiúsculas, como o SUMIFS da planilha.
"""
from dataclasses import dataclass, field, replace


@dataclass(frozen=True)
class Metas:
    """Metas de uma linha da planilha. Proporções (0,646 = 64,6%); setup em minutos. `*_limite` = o limite inferior do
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
    chave: str                             # nome na base (CodRecurso do Produção ou do apontamento)
    nome: str                              # como a planilha chama a máquina
    standard: float = None                 # velocidade nominal (peças/h; m/min na colagem do Apontamentos)
    metas: Metas = field(default_factory=Metas)


@dataclass(frozen=True)
class Setor:
    nome: str
    maquinas: tuple
    metas: Metas = field(default_factory=Metas)
    standard: float = None                 # o Standard do setor que a planilha mostra (referência)
    sem_performance: bool = False          # base Produção, colagem: Standard em m/min sem os metros na base = "—"
    em_metros: bool = False                # base Apontamentos, colagem: performance em metros por minuto


@dataclass(frozen=True)
class Modelo:
    chave: str                             # "producao" / "apontamentos"
    nome: str                              # nome da aba na tela
    planilha: str                          # a planilha que ele substitui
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
# Standard, Meta Ger. e Performance (meta) = os da planilha; Disponibilidade, Qualidade e OEE = aba METAS (offsets) ou
# os números da linha (corte e vinco, colagem). Corrigido: a meta de Qualidade das offsets é a da coluna Qualidade da
# aba METAS (a planilha puxava a coluna da Disponibilidade, VLOOKUP(...;7)); o total do OFFSET VLF usa a linha
# "OFFSET VLF" da aba METAS (a planilha puxava a do OFFSET 3B).

def _producao(chave, std, ger, perf, setup, disp, qual, oee):
    return Maquina(chave, chave, std, _m(setup=_hm(setup), disp=disp, ger=ger, perf=perf, qual=qual, oee=oee))


Produção = Modelo("producao", "Base Produção", "10-26_OEE Matriz_Mensal (Produção).xlsm + 11.2026_OEE Mensal (Produção).xlsm (Planta Filial)", "oee_producao",
             "turma", (
    Setor("IMPRESSÃO OFFSET 3B", (
        _producao("Impressora 03", 16000, 7000, 0.6667, "1:20", 0.646, 0.98, 0.372),
        _producao("Impressora 04", 16000, 8600, 0.5929, "1:45", 0.598, 0.975, 0.27),
        _producao("Impressora 05", 16000, 8700, 0.56, "1:22", 0.743, 0.977, 0.278),
    ), _m(setup=_hm("1:21"), disp=0.5449, ger=8100, perf=0.6315, qual=0.979, oee=0.315), standard=16000),
    Setor("IMPRESSÃO OFFSET VLF", (
        _producao("Impressora 01", 18000, 12500, 0.8, "1:00", 0.6806, 0.983, 0.469),
        _producao("Impressora 02", 18000, 14000, 0.6944, "1:00", 0.6806, 0.983, 0.469),
    ), _m(setup=_hm("1:04:05"), disp=0.6978, ger=12100, perf=0.7437, qual=0.983, oee=0.469), standard=18000),
    Setor("CORTE E VINCO 3B", (
        _producao("Corte e Vinco 18", 8000, 4500, 0.575, "1:35", 0.6544, 0.9989, 0.39),
        _producao("Corte e Vinco 12", 8000, 4650, 0.575, "1:55", 0.714, 0.9989, 0.404),
        _producao("Impressora 10", 7000, 4600, 0.5625, "1:55", 0.5716, 0.9989, 0.364),
        _producao("Corte e Vinco 21", 9000, 4650, 0.575, "1:55", 0.714, 0.9989, 0.404),
        _producao("Impressora 24", 7000, 4600, 0.5625, "1:55", 0.5716, 0.9989, 0.364),
        _producao("Corte e Vinco 17", 8000, 4600, 0.5625, "1:55", 0.5716, 0.9989, 0.364),
        _producao("Corte e Vinco 15", 8000, 4600, 0.575, "1:45", 0.6196, 0.9978, 0.344),
        # Novacut 13, Impressora 07 e Speria 3: a planilha tem 0% de meta de disponibilidade (meta não preenchida).
        _producao("Corte e Vinco 16", 8000, 3650, 0.5, "1:55", None, 0.9978, 0.409),
        _producao("Impressora 07", 7000, 3650, 0.5, "1:55", None, 0.9978, 0.409),
        _producao("Impressora 08", 7000, 3650, 0.5, "1:55", None, 0.9978, 0.409),
    ), _m(setup=_hm("1:46"), disp=0.6439, ger=4408, perf=0.6088, qual=0.9989, oee=0.3841), standard=7800),
    Setor("COLAGEM 300 M/MIN", (
        _producao("Colagem 08", 300, 81, 0.27, "2:10", 0.833, 0.992, 0.222),
        _producao("Colagem 09", 300, 96, 0.32, "1:39", 0.811, 0.994, 0.259),
        _producao("Colagem 01", 300, 157, 0.5233, "1:37", 0.798, 0.995, 0.415),
        _producao("Corte e Vinco 13", 300, 218, 0.7267, "1:11", 0.872, 0.994, 0.631),
    ), _m(setup=_hm("1:51"), disp=0.803, ger=150, perf=0.5, qual=0.993, oee=0.4), standard=300, sem_performance=True),
    Setor("COLAGEM 450 M/MIN", (
        _producao("Colagem 04", 450, 201, 0.4467, "2:06", 0.8, 0.999, 0.385),
        _producao("Colagem 05", 450, 201, 0.4467, "2:06", 0.8, 0.999, 0.385),
        _producao("Colagem 02", 450, 350, 0.7778, "2:25", 0.776, 0.991, 0.279),
        _producao("Colagem 03", 450, 350, 0.7778, "2:25", 0.776, 0.991, 0.279),
    ), _m(setup=_hm("2:25"), disp=0.788, ger=300, perf=0.6667, qual=0.995, oee=0.332), standard=450, sem_performance=True),
    # ---- Planta Filial (planilha "11.2026_OEE Mensal (Produção).xlsm", aba OEE mensal; conferida em 2026-11-24). Standard e Meta Ger.
    # = os da linha da planilha; setup = o que a coluna mostra (nas Bobst 142 V, 145 1 e 145 2 ele é digitado na linha,
    # não vem da aba METAS); disponibilidade, performance, qualidade e OEE = aba METAS (a colagem traz os números na
    # linha). Impressora 26 e Bobst E estão na planilha sem CodRecurso (#N/A) e não entram. "Fora do OEE" não existe aqui.
    Setor("IMPRESSÃO OFFSET 3B · Planta Filial", (
        _producao("Impressora 16", 10500, 7900, 0.752, "1:30", 0.421, 0.98, 0.31),
        _producao("Impressora 17", 14000, 8900, 0.636, "1:40", 0.4, 0.975, 0.267),
        _producao("Impressora 18", 15000, 8700, 0.627, "1:30", 0.361, 0.977, 0.235),
    ), _m(setup=_hm("1:32"), disp=0.394, ger=8733, perf=0.692, qual=0.978, oee=0.267), standard=13166.67),
    Setor("IMPRESSÃO OFFSET VLF · Planta Filial", (
        _producao("Impressora 12", 15000, 12000, 0.8, "1:00", 0.536, 0.983, 0.451),
        _producao("Impressora 13", 18000, 12500, 0.694, "0:50", 0.556, 0.982, 0.39),
        _producao("Impressora 11", 18000, 13500, 0.75, "0:40", 0.573, 0.982, 0.425),
    ), _m(setup=_hm("0:46"), disp=0.555, ger=12667, perf=0.771, qual=0.983, oee=0.42), standard=17000),
    Setor("CORTE E VINCO 3B · Planta Filial", (
        _producao("Impressora 27", 8000, 4500, 0.575, "1:35", 0.6544, 0.9989, 0.39),
        _producao("Impressora 14", 8000, 4100, 0.51, "2:35", 0.63, 0.9989, 0.314),
        _producao("Corte e Vinco 09", 8000, 4200, 0.53, "2:10", 0.56, 0.999, 0.288),
        _producao("Corte e Vinco 10", 8000, 4700, 0.59, "2:10", 0.58, 0.999, 0.329),
    ), _m(setup=_hm("2:16"), disp=0.59, ger=4343, perf=0.54, qual=0.999, oee=0.32), standard=8000),
    Setor("CORTE E VINCO VLF · Planta Filial", (
        _producao("Corte e Vinco 07", 6000, 3500, 0.58, "3:30", 0.69, 1.0, 0.419),
        _producao("Corte e Vinco 08", 8000, 4100, 0.51, "2:25", 0.71, 1.0, 0.362),
        _producao("Máquina 01", 8500, 4300, 0.47, "3:10", 0.75, 1.0, 0.312),
        _producao("Impressora 21", 9500, 4000, 0.45, "2:30", 0.69, 1.0, 0.349),
        _producao("Impressora 22", 9500, 4500, 0.53, "2:45", 0.66, 0.9999, 0.355),
        _producao("Impressora 23", 9500, 4500, 0.47, "3:30", 0.68, 1.0, 0.321),
    ), _m(setup=_hm("2:55"), disp=0.7, ger=4180, perf=0.5, qual=0.9997, oee=0.351), standard=8500),
    Setor("COLAGEM 300 M/MIN · Planta Filial", (
        _producao("Corte e Vinco 04", 300, 81, 0.27, "2:10", 0.833, 0.992, 0.222),
        _producao("Corte e Vinco 14", 300, 96, 0.32, "1:39", 0.811, 0.994, 0.259),
        _producao("Corte e Vinco 05", 300, 157, 0.5233, "1:37", 0.798, 0.995, 0.415),
        _producao("Corte e Vinco 06", 300, 218, 0.7267, "1:11", 0.872, 0.994, 0.631),
        _producao("Colagem 11", 300, 69, 0.23, "2:25", 0.745, 0.989, 0.171),
        _producao("Colagem 12", 300, 109, 0.3633, "2:06", 0.776, 0.991, 0.279),
        _producao("Colagem 10", 300, 69, 0.23, "2:25", 0.745, 0.989, 0.171),
    ), _m(setup=_hm("1:51"), disp=0.803, ger=150, perf=0.5, qual=0.993, oee=0.4), standard=300, sem_performance=True),
    Setor("COLAGEM 450 M/MIN · Planta Filial", (
        # A Expertfold 13 também está na planilha de Planta Filial (_producao("Colagem 06", 450, 201, 0.4467, "2:06", 0.8, 0.999,
        # 0.385)), mas já é a única máquina da colagem da base Apontamentos (em metros): uma máquina aparece numa base só
        # (usuário, 2026-10-21). Quem decidir levá-la para o Produção tira "COL 06-A" da Apontamentos e põe esta linha aqui.
        _producao("Colagem 07", 450, 201, 0.4467, "2:06", 0.8, 0.999, 0.385),
        _producao("Colagem 13", 450, 201, 0.4467, "2:06", 0.8, 0.999, 0.385),
        _producao("Máquina 05", 450, 350, 0.7778, "2:25", 0.776, 0.991, 0.279),
    ), _m(setup=_hm("2:25"), disp=0.788, ger=300, perf=0.6667, qual=0.995, oee=0.332), standard=450, sem_performance=True),
))

# ------------------------------------------------------------------ base Apontamentos
# Só as máquinas que estão SÓ nesta planilha (decisão do usuário, 2026-10-21: "no Base Apontamentos deve mostrar só as
# máquinas que estão na planilha, sem as que estão no Base Produção"): impressoras, Impressora 01, Ambitions, Amazon 15 e
# Expertfold 16/19 ficam só na base Produção. As de corte e vinco que estavam na planilha sem nenhuma fórmula (Novacut 3 e 4,
# Bobst 102 E2, Visioncut, Bobst 102 E) também.
# Metas = as da aba OEE-MÊS (corte e vinco) e da OEE-Diário (colagem); meta de OEE = aba "Meta" (coluna OEE) quando ela
# tem a máquina, senão o número da linha. Meta de performance = Meta Ger. ÷ Standard (como a planilha); limite da
# performance = o fator do "limite" da velocidade (AF × fator). Acopladora 01, abastecimento, destaque e codificadora:
# só disponibilidade e qualidade (sem Standard nem metas na planilha).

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


APONTAMENTOS = Modelo("apontamentos", "Base Apontamentos", "OEE - Overall Equipment Effectiveness - mensal_10.2026.xlsb", "oee_apontamentos",
                 "turno", (
    Setor("CORTE E VINCO", (
        _met("IMP 15-A", "IMP 15-A", 7000, 4106, 0.608, "2:36", 0.703, 0.663, 0.999, 0.999, None, 0.403),
        _met("IMP 06-A", "IMP 06-A", 9000, 5659, 0.577, "1:29", 0.794, 0.728, 0.999, 0.999, None, 0.42),
    ), _met_setor(8143, 5037, 0.549, "2:10", 0.707, 0.636, 0.999, 0.999, 0.337, 0.349), standard=8143),
    Setor("ACABAMENTO", (_met("Acopladora 01", "Acopladora 01"),)),
    Setor("ABASTECIMENTO", (
        _met("LAM 01-A", "Laminadora 1"), _met("LAM 02-A", "Laminadora 2"),
        _met("CV 02-A", "Corte e Vinco 02"), _met("CV 03-A", "Marquip"),
    )),
    Setor("Destaque 01 02", (_met("Destaque 01 01-A", "Destaque 01 Fil"),)),
    Setor("CODIFICADORA", (_met("Codificadora 01", "Codificadora"),)),
    # Uma máquina só no setor: as metas do setor são as dela.
    Setor("COLAGEM 450 M/MIN", (
        _met("COL 06-A", "Expertfold 13", 450, 272, 0.488, "0:55", 0.84, 0.806, 0.998, 0.999, 0.57, 0.393),
    ), _met_setor(450, 272, 0.488, "0:55", 0.84, 0.806, 0.998, 0.999, 0.57, 0.393), standard=450, em_metros=True),
))

MODELOS = {"producao": Produção, "apontamentos": APONTAMENTOS}

# ------------------------------------------------------------------ regras das bases
# Base Produção: o grupo de cada código é o GrupoStatus da view com o NOME trocado pelo CÓDIGO do grupo, como na aba "Códigos"
# da planilha (a view traz o nome; a planilha comparava o código).
CODIGO_DO_GRUPO = {"PARADA PLANEJADA": "PARADA PLAN", "PARADA NAO PLANEJADA": "PARADA NAO PLAN"}
GRUPO_GENERICO = "GRUPO DE STATUS DE RECURSO"     # o código é o próprio grupo (FORA DE TURNO, SETUP, PRODUCAO...)
# Forçar o grupo de um código (DescStatus -> grupo), se a produção quiser contar diferente do cadastro do Produção. Vazio =
# o cadastro do Produção de hoje vale. Ex.: a planilha (cópia antiga do cadastro) contava 0232 MANUTENCAO PREVENTIVA como
# parada planejada; no Produção de hoje ela é do grupo MANUTENCAO: {"MANUTENCAO PREVENTIVA": "PARADA PLAN"}.
GRUPO_DO_CODIGO = {}
GRUPO_FORA_DE_TURNO = "FORA DE TURNO"
GRUPO_PARADA_PLANEJADA = "PARADA PLAN"
GRUPO_SETUP = "SETUP"
# Tempo de carga = horas − Fora de Turno − Parada Planejada I, pela CLASSIFICAÇÃO do código no Produção (pedido da chefia,
# 2026-11-23; antes era só o grupo PARADA PLANEJADA, que deixava a MANUTENCAO PREVENTIVA dentro da carga). A Parada
# Planejada II (setup, refeição) continua na carga.
CLASSIFICACAO_FORA_DE_TURNO = "Tempo fora Turno"
CLASSIFICACAO_PLANEJADA_I = "Parada Planejada I"
# Códigos que também saem do tempo de carga (coluna "Ociosidade"); a ociosidade saiu do OEE (chefia, 2026-11-23).
# Regra editável `oee.codigos_fora_da_carga`: lista vazia = a ociosidade volta a contar como improdutivo.
CODIGOS_FORA_DA_CARGA = ("OCIOSIDADE",)
CODIGO_SETUP = "SETUP"                 # a quantidade de setups conta os trechos com este código
CLASSIFICACAO_PRODUTIVA = "Produção"  # = Classificacao3 PRODUTIVO em todos os trechos de status (conferido)

# Base Apontamentos: horas destes códigos ficam fora do OEE (mas no total para o fechamento de custos): 0025 PROBLEMA COM O
# CARTAO, 0044 REFEICAO/CAFE, 0045 FALTA SERVICO, 0350 (não existe mais no cadastro), 0500 ESCOLHA/REVISAO EM MÁQUINA.
CODIGOS_FORA_DO_OEE = ("0025", "0044", "0045", "0350", "0500")
CODIGO_QTD_SETUP = "QA"                # a quantidade de setups conta os apontamentos com este código
CODIGO_SEM_VIRANDO = "AG"              # o desperdício virando deste código não entra
# classificacao3 -> classe da planilha (sem diferenciar maiúsculas, como o SUMIFS)
CLASSES_APONTAMENTOS = {"produtivo": "produtivo", "setup": "setup", "improdutivo": "improdutivo",
                   "parada planejada": "planejada", "ociosidade": "ociosidade"}

# Grupo das horas improdutivas da base Apontamentos (aba "Aux." da planilha: classificação do código -> grupo dos gráficos).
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
# como a planilha), então só o limite dela é editável.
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
    if chave_base == "apontamentos":     # derivada, como na planilha: Meta Ger. ÷ Standard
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
    """Os grupos que o OEE conhece (os fixos da conta, os da aba Códigos e os da aba Aux. da planilha)."""
    return tuple(sorted({GRUPO_FORA_DE_TURNO, GRUPO_PARADA_PLANEJADA, GRUPO_SETUP, "PARADA NAO PLAN", "MANUTENCAO",
                         "PRODUCAO", *CODIGO_DO_GRUPO.values(), *GRUPO_DA_CLASSIFICACAO.values()}))
