"""Visuais do dia (seção "Como foi o dia" do Resumo do dia): Fita do dia, Relógio 6h–6h, Ponte dos cartuchos e
Ganho possível. Modelo aprovado pelo usuário em docs/ideias/2026-11-10-visuais-chefias.html.

Regras:
- Tudo sai das tabelas já montadas na carga (indice.derivados): trechos de produção (Performance), de setup (Setup)
  e de parada dentro do turno (Paradas, a mesma regra do Resumo), perdas lançadas (aba Etapas) e as linhas do Produção.
  Nada vai ao banco. Cada parte some (None + motivo) quando a fonte dela não foi lida.
- Dia = o dia de produção (06:00–06:00) de cada tela de origem: os totais do relógio são os das telas Setup e
  Paradas e as horas de produção da Performance no mesmo dia (teste). O que passa das 06:00 do dia seguinte conta no
  total e fica fora das horas do relógio (`alem_das_6h`). Os horários dos turnos são só referência visual.
- Ponte dos cartuchos = régua única de cartuchos-equivalentes (unidades.em_cartuchos). O tempo parado e o de setup
  viram "cartuchos que poderiam ter saído" pela velocidade planejada do par OP × máquina (a da Performance: RunSpeed
  × fator); trecho sem OP ou sem velocidade fica fora da barra e é contado. Guilhotina e Cortadeira ficam FORA da
  conversão (decisão do usuário: não se sabe se o fator vale para folha cortada), assim como kg e unidade não
  definida: a cobertura diz quanto ficou de fora. Com "Todos", o mesmo cartucho passa por várias máquinas.
- Ganho possível = por máquina, quanto sairia a mais no dia se a perda % e o tempo parado dela fossem os da média do
  setor (perda % do setor inteiro; minutos parados = média das máquinas do setor que trabalharam). Só máquinas acima
  da média, setor com 2 máquinas ou mais. Na unidade da máquina, com o total POR UNIDADE: nunca soma unidades.
  O tempo vira peças pelo ritmo real da máquina no dia (produzida ÷ horas em produção).
"""
import re
from datetime import datetime

import numpy as np
import pandas as pd

from backend.services import analises, paradas, perdas_etapa, performance, regras, setores, setup, unidades
from backend.services.analises import Filtros, aplicar_filtros
from backend.services.contrato import mascara_manutencao

PRODUCAO, SETUP, PARADA = "producao", "setup", "parada"
CLASSES = (PRODUCAO, SETUP, PARADA)
SETORES_SEM_CONVERSAO = {"GUILHOTINA", "CORTADEIRA"}   # códigos do Produção (sem o "2" da planta)
SEM_CONVERSAO = "sem_conversao"
DIA_MIN = 24 * 60
LIMITE_PERDAS_POR_MAQUINA = 200      # marcas de perda na fita (as maiores; o resto é contado)
LIMITE_GANHO = 8                     # máquinas por unidade no Ganho possível


def _int(v):
    return int(np.floor(float(v) + 0.5)) if v is not None and pd.notna(v) else 0


def _trechos(indice, f, dia):
    """Trechos do dia nas três classes: (tabela op, maquina, inicio, fim, minutos, classe, tipo; {classe: motivo})."""
    partes, faltam = [], {}
    try:
        t = aplicar_filtros(indice, f, (dia, dia), linhas=performance._preparado(indice).trechos)
        partes.append(t.assign(classe=PRODUCAO, minutos=t["horas"] * 60))
    except performance.PerformanceIndisponivel as erro:
        faltam[PRODUCAO] = str(erro)
    try:
        partes.append(setup._recorte(indice, f, [], [], "", (dia, dia))[0].assign(classe=SETUP))
    except setup.SetupIndisponivel as erro:
        faltam[SETUP] = str(erro)
    try:
        p = paradas._recorte(indice, f, [], [], [], "", (dia, dia))
        partes.append(p.assign(classe=PARADA, _manutencao=mascara_manutencao(p).to_numpy() if len(p) else False))
    except paradas.ParadasIndisponiveis as erro:
        faltam[PARADA] = str(erro)
    colunas = ["op", "maquina", "inicio", "fim", "minutos", "classe", "tipo", "_turno", "_manutencao"]
    partes = [p.assign(_manutencao=p["_manutencao"] if "_manutencao" in p else False)[colunas] for p in partes if len(p)]
    tabela = pd.concat(partes, ignore_index=True) if partes else pd.DataFrame(columns=colunas)
    return tabela, faltam


