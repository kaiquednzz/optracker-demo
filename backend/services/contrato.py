"""O "contrato" dos dados: quais colunas o sistema espera de cada fonte, venha ela do Excel ou do SQL.

Tudo depois deste ponto (índice, análises, telas) só conhece os NOMES INTERNOS abaixo
(`op`, `maquina`, `qtd_produzida`...). Por isso trocar Excel por SQL não mexe no resto do sistema:
basta a nova fonte entregar um DataFrame com estas colunas (ou com nomes que `config.COLUNAS`
reconheça) e passar por `padronizar()`.

Na consulta SQL, o mais simples é dar a cada coluna o nome interno com AS:
    SELECT NumOrdem AS op, CodRecurso AS maquina, QtdeProduzida AS qtd_produzida, ...

Colunas que não existirem viram vazio (as obrigatórias geram um erro explicando o que falta).
"""
import re

import numpy as np
import pandas as pd

from backend import config
from backend.utils.numeros import normalizar_op, para_numero
from backend.utils.texto import normalizar_cabecalho


class ErroFonte(Exception):
    """Problema ao ler uma fonte de dados (base ou banco). A mensagem pode ir para a tela."""


# Descrição de cada coluna interna, por fonte. (*) = obrigatória.
# É a lista que a consulta SQL de cada fonte precisa devolver (ver a fonte de dados).
CONTRATO = {
    "trafego": {
        "op": "(*) número da OP (chave de tudo)",
        "qtd_solicitada": "(*) quantidade total pedida na OP",
        "produto": "descrição do produto",
        "faca": "código da faca",
        "qtd_entregue": "CPA: quantidade entregue (entradas de produto acabado, EPA, sem os paletes sem NF); vazio = ainda sem CPA",
        "qtd_sem_nf": "CPA lançado em palete sem nota fiscal, ainda no estoque: fica fora do qtd_entregue (só o banco tem)",
        "situacao_op": "situação da OP no ERP: A = aberta, E = encerrada",
        "cancelado": "1 = OP cancelada no ERP",
        "dt_encerramento": "data de encerramento da OP no ERP (só o banco tem)",
        "dt_emissao": "data de emissão da OP no ERP (OrdensProducao.DtEmissao; só o banco tem): início do lead time",
        "sem_nf_desde": "data do lançamento (EPA) mais antigo dos paletes sem NF ainda no estoque (só o banco tem)",
        "paletes_sem_nf": "quantos paletes da OP estão sem NF e ainda no estoque (só o banco tem)",
        "cliente_apontamentos": "cliente da OP no Apontamentos (OrdensProducao.NomeCliente: a unidade que recebe; só o banco tem)",
        "qtd_a_produzir": "ficha da OP: quantidade a produzir em unidades (view do Tráfego, cartfl)",
        "folhas_planejadas": "ficha da OP: folhas de cartão previstas (view do Tráfego, qtdfl)",
        "formato": "ficha da OP: formato de impressão em mm, ex. 1037x732 (view do Tráfego, formatodecorte)",
        "gramatura": "ficha da OP: gramatura do cartão em g/m² (view do Tráfego, PGramatura)",
    },
    "producao": {
        "op": "(*) número da OP",
        "maquina": "(*) código do recurso/máquina, com o nome do sistema de produção (ex.: Impressora 03)",
        "qtd_produzida": "(*) quantidade da linha (o significado depende de status_detalhe)",
        "qtd_planejada": "quantidade planejada da OP naquela máquina",
        "cliente": "(*) nome do cliente",
        "produto": "descrição do produto",
        "operacao": "nome da operação",
        "faca": "código da faca",
        "turno": "turno",
        "turma": "turma",
        "operador": "nome do operador",
        "qtd_refugo": "quantidade de refugo",
        "status_detalhe": "DescDet: 'GoodPieces' = produção, 'Scrap' = TOTAL da perda, demais = motivo da perda",
        "motivo_refugo": "motivo da perda",
        "data": "data da produção (usada pelo período do painel)",
        "setor": "CodSetor: setor da máquina no sistema de produção (vira o mapa indice.setor_producao; não fica na tabela)",
    },
    "apontamentos": {
        "op": "(*) número da OP",
        "qtd_apontada": "(*) quantidade apontada",
        "maquina": "(*) código do recurso/máquina, com o nome do apontamento (ex.: IMP 03-A)",
        "data": "data do apontamento",
        "operacao": "operação",
        "turno": "turno",
        "operador": "operador",
    },
    # Trechos de status do sistema de produção (mesma view do sistema de produção), um por linha: base das telas "Setup", "Paradas" e
    # "Performance" (separados em dados.py por separar_producao).
    "tempos": {
        "op": "(*) número da OP (vazio = máquina parada sem OP; a linha é mantida)",
        "maquina": "(*) código do recurso/máquina, com o nome do sistema de produção",
        "inicio": "(*) início do trecho (dtinicio)",
        "fim": "fim do trecho (dtfim); vazio = trecho ainda em andamento",
        "tipo": "(*) DescStatus: o que a máquina estava fazendo (TROCA DE CHAPAS, ACERTO DE COR E REGISTRO...)",
        "grupo": "GrupoStatus: SETUP, OPERACIONAL, MANUTENCAO...",
        "classificacao": "Classificacao: Produção, Parada não Planejada, Parada Planejada I/II, 'Tempo fora Turno'",
        "detalhe": "DescDet do trecho (ex.: LAVAGEM MANUAL)",
        "turno": "turno",
        "turma": "turma",
        "operador": "nome do operador",
        "faca": "código da faca",
        "cliente": "nome do cliente no sistema de produção (o grupo)",
        "produto": "descrição do produto",
        "velocidade": "RunSpeed: velocidade planejada da OP na máquina, em peças/hora",
        "data": "data do trecho na view (a mesma coluna data das peças boas do sistema de produção)",
        "setor": "CodSetor: setor da máquina no sistema de produção (OFFSET, CORTE E VINCO, COLAGEM...)",
    },
    # Lançamentos de perda com a etapa em que foram lançados (aba "Etapas" da tela Perdas). Só o banco tem
    # (tabelas do sistema de produção); nas bases, só a de demonstração.
    "perdas_etapa": {
        "op": "(*) número da OP",
        "maquina": "(*) código do recurso/máquina, com o nome do sistema de produção",
        "data": "dia de produção da corrida (o mesmo da Base Produção)",
        "lancado_em": "(*) instante do lançamento da perda (DtProduction)",
        "perda": "(*) peças perdidas no lançamento (positivas)",
        "codigo": "código de status que a máquina estava rodando (vazio = nenhum)",
        "grupo": "grupo do código no sistema de produção (SETUP, OPERACIONAL, MANUTENCAO...)",
        "classificacao": "classificação do trecho no sistema de produção (Produção, Parada Planejada II...)",
        "turno": "turno",
        "turma": "turma",
        "operador": "nome do operador",
        "faca": "código da faca",
        "cliente": "nome do cliente no sistema de produção (o grupo)",
        "produto": "descrição do produto",
    },
    # Arte, tintas e lotes da OP (estoque do ERP). Só o banco tem; nas bases, só a de demonstração.
    "materiais": {
        "op": "(*) número da OP",
        "origem": "(*) arte (a arte da OP), planejado (tinta/verniz da arte), consumido (requisição − devolução, com "
                  "lote) ou produzido (lote de produto acabado da OP)",
        "estrutura": "código da estrutura da OP (OrdensProducao.CodEstrutura): o nome da imagem da arte (só em arte)",
        "status_arte": "ARTE NOVA / ARTE REPETIÇÃO (EstruturasOp.usr_status_arte; só em arte)",
        "item": "código do item no estoque (tinta, verniz, cartão...; no produzido, o produto)",
        "descricao": "descrição do item",
        "grupo": "grupo do item no estoque: TIN (tinta), TIN_INT (tinta formulada na casa), VERN (verniz)...",
        "posicao": "posição (torre) da tinta na arte (só em planejado)",
        "lado": "F (frente) / V (verso) (só em planejado)",
        "lote": "lote (consumido e produzido; UNICO = sem lote)",
        "quantidade": "quantidade consumida (requisitada − devolvida) ou produzida",
        "unidade": "unidade da quantidade (KG, UN, FL...)",
        "data": "data da primeira requisição / entrada do lote",
        "tipo_material": "tipo do item no estoque (ItensEstoque.TipoDeMaterial; PF = cartão/papel)",
    },
    # Lotes: de onde veio e para onde foi (razão do estoque do ERP). Só o banco tem; nas bases, só a de
    # demonstração. Uma linha por: entrada (NF de compra), maquina/devolvido_maquina (requisição/devolução do centro
    # de custo), faturado (NF de venda), outro (transação de significado não confirmado) e centro_custo (cadastro).
    "lotes": {
        "origem": "(*) entrada, maquina, devolvido_maquina, faturado, outro ou centro_custo",
        "op": "número da OP (vazio: estes lançamentos não têm OP)",
        "item": "código do item no estoque",
        "descricao": "descrição do item",
        "grupo": "grupo do item no estoque (TIN, ADES, DUPLEX...)",
        "tipo_material": "tipo do item no estoque (PF = cartão/papel; PA = produto acabado)",
        "lote": "lote (o número interno, criado na entrada ou na produção)",
        "data": "data do primeiro lançamento da linha",
        "quantidade": "quantidade (sempre positiva; o sentido é o da origem)",
        "unidade": "unidade da quantidade (KG, UN, FL...)",
        "documento": "NF de compra (entrada), requisição (maquina) ou NF de venda com série (faturado)",
        "cod_parceiro": "código do fornecedor (entrada) ou do cliente (faturado); no outro, o DocumentoOrigem2",
        "parceiro": "nome do fornecedor (entrada) ou do cliente (faturado)",
        "detalhe": "texto da NF de venda: produto e OC do cliente (faturado)",
        "centro_custo": "centro de custo da requisição (maquina) ou do cadastro (centro_custo)",
        "transacao": "código da transação no ERP (ENT, RMC, DMI, REM ou o código do outro)",
        "maquina": "máquina do centro de custo no cadastro do ERP (Recursos.CodRecurso; só em centro_custo)",
        "setor": "setor da máquina no cadastro do ERP (só em centro_custo)",
    },
    # Cadastro de usuários do Windows (Apontamentos): só login, nome e se está ativo ("1" / "0").
    "usuarios_windows": {
        "login": "(*) login do Windows (LogUser)",
        "nome": "nome da pessoa",
        "ativo": "1 = ativo, 0 = inativo",
    },
    # Cartão atendido (tela "Atendimento"): o "Qtde Atendida" em folhas (FL) do relatório 05 do Apontamentos. Só o banco
    # tem; nas bases, só a de demonstração. Uma linha por: lancamento (cartão em folha lançado para a OP, por
    # item × transação × requisição × lote × dia) e fator (embalagens por folha de cada processo programado na OP).
    "atendimento": {
        "op": "(*) número da OP",
        "origem": "(*) lancamento ou fator",
        "item": "código do cartão no estoque (no fator: o cartão cadastrado no processo; vazio = nenhum)",
        "descricao": "descrição do cartão",
        "transacao": "RMP / RME (atendido, soma) ou DMP / DPCI (devolvido, subtrai)",
        "requisicao": "número da requisição (DocumentoOrigem1)",
        "lote": "lote do cartão",
        "data": "data do movimento (DataLanc)",
        "quantidade": "folhas (sempre positivas; o sentido é o da transação)",
        "unidade": "unidade (FL)",
        "processo": "processo programado na OP (só no fator)",
        "fator": "embalagens por folha no processo (só no fator; 0 = processo sem saída cadastrada)",
    },
    # OEE, base Produção (tela "OEE"): a view do sistema de produção agregada por máquina × turma × dia de produção × código. Só o banco
    # tem; nas bases, só a de demonstração. Sem OP (o OEE é da máquina).
    "oee_producao": {
        "maquina": "(*) código do recurso/máquina, com o nome do sistema de produção",
        "turma": "turma (A, B, C, D)",
        "data": "(*) dia de produção (colunas dia/mes/ano da view: a turma C da noite fica no dia em que começou)",
        "tipo": "DescStatus (vazio nas linhas de peças)",
        "grupo": "GrupoStatus (o nome do grupo: PARADA PLANEJADA, SETUP, OPERACIONAL...)",
        "classificacao": "Classificacao (Produção, Parada não Planejada, Parada Planejada I/II, Tempo fora Turno)",
        "linhas": "quantas linhas da view (trechos) foram somadas",
        "horas": "(*) horas dos trechos de status (dtfim − dtinicio); 0 nas linhas de peças",
        "velocidade_soma": "soma do RunSpeed dos trechos com velocidade",
        "velocidade_n": "quantos trechos têm velocidade",
        "goodpieces": "soma das peças das linhas GoodPieces",
        "scrap": "soma das peças das linhas Scrap (negativa na view)",
    },
    # OEE, base Apontamentos (tela "OEE"): os apontamentos agregados por máquina × dia × turno × código. Só o banco tem;
    # nas bases, só a de demonstração. Sem OP.
    "oee_apontamentos": {
        "maquina": "(*) código do recurso/máquina, com o nome do apontamento (ex.: IMP 03-A)",
        "data": "(*) dia do apontamento (DtProducao)",
        "turno": "turno (1, 2, 3)",
        "codigo": "código de apontamento (CodApont)",
        "descricao": "descrição do código",
        "classificacao": "classificação do código (Acerto, Refeição, manutenção eletr...)",
        "classe": "classificacao3 do código: Produtivo, Setup, Improdutivo, Parada Planejada, Ociosidade, Informativo",
        "apontamentos": "quantos apontamentos foram somados",
        "horas": "(*) horas apontadas (QtdHoras)",
        "qtd": "quantidade produzida (corte de bobina × fator da unidade)",
        "acerto": "desperdício de acerto",
        "virando": "desperdício virando",
        "qtd_com_velocidade": "quantidade dos apontamentos com RunSpeed no planejamento",
        "qtd_x_parametro": "Σ quantidade × parâmetro (arredondar(RunSpeed × 1,167) ÷ 1,1)",
        "metros": "Σ (gabarito + comprimento da embalagem da faca) × quantidade (colagem)",
    },
}

