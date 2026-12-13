"""Índice em memória: cruza Dados Tráfego, Base Produção e SQL Apontamentos UMA vez, ao carregar.

Situação da OP (o alerta): pelo CPA (quantidade entregue) × solicitada ± a margem (config.MARGEM_ACEITAVEL,
a mesma para todas as OPs).
    CPA acima do máximo = EXCEDIDA (a qualquer momento); abaixo do mínimo = QUEBRA, mas só com a OP
    ENCERRADA no ERP (aberta, o CPA ainda pode crescer); entre os dois = DENTRO DA MARGEM; o resto
    (sem CPA, aberta abaixo do mínimo, cancelada, sem solicitada) = PENDENTE.
A comparação por máquina (peças boas do sistema de produção × planejado) continua calculada, mas é só informação.

Por que existe: antes, cada pesquisa ou abertura de OP varria as bases inteiras. Aqui
fazemos todo o cruzamento de uma vez (vetorizado, sem laço por OP) e guardamos o resultado.
Depois disso, pesquisar é só filtrar uma tabela pequena — por isso a busca é instantânea.

As três bases NÃO são concatenadas. A chave é a OP:

    Dados Tráfego --(OP)--> OP <--(OP)-- Base Produção --(OP + máquina)--> SQL Apontamentos

Tabelas principais:
    maq  -> uma linha por OP + máquina (planejado do sistema de produção, apontado do Apontamentos, situação)
    ops  -> uma linha por OP (resumo para busca, filtros e dashboard)
"""
import html
import re
from dataclasses import dataclass, field

import numpy as np
import pandas as pd

from backend import config
from backend.services import setores
from backend.services.maquinas import PLANTAS, obter_nome_apontamentos, obter_nome_producao, planta_da_maquina, texto_das_plantas
from backend.utils.texto import normalizar_texto

STATUS_EXCEDIDA = "EXCEDIDA"
STATUS_QUEBRA = "QUEBRA"
STATUS_DENTRO = "DENTRO DA MARGEM"
# Máquina sem planejado: a comparação peças boas × planejado não se aplica.
STATUS_SEM_PLANEJAMENTO = "SEM PLANEJAMENTO"
# OP sem veredito pelo CPA (sem CPA, aberta com CPA abaixo do mínimo, cancelada, sem solicitada).
STATUS_PENDENTE = "PENDENTE"

# Status da OP no ERP (OrdensProducao.Situacao + Cancelado).
OP_ABERTA = "ABERTA"
OP_ENCERRADA = "ENCERRADA"
OP_CANCELADA = "CANCELADA"
# Valor do filtro na URL (?status=abertas) -> status da OP no ERP. "sem_status" = OP que o ERP não trouxe.
FILTRO_STATUS = {"abertas": OP_ABERTA, "encerradas": OP_ENCERRADA, "canceladas": OP_CANCELADA, "sem_status": None}


def mascara_status(status_op, filtro):
    """Série booleana: OPs com o status pedido (filtro = chave de FILTRO_STATUS)."""
    alvo = FILTRO_STATUS[filtro]
    return status_op.isna() if alvo is None else status_op == alvo


def contar_status(status_op):
    """{"abertas": n, "encerradas": n, "canceladas": n, "sem_status": n} de uma série de status_op."""
    return {chave: int(mascara_status(status_op, chave).sum()) for chave in FILTRO_STATUS}

_COLUNAS_TEXTO_PRODUCAO = ("maquina", "cliente", "produto", "operacao", "faca", "turno", "turma",
                      "operador", "status_detalhe")
# Colunas do contrato do sistema de produção que nenhuma conta usa (a perda é a soma dos motivos do DescDet; a consulta do banco nem as
# traz): continuam na descrição das colunas lidas (área técnica), mas não ficam no índice (8 bytes por linha cada).
_COLUNAS_PRODUCAO_SEM_USO = ("qtd_refugo", "motivo_refugo")
_COLUNAS_TEXTO_APONTAMENTOS = ("maquina", "operacao", "turno", "operador")
_COLUNAS_TEXTO_TRAFEGO = ("produto", "faca")


