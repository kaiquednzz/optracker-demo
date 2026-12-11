<div align="center">

![Optracker — Fábrica Modelo](docs/banner.svg)

# Optracker

**Consulta e análise de ordens de produção, OEE, perdas e rastreabilidade — num sistema web só.**

[![Python](https://img.shields.io/badge/Python-3.11+-3776AB?logo=python&logoColor=white)](https://www.python.org/)
[![Flask](https://img.shields.io/badge/Flask-3.x-000000?logo=flask&logoColor=white)](https://flask.palletsprojects.com/)
[![Licença](https://img.shields.io/badge/licença-MIT-green.svg)](LICENSE)
[![Demo](https://img.shields.io/badge/dados-100%25%20fictícios-f59e0b.svg)](#sobre-esta-demo)

</div>

> ⚠️ **Sobre esta demo:** o Optracker nasceu e roda num cenário real de
> chão de fábrica. Esta é a sua versão pública de portfólio — a marca
> "Fábrica Modelo", as máquinas, os clientes, as ordens de produção e
> **todos os números são fictícios**, gerados em código com semente fixa.
> Nenhum dado real de empresa, cliente ou produção é usado, e nenhuma
> tela aqui acessa sistema algum.

---

## O contexto real

Numa fábrica, a informação de produção costuma viver espalhada:
apontamentos num sistema, perdas numa planilha, OEE em outra, e quem
precisa decidir **onde focar** perde tempo juntando pedaços. As
perguntas do dia a dia parecem simples, mas demoram demais pra
responder:

- *"Qual máquina está pior hoje, e por quê?"*
- *"Qual turno está gargalando — é disponibilidade, performance ou qualidade?"*
- *"Quanto a gente perdeu nessa OP, e por qual motivo?"*
- *"Onde foi parar esse lote de material?"*
- *"Como foi o dia de produção, no geral?"*

O Optracker foi criado dentro de uma operação real, por quem vive
essas perguntas todo dia — corrigindo apontamentos, acompanhando
indicadores diários e trabalhando com excelência operacional. Não é um
projeto de curso: é uma ferramenta construída para resolver a dor de
quem opera, analisa e decide na fábrica, e que evoluiu com o uso real.

## A solução

Um sistema web que centraliza a consulta e a análise das **ordens de
produção (OPs)**:

| Tela | O que responde |
|---|---|
| **Início** | Indicadores do momento e busca rápida de OP |
| **Resumo do dia** | Como foi o dia de produção: produzido, perdas e OPs |
| **Agora na fábrica** | Status e OEE de cada máquina, agrupado por setor |
| **OEE** | Onde focar primeiro: piores máquinas, piores turnos e o gargalo de cada um |
| **Perdas** | Ranking de motivos de perda e OPs com maior perda |
| **OPs** | Consulta com busca e filtro por status, com detalhe de cada OP |
| **Rastreabilidade** | Material por OP, do recebimento à expedição |

### Destaque: a tela de OEE

A tela de OEE foi desenhada para ser **estática e legível batendo o
olho**, sem rolagem: ela já entrega ordenado o que merece atenção —
piores máquinas, piores turnos e, para cada um, qual dos três fatores
do OEE é o gargalo:

```
OEE = Disponibilidade × Performance × Qualidade
```

Cada máquina tem **meta de OEE** e **standard** (velocidade máxima)
configuráveis, porque comparar máquina com meta genérica não ajuda
ninguém a decidir. Indicador bom é o que aponta ação, não o que só
mostra número.

## Telas da demo

> As imagens abaixo são geradas a partir dos mesmos dados fictícios que
> a demo roda. Para capturas PNG da interface real, rode
> `scripts/capturar_readme.py` com a demo no ar.

### Início
![Tela inicial com indicadores do momento](docs/screenshots/inicio.png)

### Resumo do dia
![Resumo do dia de produção](docs/screenshots/resumo-do-dia.png)

### Agora na fábrica
![Visão das máquinas por setor](docs/screenshots/agora-na-fabrica.png)

### OEE — onde focar primeiro
![Tela de OEE com piores máquinas, turnos e gargalos](docs/screenshots/oee.png)

### Perdas
![Ranking de motivos de perda](docs/screenshots/perdas.png)

### OPs
![Consulta de ordens de produção](docs/screenshots/ops.png)

### Rastreabilidade
![Rastreabilidade de materiais por OP](docs/screenshots/rastreabilidade.png)

## Arquitetura

A demo espelha a organização do sistema real — backend separado em
rotas e serviços, frontend em templates e estáticos — trocando apenas
a fonte de dados: no lugar das bases operacionais, um gerador de dados
fictícios com a mesma forma.

```mermaid
flowchart LR
    subgraph Frontend
        T[frontend/templates<br/>telas HTML]
        S[frontend/static<br/>CSS]
    end
    subgraph Backend
        R[backend/routes<br/>dashboard · analises · ops · rastreio]
        SV[backend/services<br/>dados · oee · perdas · resumo<br/>maquinas · materiais]
    end
    D[(Dados fictícios<br/>semente fixa)]
    T --> R
    R --> SV
    SV --> D
```

### Estrutura do projeto

```
optracker-demo/
├── app.py                  # ponto de entrada
├── backend/
│   ├── __init__.py         # fábrica da aplicação Flask
│   ├── config.py           # configuração
│   ├── routes/             # rotas por área
│   │   ├── dashboard.py    #   início, resumo do dia, agora na fábrica
│   │   ├── analises.py     #   OEE e perdas
│   │   ├── ops.py          #   consulta e detalhe de OP
│   │   └── rastreio.py     #   rastreabilidade
│   ├── services/           # regra de negócio
│   │   ├── dados.py        #   fonte de dados (fictícios, na demo)
│   │   ├── oee.py          #   cálculo e gargalos de OEE
│   │   ├── perdas.py       #   ranking de perdas
│   │   ├── resumo.py       #   resumo do dia
│   │   ├── maquinas.py     #   visão por setor
│   │   └── materiais.py    #   rastreabilidade
│   └── utils/
├── frontend/
│   ├── templates/          # telas
│   └── static/             # CSS
├── data/demo/              # notas sobre os dados de demonstração
├── docs/                   # banner e imagens do README
├── scripts/
│   └── capturar_readme.py  # captura as telas em PNG
└── tests/
    └── test_demo.py        # testes de fumaça das telas
```

## Stack

- **Python + Flask** no backend, organizado em rotas e serviços
- **HTML + CSS** próprios no frontend, sem framework, responsivo
- **Dados fictícios gerados em código** com semente fixa — sem banco
  de dados, sem configuração, roda em qualquer máquina
- **Testes** com `unittest` cobrindo as telas principais

## Como rodar

```bash
git clone https://github.com/kaiquednzz/optracker-demo.git
cd optracker-demo
pip install -r requirements.txt
python app.py
```

Depois abra <http://127.0.0.1:5000> no navegador. Para rodar os testes:

```bash
python -m unittest discover -s tests
```

## Decisões técnicas

- **Mesma forma de dados, fonte trocável.** Os serviços consomem
  estruturas simples (OP, máquina, linha de OEE, evento de material);
  na demo elas nascem de um gerador com semente fixa, no sistema real
  vêm das bases da operação. Trocar a fonte não muda as telas.
- **Tela de OEE estática, sem rolagem.** Quem decide precisa da
  resposta em segundos, não de um relatório para explorar. A ordenação
  por pior desempenho e o gargalo explícito fazem esse trabalho.
- **Meta e standard por máquina.** OEE sem referência da própria
  máquina vira número solto; com meta e velocidade máxima, vira
  comparação justa e ação possível.
- **Sem framework de frontend.** HTML e CSS próprios mantêm o sistema
  leve, rápido de carregar na rede da fábrica e simples de manter por
  uma pessoa só.
- **Demo pública separada do sistema real.** Repositório próprio, sem
  histórico, marca fictícia e dados inventados — portfólio sem expor
  operação, cliente ou número real algum.

## O que a demo simplifica

| No sistema real | Nesta demo |
|---|---|
| Dados vivos das bases operacionais da fábrica | Dados fictícios gerados em código |
| Login, papéis e permissões por usuário | Acesso livre, sem login |
| Exportações e integrações com a operação | Telas de consulta e análise |
| Metas e standards cadastrados por máquina | Valores fictícios pré-definidos |
| Uso diário por equipe de produção e análise | Navegação livre para conhecer o fluxo |

## Autor

**Kaique Diniz** — desenvolvedor web em formação, com atuação em
excelência operacional, automação e sistemas internos de produção.

- GitHub: [@kaiquednzz](https://github.com/kaiquednzz)

## Licença

[MIT](LICENSE) — use, estude e adapte à vontade. Os dados são
fictícios; qualquer semelhança com uma fábrica real é porque o problema
é real em toda fábrica.
