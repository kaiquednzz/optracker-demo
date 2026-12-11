"""Carregamento das três fontes e do índice em memória.

De ONDE os dados vêm (planilhas hoje, SQL no futuro) é decidido em `fontes.py`; este arquivo não
muda quando a origem mudar.

Comportamento:
- O carregamento acontece em segundo plano. Enquanto a primeira leitura não termina, a API
  responde 503 "carregando" e a tela mostra o andamento (em vez de ficar travada).
- Atualizar as planilhas (botão "Atualizar dados" ou POST /api/recarregar) também roda em
  segundo plano: o sistema continua respondendo com os dados antigos e troca de uma vez,
  só quando os novos estiverem prontos.
- Se um arquivo de origem mudou desde a última leitura, o status avisa (`desatualizado`).
- No banco, o sistema abre quando as três fontes principais chegam: uma fonte opcional mais lenta entra depois,
  sozinha (`_completar`), em vez de segurar a partida (2026-10-19: Perdas por etapa levava 900 s e travava tudo).
- Uma regra de recálculo salva na tela (`regras.py`, efeito "recompute") refaz só a tabela da tela afetada, a partir da
  memória e sem banco (`recalcular_derivados`), também numa cópia do índice trocada de uma vez.
- As regras de "próxima carga" (pares e plantas das máquinas, nomes dos setores, meses de histórico) são lidas UMA vez, no
  começo de cada carga (`_regras_da_carga`): a carga inteira (inclusive as consultas em paralelo e as fontes que chegam
  atrasadas) usa essa foto, e ela é publicada junto com o índice. Uma regra salva no meio da carga vale na seguinte.
"""
import contextlib
import copy
import threading
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from concurrent.futures import wait as esperar_todas
from concurrent.futures import TimeoutError as TempoEsgotado
from datetime import datetime, timedelta

import pandas as pd

from backend import config
from backend.registro import log
from backend.services.indice import construir_indice
from backend.services import (analises, atendimento, cadastro_windows, cpa_da_op, entregas, fontes, lotes, materiais, oee,
                              janela, maquinas, paradas, perdas, perdas_etapa, performance, protecao, regras, respostas,
                              setores, setup, tintas, turno, unidades)
from backend.services import retrato as retratos
from backend.services.contrato import separar_producao

FONTES = ("trafego", "producao", "apontamentos")
NOMES = {"trafego": "Dados Tráfego", "producao": "Base Produção", "apontamentos": "SQL Apontamentos"}
# Fontes OPCIONAIS: se a leitura falhar, o resto do sistema sobe normalmente e só a tela que depende dela
# fica indisponível, com o motivo (indice.erro_<fonte>).
#   tempos       = trechos de status do Produção: setup, paradas e produção (telas "Setup", "Paradas" e "Performance")
#   perdas_etapa = cada perda com o código em que foi lançada (aba "Etapas" da tela Perdas; só o banco tem)
#   materiais    = arte, tintas e lotes de cada OP (página da OP e filtros material/lote; só o banco tem)
#   lotes        = entradas (NF de compra), requisições para máquina e NF de venda de cada lote (Rastreabilidade)
#   atendimento  = cartão em folha atendido para cada OP e o fator de embalagens (tela Atendimento e cartão da OP)
#   oee_producao      = horas e peças por máquina × turma × dia de produção (tela OEE, aba Base Produção)
#   oee_apontamentos  = apontamentos por máquina × turno × dia (tela OEE, aba Base Apontamentos)
#   usuarios_windows = login, nome e se está ativo (cadastro do Apontamentos; pedido de acesso e busca do administrador)
TEMPOS = "tempos"
PERDAS_ETAPA = "perdas_etapa"
MATERIAIS = "materiais"
LOTES = "lotes"
ATENDIMENTO = "atendimento"
OEE_PRODUCAO = "oee_producao"
OEE_APONTAMENTOS = "oee_apontamentos"
USUARIOS_WINDOWS = "usuarios_windows"
NOME_TEMPOS = "Tempos de setup, paradas e produção (Produção)"
OPCIONAIS = {TEMPOS: NOME_TEMPOS, PERDAS_ETAPA: "Perdas por etapa (Produção)", MATERIAIS: "Arte, tintas e lotes (ERP)",
             LOTES: "Lotes: entradas, máquinas e faturamento (ERP)", ATENDIMENTO: "Cartão atendido (ERP)",
             OEE_PRODUCAO: "OEE, base Produção", OEE_APONTAMENTOS: "OEE, base Apontamentos (apontamentos)",
             USUARIOS_WINDOWS: "Cadastro de usuários (Apontamentos)"}


class DadosCarregando(Exception):
    """Os dados ainda estão sendo lidos pela primeira vez."""


