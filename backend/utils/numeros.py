"""Formatação de números no padrão brasileiro."""


def fmt(n):
    return f"{n:,}".replace(",", ".")
