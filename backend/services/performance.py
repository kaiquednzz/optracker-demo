"""Performance (tela "Performance"): as máquinas produziram na velocidade que o Produção planejou?

Regras (design em docs/superpowers/specs/2026-10-16-performance-design.md; o BI que ela substitui, em
docs/ideias/performance-analise-do-bi.md):
- Base = a mesma do BI "Dash Operação" (a view do Produção): as peças boas da consulta Produção (GoodPieces − Scrap, a regra do
  sistema) e os trechos de produção (Classificacao "Produção") da fonte "tempos" (indice.trechos_producao), que trazem a
  velocidade planejada da OP na máquina (RunSpeed, peças/hora = TBLWODet.StdSpeed × 3600).
- Par = OP × máquina (o RunSpeed é dele). Horas padrão = peças boas ÷ (RunSpeed × fator, a regra
  performance.fator_planejado, padrão config.PERFORMANCE_FATOR_PLANEJADO): quanto tempo a máquina levaria na velocidade
  planejada. O fator e os limites de "fora da conta" são regras editáveis (efeito "recompute": reaplicar_regras).
- Performance = Σ horas padrão ÷ Σ horas em produção (a definição do OEE). Num par, é o índice do BI; nos totais não
  mistura unidades (o BI dividia a média dos RunSpeeds pela produção por hora de todas as máquinas juntas: folhas da
  impressora com cartuchos da máquina de colagem). Saldo = Σ horas padrão − Σ horas em produção (+ ganhou, − perdeu).
- Fora da conta (o par INTEIRO, decidido sobre todos os dados lidos, igual em qualquer filtro), com o motivo na tela:
  peças sem horas em produção, sem velocidade, trecho de produção absurdo, máquina com a velocidade do cadastro em
  outra unidade e acima do máximo. Par com horas e sem peças boas fica na conta (performance 0).
- Dia = a coluna data da view, nos trechos e nas peças (como o BI). Só os dias com trechos lidos, a partir do 2º (o
  1º dia da janela é parcial: a leitura começa às 06:00).
"""
from dataclasses import dataclass, field, replace
from datetime import timedelta

import numpy as np
import pandas as pd

from backend.services import regras as registro_regras
from backend.services import setores
from backend.services.analises import ErroAnalise, Filtros, aplicar_filtros, preparar_producao, resolver_periodo, valores
from backend.services.analises import dia_de_producao, periodo_anterior
from backend.services.perdas import AGRUPAMENTOS, MESES, inicio_do_grupo
from backend.services.setup import preparar_trechos
from backend.utils import colunas
from backend.utils.numeros import normalizar_op

LIMITE_LISTA = 2000
PAR = ["op", "maquina"]
# Grão da tabela base: o que os filtros e os rankings usam (as peças e as horas somadas nele).
GRAO = ["op", "maquina", "_dia", "_turno", "_operador", "turma"]
# Sem "operador": as peças vêm com o operador da linha do Produção (no banco, "Usuário padrão dos Monitors") e as horas com o do
# código de status; juntos, um ficava com as horas e outro com as peças (auditoria de 2026-11-10). Volta quando as peças
# forem dadas ao operador do código de produção.
DIMENSOES = {"maquina": "maquina", "setor": "setor", "turma": "turma", "turno": "_turno",
             "faca": "faca", "cliente": "cliente", "produto": "produto", "op": "op"}
MEDIDAS_RANKING = ("performance", "saldo")
# Só nestas o ranking por performance exige a regra performance.horas_minimas (são pedaços pequenos).
DIMENSOES_COM_MINIMO = ("op", "faca", "cliente", "produto")
SEM_TURMA = "Sem turma"


# As regras de "fora da conta" e o fator (regras editáveis do grupo performance, efeito "recompute"): o padrão é o
# config; salvar uma delas refaz só esta tabela a partir da memória (reaplicar_regras, gancho em dados.py).
REGRAS_DE_RECALCULO = ("fator_planejado", "trecho_max_h", "maxima", "maquina_max", "maquina_pares_min")


def parametros():
    """Os valores que valem agora ({nome: valor}; maxima e maquina_max em %, como na tela: 300 = 3 vezes)."""
    return {nome: registro_regras.valor(f"performance.{nome}") for nome in REGRAS_DE_RECALCULO}


def _limites(params):
    """Os números das contas a partir das regras: os % viram razão (300 -> 3.0), como o config guardava."""
    return {"fator": params["fator_planejado"], "trecho_max_h": params["trecho_max_h"],
            "maxima": params["maxima"] / 100, "maquina_max": params["maquina_max"] / 100,
            "maquina_pares_min": params["maquina_pares_min"]}


def _motivos(params=None):
    lim = _limites(params or parametros())
    return {
        "sem_horas": ("Peças sem horas",
                      "A OP produziu na máquina, mas nenhum trecho de status de produção foi lançado para ela."),
        "sem_velocidade": ("Sem velocidade no Produção", "O Produção não tem RunSpeed para a OP nesta máquina."),
        "trecho_absurdo": (f"Código de mais de {lim['trecho_max_h']} h",
                           "Erro de apontamento: os trechos de status são cortados na troca de turno."),
        "maquina_incompativel": ("Cadastro em outra unidade",
                                 f"A mediana dos pares da máquina passa de {lim['maquina_max']:.0%}: o RunSpeed "
                                 "dela está em outra unidade."),
        "acima_do_maximo": (f"Acima de {lim['maxima']:.0%}",
                            "Peças demais para as horas em produção: apontamento ou cadastro de velocidade furado."),
    }