def _inicio(dia):
    return datetime.combine(dia, datetime.min.time()) + analises.INICIO_DO_DIA


def _minutos_desde(serie, ini):
    return (pd.to_datetime(serie) - pd.Timestamp(ini)).dt.total_seconds() / 60


# ------------------------------------------------------------------ relógio

def relogio(trechos, dia):
    """Minutos de produção, setup e parada em cada hora do dia de produção (hora 0 = 06:00–07:00)."""
    ini = _inicio(dia)
    a = _minutos_desde(trechos["inicio"], ini).to_numpy(dtype=float)
    b = _minutos_desde(trechos["fim"], ini).to_numpy(dtype=float)
    horas = []
    for h in range(24):
        sobre = np.clip(np.minimum(b, (h + 1) * 60) - np.maximum(a, h * 60), 0, None)
        por = pd.Series(sobre, index=trechos.index).groupby(trechos["classe"]).sum()
        horas.append({c: round(float(por.get(c, 0)), 1) for c in CLASSES})
    totais = trechos.groupby("classe")["minutos"].sum()
    total = {c: _int(totais.get(c, 0)) for c in CLASSES}
    dentro = {c: sum(h[c] for h in horas) for c in CLASSES}
    return {"horas": horas, "minutos": total,
            "alem_das_6h": {c: max(_int(totais.get(c, 0) - dentro[c]), 0) for c in CLASSES}}


# ------------------------------------------------------------------ fita

def fita(indice, trechos, lancadas, dia):
    """Uma faixa por máquina: os trechos (minutos desde as 06:00, cortados no dia) e as perdas lançadas."""
    ini = _inicio(dia)
    mapa = setores.de_indice(indice)["mapa"]
    t = trechos.assign(_a=_minutos_desde(trechos["inicio"], ini).clip(0, DIA_MIN),
                       _b=_minutos_desde(trechos["fim"], ini).clip(0, DIA_MIN))
    t = t[t["_b"] > t["_a"]].sort_values("_a")
    marcas = {}
    if lancadas is not None and len(lancadas):
        lan = lancadas.assign(_m=_minutos_desde(lancadas["lancado_em"], ini))
        lan = lan[(lan["_m"] >= 0) & (lan["_m"] < DIA_MIN)]
        for maquina, g in lan.groupby("maquina"):
            maiores = g.nlargest(LIMITE_PERDAS_POR_MAQUINA, "perda").sort_values("_m")
            marcas[maquina] = {"pecas": _int(g["perda"].sum()), "lancamentos": int(len(g)),
                               "marcas": [[round(float(m), 1), _int(p), str(c) if isinstance(c, str) else None]
                                          for m, p, c in zip(maiores["_m"], maiores["perda"], maiores["codigo"])]}
    ordem = {s["nome"]: i for i, s in enumerate(setores.lista(indice))}
    maquinas = sorted(set(t["maquina"].dropna()) | set(marcas),
                      key=lambda m: (ordem.get(mapa.get(m), len(ordem)), _ordem_natural(m)))
    itens = []
    for maquina in maquinas:
        tm = t[t["maquina"] == maquina]
        por = (tm["_b"] - tm["_a"]).groupby(tm["classe"]).sum()
        itens.append({
            "maquina": maquina, "setor": mapa.get(maquina),
            # [de, até, classe, tipo, op, turno do Produção]: o turno agrupa os "Apontamentos da máquina no dia" (views_dia.js).
            # A parada do grupo de manutenção sai com a classe "manutencao" (só a cor e o rótulo; os minutos são de parada).
            "trechos": [[round(float(a), 1), round(float(b), 1), "manutencao" if m is True else c, str(tipo) if isinstance(tipo, str) else None,
                         op if isinstance(op, str) else None, str(tn) if isinstance(tn, str) else None]
                        for a, b, c, tipo, op, tn, m in zip(tm["_a"], tm["_b"], tm["classe"], tm["tipo"], tm["op"], tm["_turno"],
                                                            tm["_manutencao"].astype(bool))],
            "minutos": {c: _int(por.get(c, 0)) for c in CLASSES},
            "perdas": marcas.get(maquina, {"pecas": 0, "lancamentos": 0, "marcas": []}),
        })
    return itens


def _ordem_natural(texto):
    """Ordem natural ("Impressora 06" antes de "BM 10")."""
    return [int(p) if p.isdigit() else p.lower() for p in re.split(r"(\d+)", str(texto))]


# ------------------------------------------------------------------ ponte dos cartuchos

