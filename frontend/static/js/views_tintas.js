/*
 * views_tintas.js - tela "Tintas" (#/tintas; motor de telas de análise do app.js, TELAS_ANALISE).
 * Quais tintas e artes as OPs usaram: na arte (cadastro da estrutura no ERP, com a torre e o lado) e requisitadas para a
 * OP (RMP/RME, com a quantidade e o lote), com a galeria das artes (imagem de /artes/<estrutura>).
 * Regras em backend/services/tintas.py.
 */

const TINTAS_PADRAO = {
    planta: "", periodo: "30d", periodo_de: "", periodo_ate: "", maquina: "", setor: "", faca: "", cliente: "", produto: "", op: "",
    tinta: "", status: "", ranking_limite: "",
};
const TINTAS_FILTROS = ["planta", "periodo", "periodo_de", "periodo_ate", "maquina", "setor", "faca", "cliente", "produto", "op", "tinta", "status"];
const CAMPOS_TINTAS = ["maquina", "setor", "faca", "cliente", "produto", "op", "tinta"];
/** Cartões da galeria mostrados de início (o resto aparece em "Mostrar todas"; as imagens só carregam quando visíveis). */
const ARTES_DE_INICIO = 24;
const AJUDA_REQUISITADA = "Requisitada = a OP tem requisição desta tinta no ERP (RMP/RME, com a OP no documento). A maior parte da "
    + "tinta sai para a máquina (centro de custo), sem dizer a OP: não requisitada NÃO quer dizer que a OP não usou. A quantidade, "
    + "quando há, é a requisitada para a OP, não o consumo da máquina.";
const AJUDA_NA_ARTE = "Na arte = as tintas e o verniz cadastrados na estrutura da arte da OP no ERP, com a torre (posição) e o lado "
    + "(F = frente, V = verso). É o cadastro: o ERP não diz quanto de cada tinta a OP gasta.";

let tintasDesenhado = { d: null, p: null, catalogo: new Map() };

function htmlTintas(p, opcoes) {
    return `<div class="tela tela-perdas tela-tintas">
        <header class="perdas-topo">
            <h1>Tintas</h1>
        </header>
        <section class="painel" aria-label="Tintas">
            ${htmlPainelFiltros(p, opcoes, CAMPOS_TINTAS)}
            <div id="painel-visuais"><div class="esqueleto esqueleto-tabela"></div></div>
        </section>
    </div>`;
}

/** "1 F · 3 F" -> chips de torre; vazio + verniz -> "Verniz"; fora da arte -> "fora da arte". */
function htmlTorres(t, tipo) {
    if (!t.na_arte) return '<span class="tinta-torre tinta-fora" title="Requisitada para a OP, mas não está na arte">fora da arte</span>';
    if (!t.posicoes) return `<span class="tinta-torre">${tipo === "verniz" ? "Verniz" : "-"}</span>`;
    const dica = (x) => {
        const [torre, lado] = x.includes(" ") ? x.split(" ") : ["", x];
        return [torre ? `Torre ${torre}` : "", LADOS_DA_TINTA[lado] || lado].filter(Boolean).join(" · ");
    };
    return t.posicoes.split(" · ").map((x) => `<span class="tinta-torre" title="${escapar(dica(x))}">${escapar(x)}</span>`).join("");
}

function textoRequisitado(porUnidade) {
    const partes = Object.entries(porUnidade || {}).map(([u, q]) => `${formatarNumero(q)} ${u === "-" ? "" : u.toLowerCase()}`.trim());
    return partes.join(" + ");
}

/** As tintas de uma OP (ou de uma arte), em ordem de torre: chip da torre, código (filtra a tela) e descrição. */
function htmlListaDeTintas(tintas, { compacta = false } = {}) {
    if (!tintas.length) return '<p class="vazio">Sem tintas cadastradas na arte.</p>';
    const { catalogo } = tintasDesenhado;
    return `<ol class="lista-tintas ${compacta ? "compacta" : ""}">${tintas.map((t) => {
        const info = catalogo.get(t.item) || {};
        // Três estados com nome (R7 da evolução estratégica): o fato, nunca a conclusão. "Sem requisição ligada à OP"
        // não quer dizer "não usada": a tinta sai quase toda para a máquina, sem a OP.
        const requisitada = t.requisitada
            ? `<span class="tinta-requisitada" title="${escapar(`Requisitada para a OP${t.quantidade !== undefined && t.quantidade !== null ? `: ${formatarNumero(t.quantidade)} ${t.unidade || ""}` : ""}${t.lotes ? ` · lote ${t.lotes}` : ""}`)}">requisitada para a OP</span>`
            : `<span class="tinta-sem-requisicao" title="${escapar(AJUDA_REQUISITADA)}">sem requisição ligada à OP</span>`;
        return `<li>${htmlTorres(t, info.tipo)}
            <button type="button" class="tinta-codigo" data-painel-filtro="tinta" data-valor="${escapar(t.item)}" title="${escapar(`${info.descricao ? `${info.descricao} — ` : ""}clique para ver só as OPs com ${t.item}`)}">${escapar(t.item)}</button>
            ${compacta ? "" : `<small class="sub">${escapar(info.descricao || "")}</small>`}${requisitada}</li>`;
    }).join("")}</ol>`;
}

