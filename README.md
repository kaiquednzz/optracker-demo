# OPTracker (demonstração)

![OPTracker](docs/mockups/capa.jpg)

Sistema web para acompanhar ordens de produção numa indústria gráfica: o que foi pedido, o que foi
produzido, onde houve perda, quanto tempo as máquinas ficaram paradas e como está a fábrica agora.

Esta é a versão de demonstração do meu projeto. **Todos os dados são fictícios**: empresa, plantas,
layout, máquinas, clientes, ordens, metas e pessoas.

## O problema

Uma ordem de produção passa por várias etapas, máquinas e turnos, e cada informação mora num lugar:
o pedido no ERP, a produção e as paradas no sistema de chão de fábrica, a conferência nos apontamentos.
Responder "como está essa OP?" significava juntar tudo na mão. O OPTracker cruza essas fontes pela OP
e responde numa tela.

## Telas

### A fábrica em 3D
Cada máquina na cor do estado atual. Dá para girar, aproximar, rever o dia e andar por dentro.

![Fábrica em 3D](docs/mockups/3d.jpg)

### Início
Abre no que importa: o OEE do setor mais abaixo da meta, contado em horas (produção boa, paradas, setup,
velocidade baixa e peças perdidas), e os três fatores com a máquina mais longe da meta em cada um, com o
link direto para a tela que explica o problema.

![Início](docs/mockups/inicio.jpg)

### Painel do período
Os filtros completos para quem quer investigar: perda etapa por etapa, ranking e lista de OPs.

![Painel do período](docs/mockups/painel.jpg)

### Agora na fábrica
![Agora na fábrica](docs/mockups/agora.jpg)

### Resumo do dia
A pauta da reunião de produção, por setor, com o que saiu do normal.

![Resumo do dia](docs/mockups/resumo.jpg)

### Ordem de produção
![Ordem de produção](docs/mockups/op.jpg)

### Perdas e paradas
![Perdas](docs/mockups/perdas.jpg)
![Paradas](docs/mockups/paradas.jpg)

### OEE e performance
![OEE](docs/mockups/oee.jpg)
![Performance](docs/mockups/performance.jpg)

### Tintas e tema escuro
![Tintas](docs/mockups/tintas.jpg)
![Tema escuro](docs/mockups/escuro.jpg)

Também há: busca de OPs, setup, ciclo da OP, cartão atendido, rastreabilidade de lotes, exportação
para Excel, login com cargos e permissões, regras de cálculo editáveis com histórico e PWA.

## Como rodar

Precisa de Python 3.11 ou mais novo.

```bash
python -m venv .venv
source .venv/bin/activate            # Windows: .venv\Scripts\activate
pip install -r requirements.txt
python scripts/gerar_dados_demo.py   # cria a base fictícia em data/demo
python app.py                        # http://127.0.0.1:5000
```

Logins (senha `demo`): `admin`, `excelencia`, `lideranca`, `operador`.
Sem login, só a tela "Agora na fábrica" fica aberta.

## Como é feito

```mermaid
flowchart LR
    A[ERP] --> D
    B[Sistema de produção] --> D
    C[Apontamentos] --> D
    D[Serviços em Python<br/>índice, regras, análises] --> E[API Flask]
    E --> F[Frontend em JavaScript puro]
```

- **Backend:** Python, Flask e pandas. As fontes são cruzadas num índice em memória, com cache de
  respostas e permissão conferida antes de cada rota.
- **Frontend:** JavaScript sem framework e sem etapa de build, CSS próprio com tema claro e escuro,
  gráficos feitos à mão em SVG e a planta em SVG isométrico e Three.js.

## Autor

Kaique Diniz Andrade, [github.com/kaiquednzz](https://github.com/kaiquednzz)

Código proprietário, todos os direitos reservados (ver [LICENSE](LICENSE)).