class PerformanceIndisponivel(LookupError):
    """Os trechos de produção não foram lidos (a mensagem diz por quê)."""


@dataclass
class Preparado:
    base: pd.DataFrame                  # uma linha por GRAO: peças boas, horas, horas padrão, par na conta
    pares: pd.DataFrame                 # uma linha por OP × máquina, com a velocidade e o motivo de ficar fora
    desde: object                       # 1º dia da análise (date) ou None
    qualidade: dict = field(default_factory=dict)
    # Para a página "Como é feita a conta": cada código de produção (com OP, da janela) e os RunSpeed de cada par.
    # Guardados aqui porque as tabelas lidas saem da memória depois que as telas ficam prontas (dados._liberar_lidas).
    trechos: pd.DataFrame = None
    velocidades: pd.DataFrame = None


# ------------------------------------------------------------------ preparo

def _texto_vazio(serie):
    return serie.where(serie.notna() & (serie.astype(str).str.strip() != ""), None)


def preparar_base(fonte, producao, outros_trechos=None, ops=None, params=None):
    """(peças do Produção, trechos de produção, demais trechos de status) -> Preparado. Função pura.

    `producao` = a tabela do Produção com _dia/_turno/_operador/_producao/_perda (analises.preparar_producao); `producao` = os
    trechos de produção da fonte "tempos"; `outros_trechos` = os de setup e parada (só para a velocidade do par,
    que vem em todo trecho de status da OP na máquina). `params` = as regras (padrão: as que valem agora).
    """
    params = params or parametros()
    trechos, qualidade = preparar_trechos(producao, ops)
    if "data" in trechos:
        dia = pd.to_datetime(trechos["data"], errors="coerce").dt.normalize()
        trechos["_dia"] = dia.fillna(dia_de_producao(trechos["inicio"]))
    else:
        trechos["_dia"] = dia_de_producao(trechos["inicio"])
    trechos["horas"] = trechos["minutos"] / 60
    qualidade["horas_sem_op"] = round(float(trechos.loc[trechos["op"].isna(), "horas"].sum()), 1)
    trechos = trechos[trechos["op"].notna()]
    vazio = Preparado(base=pd.DataFrame(columns=[*GRAO, "boas", "horas", "horas_padrao", "na_conta"]),
                      pares=pd.DataFrame(columns=[*PAR, "velocidade", "motivo"]), desde=None, qualidade=qualidade)
    if trechos.empty:
        return vazio
    desde = trechos["_dia"].min() + timedelta(days=1)
    trechos = trechos[trechos["_dia"] >= desde]

    # Velocidade do par: o maior RunSpeed dos trechos de status dele (o mesmo em 99,8% dos pares no banco).
    fontes_v = [producao] + ([outros_trechos] if outros_trechos is not None else [])
    v = pd.concat([t[PAR + ["velocidade"]] for t in fontes_v if "velocidade" in t], ignore_index=True)
    v = v.assign(velocidade=pd.to_numeric(v["velocidade"], errors="coerce"))
    v = v[v["velocidade"] > 0].dropna(subset=["op"])
    # Guardada CRUA (o RunSpeed, sem o fator): o fator é aplicado em _contar, e trocar o fator nunca divide pelo antigo.
    crua = v.groupby(PAR)["velocidade"].max()
    velocidades = v.groupby([*PAR, "velocidade"]).size().rename("codigos").reset_index()

    linhas = fonte[fonte["op"].notna() & (fonte["_dia"] >= desde)]
    pecas = pd.DataFrame({
        **{c: linhas[c] for c in GRAO if c != "turma"}, "turma": linhas["turma"] if "turma" in linhas else None,
        "cliente": linhas["cliente"], "cliente_producao": linhas.get("cliente_producao"), "faca": linhas["faca"],
        "produto": linhas["produto"], "boas": linhas["_producao"] - linhas["_perda"], "horas": 0.0,
    })
    horas = pd.DataFrame({
        **{c: trechos[c] for c in GRAO}, "cliente": trechos["cliente"], "cliente_producao": trechos["cliente_producao"],
        "faca": trechos["faca"], "produto": trechos["produto"], "boas": 0.0, "horas": trechos["horas"],
    })
    juntas = pd.concat([pecas, horas], ignore_index=True)
    juntas["turma"] = _texto_vazio(juntas["turma"]).fillna(SEM_TURMA)
    base = (juntas.groupby(GRAO, dropna=False, sort=False)
            .agg(boas=("boas", "sum"), horas=("horas", "sum"), cliente=("cliente", "first"),
                 cliente_producao=("cliente_producao", "first"), faca=("faca", "first"), produto=("produto", "first"))
            .reset_index())

    # Setor: o da máquina nos trechos (CodSetor da view), com o nome da tela: o mesmo mapa do filtro de setor.
    base["setor"] = base["maquina"].map(setores.mapa_das_maquinas(producao, outros_trechos))

    pares = base.groupby(PAR).agg(boas=("boas", "sum"), horas=("horas", "sum")).reset_index()
    maior = trechos.groupby(PAR)["horas"].max().rename("maior_trecho")
    pares = pares.join(maior, on=PAR).join(crua.rename("velocidade_crua"), on=PAR)
    pares = pares[(pares["boas"] != 0) | (pares["horas"] > 0)].reset_index(drop=True)
    base, pares = _contar(base, pares, params)

    qualidade.update({
        "desde": desde.date().isoformat(), "fator": params["fator_planejado"],
        "pares": int(len(pares)), "pares_na_conta": int((pares["motivo"] == "").sum()),
    })
    detalhe = trechos[[*PAR, "_dia", "inicio", "fim", "tipo", "_turno", "_operador", "horas"]].reset_index(drop=True)
    return Preparado(base=base, pares=pares, desde=desde.date(), qualidade=qualidade, trechos=detalhe,
                     velocidades=velocidades)


