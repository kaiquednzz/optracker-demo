"""Unidade em que cada setor conta (folhas, cartuchos, kg) e a régua "cartuchos-equivalentes".

Item 4 da auditoria de 2026-11-10 (docs/ideias/2026-11-10-dia-unidades-e-ideias.md, seção 2). Decisões do usuário:
- Impressoras, Corte e vinco, Guilhotina e Cortadeira contam em FOLHAS; Colagem em CARTUCHOS (a contagem final);
  Laminadoras em KG. Destaque 01 = AINDA INDECISO: fica sem unidade (aparece separado, nunca somado a outro).
- A unidade da máquina é a principal. NUNCA somar unidades diferentes: onde o recorte mistura, o total sai por
  unidade (`por_unidade`). "Em cartuchos" é uma segunda leitura, só onde existe o fator de conversão.
- O setor é o do sistema de produção (services/setores.py), nunca deduzido do nome da máquina. Setor que não está em
  UNIDADE_DO_SETOR (ou máquina sem setor: sem a fonte `tempos`) = unidade None. Não invente unidade: pergunte.
- Folha -> cartucho = o fator "embalagens por folha" que o Cartão atendido já escolhe pela estrutura
  (atendimento.fatores; conferido com o relatório do Apontamentos). Sem a fonte `atendimento`, ou OP sem fator único =
  sem conversão: fica fora da soma e é contado na cobertura, nunca estimado. Kg e unidade indefinida não convertem.
  Limite conhecido: o fator é por folha de cartão ATENDIDA pelo almoxarifado; na Guilhotina e na Cortadeira a
  folha pode ter outro formato (a confirmar com a produção antes de mostrar "em cartuchos" para esses setores).
"""
import numpy as np
import pandas as pd

from backend.services import setores

FOLHAS, CARTUCHOS, KG = "folhas", "cartuchos", "kg"
UNIDADES = (FOLHAS, CARTUCHOS, KG)          # a ordem em que aparecem; a indefinida (None) vem por último
# Setor no sistema de produção (sem o "2" da planta: setores.codigo_base) -> unidade. Pelo código, não pelo nome da tela (o
# administrador pode trocar o nome). Só o que o usuário confirmou; Destaque 01 02 fica de fora de propósito.
UNIDADE_DO_SETOR = {"OFFSET": FOLHAS, "CORTE E VINCO": FOLHAS, "GUILHOTINA": FOLHAS, "CORTADEIRA": FOLHAS,
                    "COLAGEM": CARTUCHOS, "LAMINADORA": KG}


def do_setor(indice, setor):
    """Nome do setor na tela ("Impressoras") -> "folhas" | "cartuchos" | "kg" | None (sem unidade confirmada, ou um
    nome que junta setores de unidades diferentes)."""
    codigos = setores.de_indice(indice)["codigos"].get(setor, [])
    achadas = {UNIDADE_DO_SETOR.get(setores.codigo_base(c)) for c in codigos}
    return achadas.pop() if len(achadas) == 1 else None


def das_maquinas(indice):
    """{máquina (nome do sistema de produção): unidade} só das máquinas com unidade confirmada."""
    s = setores.de_indice(indice)
    por_setor = {nome: do_setor(indice, nome) for nome in s["maquinas"]}
    return {m: por_setor[setor] for m, setor in s["mapa"].items() if por_setor.get(setor)}


# Guilhotina e Cortadeira contam em folhas, mas a folha delas pode ter outro formato: ficam FORA da conversão em
# cartuchos e de qualquer ligação com a etapa vizinha.
FORA_DA_CONVERSAO = {"GUILHOTINA", "CORTADEIRA"}


def fora_da_conversao(indice, setor):
    """O setor (nome na tela) é Guilhotina/Cortadeira, que não convertem em cartuchos?"""
    codigos = setores.de_indice(indice)["codigos"].get(setor, [])
    return any(setores.codigo_base(c) in FORA_DA_CONVERSAO for c in codigos)


def da_maquina(indice, maquina):
    """Unidade da máquina, ou None."""
    return das_maquinas(indice).get(str(maquina))


def coluna(indice, maquinas):
    """Série de máquinas -> série de unidades (None onde não há unidade confirmada), com o mesmo índice."""
    serie = maquinas.astype(object).map(das_maquinas(indice))
    return serie.where(serie.notna(), None)


def por_unidade(indice, linhas, producao="_producao", perda="_perda"):
    """Total de um recorte por unidade: [{"unidade" (None = não definida), "producao", "pecas_boas", "perda",
    "perda_pct" (2 casas) e "maquinas"}], na ordem de UNIDADES, a não definida por último; só unidades com alguma
    quantidade. `linhas` = qualquer tabela com `maquina` e as colunas de produção e perda (padrão: as do sistema de produção)."""
    if linhas is None or linhas.empty:
        return []
    unidade = coluna(indice, linhas["maquina"]).fillna("").to_numpy()
    somas = linhas.groupby(unidade)[[producao, perda]].sum()
    maquinas = linhas["maquina"].groupby(unidade).nunique()
    itens = []
    for nome in sorted(somas.index, key=lambda u: UNIDADES.index(u) if u in UNIDADES else len(UNIDADES)):
        feito, perdido = float(somas.at[nome, producao]), float(somas.at[nome, perda])
        if not feito and not perdido:
            continue
        itens.append({"unidade": nome or None, "producao": int(round(feito)), "perda": int(round(perdido)),
                      "pecas_boas": int(round(feito - perdido)),
                      "perda_pct": round(perdido / feito * 100, 2) if feito > 0 else None,
                      "maquinas": int(maquinas.get(nome, 0))})
    return itens


