/*
 * views_materiais.js - arte, tintas e lotes da OP.
 *
 * - Página da OP: botão "Ver arte" (visualizador na própria página) e o cartão "Arte, tintas e lotes"
 *   (op.materiais, de /api/ops/<n>): tintas e verniz da arte na ordem das torres, lotes produzidos e materiais
 *   consumidos com lote. Cada tinta/material e cada lote é um link para a lista de OPs filtrada.
 * - Lista de OPs filtrada por material= ou lote=: o filtro aparece como chip na barra de filtros e a coluna diz o
 *   que cada OP fez com ele (produziu, consumiu, só na arte).
 * Só o banco tem esses dados; sem ele o cartão diz por quê.
 */

const ICONE_ARTE = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="9" cy="10" r="2"/><path d="m21 16-5-5-9 9"/></svg>';
const LADOS_DA_TINTA = { F: "Frente", V: "Verso" };

/** Links da lista de OPs: um material ou lote não deve ser escondido pela planta do cabeçalho. */
function linkDoMaterial(codigo) {
    return `#/busca?material=${encodeURIComponent(codigo)}${sufixoTodasAsPlantas()}`;
}

/** Lote: a página dele na Rastreabilidade (de onde veio, para onde foi, NFs). A lista de OPs do lote continua em
 * #/busca?lote= (pesquisa e sugestões). */
function linkDoLote(lote) {
    return `#/rastreio?lote=${encodeURIComponent(lote)}`;
}

/** 2.932 + "KG" -> "2,932 kg"; 441000 + "UN" -> "441.000 un". */
function formatarQuantidadeMaterial(quantidade, unidade) {
    if (quantidade === null || quantidade === undefined) return "-";
    return `${formatarNumero(quantidade)}${unidade ? ` ${escapar(unidade.toLowerCase())}` : ""}`;
}

/** "ARTE REPETIÇÃO" -> "Repetição"; "ARTE NOVA" -> "Nova". */
function textoStatusArte(status) {
    const texto = String(status || "").replace(/^ARTE\s+/i, "").trim().toLowerCase();
    return texto ? texto[0].toUpperCase() + texto.slice(1) : "";
}

function htmlTintasDaArte(tintas) {
    if (!tintas.length) return '<p class="vazio">A arte não tem tintas cadastradas no ERP.</p>';
    const linhas = tintas.map((t) => `<tr>
        <td class="materiais-torre">${t.tipo === "verniz" ? '<span class="texto-suave">Verniz</span>' : escapar(t.posicao || "-")}</td>
        <td><a href="${linkDoMaterial(t.item)}" title="Ver as OPs que usam ${escapar(t.item)}"><b>${escapar(t.item)}</b></a>
            <small class="sub">${escapar(t.descricao || "")}</small></td>
        <td>${escapar(LADOS_DA_TINTA[t.lado] || t.lado || "-")}</td>
    </tr>`).join("");
    return `<div class="tabela-rolagem"><table class="tabela-compacta tabela-tintas">
        <thead><tr><th>Torre</th><th>Tinta / verniz</th><th>Lado</th></tr></thead><tbody>${linhas}</tbody></table></div>`;
}

function htmlLotesProduzidos(produzidos) {
    if (!produzidos.length) return '<p class="vazio">Nenhum lote de produto acabado lançado ainda.</p>';
    const linhas = produzidos.map((p) => `<tr>
        <td><a href="${linkDoLote(p.lote)}" title="Rastrear este lote: NFs e clientes"><b>${escapar(p.lote)}</b></a></td>
        <td class="numero">${formatarQuantidadeMaterial(p.quantidade, p.unidade)}</td>
        <td>${escapar(p.data || "-")}</td>
    </tr>`).join("");
    return `<div class="tabela-rolagem"><table class="tabela-compacta">
        <thead><tr><th>Lote</th><th class="numero">Quantidade</th><th>Entrada</th></tr></thead><tbody>${linhas}</tbody></table></div>`;
}

