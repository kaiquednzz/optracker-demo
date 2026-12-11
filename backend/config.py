"""Configuração do OPTracker."""
import os
from pathlib import Path

RAIZ_PROJETO = Path(__file__).resolve().parent.parent
PASTA_DADOS = RAIZ_PROJETO / "data"
PASTA_USUARIO = RAIZ_PROJETO / ".local"     # configurações e logs
PASTA_CACHE = RAIZ_PROJETO / ".cache"       # planilhas já lidas

# Na Vercel (a variável VERCEL é definida pela plataforma) o sistema só pode rodar em modo
# demonstração: não existem as unidades S:, Q: e P:, e o disco do projeto é somente leitura.
# Por isso o modo demo liga sozinho e cache/configurações vão para /tmp (a única pasta gravável).
NA_VERCEL = bool(os.environ.get("VERCEL"))
if NA_VERCEL:
    PASTA_USUARIO = Path("/tmp/optracker")
    PASTA_CACHE = PASTA_USUARIO / "cache"

# Modo demonstração: aponta para planilhas sintéticas (data/demo), com a MESMA estrutura
# das reais. Serve para testar a interface sem acesso às unidades S:, Q: e P:.
#   $env:OPTRACKER_DEMO = "1"   (ou use o iniciar_demo.bat)
MODO_DEMO = True   # clone de demonstração: sempre dados sintéticos (data/demo)

# O demo tem pastas PRÓPRIAS: usuários (demo/demo), configurações e cache nunca se misturam com os
# do sistema real (senão o usuário demo não é criado e uma margem mudada no demo valeria no real).
if MODO_DEMO and not NA_VERCEL:
    PASTA_USUARIO = RAIZ_PROJETO / ".local" / "demo"
    PASTA_CACHE = RAIZ_PROJETO / ".cache" / "demo"

# Modo equipe (Drive compartilhado + rede local; docs/superpowers/specs/2026-11-30-optracker-equipe-drive-lan-design.md).
# O painel aponta as pastas LOCAIS para %LOCALAPPDATA%\OPTracker (nada roda nem grava log dentro do Drive) e o ESTADO
# (usuários, regras, chave da sessão, registro de alterações) para <_sistema>\estado, que vale para qualquer host.
if os.environ.get("OPTRACKER_PASTA_USUARIO"):
    PASTA_USUARIO = Path(os.environ["OPTRACKER_PASTA_USUARIO"])
if os.environ.get("OPTRACKER_PASTA_CACHE"):
    PASTA_CACHE = Path(os.environ["OPTRACKER_PASTA_CACHE"])
PASTA_ESTADO = Path(os.environ["OPTRACKER_PASTA_ESTADO"]) if os.environ.get("OPTRACKER_PASTA_ESTADO") else None
# <_sistema> do Drive: liga o anúncio na rede, o batimento em registro\ e o retrato em snapshot\ (vazio = modo de sempre).
PASTA_EQUIPE = Path(os.environ["OPTRACKER_PASTA_EQUIPE"]) if os.environ.get("OPTRACKER_PASTA_EQUIPE") else None
PORTA_DESCOBERTA = int(os.environ.get("OPTRACKER_PORTA_DESCOBERTA", "5055"))
RETRATO_HORAS_MAX = 24        # retrato mais velho que isto não é usado na partida
COPIAS_DO_ESTADO = 20         # cópias de segurança de usuarios.json / regras.json guardadas em <estado>\backups


def pasta_estado():
    """Onde ficam usuarios.json, regras.json, chave_sessao.txt e o registro de alterações."""
    return Path(PASTA_ESTADO) if PASTA_ESTADO else Path(PASTA_USUARIO)


def maquina():
    """Nome deste computador (arquivos por máquina no Drive, quem está hospedando)."""
    import socket
    return (os.environ.get("COMPUTERNAME") or socket.gethostname() or "maquina").strip()

_PADRAO_TRAFEGO = str(PASTA_DADOS / "demo" / "Dados Trafego.xlsx")
_PADRAO_PRODUCAO = str(PASTA_DADOS / "demo" / "Base Producao.xlsx")
_PADRAO_APONTAMENTOS = str(PASTA_DADOS / "demo" / "conexoes-consultas.xlsx")

# Os três caminhos podem ser sobrescritos por variáveis de ambiente sem alterar o código.
DADOS_TRAFEGO = os.environ.get("OPTRACKER_TRAFEGO", _PADRAO_TRAFEGO)
BASE_PRODUCAO = os.environ.get("OPTRACKER_PRODUCAO", _PADRAO_PRODUCAO)
SQL_APONTAMENTOS = os.environ.get("OPTRACKER_APONTAMENTOS", _PADRAO_APONTAMENTOS)

# ------------------------------------------------------------------ origem dos dados
# De onde vêm OPs/produção/apontamentos: "excel" (hoje, as três planilhas acima) ou "sql" (futuro).
# Para ligar o SQL, siga a documentação da fonte (o que preencher fica em a fonte de dados).
#   $env:OPTRACKER_FONTE = "sql"
FONTE_DADOS = "excel"   # demo: só as planilhas sintéticas

