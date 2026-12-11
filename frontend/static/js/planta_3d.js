/* Planta em 3D com órbita livre (vista "3D" do Agora na fábrica; pedido do usuário, 2026-11-21: "não dá pra fazer
 * de forma leve?").
 *
 * A mesma planta da vista em SVG, com câmera livre: girar (arrastar), aproximar (roda ou pinça), mover (botão
 * direito, Shift + arrastar ou dois dedos). Nada é inventado aqui: as peças de cada máquina saem de
 * pecasDoModeloPlanta (as mesmas alturas do SVG) e a cor, o recorte, o balão e o caminho da OP chegam prontos de
 * views_turno.js (estadosPlantaTurno): o 3D só desenha.
 *
 * Leve de propósito:
 * - Three.js (r128, MIT, em static/vendor/three) é carregado só quando alguém escolhe a vista 3D.
 * - Todas as peças de todas as máquinas numa malha instanciada (1 chamada de desenho), sombras de contato numa
 *   segunda; sem sombra dinâmica nem pós-processamento.
 * - Desenha SÓ quando algo muda (câmera mexendo, dados novos, tema): parada na tela, a placa de vídeo não trabalha.
 * - Sem placa de vídeo (desenho por software, comum em acesso remoto e máquina virtual): não abre sozinho; a tela
 *   volta para a planta em SVG e diz o porquê (dá para abrir mesmo assim).
 * - As cores vêm das MESMAS classes do SVG (planta-produzindo, planta-calor...), lidas do CSS: tema claro/escuro e
 *   convenção de cores valem sem uma cor escrita aqui.
 */
const PLANTA3D_U = 70;                 // unidades do desenho por metro (as do OPTracker)
const PLANTA3D_VENDOR = "/static/vendor/three/";
const PLANTA3D_FAIXA_Z = 240;          // altura do caminho da OP (a mesma do SVG, PLANTA_FAIXA_Z)
const planta3d = {
    carregando: null,       // Promise do carregamento da biblioteca
    pronto: false,
    renderer: null, cena: null, camera: null, controles: null,
    malha: null, sombras: null, piso: null, tracos: null, caminho: null,
    pecas: [],              // [{k, mi}] na ordem das instâncias
    faixas: [],             // por máquina: [primeira instância, última + 1]
    maquinas: [],           // geometria (plantaDoDesenho().maquinas) na ordem da cena
    caixas: [],             // {cx, cz, alto, r} de cada máquina, em metros
    rotulos: [],            // sprites
    setores: "",            // assinatura dos setores com que a cena foi montada (o setor muda a altura das peças)
    registros: new Map(),   // nome -> registro de estadosPlantaTurno
    sobre: -1,              // máquina debaixo do mouse
    quadroPedido: false,
    animacao: null,
    mira: null,             // ponto invisível onde o balão se ancora
    falha: "",
};

/** WebGL disponível e com placa de vídeo? {ok, software, motivo}. */
function planta3dSuporte() {
    try {
        const c = document.createElement("canvas");
        const gl = c.getContext("webgl2") || c.getContext("webgl");
        if (!gl) return { ok: false, software: false, motivo: "Este navegador não abriu o WebGL (desenho 3D)." };
        const ext = gl.getExtension("WEBGL_debug_renderer_info");
        const nome = ext ? String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL)) : "";
        const software = /swiftshader|llvmpipe|softpipe|software|basic render/i.test(nome);
        gl.getExtension("WEBGL_lose_context")?.loseContext();
        return { ok: true, software, motivo: software ? "Este computador está desenhando sem placa de vídeo (acesso remoto ou máquina virtual): o 3D ficaria lento." : "" };
    } catch {
        return { ok: false, software: false, motivo: "Este navegador não abriu o WebGL (desenho 3D)." };
    }
}

/** Quem pediu para abrir o 3D mesmo sem placa de vídeo (botão no aviso). */
function planta3dForcado() {
    try { return localStorage.getItem("optracker.planta_3d_forcar") === "1"; } catch { return false; }
}

/** Carrega a biblioteca uma vez (dois <script> do próprio servidor, sem internet). */
function carregarPlanta3d() {
    if (planta3d.carregando) return planta3d.carregando;
    const script = (arquivo) => new Promise((ok, falhou) => {
        const s = document.createElement("script");
        s.src = PLANTA3D_VENDOR + arquivo;
        s.onload = ok;
        s.onerror = () => falhou(new Error(`não carregou ${arquivo}`));
        document.head.appendChild(s);
    });
    planta3d.carregando = (window.THREE ? Promise.resolve() : script("three.min.js"))
        .then(() => (window.THREE.OrbitControls ? null : script("OrbitControls.js")))
        .catch((erro) => { planta3d.carregando = null; throw erro; });
    return planta3d.carregando;
}

/* ---------------------------------------------------------------- cores (lidas do CSS das classes do SVG) */

const planta3dSonda = { el: null, cache: new Map() };

/** "rgb(...)" ou "color(srgb r g b)" -> THREE.Color. */
function corCssPlanta3d(texto) {
    const c = new THREE.Color(0x888888);
    const srgb = texto.match(/color\(srgb\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)/);
    if (srgb) return c.setRGB(+srgb[1], +srgb[2], +srgb[3]);
    const rgb = texto.match(/rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/);
    if (rgb) return c.setRGB(rgb[1] / 255, rgb[2] / 255, rgb[3] / 255);
    return c;
}

/** A cor que o SVG daria a uma peça (tom c, e, p, t1..t4) de uma máquina com estas classes. */
function corDaPecaPlanta3d(classes, tom, intensidade) {
    const chave = `${classes}|${tom}|${intensidade}|${document.documentElement.dataset.tema || ""}`;
    if (planta3dSonda.cache.has(chave)) return planta3dSonda.cache.get(chave);
    if (!planta3dSonda.el) {
        planta3dSonda.el = document.createElement("div");
        planta3dSonda.el.setAttribute("aria-hidden", "true");
        planta3dSonda.el.style.cssText = "position:absolute;width:0;height:0;overflow:hidden;visibility:hidden";
        planta3dSonda.el.innerHTML = '<div><i style="color:var(--tom)"></i><b style="color:var(--superficie)"></b><s style="color:var(--superficie-2)"></s><u style="color:var(--borda)"></u><q style="color:var(--planta-piso)"></q><a style="color:var(--planta-piso-junta)"></a><em style="color:var(--texto)"></em></div>';
        document.body.appendChild(planta3dSonda.el);
    }
    const g = planta3dSonda.el.firstElementChild;
    g.className = `planta-maquina ${classes}`;
    g.style.setProperty("--intensidade", intensidade || "0%");
    const i = g.firstElementChild;
    i.className = `planta-peca planta-peca-${tom}`;
    const pega = (sel) => corCssPlanta3d(getComputedStyle(g.querySelector(sel)).color);
    const cor = tom === "p" ? pega("b") : pega("i");
    planta3dSonda.cache.set(chave, cor);
    return cor;
}

function corDoTemaPlanta3d(sel) {
    corDaPecaPlanta3d("planta-sem_dados", "c", "0%");   // garante a sonda
    return corCssPlanta3d(getComputedStyle(planta3dSonda.el.querySelector(sel)).color);
}

/* ---------------------------------------------------------------- cena */

/* ---------------------------------------------------------------- câmera livre e andar pela fábrica */

/** O alvo da câmera nunca sai do galpão (move a câmera junto: ninguém se perde no vazio). */
function prenderAoGalpaoPlanta3d() {
    if (planta3d.andando || !planta3d.controles) return;
    const g = plantaDoDesenho().galpao, U = PLANTA3D_U, t = planta3d.controles.target;
    const x = Math.min(Math.max(t.x, g.x / U), (g.x + g.w) / U), z = Math.min(Math.max(t.z, g.y / U), (g.y + g.h) / U);
    if (x === t.x && z === t.z) return;
    planta3d.camera.position.x += x - t.x;
    planta3d.camera.position.z += z - t.z;
    t.x = x;
    t.z = z;
}

/* Andar pela fábrica em primeira pessoa (pedido do usuário, 2026-11-24: "andar pela fábrica com meu boneco em primeira
 * pessoa, com WASD"). Começa no corredor das impressoras (o do operador que manca), olhando para dentro da fábrica. W A S D andam,
 * Shift corre, ← → viram; arrastar olha, e um clique prende o mouse (como num jogo; Esc solta e o 2º Esc sai). Esbarra nas
 * máquinas, no cenário, nos bolsões e nas paredes. Desenha só quando a pessoa se mexe (mais os bonecos, se ligados). */
const PLANTA3D_OLHO = 1.7;          // m
const PLANTA3D_PASSO = 4;           // m/s andando (um pouco mais rápido que a vida real: a fábrica é grande)
const PLANTA3D_CORRIDA = 9;         // m/s com Shift
const PLANTA3D_CORPO = 0.35;        // raio da pessoa, m
const teclasPlanta3d = new Set();
const TECLAS_ANDAR = new Set(["w", "a", "s", "d", "arrowup", "arrowdown", "arrowleft", "arrowright", "shift"]);

function alternarAndarPlanta3d() {
    if (planta3d.andando) sairAndarPlanta3d(); else entrarAndarPlanta3d();
}

/** Obstáculos em unidades do desenho: máquinas, cenário (da sala, só as caçambas) e bolsões. */
function obstaculosPlanta3d() {
    const p = plantaDoDesenho(), c = p.cenario || {};
    return [
        ...p.maquinas, ...(c.paletes || []), ...(c.bobinas || []),
        ...(c.sala ? [{ x: c.sala.x + 40, y: c.sala.y + 60, w: 590, h: 120 }] : []),
        ...p.areas.filter((a) => /^Bolsão/.test(a.nome)),
    ];
}

