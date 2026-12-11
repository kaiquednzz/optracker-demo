"""Funções pequenas para padronizar textos (usadas na busca e nos cabeçalhos)."""
import re
import unicodedata


def normalizar_texto(texto) -> str:
    """Tira acentos, coloca em minúsculo e apara espaços: "Máquina X " -> "maquina x"."""
    if texto is None:
        return ""
    decomposto = unicodedata.normalize("NFKD", str(texto))
    sem_acento = "".join(c for c in decomposto if not unicodedata.combining(c))
    return sem_acento.casefold().strip()


def normalizar_cabecalho(texto) -> str:
    """Igual ao anterior, mas remove também espaços e símbolos: "Qtd. Total" -> "qtdtotal"."""
    return re.sub(r"[^a-z0-9]", "", normalizar_texto(texto))


def termos_da_busca(texto) -> list:
    """Quebra o que o usuário digitou em termos. "313.739 ems" -> ["900001", "ems"].

    Número com ponto de milhar (313.739) vira 900001, para colar OP formatada funcionar.
    """
    termos = []
    for termo in normalizar_texto(texto).split():
        if re.fullmatch(r"\d{1,3}(\.\d{3})+", termo):
            termo = termo.replace(".", "")
        termos.append(termo)
    return termos