# Sem banco no clone de demonstração: a fonte são as planilhas sintéticas.
SQL_CONEXAO = ""
SQL_CONEXOES = {}
SQL_TEMPO_LIMITE = 30
SQL_TEMPO_CONSULTA = 900
SQL_ESPERA_OPCIONAIS_SEG = 30.0

# Quanto histórico o banco devolve (só com FONTE_DADOS = "sql"). Cada fonte com data recebe só a DATA
# INICIAL: não há data final, o sistema sempre quer até o último dado (as consultas só descartam datas
# no futuro, que são erro de digitação, como um apontamento de 2201). O Tráfego não tem data.
#   número     = janela móvel em meses, contada de hoje ("6" = últimos 6 meses; anda sozinha);
#   AAAA-MM-DD = data fixa, como nas planilhas (que alguém precisa trocar à mão).
#   $env:OPTRACKER_SQL_INICIO_PRODUCAO = "2026-09-01"
# Padrão: os ÚLTIMOS 6 MESES, janela móvel, em todo o sistema (decisão do usuário, 2026-10-21: "o optracker precisa
# ser leve"). Com a data fixa 01/01/2026 eram ~10 meses em outubro (~700 MB depois da carga) e a memória crescia
# todo mês (~37 mil linhas de Produção por mês); com 6 meses ela fica estável. Setup e paradas: 3 meses (abaixo).
# Atualização automática (só no servidor da rede, app.py): relê as fontes nas horas cheias listadas.
# "7-17" = 7h, 8h, ..., 17h todos os dias; "7,12,15" = só essas; vazio = desligada (só o botão Atualizar).
# Padrão: ligada no modo banco (os dados novos não chegam sozinhos), desligada com planilhas.
# Só 3 vezes por dia, 7h, 12h e 15h (decisão do usuário, 2026-10-13): a view do Tráfego custa 2 a 8 min
# ao banco a cada leitura, e de hora em hora (11 por dia) pesava demais. Quem precisar antes usa o botão Atualizar.
#   $env:OPTRACKER_ATUALIZACAO_AUTOMATICA = "7,12,15"
ATUALIZACAO_AUTOMATICA = os.environ.get("OPTRACKER_ATUALIZACAO_AUTOMATICA",
                                        "7,12,15" if FONTE_DADOS == "sql" else "").strip()

# Botão "Atualizar" (POST /api/recarregar): intervalo mínimo, em minutos, entre a última leitura que terminou e uma nova
# pedida pelo botão. Cada leitura roda as 8 consultas no banco (a view do Tráfego leva 2 a 8 min) e, por alguns minutos,
# deixa duas cópias dos dados na memória: sem limite, alguém clicando a cada poucos minutos mantinha o servidor no pico
# o dia todo. A própria máquina do servidor não tem limite; 0 = sem limite para ninguém.
ATUALIZACAO_MANUAL_MINUTOS = int(os.environ.get("OPTRACKER_ATUALIZACAO_MANUAL_MIN", "5"))

# >>> QUANTO HISTÓRICO O SISTEMA LÊ: mude só este número (meses) e reinicie o servidor. <<<
# Vale para tudo o que tem data (produção, apontamentos, entregas, materiais, lotes, cartão atendido); setup, paradas
# e performance usam 3 meses (ou menos, se este for menor). Mais meses = mais memória e cargas mais demoradas.
# Também dá para mudar sem mexer no código: set OPTRACKER_MESES_DE_HISTORICO=6 no .local\conexao_sql.bat.
MESES_DE_HISTORICO = int(os.environ.get("OPTRACKER_MESES_DE_HISTORICO", "6"))

