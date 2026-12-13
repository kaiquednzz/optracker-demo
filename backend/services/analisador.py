"""Regras de negócio: consultas sobre o índice (busca, sugestões, detalhe da OP, dashboard).

Regras do projeto (vindas das bases reais):
- Dados Tráfego.qtdtotal  = quantidade SOLICITADA da OP (não é o planejado por máquina; pode estar em outra unidade).
- Base Produção.QtdPlanejada   = planejado POR MÁQUINA.
- Peças boas = QtdeProduzida do sistema de produção + linhas Scrap (negativas), por máquina.
- Situação da OP = pelo CPA × solicitada ± config.MARGEM_ACEITAVEL (3%, fixa; ver indice.classificar_cpa).
  Por máquina (peças boas × planejado) é só informação.
- SQL Apontamentos.QtdProduzida somada por OP + máquina = quantidade APONTADA, usada SÓ como conferência.
  Na interface, o Apontamentos é sempre chamado de "apontamento" / "quantidade apontada".
- Perda = linhas do sistema de produção com DescDet "Scrap" (sempre exibida positiva).
- Status da OP = o do ERP (Aberta/Encerrada/Cancelada): é o dado concreto que a tela usa para filtrar e
  contar. A situação pelo CPA (margem de referência) continua calculada, mas é só uma nota na página da OP.
Não existe prazo/atraso neste projeto.
"""
import csv
import io

import numpy as np
import pandas as pd

from backend import config
from backend.services.dados import obter_indice
from backend.services.maquinas import (cadastro, obter_nome_apontamentos, obter_nome_producao, planta_da_maquina, planta_do_filtro,
                                       so_no_apontamentos, tem_mapeamento)
from backend.services import atendimento, configuracao, materiais, regras, setores, unidades
from backend.services.indice import (FILTRO_STATUS, OP_ABERTA, OP_CANCELADA, OP_ENCERRADA, STATUS_DENTRO,
                                     STATUS_EXCEDIDA, STATUS_PENDENTE, STATUS_QUEBRA, STATUS_SEM_PLANEJAMENTO,
                                     _texto_limpo, contar_status, mascara_status, scrap_sem_motivo)
from backend.utils.texto import normalizar_texto, termos_da_busca

ROTULOS_SITUACAO = {STATUS_EXCEDIDA: "Excedida", STATUS_QUEBRA: "Quebra", STATUS_DENTRO: "Dentro da margem",
                    STATUS_PENDENTE: "Pendente", STATUS_SEM_PLANEJAMENTO: "Sem planejamento"}
ROTULOS_STATUS_OP = {OP_ABERTA: "Aberta", OP_ENCERRADA: "Encerrada", OP_CANCELADA: "Cancelada"}
# Valor do filtro na URL -> situação da OP. "sem_planejamento" = links antigos (antes do CPA).
_FILTRO_SITUACAO = {"excedidas": STATUS_EXCEDIDA, "quebras": STATUS_QUEBRA, "dentro": STATUS_DENTRO,
                    "pendentes": STATUS_PENDENTE, "sem_planejamento": STATUS_PENDENTE}


# ------------------------------------------------------------------ conversões seguras p/ JSON

def _vazio(valor):
    if valor is None:
        return True
    try:
        return bool(pd.isna(valor))
    except (TypeError, ValueError):
        return False


def _texto(valor):
    return config.SEM_VALOR if _vazio(valor) else (str(valor).strip() or config.SEM_VALOR)


def _inteiro(valor):
    return 0 if _vazio(valor) else int(round(float(valor)))


def _ficha(resumo):
    """Quantidades da ficha de produção (view do Tráfego): a produzir, folhas, por folha, formato e gramatura.
    None sem a quantidade a produzir. Por folha só quando a conta fecha exata (a produzir = folhas × N)."""
    a_produzir, folhas = _inteiro_ou_none(resumo.get("qtd_a_produzir")), _inteiro_ou_none(resumo.get("folhas_planejadas"))
    if not a_produzir:
        return None
    por_folha = round(a_produzir / folhas) if folhas else None
    gramatura = _inteiro_ou_none(resumo.get("gramatura"))
    return {"a_produzir": a_produzir, "folhas": folhas or None,
            "por_folha": por_folha if por_folha and por_folha * folhas == a_produzir else None,
            "formato": _ou_none(resumo.get("formato")), "gramatura": gramatura or None}


def _inteiro_ou_none(valor):
    return None if _vazio(valor) else int(round(float(valor)))


def _decimal(valor, casas=2):
    return None if _vazio(valor) else round(float(valor), casas)


def _data(valor):
    if _vazio(valor):
        return None
    try:
        if valor.hour == 0 and valor.minute == 0:
            return valor.strftime("%d/%m/%Y")
        return valor.strftime("%d/%m/%Y %H:%M")
    except AttributeError:
        return _texto(valor)


def _dia(valor):
    """Só a data (dd/mm/aaaa), sem hora; None se vazio."""
    if _vazio(valor):
        return None
    try:
        return valor.strftime("%d/%m/%Y")
    except AttributeError:
        return _texto(valor)


def _ou_none(valor):
    return None if _vazio(valor) else str(valor)


def _margem_da_op(resumo=None):
    """A margem de referência (a mesma para todas as OPs, config.MARGEM_ACEITAVEL), para mais e para menos."""
    valor = config.MARGEM_ACEITAVEL
    return {"acima": valor, "abaixo": valor, "texto": configuracao.texto_margens(valor, valor)}


def _milhar(valor):
    """13365 -> "13.365" (padrão brasileiro, para textos montados no servidor)."""
    return f"{int(round(valor)):,}".replace(",", ".")


def _pct_texto(valor):
    """7.83 -> "7,8%"."""
    return f"{valor:.1f}".replace(".", ",") + "%"


# ------------------------------------------------------------------ resumo de OP (listas)

def _resumo_op(r):
    """Linha de uma lista de OPs (busca, dashboard). `r` é uma linha de indice.ops."""
    maquinas = list(r.maquinas)
    return {
        "numero": r.op,
        "cliente": _ou_none(r.cliente),
        "produto": _ou_none(r.produto),
        "faca": _ou_none(r.faca),
        "plantas": list(r.plantas),
        "planta": _ou_none(r.planta),
        "maquinas": maquinas[:6],
        "maquinas_extras": max(len(maquinas) - 6, 0),
        "qtd_solicitada": _inteiro(r.qtd_solicitada),
        "quantidade_apontada": _inteiro(r.qtd_apontada),
        "producao_producao": _inteiro(r.producao_producao),
        "perda_total": _inteiro(r.perda_total),
        "pecas_boas": max(_inteiro(r.pecas_boas), 0),
        "perda_pct": _decimal(r.perda_pct, 1),
        "n_quebras": int(r.n_quebras),
        "situacao": r.situacao,
        "status_op": _status_op(r)["codigo"],
        "quantidade_entregue": None if _vazio(r.qtd_entregue) else _inteiro(r.qtd_entregue),
        "n_maquinas": int(r.n_maquinas),
        "n_excedidas": int(r.n_excedidas),
        "pior_percentual": _decimal(r.pior_percentual),
        "excedida": bool(r.n_excedidas > 0),
        "divergencia": bool(r.divergencia),
        "ultima_atividade": _data(r.ultima_data),
        "ultima_producao": _dia(r.ultima_producao),
    }


# ------------------------------------------------------------------ busca

def _planta(valor):
    """Valor do filtro planta= -> chave da planta, ou None (as duas). Na busca, valor estranho é ignorado,
    como os outros filtros dela."""
    try:
        return planta_do_filtro(valor)
    except ValueError:
        return None


