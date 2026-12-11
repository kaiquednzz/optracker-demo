"""OEE (tela "OEE"): as duas planilhas de OEE enviadas por e-mail, com os mesmos números, calculadas pelo sistema.

Design em docs/superpowers/specs/2026-10-21-oee-design.md (o que é cada coluna, conferências e o que foi corrigido);
setores, máquinas, Standard e metas em oee_cadastro.py. Duas bases, uma por planilha, cada uma com as regras dela:

- Base Produção (fonte "oee_producao"): linha = máquina × turma, dia = dia de produção da view. Horas tripuladas = todas − fora
  de turno; carga = tripuladas − Parada Planejada I − ociosidade (classificação do Produção; chefia, 2026-11-23); improdutivo = todas − (planejada + fora de turno + ociosidade +
  setup + produtivo); Disponibilidade = produtivo ÷ carga; real = (GoodPieces + Scrap) ÷ horas produtivas;
  Performance = real ÷ Standard; Qualidade = GoodPieces ÷ (GoodPieces + Scrap).
- Base Apontamentos (fonte "oee_apontamentos"): linha = máquina × turno. As horas dos códigos fora do OEE não entram (vão para o
  total do fechamento de custos); classes pelo classificacao3; real = (quantidade + virando) ÷ horas produtivas (na
  colagem, metros ÷ minutos produtivos, em m/min); Qualidade = 1 − (acerto + virando) ÷ (quantidade + acerto + virando).
- OEE = Disponibilidade × Performance × Qualidade. Totais (máquina, setor): soma das horas e das peças; Performance =
  Σ horas padrão ÷ Σ horas produtivas (horas padrão = produção ÷ Standard da máquina): nada de média de velocidades.

As tabelas lidas (indice.oee_producao/oee_apontamentos) viram, na carga, as somas por máquina × linha × dia (e por código, para a
estratificação) e saem da memória (dados._liberar_lidas).
"""
import copy
import dataclasses
from dataclasses import dataclass, field
from datetime import timedelta
from types import MappingProxyType

import numpy as np
import pandas as pd

from backend.registro import log
from backend.services import oee_cadastro as cad, regras as regras_editaveis
from backend.services.analises import ErroAnalise, chave_da_planta, maquinas_do_filtro, periodo_anterior, resolver_periodo
from backend.services.maquinas import obter_nome_producao, planta_da_maquina
from backend.services.perdas import MESES, inicio_do_grupo
from backend.utils.vigente import Vigente

SEM_LINHA = "Sem turma"
ROTULOS_LINHA = {"turma": ("A", "B", "C", "D"), "turno": ("1", "2", "3")}
LIMITE_ESTRATIFICACAO = 25
# Somas guardadas por máquina × linha × dia.
SOMAS_PRODUCAO = ("horas", "h_fora", "h_plan", "h_ocio", "h_setup", "h_prod", "setups", "vel_soma", "vel_n", "goodpieces", "scrap")
SOMAS_APONTAMENTOS = ("horas", "h_fora_oee", "h_plan", "h_prod", "h_setup", "h_improd", "h_ocio", "h_info", "setups", "qtd",
                 "acerto", "virando", "qtd_vel", "qtd_param", "metros")


class OeeIndisponivel(LookupError):
    """A base não foi lida (a mensagem diz por quê)."""


@dataclass
class Base:
    modelo: cad.Modelo
    linhas: pd.DataFrame                  # máquina × linha (turma/turno) × dia: as somas
    codigos: pd.DataFrame                 # máquina × dia × código: horas que não produzem (estratificação)
    desde: object = None                  # primeiro e último dia lidos
    ate: object = None
    fora_do_cadastro: list = field(default_factory=list)   # máquinas da base que o cadastro não tem
    regras: dict = field(default_factory=dict)             # as regras de código/grupo/máquinas com que a carga montou a base


# ------------------------------------------------------------------ preparo (na carga)

def _texto(serie):
    return serie.fillna("").astype(str).str.strip()


def _numero(serie):
    return pd.to_numeric(serie.astype(float) if serie.dtype == object else serie, errors="coerce").fillna(0.0)


def _dia(serie):
    return pd.to_datetime(serie, errors="coerce").dt.normalize()


def _rotulo_turno(serie):
    """1, 1.0, "1" -> "1"; vazio -> SEM_LINHA."""
    texto = _texto(serie).str.replace(r"\.0+$", "", regex=True)
    return texto.where(texto != "", SEM_LINHA)