OBRIGATORIAS = {"op", "qtd_solicitada", "qtd_apontada", "qtd_produzida", "maquina", "cliente"}
# Fonte com obrigatórias próprias (as marcadas com (*) no CONTRATO dela).
OBRIGATORIAS_DA_FONTE = {"tempos": {"op", "maquina", "inicio", "tipo"},
                         "perdas_etapa": {"op", "maquina", "lancado_em", "perda"},
                         "materiais": {"op", "origem"},
                         "lotes": {"origem"},
                         "atendimento": {"op", "origem"},
                         "oee_producao": {"maquina", "data", "horas"},
                         "oee_apontamentos": {"maquina", "data", "horas"},
                         "usuarios_windows": {"login"}}
COLUNAS_DE_DATA = ("data", "inicio", "fim", "lancado_em")
# Fontes em que a linha sem OP continua (trecho de setup com a máquina sem OP conta no tempo da máquina; entrada,
# requisição para máquina e NF de venda de um lote não têm OP).
FONTES_COM_LINHAS_SEM_OP = {"tempos", "lotes"}
# Fontes que não têm OP nenhuma (o OEE é por máquina): nada de OP para normalizar nem para exigir.
FONTES_SEM_OP = {"oee_producao", "oee_apontamentos", "usuarios_windows"}
COLUNAS_NUMERICAS = ("qtd_solicitada", "qtd_apontada", "qtd_produzida", "qtd_planejada", "qtd_refugo",
                     "qtd_entregue", "qtd_sem_nf", "paletes_sem_nf", "cancelado", "perda", "quantidade", "fator",
                     "velocidade")