function entrarAndarPlanta3d() {
    if (!planta3d.pronto || planta3d.andando) return;
    const p = plantaDoDesenho(), U = PLANTA3D_U, cam = planta3d.camera;
    planta3d.animacao = null;
    planta3d.controles.enabled = false;
    fecharBalaoPlanta();
    const inicio = p.manco ? [p.manco[1][0] / U, p.manco[1][1] / U] : [planta3d.centro.x, planta3d.centro.z];   // o corredor das impressoras: livre à frente
    const ouvir = new AbortController();
    planta3d.andando = {
        x: inicio[0], z: inicio[1], yaw: 0, pitch: -0.05, passo: 0, ultimo: performance.now(), mudou: true, ouvir,
        antes: { posicao: cam.position.clone(), alvo: planta3d.controles.target.clone(), fov: cam.fov, near: cam.near },
        obstaculos: obstaculosPlanta3d(),
    };
    cam.fov = 70;
    cam.near = 0.05;
    cam.updateProjectionMatrix();
    const canvas = planta3d.renderer.domElement, o = { signal: ouvir.signal };
    let olhando = null;
    const olhar = (dx, dy) => {
        const a = planta3d.andando;
        a.yaw -= dx * 0.0035;
        a.pitch = Math.max(-1.2, Math.min(1.2, a.pitch - dy * 0.0035));
        a.mudou = true;
    };
    canvas.addEventListener("pointerdown", (e) => { olhando = [e.clientX, e.clientY, e.clientX, e.clientY]; canvas.setPointerCapture?.(e.pointerId); }, o);
    canvas.addEventListener("pointermove", (e) => {
        if (document.pointerLockElement === canvas) { olhar(e.movementX, e.movementY); return; }
        if (!olhando) return;
        olhar(e.clientX - olhando[0], e.clientY - olhando[1]);
        olhando[0] = e.clientX; olhando[1] = e.clientY;
    }, o);
    canvas.addEventListener("pointerup", (e) => {
        const clique = olhando && Math.hypot(e.clientX - olhando[2], e.clientY - olhando[3]) < 6;
        olhando = null;
        if (clique && e.pointerType === "mouse" && document.pointerLockElement !== canvas) canvas.requestPointerLock?.();
    }, o);
    document.addEventListener("keydown", (e) => {
        if (e.target.closest?.("input, textarea, select, [contenteditable]")) return;
        const k = e.key.toLowerCase();
        if (k === "escape") { if (document.pointerLockElement !== canvas) sairAndarPlanta3d(); e.stopImmediatePropagation(); return; }
        if (!TECLAS_ANDAR.has(k)) return;
        teclasPlanta3d.add(k);
        e.preventDefault();
        e.stopImmediatePropagation();   // as setas não giram a câmera nem rolam a página
    }, { ...o, capture: true });
    document.addEventListener("keyup", (e) => teclasPlanta3d.delete(e.key.toLowerCase()), { ...o, capture: true });
    window.addEventListener("blur", () => teclasPlanta3d.clear(), o);
    planta3d.andando.laco = requestAnimationFrame(passoAndarPlanta3d);
    atualizarVidaPlanta3d();   // os bonecos voltam ao tamanho de gente
    marcarAndarPlanta3d();
    canvas.focus?.();
}

function sairAndarPlanta3d() {
    const a = planta3d.andando;
    if (!a) return;
    cancelAnimationFrame(a.laco);
    a.ouvir.abort();
    teclasPlanta3d.clear();
    if (document.pointerLockElement) document.exitPointerLock?.();
    planta3d.andando = null;
    const cam = planta3d.camera;
    cam.fov = a.antes.fov;
    cam.near = a.antes.near;
    cam.updateProjectionMatrix();
    cam.position.copy(a.antes.posicao);
    planta3d.controles.target.copy(a.antes.alvo);
    planta3d.controles.enabled = true;
    planta3d.controles.update();
    atualizarVidaPlanta3d();
    marcarAndarPlanta3d();
    pedirQuadroPlanta3d();
}

/** O botão Andar e a dica na tela (a tela é redesenhada a cada leitura: chamada em toda pintura). */
function marcarAndarPlanta3d() {
    const lugar = document.getElementById("turno-planta"), andando = !!planta3d.andando;
    document.querySelectorAll('[data-acao="planta3d-andar"]').forEach((b) => b.setAttribute("aria-pressed", String(andando)));
    if (!lugar) return;
    lugar.classList.toggle("planta-andando", andando);
    let dica = lugar.querySelector(".planta-3d-dica");
    if (andando && !dica) {
        lugar.insertAdjacentHTML("beforeend", `<div class="planta-3d-mira" aria-hidden="true"></div><p class="planta-3d-dica"><kbd>W</kbd><kbd>A</kbd><kbd>S</kbd><kbd>D</kbd> andam · <kbd>Shift</kbd> corre · arraste ou clique para olhar · <kbd>Esc</kbd> sai</p>`);
    } else if (!andando && dica) {
        dica.remove();
        lugar.querySelector(".planta-3d-mira")?.remove();
    }
}

function bateuPlanta3d(x, z) {
    const U = PLANTA3D_U, px = x * U, pz = z * U, r = PLANTA3D_CORPO * U, g = plantaDoDesenho().galpao;
    if (px < g.x + r || px > g.x + g.w - r || pz < g.y + r || pz > g.y + g.h - r) return true;
    return planta3d.andando.obstaculos.some((o) => px > o.x - r && px < o.x + o.w + r && pz > o.y - r && pz < o.y + o.h + r);
}

function passoAndarPlanta3d(t) {
    const a = planta3d.andando;
    if (!a) return;
    a.laco = requestAnimationFrame(passoAndarPlanta3d);
    if (!planta3d.renderer.domElement.isConnected) { sairAndarPlanta3d(); return; }   // trocou de vista
    const dt = Math.min(0.05, (t - a.ultimo) / 1000);
    a.ultimo = t;
    const tem = (...k) => k.some((x) => teclasPlanta3d.has(x));
    const frente = (tem("w", "arrowup") ? 1 : 0) - (tem("s", "arrowdown") ? 1 : 0);
    const lado = (tem("d") ? 1 : 0) - (tem("a") ? 1 : 0);
    const vira = (tem("arrowright") ? 1 : 0) - (tem("arrowleft") ? 1 : 0);
    if (vira) { a.yaw -= vira * 1.8 * dt; a.mudou = true; }
    if (frente || lado) {
        const corre = tem("shift"), v = (corre ? PLANTA3D_CORRIDA : PLANTA3D_PASSO) * dt / Math.hypot(frente, lado);
        const dx = (-Math.sin(a.yaw) * frente + Math.cos(a.yaw) * lado) * v, dz = (-Math.cos(a.yaw) * frente - Math.sin(a.yaw) * lado) * v;
        if (!bateuPlanta3d(a.x + dx, a.z)) a.x += dx;   // um eixo de cada vez: encostado, desliza na parede
        if (!bateuPlanta3d(a.x, a.z + dz)) a.z += dz;
        a.passo += dt * (corre ? 11 : 7.5);
        a.mudou = true;
    }
    if (!a.mudou) return;
    a.mudou = false;
    const cam = planta3d.camera, balanco = menosMovimento() ? 0 : 0.035 * Math.sin(a.passo);
    cam.position.set(a.x, PLANTA3D_OLHO + balanco, a.z);
    cam.rotation.set(a.pitch, a.yaw, 0, "YXZ");
    pedirQuadroPlanta3d();
}

/* ---------------------------------------------------------------- bonecos e empilhadeiras andando */

/* Pedido do usuário, 2026-11-24 ("e os bonequinhos? e as empilhadeiras andando?"). As mesmas regras do SVG: um boneco por
 * máquina com código ABERTO (produzindo = no alimentador, mexendo o braço; setup = andando ao longo da máquina; parada =
 * parado ao lado), os do corredor, o rapaz das tintas e o operador que manca; uniforme azul, gola pelo setor, touca
 * branca; as empilhadeiras vão e voltam nos trechos do layout com a carga num sentido. Só com o botão Bonecos ligado, no
 * modo Agora, sem "menos movimento" nem o modo leve: aí (e só aí) a cena é redesenhada a 60 quadros/s (pedido do usuário,
 * 2026-11-24: "manter 60fps sempre"); com a aba
 * escondida o navegador para sozinho. Desligado, as empilhadeiras ficam paradas no meio do trecho e a cena volta a
 * desenhar só quando algo muda. Peças em malhas instanciadas (bonecos: cilindros e esferas, arredondados a pedido do
 * usuário, 2026-11-24: "não deixar tão quadrados"): três chamadas de desenho a mais. */
const PLANTA3D_FPS_VIDA = 60;
const PLANTA3D_BONECO_ESCALA = 1.6;    // um pouco maior que uma pessoa, para ser visto de longe (como no SVG)
// Peças do boneco: [forma, cor, membro, x, y, z do centro, raio x, altura/raio y, raio z] em metros, pés na origem,
// frente = +x. Membros: as pernas giram no quadril (coxa) e no joelho (canela); os braços no ombro e no cotovelo; o
// resto acompanha o corpo. "cil" = cilindro em pé, "esf" = esfera (juntas arredondadas, cabeça, mãos, botinas).
const PLANTA3D_QUADRIL = .92, PLANTA3D_JOELHO = .5, PLANTA3D_OMBRO = 1.42, PLANTA3D_COTOVELO = 1.12;
const PLANTA3D_BONECO = [
    ...[["A", -.09], ["B", .09]].flatMap(([l, z]) => [
        ["cil", "calca", "coxa" + l, 0, .71, z, .075, .44, .075], ["esf", "calca", "coxa" + l, 0, PLANTA3D_JOELHO, z, .07, .07, .07],
        ["cil", "calca", "canela" + l, 0, .29, z, .062, .42, .062], ["esf", "botina", "canela" + l, .05, .06, z, .13, .06, .075],
    ]),
    ["esf", "calca", "", 0, PLANTA3D_QUADRIL, 0, .14, .1, .19],
    ["cil", "roupa", "tronco", 0, 1.18, 0, .15, .56, .2], ["esf", "roupa", "corpo", 0, 1.43, 0, .165, .11, .23],
    ["esf", "roupa", "barriga", .13, 1.15, 0, .25, .23, .2],
    ["tor", "oculos", "oculos", .12, 1.665, -.045, .027, .027, .027], ["tor", "oculos", "oculos", .12, 1.665, .045, .027, .027, .027],
    ["box", "papel", "papel", .11, .79, -.25, .09, .13, .012],
    ...[["A", -.25], ["B", .25]].flatMap(([l, z]) => [
        ["esf", "roupa", "braco" + l, 0, PLANTA3D_OMBRO, z * .96, .07, .07, .07], ["cil", "roupa", "braco" + l, 0, 1.35, z, .064, .15, .064],
        ["cil", "pele", "braco" + l, 0, 1.24, z, .05, .24, .05],   // manga curta em todos, jaleco também (pedido do usuário)
        ["esf", "pele", "braco" + l, 0, PLANTA3D_COTOVELO, z, .05, .05, .05], ["cil", "pele", "antebraco" + l, 0, .98, z, .047, .27, .047],
        ["esf", "pele", "antebraco" + l, 0, .82, z, .05, .055, .05],
    ]),
    // Gola de camiseta na cor do setor (pedido do usuário, 2026-11-24): uma faixa em volta do pescoço, por cima dos
    // ombros (onde se vê); o pescoço é pele.
    ["cil", "pele", "cabeca", 0, 1.53, 0, .055, .07, .055], ["cil", "gola", "corpo", 0, 1.525, 0, .12, .035, .155],
    ["esf", "pele", "cabeca", 0, 1.63, 0, .115, .13, .115], ["esf", "touca", "cabeca", -.01, 1.71, 0, .125, .075, .125],
    ["esf", "barba", "barba", .12, 1.57, 0, .075, .07, .095],
    // Rosto: olhos e boca (a barbeira, em quem usa, cobre a boca).
    ["esf", "rosto", "cabeca", .108, 1.665, -.045, .014, .02, .016], ["esf", "rosto", "cabeca", .108, 1.665, .045, .014, .02, .016],
    ["esf", "rosto", "cabeca", .11, 1.59, 0, .01, .009, .035],
    ["esf", "touca", "barbeira", .07, 1.58, 0, .06, .07, .1],   // some (escala 0) em quem não usa
];

