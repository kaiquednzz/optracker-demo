/*
 * views_config.js - Configurações.
 * Rota: #/configuracoes[?aba=<id>]. Cada aba aparece só para o cargo que pode usá-la:
 *   Pedidos de acesso e Usuários (permissão `usuarios`, views_usuarios.js);
 *   uma aba por grupo de regras (Rankings, Telas, Performance, Paradas e Setup, OEE, Máquinas e plantas, Sistema), cada
 *   uma com a sua permissão `editar_*` (o formulário é gerado do catálogo, views_regras.js);
 *   Registro de alterações (`usuarios`).
 * As regras valem para TODOS que usam o sistema.
 */

/** As abas que o cargo usa, na ordem em que aparecem. `regras` = /api/regras (ou null se o cargo não edita regras). */
function abasDeConfiguracao(regras) {
    const abas = [];
    if (pode("usuarios")) abas.push({ id: "pedidos", nome: "Pedidos de acesso" }, { id: "usuarios", nome: "Usuários" });
    ((regras && regras.grupos) || []).forEach((g) => {
        if (g.pode_editar && pode(g.permissao)) abas.push({ id: g.id, nome: regrasNomeDaAba(g) });
    });
    if (pode("usuarios")) abas.push({ id: "registro", nome: "Registro de alterações" });
    return abas;
}

/**
 * Página de configurações. `dados` = { regras, usuarios, pedidos, historico, aba }: cada parte só vem se o cargo pode usá-la
 * (regras = /api/regras, usuarios = /api/usuarios, pedidos = /api/pedidos, historico = /api/regras/historico). Abre na aba
 * pedida, ou na primeira permitida.
 */
function htmlConfiguracoes({ regras, usuarios, pedidos, historico, aba }) {
    regrasCatalogo = regras;
    const abas = abasDeConfiguracao(regras);
    const ativa = (abas.find((a) => a.id === aba) || abas[0] || {}).id;
    regrasAbaAtual = ativa || "";
    esquecerSenhaProvisoria();   // a senha gerada vale só para a tela em que foi mostrada
    const contagem = pedidos ? pedidos.pedidos.length : 0;
    const navegacao = abas.length > 1
        ? `<nav class="segmentos abas-config" aria-label="Configurações">${abas.map((a) => `<a class="segmento ${a.id === ativa ? "ativo" : ""}" href="#/configuracoes?aba=${a.id}"
            ${a.id === ativa ? 'aria-current="page"' : ""}>${escapar(a.nome)}${a.id === "pedidos" ? ` <span class="adm-contagem" id="adm-contagem-pedidos" ${contagem ? "" : "hidden"}>${contagem || ""}</span>` : ""}</a>`).join("")}</nav>`
        : "";
    const grupo = regras ? (regras.grupos || []).find((g) => g.id === ativa) : null;
    let corpo;
    if (ativa === "pedidos") {
        corpo = `<section class="cartao secao config-secao" id="aba-admin" data-aba="pedidos">${htmlAbaPedidos(pedidos.pedidos, usuarios.cargos)}</section>`;
    } else if (ativa === "usuarios") {
        corpo = `<section class="cartao secao config-secao" id="aba-admin" data-aba="usuarios">${htmlAbaUsuarios(usuarios.usuarios, usuarios.cargos)}</section>`;
    } else if (ativa === "registro") {
        corpo = `<section class="cartao secao config-secao">${htmlAbaRegistro(historico ? historico.eventos : [])}</section>`;
    } else if (grupo) {
        corpo = `<section class="cartao secao config-secao" id="regras-area">${htmlAbaRegras(grupo)}</section>`;
    } else {
        corpo = '<p class="vazio">Não há nada para ajustar aqui com o seu cargo.</p>';
    }
    return `<div class="tela tela-config tela-config-regras">
        <div class="titulo-pagina">
            <h1>Configurações</h1>
        </div>
        ${navegacao}
        ${corpo}
    </div>`;
}
