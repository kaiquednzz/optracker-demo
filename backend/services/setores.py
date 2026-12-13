"""Setor de cada máquina (Impressoras, Corte e vinco, Colagem...), para filtrar várias máquinas de uma vez.

Requisito: "no lugar de selecionar máquina por máquina, poder filtrar por setor".
- O setor vem do sistema de produção (CodSetor da view dos trechos de status, fonte `tempos`): nada é deduzido do nome da máquina.
  Uma máquina que aparece em mais de um setor fica com o que mais aparece nos trechos dela.
- Os trechos só têm 3 meses e o sistema de produção tem 6: a máquina sem trecho na janela (parada há mais tempo) fica com o CodSetor
  das linhas do sistema de produção dela (`indice.setor_producao`, a mesma view). Máquina do sistema de produção sem setor nenhum: área técnica (`sem_setor`).
- No Produção, o "2" no fim é o setor em Planta Matriz (OFFSET2, COLAGEM2...). A planta já é escolhida no cabeçalho,
  então os dois viram um setor só ("Impressoras" + Planta Matriz = as antigas OFFSET2).
- Nomes como a fábrica fala (NOMES); setor que não está lá aparece com o nome do sistema de produção. O administrador pode trocar um
  nome na tela de regras (`maquinas.setores_nomes`): vale na PRÓXIMA carga, pela foto tirada no começo dela (`aplicar_regras`,
  `usando`, `publicar`: as telas leem sempre os nomes do índice que está no ar).
- Sem a fonte `tempos`: valem os setores das linhas do sistema de produção. Sem nenhum dos dois: nenhum setor (o filtro some da tela;
  um link com setor= não traz nada, nunca tudo).
"""
import re
from types import MappingProxyType

import pandas as pd

from backend.utils.vigente import Vigente

# Nome no sistema de produção (sem o "2") -> nome na tela. É o PADRÃO do código; o que vale é o da foto da carga (nomes()).
NOMES = {"OFFSET": "Impressoras", "CORTE E VINCO": "Corte e vinco", "COLAGEM": "Colagem", "Destaque 01 02": "Destaque 01"}
_vigente = Vigente(MappingProxyType(dict(NOMES)))


def nomes():
    """Os nomes que valem aqui: os da carga em andamento (na thread dela) ou os do índice que está no ar."""
    return _vigente.atual()


def aplicar_regras():
    """A foto dos nomes para uma carga (não publica). Regras ilegíveis = os nomes do código."""
    try:
        from backend.services import regras
        return MappingProxyType(dict(regras.valor("maquinas.setores_nomes")))
    except Exception as exc:   # noqa: BLE001 - a carga nunca cai por causa das regras
        from backend.registro import log
        log.warning("Setores: não foi possível ler as regras (%s). Valem os nomes do código.", exc)
        return MappingProxyType(dict(NOMES))


def usando(foto):
    return _vigente.usando(foto)


def publicar(foto):
    _vigente.publicar(foto)


def codigo_base(codigo):
    """"OFFSET2" -> "OFFSET" (o "2" é a planta); vazio -> None."""
    if codigo is None or (not isinstance(codigo, str) and pd.isna(codigo)):
        return None
    texto = re.sub(r"\s*\d+$", "", str(codigo).strip()).strip()
    return texto.upper() or None


def nome_do_setor(codigo):
    """CodSetor do sistema de produção -> nome na tela ("OFFSET2" -> "Impressoras"; "GUILHOTINA2" -> "Guilhotina")."""
    base = codigo_base(codigo)
    if base is None:
        return None
    return nomes().get(base) or base.capitalize()


def mapa_das_maquinas(*tabelas):
    """{máquina: setor (nome na tela)} dos trechos de status (as tabelas com as colunas maquina e setor)."""
    partes = [t[["maquina", "setor"]] for t in tabelas
              if isinstance(t, pd.DataFrame) and len(t) and {"maquina", "setor"} <= set(t.columns)]
    if not partes:
        return {}
    t = pd.concat(partes, ignore_index=True).dropna()
    return _o_que_mais_aparece(t.assign(setor=t["setor"].map(nome_do_setor)).dropna())