/*
 * Galeria das artes (piloto do design Prelo, 2026-11-21): a arte é a protagonista. Cada cartão é uma "prova": a imagem
 * no papel com as marcas de corte, o código da estrutura em letra técnica, quem usa e as torres. A procura, o status e a
 * ordem são feitos no navegador sobre as artes já recebidas (não pedem nada ao servidor); os cartões entram aos poucos
 * (ARTES_POR_VEZ, quando a rolagem chega perto do fim) e as imagens só carregam quando visíveis. A requisição NÃO fica
 * no cartão: as tintas da arte vêm da OP mais recente, e "requisitada" diria só dela; isso fica na ficha, com o nome.
 */
const ARTES_POR_VEZ = 24;
const STATUS_DA_GALERIA = { todas: "Todas", nova: "Novas", repeticao: "Repetição" };
const ORDENS_DA_GALERIA = { uso: "Mais usadas", recente: "Rodaram por último", codigo: "Código da arte" };
let galeriaTintas = { procura: "", status: "todas", ordem: "uso", mostrando: ARTES_POR_VEZ, observador: null, temporizador: null };

function statusDaGaleria(a) {
    if (/NOVA/i.test(a.status || "")) return "nova";
    return a.status ? "repeticao" : "";
}

/** O texto em que a procura acha a arte: código, cliente, produto, OPs e as tintas (código e descrição). */
function textoDaArte(a) {
    const { catalogo } = tintasDesenhado;
    return normalizarBusca([a.estrutura, a.cliente, a.produto, ...a.lista_ops,
        ...a.tintas.flatMap((t) => [t.item, (catalogo.get(t.item) || {}).descricao || ""])].join(" "));
}

function artesDaGaleria() {
    const itens = tintasDesenhado.d ? tintasDesenhado.d.artes.itens : [];
    const termos = normalizarBusca(galeriaTintas.procura).split(/\s+/).filter(Boolean);
    const filtradas = itens.filter((a) => (galeriaTintas.status === "todas" || statusDaGaleria(a) === galeriaTintas.status)
        && (!termos.length || termos.every((t) => textoDaArte(a).includes(t))));
    if (galeriaTintas.ordem === "recente") filtradas.sort((x, y) => String(y.ultima || "").localeCompare(String(x.ultima || "")));
    else if (galeriaTintas.ordem === "codigo") filtradas.sort((x, y) => x.estrutura.localeCompare(y.estrutura));
    return filtradas;
}

/** As torres da arte em duas colunas: posição (torre e lado) e o código da tinta, que filtra a tela. */
function htmlTorresDaArte(tintas) {
    if (!tintas.length) return '<p class="arte-sem-tintas">Sem tintas cadastradas na arte.</p>';
    const { catalogo } = tintasDesenhado;
    return `<ol class="arte-torres" aria-label="Tintas na arte, em ordem de torre">${tintas.map((t) => {
        const info = catalogo.get(t.item) || {};
        const posicao = t.posicoes || (info.tipo === "verniz" ? "Verniz" : "-");
        return `<li><span class="arte-torre" title="${escapar(posicao === "Verniz" ? "Verniz" : `Torre e lado: ${posicao}`)}">${escapar(posicao.replace(" ", ""))}</span>
            <button type="button" class="tinta-codigo" data-painel-filtro="tinta" data-valor="${escapar(t.item)}"
                title="${escapar(`${info.descricao ? `${info.descricao} · ` : ""}ver só as OPs com ${t.item}`)}">${escapar(t.item)}</button></li>`;
    }).join("")}</ol>`;
}