_trava = threading.Lock()          # protege o estado abaixo
# Impede duas leituras ao mesmo tempo, e um recálculo de regra durante uma leitura (ou dois recálculos juntos).
# Reentrante: a reserva de uma alteração de regra (reservar_para_recalculo) segura a trava e o gancho, na mesma thread,
# chama recalcular_derivados, que a pega de novo.
_trava_carga = threading.RLock()
_estado = {
    "indice": None,
    "atualizado_em": None,
    "assinaturas": {},
    "linhas": {},
    "colunas": {},
    "origem_cache": {},
    "duracao": None,
    "carregando": False,
    "mensagem": "",
    "erro": None,
    "erro_em": None,       # quando a última leitura falhou (os dados anteriores continuam valendo)
    "versao": 0,           # sobe a cada troca do índice (inclusive quando uma fonte opcional atrasada entra)
    "completando": [],     # fontes opcionais ainda chegando depois que o sistema já abriu (nomes)
    "recalculando": False,  # uma regra mudou e as tabelas das telas afetadas estão sendo refeitas (sem banco)
    "retrato": None,       # modo equipe: os dados no ar vieram do retrato do Drive (hora dos dados, ISO)
}
_cache_desatualizado = {"quando": 0.0, "valor": []}


def _definir(**campos):
    with _trava:
        _estado.update(campos)


def _regras_da_carga():
    """A foto das regras de próxima carga, tirada no começo de cada carga: (máquinas, nomes dos setores, meses, OEE)."""
    return maquinas.aplicar_regras(), setores.aplicar_regras(), janela.aplicar_regras(), oee.aplicar_regras()


@contextlib.contextmanager
def _com_as_regras(foto):
    """Nesta thread, até o fim do bloco, valem as regras da foto (as telas, nas outras threads, seguem com a publicada)."""
    cadastro, nomes, meses, do_oee = foto
    with maquinas.usando(cadastro), setores.usando(nomes), janela.usando(meses), oee.usando(do_oee):
        yield foto


def _publicar_regras(foto):
    cadastro, nomes, meses, _ = foto
    maquinas.publicar(cadastro)
    setores.publicar(nomes)
    janela.publicar(meses)       # a do OEE não: só a carga a usa (oee.REGRAS_DA_CARGA)