@dataclass
class Indice:
    ops: pd.DataFrame                 # resumo por OP (indexado por posição; coluna "op")
    ops_por_numero: pd.DataFrame      # o mesmo resumo, indexado pelo número da OP
    maq: pd.DataFrame                 # OP + máquina
    pos_maq: dict                     # OP -> posições em maq
    producao: pd.DataFrame
    pos_producao: dict
    apontamentos: pd.DataFrame
    pos_apontamentos: dict
    trafego: pd.DataFrame
    pos_trafego: dict
    ops_por_maquina: dict             # rótulo da máquina -> conjunto de OPs
    ops_por_planta: dict              # "matriz"/"filial" -> OPs que passaram por máquina da planta
    maquinas: pd.DataFrame            # rótulo, nomes, n_ops, n_excedidas (para filtros e dashboard)
    valores: dict = field(default_factory=dict)  # "cliente"/"faca"/"produto" -> tabela p/ sugestões
    tem_datas: bool = False
    setor_producao: dict = field(default_factory=dict)   # máquina -> CodSetor nas linhas do sistema de produção (a janela inteira; setores.py)
    derivados: dict = field(default_factory=dict)   # tabelas calculadas na 1ª consulta (ex.: perdas por motivo)
    tempos: object = None             # trechos de setup e de parada do sistema de produção (fonte opcional "tempos"); None = indisponível
    erro_tempos: object = None        # por que os tempos não vieram (as telas Setup, Paradas e Performance mostram)
    trechos_producao: object = None   # trechos de produção do sistema de produção (a mesma fonte "tempos", separada na carga)
    perdas_etapa: object = None       # cada perda com o código em que foi lançada (fonte opcional; só o banco)
    erro_perdas_etapa: object = None  # por que não vieram (a aba "Etapas" da tela Perdas mostra)
    materiais: object = None          # arte, tintas e lotes de cada OP (fonte opcional; só o banco)
    erro_materiais: object = None     # por que não vieram (a página da OP e os filtros material/lote mostram)
    lotes: object = None              # entradas, requisições para máquina e NF de venda de cada lote (fonte opcional)
    erro_lotes: object = None         # por que não vieram (a tela Rastreabilidade mostra)
    atendimento: object = None        # cartão em folha atendido para cada OP e fatores de embalagem (fonte opcional)
    erro_atendimento: object = None   # por que não vieram (a tela Atendimento e o cartão da OP mostram)
    oee_producao: object = None            # horas e peças por máquina × turma × dia de produção (fonte opcional; tela OEE)
    erro_oee_producao: object = None       # por que não vieram (a aba Base Produção da tela OEE mostra)
    oee_apontamentos: object = None        # apontamentos por máquina × turno × dia (fonte opcional; tela OEE)
    erro_oee_apontamentos: object = None   # por que não vieram (a aba Base Apontamentos da tela OEE mostra)
    usuarios_windows: object = None   # login, nome e ativo do cadastro do Windows (fonte opcional; pedido de acesso)
    erro_usuarios_windows: object = None   # por que não veio


# ------------------------------------------------------------------ utilitários

def _texto_limpo(valor):
    if valor is None or (not isinstance(valor, str) and pd.isna(valor)):
        return None
    if isinstance(valor, float) and valor.is_integer():
        valor = int(valor)
    # Textos vindos do Excel às vezes trazem quebras de linha codificadas ("&#xA;", "_x000D_"...).
    # Aqui viram espaço comum, para não aparecerem como lixo na tela.
    texto = " ".join(html.unescape(str(valor)).replace("_x000D_", " ").replace("_x000A_", " ").split())
    return texto or None


def _limpar_texto(serie):
    """Limpa cada valor DIFERENTE uma vez só; as linhas repetidas apontam para o mesmo texto limpo
    (mais rápido e bem menos memória do que um texto novo por linha)."""
    codigos, unicos = pd.factorize(serie, use_na_sentinel=False)
    limpos = pd.Series(unicos, dtype=object).map(_texto_limpo).astype(object).to_numpy()
    return pd.Series(limpos[codigos], index=serie.index, dtype=object)


def _numeros(serie):
    return pd.to_numeric(serie, errors="coerce")


