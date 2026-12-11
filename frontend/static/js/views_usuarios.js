/*
 * views_usuarios.js - abas "Pedidos de acesso" e "Usuários" de Configurações (só quem tem a permissão `usuarios`).
 * Desenha o HTML e trata os cliques das duas abas (data-adm="..."): os botões não usam data-acao, para não
 * se misturarem com as ações do app.js. Toda chamada passa pela API, que confere a permissão de novo no servidor.
 *
 * "pedidos" é /api/pedidos, "usuarios" é /api/usuarios ({usuarios, cargos}); `cargos` = [{id, nome}].
 */

const CARGO_PADRAO_DO_PEDIDO = "operador";
/** Sem letras e números que se confundem (0/O, 1/l/I): a senha provisória é ditada ou copiada à mão. */
const LETRAS_DA_SENHA = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789";

/** Sugestão de senha provisória: 8 caracteres sorteados pelo navegador. Nunca fica guardada: só aparece para o admin. */
function sugerirSenhaProvisoria() {
    const n = LETRAS_DA_SENHA.length;
    const limite = 256 - (256 % n);   // sem isto as primeiras letras sairiam um pouco mais
    let senha = "";
    while (senha.length < 8) {
        for (const byte of crypto.getRandomValues(new Uint8Array(16))) {
            if (byte < limite && senha.length < 8) senha += LETRAS_DA_SENHA[byte % n];
        }
    }
    return senha;
}

/** Quem acabou de ter a senha provisória gerada: mostrada uma vez, na aba Usuários. */
let senhaProvisoriaMostrada = null;
let temporizadorSenhaProvisoria = null;
const SEGUNDOS_DA_SENHA_PROVISORIA = 60;

/** Apaga a senha provisória da memória e da tela (ao trocar de tela, ao sair da aba e 60 s depois de gerada). */
function esquecerSenhaProvisoria() {
    senhaProvisoriaMostrada = null;
    clearTimeout(temporizadorSenhaProvisoria);
    temporizadorSenhaProvisoria = null;
    const caixa = document.getElementById("adm-senha-gerada");
    if (caixa) { caixa.hidden = true; caixa.innerHTML = ""; caixa.className = ""; }
}

function mostrarSenhaProvisoria(nome, senha) {
    senhaProvisoriaMostrada = { nome, senha };
    clearTimeout(temporizadorSenhaProvisoria);
    temporizadorSenhaProvisoria = setTimeout(esquecerSenhaProvisoria, SEGUNDOS_DA_SENHA_PROVISORIA * 1000);
}

function htmlSeletorDeCargo(cargos, atual, atributos) {
    return `<select class="seletor-cargo" ${atributos} aria-label="Cargo">
        ${atual ? "" : '<option value="" selected disabled>Sem cargo</option>'}
        ${cargos.map((c) => `<option value="${escapar(c.id)}" ${c.id === atual ? "selected" : ""}>${escapar(c.nome)}</option>`).join("")}
    </select>`;
}

/** Aba "Pedidos de acesso": quem pediu, se o Apontamentos conhece, o cargo a dar e Aprovar / Recusar. */
function htmlAbaPedidos(pedidos, cargos) {
    if (!pedidos.length) return '<p class="vazio">Nenhum pedido de acesso aguardando.</p>';
    return `<ul class="adm-lista">${pedidos.map((p) => `<li class="adm-pedido" data-pedido="${escapar(p.login)}">
        <div class="adm-pedido-quem">
            <b>${escapar(p.nome)}</b>
            <span class="texto-suave">${escapar(p.login)}</span>
            ${p.conferido_no_apontamentos
                ? '<span class="pilula" title="O usuário existe no cadastro do Apontamentos. Isso só quer dizer que o login existe, não que quem pediu é essa pessoa.">conferido no Apontamentos</span>'
                : '<span class="pilula pilula-aviso" title="Este usuário não foi achado no cadastro do Apontamentos: confira quem é antes de aprovar">não conferido</span>'}
            <span class="texto-suave">pedido em ${escapar(formatarDataHora(p.criado_em))}</span>
        </div>
        <div class="adm-pedido-acoes">
            ${htmlSeletorDeCargo(cargos, CARGO_PADRAO_DO_PEDIDO, `data-pedido-cargo="${escapar(p.login)}"`)}
            <button type="button" class="botao botao-pequeno" data-adm="aprovar" data-login="${escapar(p.login)}">Aprovar</button>
            <button type="button" class="botao botao-contorno botao-pequeno" data-adm="recusar" data-login="${escapar(p.login)}">Recusar</button>
        </div>
    </li>`).join("")}</ul>`;
}

