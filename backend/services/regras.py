"""Regras de negócio editáveis pela tela: registro, arquivo, validação, efeitos e rastro.

Cada regra tem grupo, rótulo, tipo, faixa, PADRÃO (lido do `config` no momento da leitura, nunca capturado: a
variável `OPTRACKER_*` continua mandando no padrão) e efeito:
- `live`: vale na hora (as respostas guardadas são descartadas);
- `recompute`: refaz só o derivado afetado a partir da memória (ganchos em `GANCHOS_RECOMPUTE`, sem banco);
- `proxima_carga`: vale na próxima atualização dos dados.

O que foi salvo na tela fica em `regras.json` (`config.PASTA_USUARIO`), só as DIFERENÇAS em relação ao padrão:
`{"versao": 1, "valores": {id: valor}, "meta": {id: {por, em, motivo, anterior}}}`. Cada alteração vai também para o
registro de alterações (`alteracoes.py`, evento `regra_alterada`, com antes → depois, motivo, quem e computador).
Valor salvo > padrão do código. Apagar o `regras.json` devolve tudo ao padrão (o `configuracoes.json` antigo, depois de
migrado, vira `configuracoes.json.migrado` e não é lido de novo; só o histórico dele continua legível).

Ganchos de recálculo (`GANCHOS_RECOMPUTE[grupo]`): leem os valores por `regras.valor` (que já são os propostos), devem
poder rodar de novo sem efeito colateral (idempotentes) e devolvem False se não deu certo. Se um falha, o valor salvo
volta ao que era, as respostas guardadas são descartadas e os ganchos que já tinham dado certo rodam de novo com o valor
restaurado, para o derivado não ficar montado com o valor recusado.

Regra nova = um `registrar(Regra(...))` e a leitura por `regras.valor("grupo.nome")` onde o código usava `config.X`.
Este módulo não depende do índice nem das rotas.
"""
import contextlib
import copy
import json
import math
import os
import shutil
import threading
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path
from typing import Any, Callable, Optional

from backend import config
from backend.registro import log
from backend.services import alteracoes, maquinas, oee_cadastro, respostas, setores
from backend.utils.texto import normalizar_texto
from backend.utils.copias import guardar_copia

NOME_ARQUIVO = "regras.json"
NOME_ARQUIVO_ANTIGO = "configuracoes.json"     # as 3 configurações de antes; migradas na primeira leitura
POR_MIGRACAO = "migrado de Configurações"
MOTIVO_MIGRACAO = "Migração das Configurações"
MOTIVO_MINIMO = 5
MOTIVO_MAXIMO = 300
TEXTO_MAXIMO = 80
ITENS_MAXIMO_PADRAO = 50

TIPOS = ("int", "float", "percent", "texto", "lista", "mapa", "tabela")
LINHAS_MAXIMO = 100         # tabela: linhas (máquinas)
CAMPOS_MAXIMO = 20          # tabela: campos por linha
EFEITOS = ("live", "recompute", "proxima_carga")

# grupo -> permissão que deixa editar (services/acesso.py: PERMISSOES)
PERMISSAO_DO_GRUPO = {
    "rankings": "editar_rankings",
    "telas": "editar_telas",
    "performance": "editar_performance",
    "paradas_setup": "editar_paradas_setup",
    "oee": "editar_oee",
    "maquinas": "editar_maquinas",
    "sistema": "editar_sistema",
}
NOMES_DOS_GRUPOS = {
    "rankings": "Rankings", "telas": "Telas", "performance": "Performance", "paradas_setup": "Paradas e Setup",
    "oee": "OEE", "maquinas": "Máquinas", "sistema": "Sistema",
}

# grupo -> funções chamadas (com os ids alterados) quando uma regra `recompute` do grupo muda. Devolver False (ou
# levantar erro) = não deu para recalcular: o valor salvo volta ao que era e a pessoa recebe a mensagem (a de um
# ErroRegra levantado pelo gancho vai como está). Os ganchos dos dados são registrados por `dados.py`.
GANCHOS_RECOMPUTE: dict[str, list[Callable[[list[str]], bool]]] = {}

# Reserva dos dados para um recálculo (registrada por `dados.py`): um gerenciador de contexto que segura a trava das
# cargas desde ANTES de gravar o valor até o fim dos ganchos, para uma carga nunca montar as telas com um valor que
# depois é recusado. Se uma carga está rodando, ele espera um pouco e levanta ErroRegra: nada é gravado.
RESERVA_PARA_RECALCULO: Optional[Callable[[], Any]] = None

# grupo -> conferência que olha o conjunto das mudanças do pedido JUNTO com os valores que valem para as outras regras do
# grupo (regras que só fazem sentido juntas, como "uma máquina em uma base só"). `v(novos, resultante)`: `novos` =
# {id: valor já validado}; `resultante(id)` = o valor que a regra terá depois (o novo, ou o de agora). Levanta ErroRegra.
VALIDADORES_DE_GRUPO: dict[str, Callable[[dict, Callable[[str], Any]], None]] = {}


class ErroRegra(ValueError):
    """Valor ou pedido inválido. A mensagem já está em português e pode ir para a tela."""


@dataclass(frozen=True)
class Regra:
    id: str                                  # "grupo.nome"
    grupo: str
    rotulo: str
    tipo: str                                # int | float | percent | texto | lista | mapa | tabela
    padrao_de: Callable[[], Any]             # lido a cada uso (o config pode mudar; os testes trocam)
    minimo: Optional[float] = None
    maximo: Optional[float] = None
    unidade: str = ""
    efeito: str = "live"                     # live | recompute | proxima_carga
    ajuda: str = ""
    opcoes: Optional[tuple] = None           # valores permitidos (texto, itens de lista, valores de mapa)
    max_itens: Optional[int] = None          # lista e mapa
    ambiente: Optional[str] = None           # variável OPTRACKER_* que alimenta o padrão no config, se houver
    validador: Optional[Callable[[Any], Any]] = None   # confere o valor JÁ no tipo certo e devolve o normalizado (ErroRegra)
    campos: Optional[dict] = None            # tabela: campo -> (mínimo, máximo, "pos"|"num"[, rótulo]); "pos" = maior que o mínimo
    # mapa por diferenças: o pedido traz só o que muda ({chave: valor}; "" = desliga um item do código; None = volta o
    # item ao código) e o arquivo guarda só as diferenças; o valor da regra é o mapa inteiro que vale. O validador
    # recebe o mapa inteiro. `chave_de` diz como comparar as chaves ("imp-03 " = "Impressora 03").
    por_diferencas: bool = False
    chave_de: Optional[Callable[[str], str]] = None

    def __post_init__(self):
        if self.grupo not in PERMISSAO_DO_GRUPO:
            raise ValueError(f"Grupo de regras desconhecido: {self.grupo}")
        if not self.id.startswith(self.grupo + "."):
            raise ValueError(f"O id da regra deve começar com '{self.grupo}.': {self.id}")
        if self.tipo not in TIPOS:
            raise ValueError(f"Tipo de regra desconhecido: {self.tipo}")
        if self.efeito not in EFEITOS:
            raise ValueError(f"Efeito de regra desconhecido: {self.efeito}")
        if self.tipo == "tabela" and not self.campos:
            raise ValueError(f"Regra de tabela sem campos: {self.id}")
        if self.por_diferencas and self.tipo != "mapa":
            raise ValueError(f"Só um mapa pode ser guardado por diferenças: {self.id}")


_REGISTRO: dict[str, Regra] = {}
_trava = threading.RLock()              # estado em memória + arquivo (leituras e gravações curtas)
_trava_alteracao = threading.RLock()    # uma alteração de cada vez (os ganchos podem demorar; a leitura não espera)
_cache = {"chave": None, "estado": None}


# ------------------------------------------------------------------ registro

def registrar(regra):
    with _trava:
        if regra.id in _REGISTRO:
            raise ValueError(f"Regra já registrada: {regra.id}")
        _REGISTRO[regra.id] = regra


def _regra(id_):
    try:
        return _REGISTRO[id_]
    except KeyError:
        raise KeyError(f"Regra desconhecida: {id_}") from None


def catalogo(grupo=None):
    """As regras registradas (na ordem em que foram registradas), de um grupo ou de todos."""
    return [r for r in list(_REGISTRO.values()) if grupo is None or r.grupo == grupo]


def padrao(id_):
    """O valor do código/ambiente (cópia: lista e mapa nunca são entregues por referência)."""
    return copy.deepcopy(_regra(id_).padrao_de())


# ------------------------------------------------------------------ validação

def _formatar_numero(n):
    return str(int(n)) if float(n) == int(n) else f"{n:g}".replace(".", ",")