def _juntar_unicos(df, coluna, separador=" | "):
    """OP -> textos distintos da coluna, unidos (ex.: todas as facas de uma OP)."""
    par = df[["op", coluna]].dropna().drop_duplicates()
    if par.empty:
        return pd.Series(dtype=object)
    return par.groupby("op")[coluna].agg(separador.join)


def _contagem_ops(df, coluna):
    """Quantas OPs distintas têm cada valor da coluna. Devolve DataFrame valor/norm/n."""
    par = df[["op", coluna]].dropna().drop_duplicates()
    if par.empty:
        return pd.DataFrame({"valor": [], "norm": [], "n": []})
    contagem = par.groupby(coluna).size().rename("n").reset_index().rename(columns={coluna: "valor"})
    contagem["norm"] = contagem["valor"].map(normalizar_texto)
    return contagem.sort_values("n", ascending=False).reset_index(drop=True)


# ------------------------------------------------------------------ construção

def _preparar(trafego, producao, apontamentos):
    trafego = trafego.reset_index(drop=True).copy()
    producao = producao.drop(columns=[c for c in _COLUNAS_PRODUCAO_SEM_USO if c in producao.columns]).reset_index(drop=True).copy()
    apontamentos = apontamentos.reset_index(drop=True).copy()

    for coluna in _COLUNAS_TEXTO_TRAFEGO:
        trafego[coluna] = _limpar_texto(trafego[coluna])
    for coluna in _COLUNAS_TEXTO_PRODUCAO:
        producao[coluna] = _limpar_texto(producao[coluna])
    for coluna in _COLUNAS_TEXTO_APONTAMENTOS:
        apontamentos[coluna] = _limpar_texto(apontamentos[coluna])

    trafego["qtd_solicitada"] = _numeros(trafego["qtd_solicitada"])
    for coluna in ("qtd_entregue", "qtd_sem_nf", "paletes_sem_nf", "cancelado", "qtd_a_produzir", "folhas_planejadas",
                   "gramatura"):   # opcionais: fonte sem elas = sem CPA / sem NF / sem status
        trafego[coluna] = _numeros(trafego[coluna]) if coluna in trafego else np.nan
    trafego["cliente_apontamentos"] = _limpar_texto(trafego["cliente_apontamentos"]) if "cliente_apontamentos" in trafego else None
    trafego["formato"] = _limpar_texto(trafego["formato"]) if "formato" in trafego else None
    trafego["situacao_op"] = (_limpar_texto(trafego["situacao_op"]).str.upper()
                              if "situacao_op" in trafego else None)
    for coluna in ("dt_encerramento", "dt_emissao", "sem_nf_desde"):   # só o banco tem (e o demo)
        trafego[coluna] = pd.to_datetime(trafego[coluna], errors="coerce") if coluna in trafego else pd.NaT
    producao["qtd_produzida"] = _numeros(producao["qtd_produzida"])
    producao["qtd_planejada"] = _numeros(producao["qtd_planejada"])
    apontamentos["qtd_apontada"] = _numeros(apontamentos["qtd_apontada"])

    colunas_de_perda(producao)   # produção, Scrap e perda (a regra do sistema de produção)
    return trafego, producao, apontamentos


def colunas_de_perda(producao):
    """Põe no sistema de produção (no lugar) "_scrap", "_perda" e "_producao". A perda é a do sistema de produção
. Cada linha tem um DescDet:

    - "GoodPieces" -> peças contadas; "Scrap" -> lançamento de perda (vem NEGATIVO): peças boas são
      GoodPieces − Scrap, como no sistema de produção;
    - os motivos (VIRANDO, SETUP, REAPROV MALA DE ACERTO...) -> a PERDA é a soma deles, em módulo. Scrap sem
      motivo não é perda (só desconta das boas) e motivo acima do Scrap é. Conferido:
      bate com o sistema de produção em 8.342 de 8.401 OPs; perda = Scrap batia em 8.332 (o resto é o resumo do
      sistema de produção zerado ou menor, ainda sem explicação);
    - "Rework" (retrabalho) não é motivo de perda.

    Produção = peças boas + perda (o "produzido" do sistema de produção), para peças boas = produção − perda.
    """
    tipo = producao["status_detalhe"].fillna("").astype(str).str.strip().str.casefold()
    qtd = pd.to_numeric(producao["qtd_produzida"], errors="coerce").fillna(0)
    producao["_scrap"] = qtd.abs().where(tipo == config.DESCDET_PERDA.casefold(), 0)
    producao["_perda"] = qtd.abs().where(eh_motivo(tipo), 0)
    producao["_mala"] = qtd.abs().where(eh_mala(tipo), 0)   # sombra: só para saber que teve mala; nunca entra na perda
    producao["_producao"] = qtd.where(tipo == config.DESCDET_PRODUCAO.casefold(), 0) - producao["_scrap"] + producao["_perda"]
    return producao