function htmlMateriaisConsumidos(consumidos) {
    const linhas = consumidos.map((c) => `<tr>
        <td data-valor="${escapar(c.item)}"><a href="${linkDoMaterial(c.item)}" title="Ver as OPs que usaram ${escapar(c.item)}"><b>${escapar(c.item)}</b></a>
            ${c.tipo ? `<span class="materiais-tipo">${c.tipo}</span>` : ""}<small class="sub">${escapar(c.descricao || "")}</small></td>
        <td data-valor="${escapar(c.lote || "")}">${c.lote ? `<a href="${linkDoLote(c.lote)}" title="Rastrear este lote: fornecedor, NF e outras OPs">${escapar(c.lote)}</a>`
            : '<span class="texto-suave" title="Item sem controle de lote">sem lote</span>'}</td>
        <td class="numero" data-valor="${c.quantidade ?? ""}">${formatarQuantidadeMaterial(c.quantidade, c.unidade)}</td>
        <td>${escapar(c.data || "-")}</td>
    </tr>`);
    return htmlTabelaExpansivel([{ titulo: "Material" }, { titulo: "Lote" }, { titulo: "Quantidade", numerica: true }, { titulo: "Requisição" }],
        linhas, "Nenhuma requisição de material com esta OP.", 8, "op-materiais");
}

/** O cartão inteiro da página da OP. */
function htmlArteTintasLotes(op) {
    const m = op.materiais;
    if (!m) return "";
    const exportar = m.disponivel ? `<button type="button" class="botao botao-contorno botao-pequeno" data-acao="materiais-exportar" title="Baixa um arquivo do Excel com as tintas da arte, os lotes produzidos e os materiais consumidos desta OP">${ICONES.baixar} Exportar para Excel</button>` : "";
    const titulo = `<div class="cartao-titulo"><span>Arte, tintas e lotes ${htmlAjuda("Do ERP (Apontamentos): a arte da OP, as tintas e o verniz cadastrados na estrutura da arte, na ordem das torres, os lotes de produto acabado que a OP produziu e os materiais requisitados para ela, com o lote. Clique numa tinta, material ou lote para ver todas as OPs que usaram. Tinta que saiu para o centro de custo (sem dizer a OP) não aparece em \"Materiais consumidos\": veja a Rastreabilidade da OP.")}</span>${exportar}</div>`;
    if (!m.disponivel) {
        return `<div class="cartao secao secao-materiais">${titulo}<p class="vazio">${escapar(m.indisponivel)}</p></div>`;
    }
    const arte = m.arte
        ? `<div class="materiais-arte">
            <span>Arte <b class="copiavel" data-copiar="${escapar(m.arte.estrutura)}" title="Clique para copiar" tabindex="0">${escapar(m.arte.estrutura)}</b></span>
            ${m.arte.status ? `<span class="chip chip-estatico">${escapar(textoStatusArte(m.arte.status))}</span>` : ""}
        </div>`
        : '<p class="materiais-arte texto-suave">O ERP não tem a arte desta OP.</p>';
    return `<div class="cartao secao secao-materiais">
        ${titulo}
        ${arte}
        <div class="materiais-grade">
            <div data-exportar-nome="Tintas da arte"><h3 class="materiais-subtitulo">Tintas da arte</h3>${htmlTintasDaArte(m.tintas)}</div>
            <div data-exportar-nome="Lotes produzidos"><h3 class="materiais-subtitulo">Lotes produzidos ${logoMini("apontamentos")}</h3>${htmlLotesProduzidos(m.produzidos)}</div>
        </div>
        <h3 class="materiais-subtitulo materiais-subtitulo-consumidos">Materiais consumidos ${logoMini("apontamentos")}
            <small class="texto-suave">requisições − devoluções</small></h3>
        <div data-exportar-nome="Materiais consumidos">${htmlMateriaisConsumidos(m.consumidos)}</div>
    </div>`;
}

