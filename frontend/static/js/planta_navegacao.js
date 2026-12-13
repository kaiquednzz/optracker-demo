/* Navegação da planta do Agora na fábrica (Factory Explorer, etapa 1; prova de conceito validada em 2026-11-20).
 *
 * Zoom e arraste mexem só na viewBox do SVG (vetorial, sem distorcer a isometria; nunca rotate no CSS).
 * A proporção da viewBox nunca muda: a altura do desenho na página fica a mesma em qualquer zoom.
 * Desempenho (2026-11-25, requisito: "no mínimo 30 fps estáveis, foco em 60"): trocar a viewBox repinta a
 * planta inteira a cada quadro. DURANTE o gesto (arraste, pinça, roda, animação) a vista nova vai só num transform
 * (escala uniforme + deslocamento, a mesma conta da viewBox) e a viewBox é trocada uma vez quando o gesto acaba
 * (`firmarVistaPlanta`). O `.planta-svg` tem `will-change: transform` FIXO no CSS: ligar só no gesto criava a
 * camada na hora, e isso custava uma repintura inteira (medido).
 * Cada vista girada (plantaSvgs[giro]) guarda o próprio zoom em svg.__vista; a tela é redesenhada a cada leitura do
 * servidor e o SVG é o mesmo, então o zoom sobrevive à atualização. Os ouvintes ficam no document (o #turno-planta é
 * refeito a cada leitura), filtrados por .planta-desenho.
 *
 * Clique × arraste: só vira arraste depois de PLANTA_NAV_LIMIAR px; um arraste engole o clique que viria depois
 * (na captura do document, antes do clique que abre a OP em views_turno.js).
 * Roda do mouse: aproxima com Ctrl (ou pinça do touchpad), em tela cheia ou com o foco na planta (clique no piso);
 * fora disso a página rola normalmente (a planta não "prende" a rolagem de quem só está passando).
 * Toque: um dedo na vertical rola a página (touch-action: pan-y); dois dedos aproximam; com zoom, um dedo arrasta
 * (o touchmove segura a rolagem da página).
 */
const PLANTA_NAV_LIMIAR = 6;        // px: abaixo disso é clique
const PLANTA_NAV_ZOOM_MAX = 8;      // vezes a planta inteira
const PLANTA_NAV_PASSO = 1.4;       // botões + e − e teclas

/* ---------------------------------------------------------------- contas (puras, testadas em tests/test_planta_js.py) */

/** A vista limitada: zoom entre 1× e PLANTA_NAV_ZOOM_MAX×, mesma proporção da inteira, centro dentro da planta. */
function limitarVistaPlanta(v, inteira) {
    const w = Math.min(Math.max(v.w, inteira.w / PLANTA_NAV_ZOOM_MAX), inteira.w);
    const h = w * (inteira.h / inteira.w);
    // inteira (zoom 1): o centro volta ao da planta, para "encaixar" ser exato
    if (w >= inteira.w) return { ...inteira };
    // Não basta manter o centro dentro: isso deixa metade da janela fora da planta nas bordas,
    // mostrando branco e dando a impressão de que o desenho foi cortado durante o arraste.
    const x = Math.min(Math.max(v.x, inteira.x), inteira.x + inteira.w - w);
    const y = Math.min(Math.max(v.y, inteira.y), inteira.y + inteira.h - h);
    return { x, y, w, h };
}

/** Zoom por `fator` mantendo parado o ponto (fx, fy) da caixa, em frações 0..1 da largura e da altura. */
function zoomVistaPlanta(v, fator, fx, fy, inteira) {
    const px = v.x + fx * v.w, py = v.y + fy * v.h;
    const w = v.w / fator, h = v.h / fator;
    return limitarVistaPlanta({ x: px - fx * w, y: py - fy * h, w, h }, inteira);
}

/** A vista que mostra a caixa `b` (no desenho) com folga, sem passar do zoom máximo nem mostrar menos que 1/6 da planta. */
function vistaParaCaixaPlanta(b, inteira, folga = 1.8) {
    const prop = inteira.h / inteira.w;
    let w = Math.max(b.width, b.height / prop) * folga;
    w = Math.max(w, inteira.w / 6);
    return limitarVistaPlanta({ x: b.x + b.width / 2 - w / 2, y: b.y + b.height / 2 - (w * prop) / 2, w, h: w * prop }, inteira);
}

/** Zoom em % (100% = a planta inteira). */
function percentualZoomPlanta(v, inteira) {
    return Math.round((inteira.w / v.w) * 100);
}

