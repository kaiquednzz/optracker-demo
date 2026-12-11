"""Pauta da reunião diária (Resumo do dia, níveis 1, 3 e 4): o que o Resumo mostra além de /api/resumo e /resumo/visuais.

Pedido do usuário (2026-11-30, sugestão do Anderson): o Resumo do dia como pauta da reunião diária de produção
(design em docs/superpowers/specs/2026-11-30-resumo-do-dia-pauta-design.md). NADA é recalculado aqui: cada bloco chama
a `analise` da tela de origem com o período = o dia (OEE, Performance, Setup), então o número é o mesmo da tela.
A única conta própria é a nota dos problemas recorrentes (pesos do Anderson, regras editáveis `telas.recorrencia_*`).
Nada é lido do banco nem guardado: tudo sai das tabelas que a carga já montou.
"""
import calendar
from datetime import date, timedelta

from backend.services import analises, oee, paradas, performance, regras, resumo, setup
from backend.services.analises import ErroAnalise, Filtros, aplicar_filtros, primeiro_dia

PIORES_OPS = 5
MAIORES_SETUPS = 3
RECORRENTES = 3
MESES_DA_MEDIA = 6          # o pptx pede 6; vale o que a fonte `tempos` tiver inteiro (hoje 3)
PESOS = (("frequencia_mes", "recorrencia_peso_frequencia_mes"), ("horas_mes", "recorrencia_peso_horas_mes"),
         ("horas_media", "recorrencia_peso_horas_media"), ("frequencia_media", "recorrencia_peso_frequencia_media"))


def _filtros(dia, planta, setor, turno, maquina):
    d = dia.isoformat()
    return Filtros(planta=planta, setor=setor, turno=turno, maquina=maquina, periodo="dia", periodo_de=d, periodo_ate=d)


def _h(minutos):
    return round(float(minutos) / 60, 2)


# ------------------------------------------------------------------ 1. medidores (OEE Base Produção)

def _oee(indice, f):
    """Os totais de cada setor do OEE Base Produção no dia (o turno não entra: a base do OEE é por turma)."""
    sem_turno = Filtros(**{**f.__dict__, "turno": ""})
    try:
        a = oee.analise(indice, sem_turno, "producao")
    except ErroAnalise as exc:
        return {"indisponivel": str(exc)}
    if a.get("indisponivel"):
        return {"indisponivel": a["indisponivel"]}
    setores = []
    for s in a["setores"]:
        t = s["total"] or {}
        if not t.get("horas"):
            continue
        setores.append({
            "setor": s["nome"], "em_metros": s["em_metros"], "sem_performance": s["sem_performance"],
            "oee": t.get("oee"), "performance": t.get("performance"), "disponibilidade": t.get("disponibilidade"),
            "qualidade": t.get("qualidade"), "farol": t.get("farol"), "metas": s["metas"],
            "improdutivo_h": t.get("improdutivo"),
            # Na Base Produção a velocidade real é sempre peças/h; a meta dos setores em metros (colagem) é m/min: unidades
            # diferentes, então a tela mostra as duas e não compara.
            "velocidade": {"meta": s["metas"].get("meta_gerencial"), "real": t.get("real"), "unidade": "peças/h",
                           "unidade_meta": "m/min" if s["em_metros"] else "peças/h"},
            "setup_medio": {"meta_min": s["metas"].get("setup_min"), "real_min": t.get("setup_medio_min"),
                            "setups": t.get("setups")},
            # As máquinas (para o "Onde olhar": a pior disponibilidade).
            "maquinas": [{"nome": m["nome"], "chave": m["chave"], "disponibilidade": (m["total"] or {}).get("disponibilidade"),
                          "horas": (m["total"] or {}).get("horas")} for m in s["maquinas"]],
        })
    if not setores:
        return {"indisponivel": "Nenhuma máquina do cadastro do OEE trabalhou neste recorte."}
    return {"setores": setores}


# ------------------------------------------------------------------ 1. problemas recorrentes

