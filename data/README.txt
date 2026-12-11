data/ guarda só a base de demonstração (data/demo, gerada por scripts/gerar_planilhas_demo.py).

Em produção o OPTracker lê só o banco (OPTRACKER_FONTE=sql). As planilhas de rede antigas
(OPTRACKER_TRAFEGO, OPTRACKER_PRODUCAO, OPTRACKER_APONTAMENTOS) ficam só para o modo Excel.

Arquivos de referência da empresa (layouts da fábrica, planilhas de OEE, BI) ficam em referencias/,
que não vai para o Git (o repositório é público).
