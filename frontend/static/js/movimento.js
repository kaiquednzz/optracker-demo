/*
 * movimento.js - a parte das animações que precisa de JavaScript (o resto está em css/movimento.css).
 *
 * - Pílula que desliza: nos seletores (.segmentos: planta, OP | OP × Máquina, abas...) e no item ativo do menu
 *   lateral, o fundo do escolhido sai de onde estava o antigo e desliza até o novo. Técnica "FLIP": guarda a
 *   posição antiga, deixa a tela ser redesenhada e anima só a diferença (transform no ::before, barato).
 *   O clique já move a pílula na hora (antes de o servidor responder): o retorno é imediato, como no iOS.
 * - Números que se transformam: ao mudar um filtro, os indicadores contam do valor antigo até o novo.
 * - Troca de tema: o tema novo se abre num círculo a partir do botão (View Transitions, quando o navegador tem).
 * - Folha que se fecha arrastando: a folha de filtros do celular segue o dedo pela alça e, solta, fecha ou volta.
 * Tudo some se o sistema operacional pedir "menos movimento" (menosMovimento()).
 */

// As molas .smooth e .snappy da Apple (as mesmas --mola-suave / --mola-viva do styles.css), com a aproximação
// cubic-bezier para navegadores sem linear().
const TEM_LINEAR = typeof CSS !== "undefined" && CSS.supports("transition-timing-function", "linear(0, 1)");
const CURVA_MOLA = TEM_LINEAR
    ? "linear(0, 0.058, 0.182, 0.324, 0.459, 0.577, 0.675, 0.754, 0.815, 0.863, 0.899, 0.926, 0.946, 0.961, 0.972, 0.98, 0.985, 0.99, 0.993, 0.995, 0.997, 0.999, 1)"
    : "cubic-bezier(.32, .72, 0, 1)";
const CURVA_MOLA_VIVA = TEM_LINEAR
    ? "linear(0, 0.055, 0.177, 0.324, 0.47, 0.601, 0.71, 0.798, 0.864, 0.914, 0.949, 0.972, 0.988, 0.997, 1.003, 1.005, 1.006, 1.006, 1.005, 1.004, 1.003, 1.002, 1.001, 1)"
    : "cubic-bezier(.2, .9, .3, 1.02)";
const DURACAO_DESLIZE = 520;
const DURACAO_CONTAGEM = 650;