SQL_INICIO = {
    "producao": os.environ.get("OPTRACKER_SQL_INICIO_PRODUCAO", str(MESES_DE_HISTORICO)),
    "apontamentos": os.environ.get("OPTRACKER_SQL_INICIO_APONTAMENTOS", str(MESES_DE_HISTORICO)),
}
# Os tempos (trechos de setup e de parada) vêm da mesma view do Produção, mas a consulta é mais pesada por dia (medido
# em 2026-10-13: 30 dias = 32 s e 53 mil trechos; o ano todo passaria de 5 min, três vezes por dia). Por isso a
# janela padrão é móvel, de 3 meses: as telas Setup e Paradas abrem em 30 dias. Mais histórico = aumentar aqui.
SQL_INICIO["tempos"] = os.environ.get("OPTRACKER_SQL_INICIO_TEMPOS", str(min(3, MESES_DE_HISTORICO)))
# As perdas por etapa partem das corridas da view do Produção e cruzam com todos os trechos de status: a consulta mais
# pesada da carga. Em 28-30/11/2026, com 6 meses, ela estourou os 900 s de SQL_TEMPO_CONSULTA todo dia e a aba Etapas
# ficou indisponível; por isso a janela era a dos tempos (3 meses). Decisão do usuário em 2026-12-07: voltar aos
# 6 meses, aceitando o risco do timeout, para a janela bater com `janela.calcular()` e o CI ficar verde.
# Para voltar aos 3 meses sem mexer no código: OPTRACKER_SQL_INICIO_PERDAS_ETAPA=3.
SQL_INICIO["perdas_etapa"] = os.environ.get("OPTRACKER_SQL_INICIO_PERDAS_ETAPA", str(MESES_DE_HISTORICO))
# Arte, tintas e lotes (estoque do ERP): OPs emitidas e lançamentos desde a mesma data do Produção.
SQL_INICIO["materiais"] = os.environ.get("OPTRACKER_SQL_INICIO_MATERIAIS", SQL_INICIO["producao"])
# Entregas (CPA) de cada OP, lançamento a lançamento, e paletes (2º resultado do TRAFEGO): a mesma janela do Produção.
# Sem data eram ~2 milhões de linhas (toda a história do ERP): +170 MB de memória depois da carga e pico de 1,5 GB
# (medido no servidor em 2026-10-21). O TOTAL do CPA de cada OP continua contando todos os lançamentos.
SQL_INICIO["entregas"] = os.environ.get("OPTRACKER_SQL_INICIO_ENTREGAS", SQL_INICIO["producao"])
# Lotes (entradas, requisições para máquina, NF de venda): a mesma janela de materiais; as entradas são lidas 12 meses
# antes dela (o lote usado na janela pode ter entrado antes).
SQL_INICIO["lotes"] = os.environ.get("OPTRACKER_SQL_INICIO_LOTES", SQL_INICIO["materiais"])
# Cartão atendido (tela "Atendimento"): OPs com cartão em folha atendido desde a mesma data de materiais; os
# lançamentos dessas OPs vêm todos.
SQL_INICIO["atendimento"] = os.environ.get("OPTRACKER_SQL_INICIO_ATENDIMENTO", SQL_INICIO["materiais"])
# OEE (tela "OEE", as duas bases): 3 meses, como setup e paradas (o OEE é do dia e do mês; o mês anterior compara).
SQL_INICIO["oee"] = os.environ.get("OPTRACKER_SQL_INICIO_OEE", str(min(3, MESES_DE_HISTORICO)))

# ------------------------------------------------------------------ login
# Desligar (OPTRACKER_LOGIN=0) faz todo mundo entrar como "Usuário local", administrador. Só para uso
# pessoal num computador ou para testes.
EXIGIR_LOGIN = os.environ.get("OPTRACKER_LOGIN", "1").strip() != "0"
HORAS_SESSAO = 12           # depois disso o sistema pede a senha de novo (um turno)
DIAS_MANTER_CONECTADO = 30  # "Manter conectado neste computador"
SENHA_MINIMA = 6            # letras/números, para senhas criadas aqui
TENTATIVAS_LOGIN = 5        # erros seguidos antes de bloquear aquele usuário por alguns minutos
MINUTOS_BLOQUEIO = 2
# Logins conferidos ao mesmo tempo: a senha é um scrypt (~0,1 s de processador e 32 MB cada, em vários núcleos);
# na troca de turno, o resto espera a vez (décimos de segundo).
LOGINS_SIMULTANEOS = int(os.environ.get("OPTRACKER_LOGINS_SIMULTANEOS", "2"))

# Servidor. Para outras pessoas da rede acessarem, use OPTRACKER_HOST=0.0.0.0
HOST = os.environ.get("OPTRACKER_HOST", "127.0.0.1")
PORTA = int(os.environ.get("OPTRACKER_PORTA", "5000"))

# HTTPS (opcional). Os navegadores só deixam INSTALAR o aplicativo (PWA) em https:// ou em
# localhost. Para instalar a partir de outras máquinas da rede, aponte para o certificado da empresa
# (arquivos .pem/.crt e .key, emitidos para o nome ou IP do servidor):
#   $env:OPTRACKER_CERTIFICADO = "C:\certificados\optracker.crt"
#   $env:OPTRACKER_CHAVE_CERTIFICADO = "C:\certificados\optracker.key"
CERTIFICADO = os.environ.get("OPTRACKER_CERTIFICADO", "")
CHAVE_CERTIFICADO = os.environ.get("OPTRACKER_CHAVE_CERTIFICADO", "")
USAR_HTTPS = bool(CERTIFICADO and CHAVE_CERTIFICADO)

# Cache local das planilhas já lidas (acelera MUITO a abertura do sistema).
# Só é usado se o arquivo de origem não mudou (data de modificação + tamanho).
USAR_CACHE = os.environ.get("OPTRACKER_CACHE", "1").strip() != "0"
VERSAO_CACHE = 13  # aumente quando mudar a forma de ler/normalizar as planilhas