/** "Exportar para Excel" do cartão: as três tabelas (tintas, lotes produzidos, materiais consumidos) e a arte. */
function exportarMateriaisDaOp(botao) {
    const cartao = botao.closest(".secao-materiais");
    if (!cartao || !opAtual) return;
    const m = opAtual.materiais;
    const filtros = [["OP", opAtual.numero], ["Cliente", opAtual.cliente || "-"], ["Produto", opAtual.produto || "-"],
        ["Arte (estrutura)", m && m.arte ? m.arte.estrutura : "sem arte no ERP"],
        ["Origem", "ERP (Apontamentos): tintas = cadastro da estrutura da arte; consumidos = requisições − devoluções da OP"]];
    exportarTabelasExcel(botao, cartao, `Arte, tintas e lotes · OP ${opAtual.numero}`, `op-${opAtual.numero}-tintas-lotes`, filtros);
}

/** Conteúdo do diálogo "Ver arte": título ("Arte da OP 900001"), a estrutura e o status da arte e o endereço da imagem
 *  (/api/ops/<n>/arte na página da OP; /artes/<estrutura> na galeria da tela Tintas). */
function htmlVisualizadorArte({ titulo, estrutura, status, url }) {
    return `<div class="arte-visualizador">
        <div class="arte-topo">
            <div class="arte-titulo"><b>${escapar(titulo)}</b>
                <small class="texto-suave">${escapar(estrutura)}${status ? ` · ${escapar(textoStatusArte(status))}` : ""}</small></div>
            <div class="arte-acoes">
                <button type="button" class="botao botao-contorno botao-pequeno" data-acao="arte-zoom" aria-pressed="false">Tamanho real</button>
                <a class="botao botao-contorno botao-pequeno" href="${url}" target="_blank" rel="noopener">Abrir em nova aba</a>
                <button type="button" class="botao botao-pequeno" data-acao="fechar-arte">Fechar</button>
            </div>
        </div>
        <div class="arte-imagem" data-arte-area>
            <img src="${url}" alt="Arte ${escapar(estrutura)}" data-arte-img>
            <p class="arte-carregando texto-suave" data-arte-aviso>Carregando a arte…</p>
        </div>
    </div>`;
}

/** Célula "o que a OP fez" com o material / lote do filtro. */
function htmlUsoDoFiltro(uso) {
    if (!uso) return '<span class="texto-suave">-</span>';
    if (uso.papel === "na_ficha") return '<span class="texto-suave" title="Na ficha da arte, sem requisição para esta OP">Na arte</span>';
    const rotulo = uso.papel === "produziu" ? "Produziu" : "Consumiu";
    return `<span class="uso-${uso.papel}">${rotulo}</span> <b>${formatarQuantidadeMaterial(uso.quantidade, uso.unidade)}</b>`;
}

/* ------------------------------ Entregas em paletes (3D) ------------------------------ */

/**
 * Entregas em paletes (página da OP): uma cena pequena (um palete com a arte da OP no tampo, no piso da expedição,
 * com a faixa de segurança e uma máquina de colagem atrás) e, ao lado, os números dos paletes reais das entregas (CPA, da
 * carga). Antes eram até 40 paletes desenhados: poluía e não mostrava todos (pedido do usuário, 2026-11-11).
 */