def _ler_numero(r, bruto):
    """Um número a partir de número ou texto ("12,5"). Só dígitos ASCII: "１２" (largura total) e "1_0" não valem."""
    if isinstance(bruto, bool) or bruto is None:
        raise ErroRegra(f"{r}: informe um número.")
    try:
        if isinstance(bruto, (int, float)):
            n = float(bruto)
        elif isinstance(bruto, str):
            texto = bruto.strip()
            if not texto.isascii() or "_" in texto:
                raise ValueError(texto)
            n = float(texto.replace(",", "."))
        else:
            raise ErroRegra(f"{r}: informe um número.")
    except (ValueError, OverflowError):
        raise ErroRegra(f"{r}: informe um número.") from None
    if not math.isfinite(n):
        raise ErroRegra(f"{r}: informe um número.")
    return n


def _numero(regra, bruto):
    r = regra.rotulo
    n = _ler_numero(r, bruto)
    if regra.tipo in ("int", "percent"):    # o % das regras é sempre inteiro (300 = 3 vezes): "300,5" é recusado
        if n != int(n):
            raise ErroRegra(f"{r}: informe um número inteiro.")
        n = int(n)
    else:
        n = round(n, 4)
        n = int(n) if n == int(n) else n
    if regra.minimo is not None and n < regra.minimo or regra.maximo is not None and n > regra.maximo:
        if regra.minimo is not None and regra.maximo is not None:
            raise ErroRegra(f"{r}: use um valor entre {_formatar_numero(regra.minimo)} e {_formatar_numero(regra.maximo)}.")
        raise ErroRegra(f"{r}: valor fora da faixa permitida.")
    return n


# ---- tabela: {linha: {campo: número}}. Guardada só com as DIFERENÇAS em relação ao padrão do código.

def _validar_tabela(regra, bruto):
    """As células propostas ({linha: {campo: número}}, ou None = voltar ao padrão daquela célula), já normalizadas.
    Linha que o padrão não tem e campo fora de `regra.campos` são recusados: não dá para acrescentar máquinas aqui."""
    r = regra.rotulo
    if not isinstance(bruto, dict):
        raise ErroRegra(f"{r}: informe as linhas com os valores.")
    if len(bruto) > LINHAS_MAXIMO:
        raise ErroRegra(f"{r}: use no máximo {LINHAS_MAXIMO} linhas.")
    padrao_ = regra.padrao_de()
    nomes = {str(k).casefold(): k for k in padrao_}
    saida = {}
    for linha, campos in bruto.items():
        chave = nomes.get(linha.strip().casefold()) if isinstance(linha, str) else None
        if chave is None:
            raise ErroRegra(f"{r}: \"{linha}\" não está no cadastro (não dá para acrescentar linhas aqui).")
        if chave in saida:
            raise ErroRegra(f"{r}: \"{chave}\" está repetido.")
        if not isinstance(campos, dict):
            raise ErroRegra(f"{r}: informe os campos de \"{chave}\".")
        if len(campos) > CAMPOS_MAXIMO:
            raise ErroRegra(f"{r}: use no máximo {CAMPOS_MAXIMO} campos por linha.")
        celulas = {}
        for campo, v in campos.items():
            spec = regra.campos.get(campo) if isinstance(campo, str) else None
            if spec is None:
                raise ErroRegra(f"{r}: \"{campo}\" não é um campo que se possa editar ({chave}).")
            if v is None:
                celulas[campo] = None
                continue
            celulas[campo] = _celula(f"{r} · {chave} · {spec[3] if len(spec) > 3 else campo}", spec, v,
                                     padrao_[chave].get(campo))
        saida[chave] = celulas
    return saida


def _celula(r, spec, bruto, padrao_celula):
    minimo, maximo, kind = spec[:3]
    n = round(_ler_numero(r, bruto), 4)
    n = int(n) if n == int(n) else n
    if n < minimo or n > maximo or (kind == "pos" and n <= minimo):
        de = f"maior que {_formatar_numero(minimo)}" if kind == "pos" else f"a partir de {_formatar_numero(minimo)}"
        raise ErroRegra(f"{r}: use um valor {de} e até {_formatar_numero(maximo)}.")
    if padrao_celula is not None and round(padrao_celula, 4) == n:
        return padrao_celula        # o padrão tem mais casas que o campo (1:04:05 = 64,0833...): igual é igual
    return n


def _mesclar(base, parcial, padrao_):
    """A tabela `base` com as células de `parcial` por cima (None = a célula volta ao padrão, ou some se o padrão não tem)."""
    saida = copy.deepcopy(base)
    for linha, celulas in parcial.items():
        alvo = saida.setdefault(linha, {})
        for campo, v in celulas.items():
            if v is not None:
                alvo[campo] = v
            elif campo in padrao_.get(linha, {}):
                alvo[campo] = padrao_[linha][campo]
            else:
                alvo.pop(campo, None)
    return saida


def _diferencas(tabela, padrao_):
    """Só as células de `tabela` que não são as do padrão: {linha: {campo: valor}}."""
    saida = {}
    for linha, celulas in tabela.items():
        for campo, v in celulas.items():
            if padrao_.get(linha, {}).get(campo) != v:
                saida.setdefault(linha, {})[campo] = v
    return saida


def _celulas_alteradas(antes, depois):
    """[(linha, campo)] em que as duas tabelas diferem."""
    pares = []
    for linha in list(antes) + [k for k in depois if k not in antes]:
        a, d = antes.get(linha, {}), depois.get(linha, {})
        pares += [(linha, c) for c in list(a) + [k for k in d if k not in a] if a.get(c) != d.get(c)]
    return pares


def _guardavel(regra, v):
    """O que vai para o `regras.json`: a tabela inteira (e o mapa por diferenças) vira só as diferenças."""
    if regra.por_diferencas:
        return _diferencas_do_mapa(v, regra.padrao_de())
    return _diferencas(v, regra.padrao_de()) if regra.tipo == "tabela" else v


# ---- mapa por diferenças: {chave: valor}; "" = o item do código desligado; None (só no pedido) = volta ao código.

def _comparar(regra):
    return regra.chave_de or (lambda k: k)


_avisou_sem_codigo = set()


def _validar_diferencas(regra, bruto, do_arquivo=False):
    """As diferenças propostas, já normalizadas (sem olhar o mapa inteiro: isso é `_conferir_mapa`). A chave de um item
    do código fica com o nome escrito no código; "" só desliga um item que o código tem.

    `do_arquivo`: as diferenças vêm do `regras.json` (leitura ou "voltar ao anterior"). Um item desligado que o código
    não tem mais (alguém o tirou do código depois) não desliga nada: some, com um aviso no log, e o resto vale."""
    r = regra.rotulo
    if not isinstance(bruto, dict):
        raise ErroRegra(f"{r}: informe uma lista de pares.")
    padrao_ = regra.padrao_de()
    teto = (regra.max_itens or ITENS_MAXIMO_PADRAO) + len(padrao_)
    if len(bruto) > teto:
        raise ErroRegra(f"{r}: use no máximo {regra.max_itens or ITENS_MAXIMO_PADRAO} itens.")
    comparar = _comparar(regra)
    do_codigo = {comparar(k): k for k in padrao_}
    saida, vistos = {}, set()
    for chave, v in bruto.items():
        nome = _texto(regra, chave, "nome")
        c = comparar(nome)
        if c in vistos:
            raise ErroRegra(f"{r}: \"{nome}\" está repetido.")
        vistos.add(c)
        nome = do_codigo.get(c, nome)
        if v is None:
            saida[nome] = None
        elif isinstance(v, str) and not v.strip() and not _tem_controle(v):
            if c not in do_codigo and do_arquivo:
                if (regra.id, c) not in _avisou_sem_codigo:
                    _avisou_sem_codigo.add((regra.id, c))
                    log.warning("Regras: %s desliga \"%s\", que não está mais no código; ignorado.", regra.id, nome)
                continue
            if c not in do_codigo:
                raise ErroRegra(f"{r}: \"{nome}\" não está no cadastro do código, então não há o que desligar "
                                "(para tirar um item acrescentado aqui, volte-o ao padrão).")
            saida[nome] = ""
        else:
            saida[nome] = _opcao(regra, _texto(regra, v, "valor"))
    return saida


def _mesclar_mapa(regra, base, parcial):
    """O mapa `base` com as diferenças por cima ("" = sai; None = volta ao do código, ou sai se o código não tem)."""
    comparar = _comparar(regra)
    padrao_ = regra.padrao_de()
    do_codigo = {comparar(k): k for k in padrao_}
    saida = dict(base)
    for nome, v in parcial.items():
        c = comparar(nome)
        for existente in [k for k in saida if comparar(k) == c]:
            del saida[existente]
        if v is None:
            if c in do_codigo:
                saida[do_codigo[c]] = padrao_[do_codigo[c]]
        elif v != "":
            saida[do_codigo.get(c, nome)] = v
    return saida


def _conferir_mapa(regra, mapa):
    """O mapa inteiro que vai valer: tamanho e o validador da regra (que confere o conjunto)."""
    teto = regra.max_itens or ITENS_MAXIMO_PADRAO
    if len(mapa) > teto:
        raise ErroRegra(f"{regra.rotulo}: use no máximo {teto} itens.")
    return regra.validador(mapa) if regra.validador is not None else mapa


