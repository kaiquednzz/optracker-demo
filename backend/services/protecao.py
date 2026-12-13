"""Proteções contra sobrecarga: o OPTracker nunca toma a máquina para si, com quantas pessoas forem.

Quatro garantias, todas ajustáveis em `config` (variáveis OPTRACKER_*):

1. **Prioridade baixa** (`ajustar_processo`): no Windows, o servidor roda abaixo do normal. Se a máquina
   estiver ocupada com outra coisa, o sistema operacional atende os outros programas primeiro. Opcionalmente,
   limita os núcleos do processador que ele pode usar (`NUCLEOS_MAXIMOS`).
2. **Fila de cálculos** (`vaga_de_calculo`): no máximo `CALCULOS_SIMULTANEOS` telas são calculadas ao mesmo
   tempo; as outras esperam a vez. As telas já prontas (services/respostas.py) não passam por
   aqui e saem na hora, mesmo com a fila cheia. Fila maior que `FILA_MAXIMA_CALCULOS` (ou espera maior que
   `ESPERA_NA_FILA` s) = resposta 503 "ocupado" ANTES de fazer qualquer coisa, e a tela tenta de novo sozinha: o trabalho acumulado nunca
   cresce sem limite (nem a memória).
3. **Consultas ao banco na hora** (`vaga_no_banco`): no máximo `CONSULTAS_AO_VIVO` ao mesmo tempo. **Logins**
   (`vaga_de_login`): no máximo `LOGINS_SIMULTANEOS` senhas conferidas ao mesmo tempo. A senha guardada é um
   scrypt (~0,1 s de processador e 32 MB de memória cada, e roda fora da trava do Python, em vários núcleos):
   sem isso, 400 pessoas entrando juntas usariam 6 núcleos e centenas de MB por alguns segundos.
4. **Limite por pessoa** (`permitir`): cada endereço IP tem um balde de `RAJADA_DE_PEDIDOS` pedidos, que
   enche de novo a `PEDIDOS_POR_MINUTO` por minuto. Esvaziou = 429 e a tela tenta de novo em instantes.
   Uma aba travada ou um script não derruba o sistema dos outros.

Tudo é contado em `situacao()` (área técnica e /api/diagnostico/desempenho).
"""
import gc
import os
import sys
import threading
import time
from collections import Counter
from contextlib import contextmanager

from backend import config

ENDERECOS_LOCAIS = {"127.0.0.1", "::1", "localhost"}
BALDES_MAXIMOS = 5000          # endereços lembrados; passou disso, esquece os parados há mais tempo


class ServidorOcupado(Exception):
    """Fila cheia: a resposta é 503 com Retry-After, e a tela tenta de novo sozinha."""

    def __init__(self, mensagem, tentar_em=2):
        super().__init__(mensagem)
        self.tentar_em = tentar_em


class Fila:
    """Vagas para um tipo de trabalho, com a fila de espera contada e limitada."""

    def __init__(self, nome, vagas, fila_maxima, espera_maxima):
        self.nome = nome
        self.vagas = max(1, vagas)
        self.fila_maxima = fila_maxima
        self.espera_maxima = espera_maxima
        self._semaforo = threading.BoundedSemaphore(self.vagas)
        self._trava = threading.Lock()
        self.ocupadas = 0
        self.esperando = 0
        self.maior_fila = 0
        self.contagem = Counter()     # atendidos / esperaram / recusados

    @contextmanager
    def vaga(self):
        if self._semaforo.acquire(blocking=False):
            esperou = False
        else:
            with self._trava:
                if self.esperando >= self.fila_maxima:
                    self.contagem["recusados"] += 1
                    raise ServidorOcupado("Muita gente pedindo telas novas agora. Tentando de novo em instantes...")
                self.esperando += 1
                self.maior_fila = max(self.maior_fila, self.esperando)
            try:
                conseguiu = self._semaforo.acquire(timeout=self.espera_maxima)
            finally:
                with self._trava:
                    self.esperando -= 1
            if not conseguiu:
                with self._trava:
                    self.contagem["recusados"] += 1
                raise ServidorOcupado("O servidor está ocupado. Tentando de novo em instantes...")
            esperou = True
        with self._trava:
            self.ocupadas += 1
            self.contagem["atendidos"] += 1
            if esperou:
                self.contagem["esperaram"] += 1
        try:
            yield
        finally:
            with self._trava:
                self.ocupadas -= 1
            self._semaforo.release()

    def situacao(self):
        with self._trava:
            return {"vagas": self.vagas, "ocupadas": self.ocupadas, "esperando": self.esperando,
                    "maior_fila": self.maior_fila, "fila_maxima": self.fila_maxima, **self.contagem}


