"""Tela "Turno" (agora na fábrica): o que cada máquina está fazendo e o que fez no dia de produção atual.

Regras (design em docs/superpowers/specs/2026-10-13-turno-design.md):
- Dia de produção = começa às 06:00 (o mesmo do resto do sistema). "Hoje" = o dia de produção em andamento.
- AO VIVO só com o banco: a consulta TURNO (Produção, dois dias de linhas) roda quando alguém abre a tela e o
  resultado vale a regra sistema.turno_minutos_cache (min) para todos (TVs e celulares abertos não multiplicam a
  consulta; ninguém com a tela aberta = nenhuma consulta). Sem banco (bases, demo) a tela mostra o último
  dia com dados do índice, com o aviso de que não é ao vivo.
- Status agora = o código de status aberto (sem fim) mais recente da máquina; sem código aberto, o último que
  terminou. Classe: produzindo (Classificacao "Produção"), setup (grupo SETUP ou código SETUP), parada (não
  planejada / planejada), fora do turno.
- Produção e perda do dia = as linhas do sistema de produção (GoodPieces, Scrap, motivos) com data do dia (e do dia seguinte,
  entre 00:00 e 06:00), pela regra do sistema de produção (indice.colunas_de_perda).
- Tempo do dia em setup/parada/produção = os trechos de status cortados na janela [06:00, agora]; o trecho aberto
  vai até agora.
- O turno é o que o sistema de produção grava em cada linha (1, 2, 3): o sistema não deduz horário de turno.
"""
import threading
import time
from datetime import datetime, timedelta

import pandas as pd

from backend import config
from backend.services import analises, fontes, regras, setores, unidades
from backend.services.contrato import mascara_manutencao, mascara_setup
from backend.services.indice import _limpar_texto, colunas_de_perda
from backend.services.maquinas import planta_da_maquina
from backend.utils.numeros import normalizar_op, para_numero
from backend.utils.texto import normalizar_texto

INICIO_DO_DIA = analises.INICIO_DO_DIA
PRODUZINDO, SETUP, PARADA, FORA, SEM_REGISTRO = "produzindo", "setup", "parada", "fora_turno", "sem_registro"
_cache = {"quando": 0.0, "dados": None, "erro": None, "lendo": None}   # lendo = Event da leitura em andamento
_respostas = {}                    # (planta, leitura do banco, erro) -> resposta pronta da tela
_trava = threading.Lock()
LENDO = "Lendo o banco do sistema de produção... a tela aparece assim que a leitura terminar."
SEM_AO_VIVO_LENDO = "O banco do sistema de produção ainda não respondeu: mostrando os dados da última carga. A tela troca sozinha quando a consulta ao sistema de produção terminar."
SEM_AO_VIVO_FALHOU = "O banco do sistema de produção não respondeu: mostrando os dados da última carga. Nova tentativa em {min} min. Detalhe: {erro}"


def dia_de_producao(agora):
    """O dia de produção (data) de um instante: antes das 06:00 ainda é o dia anterior."""
    return (agora - INICIO_DO_DIA).date()


# ------------------------------------------------------------------ dados (banco ou índice)

def _normalizar(bruto):
    """Resultado da consulta TURNO -> colunas internas tipadas."""
    t = bruto.copy()
    for coluna in ("maquina", "status_detalhe", "tipo", "grupo", "classificacao", "operador", "cliente", "produto"):
        t[coluna] = _limpar_texto(t[coluna]) if coluna in t else None
    t["op"] = t["op"].map(normalizar_op)
    t["qtd_produzida"] = t["qtd_produzida"].map(para_numero)
    t["turno"] = analises.turno_exibido(t["turno"])
    for coluna in ("data", "inicio", "fim"):
        t[coluna] = pd.to_datetime(t[coluna], errors="coerce")
    return t


def _do_banco(agora):
    """(linhas de produção, trechos de status) do banco, ou None se a origem não é o banco."""
    bruto = fontes.turno_ao_vivo(datetime.combine(dia_de_producao(agora), datetime.min.time()))
    if bruto is None:
        return None
    t = _normalizar(bruto)
    status = t["tipo"].notna()
    return t[~status].copy(), t[status].copy()


