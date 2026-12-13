"""Exportar detalhado ("Todos os dados detalhados"): o registro mais fino da tela, com os filtros dela, numa Tabela do
Excel para filtrar, ordenar e montar tabela dinâmica (design em
docs/superpowers/specs/2026-11-09-exportar-detalhado-e-filtros-que-viajam-design.md).

Diferente do exportar.py (que escreve o que a tela já desenhou), aqui o servidor lê o recorte do índice em memória, o
MESMO que a tela usa (setup._recorte): a soma da base é a da tela (a aba Filtros traz a conferência). Nunca vai ao
banco. Nunca sai arquivo pela metade: acima do limite do Excel, erro com o número de linhas.

Todas as telas usam as mesmas colunas-chave (CHAVES), com os mesmos nomes: o Excel liga bases de telas diferentes.
Tela nova = uma função em TELAS (e `detalhado: true` na entrada dela em TELAS_ANALISE, app.js).
"""
import re
import warnings
from datetime import datetime
from io import BytesIO

import numpy as np
import pandas as pd
from openpyxl import Workbook
from openpyxl.cell import WriteOnlyCell
from openpyxl.utils import get_column_letter
from openpyxl.worksheet.table import Table, TableColumn, TableStyleInfo

from backend.services import analises, materiais, regras, setores, setup
from backend.services.exportar import LIMITE_TEXTO, ErroExportar, _escrever, _sem_controle
from backend.services.maquinas import PLANTAS, planta_da_maquina
from backend.services.rastreio import TIPOS_CARTAO

LIMITE_LINHAS = 1048575          # o Excel tem 1.048.576 linhas; uma é o cabeçalho
BLOCO_DE_ESCRITA = 20000         # linhas convertidas por vez (memória)
CHAVES = ("OP", "Máquina", "Dia de produção", "Turno", "Bloco (OP × Máquina)")
OP_INTEIRA = "(OP inteira)"
FORMATOS = {"data": "dd/mm/yyyy", "datahora": "dd/mm/yyyy hh:mm", "decimal": "#,##0.0", "inteiro": "#,##0",
            "pct": "0.0%", "minutos": "[h]:mm"}   # minutos -> tempo do Excel (dias), nunca hora decimal
ROTULOS_FILTROS = {"planta": "Planta", "maquina": "Máquina", "setor": "Setor", "faca": "Faca", "cliente": "Cliente",
                   "produto": "Produto", "op": "OP", "turno": "Turno", "operador": "Operador", "status": "Status da OP",
                   "turma": "Turma", "material": "Material", "lote": "Lote", "tipo": "Só estes tipos",
                   "tipo_excluir": "Tipos tirados da análise", "turno_producao": "Horário do turno"}
ORIGENS = {"planejado": "Na arte", "consumido": "Consumido (requisição − devolução)", "produzido": "Produzido"}


def _coluna(titulo, valores, tipo="texto"):
    return {"titulo": titulo, "valores": valores, "tipo": tipo}


def _texto(serie):
    """Texto limpo para o Excel (um valor DIFERENTE por vez); vazio = None."""
    serie = pd.Series(serie).astype(object)
    # Só textos na tabela de troca: None e NaN juntos virariam duas chaves "vazias" e o pandas recusa o .map.
    textos = {v: _sem_controle(v)[:LIMITE_TEXTO] or None for v in pd.unique(serie) if isinstance(v, str)}
    saida = serie.map(lambda v: textos[v] if isinstance(v, str) else (None if pd.isna(v) else str(v))).astype(object)
    return saida.where(saida.notna(), None)          # o .map devolve NaN no lugar de None: a célula tem de ficar vazia


def _valores(coluna):
    """A coluna -> lista de valores prontos para a célula (Python puro; vazio/NaN/NaT = None)."""
    valores, tipo = pd.Series(coluna["valores"]), coluna["tipo"]
    if tipo == "texto":
        return _texto(valores).tolist()
    if tipo == "simnao":
        return valores.map({True: "Sim", False: "Não"}).astype(object).where(valores.notna(), None).tolist()
    if tipo in ("data", "datahora"):
        datas = pd.to_datetime(valores, errors="coerce")
        return [None if pd.isna(d) else d.to_pydatetime() for d in datas]
    numeros = pd.to_numeric(valores, errors="coerce").astype(float)
    if tipo == "minutos":
        numeros = numeros / 1440                     # o Excel guarda tempo em dias: mostra h:mm e soma
    return numeros.astype(object).where(numeros.notna(), None).tolist()


def _hm(minutos):
    """Minutos -> "10h30" (horas nunca decimais)."""
    total = int(round(float(minutos)))
    return f"{total // 60}h{total % 60:02d}"