def _turma(serie):
    """Turma da linha: "EA", "EB", "EC", "ED" contam como A, B, C, D (decisão do usuário, 2026-10-21: "deve mesclar
    todas: EA = A, EB = B"); vazio -> SEM_LINHA."""
    texto = _texto(serie).str.upper().str.replace(r"^E([A-D])$", r"\1", regex=True)
    return texto.where(texto != "", SEM_LINHA)


def _fora_do_cadastro(maquinas, cadastro):
    return sorted(m for m in maquinas.unique() if m and m not in cadastro)


# Regras do OEE que valem na PRÓXIMA carga (máquinas de cada base, códigos e grupos): lidas UMA vez, no começo de cada
# carga (dados._regras_da_carga), como os pares de máquinas. Uma regra salva no meio da carga vale na seguinte. Só a
# carga usa a foto (as bases são montadas nela): fora de uma carga, modelo_da_carga e os preparos leem a regra de agora
# (o que a próxima carga vai usar), por isso a foto não é publicada. O Standard e as metas não entram aqui: valem na
# hora (_com_metas_de_agora).
REGRAS_DA_CARGA = ("oee.maquinas_producao", "oee.maquinas_apontamentos", "oee.grupo_do_codigo", "oee.grupo_da_classificacao",
                   "oee.codigos_fora_do_oee", "oee.codigo_qtd_setup", "oee.codigo_sem_virando",
                   "oee.codigos_fora_da_carga")
_vigente = Vigente(None)    # nunca publicado: None = fora de uma carga, vale a regra de agora


def regras_da_carga():
    """A foto das regras de próxima carga do OEE (não publica)."""
    return MappingProxyType({id_: regras_editaveis.valor(id_) for id_ in REGRAS_DA_CARGA})


def aplicar_regras():
    try:
        return regras_da_carga()
    except Exception as exc:   # noqa: BLE001 - a carga nunca cai por causa das regras
        log.warning("OEE: não foi possível ler as regras (%s). Valem as de cada leitura.", exc)
        return None


def usando(foto):
    return _vigente.usando(foto)


def _regra(id_):
    """O valor da regra na foto da carga (cópia), ou o de agora sem foto."""
    foto = _vigente.atual()
    if foto is not None and id_ in foto:
        return copy.deepcopy(foto[id_])
    return regras_editaveis.valor(id_)


def _tabelas_das_regras():
    """O Standard e as metas que valem agora (regras `oee.producao` e `oee.apontamentos`)."""
    return {"producao": regras_editaveis.valor("oee.producao"), "apontamentos": regras_editaveis.valor("oee.apontamentos")}


def modelo_da_carga(chave):
    """O modelo da base com as máquinas que as regras põem nela. Lido na CARGA (o preparo filtra a tabela lida, que sai
    da memória depois): mudar a lista de máquinas vale na próxima atualização dos dados. O Standard e as metas daqui
    também valem na carga, mas a tela os reaplica a cada cálculo (`_com_metas_de_agora`)."""
    return cad.montar_modelo(chave, _regra(f"oee.maquinas_{chave}"), _tabelas_das_regras())


def _com_metas_de_agora(base):
    return dataclasses.replace(base, modelo=cad.reaplicar(base.modelo, _tabelas_das_regras()))