const SITUACAO_DO_USUARIO = { aprovado: "Aprovado", aguardando: "Aguardando", recusado: "Recusado" };

/** Aba "Usuários": a tabela com cargo, situação e interruptor de ativo, a senha gerada e o formulário "Novo usuário". */
function htmlAbaUsuarios(usuarios, cargos) {
    const linhas = usuarios.map((u) => {
        const aprovado = u.situacao === "aprovado";
        return `<tr>
            <td>${escapar(u.nome)}</td>
            <td>${escapar(u.login)}</td>
            <td data-valor="${escapar(u.cargo || "")}">${u.situacao === "recusado"
                ? `<span class="adm-reaprovar">${htmlSeletorDeCargo(cargos, CARGO_PADRAO_DO_PEDIDO, `data-pedido-cargo="${escapar(u.login)}"`)}
                    <button type="button" class="botao botao-contorno botao-pequeno" data-adm="aprovar" data-login="${escapar(u.login)}">Aprovar novamente</button></span>`
                : htmlSeletorDeCargo(cargos, u.cargo, `data-usuario-cargo="${escapar(u.login)}" ${aprovado ? "" : "disabled"}`)}</td>
            <td>${escapar(SITUACAO_DO_USUARIO[u.situacao] || u.situacao)}${u.trocar_senha ? ' <span class="pilula pilula-aviso" title="Entra com a senha provisória e precisa trocá-la">senha provisória</span>' : ""}</td>
            <td data-valor="${u.ativo ? "1" : "0"}"><input type="checkbox" class="interruptor" role="switch" data-usuario-ativo="${escapar(u.login)}"
                ${u.ativo ? "checked" : ""} ${aprovado ? "" : "disabled"} aria-label="Ativo: ${escapar(u.nome)}"></td>
            <td data-sem-filtro>${aprovado ? `<button type="button" class="botao botao-contorno botao-pequeno" data-adm="senha" data-login="${escapar(u.login)}" data-nome="${escapar(u.nome)}">Redefinir senha</button>` : ""}</td>
        </tr>`;
    }).join("");
    return `${htmlSenhaGerada(senhaProvisoriaMostrada)}
        <div class="tabela-rolagem"><table class="tabela-compacta" data-tabela="usuarios">
            <thead><tr><th>Nome</th><th>Usuário</th><th>Cargo</th><th>Situação</th><th>Ativo</th><th data-sem-filtro>Senha</th></tr></thead>
            <tbody>${linhas}</tbody></table></div>
        ${htmlNovoUsuario(cargos)}`;
}

/** A senha provisória recém-gerada: aparece uma vez para o admin copiar (o sistema não a guarda em lugar nenhum). */
function htmlSenhaGerada(gerada) {
    if (!gerada) return '<div id="adm-senha-gerada" hidden></div>';
    return `<div id="adm-senha-gerada" class="adm-senha-gerada" role="status">
        <span>Senha provisória de <b>${escapar(gerada.nome)}</b>: <code>${escapar(gerada.senha)}</code></span>
        <button type="button" class="botao botao-contorno botao-pequeno" data-adm="copiar-senha" data-senha="${escapar(gerada.senha)}">Copiar</button>
        <span class="texto-suave">Aparece só agora. Na primeira entrada, a pessoa troca por uma senha própria.</span>
    </div>`;
}