function montarVidaPlanta3d(cena, p) {
    const T = window.THREE, U = PLANTA3D_U, mat = new T.Matrix4();
    // Empilhadeira: as peças do SVG (PECAS_EMPILHADEIRA_PLANTA), cada uma com a matriz local já pronta.
    const pecas = [...PECAS_EMPILHADEIRA_PLANTA.maquina.map((k) => ({ k })), ...PECAS_EMPILHADEIRA_PLANTA.carga.map((k) => ({ k, carga: true }))]
        .map(({ k, carga }) => ({ tom: k.tom, carga, local: new T.Matrix4().makeScale(k.w / U, (k.z1 - k.z0) / U, k.h / U)
            .setPosition((k.x + k.w / 2) / U, (k.z0 + k.z1) / 2 / U, (k.y + k.h / 2) / U) }));
    const trechos = p.empilhadeiras || [];
    planta3d.empilhadeiras = { pecas, trechos };
    planta3d.malhaEmpilhadeiras = new T.InstancedMesh(new T.BoxGeometry(1, 1, 1), new T.MeshLambertMaterial(), Math.max(1, trechos.length * pecas.length));
    planta3d.malhaEmpilhadeiras.count = trechos.length * pecas.length;
    planta3d.malhaEmpilhadeiras.setColorAt(0, new T.Color(0x999999));
    cena.add(planta3d.malhaEmpilhadeiras);
    planta3d.parteBoneco = PLANTA3D_BONECO.map(([forma, cor, membro, x, y, z, rx, ry, rz]) => ({ forma, cor, membro,
        local: forma === "tor" ? mat.clone().makeRotationY(Math.PI / 2).scale(new T.Vector3(rx, ry, rz)).setPosition(x, y, z)
            : mat.clone().makeScale(rx, ry, rz).setPosition(x, y, z) }));
    const pessoas = PLANTA_BONECOS_MAX + PLANTA_BONECOS_CORREDOR + 4 + (p.jalecos || []).length;
    planta3d.malhasBoneco = {};
    [["cil", new T.CylinderGeometry(1, 1, 1, 10)], ["esf", new T.SphereGeometry(1, 10, 7)], ["tor", new T.TorusGeometry(1, .16, 6, 16)], ["box", new T.BoxGeometry(1, 1, 1)]].forEach(([forma, geo]) => {
        const im = new T.InstancedMesh(geo, new T.MeshLambertMaterial(), pessoas * planta3d.parteBoneco.filter((q) => q.forma === forma).length);
        im.setColorAt(0, new T.Color(0x999999));   // antes do count: o Three r128 dimensiona as cores pelo count
        im.count = 0;
        cena.add(im);
        planta3d.malhasBoneco[forma] = im;
    });
    planta3d.malhaBonecos = planta3d.malhasBoneco.cil;   // sinal de "montado"
    planta3d.bonecos = [];
    planta3d.vidaLigada = false;
}

/** As cores do uniforme lidas do CSS (as mesmas variáveis do boneco do SVG; tema e classes valem sozinhos). */
function coresBonecoPlanta3d(classes) {
    const sonda = planta3dSonda.el;
    let el = sonda.querySelector(".planta-3d-sonda-boneco");
    if (!el) { el = document.createElement("span"); el.className = "planta-3d-sonda-boneco"; sonda.appendChild(el); }
    el.className = `planta-3d-sonda-boneco ${classes}`;
    const ler = (expr) => {
        const chave = `boneco|${classes}|${expr}|${document.documentElement.dataset.tema || ""}`;
        if (!planta3dSonda.cache.has(chave)) { el.style.color = expr; planta3dSonda.cache.set(chave, corCssPlanta3d(getComputedStyle(el).color)); }
        return planta3dSonda.cache.get(chave);
    };
    return {
        roupa: ler("var(--boneco-roupa)"), pele: ler("var(--boneco-pele)"), touca: ler("var(--boneco-touca)"), barba: ler("var(--boneco-touca)"), botina: ler("var(--boneco-botina)"), rosto: ler("var(--boneco-botina)"),
        gola: ler("var(--gola, color-mix(in srgb, var(--boneco-roupa), black 30%))"), oculos: corCssPlanta3d("rgb(230, 223, 207)"), papel: corCssPlanta3d("rgb(247, 243, 233)"),
        calca: ler("var(--calca, color-mix(in srgb, var(--boneco-roupa), black 15%))"),
    };
}

function vidaPlanta3dLigada() {
    return plantaBonecos && plantaModo === "agora" && !plantaCaminho?.paradas && plantaInstante === null
        && !menosMovimento() && !document.documentElement.classList.contains("leve");
}

/** Quem aparece agora (as regras do SVG, em coordenadas do desenho). */
function bonecosPlanta3d() {
    const p = plantaDoDesenho(), lista = [];
    const porNome = new Map((turnoAtual?.maquinas || []).map((m) => [m.maquina, m]));
    const setorDe = new Map(turnoListaSetores.flatMap((st) => st.maquinas.map((n) => [n, st.nome])));
    for (const m of planta3d.maquinas) {
        if (lista.length >= PLANTA_BONECOS_MAX) break;
        const s = porNome.get(m.producao)?.status, r = planta3d.registros?.get(m.producao);
        if (!s || !s.aberto || !["produzindo", "setup", "parada"].includes(s.classe) || m.producao === PLANTA_LAB_TINTAS || r?.fora) continue;
        const comprida = m.w >= m.h, L = Math.max(m.w, m.h), S = Math.min(m.w, m.h);
        const P = (u, v) => (comprida ? [m.x + u, m.y + v] : [m.x + v, m.y + u]);
        const classes = golaPlanta(setorDe.get(m.producao) || porNome.get(m.producao)?.setor || m.setor) + (lista.length % 3 === 1 ? " planta-com-barbeira" : "");
        if (s.classe === "setup") lista.push({ a: P(-45, S + 45), b: P(L + 45, S + 45), classes });
        else {
            const u = s.classe === "produzindo" ? L * .08 : L * .5, a = P(u, S + 45), alvo = P(u, S / 2);
            lista.push({ a, olha: [alvo[0] - a[0], alvo[1] - a[1]], gesto: s.classe === "produzindo", classes });
        }
    }
    corredoresPlanta().forEach(([a, b], i) => lista.push({ a, b, classes: [" planta-gola-impressora", " planta-gola-corte", " planta-gola-colagem"][i % 3] + (i % 2 ? " planta-com-barbeira" : "") }));
    const lab = p.maquinas.find((m) => m.producao === PLANTA_LAB_TINTAS);
    if (lab) lista.push({ a: [lab.x + 240, lab.y + 125], olha: [0, -1], gesto: true, jaleco: true, classes: "planta-boneco-moreno planta-com-barbeira" });
    if (p.manco) lista.push({ a: p.manco[0], b: p.manco[1], manco: true, classes: "planta-boneco-manco planta-gola-impressora planta-com-barbeira" });
    if (p.liderCorte) lista.push({ a: p.liderCorte.de, b: p.liderCorte.ate, gordinho: true, devagar: true, classes: "planta-boneco-lider-corte planta-gola-corte" });
    if (p.liderColagem) lista.push({ a: p.liderColagem.de, b: p.liderColagem.ate, barba: true, classes: "planta-boneco-lider-colagem planta-gola-colagem" });
    (p.jalecos || []).forEach((j) => lista.push({ a: j.de, b: j.ate, jaleco: true, papel: !!j.rapido, tam: j.tam || 1, rapido: !!j.rapido, fase: j.rapido ? 1.7 : 3.1,
        classes: `planta-boneco-de-jaleco planta-com-barbeira${j.moreno ? " planta-boneco-moreno" : ""}` }));
    return lista.map((b, i) => ({ ...b, fase: b.fase ?? i * 1.37, barbeira: /planta-com-barbeira/.test(b.classes), cores: coresBonecoPlanta3d(b.classes) }));
}