def _diferencas_do_mapa(mapa, padrao_):
    saida = {k: v for k, v in mapa.items() if padrao_.get(k) != v}
    saida.update({k: "" for k in padrao_ if k not in mapa})
    return saida


def _para_o_rastro(regra, antes, depois):
    """Antes e depois no registro de alterações: numa tabela, só as células que mudaram."""
    if regra.por_diferencas:        # só os itens que mudaram ("" = sem o item)
        chaves = [k for k in list(antes) + [k for k in depois if k not in antes] if antes.get(k) != depois.get(k)]
        return {k: antes.get(k, "") for k in chaves}, {k: depois.get(k, "") for k in chaves}
    if regra.tipo != "tabela":
        return antes, depois
    a, d = {}, {}
    for linha, campo in _celulas_alteradas(antes, depois):
        if campo in antes.get(linha, {}):
            a.setdefault(linha, {})[campo] = antes[linha][campo]
        if campo in depois.get(linha, {}):
            d.setdefault(linha, {})[campo] = depois[linha][campo]
    return a, d


def _tem_controle(texto):
    return any(ord(c) < 32 or ord(c) == 127 for c in texto)


def _texto(regra, bruto, o_que="texto"):
    r = regra.rotulo
    if not isinstance(bruto, str):
        raise ErroRegra(f"{r}: informe um texto.")
    if _tem_controle(bruto):
        raise ErroRegra(f"{r}: informe um {o_que} sem caracteres de controle.")
    t = bruto.strip()
    if not t:
        raise ErroRegra(f"{r}: não deixe {o_que} vazio.")
    if len(t) > TEXTO_MAXIMO:
        raise ErroRegra(f"{r}: cada {o_que} aceita até {TEXTO_MAXIMO} caracteres.")
    return t


def _opcao(regra, valor):
    if regra.opcoes is not None and valor not in regra.opcoes:
        raise ErroRegra(f"{regra.rotulo}: \"{valor}\" não é uma opção válida (use: {', '.join(map(str, regra.opcoes))}).")
    return valor


def _validar(regra, bruto):
    """O valor já no formato guardado, ou ErroRegra (tipo, faixa, opções e, por último, o validador próprio da regra)."""
    bom = _validar_tipo(regra, bruto)
    if regra.por_diferencas:        # o validador confere o mapa inteiro (_conferir_mapa), não as diferenças
        return bom
    return regra.validador(bom) if regra.validador is not None else bom


def _validar_tipo(regra, bruto):
    if regra.tipo in ("int", "float", "percent"):
        return _numero(regra, bruto)
    if regra.tipo == "tabela":
        return _validar_tabela(regra, bruto)
    teto = regra.max_itens or ITENS_MAXIMO_PADRAO
    if regra.tipo == "texto":
        return _opcao(regra, _texto(regra, bruto))
    if regra.tipo == "lista":
        if not isinstance(bruto, (list, tuple)):
            raise ErroRegra(f"{regra.rotulo}: informe uma lista.")
        if len(bruto) > teto:
            raise ErroRegra(f"{regra.rotulo}: use no máximo {teto} itens.")
        return [_opcao(regra, _texto(regra, item, "item")) for item in bruto]
    if regra.por_diferencas:
        return _validar_diferencas(regra, bruto)
    if not isinstance(bruto, dict):
        raise ErroRegra(f"{regra.rotulo}: informe uma lista de pares.")
    if len(bruto) > teto:
        raise ErroRegra(f"{regra.rotulo}: use no máximo {teto} itens.")
    return {_texto(regra, k, "nome"): _opcao(regra, _texto(regra, v, "valor")) for k, v in bruto.items()}


def _motivo(motivo):
    if not isinstance(motivo, str):
        raise ErroRegra(f"Explique o motivo da alteração (pelo menos {MOTIVO_MINIMO} caracteres).")
    texto = "".join(c for c in motivo if ord(c) >= 32 and ord(c) != 127).strip()   # sem quebras e caracteres de controle
    if len(texto) < MOTIVO_MINIMO:
        raise ErroRegra(f"Explique o motivo da alteração (pelo menos {MOTIVO_MINIMO} caracteres).")
    if len(texto) > MOTIVO_MAXIMO:
        raise ErroRegra(f"O motivo aceita até {MOTIVO_MAXIMO} caracteres.")
    return texto


# ------------------------------------------------------------------ arquivo

def _arquivo():
    return config.pasta_estado() / NOME_ARQUIVO


def _arquivo_antigo():
    return config.pasta_estado() / NOME_ARQUIVO_ANTIGO


def _arquivo_migrado():
    return config.pasta_estado() / (NOME_ARQUIVO_ANTIGO + ".migrado")


def _chave():
    try:
        return (str(_arquivo()), _arquivo().stat().st_mtime_ns)
    except OSError:
        return (str(_arquivo()), None)


def _vazio():
    return {"valores": {}, "meta": {}, "corrompido": False, "validados": {}}


def _gravar_arquivo(estado):
    """Escreve de uma vez (.tmp + troca): o arquivo nunca fica pela metade."""
    pasta = config.pasta_estado()
    pasta.mkdir(parents=True, exist_ok=True)
    conteudo = {"versao": 1, "valores": estado["valores"], "meta": estado["meta"]}
    temporario = _arquivo().with_suffix(".tmp")
    temporario.write_text(json.dumps(conteudo, ensure_ascii=False, indent=2), encoding="utf-8")
    guardar_copia(_arquivo())
    os.replace(temporario, _arquivo())


def _migrar():
    """Primeira leitura com `configuracoes.json` e sem `regras.json`: traz as 3 configurações de antes."""
    estado = _vazio()
    try:
        antigo = json.loads(_arquivo_antigo().read_text(encoding="utf-8"))
        if not isinstance(antigo, dict):
            raise ValueError("formato inesperado")
    except (OSError, ValueError) as erro:
        log.warning("Regras: não foi possível migrar %s (%s). Usando os valores padrão.", NOME_ARQUIVO_ANTIGO, erro)
        antigo = {}
    em = datetime.now().isoformat(timespec="seconds")
    for campo, ids in MIGRACAO.items():
        if campo not in antigo:
            continue
        for id_ in ids:
            regra = _REGISTRO.get(id_)
            if regra is None:
                continue
            try:
                novo = _validar(regra, antigo[campo])
            except ErroRegra:
                continue
            if novo == regra.padrao_de():
                continue
            estado["valores"][id_] = novo
            estado["meta"][id_] = {"por": POR_MIGRACAO, "em": em, "motivo": MOTIVO_MIGRACAO,
                                   "anterior": regra.padrao_de()}
    try:
        _gravar_arquivo(estado)
    except OSError as erro:
        log.warning("Regras: não foi possível gravar %s (%s).", NOME_ARQUIVO, erro)
        return estado       # sem o regras.json novo o antigo fica onde está: a migração tenta de novo
    try:
        _arquivo_antigo().rename(_arquivo_migrado())
    except OSError as erro:
        log.warning("Regras: não foi possível renomear %s para .migrado (%s).", NOME_ARQUIVO_ANTIGO, erro)
    return estado


# campo de configuracoes.json -> ids de regras (o mínimo de setup valia para as três médias)
MIGRACAO = {
    "ranking_producao_minima": ("rankings.producao_minima",),
    "ranking_itens": ("rankings.itens",),
    "setup_trocas_minimas": ("rankings.blocos_minimos", "rankings.paradas_minimas", "rankings.entregas_minimas"),
}


def _estado():
    """O estado salvo (relê o arquivo só se ele mudou). Arquivo ilegível = padrões + aviso; nunca levanta erro."""
    with _trava:
        chave = _chave()
        if _cache["chave"] == chave and _cache["estado"] is not None:
            return _cache["estado"]
        estado = _vazio()
        if chave[1] is not None:
            try:
                bruto = json.loads(_arquivo().read_text(encoding="utf-8"))
                valores, meta = bruto["valores"], bruto.get("meta", {})
                if not isinstance(valores, dict) or not isinstance(meta, dict):
                    raise ValueError("formato inesperado")
                estado["valores"] = dict(valores)
                estado["meta"] = {k: v for k, v in meta.items() if isinstance(v, dict)}
            except (OSError, ValueError, KeyError, TypeError, AttributeError) as erro:
                log.warning("Regras: não foi possível ler %s (%s). Usando os valores padrão.", NOME_ARQUIVO, erro)
                estado["corrompido"] = True
        elif _arquivo_antigo().exists():
            estado = _migrar()
            chave = _chave()
        _cache.update(chave=chave, estado=estado)
        return estado


def recarregar_do_disco():
    """Esquece o que está em memória (ao trocar de pasta e nos testes)."""
    with _trava:
        _cache.update(chave=None, estado=None)


# ------------------------------------------------------------------ leitura

# id -> função(valor) que conserta, na LEITURA, um valor salvo que quebra uma regra entre regras (arquivo editado à mão).
SANEADORES: dict[str, Callable[[Any], Any]] = {}