def preparar_producao(tabela):
    """Tabela da consulta OEE_PRODUCAO (padronizada) -> Base. Função pura (lê as regras de agora)."""
    modelo = modelo_da_carga("producao")
    cadastro = cad.maquinas_do_modelo(modelo)
    grupo_do_codigo = _regra("oee.grupo_do_codigo")
    fora_da_carga = list(_regra("oee.codigos_fora_da_carga"))
    t = tabela.copy()
    t["maquina"] = _texto(t["maquina"]).str.upper()
    fora = _fora_do_cadastro(t["maquina"], cadastro)
    t = t[t["maquina"].isin(cadastro)]
    tipo = _texto(t["tipo"]).str.upper()
    nome_grupo = _texto(t["grupo"]).str.upper()
    grupo = pd.Series(np.where(nome_grupo.isin(["", cad.GRUPO_GENERICO]), tipo,
                               nome_grupo.map(lambda g: cad.CODIGO_DO_GRUPO.get(g, g))), index=t.index)
    if grupo_do_codigo:
        trocar = tipo.map({k.upper(): v for k, v in grupo_do_codigo.items()})
        grupo = trocar.fillna(grupo)
    horas = _numero(t["horas"])
    status = tipo != ""
    classificacao = _texto(t["classificacao"]).str.casefold()
    produtivo = status & (classificacao == cad.CLASSIFICACAO_PRODUTIVA.casefold())
    m_fora = (grupo == cad.GRUPO_FORA_DE_TURNO) | (classificacao == cad.CLASSIFICACAO_FORA_DE_TURNO.casefold())
    m_plan = (grupo == cad.GRUPO_PARADA_PLANEJADA) | (classificacao == cad.CLASSIFICACAO_PLANEJADA_I.casefold())
    m_ocio = tipo.isin({c.upper() for c in fora_da_carga})
    m_setup = grupo == cad.GRUPO_SETUP
    # Cada hora numa categoria só, na ordem da estratificação abaixo: um grupo forçado (PRODUCAO -> SETUP) contava a
    # hora em setup E em produção, e o improdutivo ficava negativo (auditoria de 2026-11-10). Sem regra não há sobreposição.
    m_plan = m_plan & ~m_fora
    m_ocio = m_ocio & ~(m_fora | m_plan)
    m_setup = m_setup & ~(m_fora | m_plan | m_ocio)
    produtivo = produtivo & ~(m_fora | m_plan | m_ocio | m_setup)
    base = pd.DataFrame({
        "maquina": t["maquina"], "linha": _turma(t["turma"]), "_dia": _dia(t["data"]),
        "horas": horas, "h_fora": horas.where(m_fora, 0.0), "h_plan": horas.where(m_plan, 0.0),
        "h_ocio": horas.where(m_ocio, 0.0), "h_setup": horas.where(m_setup, 0.0), "h_prod": horas.where(produtivo, 0.0),
        "setups": _numero(t["linhas"]).where(tipo == cad.CODIGO_SETUP, 0.0),
        "vel_soma": _numero(t["velocidade_soma"]), "vel_n": _numero(t["velocidade_n"]),
        "goodpieces": _numero(t["goodpieces"]), "scrap": _numero(t["scrap"]),
    })
    base = base[base["_dia"].notna()]
    linhas = base.groupby(["maquina", "linha", "_dia"], sort=False)[list(SOMAS_PRODUCAO)].sum().reset_index()

    # Estratificação: as horas que não produzem, por código (a categoria é a da conta acima, na mesma ordem).
    categoria = np.select([m_fora, m_plan, m_ocio, m_setup, produtivo, status],
                          ["", "Parada planejada", "Ociosidade", "Setup", "", "Improdutivo"], default="")
    cod = pd.DataFrame({"maquina": t["maquina"], "_dia": _dia(t["data"]), "codigo": tipo, "grupo": grupo,
                        "categoria": categoria, "horas": horas})
    cod = cod[(cod["categoria"] != "") & (cod["horas"] > 0) & cod["_dia"].notna()]
    codigos = cod.groupby(["maquina", "_dia", "codigo", "grupo", "categoria"], sort=False)["horas"].sum().reset_index()
    dias = linhas["_dia"]
    return Base(modelo, linhas, codigos, dias.min() if len(dias) else None, dias.max() if len(dias) else None, fora,
                {"grupo_do_codigo": dict(grupo_do_codigo), "codigos_fora_da_carga": fora_da_carga})


def _codigo_curto(serie):
    """"0044" e 44 são o mesmo código para a planilha (o SUMIFS compara número com número): sem os zeros à esquerda."""
    return _texto(serie).str.upper().str.lstrip("0")