function htmlCartaoArte(a, ordem) {
    const status = statusDaGaleria(a);
    const quem = [a.cliente, a.produto].filter(Boolean).join(" · ") || "Sem cliente lido";
    return `<article class="arte-cartao" style="--ordem:${ordem}">
        <button type="button" class="arte-prova" data-arte-estrutura="${escapar(a.estrutura)}" data-arte-status="${escapar(a.status || "")}"
            aria-label="Abrir a ficha da arte ${escapar(a.estrutura)}">
            <span class="arte-papel"><img src="/artes/${encodeURIComponent(a.estrutura)}" alt="" loading="lazy" decoding="async"></span>
            <span class="arte-sem-imagem"><span class="marca-registro" aria-hidden="true"></span>Sem imagem na pasta das artes</span>
        </button>
        <div class="arte-info">
            <div class="arte-cabecalho">
                <b class="arte-codigo copiavel" data-copiar="${escapar(a.estrutura)}" title="Clique para copiar" tabindex="0">${escapar(a.estrutura)}</b>
                ${status ? `<span class="arte-status arte-status-${status}">${escapar(textoStatusArte(a.status))}</span>` : ""}
            </div>
            <p class="arte-quem" title="${escapar(quem)}">${escapar(quem)}</p>
            <p class="arte-uso"><b>${formatarNumero(a.ops)}</b> ${a.ops === 1 ? "OP" : "OPs"}${a.ultima ? ` <span aria-hidden="true">·</span> rodou ${escapar(dataBr(a.ultima))}` : ""}</p>
            ${htmlTorresDaArte(a.tintas)}
        </div>
    </article>`;
}

function htmlGaleriaDeArtes(artes) {
    if (!artes.itens.length) return '<p class="vazio">Nenhuma arte com estes filtros.</p>';
    const contagem = { todas: artes.itens.length, nova: 0, repeticao: 0 };
    artes.itens.forEach((a) => { const s = statusDaGaleria(a); if (s) contagem[s] += 1; });
    if (!contagem[galeriaTintas.status]) galeriaTintas.status = "todas";
    const segmentos = Object.entries(STATUS_DA_GALERIA).filter(([chave]) => chave === "todas" || contagem[chave]).map(([chave, nome]) =>
        `<button type="button" class="segmento ${galeriaTintas.status === chave ? "ativo" : ""}" data-galeria-status="${chave}"
            aria-pressed="${galeriaTintas.status === chave}">${nome} <span class="segmento-n">${formatarNumero(contagem[chave])}</span></button>`).join("");
    const limite = artes.total > artes.itens.length
        ? `<p class="galeria-limite texto-suave">As ${formatarNumero(artes.itens.length)} artes mais usadas de ${formatarNumero(artes.total)}: filtre a tela para chegar nas outras.</p>` : "";
    return `<div class="galeria" data-galeria>
        <div class="galeria-ferramentas">
            <label class="galeria-procura"><span class="visualmente-oculto">Procurar arte</span>
                <input type="search" data-galeria-procura value="${escapar(galeriaTintas.procura)}" autocomplete="off" spellcheck="false"
                    placeholder="Procurar código, cliente, produto, tinta ou OP"></label>
            <div class="segmentos" aria-label="Status da arte">${segmentos}</div>
            <label class="galeria-ordem">Ordenar por
                <select data-galeria-ordem>${Object.entries(ORDENS_DA_GALERIA).map(([chave, nome]) =>
                    `<option value="${chave}" ${galeriaTintas.ordem === chave ? "selected" : ""}>${nome}</option>`).join("")}</select></label>
        </div>
        ${limite}
        <p class="galeria-contagem" data-galeria-contagem aria-live="polite"></p>
        <div class="galeria-artes" data-galeria-grade></div>
        <div class="galeria-mais" data-galeria-mais hidden>
            <button type="button" class="botao botao-contorno" data-acao="galeria-mais"></button>
        </div>
    </div>`;
}

