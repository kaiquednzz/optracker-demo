/*
 * views_regras.js - abas de regras de Configurações (Rankings, Telas, Performance, Paradas e Setup, OEE, Máquinas e
 * plantas, Sistema) e "Registro de alterações". O formulário é GERADO do catálogo do servidor (GET /api/regras): uma
 * regra nova no servidor aparece aqui sozinha. O servidor valida tudo de novo (tipo, faixa, lista, permissão do grupo);
 * aqui só há dicas, e o texto do erro do servidor sempre aparece no formulário.
 *
 * Estado: `regrasCatalogo` (o que o servidor mandou) e `regrasRascunho` (o que a pessoa mexeu e ainda não salvou, por
 * regra: valor de trabalho no formato de cada tipo). Os cliques usam data-regra-acao (não se misturam com data-acao do
 * app.js); o que vai ao servidor é só a diferença:
 *   número/texto/lista = o valor novo; mapa por diferenças = só as chaves mudadas ("" desliga um item do código,
 *   null volta o item ao código); mapa comum = o mapa inteiro; tabela = só as células mudadas ({linha: {campo: n}},
 *   null = a célula volta ao padrão).
 */

const REGRAS_MOTIVO_MINIMO = 5;      // o mesmo do servidor (regras.MOTIVO_MINIMO); o servidor confere de novo
const REGRAS_NOMES_DAS_ABAS = { maquinas: "Máquinas e plantas" };
const REGRAS_EFEITOS = {
    live: ["vale na hora", "regra-efeito-live"],
    recompute: ["recalcula em segundos", "regra-efeito-recalcula"],
    proxima_carga: ["vale na próxima atualização dos dados", "regra-efeito-carga"],
};
const REGRAS_AVISO_AO_SALVAR = {
    live: "Salvo. Vale na hora.",
    recompute: "Salvo e recalculado.",
    proxima_carga: "Salvo. Vale na próxima atualização dos dados.",
};
const REGRAS_COM_AVISO = ["sistema.meses_de_historico"];   // a ajuda vira aviso visível (memória)
const REGRAS_ESPERA_DA_PREVIA_MS = 500;
const REGRAS_LINHAS_SEM_FILTRO = 12;

let regrasCatalogo = null;           // { grupos: [...] } de /api/regras
let regrasRascunho = {};             // id -> { base, trabalho }
let regrasEventosLidos = [];         // /api/regras/historico
let regrasAbaAtual = "";
let regrasSalvandoAgora = false;
let regrasDialogoAcao = null;        // o que o botão do diálogo faz
let pedidoDePreviaRegras = 0;
let temporizadorDaPreviaRegras = null;
let regrasRodadaDoRecalculo = 0;

/* ------------------------------------ catálogo ------------------------------------ */

function regraPorId(id) {
    for (const grupo of regrasCatalogo?.grupos || []) {
        const achada = grupo.regras.find((r) => r.id === id);
        if (achada) return achada;
    }
    return null;
}

function regrasGrupoPorId(id) {
    return (regrasCatalogo?.grupos || []).find((g) => g.id === id) || null;
}

function regrasNomeDaAba(grupo) {
    return REGRAS_NOMES_DAS_ABAS[grupo.id] || grupo.nome;
}

function regrasTemOwn(objeto, chave) {
    return Object.prototype.hasOwnProperty.call(objeto || {}, chave);
}

/* ------------------------------------ valores ------------------------------------ */

/** "12,5" / "12.5" -> 12.5; o que não é número volta como texto (o servidor explica o erro). */
function regraNumeroDoTexto(texto) {
    const limpo = String(texto).trim().replace(",", ".");
    const n = Number(limpo);
    return limpo !== "" && Number.isFinite(n) ? n : String(texto);
}

function regraNumeroTexto(n) {
    if (n === null || n === undefined || n === "" || !Number.isFinite(Number(n))) return "-";
    return Number(n).toLocaleString("pt-BR", { maximumFractionDigits: 6 });
}

function regraIguais(a, b) {
    if (typeof a === "number" && typeof b === "number") return Math.abs(a - b) < 1e-9;
    return JSON.stringify(a) === JSON.stringify(b);
}

/** O valor em texto, para o diálogo e o registro: número com vírgula, lista com vírgulas, mapa em "chave: valor". */
function regraTextoDoValor(v) {
    if (v === null || v === undefined) return "-";
    if (typeof v === "number") return regraNumeroTexto(v);
    if (typeof v === "string") return v === "" ? "(vazio)" : v;
    if (Array.isArray(v)) return v.length ? v.join(", ") : "(vazia)";
    const pares = Object.entries(v).map(([k, x]) => `${k}: ${regraTextoDoValor(x)}`);
    return pares.length ? pares.join("; ") : "(vazio)";
}

function regraComUnidade(r, v) {
    const texto = regraTextoDoValor(v);
    return r.unidade && typeof v === "number" ? `${texto} ${r.unidade}` : texto;
}

function regraDiaMes(iso) {
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? "" : d.toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" });
}

/* ------------------------------------ rascunho ------------------------------------ */

function regrasLinhasDoMapa(r) {
    const linhas = Object.entries(r.valor || {}).map(([chave, valor]) => (
        { chave, valor, codigo: regrasTemOwn(r.padrao, chave), desligado: false, novo: false }));
    if (r.por_diferencas) {   // itens do código que estão desligados: continuam na lista, para poder restaurar
        Object.entries(r.padrao || {}).forEach(([chave, valor]) => {
            if (!regrasTemOwn(r.valor, chave)) linhas.push({ chave, valor, codigo: true, desligado: true, novo: false });
        });
    }
    return linhas;
}

function regraCopiaInicial(r) {
    switch (r.tipo) {
        case "int": case "float": case "percent": case "texto":
            return r.valor;
        case "lista":
            return [...(r.valor || [])];
        case "mapa":
            return regrasLinhasDoMapa(r);
        case "tabela":
            return {};
        default:
            return r.valor;
    }
}

/** O valor de trabalho da regra. Se o valor salvo mudou desde que a pessoa começou (outra pessoa salvou), recomeça. */
function regraTrabalho(r) {
    const base = JSON.stringify(r.valor);
    const guardado = regrasRascunho[r.id];
    if (!guardado || guardado.base !== base) regrasRascunho[r.id] = { base, trabalho: regraCopiaInicial(r) };
    return regrasRascunho[r.id].trabalho;
}

function regraGuardarTrabalho(r, trabalho) {
    regrasRascunho[r.id] = { base: JSON.stringify(r.valor), trabalho };
}

function regraMudancaDoMapa(r, linhas) {
    if (r.por_diferencas) {
        const saida = {};
        const vistos = new Set();
        linhas.forEach((l) => {
            const chave = l.chave.trim();
            if (!chave) return;
            vistos.add(chave);
            const noPadrao = regrasTemOwn(r.padrao, chave);
            const desejado = l.desligado ? undefined : l.valor;
            const hoje = regrasTemOwn(r.valor, chave) ? r.valor[chave] : undefined;
            if (desejado === hoje) return;
            if (desejado === undefined) saida[chave] = noPadrao ? "" : null;
            else if (noPadrao && desejado === r.padrao[chave]) saida[chave] = null;
            else saida[chave] = desejado;
        });
        Object.keys(r.valor || {}).forEach((chave) => {   // linha acrescentada e depois tirada
            if (!vistos.has(chave)) saida[chave] = regrasTemOwn(r.padrao, chave) ? "" : null;
        });
        return Object.keys(saida).length ? saida : undefined;
    }
    const proposto = {};
    linhas.forEach((l) => { if (l.chave.trim()) proposto[l.chave.trim()] = l.valor; });
    const ordenado = (o) => JSON.stringify(Object.entries(o).sort(([a], [b]) => (a < b ? -1 : 1)));
    return ordenado(proposto) === ordenado(r.valor || {}) ? undefined : proposto;
}