def trechos_do_dia_de_referencia(indice):
    """Os trechos de status (setup e paradas) que começam no último dia com dados, montados uma vez por índice (na
    carga): é o que a tela mostra sem o banco. Antes, cada pedido copiava a tabela inteira dos tempos (meses de
    trechos) para usar um dia; e assim a tabela inteira não precisa ficar na memória por causa desta tela."""
    if "turno_trechos" not in indice.derivados:
        ini = datetime.combine(analises.referencia(indice), datetime.min.time()) + INICIO_DO_DIA
        if indice.tempos is not None:
            # Sem consulta ao vivo, os trechos de produção também entram (ficam numa tabela à parte): sem eles a
            # tela nunca mostraria uma máquina produzindo.
            todos = indice.tempos
            if indice.trechos_producao is not None and len(indice.trechos_producao):
                todos = pd.concat([todos, indice.trechos_producao], ignore_index=True)
            trechos = todos[(todos["inicio"] >= ini) & (todos["inicio"] < ini + timedelta(days=1))].copy()
        else:
            trechos = pd.DataFrame(columns=["op", "maquina", "inicio", "fim", "tipo", "grupo", "classificacao", "turno",
                                            "operador", "cliente", "produto"])
        trechos["turno"] = analises.turno_exibido(trechos["turno"])
        indice.derivados["turno_trechos"] = trechos
    return indice.derivados["turno_trechos"]


def _do_indice(indice):
    """Demonstração: o último dia com dados, do índice (linhas do sistema de produção e trechos de setup e parada)."""
    dia = analises.referencia(indice)
    producao = analises.preparar_producao(indice)
    linhas = producao[producao["_dia"] == pd.Timestamp(dia)].copy()
    trechos = trechos_do_dia_de_referencia(indice).copy()
    ini = datetime.combine(dia, datetime.min.time()) + INICIO_DO_DIA
    return linhas, trechos, dia, ini + timedelta(days=1) - timedelta(seconds=1)


# ------------------------------------------------------------------ cálculo

def _classe(trechos):
    cls = trechos["classificacao"].map(lambda v: normalizar_texto(v) if isinstance(v, str) else "")
    classe = pd.Series(PARADA, index=trechos.index)
    classe[cls == normalizar_texto(config.CLASSIFICACAO_PRODUCAO)] = PRODUZINDO
    classe[cls == normalizar_texto(config.CLASSIFICACAO_FORA_DO_TURNO)] = FORA
    classe[mascara_setup(trechos)] = SETUP
    return classe


_NA_FITA = {PRODUZINDO: "producao"}      # as outras classes têm o mesmo nome na fita


def _minutos(v):
    return int(round(float(v))) if v is not None and pd.notna(v) else 0


