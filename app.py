"""Optracker Demo — versão pública de demonstração.

Sistema web de consulta e análise de ordens de produção (OPs), OEE,
perdas e rastreabilidade. Todos os dados são FICTÍCIOS, gerados em
código a partir de uma semente fixa — nenhum dado real de empresa,
cliente ou produção é usado.

Como rodar:
    pip install -r requirements.txt
    python app.py
    # abra http://127.0.0.1:5000
"""

import random
from datetime import date, timedelta

from flask import Flask, abort, render_template, request

app = Flask(__name__)

# ---------------------------------------------------------------------------
# Dados fictícios (seed fixa = mesmos números a cada execução)
# ---------------------------------------------------------------------------

rng = random.Random(42)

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
    ops = []
    hoje = date.today()
    for i in range(1, 41):
        maquina = rng.choice(MAQUINAS)
        planejado = rng.randrange(2000, 20001, 500)
        perda_pct = round(rng.uniform(0.5, 9.0), 1)
        perdas = int(planejado * perda_pct / 100)
        status = rng.choice(["Aberta", "Encerrada", "Encerrada", "Encerrada", "Cancelada"])
        ops.append({
            "numero": 100000 + i * 137,
            "cliente": rng.choice(CLIENTES),
            "produto": rng.choice(PRODUTOS),
            "maquina": maquina,
            "turno": rng.choice(TURNOS),
            "data": hoje - timedelta(days=rng.randrange(0, 14)),
            "planejado": planejado,
            "produzido": planejado - perdas if status != "Cancelada" else 0,
            "perdas": perdas if status != "Cancelada" else 0,
            "perda_pct": perda_pct,
            "status": status,
            "motivo_perda": rng.choice(MOTIVOS_PERDA),
        })
    return sorted(ops, key=lambda o: o["data"], reverse=True)


OPS = gerar_ops()


def gerar_oee():
    linhas = []
    for maquina in MAQUINAS:
        for turno in TURNOS:
            disponibilidade = round(rng.uniform(68, 97), 1)
            performance = round(rng.uniform(62, 98), 1)
            qualidade = round(rng.uniform(88, 99.5), 1)
            oee = round(disponibilidade * performance * qualidade / 10000, 1)
            gargalo = min(
                [("Disponibilidade", disponibilidade), ("Performance", performance), ("Qualidade", qualidade)],
                key=lambda x: x[1],
            )[0]
            linhas.append({
                "maquina": maquina, "turno": turno,
                "disponibilidade": disponibilidade, "performance": performance,
                "qualidade": qualidade, "oee": oee, "gargalo": gargalo,
                "meta": maquina["meta_oee"], "atingiu": oee >= maquina["meta_oee"],
            })
    return linhas


OEE = gerar_oee()


def gerar_rastreabilidade():
    eventos = []
    for op in OPS[:12]:
        for etapa in ["Entrada de material", "Produção", "Inspeção de qualidade", "Expedição"]:
            eventos.append({
                "op": op["numero"], "etapa": etapa,
                "material": f"{rng.choice(MATERIAIS)} {rng.randrange(1000, 9999)}",
                "data": op["data"] + timedelta(days=rng.randrange(0, 3)),
                "responsavel": rng.choice(["Operador A", "Operador B", "Operador C"]),
            })
    return eventos


RASTREABILIDADE = gerar_rastreabilidade()

# ---------------------------------------------------------------------------
# Rotas
# ---------------------------------------------------------------------------


@app.route("/")
def inicio():
    abertas = [o for o in OPS if o["status"] == "Aberta"]
    encerradas = [o for o in OPS if o["status"] == "Encerrada"]
    oee_medio = round(sum(l["oee"] for l in OEE) / len(OEE), 1)
    maior_perda = max(OPS, key=lambda o: o["perda_pct"])
    return render_template(
        "inicio.html", abertas=len(abertas), encerradas=len(encerradas),
        oee_medio=oee_medio, maior_perda=maior_perda, ops=OPS[:8],
    )


@app.route("/resumo-do-dia")
def resumo_do_dia():
    hoje = date.today()
    do_dia = [o for o in OPS if o["data"] == hoje] or OPS[:6]
    produzido = sum(o["produzido"] for o in do_dia)
    perdas = sum(o["perdas"] for o in do_dia)
    return render_template(
        "resumo.html", data=hoje, ops=do_dia, produzido=produzido,
        perdas=perdas, perda_pct=round(perdas / produzido * 100, 1) if produzido else 0,
    )


@app.route("/oee")
def oee():
    ordenado = sorted(OEE, key=lambda l: l["oee"])
    return render_template(
        "oee.html", linhas=OEE, piores_maquinas=ordenado[:5],
        piores_turnos=sorted(OEE, key=lambda l: (l["turno"], l["oee"]))[:3],
        data=date.today(),
    )


@app.route("/perdas")
def perdas():
    por_motivo = {}
    for op in OPS:
        if op["status"] == "Encerrada":
            por_motivo[op["motivo_perda"]] = por_motivo.get(op["motivo_perda"], 0) + op["perdas"]
    ranking = sorted(por_motivo.items(), key=lambda x: x[1], reverse=True)
    total = sum(v for _, v in ranking) or 1
    return render_template("perdas.html", ranking=ranking, total=total,
                           ops=sorted(OPS, key=lambda o: o["perda_pct"], reverse=True)[:10])


@app.route("/ops")
def ops():
    busca = request.args.get("q", "").strip().lower()
    status = request.args.get("status", "")
    resultado = OPS
    if busca:
        resultado = [o for o in resultado if busca in str(o["numero"])
                     or busca in o["cliente"].lower() or busca in o["produto"].lower()
                     or busca in o["maquina"]["nome"].lower()]
    if status:
        resultado = [o for o in resultado if o["status"] == status]
    return render_template("ops.html", ops=resultado, busca=busca, status=status)


@app.route("/ops/<int:numero>")
def op_detalhe(numero):
    op = next((o for o in OPS if o["numero"] == numero), None)
    if op is None:
        abort(404)
    eventos = [e for e in RASTREABILIDADE if e["op"] == numero]
    return render_template("op_detalhe.html", op=op, eventos=eventos)


@app.route("/rastreabilidade")
def rastreabilidade():
    busca = request.args.get("q", "").strip()
    eventos = RASTREABILIDADE
    if busca:
        eventos = [e for e in eventos if busca in str(e["op"]) or busca.lower() in e["material"].lower()]
    return render_template("rastreabilidade.html", eventos=eventos[:40], busca=busca)


@app.route("/agora-na-fabrica")
def agora_na_fabrica():
    setores = []
    for setor in SETORES:
        maquinas = []
        for maquina in [m for m in MAQUINAS if m["setor"] == setor]:
            linhas = [l for l in OEE if l["maquina"]["id"] == maquina["id"]]
            maquinas.append({
                "maquina": maquina,
                "oee": round(sum(l["oee"] for l in linhas) / len(linhas), 1),
                "status": rng.choice(["Produzindo", "Produzindo", "Setup", "Parada"]),
            })
        setores.append({"nome": setor, "maquinas": maquinas})
    return render_template("fabrica.html", setores=setores)


if __name__ == "__main__":
    app.run(debug=True, port=5000)