def _o_que_mais_aparece(t):
    """{máquina: o setor com mais linhas} de uma tabela com as colunas maquina e setor (sem vazios)."""
    if t.empty:
        return {}
    contagem = t.groupby(["maquina", "setor"]).size().reset_index(name="n")
    principal = (contagem.sort_values(["maquina", "n", "setor"], ascending=[True, False, True], kind="stable")
                 .drop_duplicates("maquina"))
    return dict(zip(principal["maquina"].astype(str), principal["setor"]))


def setor_no_producao(maquina, setor):
    """{máquina: CodSetor} das linhas do sistema de produção (o código como veio; o nome na tela é dado em _montar, com as regras)."""
    t = pd.DataFrame({"maquina": maquina, "setor": setor}).dropna()
    t = t.assign(setor=t["setor"].astype(str).str.strip())
    return _o_que_mais_aparece(t[t["setor"] != ""])


def _montar(indice):
    mapa = mapa_das_maquinas(getattr(indice, "tempos", None), getattr(indice, "producao", None))
    codigos = {}
    for maquina, codigo in (getattr(indice, "setor_producao", None) or {}).items():
        nome = nome_do_setor(codigo)
        if nome and maquina not in mapa:     # sem trecho na janela dos tempos: vale o setor das linhas do sistema de produção
            mapa[maquina] = nome
            codigos.setdefault(nome, set()).add(codigo)
    for tabela in (getattr(indice, "tempos", None), getattr(indice, "producao", None)):
        if isinstance(tabela, pd.DataFrame) and "setor" in tabela:
            for codigo in tabela["setor"].dropna().unique():
                nome = nome_do_setor(codigo)
                if nome:
                    codigos.setdefault(nome, set()).add(str(codigo).strip())
    maquinas = {}
    for maquina, setor in mapa.items():
        maquinas.setdefault(setor, []).append(maquina)
    return {"mapa": mapa, "maquinas": {s: sorted(m) for s, m in maquinas.items()},
            "codigos": {s: sorted(c) for s, c in codigos.items()}}


def de_indice(indice):
    """O mapa do índice (montado uma vez por índice, antes de a tabela lida sair da memória)."""
    if "setores" not in indice.derivados:
        indice.derivados["setores"] = _montar(indice)
    return indice.derivados["setores"]


def preparar(indice):
    """Para dados._preparar_telas: monta na carga, não no 1º pedido."""
    return de_indice(indice)


def maquinas_dos_setores(indice, nomes):
    """As máquinas dos setores pedidos (pelo nome na tela; também aceita o código do sistema de produção, "OFFSET2")."""
    s = de_indice(indice)
    procurados = {nome_do_setor(n) for n in nomes} | set(nomes)
    return {m for setor, lista in s["maquinas"].items() if setor in procurados for m in lista}


def lista(indice, planta_da_maquina=None, planta=None):
    """Setores para o filtro: [{"nome", "detalhe" (os códigos do sistema de produção), "maquinas"}], do que tem mais máquinas ao que
    tem menos. Com planta, só as máquinas dela (e só os setores com alguma)."""
    s = de_indice(indice)
    itens = []
    for setor, maquinas in s["maquinas"].items():
        if planta and planta_da_maquina:
            maquinas = [m for m in maquinas if planta_da_maquina(m) == planta]
        if not maquinas:
            continue
        n = len(maquinas)
        itens.append({"nome": setor, "maquinas": maquinas,
                      "detalhe": f"{n} máquina{'s' if n != 1 else ''} · no sistema de produção: {', '.join(s['codigos'].get(setor, []))}"})
    return sorted(itens, key=lambda i: (-len(i["maquinas"]), i["nome"]))