/* ---------------------------------------------------------------- estado de cada SVG */

function vistaInteiraPlanta(svg) {
    if (!svg.__inteira) {
        const [x, y, w, h] = svg.getAttribute("viewBox").split(/\s+/).map(Number);
        svg.__inteira = { x, y, w, h };
        svg.__vista = { ...svg.__inteira };
    }
    return svg.__inteira;
}

/** O transform que leva o desenho da viewBox `de` à vista `para` num elemento de w × h px (preserveAspectRatio meet,
 * centrado; as duas com a mesma proporção). Pura, testada. */
function transformDaVistaPlanta(de, para, w, h) {
    const k = Math.min(w / de.w, h / de.h), ox = (w - de.w * k) / 2, oy = (h - de.h * k) / 2, s = de.w / para.w;
    return { s, tx: ox * (1 - s) + (de.x - para.x) * k * s, ty: oy * (1 - s) + (de.y - para.y) * k * s };
}

/** `rapido` = no meio de um gesto: só o transform (sem repintar); senão firma a viewBox. */
function aplicarVistaPlanta(svg, v, rapido = false) {
    const inteira = vistaInteiraPlanta(svg);
    svg.__vista = limitarVistaPlanta(v, inteira);
    if (rapido) moverVistaPlanta(svg); else firmarVistaPlanta(svg);
    const pct = percentualZoomPlanta(svg.__vista, inteira);
    const saida = document.getElementById("planta-zoom");
    if (saida) saida.textContent = `${pct}%`;
    svg.closest(".planta-desenho")?.classList.toggle("planta-com-zoom", pct > 100);
}

function moverVistaPlanta(svg) {
    if (!svg.__firmada) svg.__firmada = { ...(svg.__ultimaFirmada || vistaInteiraPlanta(svg)) };
    for (const el of [svg, svg.__bonecos]) {
        if (!el) continue;
        if (!el.__tam) el.__tam = [el.clientWidth, el.clientHeight];   // o tamanho sem o transform, medido uma vez por gesto
        const { s, tx, ty } = transformDaVistaPlanta(svg.__firmada, svg.__vista, ...el.__tam);
        el.style.transformOrigin = "0 0";
        el.style.transform = `translate(${tx}px, ${ty}px) scale(${s})`;
    }
}

/** Antes de arrastar uma vista aproximada, volta a renderizar a planta inteira sob o mesmo transform.
 * Assim o CSS pode deslocar o desenho completo durante o gesto, em vez de mover só o recorte já zoomado. */
function prepararArrasteVistaPlanta(svg) {
    if (svg.__firmada) return;
    const inteira = vistaInteiraPlanta(svg);
    for (const el of [svg, svg.__bonecos]) {
        if (!el) continue;
        if (!el.__tam) el.__tam = [el.clientWidth, el.clientHeight];
        el.setAttribute("viewBox", `${inteira.x} ${inteira.y} ${inteira.w} ${inteira.h}`);
        const { s, tx, ty } = transformDaVistaPlanta(inteira, svg.__vista, ...el.__tam);
        el.style.transformOrigin = "0 0";
        el.style.transform = `translate(${tx}px, ${ty}px) scale(${s})`;
    }
    svg.__firmada = { ...inteira };
}

/** Fim do gesto: a viewBox recebe a vista (uma repintura, nítida) e o transform sai. */
function firmarVistaPlanta(svg) {
    const { x, y, w, h } = svg.__vista;
    for (const el of [svg, svg.__bonecos]) {
        if (!el) continue;
        el.setAttribute("viewBox", `${x} ${y} ${w} ${h}`);   // a camada dos bonecos acompanha o zoom
        el.style.transform = "";
        el.__tam = null;
    }
    svg.__firmada = null;
    svg.__ultimaFirmada = { ...svg.__vista };
}

let plantaNavFirmar = 0;
/** Firma a vista quando a roda para (a roda não tem "soltar"). */
function firmarDepoisPlanta(svg, ms = 220) {
    clearTimeout(plantaNavFirmar);
    plantaNavFirmar = setTimeout(() => svg.isConnected && svg.__firmada && aplicarVistaPlanta(svg, svg.__vista), ms);
}