def carregar_dados(forcar=False, retrato=None):
    """Lê as fontes, monta o índice e troca o estado de uma vez. Bloqueia até terminar.

    `retrato` (manifesto de retrato.valido()): a carga vem do retrato da equipe no Drive, não do banco (partida do host
    no modo equipe); os dados ficam com a hora do retrato. Uma carga do banco bem-sucedida publica um retrato novo."""
    with _trava_carga, _com_as_regras(_regras_da_carga()) as foto,             (retratos.usando(retrato) if retrato else contextlib.nullcontext()):
        inicio = time.time()
        do_banco = config.FONTE_DADOS == "sql" and retrato is None
        if do_banco:
            retratos.descartar_preparo()
        _definir(carregando=True, erro=None, erro_em=None, mensagem="Verificando as fontes de dados...")
        try:
            fontes.verificar_acesso(NOMES)
            frames, assinaturas, do_cache, tarefas = {}, {}, {}, None
            pendentes, prazo_opcionais = {}, 0.0
            if do_banco:
                # No banco, todas as consultas rodam juntas (cada uma na sua conexão) e cada uma registra no log o
                # próprio tempo assim que termina: é assim que se descobre qual está lenta. O sistema abre quando
                # as três principais chegam; uma opcional que ainda não terminou entra depois (_completar).
                _definir(mensagem="Lendo o banco (Dados Tráfego, Base Produção e apontamentos)...")
                log.info("Lendo as consultas do banco ao mesmo tempo...")
                consultas = ThreadPoolExecutor(max_workers=len(FONTES) + len(OPCIONAIS), thread_name_prefix="consulta")
                tarefas = {f: consultas.submit(_ler_e_medir, f, not forcar, foto) for f in (*FONTES, *OPCIONAIS)}
                consultas.shutdown(wait=False)
                try:
                    for fonte in FONTES:
                        frames[fonte], do_cache[fonte], assinaturas[fonte] = tarefas[fonte].result()
                except Exception:
                    # As outras consultas continuam rodando no banco: só sai daqui (e libera a nova tentativa)
                    # quando terminarem, para o Tráfego nunca ser lido duas vezes ao mesmo tempo.
                    esperar_todas(list(tarefas.values()))
                    raise
                prazo_opcionais = time.time() + config.SQL_ESPERA_OPCIONAIS_SEG
            for fonte in [f for f in FONTES if f not in frames]:
                _definir(mensagem=f"Lendo {NOMES[fonte]}...")
                log.info(f"Lendo {NOMES[fonte]}...")
                frames[fonte], do_cache[fonte], assinaturas[fonte] = fontes.carregar_fonte(fonte, usar_cache=not forcar)
                log.info(f"  {len(frames[fonte]):,} linhas" + (" (cache)" if do_cache[fonte] else ""))
            erros_opcionais = {}
            for fonte in OPCIONAIS:
                tarefa = tarefas.get(fonte) if tarefas else None
                if tarefa is not None:
                    try:   # depois das principais, cada opcional ainda tem um tempinho para chegar junto
                        tarefa.exception(timeout=max(0.0, prazo_opcionais - time.time()))
                    except TempoEsgotado:
                        pendentes[fonte] = tarefa
                        erros_opcionais[fonte] = AINDA_CHEGANDO
                        continue
                lido, erros_opcionais[fonte] = _ler_opcional(fonte, forcar, tarefa)
                tarefa = None
                if lido is not None:
                    frames[fonte], do_cache[fonte], assinaturas[fonte] = lido
            # Cada Future guarda o resultado da sua consulta: sem isto, as tabelas lidas ficavam na memória até o
            # fim da carga (montagem das telas e aquecimento), mesmo depois de o índice ter as próprias cópias.
            tarefas = None
            # A descrição das colunas lidas (diagnóstico) sai das tabelas: o pandas copia o `attrs` inteiro a cada
            # operação, e isso pesava em todas as telas (63 mil cópias num só pedido do Setup).
            colunas = {f: frames[f].attrs.pop("colunas", None) for f in frames}
            linhas = {f: len(frames[f]) for f in frames}
            _definir(mensagem="Cruzando OPs e máquinas...")
            # O índice monta as próprias cópias das três fontes principais: as lidas saem logo depois.
            indice = construir_indice(frames.pop("trafego"), frames.pop("producao"), frames.pop("apontamentos"))
            try:   # entregas (CPA) de cada OP: vêm com o Tráfego, a página da OP não vai mais ao banco
                indice.entregas_cpa = cpa_da_op.preparar(fontes.tirar_extra("entregas"), indice.ops_por_numero.index)
            except Exception as exc:
                indice.entregas_cpa = None
                log.warning(f"  Entregas (CPA) por OP: {exc}")
            for fonte in OPCIONAIS:
                setattr(indice, fonte, frames.get(fonte))
                setattr(indice, f"erro_{fonte}", erros_opcionais[fonte])
            if indice.tempos is not None:   # setup e paradas (como sempre) x horas em produção (tela Performance)
                indice.tempos, indice.trechos_producao = separar_producao(indice.tempos)
            try:   # arte, tintas e lotes já preparados na carga: a 1ª OP aberta não espera
                materiais.de_indice(indice)
            except Exception as exc:
                indice.materiais, indice.erro_materiais = None, f"Não foi possível montar a arte, as tintas e os lotes: {exc}"
            _definir(mensagem="Preparando as telas...")
            _preparar_telas(indice)
            duracao = round(time.time() - inicio, 1)
            with _trava:
                _publicar_regras(foto)      # junto com o índice: as telas leem o cadastro com que ele foi montado
                _estado.update(
                    indice=indice, atualizado_em=retrato["criado_em_dt"] if retrato else datetime.now(),
                    assinaturas=assinaturas, retrato=retrato["criado_em"] if retrato else None,
                    linhas=linhas, origem_cache=do_cache,
                    colunas=colunas,
                    duracao=duracao, carregando=False, mensagem="", erro=None,
                    versao=_estado["versao"] + 1, completando=[OPCIONAIS[f] for f in pendentes])
                _cache_desatualizado["quando"] = 0.0
            log.info(f"Dados prontos em {duracao}s: {len(indice.ops):,} OPs."
                     + (f" Ainda chegando: {', '.join(OPCIONAIS[f] for f in pendentes)}." if pendentes else ""))
            # Respostas da versão anterior descartadas; as telas mais pedidas já ficam prontas de novo.
            aquecidas = respostas.aquecer(respostas.nova_versao())
            if aquecidas:
                log.info(f"{aquecidas} telas mais pedidas já calculadas em {round(time.time() - inicio - duracao, 1)}s.")
            indice = None
            if pendentes:
                _completar(pendentes, forcar, inicio)
            if do_banco:   # modo equipe: o próximo host começa daqui, sem esperar o banco
                retratos.publicar(datetime.fromtimestamp(inicio))
        except Exception as exc:
            _definir(carregando=False, mensagem="", erro=str(exc), erro_em=datetime.now())
            raise
        finally:
            fontes.fim_da_carga()
            # Os objetos temporários da leitura (e o índice antigo) já saíram: a memória livre volta para o sistema.
            frames = tarefas = indice = None
            with _trava:
                _estado["completando"] = []
            protecao.devolver_memoria()


def _preparar_telas(indice):
    """Tabelas que as telas montam a partir do índice, feitas aqui (em segundo plano, antes da troca) e não
    no 1º pedido: ninguém espera por elas depois de uma atualização e dois pedidos nunca montam a mesma ao
    mesmo tempo. Fonte indisponível: a tela mostra o motivo quando for aberta.

    Cada tabela lida que já virou as tabelas das telas sai da memória assim que elas ficam prontas (_liberar_lidas):
    é a fase de maior pico da atualização (o índice antigo ainda atende enquanto o novo é montado)."""
    _liberar_lidas(indice)
    for preparar in (analises.preparar_producao, setores.preparar, perdas.tabela_de_perdas, setup.trechos_de_setup, paradas.paradas_do_indice,
                     performance.preparar, turno.trechos_do_dia_de_referencia, perdas_etapa.lancamentos_com_etapa,
                     entregas.preparar, lotes.de_indice, atendimento.preparar, unidades.cartuchos_por_folha, tintas.preparar, oee.preparar,
                     cadastro_windows.preparar):
        try:
            preparar(indice)
        except Exception as exc:
            log.warning(f"  {preparar.__module__}.{preparar.__name__}: {exc}")
        _liberar_lidas(indice)