/** O que a célula vale agora no rascunho (nada digitado = o valor salvo; null = o padrão do código). */
function regraCelulaEfetiva(r, trabalho, linha, campo) {
    const c = trabalho[linha] ? trabalho[linha][campo] : undefined;
    if (c === undefined) return (r.valor[linha] || {})[campo];
    if (c === null) return (r.padrao[linha] || {})[campo];
    return c;
}

function regraMudancaDaTabela(r, trabalho) {
    const saida = {};
    Object.entries(trabalho).forEach(([linha, celulas]) => {
        Object.entries(celulas).forEach(([campo, c]) => {
            const hoje = (r.valor[linha] || {})[campo];
            const padrao = (r.padrao[linha] || {})[campo];
            if (c === null ? regraIguais(hoje, padrao) : regraIguais(c, hoje)) return;
            if (!saida[linha]) saida[linha] = {};
            saida[linha][campo] = c;
        });
    });
    return Object.keys(saida).length ? saida : undefined;
}

/** O que enviar para esta regra, ou undefined se não mudou. */
function regraMudancaDe(r) {
    const t = regraTrabalho(r);
    switch (r.tipo) {
        case "int": case "float": case "percent":
            return regraIguais(t, r.valor) ? undefined : t;
        case "texto":
            return t === r.valor ? undefined : t;
        case "lista":
            return regraIguais(t, r.valor) ? undefined : t;
        case "mapa":
            return regraMudancaDoMapa(r, t);
        case "tabela":
            return regraMudancaDaTabela(r, t);
        default:
            return undefined;
    }
}

function regrasMudancasDoGrupo(grupo) {
    const mudancas = {};
    grupo.regras.forEach((r) => {
        const m = regraMudancaDe(r);
        if (m !== undefined) mudancas[r.id] = m;
    });
    return mudancas;
}

/** Dica local que poupa uma ida ao servidor só no caso em que o valor vazio significaria outra coisa ("" desliga). */
function regrasErroLocal(grupo, mudancas) {
    for (const id of Object.keys(mudancas)) {
        const r = regraPorId(id);
        if (r.tipo !== "mapa") continue;
        const sem = regraTrabalho(r).find((l) => !l.desligado && l.chave.trim() && String(l.valor).trim() === "");
        if (sem) return `${r.rotulo}: preencha o valor de "${sem.chave.trim()}".`;
    }
    return "";
}

/** As linhas "antes -> depois" do diálogo de confirmação, uma por item que mudou. */
function regrasLinhasDeMudanca(grupo, mudancas) {
    const linhas = [];
    Object.entries(mudancas).forEach(([id, m]) => {
        const r = regraPorId(id);
        if (r.tipo === "tabela") {
            Object.entries(m).forEach(([linha, celulas]) => Object.entries(celulas).forEach(([campo, v]) => {
                const rotuloDoCampo = r.campos && r.campos[campo] ? r.campos[campo].rotulo : campo;
                const depois = v === null ? `padrão (${regraTextoDoValor((r.padrao[linha] || {})[campo])})` : regraTextoDoValor(v);
                linhas.push({ rotulo: `${r.rotulo} · ${linha} · ${rotuloDoCampo}`, antes: regraTextoDoValor((r.valor[linha] || {})[campo]), depois });
            }));
        } else if (r.tipo === "mapa") {
            const chaves = r.por_diferencas ? Object.keys(m)
                : [...new Set([...Object.keys(r.valor || {}), ...Object.keys(m)])].filter((k) => !regraIguais((r.valor || {})[k], m[k]));
            chaves.forEach((chave) => {
                const antes = regrasTemOwn(r.valor, chave) ? regraTextoDoValor(r.valor[chave]) : "(sem o item)";
                let depois;
                if (r.por_diferencas) {
                    const v = m[chave];
                    depois = v === "" ? "(desligado)" : v === null
                        ? (regrasTemOwn(r.padrao, chave) ? `padrão (${regraTextoDoValor(r.padrao[chave])})` : "(tirado)")
                        : regraTextoDoValor(v);
                } else {
                    depois = regrasTemOwn(m, chave) ? regraTextoDoValor(m[chave]) : "(tirado)";
                }
                linhas.push({ rotulo: `${r.rotulo} · ${chave}`, antes, depois });
            });
        } else {
            linhas.push({ rotulo: r.rotulo, antes: regraComUnidade(r, r.valor), depois: regraComUnidade(r, m) });
        }
    });
    return linhas;
}

/* ------------------------------------ desenho: uma regra ------------------------------------ */

function htmlEditorDeNumero(r, t) {
    const fora = typeof t === "number" && ((r.minimo !== null && t < r.minimo) || (r.maximo !== null && t > r.maximo));
    return `<span class="campo-com-sufixo"><input type="number" step="any" inputmode="decimal" class="regra-entrada ${fora ? "regra-fora" : ""}"
        data-regra-campo="${escapar(r.id)}" value="${escapar(t)}" ${r.minimo !== null ? `min="${r.minimo}"` : ""} ${r.maximo !== null ? `max="${r.maximo}"` : ""}
        aria-label="${escapar(r.rotulo)}">${r.unidade ? `<span>${escapar(r.unidade)}</span>` : ""}</span>`;
}

function htmlEditorDeTexto(r, t) {
    if (r.opcoes) {
        return `<select class="regra-entrada" data-regra-campo="${escapar(r.id)}" aria-label="${escapar(r.rotulo)}">
            ${r.opcoes.map((o) => `<option value="${escapar(o)}" ${o === t ? "selected" : ""}>${escapar(o)}</option>`).join("")}</select>`;
    }
    return `<input type="text" class="regra-entrada" maxlength="80" autocomplete="off" data-regra-campo="${escapar(r.id)}"
        value="${escapar(t)}" aria-label="${escapar(r.rotulo)}">`;
}

function htmlEditorDeLista(r, t) {
    const chips = t.map((item, i) => `<span class="chip regra-chip">${escapar(item)}
        <button type="button" class="regra-chip-tirar" data-regra-acao="tirar-item" data-regra="${escapar(r.id)}" data-i="${i}"
        aria-label="Tirar ${escapar(item)}">×</button></span>`).join("");
    const livres = r.opcoes ? r.opcoes.filter((o) => !t.includes(o)) : null;
    const entrada = livres
        ? `<select data-regra-novo-item="${escapar(r.id)}" aria-label="Acrescentar a ${escapar(r.rotulo)}">${livres.map((o) => `<option>${escapar(o)}</option>`).join("")}</select>`
        : `<input type="${r.unidade === "h" ? "number" : "text"}" ${r.unidade === "h" ? 'min="0" max="23" step="1"' : 'maxlength="80"'} autocomplete="off"
            data-regra-novo-item="${escapar(r.id)}" placeholder="Acrescentar" aria-label="Acrescentar a ${escapar(r.rotulo)}">`;
    return `<div class="regra-lista-itens">
        <span class="regra-chips">${chips || '<span class="texto-suave">Nenhum item.</span>'}</span>
        <span class="regra-adicionar">${entrada}
        <button type="button" class="botao botao-contorno botao-pequeno" data-regra-acao="adicionar-item" data-regra="${escapar(r.id)}"
        ${t.length >= (r.max_itens || 50) ? "disabled" : ""}>Adicionar</button></span></div>`;
}