DESCDET_PERDA = "Scrap"            # lançamento de perda (desconta das peças boas; a perda é a soma dos motivos)
DESCDET_PRODUCAO = "GoodPieces"    # linha de produção (as demais, menos Rework, são os motivos de perda)
DESCDET_RETRABALHO = "Rework"      # retrabalho: não é produção nem motivo de perda
# Motivo com uma destas palavras (REAPROV MALA DE ACERTO) NÃO é perda: é folha separada passando pela máquina
# (decisão do usuário, 2026-12-02). Fica de fora da perda e da perda %, e aparece só como "sombra" (`_mala`).
PALAVRAS_FORA_DA_PERDA = ("mala",)
SEM_VALOR = "-"

# Tempo de setup (tela "Setup"; design em docs/superpowers/specs/2026-10-08-tempo-de-setup-design.md).
# No Produção, cada trecho de status (DescStatus) tem início/fim, um grupo (GrupoStatus: SETUP, OPERACIONAL,
# MANUTENCAO...) e uma classificação (Produção, Parada não Planejada, Parada Planejada I/II, Tempo fora Turno).
# A fonte "tempos" lê todos os trechos de status: os de setup (estes grupos + CODIGOS_DE_SETUP) vão para a tela
# Setup; os de produção (CLASSIFICACAO_PRODUCAO), para a tela Performance; o resto, para a tela Paradas.
GRUPOS_DE_TEMPO = ("SETUP",)
# Códigos (DescStatus) que são setup mesmo fora desses grupos. Decisão do usuário (2026-10-09): o código
# "SETUP" (no Produção, do "Grupo de Status de Recurso") é o acerto, e conta como setup em todo o sistema.
CODIGOS_DE_SETUP = ("SETUP",)
# Manutenção (o 4º estado da convenção de cores da empresa: verde-escuro). Decisão do usuário (2026-11-17): "tudo o que
# está no banco como grupo manutenção". É só a COR e o rótulo da parada: nas contas continua sendo parada (Paradas,
# Resumo, Relógio, OEE). Parada planejada (refeição...) NÃO é manutenção.
GRUPOS_DE_MANUTENCAO = ("MANUTENCAO",)
# Classificacao do Produção dos trechos de produção (PRODUCAO, EM PRODUCAO...): a etapa "Produção" das perdas e as horas
# em produção da tela Performance (indice.producao). Não são setup nem parada (indice.tempos não os tem).
CLASSIFICACAO_PRODUCAO = "Produção"
# Classificacao do trecho feito fora do horário do turno: conta no tempo, mas é marcado (filtro turno_producao).
CLASSIFICACAO_FORA_DO_TURNO = "Tempo fora Turno"
# Trecho mais longo que isto (minutos) entra na conta, mas é contado como suspeito, para conferência.
SETUP_TRECHO_SUSPEITO_MIN = 480
# Média por troca no ranking: só entra quem teve pelo menos isto de trocas (padrão das Configurações).
SETUP_TROCAS_MINIMAS = 3

# Paradas (tela "Paradas"): os trechos de status que não são produção nem setup. A classificação do Produção diz
# o tipo: as planejadas (I e II) e as não planejadas são paradas DENTRO do turno; "Tempo fora Turno" (máquina
# sem turno programado) só entra quando a pessoa escolhe.
CLASSIFICACOES_PLANEJADAS = ("Parada Planejada I", "Parada Planejada II")
CLASSIFICACAO_NAO_PLANEJADA = "Parada não Planejada"
# Código que o Produção usa quando a máquina parou e ninguém disse por quê: a tela destaca o tempo dele.
CODIGOS_NAO_IDENTIFICADOS = ("PARADA NAO IDENTIFICADA",)
# Parada mais longa que isto (minutos) entra na conta, mas é marcada para conferência.
PARADA_SUSPEITA_MIN = 720

# Tela "Performance" (services/performance.py; design em docs/superpowers/specs/2026-10-16-performance-design.md).
# Performance = Σ horas padrão (peças boas ÷ velocidade planejada) ÷ Σ horas em produção, por OP × máquina.
# Velocidade planejada = RunSpeed do Produção × este fator. 1,1 = o do BI "Dash Operação" (decisão do usuário, 2026-10-27:
# o mesmo % do BI; com 1,0 o mesmo resultado aparecia 10% maior). A origem do 1,1 não foi registrada; a aba Parâmetros
# da planilha de OEE do Apontamentos usa outra conta (RunSpeed × 1,167 ÷ 1,1, ver oee.py).
PERFORMANCE_FATOR_PLANEJADO = float(os.environ.get("OPTRACKER_PERFORMANCE_FATOR", "1.1"))
# Fora da conta (o par OP × máquina inteiro, decidido sobre todos os dados lidos), com o motivo na tela:
# trecho de produção mais longo que isto (horas): os trechos são cortados por turno (até ~12,5 h nas escalas de 12 h);
# acima de 16 h só havia erro de apontamento (8 trechos, 26 mil h, um de 9.400 h, nos dados de 2025-2026).
PERFORMANCE_TRECHO_MAX_H = 16
# par com performance acima disto (3,0 = 300%): apontamento ou cadastro de velocidade furado (1% das horas em 2026).
PERFORMANCE_MAXIMA = 3.0
# máquina cuja mediana dos pares passa disto (com pelo menos PERFORMANCE_MAQUINA_PARES_MIN pares): o RunSpeed dela
# está em outra unidade (em 2026, só a Impressora 06, com 555%). Substitui a lista fixa de 15 máquinas do BI.
PERFORMANCE_MAQUINA_MAX = 2.0
PERFORMANCE_MAQUINA_PARES_MIN = 10
# Ranking por performance (e qualquer "melhor"): só itens com pelo menos estas horas em produção no recorte.
PERFORMANCE_HORAS_MINIMAS = 8

