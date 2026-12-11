# OPTracker — demonstração

> **Clone fiel do sistema real, com dados 100% fictícios.** Interface, telas,
> rotas, regras e estrutura de arquivos são as mesmas do OPTracker usado no
> dia a dia de uma operação industrial real. O que muda é só o que é
> sensível: marca, máquinas, clientes, produtos, OPs e a fonte de dados
> (planilhas sintéticas geradas em código, em vez do banco da empresa).

![Tela inicial](docs/screenshots/inicio.png)

## O contexto real

Numa fábrica gráfica, uma ordem de produção (OP) passa por impressão, corte,
colagem e acabamento, em duas plantas, três turnos e dezenas de máquinas.
Cada sistema enxerga um pedaço: o ERP sabe o que foi pedido e entregue, o
sistema de chão de fábrica registra produção, perdas e paradas máquina a
máquina, e os apontamentos dizem o que cada turno declarou. Ninguém tinha a
foto inteira: conferir uma OP significava cruzar planilhas na mão, e
indicador de OEE chegava por e-mail, dias depois.

O OPTracker nasceu para juntar essas fontes numa tela só e responder, em
segundos, perguntas como: essa OP fechou? onde ela perdeu? qual máquina está
puxando o OEE para baixo? o lote desse cartão foi para quais OPs? Ele roda
na rede interna, é usado pela equipe de excelência operacional, lideranças e
operadores, e virou a referência diária de acompanhamento da produção.

## O que tem dentro

| Tela | O que responde |
|---|---|
| Início | indicadores do momento e busca rápida de OP |
| Busca de OPs | filtros por planta, máquina, cliente, situação; exportação Excel/CSV |
| Página da OP | planejado × produzido × apontado × entregue, máquinas, perdas, arte, tintas, lotes, cartão atendido |
| Máquinas / Planta | agora na fábrica, com layout 2D e vista 3D das duas plantas |
| Resumo do dia e Pauta | produção, perdas e destaques do dia de produção (06h–06h) |
| Turno | o que cada turno/turma fez, com paradas longas em destaque |
| OEE | disponibilidade × performance × qualidade, metas e standard por máquina, onde focar primeiro |
| Perdas (e por etapa) | motivos de perda, scrap, virando, por máquina/turno/etapa |
| Performance | velocidade planejada × real, perde-e-ganha em horas |
| Setup e Paradas | tempos de setup e paradas por tipo, máquina e turno |
| Entregas | CPA, paletes sem NF, entregas por OP |
| Cartão atendido | folhas atendidas por OP e fator de embalagens por folha |
| Tintas | consumo de tintas e artes por OP |
| Rastreabilidade | lote, material, NF, palete e OP nos dois sentidos |
| Comparar | máquinas, OPs e períodos lado a lado |
| Configurações e Regras | equivalência de nomes de máquina entre fontes, metas, regras de cálculo versionadas |
| Usuários e acesso | login, cargos (admin, excelência, liderança, operador) e permissões por tela |
| Ajuda | documentação embutida de cada tela e de como cada conta é feita |

## Capturas reais da demo rodando

Todas com os dados fictícios gerados por `scripts/gerar_planilhas_demo.py`.

### Busca de OPs
![Busca de OPs](docs/screenshots/busca.png)

### Página da OP
![Página da OP](docs/screenshots/ordem-producao.png)

### Máquinas — agora na fábrica
![Máquinas](docs/screenshots/maquinas.png)

### Resumo do dia
![Resumo do dia](docs/screenshots/resumo.png)

### Turno
![Turno](docs/screenshots/turno.png)

### OEE
![OEE](docs/screenshots/oee.png)

### Perdas
![Perdas](docs/screenshots/perdas.png)

### Performance
![Performance](docs/screenshots/performance.png)

### Setup
![Setup](docs/screenshots/setup.png)

### Paradas
![Paradas](docs/screenshots/paradas.png)