# Tabela lida (fonte opcional) -> as tabelas das telas que a substituem por inteiro. Com todas prontas, nenhuma tela usa
# mais a lida: ela sai da memória (medido em 16/10/2026 na base de teste grande: ~70 MB a menos com os dados prontos).
SUBSTITUIDA_POR = {"tempos": ("setup", "paradas", "performance", "turno_trechos", "setores"),
                   "trechos_producao": ("performance", "setores"),
                   "perdas_etapa": ("perdas_etapa",), "materiais": ("materiais",), "atendimento": ("atendimento",),
                   "oee_producao": ("oee",), "oee_apontamentos": ("oee",),
                   "usuarios_windows": ("usuarios_windows",)}


def _liberar_lidas(indice):
    """Troca cada tabela lida já substituída por uma tabela VAZIA com as mesmas colunas: None continua querendo dizer
    "fonte indisponível" em todo o sistema, e com as tabelas das telas prontas nada mais lê a lida. Se alguma delas
    falhou ao ser montada, a lida fica (a tela tenta de novo no 1º pedido)."""
    for nome, substitutas in SUBSTITUIDA_POR.items():
        tabela = getattr(indice, nome, None)
        if isinstance(tabela, pd.DataFrame) and len(tabela) and all(s in indice.derivados for s in substitutas):
            setattr(indice, nome, tabela.iloc[0:0].copy())


def _ler_opcional(fonte, forcar, tarefa=None):
    """((DataFrame, do_cache, assinatura) ou None, mensagem de erro ou None). Nunca derruba a carga."""
    nome = OPCIONAIS[fonte]
    try:
        if tarefa is not None:   # banco: _ler_e_medir já registrou linhas, tempo ou erro
            return tarefa.result(), None
        _definir(mensagem=f"Lendo {nome}...")
        log.info(f"Lendo {nome}...")
        resultado = fontes.carregar_fonte(fonte, usar_cache=not forcar)
        log.info(f"  {nome}: {len(resultado[0]):,} linhas" + (" (cache)" if resultado[1] else ""))
        return resultado, None
    except Exception as exc:
        if tarefa is None:
            log.warning(f"  {nome}: indisponível ({exc})")
        return None, str(exc)


def _ler_e_medir(fonte, usar_cache, foto=None):
    """Lê uma fonte do banco e registra no log, assim que ela termina, as linhas e o tempo que levou.

    `foto` = as regras da carga que pediu (a consulta roda em outra thread: a janela de meses tem de ser a da carga)."""
    nome = NOMES.get(fonte) or OPCIONAIS[fonte]
    inicio = time.time()
    try:
        with _com_as_regras(foto) if foto is not None else contextlib.nullcontext():
            resultado = fontes.carregar_fonte(fonte, usar_cache=usar_cache)
    except Exception as exc:
        log.warning(f"  {nome}: falhou depois de {time.time() - inicio:.0f} s ({' '.join(str(exc).split())})"
                    + ("" if fonte in NOMES else " -- só as telas dela ficam indisponíveis"))
        raise
    log.info(f"  {nome}: {len(resultado[0]):,} linhas em {time.time() - inicio:.0f} s"
             + (" (cache)" if resultado[1] else ""))
    return resultado


# O que as telas de uma fonte opcional mostram enquanto ela ainda não chegou (o sistema já abriu com as principais).
AINDA_CHEGANDO = ("Esta parte ainda está chegando do banco: a consulta dela está mais lenta que as outras. "
                  "Ela entra sozinha quando a leitura terminar, sem reiniciar o sistema.")

# Fonte opcional -> tabelas das telas montadas com ela. Quando ela chega atrasada, só essas são refeitas, numa CÓPIA
# do índice (turno_trechos e o catálogo de lotes já tinham sido montados sem ela; o resto é reaproveitado).
DERIVADOS_DA_FONTE = {TEMPOS: ("setup", "paradas", "performance", "turno_trechos", "setores"),
                      PERDAS_ETAPA: ("perdas_etapa",),
                      MATERIAIS: ("materiais", "tintas", "lotes"), LOTES: ("lotes",), ATENDIMENTO: ("atendimento", "cartuchos_por_folha"),
                      OEE_PRODUCAO: ("oee",), OEE_APONTAMENTOS: ("oee",), USUARIOS_WINDOWS: ("usuarios_windows",)}