function htmlFiltroDeTabela(id) {
    return `<input type="search" class="regra-filtro" data-regra-filtro-tabela="${escapar(id)}" placeholder="Filtrar" autocomplete="off" aria-label="Filtrar linhas">`;
}

function htmlEditorDeMapa(r, linhas) {
    const corpo = linhas.map((l, i) => {
        const chave = l.codigo
            ? `<b>${escapar(l.chave)}</b> <span class="pilula">do código</span>`
            : `<input type="text" class="regra-entrada" maxlength="80" autocomplete="off" data-regra-linha-chave="${escapar(r.id)}" data-i="${i}"
                value="${escapar(l.chave)}" aria-label="Nome" placeholder="Nome"> <span class="pilula pilula-aviso">acrescentado</span>`;
        const valor = r.opcoes
            ? `<select class="regra-entrada" data-regra-linha-valor="${escapar(r.id)}" data-i="${i}" ${l.desligado ? "disabled" : ""} aria-label="Valor de ${escapar(l.chave)}">
                ${r.opcoes.map((o) => `<option value="${escapar(o)}" ${o === l.valor ? "selected" : ""}>${escapar(o)}</option>`).join("")}</select>`
            : `<input type="text" class="regra-entrada" maxlength="80" autocomplete="off" data-regra-linha-valor="${escapar(r.id)}" data-i="${i}"
                value="${escapar(l.valor)}" ${l.desligado ? "disabled" : ""} aria-label="Valor de ${escapar(l.chave)}">`;
        const mudouDoCodigo = l.codigo && (l.desligado || l.valor !== r.padrao[l.chave]);
        const botoes = [];
        if (l.codigo && r.por_diferencas && !l.desligado) botoes.push(["desligar-linha", "Desligar"]);
        if (mudouDoCodigo || (l.codigo && !regrasTemOwn(r.valor, l.chave))) botoes.push(["restaurar-linha", "Restaurar"]);
        if (!l.codigo || !r.por_diferencas) botoes.push(["tirar-linha", "Tirar"]);
        return `<tr class="${l.desligado ? "regra-linha-desligada" : ""} ${l.novo ? "regra-linha-nova" : ""}" ${l.novo ? "" : `data-filtro="${escapar(l.chave.toLowerCase())}"`}>
            <td class="regra-nome" data-rotulo="Nome">${chave}</td><td data-rotulo="Valor">${valor}</td>
            <td class="regra-linha-acoes" data-rotulo="">${botoes.map(([acao, nome]) => `<button type="button" class="botao botao-contorno botao-pequeno" data-regra-acao="${acao}"
                data-regra="${escapar(r.id)}" data-i="${i}">${nome}</button>`).join("")}</td></tr>`;
    }).join("");
    return `<div class="regra-mapa">
        <div class="regra-ferramentas">${linhas.length > REGRAS_LINHAS_SEM_FILTRO ? htmlFiltroDeTabela(r.id) : ""}
            <button type="button" class="botao botao-contorno botao-pequeno" data-regra-acao="adicionar-linha" data-regra="${escapar(r.id)}"
            ${linhas.length >= (r.max_itens || 50) ? "disabled" : ""}>Adicionar</button></div>
        <div class="regra-tabela-rolagem" tabindex="0" role="region" aria-label="Tabela rolável"><table class="tabela-edicao tabela-mapa" data-regra-tabela="${escapar(r.id)}">
            <colgroup><col class="col-nome"><col class="col-valor"><col class="col-acoes"></colgroup>
            <thead><tr><th>Nome</th><th>Valor</th><th><span class="so-leitor-de-tela">Ações</span></th></tr></thead><tbody>${corpo}</tbody></table></div></div>`;
}

function htmlCelulaDaTabela(r, t, linha, campo, spec) {
    const rotuloDoCampo = escapar(spec.rotulo);
    if (!regrasTemOwn(r.valor[linha], campo)) return `<td class="regra-celula regra-celula-vazia" data-rotulo="${rotuloDoCampo}" title="Esta linha não tem este campo">-</td>`;
    const efetiva = regraCelulaEfetiva(r, t, linha, campo);
    const padrao = (r.padrao[linha] || {})[campo];
    const mudou = !regraIguais(efetiva, padrao);
    const faixa = `${spec.exclusivo ? "maior que" : "de"} ${regraNumeroTexto(spec.minimo)} até ${regraNumeroTexto(spec.maximo)}`;
    return `<td class="regra-celula ${mudou ? "regra-celula-mudou" : ""}" data-rotulo="${rotuloDoCampo}"><span class="regra-celula-corpo">
        <input type="text" inputmode="decimal" autocomplete="off" class="regra-celula-entrada" data-regra-celula="${escapar(r.id)}"
            data-linha="${escapar(linha)}" data-campo="${escapar(campo)}" value="${escapar(String(efetiva).replace(".", ","))}"
            title="Padrão: ${escapar(regraTextoDoValor(padrao))} (${escapar(faixa)})" aria-label="${escapar(`${linha} · ${spec.rotulo}`)}">
        <button type="button" class="regra-celula-reset" data-regra-acao="celula-padrao" data-regra="${escapar(r.id)}" data-linha="${escapar(linha)}"
            data-campo="${escapar(campo)}" title="Voltar esta célula ao padrão (${escapar(regraTextoDoValor(padrao))})" aria-label="Voltar ao padrão: ${escapar(`${linha} · ${spec.rotulo}`)}">↺</button></span></td>`;
}

/** Títulos curtos (sem quebrar palavra); o nome inteiro fica no title da coluna e no aria-label de cada campo. */
const REGRAS_ROTULOS_CURTOS = { "Disponibilidade": "Disp.", "Disponibilidade (limite)": "Disp. (lim.)", "Meta gerencial": "Meta ger.",
    "Performance": "Perf.", "Performance (limite)": "Perf. (lim.)", "Qualidade": "Qual.", "Qualidade (limite)": "Qual. (lim.)", "OEE (limite)": "OEE (lim.)" };
function regrasRotuloCurto(rotulo) { return REGRAS_ROTULOS_CURTOS[rotulo] || rotulo; }

function htmlEditorDeTabela(r, t) {
    const campos = Object.entries(r.campos || {});
    const linhas = Object.keys(r.valor || {});
    return `<div class="regra-mapa">
        <div class="regra-ferramentas">${htmlFiltroDeTabela(r.id)}</div>
        <div class="regra-tabela-rolagem" tabindex="0" role="region" aria-label="Tabela rolável"><table class="tabela-edicao tabela-valores" data-regra-tabela="${escapar(r.id)}">
            <colgroup><col class="col-nome">${campos.map(() => "<col>").join("")}</colgroup>
            <thead><tr><th>Máquina ou setor</th>${campos.map(([, spec]) => `<th class="numero" title="${escapar(spec.rotulo)}">${escapar(regrasRotuloCurto(spec.rotulo))}</th>`).join("")}</tr></thead>
            <tbody>${linhas.map((linha) => `<tr data-filtro="${escapar(linha.toLowerCase())}"><th scope="row">${escapar(linha)}</th>
                ${campos.map(([campo, spec]) => htmlCelulaDaTabela(r, t, linha, campo, spec)).join("")}</tr>`).join("")}</tbody></table></div></div>`;
}

