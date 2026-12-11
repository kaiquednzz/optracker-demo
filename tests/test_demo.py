"""Testes de fumaça da demo: todas as telas respondem."""

import unittest

from backend import criar_app
from backend.services.dados import OPS


class TestDemo(unittest.TestCase):
    def setUp(self):
        self.client = criar_app().test_client()

    def test_telas_principais(self):
        for rota in ["/", "/resumo-do-dia", "/agora-na-fabrica", "/oee",
                     "/perdas", "/ops", "/rastreabilidade"]:
            self.assertEqual(self.client.get(rota).status_code, 200, rota)

    def test_detalhe_op(self):
        numero = OPS[0]["numero"]
        self.assertEqual(self.client.get(f"/ops/{numero}").status_code, 200)
        self.assertEqual(self.client.get("/ops/999999999").status_code, 404)


if __name__ == "__main__":
    unittest.main()