# Ordem das etapas na fábrica (a mesma do Rendimento da OP, analisador.PROCESSO; definida).
PROCESSO = ("LAMINADORA", "CORTADEIRA", "GUILHOTINA", "OFFSET", "CORTE E VINCO", "Destaque 01 02", "COLAGEM")


def _ordem_da_etapa(indice, setor):
    codigos = setores.de_indice(indice)["codigos"].get(setor, [])
    posicoes = [PROCESSO.index(setores.codigo_base(c)) for c in codigos if setores.codigo_base(c) in PROCESSO]
    return min(posicoes) if posicoes else len(PROCESSO)


def por_etapa(indice, linhas, producao="_producao", perda="_perda"):
    """Total de um recorte por ETAPA (setor do sistema de produção), na ordem do processo (R1 da evolução estratégica).

    Por unidade não basta: dentro de "folhas" a mesma folha passa pela Guilhotina, pela Impressora e pelo Corte e vinco,
    e somar as etapas conta a folha várias vezes. Então o total honesto é por etapa, cada uma na sua unidade:
    [{"setor" (None = máquina sem setor), "unidade", "producao", "pecas_boas", "perda", "perda_pct", "maquinas"}].
    A soma das etapas = o total antigo (teste), mas a tela nunca mostra essa soma como "a fábrica"."""
    if linhas is None or linhas.empty:
        return []
    mapa = setores.de_indice(indice)["mapa"]
    setor = linhas["maquina"].astype(object).map(mapa).fillna("").to_numpy()
    somas = linhas.groupby(setor)[[producao, perda]].sum()
    maquinas = linhas["maquina"].groupby(setor).nunique()
    itens = []
    for nome in sorted(somas.index, key=lambda s: (s == "", _ordem_da_etapa(indice, s) if s else 99, s)):
        feito, perdido = float(somas.at[nome, producao]), float(somas.at[nome, perda])
        if not feito and not perdido:
            continue
        itens.append({"setor": nome or None, "unidade": do_setor(indice, nome) if nome else None,
                      "producao": int(round(feito)), "perda": int(round(perdido)), "pecas_boas": int(round(feito - perdido)),
                      "perda_pct": round(perdido / feito * 100, 2) if feito > 0 else None,
                      "maquinas": int(maquinas.get(nome, 0))})
    return itens


# ------------------------------------------------------------------ cartuchos-equivalentes

def cartuchos_por_folha(indice):
    """{op: cartuchos por folha} só das OPs COM conversão (`.get(op)` = None quando "sem conversão").

    É o fator do Cartão atendido (atendimento.preparar, que já escolheu o processo pela estrutura): a OP tem
    conversão quando TODOS os cartões lançados para ela têm o mesmo fator. Montado uma vez por índice
    (`indice.derivados["cartuchos_por_folha"]`; refeito quando a fonte `atendimento` chega atrasada). Sem a fonte:
    {} (nenhuma conversão, nunca um número falso)."""
    if "cartuchos_por_folha" not in indice.derivados:
        from backend.services import atendimento   # atendimento importa analises, que importa este módulo
        t = atendimento.preparar(indice)
        fatores = {}
        if t is not None and len(t):
            g = t.groupby("op")["fator"].agg(["size", "count", "nunique", "first"])
            unicos = g[(g["count"] == g["size"]) & (g["nunique"] == 1)]
            fatores = dict(zip(unicos.index, unicos["first"].astype(float)))
        indice.derivados["cartuchos_por_folha"] = fatores
    return indice.derivados["cartuchos_por_folha"]


def em_cartuchos(indice, tabela, quantidade="quantidade", unidade="unidade", op="op"):
    """Converte uma tabela (colunas op + quantidade + unidade) para cartuchos-equivalentes.

    Devolve (tabela, cobertura): a tabela é uma CÓPIA com a coluna "cartuchos" (cartuchos = a própria quantidade;
    folhas = quantidade × fator da OP; NaN quando não converte: folha de OP sem fator, kg, unidade não definida).
    cobertura = {"cartuchos": soma dos cartuchos-equivalentes, "de_cartuchos": a parte que já era cartucho,
    "de_folhas": a parte convertida, "folhas": folhas do recorte, "folhas_convertidas", "folhas_sem_fator",
    "pct_folhas": % das folhas com conversão (None sem folhas), "fora": {"kg": quantidade, "indefinida": quantidade}}.
    Mostre sempre a cobertura ao lado do número ("94% das folhas com conversão")."""
    t = tabela.copy()
    q = pd.to_numeric(t[quantidade], errors="coerce").fillna(0.0).astype(float)
    u = t[unidade]
    fator = t[op].map(cartuchos_por_folha(indice)).astype(float)
    t["cartuchos"] = np.where(u == CARTUCHOS, q, np.where(u == FOLHAS, q * fator, np.nan))
    folhas, convertidas = float(q[u == FOLHAS].sum()), float(q[(u == FOLHAS) & fator.notna()].sum())
    de_cartuchos = float(q[u == CARTUCHOS].sum())
    de_folhas = float(t.loc[u == FOLHAS, "cartuchos"].sum())
    return t, {"cartuchos": de_cartuchos + de_folhas, "de_cartuchos": de_cartuchos, "de_folhas": de_folhas,
               "folhas": folhas, "folhas_convertidas": convertidas, "folhas_sem_fator": folhas - convertidas,
               "pct_folhas": round(convertidas / folhas * 100, 1) if folhas else None,
               "fora": {"kg": float(q[u == KG].sum()), "indefinida": float(q[~u.isin(UNIDADES)].sum())}}