/** Liga ou desliga o movimento (chamada a cada pintura: botão Bonecos, modo, caminho, rever o dia, tema). */
function atualizarVidaPlanta3d() {
    if (!planta3d.malhaBonecos) return;
    const ligar = vidaPlanta3dLigada();
    planta3d.bonecos = ligar ? bonecosPlanta3d() : [];
    const T = window.THREE;
    Object.entries(planta3d.malhasBoneco).forEach(([forma, im]) => {
        const partes = planta3d.parteBoneco.filter((q) => q.forma === forma);
        im.count = planta3d.bonecos.length * partes.length;
        planta3d.bonecos.forEach((b, i) => partes.forEach((q, j) => im.setColorAt(i * partes.length + j, b.cores[q.cor])));
        if (im.instanceColor) im.instanceColor.needsUpdate = true;
    });
    const e = planta3d.malhaEmpilhadeiras, n = planta3d.empilhadeiras.pecas.length;
    planta3d.empilhadeiras.trechos.forEach((_, i) => planta3d.empilhadeiras.pecas.forEach((q, j) => e.setColorAt(i * n + j, corDaPecaPlanta3d("planta-empilhadeira", q.tom))));
    if (e.instanceColor) e.instanceColor.needsUpdate = true;
    moverVidaPlanta3d(ligar ? performance.now() : null);
    planta3d.vidaLigada = ligar;
    if (ligar && !planta3d.lacoVida) planta3d.lacoVida = requestAnimationFrame(lacoVidaPlanta3d);
    if (!ligar) { cancelAnimationFrame(planta3d.lacoVida); planta3d.lacoVida = 0; }
    void T;
}

function lacoVidaPlanta3d(t) {
    planta3d.lacoVida = 0;
    if (!planta3d.vidaLigada) return;
    if (!planta3d.renderer.domElement.isConnected) { planta3d.vidaLigada = false; return; }   // saiu da vista 3D
    const intervalo = 1000 / PLANTA3D_FPS_VIDA, ultimo = planta3d.vidaUltimo || 0;
    if (t - ultimo >= intervalo - 4) {   // folga: o relógio da tela oscila; o passo fixo segura 60 em telas de 120/144 Hz
        planta3d.vidaUltimo = Math.max(ultimo + intervalo, t - intervalo);
        moverVidaPlanta3d(t);
        pedirQuadroPlanta3d();
    }
    planta3d.lacoVida = requestAnimationFrame(lacoVidaPlanta3d);
}

/** Põe cada peça no lugar do instante t (ms); t = null = parado (empilhadeiras no meio do trecho, com a carga). */
function moverVidaPlanta3d(t) {
    const T = window.THREE, U = PLANTA3D_U, seg = (t || 0) / 1000;
    const base = new T.Matrix4(), m = new T.Matrix4(), junta = new T.Matrix4(), q = new T.Quaternion(), eixoY = new T.Vector3(0, 1, 0);
    const posicao = (x, y, z, yaw, escala) => base.compose(new T.Vector3(x / U, z, y / U), q.setFromAxisAngle(eixoY, yaw), new T.Vector3(escala, escala, escala));
    const yawDe = (dx, dy) => -Math.atan2(dy, dx);
    const suave = (x) => x * x * (3 - 2 * x);
    // Empilhadeiras: as mesmas pausas do CSS (paradas nas pontas 12% do ciclo de cada lado), carga só na ida.
    const { pecas, trechos } = planta3d.empilhadeiras, e = planta3d.malhaEmpilhadeiras;
    trechos.forEach(([a, b], i) => {
        const len = Math.hypot(b[0] - a[0], b[1] - a[1]), dur = 2 * len / PLANTA_EMPILHADEIRA_VELOCIDADE / .76;
        const f = t === null ? .25 : ((seg + i * 7.7) / dur) % 1;
        const ida = f < .5, k = f < .06 ? 0 : f < .44 ? suave((f - .06) / .38) : f < .56 ? 1 : f < .94 ? 1 - suave((f - .56) / .38) : 0;
        const x = a[0] + (b[0] - a[0]) * k, y = a[1] + (b[1] - a[1]) * k;
        posicao(x, y, 0, ida ? yawDe(b[0] - a[0], b[1] - a[1]) : yawDe(a[0] - b[0], a[1] - b[1]), 1);
        pecas.forEach((p, j) => {
            m.multiplyMatrices(base, p.local);
            if (p.carga && !ida) m.scale(new T.Vector3(0, 0, 0));
            e.setMatrixAt(i * pecas.length + j, m);
        });
    });
    e.instanceMatrix.needsUpdate = true;
    // Bonecos: andam ida e volta no passo do SVG (70 unidades/s) e viram devagar nas pontas (0,6 s); o passo dobra o
    // joelho na perna que vai à frente, o corpo sobe e desce duas vezes por passada e os braços balançam ao contrário.
    const nas = {}, contas = {};
    Object.keys(planta3d.malhasBoneco).forEach((f) => { nas[f] = 0; contas[f] = planta3d.malhasBoneco[f]; });
    const giro = (eixo, ang, px, py, pz) => new T.Matrix4().makeTranslation(px, py, pz)
        .multiply(eixo === "z" ? new T.Matrix4().makeRotationZ(ang) : new T.Matrix4().makeRotationX(ang)).multiply(new T.Matrix4().makeTranslation(-px, -py, -pz));
    const VIRA = .6;
    planta3d.bonecos.forEach((b) => {
        let x = b.a[0], y = b.a[1], yaw = b.olha ? yawDe(...b.olha) : 0, amp = 0;
        const ritmo = (b.manco ? 1.75 : b.rapido ? .8 : 1.4) * (b.devagar ? 1.6 : 1), fi = 2 * Math.PI * (seg + b.fase) / ritmo;
        if (b.b) {
            const len = Math.hypot(b.b[0] - b.a[0], b.b[1] - b.a[1]) || 1, v = PLANTA_BONECO_VELOCIDADE / (b.manco ? 1.25 : b.rapido ? .55 : b.devagar ? 1.6 : 1);
            const anda = len / v, ciclo = 2 * (anda + VIRA), tau = (seg + b.fase) % ciclo;
            const ida = yawDe(b.b[0] - b.a[0], b.b[1] - b.a[1]);
            let k;
            if (tau < anda) { k = tau / anda; yaw = ida; amp = 1; }
            else if (tau < anda + VIRA) { k = 1; yaw = ida + Math.PI * suave((tau - anda) / VIRA); amp = .35; }
            else if (tau < 2 * anda + VIRA) { k = 1 - (tau - anda - VIRA) / anda; yaw = ida + Math.PI; amp = 1; }
            else { k = 0; yaw = ida + Math.PI + Math.PI * suave((tau - 2 * anda - VIRA) / VIRA); amp = .35; }
            x = b.a[0] + (b.b[0] - b.a[0]) * k; y = b.a[1] + (b.b[1] - b.a[1]) * k;
        }
        const passo = amp * Math.sin(fi);
        const sobe = amp ? .022 * Math.cos(2 * fi) - .02 : .004 * Math.sin(seg * 2 + b.fase);   // parado, só respira
        const afunda = b.manco ? -.06 * Math.max(0, passo) : 0;
        const escala = (planta3d.andando ? 1 : PLANTA3D_BONECO_ESCALA) * (b.tam || 1);   // andando no meio deles: tamanho de gente
        posicao(x, y, (sobe + afunda) * escala, yaw, escala);
        const corpo = base.clone().multiply(giro("z", -(b.rapido ? .1 : .04) * amp, 0, PLANTA3D_QUADRIL, 0));   // inclina para a frente
        const perna = (l, s1) => {
            const fase = s1 * Math.sin(fi), dobra = Math.max(0, s1 * Math.cos(fi));
            const coxa = base.clone().multiply(giro("z", .42 * amp * fase, 0, PLANTA3D_QUADRIL, 0));
            const canela = coxa.clone().multiply(giro("z", -(.06 + .75 * dobra) * amp, 0, PLANTA3D_JOELHO, 0));
            if (b.manco && l === "B") canela.multiply(giro("x", .32, 0, PLANTA3D_JOELHO, .09));   // a canela torta
            return { ["coxa" + l]: coxa, ["canela" + l]: canela };
        };
        const braco = (l, s1, z) => {
            const gesto = b.gesto && l === "A";
            const ombro = gesto ? -.75 + .25 * Math.sin(seg * 1.3 + b.fase) : -.38 * amp * s1 * Math.sin(fi);
            const cima = corpo.clone().multiply(giro("z", ombro, 0, PLANTA3D_OMBRO, z));
            const baixo = cima.clone().multiply(giro("z", gesto ? .6 : .18 + .22 * amp * Math.max(0, -s1 * Math.sin(fi)), 0, PLANTA3D_COTOVELO, z));
            return { ["braco" + l]: cima, ["antebraco" + l]: baixo };
        };
        const membros = { "": base, corpo, tronco: corpo, barriga: corpo, cabeca: corpo, barbeira: corpo, barba: corpo, oculos: corpo, papel: braco("A", 1, -.25).antebracoA,
            ...perna("A", 1), ...perna("B", -1), ...braco("A", 1, -.25), ...braco("B", -1, .25) };
        planta3d.parteBoneco.forEach((p) => {
            m.copy(membros[p.membro]).multiply(p.local);
            if (p.membro === "barbeira" && !b.barbeira) m.multiply(new T.Matrix4().makeScale(0, 0, 0));
            if (p.membro === "barba" && !b.barba) m.multiply(new T.Matrix4().makeScale(0, 0, 0));
            if (p.membro === "oculos" && !b.gordinho) m.multiply(new T.Matrix4().makeScale(0, 0, 0));
            if (p.membro === "papel" && !b.papel) m.multiply(new T.Matrix4().makeScale(0, 0, 0));
            if (p.membro === "barriga" && !b.gordinho) m.multiply(new T.Matrix4().makeScale(0, 0, 0));
            if (b.gordinho && /^(coxa|canela)/.test(p.membro)) m.multiply(new T.Matrix4().makeScale(1.28, 1, 1.28));
            if (b.jaleco && p.membro === "tronco") m.multiply(new T.Matrix4().makeTranslation(0, -.12, 0)).multiply(new T.Matrix4().makeScale(1.08, 1.45, 1.05));   // o jaleco desce
            contas[p.forma].setMatrixAt(nas[p.forma]++, m);
        });
    });
    Object.values(planta3d.malhasBoneco).forEach((im) => { im.instanceMatrix.needsUpdate = true; });
    if (t === null) pedirQuadroPlanta3d();
}