_filas = {}
_trava_filas = threading.Lock()


def _fila(nome, vagas, fila_maxima, espera_maxima):
    """A fila daquele tipo; recriada se a configuração mudou (os testes mudam)."""
    with _trava_filas:
        atual = _filas.get(nome)
        if atual is None or (atual.vagas, atual.fila_maxima, atual.espera_maxima) != (max(1, vagas), fila_maxima, espera_maxima):
            if atual is None or atual.ocupadas == 0:
                atual = _filas[nome] = Fila(nome, vagas, fila_maxima, espera_maxima)
        return atual


def vaga_de_calculo():
    """`with protecao.vaga_de_calculo():` em volta de um cálculo de tela (pandas)."""
    return _fila("calculos", config.CALCULOS_SIMULTANEOS, config.FILA_MAXIMA_CALCULOS, config.ESPERA_NA_FILA).vaga()


def vaga_de_login():
    """`with protecao.vaga_de_login():` em volta da conferência da senha (scrypt: ~0,1 s e 32 MB cada)."""
    return _fila("login", config.LOGINS_SIMULTANEOS, config.FILA_MAXIMA_CALCULOS, config.ESPERA_NA_FILA).vaga()


def vaga_no_banco():
    """`with protecao.vaga_no_banco():` em volta de uma consulta ao banco feita na hora do pedido."""
    return _fila("banco", config.CONSULTAS_AO_VIVO, config.FILA_MAXIMA_CALCULOS, config.ESPERA_NA_FILA).vaga()


# ------------------------------------------------------------------ limite por pessoa

_baldes = {}                   # ip -> [fichas, último instante]
_trava_baldes = threading.Lock()
_limitados = Counter()