def montar(linhas, trechos, dia, agora, ao_vivo, planta=""):
    """Resposta da tela, a partir das linhas de produção e dos trechos de status. Função pura (fora o planta)."""
    ini = datetime.combine(dia, datetime.min.time()) + INICIO_DO_DIA
    if planta:
        chave = analises.chave_da_planta(planta)
        mesma = lambda s: s.map(lambda m: planta_da_maquina(m) == chave if isinstance(m, str) else False).astype(bool)  # noqa: E731
        linhas, trechos = linhas[mesma(linhas["maquina"])], trechos[mesma(trechos["maquina"])]

    # Produção do dia (data do dia; e do seguinte só antes das 06:00).
    datas = {pd.Timestamp(dia), pd.Timestamp(dia + timedelta(days=1))}
    linhas = linhas[linhas["data"].dt.normalize().isin(datas) & linhas["op"].notna()].copy()
    colunas_de_perda(linhas)
    linhas["_turno"] = linhas["turno"]

    # Trechos que tocam a janela do dia, cortados nela (o aberto vai até agora).
    t = trechos.copy()
    t["classe"] = _classe(t) if len(t) else pd.Series(dtype=object)
    # Manutenção = parada do grupo MANUTENCAO: conta como parada; muda só a cor e o rótulo (convenção da empresa).
    t["_manutencao"] = (mascara_manutencao(t) & (t["classe"] == PARADA)) if len(t) else pd.Series(dtype=bool)
    t["_fim"] = t["fim"].fillna(pd.Timestamp(agora))
    t = t[(t["_fim"] > ini) & (t["inicio"] <= agora)]
    t["_min"] = ((t["_fim"].clip(upper=pd.Timestamp(agora)) - t["inicio"].clip(lower=pd.Timestamp(ini)))
                 .dt.total_seconds() / 60).clip(lower=0)

    maquinas = sorted(set(linhas["maquina"].dropna()) | set(t["maquina"].dropna()))
    itens = []
    for maquina in maquinas:
        lm, tm = linhas[linhas["maquina"] == maquina], t[t["maquina"] == maquina].sort_values("inicio")
        abertos = tm[tm["fim"].isna()]
        atual = abertos.iloc[-1] if len(abertos) else (tm.iloc[-1] if len(tm) else None)
        producao, perda = float(lm["_producao"].sum()), float(lm["_perda"].sum())
        por_classe = tm.groupby("classe")["_min"].sum()
        op_atual = atual["op"] if atual is not None and isinstance(atual["op"], str) else (lm["op"].iloc[-1] if len(lm) else None)
        da_op = lm[lm["op"] == op_atual] if op_atual else lm.iloc[0:0]
        cliente = (atual["cliente"] if atual is not None and isinstance(atual.get("cliente"), str) else
                   (da_op["cliente"].iloc[-1] if len(da_op) and isinstance(da_op["cliente"].iloc[-1], str) else None))
        paradas = tm[tm["classe"] == PARADA].groupby("tipo")["_min"].sum().nlargest(2)
        status = {"classe": SEM_REGISTRO, "tipo": None, "desde": None, "minutos": None, "aberto": False}
        if atual is not None:
            aberto = pd.isna(atual["fim"])
            status = {"classe": atual["classe"], "tipo": atual["tipo"], "aberto": bool(aberto),
                      "manutencao": bool(atual["_manutencao"]),
                      "desde": atual["inicio"].isoformat(timespec="minutes"),
                      "ate": None if aberto else atual["fim"].isoformat(timespec="minutes"),
                      "minutos": _minutos((pd.Timestamp(agora) - atual["inicio"]).total_seconds() / 60) if aberto
                      else _minutos((atual["fim"] - atual["inicio"]).total_seconds() / 60)}
        por_turno = lm.groupby("_turno").agg(producao=("_producao", "sum"), perda=("_perda", "sum"))
        itens.append({
            "maquina": maquina, "planta": planta_da_maquina(maquina), "status": status,
            "op": op_atual, "cliente": cliente,
            "produto": da_op["produto"].iloc[-1] if len(da_op) and isinstance(da_op["produto"].iloc[-1], str) else None,
            "operador": atual["operador"] if atual is not None and isinstance(atual.get("operador"), str) else None,
            "turno": atual["turno"] if atual is not None and isinstance(atual.get("turno"), str) else None,
            "producao": _minutos(producao), "perda": _minutos(perda), "pecas_boas": _minutos(producao - perda),
            "perda_pct": round(perda / producao * 100, 2) if producao > 0 else None,
            "ops": int(lm["op"].nunique()),
            "minutos": {c: _minutos(por_classe.get(c, 0)) for c in (PRODUZINDO, SETUP, PARADA)},
            "maiores_paradas": [{"tipo": str(n), "minutos": _minutos(v)} for n, v in paradas.items()],
            # Fita do dia (views_dia.js): [de, até, classe, tipo, op, turno do sistema de produção] em minutos desde as 06:00, os mesmos trechos cortados.
            "fita": [[round(float(a), 1), round(float(b), 1), "manutencao" if m else _NA_FITA.get(c, c), tipo if isinstance(tipo, str) else None,
                      op if isinstance(op, str) else None, tn if isinstance(tn, str) else None]
                     for a, b, c, tipo, op, tn, m in zip((tm["inicio"].clip(lower=pd.Timestamp(ini)) - pd.Timestamp(ini)).dt.total_seconds() / 60,
                                                         (tm["_fim"].clip(upper=pd.Timestamp(agora)) - pd.Timestamp(ini)).dt.total_seconds() / 60,
                                                         tm["classe"], tm["tipo"], tm["op"], tm["turno"], tm["_manutencao"]) if b > a],
            "por_turno": [{"turno": str(k), "producao": _minutos(r["producao"]), "perda": _minutos(r["perda"])}
                          for k, r in por_turno.iterrows()],
        })
    contagem = {c: sum(1 for i in itens if i["status"]["classe"] == c and (i["status"]["aberto"] or not ao_vivo))
                for c in (PRODUZINDO, SETUP, PARADA, FORA)}
    producao, perda = float(linhas["_producao"].sum()), float(linhas["_perda"].sum())
    paradas = t[t["classe"] == PARADA].groupby("tipo")["_min"].sum().nlargest(5)
    return {
        "ao_vivo": ao_vivo, "dia": dia.isoformat(), "inicio": ini.isoformat(timespec="minutes"),
        "agora": agora.isoformat(timespec="minutes"),
        "kpis": {"maquinas": len(itens), "por_status": contagem, "producao": _minutos(producao),
                 "perda": _minutos(perda), "perda_pct": round(perda / producao * 100, 2) if producao > 0 else None,
                 "minutos_parada": _minutos(t.loc[t["classe"] == PARADA, "_min"].sum()),
                 "minutos_setup": _minutos(t.loc[t["classe"] == SETUP, "_min"].sum()),
                 "ops": int(linhas["op"].nunique())},
        "maiores_paradas": [{"tipo": str(n), "minutos": _minutos(v)} for n, v in paradas.items()],
        "maquinas": itens,
    }


