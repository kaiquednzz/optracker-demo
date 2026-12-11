"""Respostas prontas da API: cada tela é calculada uma vez por versão dos dados e servida pronta a todos.

Os dados só mudam quando o índice é trocado (atualização automática 3x por dia, botão Atualizar ou
mudança nas Configurações), e a fábrica inteira abre as mesmas telas com os mesmos filtros. Então:

- Rota marcada com `@guardada` (só as que dependem apenas do índice + filtros da URL, nunca de quem
  está usando): a 1ª pessoa calcula; as seguintes recebem a resposta guardada (~1 ms em vez de
  centenas de ms de pandas). O Python faz esses cálculos UM DE CADA VEZ (GIL), então cada cálculo
  evitado é fila a menos para todo mundo.
- Muitos pedindo a mesma tela AO MESMO TEMPO (ex.: logo depois da atualização): só um calcula, os
  outros esperam esse cálculo e recebem a mesma resposta.
- A resposta é guardada já comprimida (gzip: ~10x menor na rede) e com ETag: quem já tem a mesma
  resposta no navegador recebe "304, não mudou", sem corpo nenhum.
- Trocou o índice (`nova_versao`) = tudo descartado: nunca aparece dado velho. As telas mais pedidas
  da versão anterior são calculadas de novo em segundo plano (`aquecer`), para ninguém esperar.
- Limite de memória (`config.CACHE_RESPOSTAS_MB`): passou dele, sai a resposta usada há mais tempo.
- Só o CÁLCULO entra na fila de cálculos (`protecao.vaga_de_calculo`): resposta pronta sai na hora, mesmo
  com a fila cheia.

`comprimir` (ligado em app.py) faz o mesmo gzip para as respostas que não são guardadas e para os
arquivos estáticos (JS/CSS, comprimidos uma vez só por versão do arquivo).
"""
import gzip
import hashlib
import json
import threading
from collections import Counter, OrderedDict
from dataclasses import dataclass
from functools import wraps

from flask import Response, make_response, request

from backend import config
from backend.services import protecao

TIPOS_COMPRIMIVEIS = {"application/json", "text/html", "text/css", "text/javascript", "application/javascript",
                      "text/csv", "text/plain", "image/svg+xml", "application/manifest+json"}
TAMANHO_MINIMO_GZIP = 1024        # abaixo disso, comprimir não compensa
NIVEL_GZIP = 6
ESPERA_MAXIMA = 300               # segundos esperando o cálculo de outra pessoa antes de calcular por conta própria
CABECALHOS_GUARDADOS = ("Content-Disposition",)
ARQUIVO_POPULARES = "respostas_populares.json"
PROCURA_MAXIMA = 5000             # URLs diferentes contadas para o aquecimento (passou disso, ficam as mais pedidas)


@dataclass
class _Resposta:
    comprimido: bytes
    tipo: str
    cabecalhos: dict
    etag: str


_trava = threading.Lock()
_entradas = OrderedDict()         # chave -> _Resposta; a usada mais recentemente fica no fim
_bytes = 0
_em_calculo = {}                  # chave -> Event: quem chega enquanto outro calcula espera por ele
_versao = 0
_procura = Counter()              # (caminho, filtros) -> pedidos nesta versão (decide o que aquecer)
_estatisticas = Counter()         # prontas / calculadas / esperaram / nao_modificadas
_aquecendo = threading.local()
_app = None
_estaticos = {}                   # (arquivo, etag) -> corpo comprimido
_trava_estaticos = threading.Lock()


def ligar(app):
    """Guarda o app do Flask para o aquecimento conseguir chamar as rotas."""
    global _app
    _app = app


def _limite_bytes():
    return max(0, config.CACHE_RESPOSTAS_MB) * 1024 * 1024


def _hoje():
    from backend.services import analises   # "hoje", "ontem", "esta semana" mudam à meia-noite
    return analises._hoje().isoformat()


def _pedido():
    """(caminho, filtros) do pedido atual: a mesma tela com os filtros em outra ordem é a mesma resposta."""
    filtros = tuple(sorted((k, v) for k, v in request.args.items(multi=True) if v != ""))
    return request.path, filtros