# Tela "Turno" (agora na fábrica): com o banco, a consulta ao vivo do dia (~5 s no Produção) roda quando alguém abre a
# tela e vale por estes minutos para todos (TVs e celulares abertos não multiplicam a consulta). Menos = mais
# atual e mais peso no banco. Sem ninguém com a tela aberta, nenhuma consulta.
TURNO_MINUTOS_CACHE = int(os.environ.get("OPTRACKER_TURNO_MINUTOS", "10"))
# A leitura do banco da tela Turno roda em segundo plano: o pedido espera por ela no máximo TURNO_ESPERA_SEG e,
# passado isso, recebe a leitura anterior (ou "lendo o banco", e a tela tenta de novo). A consulta desiste depois
# de TURNO_TEMPO_LIMITE_SEG. Em 2026-10-16 a view do Produção levou mais de 4 min (normal: 5-8 s) e, esperando até
# 15 min dentro do pedido, os pedidos da tela se acumularam e travaram o navegador de quem a tinha aberta.
TURNO_ESPERA_SEG = int(os.environ.get("OPTRACKER_TURNO_ESPERA", "15"))
TURNO_TEMPO_LIMITE_SEG = int(os.environ.get("OPTRACKER_TURNO_TEMPO_LIMITE", "120"))

# Respostas prontas (services/respostas.py): cada tela é calculada uma vez por atualização dos dados e servida
# pronta a todos. Memória máxima das respostas guardadas (já comprimidas, ~10x menores); 0 = desligado.
CACHE_RESPOSTAS_MB = int(os.environ.get("OPTRACKER_CACHE_RESPOSTAS_MB", "48"))
# Quantas das telas mais pedidas são recalculadas logo depois de cada atualização (ninguém espera por elas).
AQUECER_RESPOSTAS = int(os.environ.get("OPTRACKER_AQUECER_RESPOSTAS", "40"))
# Servidor (servidor.py): quantos pedidos atendidos ao mesmo tempo. Os cálculos andam um de cada vez (Python),
# então mais que isso só ajuda quem espera banco/arquivo (entregas, arte); conexões paradas não ocupam ninguém.
THREADS_SERVIDOR = int(os.environ.get("OPTRACKER_THREADS", "12"))
# De quanto em quanto tempo (s) o servidor olha as conexões já abertas (servidor.py; o cheroot usa 0,5 e, no
# Windows, no máximo 0,05). Cada pedido numa conexão reaproveitada espera, no máximo, isto.
INTERVALO_CONEXOES = float(os.environ.get("OPTRACKER_INTERVALO_CONEXOES", "0.01"))

# Proteções contra sobrecarga (services/protecao.py): garantem que o OPTracker nunca toma a máquina para si,
# não importa quantas pessoas abram o sistema ao mesmo tempo.
# Prioridade baixa no Windows: com o processador disputado, os outros programas da máquina passam na frente.
PRIORIDADE_BAIXA = os.environ.get("OPTRACKER_PRIORIDADE_BAIXA", "1").strip() != "0"
# Núcleos do processador que o servidor pode usar (0 = sem limite). Ex.: 2 = nunca passa de 2 núcleos.
NUCLEOS_MAXIMOS = int(os.environ.get("OPTRACKER_NUCLEOS", "0"))
# Telas calculadas ao mesmo tempo (as já prontas não entram na conta: saem na hora). O Python calcula uma de
# cada vez, então mais que isso só gastaria memória; quem passa disso espera a vez na fila.
CALCULOS_SIMULTANEOS = int(os.environ.get("OPTRACKER_CALCULOS", "2"))
# Fila de cálculos: com mais gente esperando que isto (ou esperando mais que ESPERA_NA_FILA segundos), o
# servidor responde "ocupado, tente em instantes" e a tela tenta de novo sozinha: a máquina nunca acumula
# trabalho sem limite.
FILA_MAXIMA_CALCULOS = int(os.environ.get("OPTRACKER_FILA_CALCULOS", "60"))
ESPERA_NA_FILA = int(os.environ.get("OPTRACKER_ESPERA_FILA", "30"))
# Consultas ao banco feitas na hora (Agora na fábrica): no máximo estas ao mesmo tempo.
CONSULTAS_AO_VIVO = int(os.environ.get("OPTRACKER_CONSULTAS_AO_VIVO", "4"))
# Tamanho máximo do corpo de um pedido (MB): o "Exportar para Excel" manda os dados da tela num POST, e o servidor lê o
# corpo inteiro na memória (e o JSON vira ~6x isso em objetos). Uma tela com tudo aberto manda poucos MB; acima disto,
# a resposta é 413 com a mensagem, sem ler nada.
CORPO_MAXIMO_MB = int(os.environ.get("OPTRACKER_CORPO_MAXIMO_MB", "16"))
# Pedidos por pessoa (endereço IP): no máximo PEDIDOS_POR_MINUTO, com rajadas de até RAJADA_DE_PEDIDOS (abrir uma
# tela faz vários pedidos de uma vez). Uma aba travada ou um script não derruba o sistema dos outros.
# 0 = sem limite. A própria máquina do servidor (127.0.0.1) não tem limite.
PEDIDOS_POR_MINUTO = int(os.environ.get("OPTRACKER_PEDIDOS_POR_MINUTO", "300"))
RAJADA_DE_PEDIDOS = int(os.environ.get("OPTRACKER_RAJADA_DE_PEDIDOS", "120"))