/** O galpão (pedido do usuário, 2026-11-25: "bem fiel"): mureta em volta, pilares a cada ~10 m nas paredes e as vigas
 * do telhado só por cima dos pilares (sem cobrir a fábrica: a câmera vê de cima). Só no 3D, no cenário estático. */
function galpaoPlanta3d(p, F) {
    const g = p.galpao, e = 14, alto = 70 * 1.2, pilar = 70 * 8, passo = 700;
    [[g.x, g.y - e, g.w, e], [g.x, g.y + g.h, g.w, e], [g.x - e, g.y - e, e, g.h + 2 * e], [g.x + g.w, g.y - e, e, g.h + 2 * e]]
        .forEach(([x, y, w, h]) => F.caixa({ x, y, w, h, z0: 0, z1: alto, tom: "g" }));
    const ao = (a, b) => Array.from({ length: Math.floor((b - a) / passo) + 1 }, (_, i) => a + i * passo);
    ao(g.x, g.x + g.w).forEach((x) => [g.y - e - 8, g.y + g.h - 8].forEach((y) => F.caixa({ x: x - 12, y, w: 24, h: 30, z0: 0, z1: pilar, tom: "e" })));
    ao(g.y, g.y + g.h).forEach((y) => [g.x - e - 8, g.x + g.w - 8].forEach((x) => F.caixa({ x, y: y - 12, w: 30, h: 24, z0: 0, z1: pilar, tom: "e" })));
    [g.y - e - 8, g.y + g.h - 8].forEach((y) => F.caixa({ x: g.x - e, y, w: g.w + 2 * e, h: 30, z0: pilar - 30, z1: pilar, tom: "e" }));   // vigas no alto das paredes
}

/** Coletor no lugar do coletaPlanta do SVG: as mesmas funções de detalhe e de cenário (caixa, cilindro, linha) guardam
 * as peças em vez de desenhar faces. Sem giro (o 3D gira a câmera). `nova` = o andar de cima da sala, à parte. */
function coleta3dPlanta(dest, classes = "") {
    return {
        gira: (q) => q, ret: (r) => r, faces: [], detalhado: true,   // detalhado: peças que só o 3D desenha (impressoras)
        caixa: (k) => dest.caixas.push({ ...k, classes }),
        cilindro: (a, b, r, tom) => dest.rolos.push({ a, b, r, tom }),
        linha: (pts) => dest.linhas.push(pts),
        poligono() {},
        nova: () => coleta3dPlanta(dest.alto || (dest.alto = { caixas: [], rolos: [], linhas: [] }), classes),
    };
}

/** Monta a cena (uma vez por conjunto de setores) e põe o canvas no lugar. setorDe = Map(máquina -> setor). */
function montarPlanta3d(lugar, setorDe) {
    const assinatura = `${plantaDoDesenhoChave()}|${[...setorDe.entries()].sort().join(";")}`;   // outro galpão = outra cena
    if (planta3d.pronto && planta3d.setores === assinatura) {
        lugar.appendChild(planta3d.renderer.domElement);
        medirPlanta3d();
        return;
    }
    const T = window.THREE;
    const p = plantaDoDesenho(), U = PLANTA3D_U;
    const g = p.galpao, cx = (g.x + g.w / 2) / U, cz = (g.y + g.h / 2) / U;
    if (!planta3d.renderer) {
        planta3d.renderer = new T.WebGLRenderer({ antialias: true, alpha: true, powerPreference: "high-performance" });
        planta3d.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
        planta3d.renderer.domElement.className = "planta-3d-canvas";
        planta3d.renderer.domElement.setAttribute("aria-hidden", "true");
        planta3d.camera = new T.PerspectiveCamera(38, 1, 0.5, 1200);
        prepararControlesPlanta3d(cx, cz);
        new ResizeObserver(() => medirPlanta3d()).observe(planta3d.renderer.domElement);
    }
    const cena = new T.Scene();
    // Luz de maquete: o céu claro por cima e um sol de lado, para cada face ter um tom (como as três faces do SVG).
    cena.add(new T.HemisphereLight(0xffffff, 0x6f7b8a, 0.58));
    const sol = new T.DirectionalLight(0xffffff, 0.5);
    sol.position.set(-35, 80, 55);
    cena.add(sol);
    const luz2 = new T.DirectionalLight(0xffffff, 0.14);
    luz2.position.set(70, 30, -40);
    cena.add(luz2);

    // Piso do galpão (com a borda) e os bolsões tracejados, como no SVG.
    planta3d.piso = new T.Mesh(new T.BoxGeometry(g.w / U, 0.12, g.h / U), new T.MeshLambertMaterial({ color: 0xffffff }));
    planta3d.piso.position.set(cx, -0.06, cz);
    cena.add(planta3d.piso);
    // Juntas do piso a cada 6 m (placas de concreto), uma linha só.
    const juntas = [];
    for (let x = g.x / U; x <= (g.x + g.w) / U; x += 6) juntas.push(x, 0.005, g.y / U, x, 0.005, (g.y + g.h) / U);
    for (let z = g.y / U; z <= (g.y + g.h) / U; z += 6) juntas.push(g.x / U, 0.005, z, (g.x + g.w) / U, 0.005, z);
    const jg = new T.BufferGeometry();
    jg.setAttribute("position", new T.Float32BufferAttribute(juntas, 3));
    planta3d.juntas = new T.LineSegments(jg, new T.LineBasicMaterial({ color: 0xb6bcc3 }));
    cena.add(planta3d.juntas);
    const linhas = [];
    for (const a of p.areas) {
        const x0 = a.x / U, z0 = a.y / U, x1 = (a.x + a.w) / U, z1 = (a.y + a.h) / U, y = 0.02;
        linhas.push(x0, y, z0, x1, y, z0, x1, y, z0, x1, y, z1, x1, y, z1, x0, y, z1, x0, y, z1, x0, y, z0);
    }
    const lg = new T.BufferGeometry();
    lg.setAttribute("position", new T.Float32BufferAttribute(linhas, 3));
    planta3d.tracos = new T.LineSegments(lg, new T.LineDashedMaterial({ color: 0x8a97a8, dashSize: 0.6, gapSize: 0.45, transparent: true, opacity: 0.6 }));
    planta3d.tracos.computeLineDistances();
    cena.add(planta3d.tracos);

    // Peças: a mesma geometria do SVG (pecasDoModeloPlanta, alturas pelo setor do Produção).
    planta3d.maquinas = p.maquinas;
    planta3d.pecas = [];
    planta3d.rolos = [];
    planta3d.faixas = [];
    const linhasSoltas = [];
    planta3d.caixas = [];
    p.maquinas.forEach((m, mi) => {
        const setor = setorDe.get(m.producao) || m.setor, pecas = pecasDoModeloPlanta(setor, m);
        const ini = planta3d.pecas.length;
        pecas.forEach((k) => planta3d.pecas.push({ k, mi }));
        // Os mesmos detalhes do SVG (rolos, pilhas de folhas, tampa, lâmina, o laboratório de tintas), na cor da máquina.
        const d = { caixas: [], rolos: [], linhas: [] };
        detalhesPlanta(setor, m, pecas, coleta3dPlanta(d));
        d.caixas.forEach((k) => planta3d.pecas.push({ k, mi }));
        d.rolos.forEach((r) => planta3d.rolos.push({ ...r, mi }));
        linhasSoltas.push(...d.linhas);
        planta3d.faixas.push([ini, planta3d.pecas.length]);
        const alto = Math.max(...pecas.map((k) => k.z1));
        planta3d.caixas.push({ cx: (m.x + m.w / 2) / U, cz: (m.y + m.h / 2) / U, alto: alto / U, r: Math.max(m.w, m.h) / U, w: m.w / U, h: m.h / U });
    });
    const malha = new T.InstancedMesh(new T.BoxGeometry(1, 1, 1), new T.MeshLambertMaterial(), planta3d.pecas.length);
    const mat = new T.Matrix4();
    planta3d.pecas.forEach(({ k }, i) => {
        const z0 = k.z0, z1 = Math.max(k.z1, k.z0 + 4);
        mat.makeScale(k.w / U, (z1 - z0) / U, k.h / U).setPosition((k.x + k.w / 2) / U, (z0 + z1) / 2 / U, (k.y + k.h / 2) / U);
        malha.setMatrixAt(i, mat);
        malha.setColorAt(i, new T.Color(0x999999));
    });
    planta3d.malha = malha;
    cena.add(malha);

    // Cenário (a mesma ilustração do SVG, pedido do usuário, 2026-11-24): paletes dos bolsões, estoque alto, sala sobre o
    // descarte (o andar de cima transparente), bobinas e as empilhadeiras paradas no meio do trecho. Tudo estático,
    // montado uma vez: três malhas instanciadas, nada a mais por quadro.
    const cen = { caixas: [], rolos: [], linhas: [] };
    const Fc = coleta3dPlanta(cen, "planta-cenario");
    p.areas.filter((a) => /^Bolsão/.test(a.nome)).forEach((a) => paletesDoBolsaoPlanta(a, Fc));
    cenarioPlanta(p).forEach((r) => r.desenhar(Fc, 0));
    galpaoPlanta3d(p, Fc);
    const instancias = (lista, material) => {
        const im = new T.InstancedMesh(new T.BoxGeometry(1, 1, 1), material, Math.max(1, lista.length));
        im.count = lista.length;
        lista.forEach((k, i) => {
            const z1 = Math.max(k.z1, k.z0 + 2);
            mat.makeScale(k.w / U, (z1 - k.z0) / U, k.h / U).setPosition((k.x + k.w / 2) / U, (k.z0 + z1) / 2 / U, (k.y + k.h / 2) / U);
            im.setMatrixAt(i, mat);
            im.setColorAt(i, new T.Color(0x999999));
        });
        cena.add(im);
        return im;
    };
    planta3d.cenario = cen.caixas;
    planta3d.malhaCenario = instancias(cen.caixas, new T.MeshLambertMaterial());
    planta3d.sala = (cen.alto || { caixas: [] }).caixas;
    planta3d.malhaSala = instancias(planta3d.sala, new T.MeshLambertMaterial({ transparent: true, opacity: 0.45, depthWrite: false }));
    planta3d.malhaSala.renderOrder = 2;
    planta3d.rolos.push(...cen.rolos.map((r) => ({ ...r, mi: -1 })));
    linhasSoltas.push(...cen.linhas);
    // Rolos e bobinas: um cilindro instanciado (eixo y do Three = do ponto a ao b).
    const rolos = new T.InstancedMesh(new T.CylinderGeometry(1, 1, 1, 12), new T.MeshLambertMaterial(), Math.max(1, planta3d.rolos.length));
    rolos.count = planta3d.rolos.length;
    const eixo = new T.Vector3(0, 1, 0), q = new T.Quaternion();
    planta3d.rolos.forEach(({ a, b, r }, i) => {
        const A = new T.Vector3(a[0] / U, a[2] / U, a[1] / U), B = new T.Vector3(b[0] / U, b[2] / U, b[1] / U);
        const dir = B.clone().sub(A), len = Math.max(dir.length(), 0.01);
        q.setFromUnitVectors(eixo, dir.normalize());
        mat.compose(A.add(B).multiplyScalar(0.5), q, new T.Vector3(r / U, len, r / U));
        rolos.setMatrixAt(i, mat);
        rolos.setColorAt(i, new T.Color(0x999999));
    });
    planta3d.malhaRolos = rolos;
    cena.add(rolos);
    montarVidaPlanta3d(cena, p);

    // Arestas: um fio fino em volta de cada peça (como o traço do SVG), todas numa linha só (1 chamada de desenho).
    const arestas = [];
    const cubo = [[0, 0, 0], [1, 0, 0], [1, 0, 1], [0, 0, 1], [0, 1, 0], [1, 1, 0], [1, 1, 1], [0, 1, 1]];
    const pares = [[0, 1], [1, 2], [2, 3], [3, 0], [4, 5], [5, 6], [6, 7], [7, 4], [0, 4], [1, 5], [2, 6], [3, 7]];
    [...planta3d.pecas.map(({ k }) => k), ...planta3d.cenario].forEach((k) => {
        const z1 = Math.max(k.z1, k.z0 + 4);
        const v = cubo.map(([a, b, c]) => [(k.x + a * k.w) / U, (k.z0 + b * (z1 - k.z0)) / U, (k.y + c * k.h) / U]);
        pares.forEach(([i, j]) => arestas.push(...v[i], ...v[j]));
    });
    const ag = new T.BufferGeometry();
    ag.setAttribute("position", new T.Float32BufferAttribute(arestas, 3));
    planta3d.arestas = new T.LineSegments(ag, new T.LineBasicMaterial({ color: 0x0b1a2c, transparent: true, opacity: 0.16 }));
    cena.add(planta3d.arestas);
    // Corrimãos e correias (as linhas do SVG): uma linha só.
    const fios = linhasSoltas.flatMap((pts) => pts.slice(1).flatMap((b, i) => [pts[i], b].flatMap(([x, y, z]) => [x / U, z / U, y / U])));
    const fg = new T.BufferGeometry();
    fg.setAttribute("position", new T.Float32BufferAttribute(fios, 3));
    planta3d.fios = new T.LineSegments(fg, new T.LineBasicMaterial({ color: 0x5b6573 }));
    cena.add(planta3d.fios);

    // Sombra de contato: um retângulo escuro e transparente sob cada máquina (o "peso" no chão, sem sombra dinâmica).
    const sombras = new T.InstancedMesh(new T.PlaneGeometry(1, 1), new T.MeshBasicMaterial({ color: 0x0b1a2c, transparent: true, opacity: 0.1, depthWrite: false }), p.maquinas.length);
    planta3d.caixas.forEach((c, i) => {
        mat.makeRotationX(-Math.PI / 2);
        mat.scale(new T.Vector3(c.w + 0.5, c.h + 0.5, 1));
        mat.setPosition(c.cx + 0.12, 0.012, c.cz + 0.12);
        sombras.setMatrixAt(i, mat);
    });
    planta3d.sombras = sombras;
    cena.add(sombras);

    // Nomes: um sprite por máquina, tamanho fixo na tela (como o texto do SVG), sempre de frente para a câmera.
    planta3d.rotulos = p.maquinas.map((m, i) => {
        const s = new T.Sprite(new T.SpriteMaterial({ depthTest: false, transparent: true, sizeAttenuation: false }));
        s.position.set(planta3d.caixas[i].cx, planta3d.caixas[i].alto + 0.8, planta3d.caixas[i].cz);
        s.renderOrder = 3;
        s.userData = { texto: "" };
        cena.add(s);
        return s;
    });
    planta3d.cena = cena;
    planta3d.caminho = null;
    planta3d.chaveCaminho = null;
    planta3d.setores = assinatura;
    planta3d.pronto = true;
    lugar.appendChild(planta3d.renderer.domElement);
    medirPlanta3d();
    vistaPlanta3d("inicial", false);
}