def preparar_apontamentos(tabela):
    """Tabela da consulta OEE_APONTAMENTOS (padronizada) -> Base. Função pura (lê as regras de agora)."""
    modelo = modelo_da_carga("apontamentos")
    cadastro = cad.maquinas_do_modelo(modelo)
    fora_do_oee_cod = list(_regra("oee.codigos_fora_do_oee"))
    codigo_qtd_setup = _regra("oee.codigo_qtd_setup")
    codigo_sem_virando = _regra("oee.codigo_sem_virando")
    grupo_da_classificacao = _regra("oee.grupo_da_classificacao")
    t = tabela.copy()
    t["maquina"] = _texto(t["maquina"]).str.upper()
    fora = _fora_do_cadastro(t["maquina"], cadastro)
    t = t[t["maquina"].isin(cadastro)]
    codigo = _codigo_curto(t["codigo"])
    fora_do_oee = codigo.isin({c.upper().lstrip("0") for c in fora_do_oee_cod})
    classe = _texto(t["classe"]).str.casefold().map(cad.CLASSES_APONTAMENTOS).fillna("informativo")
    classe = classe.where(~fora_do_oee, "fora_do_oee")   # fora do OEE: em nenhuma classe (Corrigido, ver design)
    horas = _numero(t["horas"])
    virando = _numero(t["virando"])
    base = pd.DataFrame({
        "maquina": t["maquina"], "linha": _rotulo_turno(t["turno"]), "_dia": _dia(t["data"]),
        "horas": horas, "h_fora_oee": horas.where(fora_do_oee, 0.0),
        "h_plan": horas.where(classe == "planejada", 0.0), "h_prod": horas.where(classe == "produtivo", 0.0),
        "h_setup": horas.where(classe == "setup", 0.0), "h_improd": horas.where(classe == "improdutivo", 0.0),
        "h_ocio": horas.where(classe == "ociosidade", 0.0), "h_info": horas.where(classe == "informativo", 0.0),
        "setups": _numero(t["apontamentos"]).where(codigo == codigo_qtd_setup, 0.0),
        "qtd": _numero(t["qtd"]), "acerto": _numero(t["acerto"]),
        "virando": virando.where(codigo != codigo_sem_virando, 0.0),
        "qtd_vel": _numero(t["qtd_com_velocidade"]), "qtd_param": _numero(t["qtd_x_parametro"]),
        "metros": _numero(t["metros"]),
    })
    base = base[base["_dia"].notna()]
    linhas = base.groupby(["maquina", "linha", "_dia"], sort=False)[list(SOMAS_APONTAMENTOS)].sum().reset_index()

    categorias = {"planejada": "Parada planejada", "setup": "Setup", "improdutivo": "Improdutivo",
                  "ociosidade": "Ociosidade", "informativo": "Informativo"}
    classificacao = _texto(t["classificacao"])
    grupo = classificacao.str.casefold().map(grupo_da_classificacao)
    grupo = grupo.where(grupo.notna() & (grupo != "-"), classificacao)
    descricao = _texto(t["descricao"])
    cod = pd.DataFrame({"maquina": t["maquina"], "_dia": _dia(t["data"]),
                        "codigo": (codigo.str.zfill(4).where(codigo.str.isdigit(), _texto(t["codigo"]).str.upper())
                                   + " " + descricao).str.strip(),
                        "grupo": grupo, "categoria": classe.map(categorias).fillna(""), "horas": horas})
    cod = cod[(cod["categoria"] != "") & (cod["horas"] > 0) & cod["_dia"].notna()]
    codigos = cod.groupby(["maquina", "_dia", "codigo", "grupo", "categoria"], sort=False)["horas"].sum().reset_index()
    dias = linhas["_dia"]
    return Base(modelo, linhas, codigos, dias.min() if len(dias) else None, dias.max() if len(dias) else None, fora,
                {"codigos_fora_do_oee": fora_do_oee_cod, "codigo_qtd_setup": codigo_qtd_setup,
                 "codigo_sem_virando": codigo_sem_virando})


def _montar_base(indice, chave):
    preparar_base = preparar_producao if chave == "producao" else preparar_apontamentos
    fonte = cad.MODELOS[chave].fonte
    tabela = getattr(indice, fonte, None)
    if tabela is None:
        return OeeIndisponivel(getattr(indice, f"erro_{fonte}", None) or "Os dados desta base não foram lidos.")
    return preparar_base(tabela)


def _bases(indice):
    if "oee" not in indice.derivados:
        # O índice é trocado inteiro a cada recarga: o que é guardado nele nunca fica velho.
        indice.derivados["oee"] = {chave: _montar_base(indice, chave) for chave in ("producao", "apontamentos")}
    return indice.derivados["oee"]


def com_base_atrasada(indice, anteriores, fonte):
    """Uma base chegou depois (dados._com_fonte): refaz SÓ ela e mantém a outra como estava. A tabela lida da outra já
    saiu da memória (dados._liberar_lidas): refazer as duas esvaziava a base que tinha chegado na hora."""
    chave = next(c for c, m in cad.MODELOS.items() if m.fonte == fonte)
    bases = dict(anteriores)
    bases[chave] = _montar_base(indice, chave)
    indice.derivados["oee"] = bases
    return bases


def preparar(indice):
    """Para dados._preparar_telas: monta na carga, não no 1º pedido."""
    return _bases(indice)


def _base(indice, modelo):
    base = _bases(indice)[modelo]
    if isinstance(base, OeeIndisponivel):
        raise base
    return base


# ------------------------------------------------------------------ números de uma linha da tabela

def _div(a, b):
    return float(a) / float(b) if b and b > 0 and pd.notna(a) else None