def _larguras(colunas, amostra=500):
    larguras = []
    for c in colunas:
        if c["tipo"] in FORMATOS or c["tipo"] == "simnao":
            larguras.append(max(len(c["titulo"]), 16 if c["tipo"] == "datahora" else 11))
            continue
        maior = max((len(str(v)) for v in pd.Series(c["valores"]).head(amostra) if isinstance(v, str)), default=0)
        larguras.append(max(len(c["titulo"]), maior))
    return [min(max(l + 2, 8), 60) for l in larguras]


def _nome_da_tabela(nome):
    return re.sub(r"[^A-Za-z0-9_]", "", nome) or "Dados"


def escrever_tabela(livro, nome, colunas):
    """Uma aba com uma Tabela do Excel (autofiltro, faixas), escrita em fluxo, BLOCO_DE_ESCRITA linhas por vez."""
    titulos = [c["titulo"] for c in colunas]
    if len(set(titulos)) != len(titulos):
        raise ValueError(f"Colunas repetidas na aba {nome}.")        # a Tabela do Excel recusaria o arquivo
    n = len(colunas[0]["valores"]) if colunas else 0
    aba =livro.create_sheet(nome)
    for i, largura in enumerate(_larguras(colunas), start=1):
        aba.column_dimensions[get_column_letter(i)].width = largura
    aba.freeze_panes = "A2"
    aba.append(titulos)
    formatos = [FORMATOS.get(c["tipo"]) for c in colunas]
    for inicio in range(0, n, BLOCO_DE_ESCRITA):
        partes = [_valores({**c, "valores": pd.Series(c["valores"]).iloc[inicio:inicio + BLOCO_DE_ESCRITA]})
                  for c in colunas]
        for linha in zip(*partes):
            saida = []
            for valor, formato in zip(linha, formatos):
                if valor is not None and (formato or (isinstance(valor, str) and valor[:1] == "=")):
                    celula = WriteOnlyCell(aba, value=valor)
                    if formato:
                        celula.number_format = formato
                    else:
                        celula.data_type = "s"          # "=..." é texto, nunca fórmula
                    saida.append(celula)
                else:
                    saida.append(valor)
            aba.append(saida)
    if n:
        tabela = Table(displayName=_nome_da_tabela(nome), ref=f"A1:{get_column_letter(len(colunas))}{n + 1}")
        tabela.tableStyleInfo = TableStyleInfo(name="TableStyleMedium2", showRowStripes=True)
        tabela.tableColumns = [TableColumn(id=i, name=t) for i, t in enumerate(titulos, start=1)]
        with warnings.catch_warnings():        # "add table columns manually": é o que a linha de cima faz
            warnings.simplefilter("ignore", UserWarning)
            aba.add_table(tabela)
    return n


# ------------------------------------------------------------------ colunas comuns

def _chaves(t):
    """As colunas-chave, iguais em toda exportação detalhada (CHAVES)."""
    bloco = t["op"].astype(object).where(t["op"].isna(), t["op"].astype(str) + " · " + t["maquina"].astype(str))
    return [_coluna(CHAVES[0], t["op"]), _coluna(CHAVES[1], t["maquina"]), _coluna(CHAVES[2], t["_dia"], "data"),
            _coluna(CHAVES[3], t["_turno"]), _coluna(CHAVES[4], bloco)]


def _onde(indice, maquinas):
    mapa = setores.de_indice(indice).get("mapa", {})
    unicas = pd.unique(maquinas.dropna())
    planta = {m: PLANTAS.get(planta_da_maquina(m)) for m in unicas}
    return [_coluna("Setor", maquinas.map(mapa)), _coluna("Planta", maquinas.map(planta))]


def _da_op(indice, ops):
    o = indice.ops_por_numero
    pega = lambda c: o[c].reindex(ops).to_numpy() if c in o else None  # noqa: E731
    return [_coluna("Status da OP", pega("status_op")), _coluna("Emissão da OP", pega("dt_emissao"), "data"),
            _coluna("Encerramento da OP", pega("dt_encerramento"), "data"),
            _coluna("Quantidade solicitada", pega("qtd_solicitada"), "inteiro"),
            _coluna("Quantidade entregue (CPA)", pega("qtd_entregue"), "inteiro")]