/** Textura do nome (refeita só quando o texto ou o tema mudam). */
function texturaRotuloPlanta3d(sprite, texto, claro) {
    const chave = `${texto}|${claro}|${document.documentElement.dataset.tema || ""}`;
    if (sprite.userData.texto === chave) return;
    sprite.userData.texto = chave;
    const T = window.THREE;
    const escala = 2;
    const c = document.createElement("canvas");
    const x = c.getContext("2d");
    const fonte = `600 ${15 * escala}px "IBM Plex Sans", system-ui, sans-serif`;
    x.font = fonte;
    const largura = Math.ceil(x.measureText(texto).width) + 16 * escala;
    c.width = largura;
    c.height = 26 * escala;
    x.font = fonte;
    x.textAlign = "center";
    x.textBaseline = "middle";
    x.lineJoin = "round";
    x.lineWidth = 5 * escala;
    const fundo = corDoTemaPlanta3d(claro ? "b" : "em"), letra = corDoTemaPlanta3d(claro ? "em" : "b");
    x.strokeStyle = `#${fundo.getHexString()}`;
    x.strokeText(texto, largura / 2, c.height / 2);
    x.fillStyle = `#${letra.getHexString()}`;
    x.fillText(texto, largura / 2, c.height / 2);
    sprite.material.map?.dispose();
    sprite.material.map = new T.CanvasTexture(c);
    sprite.material.needsUpdate = true;
    sprite.userData.largura = largura / escala;
    sprite.userData.altura = c.height / escala;
    escalarRotuloPlanta3d(sprite);
}

/** Sprites com tamanho fixo em pixels: a escala depende da altura do canvas. */
function escalarRotuloPlanta3d(sprite) {
    const alturaTela = planta3d.renderer?.domElement.clientHeight || 600;
    const k = 2 * Math.tan((planta3d.camera.fov * Math.PI / 180) / 2) / alturaTela;
    sprite.scale.set((sprite.userData.largura || 60) * k, (sprite.userData.altura || 26) * k, 1);
}

/* ---------------------------------------------------------------- pintura (dados de estadosPlantaTurno) */

/**
 * registros: [{nome, classes, intensidade, fora, rotulo, valor, balao, aria, op}] (estadosPlantaTurno);
 * caminho: [nomes das máquinas na ordem] ou null.
 */
function pintarPlanta3d(registros, caminho) {
    if (!planta3d.pronto) return;
    const T = window.THREE;
    planta3d.registros = new Map(registros.map((r) => [r.nome, r]));
    const fundo = corDoTemaPlanta3d("q");
    planta3d.piso.material.color.copy(corDoTemaPlanta3d("q"));   // chão de concreto
    planta3d.juntas.material.color.copy(corDoTemaPlanta3d("a"));
    planta3d.tracos.material.color.copy(corDoTemaPlanta3d("u"));
    const escuro = document.documentElement.dataset.tema === "escuro";
    planta3d.sombras.material.opacity = escuro ? 0.28 : 0.1;
    planta3d.arestas.material.color.set(escuro ? 0x000000 : 0x0b1a2c);
    planta3d.arestas.material.opacity = escuro ? 0.35 : 0.16;
    planta3d.maquinas.forEach((m, mi) => {
        const r = planta3d.registros.get(m.producao) || { classes: "planta-sem_dados", fora: false };
        const [ini, fim] = planta3d.faixas[mi];
        for (let i = ini; i < fim; i++) {
            const tom = planta3d.pecas[i].k.tom;
            const cor = corDaPecaPlanta3d(r.classes, tom, r.intensidade).clone();
            if (mi === planta3d.sobre) cor.lerp(new T.Color(0xffffff), 0.18);
            if (r.fora) cor.lerp(fundo, 0.78);
            planta3d.malha.setColorAt(i, cor);
        }
        const claro = /planta-sem_dados|planta-claro|planta-setup/.test(r.classes) || r.fora;
        const rotulo = planta3d.rotulos[mi];
        // Parada sem motivo: no SVG é a hachura; aqui vai escrito no nome (nunca só a cor).
        const extra = r.valor ? ` ${r.valor}` : /planta-sem-motivo/.test(r.classes) ? " · sem motivo" : "";
        texturaRotuloPlanta3d(rotulo, `${m.rotulo}${extra}`, claro);
        rotulo.visible = !!(m.rotulo || extra);   // posição sem nome (Planta Filial): sem etiqueta
        rotulo.userData.prioridade = r.fora ? 0 : /parada|sem-motivo|no-caminho|calor/.test(r.classes) ? 2 : 1;
        rotulo.material.opacity = r.fora ? 0.35 : 1;
    });
    planta3d.malha.instanceColor.needsUpdate = true;
    [[planta3d.malhaCenario, planta3d.cenario], [planta3d.malhaSala, planta3d.sala]].forEach(([im, lista]) => {
        lista.forEach((k, i) => im.setColorAt(i, corDaPecaPlanta3d(k.classes, k.tom)));
        if (im.instanceColor) im.instanceColor.needsUpdate = true;
    });
    planta3d.rolos.forEach((ro, i) => {
        const r = ro.mi < 0 ? null : planta3d.registros.get(planta3d.maquinas[ro.mi].producao) || { classes: "planta-sem_dados", fora: false };
        const cor = (r ? corDaPecaPlanta3d(r.classes, ro.tom, r.intensidade) : corDaPecaPlanta3d("planta-cenario", ro.tom)).clone();
        if (r && ro.mi === planta3d.sobre) cor.lerp(new T.Color(0xffffff), 0.18);
        if (r && r.fora) cor.lerp(fundo, 0.78);
        planta3d.malhaRolos.setColorAt(i, cor);
    });
    if (planta3d.malhaRolos.instanceColor) planta3d.malhaRolos.instanceColor.needsUpdate = true;
    atualizarVidaPlanta3d();
    marcarAndarPlanta3d();
    const chave = `${(caminho || []).join("|")}|${document.documentElement.dataset.tema || ""}`;
    if (chave !== planta3d.chaveCaminho) {   // o realce do mouse repinta tudo, mas o caminho só muda com a OP ou o tema
        planta3d.chaveCaminho = chave;
        desenharCaminhoPlanta3d(caminho);
    }
    planta3d.ultimoCaminho = caminho;
    pedirQuadroPlanta3d();
}