def _contar(base, pares, params):
    """O que depende das regras, igual na carga e no recálculo: (base, pares) NOVOS, nada é alterado no lugar.

    `pares` = uma linha por OP × máquina com boas, horas, maior_trecho e velocidade_crua; `base` = as linhas do GRAO
    (só as dos pares que existem entram; as colunas que este passo põe, se já estiverem lá, são refeitas)."""
    pares = pares.copy()
    pares["velocidade"] = pares["velocidade_crua"] * params["fator_planejado"]
    pares["performance"] = np.where((pares["horas"] > 0) & (pares["velocidade"] > 0),
                                    pares["boas"] / pares["velocidade"] / pares["horas"].where(pares["horas"] > 0), np.nan)
    pares["motivo"] = _motivos_dos_pares(pares, params)
    base = base.drop(columns=[c for c in ("velocidade", "motivo", "na_conta", "horas_padrao") if c in base])
    base = base.merge(pares[[*PAR, "velocidade", "motivo"]], on=PAR, how="inner")
    base["na_conta"] = base["motivo"] == ""
    base["horas_padrao"] = np.where(base["na_conta"], base["boas"] / base["velocidade"], 0.0)
    return base, pares


def _motivos_dos_pares(pares, params):
    """Por que cada par fica fora da conta ("" = na conta), nesta ordem (o 1º motivo que valer). A mediana da máquina
    é só dos pares que os três primeiros motivos deixaram na conta."""
    lim = _limites(params)
    motivo = pd.Series("", index=pares.index, dtype=object)

    def marcar(mascara, nome):
        motivo[(motivo == "") & mascara] = nome

    marcar((pares["horas"] <= 0) & (pares["boas"] > 0), "sem_horas")
    marcar(~(pares["velocidade"] > 0), "sem_velocidade")
    marcar(pares["maior_trecho"] > lim["trecho_max_h"], "trecho_absurdo")
    medianas = pares[motivo == ""].groupby("maquina")["performance"].agg(["median", "size"])
    incompativeis = medianas[(medianas["size"] >= lim["maquina_pares_min"])
                             & (medianas["median"] > lim["maquina_max"])].index
    marcar(pares["maquina"].isin(incompativeis), "maquina_incompativel")
    marcar(pares["performance"] > lim["maxima"], "acima_do_maximo")
    return motivo


def reaplicar_regras(preparado, params):
    """O Preparado com outras regras (fator e limites de "fora da conta"), a partir só do que fica na memória (as
    tabelas lidas já saíram: nunca relê indice.trechos_producao/tempos). Função pura: devolve um Preparado NOVO; o recebido
    (publicado, talvez servindo pedidos agora) não muda. Com os mesmos valores, dá exatamente o Preparado da carga."""
    if "velocidade_crua" not in preparado.pares:       # sem pares (nenhum trecho com OP): nada depende das regras
        return replace(preparado, base=preparado.base.copy(), pares=preparado.pares.copy(),
                       qualidade=dict(preparado.qualidade))
    pares = preparado.pares.drop(columns=["velocidade", "performance", "motivo"])
    base, pares = _contar(preparado.base, pares, params)
    qualidade = {**preparado.qualidade, "fator": params["fator_planejado"],
                 "pares_na_conta": int((pares["motivo"] == "").sum())}
    return replace(preparado, base=base, pares=pares, qualidade=qualidade)


def _preparado(indice):
    if indice.trechos_producao is None:
        raise PerformanceIndisponivel(indice.erro_tempos or "Os trechos de produção do Produção não foram lidos.")
    if "performance" not in indice.derivados:
        # O índice é trocado inteiro a cada recarga: o que é guardado nele nunca fica velho.
        indice.derivados["performance"] = preparar_base(preparar_producao(indice), indice.trechos_producao, indice.tempos,
                                                        indice.ops_por_numero)
    return indice.derivados["performance"]


def preparar(indice):
    """Para dados._preparar_telas: monta na carga, não no 1º pedido."""
    return _preparado(indice)


# ------------------------------------------------------------------ números

def _h(valor, casas=1):
    return round(float(valor), casas) if valor is not None and pd.notna(valor) else None


def _pct(parte, todo):
    return round(float(parte) / float(todo) * 100, 1) if todo and todo > 0 and pd.notna(parte) else None


def _int(valor):
    return int(round(float(valor))) if pd.notna(valor) else 0


def _numeros(horas, padrao, boas):
    return {"performance": _pct(padrao, horas), "horas": _h(horas), "horas_padrao": _h(padrao),
            "saldo": _h(padrao - horas), "boas": _int(boas)}


def _recorte(indice, f, periodo, turmas, sem_maquinas=()):
    p = _preparado(indice)
    linhas = aplicar_filtros(indice, f, periodo, linhas=p.base)     # o setor vai junto (as máquinas dele)
    if turmas:
        linhas = linhas[linhas["turma"].isin(turmas)]
    if sem_maquinas:                    # "Máquinas na análise": tiradas da conta inteira (pedido do usuário, 2026-11-13)
        linhas = linhas[~linhas["maquina"].isin(sem_maquinas)]
    return linhas