/** Desenha (ou continua) a grade com o que a procura, o status e a ordem deixam; mais = só acrescenta cartões. */
function desenharGaleria({ mais = false } = {}) {
    const raiz = document.querySelector("[data-galeria]");
    if (!raiz) return;
    const artes = artesDaGaleria();
    const grade = raiz.querySelector("[data-galeria-grade]");
    const ja = mais ? grade.children.length : 0;
    galeriaTintas.mostrando = mais ? Math.min(artes.length, ja + ARTES_POR_VEZ) : Math.min(artes.length, ARTES_POR_VEZ);
    const novos = artes.slice(ja, galeriaTintas.mostrando).map((a, i) => htmlCartaoArte(a, i)).join("");
    if (mais) grade.insertAdjacentHTML("beforeend", novos);
    else grade.innerHTML = novos;
    // Imagem que já estava no cache do navegador pode ter chegado antes de o cartão existir.
    grade.querySelectorAll(".arte-prova:not(.carregada) img").forEach((img) => {
        if (img.complete && img.naturalWidth) img.closest(".arte-prova").classList.add("carregada");
    });
    grade.classList.toggle("vazia", !artes.length);
    if (!artes.length) {
        grade.innerHTML = `<div class="galeria-vazia"><span class="marca-registro" aria-hidden="true"></span>
            <p>Nenhuma arte com esta procura.</p>
            <button type="button" class="botao botao-contorno botao-pequeno" data-acao="galeria-limpar">Limpar a procura</button></div>`;
    }
    const total = tintasDesenhado.d.artes.itens.length;
    const procura = galeriaTintas.procura.trim();
    const recorte = [procura ? `com “${escapar(procura)}”` : "",
        galeriaTintas.status !== "todas" ? `só ${STATUS_DA_GALERIA[galeriaTintas.status].toLowerCase()}` : ""].filter(Boolean).join(", ");
    raiz.querySelector("[data-galeria-contagem]").innerHTML = recorte
        ? `<b>${formatarNumero(galeriaTintas.mostrando)}</b> de ${formatarNumero(artes.length)} ${artes.length === 1 ? "arte" : "artes"} ${recorte} · das ${formatarNumero(total)}`
        : `<b>${formatarNumero(galeriaTintas.mostrando)}</b> de ${formatarNumero(total)} artes`;
    const faltam = artes.length - galeriaTintas.mostrando;
    const caixaMais = raiz.querySelector("[data-galeria-mais]");
    caixaMais.hidden = faltam <= 0;
    caixaMais.querySelector("button").textContent = `Mostrar mais ${formatarNumero(Math.min(ARTES_POR_VEZ, faltam))} · faltam ${formatarNumero(faltam)}`;
}

/** Depois de a tela desenhar: a 1ª leva de cartões e o vigia que traz a próxima quando a rolagem chega perto do fim. */
function prepararGaleria() {
    galeriaTintas.observador?.disconnect();
    galeriaTintas.observador = null;
    if (!document.querySelector("[data-galeria]")) return;
    desenharGaleria();
    if (typeof IntersectionObserver === "undefined") return;
    galeriaTintas.observador = new IntersectionObserver((entradas) => {
        if (entradas.some((e) => e.isIntersecting) && !document.querySelector("[data-galeria-mais]")?.hidden) desenharGaleria({ mais: true });
    }, { rootMargin: "0px 0px 700px 0px" });
    galeriaTintas.observador.observe(document.querySelector("[data-galeria-mais]"));
}

document.addEventListener("input", (evento) => {
    if (!evento.target.matches || !evento.target.matches("[data-galeria-procura]")) return;
    galeriaTintas.procura = evento.target.value;
    clearTimeout(galeriaTintas.temporizador);
    galeriaTintas.temporizador = setTimeout(() => desenharGaleria(), 140);
});

document.addEventListener("change", (evento) => {
    if (!evento.target.matches || !evento.target.matches("[data-galeria-ordem]")) return;
    galeriaTintas.ordem = evento.target.value;
    desenharGaleria();
});

document.addEventListener("keydown", (evento) => {
    if (evento.key !== "Escape" || !evento.target.matches || !evento.target.matches("[data-galeria-procura]") || !evento.target.value) return;
    evento.preventDefault();
    evento.target.value = "";
    galeriaTintas.procura = "";
    desenharGaleria();
});

document.addEventListener("click", (evento) => {
    const alvo = evento.target;
    if (!alvo.closest) return;
    const status = alvo.closest("[data-galeria-status]");
    if (status) {
        galeriaTintas.status = status.dataset.galeriaStatus;
        status.parentElement.querySelectorAll(".segmento").forEach((b) => {
            b.classList.toggle("ativo", b === status);
            b.setAttribute("aria-pressed", String(b === status));
        });
        return desenharGaleria();
    }
    const acao = alvo.closest('[data-acao="galeria-mais"], [data-acao="galeria-limpar"]');
    if (!acao) return;
    if (acao.dataset.acao === "galeria-mais") return desenharGaleria({ mais: true });
    galeriaTintas.procura = "";
    galeriaTintas.status = "todas";
    const campo = document.querySelector("[data-galeria-procura]");
    if (campo) { campo.value = ""; campo.focus(); }
    document.querySelectorAll("[data-galeria-status]").forEach((b) => {
        b.classList.toggle("ativo", b.dataset.galeriaStatus === "todas");
        b.setAttribute("aria-pressed", String(b.dataset.galeriaStatus === "todas"));
    });
    desenharGaleria();
});