### Entregas
![Entregas](docs/screenshots/entregas.png)

### Cartão atendido
![Cartão atendido](docs/screenshots/cartao-atendido.png)

### Tintas
![Tintas](docs/screenshots/tintas.png)

### Rastreabilidade
![Rastreabilidade](docs/screenshots/rastreabilidade.png)

### Configurações
![Configurações](docs/screenshots/configuracoes.png)

### Ajuda
![Ajuda](docs/screenshots/ajuda.png)

## Como rodar

```bash
python -m venv .venv
.venv/bin/pip install -r requirements.txt
.venv/bin/python scripts/gerar_planilhas_demo.py   # gera data/demo/*.xlsx (dados fictícios)
.venv/bin/python app.py                            # http://127.0.0.1:5000
```

Login de demonstração (um por cargo, senha `demo` para todos):
`admin`, `excelencia`, `lideranca`, `operador`.

Para recapturar as telas deste README: `.venv/bin/python scripts/capturar_readme.py`
(requer `playwright`).

## Arquitetura

```mermaid
flowchart LR
    subgraph Fontes["Fontes (demo: planilhas sintéticas)"]
        A[ERP / Tráfego]
        B[Sistema de produção]
        C[Apontamentos]
    end
    Fontes --> D[backend/services<br/>índice, regras, análises]
    D --> E[backend/routes<br/>API JSON]
    E --> F[frontend<br/>SPA em JS puro, sem build]
```

- **Backend:** Python + Flask, sem ORM. As fontes são lidas para DataFrames
  (pandas), cruzadas num índice em memória e servidas por uma API JSON com
  cache de respostas e permissões por cargo aplicadas antes de cada rota.
- **Frontend:** SPA em JavaScript puro (sem framework e sem etapa de build),
  CSS próprio com tema claro/escuro, PWA instalável e planta da fábrica em
  2D/3D (Three.js vendorizado).
- **Regras de cálculo** (margem de excedida, metas de OEE, equivalência de
  nomes de máquina entre fontes…) são versionadas e editáveis pela tela de
  Configurações, com histórico.

```
app.py                  ponto de entrada (Flask)
backend/
  config.py             configuração (demo sempre ligada neste clone)
  routes/               API JSON por área (ops, análises, rastreio, sessão…)
  services/             índice, OEE, perdas, performance, rastreio, regras…
  utils/
frontend/
  templates/index.html  casca da SPA
  static/css/           folhas por tela
  static/js/            app, views por tela, planta 2D/3D, gráficos
scripts/
  gerar_planilhas_demo.py   gera os dados fictícios com a mesma estrutura das fontes reais
  capturar_readme.py        capturas reais das telas para este README
data/demo/              planilhas sintéticas geradas (não versionadas)
docs/screenshots/       capturas da demo
```

## O que foi sanitizado em relação ao sistema real

Honestidade de portfólio: o código é o mesmo, os dados não.

- **Marca e plantas:** empresa fictícia (“Fábrica Modelo”), plantas
  “Matriz” e “Filial”, layout da planta refeito como grade genérica.
- **Máquinas:** todos os nomes/códigos reais trocados por fictícios
  consistentes (Impressora 01, Colagem 02, Corte e Vinco 03…), mantendo a
  equivalência entre os nomes das duas fontes.
- **Clientes, produtos, OPs, lotes e pessoas:** inventados pelo gerador.
- **Fonte de dados:** no real, SQL Server da empresa; aqui, planilhas
  sintéticas com a mesma estrutura, geradas por
  `scripts/gerar_planilhas_demo.py`. A camada de consultas SQL não veio.
- **Sistemas internos:** citados genericamente (ERP, sistema de produção,
  apontamentos), sem nomes, endereços ou credenciais reais.
- **Login:** usuários de demonstração (`demo`), nenhum usuário real.

## Autor

Kaique — [github.com/kaiquednzz](https://github.com/kaiquednzz)

Licença MIT (ver `LICENSE`).