/** Caminho da OP: uma faixa suspensa, de largura fixa, de máquina em máquina, com o número de cada parada. */
function desenharCaminhoPlanta3d(caminho) {
    const T = window.THREE;
    if (planta3d.caminho) {
        planta3d.cena.remove(planta3d.caminho);
        planta3d.caminho.traverse((o) => { o.geometry?.dispose(); o.material?.map?.dispose(); o.material?.dispose(); });
        planta3d.caminho = null;
    }
    const indice = new Map(planta3d.maquinas.map((m, i) => [m.producao, i]));
    const pontos = (caminho || []).map((n) => indice.get(n)).filter((i) => i !== undefined)
        .map((i) => new T.Vector3(planta3d.caixas[i].cx, PLANTA3D_FAIXA_Z / PLANTA3D_U, planta3d.caixas[i].cz));
    if (!pontos.length) return;
    const grupo = new T.Group();
    const cor = corDaPecaPlanta3d("planta-no-caminho", "c", "0%");
    const material = new T.MeshLambertMaterial({ color: cor, transparent: true, opacity: 0.78 });
    for (let i = 1; i < pontos.length; i++) {
        const a = pontos[i - 1], b = pontos[i], comprimento = a.distanceTo(b);
        if (comprimento < 0.01) continue;
        const faixa = new T.Mesh(new T.BoxGeometry(40 / PLANTA3D_U, 0.08, comprimento), material);
        faixa.position.copy(a).add(b).multiplyScalar(0.5);
        faixa.lookAt(b);
        grupo.add(faixa);
    }
    pontos.forEach((ponto, i) => {
        const c = document.createElement("canvas");
        c.width = c.height = 64;
        const x = c.getContext("2d");
        x.fillStyle = `#${cor.getHexString()}`;
        x.beginPath();
        x.arc(32, 32, 28, 0, Math.PI * 2);
        x.fill();
        x.lineWidth = 4;
        x.strokeStyle = `#${corDoTemaPlanta3d("b").getHexString()}`;
        x.stroke();
        x.fillStyle = `#${corDoTemaPlanta3d("b").getHexString()}`;
        x.font = '700 30px "IBM Plex Sans", system-ui, sans-serif';
        x.textAlign = "center";
        x.textBaseline = "middle";
        x.fillText(String(i + 1), 32, 34);
        const s = new T.Sprite(new T.SpriteMaterial({ map: new T.CanvasTexture(c), depthTest: false, transparent: true, sizeAttenuation: false }));
        s.userData = { largura: 26, altura: 26 };
        escalarRotuloPlanta3d(s);
        s.position.copy(ponto).add(new T.Vector3(0, 0.4, 0));
        s.renderOrder = 4;
        grupo.add(s);
    });
    planta3d.caminho = grupo;
    planta3d.cena.add(grupo);
}

/* ---------------------------------------------------------------- câmera e controles */

function prepararControlesPlanta3d(cx, cz) {
    const T = window.THREE;
    const canvas = planta3d.renderer.domElement;
    const ctl = new T.OrbitControls(planta3d.camera, canvas);
    ctl.enableDamping = !menosMovimento();
    ctl.dampingFactor = 0.09;
    ctl.maxPolarAngle = Math.PI * 0.47;   // nunca por baixo do chão
    ctl.minDistance = 5;
    ctl.maxDistance = 190;
    ctl.screenSpacePanning = false;       // mover = andar no chão
    // Câmera livre (pedido do usuário, 2026-11-24: "ir para o local que eu quiser, sem a câmera presa ao centro"): como
    // num mapa, arrastar MOVE pelo chão e o botão direito (ou Shift + arrastar) gira; um dedo move, dois aproximam e giram.
    ctl.mouseButtons = { LEFT: T.MOUSE.PAN, MIDDLE: T.MOUSE.DOLLY, RIGHT: T.MOUSE.ROTATE };
    ctl.touches = { ONE: T.TOUCH.PAN, TWO: T.TOUCH.DOLLY_ROTATE };
    ctl.panSpeed = 1.2;
    ctl.target.set(cx, 0, cz);
    ctl.addEventListener("change", () => { prenderAoGalpaoPlanta3d(); pedirQuadroPlanta3d(); });
    ctl.addEventListener("start", () => { planta3d.animacao = null; fecharBalaoPlanta(); });
    planta3d.controles = ctl;
    planta3d.centro = new T.Vector3(cx, 0, cz);

    // Clique × arraste: só é clique se o ponteiro andou menos de 6 px (girar não abre a OP).
    let baixo = null;
    canvas.addEventListener("pointerdown", (e) => { baixo = [e.clientX, e.clientY, e.pointerType]; });
    canvas.addEventListener("pointerup", (e) => {
        if (planta3d.andando) { baixo = null; return; }   // andando, o clique é para olhar (andarPlanta3d)
        if (!baixo || Math.hypot(e.clientX - baixo[0], e.clientY - baixo[1]) > 6) { baixo = null; return; }
        const toque = baixo[2] === "touch";
        baixo = null;
        const mi = maquinaNoPontoPlanta3d(e.clientX, e.clientY);
        if (mi < 0) { fecharBalaoPlanta(); return; }
        const nome = planta3d.maquinas[mi].producao;
        // Toque: o 1º mostra o balão, o 2º abre a OP (como no SVG). Mouse: abre a OP.
        if (toque && planta3d.tocada !== mi) { planta3d.tocada = mi; mostrarBalaoPlanta3d(mi, e.clientX, e.clientY); return; }
        planta3d.tocada = -1;
        const op = planta3d.registros.get(nome)?.op;
        if (op) location.hash = `#/op/${encodeURIComponent(op)}`;
    });
    canvas.addEventListener("pointermove", (e) => {
        if (e.pointerType === "touch" || e.buttons || planta3d.andando) return;
        const mi = maquinaNoPontoPlanta3d(e.clientX, e.clientY);
        canvas.style.cursor = mi >= 0 ? "pointer" : "grab";
        if (mi !== planta3d.sobre) {
            planta3d.sobre = mi;
            repintarSobrePlanta3d();
        }
        if (mi >= 0) mostrarBalaoPlanta3d(mi, e.clientX, e.clientY);
        else fecharBalaoPlanta();
    });
    canvas.addEventListener("pointerleave", () => {
        if (planta3d.sobre >= 0) { planta3d.sobre = -1; repintarSobrePlanta3d(); }
        fecharBalaoPlanta();
    });
    // A roda só aproxima com Ctrl, em tela cheia ou com o foco na planta (como no SVG): sem isso a página rola.
    canvas.addEventListener("wheel", (e) => {
        const livre = e.ctrlKey || emTelaCheiaPlanta() || document.activeElement?.closest?.(".planta-3d");
        if (!livre) e.stopImmediatePropagation();
    }, { capture: true });
}

/** Repinta (barato) só para o realce do mouse. */
function repintarSobrePlanta3d() {
    pintarPlanta3d([...planta3d.registros.values()], planta3d.ultimoCaminho);
}

function maquinaNoPontoPlanta3d(x, y) {
    const T = window.THREE;
    const r = planta3d.renderer.domElement.getBoundingClientRect();
    const ponto = new T.Vector2(((x - r.left) / r.width) * 2 - 1, -((y - r.top) / r.height) * 2 + 1);
    const raio = new T.Raycaster();
    raio.setFromCamera(ponto, planta3d.camera);
    const acerto = raio.intersectObject(planta3d.malha)[0];
    return acerto ? planta3d.pecas[acerto.instanceId].mi : -1;
}

function mostrarBalaoPlanta3d(mi, x, y) {
    const r = planta3d.registros.get(planta3d.maquinas[mi].producao);
    if (!r) return;
    if (!planta3d.mira) {
        planta3d.mira = document.createElement("span");
        planta3d.mira.className = "planta-3d-mira";
        planta3d.mira.setAttribute("aria-hidden", "true");
        document.body.appendChild(planta3d.mira);
    }
    planta3d.mira.style.left = `${x}px`;
    planta3d.mira.style.top = `${y - 10}px`;
    mostrarBalao(planta3d.mira, r.balao);
}

function medirPlanta3d() {
    const canvas = planta3d.renderer?.domElement;
    if (!canvas || !canvas.isConnected) return;
    const w = canvas.clientWidth, h = canvas.clientHeight;
    if (!w || !h) return;
    planta3d.renderer.setSize(w, h, false);
    planta3d.camera.aspect = w / h;
    planta3d.camera.updateProjectionMatrix();
    planta3d.rotulos.forEach(escalarRotuloPlanta3d);
    planta3d.caminho?.children.forEach((o) => { if (o.isSprite) escalarRotuloPlanta3d(o); });
    pedirQuadroPlanta3d();
}