def valor(id_):
    """O valor que vale agora: o salvo na tela (se válido) ou o padrão. Id desconhecido = KeyError."""
    v = _valor_bruto(id_)
    saneador = SANEADORES.get(id_)
    return saneador(v) if saneador is not None else v


def _valor_bruto(id_):
    regra = _regra(id_)
    estado = _estado()
    with _trava:
        if id_ in estado["validados"]:
            return _efetivo(regra, estado["validados"][id_])
        if id_ in estado["valores"]:
            try:
                bom = (_validar_diferencas(regra, estado["valores"][id_], do_arquivo=True) if regra.por_diferencas
                       else _validar(regra, estado["valores"][id_]))
                if regra.por_diferencas:    # guarda o mapa inteiro que vale (conferido)
                    bom = _conferir_mapa(regra, _mesclar_mapa(regra, regra.padrao_de(), bom))
            except ErroRegra as erro:
                log.warning("Regras: o valor salvo de %s não vale mais (%s). Usando o padrão.", id_, erro)
                return padrao(id_)
            estado["validados"][id_] = bom
            return _efetivo(regra, bom)
    return padrao(id_)


def _efetivo(regra, guardado):
    """O valor que vale a partir do validado: na tabela, o padrão de agora com as diferenças por cima."""
    if regra.tipo == "tabela":
        padrao_ = regra.padrao_de()
        return _mesclar(copy.deepcopy(padrao_), guardado, padrao_)
    return copy.deepcopy(guardado)


def definicao(regra):
    """O que a tela precisa para desenhar o campo."""
    return {"id": regra.id, "grupo": regra.grupo, "rotulo": regra.rotulo, "tipo": regra.tipo,
            "minimo": regra.minimo, "maximo": regra.maximo, "unidade": regra.unidade, "efeito": regra.efeito,
            "ajuda": regra.ajuda, "opcoes": list(regra.opcoes) if regra.opcoes is not None else None,
            "max_itens": (regra.max_itens or ITENS_MAXIMO_PADRAO) if regra.tipo in ("lista", "mapa") else None,
            "por_diferencas": regra.por_diferencas,
            "campos": {c: {"minimo": e[0], "maximo": e[1], "exclusivo": e[2] == "pos",
                           "rotulo": e[3] if len(e) > 3 else c} for c, e in regra.campos.items()}
            if regra.tipo == "tabela" else None}


def info(id_):
    """Valor, padrão e de quem é a última alteração."""
    regra = _regra(id_)
    estado = _estado()
    meta = estado["meta"].get(id_, {})
    salvo = id_ in estado["valores"]
    extra = {}
    if regra.tipo == "tabela":      # as células que não são as do código: [linha, campo]
        extra["alteradas"] = [list(p) for p in _celulas_alteradas(padrao(id_), valor(id_))]
    elif regra.por_diferencas:      # os itens que não são os do código (acrescentados, trocados ou desligados)
        extra["alteradas"] = list(_diferencas_do_mapa(valor(id_), padrao(id_)))
    return {**extra, "id": id_, "valor": valor(id_), "padrao": padrao(id_), "alterado": salvo,
            "alterado_por": meta.get("por") if salvo else None, "alterado_em": meta.get("em") if salvo else None,
            "motivo": meta.get("motivo") if salvo else None, "tem_anterior": "anterior" in meta,
            "vem_do_ambiente": bool(regra.ambiente and regra.ambiente in os.environ)}


# ------------------------------------------------------------------ alteração

def _aplicar(grupo, novos, motivo, por, computador):
    """Grava `novos` (id -> valor já validado), roda os efeitos e registra. Tudo-ou-nada."""
    with _trava_alteracao:
        estado = _estado()
        antes = {id_: valor(id_) for id_ in novos}
        mudadas = [id_ for id_, v in novos.items() if v != antes[id_]]
        if not mudadas:
            return {"alteradas": [], "efeito": "live", "recalculando": False}
        anterior_estado = copy.deepcopy({k: estado[k] for k in ("valores", "meta")})
        novo = {"valores": copy.deepcopy(estado["valores"]), "meta": copy.deepcopy(estado["meta"])}
        em = datetime.now().isoformat(timespec="seconds")
        for id_ in mudadas:
            regra = _REGISTRO[id_]
            if novos[id_] == regra.padrao_de():
                novo["valores"].pop(id_, None)      # igual ao padrão: volta a seguir o código/ambiente
            else:
                novo["valores"][id_] = _guardavel(regra, novos[id_])
            novo["meta"][id_] = {"por": por, "em": em, "motivo": motivo, "anterior": _guardavel(regra, antes[id_])}
        recompute = [i for i in mudadas if _REGISTRO[i].efeito == "recompute"]
        reserva = RESERVA_PARA_RECALCULO if recompute and RESERVA_PARA_RECALCULO is not None else contextlib.nullcontext
        with reserva():
            _gravar_com_cuidado(novo, estado)
            # Antes dos ganchos: a troca do índice (no gancho) descarta de novo e já recalcula as telas mais pedidas.
            respostas.limpar()
            if recompute:
                deu_certo, feitos, mensagem = _rodar_ganchos(grupo, recompute)
                if not deu_certo:
                    _desfazer(grupo, recompute, anterior_estado, feitos, mensagem)
        for id_ in mudadas:
            a, d = _para_o_rastro(_REGISTRO[id_], antes[id_], novos[id_])
            alteracoes.registrar("regra_alterada", por, id=id_, grupo=grupo, antes=a, depois=d,
                                 motivo=motivo, computador=computador)
        efeitos = {_REGISTRO[i].efeito for i in mudadas}
        efeito = "recompute" if "recompute" in efeitos else "proxima_carga" if "proxima_carga" in efeitos else "live"
        return {"alteradas": mudadas, "efeito": efeito, "recalculando": False}


COPIAS_DO_ILEGIVEL = 3


def _guardar_copia_do_ilegivel():
    """`regras.json.corrompido` é a mais nova; `.1` e `.2` as anteriores (no máximo COPIAS_DO_ILEGIVEL)."""
    base = _arquivo().with_name(NOME_ARQUIVO + ".corrompido")
    nomes = [base] + [base.with_name(f"{base.name}.{i}") for i in range(1, COPIAS_DO_ILEGIVEL)]
    for i in range(len(nomes) - 1, 0, -1):
        if nomes[i - 1].exists():
            os.replace(nomes[i - 1], nomes[i])
    shutil.copyfile(_arquivo(), base)


def _gravar_com_cuidado(novo, estado):
    """Grava o arquivo novo; um arquivo ilegível de antes vai para `regras.json.corrompido` (nada se perde em silêncio)."""
    try:
        if estado.get("corrompido") and _arquivo().exists():
            try:
                _guardar_copia_do_ilegivel()
            except OSError as erro:
                log.warning("Regras: não foi possível guardar o arquivo ilegível (%s).", erro)
        _gravar_arquivo(novo)
    except OSError as erro:
        log.error("Regras: não foi possível gravar %s (%s).", NOME_ARQUIVO, erro)
        raise ErroRegra("Não foi possível salvar a regra (o arquivo não pôde ser gravado). Nada foi alterado.") from None
    recarregar_do_disco()


def _rodar_ganchos(grupo, ids):
    """(deu certo, ganchos que já tinham dado certo até aqui, mensagem do ErroRegra do gancho ou None).
    Para no primeiro que falha."""
    feitos = []
    for gancho in list(GANCHOS_RECOMPUTE.get(grupo, [])):
        try:
            if gancho(list(ids)) is False:
                return False, feitos, None
        except ErroRegra as erro:   # o gancho já explica por quê (ex.: os dados estão sendo atualizados)
            log.warning("Regras: o recálculo do grupo %s não foi feito (%s).", grupo, erro)
            return False, feitos, str(erro)
        except Exception:   # noqa: BLE001 - o gancho nunca derruba o pedido: o valor volta ao que era
            log.exception("Regras: o recálculo do grupo %s falhou.", grupo)
            return False, feitos, None
        feitos.append(gancho)
    return True, feitos, None


def _desfazer(grupo, ids, anterior_estado, feitos, mensagem=None):
    """Um gancho falhou: volta o arquivo, descarta as respostas e refaz o derivado dos ganchos que já tinham rodado."""
    try:
        _gravar_arquivo(anterior_estado)
        restaurou = True
    except OSError as erro:
        log.error("Regras: não foi possível restaurar %s depois do recálculo que falhou (%s).", NOME_ARQUIVO, erro)
        restaurou = False
    recarregar_do_disco()
    respostas.limpar()      # o que foi calculado enquanto o valor proposto valia não pode ficar guardado
    if restaurou:
        for gancho in feitos:
            try:
                gancho(list(ids))
            except Exception:   # noqa: BLE001 - melhor esforço
                log.exception("Regras: não foi possível refazer o recálculo do grupo %s com o valor anterior.", grupo)
        raise ErroRegra(mensagem or "Não foi possível recalcular os resultados com o novo valor; o valor anterior foi mantido.")
    raise ErroRegra("Não foi possível recalcular os resultados nem restaurar o valor anterior; "
                    "verifique o arquivo regras.json e tente de novo.")


