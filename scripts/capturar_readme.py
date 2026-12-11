"""Captura as telas da demo para o README (PNG em docs/screenshots/).

Uso: suba a demo (python app.py) e rode este script com um Chrome/Chromium
disponível. As imagens mostram apenas dados fictícios.
"""
import os, subprocess, sys

BASE = os.environ.get("DEMO_URL", "http://127.0.0.1:5000")
CHROME = os.environ.get("CHROME", "chromium")
TELAS = {
    "inicio": "/", "resumo-do-dia": "/resumo-do-dia",
    "agora-na-fabrica": "/agora-na-fabrica", "oee": "/oee",
    "perdas": "/perdas", "ops": "/ops", "rastreabilidade": "/rastreabilidade",
}

if __name__ == "__main__":
    destino = os.path.join(os.path.dirname(__file__), "..", "docs", "screenshots")
    os.makedirs(destino, exist_ok=True)
    for nome, rota in TELAS.items():
        saida = os.path.join(destino, f"{nome}.png")
        subprocess.run([CHROME, "--headless", "--disable-gpu", "--no-sandbox",
                        "--window-size=1280,900", f"--screenshot={saida}",
                        BASE + rota], check=True)
        print("capturado", saida)