let plantaNavAnimacao = 0;
function animarVistaPlanta(svg, alvo, ms = 300) {
    cancelAnimationFrame(plantaNavAnimacao);
    alvo = limitarVistaPlanta(alvo, vistaInteiraPlanta(svg));
    if (typeof menosMovimento === "function" && menosMovimento()) return aplicarVistaPlanta(svg, alvo);
    const de = { ...svg.__vista }, t0 = performance.now();
    const passo = (t) => {
        const p = Math.min((t - t0) / ms, 1), e = 1 - Math.pow(1 - p, 3);
        aplicarVistaPlanta(svg, { x: de.x + (alvo.x - de.x) * e, y: de.y + (alvo.y - de.y) * e, w: de.w + (alvo.w - de.w) * e, h: de.h + (alvo.h - de.h) * e }, p < 1);
        if (p < 1) plantaNavAnimacao = requestAnimationFrame(passo);
    };
    plantaNavAnimacao = requestAnimationFrame(passo);
}

/** O SVG da vista atual e a caixa dele na tela (null fora da vista Planta). */
function svgDaNavegacao() {
    const svg = document.querySelector("#turno-planta > .planta-svg");
    if (!svg) return null;
    if (!svg.__firmada) svg.__caixa = svg.getBoundingClientRect();   // no meio do gesto vale a caixa de antes do transform
    return { svg, caixa: svg.__caixa };
}

/* ---------------------------------------------------------------- ações dos botões, da busca e do caminho */

function zoomBotaoPlanta(direcao) {
    const a = svgDaNavegacao();
    if (!a) return;
    const fator = Number(direcao) > 0 ? PLANTA_NAV_PASSO : 1 / PLANTA_NAV_PASSO;
    animarVistaPlanta(a.svg, zoomVistaPlanta(a.svg.__vista || vistaInteiraPlanta(a.svg), fator, 0.5, 0.5, vistaInteiraPlanta(a.svg)), 200);
}

function encaixarPlanta() {
    const a = svgDaNavegacao();
    if (a) animarVistaPlanta(a.svg, vistaInteiraPlanta(a.svg));
}

/** Aproxima o desenho das máquinas pedidas (nomes do sistema de produção): a busca, o setor e o caminho da OP usam. */
function focarMaquinasPlanta(nomes) {
    const a = svgDaNavegacao();
    if (!a || !nomes.length) return;
    const grupos = nomes.map((n) => a.svg.querySelector(`.planta-maquina[data-maquina="${CSS.escape(n)}"]`)).filter(Boolean);
    if (!grupos.length) return;
    const caixas = grupos.map((g) => g.getBBox());
    const x0 = Math.min(...caixas.map((b) => b.x)), y0 = Math.min(...caixas.map((b) => b.y));
    const x1 = Math.max(...caixas.map((b) => b.x + b.width)), y1 = Math.max(...caixas.map((b) => b.y + b.height));
    vistaInteiraPlanta(a.svg);
    animarVistaPlanta(a.svg, vistaParaCaixaPlanta({ x: x0, y: y0, width: x1 - x0, height: y1 - y0 }, a.svg.__inteira));
}

/** Tela cheia do cartão da planta: a API do navegador ou, sem ela (iPhone), o cartão ocupa a janela. */
function telaCheiaPlanta() {
    const cartao = document.querySelector(".turno-planta");
    if (!cartao) return;
    const ligar = !(document.fullscreenElement || cartao.classList.contains("planta-cheia"));
    if (cartao.requestFullscreen && document.fullscreenEnabled) {
        (ligar ? cartao.requestFullscreen() : document.exitFullscreen()).catch(() => {});
    } else {
        cartao.classList.toggle("planta-cheia", ligar);
        document.body.classList.toggle("com-planta-cheia", ligar);
    }
    document.querySelector('[data-acao="planta-tela-cheia"]')?.setAttribute("aria-pressed", String(ligar));
}
document.addEventListener("fullscreenchange", () => {
    document.querySelector('[data-acao="planta-tela-cheia"]')?.setAttribute("aria-pressed", String(!!document.fullscreenElement));
});
// Esc sai da tela cheia de qualquer lugar (o foco costuma estar no próprio botão, fora do palco; a tela cheia do
// navegador já sai sozinha com Esc, a do cartão ocupando a janela precisa disto).
document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !e.target.matches?.(".planta-desenho") && document.querySelector(".turno-planta.planta-cheia")) telaCheiaPlanta();
});
function emTelaCheiaPlanta() {
    return !!document.fullscreenElement?.matches?.(".turno-planta") || !!document.querySelector(".turno-planta.planta-cheia");
}

/* ---------------------------------------------------------------- ponteiros (mouse, caneta, toque) */

const plantaNav = { ponteiros: new Map(), arraste: null, pinca: null, engolir: false };

function fracaoNaCaixa(caixa, x, y) {
    return [(x - caixa.left) / caixa.width, (y - caixa.top) / caixa.height];
}