/** A ficha da arte (diálogo): a imagem grande e, ao lado, o que a tela sabe dela no recorte. */
function htmlFichaDaArte(a) {
    const { catalogo } = tintasDesenhado;
    const url = `/artes/${encodeURIComponent(a.estrutura)}`;
    const linhas = a.tintas.map((t) => {
        const info = catalogo.get(t.item) || {};
        const requisicao = t.requisitada
            ? `<span class="tinta-requisitada">requisitada</span>`
            : `<span class="tinta-sem-requisicao" title="${escapar(AJUDA_REQUISITADA)}">sem requisição</span>`;
        return `<tr><td class="ficha-torre">${escapar(t.posicoes || (info.tipo === "verniz" ? "Verniz" : "-"))}</td>
            <td><button type="button" class="tinta-codigo" data-painel-filtro="tinta" data-valor="${escapar(t.item)}" title="Ver só as OPs com ${escapar(t.item)}">${escapar(t.item)}</button></td>
            <td>${escapar(info.descricao || "-")}</td><td>${requisicao}</td></tr>`;
    }).join("");
    const resto = a.ops - a.lista_ops.length;
    return `<div class="arte-visualizador arte-ficha">
        <div class="arte-topo">
            <div class="arte-titulo"><span class="ficha-rotulo">Ficha da arte</span>
                <b class="ficha-codigo">${escapar(a.estrutura)}</b>
                <small class="texto-suave">${escapar([textoStatusArte(a.status), a.cliente, a.produto].filter(Boolean).join(" · "))}</small></div>
            <div class="arte-acoes">
                <button type="button" class="botao botao-contorno botao-pequeno" data-acao="arte-zoom" aria-pressed="false">Tamanho real</button>
                <a class="botao botao-contorno botao-pequeno" href="${url}" target="_blank" rel="noopener">Abrir em nova aba</a>
                <button type="button" class="botao botao-pequeno" data-acao="fechar-arte">Fechar</button>
            </div>
        </div>
        <div class="ficha-corpo">
            <div class="arte-imagem" data-arte-area>
                <img src="${url}" alt="Arte ${escapar(a.estrutura)}" data-arte-img>
                <p class="arte-carregando texto-suave" data-arte-aviso>Carregando a arte…</p>
            </div>
            <div class="ficha-dados">
                <dl class="ficha-numeros">
                    <div><dt>OPs no recorte</dt><dd>${formatarNumero(a.ops)}</dd></div>
                    <div><dt>Rodou por último</dt><dd>${a.ultima ? escapar(dataBr(a.ultima)) : "-"}</dd></div>
                    <div><dt>OP mais recente</dt><dd>${a.op_recente ? `<a href="#/op/${encodeURIComponent(a.op_recente)}">${escapar(a.op_recente)}</a>` : "-"}</dd></div>
                </dl>
                <h3>Tintas na arte ${htmlAjuda(AJUDA_NA_ARTE)}</h3>
                ${a.tintas.length ? `<table class="ficha-tintas"><thead><tr><th>Torre</th><th>Tinta</th><th>Descrição</th>
                    <th>Requisição ${htmlAjuda(AJUDA_REQUISITADA)}<span class="ficha-op-ref">OP ${escapar(a.op_recente || "")}</span></th></tr></thead><tbody>${linhas}</tbody></table>`
                    : '<p class="vazio">Sem tintas cadastradas na arte.</p>'}
                <h3>OPs com esta arte</h3>
                <ul class="ficha-ops">${a.lista_ops.map((op) => `<li><a href="#/op/${encodeURIComponent(op)}">${escapar(op)}</a></li>`).join("")}
                    ${resto > 0 ? `<li class="texto-suave">e mais ${formatarNumero(resto)}</li>` : ""}</ul>
            </div>
        </div>
    </div>`;
}

