"""
Gera bases SINTÉTICAS de demonstração em data/demo/, com a MESMA estrutura das reais:

    Dados Trafego.xlsx      aba Plan1        cabeçalho na linha 1  (numordem, qtdtotal, nomecliente, situacao, cancelado, cpa,
                                             e, só no demo, as colunas que só o banco tem: datas de emissão e encerramento
                                             e os paletes sem NF)
    Base Producao.xlsx           aba Consulta1    cabeçalho na linha 4  (3 linhas auxiliares antes)
                            aba Perdas por etapa  cabeçalho na linha 1 (SÓ no demo: no real, só o banco tem)
                            aba Materiais    arte, tintas e lotes de cada OP (SÓ no demo: no real, só o banco tem)
                            aba Lotes        entradas (NF de compra), requisições para máquina e NF de venda de cada
                                             lote (SÓ no demo: no real, só o banco tem)
                            aba Atendimento  cartão em folha atendido para cada OP e o fator de embalagens por folha
                                             (SÓ no demo: no real, só o banco tem)
                            aba OEE Produção      OEE, base Produção: horas e peças por máquina × turma × dia (SÓ no demo)
    artes/<estrutura>.png   imagens de exemplo das artes (no real, data/demo/artes)
    conexoes-consultas.xlsx aba SQL Apontamentos  cabeçalho na linha 1
                            aba OEE Apontamentos  OEE, base Apontamentos: apontamentos por máquina × turno × dia (SÓ no demo)

Serve para testar a interface e rodar os testes sem acesso às unidades S:, Q: e P:.
Nenhum dado real é usado (clientes, produtos, operadores, fornecedores, NFs e OCs são inventados), exceto os casos
fixos de referência (OP 900001 e 900002), também inventados.

    python scripts/gerar_dados_demo.py            # ~2.500 OPs
    python scripts/gerar_dados_demo.py 8000       # quantidade de OPs à escolha
"""
import random
import re
import sys
import zlib
from datetime import datetime, timedelta
from pathlib import Path

import pandas as pd

RAIZ = Path(__file__).resolve().parent.parent
PASTA = RAIZ / "data" / "demo"

# (nome no sistema de produção, nome no Apontamentos) — só equivalências confirmadas do projeto + nomes iguais nas duas fontes.
MAQUINAS = [
    ("Impressora 01", "IMP 01-A"), ("Impressora 02", "IMP 02-A"), ("Impressora 03", "IMP 03-A"),
    ("Colagem 02", "COL 02-A"), ("Colagem 03", "COL 03-A"),
    ("Colagem 04", "COL 04-A"), ("Colagem 05", "COL 05-A"),
    ("Corte e Vinco 01", "CV 01-A"), ("Impressora 06", "IMP 06-A"), ("Impressora 07", "IMP 07-A"),
    ("Corte e Vinco 02", "CV 02-A"), ("Laminadora 01", "LAM 01-A"), ("Laminadora 02", "LAM 02-A"),
    ("Corte e Vinco 03", "CV 03-A"), ("Corte e Vinco 12", "Corte e Vinco 12"), ("Corte e Vinco 10", "Corte e Vinco 10"),
    # Planta Filial (backend/services/maquinas.py: PLANTA_DA_MAQUINA)
    ("Impressora 12", "IMP 12-A"), ("Impressora 13", "IMP 13-A"), ("Impressora 16", "IMP 16-A"), ("Impressora 17", "IMP 17-A"),
    ("Corte e Vinco 09", "CV 09-A"), ("Corte e Vinco 04", "CV 04-A"), ("Corte e Vinco 07", "CV 07-A"),
    ("Colagem 06", "COL 06-A"), ("Colagem 07", "COL 07-A"),
]
IMPRESSAO = ["Impressora 01", "Impressora 02", "Impressora 03", "Impressora 06", "Impressora 07"]
ACABAMENTO = ["Colagem 02", "Colagem 03", "Colagem 04", "Colagem 05", "Laminadora 01", "Laminadora 02"]
CORTE = ["Corte e Vinco 12", "Corte e Vinco 10", "Corte e Vinco 02", "Corte e Vinco 03", "Corte e Vinco 01"]   # a Corte e Vinco 01 fica em Planta Filial
# As duas plantas: as listas acima são (quase todas) de Planta Matriz; estas, de Planta Filial.
IMPRESSAO_FILIAL = ["Impressora 12", "Impressora 13", "Impressora 16", "Impressora 17"]
CORTE_FILIAL = ["Corte e Vinco 09", "Corte e Vinco 04", "Corte e Vinco 07", "Corte e Vinco 01"]
ACABAMENTO_FILIAL = ["Colagem 06", "Colagem 07"]
TRAVADAS = (900001, 900002, 900003)
NOME_APONTAMENTOS = dict(MAQUINAS)

CLIENTES = ["Farma Ômega", "Farma Alfa", "Cosméticos Beta", "Alimentos Gama", "Laboratório Delta", "Higiene Épsilon",
            "Bebidas Zeta", "Nutrição Eta", "Dermo Theta", "Vida Iota", "Casa Kappa", "Pet Lambda"]
PRODUTOS = ["Cartucho 12 comp.", "Caixa dobrável 250g", "Display de balcão", "Estojo 300g", "Rótulo adesivo",
            "Cartucho 30 comp.", "Caixa de remessa", "Bula dobrada"]
TURNOS = ["1", "2", "3"]
TURMAS = ["A", "B", "C", "D"]
OPERADORES = ["M. Souza", "R. Lima", "T. Alves", "J. Prado", "C. Nunes", "A. Ribeiro", "L. Moraes", "P. Duarte"]
MOTIVOS = ["Setup de máquina", "Refile", "Defeito de impressão", "Quebra de vinco"]
MOTIVOS_PRODUCAO = ["VIRANDO", "SETUP", "VINCO ESTOURADO", "PROBLEMA NO CARTAO"]   # DescDet das linhas de detalhe da perda
AGORA = datetime(2026, 9, 30, 11, 0)
UNIDADES = ["Hortolândia", None, "Curitiba", None, "Manaus", "Recife"]   # None = mesmo nome do sistema de produção

PRODUCAO_COLUNAS = ["NumOrdem", "CodRecurso", "QtdeProduzida", "QtdPlanejada", "Cliente", "Descricao3", "NomeOperacao",
               "Faca", "Turno", "Turma", "NomeOperador", "Qtd do refugo", "DescDet", "Data",
               "DescStatus", "GrupoStatus", "Classificacao", "dtinicio", "dtfim", "RunSpeed", "CodSetor"]

# Trechos de status do sistema de produção (tela Setup), com os nomes reais. (tipo, minutos mín., máx.) por família de máquina.
SETUP_IMPRESSAO = [("ORGANIZACAO TROCA DE SERVICO", 2, 15), ("TROCA DE CHAPAS", 8, 30), ("LAVAGEM DE BORRACHA", 8, 25),
                   ("ACERTO DE COR E REGISTRO", 10, 45), ("CONTINUACAO SETUP", 5, 40)]
SETUP_CORTE = [("ORGANIZACAO TROCA DE SERVICO", 2, 15), ("ACERTO REPETICAO", 10, 40), ("ACERTO NOVO (FACA NOVA)", 30, 120),
               ("TROCA DE RELEVO", 5, 25)]
SETUP_ACABAMENTO = [("ORGANIZACAO TROCA DE SERVICO", 2, 12), ("ACERTO EM MAQUINA", 8, 35), ("LAVAGEM DO COLEIRO", 5, 20)]
OUTROS_STATUS = [("LIMPEZA DA MAQUINA", "OPERACIONAL", "Parada não Planejada"),
                 ("MANUTENCAO MECANICA", "MANUTENCAO", "Parada não Planejada"),
                 ("PRODUCAO", "Grupo de Status de Recurso", "Produção")]
OPERADOR_GENERICO = "Usuário padrão do DCM"
# Paradas (tela "Paradas"), com nomes reais do sistema de produção: (tipo, grupo, classificação, minutos mín., máx., peso).
PARADAS = [("LIMPEZA", "OPERACIONAL", "Parada não Planejada", 10, 60, 8),
           ("REFEICAO", "OPERACIONAL", "Parada Planejada II", 30, 75, 6),
           ("PARADA NAO IDENTIFICADA", "Grupo de Status de Recurso", "Parada não Planejada", 3, 25, 9),
           ("MANUTENCAO MECANICA", "MANUTENCAO", "Parada não Planejada", 20, 180, 3),
           ("MANUTENCAO ELETRICA", "MANUTENCAO", "Parada não Planejada", 15, 120, 2),
           ("AGUARDANDO MANUTENCAO", "MANUTENCAO", "Parada não Planejada", 10, 60, 2),
           ("FALTA DE PESSOAL", "OPERACIONAL", "Parada não Planejada", 20, 90, 2),
           ("FALTA DE MATERIAL", "ABASTECIMENTO", "Parada não Planejada", 15, 90, 2),
           ("PROBLEMA COM CARTAO", "QUALIDADE", "Parada não Planejada", 3, 20, 4),
           ("PROBLEMA COM A FACA", "OPERACIONAL", "Parada não Planejada", 5, 30, 3),
           ("ENROSCO", "OPERACIONAL", "Parada não Planejada", 2, 12, 5),
           ("MANUTENCAO PREVENTIVA", "MANUTENCAO", "Parada Planejada I", 60, 240, 1)]
DETALHES_PARADA = {"LIMPEZA": ["TROCA DE GAIOLA", None, None], "MANUTENCAO MECANICA": ["SISTEMA RECEPCAO (ESQUADROS)", None],
                   "PROBLEMA COM CARTAO": ["VARIACAO DE FORMATO", None], "PROBLEMA COM A FACA": ["TROCA DE LAMINAS", None]}


def _setups_da_maquina(maquina):
    if maquina in CORTE or maquina in CORTE_FILIAL:
        return SETUP_CORTE
    if maquina in ACABAMENTO or maquina in ACABAMENTO_FILIAL:
        return SETUP_ACABAMENTO
    return SETUP_IMPRESSAO


