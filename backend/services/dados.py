"""Fonte de dados da demo.

No sistema real, os serviços consultam as bases operacionais da fábrica.
Aqui, a mesma forma de dados é gerada em código, com semente fixa, para
que qualquer pessoa rode a demo e veja exatamente os mesmos números —
sem banco, sem credencial e sem nenhum dado real.
"""

import random
from datetime import date, timedelta

from backend.config import SEED_DEMO

rng = random.Random(SEED_DEMO)

SETORES = ["Corte", "Impressão", "Colagem", "Acabamento", "Expedição"]

MAQUINAS = [
    {"id": "M01", "nome": "Cortadeira Alfa", "setor": "Corte", "standard": 12000, "meta_oee": 82},
    {"id": "M02", "nome": "Cortadeira Beta", "setor": "Corte", "standard": 10000, "meta_oee": 80},
    {"id": "M03", "nome": "Impressora Gama", "setor": "Impressão", "standard": 15000, "meta_oee": 85},
    {"id": "M04", "nome": "Impressora Delta", "setor": "Impressão", "standard": 14000, "meta_oee": 85},
    {"id": "M05", "nome": "Máquina de Colagem Épsilon", "setor": "Colagem", "standard": 9000, "meta_oee": 78},
    {"id": "M06", "nome": "Máquina de Colagem Zeta", "setor": "Colagem", "standard": 9000, "meta_oee": 78},
    {"id": "M07", "nome": "Acabamento Eta", "setor": "Acabamento", "standard": 8000, "meta_oee": 75},
    {"id": "M08", "nome": "Expedição Teta", "setor": "Expedição", "standard": 11000, "meta_oee": 80},
]

CLIENTES = ["Cliente Exemplo A", "Cliente Exemplo B", "Cliente Exemplo C", "Cliente Exemplo D"]
PRODUTOS = ["Caixa Modelo 1", "Caixa Modelo 2", "Embalagem Modelo 3", "Display Modelo 4", "Cartucho Modelo 5"]
TURNOS = ["1º turno", "2º turno", "3º turno"]
MOTIVOS_PERDA = ["Setup", "Ajuste de registro", "Material fora de padrão", "Parada mecânica", "Falta de material", "Troca de ferramenta"]
MATERIAIS = ["Papelão ondulado lote", "Cartão duplex lote", "Tinta processo lote", "Cola industrial lote", "Filme plástico lote"]


def gerar_ops():
    ops, hoje = [], date.today()
    for i in range(1, 41):
        maquina = rng.choice(MAQUINAS)
        planejado = rng.randrange(2000, 20001, 500)
        perda_pct = round(rng.uniform(0.5, 9.0), 1)
        perdas = int(planejado * perda_pct / 100)
        status = rng.choice(["Aberta", "Encerrada", "Encerrada", "Encerrada", "Cancelada"])
        ops.append({
            "numero": 100000 + i * 137, "cliente": rng.choice(CLIENTES),
            "produto": rng.choice(PRODUTOS), "maquina": maquina,
            "turno": rng.choice(TURNOS),
            "data": hoje - timedelta(days=rng.randrange(0, 14)),
            "planejado": planejado,
            "produzido": planejado - perdas if status != "Cancelada" else 0,
            "perdas": perdas if status != "Cancelada" else 0,
            "perda_pct": perda_pct, "status": status,
            "motivo_perda": rng.choice(MOTIVOS_PERDA),
        })
    return sorted(ops, key=lambda o: o["data"], reverse=True)


OPS = gerar_ops()