def _da_op_na_maquina(indice, ops, maquinas):
    """Os números da OP inteira na máquina (os da página da OP): repetidos em cada linha, não se somam."""
    maq = indice.maq.drop_duplicates(["op", "maquina"]).set_index(["op", "maquina"])
    chaves = pd.MultiIndex.from_arrays([ops.to_numpy(dtype=object), maquinas.to_numpy(dtype=object)])
    pega = lambda c: maq[c].reindex(chaves).to_numpy(dtype=float)  # noqa: E731
    produzida, perda = pega("producao_producao"), pega("perda")
    with np.errstate(divide="ignore", invalid="ignore"):
        perda_pct = np.where(produzida > 0, perda / produzida, np.nan)
    return [_coluna(f"Planejado na máquina {OP_INTEIRA}", pega("qtd_planejada"), "inteiro"),
            _coluna(f"Produzida na máquina {OP_INTEIRA}", produzida, "inteiro"),
            _coluna(f"Peças boas na máquina {OP_INTEIRA}", pega("pecas_boas"), "inteiro"),
            _coluna(f"Perda na máquina {OP_INTEIRA}", perda, "inteiro"),
            _coluna(f"Perda % na máquina {OP_INTEIRA}", perda_pct, "pct")]


def _juntar(linhas, coluna):
    """OP -> "A; B; C" (sem repetir, na ordem)."""
    com = linhas.dropna(subset=[coluna])
    return com.groupby("op")[coluna].agg(lambda s: "; ".join(dict.fromkeys(s)))


def _materiais(indice, ops):
    """(colunas concatenadas por linha, aba "Materiais da OP" ou None, aviso ou None)."""
    m = materiais.de_indice(indice)
    titulos = ("Arte (estrutura)", "Cartões consumidos", "Lotes de cartão", "Tintas e vernizes na arte",
               "Lotes produzidos")
    if m is None:
        vazio = [None] * len(ops)
        return [_coluna(t, vazio) for t in titulos], None, materiais.indisponivel(indice)
    linhas = m["linhas"][m["linhas"]["op"].isin(set(ops.dropna()))]
    consumido = linhas[linhas["origem"] == "consumido"]
    cartao = consumido[consumido["tipo_material"].isin(TIPOS_CARTAO)]
    tintas = linhas[(linhas["origem"] == "planejado")
                    & linhas["grupo"].isin(materiais.GRUPOS_TINTA | materiais.GRUPOS_VERNIZ)]
    produzido = linhas[linhas["origem"] == "produzido"]
    arte = pd.Series({op: a["estrutura"] for op, a in m["arte"].items()}, dtype=object)
    por_linha = [arte, _juntar(cartao, "item"), _juntar(cartao[cartao["_lote"].notna()], "lote"), _juntar(tintas, "item"),
                 _juntar(produzido[produzido["_lote"].notna()], "lote")]
    colunas = [_coluna(t, s.reindex(ops).to_numpy() if len(s) else [None] * len(ops)) for t, s in zip(titulos, por_linha)]

    detalhe = linhas[linhas["origem"].isin(tuple(ORIGENS))].sort_values(["op", "origem", "item", "lote"], kind="stable")
    tipo = np.select([detalhe["grupo"].isin(materiais.GRUPOS_TINTA), detalhe["grupo"].isin(materiais.GRUPOS_VERNIZ),
                      detalhe["tipo_material"].isin(TIPOS_CARTAO)], ["Tinta", "Verniz", "Cartão"], default=None)
    tipo = pd.Series(tipo, index=detalhe.index, dtype=object).fillna(detalhe["tipo_material"])
    aba = [_coluna("OP", detalhe["op"]), _coluna("Origem", detalhe["origem"].map(ORIGENS)),
           _coluna("Item", detalhe["item"]), _coluna("Descrição", detalhe["descricao"]), _coluna("Grupo", detalhe["grupo"]),
           _coluna("Tipo", tipo), _coluna("Posição (torre)", detalhe["posicao"]), _coluna("Lado", detalhe["lado"]),
           _coluna("Lote", detalhe["lote"]), _coluna("Quantidade", detalhe["quantidade"], "decimal"),
           _coluna("Unidade", detalhe["unidade"]), _coluna("Data", detalhe["data"], "data")]
    return colunas, aba, None


# ------------------------------------------------------------------ telas