def add_tempos(producao, corridas, rnd):
    """Trechos de status antes de cada corrida (como no sistema de produção real: um trecho por linha, em sequência).

    Quantidade 0 e DescDet vazio: não entram em produção nem perda. Casos de propósito: trecho fora do
    turno, operador genérico, máquina sem OP, um trecho suspeito (mais de 8 h) e o código SETUP (no sistema de produção,
    do "Grupo de Status de Recurso"; é setup) no começo de 1 em cada 3 corridas.
    Devolve os trechos de cada corrida (tipo, grupo, classificação, início, fim), para as perdas por etapa.
    """
    da_corrida = []
    for n, (linha, fim, _) in enumerate(corridas):
        tipos = _setups_da_maquina(linha["CodRecurso"])
        escolhidos = [tipos[0]] + rnd.sample(tipos[1:], rnd.randint(1, len(tipos) - 1))
        trechos = []
        for tipo, minimo, maximo in escolhidos:
            trechos.append((tipo, "SETUP", rnd.uniform(minimo, maximo)))
            if rnd.random() < 0.15:   # uma parada no meio do setup (não é setup)
                outro = rnd.choice(OUTROS_STATUS[:2])
                trechos.append((outro[0], outro[1], rnd.uniform(3, 25)))
        trechos.append(("PRODUCAO", "Grupo de Status de Recurso", rnd.uniform(20, 90)))
        if n == 7:
            trechos[1] = (trechos[1][0], "SETUP", 515.0)   # suspeito: mais de 8 h
        if n % 3 == 1:   # o código SETUP abrindo o setup (sem sorteio: o resto do demo não muda)
            trechos.insert(0, ("SETUP", "Grupo de Status de Recurso", 3.0 + n % 12))
        inicio = fim - timedelta(minutes=sum(t[2] for t in trechos))
        fora_do_turno = rnd.random() < 0.04
        da_corrida.append([])
        for tipo, grupo, minutos in trechos:
            termino = inicio + timedelta(minutes=minutos)
            classificacao = ("Tempo fora Turno" if fora_do_turno and grupo == "SETUP" else
                             next((c for t, g, c in OUTROS_STATUS if t == tipo), "Parada Planejada II"))
            da_corrida[-1].append((tipo, grupo, classificacao, inicio, termino))
            producao.append({**linha, "QtdeProduzida": 0, "Qtd do refugo": 0, "DescDet": None,
                        "NomeOperador": OPERADOR_GENERICO if rnd.random() < 0.15 else linha["NomeOperador"],
                        "DescStatus": tipo, "GrupoStatus": grupo, "Classificacao": classificacao,
                        "dtinicio": inicio.replace(microsecond=0), "dtfim": termino.replace(microsecond=0)})
            inicio = termino
        if n % 50 == 0:   # máquina em setup sem OP (ex.: organização antes de a próxima OP entrar)
            sem_op = {k: None for k in linha}
            sem_op.update(CodRecurso=linha["CodRecurso"], Turno=linha["Turno"], Turma=linha["Turma"],
                          NomeOperador=linha["NomeOperador"], Data=linha["Data"])
            producao.append({**sem_op, "QtdeProduzida": 0, "Qtd do refugo": 0, "DescDet": None,
                        "DescStatus": "ORGANIZACAO TROCA DE SERVICO", "GrupoStatus": "SETUP",
                        "Classificacao": "Parada Planejada II",
                        "dtinicio": (fim - timedelta(hours=3)).replace(microsecond=0),
                        "dtfim": (fim - timedelta(hours=3) + timedelta(minutes=12)).replace(microsecond=0)})
    return da_corrida


def add_paradas(producao, corridas, rnd):
    """Paradas depois de cada corrida (no sistema de produção real, um trecho de status por linha, quantidade 0): 0 a 3 por
    corrida, com os tipos e pesos de PARADAS. Casos de propósito: parada sem OP, uma parada longa demais
    (mais de 12 h) e o "FORA DE TURNO" (máquina sem turno programado), que a tela só mostra quando pedido.
    Sorteio próprio, depois de tudo: o resto do demo (e os números que os testes travam) não muda."""
    pesos = [t[5] for t in PARADAS]
    for n, (linha, fim, _) in enumerate(corridas):
        inicio = fim + timedelta(minutes=rnd.uniform(1, 30))
        for _ in range(rnd.choice([0, 1, 1, 2, 3])):
            tipo, grupo, classificacao, minimo, maximo, _peso = rnd.choices(PARADAS, weights=pesos)[0]
            minutos = 800.0 if n == 11 else rnd.uniform(minimo, maximo)
            termino = inicio + timedelta(minutes=minutos)
            sem_op = n % 40 == 3
            base = {k: None for k in linha} if sem_op else dict(linha)
            base.update(CodRecurso=linha["CodRecurso"], Turno=linha["Turno"], Turma=linha["Turma"],
                        NomeOperador=linha["NomeOperador"], Data=linha["Data"])
            producao.append({**base, "QtdeProduzida": 0, "Qtd do refugo": 0,
                        "DescDet": rnd.choice(DETALHES_PARADA.get(tipo, [None])),
                        "DescStatus": tipo, "GrupoStatus": grupo, "Classificacao": classificacao,
                        "dtinicio": inicio.replace(microsecond=0), "dtfim": termino.replace(microsecond=0)})
            inicio = termino + timedelta(minutes=rnd.uniform(5, 120))
        if n % 25 == 0:   # máquina sem turno programado (noite/fim de semana)
            producao.append({**{k: None for k in linha}, "CodRecurso": linha["CodRecurso"], "Data": linha["Data"],
                        "QtdeProduzida": 0, "Qtd do refugo": 0, "DescDet": None, "DescStatus": "FORA DE TURNO",
                        "GrupoStatus": "Grupo de Status de Recurso", "Classificacao": "Tempo fora Turno",
                        "dtinicio": (inicio + timedelta(hours=1)).replace(microsecond=0),
                        "dtfim": (inicio + timedelta(hours=9)).replace(microsecond=0)})


def _setor_producao(maquina):
    """CodSetor da view (o "2" = a outra planta, como no sistema de produção real)."""
    filial = maquina in IMPRESSAO_FILIAL or maquina in CORTE_FILIAL or maquina in ACABAMENTO_FILIAL
    if maquina.startswith("Laminadora"):
        return "Laminadora 02"
    if maquina in ("Corte e Vinco 02", "Corte e Vinco 03"):
        return "CORTADEIRA2"
    if maquina == "Corte e Vinco 01":
        return "GUILHOTINA2"
    if maquina in IMPRESSAO or maquina in IMPRESSAO_FILIAL:
        base = "OFFSET"
    elif maquina in CORTE or maquina in CORTE_FILIAL:
        base = "CORTE E VINCO"
    else:
        base = "COLAGEM"
    return f"{base}2" if filial else base


def velocidades_da_demo(producao):
    """RunSpeed (velocidade planejada, peças/hora) e CodSetor, como na view real: o RunSpeed vem em todos os trechos
    de status do par OP x máquina e é 0 nas linhas de peças e perdas. Sem sorteio (o resto do demo não muda): a
    performance de cada par sai do crc32 do par, entre 70% e 125%. Casos de propósito, como na base: a Impressora 06 com
    o cadastro em outra unidade (~500%), pares sem velocidade, um par acima de 300% e um trecho de produção absurdo
    (30 h), para a tela Performance mostrar o que fica fora da conta."""
    boas, horas = {}, {}
    for linha in producao:
        par = (linha.get("NumOrdem"), linha.get("CodRecurso"))
        if linha.get("DescDet") == "GoodPieces":
            boas[par] = boas.get(par, 0) + linha["QtdeProduzida"]
        elif linha.get("DescDet") == "Scrap":
            boas[par] = boas.get(par, 0) + linha["QtdeProduzida"]          # negativa: boas = GoodPieces - Scrap
        elif linha.get("Classificacao") == "Produção":
            horas[par] = horas.get(par, 0) + (linha["dtfim"] - linha["dtinicio"]).total_seconds() / 3600
    velocidade = {}
    for par, h in horas.items():
        codigo = zlib.crc32(f"{par[0]}|{par[1]}".encode())
        if not par[0] or h <= 0 or boas.get(par, 0) <= 0 or codigo % 61 == 0:
            velocidade[par] = 0                                                  # sem velocidade no sistema de produção
            continue
        desempenho = 0.70 + (codigo % 1000) / 1000 * 0.55
        if par[1] == "Impressora 06":
            desempenho *= 5                                                      # cadastro em outra unidade
        elif codigo % 211 == 7:
            desempenho = 4.0                                                     # acima de 300%
        velocidade[par] = max(1, round(boas[par] / h / desempenho))
    absurdo = None
    for linha in producao:
        par = (linha.get("NumOrdem"), linha.get("CodRecurso"))
        linha["CodSetor"] = _setor_producao(linha["CodRecurso"]) if linha.get("CodRecurso") else None
        e_trecho = bool(linha.get("DescStatus"))
        linha["RunSpeed"] = velocidade.get(par, 0) if e_trecho else 0
        if absurdo is None and e_trecho and linha.get("Classificacao") == "Produção" and velocidade.get(par)                 and par[1] == "Corte e Vinco 10":
            linha["dtfim"] = linha["dtinicio"] + timedelta(hours=30)             # trecho absurdo (erro de apontamento)
            absurdo = par
    return absurdo


def datas_e_paletes(trafego, corridas, rnd):
    """O que só o banco tem e a tela Entregas usa: emissão e encerramento da OP (lead time) e os paletes sem NF
    ainda no estoque (qtdsemnf, paletessemnf, semnfdesde). Emissão = uns dias antes da 1ª produção; encerramento
    (encerradas e canceladas) = uns dias depois da última. ~7% das OPs com CPA têm palete sem NF. As OPs travadas
    ficam sem nada disso (os testes delas não mudam). Sorteio próprio, depois de tudo."""
    producao = {}
    for linha, quando, _ in corridas:
        de, ate = producao.get(linha["NumOrdem"], (quando, quando))
        producao[linha["NumOrdem"]] = (min(de, quando), max(ate, quando))
    for linha in trafego:
        op = linha["numordem"]
        if op in TRAVADAS:
            continue
        de, ate = producao.get(op, (AGORA - timedelta(days=rnd.uniform(1, 20)),) * 2)
        linha["dtemissao"] = (de - timedelta(days=rnd.uniform(1, 12), hours=rnd.uniform(0, 8))).replace(microsecond=0)
        if linha["situacao"] == "E":
            fim = ate + timedelta(days=rnd.choice([0.5, 1, 2, 3, 5, 8, 15, 30]) * rnd.uniform(0.6, 1.4))
            if fim > AGORA:   # encerrada "agora": espalha nos últimos dias (sem pico no último dia)
                fim = AGORA - timedelta(hours=rnd.uniform(0.2, 72))
            linha["dtencerramento"] = fim.replace(microsecond=0)
        if linha.get("cpa") and rnd.random() < 0.07:
            paletes = rnd.randint(1, 4)
            linha["qtdsemnf"] = round(linha["cpa"] * rnd.uniform(0.03, 0.18), -1)
            linha["paletessemnf"] = paletes
            linha["semnfdesde"] = min(ate + timedelta(days=rnd.uniform(0, 4)), AGORA - timedelta(hours=2)).replace(microsecond=0)