def validar_mudancas(grupo, mudancas):
    """{id: valor bruto} -> {id: valor validado}, com as mesmas regras de `alterar` (tipo, faixa, lista, tamanhos; id
    de outro grupo = erro), sem gravar nada. Também para as prévias."""
    if grupo not in PERMISSAO_DO_GRUPO:
        raise ErroRegra("Grupo de regras desconhecido.")
    if not isinstance(mudancas, dict) or not mudancas:
        raise ErroRegra("Nenhuma alteração enviada.")
    novos = {}
    for id_, bruto in mudancas.items():
        regra = _REGISTRO.get(id_)
        if regra is None:
            raise ErroRegra(f"Regra desconhecida: {id_}.")
        if regra.grupo != grupo:
            raise ErroRegra(f"A regra \"{regra.rotulo}\" não é do grupo {NOMES_DOS_GRUPOS[grupo]}.")
        novos[id_] = _validar(regra, bruto)
        if regra.tipo == "tabela":      # o pedido traz células: valem por cima do que vale agora
            novos[id_] = _mesclar(valor(id_), novos[id_], regra.padrao_de())
        elif regra.por_diferencas:      # o pedido traz só o que muda: vale por cima do que vale agora
            novos[id_] = _conferir_mapa(regra, _mesclar_mapa(regra, valor(id_), novos[id_]))
    _conferir_grupo(grupo, novos)
    return novos


def alterar(grupo, mudancas, motivo, por, computador=None):
    """Valida TUDO (tipo, faixa, lista, tamanhos; id de outro grupo = erro) antes de gravar: ou vale tudo ou nada.
    Validar e gravar acontecem na mesma trava: duas alterações ao mesmo tempo não perdem uma à outra."""
    if grupo not in PERMISSAO_DO_GRUPO:
        raise ErroRegra("Grupo de regras desconhecido.")
    motivo = _motivo(motivo)
    with _trava_alteracao:
        novos = validar_mudancas(grupo, mudancas)
        return _aplicar(grupo, novos, motivo, por, computador)


def _conferir_grupo(grupo, novos):
    """A conferência entre regras do grupo (VALIDADORES_DE_GRUPO) para valores que não passaram por `validar_mudancas`
    (voltar ao padrão / ao anterior)."""
    conferir = VALIDADORES_DE_GRUPO.get(grupo)
    if conferir is not None:
        conferir(novos, lambda i: copy.deepcopy(novos[i]) if i in novos else valor(i))


def voltar_ao_padrao(id_, motivo, por, computador=None):
    regra = _regra(id_)
    motivo = _motivo(motivo)
    with _trava_alteracao:
        novos = {id_: padrao(id_)}
        _conferir_grupo(regra.grupo, novos)
        return _aplicar(regra.grupo, novos, motivo, por, computador)


def voltar_ao_padrao_do_grupo(ids, motivo, por, computador=None):
    """Volta VÁRIAS regras do mesmo grupo ao padrão de uma vez (tudo ou nada), para as que só fazem sentido juntas:
    desfazer a mudança de uma máquina de base são as duas listas."""
    if not isinstance(ids, (list, tuple)) or not ids or len(set(ids)) != len(ids):
        raise ErroRegra("Informe as regras a voltar ao padrão (sem repetir).")
    regras_ = []
    for id_ in ids:
        try:
            regras_.append(_regra(id_))
        except (KeyError, TypeError):
            raise ErroRegra(f"Regra desconhecida: {id_}.") from None
    grupos = {r.grupo for r in regras_}
    if len(grupos) != 1:
        raise ErroRegra("Volte ao padrão regras de um grupo só por vez.")
    grupo = grupos.pop()
    motivo = _motivo(motivo)
    with _trava_alteracao:
        novos = {r.id: padrao(r.id) for r in regras_}
        _conferir_grupo(grupo, novos)
        return _aplicar(grupo, novos, motivo, por, computador)


def voltar_ao_anterior(id_, motivo, por, computador=None):
    regra = _regra(id_)
    motivo = _motivo(motivo)
    with _trava_alteracao:
        meta = _estado()["meta"].get(id_, {})
        if "anterior" not in meta:
            raise ErroRegra("Esta regra ainda não tem um valor anterior.")
        try:
            anterior = (_validar_diferencas(regra, meta["anterior"], do_arquivo=True) if regra.por_diferencas
                        else _validar(regra, meta["anterior"]))
            if regra.tipo == "tabela":      # o anterior guardado são as diferenças: o resto era o padrão
                anterior = _mesclar(regra.padrao_de(), anterior, regra.padrao_de())
            elif regra.por_diferencas:
                anterior = _conferir_mapa(regra, _mesclar_mapa(regra, regra.padrao_de(), anterior))
        except ErroRegra:
            raise ErroRegra("O valor anterior desta regra não vale mais (a faixa mudou).") from None
        novos = {id_: anterior}
        _conferir_grupo(regra.grupo, novos)
        return _aplicar(regra.grupo, novos, motivo, por, computador)


# ------------------------------------------------------------------ rastro

def _historico_antigo():
    """As entradas do histórico de `configuracoes.json` (antes das regras), no formato dos eventos novos."""
    for caminho in (_arquivo_migrado(), _arquivo_antigo()):
        try:
            bruto = json.loads(caminho.read_text(encoding="utf-8"))
            break
        except (OSError, ValueError):
            continue
    else:
        return []
    entradas = bruto.get("historico", []) if isinstance(bruto, dict) else []
    rotulos = {"Produção mínima nos rankings": "rankings.producao_minima", "Itens nos rankings": "rankings.itens",
               "Blocos de setup mínimos": "rankings.blocos_minimos"}
    saida = []
    for e in entradas:
        if not isinstance(e, dict):
            continue
        campo = str(e.get("campo", ""))
        id_ = next((i for r, i in rotulos.items() if r in campo), None)
        saida.append({"quando": str(e.get("quando", "")), "evento": "regra_alterada", "quem": str(e.get("quem", "")),
                      "id": id_, "grupo": "rankings", "campo": campo, "antes": e.get("de"), "depois": e.get("para"),
                      "motivo": "Histórico das Configurações (antes das regras)", "antigo": True})
    return saida


def historico(id_=None, limite=200, grupos=None):
    """As alterações de regras, da mais nova para a mais antiga (inclui o histórico antigo das Configurações).

    `grupos`: só os eventos destes grupos (o filtro vem ANTES do limite)."""
    eventos = alteracoes.listar(limite=5000, evento="regra_alterada") + _historico_antigo()
    if id_ is not None:
        eventos = [e for e in eventos if e.get("id") == id_]
    if grupos is not None:
        eventos = [e for e in eventos if e.get("grupo") in grupos]
    eventos.sort(key=lambda e: str(e.get("quando", "")), reverse=True)
    return eventos[:limite]


# ------------------------------------------------------------------ catálogo: rankings e telas

