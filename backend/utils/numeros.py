"""Conversões seguras de valores vindos de planilhas (que podem ser texto, número ou vazio)."""
import re
from decimal import Decimal

import pandas as pd


def para_numero(valor):
    """
    Converte qualquer valor de célula em float. Devolve None quando não dá.

    Aceita número puro (1250, 1250.5), Decimal (colunas numeric/decimal do banco) e texto no
    formato brasileiro ("1.250,50").
    """
    if valor is None or (not isinstance(valor, str) and pd.isna(valor)):
        return None
    # Decimal vira float direto: como texto, Decimal("250.000") seria lido como "250 mil".
    if isinstance(valor, (int, float, Decimal)):
        return float(valor)

    texto = str(valor).strip().replace(" ", "")
    if not texto:
        return None
    if "," in texto:
        # Formato brasileiro: o ponto separa milhares e a vírgula é o decimal.
        texto = texto.replace(".", "").replace(",", ".")
    elif re.fullmatch(r"-?\d{1,3}(\.\d{3})+", texto):
        # Só pontos no padrão de milhar ("1.250"): remove os pontos.
        texto = texto.replace(".", "")
    try:
        return float(texto)
    except ValueError:
        return None


def normalizar_op(valor):
    """Padroniza o número da OP como texto: 123456.0, " 123456 " e "123456" viram "123456"."""
    if valor is None or (not isinstance(valor, str) and pd.isna(valor)):
        return None
    if isinstance(valor, float) and valor.is_integer():
        valor = int(valor)
    texto = re.sub(r"\.0+$", "", str(valor).strip())
    return texto or None
