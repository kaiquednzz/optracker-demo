"""Números do servidor em funcionamento: pedidos, tempo de resposta, processador e memória.

Servem para a área técnica (Ctrl+Shift+M), para /api/diagnostico/desempenho (o teste de carga lê daqui) e
para /api/saude (monitoramento da TI). Tudo com a biblioteca padrão do Python (nada para instalar).

- Processador: tempo de CPU do processo (`time.process_time`) dividido pelo tempo que passou, medido entre
  duas leituras. 100% = um núcleo inteiro; `cpu_maquina` divide pelo total de núcleos da máquina.
- Memória: a memória em uso pelo processo (Windows: working set; Linux: RSS) e o maior valor já visto.
"""
import os
import sys
import threading
import time
from collections import Counter, deque

INICIO = time.time()
AMOSTRAS = 5000                 # tempos de resposta guardados (os mais recentes) para média e percentis

_trava = threading.Lock()
_tempos = deque(maxlen=AMOSTRAS)            # (instante, ms)
_por_minuto = deque(maxlen=60)              # [minuto, pedidos]
_contagem = Counter()                        # total, 2xx, 3xx, 4xx, 5xx, ocupado, limitado
_em_andamento = 0
_maior_em_andamento = 0
_cpu = {"wall": time.monotonic(), "cpu": time.process_time(), "ultimo": 0.0}
_memoria_pico = 0


def inicio_de_pedido():
    global _em_andamento, _maior_em_andamento
    with _trava:
        _em_andamento += 1
        _maior_em_andamento = max(_maior_em_andamento, _em_andamento)


def fim_de_pedido(status, ms):
    global _em_andamento
    agora = time.time()
    minuto = int(agora // 60)
    with _trava:
        _em_andamento = max(0, _em_andamento - 1)
        _tempos.append((agora, ms))
        if _por_minuto and _por_minuto[-1][0] == minuto:
            _por_minuto[-1][1] += 1
        else:
            _por_minuto.append([minuto, 1])
        _contagem["total"] += 1
        _contagem[f"{status // 100}xx"] += 1


def contar(evento):
    with _trava:
        _contagem[evento] += 1


def percentil(valores, p):
    """p-ésimo percentil (0-100) de uma lista já ordenada."""
    if not valores:
        return None
    posicao = (len(valores) - 1) * p / 100
    baixo = int(posicao)
    alto = min(baixo + 1, len(valores) - 1)
    return valores[baixo] + (valores[alto] - valores[baixo]) * (posicao - baixo)


def memoria_mb():
    """Memória em uso pelo processo agora (MB), ou None se não der para medir."""
    global _memoria_pico
    try:
        if sys.platform == "win32":
            import ctypes
            from ctypes import wintypes

            class Contadores(ctypes.Structure):
                _fields_ = [("cb", wintypes.DWORD), ("PageFaultCount", wintypes.DWORD),
                            ("PeakWorkingSetSize", ctypes.c_size_t), ("WorkingSetSize", ctypes.c_size_t),
                            ("QuotaPeakPagedPoolUsage", ctypes.c_size_t), ("QuotaPagedPoolUsage", ctypes.c_size_t),
                            ("QuotaPeakNonPagedPoolUsage", ctypes.c_size_t), ("QuotaNonPagedPoolUsage", ctypes.c_size_t),
                            ("PagefileUsage", ctypes.c_size_t), ("PeakPagefileUsage", ctypes.c_size_t)]

            contadores = Contadores()
            contadores.cb = ctypes.sizeof(Contadores)
            psapi = ctypes.WinDLL("psapi")
            psapi.GetProcessMemoryInfo.argtypes = [wintypes.HANDLE, ctypes.POINTER(Contadores), wintypes.DWORD]
            kernel32 = ctypes.WinDLL("kernel32")
            kernel32.GetCurrentProcess.restype = wintypes.HANDLE
            processo = kernel32.GetCurrentProcess()
            if not psapi.GetProcessMemoryInfo(processo, ctypes.byref(contadores), contadores.cb):
                return None
            atual = contadores.WorkingSetSize
            _memoria_pico = max(_memoria_pico, contadores.PeakWorkingSetSize)
        else:
            with open("/proc/self/statm") as arquivo:
                atual = int(arquivo.read().split()[1]) * os.sysconf("SC_PAGE_SIZE")
            _memoria_pico = max(_memoria_pico, atual)
        return round(atual / 2**20, 1)
    except Exception:
        return None


def cpu_percentual():
    """% de UM núcleo usado pelo processo desde a leitura anterior (no mínimo 1 s de intervalo)."""
    with _trava:
        agora, cpu = time.monotonic(), time.process_time()
        intervalo = agora - _cpu["wall"]
        if intervalo >= 1:
            _cpu["ultimo"] = round(max(0.0, (cpu - _cpu["cpu"]) / intervalo * 100), 1)
            _cpu.update(wall=agora, cpu=cpu)
        return _cpu["ultimo"]


def situacao(janela_segundos=60):
    """Tudo o que a área técnica mostra. `janela_segundos`: período dos tempos de resposta."""
    agora = time.time()
    cpu = cpu_percentual()
    memoria = memoria_mb()
    nucleos = os.cpu_count() or 1
    with _trava:
        recentes = sorted(ms for quando, ms in _tempos if agora - quando <= janela_segundos)
        por_minuto = [p for m, p in _por_minuto if m >= int(agora // 60) - 5]
        contagem = dict(_contagem)
        em_andamento, maior = _em_andamento, _maior_em_andamento
    return {
        "ligado_ha_s": round(agora - INICIO),
        "pedidos": contagem,
        "em_andamento": em_andamento,
        "maior_em_andamento": maior,
        "pedidos_por_minuto": round(sum(por_minuto) / max(1, len(por_minuto)), 1) if por_minuto else 0,
        "janela_s": janela_segundos,
        "tempo_resposta_ms": {
            "pedidos": len(recentes),
            "media": round(sum(recentes) / len(recentes), 1) if recentes else None,
            "p50": _arredondar(percentil(recentes, 50)),
            "p95": _arredondar(percentil(recentes, 95)),
            "p99": _arredondar(percentil(recentes, 99)),
            "maximo": _arredondar(recentes[-1] if recentes else None),
        },
        "cpu_processo": cpu,                                   # % de um núcleo
        "cpu_maquina": round(cpu / nucleos, 1),                # % da máquina inteira
        "nucleos": nucleos,
        "memoria_mb": memoria,
        "memoria_pico_mb": round(_memoria_pico / 2**20, 1) if _memoria_pico else None,
        "threads": threading.active_count(),
    }


def _arredondar(valor):
    return None if valor is None else round(valor, 1)
