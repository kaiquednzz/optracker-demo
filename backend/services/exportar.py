"""Exportar para Excel (.xlsx): o que a tela de análise está mostrando, com os filtros aplicados, uma aba por visual.

A tela já tem os números: cada visual sabe dar o cabeçalho e as linhas (os mesmos do "Ver como tabela" e do CSV).
Ela manda tudo num POST e aqui só vira planilha — nada é recalculado nem lido do banco. A primeira aba diz de onde
veio: a tela, os filtros, quando e por quem foi emitida.

Os valores chegam como a tela os escreve (formato brasileiro). Para o Excel somar e ordenar:
- "1.234" / "12,5" / "-3" viram número; "12,5%" vira 12,5 % (número com formato de porcentagem);
- "30/09/2026" e "30/09/2026 14:05" viram data;
- código com zero à esquerda ("00737813", um lote) continua texto, e texto nunca vira fórmula (um valor começando
  com "=" fica texto: a planilha não executa nada vindo dos dados);
- caractere de controle que o Excel não aceita (vindo de algum texto do banco) sai do texto, em vez de derrubar o arquivo.

Memória: o arquivo é escrito em fluxo (openpyxl `write_only`): as células vão direto para o .xlsx, sem um objeto por
célula na memória. Medido com 560 mil células (o limite é 600 mil): +172 MB no modo normal, +29 MB assim.
"""
import re
from datetime import datetime
from io import BytesIO

from openpyxl import Workbook
from openpyxl.cell import WriteOnlyCell
from openpyxl.cell.cell import ILLEGAL_CHARACTERS_RE
from openpyxl.styles import Alignment, Font, PatternFill
from openpyxl.utils import get_column_letter

LIMITE_ABAS = 30
LIMITE_LINHAS = 20000           # por aba (as listas das telas param em ~3.000)
LIMITE_CELULAS = 600000         # no arquivo todo
LIMITE_TEXTO = 32767            # o máximo de uma célula do Excel
_NUMERO = re.compile(r"^[-−]?(?:\d{1,3}(?:\.\d{3})+|\d+)(?:,\d+)?$")
_PORCENTO = re.compile(r"^[-−]?\d+(?:,\d+)?\s?%$")
_DATA = re.compile(r"^(\d{2})/(\d{2})/(\d{4})(?:\s+(\d{2}):(\d{2}))?$")
_PROIBIDOS_NO_NOME = re.compile(r"[\[\]:*?/\\]")
# Horas SEMPRE em horas e minutos, nunca decimais (pedido do usuário, 2026-11-17: "sempre trate horário como normal,
# sem ser decimal, em todo o projeto"). No Excel, a duração vira tempo de verdade: número em dias com o formato
# [h]:mm (mostra 10:30, passa de 24 h e o Excel soma). Duração negativa (saldo) vira texto "−2h15": o Excel não
# mostra tempo negativo.
FORMATO_HORAS = "[h]:mm"
_HORAS_TEXTO = re.compile(r"^([-−]?)(\d{1,3}(?:\.\d{3})*|\d+)h(\d{2})$")
_MINUTOS_TEXTO = re.compile(r"^([-−]?)(\d+)(?:,(\d+))? min$")
_COLUNA_EM_HORAS = re.compile(r"\(h\)\s*$|^(saldo de )?horas\b|\bhoras em produ|\bhoras padr|^saldo \(h\)", re.I)
_COLUNA_EM_MINUTOS = re.compile(r"\(min\)\s*$|^minutos$", re.I)


class ErroExportar(ValueError):
    """Pedido de exportação inválido (vira 400 com a mensagem)."""


def unidade_de_tempo(titulo):
    """"h" se a coluna é uma duração em horas decimais, "min" se em minutos, ou None (pelo título da coluna). Coluna
    de porcentagem ou de velocidade (peças/h) nunca é tempo."""
    texto = str(titulo or "").strip()
    if "%" in texto or "/h" in texto:
        return None
    if _COLUNA_EM_MINUTOS.search(texto):
        return "min"
    if _COLUNA_EM_HORAS.search(texto):
        return "h"
    return None


def titulo_da_coluna(titulo):
    """O título com a unidade do Excel: "Tempo parado (h)" -> "Tempo parado (h:mm)"."""
    texto = str(titulo)
    if not unidade_de_tempo(texto):
        return texto
    texto = re.sub(r"\s*\((h|min)\)\s*$", "", texto, flags=re.I)
    return "Duração (h:mm)" if texto.lower() == "minutos" else f"{texto} (h:mm)"