def perdas_por_etapa(corridas, trechos, rnd):
    """Cada Scrap do demo lançado dentro de um trecho da sua corrida (no sistema de produção real, o operador lança a perda
    em cima do código que está rodando). ~45% no setup, o resto na produção ou numa parada; 1% fora de
    qualquer trecho (etapa não identificada). Sorteio próprio: o resto do demo não muda."""
    linhas = []
    for (linha, _, scraps), da_corrida in zip(corridas, trechos):
        setup = [t for t in da_corrida if t[1] == "SETUP" or t[0] == "SETUP"]
        outros = [t for t in da_corrida if t not in setup]
        for valor in scraps:
            sorteio = rnd.random()
            if sorteio < 0.01:
                trecho = None
            elif setup and sorteio < 0.46:
                trecho = rnd.choice(setup)
            else:
                trecho = rnd.choice(outros) if outros else rnd.choice(da_corrida)
            if trecho is None:
                quando, codigo, grupo, classificacao = da_corrida[0][3] - timedelta(minutes=30), None, None, None
            else:
                codigo, grupo, classificacao, ini, fim = trecho
                quando = ini + (fim - ini) * rnd.uniform(0.05, 0.95)
            linhas.append({"NumOrdem": linha["NumOrdem"], "CodRecurso": linha["CodRecurso"], "Data": linha["Data"],
                           "lancado_em": quando.replace(microsecond=0), "perda": abs(valor), "codigo": codigo,
                           "grupo": grupo, "classificacao": classificacao, "Turno": linha["Turno"],
                           "Turma": linha["Turma"], "NomeOperador": linha["NomeOperador"], "Faca": linha["Faca"],
                           "Cliente": linha["Cliente"], "Descricao3": linha["Descricao3"]})
    return linhas


# ---- Arte, tintas e lotes (aba "Materiais"; no real, só o banco tem) ----
# Tintas: TIN = comprada, TIN_INT = formulada na casa; VERN = verniz. (código, descrição, grupo, cor da arte de exemplo)
TINTAS = [("TIC0001", "TINTA CROMIA CIANO", "TIN", (0, 160, 220)), ("TIC0002", "TINTA CROMIA MAGENTA", "TIN", (200, 0, 120)),
          ("TIC0003", "TINTA CROMIA AMARELO", "TIN", (245, 205, 30)), ("TIC0004", "TINTA CROMIA PRETO", "TIN", (35, 35, 35)),
          ("AZUL044", "Form Azul PMS 280 Resis. Alcalis", "TIN_INT", (30, 50, 130)),
          ("LARANJA014", "Form Laranja PMS 151", "TIN_INT", (240, 130, 30)),
          ("CINZA011", "Form Cinza PMS COOLGRAY 7", "TIN_INT", (150, 150, 150)),
          ("VERDE032", "Form Verde PMS 355", "TIN_INT", (30, 150, 70)),
          ("VIOLETA052", "Form Violeta PMS 2685", "TIN_INT", (100, 50, 160)),
          ("TIE0208", "TINTA VERMELHO P485", "TIN", (215, 40, 40)),
          ("TIE0324", "TINTA REATIVA A METAL-AMARELO", "TIN", (230, 190, 60))]
VERNIZES = [("VBA0021", "VERNIZ BASE AGUA RESISTENCIA AO ATRITO", "VERN"), ("VUV0010", "VERNIZ UV BRILHO TOTAL", "VERN")]
CARTOES = [("CT275TPW880F595", "Cartão Alfa 275g Triplex White Plus 59,5x88,0", "TRIPLEX"),
           ("CT285DPK947F1357", "Cartão Beta 285g Duplex 94,7x135,7", "DUPLEX"),
           ("CM295DPSP880F610", "Cartão Modelo 295g Duplex 88,0x61,0", "DUPLEX")]
CAIXA = ("CXP0092", "CAIXA PAPELAO TRIPLEX (550  X 325 X 210 MM) CXP0092", "CXPAPELAO")
PALETE = ("PAL0006", "PALLET MADEIRA PBR USADO 1000x1200x140mm", "PALLET")
COR_DA_TINTA = {c: cor for c, _, _, cor in TINTAS}
# A OP 900001, caso sintético de referência: as 6 tintas nas torres, o verniz, o cartão com os 3 lotes e os 3
# lotes de produto acabado (somam o CPA, 1.806.000). Datas trazidas para antes do "agora" do demo.
CASO_900001 = {
    "estrutura": "70000021540", "status": "ARTE REPETIÇÃO",
    "tintas": [("AZUL044", "1"), ("LARANJA014", "2"), ("TIC0003", "3"), ("CINZA011", "4"), ("TIE0208", "5"),
               ("TIE0324", "6"), ("VBA0021", None)],
    "consumidos": [(CARTOES[0], "00120001", 32000, "FL", 5), (CARTOES[0], "00120002", 44000, "FL", 5),
                   (CARTOES[0], "00120003", 2400, "FL", 4), (CAIXA, "00120004", 294, "UN", 2),
                   (CAIXA, "00120005", 280, "UN", 2), (CAIXA, "00120006", 360, "UN", 1), (PALETE, "UNICO", 39, "UN", 1)],
    "produzidos": [("00130001", 420000, 3), ("00130002", 882000, 2), ("00130003", 504000, 1)],
}


# ---- Lotes (aba "Lotes"; no real, só o banco tem): entradas, requisições para máquina e NF de venda ----
# Tipo do item no estoque (ItensEstoque.TipoDeMaterial): PF = cartão em folha (PB, em bobina, também é cartão).
TIPO_DO_GRUPO = {"DUPLEX": "PF", "TRIPLEX": "PF", "CARTAO IND.INTERNO": "PF", "CXPAPELAO": "CXPA", "PALLET": "PLET"}
# Fornecedores inventados (código, nome) por grupo do item.
FORNECEDOR_DO_GRUPO = {"DUPLEX": ("1001", "Papéis Alfa S.A."), "TRIPLEX": ("1002", "Cartões Beta Ltda"),
                       "TIN": ("1003", "Tintas Gama Ltda"), "TIN_INT": ("1003", "Tintas Gama Ltda"),
                       "VERN": ("1004", "Vernizes Delta Ltda"), "CXPAPELAO": ("1005", "Embalagens Épsilon Ltda"),
                       "ADES": ("1006", "Adesivos Zeta Ltda")}
COLAS = [("APV0005", "Cola PVA Especial p/ Disco", "ADES"), ("AHM0001", "Adesivo Hot Melt Base Resina", "ADES")]
SEMIACABADO = ("SEMI0250", "Cartão extrusado 250g (semiacabado)", "CARTAO IND.INTERNO")
# Lotes de número fixo = os casos que os testes conferem (o resto é sorteado).
LOTE_COLA_DEMO = "00900001"              # cola só por requisição para máquina (duas máquinas de colagem)
LOTE_SEMI_DEMO = "00900101"              # semiacabado: produzido por uma OP (laminação) e consumido por outra
LOTE_FATURADO_MAIOR_DEMO = "00900201"    # NFs de venda somando mais que o produzido (a mesma caixa em duas NFs)
LOTE_ANTES_DA_ENTRADA_DEMO = "00900301"  # requisitado antes da entrada no estoque (divergência)
# Centros de custo (cadastro Recursos do ERP): um por máquina, mais um com duas máquinas e um sem máquina.
CENTRO_DA_MAQUINA = {nome_apontamentos: 500 + i for i, (_, nome_apontamentos) in enumerate(MAQUINAS)}
CENTRO_DUAS_MAQUINAS = (598, ("COZINHA TINTAS A", "COZINHA TINTAS B"))
CENTRO_SEM_MAQUINA = 599


def _setor_demo(maquina_producao):
    if maquina_producao in IMPRESSAO or maquina_producao in IMPRESSAO_FILIAL:
        return "Impressão Offset"
    if maquina_producao.startswith("COL 06-A"):
        return "05-Colagem"
    if maquina_producao.startswith("Laminadora"):
        return "Laminação"
    return "Corte e Vinco"


def _arredondar(quantidade, unidade):
    return round(quantidade, 1) if unidade == "KG" else int(round(quantidade))