document.addEventListener("pointerdown", (e) => {
    const palco = e.target.closest?.(".planta-desenho");
    if (!palco || (e.pointerType === "mouse" && e.button !== 0)) return;
    const a = svgDaNavegacao();
    if (!a) return;
    vistaInteiraPlanta(a.svg);
    cancelAnimationFrame(plantaNavAnimacao);
    plantaNav.ponteiros.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (plantaNav.ponteiros.size === 1) {
        plantaNav.arraste = { x0: e.clientX, y0: e.clientY, vista0: { ...a.svg.__vista }, ativo: false };
        plantaNav.engolir = false;
    } else if (plantaNav.ponteiros.size === 2) {
        const [p, q] = [...plantaNav.ponteiros.values()];
        plantaNav.pinca = { dist0: Math.hypot(p.x - q.x, p.y - q.y), vista0: { ...a.svg.__vista }, meio0: [(p.x + q.x) / 2, (p.y + q.y) / 2] };
        plantaNav.arraste = null;
        plantaNav.engolir = true;
    }
});

document.addEventListener("pointermove", (e) => {
    if (!plantaNav.ponteiros.has(e.pointerId)) return;
    plantaNav.ponteiros.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const a = svgDaNavegacao();
    if (!a) return;
    const inteira = a.svg.__inteira;
    if (plantaNav.pinca && plantaNav.ponteiros.size >= 2) {
        const [p, q] = [...plantaNav.ponteiros.values()];
        const fator = Math.hypot(p.x - q.x, p.y - q.y) / Math.max(plantaNav.pinca.dist0, 1);
        const v0 = plantaNav.pinca.vista0;
        const [f0x, f0y] = fracaoNaCaixa(a.caixa, ...plantaNav.pinca.meio0);
        const [f1x, f1y] = fracaoNaCaixa(a.caixa, (p.x + q.x) / 2, (p.y + q.y) / 2);
        // o ponto do desenho sob o meio dos dedos continua sob o meio dos dedos
        const px = v0.x + f0x * v0.w, py = v0.y + f0y * v0.h, w = v0.w / fator, h = v0.h / fator;
        aplicarVistaPlanta(a.svg, { x: px - f1x * w, y: py - f1y * h, w, h }, true);
        return;
    }
    const ar = plantaNav.arraste;
    if (!ar) return;
    const dx = e.clientX - ar.x0, dy = e.clientY - ar.y0;
    if (!ar.ativo) {
        if (Math.hypot(dx, dy) < PLANTA_NAV_LIMIAR) return;
        if (percentualZoomPlanta(ar.vista0, inteira) <= 100) { plantaNav.arraste = null; return; }   // inteira: nada a arrastar
        ar.ativo = true;
        plantaNav.engolir = true;
        prepararArrasteVistaPlanta(a.svg);
        e.target.closest?.(".planta-desenho")?.setPointerCapture?.(e.pointerId);
        document.getElementById("turno-planta")?.classList.add("planta-arrastando");
        if (typeof fecharBalaoPlanta === "function") fecharBalaoPlanta();
    }
    const v0 = ar.vista0;
    aplicarVistaPlanta(a.svg, { x: v0.x - (dx / a.caixa.width) * v0.w, y: v0.y - (dy / a.caixa.height) * v0.h, w: v0.w, h: v0.h }, true);
});

function soltarPlanta(e) {
    if (!plantaNav.ponteiros.delete(e.pointerId)) return;
    if (plantaNav.ponteiros.size < 2) plantaNav.pinca = null;
    if (plantaNav.ponteiros.size === 0) {
        plantaNav.arraste = null;
        const a = svgDaNavegacao();
        if (a?.svg.__firmada) aplicarVistaPlanta(a.svg, a.svg.__vista);
        document.getElementById("turno-planta")?.classList.remove("planta-arrastando");
    } else if (plantaNav.ponteiros.size === 1) {   // saiu um dedo da pinça: segue arrastando com o outro, sem salto
        const a = svgDaNavegacao();
        const [p] = [...plantaNav.ponteiros.values()];
        if (a) plantaNav.arraste = { x0: p.x, y0: p.y, vista0: { ...a.svg.__vista }, ativo: true };
    }
}
document.addEventListener("pointerup", soltarPlanta);
document.addEventListener("pointercancel", soltarPlanta);