function htmlTintasVisuais(d, p) {
    if (d.indisponivel) {
        tintasDesenhado = { d: null, p, catalogo: new Map() };
        return `<section class="cartao secao setup-indisponivel" role="status">
            <h2>Estes dados vêm só do banco</h2>
            <p>${escapar(d.indisponivel)} Com o sistema ligado ao banco, a tela aparece completa.</p>
        </section>`;
    }
    tintasDesenhado = { d, p, catalogo: new Map(d.tintas.itens.map((t) => [t.item, t])) };
    const k = d.kpis;
    const comPeriodo = Boolean(d.periodo.inicio);
    const principal = d.tintas.itens[0];
    const frase = !k.ops
        ? "Nenhuma OP com estes filtros."
        : !k.ops_com_tintas
            ? `${contagem(k.ops, "OP", "OPs")} no recorte, sem tintas cadastradas na arte.`
            : `${contagem(k.ops, comPeriodo ? "OP rodou" : "OP", comPeriodo ? "OPs rodaram" : "OPs")}${comPeriodo ? " no período" : ""}, com ${contagem(k.artes, "arte", "artes")} e ${contagem(k.tintas, "tinta ou verniz", "tintas e vernizes")}; a mais presente é ${principal.item}${principal.descricao ? ` (${principal.descricao})` : ""}, na arte de ${contagem(principal.ops_na_arte, "OP", "OPs")}.`;
    const requisitado = textoRequisitado(k.requisitado);
    const kpis = `<div class="kpis-painel kpis-perdas" aria-label="Indicadores">
        ${grafKpi({ rotulo: "OPs", valor: k.ops, neutro: true, observacao: comPeriodo ? "que rodaram no período" : "do filtro (rodaram ou não)",
            ajuda: "Com um período, as OPs que rodaram nele (produção no sistema de produção). Em \"Tudo\", as OPs do filtro, inclusive as que ainda não rodaram (use Status = Abertas para ver o que vai rodar)." })}
        ${grafKpi({ rotulo: `Artes ${logoMini("apontamentos")}`, valor: k.artes, neutro: true, observacao: k.artes_novas ? `${contagem(k.artes_novas, "arte nova", "artes novas")}` : "nenhuma arte nova",
            ajuda: `Artes (estruturas) diferentes das OPs do recorte. ${k.ops_sem_arte ? `${contagem(k.ops_sem_arte, "OP não tem", "OPs não têm")} arte lida (OP antiga ou sem estrutura no ERP).` : ""}` })}
        ${grafKpi({ rotulo: `Tintas e vernizes ${logoMini("apontamentos")}`, valor: k.tintas, neutro: true, observacao: "nas artes do recorte", ajuda: AJUDA_NA_ARTE })}
        ${grafKpi({ rotulo: `OPs com tinta requisitada ${logoMini("apontamentos")}`, valor: k.ops_com_requisicao, neutro: true,
            observacao: requisitado ? `${requisitado} requisitados` : "nenhuma requisição para as OPs", ajuda: AJUDA_REQUISITADA })}
    </div>`;
    const visiveis = d.tintas.itens.slice(0, d.tintas.limite);
    const barras = visiveis.map((t) => ({
        nome: t.item, detalhe: [t.descricao, t.tipo === "verniz" ? "verniz" : "", t.ops_requisitada ? `requisitada em ${contagem(t.ops_requisitada, "OP", "OPs")}` : ""].filter(Boolean).join(" · "),
        valor: t.ops_na_arte, texto: contagem(t.ops_na_arte, "OP", "OPs"),
        titulo: `${t.item}: na arte de ${contagem(t.ops_na_arte, "OP", "OPs")}${t.ops_requisitada ? `, requisitada para ${contagem(t.ops_requisitada, "OP", "OPs")} (${textoRequisitado(t.requisitado)})` : ""}`,
        atributos: `data-painel-filtro="tinta" data-valor="${escapar(t.item)}"`, ativo: filtroTem(p.tinta, t.item),
    }));
    const expandido = Boolean(p.ranking_limite);
    const rodape = expandido
        ? '<button type="button" class="botao-link" data-painel-param="ranking_limite" data-valor="">Ver menos</button>'
        : d.tintas.total > visiveis.length
            ? `<button type="button" class="botao-link" data-painel-param="ranking_limite" data-valor="${RANKING_EXPANDIDO}">Ver mais (${formatarNumero(Math.min(d.tintas.total, Number(RANKING_EXPANDIDO)))} tintas)</button>` : "";
    const colunasOp = [{ titulo: "OP" }, { titulo: `Arte ${logoMini("apontamentos")}` }, { titulo: `Tintas na arte ${logoMini("apontamentos")}`, semFiltro: true },
        { titulo: "Rodou" }, { titulo: "Máquinas" }, { titulo: "Faca" }, { titulo: "Cliente" }, { titulo: "Produto" }];
    const linhasOp = d.lista.itens.map((i) => `<tr>
        <td data-valor="${escapar(i.op)}">${linkOp(i.op)}${i.status && i.status !== "ENCERRADA" ? ` <span class="chip chip-pequeno">${escapar(NOME_STATUS[i.status] || i.status)}</span>` : ""}</td>
        <td data-valor="${escapar(i.arte || "")}">${i.arte
            ? `<button type="button" class="botao-link" data-arte-estrutura="${escapar(i.arte)}" data-arte-status="${escapar(i.status_arte || "")}" title="Ver a arte">${escapar(i.arte)}</button>${i.status_arte ? ` <small class="texto-suave">${escapar(textoStatusArte(i.status_arte))}</small>` : ""}`
            : '<span class="texto-suave">sem arte</span>'}</td>
        <td class="celula-tintas">${htmlListaDeTintas(i.tintas, { compacta: true })}</td>
        <td data-valor="${escapar(i.ate || "")}">${escapar(periodoDaOp(i))}</td>
        <td>${escapar(i.maquinas.join(", ") || "-")}</td>
        <td>${escapar(i.faca || "-")}</td><td>${escapar(i.cliente || "-")}</td><td>${escapar(i.produto || "-")}</td></tr>`);
    const limiteLista = d.lista.total > d.lista.itens.length
        ? ` Mostrando as ${formatarNumero(d.lista.itens.length)} que rodaram mais recentemente de ${formatarNumero(d.lista.total)}: filtre para ver as outras.` : "";
    const atalhoAbertas = p.status === "abertas" && p.periodo === "tudo" ? ""
        : '<button type="button" class="botao botao-contorno botao-pequeno" data-acao="tintas-abertas" title="Todas as OPs abertas (inclusive as que ainda não rodaram): as tintas que vão ser usadas">Tintas das OPs abertas</button>';
    return `<section class="cartao veredito" aria-label="Resumo"><p class="veredito-frase">${escapar(frase)}</p>${atalhoAbertas}</section>
        ${htmlVisual("kpis", "Indicadores", "", kpis, { classe: "visual-kpis", dados: dadosDoVisualTintas })}
        <div class="grade-visuais">
            ${htmlVisual("artes", `Artes <span class="contagem-titulo">${formatarNumero(d.artes.total)}</span>`,
                "Uma por arte (estrutura) das OPs do recorte, com as tintas na ordem das torres (as da OP mais recente que usou a arte). A imagem é a da pasta das artes, a mesma da visualização da arte do Apontamentos. Procurar, status e ordem não pedem nada ao servidor: valem sobre as artes já mostradas. Clique na arte para abrir a ficha.",
                htmlGaleriaDeArtes(d.artes), { classe: "visual-largo", dados: dadosDoVisualTintas })}
            ${htmlVisual("tintas", "Tintas mais usadas",
                `Em quantas OPs do recorte cada tinta está na arte; no detalhe, para quantas foi requisitada. Clique numa tinta para ver só as OPs dela (Ctrl+clique soma mais de uma). ${AJUDA_REQUISITADA}`,
                `<div class="ranking-barras ${expandido ? "expandido" : ""}">${grafBarras(barras, { classe: "producao", vazio: "Nenhuma tinta nas artes destas OPs." })}</div>
                <div class="ranking-rodape"><span class="texto-suave">Mostrando ${formatarNumero(visiveis.length)} de ${formatarNumero(d.tintas.total)}</span>${rodape}</div>`,
                { classe: "visual-largo", dados: dadosDoVisualTintas })}
            ${htmlVisual("lista", `Por OP <span class="contagem-titulo">${formatarNumero(d.lista.total)}</span>`,
                `Uma linha por OP, das que rodaram mais recentemente: a arte e as tintas dela. ${AJUDA_NA_ARTE}${limiteLista}`,
                htmlTabelaExpansivel(colunasOp, linhasOp, "Nenhuma OP com estes filtros.", 15, "tintas-ops"),
                { classe: "visual-largo visual-lista-ops", dados: dadosDoVisualTintas })}
        </div>`;
}