/** O editor certo para o tipo da regra (todo tipo do servidor tem um ramo aqui; o teste confere). */
function htmlEditorDaRegra(r) {
    const t = regraTrabalho(r);
    switch (r.tipo) {
        case "int": case "float": case "percent":
            return htmlEditorDeNumero(r, t);
        case "texto":
            return htmlEditorDeTexto(r, t);
        case "lista":
            return htmlEditorDeLista(r, t);
        case "mapa":
            return htmlEditorDeMapa(r, t);
        case "tabela":
            return htmlEditorDeTabela(r, t);
        default:
            return `<span class="texto-suave">Tipo de regra sem editor (${escapar(r.tipo)}).</span>`;
    }
}

function regraTextoDoPadrao(r) {
    if (r.tipo === "mapa" || r.tipo === "tabela") return null;
    return regraComUnidade(r, r.padrao);
}

function htmlRodapeDaRegra(r) {
    const partes = [];
    const padrao = regraTextoDoPadrao(r);
    if (padrao !== null) partes.push(`Padrão: ${escapar(padrao.length > 140 ? `${padrao.slice(0, 140)}…` : padrao)}`);
    if (["int", "float", "percent"].includes(r.tipo) && r.minimo !== null && r.maximo !== null) {
        partes.push(`de ${regraNumeroTexto(r.minimo)} a ${regraNumeroTexto(r.maximo)}`);
    }
    if (r.alterado && r.alterado_por) {
        const dia = r.alterado_em ? regraDiaMes(r.alterado_em) : "";
        partes.push(`<span class="regra-autoria" tabindex="0" title="${escapar(r.motivo ? `Motivo: ${r.motivo}` : "Sem motivo registrado")}">alterado por ${escapar(r.alterado_por)}${dia ? ` em ${dia}` : ""}</span>`);
    }
    return partes.join(" · ");
}

function htmlBlocoDeRegra(r) {
    const [textoDoEfeito, classeDoEfeito] = REGRAS_EFEITOS[r.efeito] || ["", ""];
    const comAviso = REGRAS_COM_AVISO.includes(r.id);
    const mudou = regraMudancaDe(r) !== undefined;
    const larga = ["lista", "mapa", "tabela"].includes(r.tipo);   // o editor ocupa a largura toda, embaixo
    // Uma grade só em toda regra: rótulo e selos | editor | padrão e ações (regras.css; empilha em área estreita).
    return `<div class="regra ${larga ? "regra-larga" : ""} ${mudou ? "regra-mudou" : ""}" data-regra="${escapar(r.id)}">
        <div class="regra-info">
            <div class="regra-cabeca"><b class="regra-rotulo">${escapar(r.rotulo)}</b>${r.ajuda && !comAviso ? htmlAjuda(r.ajuda) : ""}</div>
            <div class="regra-selos">
                <span class="pilula regra-efeito ${classeDoEfeito}">${textoDoEfeito}</span>
                ${r.vem_do_ambiente ? '<span class="pilula pilula-aviso" title="O padrão deste valor vem de uma variável do servidor (OPTRACKER_*). Mudar aqui vale por cima dela.">vem do ambiente</span>' : ""}
                <span class="pilula regra-nao-salva" ${mudou ? "" : "hidden"}>não salvo</span>
            </div>
            ${comAviso && r.ajuda ? `<p class="regras-aviso" role="note"><b>Atenção:</b> ${escapar(r.ajuda)}</p>` : ""}
        </div>
        <div class="regra-editor">${htmlEditorDaRegra(r)}</div>
        <div class="regra-lateral">
            <div class="regra-pe texto-suave">${htmlRodapeDaRegra(r)}</div>
            <div class="regra-acoes">
                <button type="button" class="botao-link" data-regra-acao="voltar-padrao" data-regra="${escapar(r.id)}" ${r.alterado ? "" : "disabled"}>Voltar ao padrão</button>
                <button type="button" class="botao-link" data-regra-acao="voltar-anterior" data-regra="${escapar(r.id)}" ${r.tem_anterior ? "" : "disabled"}>Voltar ao anterior</button>
            </div>
        </div>
    </div>`;
}

/* ------------------------------------ desenho: uma aba ------------------------------------ */

function htmlAbaRegras(grupo) {
    const previa = grupo.id === "performance" ? '<div id="regras-previa" class="regras-previa" role="status" aria-live="polite" hidden></div>' : "";
    return `<div class="regras-grupo" data-regras-grupo="${escapar(grupo.id)}">
        <div class="regras-lista">${grupo.regras.map(htmlBlocoDeRegra).join("")}</div>
        ${previa}
        <div class="regras-rodape">
            <label class="campo regras-motivo"><span>Motivo da alteração</span>
                <input type="text" data-regras-motivo maxlength="300" autocomplete="off" placeholder="Motivo da alteração (fica no registro)"></label>
            <p class="login-erro" data-regras-erro role="alert" hidden></p>
            <div class="config-acoes">
                <button type="button" class="botao" data-regra-acao="salvar" disabled>Salvar alterações</button>
                <button type="button" class="botao botao-contorno" data-regra-acao="descartar" disabled>Descartar</button>
                <button type="button" class="botao botao-contorno" data-regra-acao="padrao-grupo" ${grupo.regras.some((r) => r.alterado) ? "" : "disabled"}>Voltar tudo ao padrão</button>
                <span class="pilula regras-recalculando" id="regras-recalculando" role="status" hidden>recalculando…</span>
            </div>
        </div>
    </div>`;
}

function regrasGrupoAberto() {
    const caixa = document.querySelector("[data-regras-grupo]");
    return caixa ? regrasGrupoPorId(caixa.dataset.regrasGrupo) : null;
}

/** Liga/desliga "Salvar" e "Descartar" conforme há mudanças no rascunho (e conta quantas regras mudaram). */
function regrasAtualizarRodape() {
    const grupo = regrasGrupoAberto();
    if (!grupo) return;
    const quantas = Object.keys(regrasMudancasDoGrupo(grupo)).length;
    const salvar = document.querySelector('[data-regra-acao="salvar"]');
    const descartar = document.querySelector('[data-regra-acao="descartar"]');
    if (salvar) {
        salvar.disabled = !quantas || regrasSalvandoAgora;
        salvar.textContent = quantas ? `Salvar alterações (${quantas})` : "Salvar alterações";
    }
    if (descartar) descartar.disabled = !quantas;
}

/** Marca o bloco da regra como "não salvo" (ou não) sem redesenhar, e a faixa fora do permitido. */
function regrasAtualizarMarcas(id) {
    const r = regraPorId(id);
    const bloco = document.querySelector(`.regra[data-regra="${CSS.escape(id)}"]`);
    if (!r || !bloco) return;
    const mudou = regraMudancaDe(r) !== undefined;
    bloco.classList.toggle("regra-mudou", mudou);
    const marca = bloco.querySelector(".regra-nao-salva");
    if (marca) marca.hidden = !mudou;
    regrasAtualizarRodape();
}