def _encontrar_coluna(df, aliases, obrigatoria=True):
    encontrados = {}
    for coluna in df.columns:
        encontrados.setdefault(normalizar_cabecalho(coluna), coluna)
    for alias in aliases:
        chave = normalizar_cabecalho(alias)
        if chave in encontrados:
            return encontrados[chave]
    if obrigatoria:
        raise ErroFonte(
            "Não encontrei uma coluna obrigatória. "
            f"Esperava uma destas: {', '.join(aliases)}. "
            f"Colunas disponíveis: {', '.join(map(str, df.columns))}"
        )
    return None


def _coluna_de_data(df, ja_usadas):
    """Último recurso para a coluna de data: um cabeçalho com "data"/"dt" no nome.

    Só é usado quando nenhum nome conhecido (config.COLUNAS) existe. O diagnóstico mostra
    quando isso aconteceu, para o usuário conferir se a coluna escolhida é a certa.
    """
    for coluna in df.columns:
        chave = normalizar_cabecalho(coluna)
        if coluna not in ja_usadas and chave and ("data" in chave or chave.startswith("dt")):
            return coluna
    return None


_DATA_ISO = re.compile(r"^\s*\d{4}-\d{2}-\d{2}")


def _por_valor(serie, funcao):
    """O mesmo que `serie.map(funcao)`, chamando `funcao` uma vez por valor DIFERENTE (as OPs, máquinas e
    quantidades se repetem muito: no banco são milhões de chamadas a menos a cada atualização)."""
    codigos, unicos = pd.factorize(serie, use_na_sentinel=False)
    if len(unicos) == len(serie):
        return serie.map(funcao)
    convertidos = pd.Series(unicos, dtype=object).map(funcao)
    return pd.Series(convertidos.to_numpy()[codigos], index=serie.index, dtype=convertidos.dtype)