# Registro (log): <PASTA_USUARIO>/logs/optracker.log (vazio = essa pasta), trocado a cada LOG_MB (guarda
# LOG_ARQUIVOS arquivos antigos: ~50 MB no máximo).
PASTA_LOGS = os.environ.get("OPTRACKER_PASTA_LOGS", "")
LOG_MB = 5
LOG_ARQUIVOS = 10
# Pedido mais lento que isto (ms) é registrado como aviso.
PEDIDO_LENTO_MS = int(os.environ.get("OPTRACKER_PEDIDO_LENTO_MS", "3000"))

# Margem aceitável (em %), a mesma para TODAS as OPs, para mais e para menos (decisão do usuário: o % do
# cadastro não bate com a ficha de produção). Mínimo/máximo do CPA = solicitada × (100 ∓ margem)%; nas
# máquinas, a faixa em volta do planejado. É uma referência para avisar, não um número oficial.
MARGEM_ACEITAVEL = 3

# Gráficos do início.
LIMITE_GRAFICO_MAQUINAS = 10
# Ranking por perda %: só entra quem produziu pelo menos isto (evita 100% de perda em 3 peças).
RANKING_PRODUCAO_MINIMA = 5000
# Padrões das regras editáveis pela tela (services/regras.py; o valor salvo na tela vale mais que estes).
RASTREIO_MINIMO_OPS = 2          # lotes × perda: OPs mínimas de cada lado da comparação
RESUMO_PIORES_MAQUINAS = 3       # Resumo do dia: máquinas com mais perda %
RESUMO_MOTIVOS = 5               # Resumo do dia: motivos de perda listados
TURNO_PARADA_LONGA_MIN = 30      # Agora na fábrica: a partir de quantos minutos a parada é "longa"
TURNO_RECARREGAR_SEG = 120       # Agora na fábrica: de quanto em quanto tempo a tela recarrega

# Quantidades de itens nas telas.
TAMANHO_PAGINA = 50
TAMANHO_MAXIMO_PAGINA = 200
LIMITE_EXPORTACAO = 50000
LIMITE_SUGESTOES_OPS = 5
LIMITE_SUGESTOES_OUTROS = 4
LIMITE_OPS_RECENTES = 10
LIMITE_OPS_ATENCAO = 6
LIMITE_MAQUINAS = 12

# Linhas de cabeçalho das fontes reais (0 = primeira linha; o Produção tem o cabeçalho na linha 4).
LINHA_CABECALHO_TRAFEGO = 0
LINHA_CABECALHO_APONTAMENTOS = 0
LINHA_CABECALHO_PRODUCAO = 3
ABA_TRAFEGO = "Plan1"
ABA_APONTAMENTOS = "SQL Apontamentos"
ABA_PRODUCAO = "Consulta1"
# Perdas por etapa (aba "Etapas" da tela Perdas): só o banco tem o horário de cada lançamento. Nas planilhas,
# só a Base Produção de DEMONSTRAÇÃO tem esta aba (cabeçalho na 1ª linha); na real, a aba fica indisponível.
ABA_PERDAS_ETAPA = "Perdas por etapa"
# Arte, tintas e lotes da OP: só o banco tem. Nas planilhas, só a Base Produção de DEMONSTRAÇÃO tem esta aba.
ABA_MATERIAIS = "Materiais"
# Lotes (entradas, requisições para máquina, NF de venda): idem.
ABA_LOTES = "Lotes"
# Cartão atendido (lançamentos de cartão em folha para a OP e o fator de embalagens): idem.
ABA_ATENDIMENTO = "Atendimento"
# Cadastro de usuários do Windows (login, nome, ativo): idem; no demo, só a Base Produção de DEMONSTRAÇÃO tem esta aba.
ABA_USUARIOS_WINDOWS = "Usuarios"
# OEE (tela "OEE"): só o banco tem. Nas planilhas, só as de DEMONSTRAÇÃO (base Produção na Base Produção, base Apontamentos na de
# apontamentos), já no formato das consultas OEE_PRODUCAO e OEE_APONTAMENTOS.
ABA_OEE_PRODUCAO = "OEE Produção"
ABA_OEE_APONTAMENTOS = "OEE Apontamentos"
# Genealogia do lote (para trás e para frente): até quantos níveis de OP seguir (lote -> OP -> lote -> OP...).
RASTREIO_NIVEIS = int(os.environ.get("OPTRACKER_RASTREIO_NIVEIS", "6"))
# Imagens das artes: <pasta>/<código da estrutura da OP>.jpg, a mesma pasta do relatório "06 - Visualização da Arte"
# do Apontamentos. O servidor do OPTracker precisa enxergar a unidade S:.
#   $env:OPTRACKER_PASTA_ARTES = "data/demo/artes"
PASTA_ARTES = os.environ.get("OPTRACKER_PASTA_ARTES",
                             str(PASTA_DADOS / "demo" / "artes") if MODO_DEMO else r"data/demo/artes")