def _meses_inteiros(dia, desde, quantos):
    """Os `quantos` meses inteiros antes do mês do dia que a fonte tem por inteiro (desde = 1º dia lido)."""
    meses = []
    inicio = dia.replace(day=1)
    for _ in range(quantos):
        fim = inicio - timedelta(days=1)
        inicio = fim.replace(day=1)
        if desde is None or inicio < desde:
            break
        meses.append((inicio, fim))
    return meses


def nota_de_recorrencia(itens, pesos):
    """Nota 0–100 de cada item: cada termo é dividido pelo maior da lista (0–1) e pesado; pesos somando ≠ 100 são
    normalizados pela soma. `itens` = dicts com as chaves de PESOS (None = termo sem dado, vale 0)."""
    soma = sum(pesos.values()) or 1
    maiores = {k: max((i[k] or 0 for i in itens), default=0) for k in pesos}
    for i in itens:
        i["nota"] = round(100 * sum(pesos[k] * ((i[k] or 0) / maiores[k] if maiores[k] else 0) for k in pesos) / soma, 1)
    return itens


def _recorrentes(indice, f, dia):
    """Máquina × tipo de parada no mês do dia (até ele), sem as planejadas e o fora do turno, com a nota do Anderson:
    frequência e horas no mês + as duas comparadas com a média mensal dos meses inteiros anteriores (proporcional aos
    dias já passados do mês, para não comparar meio mês com um mês inteiro)."""
    try:
        base = paradas.paradas_do_indice(indice)
    except ErroAnalise as exc:
        return {"indisponivel": str(exc)}
    if base is None or base.empty:
        return {"indisponivel": "Sem os códigos de status do Produção (fonte de paradas)."}
    mes_f = Filtros(**{**f.__dict__, "periodo": "", "periodo_de": "", "periodo_ate": ""})
    ini = dia.replace(day=1)
    mes = paradas._recorte(indice, mes_f, (), (), (), "", (ini, dia))
    mes = mes[mes["classe"] != "planejada"]
    if mes.empty:
        return {"itens": [], "meses": 0}
    meses = _meses_inteiros(dia, primeiro_dia(base["_dia"]), MESES_DA_MEDIA)
    proporcao = dia.day / calendar.monthrange(dia.year, dia.month)[1]
    agora = mes.groupby(["maquina", "tipo"])["minutos"].agg(["count", "sum"])
    historico = None
    if meses:
        antes = paradas._recorte(indice, mes_f, (), (), (), "", (meses[-1][0], meses[0][1]))
        antes = antes[antes["classe"] != "planejada"]
        historico = antes.groupby(["maquina", "tipo"])["minutos"].agg(["count", "sum"]) / len(meses)
    itens = []
    for (maquina, tipo), linha in agora.iterrows():
        vezes, minutos = int(linha["count"]), float(linha["sum"])
        media_vezes = media_horas = None
        if historico is not None:
            if (maquina, tipo) in historico.index:
                media_vezes = float(historico.at[(maquina, tipo), "count"])
                media_horas = float(historico.at[(maquina, tipo), "sum"]) / 60
            else:
                media_vezes = media_horas = 0.0
        esperado_v = media_vezes * proporcao if media_vezes else None
        esperado_h = media_horas * proporcao if media_horas else None
        itens.append({
            "maquina": str(maquina), "tipo": str(tipo), "vezes_mes": vezes, "horas_mes": round(minutos / 60, 2),
            "media_vezes": None if media_vezes is None else round(media_vezes, 1),
            "media_horas": None if media_horas is None else round(media_horas, 2),
            # Termos da nota: o mês, e quanto ele passou do esperado pela média (problema novo = o próprio mês).
            "termos": {"frequencia_mes": vezes, "horas_mes": minutos / 60,
                       "frequencia_media": vezes / esperado_v if esperado_v else (vezes if media_vezes == 0 else None),
                       "horas_media": minutos / 60 / esperado_h if esperado_h else (minutos / 60 if media_horas == 0 else None)},
        })
    pesos = {chave: regras.valor(f"telas.{regra}") for chave, regra in PESOS}
    notas = nota_de_recorrencia([i["termos"] for i in itens], pesos)
    for item, termos in zip(itens, notas):
        item["nota"] = termos["nota"]
        del item["termos"]
    itens.sort(key=lambda i: (-i["nota"], -i["horas_mes"]))
    return {"itens": itens[:RECORRENTES], "meses": len(meses), "mes_inicio": ini.isoformat(), "pesos": pesos}