def _para_data(serie):
    """Datas como objeto (Excel, driver do banco) ou texto: "29/09/2026" (Brasil) ou "2026-09-29" (ISO).

    O texto ISO, comum quando o banco devolve a data como texto, é lido à parte: com dia-primeiro
    o pandas pode confundir dia e mês nele.
    """
    iso = _por_valor(serie, lambda v: isinstance(v, str) and _DATA_ISO.match(v) is not None).astype(bool)
    resultado = pd.to_datetime(serie.where(~iso), errors="coerce", dayfirst=True)
    if iso.any():
        resultado = resultado.astype("datetime64[ns]")
        resultado[iso] = pd.to_datetime(serie[iso].str.strip(), errors="coerce", format="ISO8601")
    return resultado


def _chave_texto(serie):
    return serie.map(lambda v: normalizar_cabecalho(v) if isinstance(v, str) else "")


def mascara_setup(tempos):
    """Trechos de setup: grupo de config.GRUPOS_DE_TEMPO ou código de config.CODIGOS_DE_SETUP (o código SETUP,
    de outro grupo no sistema de produção). O resto da fonte "tempos" são as paradas."""
    grupos = {normalizar_cabecalho(g) for g in config.GRUPOS_DE_TEMPO}
    codigos = {normalizar_cabecalho(c) for c in config.CODIGOS_DE_SETUP}
    return _chave_texto(tempos["grupo"]).isin(grupos) | _chave_texto(tempos["tipo"]).isin(codigos)


