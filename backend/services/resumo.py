"""Resumo do dia (tela "Resumo do dia"): o dia de produção em poucos números e listas.

Regras (design em docs/superpowers/specs/2026-10-13-resumo-do-dia-design.md):
- Dia padrão = ontem (calendário de hoje), ou o último dia com dados se o Produção ainda não chegou nele; a tela
  escolhe outro. Tudo usa as regras das telas de origem:
  produção/perda do Produção (painel), motivos (Perdas), setup (Setup), paradas no turno (Paradas), encerradas e
  paletes sem NF (Entregas). Cada parte que depende de uma fonte opcional some quando ela não foi lida.
- Comparação = a média dos 7 dias anteriores com produção (só a perda % e a produção): é referência, não meta.
- Máquinas "piores" = maior perda %, só entre as que produziram pelo menos `ranking_producao_minima` no dia.
- Setor (setor=) vale para todos os blocos. Sem setor, "por_setor" traz o dia de cada setor (setores do Produção,
  services/setores.py), com os mesmos números do setor pedido sozinho.
- O funil do GGD (Programa Impressora 24) saiu daqui (decisão do usuário, 2026-10-28: o Resumo é só o resumo do dia, com
  links; "tira de vez, depois revemos"). O código está no Git (services/funil.py, commit e0de54e).
"""
from datetime import date, timedelta

import pandas as pd

from backend.services import analises, entregas, paradas, perdas, regras, setores, setup, unidades
from backend.services.analises import ErroAnalise, Filtros, aplicar_filtros, chave_da_planta
from backend.services.maquinas import PLANTAS, planta_da_maquina

DIAS_DA_SEMANA = ("segunda", "terça", "quarta", "quinta", "sexta", "sábado", "domingo")


def _pct(parte, todo):
    return round(float(parte) / float(todo) * 100, 2) if todo else None


def _producao(indice, f, dia):
    linhas = aplicar_filtros(indice, f, (dia, dia))
    producao, perda = float(linhas["_producao"].sum()), float(linhas["_perda"].sum())
    return linhas, {"producao": int(round(producao)), "perda": int(round(perda)), "pecas_boas": int(round(producao - perda)),
                    "perda_pct": _pct(perda, producao), "ops": int(linhas["op"].nunique()),
                    "por_unidade": unidades.por_unidade(indice, linhas),
                    "por_etapa": unidades.por_etapa(indice, linhas),   # sem total da fábrica (R1)
                    "maquinas": int(linhas.loc[linhas["_producao"] > 0, "maquina"].nunique())}


def _referencia(indice, f, dia):
    """Média dos 7 dias anteriores com produção (produção por dia e perda % do período)."""
    linhas = aplicar_filtros(indice, f, (dia - timedelta(days=30), dia - timedelta(days=1)))
    por_dia = linhas.groupby("_dia")[["_producao", "_perda"]].sum()
    por_dia = por_dia[por_dia["_producao"] > 0].tail(7)
    if por_dia.empty:
        return None
    return {"dias": int(len(por_dia)), "producao_media": int(round(por_dia["_producao"].mean())),
            "perda_pct": _pct(por_dia["_perda"].sum(), por_dia["_producao"].sum())}


def _piores_maquinas(linhas, minimo):
    g = linhas.groupby("maquina")[["_producao", "_perda"]].sum()
    g = g[g["_producao"] >= minimo]
    g["pct"] = g["_perda"] / g["_producao"] * 100
    return [{"nome": str(n), "perda_pct": round(float(r["pct"]), 2), "perda": int(round(r["_perda"])), "producao": int(round(r["_producao"]))}
            for n, r in g.sort_values("pct", ascending=False).head(regras.valor("telas.resumo_piores_maquinas")).iterrows()]