# ------------------------------------------------------------------ 4. setup por máquina

def _maiores_setups(indice, f, dia):
    try:
        trechos, _ = setup._recorte(indice, f, (), (), "", (dia, dia))
    except ErroAnalise as exc:
        return {"indisponivel": str(exc)}
    trechos = trechos.dropna(subset=["maquina"])
    if trechos.empty:
        return {"itens": []}
    por_maquina = trechos.groupby("maquina")["minutos"].sum().nlargest(MAIORES_SETUPS)
    itens = []
    for maquina, total in por_maquina.items():
        tipos = trechos[trechos["maquina"] == maquina].groupby("tipo")["minutos"].sum().sort_values(ascending=False)
        itens.append({"maquina": str(maquina), "minutos": round(float(total), 1),
                      "tipos": [{"nome": str(t), "minutos": round(float(m), 1), "pct": round(100 * float(m) / float(total), 1)}
                                for t, m in tipos.items()]})
    return {"itens": itens}


# ------------------------------------------------------------------ 3. onde olhar

def _onde_olhar(perf, medidores, setups, piores_perda):
    """As quatro pistas do pptx, com os nomes reais (cada uma abre a tela filtrada)."""
    pistas = []
    com_perf = [m for m in perf.get("itens", []) if m.get("performance") is not None]
    if com_perf:
        m = min(com_perf, key=lambda x: x["performance"])
        pistas.append({"chave": "performance", "maquina": m["nome"], "valor": m["performance"], "rota": "performance"})
    disp = [x for s in medidores.get("setores", []) for x in s["maquinas"] if x.get("disponibilidade") is not None and x.get("horas")]
    if disp:
        m = min(disp, key=lambda x: x["disponibilidade"])
        pistas.append({"chave": "disponibilidade", "maquina": m["chave"], "valor": round(100 * m["disponibilidade"], 1), "rota": "oee"})
    if setups.get("itens"):
        m = setups["itens"][0]
        pistas.append({"chave": "setup", "maquina": m["maquina"], "valor": m["minutos"], "rota": "setup"})
    if piores_perda:
        m = piores_perda[0]
        pistas.append({"chave": "perda", "maquina": m["nome"], "valor": m["perda_pct"], "rota": "perdas"})
    return pistas


# ------------------------------------------------------------------ montagem

def montar(indice, dia="", planta="", setor="", turno="", maquina=""):
    dia = resumo.resolver_dia(indice, dia)
    f = _filtros(dia, planta, setor, turno, maquina)
    medidores = _oee(indice, f)
    try:
        perf = performance.analise(indice, f)
        perf_maquinas = perf["maquinas"]
        abaixo = [i for i in perf["lista"]["itens"] if i.get("saldo") is not None and i["saldo"] < 0]
        piores = sorted(abaixo, key=lambda i: i["performance"])[:PIORES_OPS]
        piores_ops = {"itens": piores}
    except ErroAnalise as exc:
        perf_maquinas = {"itens": [], "indisponivel": str(exc)}
        piores_ops = {"itens": [], "indisponivel": str(exc)}
    setups = _maiores_setups(indice, f, dia)
    linhas, _ = resumo._producao(indice, f, dia)
    piores_perda = resumo._piores_maquinas(linhas, regras.valor("rankings.producao_minima"))
    return {
        "dia": dia.isoformat(),
        "filtros": {"setor": setor or None, "turno": turno or None, "maquina": maquina or None},
        "medidores": medidores,
        "turno_ignorado": bool(turno),
        "recorrentes": _recorrentes(indice, f, dia),
        "onde_olhar": _onde_olhar(perf_maquinas, medidores, setups, piores_perda),
        "performance_maquinas": perf_maquinas,
        "piores_ops": piores_ops,
        "maiores_setups": setups,
    }