# Filtro de data da lista de OPs: qual data da OP o período olha.
DATAS_DA_OP = {"producao": "produção", "emissao": "emissão", "encerramento": "encerramento"}


def _ops_no_periodo(indice, periodo, periodo_de, periodo_ate, data_tipo):
    """OPs cuja data (produção, emissão ou encerramento) cai no período; None = sem filtro de data.

    O período tem os mesmos nomes das análises (hoje, ontem, 30d, datas...). Produção = a OP tem alguma linha do sistema de produção com
    produção ou perda no período (a mesma regra das análises); emissão e encerramento são as do ERP (só o banco tem).
    """
    from backend.services import analises   # analises importa o índice; aqui só na hora, como as outras telas
    data_tipo = data_tipo or "producao"
    if data_tipo not in DATAS_DA_OP:
        raise analises.ErroAnalise("Data inválida: use producao, emissao ou encerramento.")
    inicio, fim = analises.resolver_periodo(indice, analises.Filtros(periodo=periodo or "tudo", periodo_de=periodo_de,
                                                                     periodo_ate=periodo_ate))
    if inicio is None:
        return None
    inicio, fim = pd.Timestamp(inicio), pd.Timestamp(fim)
    if data_tipo == "producao":
        producao = analises.preparar_producao(indice)
        dias = producao["_dia"]
        no_periodo = (dias >= inicio) & (dias <= fim) & ((producao["_producao"] > 0) | (producao["_perda"] > 0))
        return set(producao.loc[no_periodo, "op"])
    coluna = "dt_emissao" if data_tipo == "emissao" else "dt_encerramento"
    if coluna not in indice.ops:
        return set()
    dias = pd.to_datetime(indice.ops[coluna], errors="coerce").dt.normalize()
    return set(indice.ops.loc[(dias >= inicio) & (dias <= fim), "op"])


def _tem_data(ops, coluna):
    return coluna in ops and pd.to_datetime(ops[coluna], errors="coerce").notna().any()


def _mascara(indice, q="", maquina="", setor="", cliente="", faca="", situacao="", divergencia=False, perda_min=None, status="",
             planta="", material="", lote="", periodo="", periodo_de="", periodo_ate="", data_tipo=""):
    ops = indice.ops
    mascara = pd.Series(True, index=ops.index)
    no_periodo = _ops_no_periodo(indice, periodo, periodo_de, periodo_ate, data_tipo)
    if no_periodo is not None:
        mascara &= ops["op"].isin(no_periodo)
    planta = _planta(planta)
    if planta:      # a OP inteira, se passou por alguma máquina da planta
        mascara &= ops["op"].isin(indice.ops_por_planta.get(planta, set()))
    for termo in termos_da_busca(q):
        mascara &= ops["busca"].str.contains(termo, regex=False)
    if maquina:
        mascara &= ops["op"].isin(indice.ops_por_maquina.get(maquina, set()))
    if setor:   # a OP inteira, se passou por alguma máquina do setor (Impressoras, Colagem...)
        from backend.services import analises
        mascara &= ops["op"].isin(analises.ops_das_maquinas(indice, analises.Filtros(setor=setor)))
    for termo in termos_da_busca(cliente):
        mascara &= ops["cliente_norm"].str.contains(termo, regex=False)
    for termo in termos_da_busca(faca):
        mascara &= ops["faca_norm"].str.contains(termo, regex=False)
    if situacao in _FILTRO_SITUACAO:
        mascara &= ops["situacao"] == _FILTRO_SITUACAO[situacao]
    elif situacao == "nao_excedidas":          # links antigos guardados no navegador
        mascara &= ops["n_excedidas"] == 0
    if status in FILTRO_STATUS:
        mascara &= mascara_status(ops["status_op"], status)
    if perda_min is not None:
        mascara &= ops["perda_pct"] >= perda_min   # OP sem produção (perda % vazia) fica de fora
    if divergencia:
        mascara &= ops["divergencia"]
    if material or lote:   # arte/consumo do material e quem produziu/consumiu o lote (sem a fonte: nenhuma OP)
        m = materiais.de_indice(indice)
        if material:
            mascara &= ops["op"].isin(materiais.ops_do_material(m, material))
        if lote:
            mascara &= ops["op"].isin(materiais.ops_do_lote(m, lote))
    return mascara


# Ordenar a lista de OPs por qualquer coluna (clique no cabeçalho), nos dois sentidos.
# coluna da tela -> coluna do índice. A situação segue a gravidade: Excedida, Quebra, Dentro, Pendente;
# o status segue a vida da OP: Aberta, Encerrada, Cancelada (sem status no fim).
COLUNAS_ORDENAVEIS = {
    "op": "op_num", "cliente": "cliente", "faca": "faca", "maquinas": "n_maquinas",
    "solicitada": "qtd_solicitada", "producao": "producao_producao", "pecas_boas": "pecas_boas",
    "perda": "perda_total", "perda_pct": "perda_pct", "situacao": "_gravidade", "status": "_ordem_status",
    "recencia": "recencia", "planta": "planta",
}
GRAVIDADE = {STATUS_EXCEDIDA: 0, STATUS_QUEBRA: 1, STATUS_DENTRO: 2, STATUS_PENDENTE: 3}
ORDEM_STATUS = {OP_ABERTA: 0, OP_ENCERRADA: 1, OP_CANCELADA: 2}


def _ordenar_coluna(df, ordem, direcao):
    coluna = COLUNAS_ORDENAVEIS[ordem]
    if coluna == "_gravidade":
        df = df.assign(_gravidade=df["situacao"].map(GRAVIDADE))
    elif coluna == "_ordem_status":
        df = df.assign(_ordem_status=df["status_op"].map(ORDEM_STATUS))
    crescente = direcao == "asc"
    texto = df[coluna].dtype == object
    chave = (lambda s: s.fillna("").astype(str).str.casefold()) if texto else None
    # Vazios sempre no fim, nos dois sentidos (como no Excel); empate: a mais recente primeiro.
    vazios = df[coluna].isna() | (df[coluna].astype(str).str.strip() == "") if texto else df[coluna].isna()
    return (df.assign(_vazio=vazios)
            .sort_values(["_vazio", coluna, "recencia"], ascending=[True, crescente, False], kind="stable",
                         key=lambda s: chave(s) if (chave and s.name == coluna) else s))


def _ordenar(df, q, ordem, direcao=""):
    if ordem in COLUNAS_ORDENAVEIS and direcao in ("asc", "desc"):
        return _ordenar_coluna(df, ordem, direcao)
    if ordem == "op":
        return df.sort_values("op_num", ascending=False, kind="stable")
    if ordem == "excesso":
        # Maior excesso de CPA primeiro (CPA ÷ solicitada); as Excedidas na frente.
        df = df.assign(_exc=df["situacao"] == STATUS_EXCEDIDA)
        return df.sort_values(["_exc", "cpa_pct", "recencia"], ascending=False, kind="stable", na_position="last")
    if ordem == "perda":
        return df.sort_values(["perda_total", "recencia"], ascending=False, kind="stable")
    if ordem == "perda_pct":
        return df.sort_values(["perda_pct", "recencia"], ascending=False, kind="stable", na_position="last")
    # Padrão: se digitou um número de OP, quem casa exato / começa com ele vem primeiro.
    termos = termos_da_busca(q)
    if termos and ordem != "recentes":
        primeiro = termos[0]
        relevancia = np.where(df["op"] == primeiro, 0, np.where(df["op"].str.startswith(primeiro), 1, 2))
        df = df.assign(_rel=relevancia)
        return df.sort_values(["_rel", "recencia", "op_num"], ascending=[True, False, False], kind="stable")
    return df.sort_values(["recencia", "op_num"], ascending=False, kind="stable")


