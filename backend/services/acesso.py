"""Permissões, cargos prontos e mapa das rotas.

Cada rota da API exige uma de três coisas (valor em ROTAS):
- LIVRE: qualquer um, sem login;
- LOGADO: qualquer usuário aprovado, seja qual for o cargo;
- um id de permissão (ou uma tupla de ids: basta ter UMA delas).

Rota nova = uma linha em ROTAS (o teste barra rota sem classificação).
A checagem de verdade é feita no servidor; esconder na tela é só conforto.
"""

LIVRE = "livre"
LOGADO = "logado"

# id -> (tipo, rótulo); a ordem é a da tela de cargos.
PERMISSOES = {
    "ver_inicio": ("ver", "Ver o Início"),
    "ver_ops": ("ver", "Ver OPs"),
    "ver_dia_a_dia": ("ver", "Ver Dia a dia"),
    "ver_analises": ("ver", "Ver Análises"),
    "ver_consultas": ("ver", "Ver Consultas"),
    "exportar": ("acao", "Exportar para Excel e CSV"),
    "atualizar": ("acao", "Atualizar os dados"),
    "area_tecnica": ("acao", "Área técnica"),
    "usuarios": ("acao", "Gerenciar usuários e cargos"),
    "editar_performance": ("editar", "Editar regras da Performance"),
    "editar_oee": ("editar", "Editar regras do OEE"),
    "editar_paradas_setup": ("editar", "Editar regras de Paradas e Setup"),
    "editar_rankings": ("editar", "Editar rankings"),
    "editar_telas": ("editar", "Editar regras de telas"),
    "editar_maquinas": ("editar", "Editar máquinas"),
    "editar_sistema": ("editar", "Editar regras do sistema"),
}

_VER = ("ver_inicio", "ver_ops", "ver_dia_a_dia", "ver_analises", "ver_consultas")

CARGOS_PRONTOS = {
    "admin": {"nome": "Admin", "permissoes": frozenset(PERMISSOES)},
    "excelencia": {
        "nome": "Excelência operacional",
        "permissoes": frozenset(_VER + ("exportar", "editar_performance", "editar_oee",
                                         "editar_paradas_setup", "editar_rankings", "editar_telas")),
    },
    "lideranca": {"nome": "Liderança", "permissoes": frozenset(_VER + ("exportar",))},
    "operador": {"nome": "Operador", "permissoes": frozenset({"ver_ops"})},
}

# As rotas de alterar regras deixam passar quem tem QUALQUER `editar_*`; a rota confere a permissão do grupo da regra.
EDITAR = tuple(p for p, (tipo, _) in PERMISSOES.items() if tipo == "editar")

_ROTAS_POR_EXIGENCIA = {
    LIVRE: (
        "/api/turno", "/api/status", "/api/ping", "/api/saude", "/api/sessao",
        "/api/login", "/api/logout", "/api/primeiro-acesso", "/api/pedir-acesso",
        "/api/pedir-acesso/nome", "/api/painel/estado", "/api/painel/computadores",
        "/api/painel/historico", "/api/painel/checagem", "/api/encerrar",  # as do painel têm chave própria
    ),
    LOGADO: ("/api/dashboard", "/api/facetas", "/api/ajuda/bancos", "/api/minha-senha", "/api/regras"),
    EDITAR: ("/api/regras/<grupo>", "/api/regras/<id>/padrao", "/api/regras/padrao", "/api/regras/<id>/anterior", "/api/regras/historico"),
    "ver_inicio": ("/api/analise/painel", "/api/analise/painel/opcoes", "/api/inicio"),
    ("ver_inicio", "ver_analises"): ("/api/analise/ranking",),
    "ver_ops": ("/api/ops/<numero>", "/api/ops/<numero>/entregas", "/api/ops/<numero>/arte",
                "/api/busca", "/api/sugestoes"),
    ("ver_ops", "ver_analises"): ("/artes/<estrutura>",),
    "ver_dia_a_dia": ("/api/resumo", "/api/resumo/visuais", "/api/resumo/pauta"),
    "ver_analises": (
        "/api/analise/atendimento", "/api/analise/atendimento/opcoes", "/api/analise/entregas",
        "/api/analise/entregas/sem-nf", "/api/analise/oee", "/api/analise/paradas",
        "/api/analise/paradas/opcoes", "/api/analise/perdas", "/api/analise/perdas/etapas",
        "/api/analise/perdas/etapas/opcoes", "/api/analise/perdas/opcoes",
        "/api/analise/performance", "/api/analise/performance/conta",
        "/api/analise/performance/opcoes", "/api/analise/setup", "/api/analise/setup/opcoes",
        "/api/analise/tintas", "/api/analise/tintas/opcoes",
    ),
    "ver_consultas": (
        "/api/rastreio/busca", "/api/rastreio/divergencias/<tipo>", "/api/rastreio/indicadores",
        "/api/rastreio/lote/<valor>", "/api/rastreio/material/<valor>", "/api/rastreio/nf/<valor>",
        "/api/rastreio/op/<valor>", "/api/rastreio/palete/<valor>", "/api/rastreio/tintas",
        "/api/comparar",
    ),
    "exportar": ("/api/exportar.xlsx", "/api/busca.csv", "/api/busca.xlsx", "/api/exportar/detalhado.xlsx"),  # o detalhado confere a tela
    "atualizar": ("/api/recarregar",),
    "area_tecnica": (
        "/api/diagnostico/desempenho", "/api/diagnostico/banco", "/api/diagnostico/memoria",
        "/api/diagnostico/limpar-respostas", "/api/diagnostico/maquinas", "/api/diagnostico/colunas",
    ),
    "editar_rankings": ("/api/configuracoes", "/api/configuracoes/restaurar"),
    "editar_performance": ("/api/regras/previa/performance",),
    "usuarios": (
        "/api/usuarios", "/api/usuarios/<login>", "/api/usuarios/<login>/senha", "/api/pedidos",
        "/api/pedidos/<login>/aprovar", "/api/pedidos/<login>/recusar", "/api/cadastro-windows",
    ),
}

ROTAS = {regra: exigencia for exigencia, regras in _ROTAS_POR_EXIGENCIA.items() for regra in regras}


def permissoes_do_cargo(cargo):
    """Permissões de um cargo pronto (cargo desconhecido = nenhuma)."""
    pronto = CARGOS_PRONTOS.get(cargo)
    return pronto["permissoes"] if pronto else frozenset()


def exigencia(regra):
    """O que a regra do Flask exige; None = regra não classificada."""
    return ROTAS.get(regra)


def pode(permissoes, exigida):
    """Se quem tem `permissoes` passa pela exigência (LOGADO: basta ter alguma permissão)."""
    if exigida == LIVRE:
        return True
    if exigida == LOGADO:
        return bool(permissoes)
    if isinstance(exigida, tuple):
        return any(p in permissoes for p in exigida)
    return exigida in permissoes
