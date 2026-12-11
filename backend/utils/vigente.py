"""Um valor que vale para todo o sistema, trocado de uma vez, com a exceção da carga em andamento.

As regras de "próxima carga" (pares de máquinas, plantas, nomes dos setores, meses de histórico) são lidas UMA vez, no
começo de cada carga (a "foto"). A carga monta o índice com a foto dela (`usando`, só na thread dela e nas consultas que
ela dispara), enquanto as telas continuam lendo a foto PUBLICADA, a do índice que está no ar. Quando o índice novo é
trocado, a foto dele é publicada junto (`publicar`). Assim uma regra salva no meio de uma carga não muda essa carga pela
metade, e as telas nunca misturam o índice de uma carga com a regra de outra.

O valor guardado tem de ser imutável (tupla, frozenset, MappingProxyType, dataclass frozen): a troca é uma atribuição só.
"""
import contextlib
import threading

_NADA = object()


class Vigente:
    def __init__(self, inicial):
        self._publicado = inicial
        self._local = threading.local()

    def atual(self):
        """O da carga em andamento (nesta thread), ou o publicado."""
        valor = getattr(self._local, "valor", _NADA)
        return self._publicado if valor is _NADA else valor

    def publicado(self):
        return self._publicado

    def publicar(self, valor):
        self._publicado = valor

    @contextlib.contextmanager
    def usando(self, valor):
        """Nesta thread, até o fim do bloco, vale `valor` (a foto da carga)."""
        anterior = getattr(self._local, "valor", _NADA)
        self._local.valor = valor
        try:
            yield valor
        finally:
            if anterior is _NADA:
                del self._local.valor
            else:
                self._local.valor = anterior