def _r(valor, casas=4):
    return None if valor is None or pd.isna(valor) else round(float(valor), casas)


def _farol(real, meta, limite, base_apontamentos, menor_melhor=False):
    """bom / atencao / ruim / None. Base Apontamentos (o ☺ 😐 ☹ da planilha): acima da meta = bom, abaixo do limite = ruim,
    entre os dois = atenção. Base Produção (sem limite): na meta ou acima = bom, abaixo = ruim."""
    if real is None:
        return None
    if menor_melhor:
        return None if meta is None else ("bom" if real <= meta else "ruim")
    if base_apontamentos:
        if meta is not None and real > meta:
            return "bom"
        if limite is not None and real < limite:
            return "ruim"
        return "atencao" if meta is not None or limite is not None else None
    return None if meta is None else ("bom" if real >= meta else "ruim")


def _numeros(celulas, modelo, setor_de, metas):
    """Os números de UMA linha da tabela (qualquer conjunto de máquina × linha): `celulas` = as somas por máquina ×
    linha no período; `setor_de` = máquina -> (setor, máquina do cadastro); `metas` = as metas da linha."""
    s = celulas[list(SOMAS_PRODUCAO if modelo.chave == "producao" else SOMAS_APONTAMENTOS)].sum()
    apontamentos = modelo.chave == "apontamentos"
    total = float(s["horas"])
    if apontamentos:
        fora_oee = float(s["h_fora_oee"])
        tripuladas = total - fora_oee
        plan, prod, setup = float(s["h_plan"]), float(s["h_prod"]), float(s["h_setup"])
        improd, ocio, info = float(s["h_improd"]), float(s["h_ocio"]), float(s["h_info"])
        carga = tripuladas - plan
        fora_turno = None
    else:
        fora_turno = float(s["h_fora"])
        tripuladas = total - fora_turno
        plan, prod, setup, ocio = float(s["h_plan"]), float(s["h_prod"]), float(s["h_setup"]), float(s["h_ocio"])
        carga = tripuladas - plan - ocio      # a ociosidade saiu do OEE (chefia, 2026-11-23)
        improd = total - (plan + fora_turno + ocio + setup + prod)
        info, fora_oee = None, None
    setups = int(round(float(s["setups"])))

    # Produção, perdas e velocidade.
    em_metros = sem_perf = False
    padrao = prod_com_std = metros = pecas_com_std = 0.0
    previstos = []
    for linha in celulas.itertuples(index=False):
        setor, maquina = setor_de[linha.maquina]
        if apontamentos:
            pecas_cel = linha.qtd + linha.virando
            if linha.qtd_vel > 0:
                previstos.append((linha.qtd_param / linha.qtd_vel, linha.qtd_vel))
        else:
            pecas_cel = linha.goodpieces + abs(linha.scrap)
            if linha.vel_n > 0:
                previstos.append((linha.vel_soma / linha.vel_n, pecas_cel))
        if setor.sem_performance:
            sem_perf = True
            continue
        if maquina.standard and linha.h_prod > 0:
            if setor.em_metros:
                em_metros = True
                metros += linha.metros
                padrao += linha.metros / (maquina.standard * 60)
            else:
                pecas_com_std += pecas_cel
                padrao += pecas_cel / maquina.standard
            prod_com_std += linha.h_prod
    if apontamentos:
        qtd, virando, acerto = float(s["qtd"]), float(s["virando"]), float(s["acerto"])
        pecas = qtd + virando
        perdas = acerto + virando
        qualidade = 1 - _div(perdas, qtd + perdas) if (qtd + perdas) > 0 else None
        producao = qtd
    else:
        goodpieces = float(s["goodpieces"])
        scrap = float(celulas["scrap"].abs().sum())
        pecas = goodpieces + scrap
        perdas, acerto, virando = scrap, None, None
        qualidade = _div(goodpieces, pecas)
        producao = goodpieces
    peso = sum(p for _, p in previstos)
    previsto = sum(v * p for v, p in previstos) / peso if peso > 0 else None
    real = _div(qtd if apontamentos and em_metros else pecas, prod)
    disponibilidade = _div(prod, carga)
    performance = None if sem_perf else _div(padrao, prod_com_std)
    oee = (disponibilidade * performance * qualidade
           if None not in (disponibilidade, performance, qualidade) else None)
    standard = None
    if not sem_perf and padrao > 0:
        standard = (metros / 60 if em_metros else pecas_com_std) / padrao   # o Standard da linha (pesado pela produção)
    setup_medio = _div(setup * 60, setups) if setups else None
    m = metas
    return {
        "horas": _r(total, 3), "fora_turno": _r(fora_turno, 3), "tripuladas": _r(tripuladas, 3),
        "parada_planejada": _r(plan, 3), "carga": _r(carga, 3), "improdutivo": _r(improd, 3),
        "improdutivo_pct": _r(_div(improd, carga)), "ociosidade": _r(ocio, 3),
        "ociosidade_pct": None if not apontamentos else _r(_div(ocio, carga)), "ociosidade_fora_da_carga": not apontamentos,
        "setup": _r(setup, 3), "setup_pct": _r(_div(setup, carga)), "setups": setups, "setup_medio_min": _r(setup_medio, 1),
        "produtivo": _r(prod, 3), "informativo": _r(info, 3), "fora_oee": _r(fora_oee, 3),
        "total_custos": _r(total, 3) if apontamentos else None,
        "disponibilidade": _r(disponibilidade), "previsto": _r(previsto, 1), "real": _r(real, 1),
        "cumprimento": _r(_div(real, previsto) if real is not None else None),
        "standard": _r(standard, 1), "metros_min": _r(_div(metros, prod * 60), 1) if em_metros else None,
        "performance": _r(performance), "producao": _r(producao, 0), "perdas": _r(perdas, 0),
        "acerto": _r(acerto, 0), "virando": _r(virando, 0), "qualidade": _r(qualidade), "oee": _r(oee),
        "farol": {
            "disponibilidade": _farol(disponibilidade, m.disponibilidade, m.disponibilidade_limite, apontamentos),
            "performance": _farol(performance, m.performance, m.performance_limite, apontamentos),
            "qualidade": _farol(qualidade, m.qualidade, m.qualidade_limite, apontamentos),
            "oee": _farol(oee, m.oee, m.oee_limite, apontamentos),
            "setup": _farol(setup_medio, m.setup_min, None, apontamentos, menor_melhor=True),
        },
    }