def eh_motivo(tipo):
    """DescDet (já em casefold) -> é linha de motivo de perda? Tudo o que não é produção, Scrap, Rework ou vazio."""
    fora = {"", config.DESCDET_PERDA.casefold(), config.DESCDET_PRODUCAO.casefold(),
            config.DESCDET_RETRABALHO.casefold()}
    return ~tipo.isin(fora) & ~eh_mala(tipo)


def eh_mala(tipo):
    """DescDet (já em casefold) -> é linha de mala (folha separada passando, não é perda; ver PALAVRAS_FORA_DA_PERDA)?"""
    palavras = "|".join(re.escape(p) for p in config.PALAVRAS_FORA_DA_PERDA)
    return tipo.str.contains(rf"\b(?:{palavras})\b", regex=True)


def scrap_sem_motivo(linhas):
    """Peças de Scrap sem motivo (não são perda; só aviso): por OP × máquina × dia × turno, o Scrap além dos motivos."""
    if linhas.empty:
        return 0.0
    dia = pd.to_datetime(linhas["data"], errors="coerce").dt.normalize()
    somas = linhas.groupby([linhas["op"], linhas["maquina"], dia, linhas["turno"]], dropna=False)[["_scrap", "_perda", "_mala"]].sum()
    return float((somas["_scrap"] - somas["_perda"] - somas["_mala"]).clip(lower=0).round(6).sum())   # mala não é "sem motivo"


def _tabela_maquinas(producao, apontamentos):
    """Uma linha por OP + máquina: planejado (Produção) x apontado (Apontamentos)."""
    com_maquina = producao.dropna(subset=["maquina"])
    maq_producao = com_maquina.groupby(["op", "maquina"], sort=False).agg(
        qtd_planejada=("qtd_planejada", "first"),   # primeiro valor preenchido
        operacao=("operacao", "first"),
        faca=("faca", "first"),
        producao_producao=("_producao", "sum"),
        perda=("_perda", "sum"),
    ).reset_index()
    maq_producao["ordem"] = np.arange(len(maq_producao))
    # Nome equivalente no Apontamentos (mapa confirmado; sem equivalência, o próprio nome).
    maq_producao["maquina_apontamentos"] = maq_producao["maquina"].map(obter_nome_apontamentos)

    apontamentos_com_maquina = apontamentos.dropna(subset=["maquina"])
    apontado = (apontamentos_com_maquina.groupby(["op", "maquina"], sort=False)["qtd_apontada"].sum()
                .reset_index().rename(columns={"maquina": "maquina_apontamentos"}))

    maq = maq_producao.merge(apontado, how="outer", on=["op", "maquina_apontamentos"], indicator=True)
    maq["so_apontamentos"] = maq["_merge"] == "right_only"   # apontou no Apontamentos, mas não está no sistema de produção
    maq["so_producao"] = maq["_merge"] == "left_only"        # está no sistema de produção, sem apontamento casado
    # OP que só existe no Apontamentos: usa o nome do sistema de produção equivalente (ex.: "IMP 03-A" -> "Impressora 03"), para a
    # mesma máquina não aparecer duas vezes nos filtros e rankings. Sem equivalência, fica o próprio nome.
    maq["maquina"] = maq["maquina"].fillna(maq["maquina_apontamentos"].map(obter_nome_producao))
    maq["ordem"] = maq["ordem"].fillna(10**9)
    for coluna in ("producao_producao", "perda", "qtd_apontada"):
        maq[coluna] = maq[coluna].fillna(0.0)
    maq = maq.drop(columns="_merge").sort_values(["op", "so_apontamentos", "ordem"], kind="stable").reset_index(drop=True)

    # Peças boas = produção do sistema de produção (linhas que não são Scrap) menos a perda (linhas Scrap).
    maq["pecas_boas"] = maq["producao_producao"] - maq["perda"]

    planejado = maq["qtd_planejada"]
    boas = maq["pecas_boas"]
    m = config.MARGEM_ACEITAVEL
    maq["status"], com_plano = classificar(boas, planejado, m, m)
    maq["excedida"] = maq["status"] == STATUS_EXCEDIDA
    maq["quebra"] = maq["status"] == STATUS_QUEBRA
    maq["dentro"] = maq["status"] == STATUS_DENTRO
    with np.errstate(divide="ignore", invalid="ignore"):
        maq["percentual"] = np.where(com_plano, boas / planejado * 100, np.nan)
    maq["diferenca"] = np.where(com_plano, boas - planejado, np.nan)
    return maq