function htmlPaletesOP(op, entregas) {
    if (!entregas || !entregas.disponivel || entregas.erro) return "";
    const porPalete = new Map();
    entregas.lancamentos.forEach((l) => {
        if (l.cancelado || !l.palete) return;
        const p = porPalete.get(l.palete) || { palete: l.palete, quantidade: 0, quando: l.quando, nf: l.nf, sem_nf: l.sem_nf };
        p.quantidade += l.quantidade || 0;
        porPalete.set(l.palete, p);
    });
    const paletes = [...porPalete.values()].sort((a, b) => (a.quando || "").localeCompare(b.quando || ""));
    if (!paletes.length) return "";
    const semNf = paletes.filter((p) => p.sem_nf), comNf = paletes.length - semNf.length;
    const total = paletes.reduce((a, p) => a + p.quantidade, 0), ultimo = paletes[paletes.length - 1];
    const arte = op.materiais && op.materiais.arte ? `/api/ops/${encodeURIComponent(op.numero)}/arte` : null;

    // A cena (unidades da planta): máquina de colagem ao fundo, faixa amarela, o palete na frente.
    const L = 120, P = 100, ESTRADO = 14, CARGA = 96, px = 70, py = 120, M = 5;
    const tampo = pontoIso(px + M, py + M, ESTRADO + CARGA);
    const imagem = arte
        ? `<image href="${arte}" width="${L - 2 * M}" height="${P - 2 * M}" preserveAspectRatio="xMidYMid slice"
            transform="matrix(${PLANTA_COS.toFixed(4)} 0.5 ${(-PLANTA_COS).toFixed(4)} 0.5 ${tampo[0]} ${tampo[1]})"/>` : "";
    const cena = `
        <polygon class="paletes-piso" points="${poligonoPlanta([[0, 0, 0], [300, 0, 0], [300, 260, 0], [0, 260, 0]])}"/>
        <polygon class="paletes-faixa" points="${poligonoPlanta([[0, 92, 0], [300, 92, 0], [300, 100, 0], [0, 100, 0]])}"/>
        ${caixaSvgPlanta({ x: 10, y: 10, w: 280, h: 46, z0: 0, z1: 34, tom: "máquina de colagem" })}
        ${caixaSvgPlanta({ x: 30, y: 18, w: 90, h: 30, z0: 34, z1: 52, tom: "máquina de colagem" })}
        ${caixaSvgPlanta({ x: px, y: py, w: L, h: P, z0: 0, z1: ESTRADO, tom: "estrado" })}
        ${caixaSvgPlanta({ x: px + M, y: py + M, w: L - 2 * M, h: P - 2 * M, z0: ESTRADO, z1: ESTRADO + CARGA, tom: "carga" })}
        ${imagem}`;
    const esq = pontoIso(0, 260, 0)[0] - 6, dir = pontoIso(300, 0, 0)[0] + 6;
    const topo = pontoIso(px, py, ESTRADO + CARGA)[1] - 10, baixo = pontoIso(300, 260, 0)[1] + 6;
    const linha = (rotulo, valor, classe = "") => `<div class="paletes-linha ${classe}"><span>${rotulo}</span><b>${valor}</b></div>`;
    return `<div class="titulo-secao"><h2>Entregas em paletes${htmlAjuda("Os paletes lançados no CPA desta OP (lidos na carga, sem os cancelados). \"Sem NF\" = palete ainda no estoque sem nota fiscal: fica fora do CPA. O desenho é ilustrativo, com a arte da OP no tampo; clique nele para abrir a arte. A lista palete a palete está em Registros da OP, Entregas (CPA).")}</h2></div>
        <div class="cartao secao paletes-cartao">
            <svg class="paletes-svg" viewBox="${esq} ${topo} ${dir - esq} ${baixo - topo}" role="img"
                aria-label="${escapar(`Palete com a arte da OP ${op.numero}`)}"${arte ? ' data-acao="ver-arte"' : ""}>${cena}</svg>
            <div class="paletes-numeros">
                <div class="paletes-total"><b>${formatarNumero(paletes.length)}</b> ${paletes.length === 1 ? "palete" : "paletes"}</div>
                ${linha("Lançado nos paletes", formatarNumero(total))}
                ${linha("Média por palete", formatarNumero(Math.round(total / paletes.length)))}
                ${linha("Último palete", ultimo.quando ? dataBr(ultimo.quando.slice(0, 10)) : "-")}
                ${semNf.length
                    ? linha("Sem NF (no estoque, fora do CPA)", `${formatarNumero(semNf.length)} de ${formatarNumero(paletes.length)}`, "paletes-sem-nf")
                    : linha("Com nota fiscal", `${formatarNumero(comNf)} de ${formatarNumero(paletes.length)}`)}
                <button type="button" class="botao botao-contorno botao-pequeno" data-registro-tipo="entrega" data-rolar-registros>Ver palete a palete</button>
            </div>
        </div>`;
}