def _com_etapas(indice, resposta):
    """Setor e unidade de cada máquina e o dia por etapa (R1 da evolução estratégica): a produção de hoje da tela
    vinha somando folhas com cartuchos; agora `kpis.por_etapa` traz cada etapa na sua unidade, com a mesma conta das
    outras telas (unidades.por_etapa sobre as máquinas da resposta). O total antigo continua em kpis.producao (a
    soma das etapas = ele), mas a tela não o mostra como "a fábrica"."""
    if indice is None or not resposta.get("maquinas"):
        return resposta
    mapa = setores.de_indice(indice)["mapa"]
    das_maquinas = unidades.das_maquinas(indice)
    for m in resposta["maquinas"]:
        m["setor"] = mapa.get(m["maquina"])
        m["unidade"] = das_maquinas.get(m["maquina"])
    tabela = pd.DataFrame({"maquina": [m["maquina"] for m in resposta["maquinas"]],
                           "_producao": [m["producao"] or 0 for m in resposta["maquinas"]],
                           "_perda": [m["perda"] or 0 for m in resposta["maquinas"]]})
    tabela = tabela[(tabela["_producao"] > 0) | (tabela["_perda"] > 0)]
    resposta["kpis"]["por_etapa"] = unidades.por_etapa(indice, tabela)
    return resposta


# ------------------------------------------------------------------ com cache

def _ler_do_banco(agora, pronto):
    """Linha separada: lê o banco e guarda no cache. O pedido que a disparou não fica preso a ela."""
    try:
        lido = _do_banco(agora)
        with _trava:
            _cache.update(dados=("banco", lido, agora), quando=time.time(), erro=None)
    except Exception as exc:   # banco fora do ar ou lento demais: a tela avisa, sem derrubar nada
        with _trava:
            _cache.update(erro=str(exc), quando=time.time())
    finally:
        with _trava:
            if _cache["lendo"] is pronto:     # limpar_cache() no meio da leitura pode já ter começado outra
                _cache["lendo"] = None
        pronto.set()