function htmlNovoUsuario(cargos) {
    return `<form class="adm-novo" id="form-novo-usuario" novalidate>
        <h3>Novo usuário</h3>
        <div class="adm-novo-campos">
            <label class="campo"><span>Usuário do Windows</span>
                <input type="text" name="login" maxlength="60" autocomplete="off" autocapitalize="none" spellcheck="false" placeholder="nome ou usuário, ex.: ana.souza" data-adm-procurar></label>
            <label class="campo"><span>Nome</span><input type="text" name="nome" maxlength="80" autocomplete="off"></label>
            <label class="campo"><span>Cargo</span>${htmlSeletorDeCargo(cargos, CARGO_PADRAO_DO_PEDIDO, 'name="cargo"')}</label>
            <label class="campo"><span>Senha provisória</span>
                <span class="adm-senha-campo"><input type="text" name="senha" autocomplete="off" spellcheck="false">
                <button type="button" class="botao botao-contorno botao-pequeno" data-adm="gerar-senha">Gerar</button></span></label>
        </div>
        <ul class="adm-achados" id="adm-achados" hidden></ul>
        <p class="login-erro" id="adm-erro" role="alert" hidden></p>
        <div class="config-acoes"><button type="submit" class="botao">Criar usuário</button></div>
    </form>`;
}

/** Resultado da procura no cadastro do Apontamentos, abaixo do campo (clicar preenche usuário e nome). */
function htmlAchadosNoCadastro(pessoas) {
    return pessoas.map((p) => `<li><button type="button" class="botao-link" data-adm="escolher-pessoa" data-login="${escapar(p.login)}" data-nome="${escapar(p.nome)}">
        ${escapar(p.nome)} <span class="texto-suave">${escapar(p.login)}</span></button></li>`).join("");
}

/* ------------------------------------ ações ------------------------------------ */

/** Relê as duas listas e redesenha a aba aberta (e a contagem de pedidos no menu), sem recarregar a página. */
async function recarregarAbaAdmin() {
    const area = document.getElementById("aba-admin");
    if (!area) return;
    const aba = area.dataset.aba;
    try {
        const [lista, pedidos] = await Promise.all([Api.usuarios(), Api.pedidos()]);
        pedidosAguardando = pedidos.pedidos.length;
        desenharLateral();
        if (!document.getElementById("aba-admin")) return;
        area.innerHTML = aba === "pedidos" ? htmlAbaPedidos(pedidos.pedidos, lista.cargos) : htmlAbaUsuarios(lista.usuarios, lista.cargos);
        const contagem = document.getElementById("adm-contagem-pedidos");
        if (contagem) { contagem.textContent = pedidosAguardando || ""; contagem.hidden = !pedidosAguardando; }
    } catch (erro) {
        avisar(erro.message);
    }
}