def permitir(endereco):
    """True se o endereço ainda pode fazer um pedido agora (balde de fichas). Também devolve True sem limite."""
    por_minuto, rajada = config.PEDIDOS_POR_MINUTO, config.RAJADA_DE_PEDIDOS
    if por_minuto <= 0 or not endereco or endereco in ENDERECOS_LOCAIS:
        return True
    agora = time.monotonic()
    por_segundo = por_minuto / 60
    with _trava_baldes:
        balde = _baldes.get(endereco)
        if balde is None:
            if len(_baldes) >= BALDES_MAXIMOS:
                for antigo in sorted(_baldes, key=lambda e: _baldes[e][1])[:BALDES_MAXIMOS // 10]:
                    del _baldes[antigo]
            balde = _baldes[endereco] = [float(rajada), agora]
        else:
            balde[0] = min(float(rajada), balde[0] + (agora - balde[1]) * por_segundo)
            balde[1] = agora
        if balde[0] >= 1:
            balde[0] -= 1
            return True
        _limitados[endereco] += 1
        return False


def segundos_para_ficha():
    """Quanto esperar até ganhar uma ficha de novo (para o Retry-After)."""
    return max(1, round(60 / config.PEDIDOS_POR_MINUTO)) if config.PEDIDOS_POR_MINUTO > 0 else 1


def esquecer_limites():
    """Usado nos testes."""
    with _trava_baldes:
        _baldes.clear()
        _limitados.clear()


# ------------------------------------------------------------------ o processo do servidor

_ajustes = {"prioridade": "normal", "nucleos": None}


def ajustar_processo():
    """Prioridade baixa e limite de núcleos (config). Devolve o que foi aplicado (vai para o log)."""
    if config.PRIORIDADE_BAIXA:
        _ajustes["prioridade"] = _baixar_prioridade()
    if config.NUCLEOS_MAXIMOS > 0:
        _ajustes["nucleos"] = _limitar_nucleos(config.NUCLEOS_MAXIMOS)
    return dict(_ajustes)


def _kernel32():
    """kernel32 com os tipos certos (sem eles, o ctypes corta o identificador do processo em 64 bits)."""
    import ctypes
    from ctypes import wintypes
    kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel32.GetCurrentProcess.restype = wintypes.HANDLE
    kernel32.SetPriorityClass.argtypes = [wintypes.HANDLE, wintypes.DWORD]
    kernel32.SetPriorityClass.restype = wintypes.BOOL
    kernel32.SetProcessAffinityMask.argtypes = [wintypes.HANDLE, ctypes.c_size_t]
    kernel32.SetProcessAffinityMask.restype = wintypes.BOOL
    return kernel32


def _baixar_prioridade():
    try:
        if sys.platform == "win32":
            import ctypes
            ABAIXO_DO_NORMAL = 0x00004000
            kernel32 = _kernel32()
            if kernel32.SetPriorityClass(kernel32.GetCurrentProcess(), ABAIXO_DO_NORMAL):
                return "abaixo do normal"
            return f"normal (o Windows não deixou baixar: erro {ctypes.get_last_error()})"
        os.nice(5)
        return "baixa (nice +5)"
    except Exception as exc:
        return f"normal ({exc})"


def _limitar_nucleos(quantos):
    total = os.cpu_count() or 1
    quantos = min(quantos, total)
    try:
        if sys.platform == "win32":
            kernel32 = _kernel32()
            if not kernel32.SetProcessAffinityMask(kernel32.GetCurrentProcess(), (1 << quantos) - 1):
                return None
        else:
            os.sched_setaffinity(0, set(range(quantos)))
        return quantos
    except Exception:
        return None


def devolver_memoria():
    """Devolve ao sistema operacional a memória que ficou livre (chamado ao fim de cada leitura dos dados).

    Ler os dados cria milhões de objetos temporários; depois de trocar o índice, a memória deles fica livre DENTRO do
    processo, mas o alocador não a devolve ao sistema sozinho: a máquina continuava vendo o processo com o tamanho do
    pico. Medido (16/10/2026, base de teste com 450 mil linhas no sistema de produção, Linux): 741 MB em uso depois da carga, 484 MB
    depois de devolver. No Windows, HeapCompact faz o mesmo no heap do processo (o que o Python e o pandas usam).
    Devolve True se conseguiu pedir ao sistema."""
    gc.collect()
    try:
        if sys.platform == "win32":
            import ctypes
            from ctypes import wintypes
            kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
            kernel32.GetProcessHeap.restype = wintypes.HANDLE
            kernel32.HeapCompact.argtypes = [wintypes.HANDLE, wintypes.DWORD]
            kernel32.HeapCompact.restype = ctypes.c_size_t
            kernel32.HeapCompact(kernel32.GetProcessHeap(), 0)
            return True
        if sys.platform.startswith("linux"):
            import ctypes
            ctypes.CDLL("libc.so.6").malloc_trim(0)
            return True
    except Exception:
        pass
    return False


def situacao():
    with _trava_filas:
        filas = {nome: fila.situacao() for nome, fila in _filas.items()}
    with _trava_baldes:
        limitados = sum(_limitados.values())
        enderecos_limitados = len(_limitados)
    return {"filas": filas, "pedidos_recusados_por_pessoa": limitados, "enderecos_limitados": enderecos_limitados,
            "limite_por_pessoa": {"por_minuto": config.PEDIDOS_POR_MINUTO, "rajada": config.RAJADA_DE_PEDIDOS},
            **_ajustes}