def kpis(r):
    conta = r[r["na_conta"]]
    horas, padrao, boas = (float(conta[c].sum()) for c in ("horas", "horas_padrao", "boas"))
    horas_todas = float(r["horas"].sum())
    pares = conta[PAR].drop_duplicates()
    resultado = {**_numeros(horas, padrao, boas),
                 "pares": int(len(pares)), "ops": int(pares["op"].nunique()),
                 "maquinas": int(pares["maquina"].nunique()), "dias": int(conta["_dia"].nunique()),
                 "horas_lidas": _h(horas_todas), "pct_horas_na_conta": _pct(horas, horas_todas),
                 "fora": _fora(r), "velocidade": None}
    if pares["maquina"].nunique() == 1 and horas > 0 and padrao > 0:
        # Uma máquina só: a unidade é uma só, e as velocidades fazem sentido (a planejada, ponderada pelas peças).
        resultado["velocidade"] = {"real": _int(boas / horas), "planejada": _int(boas / padrao)}
    return resultado


def _fora(r):
    fora = r[~r["na_conta"]]
    textos = _motivos()
    itens = []
    for motivo, g in fora.groupby("motivo", sort=False):
        rotulo, explicacao = textos.get(motivo, (motivo, ""))
        itens.append({"motivo": motivo, "rotulo": rotulo, "explicacao": explicacao,
                      "pares": int(len(g[PAR].drop_duplicates())), "horas": _h(g["horas"].sum()),
                      "boas": _int(g["boas"].sum())})
    ordem = list(textos)
    itens.sort(key=lambda i: ordem.index(i["motivo"]) if i["motivo"] in ordem else len(ordem))
    return {"pares": int(len(fora[PAR].drop_duplicates())), "horas": _h(fora["horas"].sum()),
            "boas": _int(fora["boas"].sum()), "itens": itens}


def _motivo_principal(fora, coluna):
    """Por item da coluna: o motivo de "fora da conta" com mais horas (empate: o que vem primeiro em _motivos)."""
    if fora.empty:
        return {}
    ordem = list(_motivos())
    g = fora.groupby([coluna, "motivo"])["horas"].sum().reset_index()
    g["_ordem"] = g["motivo"].map(lambda m: ordem.index(m) if m in ordem else len(ordem))
    g = g.sort_values([coluna, "horas", "_ordem"], ascending=[True, False, True]).drop_duplicates(coluna)
    rotulos = {k: v[0] for k, v in _motivos().items()}
    return {str(k): rotulos.get(m, m) for k, m in zip(g[coluna], g["motivo"])}


def ranking(indice, r, dimensao="maquina", medida="performance", ordem="pior", limite=None):
    """Onde se ganha e se perde tempo: por item, performance, saldo de horas, horas e peças. "Pior" = menor
    performance ou maior perda de horas.

    Nada some calado: item cujas OPs ficaram todas fora da conta vem em `so_fora` (com o motivo), e os itens pequenos
    tirados da ordenação por performance vêm contados em `abaixo_do_minimo`. O mínimo de horas
    (regra performance.horas_minimas) vale só para OP, faca, cliente e produto (20 minutos de uma OP não
    lideram nada); máquina, setor, turma e turno entram sempre (são o que se filtra, e num dia só têm poucas horas)."""
    coluna = DIMENSOES[dimensao]
    limite = max(1, min(int(limite or registro_regras.valor("rankings.itens")), 50))
    base = r.dropna(subset=[coluna])
    conta = base[base["na_conta"]]
    minimo = registro_regras.valor("performance.horas_minimas") if dimensao in DIMENSOES_COM_MINIMO else 0
    # Só quem tem OPs fora da conta e NENHUMA na conta (um operador com peças na conta e as horas lançadas por outro
    # não está "fora": só não tem como ser ordenado).
    so_fora = sorted(set(base.loc[~base["na_conta"], coluna].astype(str)) - set(conta[coluna].astype(str)))
    motivos = _motivo_principal(base[~base["na_conta"] & base[coluna].astype(str).isin(so_fora)], coluna)
    vazio = {"dimensao": dimensao, "medida": medida, "ordem": ordem, "total": 0, "itens": [], "horas_minimas": minimo,
             "abaixo_do_minimo": 0, "so_fora": [{"nome": n, "motivo": motivos.get(n)} for n in so_fora[:20]],
             "so_fora_total": len(so_fora)}
    if conta.empty:
        return vazio
    t = conta.groupby(coluna).agg(horas=("horas", "sum"), horas_padrao=("horas_padrao", "sum"), boas=("boas", "sum"),
                                  maquinas=("maquina", "nunique"))
    t["pares"] = conta.drop_duplicates(list(dict.fromkeys([coluna, *PAR]))).groupby(coluna).size()
    t = t[t["horas"] > 0]
    t["performance"] = t["horas_padrao"] / t["horas"]
    t["saldo"] = t["horas_padrao"] - t["horas"]
    abaixo = 0
    if minimo and (medida == "performance" or ordem == "melhor"):
        abaixo = int((t["horas"] < minimo).sum())
        t = t[t["horas"] >= minimo]
    t = t.assign(_nome=t.index.astype(str)).sort_values(
        [medida, "horas", "_nome"], ascending=[ordem == "pior", False, True], kind="stable")
    itens = []
    for nome, linha in t.head(limite).iterrows():
        item = {"nome": str(nome), **_numeros(linha["horas"], linha["horas_padrao"], linha["boas"]),
                "pares": int(linha["pares"]), "maquinas": int(linha["maquinas"])}
        if dimensao == "maquina":
            setor = conta.loc[conta["maquina"] == nome, "setor"].dropna()
            item["detalhe"] = str(setor.iat[0]) if len(setor) else None
            item["velocidade"] = {"real": _int(linha["boas"] / linha["horas"]),
                                  "planejada": _int(linha["boas"] / linha["horas_padrao"]) if linha["horas_padrao"] > 0 else None}
        elif dimensao == "op" and nome in indice.ops_por_numero.index:
            cliente = indice.ops_por_numero.at[nome, "cliente"]
            item["detalhe"] = cliente if isinstance(cliente, str) else None
        itens.append(item)
    return {**vazio, "total": int(len(t)), "itens": itens, "abaixo_do_minimo": abaixo}