def _setup(indice, args):
    """Setup: um código lançado por linha (os trechos do recorte da tela, com os mesmos filtros)."""
    turno_producao = (args.get("turno_producao") or "").strip()
    if turno_producao not in setup.TURNO_PRODUCAO:
        raise analises.ErroAnalise("Turno do sistema de produção inválido. Use: dentro, fora ou vazio.")
    try:
        setup.trechos_de_setup(indice)
    except setup.SetupIndisponivel as exc:
        raise ErroExportar(str(exc)) from None
    f = analises.filtros_de(args)
    periodo = analises.resolver_periodo(indice, f)
    trechos, trocas = setup._recorte(indice, f, analises.valores(args.get("tipo", "")),
                                     analises.valores(args.get("tipo_excluir", "")), turno_producao, periodo)
    if trechos.empty:
        raise ErroExportar("Nenhum código de setup com esses filtros: nada para exportar.")
    t = trechos.sort_values(["inicio", "maquina"], kind="stable").reset_index(drop=True)
    limite = regras.valor("paradas_setup.setup_trecho_suspeito_min")
    da_materia, aba_materiais, aviso = _materiais(indice, t["op"])
    dados = [
        *_chaves(t),
        _coluna("Início", t["inicio"], "datahora"), _coluna("Fim", t["fim"], "datahora"),
        _coluna("Duração (h:mm)", t["minutos"], "minutos"), _coluna("Código lançado", t["tipo"]),
        _coluna("Detalhe", t["detalhe"]), _coluna("Grupo no sistema de produção", t["grupo"]),
        _coluna("Classificação no sistema de produção", t["classificacao"]), _coluna("Fora do turno", t["fora_turno"], "simnao"),
        _coluna(f"Código acima de {limite} min", t["suspeito"], "simnao"),
        _coluna("Sem OP", t["sem_op"], "simnao"), _coluna("Turma", t["turma"]), _coluna("Operador", t["_operador"]),
        *_onde(indice, t["maquina"]),
        _coluna("Faca", t["faca"]), _coluna("Cliente", t["cliente"]), _coluna("Grupo do cliente no sistema de produção", t["cliente_producao"]),
        _coluna("Produto", t["produto"]),
        *_da_op(indice, t["op"]), *_da_op_na_maquina(indice, t["op"], t["maquina"]), *da_materia,
    ]
    conferencia = [["Linhas na aba Dados (códigos lançados)", len(t)],
                   ["Tempo total de setup, o mesmo da tela (h:mm)", _hm(t["minutos"].sum())],
                   ["Blocos de Setup (OP × máquina)", len(trocas)],
                   ["Atenção", f"As colunas com \"{OP_INTEIRA}\" repetem o número da OP inteira naquela máquina em "
                               "cada linha: não some essas colunas."]]
    if aviso:
        conferencia.append(["Materiais", f"Indisponíveis: {aviso}"])
    abas = [("Dados", dados)] + ([("Materiais da OP", aba_materiais)] if aba_materiais else [])
    return {"titulo": "Setup", "arquivo": "setup-detalhado", "periodo": periodo, "abas": abas,
            "conferencia": conferencia}


TELAS = {"setup": _setup}


def _filtros_da_capa(args, periodo):
    inicio, fim = periodo
    linhas = [["Período", "Tudo" if inicio is None else f"{inicio:%d/%m/%Y} a {fim:%d/%m/%Y}"]]
    for chave, rotulo in ROTULOS_FILTROS.items():
        valor = (args.get(chave) or "").strip()
        if valor:
            linhas.append([rotulo, PLANTAS.get(valor, valor) if chave == "planta" else ", ".join(analises.valores(valor))])
    return linhas


def planilha(indice, tela, args, emitido_por=None, agora=None):
    """(bytes do .xlsx, nome do arquivo) com todos os dados detalhados da tela, para os filtros da URL."""
    if tela not in TELAS:
        raise ErroExportar(f"Esta tela ainda não tem a exportação detalhada. Telas com ela: {', '.join(TELAS)}.")
    montado = TELAS[tela](indice, args)
    for nome, colunas in montado["abas"]:            # confere TODAS antes de escrever: nunca sai arquivo cortado
        n = len(colunas[0]["valores"])
        if n > LIMITE_LINHAS:
            raise ErroExportar(f"A aba {nome} teria {n:,} linhas e o Excel aceita até {LIMITE_LINHAS:,}: diminua o "
                               "período ou filtre mais. Nenhum arquivo foi gerado.".replace(",", "."))
    agora = agora or datetime.now()
    livro = Workbook(write_only=True)
    capa = [["Tela", f"{montado['titulo']} (todos os dados detalhados)"], ["Emitido em", agora.strftime("%d/%m/%Y %H:%M")]]
    if emitido_por:
        capa.append(["Emitido por", str(emitido_por)])
    capa += _filtros_da_capa(args, montado["periodo"])
    link = (args.get("link") or "").strip()[:500]
    if link:
        capa.append(["Link da tela", link])
    capa += [["", ""], ["Conferência", ""], *montado["conferencia"]]
    _escrever(livro.create_sheet("Filtros"), ["Item", "Valor"], capa, filtro=False)
    for nome, colunas in montado["abas"]:
        escrever_tabela(livro, nome, colunas)
    saida = BytesIO()
    livro.save(saida)
    return saida.getvalue(), f"{montado['arquivo']}-{agora:%Y-%m-%d}.xlsx"