def mascara_manutencao(tempos):
    """Trechos do grupo de manutenção do sistema de produção (config.GRUPOS_DE_MANUTENCAO): parada mostrada como Manutenção."""
    if "grupo" not in tempos:
        return pd.Series(False, index=tempos.index)
    grupos = {normalizar_cabecalho(g) for g in config.GRUPOS_DE_MANUTENCAO}
    return _chave_texto(tempos["grupo"]).isin(grupos)


def _mascara_producao(tempos):
    """Trechos de produção (Classificacao "Produção") que não são setup (o setup é setup qualquer que seja a
    classificação)."""
    producao = _chave_texto(tempos["classificacao"]) == normalizar_cabecalho(config.CLASSIFICACAO_PRODUCAO)
    return producao & ~mascara_setup(tempos)


def so_trechos_de_status(tempos):
    """Só as linhas que são trechos de status (tipo preenchido): setup, paradas e produção.

    Na base, a aba do sistema de produção traz tudo (peças boas, perdas, todos os status); no banco a consulta já filtra.
    """
    return tempos[_chave_texto(tempos["tipo"]) != ""].reset_index(drop=True)


def separar_producao(tempos):
    """Trechos de status -> (setup e paradas, produção). O primeiro é o que as telas Setup, Paradas e Turno sempre
    receberam; o segundo, as horas em produção da tela Performance."""
    producao = _mascara_producao(tempos)
    return tempos[~producao].reset_index(drop=True), tempos[producao].reset_index(drop=True)