function menosMovimento() {
    return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/* ------------------------------ Pílula que desliza ------------------------------ */

// Deslizes em andamento, por chave. Se a tela for redesenhada no meio (o elemento animado é trocado por um novo),
// o observador abaixo continua a animação no elemento novo, do ponto em que estava: nada "pula".
// ------------------------------------------------------------------ molas (física simples, para o que segue o dedo)

/**
 * Gera a curva linear() de uma mola (rigidez, amortecimento; massa 1), com `amostras` pontos. Os tokens --mola-* do
 * styles.css foram gerados assim; serve para conferir ou criar uma curva nova no console.
 */
function curvaDeMola(rigidez = 260, amortecimento = 22, amostras = 24) {
    const w = Math.sqrt(rigidez);
    const z = amortecimento / (2 * w);
    const wd = w * Math.sqrt(Math.max(1e-6, 1 - z * z));
    const pos = (t) => 1 - Math.exp(-z * w * t) * (Math.cos(wd * t) + (z * w / wd) * Math.sin(wd * t));
    let fim = 0.2;
    while (fim < 4 && Math.abs(1 - pos(fim)) + Math.abs(1 - pos(fim + 0.3)) > 0.004) fim += 0.02;
    const pontos = Array.from({ length: amostras + 1 }, (_, i) => (i === amostras ? 1 : +pos((fim * i) / amostras).toFixed(3)));
    return `linear(${pontos.join(", ")})`;
}

/**
 * Anima um número de `de` até `para` como uma mola de verdade (continua da velocidade em que estava), chamando
 * aplicar(valor) a cada quadro. Devolve uma Promise que termina quando assenta. Menos movimento = vai direto.
 */
function animarMola(elemento, de, para, aplicar, { rigidez = 300, amortecimento = 26, velocidade = 0 } = {}) {
    if (menosMovimento() || !elemento) { aplicar(para); return Promise.resolve(); }
    if (elemento._molaAtiva) cancelAnimationFrame(elemento._molaAtiva);
    return new Promise((resolver) => {
        let x = de;
        let v = velocidade;
        let antes = performance.now();
        const passo = (agora) => {
            const dt = Math.min(0.032, (agora - antes) / 1000);
            antes = agora;
            v += (-rigidez * (x - para) - amortecimento * v) * dt;
            x += v * dt;
            if (Math.abs(x - para) < 0.1 && Math.abs(v) < 0.5) {
                aplicar(para);
                elemento._molaAtiva = 0;
                resolver();
                return;
            }
            aplicar(x);
            elemento._molaAtiva = requestAnimationFrame(passo);
        };
        elemento._molaAtiva = requestAnimationFrame(passo);
    });
}

/** Elástico do iOS: quanto mais passa do limite, menos anda (nunca passa de `limite`). */
function elastico(valorPassado, limite = 80) {
    const sinal = valorPassado < 0 ? -1 : 1;
    return sinal * limite * (1 - 1 / ((Math.abs(valorPassado) * 0.55) / limite + 1));
}

const deslizesEmCurso = new Map();

/** Anima os pseudo-elementos (::before, ::after) de `el` com `quadros` e registra para continuar se ele for trocado. */
function deslizarFundo(el, quadros, chave, seletor, pseudos = ["::before"]) {
    if (!el || menosMovimento() || typeof el.animate !== "function") return;
    const registro = { quadros, seletor, pseudos, inicio: performance.now(), elemento: el };
    deslizesEmCurso.set(chave, registro);
    animarPseudos(el, registro, 0);
}

function animarPseudos(el, registro, jaPassou) {
    registro.pseudos.forEach((pseudoElement) => {
        try {
            const animacao = el.animate(registro.quadros, { duration: DURACAO_DESLIZE, easing: CURVA_MOLA, pseudoElement });
            if (jaPassou) animacao.currentTime = jaPassou;
        } catch { /* navegador sem animação de pseudo-elemento: fica sem o deslize */ }
    });
}

/** Depois de um redesenho: o deslize que perdeu o elemento continua no novo (achado pelo seletor). */
function retomarDeslizes() {
    const agora = performance.now();
    deslizesEmCurso.forEach((registro, chave) => {
        const passou = agora - registro.inicio;
        if (passou >= DURACAO_DESLIZE) { deslizesEmCurso.delete(chave); return; }
        if (registro.elemento.isConnected) return;
        const novo = document.querySelector(registro.seletor);
        if (!novo) return;
        registro.elemento = novo;
        animarPseudos(novo, registro, passou);
    });
}

new MutationObserver(() => { if (deslizesEmCurso.size) retomarDeslizes(); })
    .observe(document.body, { childList: true, subtree: true });

/** Seletor que acha o "mesmo" botão depois de a tela ser redesenhada: pelos data-* dele ou pela posição no grupo. */
function seletorDoSegmento(botao, grupo) {
    const dados = [...botao.attributes].filter((a) => a.name.startsWith("data-"))
        .map((a) => `[${a.name}="${CSS.escape(a.value)}"]`).join("");
    if (dados) return `.segmento.ativo${dados}`;
    const rotulo = grupo.getAttribute("aria-label");
    const posicao = [...grupo.children].indexOf(botao) + 1;
    return rotulo ? `.segmentos[aria-label="${CSS.escape(rotulo)}"] > .segmento.ativo:nth-child(${posicao})` : null;
}

// Clique num segmento (fase de captura: roda antes do app.js). A pílula vai para o botão clicado na hora;
// o app.js depois redesenha com o mesmo botão ativo, e o deslize continua no botão novo.
document.addEventListener("click", (evento) => {
    const botao = evento.target.closest(".segmentos > .segmento");
    if (!botao || botao.classList.contains("ativo") || evento.ctrlKey || evento.metaKey || evento.shiftKey) return;
    const grupo = botao.parentElement;
    const antigo = grupo.querySelector(".segmento.ativo");
    if (!antigo) return;
    const a = antigo.getBoundingClientRect();
    const b = botao.getBoundingClientRect();
    if (Math.abs(a.top - b.top) > 4 || !b.width) return;   // grupo quebrado em duas linhas: só troca
    antigo.classList.remove("ativo");
    antigo.setAttribute("aria-pressed", "false");
    botao.classList.add("ativo");
    if (botao.hasAttribute("aria-pressed")) botao.setAttribute("aria-pressed", "true");
    const seletor = seletorDoSegmento(botao, grupo);
    if (!seletor) return;
    // A pílula estica um pouquinho na direção do movimento (no máximo 8%) e assenta com a mola: como os seletores
    // do iOS, sem virar "gota" (a primeira versão esticava 35% e o usuário achou exagerado).
    const dx = a.left - b.left;
    const estica = Math.min(1.08, 1 + Math.abs(dx) / Math.max(1, b.width) * 0.04);
    deslizarFundo(botao, [
        { transform: `translateX(${dx}px) scaleX(${a.width / b.width})` },
        { offset: 0.45, transform: `translateX(${dx * 0.3}px) scale(${estica}, .98)` },
        { transform: "none" },
    ], "segmento", seletor);
}, true);

/** Menu lateral: onde estava o item ativo antes de redesenhar (topo, em relação ao menu). */
function posicaoDoItemAtivo() {
    const menu = document.getElementById("lateral");
    const item = menu && menu.querySelector(".lateral-item.ativo");
    if (!item) return null;
    return { href: item.getAttribute("href"), topo: item.getBoundingClientRect().top - menu.getBoundingClientRect().top + menu.scrollTop };
}

/** Depois de redesenhar o menu: o fundo e a faixa verde deslizam do item antigo até o novo. */
function deslizarItemAtivo(antes) {
    const menu = document.getElementById("lateral");
    const item = menu && menu.querySelector(".lateral-item.ativo");
    if (!antes || !item || item.getAttribute("href") === antes.href) return;
    const topo = item.getBoundingClientRect().top - menu.getBoundingClientRect().top + menu.scrollTop;
    const distancia = antes.topo - topo;
    if (!distancia || Math.abs(distancia) > 900) return;
    deslizarFundo(item, [{ transform: `translateY(${distancia}px)` }, { transform: "none" }], "lateral",
        `.lateral-item.ativo[href="${CSS.escape(item.getAttribute("href") || "")}"]`, ["::before", "::after"]);
}

/* ------------------------------ Números que se transformam ------------------------------ */

/** "45.487.310" -> {valor: 45487310, casas: 0, sufixo: ""}; "1,7%" -> {1.7, 1, "%"}; "63,4 min" -> {63.4, 1, " min"}. */
function numeroDoTexto(texto) {
    const m = /^([−-])?(\d{1,3}(?:\.\d{3})*|\d+)(?:,(\d+))?(\s?[^\d\s.,][^\d]*)?$/.exec(texto.trim());
    if (!m) return null;
    const valor = Number(m[2].replace(/\./g, "") + (m[3] ? `.${m[3]}` : "")) * (m[1] ? -1 : 1);
    return Number.isFinite(valor) ? { valor, casas: m[3] ? m[3].length : 0, sufixo: m[4] || "", negativo: m[1] || "-" } : null;
}

/** Os números dos indicadores de uma área, por rótulo (para animar do antigo ao novo depois de redesenhar). */
function lembrarNumeros(raiz) {
    const mapa = new Map();
    if (!raiz) return mapa;
    raiz.querySelectorAll(".kpi").forEach((kpi) => {
        const rotulo = kpi.querySelector(".rotulo");
        const valor = kpi.querySelector(".valor");
        if (rotulo && valor) mapa.set(rotulo.textContent.trim(), valor.textContent.trim());
    });
    return mapa;
}

/** Cada indicador que mudou conta do valor antigo até o novo (o texto final é sempre o que o servidor mandou). */
function animarNumeros(raiz, antes) {
    if (!raiz || !antes || !antes.size || menosMovimento()) return;
    raiz.querySelectorAll(".kpi").forEach((kpi) => {
        const rotulo = kpi.querySelector(".rotulo");
        const el = kpi.querySelector(".valor");
        const anterior = rotulo && antes.get(rotulo.textContent.trim());
        if (!el || !anterior) return;
        const textoFinal = el.textContent.trim();
        const de = numeroDoTexto(anterior);
        const para = numeroDoTexto(textoFinal);
        if (!de || !para || de.sufixo !== para.sufixo || de.valor === para.valor) return;
        contarAte(el, de.valor, para, textoFinal);
    });
}

function contarAte(el, inicial, para, textoFinal) {
    const inicio = performance.now();
    const formato = { minimumFractionDigits: para.casas, maximumFractionDigits: para.casas };
    const passo = (agora) => {
        if (!el.isConnected) return;
        const t = Math.min(1, (agora - inicio) / DURACAO_CONTAGEM);
        if (t >= 1) { el.textContent = textoFinal; return; }
        const v = inicial + (para.valor - inicial) * (1 - (1 - t) ** 3);
        const texto = Math.abs(v).toLocaleString("pt-BR", formato);
        el.textContent = `${v < 0 ? para.negativo : ""}${texto}${para.sufixo}`;
        requestAnimationFrame(passo);
    };
    requestAnimationFrame(passo);
}

/* ------------------------------ Troca de tema ------------------------------ */

/** Troca o tema com um círculo que se abre a partir do botão; sem View Transitions (ou com menos movimento), troca direto. */
/**
 * Troca o que está na tela com as peças se transformando de uma forma na outra (View Transitions): elementos com o
 * mesmo view-transition-name antes e depois "voam" e mudam de tamanho (o número da OP vira o título, o setor
 * escolhido escorre na lista do Resumo). Sem suporte ou com menos movimento, troca direto.
 * Devolve uma Promise que termina quando a tela nova está no lugar (antes da animação acabar).
 */
function comTransicao(atualizar) {
    if (!document.startViewTransition || menosMovimento()) return Promise.resolve(atualizar());
    try {
        return document.startViewTransition(atualizar).updateCallbackDone.catch(() => {});
    } catch {
        return Promise.resolve(atualizar());
    }
}

function trocarTemaComCirculo(botao, aplicar) {
    if (!document.startViewTransition || menosMovimento() || !botao) { aplicar(); return; }
    const r = botao.getBoundingClientRect();
    const x = r.left + r.width / 2;
    const y = r.top + r.height / 2;
    const raio = Math.hypot(Math.max(x, window.innerWidth - x), Math.max(y, window.innerHeight - y));
    const transicao = document.startViewTransition(aplicar);
    transicao.ready.then(() => {
        document.documentElement.animate(
            { clipPath: [`circle(0px at ${x}px ${y}px)`, `circle(${raio}px at ${x}px ${y}px)`] },
            { duration: 560, easing: CURVA_MOLA, pseudoElement: "::view-transition-new(root)" });
    }).catch(() => {});
}

/* ------------------------------ Folha que se fecha arrastando ------------------------------ */

/**
 * A folha segue o dedo quando a alça (o topo dela) é arrastada para baixo; solta, fecha se desceu bastante ou
 * se foi um "peteleco" rápido, e senão volta para o lugar com mola. Para cima ela resiste, como o elástico do iOS.
 */
function arrastarParaFechar(folha, alca, fechar) {
    if (!folha || !alca || alca.dataset.arraste) return;
    alca.dataset.arraste = "1";
    let inicioY = 0;
    let ultimoY = 0;
    let ultimoT = 0;
    let velocidade = 0;
    let arrastando = false;
    alca.addEventListener("pointerdown", (evento) => {
        if (evento.button !== 0 || evento.target.closest("button")) return;
        arrastando = true;
        inicioY = ultimoY = evento.clientY;
        ultimoT = performance.now();
        velocidade = 0;
        alca.setPointerCapture(evento.pointerId);
        folha.style.transition = "none";
    });
    alca.addEventListener("pointermove", (evento) => {
        if (!arrastando) return;
        const agora = performance.now();
        velocidade = (evento.clientY - ultimoY) / Math.max(1, agora - ultimoT);
        ultimoY = evento.clientY;
        ultimoT = agora;
        const distancia = evento.clientY - inicioY;
        folha.style.transform = `translateY(${distancia > 0 ? distancia : elastico(distancia, 48)}px)`;
    });
    const soltar = (evento) => {
        if (!arrastando) return;
        arrastando = false;
        const distancia = evento.clientY - inicioY;
        if (distancia > folha.offsetHeight * 0.28 || (distancia > 12 && velocidade > 0.5)) {
            folha.style.transition = "";
            fechar();
            return;
        }
        folha.style.transition = `transform .42s ${CURVA_MOLA_VIVA}`;
        folha.style.transform = "";
        setTimeout(() => { folha.style.transition = ""; }, 450);
    };
    alca.addEventListener("pointerup", soltar);
    alca.addEventListener("pointercancel", soltar);
}
