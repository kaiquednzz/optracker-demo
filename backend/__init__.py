"""Fábrica da aplicação, espelhando a organização do sistema real:
backend com rotas e serviços, frontend com templates e estáticos.
"""

from flask import Flask

from backend.routes import analises, dashboard, ops, rastreio


def criar_app():
    app = Flask(
        __name__,
        template_folder="../frontend/templates",
        static_folder="../frontend/static",
    )
    for bp in (dashboard.bp, analises.bp, ops.bp, rastreio.bp):
        app.register_blueprint(bp)
    return app
