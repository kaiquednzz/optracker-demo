# Optracker Demo — Fábrica Modelo

> ⚠️ **Dados fictícios para demonstração.** Esta é uma versão pública de
> portfólio: marca, máquinas, clientes, ordens de produção e todos os
> números são inventados e gerados em código. Nenhum dado real de
> empresa, cliente ou produção é usado.

## O problema

Numa fábrica, a informação de produção costuma ficar espalhada:
apontamentos num sistema, perdas numa planilha, OEE em outra, e quem
precisa decidir onde focar perde tempo juntando pedaços. Perguntas
simples — "qual máquina está pior?", "qual turno está gargalando?",
"onde foi parar esse lote de material?" — demoram demais pra responder.

## A solução

O **Optracker** é um sistema web que centraliza a consulta e a análise
das ordens de produção (OPs): busca rápida, resumo do dia, OEE por
máquina e turno com identificação do gargalo (disponibilidade,
performance ou qualidade), ranking de perdas por motivo e
rastreabilidade de materiais por OP.

Esta demo recria as telas principais com dados fictícios, pra qualquer
pessoa poder navegar e sentir o fluxo sem acesso a nenhum sistema real.

## Telas

- **Início** — indicadores do momento (OPs abertas/encerradas, OEE
  médio, maior perda) e busca de OP
- **Resumo do dia** — produção, perdas e OPs do dia
- **Agora na fábrica** — visão por setor com status e OEE de cada máquina
- **OEE** — tela estática, feita pra bater o olho: piores máquinas,
  piores turnos, gargalo de cada um, meta e standard por máquina
- **Perdas** — ranking de motivos de perda e OPs com maior perda
- **OPs** — lista com busca e filtro por status; detalhe de cada OP
- **Rastreabilidade** — eventos de material por OP, do recebimento à expedição

## Stack

- **Python + Flask** no backend
- **HTML + CSS** próprios no frontend (sem framework, responsivo)
- Dados fictícios gerados em código com semente fixa — sem banco de
  dados, sem configuração, roda em qualquer máquina

## Como rodar

```bash
pip install -r requirements.txt
python app.py
```

Depois abra <http://127.0.0.1:5000> no navegador.

## Sobre

Projeto de portfólio de [Kaique Diniz](https://github.com/kaiquednzz),
desenvolvedor web em formação, com atuação em excelência operacional,
automação e sistemas internos de produção.