# ------------------------------------------------------------------ guardar e servir

def guardada(view):
    """Decorador das rotas cuja resposta só depende dos dados carregados e dos filtros da URL."""
    @wraps(view)
    def envolta(*args, **kwargs):
        if not _limite_bytes():
            with protecao.vaga_de_calculo():
                return view(*args, **kwargs)
        pedido = _pedido()
        chave = (*pedido, _hoje())
        aquecimento = getattr(_aquecendo, "ativo", False)
        with _trava:
            if not aquecimento:
                _contar_procura(pedido)
            pronta = _pegar(chave)
            if pronta is None:
                espera = _em_calculo.get(chave)
                calculo_meu = espera is None
                if calculo_meu:
                    espera = _em_calculo[chave] = threading.Event()
                versao = _versao
        if pronta is not None:
            _contar("prontas")
            return _servir(pronta)
        if not calculo_meu:
            # Outra pessoa já está calculando exatamente esta tela: espera e aproveita o resultado.
            espera.wait(ESPERA_MAXIMA)
            with _trava:
                pronta = _pegar(chave)
            _contar("esperaram")
            if pronta is not None:
                return _servir(pronta)
            with protecao.vaga_de_calculo():
                return view(*args, **kwargs)
        try:
            with protecao.vaga_de_calculo():      # a fila de cálculos (services/protecao.py)
                resposta = make_response(view(*args, **kwargs))
            _contar("calculadas")
            if resposta.status_code != 200 or resposta.direct_passthrough:
                return resposta    # erro (404, 400...) ou arquivo: não guarda
            nova = _nova_resposta(resposta)
            _guardar(chave, nova, versao)
            return _servir(nova)
        finally:
            with _trava:
                _em_calculo.pop(chave, None)
            espera.set()
    return envolta