def _png(cores, largura=360, altura=240):
    """Arte de exemplo (sem biblioteca de imagem): um cartucho com uma faixa por tinta, PNG em bytes."""
    import struct
    import zlib
    branco, borda = (255, 255, 255), (120, 120, 120)

    def linha(cor_meio):
        meio = bytes(cor_meio) * (largura - 40)
        return b"\x00" + bytes(branco) * 19 + bytes(borda) + meio + bytes(borda) + bytes(branco) * 19   # 360 pixels

    vazia, contorno = b"\x00" + bytes(branco) * largura, linha(borda)
    faixa = max((altura - 60) // max(len(cores), 1), 1)
    linhas = []
    for y in range(altura):
        if y < 18 or y >= altura - 18:
            linhas.append(vazia)
        elif y in (18, altura - 19):
            linhas.append(contorno)
        else:
            dentro = y - 30
            i = dentro // faixa
            perto_da_borda = dentro < 0 or i >= len(cores) or dentro % faixa >= faixa - 4
            linhas.append(linha(branco if perto_da_borda else cores[i]))

    def bloco(tipo, dados):
        return struct.pack(">I", len(dados)) + tipo + dados + struct.pack(">I", zlib.crc32(tipo + dados) & 0xFFFFFFFF)

    return (b"\x89PNG\r\n\x1a\n" + bloco(b"IHDR", struct.pack(">IIBBBBB", largura, altura, 8, 2, 0, 0, 0))
            + bloco(b"IDAT", zlib.compress(b"".join(linhas), 9)) + bloco(b"IEND", b""))


def materiais_e_artes(trafego, corridas, rnd):
    """Linhas da aba "Materiais" (arte, tintas da arte, consumo com lote, lotes produzidos) e as imagens das artes
    {estrutura: png}. As OPs dividem as artes (várias OPs da mesma arte) e os lotes de tinta e de cartão (um lote de
    tinta serve várias OPs). 1 arte em 7 fica sem imagem ("não encontrada"). Sorteio próprio: nada mais muda."""
    linhas, imagens = [], {}

    def add(op, origem, item=None, descricao=None, grupo=None, posicao=None, lado=None, lote=None, quantidade=None,
            unidade=None, data=None, estrutura=None, status=None):
        tipo = "PA" if origem == "produzido" else TIPO_DO_GRUPO.get(grupo)
        linhas.append({"NumOrdem": op, "origem": origem, "estrutura": estrutura, "statusarte": status, "item": item,
                       "descricao": descricao, "grupo": grupo, "posicao": posicao, "lado": lado, "lote": lote,
                       "quantidade": quantidade, "unidade": unidade, "data": data, "tipo_material": tipo})

    tintas = {c: (c, d, g) for c, d, g, _ in TINTAS}
    tintas.update({c: (c, d, g) for c, d, g in VERNIZES})
    inicio = {}
    for linha_producao, quando, _ in corridas:
        op = linha_producao["NumOrdem"]
        inicio[op] = min(inicio.get(op, quando), quando)

    artes = []
    for k in range(max(len(trafego) // 8, 40)):
        n = rnd.randint(2, 6)
        escolhidas = rnd.sample(TINTAS, n)
        verniz = rnd.choice(VERNIZES) if rnd.random() < 0.6 else None
        artes.append({"estrutura": str(70000030000 + k * 37), "status": "ARTE NOVA" if rnd.random() < 0.05 else "ARTE REPETIÇÃO",
                      "tintas": [(c, str(i + 1)) for i, (c, _, _, _) in enumerate(escolhidas)] + ([(verniz[0], None)] if verniz else []),
                      "imagem": k % 7 != 3})
    lote = iter(range(800000, 10**8))
    lote_atual, usos = {}, {}

    def lote_de(item, usos_por_lote):
        """Lote em uso do item; troca depois de servir algumas OPs (como um tambor de tinta ou uma carga de cartão)."""
        if item not in lote_atual or usos[item] <= 0:
            lote_atual[item], usos[item] = f"{next(lote):08d}", rnd.randint(*usos_por_lote)
        usos[item] -= 1
        return lote_atual[item]

    for linha_tr in trafego:
        op = linha_tr["numordem"]
        if op == 900001:
            arte = {**CASO_900001, "imagem": True}
            add(op, "arte", estrutura=arte["estrutura"], status=arte["status"])
            for codigo, posicao in arte["tintas"]:
                c, d, g = tintas[codigo]
                add(op, "planejado", c, d, g, posicao, "F", unidade="KG")
            dia = inicio.get(op, AGORA)
            for (c, d, g), numero, qtd, unidade, dias in CASO_900001["consumidos"]:
                add(op, "consumido", c, d, g, lote=numero, quantidade=qtd, unidade=unidade, data=(dia - timedelta(days=dias)).date())
            for numero, qtd, dias in CASO_900001["produzidos"]:
                add(op, "produzido", arte["estrutura"], lote=numero, quantidade=qtd, unidade="UN", data=(dia - timedelta(days=dias)).date())
            imagens[arte["estrutura"]] = [COR_DA_TINTA[c] for c, p in arte["tintas"] if p]
            continue
        arte = rnd.choice(artes)
        add(op, "arte", estrutura=arte["estrutura"], status=arte["status"])
        for codigo, posicao in arte["tintas"]:
            c, d, g = tintas[codigo]
            add(op, "planejado", c, d, g, posicao, "F", unidade="KG")
        if arte["imagem"]:
            imagens[arte["estrutura"]] = [COR_DA_TINTA[c] for c, p in arte["tintas"] if p]
        if op not in inicio:          # OP que ainda não rodou: só a arte
            continue
        dia = inicio[op].date()
        c, d, g = rnd.choice(CARTOES)
        folhas = round(linha_tr["qtdtotal"] * rnd.uniform(0.04, 0.15), -1)
        for parte in ((0.6, 0.4) if rnd.random() < 0.4 else (1,)):
            add(op, "consumido", c, d, g, lote=lote_de(c, (1, 3)), quantidade=round(folhas * parte, -1) or 10,
                unidade="FL", data=dia)
        if rnd.random() < 0.35:       # tinta requisitada para a OP (o resto sai para o centro de custo)
            for codigo, _ in rnd.sample(arte["tintas"], min(len(arte["tintas"]), rnd.randint(1, 3))):
                c, d, g = tintas[codigo]
                add(op, "consumido", c, d, g, lote=lote_de(c, (4, 12)), quantidade=round(rnd.uniform(0.4, 30), 3),
                    unidade="KG", data=dia)
        add(op, "consumido", *CAIXA, lote=lote_de(CAIXA[0], (2, 5)), quantidade=rnd.randint(40, 600), unidade="UN", data=dia)
        add(op, "consumido", *PALETE, lote="UNICO", quantidade=rnd.randint(2, 40), unidade="UN", data=dia)
        if linha_tr.get("cpa"):
            partes = rnd.randint(1, 3)
            for i in range(partes):
                qtd = linha_tr["cpa"] // partes + (linha_tr["cpa"] % partes if i == partes - 1 else 0)
                add(op, "produzido", arte["estrutura"], lote=f"{next(lote):08d}", quantidade=qtd, unidade="UN",
                    data=min(dia + timedelta(days=i + 1), AGORA.date()))
    return linhas, {estrutura: _png(cores or [(200, 200, 200)]) for estrutura, cores in imagens.items()}


def _casos_travados_de_lote(materiais, corridas):
    """Ajusta as linhas de Materiais para os casos dos testes (sem sorteio): um semiacabado (produzido numa OP de
    laminação, consumido por outra OP depois), uma OP sem baixa de cartão, um lote em NFs que somam mais que o produzido e um
    usado antes da entrada (esses dois só trocam o número de um lote já existente)."""
    inicio, laminacao = {}, set()
    for linha, quando, _ in corridas:
        op = linha["NumOrdem"]
        inicio[op] = min(inicio.get(op, quando), quando)
        if linha["CodRecurso"].startswith("Laminadora"):
            laminacao.add(op)
    livres = sorted(op for op in inicio if op not in TRAVADAS)
    produtora = min(op for op in laminacao if op not in TRAVADAS)
    consumidora = next(op for op in livres if op != produtora and inicio[op] > inicio[produtora] + timedelta(days=2))
    codigo, descricao, grupo = SEMIACABADO
    for op, origem, quantidade, dia in ((produtora, "produzido", 20000, inicio[produtora] + timedelta(days=1)),
                                        (consumidora, "consumido", 18000, inicio[consumidora])):
        materiais.append({"NumOrdem": op, "origem": origem, "estrutura": None, "statusarte": None, "item": codigo,
                          "descricao": descricao, "grupo": grupo, "posicao": None, "lado": None, "lote": LOTE_SEMI_DEMO,
                          "quantidade": quantidade, "unidade": "FL", "data": dia.date(), "tipo_material": "PF"})

    # OP com produção e sem nenhuma requisição de cartão (tira as linhas de cartão de uma OP qualquer).
    com_cartao = sorted({r["NumOrdem"] for r in materiais if r["origem"] == "consumido" and r["tipo_material"] == "PF"
                         and r["NumOrdem"] not in TRAVADAS and r["NumOrdem"] not in (produtora, consumidora)})
    sem_cartao = com_cartao[len(com_cartao) // 3]
    materiais[:] = [r for r in materiais if not (r["NumOrdem"] == sem_cartao and r["origem"] == "consumido"
                                                 and r["tipo_material"] == "PF")]

    def renomear(antigo, novo):
        for r in materiais:
            if r["lote"] == antigo:
                r["lote"] = novo

    produzidos = sorted(r["lote"] for r in materiais if r["origem"] == "produzido" and r["NumOrdem"] not in TRAVADAS
                        and r["lote"] != LOTE_SEMI_DEMO)
    renomear(produzidos[len(produzidos) // 2], LOTE_FATURADO_MAIOR_DEMO)
    usos = {}
    for r in materiais:
        if r["origem"] == "consumido" and r["tipo_material"] == "PF" and r["lote"] != LOTE_SEMI_DEMO:
            usos.setdefault(r["lote"], set()).add(r["NumOrdem"])
    um_uso = sorted(lote for lote, ops in usos.items() if len(ops) == 1 and not ops & set(TRAVADAS))
    renomear(um_uso[len(um_uso) // 2], LOTE_ANTES_DA_ENTRADA_DEMO)


def atendimento_da_demo(materiais, rnd):
    """Linhas da aba "Atendimento" (no real, só o banco tem): o cartão em folha de cada OP da aba Materiais virou
    lançamentos de requisição (RMP; às vezes uma devolução DMP/DPCI e o complemento RME, sem mudar o líquido) e cada
    OP ganhou os processos da estrutura com o fator de embalagens por folha. Os casos da regra do fator (o cartão
    cadastrado no processo, o mesmo formato de folha em outro processo, dois processos sem como escolher = sem
    conversão, processo sem saída) saem do sorteio. A 900001 tem os números reais do banco (80.000 folhas, um
    processo, 24 por folha). Sorteio próprio (o resto do demo não muda)."""
    linhas = []

    def add(origem, op, item=None, descricao=None, transacao=None, requisicao=None, lote=None, data=None,
            quantidade=None, processo=None, fator=None):
        linhas.append({"origem": origem, "op": op, "item": item, "descricao": descricao, "transacao": transacao,
                       "requisicao": requisicao, "lote": lote, "data": data, "quantidade": quantidade,
                       "unidade": "FL" if origem == "lancamento" else None, "processo": processo, "fator": fator})

    estrutura = {r["NumOrdem"]: r["estrutura"] for r in materiais if r["origem"] == "arte"}
    cartao_por_op = {}
    for r in materiais:
        if r["origem"] == "consumido" and r["tipo_material"] == "PF" and r["unidade"] == "FL" and r["item"] in {c for c, _, _ in CARTOES}:
            cartao_por_op.setdefault(r["NumOrdem"], []).append(r)
    requisicao = iter(range(690000, 10**7))
    for op in sorted(cartao_por_op):
        numero = "100001" if op == 900001 else str(next(requisicao))
        for r in cartao_por_op[op]:
            qtd, dia = r["quantidade"], r["data"]
            sorteio = rnd.random()
            if op != 900001 and sorteio < 0.08:            # sobrou cartão: volta ao estoque (DMP), líquido igual
                volta = max(round(qtd * rnd.uniform(0.05, 0.3), -1), 10)
                add("lancamento", op, r["item"], r["descricao"], "RMP", numero, r["lote"], dia, qtd + volta)
                add("lancamento", op, r["item"], r["descricao"], "DMP", numero, r["lote"], dia + timedelta(days=1), volta)
            elif op != 900001 and sorteio < 0.10:          # devolução DPCI e complemento RME
                volta = max(round(qtd * 0.1, -1), 10)
                add("lancamento", op, r["item"], r["descricao"], "RMP", numero, r["lote"], dia, qtd)
                add("lancamento", op, r["item"], r["descricao"], "DPCI", numero, r["lote"], dia, volta)
                add("lancamento", op, r["item"], r["descricao"], "RME", str(next(requisicao)), r["lote"],
                    dia + timedelta(days=1), volta)
            else:
                add("lancamento", op, r["item"], r["descricao"], "RMP", numero, r["lote"], dia, qtd)
        processo, consumido = estrutura.get(op) or str(op), cartao_por_op[op][0]["item"]
        outros = [c for c, _, _ in CARTOES if c != consumido]
        if op == 900001:
            add("fator", op, processo=processo, fator=24)
            continue
        fator = rnd.choice([2, 4, 6, 8, 9, 12, 15, 16, 18, 20, 24])
        caso = rnd.random()
        if caso < 0.60:                                    # o cartão está cadastrado no processo
            add("fator", op, consumido, processo=processo, fator=fator)
        elif caso < 0.75:                                  # outro cartão cadastrado; um processo só
            add("fator", op, outros[0], processo=processo, fator=fator)
        elif caso < 0.88:                                  # variante UF: o cartão de mesmo formato está nela
            variante = rnd.choice([f for f in (6, 9, 12, 16, 20) if f != fator])
            add("fator", op, outros[0], processo=processo, fator=fator)
            add("fator", op, "XX" + consumido[2:], processo=f"UF{variante}", fator=variante)
        elif caso < 0.94:                                  # dois processos sem o cartão: sem conversão
            add("fator", op, processo=processo, fator=fator)
            add("fator", op, processo="QF2", fator=fator * 2)
        else:                                              # mais um processo sem saída cadastrada (fator 0)
            add("fator", op, consumido, processo=processo, fator=fator)
            add("fator", op, processo=processo + "Q", fator=0)
    return linhas


def lotes_da_demo(trafego, corridas, materiais, rnd):
    """Linhas da aba "Lotes": a entrada (NF de compra) de cada lote usado, cola e tinta requisitadas para as máquinas
    (centro de custo, sem OP), a NF de venda de cada lote produzido, alguns lançamentos de outros tipos e o cadastro
    dos centros de custo. Fornecedores, NFs e OCs inventados. Sorteio próprio (o resto do demo não muda)."""
    linhas = []

    def add(origem, item=None, descricao=None, grupo=None, lote=None, data=None, quantidade=None, unidade=None,
            documento=None, cod_parceiro=None, parceiro=None, detalhe=None, centro_custo=None, transacao=None,
            maquina=None, setor=None):
        linhas.append({"origem": origem, "op": None, "item": item, "descricao": descricao, "grupo": grupo,
                       "tipo_material": TIPO_DO_GRUPO.get(grupo), "lote": lote, "data": data, "quantidade": quantidade,
                       "unidade": unidade, "documento": documento, "cod_parceiro": cod_parceiro, "parceiro": parceiro,
                       "detalhe": detalhe, "centro_custo": centro_custo, "transacao": transacao, "maquina": maquina,
                       "setor": setor})

    cliente_da_op = {t["numordem"]: t["nomecliente"] for t in trafego}
    produto_da_op = {}
    for linha, _, _ in corridas:
        produto_da_op.setdefault(linha["NumOrdem"], linha["Descricao3"])
    requisicao = iter(range(700000, 10**7))
    lote_novo = iter(range(900500, 10**7))

    # ---- cadastro dos centros de custo (nome do Apontamentos, como no Recursos do ERP)
    for maquina_producao, maquina_apontamentos in MAQUINAS:
        add("centro_custo", centro_custo=CENTRO_DA_MAQUINA[maquina_apontamentos], maquina=maquina_apontamentos,
            setor=_setor_demo(maquina_producao))
    for nome in CENTRO_DUAS_MAQUINAS[1]:
        add("centro_custo", centro_custo=CENTRO_DUAS_MAQUINAS[0], maquina=nome, setor="Formulação de Tintas")

    # ---- requisições para máquina (RMC), sem OP: cola nas máquinas de colagem, tinta nas impressoras
    usado_em_maquina = {}       # lote -> (item, descrição, grupo, unidade, 1º dia, quantidade)

    def requisitar(item, descricao, grupo, lote, dia, quantidade, centro):
        add("maquina", item, descricao, grupo, lote, dia, quantidade, "KG", next(requisicao), centro_custo=centro,
            transacao="RMC")
        antigo = usado_em_maquina.get(lote)
        usado_em_maquina[lote] = (item, descricao, grupo, "KG", min(dia, antigo[4]) if antigo else dia,
                                  quantidade + (antigo[5] if antigo else 0))
        if rnd.random() < 0.08:
            devolvido = rnd.choice([1, 2, 3])
            add("devolvido_maquina", item, descricao, grupo, lote, dia + timedelta(days=1), devolvido, "KG",
                next(requisicao), centro_custo=centro, transacao="DMI")
            item_, desc_, grupo_, un_, primeiro, total = usado_em_maquina[lote]
            usado_em_maquina[lote] = (item_, desc_, grupo_, un_, primeiro, total - devolvido)

    inicio_sim, fim_sim = (AGORA - timedelta(days=160)).date(), AGORA.date()
    maquinas_colagem = [m for m in ACABAMENTO + ACABAMENTO_FILIAL if m.startswith("Colagem")]
    for maquina in maquinas_colagem:
        centro = CENTRO_DA_MAQUINA[NOME_APONTAMENTOS[maquina]]
        atual, restantes = {}, {}
        dia = inicio_sim + timedelta(days=rnd.randint(0, 3))
        while dia <= fim_sim:
            codigo, descricao, grupo = COLAS[0] if rnd.random() < 0.85 else COLAS[1]
            if restantes.get(codigo, 0) <= 0:
                atual[codigo], restantes[codigo] = f"{next(lote_novo):08d}", rnd.randint(2, 4)
            restantes[codigo] -= 1
            requisitar(codigo, descricao, grupo, atual[codigo], dia, rnd.choice([5, 10, 15, 20, 25]), centro)
            dia += timedelta(days=rnd.randint(2, 6))
    # O lote de cola dos testes: em duas máquinas de colagem, há uns 40 dias.
    codigo, descricao, grupo = COLAS[0]
    for maquina, dias in (("Colagem 04", (40, 37, 33)), ("Colagem 05", (39, 35))):
        for d in dias:
            requisitar(codigo, descricao, grupo, LOTE_COLA_DEMO, (AGORA - timedelta(days=d)).date(), 15,
                       CENTRO_DA_MAQUINA[NOME_APONTAMENTOS[maquina]])

    # Tinta: parte dos lotes também foi requisitada por OP (aba Materiais) — o mesmo lote nos dois caminhos.
    tinta_por_op = {}
    for r in materiais:
        if r["origem"] == "consumido" and r["grupo"] in ("TIN", "TIN_INT") and r["lote"]:
            tinta_por_op.setdefault(r["item"], []).append((r["data"], r["lote"]))
    descricao_da_tinta = {c: (d, g) for c, d, g, _ in TINTAS}
    for maquina in IMPRESSAO + IMPRESSAO_FILIAL:
        centro = CENTRO_DA_MAQUINA[NOME_APONTAMENTOS[maquina]]
        dia = inicio_sim + timedelta(days=rnd.randint(0, 5))
        while dia <= fim_sim:
            for codigo in rnd.sample([c for c, _, g, _ in TINTAS if g == "TIN"], rnd.randint(1, 2)):
                perto = sorted((abs((d - dia).days), lote) for d, lote in tinta_por_op.get(codigo, ())
                               if abs((d - dia).days) <= 15)
                lote = perto[0][1] if perto and rnd.random() < 0.5 else f"{next(lote_novo):08d}"
                descricao, grupo = descricao_da_tinta[codigo]
                requisitar(codigo, descricao, grupo, lote, dia, rnd.choice([2, 3, 4, 6, 8]), centro)
            dia += timedelta(days=rnd.randint(3, 8))
    # Centro com duas máquinas e centro sem máquina no cadastro: tinta formulada.
    for centro in (CENTRO_DUAS_MAQUINAS[0], CENTRO_SEM_MAQUINA):
        for k in range(3):
            codigo, descricao, grupo = "AZUL044", *descricao_da_tinta["AZUL044"]
            requisitar(codigo, descricao, grupo, f"{next(lote_novo):08d}", fim_sim - timedelta(days=20 + 9 * k), 4,
                       centro)

    # ---- entrada (NF de compra) de cada lote usado: requisitado para OP ou para máquina
    usado = {}
    for r in materiais:
        if r["origem"] != "consumido" or not r["lote"] or r["lote"] == "UNICO" or r["lote"] == LOTE_SEMI_DEMO:
            continue
        antigo = usado.get(r["lote"])
        usado[r["lote"]] = (r["item"], r["descricao"], r["grupo"], r["unidade"],
                            min(r["data"], antigo[4]) if antigo else r["data"], r["quantidade"] + (antigo[5] if antigo else 0))
    for lote, (item, descricao, grupo, unidade, primeiro, total) in usado_em_maquina.items():
        antigo = usado.get(lote)
        usado[lote] = (item, descricao, grupo, unidade, min(primeiro, antigo[4]) if antigo else primeiro,
                       total + (antigo[5] if antigo else 0))
    notas = {}
    for lote in sorted(usado, key=lambda l: (usado[l][4], l)):
        item, descricao, grupo, unidade, primeiro, total = usado[lote]
        if grupo not in FORNECEDOR_DO_GRUPO:
            continue
        codigo_fornecedor, fornecedor = FORNECEDOR_DO_GRUPO[grupo]
        if lote == LOTE_ANTES_DA_ENTRADA_DEMO:
            entrada = primeiro + timedelta(days=3)
        else:
            entrada = primeiro - timedelta(days=rnd.randint(1, 20))
        nf = notas.setdefault((codigo_fornecedor, entrada), str(60000 + len(notas) * 7 + rnd.randint(0, 6)))
        add("entrada", item, descricao, grupo, lote, entrada, _arredondar(total * rnd.uniform(1.0, 1.3), unidade),
            unidade, nf, codigo_fornecedor, fornecedor, transacao="ENT")

    # ---- NF de venda de cada lote produzido (o semiacabado não sai da fábrica)
    clientes = sorted({c for c in cliente_da_op.values() if c})
    codigo_cliente = {c: str(7000 + i) for i, c in enumerate(clientes)}
    nf_venda = iter(range(210000, 10**7))
    for r in sorted((r for r in materiais if r["origem"] == "produzido" and r["lote"] != LOTE_SEMI_DEMO),
                    key=lambda r: (r["data"], r["lote"])):
        op, quantidade = r["NumOrdem"], r["quantidade"]
        cliente = cliente_da_op.get(op)
        if not cliente:
            continue
        sorteio = rnd.random()
        if r["lote"] == LOTE_FATURADO_MAIOR_DEMO:
            partes = [round(quantidade * 1.1)]
        elif sorteio < 0.80:
            partes = [quantidade]
        elif sorteio < 0.92:
            partes = [round(quantidade * 0.6), quantidade - round(quantidade * 0.6)]
        elif sorteio < 0.97:
            partes = [round(quantidade * 0.8)]
        else:
            partes = []
        dia = r["data"]
        for parte in partes:
            dia = min(dia + timedelta(days=rnd.randint(1, 8)), AGORA.date())
            produto = produto_da_op.get(op, "Produto")
            add("faturado", r["item"], None, None, r["lote"], dia, parte, r["unidade"], f"{next(nf_venda)} Série:0",
                codigo_cliente[cliente], cliente, f"{produto} - OC: 45{rnd.randint(10**7, 10**8 - 1)}",
                transacao="REM")

    # ---- outros lançamentos com lote (significado não confirmado no ERP real): aparecem pelo código
    cartoes = sorted(l for l, (_, _, g, *_) in usado.items() if g in ("DUPLEX", "TRIPLEX"))
    for lote in cartoes[::max(len(cartoes) // 3, 1)][:3]:
        item, descricao, grupo, unidade, primeiro, _ = usado[lote]
        add("outro", item, descricao, grupo, lote, primeiro + timedelta(days=2), rnd.randint(50, 300), unidade,
            next(requisicao), transacao="DPCI")
    return linhas


# ---- Cadastro de usuários do Windows (aba "Usuarios"; no real, só o banco tem) ----
NOMES_DA_DEMO = ["Ana", "Bruno", "Carla", "Diego", "Elaine", "Fabio", "Gisele", "Heitor", "Iris", "Jonas",
                 "Karina", "Lucas", "Marina", "Nelson", "Olivia"]
SOBRENOMES_DA_DEMO = ["Souza", "Lima", "Ferreira", "Almeida", "Rocha", "Barros"]


def usuarios_da_demo():
    """~30 logins sintéticos `nome.sobrenome` (3 inativos) no formato da consulta USUARIOS_WINDOWS. Os logins de
    acesso do demo (admin, excelencia, lideranca, operador) ficam de fora de propósito. Sem sorteio: o resto do
    demo não muda."""
    linhas = []
    for i in range(30):
        nome, sobrenome = NOMES_DA_DEMO[i % len(NOMES_DA_DEMO)], SOBRENOMES_DA_DEMO[(i // 15 + i) % len(SOBRENOMES_DA_DEMO)]
        linhas.append({"login": f"{nome}.{sobrenome}".lower(), "nome": f"{nome} {sobrenome}",
                       "ativo": "0" if i in (7, 16, 25) else "1"})
    return linhas


# ---- OEE (abas "OEE Produção" e "OEE Apontamentos"; no real, só o banco tem) ----
# No formato das consultas OEE_PRODUCAO e OEE_APONTAMENTOS (a fonte de dados): já agregadas por máquina × turma/turno ×
# dia × código, para as máquinas do cadastro do OEE (backend/services/oee_cadastro.py), nos 60 dias até o "agora" do
# demo. Números plausíveis (OEE de ~20% a ~60%), sorteio próprio: o resto do demo não muda.
# (máquina, velocidade nominal em peças/h; nas máquinas de colagem do Apontamentos, m/min)
OEE_PRODUCAO_DEMO = [("Impressora 03", 16000), ("Impressora 04", 16000), ("Impressora 05", 16000), ("Impressora 01", 18000), ("Impressora 02", 18000),
                ("Corte e Vinco 18", 8000), ("Corte e Vinco 12", 8000), ("Impressora 10", 7000), ("Corte e Vinco 21", 9000), ("Impressora 24", 7000),
                ("Corte e Vinco 17", 8000), ("Corte e Vinco 15", 8000), ("Corte e Vinco 16", 8000), ("Impressora 07", 7000), ("Impressora 08", 7000),
                ("Colagem 08", 40000), ("Colagem 09", 60000), ("Colagem 01", 50000), ("Corte e Vinco 13", 35000),
                ("Colagem 04", 90000), ("Colagem 05", 90000), ("Colagem 02", 80000), ("Colagem 03", 80000)]
# Planta Filial (base Produção; sorteio à parte para não mexer nos números das outras máquinas do demo)
OEE_PRODUCAO_FILIAL_DEMO = [("Impressora 16", 10500), ("Impressora 17", 14000), ("Impressora 18", 15000), ("Impressora 12", 15000), ("Impressora 13", 18000),
                        ("Impressora 11", 18000), ("Impressora 27", 8000), ("Impressora 14", 8000), ("Corte e Vinco 09", 8000),
                        ("Corte e Vinco 10", 8000), ("Corte e Vinco 07", 6000), ("Corte e Vinco 08", 8000), ("Máquina 01", 8500),
                        ("Impressora 21", 9500), ("Impressora 22", 9500), ("Impressora 23", 9500), ("Corte e Vinco 04", 40000),
                        ("Corte e Vinco 14", 40000), ("Corte e Vinco 05", 50000), ("Corte e Vinco 06", 60000), ("Colagem 11", 40000),
                        ("Colagem 12", 40000), ("Colagem 10", 40000), ("Colagem 06", 90000),
                        ("Colagem 07", 90000), ("Colagem 13", 90000), ("Máquina 05", 80000)]
OEE_APONTAMENTOS_DEMO = [("IMP 15-A", 7000), ("IMP 06-A", 9000), ("Acopladora 01", 3000), ("LAM 01-A", 20000),
                    ("LAM 02-A", 20000), ("CV 02-A", 25000), ("CV 03-A", 18000), ("Destaque 01 01-A", 100000),
                    ("Codificadora 01", 30000), ("COL 06-A", 450)]
COLAGEM_MAQUINAS_APONTAMENTOS = ("COL ",)
MEDIDA_DEMO = 0.25        # gabarito + comprimento da embalagem (m), para os metros das máquinas de colagem
# Códigos de status do sistema de produção: (DescStatus, GrupoStatus, Classificacao, horas mín., máx.)
STATUS_OEE_PRODUCAO = [("SETUP", "Grupo de Status de Recurso", "Parada Planejada II", 0.2, 0.8),
                  ("TROCA DE CHAPAS", "SETUP", "Parada Planejada II", 0.1, 0.6),
                  ("ACERTO DE COR E REGISTRO", "SETUP", "Parada Planejada II", 0.1, 0.9),
                  ("ORGANIZACAO TROCA DE SERVICO", "SETUP", "Parada Planejada II", 0.0, 0.3),
                  ("LIMPEZA", "OPERACIONAL", "Parada não Planejada", 0.1, 0.7),
                  ("REFEICAO", "OPERACIONAL", "Parada Planejada II", 0.4, 1.0),
                  ("MANUTENCAO MECANICA", "MANUTENCAO", "Parada não Planejada", 0.0, 1.2),
                  ("PROBLEMA COM CARTAO", "QUALIDADE", "Parada não Planejada", 0.0, 0.5),
                  ("PARADA NAO IDENTIFICADA", "Grupo de Status de Recurso", "Parada não Planejada", 0.0, 0.4),
                  ("TREINAMENTO", "PARADA PLANEJADA", "Parada Planejada I", 0.0, 0.4)]
# Códigos de apontamento do Apontamentos: (código, descrição, classificação, classificacao3, horas mín., máx.)
CODIGOS_APONTAMENTOS = [("QA", "ACERTO", "Acerto", "Setup", 0.4, 1.6),
                   ("0201", "LIMPEZA DA MAQUINA", "limpeza", "Improdutivo", 0.1, 1.0),
                   ("0244", "PROB APARELHO ALIMENTACAO", "manutenção eletr", "IMPRODUTIVO", 0.0, 0.8),
                   ("0025", "PROBLEMA COM O CARTAO", "problema cartão", "Improdutivo", 0.0, 0.4),
                   ("0044", "REFEICAO/CAFE", "Refeição", "Improdutivo", 0.5, 1.0),
                   ("0217", "VIRADA DE UV PARA CONVENCIONAL", "Informativo", "Parada Planejada", 0.0, 0.5),
                   ("0,20", "FRANCIONAMENTO SETUP (20%)", "Informativo", "Informativo", 0.0, 0.0)]


def oee_da_demo(rnd, dias=60):
    """(DataFrame da aba "OEE Produção", DataFrame da aba "OEE Apontamentos")."""
    hoje = AGORA.date()
    producao, apontamentos = [], []
    ita = random.Random(913)
    for n in range(dias):
        dia = hoje - timedelta(days=dias - 1 - n)
        fim_de_semana = dia.weekday() >= 5
        for maquina, nominal in OEE_PRODUCAO_DEMO + OEE_PRODUCAO_FILIAL_DEMO:
            r = rnd if (maquina, nominal) in OEE_PRODUCAO_DEMO else ita
            desempenho, qualidade = r.uniform(0.45, 0.85), r.uniform(0.95, 0.995)
            for turma, duracao in (("A", 8 + 1 / 3), ("B", 8.25), ("C", 7 + 5 / 12)):
                if fim_de_semana and turma != "A":
                    producao.append(dict(maquina=maquina, turma=turma, data=dia.isoformat(), tipo="FORA DE TURNO",
                                    grupo="Grupo de Status de Recurso", classificacao="Tempo fora Turno", linhas=1,
                                    horas=round(duracao, 4), velocidade_soma=0, velocidade_n=0, goodpieces=0, scrap=0))
                    continue
                resto = duracao
                for tipo, grupo, classificacao, minimo, maximo in STATUS_OEE_PRODUCAO:
                    horas = min(resto * 0.5, r.uniform(minimo, maximo))
                    if horas < 0.05:
                        continue
                    resto -= horas
                    producao.append(dict(maquina=maquina, turma=turma, data=dia.isoformat(), tipo=tipo, grupo=grupo,
                                    classificacao=classificacao, linhas=r.randint(1, 3), horas=round(horas, 4),
                                    velocidade_soma=round(nominal * 0.7), velocidade_n=1, goodpieces=0, scrap=0))
                producao.append(dict(maquina=maquina, turma=turma, data=dia.isoformat(), tipo="PRODUCAO",
                                grupo="Grupo de Status de Recurso", classificacao="Produção", linhas=r.randint(2, 6),
                                horas=round(resto, 4), velocidade_soma=round(nominal * 0.7) * 2, velocidade_n=2,
                                goodpieces=0, scrap=0))
                pecas = round(resto * nominal * desempenho * r.uniform(0.9, 1.1))
                producao.append(dict(maquina=maquina, turma=turma, data=dia.isoformat(), tipo="", grupo="PRODUTIVO",
                                classificacao="Produção", linhas=r.randint(2, 8), horas=0, velocidade_soma=0,
                                velocidade_n=0, goodpieces=round(pecas * qualidade), scrap=-round(pecas * (1 - qualidade))))
        for maquina, nominal in OEE_APONTAMENTOS_DEMO:
            eh_colagem = maquina.startswith(COLAGEM_MAQUINAS_APONTAMENTOS)
            pecas_hora = nominal * 60 / MEDIDA_DEMO if eh_colagem else nominal
            desempenho = rnd.uniform(0.4, 0.85)
            for turno in ("1", "2", "3"):
                if fim_de_semana and turno != "1":
                    continue
                resto = 8.0
                for codigo, descricao, classificacao, classe, minimo, maximo in CODIGOS_APONTAMENTOS:
                    horas = min(resto * 0.4, rnd.uniform(minimo, maximo))
                    if codigo != "0,20" and horas < 0.05:
                        continue
                    if codigo != "0044":
                        resto -= horas
                    apontamentos.append(dict(maquina=maquina, data=dia.isoformat(), turno=turno, codigo=codigo,
                                        descricao=descricao, classificacao=classificacao, classe=classe,
                                        apontamentos=rnd.randint(1, 3) if codigo == "QA" else 1, horas=round(horas, 4),
                                        qtd=0, acerto=round(rnd.uniform(50, 300)) if codigo == "QA" else 0, virando=0,
                                        qtd_com_velocidade=0, qtd_x_parametro=0, metros=0))
                qtd = round(resto * pecas_hora * desempenho * rnd.uniform(0.9, 1.1))
                runspeed = round(pecas_hora * 0.8)
                apontamentos.append(dict(maquina=maquina, data=dia.isoformat(), turno=turno, codigo="0001",
                                    descricao="PRODUCAO", classificacao="Em produçao", classe="Produtivo",
                                    apontamentos=rnd.randint(2, 8), horas=round(resto, 4), qtd=qtd, acerto=0,
                                    virando=round(qtd * rnd.uniform(0.002, 0.01)), qtd_com_velocidade=qtd,
                                    qtd_x_parametro=round(qtd * round(runspeed * 1.167) / 1.1, 2),
                                    metros=round(qtd * MEDIDA_DEMO, 2) if eh_colagem else 0))
    return pd.DataFrame(producao), pd.DataFrame(apontamentos)


def dia_vivo(producao, ops, rnd):
    """O último dia da demonstração com a fábrica rodando, para a tela "Agora na fábrica": cada máquina com uma
    sequência setup -> produção e, ao fim, produzindo (a maioria), em setup ou parada."""
    # As máquinas do layout da Planta Matriz (o desenho e os dados falam das mesmas).
    layout = (PASTA.parent.parent / "frontend" / "static" / "js" / "planta_matriz.js").read_text(encoding="utf-8")
    maquinas = [m for m in re.findall(r'"producao": "([^"]+)"', layout) if not m.startswith("Prep.")]
    # O que os sorteios gerais puseram depois das 06:00 sai: o dia é o desta função.
    producao[:] = [l for l in producao if not l.get("dtinicio") or l["dtinicio"] < AGORA.replace(hour=6, minute=0)]
    for maquina in maquinas:
        op, faca = rnd.choice(ops[3:]), f"F{rnd.randint(5000, 6500)}"
        quantidade = rnd.randrange(8000, 60000, 500)
        linha = dict(NumOrdem=op, CodRecurso=maquina, QtdPlanejada=quantidade * 2, Cliente=rnd.choice(CLIENTES),
                     Descricao3=rnd.choice(PRODUTOS), NomeOperacao=f"OPERACAO {faca}", Faca=faca, Turno="1",
                     Turma=rnd.choice(TURMAS), NomeOperador=rnd.choice(OPERADORES), Data=AGORA.strftime("%d/%m/%Y"))
        perda = round(quantidade * rnd.uniform(0.004, 0.025))
        for valor, detalhe in ((quantidade, "GoodPieces"), (-perda, "Scrap"), (-perda, rnd.choice(MOTIVOS_PRODUCAO))):
            producao.append({**linha, "QtdeProduzida": valor, "Qtd do refugo": abs(min(valor, 0)), "DescDet": detalhe})
        passos = [("TROCA DE CHAPAS" if maquina.startswith("Impressora") else "ACERTO EM MAQUINA", "SETUP",
                   "Parada Planejada II", rnd.randint(25, 70)),
                  ("PRODUCAO", "Grupo de Status de Recurso", "Produção", rnd.randint(90, 180)),
                  rnd.choice([("REFEICAO", "OPERACIONAL", "Parada Planejada II", 40),
                              ("LIMPEZA", "OPERACIONAL", "Parada não Planejada", 20),
                              ("ENROSCO", "OPERACIONAL", "Parada não Planejada", 9)]),
                  ("PRODUCAO", "Grupo de Status de Recurso", "Produção", rnd.randint(60, 150))]
        sorte = rnd.random()
        final = (("MANUTENCAO MECANICA", "MANUTENCAO", "Parada não Planejada") if sorte > 0.93 else
                 ("ENROSCO", "OPERACIONAL", "Parada não Planejada") if sorte > 0.86 else
                 ("ACERTO EM MAQUINA", "SETUP", "Parada Planejada II") if sorte > 0.74 else
                 ("PRODUCAO", "Grupo de Status de Recurso", "Produção"))
        inicio = AGORA.replace(hour=6, minute=0) + timedelta(minutes=rnd.randint(0, 20))
        ultimo = AGORA.replace(hour=15, minute=30) - timedelta(minutes=rnd.randint(8, 55))
        passos.append((*final, None))
        for tipo, grupo, classificacao, minutos in passos:
            termino = AGORA.replace(hour=15, minute=30) if minutos is None else min(inicio + timedelta(minutes=minutos), ultimo)
            if minutos == passos[-2][3] and tipo == "PRODUCAO":
                termino = ultimo      # a última corrida vai até o estado de agora
            producao.append({**linha, "QtdeProduzida": 0, "Qtd do refugo": 0, "DescDet": None, "DescStatus": tipo,
                             "GrupoStatus": grupo, "Classificacao": classificacao, "dtinicio": inicio, "dtfim": termino})
            inicio = termino


def gerar(qtd_ops=2500, seed=11):
    rnd = random.Random(seed)
    trafego, producao, apontamentos = [], [], []
    corridas = []   # cada OP numa máquina, para os trechos de setup (gerados à parte, sem mexer no resto)

    def add_apontamentos(op, maquina_apontamentos, quantidades, quando, operador=None, turno=None):
        for q in quantidades:
            apontamentos.append({"NumOrdem": op, "CodRecurso": maquina_apontamentos, "QtdProduzida": q, "DataHora": quando,
                            "Operador": operador or rnd.choice(OPERADORES), "Turno": turno or rnd.choice(TURNOS)})
            quando = quando - timedelta(hours=rnd.randint(2, 9))

    def add_producao(op, maquina, planejada, produzida, cliente, produto, operacao, faca, scraps=(), quando=AGORA):
        turno, turma, operador = rnd.choice(TURNOS), rnd.choice(TURMAS), rnd.choice(OPERADORES)
        # Como a consulta Produção: a data é o dia de produção (06:00 às 06:00), sem hora.
        linha = dict(NumOrdem=op, CodRecurso=maquina, QtdPlanejada=planejada, Cliente=cliente, Descricao3=produto,
                     NomeOperacao=operacao, Faca=faca, Turno=turno, Turma=turma, NomeOperador=operador,
                     Data=(quando - timedelta(hours=6)).strftime("%d/%m/%Y"))
        producao.append({**linha, "QtdeProduzida": produzida, "Qtd do refugo": 0, "DescDet": "GoodPieces"})
        corridas.append((linha, quando, list(scraps)))
        for valor in scraps:  # perdas vêm NEGATIVAS no sistema de produção; a interface mostra positivo
            producao.append({**linha, "QtdeProduzida": -abs(valor), "Qtd do refugo": abs(valor), "DescDet": "Scrap"})
            # Como no sistema de produção real: a mesma perda aparece de novo numa linha com o MOTIVO (detalhe do Scrap).
            producao.append({**linha, "QtdeProduzida": -abs(valor), "Qtd do refugo": abs(valor), "DescDet": rnd.choice(MOTIVOS_PRODUCAO)})

    # ---- Casos reais já validados (viram teste de integração) ----
    trafego.append({"numordem": 900001, "qtdtotal": 1800000, "nomecliente": "Farma Ômega"})
    add_producao(900001, "Impressora 03", 78400, 14500, "Farma Ômega", "Cartucho Modelo 12 comp. C.F-000",
            "IMPRESSAO F5197- 70000021540", "F5197", scraps=[1135])
    # As linhas com quantidade 0 imitam o Apontamentos real (muitas linhas zeradas): não devem aparecer em Apontamentos.
    add_apontamentos(900001, "IMP 03-A", [9000, 6000, 0, 0], AGORA - timedelta(hours=5))

    trafego.append({"numordem": 900002, "qtdtotal": 240000, "nomecliente": "Farma Alfa"})
    add_producao(900002, "Corte e Vinco 12", 12100, 12000, "Farma Alfa", "Cartucho 12 comp.", "CORTE E VINCO F5120", "F5120", scraps=[300])
    add_producao(900002, "Colagem 04", 240000, 237000, "Farma Alfa", "Cartucho 12 comp.", "ACABAMENTO F5120", "F5120")
    add_apontamentos(900002, "Corte e Vinco 12", [7000, 5670], AGORA - timedelta(hours=30))
    add_apontamentos(900002, "COL 04-A", [95000, 90000, 52000], AGORA - timedelta(hours=28))

    # ---- Caso de divergência de nomes: IMP-99 no sistema de produção e IMP 99-A no Apontamentos (fictícios, NÃO estão mapeados) ----
    trafego.append({"numordem": 900003, "qtdtotal": 120000, "nomecliente": "Cosméticos Beta"})
    add_producao(900003, "IMP-99", 50000, 19000, "Cosméticos Beta", "Rótulo adesivo", "IMPRESSAO F5300", "F5300")
    add_apontamentos(900003, "IMP 99-A", [12000, 8000], AGORA - timedelta(hours=12))

    def add_op(op, impressao, corte, acabamento):
        """Uma OP sintética: Tráfego + uma corrida por etapa (impressão; às vezes corte e acabamento)."""
        cliente, produto = rnd.choice(CLIENTES), rnd.choice(PRODUTOS)
        faca = f"F{rnd.randint(5000, 6500)}"
        solicitada = rnd.choice([20000, 50000, 120000, 300000, 800000, 1500000])
        # Cliente no Apontamentos (a unidade que recebe): em parte das OPs, "Grupo - Cidade" (sem sorteio, para
        # não mudar os outros números).
        unidade = UNIDADES[op % len(UNIDADES)]
        trafego.append({"numordem": op, "qtdtotal": solicitada, "nomecliente": f"{cliente} - {unidade}" if unidade else cliente})
        if rnd.random() < 0.04:       # OP que ainda não começou: só existe no Tráfego
            return
        etapas = [(rnd.choice(impressao), "IMPRESSAO")]
        if rnd.random() < 0.7:
            etapas.append((rnd.choice(corte), "CORTE E VINCO"))
        if rnd.random() < 0.5:
            etapas.append((rnd.choice(acabamento), "ACABAMENTO"))
        quando = AGORA - timedelta(hours=rnd.randint(1, 4000))
        for maquina, nome_operacao in etapas:
            planejada = round(solicitada * rnd.uniform(0.04, 0.2), -1)
            excede = rnd.random() < 0.22
            apontada = round(planejada * (rnd.uniform(1.01, 1.12) if excede else rnd.uniform(0.05, 1.0)), -1)
            perda = round(apontada * rnd.uniform(0.004, 0.03))
            partes = rnd.randint(1, 4)
            fatias = [apontada / partes] * partes
            # QtdeProduzida do sistema de produção é o total produzido (bruto); as linhas Scrap (negativas) descontam a perda.
            add_producao(op, maquina, planejada, apontada, cliente, produto, f"{nome_operacao} {faca}", faca,
                    scraps=[perda * f for f in (0.4, 0.35, 0.25)] if perda else [], quando=quando)
            add_apontamentos(op, NOME_APONTAMENTOS[maquina], [round(f) for f in fatias], quando)
            quando -= timedelta(hours=rnd.randint(3, 30))

    # ---- OPs aleatórias (Planta Matriz; as que passam pela Corte e Vinco 01 também são de Planta Filial) ----
    for i in range(qtd_ops):
        op = 300000 + i * 3 + rnd.randint(0, 2)
        if op in TRAVADAS:
            continue
        add_op(op, IMPRESSAO, CORTE, ACABAMENTO)

    # ---- OPs de Planta Filial: 1 em 4 faz o acabamento em Planta Matriz (OP nas duas plantas) ----
    # Sorteio próprio e depois das outras: as OPs acima (e os números que os testes travam) não mudam.
    # add_op/add_producao/add_apontamentos usam o `rnd` daqui em diante.
    rnd = random.Random(seed + 11)
    for i in range(qtd_ops // 3):
        op = 300000 + (qtd_ops + i) * 3 + rnd.randint(0, 2)
        if op in TRAVADAS:
            continue
        add_op(op, IMPRESSAO_FILIAL, CORTE_FILIAL, ACABAMENTO if rnd.random() < 0.25 else ACABAMENTO_FILIAL)

    trechos = add_tempos(producao, corridas, random.Random(seed + 7))
    etapas = perdas_por_etapa(corridas, trechos, random.Random(seed + 13))
    add_paradas(producao, corridas, random.Random(seed + 17))
    dia_vivo(producao, [t["numordem"] for t in trafego], random.Random(seed + 41))
    velocidades_da_demo(producao)

    # Status da OP no ERP (situacao A/E, cancelado) e CPA (só o banco real tem; aqui vai para a demo
    # poder mostrar Excedida/Quebra/Dentro pelo CPA). Casos travados: CPA e status reais do banco.
    reais = {900001: ("E", 0, 1806000), 900002: ("E", 0, 236400), 900003: ("A", 0, None)}
    rnd_cpa = random.Random(seed + 2)
    for linha in trafego:
        op, solicitada, m = linha["numordem"], linha["qtdtotal"], 3            # margem de referência
        if op in reais:
            linha["situacao"], linha["cancelado"], linha["cpa"] = reais[op]
            continue
        aberta = rnd_cpa.random() < 0.15
        linha["situacao"] = "A" if aberta else "E"
        linha["cancelado"] = 1 if not aberta and rnd_cpa.random() < 0.03 else 0
        if aberta:
            linha["cpa"] = None if rnd_cpa.random() < 0.5 else round(solicitada * rnd_cpa.uniform(0.2, 1.0))
        elif rnd_cpa.random() < 0.05:
            linha["cpa"] = None                                       # encerrada sem CPA
        else:
            faixa = rnd_cpa.choice([(1 - m / 100, 1 + m / 100)] * 3 + [(0.7, 1 - m / 100 - 0.001),
                                                                        (1 + m / 100 + 0.001, 1.15)])
            linha["cpa"] = round(solicitada * rnd_cpa.uniform(*faixa))

    datas_e_paletes(trafego, corridas, random.Random(seed + 19))
    materiais, artes = materiais_e_artes(trafego, corridas, random.Random(seed + 23))
    _casos_travados_de_lote(materiais, corridas)
    lotes = lotes_da_demo(trafego, corridas, materiais, random.Random(seed + 29))
    atendimento = atendimento_da_demo(materiais, random.Random(seed + 31))
    oee_producao, oee_apontamentos = oee_da_demo(random.Random(seed + 37))

    PASTA.mkdir(parents=True, exist_ok=True)
    (PASTA / "artes").mkdir(exist_ok=True)
    for antiga in (PASTA / "artes").glob("*.png"):
        antiga.unlink()
    for estrutura, png in artes.items():
        (PASTA / "artes" / f"{estrutura}.png").write_bytes(png)
    pd.DataFrame(trafego).to_excel(PASTA / "Dados Trafego.xlsx", sheet_name="Plan1", index=False)

    with pd.ExcelWriter(PASTA / "Base Producao.xlsx", engine="openpyxl") as escritor:
        pd.DataFrame(producao, columns=PRODUCAO_COLUNAS).to_excel(escritor, sheet_name="Consulta1", index=False, startrow=3)
        aba = escritor.sheets["Consulta1"]
        aba["A1"].value = "Consulta Produção (DEMONSTRAÇÃO)"
        aba["A2"].value = "Dados sintéticos"
        pd.DataFrame(etapas).to_excel(escritor, sheet_name="Perdas por etapa", index=False)
        pd.DataFrame(materiais).to_excel(escritor, sheet_name="Materiais", index=False)
        pd.DataFrame(lotes).to_excel(escritor, sheet_name="Lotes", index=False)
        pd.DataFrame(atendimento).to_excel(escritor, sheet_name="Atendimento", index=False)
        oee_producao.to_excel(escritor, sheet_name="OEE Produção", index=False)
        pd.DataFrame(usuarios_da_demo()).to_excel(escritor, sheet_name="Usuarios", index=False)

    with pd.ExcelWriter(PASTA / "conexoes-consultas.xlsx", engine="openpyxl") as escritor:
        pd.DataFrame(apontamentos).to_excel(escritor, sheet_name="SQL Apontamentos", index=False)
        oee_apontamentos.to_excel(escritor, sheet_name="OEE Apontamentos", index=False)
    return len(trafego), len(producao), len(apontamentos)


if __name__ == "__main__":
    n = int(sys.argv[1]) if len(sys.argv) > 1 else 2500
    t, p, m = gerar(n)
    print(f"Bases de demonstração criadas em {PASTA}")
    print(f"  Dados Trafego: {t:,} linhas | Base Produção: {p:,} linhas | SQL Apontamentos: {m:,} linhas")