def _declarar():
    def r(grupo, nome, rotulo, tipo, padrao_de, minimo=None, maximo=None, unidade="", ajuda="", **mais):
        registrar(Regra(id=f"{grupo}.{nome}", grupo=grupo, rotulo=rotulo, tipo=tipo, padrao_de=padrao_de,
                        minimo=minimo, maximo=maximo, unidade=unidade, ajuda=ajuda, **mais))

    r("rankings", "producao_minima", "Produção mínima nos rankings", "int", lambda: config.RANKING_PRODUCAO_MINIMA,
      0, 1_000_000, "peças", "Só entra no ranking por perda % quem produziu pelo menos isto.")
    r("rankings", "itens", "Itens nos gráficos de ranking", "int", lambda: config.LIMITE_GRAFICO_MAQUINAS, 3, 25)
    r("rankings", "blocos_minimos", "Blocos de setup mínimos para a média", "int",
      lambda: config.SETUP_TROCAS_MINIMAS, 1, 1000, "blocos")
    r("rankings", "paradas_minimas", "Paradas mínimas para a média", "int",
      lambda: config.SETUP_TROCAS_MINIMAS, 1, 1000, "paradas")
    r("rankings", "entregas_minimas", "OPs encerradas mínimas para a média", "int",
      lambda: config.SETUP_TROCAS_MINIMAS, 1, 1000, "OPs")
    r("rankings", "rastreio_minimo_ops", "OPs mínimas de cada lado (lotes × perda)", "int",
      lambda: config.RASTREIO_MINIMO_OPS, 2, 20, "OPs")
    r("telas", "resumo_piores_maquinas", "Máquinas com mais perda % no Resumo", "int",
      lambda: config.RESUMO_PIORES_MAQUINAS, 1, 10)
    r("telas", "resumo_motivos", "Motivos de perda no Resumo", "int", lambda: config.RESUMO_MOTIVOS, 3, 10)
    r("telas", "turno_parada_longa_min", "Parada \"longa\" no Agora na fábrica", "int",
      lambda: config.TURNO_PARADA_LONGA_MIN, 5, 240, "min")
    r("telas", "turno_recarregar_seg", "Agora na fábrica recarrega a cada", "int",
      lambda: config.TURNO_RECARREGAR_SEG, 60, 600, "s")
    # Nota dos problemas recorrentes do Resumo do dia (pauta da reunião; critério da reunião).
    for nome, rotulo, peso in (("frequencia_mes", "Peso: vezes no mês", 20), ("horas_mes", "Peso: horas no mês", 30),
                               ("horas_media", "Peso: horas × média mensal", 30),
                               ("frequencia_media", "Peso: vezes × média mensal", 20)):
        r("telas", f"recorrencia_peso_{nome}", f"Problemas recorrentes · {rotulo}", "int", lambda p=peso: p, 0, 100, "%",
          "Quanto cada critério pesa na nota dos problemas recorrentes do Resumo do dia (a nota divide pela soma dos pesos).")
    # Performance: o mínimo de horas do ranking vale na hora; as outras refazem só a tabela da tela, a partir da memória
    # (gancho em dados.py; nada vai ao banco). Os % ficam em % (300 = 3 vezes); o config guarda a razão.
    r("performance", "horas_minimas", "Horas mínimas no ranking", "int",
      lambda: config.PERFORMANCE_HORAS_MINIMAS, 0, 100, "h",
      "Só entram no ranking por performance (OP, faca, cliente e produto) os itens com pelo menos estas horas.")
    r("performance", "trecho_max_h", "Código de produção máximo", "int", lambda: config.PERFORMANCE_TRECHO_MAX_H,
      12, 48, "h", "A OP na máquina com um código de produção mais longo que isto fica fora da conta (erro de "
      "apontamento: os códigos são cortados na troca de turno).", efeito="recompute")
    r("performance", "maxima", "Performance máxima do par", "percent", lambda: _percentual(config.PERFORMANCE_MAXIMA),
      150, 1000, "%", "A OP na máquina acima disto fica fora da conta (peças demais para as horas: apontamento ou "
      "cadastro de velocidade furado).", efeito="recompute")
    r("performance", "maquina_max", "Mediana máxima da máquina", "percent",
      lambda: _percentual(config.PERFORMANCE_MAQUINA_MAX), 120, 500, "%",
      "Máquina cuja mediana dos pares passa disto tem o RunSpeed em outra unidade: todas as OPs dela ficam fora da "
      "conta.", efeito="recompute")
    r("performance", "maquina_pares_min", "Pares mínimos para julgar a máquina", "int",
      lambda: config.PERFORMANCE_MAQUINA_PARES_MIN, 3, 100, "pares",
      "A mediana da máquina só é julgada com pelo menos estas OPs × máquina na conta.", efeito="recompute")
    r("performance", "fator_planejado", "Fator da velocidade planejada", "float",
      lambda: config.PERFORMANCE_FATOR_PLANEJADO, 0.8, 1.5, "× RunSpeed",
      "Velocidade planejada = RunSpeed do sistema de produção × este fator. O OEE usa um fator próprio: este fator não muda o OEE.",
      efeito="recompute", ambiente="OPTRACKER_PERFORMANCE_FATOR")
    # Paradas e Setup: refazem só a tabela da tela, a partir da memória (gancho em dados.py; nada vai ao banco).
    r("paradas_setup", "paradas_suspeita_min", "Parada suspeita", "int", lambda: config.PARADA_SUSPEITA_MIN,
      60, 2880, "min", "Parada mais longa que isto conta, mas é marcada como \"longa demais?\" para conferir no sistema de produção.",
      efeito="recompute")
    r("paradas_setup", "setup_trecho_suspeito_min", "Código de setup suspeito", "int",
      lambda: config.SETUP_TRECHO_SUSPEITO_MIN, 60, 1440, "min",
      "Código de setup mais longo que isto conta, mas é marcado como \"longo demais?\" para conferir no sistema de produção.",
      efeito="recompute")
    r("paradas_setup", "codigos_nao_identificados", "Códigos de \"parada não identificada\"", "lista",
      lambda: list(config.CODIGOS_NAO_IDENTIFICADOS), max_itens=20, efeito="recompute",
      ajuda="Códigos do sistema de produção que querem dizer que a máquina parou e ninguém disse por quê (sem diferença de acento "
            "ou maiúscula).", validador=_validar_codigos)
    r("sistema", "atualizacao_automatica", "Horários da atualização automática", "lista",
      _horas_padrao, unidade="h", max_itens=4,
      ajuda="Horas cheias (0 a 23), até 4. Se estava desligada quando o servidor ligou, vale depois de reiniciar.",
      validador=_validar_horas, ambiente="OPTRACKER_ATUALIZACAO_AUTOMATICA")
    r("sistema", "atualizacao_manual_min", "Intervalo mínimo do botão Atualizar", "int",
      lambda: config.ATUALIZACAO_MANUAL_MINUTOS, 5, 120, "min", ambiente="OPTRACKER_ATUALIZACAO_MANUAL_MIN")
    r("sistema", "turno_minutos_cache", "Cache do Agora na fábrica", "int",
      lambda: config.TURNO_MINUTOS_CACHE, 5, 60, "min", ambiente="OPTRACKER_TURNO_MINUTOS")
    r("sistema", "horas_sessao", "Duração da sessão", "int", lambda: config.HORAS_SESSAO, 4, 24, "h",
      "Depois disso o sistema pede a senha de novo (vale para os próximos acessos).")
    r("sistema", "dias_manter_conectado", "Duração do \"Manter conectado neste computador\"", "int",
      lambda: config.DIAS_MANTER_CONECTADO, 1, 30, "dias", "Vale para os próximos acessos.")


def _percentual(razao):
    """3.0 (o config guarda a razão) -> 300 (a regra é em %)."""
    n = round(float(razao) * 100, 4)
    return int(n) if n == int(n) else n


def horas_do_texto(texto):
    """"7-17", "7,12,17" ou vazio -> horas cheias, em ordem (ValueError com a explicação se não der)."""
    horas = set()
    for parte in filter(None, (p.strip() for p in str(texto).split(","))):
        try:
            inicio, _, fim = parte.partition("-")
            de, ate = int(inicio), int(fim or inicio)
        except ValueError:
            raise ValueError(f"OPTRACKER_ATUALIZACAO_AUTOMATICA inválida: {texto!r} (use 7-17 ou 7,12,17).") from None
        if not (0 <= de <= ate <= 23):
            raise ValueError(f"OPTRACKER_ATUALIZACAO_AUTOMATICA inválida: {texto!r} (horas de 0 a 23).")
        horas.update(range(de, ate + 1))
    return sorted(horas)


_avisou_horas = {"texto": None}


def _horas_padrao():
    """O padrão dos horários (OPTRACKER_ATUALIZACAO_AUTOMATICA). Variável malformada = desligada, com UM aviso no log:
    quem lê (agendador, FAQ) nunca leva erro a cada leitura."""
    texto = config.ATUALIZACAO_AUTOMATICA
    try:
        return [str(h) for h in horas_do_texto(texto)]
    except ValueError as erro:
        if _avisou_horas["texto"] != texto:
            _avisou_horas["texto"] = texto
            log.warning("Regras: %s Atualização automática desligada.", erro)
        return []


# O rótulo que as Paradas dão ao trecho sem código (paradas.SEM_CODIGO): ele nunca é "não identificada" (o trecho não
# tem código nenhum), então não pode entrar na lista (o recálculo e a carga dariam resultados diferentes).
_SEM_CODIGO = "(sem código)"


def _validar_codigos(itens):
    """Códigos de "parada não identificada": sem repetir (comparando sem acento e sem maiúscula, como a tela compara)."""
    vistos = set()
    for item in itens:
        chave = normalizar_texto(item)
        if not chave:       # só acentos soltos (ou o que a comparação apaga): não é um código
            raise ErroRegra(f"Códigos de \"parada não identificada\": \"{item}\" não é um código.")
        if chave == normalizar_texto(_SEM_CODIGO):
            raise ErroRegra(f"Códigos de \"parada não identificada\": \"{_SEM_CODIGO}\" é o nome dos trechos sem código "
                            "e não pode entrar na lista.")
        if chave in vistos:
            raise ErroRegra(f"Códigos de \"parada não identificada\": \"{item}\" está repetido.")
        vistos.add(chave)
    return list(itens)


def _validar_horas(itens):
    """Lista de horas cheias: cada uma um inteiro de 0 a 23, sem repetir, pelo menos uma. Sai em ordem, como texto."""
    horas = []
    for item in itens:
        texto = item.strip()
        # Só dígitos ASCII: "²", "７" e "٣" passam em isdigit() mas não são horas (e int("²") levantaria ValueError).
        if not (texto.isascii() and texto.isdigit()) or not 0 <= int(texto) <= 23:
            raise ErroRegra(f"Horários da atualização automática: \"{item}\" não é uma hora de 0 a 23.")
        horas.append(int(texto))
    if len(set(horas)) != len(horas):
        raise ErroRegra("Horários da atualização automática: não repita a mesma hora.")
    if not horas:
        raise ErroRegra("Horários da atualização automática: informe pelo menos uma hora.")
    return [str(h) for h in sorted(horas)]


