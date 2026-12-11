"""Configurações do sistema: rankings (a tela Configurações de antes).

A margem NÃO é configuração: é fixa, config.MARGEM_ACEITAVEL (3% para todas as OPs; o % do cadastro
não é lido — decisão do usuário, 2026-10-08).

Desde a entrega das regras editáveis, os valores vivem no registro de regras (`services/regras.py`, grupo `rankings`,
arquivo `regras.json`); este módulo mantém a interface de antes (`obter`, `salvar`, `restaurar`) para quem já a usa.
O `configuracoes.json` antigo é migrado pelo registro na primeira leitura e fica no disco (o histórico antigo continua
legível). Valem para TODOS e cada alteração fica no registro de alterações com o computador de onde veio.

Este módulo não depende do índice nem das rotas, para poder ser usado por qualquer um deles.
"""
from dataclasses import dataclass, replace

from backend import config
from backend.services import regras
from backend.services.regras import ErroRegra

NOME_ARQUIVO = "configuracoes.json"     # o arquivo de antes (só migrado; o histórico antigo segue legível)
LIMITE_HISTORICO = 100
MOTIVO = "Alterado em Configurações"
MOTIVO_RESTAURAR = "Restaurar padrões"


class ErroConfiguracao(ValueError):
    """Valor inválido. A mensagem já está em português e pode ser mostrada na tela."""


# campo -> (rótulo, tipo, mínimo, máximo, função que devolve o padrão)
CAMPOS = {
    "ranking_producao_minima": ("Produção mínima nos rankings (peças)", int, 0, 1_000_000,
                                lambda: config.RANKING_PRODUCAO_MINIMA),
    "ranking_itens": ("Itens nos rankings", int, 3, 25, lambda: config.LIMITE_GRAFICO_MAQUINAS),
    "setup_trocas_minimas": ("Blocos de setup mínimos para a média nos rankings", int, 1, 1000,
                             lambda: config.SETUP_TROCAS_MINIMAS),
}

# campo antigo -> a regra que ele alimenta. A tela antiga só conhece estes três: `paradas_minimas` e
# `entregas_minimas` (que a migração copia uma vez do mínimo de setup) só mudam pela tela de regras.
REGRAS_DO_CAMPO = {
    "ranking_producao_minima": "rankings.producao_minima",
    "ranking_itens": "rankings.itens",
    "setup_trocas_minimas": "rankings.blocos_minimos",
}


@dataclass(frozen=True)
class Configuracao:
    ranking_producao_minima: int
    ranking_itens: int
    setup_trocas_minimas: int
    historico: tuple = ()

    def valores(self):
        return {nome: getattr(self, nome) for nome in CAMPOS}


def padroes():
    return {nome: definicao[4]() for nome, definicao in CAMPOS.items()}


def limites():
    return {nome: {"rotulo": regras._regra(REGRAS_DO_CAMPO[nome]).rotulo, "tipo": "inteiro" if t is int else "decimal",
                   "minimo": mn, "maximo": mx, "padrao": padrao()} for nome, (_r, t, mn, mx, padrao) in CAMPOS.items()}


def recarregar_do_disco():
    """Esquece o que está em memória (usado ao trocar de pasta e nos testes)."""
    regras.recarregar_do_disco()


# ------------------------------------------------------------------ leitura

def obter():
    """Configuração atual, sem o histórico (é lida a cada cálculo de tela: tem de ser barata)."""
    return Configuracao(ranking_producao_minima=regras.valor("rankings.producao_minima"),
                        ranking_itens=regras.valor("rankings.itens"),
                        setup_trocas_minimas=regras.valor("rankings.blocos_minimos"))


def _linha_do_historico(e):
    if e.get("antigo"):
        return {"quando": e.get("quando"), "quem": e.get("quem"), "campo": e.get("campo"),
                "de": str(e.get("antes")), "para": str(e.get("depois"))}
    try:
        campo = regras._regra(e.get("id")).rotulo
    except KeyError:
        campo = str(e.get("id"))
    if e.get("motivo") == MOTIVO_RESTAURAR:
        campo = f"Restaurar padrões: {campo}"
    return {"quando": e.get("quando"), "quem": e.get("quem"), "campo": campo,
            "de": str(e.get("antes")), "para": str(e.get("depois"))}


def com_historico():
    """A configuração atual com o histórico (as alterações dos rankings, as mais novas primeiro)."""
    eventos = regras.historico(limite=LIMITE_HISTORICO, grupos={"rankings"})
    return replace(obter(), historico=tuple(_linha_do_historico(e) for e in eventos))


# ------------------------------------------------------------------ alteração

def _alterar(mudancas, usuario, motivo, computador):
    try:
        regras.alterar("rankings", mudancas, motivo, usuario, computador)
    except ErroRegra as erro:
        raise ErroConfiguracao(str(erro)) from None


def salvar(novos, usuario, computador=None):
    """Valida TUDO antes de gravar: se um campo for inválido, nada é alterado."""
    mudancas = {}
    for nome, bruto in novos.items():
        if nome not in CAMPOS:
            raise ErroConfiguracao(f"Configuração desconhecida: {nome}.")
        mudancas[REGRAS_DO_CAMPO[nome]] = bruto
    if mudancas:
        _alterar(mudancas, usuario, MOTIVO, computador)
    return com_historico()


def restaurar(usuario, computador=None):
    """Volta os três campos desta tela aos valores padrão (as outras regras dos rankings ficam). O histórico é mantido."""
    padrao = {id_: regras.padrao(id_) for id_ in REGRAS_DO_CAMPO.values()}
    _alterar(padrao, usuario, MOTIVO_RESTAURAR, computador)
    return com_historico()


# ------------------------------------------------------------------ textos

def formatar_pct(valor):
    """5 -> "5"; 2.5 -> "2,5"."""
    return (f"{valor:.2f}".rstrip("0").rstrip(".")).replace(".", ",")


def texto_margens(acima, abaixo):
    """"5%" quando as duas margens são iguais; senão "2% para mais e 10% para menos"."""
    if acima == abaixo:
        return f"{formatar_pct(acima)}%"
    return f"{formatar_pct(acima)}% para mais e {formatar_pct(abaixo)}% para menos"