/** "02/09 a 30/09/2026", "30/09/2026" ou "ainda não rodou". */
function periodoDaOp(i) {
    if (!i.de && !i.ate) return "ainda não rodou";
    return i.de && i.ate && i.de !== i.ate ? `${dataBr(i.de)} a ${dataBr(i.ate)}` : dataBr(i.ate || i.de);
}

/** Cabeçalho e linhas de cada visual, para a tabela ("Ver como tabela"), o CSV e o Excel. A aba "OP × tinta" (uma
 *  linha por tinta de cada OP, a melhor para filtrar no Excel) sai da lista por OP: id "linhas", só na exportação. */
function dadosDoVisualTintas(id) {
    const { d } = tintasDesenhado;
    if (!d) return { cabecalho: [], linhas: [] };
    const descricao = (item) => (tintasDesenhado.catalogo.get(item) || {}).descricao || "";
    const tipo = (item) => (tintasDesenhado.catalogo.get(item) || {}).tipo || "tinta";
    const tintasEmTexto = (tintas) => tintas.map((t) => `${t.posicoes ? `${t.posicoes} ` : ""}${t.item}${t.na_arte ? "" : " (fora da arte)"}`).join(" | ");
    if (id === "kpis") {
        const k = d.kpis;
        return { arquivo: "tintas-indicadores", cabecalho: ["Indicador", "Valor"], linhas: [
            ["OPs", k.ops], ["OPs com arte", k.ops_com_arte], ["OPs sem arte lida", k.ops_sem_arte], ["Artes", k.artes], ["Artes novas", k.artes_novas],
            ["Tintas e vernizes nas artes", k.tintas], ["OPs com tinta requisitada", k.ops_com_requisicao],
            ["Tinta requisitada para as OPs", textoRequisitado(k.requisitado) || "-"]] };
    }
    if (id === "tintas") return { arquivo: "tintas", cabecalho: ["Tinta", "Descrição", "Tipo", "OPs com a tinta na arte", "OPs com requisição", "Requisitado para as OPs"],
        linhas: d.tintas.itens.map((t) => [t.item, t.descricao || "", t.tipo, t.ops_na_arte, t.ops_requisitada, textoRequisitado(t.requisitado)]) };
    if (id === "artes") return { arquivo: "tintas-artes", cabecalho: ["Arte (estrutura)", "Status da arte", "OPs", "OP mais recente", "Última vez que rodou", "Cliente", "Produto", "Tintas (torre e código)", "OPs (até 12)"],
        linhas: d.artes.itens.map((a) => [a.estrutura, textoStatusArte(a.status), a.ops, a.op_recente, dataBr(a.ultima), a.cliente || "", a.produto || "",
            tintasEmTexto(a.tintas), a.lista_ops.join(", ")]) };
    if (id === "lista") return { arquivo: "tintas-por-op", cabecalho: ["OP", "Status", "Arte", "Status da arte", "Tintas (torre e código)", "Nº de tintas na arte",
        "Tintas requisitadas", "Rodou de", "Rodou até", "Máquinas", "Faca", "Cliente", "Produto", "Planta"],
        linhas: d.lista.itens.map((i) => [i.op, NOME_STATUS[i.status] || i.status || "", i.arte || "", textoStatusArte(i.status_arte), tintasEmTexto(i.tintas),
            i.tintas.filter((t) => t.na_arte).length, i.tintas.filter((t) => t.requisitada).map((t) => t.item).join(", "),
            dataBr(i.de), dataBr(i.ate), i.maquinas.join(", "), i.faca || "", i.cliente || "", i.produto || "", i.planta || ""]) };
    if (id === "linhas") return { arquivo: "tintas-op-x-tinta", cabecalho: ["OP", "Status", "Arte", "Torre e lado", "Tinta", "Descrição", "Tipo", "Na arte",
        "Requisitada", "Quantidade requisitada", "Unidade", "Lotes", "Rodou de", "Rodou até", "Máquinas", "Faca", "Cliente", "Produto"],
        linhas: d.lista.itens.flatMap((i) => i.tintas.map((t) => [i.op, NOME_STATUS[i.status] || i.status || "", i.arte || "", t.posicoes || "", t.item,
            descricao(t.item), tipo(t.item), t.na_arte ? "Sim" : "Não", t.requisitada ? "Sim" : "Não", t.quantidade ?? "", (t.unidade || "").toLowerCase(),
            t.lotes || "", dataBr(i.de), dataBr(i.ate), i.maquinas.join(", "), i.faca || "", i.cliente || "", i.produto || ""])) };
    return { cabecalho: [], linhas: [] };
}