def por_maquina(r, anterior=None):
    """TODAS as máquinas do recorte, por setor (dentro de um setor a unidade das peças é a mesma): velocidade
    planejada × real (peças/h), performance, saldo e a performance do período anterior. Máquina com todas as OPs fora
    da conta vem sem números e com o motivo: nenhuma máquina filtrada some."""
    if r.empty:
        return {"itens": []}
    todas = r.groupby("maquina").agg(setor=("setor", "first"), horas_lidas=("horas", "sum"))
    conta = r[r["na_conta"]].groupby("maquina")[["horas", "horas_padrao", "boas"]].sum()
    fora = r[~r["na_conta"]]
    pares_fora = fora.drop_duplicates(PAR).groupby("maquina").size()
    pares_conta = r[r["na_conta"]].drop_duplicates(PAR).groupby("maquina").size()
    motivos = _motivo_principal(fora, "maquina")
    antes = None
    if anterior is not None and len(anterior):
        antes = anterior[anterior["na_conta"]].groupby("maquina")[["horas", "horas_padrao"]].sum()
    itens = []
    for nome, linha in todas.iterrows():
        item = {"nome": str(nome), "setor": linha["setor"] if isinstance(linha["setor"], str) else None,
                "horas_lidas": _h(linha["horas_lidas"]), "pares": int(pares_conta.get(nome, 0)),
                "pares_fora": int(pares_fora.get(nome, 0)), "motivo_fora": motivos.get(str(nome)),
                "performance": None, "saldo": None, "horas": None, "boas": None, "velocidade": None, "performance_anterior": None}
        if nome in conta.index and conta.at[nome, "horas"] > 0:
            h, hp, b = conta.at[nome, "horas"], conta.at[nome, "horas_padrao"], conta.at[nome, "boas"]
            item.update(_numeros(h, hp, b))
            item["velocidade"] = {"real": _int(b / h), "planejada": _int(b / hp) if hp > 0 else None}
        if antes is not None and nome in antes.index and antes.at[nome, "horas"] > 0:
            item["performance_anterior"] = _pct(antes.at[nome, "horas_padrao"], antes.at[nome, "horas"])
        itens.append(item)
    # As offsets primeiro: é o setor em que o cadastro de velocidade é mais certeiro (experiência da produção).
    offset = setores.nome_do_setor("OFFSET")
    itens.sort(key=lambda i: (i["setor"] is None, i["setor"] != offset, i["setor"] or "",
                              _ordem_natural(i["nome"])))
    return {"itens": itens}


def principal(indice, r):
    """Para a frase-resumo: a máquina que mais perdeu horas e a que mais ganhou (independe do ranking escolhido)."""
    perde = ranking(indice, r, "maquina", "saldo", "pior", 1)["itens"]
    ganha = ranking(indice, r, "maquina", "saldo", "melhor", 1)["itens"]
    return {"perde": perde[0] if perde and perde[0]["saldo"] < 0 else None,
            "ganha": ganha[0] if ganha and ganha[0]["saldo"] > 0 else None}


def tendencia(r, inicio, fim, agrupar="auto"):
    """Performance e horas por dia/semana/mês (só o que está na conta)."""
    conta = r[r["na_conta"]]
    dias = conta["_dia"].dropna()
    if dias.empty:
        return {"agrupar": "dia" if agrupar == "auto" else agrupar, "pontos": []}
    ini = pd.Timestamp(inicio) if inicio else dias.min()
    fim_ = pd.Timestamp(fim) if fim else dias.max()
    if agrupar == "auto":
        duracao = (fim_ - ini).days + 1
        agrupar = "dia" if duracao <= 45 else "semana" if duracao <= 210 else "mes"
    passo = {"dia": "D", "semana": "7D", "mes": "MS"}[agrupar]
    grupos = pd.date_range(inicio_do_grupo(pd.Series([ini]), agrupar)[0],
                           inicio_do_grupo(pd.Series([fim_]), agrupar)[0], freq=passo)
    somas = (conta.groupby(inicio_do_grupo(conta["_dia"], agrupar))[["horas", "horas_padrao", "boas"]].sum()
             .reindex(grupos, fill_value=0))
    pontos = []
    for grupo, s in somas.iterrows():
        if agrupar == "dia":
            fim_grupo, rotulo = grupo, grupo.strftime("%d/%m")
        elif agrupar == "semana":
            fim_grupo, rotulo = grupo + timedelta(days=6), grupo.strftime("%d/%m")
        else:
            fim_grupo, rotulo = grupo + pd.offsets.MonthEnd(0), f"{MESES[grupo.month - 1]}/{grupo.strftime('%y')}"
        pontos.append({"inicio": max(grupo, ini).date().isoformat(), "fim": min(fim_grupo, fim_).date().isoformat(),
                       "rotulo": rotulo, **_numeros(s["horas"], s["horas_padrao"], s["boas"])})
    return {"agrupar": agrupar, "pontos": pontos}