def _motivos(indice, f, dia):
    """Maiores motivos de perda do dia. Com um setor só: os maiores dele. Com vários (R1 da evolução estratégica):
    o MAIOR motivo de cada setor, na ordem do processo, com a % da perda daquele setor (peças de setores diferentes
    não se somam nem se comparam: folhas, cartuchos, kg)."""
    tabela, _ = perdas._recorte(indice, f, [], [], (dia, dia))
    if tabela.empty:
        return []
    mapa = setores.de_indice(indice)["mapa"]
    tabela = tabela.assign(_setor=tabela["maquina"].astype(object).map(mapa))
    etapas = [s for s in tabela["_setor"].dropna().unique()]
    if len(etapas) <= 1:
        somas = tabela.groupby("motivo")["perda"].sum().sort_values(ascending=False)
        total = float(somas.sum())
        unidade = unidades.do_setor(indice, etapas[0]) if etapas else None
        return [{"nome": str(n), "perda": int(round(v)), "pct": round(float(v) / total * 100, 1) if total else None,
                 "setor": etapas[0] if etapas else None, "unidade": unidade}
                for n, v in somas.head(regras.valor("telas.resumo_motivos")).items()]
    itens = []
    for setor in sorted(etapas, key=lambda e: unidades._ordem_da_etapa(indice, e)):
        somas = tabela[tabela["_setor"] == setor].groupby("motivo")["perda"].sum().sort_values(ascending=False)
        total = float(somas.sum())
        if not total:
            continue
        nome, valor = somas.index[0], float(somas.iloc[0])
        itens.append({"nome": str(nome), "perda": int(round(valor)), "pct": round(valor / total * 100, 1),
                      "setor": setor, "unidade": unidades.do_setor(indice, setor)})
    return itens


def _setup(indice, f, dia):
    try:
        trechos, trocas = setup._recorte(indice, f, [], [], "", (dia, dia))
    except setup.SetupIndisponivel:
        return None
    k = setup.kpis(trechos, trocas, regras.valor("rankings.blocos_minimos"))
    tipos = trechos.groupby("tipo")["minutos"].sum().nlargest(3) if len(trechos) else []
    return {"minutos": k["minutos"], "blocos": k["trocas"], "media_bloco": k["media_troca"],
            "tipo_principal": k["tipo_principal"],
            "tipos": [{"nome": str(n), "minutos": int(round(v))} for n, v in (tipos.items() if len(tipos) else [])]}


NORMAL_DIAS = 7          # o dia comparado com os 7 dias corridos anteriores (pedido do usuário, 2026-11-13)
NORMAL_MINIMO = 4        # dias do histórico que a máquina precisa ter trabalhado para haver um "normal"


def _faixa(historico, valor, casas=2):
    """Normal = média ± 2 desvios (populacional) do histórico; estado do valor do dia. Sem mediana. Comparado já
    arredondado nas casas que a tela mostra (senão "0,0 h" saía "abaixo" de um normal "0,0–4,1 h")."""
    n = len(historico)
    media = sum(historico) / n
    desvio = (sum((v - media) ** 2 for v in historico) / n) ** 0.5
    lo, hi = max(round(media - 2 * desvio, casas), 0.0), round(media + 2 * desvio, casas)
    v = round(valor, casas)
    estado = "acima" if v > hi else "abaixo" if v < lo else "dentro"
    return {"valor": v, "media": round(media, 2), "desvio": round(desvio, 2), "faixa": [lo, hi], "estado": estado}