def _sem_conversao(indice):
    """Máquinas dos setores que ficam fora da conversão folha -> cartucho (Guilhotina e Cortadeira)."""
    s = setores.de_indice(indice)
    fora = {nome for nome, codigos in s["codigos"].items()
            if {setores.codigo_base(c) for c in codigos} & SETORES_SEM_CONVERSAO}
    return {m for m, setor in s["mapa"].items() if setor in fora}


def _unidades(indice, maquinas):
    """Unidade de cada linha para a conversão: a da máquina, ou SEM_CONVERSAO (Guilhotina e Cortadeira)."""
    u = unidades.coluna(indice, maquinas)
    return u.where(~maquinas.isin(_sem_conversao(indice)), SEM_CONVERSAO)


def _converter(indice, tabela, quantidade):
    """(cartuchos-equivalentes, cobertura com as folhas da Guilhotina/Cortadeira à parte)."""
    t = pd.DataFrame({"op": tabela["op"], "quantidade": tabela[quantidade].astype(float),
                      "unidade": _unidades(indice, tabela["maquina"])})
    _, cob = unidades.em_cartuchos(indice, t)
    cortadas = float(t.loc[t["unidade"] == SEM_CONVERSAO, "quantidade"].sum())
    cob["fora"] = {**cob["fora"], "guilhotina_cortadeira": cortadas,
                   "indefinida": cob["fora"]["indefinida"] - cortadas}
    return cob["cartuchos"], cob


def _velocidades(indice):
    """{(op, máquina): peças/h planejadas} da Performance (RunSpeed × fator), sem as máquinas com o cadastro em outra
    unidade (a Performance já as tira da conta)."""
    try:
        pares = performance._preparado(indice).pares
    except performance.PerformanceIndisponivel:
        return None
    if "velocidade" not in pares:
        return {}
    v = pares[(pares["velocidade"] > 0) & (pares["motivo"] != "maquina_incompativel")]
    return dict(zip(zip(v["op"], v["maquina"]), v["velocidade"].astype(float)))


def _tempo_em_cartuchos(indice, trechos, classe, velocidades):
    t = trechos[trechos["classe"] == classe]
    total = float(t["minutos"].sum())
    if velocidades is None or t.empty:
        return {"minutos": _int(total), "convertidos_min": 0, "sem_velocidade_min": _int(total),
                "cartuchos": None if velocidades is None else 0, "cobertura": None}
    vel = pd.Series([velocidades.get((o, m)) for o, m in zip(t["op"], t["maquina"])], index=t.index, dtype=float)
    com = t[vel.notna()].assign(pecas=t["minutos"] / 60 * vel)
    cartuchos, cob = _converter(indice, com, "pecas") if len(com) else (0.0, None)
    return {"minutos": _int(total), "convertidos_min": _int(com["minutos"].sum()),
            "sem_velocidade_min": _int(total - com["minutos"].sum()), "cartuchos": _int(cartuchos),
            "cobertura": _cobertura(cob)}


def _cobertura(cob):
    if cob is None:
        return None
    return {"pct_folhas": cob["pct_folhas"], "folhas": _int(cob["folhas"]), "folhas_sem_fator": _int(cob["folhas_sem_fator"]),
            "guilhotina_cortadeira": _int(cob["fora"]["guilhotina_cortadeira"]), "kg": _int(cob["fora"]["kg"]),
            "indefinida": _int(cob["fora"]["indefinida"])}


def ponte(indice, linhas, trechos):
    """Do potencial ao que saiu bom, em cartuchos-equivalentes. `linhas` = as do Produção no dia (recorte)."""
    produzido, cob = _converter(indice, linhas, "_producao")
    perda, _ = _converter(indice, linhas, "_perda")
    vel = _velocidades(indice)
    tempo = {c: _tempo_em_cartuchos(indice, trechos, c, vel) for c in (PARADA, SETUP)}
    potencial = produzido + sum(tempo[c]["cartuchos"] or 0 for c in tempo)
    return {"potencial": _int(potencial), "parada": tempo[PARADA], "setup": tempo[SETUP],
            "produzido": _int(produzido), "perda": _int(perda), "boas": _int(produzido - perda),
            "cobertura": _cobertura(cob), "sem_velocidade_no_producao": vel is None}