/** Abas extras do "Exportar para Excel" desta tela (além de uma por visual): a lista longa OP × tinta. */
function abasExtrasDasTintas() {
    const { arquivo, cabecalho, linhas } = dadosDoVisualTintas("linhas");
    return cabecalho.length ? [{ nome: "OP × tinta", arquivo, cabecalho, linhas }] : [];
}

/** Clique numa miniatura (galeria) ou no código da arte (lista): abre a arte em tamanho grande. */
function abrirArteDaGaleria(botao) {
    const estrutura = botao.dataset.arteEstrutura;
    const arte = { titulo: `Arte ${estrutura}`, estrutura, status: botao.dataset.arteStatus || "", url: `/artes/${encodeURIComponent(estrutura)}` };
    const daGaleria = tintasDesenhado.d && tintasDesenhado.d.artes.itens.find((a) => a.estrutura === estrutura);
    abrirVisualizadorArte(arte, daGaleria ? htmlFichaDaArte(daGaleria) : undefined);
}

// Imagem que não está na pasta das artes: o cartão mostra o aviso no lugar dela; a que chegou aparece suave
// (movimento.css §16). "error" e "load" não sobem: captura.
document.addEventListener("error", (evento) => {
    const img = evento.target;
    if (img && img.matches && img.matches(".arte-prova img")) img.closest(".arte-prova").classList.add("sem-imagem");
}, true);
document.addEventListener("load", (evento) => {
    const img = evento.target;
    if (img && img.matches && img.matches(".arte-prova img")) img.closest(".arte-prova").classList.add("carregada");
}, true);