def classificar(boas, planejado, margem_acima, margem_abaixo):
    """Situação de cada máquina. Devolve (situações, máscara "tem planejado").

    Regra do projeto (tudo pelo sistema de produção; o Apontamentos NÃO entra): peças boas × planejado, com a margem
    (um número ou uma por linha). Acima da margem = EXCEDIDA; abaixo = QUEBRA; entre as duas
    = DENTRO DA MARGEM. Sem planejado (> 0) a regra não se aplica: SEM PLANEJAMENTO. Nada usa data.
    """
    com_plano = planejado.notna() & (planejado > 0)
    # Comparação ×100 em vez de × 1,05: evita erro de arredondamento bem na borda (1.050 de 1.000).
    excedida = com_plano & (boas * 100 > planejado * (100 + margem_acima))
    quebra = com_plano & (boas * 100 < planejado * (100 - margem_abaixo))
    situacoes = np.select([~com_plano, excedida, quebra],
                          [STATUS_SEM_PLANEJAMENTO, STATUS_EXCEDIDA, STATUS_QUEBRA], default=STATUS_DENTRO)
    return situacoes, com_plano


def status_erp(situacao, cancelado):
    """Status da OP no ERP: cancelada (Cancelado = 1) > encerrada (E) > aberta (A); sem dado = None."""
    status = np.select([cancelado.fillna(0) > 0, situacao == "E", situacao == "A"],
                       [OP_CANCELADA, OP_ENCERRADA, OP_ABERTA], default="")
    return pd.Series(status, index=situacao.index, dtype=object).replace("", None)


def classificar_cpa(cpa, solicitada, margem, status_op):
    """Situação de cada OP pelo CPA. Devolve (situações, mínimo, máximo).

    mínimo/máximo = solicitada × (100 ∓ margem)%. Comparação ×100 para não errar na borda.
    O CPA já vem sem os paletes sem nota fiscal (consulta TRAFEGO): palete sem NF = não entregue, mesmo
    com a OP encerrada.
    """
    m = margem
    com_ref = solicitada.notna() & (solicitada > 0)
    com_cpa = com_ref & cpa.notna()
    excedida = com_cpa & (cpa * 100 > solicitada * (100 + m))
    abaixo = com_cpa & (cpa * 100 < solicitada * (100 - m))
    quebra = abaixo & (np.asarray(status_op, dtype=object) == OP_ENCERRADA)
    dentro = com_cpa & ~excedida & ~abaixo
    situacoes = np.select([excedida, quebra, dentro], [STATUS_EXCEDIDA, STATUS_QUEBRA, STATUS_DENTRO],
                          default=STATUS_PENDENTE)
    minimo = (solicitada * (100 - m) / 100).where(com_ref)
    maximo = (solicitada * (100 + m) / 100).where(com_ref)
    return situacoes, minimo, maximo