def _metas(m):
    return {"setup_min": m.setup_min, "disponibilidade": m.disponibilidade, "disponibilidade_limite": m.disponibilidade_limite,
            "meta_gerencial": m.meta_gerencial, "performance": m.performance, "performance_limite": m.performance_limite,
            "qualidade": m.qualidade, "qualidade_limite": m.qualidade_limite, "oee": m.oee, "oee_limite": m.oee_limite}


# ------------------------------------------------------------------ recorte e tela

def _maquinas_do_recorte(indice, modelo, f):
    """Chaves das máquinas do cadastro que passam nos filtros planta / máquina / setor (os nomes do Produção dos filtros
    valem para a base Apontamentos pelo par de maquinas.py)."""
    planta = chave_da_planta(f.planta) if f.planta else None
    escolhidas = maquinas_do_filtro(indice, f)
    escolhidas = {m.upper() for m in escolhidas} if escolhidas is not None else None
    chaves = []
    for setor in modelo.setores:
        for m in setor.maquinas:
            if planta is not None and planta_da_maquina(m.chave) != planta:
                continue
            if escolhidas is not None and not ({m.chave.upper(), obter_nome_producao(m.chave).upper(), m.nome.upper()}
                                               & escolhidas):
                continue
            chaves.append(m.chave.upper())
    return chaves


def _celulas(base, chaves, inicio, fim):
    """Somas por máquina × linha no período (linhas = as somas por dia)."""
    t = base.linhas[base.linhas["maquina"].isin(chaves)]
    if inicio is not None:
        t = t[(t["_dia"] >= pd.Timestamp(inicio)) & (t["_dia"] <= pd.Timestamp(fim))]
    somas = list(SOMAS_PRODUCAO if base.modelo.chave == "producao" else SOMAS_APONTAMENTOS)
    return t.groupby(["maquina", "linha"], sort=False)[somas].sum().reset_index()


def _linhas_da_tabela(celulas, modelo, setor_de, metas):
    """As linhas de turma/turno (as fixas da planilha, mais "Sem turma" se houver) e o total."""
    rotulos = list(ROTULOS_LINHA[modelo.linha])
    rotulos += sorted(set(celulas["linha"]) - set(rotulos))
    linhas = []
    for rotulo in rotulos:
        c = celulas[celulas["linha"] == rotulo]
        linhas.append({"rotulo": rotulo, "vazia": c.empty, **({} if c.empty else _numeros(c, modelo, setor_de, metas))})
    return linhas, (_numeros(celulas, modelo, setor_de, metas) if len(celulas) else None)