def _contar_procura(pedido):
    """Conta o pedido para o aquecimento (chamar com a trava). Cada URL diferente (cada tecla da pesquisa, cada OP
    aberta) vira uma chave, e a contagem só zerava na troca dos dados: sem teto, crescia o dia inteiro. Passou de
    PROCURA_MAXIMA, ficam só as mais pedidas (as que importam para o aquecimento)."""
    _procura[pedido] += 1
    if len(_procura) > PROCURA_MAXIMA:
        mais_pedidas = _procura.most_common(PROCURA_MAXIMA // 2)
        _procura.clear()
        _procura.update(dict(mais_pedidas))


def _contar(evento):
    """As estatísticas são contadas com a trava: o += de um Counter não é atômico entre as threads do servidor."""
    with _trava:
        _estatisticas[evento] += 1


def _pegar(chave):
    """Resposta guardada (e marcada como usada agora). Chamar com a trava."""
    pronta = _entradas.get(chave)
    if pronta is not None:
        _entradas.move_to_end(chave)
    return pronta


def _nova_resposta(resposta):
    corpo = resposta.get_data()
    return _Resposta(
        comprimido=gzip.compress(corpo, NIVEL_GZIP, mtime=0),
        tipo=resposta.content_type,
        cabecalhos={c: resposta.headers[c] for c in CABECALHOS_GUARDADOS if c in resposta.headers},
        etag=hashlib.blake2b(corpo, digest_size=12).hexdigest())


def _guardar(chave, nova, versao):
    global _bytes
    tamanho = len(nova.comprimido)
    limite = _limite_bytes()
    with _trava:
        if versao != _versao or tamanho > limite // 4:
            return     # os dados mudaram durante o cálculo (ou a resposta é grande demais): não guarda
        if chave in _entradas:
            _bytes -= len(_entradas.pop(chave).comprimido)
        _entradas[chave] = nova
        _bytes += tamanho
        while _bytes > limite and _entradas:
            _, antiga = _entradas.popitem(last=False)
            _bytes -= len(antiga.comprimido)


def _servir(pronta):
    cabecalhos = {"ETag": f'"{pronta.etag}"', "Cache-Control": "private, no-cache", "Vary": "Accept-Encoding",
                  **pronta.cabecalhos}
    if request.if_none_match.contains(pronta.etag):
        _contar("nao_modificadas")
        return Response(status=304, headers=cabecalhos)
    if "gzip" in request.accept_encodings:
        resposta = Response(pronta.comprimido, content_type=pronta.tipo, headers=cabecalhos)
        resposta.headers["Content-Encoding"] = "gzip"
        return resposta
    return Response(gzip.decompress(pronta.comprimido), content_type=pronta.tipo, headers=cabecalhos)


# ------------------------------------------------------------------ versões dos dados

def limpar():
    """Descarta todas as respostas guardadas (ex.: as Configurações mudaram)."""
    global _bytes, _versao
    with _trava:
        _entradas.clear()
        _bytes = 0
        _versao += 1


def nova_versao():
    """O índice foi trocado: descarta o que foi guardado e devolve as telas a aquecer (as mais pedidas)."""
    with _trava:
        mais_pedidas = [list(p) for p, _ in _procura.most_common(config.AQUECER_RESPOSTAS)]
        _procura.clear()
    limpar()
    arquivo = config.PASTA_CACHE / ARQUIVO_POPULARES
    try:
        if mais_pedidas:     # guardadas em disco: depois de reiniciar o servidor, ainda sabe o que aquecer
            arquivo.parent.mkdir(parents=True, exist_ok=True)
            arquivo.write_text(json.dumps(mais_pedidas, ensure_ascii=False), encoding="utf-8")
        elif arquivo.exists():
            mais_pedidas = json.loads(arquivo.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        pass
    return [(caminho, [tuple(par) for par in filtros]) for caminho, filtros in mais_pedidas[:config.AQUECER_RESPOSTAS]]


def aquecer(pedidos):
    """Calcula de novo as telas mais pedidas (em segundo plano, logo depois da troca do índice)."""
    if _app is None or not _limite_bytes():
        return 0
    feitas = 0
    _aquecendo.ativo = True
    try:
        for caminho, filtros in pedidos:
            try:
                with _app.test_request_context(caminho, query_string=filtros):
                    _app.dispatch_request()     # só a rota (sem login): ela mesma guarda a resposta
                feitas += 1
            except Exception:
                pass   # filtro que deixou de existir, dados indisponíveis...: quem pedir vê o erro normal
    finally:
        _aquecendo.ativo = False
    return feitas


def situacao():
    """Para o diagnóstico: quantas respostas, quanto de memória e quantas vezes evitou recalcular."""
    with _trava:
        return {"respostas": len(_entradas), "mb": round(_bytes / 2**20, 1), "limite_mb": config.CACHE_RESPOSTAS_MB,
                "versao": _versao, **_estatisticas}


# ------------------------------------------------------------------ compressão (o resto das respostas)

def comprimir(resposta):
    """gzip na resposta, se o navegador aceita e vale a pena. Estáticos: comprimidos uma vez por versão."""
    if (resposta.status_code != 200 or "Content-Encoding" in resposta.headers
            or resposta.mimetype not in TIPOS_COMPRIMIVEIS or "gzip" not in request.accept_encodings):
        return resposta
    estatico = resposta.direct_passthrough
    chave = (request.path, resposta.headers.get("ETag")) if estatico else None
    comprimido = None
    if chave is not None and chave[1]:
        with _trava_estaticos:
            comprimido = _estaticos.get(chave)
        if comprimido is not None and hasattr(resposta.response, "close"):
            resposta.response.close()          # o arquivo aberto pelo Flask não vai ser lido
    if comprimido is None:
        resposta.direct_passthrough = False   # arquivo enviado em partes -> lido inteiro (JS/CSS são pequenos)
        corpo = resposta.get_data()
        if len(corpo) < TAMANHO_MINIMO_GZIP:
            return resposta
        comprimido = gzip.compress(corpo, NIVEL_GZIP, mtime=0)
        if chave is not None and chave[1]:
            with _trava_estaticos:
                if len(_estaticos) > 200:
                    _estaticos.clear()
                _estaticos[chave] = comprimido
    resposta.direct_passthrough = False
    resposta.set_data(comprimido)
    resposta.headers["Content-Encoding"] = "gzip"
    resposta.vary.add("Accept-Encoding")
    return resposta