def lista(r, limite=LIMITE_LISTA):
    """Uma linha por OP × máquina do recorte (os fora da conta também, com o motivo), da maior perda de horas para a
    maior sobra; os fora da conta no fim."""
    if r.empty:
        return {"total": 0, "itens": []}
    g = r.groupby(PAR, sort=False).agg(boas=("boas", "sum"), horas=("horas", "sum"), horas_padrao=("horas_padrao", "sum"),
                                       setor=("setor", "first"), cliente=("cliente", "first"), produto=("produto", "first"),
                                       faca=("faca", "first"), inicio=("_dia", "min"), fim=("_dia", "max"),
                                       motivo=("motivo", "first"), velocidade=("velocidade", "first")).reset_index()
    g["na_conta"] = g["motivo"] == ""
    g["saldo"] = np.where(g["na_conta"], g["horas_padrao"] - g["horas"], np.nan)
    # Performance: na conta, a da conta; fora, a conta crua (só para mostrar por que ficou fora).
    crua = g["boas"] / g["velocidade"] / g["horas"].where(g["horas"] > 0)
    g["performance"] = np.where(g["na_conta"], g["horas_padrao"] / g["horas"].where(g["horas"] > 0), crua) * 100
    g["real"] = g["boas"] / g["horas"].where(g["horas"] > 0)
    o = g.sort_values(["na_conta", "saldo", "horas"], ascending=[False, True, False], kind="stable").head(limite)
    rotulos = {k: v[0] for k, v in _motivos().items()}
    itens = colunas.linhas({
        "op": colunas.textos(o["op"]), "maquina": colunas.textos(o["maquina"]), "setor": colunas.textos(o["setor"]),
        "performance": [None if pd.isna(v) else round(float(v), 1) for v in o["performance"]],
        "saldo": [None if pd.isna(v) else round(float(v), 2) for v in o["saldo"]],
        "horas": [round(float(v), 2) for v in o["horas"]], "boas": [_int(v) for v in o["boas"]],
        "real": [None if pd.isna(v) else _int(v) for v in o["real"]],
        "planejada": [None if pd.isna(v) else _int(v) for v in o["velocidade"]],
        "inicio": colunas.dias(o["inicio"]), "fim": colunas.dias(o["fim"]),
        "cliente": colunas.textos(o["cliente"]), "produto": colunas.textos(o["produto"]), "faca": colunas.textos(o["faca"]),
        "fora": [rotulos.get(m) if m else None for m in o["motivo"]],
    })
    return {"total": int(len(g)), "na_conta": int(g["na_conta"].sum()), "itens": itens}


# ------------------------------------------------------------------ tela

def _validar(opcao, permitidas, nome):
    if opcao not in permitidas:
        raise ErroAnalise(f"{nome} inválido. Use: {', '.join(x for x in permitidas if x)}.")


def regras():
    """Os números que a tela explica (e o FAQ cita)."""
    p = parametros()
    return {"fator": p["fator_planejado"], "trecho_max_h": p["trecho_max_h"], "maxima": p["maxima"],
            "maquina_max": p["maquina_max"], "maquina_pares_min": p["maquina_pares_min"],
            "horas_minimas": registro_regras.valor("performance.horas_minimas"),
            # Lista, não dicionário: o JSON ordena as chaves e a ordem das regras se perderia.
            "motivos": [{"motivo": k, "rotulo": v[0], "explicacao": v[1]} for k, v in _motivos(p).items()]}


def analise(indice, f, turma="", tendencia_agrupar="auto", ranking_dimensao="maquina",
            ranking_medida="performance", ranking_ordem="pior", ranking_limite=None, maquina_excluir=""):
    """Tudo o que a tela "Performance" mostra, para os filtros dados (os do painel, com o setor, + turma).
    `maquina_excluir` = máquinas tiradas da análise (vários com "|"): saem das horas, das peças e do período anterior."""
    _validar(tendencia_agrupar, AGRUPAMENTOS, "Agrupamento da tendência")
    _validar(ranking_dimensao, tuple(DIMENSOES), "Dimensão do ranking")
    _validar(ranking_medida, MEDIDAS_RANKING, "Medida do ranking")
    _validar(ranking_ordem, ("pior", "melhor"), "Ordem do ranking")
    if f.operador:
        raise ErroAnalise("A Performance não filtra por operador: as peças e as horas do Produção vêm com operadores "
                          "diferentes. Use máquina, turno ou turma.")
    try:
        p = _preparado(indice)
    except PerformanceIndisponivel as exc:
        return {"indisponivel": str(exc)}
    inicio, fim = resolver_periodo(indice, f)
    filtros = (valores(turma), valores(maquina_excluir))
    r = _recorte(indice, f, (inicio, fim), *filtros)
    atual = kpis(r)
    anterior, r_anterior = None, None
    desde = p.desde
    if periodo_anterior(inicio, fim, desde):
        ant_ini, ant_fim = periodo_anterior(inicio, fim, desde)
        if p.desde is None or ant_fim >= p.desde:          # antes do 1º dia lido não há com o que comparar
            r_anterior = _recorte(indice, f, (ant_ini, ant_fim), *filtros)
            anterior = kpis(r_anterior)
            anterior["inicio"], anterior["fim"] = ant_ini.isoformat(), ant_fim.isoformat()
    return {
        "periodo": {"inicio": inicio.isoformat() if inicio else None, "fim": fim.isoformat() if fim else None},
        "desde": p.desde.isoformat() if p.desde else None,
        "kpis": {"atual": atual, "anterior": anterior},
        "principal": principal(indice, r),
        "maquinas": por_maquina(r, r_anterior),
        "ranking": ranking(indice, r, ranking_dimensao, ranking_medida, ranking_ordem, ranking_limite),
        "tendencia": tendencia(r, inicio, fim, tendencia_agrupar),
        "lista": lista(r),
        "regras": regras(),
        "qualidade": p.qualidade,
    }