# Colunas reais e aliases aceitos. A normalização ignora acentos, espaços e símbolos.
COLUNAS = {
    "trafego": {
        "op": ("numordem", "op", "numop"),
        "qtd_solicitada": ("qtdtotal",),
        "produto": ("produto", "descricao3", "descproduto", "descricaoproduto"),
        "faca": ("faca", "codfaca", "facadecorte"),
        "qtd_entregue": ("qtdentregue", "cpa"),
        "qtd_sem_nf": ("qtdsemnf", "cpasemnf"),
        "situacao_op": ("situacao",),
        "cancelado": ("cancelado",),
        "dt_encerramento": ("dtencerramento", "dataencerramento"),
        "dt_emissao": ("dtemissao", "dataemissao"),
        "sem_nf_desde": ("semnfdesde",),
        "paletes_sem_nf": ("paletessemnf",),
        "cliente_apontamentos": ("nomecliente",),
        "qtd_a_produzir": ("cartfl", "qtdaproduzir"),
        "folhas_planejadas": ("qtdfl", "folhasplanejadas"),
        "formato": ("formatodecorte", "formato"),
        "gramatura": ("pgramatura", "gramatura"),
    },
    "apontamentos": {
        "op": ("numordem", "op", "numop"),
        "qtd_apontada": ("qtdproduzida", "qtdeproduzida", "quantidadeproduzida"),
        "maquina": ("codrecurso", "recurso", "maquina"),
        "data": ("dtproducao", "dataproducao", "data", "datahora", "dataapontamento", "dtapontamento", "datainicio", "datafim",
                 "datahorainicio", "datahorafim", "dtinicio", "dtfim", "datalancamento", "dtlancamento",
                 "datamovimento", "dtmovimento", "datareferencia", "datarealizacao", "datacadastro"),
        "operacao": ("operacao", "descoperacao", "desoperacao"),
        "turno": ("turno",),
        "operador": ("operador", "nomeoperador", "usuario"),
    },
    "producao": {
        "op": ("numordem", "op", "numop"),
        "maquina": ("codrecurso", "recurso", "maquina"),
        "qtd_produzida": ("qtdeproduzida", "qtdproduzida", "quantidadeproduzida"),
        "qtd_planejada": ("qtdplanejada", "qtdplanejadaop"),
        "cliente": ("cliente", "nomecliente"),
        "produto": ("descricao3", "produto", "descproduto", "descricaoproduto"),
        "operacao": ("nomeoperacao", "operacao", "descoperacao"),
        "faca": ("faca", "codfaca", "facadecorte"),
        "turno": ("turno",),
        "turma": ("turma",),
        "operador": ("nomeoperador", "operador", "usuario"),
        "qtd_refugo": ("qtddorefugo", "qtdrefugo"),
        "status_detalhe": ("descdet", "descricaodetalhada", "detalhe"),
        "motivo_refugo": ("motivorefugo", "motivo", "motivoperda", "causa"),
        "data": ("data", "datahora", "dtproducao", "dataproducao"),
        "setor": ("codsetor", "setor"),
    },
    # Trechos de status do Produção (mesma planilha/view do Produção): setup e paradas (tudo que não é produção).
    "tempos": {
        "op": ("numordem", "op", "numop"),
        "maquina": ("codrecurso", "recurso", "maquina"),
        "inicio": ("dtinicio", "datainicio", "inicio"),
        "fim": ("dtfim", "datafim", "fim"),
        "tipo": ("descstatus", "tipo"),
        "grupo": ("grupostatus", "grupo"),
        "classificacao": ("classificacao",),
        "detalhe": ("descdet", "detalhe"),
        "turno": ("turno",),
        "turma": ("turma",),
        "operador": ("nomeoperador", "operador"),
        "faca": ("faca", "codfaca"),
        "cliente": ("cliente", "nomecliente"),
        "produto": ("descricao3", "produto"),
        "velocidade": ("runspeed", "velocidade"),
        "data": ("data", "dia"),
        "setor": ("codsetor", "setor"),
    },
    # Perdas por etapa: um lançamento de perda por linha, com o código de status em que foi lançado.
    "perdas_etapa": {
        "op": ("numordem", "op", "numop"),
        "maquina": ("codrecurso", "recurso", "maquina"),
        "data": ("data", "dia"),
        "lancado_em": ("lancadoem", "dtproduction", "lancamento"),
        "perda": ("perda", "qtd", "qtde"),
        "codigo": ("codigo", "descstatus"),
        "grupo": ("grupo", "grupostatus"),
        "classificacao": ("classificacao",),
        "turno": ("turno",),
        "turma": ("turma",),
        "operador": ("nomeoperador", "operador"),
        "faca": ("faca", "codfaca"),
        "cliente": ("cliente", "nomecliente"),
        "produto": ("descricao3", "produto"),
    },
    # Arte, tintas e lotes: uma linha por OP × arte / tinta da arte / material consumido × lote / lote produzido.
    "materiais": {
        "op": ("numordem", "op", "numop"),
        "origem": ("origem",),
        "estrutura": ("estrutura", "codestrutura"),
        "status_arte": ("statusarte",),
        "item": ("item", "coditem"),
        "descricao": ("descricao", "descmaterial"),
        "grupo": ("grupo", "codgrupo"),
        "posicao": ("posicao", "posicaotinta"),
        "lado": ("lado", "frenteverso"),
        "lote": ("lote",),
        "quantidade": ("quantidade",),
        "unidade": ("unidade",),
        "data": ("data", "datalanc"),
        "tipo_material": ("tipo_material", "tipodematerial"),
    },
    # Lotes: entrada (NF de compra), requisição/devolução para máquina, NF de venda, outros lançamentos e o cadastro
    # dos centros de custo (ver a fonte de dados, LOTES).
    "lotes": {
        "origem": ("origem",),
        "op": ("op", "numordem"),
        "item": ("item", "coditem"),
        "descricao": ("descricao",),
        "grupo": ("grupo", "codgrupo"),
        "tipo_material": ("tipo_material", "tipodematerial"),
        "lote": ("lote",),
        "data": ("data", "datalanc"),
        "quantidade": ("quantidade",),
        "unidade": ("unidade",),
        "documento": ("documento",),
        "cod_parceiro": ("cod_parceiro",),
        "parceiro": ("parceiro",),
        "detalhe": ("detalhe",),
        "centro_custo": ("centro_custo", "centrocusto"),
        "transacao": ("transacao",),
        "maquina": ("maquina", "codrecurso"),
        "setor": ("setor",),
    },
    # Cartão atendido: lançamentos de cartão em folha para a OP e o fator (embalagens por folha) de cada processo
    # programado na OP (ver a fonte de dados, ATENDIMENTO).
    "atendimento": {
        "origem": ("origem",),
        "op": ("op", "numordem"),
        "item": ("item", "coditem"),
        "descricao": ("descricao",),
        "transacao": ("transacao",),
        "requisicao": ("requisicao", "documentoorigem1"),
        "lote": ("lote",),
        "data": ("data", "datalanc"),
        "quantidade": ("quantidade",),
        "unidade": ("unidade",),
        "processo": ("processo", "idprocesso"),
        "fator": ("fator",),
    },
    # Cadastro de usuários do Windows (consulta USUARIOS_WINDOWS): só login, nome e ativo.
    "usuarios_windows": {
        "login": ("login", "loguser"),
        "nome": ("nome", "name"),
        "ativo": ("ativo", "isactv"),
    },
    # OEE, base Produção: a view agregada por máquina × turma × dia de produção × código (consulta OEE_PRODUCAO).
    "oee_producao": {
        "maquina": ("maquina", "codrecurso"),
        "turma": ("turma",),
        "data": ("data", "dia"),
        "tipo": ("tipo", "descstatus"),
        "grupo": ("grupo", "grupostatus"),
        "classificacao": ("classificacao",),
        "linhas": ("linhas",),
        "horas": ("horas",),
        "velocidade_soma": ("velocidade_soma",),
        "velocidade_n": ("velocidade_n",),
        "goodpieces": ("goodpieces",),
        "scrap": ("scrap",),
    },
    # OEE, base Apontamentos: os apontamentos agregados por máquina × dia × turno × código (consulta OEE_APONTAMENTOS).
    "oee_apontamentos": {
        "maquina": ("maquina", "codrecurso"),
        "data": ("data", "dtproducao"),
        "turno": ("turno",),
        "codigo": ("codigo", "codapont"),
        "descricao": ("descricao",),
        "classificacao": ("classificacao",),
        "classe": ("classe", "classificacao3"),
        "apontamentos": ("apontamentos",),
        "horas": ("horas", "qtdhoras"),
        "qtd": ("qtd",),
        "acerto": ("acerto",),
        "virando": ("virando",),
        "qtd_com_velocidade": ("qtd_com_velocidade",),
        "qtd_x_parametro": ("qtd_x_parametro",),
        "metros": ("metros",),
    },
}