function regrasRedesenharBloco(id, focar = "") {
    const r = regraPorId(id);
    const bloco = document.querySelector(`.regra[data-regra="${CSS.escape(id)}"]`);
    if (!r || !bloco) return;
    bloco.outerHTML = htmlBlocoDeRegra(r);
    if (focar) document.querySelector(`.regra[data-regra="${CSS.escape(id)}"] ${focar}`)?.focus();
    regrasAtualizarRodape();
}

function regrasRedesenharAba() {
    const area = document.getElementById("regras-area");
    const grupo = regrasGrupoPorId(regrasAbaAtual);
    if (!area || !grupo) return;
    area.innerHTML = htmlAbaRegras(grupo);
    regrasDepoisDeDesenhar();
}

/** As abas rolam de lado quando não cabem: as bordas esmaecem (classes rola-esquerda/rola-direita) onde há mais. */
function regrasAtualizarBordasDasAbas() {
    const trilho = document.querySelector(".abas-config");
    if (!trilho) return;
    trilho.classList.toggle("rola-esquerda", trilho.scrollLeft > 2);
    trilho.classList.toggle("rola-direita", trilho.scrollLeft + trilho.clientWidth < trilho.scrollWidth - 2);
}

/** Deixa a aba ativa inteira à vista (só rola o trilho, nunca a página) e liga o esmaecer das bordas. */
function regrasPrepararAbas() {
    const trilho = document.querySelector(".abas-config");
    const ativa = trilho ? trilho.querySelector(".segmento.ativo") : null;
    if (ativa) trilho.scrollLeft = Math.max(0, ativa.offsetLeft - (trilho.clientWidth - ativa.offsetWidth) / 2);
    regrasAtualizarBordasDasAbas();
}

/** Chamada pelo app.js depois que a tela de Configurações entra na página. */
function regrasDepoisDeDesenhar() {
    regrasPrepararAbas();
    regrasAtualizarRodape();
    if (regrasAbaAtual === "performance") regrasAgendarPrevia();
}

function regrasMostrarErro(texto) {
    const caixa = document.querySelector("[data-regras-erro]");
    if (!caixa) return;
    caixa.textContent = texto || "";
    caixa.hidden = !texto;
}

/* ------------------------------------ prévia da Performance ------------------------------------ */

function regrasPorcentoDaPrevia(v) {
    return v === null || v === undefined ? "-" : `${Number(v).toLocaleString("pt-BR", { minimumFractionDigits: 1, maximumFractionDigits: 1 })}%`;
}

function htmlPreviaDePerformance(p) {
    if (p.indisponivel) return `<span class="texto-suave">${escapar(p.indisponivel)}</span>`;
    const pontos = p.diferenca && p.diferenca.performance !== null && p.diferenca.performance !== undefined
        ? ` (${p.diferenca.performance > 0 ? "+" : ""}${Number(p.diferenca.performance).toLocaleString("pt-BR", { maximumFractionDigits: 1 })} pontos)` : "";
    const fora = p.diferenca ? p.diferenca.fora_da_conta : 0;
    const setores = (p.por_setor || []).map((s) => `<tr><th scope="row">${escapar(s.setor)}</th>
        <td class="numero">${regrasPorcentoDaPrevia(s.atual)}</td><td class="numero">${regrasPorcentoDaPrevia(s.novo)}</td></tr>`).join("");
    return `<p class="regras-previa-frase">Fábrica nos últimos 30 dias: <b>${regrasPorcentoDaPrevia(p.atual.performance)}</b> hoje →
        <b>${regrasPorcentoDaPrevia(p.novo.performance)}</b> com isto${pontos}${fora ? ` · ${fora > 0 ? "+" : ""}${fora} OP × máquina fora da conta` : ""}</p>
        ${setores ? `<table class="tabela-previa"><colgroup><col class="col-nome"><col><col></colgroup>
        <thead><tr><th>Setor</th><th class="numero">Hoje</th><th class="numero">Com isto</th></tr></thead>
        <tbody>${setores}</tbody></table>` : ""}`;
}

function regrasAgendarPrevia() {
    clearTimeout(temporizadorDaPreviaRegras);
    temporizadorDaPreviaRegras = setTimeout(regrasAtualizarPrevia, REGRAS_ESPERA_DA_PREVIA_MS);
}

async function regrasAtualizarPrevia() {
    const area = document.getElementById("regras-previa");
    const grupo = regrasGrupoPorId("performance");
    if (!area || !grupo) return;
    const params = {};
    grupo.regras.filter((r) => r.efeito === "recompute").forEach((r) => {
        const m = regraMudancaDe(r);
        if (m !== undefined) params[r.id.split(".")[1]] = m;
    });
    const minha = ++pedidoDePreviaRegras;
    if (!Object.keys(params).length) {
        area.hidden = true;
        area.innerHTML = "";
        return;
    }
    area.hidden = false;
    area.classList.remove("regras-previa-erro");
    if (!area.innerHTML) area.innerHTML = '<span class="texto-suave">Calculando a prévia…</span>';
    let resposta;
    try {
        resposta = await Api.previaPerformance(params);
    } catch (erro) {
        if (minha !== pedidoDePreviaRegras || !document.getElementById("regras-previa")) return;
        area.classList.add("regras-previa-erro");
        area.textContent = erro.message;
        return;
    }
    if (minha !== pedidoDePreviaRegras || !document.getElementById("regras-previa")) return;
    area.innerHTML = htmlPreviaDePerformance(resposta);
}

/* ------------------------------------ diálogo de confirmação ------------------------------------ */

/**
 * Abre o diálogo com a lista "antes → depois". `aoConfirmar(motivo)` roda ao confirmar; se levantar erro, o texto aparece
 * dentro do diálogo e ele continua aberto. Com `pedirMotivo`, o diálogo traz o campo do motivo (mínimo de caracteres).
 */
function regrasAbrirDialogo({ titulo, linhas, pedirMotivo = false, rotuloOk = "Confirmar", aoConfirmar }) {
    const dialogo = document.getElementById("dialogo-regras");
    if (!dialogo) return;
    const lista = linhas.map((l) => `<li><b>${escapar(l.rotulo)}</b>
        <span class="regras-antes">${escapar(l.antes)}</span><span aria-hidden="true"> → </span><span class="regras-depois">${escapar(l.depois)}</span></li>`).join("");
    dialogo.innerHTML = `<div class="dialogo-conteudo regras-dialogo">
        <h2>${escapar(titulo)}</h2>
        <ul class="regras-mudancas">${lista}</ul>
        ${pedirMotivo ? `<label class="campo"><span>Motivo (pelo menos ${REGRAS_MOTIVO_MINIMO} caracteres)</span>
            <input type="text" data-regras-dialogo-motivo maxlength="300" autocomplete="off"></label>` : ""}
        <p class="login-erro" data-regras-dialogo-erro role="alert" hidden></p>
        <div class="config-acoes">
            <button type="button" class="botao botao-contorno" data-regra-acao="dialogo-cancelar">Cancelar</button>
            <button type="button" class="botao" data-regra-acao="dialogo-ok">${escapar(rotuloOk)}</button>
        </div></div>`;
    regrasDialogoAcao = async (botao) => {
        const campo = dialogo.querySelector("[data-regras-dialogo-motivo]");
        const erro = dialogo.querySelector("[data-regras-dialogo-erro]");
        const motivo = campo ? campo.value.trim() : "";
        erro.hidden = true;
        if (campo && motivo.length < REGRAS_MOTIVO_MINIMO) {
            erro.textContent = `Explique o motivo da alteração (pelo menos ${REGRAS_MOTIVO_MINIMO} caracteres).`;
            erro.hidden = false;
            campo.focus();
            return;
        }
        botao.disabled = true;
        try {
            await aoConfirmar(motivo);
        } catch (falha) {
            erro.textContent = falha.message;
            erro.hidden = false;
            botao.disabled = false;
        }
    };
    dialogo.showModal();
    dialogo.querySelector("[data-regras-dialogo-motivo]")?.focus();
}

