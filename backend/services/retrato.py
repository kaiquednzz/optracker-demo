"""Retrato da última carga do banco, no Drive da equipe (`<_sistema>/snapshot`).

Para que, se o host cair no meio do expediente, o próximo colaborador assuma em segundos em vez de esperar 2–8 min no
banco. Só no modo equipe (`config.PASTA_EQUIPE`). Design: docs/superpowers/specs/2026-11-30-optracker-equipe-drive-lan-design.md

- **Formato**: Parquet (só dados; NUNCA pickle: quem grava a pasta do Drive rodaria código em quem assume). As colunas de
  objeto com tipos misturados (o ERP entrega data e texto, número e vazio na mesma coluna) vão como texto com uma
  etiqueta de tipo por valor; os dtypes originais vão no manifesto e voltam na leitura. Tipo desconhecido = a fonte
  fica fora do retrato (nunca um valor trocado).
- **Gravar**: a leitura do banco entrega cada tabela padronizada (`guardar`) a uma pasta LOCAL de preparo; só uma carga
  inteira e bem-sucedida é publicada (`publicar`): arquivos + `manifesto.json` (SHA-256 de cada arquivo) numa pasta nova,
  e por último o `atual.json` que aponta para ela. Ficam os 2 mais novos.
- **Usar**: `valido()` confere manifesto, hashes, versão do cache, idade e as três fontes principais; `usando()` faz a
  carga ler daqui (fonte_retrato.py) em vez do banco.
"""
import contextlib
import hashlib
import json
import math
import os
import shutil
import threading
from datetime import date, datetime, timedelta
from pathlib import Path

import numpy as np
import pandas as pd

from backend import config
from backend.registro import log

PRINCIPAIS = ("trafego", "producao", "apontamentos")
GUARDAR = 2
_trava = threading.Lock()
_uso = {"manifesto": None}


def ativo():
    """Modo equipe (no Drive) ou servidor lendo o banco (cópia local: se o banco não responder na partida, o servidor
    abre com os dados da última leitura; pedido do usuário, 2026-11-30)."""
    return config.PASTA_EQUIPE is not None or config.FONTE_DADOS == "sql"


def _pasta():
    return Path(config.PASTA_EQUIPE) / "snapshot" if config.PASTA_EQUIPE else Path(config.PASTA_CACHE) / "retrato"


def _preparo():
    return Path(config.PASTA_CACHE) / "retrato_preparo"


# ------------------------------------------------------------------ codificação


def _etiqueta(valor):
    if valor is None:
        return "n"
    if valor is pd.NaT:
        return "T"
    if isinstance(valor, str):
        return "s:" + valor
    if isinstance(valor, (bool, np.bool_)):
        return "b:1" if valor else "b:0"
    if isinstance(valor, (int, np.integer)):
        return f"i:{int(valor)}"
    if isinstance(valor, (float, np.floating)):
        return "N" if math.isnan(valor) else f"f:{float(valor)!r}"
    if isinstance(valor, pd.Timestamp):
        return "t:" + valor.isoformat()
    if isinstance(valor, datetime):
        return "d:" + valor.isoformat()
    if isinstance(valor, date):
        return "D:" + valor.isoformat()
    raise TypeError(f"tipo {type(valor).__name__} não vai para o retrato")


def _valor(texto):
    marca, _, resto = texto.partition(":")
    if texto == "n":
        return None
    if texto == "N":
        return float("nan")
    if texto == "T":
        return pd.NaT
    return {"s": str, "b": lambda v: v == "1", "i": int, "f": float, "t": pd.Timestamp,
            "d": datetime.fromisoformat, "D": date.fromisoformat}[marca](resto)


def _etiquetar(valores):
    """Valor a valor (o pandas acharia None = NaN e True = 1 iguais), com cache por (tipo, valor)."""
    cache = {}
    saida = np.empty(len(valores), dtype=object)
    for i, valor in enumerate(valores):
        try:
            chave = (type(valor), valor)
            texto = cache.get(chave)
            if texto is None:
                texto = cache[chave] = _etiqueta(valor)
        except TypeError as exc:
            if "unhashable" not in str(exc):
                raise
            texto = _etiqueta(valor)
        saida[i] = texto
    return saida


