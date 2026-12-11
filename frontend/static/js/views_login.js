/*
 * views_login.js - telas de entrada: entrar, pedir acesso, primeiro acesso, troca da senha provisória,
 * "aguardando aprovação" e o diálogo "Minha conta". Só HTML; a lógica fica em app.js ("Sessão").
 *
 * "sessao" é a resposta de /api/sessao: { logado, usuario, exige_login, primeiro_acesso, modo_demo,
 * usuarios_demo, cadastro_conferido }.
 */

/** Cartão de entrada: marca, título e o conteúdo da tela. */
function htmlCartaoEntrada(titulo, conteudo, idForm) {
    return `<form class="cartao cartao-login" id="${idForm}" novalidate>
        <div class="login-marca">
            <img class="logo-imagem" src="/static/assets/logo-branco.svg" alt="Fábrica Modelo">
            <span class="nome-sistema">OPTracker</span>
        </div>
        <h1>${titulo}</h1>
        ${conteudo}
    </form>`;
}

function htmlErroDoFormulario(erro) {
    return `<p class="login-erro" id="login-erro" role="alert" ${erro ? "" : "hidden"}>${escapar(erro || "")}</p>`;
}

/** Tela de entrar. No demo, os usuários de exemplo aparecem para preencher com um clique. */
function htmlEntrar(sessao, erro = "") {
    const demo = sessao.modo_demo && (sessao.usuarios_demo || []).length
        ? `<div class="login-demo"><span class="login-demo-titulo">Demonstração (senha <b>demo</b>)</span>
               <div class="login-demo-lista">${sessao.usuarios_demo.map((u) =>
                   `<button type="button" class="botao-link" data-acao="preencher-demo" data-login="${escapar(u)}">${escapar(u)}</button>`).join("")}</div></div>`
        : "";
    return htmlCartaoEntrada("Entrar", `
        <label class="campo"><span>Usuário</span><input type="text" name="login" maxlength="60" required autocomplete="username" autocapitalize="none" spellcheck="false" autofocus></label>
        <label class="campo"><span>Senha</span><input type="password" name="senha" required autocomplete="current-password"></label>
        <label class="campo-check"><input type="checkbox" name="manter"> Manter conectado neste computador</label>
        ${htmlErroDoFormulario(erro)}
        <button type="submit" class="botao">Entrar</button>
        <div class="login-links">
            <button type="button" class="botao-link" data-acao="pedir-acesso">Primeiro acesso? Pedir acesso</button>
            ${sessao.primeiro_acesso ? '<button type="button" class="botao-link" data-acao="primeiro-acesso">Criar o primeiro administrador</button>' : ""}
            <button type="button" class="botao-link" data-acao="ver-turno">Ver o Agora na fábrica</button>
        </div>
        ${demo}`, "form-login");
}

/** Pedido de acesso: o login acha o nome no cadastro do Apontamentos; a senha é escolhida aqui. */
function htmlPedirAcesso(erro = "") {
    return htmlCartaoEntrada("Pedir acesso", `
        <label class="campo"><span>Usuário do Windows</span><input type="text" name="login" maxlength="60" required autocomplete="username" autocapitalize="none" spellcheck="false" autofocus placeholder="ex.: ana.souza"></label>
        <p class="login-nome" id="pedir-nome" aria-live="polite" hidden></p>
        <label class="campo"><span>Escolha uma senha</span><input type="password" name="senha" required autocomplete="new-password"></label>
        <label class="campo"><span>Repita a senha</span><input type="password" name="confirmar" required autocomplete="new-password"></label>
        ${htmlErroDoFormulario(erro)}
        <button type="submit" class="botao">Pedir acesso</button>
        <div class="login-links"><button type="button" class="botao-link" data-acao="ir-entrar">Já tenho acesso</button></div>`, "form-pedir-acesso");
}

/** "Você é Fulano?" (ou o aviso de que o login não está no cadastro do Apontamentos). */
function htmlNomeDoPedido(nome) {
    return nome
        ? `Você é <b>${escapar(nome)}</b>?`
        : "Não achamos este usuário no cadastro do Apontamentos; o administrador vai conferir.";
}