def _tabela(base, chaves, inicio, fim):
    modelo = base.modelo
    setor_de = cad.maquinas_do_modelo(modelo)
    celulas = _celulas(base, chaves, inicio, fim)
    setores = []
    for setor in modelo.setores:
        maquinas = []
        for m in setor.maquinas:
            if m.chave.upper() not in chaves:
                continue
            c = celulas[celulas["maquina"] == m.chave.upper()]
            linhas, total = _linhas_da_tabela(c, modelo, setor_de, m.metas)
            maquinas.append({"chave": m.chave, "nome": m.nome, "planta": planta_da_maquina(m.chave),
                             "standard": m.standard, "metas": _metas(m.metas), "linhas": linhas, "total": total})
        if not maquinas:
            continue
        do_setor = celulas[celulas["maquina"].isin({x["chave"].upper() for x in maquinas})]
        linhas, total = _linhas_da_tabela(do_setor, modelo, setor_de, setor.metas)
        setores.append({"nome": setor.nome, "standard": setor.standard, "sem_performance": setor.sem_performance,
                        "em_metros": setor.em_metros, "metas": _metas(setor.metas), "linhas": linhas, "total": total,
                        "maquinas": maquinas})
    return setores


def _anterior(base, chaves, inicio, fim):
    """OEE de cada setor no período anterior de mesmo tamanho (para a seta dos cartões)."""
    if periodo_anterior(inicio, fim) is None or base.desde is None:
        return {}
    ant_ini, ant_fim = periodo_anterior(inicio, fim)
    if pd.Timestamp(ant_ini) < base.desde:      # o período anterior inteiro tem de estar na base (R9)
        return {}
    resultado = {}
    for s in _tabela(base, chaves, ant_ini, ant_fim):
        t = s["total"] or {}
        resultado[s["nome"]] = {k: t.get(k) for k in ("oee", "disponibilidade", "performance", "qualidade")}
    return {"inicio": ant_ini.isoformat(), "fim": ant_fim.isoformat(), "setores": resultado}


def _tendencia(base, chaves, inicio, fim):
    """OEE de cada setor por dia (até 62 dias) ou por semana."""
    modelo = base.modelo
    setor_de = cad.maquinas_do_modelo(modelo)
    t = base.linhas[base.linhas["maquina"].isin(chaves)]
    if inicio is not None:
        t = t[(t["_dia"] >= pd.Timestamp(inicio)) & (t["_dia"] <= pd.Timestamp(fim))]
    if t.empty:
        return {"agrupar": "dia", "pontos": [], "setores": []}
    ini = pd.Timestamp(inicio) if inicio is not None else t["_dia"].min()
    fim_ = pd.Timestamp(fim) if fim is not None else t["_dia"].max()
    agrupar = "dia" if (fim_ - ini).days + 1 <= 62 else "semana"
    t = t.assign(_grupo=inicio_do_grupo(t["_dia"], agrupar))
    t = t.assign(_setor=t["maquina"].map(lambda m: setor_de[m][0].nome))
    somas = list(SOMAS_PRODUCAO if modelo.chave == "producao" else SOMAS_APONTAMENTOS)
    nomes = [s.nome for s in modelo.setores if s.nome in set(t["_setor"])]
    metas = {s.nome: s.metas for s in modelo.setores}
    pontos = []
    for grupo, g in t.groupby("_grupo", sort=True):
        valores = {}
        for nome, gs in g.groupby("_setor", sort=False):
            cel = gs.groupby(["maquina", "linha"], sort=False)[somas].sum().reset_index()
            n = _numeros(cel, modelo, setor_de, metas[nome])
            valores[nome] = {k: n[k] for k in ("oee", "disponibilidade", "performance", "qualidade", "carga")}
        fim_grupo = grupo if agrupar == "dia" else grupo + timedelta(days=6)
        pontos.append({"inicio": max(grupo, ini).date().isoformat(), "fim": min(fim_grupo, fim_).date().isoformat(),
                       "rotulo": grupo.strftime("%d/%m"), "setores": valores})
    return {"agrupar": agrupar, "pontos": pontos, "setores": nomes}