def fora_do_normal(indice, dia, planta="", setor=""):
    """Cada máquina no dia × os 7 dias corridos anteriores (só os que ela trabalhou): perda % e horas paradas
    (no turno). Perda % só nos dias com pelo menos `rankings.producao_minima` produzidas; horas paradas nos dias em que
    a máquina produziu ou parou (0 h quando produziu sem parar). Precisa de NORMAL_MINIMO dias no histórico."""
    f = Filtros(planta=planta, setor=setor)
    datas = [dia - timedelta(days=k) for k in range(NORMAL_DIAS, -1, -1)]   # do mais antigo até o dia
    alvo = {pd.Timestamp(d) for d in datas}
    linhas = aplicar_filtros(indice, f, (datas[0], dia))
    linhas = linhas[linhas["_dia"].isin(alvo)]
    prod = linhas.groupby(["maquina", "_dia"])[["_producao", "_perda"]].sum()
    p = None
    try:
        p = paradas._recorte(indice, f, [], [], [], "", (datas[0], dia))
        p = p[p["_dia"].isin(alvo)]
        horas = p.groupby(["maquina", "_dia"])["minutos"].sum() / 60
    except paradas.ParadasIndisponiveis:
        horas = None
    # Setup (D2 da evolução estratégica): horas de setup da máquina no dia × os dias anteriores, a mesma regra.
    try:
        trechos_setup = setup._recorte(indice, f, [], [], "", (datas[0], dia))[0]
        trechos_setup = trechos_setup[trechos_setup["_dia"].isin(alvo)]
        horas_setup = trechos_setup.groupby(["maquina", "_dia"])["minutos"].sum() / 60
    except setup.SetupIndisponivel:
        trechos_setup, horas_setup = None, None
    minimo = regras.valor("rankings.producao_minima")
    maquinas = set(prod.index.get_level_values(0)) | (set(horas.index.get_level_values(0)) if horas is not None else set())
    hoje = pd.Timestamp(dia)
    itens = []
    for m in sorted(maquinas, key=str):
        pm = prod.loc[m] if m in prod.index.get_level_values(0) else pd.DataFrame(columns=["_producao", "_perda"])
        hm = horas.loc[m] if horas is not None and m in horas.index.get_level_values(0) else pd.Series(dtype=float)
        item = {"maquina": str(m), "unidade": unidades.da_maquina(indice, m), "perda": None, "paradas": None, "setup": None}
        ok = pm[pm["_producao"] >= minimo]
        pct = (ok["_perda"] / ok["_producao"] * 100)
        hist = [(d, float(pct[d])) for d in pct.index if d != hoje]
        if len(hist) >= NORMAL_MINIMO and hoje in pct.index:
            item["perda"] = {**_faixa([v for _, v in hist], float(pct[hoje])),
                             "historico": [{"dia": d.date().isoformat(), "valor": round(v, 2)} for d, v in hist]}
        if horas is not None:
            trabalhou = sorted(set(pm.index[pm["_producao"] > 0]) | set(hm.index))
            hist_h = [(d, float(hm.get(d, 0.0))) for d in trabalhou if d != hoje]
            if len(hist_h) >= NORMAL_MINIMO and hoje in trabalhou:
                item["paradas"] = {**_faixa([v for _, v in hist_h], float(hm.get(hoje, 0.0)), 1),
                                   "historico": [{"dia": d.date().isoformat(), "valor": round(v, 2)} for d, v in hist_h]}
        if horas_setup is not None:
            sm = horas_setup.loc[m] if m in horas_setup.index.get_level_values(0) else pd.Series(dtype=float)
            trabalhou = sorted(set(pm.index[pm["_producao"] > 0]) | set(hm.index) | set(sm.index))
            hist_s = [(d, float(sm.get(d, 0.0))) for d in trabalhou if d != hoje]
            if len(hist_s) >= NORMAL_MINIMO and hoje in trabalhou:
                item["setup"] = {**_faixa([v for _, v in hist_s], float(sm.get(hoje, 0.0)), 1),
                                 "historico": [{"dia": d.date().isoformat(), "valor": round(v, 2)} for d, v in hist_s]}
        if item["perda"] or item["paradas"] or item["setup"]:
            itens.append(item)

    def distancia(i):
        return max((abs(x["valor"] - x["media"]) / (x["desvio"] or 1) for x in (i["perda"], i["paradas"], i["setup"])
                    if x and x["estado"] in ("acima", "abaixo")), default=-1)
    itens.sort(key=lambda i: -distancia(i))
    # As OPs do dia que mais pesaram em cada máquina fora do normal (I3: a evidência junto do alerta).
    do_dia = linhas[linhas["_dia"] == hoje]
    perdas_dia = analises.ops_envolvidas(do_dia, "maquina", [i["maquina"] for i in itens], "_perda", 3)
    paradas_dia = analises.ops_envolvidas(p, "maquina", [i["maquina"] for i in itens], "minutos", 3) if p is not None else {}
    setup_dia = (analises.ops_envolvidas(trechos_setup, "maquina", [i["maquina"] for i in itens], "minutos", 3)
                 if trechos_setup is not None else {})
    for i in itens:
        if i["perda"]:
            i["perda"]["ops"] = perdas_dia.get(i["maquina"], [])
        if i["paradas"]:
            i["paradas"]["ops"] = [o for o in paradas_dia.get(i["maquina"], []) if p is not None]
        if i["setup"]:
            i["setup"]["ops"] = setup_dia.get(i["maquina"], [])
    return {"dia": dia.isoformat(), "dia_semana": DIAS_DA_SEMANA[dia.weekday()],
            "dias_comparados": [d.isoformat() for d in datas[:-1]], "minimo_dias": NORMAL_MINIMO,
            "paradas_disponiveis": horas is not None, "setup_disponivel": horas_setup is not None, "producao_minima": minimo,
            "fora": [i for i in itens if distancia(i) >= 0],
            "dentro": [i["maquina"] for i in itens if distancia(i) < 0]}