async function executarAdm(botao) {
    const login = botao.dataset.login;
    const acao = botao.dataset.adm;
    try {
        if (acao === "aprovar") {
            const cargo = document.querySelector(`[data-pedido-cargo="${CSS.escape(login)}"]`)?.value;
            await Api.aprovarPedido(login, cargo);
            avisar(`Acesso de ${login} aprovado.`);
            return recarregarAbaAdmin();
        }
        if (acao === "recusar") {
            if (!window.confirm(`Recusar o pedido de acesso de ${login}?`)) return;
            await Api.recusarPedido(login);
            avisar(`Pedido de ${login} recusado.`);
            return recarregarAbaAdmin();
        }
        if (acao === "senha") {
            if (!window.confirm(`Redefinir a senha de ${botao.dataset.nome || login}? A senha atual deixa de valer e a pessoa terá de trocá-la ao entrar.`)) return;
            const senha = sugerirSenhaProvisoria();
            await Api.redefinirSenha(login, senha);
            mostrarSenhaProvisoria(botao.dataset.nome || login, senha);
            return recarregarAbaAdmin();
        }
        if (acao === "copiar-senha") return copiarComAviso(botao.dataset.senha, "Senha copiada");
        if (acao === "gerar-senha") {
            const campo = document.querySelector("#form-novo-usuario [name=senha]");
            campo.value = sugerirSenhaProvisoria();
            return;
        }
        if (acao === "escolher-pessoa") {
            const form = document.getElementById("form-novo-usuario");
            form.elements.login.value = login;
            form.elements.nome.value = botao.dataset.nome;
            document.getElementById("adm-achados").hidden = true;
        }
    } catch (erro) {
        avisar(erro.message);
        recarregarAbaAdmin();
    }
}

document.addEventListener("click", (evento) => {
    const botao = evento.target.closest?.("[data-adm]");
    if (botao) executarAdm(botao);
});

// Trocar o cargo ou ligar/desligar o acesso de um usuário: vale na hora; se o servidor recusar (ex.: o último
// administrador), a aba é relida e o controle volta ao que estava.
document.addEventListener("change", async (evento) => {
    const alvo = evento.target;
    if (!alvo.matches) return;
    const cargo = alvo.dataset.usuarioCargo;
    const ativo = alvo.dataset.usuarioAtivo;
    if (cargo === undefined && ativo === undefined) return;
    try {
        if (cargo !== undefined) {
            await Api.alterarUsuario(cargo, { cargo: alvo.value });
            avisar(`Cargo de ${cargo} alterado.`);
        } else {
            await Api.alterarUsuario(ativo, { ativo: alvo.checked });
            avisar(alvo.checked ? `${ativo} voltou a ter acesso.` : `${ativo} ficou sem acesso.`);
        }
    } catch (erro) {
        avisar(erro.message);
    }
    recarregarAbaAdmin();
});

// Novo usuário: enquanto digita, procura no cadastro do Apontamentos por nome ou usuário (depois de uma pausa na digitação).
let temporizadorCadastro;
let pedidoCadastro = 0;
document.addEventListener("input", (evento) => {
    const campo = evento.target;
    if (!campo.matches || !campo.matches("[data-adm-procurar]")) return;
    clearTimeout(temporizadorCadastro);
    const texto = campo.value.trim();
    const achados = document.getElementById("adm-achados");
    if (texto.length < 2) { achados.hidden = true; return; }
    const minha = ++pedidoCadastro;
    temporizadorCadastro = setTimeout(async () => {
        let resposta;
        try {
            resposta = await Api.procurarNoCadastro(texto);
        } catch { return; }   // sem cadastro: vale o usuário digitado
        if (minha !== pedidoCadastro || !document.getElementById("adm-achados")) return;
        achados.innerHTML = htmlAchadosNoCadastro(resposta.pessoas.slice(0, 8));
        achados.hidden = !resposta.pessoas.length;
    }, 250);
});

document.addEventListener("submit", async (evento) => {
    if (evento.target.id !== "form-novo-usuario") return;
    evento.preventDefault();
    const form = evento.target;
    const erro = document.getElementById("adm-erro");
    erro.hidden = true;
    const botao = form.querySelector('[type="submit"]');
    botao.disabled = true;
    try {
        const v = Object.fromEntries(new FormData(form));
        await Api.criarUsuario({ login: v.login, nome: v.nome || v.login, cargo: v.cargo, senha: v.senha });
        mostrarSenhaProvisoria(v.nome || v.login, v.senha);
        avisar(`Usuário ${v.login} criado.`);
        await recarregarAbaAdmin();
    } catch (falha) {
        erro.textContent = falha.message;
        erro.hidden = false;
    } finally {
        botao.disabled = false;
    }
});