_declarar()

# ------------------------------------------------------------------ catálogo: OEE

def _validar_codigos_do_oee(itens):
    """Códigos fora do OEE (base Apontamentos): até 20 caracteres, em maiúsculas, sem repetir (0044 e 44 são o mesmo)."""
    vistos = set()
    saida = []
    for item in itens:
        curto = item.upper().lstrip("0")
        if len(item) > 20 or not curto:
            raise ErroRegra(f"Códigos fora do OEE: \"{item}\" não é um código (até 20 caracteres, não só zeros).")
        if curto in vistos:
            raise ErroRegra(f"Códigos fora do OEE: \"{item}\" está repetido.")
        vistos.add(curto)
        saida.append(item.upper())
    return saida


def _validar_codigo_unico(rotulo):
    def validar(texto):
        curto = texto.upper().lstrip("0")
        if len(texto) > 20 or not curto:
            raise ErroRegra(f"{rotulo}: informe um código (até 20 caracteres, não só zeros).")
        return curto            # o preparo compara com o código sem os zeros à esquerda
    return validar


def _validar_mapa_do_oee(rotulo, normalizar):
    def validar(mapa):
        saida = {}
        for chave, grupo in mapa.items():
            n = normalizar(chave)
            if n in saida:
                raise ErroRegra(f"{rotulo}: \"{chave}\" está repetido (maiúsculas e minúsculas contam como o mesmo).")
            saida[n] = grupo
        return saida
    return validar


def _validar_maquinas_da_base(rotulo):
    def validar(itens):
        cadastro = {c.upper(): c for c in oee_cadastro.todas_as_chaves()}
        escolhidas = set()
        for item in itens:
            chave = cadastro.get(item.strip().upper())
            if chave is None:
                raise ErroRegra(f"{rotulo}: \"{item}\" não está no cadastro do OEE (não dá para acrescentar máquinas aqui).")
            if chave in escolhidas:
                raise ErroRegra(f"{rotulo}: \"{item}\" está repetida.")
            escolhidas.add(chave)
        if not escolhidas:
            raise ErroRegra(f"{rotulo}: deixe pelo menos uma máquina na base.")
        return [c for c in oee_cadastro.todas_as_chaves() if c in escolhidas]      # na ordem do cadastro
    return validar


def _uma_base_so(novos, resultante):
    """"Uma máquina aparece numa base só": as duas listas, como ficarão, não se cruzam e
    nenhuma máquina do cadastro fica sem base. Mover uma máquina = tirar de uma e pôr na outra no mesmo pedido (e
    desfazer = voltar as duas listas juntas)."""
    if "oee.maquinas_producao" not in novos and "oee.maquinas_apontamentos" not in novos:
        return
    producao = {m.upper() for m in resultante("oee.maquinas_producao")}
    apontamentos = {m.upper() for m in resultante("oee.maquinas_apontamentos")}
    repetidas = producao & apontamentos
    if repetidas:
        raise ErroRegra(f"A máquina {', '.join(sorted(repetidas))} ficaria nas duas bases do OEE: ela aparece numa base só. "
                        "Para mover, tire-a de uma base e ponha na outra no mesmo pedido; para desfazer uma mudança, "
                        "volte as duas listas ao padrão juntas.")
    soltas = {c.upper() for c in oee_cadastro.todas_as_chaves()} - producao - apontamentos
    if soltas:
        raise ErroRegra(f"A máquina {', '.join(sorted(soltas))} ficaria fora das duas bases do OEE. Para mover, ponha-a "
                        "na outra base no mesmo pedido; para desfazer uma mudança, volte as duas listas ao padrão juntas.")


_avisou_bases = set()


def _sanear_maquinas(id_, outra):
    """Arquivo editado à mão com a máquina nas duas listas: ela fica só na lista da base de origem no código (um aviso)."""
    def sanear(lista):
        base = id_.rsplit("_", 1)[1]
        dona = {k: o[0] for k, o in oee_cadastro.todas_as_maquinas().items()}
        da_outra = {m.upper() for m in _valor_bruto(outra)}
        repetidas = [m for m in lista if m.upper() in da_outra]
        if not repetidas:
            return lista
        saida = [m for m in lista if not (m.upper() in da_outra and dona.get(m.upper()) != base)]
        chave = (id_, tuple(repetidas))
        if chave not in _avisou_bases:
            _avisou_bases.add(chave)
            log.warning("Regras: %s estão nas duas listas de máquinas do OEE (arquivo editado à mão?). Cada uma fica só "
                        "na base de origem.", ", ".join(repetidas))
        return saida
    return sanear


def _declarar_oee():
    def r(nome, rotulo, tipo, padrao_de, ajuda="", **mais):
        registrar(Regra(id=f"oee.{nome}", grupo="oee", rotulo=rotulo, tipo=tipo, padrao_de=padrao_de, ajuda=ajuda, **mais))

    grupos = oee_cadastro.grupos_conhecidos()
    # Standard e metas: valem na hora (a tela reaplica a cada cálculo). As metas são proporções (0,646 = 64,6%); a
    # Performance da base Apontamentos é derivada (Meta Ger. ÷ Standard) e não se edita.
    r("producao", "Standard e metas · Base Produção", "tabela", lambda: oee_cadastro.tabela_padrao("producao"),
      "Uma linha por máquina e por setor. Metas em proporção (0,646 = 64,6%); setup em minutos; Standard e meta "
      "gerencial em peças por hora (m/min na colagem). Uma máquina movida para a outra base continua sendo editada "
      "aqui, na tabela da base de origem dela.", campos=oee_cadastro.campos_da_base("producao"))
    r("apontamentos", "Standard e metas · Base Apontamentos", "tabela", lambda: oee_cadastro.tabela_padrao("apontamentos"),
      "Uma linha por máquina e por setor. Metas em proporção (0,646 = 64,6%); setup em minutos. A Performance (meta) "
      "é a Meta gerencial ÷ Standard, como na base. Uma máquina movida para a outra base continua sendo editada "
      "aqui, na tabela da base de origem dela.", campos=oee_cadastro.campos_da_base("apontamentos"))
    r("codigos_fora_do_oee", "Códigos fora do OEE (base Apontamentos)", "lista", lambda: list(oee_cadastro.CODIGOS_FORA_DO_OEE),
      "As horas destes códigos não entram no OEE (ficam só no total do fechamento de custos). Vale na próxima "
      "atualização dos dados.", max_itens=50, efeito="proxima_carga", validador=_validar_codigos_do_oee)
    r("grupo_do_codigo", "Grupo forçado por código (base Produção)", "mapa", lambda: dict(oee_cadastro.GRUPO_DO_CODIGO),
      "Código do sistema de produção (DescStatus) -> grupo, para contar diferente do cadastro do sistema de produção. Vazio = vale o cadastro do sistema de produção. "
      "Vale na próxima atualização dos dados.", max_itens=100, opcoes=grupos, efeito="proxima_carga",
      validador=_validar_mapa_do_oee("Grupo forçado por código", lambda k: k.upper()))
    r("grupo_da_classificacao", "Grupo das horas improdutivas (base Apontamentos)", "mapa",
      lambda: dict(oee_cadastro.GRUPO_DA_CLASSIFICACAO),
      "Classificação do código -> grupo dos gráficos da estratificação. Vale na próxima atualização dos dados.",
      max_itens=200, opcoes=grupos, efeito="proxima_carga",
      validador=_validar_mapa_do_oee("Grupo das horas improdutivas", lambda k: k.casefold()))
    r("codigo_qtd_setup", "Código que conta os setups (base Apontamentos)", "texto", lambda: oee_cadastro.CODIGO_QTD_SETUP,
      "A quantidade de setups conta os apontamentos com este código. Vale na próxima atualização dos dados.",
      efeito="proxima_carga", validador=_validar_codigo_unico("Código que conta os setups"))
    r("codigo_sem_virando", "Código sem desperdício virando (base Apontamentos)", "texto",
      lambda: oee_cadastro.CODIGO_SEM_VIRANDO,
      "O desperdício virando deste código não entra na conta. Vale na próxima atualização dos dados.",
      efeito="proxima_carga", validador=_validar_codigo_unico("Código sem desperdício virando"))
    r("codigos_fora_da_carga", "Códigos fora do tempo de carga (base Produção)", "lista",
      lambda: list(oee_cadastro.CODIGOS_FORA_DA_CARGA),
      "Códigos do sistema de produção (DescStatus) cujas horas saem do tempo de carga, além de Fora de Turno e Parada Planejada I "
      "(aparecem na coluna Ociosidade e não pesam na Disponibilidade). Lista vazia = a ociosidade volta a contar como "
      "improdutivo. Vale na próxima atualização dos dados.", max_itens=50, efeito="proxima_carga")
    for chave, nome in (("producao", "Base Produção"), ("apontamentos", "Base Apontamentos")):
        r(f"maquinas_{chave}", f"Máquinas da {nome}", "lista", lambda chave=chave: oee_cadastro.maquinas_da_base(chave),
          "Quais máquinas do cadastro aparecem nesta base. Uma máquina fica numa base só: para mover, tire de uma e ponha "
          "na outra no mesmo pedido; para desfazer, volte as duas listas ao padrão juntas. A máquina só aparece na outra "
          "base se os dados dela tiverem o nome da máquina. Vale na próxima atualização dos dados.", max_itens=100, efeito="proxima_carga",
          validador=_validar_maquinas_da_base(f"Máquinas da {nome}"))
    VALIDADORES_DE_GRUPO["oee"] = _uma_base_so
    SANEADORES["oee.maquinas_producao"] = _sanear_maquinas("oee.maquinas_producao", "oee.maquinas_apontamentos")
    SANEADORES["oee.maquinas_apontamentos"] = _sanear_maquinas("oee.maquinas_apontamentos", "oee.maquinas_producao")