def _com_fonte(indice, fonte, lido, erro):
    """Um índice NOVO = o publicado + a fonte opcional que chegou depois. O publicado nunca é alterado (respostas
    guardadas e cálculos em andamento continuam certos); as tabelas das telas que não dependem dela são as mesmas.
    Roda dentro da carga que leu a fonte (_completar): monta com a MESMA foto das regras que montou o índice."""
    novo = copy.copy(indice)
    novo.derivados = {k: v for k, v in indice.derivados.items() if k not in DERIVADOS_DA_FONTE[fonte]}
    bases_do_oee = indice.derivados.get("oee") if fonte in (OEE_PRODUCAO, OEE_APONTAMENTOS) else None
    tabela = lido[0] if lido is not None else None
    if tabela is not None:
        tabela.attrs.pop("colunas", None)
    setattr(novo, fonte, tabela)
    setattr(novo, f"erro_{fonte}", erro)
    if fonte == TEMPOS and novo.tempos is not None:
        novo.tempos, novo.trechos_producao = separar_producao(novo.tempos)
    if fonte == MATERIAIS:
        try:
            materiais.de_indice(novo)
        except Exception as exc:
            novo.materiais, novo.erro_materiais = None, f"Não foi possível montar a arte, as tintas e os lotes: {exc}"
    if bases_do_oee is not None:   # só a base que chegou: a tabela lida da outra já saiu da memória
        try:
            oee.com_base_atrasada(novo, bases_do_oee, fonte)
        except Exception as exc:
            log.warning(f"  oee.com_base_atrasada: {exc}")
    _preparar_telas(novo)   # só monta o que falta: o resto já está em novo.derivados
    return novo


def _completar(pendentes, forcar, inicio):
    """Espera as fontes opcionais que não tinham chegado e põe cada uma no ar assim que termina, trocando o índice
    de uma vez (como numa atualização). Roda dentro da _trava_carga: nenhuma outra leitura começa no meio."""
    fonte_da_tarefa = {tarefa: fonte for fonte, tarefa in pendentes.items()}
    for tarefa in as_completed(list(fonte_da_tarefa)):
        fonte = fonte_da_tarefa.pop(tarefa)
        lido, erro = _ler_opcional(fonte, forcar, tarefa)
        try:
            with _trava:
                atual = _estado["indice"]
            novo = _com_fonte(atual, fonte, lido, erro)
        except Exception as exc:   # nunca derruba o que já está no ar
            log.warning(f"  {OPCIONAIS[fonte]}: não entrou ({exc})")
            novo = None
        with _trava:
            pendentes.pop(fonte, None)
            _estado["completando"] = [OPCIONAIS[f] for f in pendentes]
            if novo is not None:
                _estado["indice"] = novo
                _estado["versao"] += 1
                if lido is not None:
                    _estado["linhas"] = {**_estado["linhas"], fonte: len(lido[0])}
                    _estado["origem_cache"] = {**_estado["origem_cache"], fonte: lido[1]}
                    _estado["assinaturas"] = {**_estado["assinaturas"], fonte: lido[2]}
        entrou = novo is not None
        lido = atual = novo = tarefa = None
        if entrou:
            respostas.aquecer(respostas.nova_versao())
            log.info(f"{OPCIONAIS[fonte]}: {'entrou no ar' if erro is None else 'fica indisponível'} "
                     f"({round(time.time() - inicio)} s depois do início da leitura).")


# ------------------------------------------------------------------ recálculo sem banco (regras editáveis)

# Quanto um recálculo espera uma leitura em andamento terminar antes de desistir (a leitura leva minutos: esperar
# mais só seguraria o pedido de quem salvou). Desistiu = o valor não é salvo e a pessoa tenta de novo.
ESPERA_RECALCULO_SEG = 5
DADOS_OCUPADOS = "Os dados estão sendo atualizados; tente salvar de novo em instantes."
# Uma fonte opcional atrasada ainda está chegando (_completar segura a trava): pode levar vários minutos.
DADOS_CHEGANDO = "Os dados ainda estão chegando do banco; tente salvar de novo em alguns minutos."


def _ocupado():
    with _trava:
        chegando = bool(_estado["completando"])
    return regras.ErroRegra(DADOS_CHEGANDO if chegando else DADOS_OCUPADOS)


@contextlib.contextmanager
def reservar_para_recalculo():
    """Segura a trava das leituras (esperando no máximo ESPERA_RECALCULO_SEG) ou levanta regras.ErroRegra.

    `regras.alterar` usa em volta de gravar o valor + rodar os ganchos: uma leitura que começa no meio espera o fim
    (e então lê o valor que valeu), e uma leitura em andamento nunca monta as telas com um valor que depois é recusado."""
    if not _trava_carga.acquire(timeout=ESPERA_RECALCULO_SEG):
        raise _ocupado()
    try:
        yield
    finally:
        _trava_carga.release()