def compartilhar_textos(df):
    """Cada texto repetido passa a ser UM objeto só na memória (muda o tamanho, não os valores).

    A base e o banco entregam um texto novo por célula: "Impressora 03" em 40 mil linhas = 40 mil cópias.
    Com uma só cópia por valor, os dados lidos ocupam ~70% menos memória (medido no demo: 101 -> 28 MB)
    e o cache em disco também diminui. Vazios ficam como vieram (None continua None, NaN continua NaN).
    """
    for coluna in df.columns:
        serie = df[coluna]
        if not (serie.dtype == object or pd.api.types.is_string_dtype(serie.dtype)):
            continue
        codigos, unicos = pd.factorize(serie)
        if not 0 < len(unicos) < len(serie) // 2:   # quase tudo diferente: nada a ganhar
            continue
        valores = serie.to_numpy(dtype=object, copy=True)
        preenchidos = codigos >= 0
        valores[preenchidos] = np.asarray(unicos, dtype=object)[codigos[preenchidos]]
        df[coluna] = pd.Series(valores, index=serie.index, dtype=serie.dtype)
    return df


def padronizar(df, fonte):
    """Bruto (base ou resultado do SQL) -> DataFrame só com as colunas internas, já tipadas."""
    cfg = config.COLUNAS[fonte]
    obrigatorias = OBRIGATORIAS_DA_FONTE.get(fonte, OBRIGATORIAS)
    saida = pd.DataFrame(index=df.index)
    usadas, aproximadas = {}, []

    for interno, aliases in cfg.items():
        # O próprio nome interno vale como último alias: é o que a consulta SQL devolve com AS.
        coluna = _encontrar_coluna(df, (*aliases, interno), obrigatoria=interno in obrigatorias)
        if coluna is None and interno == "data":
            coluna = _coluna_de_data(df, set(usadas.values()))
            if coluna is not None:
                aproximadas.append(interno)
        usadas[interno] = coluna
        saida[interno] = df[coluna] if coluna is not None else None

    if fonte not in FONTES_SEM_OP:
        saida["op"] = _por_valor(saida["op"], normalizar_op)

    for coluna in COLUNAS_NUMERICAS:
        if coluna in saida:
            saida[coluna] = _por_valor(saida[coluna], para_numero)

    for coluna in COLUNAS_DE_DATA:
        if coluna in saida:
            saida[coluna] = _para_data(saida[coluna])

    # `saida` já é uma tabela nova (não divide nada com o bruto): copiar de novo era uma cópia inteira à toa no meio da
    # leitura. Só quando alguma linha sai (OP vazia) o recorte é copiado.
    if fonte in FONTES_SEM_OP or fonte in FONTES_COM_LINHAS_SEM_OP or saida["op"].notna().all():
        resultado = saida
    else:
        resultado = saida[saida["op"].notna()].copy()
    if fonte == "tempos":
        resultado = so_trechos_de_status(resultado)
    compartilhar_textos(resultado)
    # Guardado junto com os dados (e no cache) para o diagnóstico de colunas.
    resultado.attrs["colunas"] = {
        "lidas": [str(c) for c in df.columns],
        "usadas": {k: (str(v) if v is not None else None) for k, v in usadas.items()},
        "aproximadas": aproximadas,
        "linhas_com_data": int(resultado["data"].notna().sum()) if "data" in resultado else None,
        "linhas": int(len(resultado)),
    }
    return resultado
