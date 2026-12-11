"""Sinal de vida das janelas abertas.

A janela do sistema chama /api/ping de tempos em tempos. O launcher só usa isso no modo de
reserva (quando não há Edge/Chrome para abrir como aplicativo e o sistema abre numa aba comum):
sem sinal por alguns minutos, o servidor se encerra sozinho.
"""
import time

_ultimo = {"quando": None}


def registrar():
    _ultimo["quando"] = time.time()


def segundos_sem_sinal():
    """Segundos desde o último sinal; None se nenhuma janela chegou a se conectar."""
    quando = _ultimo["quando"]
    return None if quando is None else time.time() - quando