def _estratificacao(base, chaves, inicio, fim, carga_total):
    """As horas que não produzem, por código (setup, paradas planejadas, improdutivo, ociosidade...), com as máquinas
    em que mais pesaram: o que as abas "Impr" e "Estr" da planilha mostravam (aqui com todos os códigos)."""
    c = base.codigos[base.codigos["maquina"].isin(chaves)]
    if inicio is not None:
        c = c[(c["_dia"] >= pd.Timestamp(inicio)) & (c["_dia"] <= pd.Timestamp(fim))]
    if c.empty:
        return {"total": 0, "horas": 0, "itens": [], "categorias": []}
    nomes = {m.chave.upper(): m.nome for s in base.modelo.setores for m in s.maquinas}
    por = c.groupby(["codigo", "grupo", "categoria"], sort=False)["horas"].sum().sort_values(ascending=False)
    maq = c.groupby(["codigo", "maquina"], sort=False)["horas"].sum()
    itens = []
    for (codigo, grupo, categoria), horas in por.head(LIMITE_ESTRATIFICACAO).items():
        m = maq.loc[codigo].sort_values(ascending=False).head(5)
        itens.append({"codigo": codigo, "grupo": grupo or None, "categoria": categoria, "horas": _r(horas, 2),
                      "pct_carga": _r(_div(horas, carga_total)),
                      "maquinas": [{"nome": nomes.get(k, k), "horas": _r(v, 2)} for k, v in m.items()]})
    categorias = c.groupby("categoria")["horas"].sum().sort_values(ascending=False)
    return {"total": int(len(por)), "horas": _r(float(c["horas"].sum()), 2), "itens": itens,
            "categorias": [{"nome": k, "horas": _r(v, 2)} for k, v in categorias.items()]}


def _modelos_disponiveis(indice):
    bases = _bases(indice)
    return [{"chave": k, "nome": m.nome, "planilha": m.planilha, "linha": m.linha,
             "indisponivel": str(bases[k]) if isinstance(bases[k], OeeIndisponivel) else None}
            for k, m in cad.MODELOS.items()]


def analise(indice, f, modelo="producao"):
    """Tudo o que a tela "OEE" mostra para uma base, com os filtros das telas de análise (período, planta, máquina,
    setor)."""
    if modelo not in cad.MODELOS:
        raise ErroAnalise("Base inválida. Use producao ou apontamentos.")
    comum = {"modelo": modelo, "modelos": _modelos_disponiveis(indice)}
    try:
        base = _base(indice, modelo)
    except OeeIndisponivel as exc:
        return {**comum, "regras": regras(), "indisponivel": str(exc)}
    base = _com_metas_de_agora(base)     # Standard e metas: o que está salvo vale na hora, sem nova carga
    comum["regras"] = regras(base)
    inicio, fim = resolver_periodo(indice, f)
    chaves = _maquinas_do_recorte(indice, base.modelo, f)
    setores = _tabela(base, chaves, inicio, fim)
    carga = sum((s["total"] or {}).get("carga") or 0 for s in setores)
    anterior = _anterior(base, chaves, inicio, fim)
    return {
        **comum,
        "nome": base.modelo.nome, "planilha": base.modelo.planilha, "linha": base.modelo.linha,
        "periodo": {"inicio": inicio.isoformat() if inicio else None, "fim": fim.isoformat() if fim else None},
        "desde": base.desde.date().isoformat() if base.desde is not None else None,
        "ate": base.ate.date().isoformat() if base.ate is not None else None,
        "setores": setores,
        "anterior": anterior,
        # A linha do período da tela (o mesmo formato das outras telas de análise).
        "kpis": {"anterior": {"inicio": anterior["inicio"], "fim": anterior["fim"]} if anterior else None},
        "tendencia": _tendencia(base, chaves, inicio, fim),
        "estratificacao": _estratificacao(base, chaves, inicio, fim, carga),
        "fora_do_cadastro": base.fora_do_cadastro[:50],
    }


def regras(base=None):
    """Os números que a tela e o FAQ explicam. Os de código e grupo são os que a carga usou (`base.regras`): salvar
    outro valor só vale na próxima atualização dos dados, e a tela não pode explicar uma conta que não é a dos números."""
    usadas = base.regras if base is not None else {}
    v = regras_editaveis.valor
    return {"codigos_fora_do_oee": list(usadas.get("codigos_fora_do_oee", v("oee.codigos_fora_do_oee"))),
            "codigo_qtd_setup": usadas.get("codigo_qtd_setup", v("oee.codigo_qtd_setup")),
            "codigo_sem_virando": usadas.get("codigo_sem_virando", v("oee.codigo_sem_virando")),
            "grupo_do_codigo": dict(usadas.get("grupo_do_codigo", v("oee.grupo_do_codigo"))),
            "codigos_fora_da_carga": list(usadas.get("codigos_fora_da_carga", v("oee.codigos_fora_da_carga"))),
            "fator_parametro": "arredondar(RunSpeed × 1,167) ÷ 1,1"}