def _resumo_da_previa(indice, p, f, periodo):
    """A fábrica inteira (o número grande da tela, sem filtros) e cada setor, num Preparado."""
    r = aplicar_filtros(indice, f, periodo, linhas=p.base)
    k = kpis(r)
    setores_ = {}
    for setor, g in r[r["na_conta"]].groupby("setor", sort=True):
        h, hp = float(g["horas"].sum()), float(g["horas_padrao"].sum())
        setores_[str(setor)] = _pct(hp, h)
    return {"performance": k["performance"], "horas": k["horas"], "horas_padrao": k["horas_padrao"],
            "saldo": k["saldo"], "pares": k["pares"],
            "fora_da_conta": {"pares": k["fora"]["pares"], "horas": k["fora"]["horas"]}}, setores_


def previa(indice, params):
    """O que salvar `params` (as 5 regras de recálculo, já validadas) daria na tela Performance, sem salvar nem trocar
    nada: a fábrica no período padrão da tela (últimos 30 dias, sem filtros) agora × com os valores propostos, e cada
    setor. Calcula sobre o Preparado publicado (não muda) e não vai ao banco."""
    try:
        p = _preparado(indice)
    except PerformanceIndisponivel as exc:
        return {"indisponivel": str(exc)}
    f = Filtros(periodo=PERIODO_DA_PREVIA)
    periodo = resolver_periodo(indice, f)
    novo_p = reaplicar_regras(p, params)
    atual, setores_atual = _resumo_da_previa(indice, p, f, periodo)
    novo, setores_novo = _resumo_da_previa(indice, novo_p, f, periodo)
    diferenca = {"performance": (round(novo["performance"] - atual["performance"], 1)
                                 if novo["performance"] is not None and atual["performance"] is not None else None),
                 "fora_da_conta": novo["fora_da_conta"]["pares"] - atual["fora_da_conta"]["pares"]}
    offset = setores.nome_do_setor("OFFSET")
    nomes = sorted(set(setores_atual) | set(setores_novo), key=lambda s: (s != offset, s))
    inicio, fim = periodo
    return {"periodo": {"inicio": inicio.isoformat() if inicio else None, "fim": fim.isoformat() if fim else None},
            "atual": atual, "novo": novo, "diferenca": diferenca, "valores": params,
            "por_setor": [{"setor": s, "atual": setores_atual.get(s), "novo": setores_novo.get(s)} for s in nomes]}


PERIODO_DA_PREVIA = "30d"     # o período com que a tela Performance abre (PERFORMANCE_PADRAO em views_performance.js)
LIMITE_TRECHOS_DA_CONTA = 300


def _exemplo(pares):
    """O par na conta com mais horas em produção: o exemplo padrão da página "Como é feita a conta"."""
    conta = pares[pares["motivo"] == ""]
    if conta.empty:
        return None
    linha = conta.sort_values(["horas", "op"], ascending=[False, True]).iloc[0]
    return str(linha["op"]), str(linha["maquina"])