def recalcular_derivados(chaves, refazer):
    """Refaz as tabelas das telas `chaves` (de `indice.derivados`) a partir da memória, sem banco, e troca o índice.

    `refazer(indice)` recebe o índice publicado e devolve {chave: tabela NOVA} só para as `chaves` que ele tem (uma
    tabela que não existe, porque a fonte não foi lida ou falhou, fica como está: a tela a monta no 1º pedido, já com
    as regras de agora). Nunca altera nada do publicado (as respostas guardadas não perceberiam): o índice novo é uma
    CÓPIA, como em `_com_fonte`, com as outras tabelas reaproveitadas, trocada de uma vez (`versao` sobe, respostas
    descartadas e as mais pedidas recalculadas em segundo plano). Enquanto roda, `status()["recalculando"]` é True.

    Usa a trava das leituras: com uma leitura (ou outro recálculo) em andamento espera até ESPERA_RECALCULO_SEG e
    desiste com regras.ErroRegra(DADOS_OCUPADOS). Se `refazer` levanta erro, nada é publicado e o erro sobe (o gancho
    da regra falha e `regras.alterar` volta o valor). True = feito (ou nada a refazer)."""
    chaves = tuple(chaves)
    if not _trava_carga.acquire(timeout=ESPERA_RECALCULO_SEG):
        raise _ocupado()
    trocou = False
    try:
        with _trava:
            atual = _estado["indice"]
            if atual is None:      # nada publicado: a próxima leitura já monta as telas com as regras de agora
                return True
            _estado["recalculando"] = True
        inicio = time.time()
        novas = refazer(atual)
        fora = set(novas) - set(chaves)
        if fora:
            raise ValueError(f"O recálculo devolveu tabelas que não foram pedidas: {', '.join(sorted(fora))}")
        if novas:
            novo = copy.copy(atual)
            novo.derivados = {**atual.derivados, **novas}
            with _trava:
                _estado["indice"] = novo
                _estado["versao"] += 1
            trocou = True
            log.info(f"Regras: {', '.join(novas)} recalculado(s) em {time.time() - inicio:.1f} s, sem consultar o banco.")
        atual = novo = novas = None
    finally:
        with _trava:
            _estado["recalculando"] = False
        _trava_carga.release()
    if trocou:
        pedidos = respostas.nova_versao()
        if pedidos:
            threading.Thread(target=respostas.aquecer, args=(pedidos,), daemon=True, name="aquecer-recalculo").start()
        protecao.devolver_memoria()   # o índice anterior (e as tabelas trocadas) saem quando os pedidos em curso acabam
    return True


def _recalcular_paradas_setup(ids):
    """Gancho do grupo `paradas_setup`: refaz só as marcas da tabela das Paradas e/ou do Setup (as regras que mudaram)."""
    de_paradas = {"paradas_setup.paradas_suspeita_min", "paradas_setup.codigos_nao_identificados"}
    chaves = tuple(c for c, mudou in (("paradas", bool(de_paradas & set(ids))),
                                      ("setup", "paradas_setup.setup_trecho_suspeito_min" in ids)) if mudou)

    def refazer(indice):
        novas = {}
        if "paradas" in chaves and "paradas" in indice.derivados:
            novas["paradas"] = paradas.reaplicar_limites(
                indice.derivados["paradas"], regras.valor("paradas_setup.paradas_suspeita_min"),
                regras.valor("paradas_setup.codigos_nao_identificados"))
        if "setup" in chaves and "setup" in indice.derivados:
            novas["setup"] = setup.reaplicar_limites(indice.derivados["setup"],
                                                     regras.valor("paradas_setup.setup_trecho_suspeito_min"))
        return novas

    return recalcular_derivados(chaves, refazer) if chaves else True


def _recalcular_performance(ids):
    """Gancho do grupo `performance`: refaz a tabela da tela com o fator e os limites de agora (performance.parametros)."""
    def refazer(indice):
        if "performance" not in indice.derivados:      # fonte não lida: a tela monta no 1º pedido, já com as regras
            return {}
        return {"performance": performance.reaplicar_regras(indice.derivados["performance"], performance.parametros())}

    return recalcular_derivados(("performance",), refazer)


regras.RESERVA_PARA_RECALCULO = reservar_para_recalculo
regras.GANCHOS_RECOMPUTE.setdefault("paradas_setup", []).append(_recalcular_paradas_setup)
regras.GANCHOS_RECOMPUTE.setdefault("performance", []).append(_recalcular_performance)


def _em_segundo_plano(forcar, retrato=None, depois=None):
    try:
        carregar_dados(forcar=forcar, retrato=retrato)
    except Exception as exc:  # o erro fica guardado no estado; a tela mostra a mensagem
        log.error(f"Falha ao carregar: {exc}")
        if retrato is not None:   # retrato estragado: o banco, como sempre
            _em_segundo_plano(forcar)
            return
    if depois is not None:
        depois()


def retrato_atrasado(criado_em, agora, horas=None):
    """O retrato é de antes do último horário automático que já passou (ex.: das 15 h de ontem, e já são 9 h)."""
    horas = horas_automaticas() if horas is None else horas
    if not horas:
        return False
    passados = [datetime.combine(agora.date(), datetime.min.time()) + timedelta(hours=h) for h in horas]
    passados = [m for m in passados if m <= agora] or [m - timedelta(days=1) for m in passados[-1:]]
    return criado_em < max(passados)


def partida_da_equipe(agora=None):
    """Modo equipe: com um retrato válido no Drive, o host abre com ele em segundos e, se ele for de antes do último
    horário automático já passado, lê o banco logo em seguida (o retrato atende até lá). Sem retrato, a carga normal."""
    manifesto = retratos.valido(agora)
    if manifesto is None:
        return iniciar_carregamento()
    log.info(f"Abrindo com o retrato do Drive (dados de {manifesto['criado_em_dt']:%d/%m %H:%M}).")
    depois = None
    if retrato_atrasado(manifesto["criado_em_dt"], agora or datetime.now()):
        def depois():
            log.info("O retrato é de antes do último horário de atualização: lendo o banco agora.")
            iniciar_carregamento(forcar=True)
    return iniciar_carregamento(retrato=manifesto, depois=depois)