function regrasFecharDialogo() {
    regrasDialogoAcao = null;
    const dialogo = document.getElementById("dialogo-regras");
    if (dialogo && dialogo.open) dialogo.close();
}

/* ------------------------------------ salvar e voltar ------------------------------------ */

/** Enquanto o servidor refaz as telas (recalcula), mostra "recalculando…" olhando /api/status; para quando termina. */
async function regrasVigiarRecalculo() {
    const rodada = ++regrasRodadaDoRecalculo;
    for (let i = 0; i < 150; i++) {
        let status;
        try {
            status = await Api.status();
        } catch {
            break;
        }
        if (rodada !== regrasRodadaDoRecalculo) return;
        const indicador = document.getElementById("regras-recalculando");
        if (indicador) indicador.hidden = !status.recalculando;
        if (!regrasSalvandoAgora && !status.recalculando) break;
        await new Promise((pronto) => setTimeout(pronto, 700));
        if (rodada !== regrasRodadaDoRecalculo) return;
    }
    const indicador = document.getElementById("regras-recalculando");
    if (indicador) indicador.hidden = true;
}

/** Os dados do servidor mudaram por causa da regra: o rodapé e a tela do Agora na fábrica leem de novo, sem redesenhar esta. */
async function regrasSincronizarStatus() {
    try {
        const status = await Api.status();
        ultimaAtualizacaoVista = `${status.atualizado_em}|${status.versao ?? ""}`;
        guardarRegrasDaTelaTurno(status.regras_da_tela);
    } catch { /* o próximo ciclo do rodapé tenta de novo */ }
}

async function regrasRelerCatalogo() {
    regrasCatalogo = await Api.regras();
}

async function regrasDepoisDeSalvar(ids, efeito) {
    ids.forEach((id) => { delete regrasRascunho[id]; });
    esquecerOpcoesDasTelas();
    contagensLateral = null;
    await regrasRelerCatalogo();
    regrasRedesenharAba();
    await regrasSincronizarStatus();
    const texto = REGRAS_AVISO_AO_SALVAR[efeito] || REGRAS_AVISO_AO_SALVAR.live;
    avisar(texto);
    if (document.getElementById("folha-regras")?.open) {   // pela engrenagem: a tela de trás lê de novo e o aviso fica na própria folha
        const aviso = document.getElementById("folha-regras-aviso");
        if (aviso) { aviso.textContent = texto; aviso.hidden = false; }
        if (efeito !== "proxima_carga") rotear({ silencioso: true, manterScroll: true });
    }
}

async function regrasEnviarAlteracoes(grupoId, mudancas, motivo) {
    const ids = Object.keys(mudancas);
    regrasMostrarErro("");
    regrasSalvandoAgora = true;
    regrasAtualizarRodape();
    if (ids.some((id) => (regraPorId(id) || {}).efeito === "recompute")) regrasVigiarRecalculo();
    try {
        const resposta = await Api.alterarRegras(grupoId, mudancas, motivo);
        if (!resposta.alteradas.length) {
            avisar("Nada mudou.");
            return;
        }
        regrasSalvandoAgora = false;
        await regrasDepoisDeSalvar(ids, resposta.efeito);
    } catch (erro) {
        regrasMostrarErro(erro.message);
    } finally {
        regrasSalvandoAgora = false;
        regrasAtualizarRodape();
    }
}

function regrasSalvar() {
    const grupo = regrasGrupoAberto();
    if (!grupo) return;
    const mudancas = regrasMudancasDoGrupo(grupo);
    if (!Object.keys(mudancas).length) return;
    const campo = document.querySelector("[data-regras-motivo]");
    const motivo = campo ? campo.value.trim() : "";
    const problema = regrasErroLocal(grupo, mudancas);
    if (problema) return regrasMostrarErro(problema);
    if (motivo.length < REGRAS_MOTIVO_MINIMO) {
        regrasMostrarErro(`Explique o motivo da alteração (pelo menos ${REGRAS_MOTIVO_MINIMO} caracteres).`);
        campo?.focus();
        return;
    }
    regrasMostrarErro("");
    regrasAbrirDialogo({
        titulo: "Confirmar alterações",
        linhas: regrasLinhasDeMudanca(grupo, mudancas),
        rotuloOk: "Salvar",
        aoConfirmar: async () => {
            regrasFecharDialogo();
            await regrasEnviarAlteracoes(grupo.id, mudancas, motivo);
        },
    });
}

/** Volta uma regra ao padrão ou ao valor anterior (pede o motivo no diálogo). */
function regrasVoltarUma(id, como) {
    const r = regraPorId(id);
    if (!r) return;
    const ao_padrao = como === "padrao";
    regrasAbrirDialogo({
        titulo: ao_padrao ? "Voltar ao padrão" : "Voltar ao valor anterior",
        linhas: [{ rotulo: r.rotulo, antes: r.tipo === "tabela" || r.tipo === "mapa" ? "valor de agora" : regraComUnidade(r, r.valor),
            depois: ao_padrao ? (r.tipo === "tabela" || r.tipo === "mapa" ? "o do código" : regraComUnidade(r, r.padrao)) : "o de antes da última alteração" }],
        pedirMotivo: true,
        rotuloOk: ao_padrao ? "Voltar ao padrão" : "Voltar ao anterior",
        aoConfirmar: async (motivo) => {
            const resposta = await (ao_padrao ? Api.regraPadrao(id, motivo) : Api.regraAnterior(id, motivo));
            regrasFecharDialogo();
            await regrasDepoisDeSalvar([id], resposta.efeito);
        },
    });
}

function regrasVoltarTudo() {
    const grupo = regrasGrupoAberto();
    if (!grupo) return;
    const alteradas = grupo.regras.filter((r) => r.alterado);
    if (!alteradas.length) return;
    regrasAbrirDialogo({
        titulo: "Voltar tudo ao padrão",
        linhas: alteradas.map((r) => ({ rotulo: r.rotulo, antes: "valor de agora", depois: "o do código" })),
        pedirMotivo: true,
        rotuloOk: "Voltar tudo ao padrão",
        aoConfirmar: async (motivo) => {
            const resposta = await Api.regrasPadrao(alteradas.map((r) => r.id), motivo);
            regrasFecharDialogo();
            await regrasDepoisDeSalvar(alteradas.map((r) => r.id), resposta.efeito);
        },
    });
}