/** Primeiro administrador (só aparece com `sessao.primeiro_acesso`, no computador do servidor). */
function htmlPrimeiroAcesso(erro = "") {
    return htmlCartaoEntrada("Primeiro acesso", `
        <label class="campo"><span>Seu nome</span><input type="text" name="nome" maxlength="60" required autocomplete="name" autofocus></label>
        <label class="campo"><span>Usuário (para entrar)</span><input type="text" name="login" maxlength="40" required autocomplete="username" autocapitalize="none" spellcheck="false" placeholder="ex.: ana.souza"></label>
        <label class="campo"><span>Senha</span><input type="password" name="senha" required autocomplete="new-password"></label>
        <label class="campo"><span>Repita a senha</span><input type="password" name="confirmar" required autocomplete="new-password"></label>
        ${htmlErroDoFormulario(erro)}
        <button type="submit" class="botao">Criar e entrar</button>
        <div class="login-links"><button type="button" class="botao-link" data-acao="ir-entrar">Voltar</button></div>`, "form-primeiro-acesso");
}

/** Senha provisória: é a única tela até trocar. */
function htmlTrocarSenhaObrigatoria(erro = "") {
    return htmlCartaoEntrada("Troque sua senha", `
        <label class="campo"><span>Senha provisória</span><input type="password" name="atual" required autocomplete="current-password" autofocus></label>
        <label class="campo"><span>Nova senha</span><input type="password" name="nova" required autocomplete="new-password"></label>
        <label class="campo"><span>Repita a nova senha</span><input type="password" name="confirmar" required autocomplete="new-password"></label>
        ${htmlErroDoFormulario(erro)}
        <button type="submit" class="botao">Trocar e continuar</button>
        <div class="login-links"><button type="button" class="botao-link" data-acao="sair">Sair</button></div>`, "form-senha-obrigatoria");
}

/** Faixa sob o cabeçalho para quem pediu acesso e ainda não foi aprovado (o resto da tela é o Agora na fábrica). */
function htmlAguardandoAprovacao(usuario) {
    return `<div class="faixa-sessao-conteudo">
        <span><b>${escapar(usuario?.nome || "Seu acesso")}</b>: seu acesso está aguardando aprovação do administrador.</span>
        <button type="button" class="botao botao-contorno" data-acao="sair">Sair</button>
    </div>`;
}

/** Diálogo "Minha conta": quem está usando, o cargo, trocar a senha e sair. */
function htmlDialogoConta(sessao) {
    const u = sessao.usuario;
    const entra = sessao.exige_login;
    const trocaSenha = entra
        ? `<details class="conta-senha">
               <summary>Trocar minha senha</summary>
               <form id="form-minha-senha" class="conta-form" novalidate>
                   <label class="campo"><span>Senha atual</span><input type="password" name="atual" required autocomplete="current-password"></label>
                   <label class="campo"><span>Nova senha</span><input type="password" name="nova" required autocomplete="new-password"></label>
                   <label class="campo"><span>Repita a nova senha</span><input type="password" name="confirmar" required autocomplete="new-password"></label>
                   ${htmlErroDoFormulario("")}
                   <button type="submit" class="botao botao-contorno">Salvar nova senha</button>
               </form>
           </details>`
        : "";
    return `<div class="dialogo-usuario">
        <h2>${escapar(u ? u.nome : "Este computador")}</h2>
        <p class="texto-suave">${u ? `Usuário <b>${escapar(u.login)}</b> · ${escapar(u.cargo || "Sem cargo")}` : "O login está desligado neste computador."}</p>
        ${trocaSenha}
        <div class="config-acoes">
            ${entra ? '<button type="button" class="botao" data-acao="sair">Sair</button>' : ""}
            <button type="button" class="botao botao-contorno" data-acao="fechar-dialogo-conta">Fechar</button>
        </div>
    </div>`;
}