def iniciar_carregamento(forcar=False, retrato=None, depois=None):
    """Dispara a leitura em segundo plano (se já não houver uma em andamento)."""
    with _trava:
        if _estado["carregando"] or _estado["completando"]:   # completando = a leitura anterior ainda termina
            return False
        _estado["carregando"] = True
        _estado["mensagem"] = "Iniciando..."
        _estado["erro"] = None
        _estado["erro_em"] = None
    threading.Thread(target=_em_segundo_plano, args=(forcar, retrato, depois), daemon=True, name="carga-planilhas").start()
    return True


def obter_indice():
    """Índice pronto para uso. Se ainda não existe, dispara a carga e avisa a tela."""
    with _trava:
        indice = _estado["indice"]
        erro = _estado["erro"]
        carregando = _estado["carregando"]
    if indice is not None:
        return indice
    if erro and not carregando:
        raise FileNotFoundError(erro)
    iniciar_carregamento()
    raise DadosCarregando("Carregando as planilhas...")


def fontes_desatualizadas(max_idade=30):
    """Fontes cujo arquivo mudou desde a última leitura (verificação leve, com cache curto)."""
    agora = time.time()
    with _trava:
        if agora - _cache_desatualizado["quando"] < max_idade:
            return list(_cache_desatualizado["valor"])
        lidas = dict(_estado["assinaturas"])
    if not lidas:
        return []
    mudou = []
    for fonte in FONTES:
        atual = fontes.assinatura_fonte(fonte)
        if atual is not None and lidas.get(fonte) != atual:
            mudou.append(fonte)
    with _trava:
        _cache_desatualizado.update(quando=agora, valor=mudou)
    return mudou


def status():
    with _trava:
        copia = dict(_estado)
    pronto = copia["indice"] is not None
    if copia["carregando"]:
        estado = "recarregando" if pronto else "carregando"
    elif pronto:
        estado = "pronto"
    else:
        estado = "erro" if copia["erro"] else "inicial"
    return {
        "estado": estado,
        "mensagem": copia["mensagem"],
        "erro": copia["erro"],
        "erro_em": copia["erro_em"].isoformat() if copia["erro_em"] else None,
        "atualizado_em": copia["atualizado_em"].isoformat() if copia["atualizado_em"] else None,
        "duracao_segundos": copia["duracao"],
        "versao": copia["versao"],
        "completando": list(copia["completando"]),
        "recalculando": bool(copia["recalculando"]),
        "linhas": copia["linhas"],
        "ops": int(len(copia["indice"].ops)) if pronto else 0,
        "modo_demo": config.MODO_DEMO,
        "desatualizado": [NOMES[f] for f in fontes_desatualizadas()] if pronto else [],
        "origem": config.FONTE_DADOS,
        "proxima_atualizacao": _agendador["proxima"].isoformat() if _agendador["thread"] and _agendador["proxima"] else None,
        "fontes": {f: fontes.descricao(f) for f in FONTES},
    }


# ------------------------------------------------------------------ atualização automática

def horas_automaticas(texto=None):
    """As horas cheias da atualização automática, em ordem. Sem `texto` ("7-17", "7,12,17", vazio), vale a regra
    `sistema.atualizacao_automatica` (a salva na tela ou, sem ela, a do config), lida a cada chamada."""
    if texto is None:
        return [int(h) for h in regras.valor("sistema.atualizacao_automatica")]
    return regras.horas_do_texto(texto)


def proxima_atualizacao(agora=None, horas=None):
    """Próximo horário automático depois de `agora` (None = desligada)."""
    horas = horas_automaticas() if horas is None else horas
    if not horas:
        return None
    agora = agora or datetime.now()
    hoje = agora.replace(minute=0, second=0, microsecond=0)
    for dia in range(2):
        for hora in horas:
            candidato = (hoje + timedelta(days=dia)).replace(hour=hora)
            if candidato > agora:
                return candidato
    return None


_agendador = {"thread": None, "proxima": None}

# Atualização automática que falha (ex.: o banco fica em restauração por uns minutos perto das 8h)
# tenta de novo uma vez, depois deste intervalo, se a próxima automática não estiver logo ali.
REPETIR_DEPOIS = timedelta(minutes=10)


def nova_tentativa(falhou_em, seguinte):
    """Quando tentar de novo uma atualização automática que falhou (None = esperar a próxima)."""
    tentativa = falhou_em + REPETIR_DEPOIS
    if seguinte is not None and tentativa >= seguinte - REPETIR_DEPOIS:
        return None
    return tentativa


def _esperar_ate(momento):
    while datetime.now() < momento:
        time.sleep(min(30, max(1, (momento - datetime.now()).total_seconds())))


def _falhou_ao_terminar():
    """Espera a leitura em andamento terminar; devolve o horário da falha (ou None se deu certo)."""
    while True:
        with _trava:
            if not _estado["carregando"]:
                return _estado["erro_em"]
        time.sleep(15)