function regrasDescartar() {
    const grupo = regrasGrupoAberto();
    if (!grupo) return;
    grupo.regras.forEach((r) => { delete regrasRascunho[r.id]; });
    regrasMostrarErro("");
    regrasRedesenharAba();
}

/* ------------------------------------ engrenagem e folha (as regras da tela, sem ir às Configurações) ------------------------------------ */

/** A engrenagem da tela `tipo` (grupo em TELAS_DO_MENU), só para quem tem a permissão do grupo; o servidor confere de novo. */
function htmlEngrenagemDeRegras(tipo) {
    const grupo = (TELAS_DO_MENU[tipo] || {}).grupoDeRegras;
    if (!grupo || !pode(`editar_${grupo}`)) return "";
    return `<button type="button" class="botao-icone engrenagem-regras" data-regra-acao="abrir-folha" data-regras-do-grupo="${escapar(grupo)}"
        title="Regras desta tela" aria-label="Regras desta tela" aria-haspopup="dialog">⚙</button>`;   /* ícone */
}

/** Põe a engrenagem à direita do título da tela (ou no alto do pesquisar, no Início, que não tem título). */
function inserirEngrenagemDeRegras(tela, tipo) {
    const botao = htmlEngrenagemDeRegras(tipo);
    if (!botao || !tela) return;
    const titulo = tela.querySelector("h1");
    if (!titulo) return tela.querySelector(".hero")?.insertAdjacentHTML("afterbegin", botao.replace("engrenagem-regras", "engrenagem-regras engrenagem-solta"));
    const junto = document.createElement("span");
    junto.className = "titulo-com-engrenagem";
    titulo.replaceWith(junto);
    junto.append(titulo);
    junto.insertAdjacentHTML("beforeend", botao);
}

async function abrirFolhaDeRegras(grupoId) {
    const folha = document.getElementById("folha-regras");
    try {
        await regrasRelerCatalogo();
    } catch (erro) {
        return avisar(erro.message);
    }
    const grupo = regrasGrupoPorId(grupoId);
    if (!folha || !grupo || !grupo.pode_editar) return avisar("Não há regras para ajustar aqui com o seu cargo.");
    regrasAbaAtual = grupoId;
    folha.setAttribute("aria-label", `Regras: ${regrasNomeDaAba(grupo)}`);
    folha.innerHTML = `<div class="folha-regras-topo"><h2>Regras: ${escapar(regrasNomeDaAba(grupo))}</h2>
        <button type="button" class="botao-icone" data-regra-acao="folha-fechar" title="Fechar" aria-label="Fechar">×</button></div>
        <p class="folha-regras-aviso" id="folha-regras-aviso" role="status" hidden></p>
        <section id="regras-area">${htmlAbaRegras(grupo)}</section>`;
    folha.showModal();
    regrasDepoisDeDesenhar();
}

document.getElementById("folha-regras")?.addEventListener("close", (evento) => {
    evento.target.innerHTML = "";
    regrasAbaAtual = "";
    clearTimeout(temporizadorDaPreviaRegras);
});

/* ------------------------------------ registro de alterações ------------------------------------ */

function regrasRotuloDoEvento(e) {
    const r = e.id ? regraPorId(e.id) : null;
    return r ? r.rotulo : (e.campo || e.id || "-");
}

function regrasNomeDoGrupoDoEvento(e) {
    const g = regrasGrupoPorId(e.grupo);
    return g ? regrasNomeDaAba(g) : (e.grupo || "");
}

function htmlLinhasDoRegistro(eventos) {
    if (!eventos.length) return '<tr class="regra-vazia"><td colspan="7" class="vazio">Nenhuma alteração encontrada.</td></tr>';
    return eventos.map((e) => {
        const antes = regraTextoDoValor(e.antes);
        const depois = regraTextoDoValor(e.depois);
        return `<tr>
            <td data-rotulo="Quando" data-valor="${escapar(e.quando || "")}">${escapar(formatarDataHora(e.quando))}</td>
            <td data-rotulo="Quem">${escapar(e.quem || "")}</td>
            <td data-rotulo="Grupo">${escapar(regrasNomeDoGrupoDoEvento(e))}</td>
            <td data-rotulo="Regra">${escapar(regrasRotuloDoEvento(e))}</td>
            <td data-rotulo="Antes" data-exportar="${escapar(antes)}">${escapar(antes)}</td>
            <td data-rotulo="Depois" data-exportar="${escapar(depois)}">${escapar(depois)}</td>
            <td data-rotulo="Motivo">${escapar(e.motivo || "")}${e.computador ? `<small class="sub">${escapar(e.computador)}</small>` : ""}</td></tr>`;
    }).join("");
}

function htmlAbaRegistro(eventos) {
    regrasEventosLidos = eventos || [];
    const grupos = [...new Map(regrasEventosLidos.map((e) => [e.grupo || "", regrasNomeDoGrupoDoEvento(e)])).entries()].filter(([id]) => id);
    return `<div class="regras-registro" id="regras-registro" data-exportar-nome="Registro de alterações">
        <div class="regra-ferramentas">
            <select data-regras-registro-grupo aria-label="Grupo"><option value="">Todos os grupos</option>
                ${grupos.map(([id, nome]) => `<option value="${escapar(id)}">${escapar(nome)}</option>`).join("")}</select>
            <input type="search" data-regras-registro-texto placeholder="Procurar regra, pessoa ou motivo" autocomplete="off" aria-label="Procurar">
            ${pode("exportar") ? '<button type="button" class="botao botao-contorno botao-pequeno" data-regra-acao="exportar-registro">Exportar para Excel</button>' : ""}
        </div>
        <div class="tabela-rolagem"><table class="tabela-registro" data-tabela="registro-de-regras">
            <colgroup><col class="col-quando"><col class="col-quem"><col class="col-grupo"><col class="col-regra"><col class="col-valor"><col class="col-valor"><col class="col-motivo"></colgroup>
            <thead><tr><th>Quando</th><th>Quem</th><th>Grupo</th><th>Regra</th><th>Antes</th><th>Depois</th><th>Motivo</th></tr></thead>
            <tbody>${htmlLinhasDoRegistro(regrasEventosLidos)}</tbody></table></div></div>`;
}

function regrasFiltrarRegistro() {
    const grupo = document.querySelector("[data-regras-registro-grupo]")?.value || "";
    const texto = (document.querySelector("[data-regras-registro-texto]")?.value || "").trim().toLowerCase();
    const filtrados = regrasEventosLidos.filter((e) => {
        if (grupo && (e.grupo || "") !== grupo) return false;
        if (!texto) return true;
        return [regrasRotuloDoEvento(e), e.quem, e.motivo, e.computador, regraTextoDoValor(e.antes), regraTextoDoValor(e.depois)]
            .some((c) => String(c || "").toLowerCase().includes(texto));
    });
    const corpo = document.querySelector("#regras-registro tbody");
    if (corpo) corpo.innerHTML = htmlLinhasDoRegistro(filtrados);
}

/* ------------------------------------ eventos ------------------------------------ */

function regrasFiltrarLinhas(id, texto) {
    const procurado = texto.trim().toLowerCase();
    document.querySelectorAll(`[data-regra-tabela="${CSS.escape(id)}"] tbody tr[data-filtro]`).forEach((tr) => {
        tr.hidden = Boolean(procurado) && !tr.dataset.filtro.includes(procurado);
    });
}