def construir_indice(trafego, producao, apontamentos) -> Indice:
    trafego, producao, apontamentos = _preparar(trafego, producao, apontamentos)
    # O setor é da máquina: fica só o mapa (a coluna custaria 8 bytes por linha).
    setor_producao = setores.setor_no_producao(producao["maquina"], producao.pop("setor")) if "setor" in producao else {}
    # Cliente: o do Apontamentos (a unidade que recebe a OP) é o principal em tudo (telas, filtros, rankings);
    # sem ele (bases), fica o do sistema de produção (o grupo). O do sistema de produção é guardado em "cliente_producao".
    cliente_apontamentos = trafego.dropna(subset=["cliente_apontamentos"]).groupby("op")["cliente_apontamentos"].first()
    producao["cliente_producao"] = producao["cliente"]
    producao["cliente"] = producao["op"].map(cliente_apontamentos).fillna(producao["cliente_producao"])
    maq = _tabela_maquinas(producao, apontamentos)

    # ---- resumo por OP
    todas_ops = sorted(set(trafego["op"]) | set(producao["op"]) | set(apontamentos["op"]))
    ops = pd.DataFrame(index=pd.Index(todas_ops, name="op"))

    ops["qtd_solicitada"] = trafego.groupby("op")["qtd_solicitada"].first()
    ops["qtd_entregue"] = trafego.groupby("op")["qtd_entregue"].first()  # CPA; vazio = ainda sem CPA
    ops["qtd_sem_nf"] = trafego.groupby("op")["qtd_sem_nf"].first()      # CPA em palete sem NF (fora do CPA)
    ficha = trafego.groupby("op")[["qtd_a_produzir", "folhas_planejadas", "formato", "gramatura"]].first()
    ops = ops.join(ficha)                                                # ficha da OP (a 1ª linha, como a solicitada)
    erp = trafego.groupby("op").agg(situacao_op=("situacao_op", "first"), cancelado=("cancelado", "max"),
                                    dt_encerramento=("dt_encerramento", "max"), dt_emissao=("dt_emissao", "min"),
                                    sem_nf_desde=("sem_nf_desde", "min"), paletes_sem_nf=("paletes_sem_nf", "first"))
    ops = ops.join(erp)
    ops["status_op"] = status_erp(ops["situacao_op"], ops["cancelado"])
    dados_producao = producao.groupby("op").agg(
        cliente=("cliente", "first"), produto=("produto", "first"), faca=("faca", "first"),
        operacao=("operacao", "first"), turno=("turno", "first"), operador=("operador", "first"),
        producao_producao=("_producao", "sum"), perda_total=("_perda", "sum"))
    ops = ops.join(dados_producao)
    ops["cliente"] = ops["cliente"].fillna(cliente_apontamentos)              # OP ainda sem Produção
    ops["cliente_apontamentos"] = cliente_apontamentos
    ops["cliente_producao"] = producao.groupby("op")["cliente_producao"].first()
    ops["qtd_apontada"] = apontamentos.groupby("op")["qtd_apontada"].sum()

    # Produto e faca podem existir só no Tráfego (OP ainda sem Produção).
    ops["produto"] = ops["produto"].fillna(trafego.groupby("op")["produto"].first())
    ops["faca"] = ops["faca"].fillna(trafego.groupby("op")["faca"].first())
    # Operação/turno/operador: o sistema de produção é a fonte principal; Apontamentos só complementa.
    for coluna in ("operacao", "turno", "operador"):
        ops[coluna] = ops[coluna].fillna(apontamentos.groupby("op")[coluna].first())

    por_op = maq.groupby("op")
    ops["n_maquinas"] = por_op.size()
    ops["n_excedidas"] = por_op["excedida"].sum()
    ops["n_quebras"] = por_op["quebra"].sum()
    ops["n_dentro"] = por_op["dentro"].sum()
    ops["pior_percentual"] = por_op["percentual"].max()
    # Divergência: sobrou máquina só no sistema de produção E máquina só no Apontamentos na mesma OP. Pode ser o
    # mesmo recurso com nomes diferentes (equivalência ainda não cadastrada) — o sistema só AVISA.
    tem_so_producao = por_op["so_producao"].any()
    tem_so_apontamentos = por_op["so_apontamentos"].any()
    ops["divergencia"] = tem_so_producao & tem_so_apontamentos
    ops["maquinas"] = por_op["maquina"].agg(list)
    nomes_apontamentos = por_op["maquina_apontamentos"].agg(list)
    # Planta: a OP é de uma planta se passou (Produção ou apontamento) por alguma máquina dela. A OP conta INTEIRA
    # em cada planta por onde passou; sem máquina com planta cadastrada, de nenhuma.
    maq["planta"] = maq["maquina"].map({m: planta_da_maquina(m) for m in maq["maquina"].dropna().unique()})
    com_planta = maq.dropna(subset=["planta"])
    ops_por_planta = {p: set(com_planta.loc[com_planta["planta"] == p, "op"]) for p in PLANTAS}
    ops["plantas"] = [[p for p in PLANTAS if op in ops_por_planta[p]] for op in ops.index]
    ops["planta"] = ops["plantas"].map(texto_das_plantas)

    datas = pd.concat([apontamentos[["op", "data"]], producao[["op", "data"]]]).dropna()
    tem_datas = not datas.empty
    ops["ultima_data"] = datas.groupby("op")["data"].max() if tem_datas else pd.NaT
    # Última produção = data da última linha de produção (GoodPieces) do sistema de produção da OP.
    com_producao = producao.loc[producao["_producao"] > 0, ["op", "data"]].dropna()
    ops["ultima_producao"] = com_producao.groupby("op")["data"].max() if not com_producao.empty else pd.NaT
    ops["primeira_producao"] = com_producao.groupby("op")["data"].min() if not com_producao.empty else pd.NaT

    for coluna in ("qtd_solicitada", "qtd_apontada", "producao_producao", "perda_total", "n_maquinas", "n_excedidas",
                   "n_quebras", "n_dentro"):
        ops[coluna] = ops[coluna].fillna(0)
    ops["divergencia"] = ops["divergencia"].fillna(False).astype(bool)
    ops["pior_percentual"] = ops["pior_percentual"].astype(float)
    ops["n_excedidas"] = ops["n_excedidas"].astype(int)
    ops["n_maquinas"] = ops["n_maquinas"].astype(int)
    ops["n_quebras"] = ops["n_quebras"].astype(int)
    ops["n_dentro"] = ops["n_dentro"].astype(int)
    ops["pecas_boas"] = ops["producao_producao"] - ops["perda_total"]
    with np.errstate(divide="ignore", invalid="ignore"):
        ops["perda_pct"] = np.where(ops["producao_producao"] > 0, ops["perda_total"] / ops["producao_producao"] * 100, np.nan)
    ops["maquinas"] = ops["maquinas"].map(lambda v: v if isinstance(v, list) else [])
    # O alerta da OP vem do CPA (ver o topo do arquivo); as máquinas são só informação.
    solicitada = ops["qtd_solicitada"].where(ops["qtd_solicitada"] > 0)
    ops["situacao"], ops["qtd_minima"], ops["qtd_maxima"] = classificar_cpa(
        ops["qtd_entregue"], solicitada, config.MARGEM_ACEITAVEL, ops["status_op"])
    with np.errstate(divide="ignore", invalid="ignore"):
        ops["cpa_pct"] = ops["qtd_entregue"] / solicitada * 100
    ops["op_num"] = pd.to_numeric(ops.index, errors="coerce").fillna(-1).astype("int64")
    # Chave de ordenação "mais recente primeiro", calculada uma vez só (0 quando não há datas).
    datas_ops = pd.to_datetime(ops["ultima_data"], errors="coerce")
    ops["recencia"] = (datas_ops.fillna(pd.Timestamp("1900-01-01")).astype("int64")
                       if datas_ops.notna().any() else 0)

    # ---- textos normalizados para busca (um por OP)
    # Busca e filtro de cliente acham a OP pelos dois nomes (Apontamentos "Cliente Alfa - Unidade 2" e Produção "Grupo Alfa").
    clientes = pd.concat([_juntar_unicos(producao, "cliente"), _juntar_unicos(producao, "cliente_producao"), cliente_apontamentos])
    clientes = clientes.groupby(level=0).agg(" | ".join) if not clientes.empty else clientes
    facas = pd.concat([_juntar_unicos(producao, "faca"), _juntar_unicos(trafego, "faca")])
    facas = facas[~facas.index.duplicated()] if not facas.empty else facas
    produtos = pd.concat([_juntar_unicos(producao, "produto"), _juntar_unicos(trafego, "produto")])
    produtos = produtos[~produtos.index.duplicated()] if not produtos.empty else produtos
    operadores = pd.concat([_juntar_unicos(producao, "operador"), _juntar_unicos(apontamentos, "operador")])
    operadores = operadores.groupby(level=0).agg(" | ".join) if not operadores.empty else operadores

    def _norm(serie):
        return ops.index.to_series().map(serie).fillna("").map(normalizar_texto)

    ops["cliente_norm"] = _norm(clientes)
    ops["faca_norm"] = _norm(facas)
    ops["produto_norm"] = _norm(produtos)
    operadores_norm = _norm(operadores)
    maquinas_norm = [normalizar_texto(" | ".join(list(a) + list(nomes_apontamentos.get(op, []))))
                     for op, a in zip(ops.index, ops["maquinas"])]
    ops["busca"] = [" | ".join(p) for p in zip(
        ops.index.astype(str), ops["cliente_norm"], ops["produto_norm"], ops["faca_norm"],
        maquinas_norm, operadores_norm)]
    ops["maquinas_norm"] = maquinas_norm
    ops = ops.reset_index()

    # ---- máquinas (filtros, dashboard, sugestões)
    # Excedidas/Quebras de uma máquina = OPs (pelo CPA) em que ela trabalhou; idem abertas/encerradas (ERP).
    maq["apontamentos_nome"] = maq["maquina_apontamentos"]
    situacao_da_op = maq["op"].map(ops.set_index("op")["situacao"])
    status_da_op = maq["op"].map(ops.set_index("op")["status_op"])
    maq["op_excedida"] = situacao_da_op == STATUS_EXCEDIDA
    maq["op_quebra"] = situacao_da_op == STATUS_QUEBRA
    maq["op_aberta"] = status_da_op == OP_ABERTA
    maq["op_encerrada"] = status_da_op == OP_ENCERRADA
    resumo_maq = maq.groupby("maquina").agg(
        nome_apontamentos=("maquina_apontamentos", "first"),
        n_ops=("op", "nunique"),
        producao=("producao_producao", "sum"),
        perda=("perda", "sum")).reset_index()
    # OPs (únicas), como o n_ops: a mesma OP pode ter duas linhas na mesma máquina (uma só do sistema de produção e outra
    # só do apontamento, quando o nome do apontamento volta para o mesmo nome do sistema de produção). Somar linhas contava
    # a OP duas vezes (ex.: mais encerradas que OPs).
    for coluna, marca in (("n_excedidas", "op_excedida"), ("n_quebras", "op_quebra"),
                          ("n_abertas", "op_aberta"), ("n_encerradas", "op_encerrada")):
        ops_marcadas = maq.loc[maq[marca]].groupby("maquina")["op"].nunique()
        resumo_maq[coluna] = resumo_maq["maquina"].map(ops_marcadas).fillna(0).astype(int)
    resumo_maq = resumo_maq.rename(columns={"maquina": "nome"})
    resumo_maq["planta"] = resumo_maq["nome"].map(planta_da_maquina)
    resumo_maq["norm"] = (resumo_maq["nome"] + " " + resumo_maq["nome_apontamentos"]).map(normalizar_texto)
    resumo_maq = resumo_maq.sort_values(["n_ops", "nome"], ascending=[False, True]).reset_index(drop=True)
    ops_por_maquina = maq.groupby("maquina")["op"].agg(set).to_dict()

    valores = {
        "cliente": _contagem_ops(producao, "cliente"),
        "faca": _contagem_ops(pd.concat([producao[["op", "faca"]], trafego[["op", "faca"]]]), "faca"),
        "produto": _contagem_ops(pd.concat([producao[["op", "produto"]], trafego[["op", "produto"]]]), "produto"),
    }

    return Indice(
        ops=ops, ops_por_numero=ops.set_index("op", drop=False),
        maq=maq, pos_maq=maq.groupby("op").indices,
        producao=producao, pos_producao=producao.groupby("op").indices,
        apontamentos=apontamentos, pos_apontamentos=apontamentos.groupby("op").indices,
        trafego=trafego, pos_trafego=trafego.groupby("op").indices,
        ops_por_maquina=ops_por_maquina, ops_por_planta=ops_por_planta, maquinas=resumo_maq, valores=valores,
        tem_datas=tem_datas, setor_producao=setor_producao,
    )