/** Nomes que se encostariam na tela: fica o mais importante (parada, caminho, calor), depois o mais perto. */
function arrumarRotulosPlanta3d() {
    const T = window.THREE, canvas = planta3d.renderer.domElement;
    const w = canvas.clientWidth, h = canvas.clientHeight;
    if (!w) return;
    const v = new T.Vector3();
    const itens = planta3d.rotulos.map((s) => {
        v.copy(s.position).project(planta3d.camera);
        return { s, x: (v.x + 1) / 2 * w, y: (1 - v.y) / 2 * h, z: v.z, lw: s.userData.largura || 60, lh: s.userData.altura || 26 };
    }).sort((a, b) => (b.s.userData.prioridade || 0) - (a.s.userData.prioridade || 0) || a.z - b.z);
    const ocupados = [];
    itens.forEach((i) => {
        const caixa = [i.x - i.lw / 2 + 4, i.y - i.lh / 2 + 4, i.x + i.lw / 2 - 4, i.y + i.lh / 2 - 4];
        const bate = i.z > 1 || ocupados.some((o) => caixa[0] < o[2] && o[0] < caixa[2] && caixa[1] < o[3] && o[1] < caixa[3]);
        i.s.visible = !bate;
        if (!bate) ocupados.push(caixa);
    });
}

/** Desenha um quadro quando algo mudou; continua só enquanto a câmera ainda se mexe (amortecimento, voo). */
function pedirQuadroPlanta3d() {
    if (planta3d.quadroPedido || !planta3d.pronto) return;
    planta3d.quadroPedido = true;
    requestAnimationFrame((t) => {
        planta3d.quadroPedido = false;
        const canvas = planta3d.renderer.domElement;
        if (!canvas.isConnected || document.hidden) return;
        if (planta3d.animacao) planta3d.animacao(t);
        const mexeu = planta3d.andando ? false : planta3d.controles.update();   // andando, quem manda é andarPlanta3d
        arrumarRotulosPlanta3d();
        planta3d.renderer.render(planta3d.cena, planta3d.camera);
        if (planta3d.animacao || mexeu) pedirQuadroPlanta3d();
    });
}
document.addEventListener("visibilitychange", () => { if (!document.hidden) pedirQuadroPlanta3d(); });

/** Leva a câmera até (alvo, posição) num voo curto (sem voo com menos movimento). */
function voarPlanta3d(alvo, posicao, ms = 650) {
    if (planta3d.andando) sairAndarPlanta3d();
    const ctl = planta3d.controles, camera = planta3d.camera;
    if (menosMovimento()) {
        ctl.target.copy(alvo);
        camera.position.copy(posicao);
        planta3d.animacao = null;
        pedirQuadroPlanta3d();
        return;
    }
    const a0 = ctl.target.clone(), p0 = camera.position.clone(), inicio = performance.now();
    planta3d.animacao = (t) => {
        const p = Math.min((t - inicio) / ms, 1), e = 1 - Math.pow(1 - p, 3);
        ctl.target.lerpVectors(a0, alvo, e);
        camera.position.lerpVectors(p0, posicao, e);
        if (p >= 1) planta3d.animacao = null;
    };
    pedirQuadroPlanta3d();
}

/** Direção da câmera da vista "como a planta em SVG" para o giro atual (quartos de volta, o mesmo do SVG). */
function direcaoDoGiroPlanta3d() {
    let [dx, dz] = [1, 1];
    for (let i = 0; i < (typeof plantaGiro === "number" ? plantaGiro : 0); i++) [dx, dz] = [dz, -dx];
    return [dx, dz];
}

/** Vistas prontas: "inicial"/"encaixar" (a fábrica inteira, do canto do SVG), "cima". */
function vistaPlanta3d(qual, voar = true) {
    if (!planta3d.pronto) return;
    const T = window.THREE, c = planta3d.centro;
    // A distância que faz o galpão inteiro caber no quadro (pelo lado mais apertado do campo de visão).
    const g = plantaDoDesenho().galpao, raio = Math.hypot(g.w, g.h) / 2 / PLANTA3D_U;
    const cam = planta3d.camera, metade = (cam.fov * Math.PI / 180) / 2;
    const horizontal = Math.atan(Math.tan(metade) * (cam.aspect || 1.6));
    const d = raio / Math.sin(Math.min(metade, horizontal)) * 0.7;
    const [dx, dz] = direcaoDoGiroPlanta3d();
    const posicao = qual === "cima"
        ? new T.Vector3(c.x + 0.01 * dx, d * 1.02, c.z + 0.01 * dz)
        : new T.Vector3(c.x + dx * d * 0.5, d * 0.7, c.z + dz * d * 0.5);
    if (voar) voarPlanta3d(c.clone(), posicao);
    else {
        planta3d.controles.target.copy(c);
        planta3d.camera.position.copy(posicao);
        planta3d.controles.update();
        pedirQuadroPlanta3d();
    }
}

/** Aproxima as máquinas pedidas (pesquisa, setor, caminho, "Precisa de atenção"). */
function focarPlanta3d(nomes) {
    if (!planta3d.pronto || !nomes.length) return;
    const T = window.THREE;
    const idx = nomes.map((n) => planta3d.maquinas.findIndex((m) => m.producao === n)).filter((i) => i >= 0);
    if (!idx.length) return;
    const cs = idx.map((i) => planta3d.caixas[i]);
    const x0 = Math.min(...cs.map((c) => c.cx - c.w / 2)), x1 = Math.max(...cs.map((c) => c.cx + c.w / 2));
    const z0 = Math.min(...cs.map((c) => c.cz - c.h / 2)), z1 = Math.max(...cs.map((c) => c.cz + c.h / 2));
    const alvo = new T.Vector3((x0 + x1) / 2, 0, (z0 + z1) / 2);
    const d = Math.max(Math.hypot(x1 - x0, z1 - z0) * 1.15, 28);
    const dir = planta3d.camera.position.clone().sub(planta3d.controles.target).setY(0).normalize();
    if (!dir.lengthSq()) dir.set(1, 0, 1).normalize();
    voarPlanta3d(alvo, alvo.clone().add(dir.multiplyScalar(d * 0.7)).setY(d * 0.75));
}

/** + e − (botões e teclado): aproxima/afasta na direção do alvo. */
function zoomPlanta3d(passo) {
    if (!planta3d.pronto) return;
    if (planta3d.andando) sairAndarPlanta3d();
    const ctl = planta3d.controles, cam = planta3d.camera;
    const v = cam.position.clone().sub(ctl.target);
    const novo = Math.min(Math.max(v.length() * (passo > 0 ? 0.72 : 1.38), ctl.minDistance), ctl.maxDistance);
    voarPlanta3d(ctl.target.clone(), ctl.target.clone().add(v.setLength(novo)), 280);
}

/** Gira a câmera em volta do alvo (botões ↺ ↻ e setas do teclado). */
function girarPlanta3d(graus) {
    if (!planta3d.pronto) return;
    if (planta3d.andando) sairAndarPlanta3d();
    const T = window.THREE, ctl = planta3d.controles;
    const v = planta3d.camera.position.clone().sub(ctl.target).applyAxisAngle(new T.Vector3(0, 1, 0), graus * Math.PI / 180);
    voarPlanta3d(ctl.target.clone(), ctl.target.clone().add(v), 380);
}

// Teclado com o foco na planta 3D: + − aproximam, 0 encaixa, C de cima, setas giram.
document.addEventListener("keydown", (e) => {
    if (!e.target.matches?.(".planta-3d")) return;
    const k = e.key;
    if (k === "+" || k === "=") zoomPlanta3d(1);
    else if (k === "-") zoomPlanta3d(-1);
    else if (k === "0") vistaPlanta3d("encaixar");
    else if (k === "c" || k === "C") vistaPlanta3d("cima");
    else if (k === "f" || k === "F") telaCheiaPlanta();
    else if (k === "ArrowLeft") girarPlanta3d(-15);
    else if (k === "ArrowRight") girarPlanta3d(15);
    else return;
    e.preventDefault();
});
// Tela cheia muda o tamanho do palco.
document.addEventListener("fullscreenchange", () => setTimeout(medirPlanta3d, 50));

/** O tema mudou: as cores do CSS mudaram (a sonda guarda por tema, então é só repintar). */
new MutationObserver(() => { if (planta3d.pronto) repintarSobrePlanta3d(); })
    .observe(document.documentElement, { attributes: true, attributeFilter: ["data-tema"] });

/** HUD da vista 3D: aproximar, encaixar, de cima, girar, tela cheia (mesma cara da navegação do SVG). */
function htmlNavegacaoPlanta3d() {
    const icone = (d) => `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
    return `<div class="planta-nav" role="group" aria-label="Câmera da planta 3D">
        <button type="button" class="botao botao-contorno botao-pequeno" data-acao="planta3d-zoom" data-valor="-1" aria-label="Afastar" title="Afastar (−)">−</button>
        <button type="button" class="botao botao-contorno botao-pequeno" data-acao="planta3d-zoom" data-valor="1" aria-label="Aproximar" title="Aproximar (+)">+</button>
        <button type="button" class="botao botao-contorno botao-pequeno botao-icone-planta" data-acao="planta3d-vista" data-valor="encaixar" aria-label="Ver a fábrica inteira" title="Ver a fábrica inteira (0)">${icone('<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/>')}</button>
        <button type="button" class="botao botao-contorno botao-pequeno" data-acao="planta3d-vista" data-valor="cima" aria-label="Ver de cima" title="Ver de cima (C)">De cima</button>
        <button type="button" class="botao botao-contorno botao-pequeno" data-acao="planta3d-andar" aria-pressed="${!!planta3d.andando}" title="Andar pela fábrica em primeira pessoa: W A S D andam, Shift corre, arraste para olhar, Esc sai">Andar</button>
        <button type="button" class="botao botao-contorno botao-pequeno botao-icone-planta" data-acao="planta-tela-cheia" aria-pressed="${emTelaCheiaPlanta()}" aria-label="Tela cheia" title="Tela cheia (F)">${icone('<path d="M9 4H4v5M15 4h5v5M9 20H4v-5M15 20h5v-5"/><rect x="8" y="8" width="8" height="8" rx="1"/>')}</button>
    </div>
    <div class="planta-giro" role="group" aria-label="Girar a câmera">
        <button type="button" class="botao botao-contorno botao-pequeno" data-acao="planta3d-girar" data-valor="-45" aria-label="Girar a câmera para a esquerda" title="Girar para a esquerda (←)">↺</button>
        <button type="button" class="botao botao-contorno botao-pequeno" data-acao="planta3d-girar" data-valor="45" aria-label="Girar a câmera para a direita" title="Girar para a direita (→)">↻</button>
    </div>`;
}