def buscar(q="", maquina="", setor="", cliente="", faca="", situacao="", divergencia=False, perda_min=None, ordem="", direcao="",
           pagina=1, tamanho=None, status="", planta="", material="", lote="", periodo="", periodo_de="", periodo_ate="",
           data_tipo=""):
    indice = obter_indice()
    tamanho = min(max(int(tamanho or config.TAMANHO_PAGINA), 1), config.TAMANHO_MAXIMO_PAGINA)
    pagina = max(int(pagina or 1), 1)

    # Sem o filtro de status primeiro: as contagens por status (Todas/Abertas/Encerradas/Canceladas) são as dos
    # outros filtros, para os botões de status dizerem quantas OPs cada um traria.
    sem_status = _mascara(indice, q, maquina, setor, cliente, faca, situacao, divergencia, perda_min, "", planta, material, lote,
                          periodo, periodo_de, periodo_ate, data_tipo)
    mascara = sem_status & mascara_status(indice.ops["status_op"], status) if status in FILTRO_STATUS else sem_status
    filtrado = indice.ops[mascara]
    total = len(filtrado)
    ordenado = _ordenar(filtrado, q, ordem, direcao)
    inicio = (pagina - 1) * tamanho
    itens = [_resumo_op(r) for r in ordenado.iloc[inicio:inicio + tamanho].itertuples()]
    extra = {}
    if (periodo_de or periodo_ate or periodo not in ("", "tudo")) and data_tipo in ("emissao", "encerramento")             and not _tem_data(indice.ops, f"dt_{data_tipo}"):
        extra["data_indisponivel"] = f"A data de {DATAS_DA_OP[data_tipo]} da OP só vem do banco da empresa."
    if material or lote:
        m = materiais.de_indice(indice)
        if m is None:
            extra["materiais_indisponivel"] = materiais.indisponivel(indice)
        if material:
            extra["material_nome"] = materiais.nome_do_material(m, material)
        for item in itens:   # o que cada OP fez com o material / lote do filtro ("consumiu 2,9 kg")
            item["uso"] = materiais.uso(m, item["numero"], material, lote) if m else None
    return {**extra,
        "total": total,
        "pagina": pagina,
        "tamanho": tamanho,
        "paginas": max((total + tamanho - 1) // tamanho, 1),
        "itens": itens,
        "resumo": {
            "excedidas": int((filtrado["situacao"] == STATUS_EXCEDIDA).sum()),
            "quebras": int((filtrado["situacao"] == STATUS_QUEBRA).sum()),
            "dentro": int((filtrado["situacao"] == STATUS_DENTRO).sum()),
            "pendentes": int((filtrado["situacao"] == STATUS_PENDENTE).sum()),
            "divergencias": int(filtrado["divergencia"].sum()),
            **contar_status(filtrado["status_op"]),
        },
        "por_status": {"todas": int(sem_status.sum()), **contar_status(indice.ops.loc[sem_status, "status_op"])},
    }


def exportar_csv(q="", maquina="", setor="", cliente="", faca="", situacao="", divergencia=False, perda_min=None, ordem="", direcao="",
                 status="", planta="", material="", lote="", periodo="", periodo_de="", periodo_ate="", data_tipo=""):
    """CSV pronto para abrir no Excel em português (separador ';', UTF-8 com BOM)."""
    cabecalho, linhas = linhas_da_exportacao(q, maquina, setor, cliente, faca, situacao, divergencia, perda_min, ordem,
                                             direcao, status, planta, material, lote, periodo, periodo_de, periodo_ate,
                                             data_tipo)
    saida = io.StringIO()
    escritor = csv.writer(saida, delimiter=";")
    escritor.writerow(cabecalho)
    escritor.writerows(linhas)
    return "﻿" + saida.getvalue()


def linhas_da_exportacao(q="", maquina="", setor="", cliente="", faca="", situacao="", divergencia=False, perda_min=None,
                         ordem="", direcao="", status="", planta="", material="", lote="", periodo="", periodo_de="",
                         periodo_ate="", data_tipo=""):
    """(cabeçalho, linhas) da lista de OPs exportada (o CSV e o .xlsx), na ordem da tela."""
    indice = obter_indice()
    filtrado = indice.ops[_mascara(indice, q, maquina, setor, cliente, faca, situacao, divergencia, perda_min, status, planta,
                                   material, lote, periodo, periodo_de, periodo_ate, data_tipo)]
    m = materiais.de_indice(indice) if material or lote else None
    ordenado = _ordenar(filtrado, q, ordem, direcao).head(config.LIMITE_EXPORTACAO)

    cabecalho = ["OP", "Cliente", "Produto", "Faca", "Máquinas", "Qtd solicitada", "Qtd produzida Produção", "Perda",
                 "Peças boas", "Perda %", "Qtd apontada", "Qtd entregue (CPA)", "Status da OP", "Situação",
                 "Máquinas acima do planejado", "Máquinas abaixo do planejado", "Última produção",
                 "Última atividade", "Planta", *(["No lote" if lote else "Material"] if m else [])]
    linhas = []
    for r in ordenado.itertuples():
        linhas.append([
            r.op, r.cliente or "", r.produto or "", r.faca or "", ", ".join(r.maquinas),
            _inteiro(r.qtd_solicitada), _inteiro(r.producao_producao), _inteiro(r.perda_total),
            max(_inteiro(r.pecas_boas), 0), "" if _vazio(r.perda_pct) else f"{r.perda_pct:.1f}".replace(".", ","),
            _inteiro(r.qtd_apontada), "" if _vazio(r.qtd_entregue) else _inteiro(r.qtd_entregue),
            _status_op(r)["rotulo"] or "", ROTULOS_SITUACAO[r.situacao], int(r.n_excedidas), int(r.n_quebras),
            _dia(r.ultima_producao) or "", _data(r.ultima_data) or "", r.planta or "",
            *([materiais.texto_do_uso(materiais.uso(m, r.op, material, lote))] if m else []),
        ])
    return cabecalho, linhas


# ------------------------------------------------------------------ sugestões (caixa de pesquisa)

def _melhores(tabela, termo, limite):
    """Valores que contêm o termo; quem COMEÇA com ele vem primeiro, depois os mais frequentes."""
    if tabela.empty:
        return tabela
    achados = tabela[tabela["norm"].str.contains(termo, regex=False)]
    if achados.empty:
        return achados
    return achados.assign(_c=~achados["norm"].str.startswith(termo)).sort_values("_c", kind="stable").head(limite)


def sugestoes(q, planta=""):
    """Sugestões da caixa de pesquisa. Só o total ("ver todas as N OPs", que abre a lista) segue a planta: as
    OPs e máquinas sugeridas não são filtradas, para o número de uma OP sempre levar à página dela."""
    indice = obter_indice()
    termos = termos_da_busca(q)
    if not termos:
        return {"q": q, "total": 0, "grupos": []}
    grupos = []
    total = int(_mascara(indice, q, planta=planta).sum())

    if len(termos) == 1:
        termo = termos[0]
        ops = indice.ops
        achadas = ops[ops["op"].str.startswith(termo)]
        if len(achadas) < config.LIMITE_SUGESTOES_OPS:
            achadas = ops[ops["op"].str.contains(termo, regex=False)]
        achadas = achadas.sort_values("op_num", ascending=False).head(config.LIMITE_SUGESTOES_OPS)
        if not achadas.empty:
            exatas = achadas[achadas["op"] == termo]
            grupos.append({"tipo": "op", "itens": [
                _resumo_op(r) for r in pd.concat([exatas, achadas[achadas["op"] != termo]]).itertuples()]})

    termo = " ".join(termos)
    maquinas = _melhores(indice.maquinas, termo, config.LIMITE_SUGESTOES_OUTROS)
    if not maquinas.empty:
        grupos.append({"tipo": "maquina", "itens": [{
            "valor": r.nome, "detalhe": f"Nos apontamentos: {r.nome_apontamentos}" if r.nome_apontamentos != r.nome else None,
            "n": int(r.n_ops)} for r in maquinas.itertuples()]})
    for tipo in ("cliente", "faca", "produto"):
        achados = _melhores(indice.valores[tipo], termo, config.LIMITE_SUGESTOES_OUTROS)
        if not achados.empty:
            grupos.append({"tipo": tipo, "itens": [{"valor": r.valor, "detalhe": None, "n": int(r.n)}
                                                  for r in achados.itertuples()]})
    # Tinta/cartão (código ou nome: "PMS 280") e lote: abrem a lista de OPs com o filtro material= / lote=.
    achados_material, achados_lote = materiais.sugerir(materiais.de_indice(indice), termo, config.LIMITE_SUGESTOES_OUTROS)
    for tipo, achados in (("material", achados_material), ("lote", achados_lote)):
        if achados:
            grupos.append({"tipo": tipo, "itens": achados})
    return {"q": q, "total": total, "grupos": grupos}


def maquinas_da_planta(indice, planta=""):
    """Resumo das máquinas (indice.maquinas), só as da planta pedida (vazio/"ambas" = todas). Os números de cada
    uma não mudam: toda OP de uma máquina de Planta Filial passou por Planta Filial."""
    planta = _planta(planta)
    return indice.maquinas if planta is None else indice.maquinas[indice.maquinas["planta"] == planta]


def facetas(planta=""):
    """Listas para os filtros da tela de resultados (máquinas: só as da planta, se escolhida)."""
    indice = obter_indice()
    clientes = indice.valores["cliente"].head(3000)
    return {
        "maquinas": [{"nome": r.nome, "nome_apontamentos": r.nome_apontamentos, "planta": _ou_none(r.planta), "n_ops": int(r.n_ops),
                      "n_excedidas": int(r.n_excedidas), "n_quebras": int(r.n_quebras),
                      "n_abertas": int(r.n_abertas), "n_encerradas": int(r.n_encerradas)}
                     for r in maquinas_da_planta(indice, planta).itertuples()],
        "clientes": [{"nome": r.valor, "n_ops": int(r.n)} for r in clientes.itertuples()],
        "facas": [{"nome": r.valor, "n_ops": int(r.n)} for r in indice.valores["faca"].head(3000).itertuples()],
        "produtos": [{"nome": r.valor, "n_ops": int(r.n)} for r in indice.valores["produto"].head(3000).itertuples()],
        # Impressoras, Corte e vinco, Colagem... (o setor do sistema de produção, sem o "2" da planta), com as máquinas de cada um.
        "setores": setores.lista(indice, planta_da_maquina, _planta(planta)),
    }


# ------------------------------------------------------------------ detalhe da OP

# Usuários genéricos do sistema de apontamento: não são pessoas e não ajudam quem consulta a OP.
_USUARIOS_GENERICOS = ("usuario padrao", "usuário padrão")


def _unicos(serie):
    vistos = []
    for valor in serie.dropna():
        if str(valor).strip().casefold().startswith(_USUARIOS_GENERICOS):
            continue
        if valor not in vistos:
            vistos.append(valor)
    return vistos


def _localizar_op(indice, numero):
    numero = str(numero).strip()
    existentes = indice.ops_por_numero.index
    if numero in existentes:
        return numero
    so_digitos = numero.replace(".", "").replace(" ", "")
    return so_digitos if so_digitos in existentes else None


def _contar_relacionadas(indice, campo, valor):
    if not valor:
        return None
    coluna = {"faca": "faca_norm", "cliente": "cliente_norm"}[campo]
    total = int(indice.ops[coluna].str.contains(normalizar_texto(valor), regex=False).sum())
    return {"valor": valor, "total": total, "outras": max(total - 1, 0)}


def _sem_apontamento(producao_producao, apontado):
    """Máquina com produção no sistema de produção e NENHUM apontamento. Diferença de quantidade não gera aviso."""
    if producao_producao > 0 and not apontado > 0:
        return {"producao": _inteiro(producao_producao)}
    return None


def _status_op(r):
    """Status da OP no ERP (aberta/encerrada/cancelada), com a data de encerramento quando o banco tem."""
    codigo = None if _vazio(r.status_op) else r.status_op
    return {"codigo": codigo, "rotulo": ROTULOS_STATUS_OP.get(codigo),
            "encerramento": None if codigo == OP_ABERTA else _data(r.dt_encerramento)}


def _motivo_pendente(r, margem):
    """Por que a OP não tem Excedida/Quebra/Dentro: a explicação que aparece na tela."""
    if _vazio(r.qtd_solicitada) or r.qtd_solicitada <= 0:
        return "Sem quantidade solicitada para comparar com o CPA."
    if _vazio(r.qtd_entregue):
        if r.status_op == OP_ENCERRADA:
            return "OP encerrada sem CPA lançado."
        if r.status_op == OP_CANCELADA:
            return "OP cancelada sem CPA lançado."
        return "Sem CPA lançado ainda."
    if r.status_op == OP_CANCELADA:
        return (f"OP cancelada com CPA de {_milhar(r.qtd_entregue)}, abaixo do mínimo de {_milhar(r.qtd_minima)}: "
                "não conta como Quebra.")
    return (f"OP aberta: CPA de {_milhar(r.qtd_entregue)}, ainda abaixo do mínimo de {_milhar(r.qtd_minima)} "
            f"(solicitada {_milhar(r.qtd_solicitada)} − {margem['texto']}). Vira Quebra se for encerrada assim.")


def _frase_resumo(r, margem, perda, perda_pct):
    """Uma frase em português simples para o topo da OP: o CPA comparado com o mínimo/máximo da OP."""
    if perda:
        detalhe = f" ({_pct_texto(perda_pct)} da produção)" if perda_pct is not None else ""
        texto_perda = f" {_milhar(perda)} peças perdidas{detalhe}."
    else:
        texto_perda = " Nenhuma perda registrada."
    rotulo = ROTULOS_SITUACAO[r.situacao]
    if r.situacao == STATUS_PENDENTE:
        return f"{rotulo}: {_motivo_pendente(r, margem)}" + texto_perda
    cpa, solicitada = _milhar(r.qtd_entregue), _milhar(r.qtd_solicitada)
    if r.situacao == STATUS_EXCEDIDA:
        texto = (f"o CPA de {cpa} passou do máximo de {_milhar(r.qtd_maxima)} "
                 f"(solicitada {solicitada} + {margem['texto']}).")
    elif r.situacao == STATUS_QUEBRA:
        texto = (f"a OP foi encerrada com CPA de {cpa}, abaixo do mínimo de {_milhar(r.qtd_minima)} "
                 f"(solicitada {solicitada} − {margem['texto']}).")
    else:
        texto = (f"CPA de {cpa}, entre o mínimo de {_milhar(r.qtd_minima)} e o máximo de {_milhar(r.qtd_maxima)} "
                 f"(solicitada {solicitada} ± {margem['texto']}).")
    return f"{rotulo}: {texto}" + texto_perda


def _iso(valor):
    """Data/hora em ISO (para a tela ordenar e separar por dia); None se vazio."""
    return None if _vazio(valor) else pd.Timestamp(valor).isoformat()


def _operador(valor):
    """Operador para mostrar; o usuário genérico dos monitores do sistema de produção não diz quem foi."""
    if _vazio(valor) or str(valor).strip().casefold().startswith(_USUARIOS_GENERICOS):
        return None
    return _texto(valor)


def _somar_por_lancamento(linhas, coluna):
    """Soma por data + máquina + turno + operador: o que o banco já junta (consultas.Produção), para a base e o
    banco darem a mesma lista."""
    chave = ["data", "maquina", "turno", "operador"]
    if linhas.empty:
        return pd.DataFrame(columns=[*chave, "soma"])
    return (linhas.assign(**{c: linhas[c].astype(object).where(linhas[c].notna(), None) for c in chave})
            .groupby(chave, dropna=False, sort=False)[coluna].sum().rename("soma").reset_index())


def _registros(producao, apontamentos):
    """Todos os lançamentos da OP numa lista só (mais recente primeiro), para a tela "Registros da OP".

    - produção (Produção, GoodPieces): somada por data + máquina + turno + operador (o mesmo que o banco já
      junta, ver consultas.Produção), para a base e o banco darem a mesma lista;
    - perda (Produção, linhas de motivo; ver indice.py): somada do mesmo jeito, sempre positiva;
    - apontamento (Apontamentos): um por apontamento com quantidade.
    """
    registros = []
    producao = producao[producao["status_detalhe"].fillna("").str.casefold() == config.DESCDET_PRODUCAO.casefold()]
    producao = producao[producao["qtd_produzida"].fillna(0) > 0]
    for r in _somar_por_lancamento(producao, "qtd_produzida").itertuples():
        registros.append({"tipo": "producao", "origem": "producao", "quando": _iso(r.data), "maquina": _texto(r.maquina),
                          "maquina_original": None, "turno": _ou_none(r.turno), "operador": _operador(r.operador),
                          "quantidade": _inteiro(r.soma)})
    for r in _somar_por_lancamento(producao[producao["_perda"] > 0], "_perda").itertuples():
        registros.append({"tipo": "perda", "origem": "producao", "quando": _iso(r.data), "maquina": _texto(r.maquina),
                          "maquina_original": None, "turno": _ou_none(r.turno), "operador": _operador(r.operador),
                          "quantidade": _inteiro(r.soma)})
    for r in apontamentos[apontamentos["qtd_apontada"].fillna(0) > 0].itertuples():
        nome_producao = obter_nome_producao(r.maquina) if not _vazio(r.maquina) else None
        registros.append({"tipo": "apontamento", "origem": "apontamentos", "quando": _iso(r.data),
                          "maquina": nome_producao or _texto(r.maquina),
                          "maquina_original": _texto(r.maquina) if nome_producao and nome_producao != r.maquina else None,
                          "turno": _ou_none(r.turno), "operador": _operador(r.operador),
                          "quantidade": _inteiro(r.qtd_apontada)})
    ordem = {"producao": 0, "perda": 1, "apontamento": 2}
    registros.sort(key=lambda x: (x["quando"] or "", -ordem[x["tipo"]], x["maquina"] or "", x["quantidade"]), reverse=True)
    return registros


def entregas_op(numero):
    """Lançamentos de CPA da OP (lidos na carga, com o Tráfego). disponivel=False quando a origem não tem o dado."""
    from backend.services import cpa_da_op
    indice = obter_indice()
    op = _localizar_op(indice, numero)
    if op is None:
        return None
    bruto = cpa_da_op.da_op(indice, op)
    if bruto is None:
        return {"disponivel": False, "lancamentos": [], "por_dia": [], "total": None, "total_sem_nf": None}
    lancamentos, por_dia = [], {}
    for r in bruto.itertuples():
        data = pd.to_datetime(r.data, errors="coerce")
        cancelado = str(r.status or "").strip().upper() == "C"
        quantidade = _inteiro(r.quantidade)
        # Palete e NF (VIEW_USR_LISTAPALETES): NF 0 com o palete ainda no estoque = não entregue, fora do
        # total (como no CPA da consulta TRAFEGO). nf None = o palete não está na view (conta).
        nf = _inteiro_ou_none(getattr(r, "nf", None))
        sem_nf = nf == 0 and _inteiro(getattr(r, "saldo", None)) > 0
        lancado = pd.to_datetime(r.lancado_em, errors="coerce")
        # "quando": o dia do lançamento (DataLanc) com a hora em que foi feito, para a lista da OP.
        quando = (data.normalize() + (lancado - lancado.normalize())) if not pd.isna(data) and not pd.isna(lancado) else data
        lancamentos.append({"data": _dia(data), "lancado_em": _data(lancado), "quando": _iso(quando),
                            "quantidade": quantidade, "cancelado": cancelado,
                            "palete": _texto_limpo(getattr(r, "palete", None)), "nf": nf, "sem_nf": sem_nf,
                            # Lote numérico com algum NULL chega como 123.0 / NaN: vira "123" / None.
                            "lote": _texto_limpo(r.lote), "usuario": _texto_limpo(r.usuario)})
        if not cancelado and not sem_nf and not pd.isna(data):
            chave = data.strftime("%Y-%m-%d")
            por_dia[chave] = por_dia.get(chave, 0) + quantidade
    lancamentos.reverse()                                    # mais recente primeiro
    total = sum(item["quantidade"] for item in lancamentos if not item["cancelado"] and not item["sem_nf"])
    total_sem_nf = sum(item["quantidade"] for item in lancamentos if not item["cancelado"] and item["sem_nf"])
    # As entregas são lidas só desde a data inicial (config.SQL_INICIO["entregas"]); o CPA da OP conta todas. CPA maior
    # que o que foi carregado = a OP tem entregas de antes: a tela avisa (a lista não está inteira, o total está).
    resumo = indice.ops_por_numero.loc[op]
    cpa = (0 if _vazio(resumo.qtd_entregue) else _inteiro(resumo.qtd_entregue)) + _inteiro(resumo.qtd_sem_nf)
    return {"disponivel": True, "lancamentos": lancamentos,
            "por_dia": [{"dia": d, "quantidade": q} for d, q in sorted(por_dia.items(), reverse=True)],
            "total": total, "total_sem_nf": total_sem_nf,
            "desde": _desde_das_entregas(), "anteriores": cpa > total + total_sem_nf}


def _desde_das_entregas():
    """A data inicial das entregas carregadas (AAAA-MM-DD), ou None fora do modo banco."""
    from backend.services import fonte_sql
    if config.FONTE_DADOS != "sql":
        return None
    try:
        inicio = fonte_sql.data_inicial("entregas")
    except Exception:
        return None
    return inicio.strftime("%Y-%m-%d") if inicio else None


# Ordem do processo, pelo código do setor no sistema de produção (definida): Laminadora, Cortadeira e Guilhotina preparam as folhas antes da
# impressão; o Destaque 01 vem depois do corte e vinco.
PROCESSO = ("LAMINADORA", "CORTADEIRA", "GUILHOTINA", "OFFSET", "CORTE E VINCO", "Destaque 01 02", "COLAGEM")


def _rendimento(indice, op, maq, producao):
    """Rendimento da OP: uma etapa por setor, na ordem do processo (PROCESSO), com o que
    entrou (produzida), saiu bom e perdeu, na unidade do setor. Nunca subtrai unidades diferentes: entre etapas, a
    passagem só liga a mesma unidade, ou folha -> cartucho com o fator da estrutura (unidades.cartuchos_por_folha);
    Guilhotina/Cortadeira, kg e unidade indefinida ficam sem ligação e fora da régua em cartuchos."""
    mapa = setores.de_indice(indice)["mapa"]
    fator = unidades.cartuchos_por_folha(indice).get(op)
    dias = producao.groupby("maquina")["_dia" if "_dia" in producao else "data"].min() if len(producao) else pd.Series(dtype=object)
    etapas = {}
    for m in maq[~maq["so_apontamentos"]].itertuples():
        setor = mapa.get(m.maquina)
        chave = setor or m.maquina
        e = etapas.setdefault(chave, {"setor": setor, "maquinas": [], "entrou": 0.0, "perda": 0.0, "_dia": pd.NaT,
                                      "_ordem": m.ordem, "unidade": unidades.da_maquina(indice, m.maquina),
                                      "fora_da_conversao": bool(setor) and unidades.fora_da_conversao(indice, setor)})
        e["maquinas"].append(m.maquina)
        e["entrou"] += float(m.producao_producao)
        e["perda"] += float(m.perda)
        dia = pd.to_datetime(dias.get(m.maquina), errors="coerce")
        if pd.notna(dia) and (pd.isna(e["_dia"]) or dia < e["_dia"]):
            e["_dia"] = dia
    codigos = setores.de_indice(indice)["codigos"]

    def passo(e):
        base = {setores.codigo_base(c) for c in codigos.get(e["setor"], [])}
        achados = [i for i, c in enumerate(PROCESSO) if c in base]
        return achados[0] if achados else len(PROCESSO)
    ordem = sorted(etapas.values(), key=lambda e: (passo(e), pd.isna(e["_dia"]),
                                                   e["_dia"].value if pd.notna(e["_dia"]) else 0, e["_ordem"]))

    def em_cartuchos(e, valor):
        if e["fora_da_conversao"]:
            return None
        if e["unidade"] == unidades.CARTUCHOS:
            return _inteiro(valor)
        return _inteiro(valor * fator) if e["unidade"] == unidades.FOLHAS and fator else None

    saida, anterior = [], None
    for e in ordem:
        boas = e["entrou"] - e["perda"]
        item = {"setor": e["setor"], "maquinas": e["maquinas"], "unidade": e["unidade"],
                "fora_da_conversao": e["fora_da_conversao"], "inicio": _dia(e["_dia"]),
                "entrou": _inteiro(e["entrou"]), "boas": _inteiro(boas), "perda": _inteiro(e["perda"]),
                "perda_pct": _decimal(e["perda"] / e["entrou"] * 100, 1) if e["entrou"] > 0 else None,
                "perda_cartuchos": em_cartuchos(e, e["perda"]), "passagem": None}
        if anterior is not None:
            a = anterior
            ligavel = not (a["fora_da_conversao"] or e["fora_da_conversao"]) and a["unidade"] and e["unidade"]
            if ligavel and a["unidade"] == e["unidade"] and a["unidade"] != unidades.KG:
                item["passagem"] = {"tipo": "mesma_unidade", "saiu": a["boas"], "entrou": item["entrou"],
                                    "diferenca": item["entrou"] - a["boas"]}
            elif ligavel and a["unidade"] == unidades.FOLHAS and e["unidade"] == unidades.CARTUCHOS:
                saiu = _inteiro(a["boas"] * fator) if fator else None
                item["passagem"] = ({"tipo": "conversao", "fator": fator, "saiu_folhas": a["boas"], "saiu": saiu,
                                     "entrou": item["entrou"], "diferenca": item["entrou"] - saiu} if fator
                                    else {"tipo": "sem_fator", "saiu_folhas": a["boas"], "entrou": item["entrou"]})
            else:
                item["passagem"] = {"tipo": "sem_ligacao"}
        saida.append(item)
        anterior = item
    perdas = [e["perda_cartuchos"] for e in saida if e["perda"]]
    return {"etapas": saida, "fator": fator,
            "perda_cartuchos": sum(p for p in perdas if p is not None) if any(p is not None for p in perdas) else None,
            "etapas_sem_conversao": [e["setor"] or e["maquinas"][0] for e in saida if e["perda"] and e["perda_cartuchos"] is None]}


IRMAS_MAXIMO = 20       # as irmãs mais recentes de cada máquina
IRMAS_MINIMO = 3        # com menos, a comparação não aparece (e diz por quê)


def _irmas(indice, op, maq):
    """Esta OP entre as irmãs: em cada máquina, a perda % desta OP (a mesma do cartão da máquina) e a das outras OPs
    da MESMA FACA na MESMA máquina (as mais recentes, até IRMAS_MAXIMO). Só entra quem produziu pelo menos
    `rankings.producao_minima` na máquina; com menos de IRMAS_MINIMO irmãs, `motivo` diz por que não há comparação."""
    minimo = regras.valor("rankings.producao_minima")
    todas = indice.maq
    ultima = indice.ops_por_numero["ultima_producao"] if "ultima_producao" in indice.ops_por_numero else None
    itens = []
    for m in maq[~maq["so_apontamentos"]].itertuples():
        base = {"maquina": m.maquina, "unidade": unidades.da_maquina(indice, m.maquina), "faca": _ou_none(m.faca),
                "esta": _decimal(m.perda / m.producao_producao * 100, 1) if m.producao_producao > 0 else None,
                "producao_minima": minimo, "irmas": [], "motivo": None}
        if _vazio(m.faca):
            base["motivo"] = "A OP não tem faca nesta máquina."
        elif m.producao_producao < minimo:
            base["motivo"] = f"Esta OP produziu menos de {_milhar(minimo)} nesta máquina."
        else:
            g = todas[(todas["maquina"] == m.maquina) & (todas["faca"] == m.faca) & (todas["op"] != op)
                      & (todas["producao_producao"] >= minimo) & ~todas["so_apontamentos"]]
            if ultima is not None and len(g):
                g = g.assign(_u=g["op"].map(ultima)).sort_values("_u", ascending=False, na_position="last", kind="stable")
            g = g.head(IRMAS_MAXIMO)
            base["irmas"] = [{"op": str(r.op), "perda_pct": _decimal(r.perda / r.producao_producao * 100, 1),
                              "producao": _inteiro(r.producao_producao)} for r in g.itertuples()]
            if len(base["irmas"]) < IRMAS_MINIMO:
                n = len(base["irmas"])
                quantas = "Nenhuma outra OP" if not n else f"Só {n} outra{'s' if n > 1 else ''} OP{'s' if n > 1 else ''}"
                base["motivo"] = (f"{quantas} da faca {m.faca} nesta máquina com pelo menos {_milhar(minimo)} "
                                  f"produzidas (a comparação precisa de {IRMAS_MINIMO}).")
            else:
                v = [i["perda_pct"] for i in base["irmas"]]
                base.update(media=_decimal(sum(v) / len(v), 1), minimo=min(v), maximo=max(v),
                            posicao="acima" if base["esta"] > max(v) else "abaixo" if base["esta"] < min(v) else "dentro")
        itens.append(base)
    return itens


def buscar_op(numero):
    indice = obter_indice()
    op = _localizar_op(indice, numero)
    if op is None:
        return None

    resumo = indice.ops_por_numero.loc[op]
    margem = _margem_da_op(resumo)
    producao = indice.producao.iloc[indice.pos_producao.get(op, [])]
    apontamentos = indice.apontamentos.iloc[indice.pos_apontamentos.get(op, [])]
    maq = indice.maq.iloc[indice.pos_maq.get(op, [])]

    # ---- máquinas: planejado (Produção) x apontado (Apontamentos) + quem trabalhou nelas
    so_producao = [m.maquina for m in maq.itertuples() if m.so_producao]
    so_apontamentos = [m.maquina for m in maq.itertuples() if m.so_apontamentos]
    maquinas = []
    unidade = unidades.das_maquinas(indice)
    for m in maq.itertuples():
        linhas = producao[producao["maquina"] == m.maquina] if not m.so_apontamentos else producao.iloc[0:0]
        alerta = None
        if m.so_apontamentos:
            alerta = {"tipo": "sem_producao", "texto": "Há apontamento desta máquina, mas ela não aparece no sistema de produção desta OP "
                                                  "(ou o nome não tem equivalência cadastrada)."}
        elif m.so_producao and so_apontamentos:
            alerta = {"tipo": "sem_correspondencia",
                      "texto": f"Nenhum apontamento encontrado com o nome «{m.maquina_apontamentos}». "
                               f"Nesta OP há apontamentos em outra máquina: {', '.join(so_apontamentos)}."}
        planejado = _inteiro_ou_none(m.qtd_planejada)
        boas = _inteiro(m.pecas_boas)
        sem_plano = m.status == STATUS_SEM_PLANEJAMENTO
        maquinas.append({
            "maquina": m.maquina,
            "maquina_apontamentos": m.maquina_apontamentos,
            "planta": _ou_none(m.planta),
            "unidade": unidade.get(m.maquina),
            "operacao": _ou_none(m.operacao),
            "faca": _ou_none(m.faca),
            "operadores": _unicos(linhas["operador"]),
            "turnos": _unicos(linhas["turno"]),
            "turmas": _unicos(linhas["turma"]),
            "qtd_planejada": _inteiro_ou_none(m.qtd_planejada),
            "qtd_apontada": _inteiro(m.qtd_apontada),
            "diferenca": _inteiro_ou_none(m.diferenca),
            "percentual": _decimal(m.percentual),
            "producao_producao": _inteiro(m.producao_producao),
            "perda": _inteiro(m.perda),
            "pecas_boas": max(boas, 0),
            "faltam": None if sem_plano else max(planejado - boas, 0),
            "perda_pct": _decimal(m.perda / m.producao_producao * 100, 1) if m.producao_producao > 0 else None,
            # Máquina com alerta de nome (só Produção / só apontamento) já explica a falta: sem aviso repetido.
            "sem_apontamento": None if alerta else _sem_apontamento(m.producao_producao, m.qtd_apontada),
            "status": m.status,
            "alerta": alerta,
        })

    avisos = []
    if so_producao and so_apontamentos:
        avisos.append({
            "tipo": "divergencia",
            "texto": (f"Máquinas que não batem entre as bases. No Produção: {', '.join(so_producao)}. "
                      f"Nos apontamentos: {', '.join(so_apontamentos)}. Se forem a mesma máquina, peça para quem mantém o "
                      "OPTracker cadastrar a equivalência. O sistema não assume isso sozinho."),
        })
    if maq.empty and not apontamentos.empty:
        avisos.append({"tipo": "sem_producao", "texto": "Esta OP tem apontamentos, mas não aparece no sistema de produção."})
    for m in maquinas:
        if m["sem_apontamento"]:
            avisos.append({"tipo": "sem_apontamento",
                           "texto": f"{m['maquina']}: há {_milhar(m['sem_apontamento']['producao'])} peças produzidas "
                                    "no sistema de produção, mas nenhum apontamento desta máquina."})
    if resumo.pecas_boas < 0 or any(m.pecas_boas < 0 for m in maq.itertuples()):
        avisos.append({"tipo": "dado_inconsistente",
                       "texto": "A perda registrada no sistema de produção é maior que a produção. Confira os lançamentos de Scrap."})
    sem_motivo = scrap_sem_motivo(producao)
    if sem_motivo >= 0.5:
        avisos.append({"tipo": "scrap_sem_motivo",
                       "texto": f"{_milhar(sem_motivo)} peças foram lançadas como Scrap sem motivo no sistema de produção. Como no "
                                "sistema de produção, elas não contam como perda: só descontam das peças boas."})

    # ---- apontamentos (Apontamentos) e perdas (Produção, linhas de motivo)
    # Só entram apontamentos que têm quantidade (o Apontamentos tem muitas linhas zeradas).
    lista_apontamentos = []
    com_quantidade = apontamentos[apontamentos["qtd_apontada"].fillna(0) > 0]
    if not com_quantidade.empty:
        for r in com_quantidade.sort_values("data", ascending=False, na_position="last", kind="stable").itertuples():
            nome_producao = obter_nome_producao(r.maquina) if not _vazio(r.maquina) else None
            lista_apontamentos.append({
                "data": _data(r.data), "maquina": _texto(r.maquina),
                "maquina_producao": nome_producao if nome_producao and nome_producao != r.maquina else None,
                "quantidade": _inteiro(r.qtd_apontada),
                "operador": _ou_none(r.operador), "turno": _ou_none(r.turno),
            })

    perdas = []
    lancadas = _somar_por_lancamento(producao[producao["_perda"] > 0], "_perda")
    for r in lancadas.sort_values("data", ascending=False, na_position="last", kind="stable").itertuples():
        perdas.append({
            "data": _data(r.data), "maquina": _texto(r.maquina),
            "quantidade": _inteiro(r.soma),
            "operador": _ou_none(r.operador), "turno": _ou_none(r.turno),
        })

    return {
        "numero": op,
        "cliente": _texto(resumo.cliente),
        # Os dois nomes: Apontamentos (a unidade que recebe; o principal) e Produção (o grupo). None = a fonte não tem.
        "cliente_apontamentos": _ou_none(resumo.cliente_apontamentos),
        "cliente_producao": _ou_none(resumo.cliente_producao),
        "produto": _texto(resumo.produto),
        "faca": _texto(resumo.faca),
        # Solicitada = Dados Tráfego.qtdtotal. NÃO é o planejado (esse é por máquina).
        "quantidade_solicitada": _inteiro(resumo.qtd_solicitada),
        "ficha": _ficha(resumo),
        "tem_solicitada": bool(not _vazio(resumo.qtd_solicitada) and resumo.qtd_solicitada > 0),
        # Entregue = CPA (entradas de produto acabado). None = ainda sem CPA (OP rodando) ou fonte sem o dado.
        "quantidade_entregue": None if _vazio(resumo.qtd_entregue) else _inteiro(resumo.qtd_entregue),
        # CPA lançado em palete sem nota fiscal, ainda no estoque: fica fora do entregue (0 = nenhum / sem o dado).
        "quantidade_sem_nf": _inteiro(resumo.qtd_sem_nf),
        # Mínimo/máximo do CPA = solicitada ∓ o % da OP (None sem solicitada).
        "quantidade_minima": None if _vazio(resumo.qtd_minima) else _inteiro(resumo.qtd_minima),
        "quantidade_maxima": None if _vazio(resumo.qtd_maxima) else _inteiro(resumo.qtd_maxima),
        "status_op": _status_op(resumo),
        "plantas": list(resumo["plantas"]),       # por onde a OP passou (a etiqueta de cada máquina vem em "maquinas")
        "quantidade_apontada": _inteiro(resumo.qtd_apontada),
        "producao_producao": _inteiro(resumo.producao_producao),
        "perda_total": _inteiro(resumo.perda_total),
        "pecas_boas": max(_inteiro(resumo.pecas_boas), 0),
        "perda_pct": _decimal(resumo.perda_pct, 1),
        "situacao": resumo.situacao,
        "maquinas_quebra": int(resumo.n_quebras),
        "maquinas_dentro": int(resumo.n_dentro),
        "maquinas_com_plano": int(resumo.n_excedidas + resumo.n_quebras + resumo.n_dentro),
        "margem": margem,
        "frase_resumo": _frase_resumo(resumo, margem, _inteiro(resumo.perda_total), _decimal(resumo.perda_pct, 1)),
        "excedida": bool(resumo.n_excedidas > 0),
        "maquinas_excedidas": int(resumo.n_excedidas),
        "total_maquinas": int(resumo.n_maquinas),
        "ultima_atividade": _data(resumo.ultima_data),
        "ultima_producao": _dia(resumo.ultima_producao),
        "registros": _registros(producao, apontamentos),
        "detalhes": {
            "produto": _texto(resumo.produto),
            "faca": _texto(resumo.faca),
            "operacao": _texto(resumo.operacao),
            "turno": _texto(resumo.turno),
        },
        "maquinas": maquinas,
        "apontamentos": lista_apontamentos,
        "perdas": perdas,
        "avisos": avisos,
        "relacionadas": {
            "faca": _contar_relacionadas(indice, "faca", _ou_none(resumo.faca)),
            "cliente": _contar_relacionadas(indice, "cliente", _ou_none(resumo.cliente)),
        },
        # Arte (estrutura), tintas e verniz da arte, lotes produzidos e materiais consumidos com lote.
        "materiais": materiais.da_op(indice, op),
        # Cartão em folha atendido para a OP (a "Qtde Atendida" do relatório 05) e as embalagens pela estrutura.
        "atendimento": atendimento.da_op(indice, op),
        # Rendimento por etapa (setor) e a perda % desta OP entre as irmãs da mesma faca, em cada máquina.
        "rendimento": _rendimento(indice, op, maq, producao),
        "irmas": _irmas(indice, op, maq),
    }


def arte_da_op(numero):
    """(arquivo da imagem da arte da OP, None) ou (None, por que não há imagem)."""
    indice = obter_indice()
    op = _localizar_op(indice, numero)
    if op is None:
        return None, f"OP {numero} não encontrada."
    m = materiais.de_indice(indice)
    if m is None:
        return None, materiais.indisponivel(indice)
    arte = m["arte"].get(op)
    if not arte:
        return None, "O ERP não tem a arte (estrutura) desta OP."
    caminho = materiais.caminho_da_arte(arte["estrutura"])
    if caminho is None:
        return None, f"Arte {arte['estrutura']} não encontrada na pasta das artes."
    return caminho, None


# ------------------------------------------------------------------ dashboard e diagnóstico

def resumo_dashboard(planta=""):
    """Contagens da barra lateral e lista de máquinas; com planta, só as OPs que passaram por ela (inteiras)
    e só as máquinas dela."""
    indice = obter_indice()
    ops = indice.ops[_mascara(indice, planta=planta)]
    maquinas = maquinas_da_planta(indice, planta)
    recentes = ops.sort_values(["recencia", "op_num"], ascending=False, kind="stable")
    excedidas = recentes[recentes["situacao"] == STATUS_EXCEDIDA]
    quebras = recentes[recentes["situacao"] == STATUS_QUEBRA]
    producao = float(ops["producao_producao"].sum())
    perda = float(ops["perda_total"].sum())

    def contar(situacao):
        return int((ops["situacao"] == situacao).sum())

    return {
        "kpis": {
            "total_ops": int(len(ops)),
            "excedidas": contar(STATUS_EXCEDIDA),
            "quebras": contar(STATUS_QUEBRA),
            "dentro": contar(STATUS_DENTRO),
            "pendentes": contar(STATUS_PENDENTE),
            **contar_status(ops["status_op"]),
            "maquinas": int(len(maquinas)),
            "divergencias": int(ops["divergencia"].sum()),
            "perda_pct": round(perda / producao * 100, 1) if producao > 0 else None,
        },
        "ops_recentes": [_resumo_op(r) for r in recentes.head(config.LIMITE_OPS_RECENTES).itertuples()],
        "excedidas_recentes": [_resumo_op(r) for r in excedidas.head(config.LIMITE_OPS_ATENCAO).itertuples()],
        "quebras_recentes": [_resumo_op(r) for r in quebras.head(config.LIMITE_OPS_ATENCAO).itertuples()],
        "maquinas": [{"nome": r.nome, "planta": _ou_none(r.planta), "quantidade_ops": int(r.n_ops),
                      "n_excedidas": int(r.n_excedidas), "n_quebras": int(r.n_quebras), "n_abertas": int(r.n_abertas),
                      "n_encerradas": int(r.n_encerradas)}
                     for r in maquinas.head(config.LIMITE_MAQUINAS).itertuples()],
    }


def diagnostico_maquinas():
    """Ajuda a manter o mapa Produção -> Apontamentos: nomes que não casam entre as fontes.

    Não sugere equivalências nem as aplica — só mostra o que sobrou de cada lado.
    """
    indice = obter_indice()
    nomes_producao = sorted(set(indice.producao["maquina"].dropna()))
    nomes_apontamentos = set(indice.apontamentos["maquina"].dropna())
    alvos = {obter_nome_apontamentos(n) for n in nomes_producao}

    ops_producao = indice.producao.dropna(subset=["maquina"]).drop_duplicates(["op", "maquina"]).groupby("maquina").size()
    ops_apontamentos = indice.apontamentos.dropna(subset=["maquina"]).drop_duplicates(["op", "maquina"]).groupby("maquina").size()

    return {
        "producao_sem_par_no_apontamentos": [
            {"nome": n, "procurado_no_apontamentos": obter_nome_apontamentos(n), "ops": int(ops_producao.get(n, 0)),
             "mapeado": tem_mapeamento(n)}
            for n in nomes_producao if obter_nome_apontamentos(n) not in nomes_apontamentos],
        "apontamentos_sem_par_no_producao": [
            {"nome": n, "ops": int(ops_apontamentos.get(n, 0)), "conhecida": so_no_apontamentos(n)}
            for n in sorted(nomes_apontamentos) if n not in alvos],
        # O cadastro dos dados que estão no ar (o do código + as regras da tela, como estavam na carga).
        "so_no_apontamentos_conhecidas": sorted(cadastro().so_no_apontamentos),
        "equivalencias_cadastradas": [{"producao": p, "apontamentos": m} for p, m in cadastro().mapa.items()],
        # Máquinas dos dados sem planta no cadastro (maquinas.PLANTA_DA_MAQUINA + regras): as OPs delas só aparecem em "Ambas".
        "sem_planta": [{"nome": r.nome, "ops": int(r.n_ops)}
                       for r in indice.maquinas.itertuples() if planta_da_maquina(r.nome) is None],
        # Máquinas do sistema de produção sem setor (CodSetor vazio nos trechos e nas linhas): ficam fora de todo filtro de setor.
        "sem_setor": [{"nome": n, "ops": int(ops_producao.get(n, 0))}
                      for n in nomes_producao if n not in setores.de_indice(indice)["mapa"]],
    }


def diagnostico_colunas():
    """Colunas lidas e ignoradas de cada base (para conferir se a coluna certa foi usada)."""
    from backend.services.dados import colunas_lidas
    obter_indice()
    return colunas_lidas()