def _esperar_proximo_horario():
    """Espera o próximo horário automático. Os horários vêm da regra a CADA volta (de no máximo 30 s): se alguém os
    muda na tela, o alvo muda junto; sem nenhum horário (desligada), só confere de novo a cada minuto."""
    alvo = proxima_atualizacao()
    while True:
        agora = datetime.now()
        if alvo is not None and agora >= alvo:
            return alvo
        novo = proxima_atualizacao(agora)
        if novo != alvo:
            alvo = novo
        _agendador["proxima"] = alvo
        time.sleep(60 if alvo is None else min(30, max(1, (alvo - datetime.now()).total_seconds())))


def _laco_agendador():
    while True:
        proxima = _esperar_proximo_horario()
        _agendador["proxima"] = proxima
        # Se já houver uma leitura em andamento (alguém clicou Atualizar), esta é pulada.
        iniciado = iniciar_carregamento(forcar=True)
        log.info(f"Atualização automática das {proxima:%H:%M}: {'iniciada' if iniciado else 'pulada (já atualizando)'}")
        seguinte = proxima_atualizacao(proxima)
        falhou_em = _falhou_ao_terminar() if iniciado else None
        tentativa = nova_tentativa(falhou_em, seguinte) if falhou_em else None
        if tentativa:
            log.warning(f"Atualização automática falhou; nova tentativa às {tentativa:%H:%M}.")
            _agendador["proxima"] = tentativa
            _esperar_ate(tentativa)
            iniciar_carregamento(forcar=True)
            _falhou_ao_terminar()


def _laco_partida():
    """Enquanto o sistema estiver SEM dados e a última leitura tiver falhado, tenta de novo a cada REPETIR_DEPOIS.

    Caso real (2026-10-16): o servidor da rede subiu perto das 8h com o banco do Tráfego em restauração (erro 4060,
    "Cannot open database") e ficou sem dados até alguém clicar em Atualizar. Com dados (mesmo antigos), quem
    cuida das novas leituras é o agendador; aqui só se trata o "sem nada".
    """
    # Sem dados e o banco não respondeu: abre com a cópia da última leitura (retrato local, de qualquer idade) e
    # continua tentando o banco até uma leitura dar certo (pedido do usuário, 2026-11-30). No modo equipe, quem
    # decide quando sair do retrato é a partida_da_equipe.
    tentou_retrato = False
    while True:
        falhou_em = _falhou_ao_terminar()
        with _trava:
            sem_dados = _estado["indice"] is None
            no_retrato = _estado["retrato"] is not None and config.PASTA_EQUIPE is None
        if sem_dados and falhou_em and not tentou_retrato:
            tentou_retrato = True
            manifesto = retratos.valido(qualquer_idade=True)
            if manifesto is not None:
                log.warning(f"O banco não respondeu: abrindo com os dados da última leitura "
                            f"({manifesto['criado_em_dt']:%d/%m %H:%M}).")
                iniciar_carregamento(retrato=manifesto)
                continue
        if not no_retrato and (not falhou_em or not sem_dados):
            return
        tentativa = datetime.now() + REPETIR_DEPOIS
        log.warning(f"Sem dados: a leitura falhou; nova tentativa às {tentativa:%H:%M}.")
        _esperar_ate(tentativa)
        iniciar_carregamento()


def vigiar_partida():
    """Liga a nova tentativa da primeira leitura (chamado logo depois de iniciar_carregamento, na partida)."""
    threading.Thread(target=_laco_partida, daemon=True, name="nova-tentativa-partida").start()


def iniciar_agendador():
    """Liga a atualização automática (uma vez; só faz algo se houver horas configuradas)."""
    if _agendador["thread"] is not None or not horas_automaticas():
        return False
    _agendador["thread"] = threading.Thread(target=_laco_agendador, daemon=True, name="atualizacao-automatica")
    _agendador["thread"].start()
    log.info(f"Atualização automática às {', '.join(f'{h}h' for h in horas_automaticas())}.")
    return True


def liberado_para_atualizar(agora=None):
    """Quando o botão Atualizar fica liberado de novo (None = já está): a regra `sistema.atualizacao_manual_min`
    (minutos) depois da última leitura que deu certo. Depois de uma falha, liberado na hora (quem clica quer tentar de novo)."""
    minutos = regras.valor("sistema.atualizacao_manual_min")
    with _trava:
        ultima = _estado["atualizado_em"]
    if minutos <= 0 or ultima is None:
        return None
    liberado = ultima + timedelta(minutes=minutos)
    return liberado if liberado > (agora or datetime.now()) else None


def recarregar_dados(aguardar=False):
    """Relê as planilhas ignorando o cache. Em segundo plano, a menos que `aguardar`."""
    if aguardar:
        carregar_dados(forcar=True)
        return True
    return iniciar_carregamento(forcar=True)


def colunas_lidas():
    """Quais colunas de cada planilha o sistema leu e quais ignorou (para conferência)."""
    with _trava:
        colunas = dict(_estado["colunas"])
    nomes = {**NOMES, **OPCIONAIS}
    return {nomes[f]: colunas.get(f) for f in (*FONTES, *OPCIONAIS) if colunas.get(f)}