def _so_texto(serie):
    tipos = {type(v) for v in pd.unique(serie)}
    return tipos <= {str, type(None)}


def codificar(df):
    """(tabela pronta para o Parquet, informações para voltar). TypeError = tem valor que o retrato não guarda."""
    saida = {}
    etiquetadas = []
    for coluna in df.columns:
        serie = df[coluna]
        if serie.dtype == object and not _so_texto(serie):
            saida[coluna] = pd.Series(_etiquetar(serie.to_numpy()), index=df.index, dtype=object)
            etiquetadas.append(coluna)
        else:
            saida[coluna] = serie
    tabela = pd.DataFrame(saida, index=df.index)
    return tabela, {"dtypes": {c: str(df[c].dtype) for c in df.columns}, "etiquetadas": etiquetadas,
                    "colunas": list(df.columns)}


def decodificar(tabela, info):
    for coluna in info["etiquetadas"]:
        codigos, unicos = pd.factorize(tabela[coluna], use_na_sentinel=False)
        valores = np.empty(len(unicos), dtype=object)
        for i, texto in enumerate(unicos):
            valores[i] = _valor(texto)
        coluna_nova = np.empty(len(codigos), dtype=object)
        coluna_nova[:] = valores[codigos] if len(codigos) else []
        tabela[coluna] = pd.Series(coluna_nova, index=tabela.index, dtype=object)
    for coluna, dtype in info["dtypes"].items():
        if str(tabela[coluna].dtype) != dtype:
            tabela[coluna] = tabela[coluna].astype(dtype)
    return tabela[info["colunas"]]


# ------------------------------------------------------------------ gravar


def descartar_preparo():
    shutil.rmtree(_preparo(), ignore_errors=True)


def guardar(nome, df):
    """Guarda a tabela lida do banco na pasta de preparo. False = não guardou (fora do modo equipe, lendo do próprio
    retrato, ou tipo que o retrato não aceita). Nunca levanta erro: a carga não depende disto."""
    if not ativo() or em_uso() or df is None:
        return False
    destino = _preparo() / f"{nome}.parquet"
    try:
        tabela, info = codificar(df)
        destino.parent.mkdir(parents=True, exist_ok=True)
        tabela.to_parquet(destino, index=True)
        (_preparo() / f"{nome}.json").write_text(json.dumps(info, ensure_ascii=False), encoding="utf-8")
        return True
    except Exception as exc:   # noqa: BLE001
        log.warning(f"Retrato: {nome} fica de fora ({exc}).")
        destino.unlink(missing_ok=True)
        return False


def _sha256(arquivo):
    soma = hashlib.sha256()
    with open(arquivo, "rb") as f:
        for bloco in iter(lambda: f.read(1 << 20), b""):
            soma.update(bloco)
    return soma.hexdigest()


