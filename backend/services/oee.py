"""Cálculo de OEE por máquina e turno.

OEE = Disponibilidade x Performance x Qualidade. A tela foi pensada
para responder, batendo o olho: onde focar primeiro, quais as piores
máquinas e turnos e qual é o gargalo de cada um.
"""

from backend.services.dados import MAQUINAS, TURNOS, rng


def gerar_oee():
    linhas = []
    for maquina in MAQUINAS:
        for turno in TURNOS:
            disponibilidade = round(rng.uniform(68, 97), 1)
            performance = round(rng.uniform(62, 98), 1)
            qualidade = round(rng.uniform(88, 99.5), 1)
            oee = round(disponibilidade * performance * qualidade / 10000, 1)
            gargalo = min(
                [("Disponibilidade", disponibilidade),
                 ("Performance", performance), ("Qualidade", qualidade)],
                key=lambda x: x[1])[0]
            linhas.append({
                "maquina": maquina, "turno": turno,
                "disponibilidade": disponibilidade, "performance": performance,
                "qualidade": qualidade, "oee": oee, "gargalo": gargalo,
                "meta": maquina["meta_oee"], "atingiu": oee >= maquina["meta_oee"],
            })
    return linhas


OEE = gerar_oee()


def piores(linhas, n=5):
    return sorted(linhas, key=lambda l: l["oee"])[:n]


def oee_medio(linhas):
    return round(sum(l["oee"] for l in linhas) / len(linhas), 1)