def agora_na_fabrica(indice, planta="", agora=None):
    """A resposta da tela. Ao vivo (banco): uma consulta a cada `sistema.turno_minutos_cache` minutos, no máximo.

    A consulta roda em segundo plano (uma de cada vez) e o pedido espera por ela no máximo config.TURNO_ESPERA_SEG:
    com o banco lento, quem abre a tela recebe a leitura anterior (ou {"carregando"}, e a tela tenta de novo), em
    vez de ficar pendurado (2026-10-16: a view levou mais de 4 min e os pedidos presos travaram o navegador)."""
    agora = agora or datetime.now().replace(microsecond=0)
    with _trava:
        # Leitura que falhou também espera o prazo antes da próxima: tentar de novo na hora só empilhava consultas
        # no banco lento (2026-11-11: a view do sistema de produção levava de 4 a 12 min e falhava, uma atrás da outra).
        vencido = time.time() - _cache["quando"] > regras.valor("sistema.turno_minutos_cache") * 60
        if vencido and _cache["lendo"] is None:
            _cache["lendo"] = threading.Event()
            threading.Thread(target=_ler_do_banco, args=(agora, _cache["lendo"]), name="turno-banco", daemon=True).start()
        lendo = _cache["lendo"] if vencido else None
    if lendo is not None:
        lendo.wait(config.TURNO_ESPERA_SEG)
    with _trava:
        sem_leitura = _cache["dados"] is None
        lendo_ainda, erro_lido = _cache["lendo"] is not None, _cache["erro"]
    if sem_leitura:
        if indice is None:
            return {"carregando": True, "ao_vivo": True, "erro": LENDO} if lendo_ainda else {"erro": erro_lido or LENDO, "ao_vivo": True}
        # Ainda sem leitura ao vivo: os dados da última carga, com o aviso (a tela não fica em branco esperando o banco).
        linhas, trechos, dia, fim = _do_indice(indice)
        resposta = _com_etapas(indice, montar(linhas, trechos, dia, fim, ao_vivo=False, planta=planta))
        resposta["aviso"] = (SEM_AO_VIVO_LENDO if lendo_ainda or not erro_lido
                             else SEM_AO_VIVO_FALHOU.format(min=regras.valor("sistema.turno_minutos_cache"), erro=erro_lido))
        return resposta
    with _trava:
        origem, lido, lido_em = _cache["dados"]
        erro = _cache["erro"]
        # Ao vivo, a tela só muda quando o banco é lido de novo: as TVs (cada uma pede a cada 2 min) recebem
        # a mesma resposta pronta até a próxima leitura, em vez de recalcular tudo.
        chave = (planta, _cache["quando"], erro) if lido is not None else None
        pronta = _respostas.get(chave) if chave else None
    if pronta is not None:
        return dict(pronta)
    if lido is None:
        linhas, trechos, dia, fim = _do_indice(indice)
        resposta = _com_etapas(indice, montar(linhas, trechos, dia, fim, ao_vivo=False, planta=planta))
    else:
        linhas, trechos = lido
        resposta = _com_etapas(indice, montar(linhas, trechos, dia_de_producao(lido_em), lido_em, ao_vivo=True, planta=planta))
        resposta["lido_em"] = lido_em.isoformat(timespec="minutes")   # quando a consulta ao sistema de produção foi feita
        # Validade da consulta guardada (compartilhada por todas as telas). NÃO é o horário da próxima leitura:
        # depois desse prazo, a próxima tela que pedir dispara outra consulta (e o banco pode demorar).
        resposta["cache_valido_min"] = regras.valor("sistema.turno_minutos_cache")
        resposta["proxima_leitura_min"] = resposta["cache_valido_min"]   # nome antigo, mantido para quem já lê
    if erro:
        resposta["aviso"] = f"A última leitura do banco falhou; mostrando a anterior. Detalhe: {erro}"
    if chave:
        with _trava:
            if len(_respostas) > 20:
                _respostas.clear()
            _respostas[chave] = dict(resposta)
    return resposta


def limpar_cache():
    with _trava:
        _cache.update(quando=0.0, dados=None, erro=None, lendo=None)
        _respostas.clear()
