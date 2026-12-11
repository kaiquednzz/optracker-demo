/*
 * lente.js - a "lente" do vidro (como o Liquid Glass do iOS) e o modo leve.
 *
 * Lente: nas bordas das peças de vidro que flutuam (menus, balões, cápsula de filtros, avisos, seletor de planta),
 * o que passa por trás aparece puxado para dentro e mais claro, como numa lente. É o filtro SVG #lente do
 * index.html (feDisplacementMap) usado no backdrop-filter (css/vidro.css). Só o Edge/Chrome aceitam isso; nos
 * outros fica o vidro comum. O mapa de deslocamento é desenhado aqui uma vez (um canvas pequeno, esticado).
 *
 * Modo leve: o vidro custa placa de vídeo. Nas primeiras trocas de tela o sistema mede os quadros; se a animação
 * travar (mais de 24 ms por quadro), liga html.leve (sem lente) e, se ainda travar, html.leve-2 (desfoque menor).
 * Fica lembrado neste computador.
 *
 * Acessibilidade: reduzir transparência é tratado só em css/vidro.css; reduzir movimento é respeitado pelo CSS e
 * por menosMovimento() nas animações JavaScript. Nenhuma dessas preferências liga o modo leve.
 */

const CHAVE_MODO_LEVE = "optracker.modo_leve";
const QUADRO_LENTO_MS = 24;

/**
 * Milissegundos por quadro durante `ms` (requestAnimationFrame): a MEDIANA dos intervalos, não a média. Montar uma
 * tela pesada trava alguns quadros em qualquer computador; a mediana só sobe quando a maioria dos quadros é lenta
 * (o vidro pesando de verdade).
 */
function medirQuadros(ms = 500) {
    return new Promise((resolver) => {
        const inicio = performance.now();
        const intervalos = [];
        let anterior = inicio;
        const contar = (agora) => {
            intervalos.push(agora - anterior);
            anterior = agora;
            if (agora - inicio < ms) { requestAnimationFrame(contar); return; }
            intervalos.sort((a, b) => a - b);
            resolver(intervalos[Math.floor(intervalos.length / 2)] || 0);
        };
        requestAnimationFrame(contar);
    });
}

/** Lente só no Chromium (Edge/Chrome): os outros aceitam a regra mas não desenham o url() no backdrop-filter. */
function lenteFunciona() {
    const marcas = (navigator.userAgentData && navigator.userAgentData.brands) || [];
    return marcas.some((m) => /Chromium/i.test(m.brand)) && CSS.supports("backdrop-filter", "url(#lente)");
}

/** Liga o modo leve: 1 = sem lente; 2 = também desfoque menor. Fica guardado neste computador. */
function ligarModoLeve(nivel) {
    const raiz = document.documentElement;
    raiz.classList.toggle("leve", nivel >= 1);
    raiz.classList.toggle("leve-2", nivel >= 2);
    try { localStorage.setItem(CHAVE_MODO_LEVE, String(nivel)); } catch { /* sem armazenamento: vale só agora */ }
}

/**
 * Desenha o mapa da lente: no meio, cinza neutro (128, 128 = não mexe); numa faixa junto à borda, o vermelho e o
 * verde dizem quanto puxar o fundo para dentro (x e y), mais forte bem na borda. Esticado ao tamanho de cada peça.
 */
function prepararLente() {
    const imagem = document.getElementById("lente-mapa");
    if (!imagem) return;
    const lado = 128;
    const faixa = 0.2;          // parte da peça (de cada lado) em que a lente age
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = lado;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const dados = ctx.createImageData(lado, lado);
    for (let y = 0; y < lado; y++) {
        for (let x = 0; x < lado; x++) {
            const u = (x + 0.5) / lado * 2 - 1;      // -1 (esquerda) a 1 (direita)
            const v = (y + 0.5) / lado * 2 - 1;
            const forcaX = Math.max(0, (Math.abs(u) - (1 - faixa)) / faixa);
            const forcaY = Math.max(0, (Math.abs(v) - (1 - faixa)) / faixa);
            const i = (y * lado + x) * 4;
            dados.data[i] = 128 + Math.round(-Math.sign(u) * forcaX * forcaX * 127);
            dados.data[i + 1] = 128 + Math.round(-Math.sign(v) * forcaY * forcaY * 127);
            dados.data[i + 2] = 128;
            dados.data[i + 3] = 255;
        }
    }
    ctx.putImageData(dados, 0, 0);
    imagem.setAttribute("href", canvas.toDataURL());
}

// Partida: o modo leve guardado vale antes do primeiro desenho. As preferências de acessibilidade não o ativam:
// transparência reduzida é tratada pelo CSS do vidro; movimento reduzido é respeitado pelas próprias animações.
(function iniciarLente() {
    let guardado = 0;
    try { guardado = Number(localStorage.getItem(CHAVE_MODO_LEVE)) || 0; } catch { guardado = 0; }
    const prefereMovimentoReduzido = window.matchMedia
        && matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (guardado) ligarModoLeve(guardado);
    if (lenteFunciona()) document.documentElement.classList.add("lente-ok");
    prepararLente();
    if (guardado >= 2 || prefereMovimentoReduzido) return;
    // Mede as primeiras trocas de tela (quando a tela nova sobe em cascata, o momento mais pesado). Só desce um
    // nível quando DUAS medidas seguidas saem lentas: uma tela pesada sozinha não prova que o computador é fraco.
    let medidas = 0;
    let lentasSeguidas = 0;
    const medir = async () => {
        if (medidas >= 4) { window.removeEventListener("hashchange", medir); return; }
        if (document.hidden) return;   // aba escondida: o navegador segura os quadros, não é o computador
        medidas++;
        const ms = await medirQuadros(500);
        if (document.hidden) return;
        lentasSeguidas = ms > QUADRO_LENTO_MS ? lentasSeguidas + 1 : 0;
        if (lentasSeguidas < 2) return;
        lentasSeguidas = 0;
        const nivel = document.documentElement.classList.contains("leve-2") ? 2 : document.documentElement.classList.contains("leve") ? 1 : 0;
        if (nivel < 2) ligarModoLeve(nivel + 1);
    };
    window.addEventListener("hashchange", medir);
    setTimeout(medir, 600);   // a chegada da primeira tela também conta
})();
