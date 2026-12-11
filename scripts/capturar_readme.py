"""Captura telas reais do OPTracker usando exclusivamente dados sintéticos.

Uso no GitHub Actions:
    python scripts/gerar_planilhas_demo.py 800
    python scripts/capturar_readme.py

As imagens são salvas em docs/screenshots/ para documentação. O servidor é iniciado
com OPTRACKER_DEMO=1 e OPTRACKER_LOGIN=0; nenhuma fonte operacional é acessada.
"""
from __future__ import annotations

import json
import os
import subprocess
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "docs" / "screenshots"
BASE_URL = "http://127.0.0.1:5000"
RESERVED_OPS = {900001, 900002, 900003}


def wait_until_ready(process: subprocess.Popen, timeout: int = 180) -> None:
    deadline = time.monotonic() + timeout
    last_error = "a aplicação ainda está carregando"
    while time.monotonic() < deadline:
        if process.poll() is not None:
            raise RuntimeError(f"OPTracker encerrou antes de ficar pronto (código {process.returncode}).")
        try:
            with urllib.request.urlopen(f"{BASE_URL}/api/saude", timeout=3) as response:
                body = json.loads(response.read().decode("utf-8"))
                if response.status == 200 and body.get("ok", True):
                    return
                last_error = str(body)
        except (OSError, urllib.error.URLError, json.JSONDecodeError) as exc:
            last_error = str(exc)
        time.sleep(2)
    raise TimeoutError(f"OPTracker não ficou pronto em {timeout}s: {last_error}")


def escolher_op_sintetica() -> str:
    """Escolhe uma OP gerada para a demonstração, evitando casos de referência."""
    import pandas as pd

    arquivo = ROOT / "data" / "demo" / "Dados Trafego.xlsx"
    df = pd.read_excel(arquivo, sheet_name="Plan1")
    coluna = next((c for c in df.columns if str(c).strip().lower() == "numordem"), None)
    if coluna is None:
        raise RuntimeError("A coluna numordem não foi encontrada na planilha sintética.")
    for valor in df[coluna].dropna():
        try:
            numero = int(float(valor))
        except (TypeError, ValueError):
            continue
        if numero not in RESERVED_OPS:
            return str(numero)
    raise RuntimeError("Não encontrei uma OP sintética para a captura.")


def capturar() -> None:
    from playwright.sync_api import sync_playwright

    OUT.mkdir(parents=True, exist_ok=True)
    op = escolher_op_sintetica()
    destinos = [
        ("inicio.png", "#/"),
        ("busca.png", "#/busca"),
        ("ordem-producao.png", f"#/op/{op}"),
        ("maquinas.png", "#/maquinas"),
        ("resumo.png", "#/resumo"),
        ("turno.png", "#/turno"),
        ("oee.png", "#/oee"),
        ("perdas.png", "#/perdas"),
        ("performance.png", "#/performance"),
        ("setup.png", "#/setup"),
        ("paradas.png", "#/paradas"),
        ("entregas.png", "#/entregas"),
        ("cartao-atendido.png", "#/atendimento"),
        ("tintas.png", "#/tintas"),
        ("rastreabilidade.png", "#/rastreio"),
        ("configuracoes.png", "#/configuracoes"),
        ("ajuda.png", "#/ajuda"),
    ]

    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(headless=True)
        context = browser.new_context(
            viewport={"width": 1600, "height": 1100},
            device_scale_factor=1,
            color_scheme="light",
            reduced_motion="reduce",
            locale="pt-BR",
        )
        page = context.new_page()
        page.set_default_timeout(30000)
        page.goto(BASE_URL, wait_until="domcontentloaded")
        page.wait_for_function(
            "() => document.querySelector('#conteudo') && document.querySelector('#conteudo').innerText.trim().length > 0",
            timeout=90000,
        )
        page.wait_for_timeout(3500)

        for filename, route in destinos:
            page.evaluate("(route) => { location.hash = route; }", route)
            page.wait_for_timeout(5500)
            # Aguarda o conteúdo central atualizar e as chamadas da tela terminarem.
            page.wait_for_function(
                "() => document.querySelector('#conteudo') && document.querySelector('#conteudo').innerText.trim().length > 0",
                timeout=45000,
            )
            page.screenshot(
                path=str(OUT / filename),
                full_page=True,
                animations="disabled",
            )
            print(f"Capturada: {filename} | rota {route} | OP demonstrativa {op}")

        context.close()
        browser.close()


def main() -> int:
    env = os.environ.copy()
    env.update({
        "OPTRACKER_DEMO": "1",
        "OPTRACKER_LOGIN": "0",
        "OPTRACKER_HOST": "127.0.0.1",
        "OPTRACKER_PORTA": "5000",
        "OPTRACKER_CACHE": "0",
        "PYTHONUNBUFFERED": "1",
    })

    log_path = ROOT / ".optracker-screenshot.log"
    with log_path.open("w", encoding="utf-8") as log:
        process = subprocess.Popen(
            [sys.executable, "app.py"],
            cwd=ROOT,
            env=env,
            stdout=log,
            stderr=subprocess.STDOUT,
        )
        try:
            wait_until_ready(process)
            capturar()
        except Exception:
            log.flush()
            print(log_path.read_text(encoding="utf-8", errors="replace")[-12000:], file=sys.stderr)
            raise
        finally:
            process.terminate()
            try:
                process.wait(timeout=15)
            except subprocess.TimeoutExpired:
                process.kill()
                process.wait(timeout=5)

    arquivos = list(OUT.glob("*.png"))
    if len(arquivos) < 17 or any(arq.stat().st_size < 20_000 for arq in arquivos):
        raise RuntimeError("As capturas esperadas não foram geradas corretamente.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