def publicar(criado_em):
    """Publica no Drive o que a carga guardou (só com as três fontes principais). Devolve a pasta ou None."""
    if not ativo() or em_uso():
        return None
    preparo = _preparo()
    with _trava:
        try:
            nomes = sorted(p.stem for p in preparo.glob("*.parquet") if (preparo / f"{p.stem}.json").exists())
            if not all(f in nomes for f in PRINCIPAIS):
                log.warning("Retrato: não publicado (faltou uma das fontes principais).")
                return None
            carimbo = criado_em.strftime("%Y%m%d-%H%M%S")
            final = _pasta() / carimbo
            temporaria = _pasta() / (carimbo + ".tmp")
            shutil.rmtree(temporaria, ignore_errors=True)
            temporaria.mkdir(parents=True)
            fontes = {}
            for nome in nomes:
                shutil.copyfile(preparo / f"{nome}.parquet", temporaria / f"{nome}.parquet")
                fontes[nome] = {"sha256": _sha256(temporaria / f"{nome}.parquet"),
                                "info": json.loads((preparo / f"{nome}.json").read_text(encoding="utf-8"))}
            manifesto = {"criado_em": criado_em.isoformat(timespec="seconds"), "versao_cache": config.VERSAO_CACHE,
                         "maquina": config.maquina(), "fontes": fontes}
            (temporaria / "manifesto.json").write_text(json.dumps(manifesto, ensure_ascii=False), encoding="utf-8")
            shutil.rmtree(final, ignore_errors=True)
            os.replace(temporaria, final)
            atual = _pasta() / "atual.json"
            tmp = _pasta() / "atual.json.tmp"
            tmp.write_text(json.dumps({"pasta": carimbo, "criado_em": manifesto["criado_em"]}), encoding="utf-8")
            os.replace(tmp, atual)
            for velha in sorted(p for p in _pasta().iterdir() if p.is_dir())[:-GUARDAR]:
                shutil.rmtree(velha, ignore_errors=True)
            log.info(f"Retrato publicado ({len(nomes)} tabelas, dados de {criado_em:%d/%m %H:%M}).")
            return final
        except Exception as exc:   # noqa: BLE001
            log.warning(f"Retrato: não foi possível publicar ({exc}).")
            return None
        finally:
            descartar_preparo()


# ------------------------------------------------------------------ usar


def valido(agora=None, qualquer_idade=False):
    """O manifesto do retrato atual (com `pasta`) se ele pode ser usado; None (e o motivo no log) se não.
    `qualquer_idade`: sem o limite de RETRATO_HORAS_MAX (o banco não respondeu e não há dado nenhum: antigo é melhor)."""
    if not ativo():
        return None
    try:
        atual = json.loads((_pasta() / "atual.json").read_text(encoding="utf-8"))
        pasta = _pasta() / str(atual["pasta"])
        if pasta.parent != _pasta():
            raise ValueError("pasta fora do snapshot")
        manifesto = json.loads((pasta / "manifesto.json").read_text(encoding="utf-8"))
        criado_em = datetime.fromisoformat(manifesto["criado_em"])
        if manifesto.get("versao_cache") != config.VERSAO_CACHE:
            raise ValueError("de outra versão do sistema")
        if not qualquer_idade and (agora or datetime.now()) - criado_em > timedelta(hours=config.RETRATO_HORAS_MAX):
            raise ValueError(f"mais velho que {config.RETRATO_HORAS_MAX} h")
        if not all(f in manifesto["fontes"] for f in PRINCIPAIS):
            raise ValueError("sem as três fontes principais")
        for nome, dado in manifesto["fontes"].items():
            if _sha256(pasta / f"{nome}.parquet") != dado["sha256"]:
                raise ValueError(f"{nome} não confere (arquivo alterado ou incompleto)")
    except FileNotFoundError:
        return None
    except Exception as exc:   # noqa: BLE001
        log.warning(f"Retrato ignorado: {exc}.")
        return None
    manifesto["pasta"] = pasta
    manifesto["criado_em_dt"] = criado_em
    return manifesto


@contextlib.contextmanager
def usando(manifesto):
    """Enquanto dura, a carga lê do retrato (fontes.py escolhe fonte_retrato)."""
    _uso["manifesto"] = manifesto
    try:
        yield manifesto
    finally:
        _uso["manifesto"] = None


def em_uso():
    return _uso["manifesto"]


def ler(nome):
    """A tabela `nome` do retrato em uso, como foi lida do banco; None se ela não veio no retrato."""
    from backend.services.contrato import compartilhar_textos
    manifesto = em_uso()
    if manifesto is None or nome not in manifesto["fontes"]:
        return None
    tabela = decodificar(pd.read_parquet(manifesto["pasta"] / f"{nome}.parquet"), manifesto["fontes"][nome]["info"])
    compartilhar_textos(tabela)
    return tabela