def conta_do_par(indice, op="", maquina=""):
    """A conta de UMA OP numa máquina, passo a passo e com os lançamentos de verdade (página "Como é feita a conta"):
    as peças por dia e turno (GoodPieces, Scrap, boas), cada código de produção (início, fim, horas), a velocidade
    planejada (os valores de RunSpeed que vieram) e o resultado; e a máquina inteira, para mostrar como os pares se
    somam. Sem op/maquina: o exemplo padrão. Par que não existe: ItemNaoEncontrado (404)."""
    from backend.services.analises import ItemNaoEncontrado
    try:
        p = _preparado(indice)
    except PerformanceIndisponivel as exc:
        return {"indisponivel": str(exc)}
    op = normalizar_op(op) if op else ""
    if not op or not maquina:
        exemplo = _exemplo(p.pares)
        if exemplo is None:
            return {"vazio": True, "regras": regras(), "qualidade": p.qualidade}
        op, maquina = exemplo
    achado = p.pares[(p.pares["op"] == op) & (p.pares["maquina"] == maquina)]
    if achado.empty:
        raise ItemNaoEncontrado(f"A OP {op} não tem produção na máquina {maquina} nos dados lidos para a Performance.")
    par = achado.iloc[0]
    desde = pd.Timestamp(p.desde)

    # Peças: as linhas do Produção do par (as mesmas do resto do sistema), por dia e turno.
    producao = preparar_producao(indice)
    linhas = producao[(producao["op"] == op) & (producao["maquina"] == maquina) & (producao["_dia"] >= desde)]
    detalhe = linhas["status_detalhe"].fillna("")
    pecas = (linhas.assign(goodpieces=np.where(detalhe == "GoodPieces", linhas["qtd_produzida"], 0.0),
                           scrap=np.where(detalhe == "Scrap", linhas["qtd_produzida"].abs(), 0.0),
                           boas=linhas["_producao"] - linhas["_perda"])
             .groupby(["_dia", "_turno"], dropna=False)[["goodpieces", "scrap", "boas"]].sum().reset_index()
             .sort_values(["_dia", "_turno"]))

    # Horas: cada código de produção do par (os mesmos que entraram na conta).
    trechos = p.trechos[(p.trechos["op"] == op) & (p.trechos["maquina"] == maquina)].sort_values("inicio")
    primeiros = trechos.head(LIMITE_TRECHOS_DA_CONTA)

    # Velocidade: os RunSpeed que vieram nos códigos de status do par (setup e paradas também trazem).
    vs = p.velocidades[(p.velocidades["op"] == op) & (p.velocidades["maquina"] == maquina)]
    velocidades = vs.set_index("velocidade")["codigos"].sort_index(ascending=False)

    # A máquina inteira (todos os dados lidos), para mostrar a soma dos pares.
    da_maquina = p.pares[(p.pares["maquina"] == maquina) & (p.pares["motivo"] == "")]
    hp_maquina = (da_maquina["boas"] / da_maquina["velocidade"]).sum()
    h_maquina = da_maquina["horas"].sum()
    maiores = (da_maquina.assign(hp=da_maquina["boas"] / da_maquina["velocidade"])
               .sort_values("horas", ascending=False).head(5))

    fator = p.qualidade.get("fator", parametros()["fator_planejado"])     # o fator com que estes números foram feitos
    planejada = float(par["velocidade"]) if pd.notna(par["velocidade"]) else None
    runspeed = float(par["velocidade_crua"]) if planejada else None
    horas_padrao = float(par["boas"]) / planejada if planejada else None
    motivo = par["motivo"]
    textos = _motivos()
    cliente = indice.ops_por_numero.at[op, "cliente"] if op in indice.ops_por_numero.index else None
    return {
        "op": op, "maquina": maquina, "desde": p.desde.isoformat() if p.desde else None,
        "setor": setores.de_indice(indice)["mapa"].get(maquina),
        "cliente": cliente if isinstance(cliente, str) else None,
        "pecas": {"goodpieces": _int(pecas["goodpieces"].sum()), "scrap": _int(pecas["scrap"].sum()),
                  "boas": _int(par["boas"]),
                  "itens": [{"dia": d.date().isoformat() if pd.notna(d) else None,
                             "turno": None if pd.isna(tn) else str(tn),
                             "goodpieces": _int(g), "scrap": _int(sc), "boas": _int(b)}
                            for d, tn, g, sc, b in pecas[["_dia", "_turno", "goodpieces", "scrap", "boas"]].itertuples(index=False)]},
        "horas": {"total": round(float(par["horas"]), 3), "codigos": int(len(trechos)),
                  "maior": round(float(trechos["horas"].max()), 2) if len(trechos) else None,
                  "itens": colunas.linhas({
                      "dia": colunas.dias(primeiros["_dia"]), "inicio": colunas.quando(primeiros["inicio"]),
                      "fim": colunas.quando(primeiros["fim"]), "codigo": colunas.textos(primeiros["tipo"]),
                      "turno": colunas.textos(primeiros["_turno"]), "operador": colunas.textos(primeiros["_operador"]),
                      "horas": [round(float(x), 3) for x in primeiros["horas"]]})},
        "velocidade": {"runspeed": _int(runspeed) if runspeed else None, "fator": fator,
                       "planejada": _int(planejada) if planejada else None,
                       "valores": [{"runspeed": _int(k), "codigos": int(n)} for k, n in velocidades.items()]},
        "resultado": {"horas_padrao": round(horas_padrao, 3) if horas_padrao is not None else None,
                      "performance": _pct(horas_padrao, par["horas"]) if horas_padrao is not None else None,
                      "saldo": round(horas_padrao - float(par["horas"]), 3) if horas_padrao is not None else None,
                      "real": _int(par["boas"] / par["horas"]) if par["horas"] > 0 else None,
                      "na_conta": motivo == "",
                      "motivo": {"rotulo": textos[motivo][0], "explicacao": textos[motivo][1]} if motivo in textos else None},
        "maquina_inteira": {"pares": int(len(da_maquina)), "horas": _h(h_maquina), "horas_padrao": _h(hp_maquina),
                            "performance": _pct(hp_maquina, h_maquina), "saldo": _h(hp_maquina - h_maquina),
                            "maiores": [{"op": str(x.op), "horas": _h(x.horas), "horas_padrao": _h(x.hp),
                                         "performance": _pct(x.hp, x.horas)} for x in maiores.itertuples()]},
        "regras": regras(), "qualidade": p.qualidade,
    }


def _ordem_natural(texto):
    return (not texto.isdigit(), int(texto) if texto.isdigit() else 0, texto)


def opcoes(indice):
    """Listas próprias da tela: as turmas (o setor é um filtro de todas as telas, /api/facetas) e as máquinas com o
    setor (seletor "Máquinas na análise", agrupado por setor)."""
    try:
        b = _preparado(indice).base
    except PerformanceIndisponivel as exc:
        return {"indisponivel": str(exc), "turmas": [], "maquinas_na_analise": []}
    turmas = sorted(b["turma"].dropna().unique().tolist(), key=lambda t: (t == SEM_TURMA, _ordem_natural(str(t))))
    setor = b.groupby("maquina")["setor"].first()
    maquinas = sorted(((str(m), s if isinstance(s, str) else None) for m, s in setor.items()),
                      key=lambda x: (x[1] is None, x[1] or "", _ordem_natural(x[0])))
    return {"turmas": [{"nome": str(t)} for t in turmas],
            "maquinas_na_analise": [{"nome": m, "grupo": s} for m, s in maquinas]}