_declarar_oee()

# ------------------------------------------------------------------ catálogo: máquinas e histórico (próxima carga)

AJUDA_DO_CADASTRO = ("Só pares/plantas confirmados pela produção; vale na próxima atualização dos dados; nunca é "
                     "deduzido.")
NOME_DO_SETOR_MAXIMO = 40


def _validar_pares(mapa):
    """Pares Produção -> Apontamentos (o mapa inteiro): um nome do Apontamentos ligado a uma máquina do sistema de produção só (maquinas.validar_mapa).
    O nome do sistema de produção já não se repete (as chaves são comparadas como o sistema compara: sem caixa e espaços sobrando)."""
    for producao, apontamentos in mapa.items():
        if maquinas._chave(producao) == maquinas._chave(apontamentos):
            raise ErroRegra(f"Equivalência Produção ↔ apontamento: \"{producao}\" ligado ao próprio nome não é um par (a máquina "
                            "com o mesmo nome nas duas fontes já se casa sozinha).")
    for apontamentos, origens in maquinas.destinos_repetidos(mapa):
        raise ErroRegra(f"Equivalência Produção ↔ apontamento: \"{apontamentos}\" ficaria ligado a mais de uma máquina do sistema de produção "
                        f"({', '.join(origens)}). Cada máquina do apontamento tem um par só.")
    return mapa


def _validar_so_no_apontamentos(itens):
    vistos = set()
    for item in itens:
        chave = maquinas._chave(item)
        if chave in vistos:
            raise ErroRegra(f"Máquinas só no apontamento: \"{item}\" está repetida.")
        vistos.add(chave)
    return list(itens)


def _chave_do_setor(nome):
    return setores.codigo_base(nome) or nome.strip().upper()


def _validar_nomes_dos_setores(mapa):
    """Código do setor no sistema de produção (sem o "2" da planta) -> nome na tela: até 40 caracteres, dois setores nunca com o mesmo
    nome (viraria um setor só nos filtros)."""
    saida, nomes = {}, {}
    for codigo, nome in mapa.items():
        base = setores.codigo_base(codigo)
        if base is None or not any(c.isalpha() for c in base):
            raise ErroRegra(f"Nome do setor: \"{codigo}\" não é um código de setor do sistema de produção.")
        if len(nome) > NOME_DO_SETOR_MAXIMO:
            raise ErroRegra(f"Nome do setor: cada nome aceita até {NOME_DO_SETOR_MAXIMO} caracteres.")
        repetido = nomes.get(nome.casefold())
        if repetido is not None:
            raise ErroRegra(f"Nome do setor: \"{nome}\" já é o nome de {repetido}; dois setores com o mesmo nome "
                            "virariam um só nos filtros.")
        nomes[nome.casefold()] = base
        saida[base] = nome
    return saida


def _indice_no_ar():
    """O índice publicado, ou None (antes da 1ª carga). Import tardio: dados importa regras."""
    try:
        from backend.services import dados
        return dados._estado.get("indice")
    except Exception:   # noqa: BLE001
        return None


def _conferir_com_os_dados(novos, resultante):
    """Conferências do grupo `maquinas` que olham os dados no ar (só nos pedidos: um arquivo salvo nunca é descartado
    porque os dados mudaram). Sem dados carregados, não há o que conferir."""
    indice = _indice_no_ar()
    if indice is None:
        return
    if "maquinas.producao_apontamentos" in novos:
        mapa = novos["maquinas.producao_apontamentos"]
        com_par = {maquinas._chave(k) for k in mapa}
        try:
            do_producao = {maquinas._chave(n): n for n in indice.producao["maquina"].dropna().unique()}
        except Exception:   # noqa: BLE001 - sem a tabela do sistema de produção, nada a conferir
            do_producao = {}
        for producao, apontamentos in mapa.items():
            if maquinas.MAPA_PRODUCAO_APONTAMENTOS.get(producao) == apontamentos:
                continue        # par do código: confirmado pela produção
            alvo = maquinas._chave(apontamentos)
            if alvo in do_producao and alvo not in com_par:
                raise ErroRegra(f"Equivalência Produção ↔ apontamento: \"{apontamentos}\" é o nome de uma máquina do sistema de produção sem par "
                                f"({do_producao[alvo]}): ligar {producao} a ele tomaria o apontamento dela. Confirme os nomes com "
                                "a produção.")
    if "maquinas.setores_nomes" in novos:
        nomes_ = novos["maquinas.setores_nomes"]
        try:
            codigos = {setores.codigo_base(c) for lista in indice.derivados.get("setores", {}).get("codigos", {}).values()
                       for c in lista}
        except Exception:   # noqa: BLE001
            codigos = set()
        usados = {n.casefold(): c for c, n in nomes_.items()}
        for base in sorted(c for c in codigos if c and c not in nomes_):
            dono = usados.get(base.capitalize().casefold())
            if dono is not None and dono != base:
                raise ErroRegra(f"Nome do setor: \"{nomes_[dono]}\" já é o nome que o sistema de produção dá ao setor {base}; dois setores "
                                "com o mesmo nome virariam um só nos filtros (dê outro nome a ele também).")


def _declarar_maquinas():
    def r(nome, rotulo, tipo, padrao_de, ajuda=AJUDA_DO_CADASTRO, **mais):
        registrar(Regra(id=f"maquinas.{nome}", grupo="maquinas", rotulo=rotulo, tipo=tipo, padrao_de=padrao_de,
                        ajuda=ajuda, efeito="proxima_carga", **mais))

    r("producao_apontamentos", "Equivalência Produção ↔ apontamento", "mapa", lambda: dict(maquinas.MAPA_PRODUCAO_APONTAMENTOS),
      "Nome da máquina no sistema de produção -> nome no apontamento (Apontamentos). " + AJUDA_DO_CADASTRO + " Um nome do apontamento só "
      "pode estar ligado a uma máquina do sistema de produção; vazio desliga um par do código.",
      max_itens=400, por_diferencas=True, chave_de=maquinas._chave, validador=_validar_pares)
    r("so_no_apontamentos", "Máquinas só no apontamento", "lista", lambda: sorted(maquinas.SO_NO_APONTAMENTO),
      "Máquinas que existem só no apontamento (sem par no sistema de produção): a área técnica não as trata como esquecidas. "
      + AJUDA_DO_CADASTRO, max_itens=200, validador=_validar_so_no_apontamentos)
    r("planta", "Planta da máquina", "mapa", lambda: dict(maquinas.PLANTA_DA_MAQUINA),
      "Nome da máquina (Produção, ou do apontamento para as que só existem lá) -> planta. " + AJUDA_DO_CADASTRO
      + " Máquina sem planta só aparece em \"Ambas\"; vazio tira a planta que o código dá.",
      max_itens=600, opcoes=tuple(maquinas.PLANTAS), por_diferencas=True, chave_de=maquinas._chave)
    r("setores_nomes", "Nome do setor na tela", "mapa", lambda: dict(setores.NOMES),
      "Setor do sistema de produção (sem o \"2\" da planta) -> nome nos filtros e telas. " + AJUDA_DO_CADASTRO
      + " Vazio volta ao nome do sistema de produção.",
      max_itens=60, por_diferencas=True, chave_de=_chave_do_setor, validador=_validar_nomes_dos_setores)
    registrar(Regra(id="sistema.meses_de_historico", grupo="sistema", rotulo="Meses de histórico lidos", tipo="int",
                    padrao_de=lambda: config.MESES_DE_HISTORICO, minimo=3, maximo=9, unidade="meses",
                    efeito="proxima_carga", ambiente="OPTRACKER_MESES_DE_HISTORICO",
                    ajuda="Quanto o sistema lê do banco (produção, apontamentos, entregas, materiais, lotes, cartão; "
                          "setup, paradas, performance e OEE, no máximo 3). Mais meses = mais memória e cargas mais "
                          "demoradas (6→9 ≈ +50% de memória); vale na próxima leitura do banco."))

    VALIDADORES_DE_GRUPO["maquinas"] = _conferir_com_os_dados


_declarar_maquinas()