def _horas_minutos(horas):
    total = round(abs(horas) * 60)
    return f"{'−' if horas < 0 and total else ''}{total // 60}h{total % 60:02d}"


def duracao_da_celula(horas):
    """Horas (número) -> (valor, formato) do Excel em h:mm."""
    if horas is None:
        return None, None
    if horas < 0:
        return _horas_minutos(horas), None
    return horas / 24, FORMATO_HORAS


def valor_da_celula(valor, unidade=None):
    """(valor para o Excel, formato do número ou None). Texto da tela -> número/data quando for um.
    `unidade` = "h" ou "min" quando a coluna é uma duração (unidade_de_tempo): o número vira h:mm."""
    if valor is None:
        return None, None
    if unidade and not isinstance(valor, bool):
        numero = None
        if isinstance(valor, (int, float)):
            numero = float(valor)
        else:
            bruto = str(valor).strip()
            if _NUMERO.match(bruto):
                numero = float(bruto.replace("−", "-").replace(".", "").replace(",", "."))
        if numero is not None:
            return duracao_da_celula(numero / 60 if unidade == "min" else numero)
    if isinstance(valor, str):
        horas = _HORAS_TEXTO.match(valor.strip())
        if horas:
            sinal, h, m = horas.groups()
            return duracao_da_celula((-1 if sinal else 1) * (int(h.replace(".", "")) + int(m) / 60))
        minutos = _MINUTOS_TEXTO.match(valor.strip())
        if minutos:
            sinal, m, frac = minutos.groups()
            return duracao_da_celula((-1 if sinal else 1) * float(f"{m}.{frac or 0}") / 60)
    if isinstance(valor, bool):
        return ("Sim" if valor else "Não"), None
    if isinstance(valor, (int, float)):
        return valor, None
    texto = _sem_controle(str(valor)).strip()[:LIMITE_TEXTO]
    if not texto:
        return None, None
    if _NUMERO.match(texto):
        inteiro = texto.lstrip("-−").split(",")[0]
        if not (len(inteiro) > 1 and inteiro.startswith("0")):       # "00737813" é código, não número
            numero = float(texto.replace("−", "-").replace(".", "").replace(",", "."))
            return (int(numero) if numero.is_integer() and "," not in texto else numero), None
    if _PORCENTO.match(texto):
        numero = float(texto.replace("−", "-").replace("%", "").strip().replace(",", "."))
        return numero / 100, "0.0%"
    data = _DATA.match(texto)
    if data:
        dia, mes, ano, hora, minuto = data.groups()
        try:
            quando = datetime(int(ano), int(mes), int(dia), int(hora or 0), int(minuto or 0))
            return quando, "dd/mm/yyyy hh:mm" if hora else "dd/mm/yyyy"
        except ValueError:
            pass
    return texto, None


def _sem_controle(texto):
    """Tira os caracteres de controle que o Excel não aceita (o openpyxl recusaria o arquivo inteiro)."""
    return ILLEGAL_CHARACTERS_RE.sub("", texto)


def _nome_da_aba(nome, usados):
    base = _PROIBIDOS_NO_NOME.sub(" ", _sem_controle(str(nome or "Dados"))).strip()[:31] or "Dados"
    nome, n = base, 2
    while nome.lower() in usados:
        sufixo = f" ({n})"
        nome, n = base[:31 - len(sufixo)] + sufixo, n + 1
    usados.add(nome.lower())
    return nome


def _larguras(cabecalho, linhas):
    """Largura de cada coluna (caracteres): o maior texto da coluna, 10 para número com formato (data, %)."""
    larguras = [len(titulo_da_coluna(titulo)) for titulo in cabecalho]
    unidades = [unidade_de_tempo(t) for t in cabecalho]
    for linha in linhas:
        for coluna, bruto in enumerate(linha):
            valor, formato = valor_da_celula(bruto, unidades[coluna] if coluna < len(unidades) else None)
            largura = 10 if formato else len(str(valor if valor is not None else ""))
            if coluna >= len(larguras):
                larguras.append(largura)
            elif largura > larguras[coluna]:
                larguras[coluna] = largura
    return larguras