function regrasAcaoNaLista(acao, r, i) {
    const lista = regraTrabalho(r);
    if (acao === "tirar-item") lista.splice(i, 1);
    regrasRedesenharBloco(r.id, "[data-regra-novo-item]");
}

function regrasAdicionarItem(r) {
    const entrada = document.querySelector(`[data-regra-novo-item="${CSS.escape(r.id)}"]`);
    const texto = entrada ? String(entrada.value).trim() : "";
    if (!texto) return;
    const lista = regraTrabalho(r);
    if (!lista.includes(texto)) lista.push(texto);
    regrasRedesenharBloco(r.id, "[data-regra-novo-item]");
}

function regrasAcaoNoMapa(acao, r, i) {
    const linhas = regraTrabalho(r);
    const l = linhas[i];
    if (acao === "adicionar-linha") {
        linhas.push({ chave: "", valor: r.opcoes ? r.opcoes[0] : "", codigo: false, desligado: false, novo: true });
        regrasRedesenharBloco(r.id, "tr.regra-linha-nova:last-child [data-regra-linha-chave]");
        return;
    }
    if (!l) return;
    if (acao === "desligar-linha") l.desligado = true;
    else if (acao === "restaurar-linha") { l.desligado = false; l.valor = r.padrao[l.chave]; }
    else if (acao === "tirar-linha") linhas.splice(i, 1);
    regrasRedesenharBloco(r.id);
}

function regrasCelulaPadrao(botao) {
    const r = regraPorId(botao.dataset.regra);
    if (!r) return;
    const { linha, campo } = botao.dataset;
    const t = regraTrabalho(r);
    if (!t[linha]) t[linha] = {};
    t[linha][campo] = null;
    const td = botao.closest("td");
    const entrada = td.querySelector("input");
    entrada.value = String((r.padrao[linha] || {})[campo]).replace(".", ",");
    td.classList.remove("regra-celula-mudou");
    regrasAtualizarMarcas(r.id);
}

function regrasAoDigitarNaCelula(entrada) {
    const r = regraPorId(entrada.dataset.regraCelula);
    if (!r) return;
    const { linha, campo } = entrada.dataset;
    const t = regraTrabalho(r);
    if (!t[linha]) t[linha] = {};
    t[linha][campo] = regraNumeroDoTexto(entrada.value);
    const efetiva = regraCelulaEfetiva(r, t, linha, campo);
    entrada.closest("td").classList.toggle("regra-celula-mudou", !regraIguais(efetiva, (r.padrao[linha] || {})[campo]));
    regrasAtualizarMarcas(r.id);
}

function regrasAoDigitar(campo) {
    const id = campo.dataset.regraCampo;
    const r = regraPorId(id);
    if (!r) return;
    if (["int", "float", "percent"].includes(r.tipo)) {
        const n = regraNumeroDoTexto(campo.value);
        regraGuardarTrabalho(r, n);
        campo.classList.toggle("regra-fora", typeof n === "number" && ((r.minimo !== null && n < r.minimo) || (r.maximo !== null && n > r.maximo)));
    } else {
        regraGuardarTrabalho(r, campo.value);
    }
    regrasAtualizarMarcas(id);
    if (r.grupo === "performance" && r.efeito === "recompute") regrasAgendarPrevia();
}

function regrasAoDigitarNaLinha(campo, qual) {
    const r = regraPorId(campo.dataset[qual === "chave" ? "regraLinhaChave" : "regraLinhaValor"]);
    if (!r) return;
    const l = regraTrabalho(r)[Number(campo.dataset.i)];
    if (!l) return;
    l[qual] = campo.value;
    regrasAtualizarMarcas(r.id);
}

document.addEventListener("click", (evento) => {
    if (evento.target.id === "folha-regras") return evento.target.close();   // clicou no fundo, fora da folha
    const botao = evento.target.closest?.("[data-regra-acao]");
    if (!botao || botao.disabled) return;
    const acao = botao.dataset.regraAcao;
    const r = botao.dataset.regra ? regraPorId(botao.dataset.regra) : null;
    const i = Number(botao.dataset.i);
    switch (acao) {
        case "abrir-folha": abrirFolhaDeRegras(botao.dataset.regrasDoGrupo); break;
        case "folha-fechar": document.getElementById("folha-regras")?.close(); break;
        case "salvar": regrasSalvar(); break;
        case "descartar": regrasDescartar(); break;
        case "padrao-grupo": regrasVoltarTudo(); break;
        case "voltar-padrao": regrasVoltarUma(botao.dataset.regra, "padrao"); break;
        case "voltar-anterior": regrasVoltarUma(botao.dataset.regra, "anterior"); break;
        case "adicionar-item": if (r) regrasAdicionarItem(r); break;
        case "tirar-item": if (r) regrasAcaoNaLista(acao, r, i); break;
        case "adicionar-linha": case "desligar-linha": case "restaurar-linha": case "tirar-linha":
            if (r) regrasAcaoNoMapa(acao, r, i);
            break;
        case "celula-padrao": regrasCelulaPadrao(botao); break;
        case "dialogo-ok": if (regrasDialogoAcao) regrasDialogoAcao(botao); break;
        case "dialogo-cancelar": regrasFecharDialogo(); break;
        case "exportar-registro":
            exportarTabelasExcel(botao, document.getElementById("regras-registro"), "Registro de alterações", "registro-de-alteracoes");
            break;
        default: break;
    }
});

document.addEventListener("input", (evento) => {
    const alvo = evento.target;
    if (!alvo.matches) return;
    if (alvo.matches("[data-regra-campo]")) regrasAoDigitar(alvo);
    else if (alvo.matches("[data-regra-celula]")) regrasAoDigitarNaCelula(alvo);
    else if (alvo.matches("[data-regra-linha-chave]")) regrasAoDigitarNaLinha(alvo, "chave");
    else if (alvo.matches("[data-regra-linha-valor]")) regrasAoDigitarNaLinha(alvo, "valor");
    else if (alvo.matches("[data-regra-filtro-tabela]")) regrasFiltrarLinhas(alvo.dataset.regraFiltroTabela, alvo.value);
    else if (alvo.matches("[data-regras-registro-grupo], [data-regras-registro-texto]")) regrasFiltrarRegistro();
});

document.addEventListener("keydown", (evento) => {
    if (evento.key !== "Enter") return;
    const alvo = evento.target;
    if (!alvo.matches) return;
    if (alvo.matches("[data-regra-novo-item]")) {
        evento.preventDefault();
        const r = regraPorId(alvo.dataset.regraNovoItem);
        if (r) regrasAdicionarItem(r);
    } else if (alvo.matches("[data-regras-dialogo-motivo]")) {
        evento.preventDefault();
        document.querySelector('[data-regra-acao="dialogo-ok"]')?.click();
    }
});

document.addEventListener("scroll", (evento) => {
    if (evento.target.classList && evento.target.classList.contains("abas-config")) regrasAtualizarBordasDasAbas();
}, true);
window.addEventListener("resize", regrasAtualizarBordasDasAbas);

document.getElementById("dialogo-regras")?.addEventListener("close", () => { regrasDialogoAcao = null; });