def pontes_por_setor(indice, linhas, trechos):
    """Com "Todos", uma ponte por setor: somar setores contaria o mesmo cartucho em cada máquina por onde passou."""
    mapa = setores.de_indice(indice)["mapa"]
    por_setor = {}
    for m in set(linhas["maquina"]) | set(trechos["maquina"]):
        if mapa.get(m):
            por_setor.setdefault(mapa[m], set()).add(m)
    saida = []
    for setor, maquinas in sorted(por_setor.items()):
        p = ponte(indice, linhas[linhas["maquina"].isin(maquinas)], trechos[trechos["maquina"].isin(maquinas)])
        if p["potencial"] > 0:
            saida.append({"setor": setor, "ponte": p})
    return saida


# ------------------------------------------------------------------ ganho possível

def ganho(indice, linhas, trechos, minimo):
    """Por máquina acima da média do setor: peças a mais no dia, na unidade da máquina; total por unidade."""
    mapa = setores.de_indice(indice)["mapa"]
    prod = linhas.groupby("maquina")[["_producao", "_perda"]].sum()
    minutos = trechos.pivot_table(index="maquina", columns="classe", values="minutos", aggfunc="sum", fill_value=0)
    m = prod.join(minutos, how="outer").fillna(0)
    for c in CLASSES:
        if c not in m:
            m[c] = 0.0
    m["setor"] = m.index.map(lambda x: mapa.get(x))
    m["unidade"] = unidades.coluna(indice, pd.Series(m.index, index=m.index))
    m = m[m["setor"].notna() & ((m["_producao"] > 0) | (m[PRODUCAO] > 0))]
    itens = []
    for setor, g in m.groupby("setor"):
        if len(g) < 2:
            continue
        pct_setor = g["_perda"].sum() / g["_producao"].sum() * 100 if g["_producao"].sum() > 0 else None
        media_parada = float(g[PARADA].mean())
        for maquina, r in g.iterrows():
            pct = r["_perda"] / r["_producao"] * 100 if r["_producao"] > 0 else None
            pela_perda = (r["_producao"] * (pct - pct_setor) / 100
                          if pct is not None and pct_setor is not None and r["_producao"] >= minimo and pct > pct_setor else 0.0)
            ritmo = r["_producao"] / (r[PRODUCAO] / 60) if r[PRODUCAO] > 0 else None
            pela_parada = ((r[PARADA] - media_parada) / 60 * ritmo
                           if ritmo is not None and r[PARADA] > media_parada else 0.0)
            if pela_perda + pela_parada < 1:
                continue
            itens.append({"maquina": maquina, "setor": setor, "unidade": r["unidade"],
                          "perda_pct": round(pct, 2) if pct is not None else None,
                          "perda_pct_setor": round(pct_setor, 2) if pct_setor is not None else None,
                          "producao": _int(r["_producao"]), "perda": _int(r["_perda"]),
                          "parada_min": _int(r[PARADA]), "parada_min_setor": _int(media_parada),
                          "ritmo": _int(ritmo) if ritmo else None,
                          "pela_perda": _int(pela_perda), "pela_parada": _int(pela_parada),
                          "ganho": _int(pela_perda + pela_parada)})
    grupos = []
    for u in [*unidades.UNIDADES, None]:
        daqui = sorted((i for i in itens if i["unidade"] == u), key=lambda i: -i["ganho"])
        if daqui:
            grupos.append({"unidade": u, "total": sum(i["ganho"] for i in daqui), "maquinas": len(daqui),
                           "itens": daqui[:LIMITE_GANHO]})
    return grupos


# ------------------------------------------------------------------ tudo

def montar(indice, dia=None, planta="", setor=""):
    """Os quatro visuais de um dia (o mesmo dia, planta e setor do Resumo)."""
    from backend.services import resumo
    dia = resumo.resolver_dia(indice, dia)
    f = Filtros(planta=planta, setor=setor)
    trechos, faltam = _trechos(indice, f, dia)
    linhas = aplicar_filtros(indice, f, (dia, dia))
    try:
        lancadas = perdas_etapa._recorte(indice, f, [], [], [], (dia, dia))
    except perdas_etapa.PerdasEtapaIndisponivel:
        lancadas = None
    return {
        "dia": dia.isoformat(), "inicio": _inicio(dia).isoformat(timespec="minutes"), "faltam": faltam,
        "perdas_lancadas": lancadas is not None,
        "relogio": relogio(trechos, dia),
        "fita": fita(indice, trechos, lancadas, dia),
        "ponte": ponte(indice, linhas, trechos),
        "pontes_por_setor": [] if setor else pontes_por_setor(indice, linhas, trechos),
        "ganho": ganho(indice, linhas, trechos, regras.valor("rankings.producao_minima")),
        "producao_minima": regras.valor("rankings.producao_minima"),
    }