// Com zoom, um dedo arrasta a planta e não a página. Pelo JS e não pelo touch-action: trocar o touch-action repinta a
// planta inteira (medido: ~200 ms com o processador a 1/4). Só no touchmove: o toque simples continua virando clique.
document.addEventListener("touchmove", (e) => {
    if (e.cancelable && e.target.closest?.(".planta-desenho.planta-com-zoom:not(.planta-3d)")) e.preventDefault();
}, { passive: false });

// Na captura: um arraste não pode virar clique (abriria a OP da máquina onde o dedo saiu).
document.addEventListener("click", (e) => {
    if (!plantaNav.engolir || !e.target.closest?.(".planta-desenho")) return;
    plantaNav.engolir = false;
    e.stopImmediatePropagation();
    e.preventDefault();
}, true);

document.addEventListener("wheel", (e) => {
    const palco = e.target.closest?.(".planta-desenho");
    if (!palco) return;
    const ativa = e.ctrlKey || emTelaCheiaPlanta() || palco.contains(document.activeElement);
    if (!ativa) return;   // a página rola; o title do palco explica como aproximar
    const a = svgDaNavegacao();
    if (!a) return;
    e.preventDefault();
    vistaInteiraPlanta(a.svg);
    const [fx, fy] = fracaoNaCaixa(a.caixa, e.clientX, e.clientY);
    // roda do mouse: ~100 por dente (≈ 1,2× por dente); pinça do touchpad: passos pequenos, mais sensíveis
    const sensibilidade = Math.abs(e.deltaY) < 40 ? 0.01 : 0.0018;
    aplicarVistaPlanta(a.svg, zoomVistaPlanta(a.svg.__vista, Math.exp(-e.deltaY * sensibilidade), fx, fy, a.svg.__inteira), true);
    firmarDepoisPlanta(a.svg);
}, { passive: false });

document.addEventListener("keydown", (e) => {
    if (!e.target.matches?.(".planta-desenho")) return;   // as teclas da máquina com foco (Enter) seguem em views_turno.js
    const a = svgDaNavegacao();
    if (!a) return;
    vistaInteiraPlanta(a.svg);
    const v = a.svg.__vista, passo = 0.15;
    const mover = { ArrowLeft: [-passo, 0], ArrowRight: [passo, 0], ArrowUp: [0, -passo], ArrowDown: [0, passo] }[e.key];
    if (mover) { e.preventDefault(); animarVistaPlanta(a.svg, { ...v, x: v.x + mover[0] * v.w, y: v.y + mover[1] * v.h }, 140); }
    else if (e.key === "+" || e.key === "=") { e.preventDefault(); zoomBotaoPlanta(1); }
    else if (e.key === "-") { e.preventDefault(); zoomBotaoPlanta(-1); }
    else if (e.key === "0") { e.preventDefault(); encaixarPlanta(); }
    else if (e.key === "f" || e.key === "F") { e.preventDefault(); telaCheiaPlanta(); }
    else if (e.key === "Escape" && document.querySelector(".turno-planta.planta-cheia")) telaCheiaPlanta();
});

/** Botões da navegação (flutuam no canto do palco da planta, htmlPlantaTurno): aproximar e afastar com a escala em
 * letra técnica no meio, encaixar e tela cheia como ícones (o nome vai no aria-label e no title, com o atalho). */
function htmlNavegacaoPlanta(svg) {
    const pct = svg?.__vista ? percentualZoomPlanta(svg.__vista, svg.__inteira) : 100;
    const icone = (d) => `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
    return `<div class="planta-nav" role="group" aria-label="Aproximar a planta">
        <button type="button" class="botao botao-contorno botao-pequeno" data-acao="planta-zoom" data-valor="-1" aria-label="Afastar" title="Afastar (−)">−</button>
        <output id="planta-zoom" class="planta-zoom" aria-live="polite">${pct}%</output>
        <button type="button" class="botao botao-contorno botao-pequeno" data-acao="planta-zoom" data-valor="1" aria-label="Aproximar" title="Aproximar (+)">+</button>
        <button type="button" class="botao botao-contorno botao-pequeno botao-icone-planta" data-acao="planta-encaixar" aria-label="Encaixar: ver a planta inteira" title="Encaixar: ver a planta inteira (0)">${icone('<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/>')}</button>
        <button type="button" class="botao botao-contorno botao-pequeno botao-icone-planta" data-acao="planta-tela-cheia" aria-pressed="${emTelaCheiaPlanta()}" aria-label="Tela cheia" title="Tela cheia (F)">${icone('<path d="M9 4H4v5M15 4h5v5M9 20H4v-5M15 20h5v-5"/><rect x="8" y="8" width="8" height="8" rx="1"/>')}</button>
    </div>`;
}
