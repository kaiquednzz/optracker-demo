"""Optracker Demo — versão pública de portfólio.

Sistema web de consulta e análise de ordens de produção (OPs), OEE,
perdas e rastreabilidade, nascido num cenário real de chão de fábrica.
Nesta demo, marca, máquinas, clientes e todos os números são
FICTÍCIOS, gerados em código com semente fixa.

Como rodar:
    pip install -r requirements.txt
    python app.py
    # abra http://127.0.0.1:5000
"""

from backend import criar_app
from backend.config import PORTA

app = criar_app()

if __name__ == "__main__":
    app.run(debug=True, port=PORTA)