def dia_padrao(indice):
    """Ontem; se o Produção ainda não tem ontem (planilha atrasada), o último dia com dados."""
    return min(analises._hoje() - timedelta(days=1), analises.referencia(indice))


def resolver_dia(indice, dia):
    """Texto AAAA-MM-DD (ou data, ou vazio = o dia padrão) -> date. Inválido = ErroAnalise (400)."""
    if isinstance(dia, str) and dia:
        try:
            date.fromisoformat(dia)
        except ValueError:
            raise ErroAnalise("Dia inválido: use AAAA-MM-DD.") from None
        dia = analises._data(dia, "dia")      # o mesmo intervalo das datas dos filtros (0001-01-01 dava erro 500)
    return dia or dia_padrao(indice)


def montar(indice, dia=None, planta="", setor=""):
    """O resumo de um dia (padrão: ontem) numa planta (vazio = as duas) e, se pedido, num setor."""
    dia = resolver_dia(indice, dia)
    chave = chave_da_planta(planta) if planta else None
    f = Filtros(planta=planta, setor=setor)
    linhas, prod = _producao(indice, f, dia)
    lista_setores = setores.lista(indice, planta_da_maquina, chave)
    resumo = {
        "dia": dia.isoformat(), "dia_semana": DIAS_DA_SEMANA[dia.weekday()],
        "planta": PLANTAS.get(chave) if chave else None, "setor": setor or None,
        "ultimo_dia_com_dados": analises.referencia(indice).isoformat(),
        "producao": prod, "referencia": _referencia(indice, f, dia),
        "motivos": _motivos(indice, f, dia) if prod["perda"] else [],
        "piores_maquinas": _piores_maquinas(linhas, regras.valor("rankings.producao_minima")),
        "producao_minima": regras.valor("rankings.producao_minima"),
        "setup": _setup(indice, f, dia),
        "paradas": paradas.resumo_do_dia(indice, dia, planta, setor),
        "entregas": entregas.resumo_do_dia(indice, dia, planta, setor),
        "fora_do_normal": fora_do_normal(indice, dia, planta, setor),
        "setores": [{"nome": s["nome"], "detalhe": s["detalhe"]} for s in lista_setores],
        # O dia de cada setor (só com "Todos"): os mesmos números do setor escolhido sozinho (teste).
        "por_setor": [] if setor else [_do_setor(indice, dia, planta, s["nome"]) for s in lista_setores],
    }
    return resumo


def _do_setor(indice, dia, planta, nome):
    """Produção, boas, perda, paradas e setup de um setor no dia (as funções dos blocos, com o setor)."""
    f = Filtros(planta=planta, setor=nome)
    _, prod = _producao(indice, f, dia)
    st = _setup(indice, f, dia)
    pa = paradas.resumo_do_dia(indice, dia, planta, nome)
    return {"setor": nome, "unidade": unidades.do_setor(indice, nome), "ordem": unidades._ordem_da_etapa(indice, nome), "producao": prod["producao"], "pecas_boas": prod["pecas_boas"], "perda": prod["perda"],
            "perda_pct": prod["perda_pct"], "maquinas": prod["maquinas"], "ops": prod["ops"],
            "paradas_min": pa["minutos"] if pa else None, "setup_min": st["minutos"] if st else None,
            # A mesma referência do setor escolhido sozinho (média dos 7 dias anteriores com produção, só dele):
            # é o que a jornada do Resumo compara, setor a setor (nunca a perda % somando unidades).
            "referencia": _referencia(indice, f, dia) if prod["producao"] else None}