def _escrever(aba, cabecalho, linhas, filtro=True):
    """Escreve uma aba em fluxo: as larguras (que precisam vir antes das linhas) numa primeira passada, depois as
    linhas, uma a uma, direto para o arquivo."""
    larguras = _larguras(cabecalho, linhas)
    for coluna, largura in enumerate(larguras, start=1):
        aba.column_dimensions[get_column_letter(coluna)].width = min(max(largura + 2, 8), 60)
    aba.freeze_panes = "A2"
    negrito, fundo = Font(bold=True, color="FFFFFF"), PatternFill("solid", fgColor="1F4E79")
    alinhamento = Alignment(vertical="center", wrap_text=True)
    titulos = []
    unidades = [unidade_de_tempo(t) for t in cabecalho]
    for titulo in cabecalho:
        celula = WriteOnlyCell(aba, value=_sem_controle(titulo_da_coluna(titulo)))
        celula.font, celula.fill, celula.alignment = negrito, fundo, alinhamento
        titulos.append(celula)
    aba.append(titulos)
    for linha in linhas:
        saida = []
        for coluna, bruto in enumerate(linha):
            valor, formato = valor_da_celula(bruto, unidades[coluna] if coluna < len(unidades) else None)
            if isinstance(valor, str) or formato:
                celula = WriteOnlyCell(aba, value=valor)
                if isinstance(valor, str):
                    celula.data_type = "s"            # "=..." é texto, nunca fórmula
                if formato:
                    celula.number_format = formato
                saida.append(celula)
            else:
                saida.append(valor)
        aba.append(saida)
    if filtro and linhas:
        aba.auto_filter.ref = f"A1:{get_column_letter(max(len(larguras), 1))}{len(linhas) + 1}"


def planilha(pedido, emitido_por=None, agora=None, confiavel=False):
    """Pedido da tela -> (bytes do .xlsx, nome do arquivo).

    pedido = {"titulo": "Atendimento", "arquivo": "atendimento", "filtros": [["Período", "Últimos 30 dias"], ...],
              "abas": [{"nome": "Por OP", "cabecalho": [...], "linhas": [[...], ...]}, ...]}
    `confiavel` = as linhas foram montadas pelo próprio servidor (lista de OPs, até config.LIMITE_EXPORTACAO): os
    limites de linhas e células, que protegem contra o corpo enviado pela tela, não se aplicam."""
    if not isinstance(pedido, dict):
        raise ErroExportar("Pedido de exportação inválido.")
    abas = [a for a in (pedido.get("abas") or []) if isinstance(a, dict) and a.get("cabecalho")]
    if not abas:
        raise ErroExportar("Nada para exportar nesta tela.")
    if len(abas) > LIMITE_ABAS:
        raise ErroExportar(f"No máximo {LIMITE_ABAS} abas por arquivo.")
    celulas = 0
    for aba in abas:
        if not isinstance(aba.get("linhas", []), list) or not isinstance(aba["cabecalho"], list):
            raise ErroExportar("Pedido de exportação inválido.")
        if len(aba.get("linhas") or []) > LIMITE_LINHAS and not confiavel:
            raise ErroExportar(f"Mais de {LIMITE_LINHAS:,} linhas numa aba.".replace(",", "."))
        celulas += len(aba["cabecalho"]) * (len(aba.get("linhas") or []) + 1)
    if celulas > LIMITE_CELULAS and not confiavel:
        raise ErroExportar("Dados demais para um arquivo: filtre um período menor.")

    agora = agora or datetime.now()
    titulo = str(pedido.get("titulo") or "OPTracker")[:100]
    livro = Workbook(write_only=True)
    usados = {"filtros"}
    filtros = [linha for linha in (pedido.get("filtros") or []) if isinstance(linha, (list, tuple)) and len(linha) == 2]
    linhas_capa = [["Tela", titulo], ["Emitido em", agora.strftime("%d/%m/%Y %H:%M")]]
    if emitido_por:
        linhas_capa.append(["Emitido por", str(emitido_por)])
    linhas_capa += [[str(r), str(v)] for r, v in filtros]
    _escrever(livro.create_sheet("Filtros"), ["Item", "Valor"], linhas_capa, filtro=False)
    for aba in abas:
        folha = livro.create_sheet(_nome_da_aba(aba.get("nome"), usados))
        _escrever(folha, aba["cabecalho"], [l if isinstance(l, list) else [l] for l in (aba.get("linhas") or [])])
    saida = BytesIO()
    livro.save(saida)
    nome = re.sub(r"[^A-Za-z0-9_-]+", "-", str(pedido.get("arquivo") or "optracker")).strip("-")[:60] or "optracker"
    return saida.getvalue(), f"{nome}-{agora:%Y-%m-%d}.xlsx"
