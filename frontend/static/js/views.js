/*
 * views.js - transforma dados em HTML.
 *
 * Cada função "html..." recebe dados e devolve um texto HTML. Nenhuma delas mexe na
 * página: quem coloca o HTML na tela é o app.js. Isso deixa tudo fácil de testar e ler.
 */

/* ------------------------------ Utilitários ------------------------------ */

/** 1250 -> "1.250" (padrão brasileiro). */
function formatarNumero(numero) {
    if (numero === null || numero === undefined || numero === "" || !Number.isFinite(Number(numero))) return "-";
    return Number(numero).toLocaleString("pt-BR");
}

/**
 * Horas decimais -> "10h30" (abaixo de 1 h, "45 min"). Requisito: horas nunca com vírgula
 * ("10,5 h") na tela. Só a leitura muda: a API e o Exportar continuam com as horas decimais.
 */
function horasMinutos(horas) {
    if (horas === null || horas === undefined || horas === "" || !Number.isFinite(Number(horas))) return "-";
    const total = Math.round(Math.abs(Number(horas)) * 60), sinal = Number(horas) < 0 && total ? "−" : "";
    const h = Math.floor(total / 60), m = total % 60;
    return h ? `${sinal}${formatarNumero(h)}h${String(m).padStart(2, "0")}` : `${sinal}${m} min`;
}

/**
 * Duração para o Excel e para o "Ver como tabela": SEMPRE em horas e minutos, nunca decimal. O exportar.py transforma
 * "10h30" e "45 min" em tempo de verdade no Excel ([h]:mm, que soma). Vazio = sem dado.
 */
function tempoHoras(horas) {
    return horas === null || horas === undefined || horas === "" ? "" : horasMinutos(horas);
}

function tempoMinutos(minutos) {
    return minutos === null || minutos === undefined || minutos === "" ? "" : horasMinutos(Number(minutos) / 60);
}

/** 8 -> "+8"; -66793 -> "−66.793". */
function formatarSinal(numero) {
    if (numero === null || numero === undefined || numero === "" || !Number.isFinite(Number(numero))) return "-";
    if (numero > 0) return `+${formatarNumero(numero)}`;
    if (numero < 0) return `−${formatarNumero(Math.abs(numero))}`;
    return "0";
}

/** 72.5 -> "72,5%". Sem percentual (sem planejado) mostra "-". */
function formatarPercentual(percentual) {
    if (percentual === null || percentual === undefined || percentual === "" || !Number.isFinite(Number(percentual))) return "-";
    return `${Number(percentual).toLocaleString("pt-BR", { minimumFractionDigits: 1, maximumFractionDigits: 1 })}%`;
}

/**
 * Protege contra HTML dentro dos dados da base (ex.: um cliente chamado "<b>").
 * TODO texto que vem da base deve passar por aqui antes de entrar no HTML.
 */
function escapar(texto) {
    return String(texto ?? "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");
}

/** Escapa e marca (<mark>) os termos pesquisados dentro de um texto. */
function destacar(texto, termos) {
    const validos = (termos || []).filter((t) => t && t.length >= 1);
    if (!validos.length) return escapar(texto);
    const padrao = validos.map((t) => String(t).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
    // Procura no texto cru e escapa cada pedaço: procurar no texto já escapado achava "a" dentro de "&amp;".
    return String(texto ?? "").split(new RegExp(`(${padrao})`, "gi"))
        .map((pedaco, i) => (i % 2 ? `<mark>${escapar(pedaco)}</mark>` : escapar(pedaco))).join("");
}

/** Termos digitados -> lista (sem pontos de milhar em números: "313.739" vira "900001"). */
function termosDe(...textos) {
    return textos.join(" ").split(/\s+/).filter(Boolean).map((t) => (/^\d{1,3}(\.\d{3})+$/.test(t) ? t.replace(/\./g, "") : t));
}

/* --------------------- Situação (Excedida / Quebra / Dentro da margem) --------------------- */

/** Margem de referência (op.margem: { acima, abaixo, texto }; a mesma para todas as OPs) -> "3%". */
function textoMargem(mg) {
    const f = (v) => String(v).replace(".", ",");
    return mg.acima === mg.abaixo ? `${f(mg.acima)}%` : `${f(mg.acima)}% para mais e ${f(mg.abaixo)}% para menos`;
}

/** Como a margem é escolhida, para os textos que não são de uma OP só. */
function textoMargemGeral() {
    return "a margem de referência, a mesma para todas as OPs";
}

/**
 * Situação da OP vinda da API -> texto que o usuário lê, classe do CSS e explicação curta.
 * Todas com a MESMA classe neutra (convenção de cores, 2026-11-20): a situação pelo CPA é estado administrativo, sem cor.
 * A situação vem do CPA (quantidade entregue) × solicitada ± o % aceitável da OP.
 * ajuda(mg): com a margem de uma OP (op.margem), o texto fala dela; sem, explica a regra geral.
 */
const SITUACOES = {
    "EXCEDIDA": { rotulo: "Excedida", classe: "situacao-cpa",
        ajuda: (mg) => `O CPA (quantidade entregue) passou do máximo da OP: solicitada + ${mg ? textoMargem(mg) : textoMargemGeral()}.` },
    "QUEBRA": { rotulo: "Quebra", classe: "situacao-cpa",
        ajuda: (mg) => `A OP foi encerrada com o CPA abaixo do mínimo: solicitada − ${mg ? textoMargem(mg) : textoMargemGeral()}.` },
    "DENTRO DA MARGEM": { rotulo: "Dentro da margem", classe: "situacao-cpa",
        ajuda: (mg) => `O CPA está entre o mínimo e o máximo da OP: solicitada ± ${mg ? textoMargem(mg) : textoMargemGeral()}.` },
    "PENDENTE": { rotulo: "Pendente", classe: "situacao-cpa",
        ajuda: () => "Ainda sem Excedida/Quebra/Dentro: sem CPA lançado, OP aberta com o CPA abaixo do mínimo (pode crescer), OP cancelada ou sem quantidade solicitada." },
};

function situacao(status) {
    return SITUACOES[status] || SITUACOES["PENDENTE"];
}

/**
 * Status da OP no ERP (Aberta / Encerrada / Cancelada): o dado concreto que as listas, filtros e contagens
 * usam. "filtro" é o valor na URL (#/busca?status=abertas, painel ?status=...).
 */
const STATUS_OP = {
    ABERTA: { rotulo: "Aberta", plural: "Abertas", filtro: "abertas" },
    ENCERRADA: { rotulo: "Encerrada", plural: "Encerradas", filtro: "encerradas" },
    CANCELADA: { rotulo: "Cancelada", plural: "Canceladas", filtro: "canceladas" },
};
/** Valor do filtro -> rótulo (chips, histórico de pesquisas). */
const FILTROS_STATUS_OP = { abertas: "Abertas", encerradas: "Encerradas", canceladas: "Canceladas", sem_status: "Sem status no ERP" };

/* Planta (Planta Matriz × Planta Filial): o seletor do cabeçalho e as etiquetas. Os nomes e a escolha ficam em Planta
 * (store.js). A planta se escolhe num lugar só, o cabeçalho, que mostra a que vale na tela aberta. */

/** Botões Ambas | Planta Matriz | Planta Filial. `efetiva` = a planta que vale ("" = as duas). */
function htmlSegmentosPlanta(efetiva, atributo, classe = "") {
    const atual = efetiva || "ambas";
    return `<div class="segmentos ${classe}" role="group" aria-label="Planta">${Planta.OPCOES.map(([v, r]) =>
        `<button type="button" class="segmento ${v === atual ? "ativo" : ""}" ${atributo}="${v}" aria-pressed="${v === atual}">${r}</button>`).join("")}</div>`;
}

/** O mesmo, como lista (cabeçalho em tela estreita). */
function htmlSelectPlanta(efetiva, atributo) {
    const atual = efetiva || "ambas";
    return `<select ${atributo} aria-label="Planta">${Planta.OPCOES.map(([v, r]) =>
        `<option value="${v}" ${v === atual ? "selected" : ""}>${r}</option>`).join("")}</select>`;
}

/** Seletor do cabeçalho: a planta da tela aberta (um link pode trazer a sua; trocar aqui vale para todas). */
function htmlPlantaCabecalho(planta) {
    return `<span class="planta-cabecalho-rotulo">Planta</span>
        ${htmlSegmentosPlanta(planta, "data-planta-global", "segmentos-pequenos planta-segmentos")}
        ${htmlSelectPlanta(planta, "data-planta-global-select")}`;
}

/** Etiqueta da planta de uma máquina; vazio se ela não tem planta cadastrada. */
function htmlEtiquetaPlanta(chave) {
    return Planta.NOMES[chave] ? `<span class="etiqueta-planta" title="Planta da máquina">${Planta.NOMES[chave]}</span>` : "";
}

/** Plantas por onde a OP passou -> "Planta Filial" / "Planta Matriz e Planta Filial". */
function textoPlantas(plantas) {
    return (plantas || []).map((p) => Planta.NOMES[p]).filter(Boolean).join(" e ");
}

/**
 * "&planta=ambas" quando o cabeçalho tem uma planta. Vai nos links de UMA OP ou UMA máquina: a planta não
 * deve esconder nada dela (ex.: "Analisar perdas" de uma OP de Planta Matriz com Planta Filial no cabeçalho).
 */
function sufixoTodasAsPlantas() {
    const valor = Planta.paraLink("ambas");
    return valor ? `&planta=${valor}` : "";
}

/** Status da OP no ERP (op.status_op: { codigo, rotulo, encerramento }) -> chip do cabeçalho. */
function htmlStatusOp(st) {
    if (!st || !st.codigo) return "";
    const quando = st.encerramento ? ` em ${escapar(st.encerramento)}` : "";
    return `<span class="status-op status-op-${st.codigo.toLowerCase()}" title="Status da OP no ERP">${iconeMini(ICONES_FABRICA[st.codigo.toLowerCase()])}${escapar(st.rotulo)}${quando}</span>`;
}

/** Chip pequeno do status nas listas (só o código: "ABERTA"...). Sem status = "-". */
function htmlStatusCodigo(codigo) {
    const st = STATUS_OP[codigo];
    if (!st) return '<span class="texto-suave" title="O ERP não trouxe o status desta OP">-</span>';
    return `<span class="status-op status-op-mini status-op-${codigo.toLowerCase()}" title="Status da OP no ERP">${iconeMini(ICONES_FABRICA[codigo.toLowerCase()])}${st.rotulo}</span>`;
}

/** Selo (neutro) de uma situação pelo CPA: o rótulo diferencia, a cor não. */
function htmlSelo(status, mg) {
    const s = situacao(status);
    return `<span class="selo ${s.classe}" title="${escapar(s.ajuda(mg))}">${s.rotulo}</span>`;
}

/**
 * Ícone "?" com uma explicação curta. O texto aparece num balão único (#balao-ajuda, ver app.js),
 * fora dos cartões, ao passar o mouse ou ao focar com Tab.
 */
function htmlAjuda(texto) {
    return `<span class="ajuda" tabindex="0" role="note" aria-label="${escapar(texto)}">?</span>`;
}

const ICONES = {
    // Filtros (barra de ajustes): o botão que abre a folha de filtros no celular.
    filtros: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 6h9M17 6h3M4 12h3M11 12h9M4 18h11M19 18h1"/><circle cx="15" cy="6" r="2"/><circle cx="9" cy="12" r="2"/><circle cx="17" cy="18" r="2"/></svg>',
    // Rastreabilidade: um lote (o ponto) seguido até o destino pela linha.
    rastreio: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="5" cy="6" r="2.2"/><circle cx="19" cy="18" r="2.2"/><path d="M7.2 6H14a3 3 0 0 1 0 6h-4a3 3 0 0 0 0 6h6.8"/></svg>',
    resumo: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.4A8 8 0 1 1 21 12z"/><path d="M9 10h6"/><path d="M9 14h4"/></svg>',
    turno: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 12h4l3-8 4 16 3-8h4"/></svg>',
    entregas: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 7h11v9H3z"/><path d="M14 10h4l3 3v3h-7"/><circle cx="7" cy="17.5" r="1.8"/><circle cx="17" cy="17.5" r="1.8"/></svg>',
    // Atendimento: uma pilha de folhas de cartão.
    tintas: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 2.7c3.2 3.6 6 7.1 6 10.6A6 6 0 0 1 6 13.3c0-3.5 2.8-7 6-10.6z"/><path d="M9.5 14.5a2.6 2.6 0 0 0 2.5 2"/></svg>',
    atendimento: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m12 3 9 4.5-9 4.5-9-4.5z"/><path d="m3 12 9 4.5 9-4.5"/><path d="m3 16.5 9 4.5 9-4.5"/></svg>',
    paradas: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M10 9v6"/><path d="M14 9v6"/></svg>',
    oee: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3a9 9 0 1 1-8.5 6"/><path d="M12 8a4 4 0 1 1-3.8 2.7"/><path d="M12 12h.01"/></svg>',
    performance: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 18a8 8 0 1 1 16 0"/><path d="M12 18l4.5-6"/><path d="M6.5 13.5l1 .6"/><path d="M17.5 13.5l-1 .6"/><path d="M12 9v1"/></svg>',
    setup: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="13.5" r="7.5"/><path d="M12 13.5V9.5"/><path d="M12 13.5l2.8 1.8"/><path d="M10 2.5h4"/><path d="M18.5 6.5l1.5-1.5"/></svg>',
    analisePerdas: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 20h16"/><path d="M6 20V8"/><path d="M10.5 20v-7"/><path d="M15 20v-4"/><path d="M19.5 20v-2"/><path d="M6 6.5 10.5 9l4.5 3.5 4.5 2.5"/></svg>',
    busca: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>',
    copiar: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V6a2 2 0 0 1 2-2h9"/></svg>',
    estrela: '<svg viewBox="0 0 24 24" stroke="currentColor" stroke-width="2" stroke-linejoin="round" aria-hidden="true"><path d="m12 3 2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1L3.2 9.5l6.1-.9z"/></svg>',
    link: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1"/><path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/></svg>',
    imprimir: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 9V3h12v6"/><rect x="3" y="9" width="18" height="8" rx="2"/><path d="M7 14h10v7H7z"/></svg>',
    baixar: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 4v11"/><path d="m7 11 5 5 5-5"/><path d="M5 20h14"/></svg>',
    aviso: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3 2 20h20z"/><path d="M12 10v4"/><path d="M12 17.5h.01"/></svg>',
    inicio: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m3 11 9-7 9 7"/><path d="M5 10v10h14V10"/></svg>',
    lista: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M8 6h13M8 12h13M8 18h13"/><path d="M3.5 6h.01M3.5 12h.01M3.5 18h.01"/></svg>',
    maquina: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="7" width="18" height="12" rx="2"/><path d="M7 7V4h10v3"/><circle cx="12" cy="13" r="2.5"/></svg>',
    comparar: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="7" height="16" rx="1.5"/><rect x="14" y="4" width="7" height="16" rx="1.5"/></svg>',
    config: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12M20 18h0"/><circle cx="16" cy="6" r="2"/><circle cx="10" cy="12" r="2"/><circle cx="18" cy="18" r="2"/></svg>',
    perda: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6l7 7 4-4 7 7"/><path d="M21 11v5h-5"/></svg>',
    ajuda: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M9.5 9.5a2.5 2.5 0 0 1 4.9.7c0 1.7-2.4 2.3-2.4 3.8"/><path d="M12 17h.01"/></svg>',
    atualizar: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 11a8 8 0 0 0-14.5-4.5L4 8"/><path d="M4 4v4h4"/><path d="M4 13a8 8 0 0 0 14.5 4.5L20 16"/><path d="M20 20v-4h-4"/></svg>',
};

/**
 * Ícones da fábrica: o mesmo traço dos ICONES (24×24, traço 2, cantos redondos, sem preenchimento, cor = currentColor).
 * Use com moderação, pequeno junto ao rótulo (iconeMini); onde já há o logo de origem, sem ícone.
 */
const ICONES_FABRICA = {
    // Setores
    fabrica: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 20V10l5 3.5V10l5 3.5V10l5 3.5V4h3v16z"/><path d="M7 16.5h2M12 16.5h2"/></svg>',   // Fábrica (todos os setores): o telhado em dente de serra.
    impressora: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="7.5" cy="8.5" r="3.5"/><circle cx="16.5" cy="8.5" r="3.5"/><path d="M7.5 8.5h.01M16.5 8.5h.01"/><path d="M3 15.5h18"/><path d="M6 19.5h12"/></svg>',   // Impressora offset: os cilindros e a folha passando.
    corteVinco: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 3h10l-5 5z"/><rect x="3" y="10.5" width="18" height="9.5" rx="1.5"/><path d="M9 13.5v3.5"/><path d="M15 13.5v3.5"/></svg>',   // Corte e vinco: a lâmina descendo sobre a folha, com o vinco.
    colagem: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 8h12v12H4z"/><path d="M16 8l4-3v12l-4 3"/><path d="M4 8l4-3h12"/><path d="M7.5 11v6"/></svg>',   // Colagem: o cartucho montado, com a aba colada.
    destaque: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="2"/><path d="M8 8h5v5H8z"/><path d="m13 13 4.5 4.5"/><path d="M17.5 13.5v4h-4"/></svg>',   // Destaque 01: a folha com a peça soltando do refugo.
    laminadora: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="9" cy="10" r="6"/><circle cx="9" cy="10" r="1.8"/><path d="M9 16h12"/><path d="M18 13l3 3-3 3"/></svg>',   // Laminadora: a bobina de filme desenrolando.
    guilhotina: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 3h18"/><path d="M5 3v3.5L19 10V3"/><path d="M3 14.5h18"/><path d="M3 18h18"/><path d="M3 21.5h18"/></svg>',   // Guilhotina: a lâmina inclinada sobre a pilha de folhas.
    cortadeira: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="6" cy="8" r="3.5"/><path d="M6 11.5h15"/><path d="M14 8.5v6"/><path d="M3 18h7M13 18h8"/></svg>',   // Cortadeira: a bobina virando folhas.
    engrenagem: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3"/><circle cx="12" cy="12" r="7"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9 7 7M17 17l2.1 2.1M4.9 19.1 7 17M17 7l2.1-2.1"/></svg>',   // Setor sem ícone próprio: a engrenagem.
    // Etapas
    producao: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M10 8.5v7l5.5-3.5z"/></svg>',   // Produção: rodando.
    setup: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.8-3.8a6 6 0 0 1-7.9 7.9l-6.9 6.9a2.1 2.1 0 0 1-3-3l6.9-6.9a6 6 0 0 1 7.9-7.9z"/></svg>',   // Setup: a chave do acerto.
    parada: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M10 9v6"/><path d="M14 9v6"/></svg>',   // Parada: pausa.
    semEtapa: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9" stroke-dasharray="3 3.2"/><path d="M12 16.5h.01"/><path d="M10 9.5a2 2 0 0 1 3.9.6c0 1.3-1.9 1.6-1.9 3"/></svg>',   // Etapa não identificada: o círculo tracejado.
    // Coisas da fábrica
    perda: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 3h8l4 4v4l-2.5 1.5L18 14v7H6v-6l2-1.5L6 12z"/><path d="M14 3v4h4"/></svg>',   // Perda: a folha amassada.
    palete: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="5" y="4" width="14" height="10" rx="1.5"/><path d="M12 4v4"/><path d="M3 17h18"/><path d="M5 17v3M12 17v3M19 17v3"/></svg>',   // Entrega: caixas no palete.
    folhas: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="8" width="13" height="13" rx="1.5"/><path d="M7 8V5.5A1.5 1.5 0 0 1 8.5 4h11A1.5 1.5 0 0 1 21 5.5v9a1.5 1.5 0 0 1-1.5 1.5H16"/></svg>',   // Cartão atendido: a pilha de folhas.
    tinta: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 2.7c3.2 3.6 6 7.1 6 10.6A6 6 0 0 1 6 13.3c0-3.5 2.8-7 6-10.6z"/><path d="M9.5 14.5a2.6 2.6 0 0 0 2.5 2"/></svg>',   // Tinta: a gota.
    op: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20.6 13.4l-7.2 7.2a2 2 0 0 1-2.8 0L3 13V3h10l7.6 7.6a2 2 0 0 1 0 2.8z"/><path d="M7.5 7.5h.01"/></svg>',   // OP: a etiqueta.
    maquina: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="7" width="18" height="12" rx="2"/><path d="M7 7V4h10v3"/><circle cx="12" cy="13" r="2.5"/></svg>',   // Máquina.
    turno: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>',   // Turno: o relógio.
    operador: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 10a5 5 0 0 1 10 0"/><path d="M5.5 10h13"/><path d="M9 13a3 3 0 0 0 6 0"/><path d="M4.5 21a7.5 7.5 0 0 1 15 0"/></svg>',   // Operador: a pessoa de capacete.
    cliente: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="3" width="16" height="18" rx="1.5"/><path d="M9 7h1M14 7h1M9 11h1M14 11h1M9 15h1M14 15h1"/><path d="M10 21v-3h4v3"/></svg>',   // Cliente: o prédio.
    faca: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 3h6v4h5v10h-5v4H9v-4H4V7h5z"/><path d="M9 7v10M15 7v10"/></svg>',   // Faca: a planificação do cartucho.
    produto: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3 4 7.5v9L12 21l8-4.5v-9z"/><path d="M4 7.5 12 12l8-4.5"/><path d="M12 12v9"/></svg>',   // Produto: a caixa.
    // Status da OP no ERP
    aberta: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 3h10M7 21h10"/><path d="M8 3c0 5 8 5 8 9s-8 4-8 9"/><path d="M16 3c0 5-8 5-8 9s8 4 8 9"/></svg>',   // Aberta: a ampulheta (ainda em curso).
    encerrada: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="m8 12.5 2.7 2.7L16 9.8"/></svg>',   // Encerrada: o visto.
    cancelada: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="m9 9 6 6M15 9l-6 6"/></svg>',   // Cancelada: o x.
};

/** Ícone pequeno junto a um rótulo (KPI, chip, aba). */
function iconeMini(svg) {
    return svg ? `<span class="icone icone-pequeno">${svg}</span>` : "";
}

/**
 * Ícone do setor pelo NOME que a API manda (setores.py: "Impressoras", "Corte e vinco", "Guilhotina"...; o admin
 * pode renomear, então pelas palavras do nome). Nunca pelo nome da máquina. Setor desconhecido = a engrenagem.
 */
const PALAVRAS_DO_SETOR = [["vinco", "corteVinco"], ["impress", "impressora"], ["offset", "impressora"], ["colag", "colagem"],
    ["destaq", "destaque"], ["lamin", "laminadora"], ["guilhot", "guilhotina"], ["cortad", "cortadeira"]];
function iconeDoSetor(nome) {
    if (!nome) return ICONES_FABRICA.fabrica;
    const texto = normalizarBusca(nome);
    const achado = PALAVRAS_DO_SETOR.find(([palavra]) => texto.includes(palavra));
    return ICONES_FABRICA[achado ? achado[1] : "engrenagem"];
}

/** Ícone da etapa pelo nome da API (perdas_etapa.py: Setup, Produção, Paradas, Não identificada). */
function iconeDaEtapa(nome) {
    return { Setup: ICONES_FABRICA.setup, "Produção": ICONES_FABRICA.producao, Paradas: ICONES_FABRICA.parada }[nome] || ICONES_FABRICA.semEtapa;
}


/* -------------------------------- Barra lateral -------------------------------- */

/**
 * Barra lateral, de cima para baixo: achar a OP (Início, OPs), o dia a dia da fábrica, as análises, as consultas
 * de apoio, os atalhos por status da OP no ERP (com a contagem), as OPs fixadas e, no fim, o sistema.
 * "ativo" diz qual item marcar (ver itemAtivoDaLateral no app.js); "contagens" são os kpis do dashboard.
 * Cada item tem uma dica (title) que diz em poucas palavras o que a tela responde.
 */
/**
 * As telas do sistema: nome (o mesmo do menu e do título), grupo do menu e a pergunta que a tela responde.
 * Fonte única do menu lateral (o "title" de cada item), da trilha no topo das telas e da frase sob o título.
 * Subtelas (abas) dizem a tela-mãe em `pai`. Chave = o tipo de tela do roteador (app.js, rotear).
 * `grupoDeRegras` = o grupo de regras editáveis da tela (engrenagem no título, views_regras.js); a permissão é `editar_<grupo>`.
 */
/**
 * Natureza do número (docs/OPTRACKER_Impressora 24LUCAO_ESTRATEGICA.md, R3): o que o número É, dito na tela e não só no "?".
 *   medido = veio de lançamento (Produção, ERP); premissa = calculado com uma premissa que muda o resultado (fator da
 *   modelo da base de OEE, conversão em cartuchos); estimativa = cenário, não resultado (Ganho
 *   possível, potencial da Ponte). Forma própria, tons neutros: não é estado da fábrica nem avaliação.
 * `detalhe` aparece no balão do selo.
 */
const NATUREZAS = {
    medido: { rotulo: "Medido", dica: "Vem direto dos lançamentos (Produção, ERP)." },
    premissa: { rotulo: "Calculado com premissa", dica: "Conta feita pelo sistema com uma premissa que muda o resultado." },
    estimativa: { rotulo: "Estimativa", dica: "Cenário calculado, não é resultado nem promessa de produção." },
};

function htmlNatureza(tipo, detalhe = "") {
    const n = NATUREZAS[tipo];
    if (!n) return "";
    return `<span class="natureza natureza-${tipo}" title="${escapar(`${n.dica}${detalhe ? ` ${detalhe}` : ""}`)}">${n.rotulo}</span>`;
}

const TELAS_DO_MENU = {
    hub: { nome: "Início", grupo: "", href: "#/", pergunta: "O OEE de cada setor e onde olhar primeiro", permissao: "ver_inicio" },
    inicio: { nome: "Painel do período", grupo: "Visão geral", href: "#/visao-geral", pergunta: "Produção, perdas e rankings do período, com todos os filtros", permissao: "ver_inicio", grupoDeRegras: "rankings" },
    busca: { nome: "OPs", grupo: "Ordens de produção", href: "#/busca", pergunta: "Todas as OPs, com pesquisa e filtros", permissao: "ver_ops" },
    turno: { nome: "Agora na fábrica", grupo: "Visão geral", href: "#/turno", pergunta: "O que cada máquina está fazendo agora", permissao: null, grupoDeRegras: "telas" },
    resumo: { nome: "Resumo do dia", grupo: "Visão geral", href: "#/resumo", pergunta: "Um dia de produção numa página: perdas, setup, paradas e entregas", permissao: "ver_dia_a_dia", grupoDeRegras: "telas" },
    oee: { nome: "OEE", grupo: "Indicadores de referência", href: "#/oee", pergunta: "Disponibilidade × Performance × Qualidade de cada máquina, por turma e turno (as bases de OEE)", permissao: "ver_analises", grupoDeRegras: "oee" },
    perdas: { nome: "Perdas", grupo: "Produção e perdas", href: "#/perdas", pergunta: "Quanto se perdeu, por qual motivo, onde e quando", permissao: "ver_analises", grupoDeRegras: "rankings" },
    perdas_etapas: { nome: "Etapas", grupo: "Produção e perdas", pai: "perdas", href: "#/perdas/etapas", pergunta: "Em que etapa a máquina estava quando a perda foi lançada", permissao: "ver_analises", grupoDeRegras: "rankings" },
    setup: { nome: "Setup", grupo: "Tempo de máquina", href: "#/setup", pergunta: "Tempo de acerto das máquinas, por tipo", permissao: "ver_analises", grupoDeRegras: "paradas_setup" },
    paradas: { nome: "Paradas", grupo: "Tempo de máquina", href: "#/paradas", pergunta: "Tempo de máquina parada e por quê", permissao: "ver_analises", grupoDeRegras: "paradas_setup" },
    performance: { nome: "Performance", grupo: "Tempo de máquina", href: "#/performance", pergunta: "As máquinas produziram na velocidade planejada no sistema de produção?", permissao: "ver_analises", grupoDeRegras: "performance" },
    performance_conta: { nome: "Como é feita a conta", grupo: "Tempo de máquina", pai: "performance", href: "#/performance/conta", pergunta: "Os passos da conta da Performance, com os lançamentos reais", permissao: "ver_analises", grupoDeRegras: "performance" },
    entregas: { nome: "Ciclo da OP", grupo: "Ordens de produção", href: "#/entregas", pergunta: "Da última produção ao encerramento no ERP, e os paletes sem nota fiscal", permissao: "ver_analises" },
    entregas_sem_nf: { nome: "Paletes sem NF", grupo: "Ordens de produção", pai: "entregas", href: "#/entregas/sem-nf", pergunta: "Paletes no estoque ainda sem nota fiscal", permissao: "ver_analises" },
    atendimento: { nome: "Cartão atendido", grupo: "Materiais", href: "#/atendimento", pergunta: "Folhas de cartão que o almoxarifado entregou para as OPs", permissao: "ver_analises" },
    tintas: { nome: "Tintas", grupo: "Materiais", href: "#/tintas", pergunta: "As tintas e as artes de cada OP, com a imagem da arte", permissao: "ver_analises" },
    rastreio: { nome: "Rastreabilidade", grupo: "Materiais", href: "#/rastreio", pergunta: "De onde veio e para onde foi cada lote", permissao: "ver_consultas" },
    maquinas: { nome: "Máquinas", grupo: "", href: "#/maquinas", pergunta: "Cada máquina: perdas, paradas, setup, performance e OPs", permissao: "ver_consultas", grupoDeRegras: "maquinas" },
    comparar: { nome: "Comparar", grupo: "", href: "#/comparar", pergunta: "OPs, facas, máquinas ou clientes lado a lado", permissao: "ver_consultas" },
    ajuda: { nome: "Perguntas frequentes", grupo: "", href: "#/ajuda", pergunta: "De onde vêm os dados, como cada número é calculado e como o sistema funciona", permissao: "logado" },
    configuracoes: { nome: "Configurações", grupo: "", href: "#/configuracoes", pergunta: "Usuários, pedidos de acesso, regras de cálculo e registro de alterações", permissao: "configurar" },
    manutencao: { nome: "Área técnica", grupo: "", href: "#/manutencao", pergunta: "Desempenho do servidor, nomes de máquina e colunas lidas", permissao: "area_tecnica" },
};

/**
 * O cargo da pessoa deixa ela abrir esta tela? `permissao` de cada tela: null = livre (Agora na fábrica), "logado" = qualquer
 * pessoa aprovada, "configurar" = tem alguma `editar_*` ou `usuarios`, o resto é uma permissão do cargo (pode() está no app.js).
 * Esconder é só conforto: o servidor confere de novo em toda chamada.
 */
function podeVerTela(id) {
    const tela = TELAS_DO_MENU[id];
    if (!tela) return true;
    const exigida = tela.permissao;
    if (exigida === null || exigida === undefined) return true;
    if (exigida === "logado") return !Sessao.exige_login || Sessao.logado;
    if (exigida === "configurar") return PERMISSOES_DE_CONFIGURAR.some((p) => pode(p));
    return pode(exigida);
}

/** As permissões que abrem alguma aba de regras de Configurações (uma por grupo; as mesmas de acesso.PERMISSOES). */
const PERMISSOES_DE_REGRAS = ["editar_rankings", "editar_telas", "editar_performance", "editar_paradas_setup", "editar_oee", "editar_maquinas", "editar_sistema"];
const PERMISSOES_DE_CONFIGURAR = ["usuarios", ...PERMISSOES_DE_REGRAS];

/** A primeira tela (fora as abas) que o cargo abre: para onde levar quem caiu numa tela sem acesso. */
function primeiraTelaPermitida() {
    return Object.keys(TELAS_DO_MENU).find((id) => !TELAS_DO_MENU[id].pai && podeVerTela(id)) || "turno";
}

/** Mensagem no lugar da tela quando o cargo não tem acesso a ela. */
function htmlSemAcesso() {
    const destino = TELAS_DO_MENU[primeiraTelaPermitida()];
    return `<div class="tela cartao mensagem-estado">
        <h2>Seu cargo não tem acesso a esta tela.</h2>
        <p><a class="botao botao-contorno" href="${destino.href}">Ir para ${escapar(destino.nome)}</a></p>
    </div>`;
}

/**
 * Trilha no topo de cada tela: "‹  Início › Análises › Perdas". A seta volta no histórico (ou vai para a lista de
 * OPs, como o antigo "← Voltar"); cada nome leva à tela. `atual` troca o último nome (ex.: "OP 900001").
 */
function htmlTrilha(tipo, atual = "") {
    const tela = TELAS_DO_MENU[tipo];
    if (!tela) return "";
    const pai = tela.pai ? TELAS_DO_MENU[tela.pai] : null;
    const inicio = podeVerTela("hub") ? "#/" : TELAS_DO_MENU[primeiraTelaPermitida()].href;   // quem não abre o Início não cai em "sem acesso"
    const partes = [`<a href="${inicio}">Início</a>`];
    if (tela.grupo) partes.push(`<span>${escapar(tela.grupo)}</span>`);
    if (pai) partes.push(`<a href="${pai.href}">${escapar(pai.nome)}</a>`);
    if (atual) partes.push(`<a href="${tela.href}">${escapar(tela.nome)}</a>`);
    partes.push(`<span aria-current="page">${escapar(atual || tela.nome)}</span>`);
    return `<nav class="trilha" aria-label="Você está em">
        <button type="button" class="botao-icone trilha-voltar" data-acao="voltar" title="Voltar" aria-label="Voltar">‹</button>
        ${partes.join('<span class="trilha-seta" aria-hidden="true">›</span>')}</nav>`;
}

function htmlLateral({ ativo, contagens, fixadas }) {
    const n = (chave) => (contagens && contagens[chave] !== undefined
        ? `<span class="lateral-contagem">${formatarNumero(contagens[chave])}</span>` : "");
    // O title leva o nome: com o menu recolhido (só ícones) é a dica de cada ícone.
    const item = (id, href, icone, rotulo, dica, extra = "") => `<a class="lateral-item ${ativo === id ? "ativo" : ""}" href="${href}" title="${escapar(`${rotulo}: ${dica}`)}" ${ativo === id ? 'aria-current="page"' : ""}>
            ${icone}<span class="lateral-rotulo">${rotulo}</span>${extra}</a>`;
    // Item de uma tela do TELAS_DO_MENU: nome e pergunta vêm de lá (os mesmos da trilha e do título).
    // Só entra no menu o que o cargo abre.
    const tela = (id, icone, extra = "") => (podeVerTela(id)
        ? item(id, TELAS_DO_MENU[id].href, icone, TELAS_DO_MENU[id].nome, TELAS_DO_MENU[id].pergunta, extra) : "");
    const ponto = (codigo) => `<span class="lateral-ponto status-${codigo.toLowerCase()}" aria-hidden="true"></span>`;
    const itemStatus = (codigo) => {
        const st = STATUS_OP[codigo];
        return item(`status:${st.filtro}`, `#/busca?status=${st.filtro}`, ponto(codigo), st.plural, `Lista das OPs ${st.plural.toLowerCase()} no ERP`, n(st.filtro));
    };
    const grupo = (titulo, itens) => (itens.trim()
        ? `<nav class="lateral-grupo" aria-label="${escapar(titulo)}"><div class="lateral-titulo">${titulo}</div>${itens}</nav>` : "");
    const veOps = podeVerTela("busca");   // atalhos e fixadas levam à lista e à página das OPs
    const listaFixadas = fixadas.length
        ? fixadas.slice(0, 8).map((o) => `<a class="lateral-item lateral-op ${ativo === `op:${o.numero}` ? "ativo" : ""}" href="#/op/${encodeURIComponent(o.numero)}" title="${escapar(`OP ${o.numero}${o.cliente ? ` · ${o.cliente}` : ""}`)}">
            ${ICONES.estrela}<span class="lateral-op-numero">${escapar(o.numero)}</span><span class="lateral-op-texto">${escapar(o.cliente || "")}</span></a>`).join("")
        : '<p class="lateral-vazio">Fixe uma OP com a ★ para ela aparecer aqui.</p>';
    const principal = `${tela("hub", ICONES.inicio)}`;   // menu por PERGUNTA (evolução estratégica, N1); Máquinas e Comparar saem do menu: ficam no contexto (ficha da máquina, seleção de OPs)
    return `${principal.trim() ? `<nav class="lateral-grupo" aria-label="Principal">${principal}</nav>` : ""}
        ${grupo("Visão geral", `
            ${tela("inicio", ICONES.filtros)}
            ${tela("resumo", ICONES.resumo)}
            ${tela("turno", ICONES.turno)}`)}
        ${grupo("Produção e perdas", `
            ${tela("perdas", ICONES.analisePerdas)}`)}
        ${grupo("Tempo de máquina", `
            ${tela("setup", ICONES.setup)}
            ${tela("paradas", ICONES.paradas)}
            ${tela("performance", ICONES.performance)}`)}
        ${grupo("Ordens de produção", `
            ${tela("busca", ICONES.lista, n("total_ops"))}
            ${tela("entregas", ICONES.entregas)}`)}
        ${grupo("Materiais", `
            ${tela("atendimento", ICONES.atendimento)}
            ${tela("tintas", ICONES.tintas)}
            ${tela("rastreio", ICONES.rastreio)}`)}
        ${grupo("Indicadores de referência", `
            ${tela("oee", ICONES.oee)}`)}
        ${veOps ? grupo("Atalhos", `
            ${itemStatus("ABERTA")}
            ${itemStatus("ENCERRADA")}
            ${contagens && contagens.canceladas ? itemStatus("CANCELADA") : ""}
            ${item("perda", "#/busca?ordem=perda_pct", ICONES.perda, "Maior perda", "OPs com a maior perda %")}`) : ""}
        ${veOps ? `<div class="lateral-grupo">
            <div class="lateral-titulo">Fixadas</div>
            ${listaFixadas}
        </div>` : ""}
        <div class="lateral-grupo lateral-sistema">
            ${tela("ajuda", ICONES.ajuda)}
            ${tela("configuracoes", ICONES.config, pode("usuarios") && pedidosAguardando > 0
                ? `<span class="lateral-contagem" title="Pedidos de acesso aguardando">${formatarNumero(pedidosAguardando)}</span>` : "")}
            ${aplicativoInstalado() ? "" : `<button type="button" class="lateral-item" data-acao="instalar-app" title="Abrir o OPTracker como aplicativo, com ícone na área de trabalho ou na tela do celular">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3v12"/><path d="m7 10 5 5 5-5"/><path d="M5 21h14"/></svg>
                <span class="lateral-rotulo">Instalar aplicativo</span>
            </button>`}
        </div>`;
}

/** Aberto como aplicativo instalado (janela própria), e não numa aba do navegador. */
function aplicativoInstalado() {
    return window.matchMedia("(display-mode: standalone)").matches || window.navigator.standalone === true;
}

/** Como instalar quando o navegador não oferece o botão (iPhone, http na rede...). */
function htmlComoInstalar() {
    const ios = /iphone|ipad|ipod/i.test(navigator.userAgent);
    const passos = !window.isSecureContext
        ? `<p>Este endereço não é seguro (<b>http://</b>), e os navegadores só instalam aplicativos em <b>https://</b>.
            Peça ao responsável pelo sistema para ligar o HTTPS (certificado da empresa). Enquanto isso, dá para criar um atalho:
            no Chrome/Edge do computador, menu <b>⋮ &gt; Salvar e compartilhar &gt; Criar atalho</b> (marque "Abrir como janela").</p>`
        : ios
            ? "<p>No iPhone/iPad, abra no <b>Safari</b>, toque em <b>Compartilhar</b> (□↑) e depois em <b>Adicionar à Tela de Início</b>.</p>"
            : `<p>No computador (Chrome ou Edge): clique no ícone de instalar <b>⊕</b> no fim da barra de endereço, ou menu <b>⋮ &gt; Instalar OPTracker</b>.</p>
               <p>No Android (Chrome): menu <b>⋮ &gt; Instalar aplicativo</b> (ou "Adicionar à tela inicial").</p>`;
    return `<div class="dialogo-conteudo">
        <h2>Instalar o OPTracker</h2>
        ${passos}
        <p class="texto-suave">Instalado, ele abre numa janela própria, com ícone, como um programa. Os dados continuam vindo sempre do servidor.</p>
        <div class="config-acoes"><button type="button" class="botao botao-contorno" data-acao="fechar-dialogo-instalar">Fechar</button></div>
    </div>`;
}

/* --------------------------- Estados da interface --------------------------- */

/** Esqueleto de carregamento ("blocos cinza"). tipo: dashboard, op, busca ou maquinas. */
function htmlEsqueleto(tipo) {
    const bloco = (classe) => `<div class="esqueleto ${classe}"></div>`;
    if (tipo === "op") {
        return `<div class="tela">
            ${bloco("esqueleto-voltar")}${bloco("esqueleto-cabecalho")}
            <div class="grade-informacoes">${bloco("esqueleto-informacao").repeat(4)}</div>
            ${bloco("esqueleto-progresso")}
        </div>`;
    }
    if (tipo === "busca") {
        return `<div class="tela">${bloco("esqueleto-titulo")}${bloco("esqueleto-filtros")}${bloco("esqueleto-tabela")}</div>`;
    }
    if (tipo === "maquinas") {
        return `<div class="tela">${bloco("esqueleto-titulo")}<div class="grade-maquinas">${bloco("esqueleto-informacao").repeat(8)}</div></div>`;
    }
    return `<div class="tela">
        ${bloco("esqueleto-titulo")}${bloco("esqueleto-hero")}
        <div class="kpis">${bloco("esqueleto-kpi").repeat(4)}</div>
        ${bloco("esqueleto-tabela")}
    </div>`;
}

/** Cartão de mensagem (OP não encontrada, erro...). "detalhe" é o texto técnico, escondido para o suporte. */
function htmlMensagem({ titulo, texto, botao, acao, detalhe }) {
    return `<div class="tela cartao mensagem-estado">
        <h2>${escapar(titulo)}</h2>
        <p>${escapar(texto)}</p>
        <button class="botao botao-contorno" data-acao="${acao}">${escapar(botao)}</button>
        ${detalhe ? `<details class="detalhe-tecnico"><summary>Detalhes para o suporte</summary><pre>${escapar(detalhe)}</pre></details>` : ""}
    </div>`;
}

/** Tela mostrada enquanto o servidor lê as bases pela primeira vez. `detalhe` é o andamento que o
 *  servidor manda no 503 ("Lendo bases (3/12)..."): sem ele, vale o texto de sempre. */
function htmlCarregando(detalhe) {
    return `<div class="tela cartao mensagem-estado" role="status" aria-live="polite">
        <div class="roda" aria-hidden="true"></div>
        <h2>Preparando as informações</h2>
        <p>${detalhe ? escapar(detalhe) : "Só um instante..."}</p>
    </div>`;
}

/* ------------------------------ Caixa de pesquisa ------------------------------ */

/** Campo de pesquisa. "grande" é a versão do início. Os eventos são ligados pelo app.js. */
function htmlCampoBusca({ grande = false, idLista = "lista-busca" } = {}) {
    return `<div class="busca ${grande ? "busca-grande" : ""}">
        ${ICONES.busca}
        <input class="busca-campo" data-busca-campo type="search" autocomplete="off" spellcheck="false"
            placeholder="${grande ? "Número da OP, cliente, máquina, faca ou produto..." : "Pesquisar OP, cliente, máquina..."}"
            aria-label="Pesquisar OP, máquina, cliente, faca ou produto"
            role="combobox" aria-expanded="false" aria-autocomplete="list" aria-controls="${idLista}">
        <kbd class="atalho-tecla" title="Atalho: / ou Ctrl+K pesquisa de qualquer tela">/</kbd>
        <div class="busca-resultados" data-busca-caixa id="${idLista}" role="listbox"></div>
    </div>`;
}

const ROTULOS_TIPO = { op: "OPs", maquina: "Máquinas", cliente: "Clientes", faca: "Facas", produto: "Produtos",
    material: "Tintas e materiais", lote: "Lotes" };

/**
 * Lista de sugestões. "itens" é a lista PLANA (a mesma que o teclado percorre):
 * [{tipo, ...dados}], onde tipo "todos" é a linha "ver todos os resultados".
 */
function htmlSugestoes(itens, selecionado, termo, total) {
    if (!itens.length) {
        return `<div class="busca-vazia">Nada encontrado para “${escapar(termo)}”.<br><small>Confira o número da OP ou tente parte do nome.</small></div>`;
    }
    let tipoAnterior = null;
    const termos = termosDe(termo);
    const linhas = itens.map((item, i) => {
        const marcado = i === selecionado ? "selecionado" : "";
        const base = `class="busca-item ${marcado}" data-indice="${i}" role="option" id="sugestao-${i}" aria-selected="${i === selecionado}"`;
        let cabecalho = "";
        if (item.tipo !== "todos" && item.tipo !== tipoAnterior) {
            cabecalho = `<h4>${ROTULOS_TIPO[item.tipo]}</h4>`;
        }
        tipoAnterior = item.tipo;

        if (item.tipo === "todos") {
            return `<button ${base}><div class="busca-item-texto"><b>Ver ${formatarNumero(total)} ${total === 1 ? "OP" : "OPs"} com “${escapar(termo)}”</b><span>Ver a lista completa</span></div><span class="tecla-enter">↵</span></button>`;
        }
        if (item.tipo === "op") {
            const extra = [item.cliente, (item.maquinas || []).slice(0, 2).join(", ")].filter(Boolean).join(" · ");
            return `${cabecalho}<button ${base}>
                <div class="busca-item-texto"><b>OP ${destacar(item.numero, termos)}</b><span>${escapar(extra || "-")}</span></div>
                <div class="busca-item-lateral">${htmlStatusCodigo(item.status_op)}</div>
            </button>`;
        }
        return `${cabecalho}<button ${base}>
            <div class="busca-item-texto"><b>${destacar(item.valor, termos)}</b>${item.tipo === "material" && item.detalhe ? `<span>${destacar(item.detalhe, termos)}</span>` : ""}</div>
            <div class="busca-item-lateral"><span>${formatarNumero(item.n)} ${item.n === 1 ? "OP" : "OPs"}</span></div>
        </button>`;
    }).join("");
    return linhas;
}

/* -------------------------------- Início -------------------------------- */



/** Texto de uma base que realmente diz alguma coisa ("" para vazio, "-" ou null). */
function textoUtil(valor) {
    const texto = String(valor ?? "").trim();
    return texto === "-" ? "" : texto;
}

/**
 * Linha "Recentes" logo abaixo da pesquisa do início: as últimas OPs abertas e pesquisas feitas
 * (deste navegador). As fixadas ficam na barra lateral.
 */
function htmlRecentesInicio({ recentes, pesquisas }) {
    if (!recentes.length && !pesquisas.length) return "";
    const ops = recentes.slice(0, 6).map((o) => {
        const cliente = textoUtil(o.cliente);
        return `<a class="chip chip-recente" href="#/op/${encodeURIComponent(o.numero)}" title="${escapar([cliente, textoUtil(o.produto)].filter(Boolean).join(" · "))}">
            <b>${escapar(o.numero)}</b>${cliente ? `<span>${escapar(cliente)}</span>` : ""}</a>`;
    }).join("");
    const buscas = pesquisas.slice(0, 3).map((p) => `<a class="chip chip-recente" href="${escapar(p.caminho)}">${ICONES.busca}<span>${escapar(p.rotulo)}</span></a>`).join("");
    return `<div class="recentes-inicio" aria-label="Recentes">
        <span class="recentes-titulo">Recentes</span>${ops}${buscas}
        <button type="button" class="botao-link" data-acao="limpar-historico" title="Esquecer as OPs vistas e as pesquisas deste navegador">Limpar</button>
    </div>`;
}

/**
 * Tela inicial: pesquisa (com as recentes logo abaixo) e o painel (segmentadores + visuais, ver
 * views_painel.js). "pessoal" vem de Memoria; "p" são os parâmetros do painel; "opcoes" vem de /api/facetas.
 */
function htmlDashboard(pessoal, p, opcoes) {
    return `<div class="tela">
        <section class="hero hero-compacto" aria-label="Pesquisar">
            ${htmlCampoBusca({ grande: true, idLista: "lista-busca-inicio" })}
            ${htmlRecentesInicio(pessoal)}
        </section>

        <section class="painel" aria-label="Painel">
            ${htmlPainelFiltros(p, opcoes, CAMPOS_PAINEL, CAMPOS_PAINEL_MAIS)}
            <div id="painel-visuais"><div class="esqueleto esqueleto-tabela"></div></div>
        </section>
    </div>`;
}

/* ---------------------------- Resultados da pesquisa ---------------------------- */

const OPCOES_ORDEM = [
    ["", "Mais recentes"], ["op", "Maior número de OP"],
    ["perda_pct", "Maior perda (%)"], ["perda", "Maior perda (peças)"],
];

/** Filtro de data da lista de OPs: qual data da OP e o período (os mesmos das análises, menos "Tudo"). */
const DATAS_DA_OP = [["", "Produção"], ["emissao", "Emissão"], ["encerramento", "Encerramento"]];

function htmlFiltroDataOps(f) {
    const periodo = f.periodo || "";
    const opcoes = `<option value="" ${periodo ? "" : "selected"}>Qualquer data</option>` + PERIODOS_GRUPOS.map(([grupo, lista]) =>
        `<optgroup label="${grupo}">${lista.filter(([v]) => v !== "tudo").map(([v, r]) =>
            `<option value="${v}" ${v === periodo ? "selected" : ""}>${r}</option>`).join("")}</optgroup>`).join("");
    return `<label class="campo"><span>Data${htmlAjuda("Produção: a OP teve produção ou perda no sistema de produção nesse período. Emissão e encerramento: as datas da OP no ERP. Hoje, ontem, semanas e mês passado seguem o calendário; os últimos N dias e este mês, o último dia com dados.")}</span>
            <select id="f-periodo">${opcoes}</select></label>
        <label class="campo campo-curto" data-campo-data="dia" ${periodo === "dia" ? "" : "hidden"}><span>Dia</span>
            <input type="date" id="f-dia" value="${escapar(f.periodo_de)}" max="${dataIsoLocal()}"></label>
        <label class="campo campo-curto" data-campo-data="livre" ${periodo === "livre" ? "" : "hidden"}><span>De</span>
            <input type="date" id="f-de" value="${escapar(f.periodo_de)}"></label>
        <label class="campo campo-curto" data-campo-data="livre" ${periodo === "livre" ? "" : "hidden"}><span>Até</span>
            <input type="date" id="f-ate" value="${escapar(f.periodo_ate)}"></label>
        <label class="campo campo-curto" data-campo-data="tipo" ${periodo ? "" : "hidden"}><span>Data de</span>
            <select id="f-data-tipo">${DATAS_DA_OP.map(([v, r]) => `<option value="${v}" ${v === (f.data_tipo || "") ? "selected" : ""}>${r}</option>`).join("")}</select></label>`;
}

const OPCOES_PERDA = [["", "Qualquer perda"], ["2", "Acima de 2%"], ["5", "Acima de 5%"], ["10", "Acima de 10%"]];

/** Seletor "Ordenar". Com uma coluna escolhida no título da tabela, ela aparece como primeira opção. */
function htmlSelectOrdem(f) {
    const coluna = f.direcao ? `<option value="__coluna" selected>Pela coluna escolhida (${f.direcao === "asc" ? "▲" : "▼"})</option>` : "";
    return `<select id="f-ordem">${coluna}${OPCOES_ORDEM.map(([v, r]) => `<option value="${v}" ${!f.direcao && v === f.ordem ? "selected" : ""}>${r}</option>`).join("")}</select>`;
}

/** Status da lista de OPs: o botão mostra quantas OPs ele traria (preenchido quando a lista chega). */
const STATUS_DA_LISTA = [["", "Todas", "todas"], ["abertas", "Abertas", "abertas"], ["encerradas", "Encerradas", "encerradas"],
    ["canceladas", "Canceladas", "canceladas"]];

/**
 * Página de resultados: os filtros numa grade (Pesquisar largo; Material e Lote atrás do "Mais filtros"), e embaixo
 * a barra da lista: status com a contagem de cada um, ordem, Limpar e Exportar. No celular, fica a pesquisa e o
 * botão "Filtros", que abre o resto numa folha (a mesma das análises, app.js abrirFiltros).
 */
function htmlPaginaBusca(f, facetas, opcoes = {}) {
    const maquinas = facetas.maquinas.slice();
    if (f.maquina && !maquinas.some((m) => m.nome === f.maquina)) maquinas.unshift({ nome: f.maquina, n_ops: 0 });
    const opcoesMaquina = ['<option value="">Todas as máquinas</option>'].concat(maquinas.map((m) =>
        `<option value="${escapar(m.nome)}" ${m.nome === f.maquina ? "selected" : ""}>${escapar(m.nome)}${m.n_ops ? ` (${formatarNumero(m.n_ops)})` : ""}</option>`)).join("");
    // Setor (Impressoras, Colagem...): a OP passou por alguma máquina dele. Sem os setores do sistema de produção, o campo some.
    const setores = (facetas.setores || []).slice();
    if (f.setor && !setores.some((s) => s.nome === f.setor)) setores.unshift({ nome: f.setor, maquinas: [] });
    const opcoesSetor = ['<option value="">Todos os setores</option>'].concat(setores.map((s) =>
        `<option value="${escapar(s.nome)}" ${s.nome === f.setor ? "selected" : ""} title="${escapar(s.detalhe || "")}">${escapar(s.nome)}${s.maquinas.length ? ` (${s.maquinas.length} máq.)` : ""}</option>`)).join("");
    const opcoesCliente = facetas.clientes.map((c) => `<option value="${escapar(c.nome)}">`).join("");
    const materiais = opcoes.materiais || [];
    const ligados = [f.maquina, f.setor, f.faca, f.cliente, f.perda_min, f.material, f.lote, f.periodo].filter(Boolean).length;
    const maisAbertos = filtrosMaisAbertos || Boolean(f.material || f.lote);
    const segmento = ([valor, rotulo, chave]) => `<button type="button" class="segmento ${f.status === valor ? "ativo" : ""}" data-status-filtro="${valor}" aria-pressed="${f.status === valor}">
        ${rotulo} <span class="segmento-contagem" data-contagem-status="${chave}"></span></button>`;

    return `<div class="tela">
        <div class="titulo-pagina">
            <h1>OPs</h1>
            <div id="resumo-resultados" class="resumo-resultados" aria-live="polite"></div>
        </div>
        <div id="filtros-busca" class="filtros-ops">
        <form class="cartao painel-filtros" id="painel-filtros" autocomplete="off" onsubmit="return false" aria-label="Filtros da lista de OPs">
            <label class="campo campo-pesquisa"><span>Pesquisar</span>
                <input type="search" id="f-q" value="${escapar(f.q)}" placeholder="OP, produto, operador, máquina..."></label>
            <button type="button" class="botao-filtros ${ligados ? "com-filtros" : ""}" data-acao="abrir-filtros" aria-controls="painel-filtros-mais" aria-expanded="false">
                ${ICONES.filtros} Filtros${ligados ? ` <span class="botao-filtros-contagem">${ligados}</span>` : ""}</button>
            <div class="painel-filtros-mais" id="painel-filtros-mais" role="group" aria-label="Mais filtros" tabindex="-1">
                ${htmlFolhaTopo("limpar-filtros")}
                <label class="campo"><span>Máquina</span><select id="f-maquina">${opcoesMaquina}</select></label>
                ${setores.length ? `<label class="campo"><span>Setor${htmlAjuda("A OP passou por alguma máquina do setor (o setor de cada máquina no sistema de produção). Vale com a planta do cabeçalho.")}</span><select id="f-setor">${opcoesSetor}</select></label>` : ""}
                <label class="campo"><span>Faca</span>
                    <input type="search" id="f-faca" value="${escapar(f.faca)}" placeholder="Ex.: F5197"></label>
                <label class="campo"><span>Cliente</span>
                    <input type="search" id="f-cliente" list="lista-clientes" value="${escapar(f.cliente)}" placeholder="Qualquer cliente">
                    <datalist id="lista-clientes">${opcoesCliente}</datalist></label>
                <label class="campo"><span>Perda</span>
                    <select id="f-perda">${OPCOES_PERDA.map(([v, r]) => `<option value="${v}" ${v === f.perda_min ? "selected" : ""}>${r}</option>`).join("")}</select></label>
                ${htmlFiltroDataOps(f)}
                <div class="painel-filtros-extras ${maisAbertos ? "aberto" : ""}" id="painel-filtros-extras">
                    <div class="painel-filtros-extras-grade">
                        <label class="campo campo-material"><span>Material${htmlAjuda("A OP tem o material na arte ou consumiu (tinta, verniz, cartão...). Digite o código ou o nome (\"PMS 280\") e escolha na lista.")}</span>
                            <input type="search" id="f-material" value="${escapar(f.material)}" placeholder="Tinta, verniz, cartão..." ${materiais.length ? 'list="lista-materiais"' : ""}>
                            ${materiais.length ? `<datalist id="lista-materiais">${materiais.map((m) => `<option value="${escapar(m.nome)}">${m.detalhe ? escapar(m.detalhe) : ""}</option>`).join("")}</datalist>` : ""}
                            <small class="campo-dica" id="nome-material"></small></label>
                        <label class="campo"><span>Lote${htmlAjuda("A OP produziu ou consumiu o lote. Com ou sem os zeros à esquerda.")}</span>
                            <input type="search" id="f-lote" value="${escapar(f.lote)}" placeholder="Ex.: 00746249"></label>
                    </div>
                </div>
            </div>
        </form>
        <div class="painel-linha barra-lista">
            <div class="segmentos segmentos-status" role="group" aria-label="Status">${STATUS_DA_LISTA.map(segmento).join("")}</div>
            <div class="painel-acoes">
                <label class="ordenar"><span>Ordenar por</span> ${htmlSelectOrdem(f)}</label>
                <button type="button" class="botao-link botao-mais-filtros" data-acao="mais-filtros" aria-controls="painel-filtros-extras"
                    aria-expanded="${maisAbertos}" ${f.material || f.lote ? "hidden" : ""} title="Material (tinta, verniz, cartão...) e lote">${ICONES.filtros}<span>${maisAbertos ? "Menos filtros" : "Mais filtros"}</span></button>
                <button type="button" class="botao-link" data-acao="limpar-filtros">Limpar filtros</button>
                <a class="botao botao-contorno botao-pequeno painel-exportar" id="exportar-csv" href="#" download>${ICONES.baixar} Exportar para Excel</a>
            </div>
        </div>
        </div>
        <div id="lista-resultados"><div class="esqueleto esqueleto-tabela"></div></div>
    </div>`;
}

function htmlResumoResultados(dados) {
    return `<b>${formatarNumero(dados.total)}</b> ${dados.total === 1 ? "OP" : "OPs"}`;
}

function htmlLinhaResultado(op, termos, selecionadas = new Set(), comUso = false) {
    const chips = (op.maquinas || []).slice(0, 2).map((m) => `<span class="chip-maquina">${destacar(m, termos)}</span>`).join("");
    const extras = (op.maquinas || []).length - 2 + (op.maquinas_extras || 0);
    const marcada = selecionadas.has(op.numero);
    return `<tr class="linha-clicavel ${marcada ? "selecionada" : ""}" tabindex="0" data-op="${escapar(op.numero)}">
        <td class="celula-selecao"><input type="checkbox" data-comparar-op="${escapar(op.numero)}" ${marcada ? "checked" : ""}
            aria-label="Selecionar a OP ${escapar(op.numero)} para comparar" title="Selecionar para comparar"></td>
        <td>
            <a class="numero-op" href="#/op/${encodeURIComponent(op.numero)}">${destacar(op.numero, termos)}</a>
            ${op.ultima_atividade ? `<small class="sub">${escapar(op.ultima_atividade)}</small>` : ""}
        </td>
        <td>${htmlStatusCodigo(op.status_op)}</td>
        ${comUso ? `<td class="celula-uso">${htmlUsoDoFiltro(op.uso)}</td>` : ""}
        <td class="celula-larga"><div>${destacar(textoUtil(op.cliente) || "-", termos)}</div>${textoUtil(op.produto) ? `<small class="sub">${destacar(op.produto, termos)}</small>` : ""}</td>
        <td>${destacar(op.faca || "-", termos)}</td>
        <td class="numero">${op.qtd_solicitada ? formatarNumero(op.qtd_solicitada) : "-"}</td>
        <td class="numero">${formatarNumero(op.producao_producao)}</td>
        <td class="numero">${formatarNumero(op.pecas_boas)}</td>
        <td class="numero">${op.perda_total ? `${formatarNumero(op.perda_total)}<small class="sub">${formatarPercentual(op.perda_pct)}</small>` : "-"}</td>
        <td class="celula-maquinas"><div class="chips-maquinas">${chips || "-"}${extras > 0 ? `<span class="chip-maquina chip-mais" title="${escapar(`${(op.maquinas || []).join(", ")}${op.maquinas_extras ? ` e mais ${op.maquinas_extras}` : ""}`)}">+${extras}</span>` : ""}</div>${op.planta ? `<small class="sub" title="Plantas por onde a OP passou">${escapar(op.planta)}</small>` : ""}</td>
    </tr>`;
}

/** Primeiro clique: texto de A a Z; números do maior para o menor (o que mais interessa). */
const PRIMEIRA_DIRECAO = { cliente: "asc", faca: "asc", situacao: "asc", status: "asc" };

/** Título de coluna da lista de OPs que ordena TODAS as OPs no servidor (não só a página). */
function thOrdenavel(f, coluna, titulo, classe = "") {
    const ativa = f.direcao && f.ordem === coluna;
    const seta = ativa ? (f.direcao === "asc" ? "▲" : "▼") : "";
    return `<th class="${classe} th-ordenavel ${ativa ? "ativa" : ""}" data-ordenar="${coluna}" tabindex="0"
        aria-sort="${ativa ? (f.direcao === "asc" ? "ascending" : "descending") : "none"}" title="Ordenar todas as OPs por esta coluna">${titulo}<span class="th-seta" aria-hidden="true">${seta}</span></th>`;
}

/** Tabela de resultados + paginação. "f" são os filtros atuais (para destacar os termos). */
function htmlResultados(dados, f, selecionadas = new Set()) {
    if (!dados.itens.length) {
        const filtrando = Boolean(f.q || f.maquina || f.setor || f.cliente || f.faca || f.status || f.situacao || f.divergencia || f.perda_min || f.material || f.lote || f.periodo || Planta.efetiva(f.planta));
        const texto = dados.materiais_indisponivel ? `Tintas e lotes indisponíveis: ${escapar(dados.materiais_indisponivel)}`
            : filtrando ? "Nenhuma OP combina com todos os filtros ao mesmo tempo." : "Não há OPs nas bases carregadas.";
        return `<div class="cartao mensagem-estado">
            <h2>Nenhuma OP encontrada</h2>
            <p>${texto}</p>
            ${filtrando ? '<button class="botao botao-contorno" data-acao="limpar-filtros">Limpar filtros</button>' : ""}
        </div>`;
    }
    const termos = termosDe(f.q, f.cliente, f.faca);
    const comUso = Boolean(f.material || f.lote);
    const inicio = (dados.pagina - 1) * dados.tamanho + 1;
    const fim = inicio + dados.itens.length - 1;
    return `<div class="cartao">
        <div class="tabela-rolagem">
            <table class="tabela-resultados">
                <thead><tr><th class="celula-selecao"><span class="visualmente-oculto">Comparar</span></th>
                    ${thOrdenavel(f, "op", "OP")}${thOrdenavel(f, "status", "Status")}
                    ${comUso ? `<th title="O que a OP fez com ${f.lote ? "este lote" : "este material"}">${f.lote ? "No lote" : "Material"} ${logoMini("apontamentos")}</th>` : ""}
                    ${thOrdenavel(f, "cliente", "Cliente / produto")}${thOrdenavel(f, "faca", "Faca")}
                    ${thOrdenavel(f, "solicitada", "Solicitada", "numero")}
                    ${thOrdenavel(f, "producao", `Produzida ${logoMini("producao")}`, "numero")}
                    ${thOrdenavel(f, "pecas_boas", `Peças boas ${logoMini("producao")}`, "numero")}
                    ${thOrdenavel(f, "perda", `Perda ${logoMini("producao")}`, "numero")}${thOrdenavel(f, "maquinas", "Máquinas / planta")}</tr></thead>
                <tbody>${dados.itens.map((op) => htmlLinhaResultado(op, termos, selecionadas, comUso)).join("")}</tbody>
            </table>
        </div>
        <div class="paginacao">
            <span class="texto-suave">${formatarNumero(inicio)}–${formatarNumero(fim)} de ${formatarNumero(dados.total)}</span>
            <span class="espaco"></span>
            <button class="botao botao-contorno botao-pequeno" data-pagina="${dados.pagina - 1}" ${dados.pagina <= 1 ? "disabled" : ""}>← Anterior</button>
            <span class="texto-suave">Página ${formatarNumero(dados.pagina)} de ${formatarNumero(dados.paginas)}</span>
            <button class="botao botao-contorno botao-pequeno" data-pagina="${dados.pagina + 1}" ${dados.pagina >= dados.paginas ? "disabled" : ""}>Próxima →</button>
        </div>
    </div>`;
}

/* ------------------------------- Página da OP ------------------------------- */

/** Um número principal da OP, com explicação "?" e uma linha de detalhe opcional. */
/**
 * Sistema de onde vem um dado BRUTO (logo pequeno): sistema de produção = produção, perda, planejado; Apontamentos =
 * apontamentos e entregas (CPA). Valores calculados (situação, Excedidas...) e o Tráfego (solicitada,
 * margem) ficam sem logo. "mini" = dentro do texto (títulos de coluna, abas); sem ele = canto do cartão.
 */
const ORIGENS = {
    producao: { nome: "sistema de produção", arquivo: "sistema-producao.png" },
    apontamentos: { nome: "Apontamentos", arquivo: "apontamentos.png" },
};

function htmlLogoOrigem(origem, mini = false) {
    const o = ORIGENS[origem];
    if (!o) return "";
    return `<img class="${mini ? "logo-origem-mini" : "logo-origem"}" src="/static/assets/fontes/${o.arquivo}" alt="" title="Dado do ${o.nome}" loading="lazy">`;
}

/** Atalho para o logo dentro do texto. */
function logoMini(origem) {
    return htmlLogoOrigem(origem, true);
}

/**
 * O que é cada número do sistema de produção, em palavras simples (regra em indice.colunas_de_perda: a perda é a soma dos motivos,
 * como no sistema de produção; o Scrap só desconta das peças boas). Usado nas explicações "?" de todas as telas.
 */
/** Unidade em que cada setor conta (backend/services/unidades.py): nunca somar unidades diferentes. */
const UNIDADES = { folhas: "folhas", cartuchos: "cartuchos", kg: "kg" };
const AJUDA_UNIDADES = " Impressoras, Corte e vinco, Guilhotina e Cortadeira contam em folhas; Colagem em cartuchos; Laminadora em kg; Destaque 01 ainda sem unidade definida. Unidades diferentes nunca são somadas: quando o recorte mistura, o total sai por unidade.";

function nomeDaUnidade(unidade) {
    return UNIDADES[unidade] || "unidade não definida";
}

/** "32,1 mi folhas · 141 mil cartuchos" (ou "folhas 1,07% · cartuchos 0,00%") quando o recorte tem folhas e
 * cartuchos; com uma só, o nome dela. Kg e unidade não definida ficam só no "?". */
function textoPorUnidade(porUnidade, campo = "producao") {
    const todos = porUnidade || [];
    if (todos.length === 1) return campo === "perda_pct" ? "" : nomeDaUnidade(todos[0].unidade);
    return todos.filter((u) => u.unidade === "folhas" || u.unidade === "cartuchos")
        .map((u) => (campo === "perda_pct" ? `${u.unidade} ${u.perda_pct === null ? "-" : `${numeroBr(u.perda_pct, 2)}%`}` : `${compactoDia(u[campo])} ${u.unidade}`))
        .join(" · ");
}

/**
 * Produção e perda POR ETAPA (R1 da evolução estratégica): uma linha por setor, na ordem do processo, cada uma na sua
 * unidade. Não há linha de total: a mesma folha passa pela Guilhotina, pela Impressora e pelo Corte e vinco, e somar
 * as etapas contaria a folha várias vezes. Clicar no nome filtra o setor. `etapas` = kpis.por_etapa da API.
 */
/**
 * A jornada da folha (Design System Prelo): as etapas na ordem do processo, ligadas por uma linha com um marco por
 * etapa. Cada etapa na sua unidade e sem total (a mesma folha passa por todas). O nome da etapa filtra o setor.
 * Com `anteriores` (por_etapa do período anterior), cada etapa ganha um instrumento: uma régua graduada na MESMA
 * escala para todas (o fim é a maior perda % das etapas, nos dois períodos), com o ponteiro no período atual e um
 * traço vazado no anterior, e a variação em p.p. por extenso. Sem cor de avaliação (C4: regra definida).
 */
function escalaDaJornada(etapas, anteriores) {
    const valores = [...etapas, ...anteriores].map((e) => e.perda_pct).filter((v) => v !== null && v !== undefined);
    const maior = Math.max(0.5, ...valores);
    const passo = maior > 8 ? 2 : maior > 4 ? 1 : 0.5;
    return { fim: Math.ceil((maior * 1.08) / passo) * passo, passo };
}

function htmlInstrumentoEtapa(e, antes, escala, nomeAntes = "o período anterior") {
    if (!escala || e.perda_pct === null || e.perda_pct === undefined) return "";
    const pos = (v) => `${Math.min(100, (v / escala.fim) * 100).toFixed(2)}%`;
    const temAntes = antes && antes.perda_pct !== null && antes.perda_pct !== undefined;
    const dif = temAntes ? Math.round((e.perda_pct - antes.perda_pct) * 100) / 100 : null;
    const curto = nomeAntes === "o período anterior" ? "o anterior" : nomeAntes;
    const variacao = !temAntes ? `<span class="jornada-var">sem ${escapar(curto.replace(/^[oa] /, ""))}</span>`
        : Math.abs(dif) < 0.005 ? `<span class="jornada-var">igual ${curto.startsWith("a ") ? "à" : "ao"} ${escapar(curto.slice(2))}</span>`
            : `<span class="jornada-var"><span aria-hidden="true">${dif > 0 ? "▲" : "▼"}</span> ${dif > 0 ? "+" : "−"}${numeroBr(Math.abs(dif), 2)} p.p.</span>`;
    const titulo = `${e.setor || "Sem setor"}: ${numeroBr(e.perda_pct, 2)}%${temAntes ? `; ${nomeAntes}: ${numeroBr(antes.perda_pct, 2)}%` : ""}`;
    return `<div class="jornada-instrumento" title="${escapar(titulo)}">
        <span class="jornada-regua" style="--passo:${((escala.passo / escala.fim) * 100).toFixed(3)}%" aria-hidden="true">
            ${temAntes ? `<span class="jornada-antes" style="--x:${pos(antes.perda_pct)}"></span>` : ""}
            <span class="jornada-ponteiro" style="--x:${pos(e.perda_pct)}"></span>
        </span>
        ${variacao}
    </div>`;
}

/**
 * Opções: `anteriores` (a referência de cada etapa, pelo setor), `nomeAntes` ("o período anterior" nas análises,
 * "a média dos 7 dias" no Resumo), `extras(e)` = [[rótulo, valor]] a mais nos números (o Resumo põe o tempo parado e
 * o setup), `acaoSetor(setor)` = os atributos do botão do nome (padrão: filtra o setor nas análises) e `rodape` = uma
 * linha a mais embaixo (os setores que não trabalharam).
 */
function htmlPorEtapa(etapas, { titulo = "Por etapa", soPerda = false, anteriores = null, nomeAntes = "o período anterior",
    extras = null, acaoSetor = null, rodape = "" } = {}) {
    if (!etapas || !etapas.length) return "";
    const n = (v) => (v === null || v === undefined ? "-" : formatarNumero(v));
    const pct = (v) => (v === null || v === undefined ? "-" : `${numeroBr(v, 2)}%`);
    const antes = new Map((anteriores || []).map((e) => [e.setor, e]));
    const escala = anteriores ? escalaDaJornada(etapas, anteriores) : null;
    const atributos = acaoSetor || ((setor) => `data-painel-filtro="setor" data-valor="${escapar(setor)}" title="Filtrar ${escapar(setor)}"`);
    const itens = etapas.map((e, i) => `<li class="jornada-etapa">
        <span class="jornada-n" aria-hidden="true">${i + 1}</span>
        <div class="jornada-nome">${e.setor ? `<button type="button" class="botao-link" ${atributos(e.setor)}>${iconeMini(iconeDoSetor(e.setor))}${escapar(e.setor)}</button>` : '<span class="texto-suave">Máquinas sem setor</span>'}</div>
        <div class="jornada-unidade">${escapar(nomeDaUnidade(e.unidade))}</div>
        <div class="jornada-pct">${pct(e.perda_pct)}<small>perda</small></div>
        ${htmlInstrumentoEtapa(e, antes.get(e.setor), escala, nomeAntes)}
        <dl class="jornada-numeros">
            ${soPerda ? "" : `<dt>Produzida</dt><dd>${n(e.producao)}</dd><dt>Peças boas</dt><dd>${n(e.pecas_boas)}</dd>`}
            <dt>Perda</dt><dd>${n(e.perda)}</dd>
            ${extras ? extras(e).map(([rotulo, valor]) => `<dt class="jornada-extra">${escapar(rotulo)}</dt><dd class="jornada-extra">${valor}</dd>`).join("") : ""}
        </dl></li>`).join("");
    const umaSo = etapas.length === 1;
    const nota = [umaSo ? "" : "Sem total: a mesma folha passa por várias etapas.",
        escala ? `Régua de 0 a ${numeroBr(escala.fim, 1)}%${umaSo ? "" : " em todas as etapas"}; o ponteiro é ${nomeAntes === "o período anterior" ? "o período atual" : "o dia"} e o anel vazado, ${nomeAntes}.` : "",
        rodape].filter(Boolean).join(" ");
    return `<section class="por-etapa jornada ${umaSo ? "jornada-uma" : ""}" aria-label="${escapar(titulo)}">
        <h4>${escapar(titulo)} ${htmlAjuda("Cada etapa conta na sua unidade (Impressoras, Corte e vinco, Guilhotina e Cortadeira em folhas; Colagem em cartuchos; Laminadora em kg; Destaque 01 ainda sem unidade). Não existe total da fábrica: a mesma folha passa por várias etapas, então somar as etapas contaria a folha mais de uma vez. A perda % só compara dentro da mesma etapa.")}</h4>
        <ol class="jornada-etapas">${itens}</ol>
        ${nota ? `<p class="texto-suave por-etapa-nota">${escapar(nota)}</p>` : ""}
    </section>`;
}

/**
 * "Comparar dentro da etapa" (R1): com várias etapas no recorte, os gráficos que comparam peças (motivos, rankings,
 * tendência, dispersão, mapa) são feitos numa etapa só, escolhida aqui (parâmetro `comparar`); os indicadores por
 * etapa e as listas continuam com tudo. `c` = resposta.compmatrizo.
 */
function htmlCompmatrizoEtapa(c) {
    if (!c || !c.etapa || !(c.etapas || []).length) return "";
    return `<div class="comparar-etapa" role="group" aria-label="Comparar dentro da etapa">
        <span class="comparar-etapa-rotulo">Gráficos comparados dentro de uma etapa ${htmlAjuda("Os gráficos abaixo comparam peças. A mesma folha passa por várias etapas e cada etapa conta numa unidade (folhas, cartuchos, kg), então somar as etapas contaria a mesma folha várias vezes e misturaria unidades. Por isso eles mostram uma etapa por vez: escolha qual. Os indicadores por etapa e as listas continuam com todas.")}</span>
        <div class="segmentos" aria-label="Etapa">${c.etapas.map((e) => `<button type="button" class="segmento ${e === c.etapa ? "ativo" : ""}" data-painel-param="comparar" data-valor="${escapar(e)}">${iconeMini(iconeDoSetor(e))}${escapar(e)}</button>`).join("")}</div>
        ${c.unidade ? `<span class="texto-suave">em ${escapar(nomeDaUnidade(c.unidade))}</span>` : ""}
    </div>`;
}

/** O recorte tem mais de uma etapa? Então os totais de produção e perda misturam etapas e não aparecem como número único. */
function variasEtapas(etapas) {
    return (etapas || []).length > 1;
}

const AJUDA_NUMEROS = {
    produzida: "Tudo o que a máquina fez, no sistema de produção: peças boas + perda.",
    pecasBoas: "Peças aproveitadas, no sistema de produção: as contadas menos o Scrap.",
    perda: "Peças perdidas: a soma dos motivos lançados no sistema de produção (setup, virando...), como no sistema de produção.",
};

/** "A produzir" da ficha de produção (view do Tráfego) e o cartão a usar; nada quando a OP não tem ficha. */
function htmlFichaOP(op) {
    const f = op.ficha;
    if (!f) return "";
    const cartoes = (op.materiais && op.materiais.cartao) || [];
    const folha = [f.folhas ? `${formatarNumero(f.folhas)} folhas disponíveis` : "", f.por_folha ? `${formatarNumero(f.por_folha)} por folha` : ""].filter(Boolean).join(" · ");
    const papel = [f.gramatura ? `${formatarNumero(f.gramatura)} g` : "", f.formato || ""].filter(Boolean).join(" · ");
    const cartao = cartoes.length
        ? `Cartão: ${cartoes.map((c) => c.descricao || c.item).join(" / ")}${cartoes[0].de === "requisitado" ? " (requisitado)" : ""}`
        : (papel ? `Cartão: ${papel} (o nome aparece quando o cartão for requisitado)` : "");
    return htmlInformacao("A produzir (ficha)", formatarNumero(f.a_produzir), {
        destaque: "pedido",
        detalhe: folha,
        detalhe2: cartao,
        ajuda: "Os números da ficha de produção: quantidade a produzir (o pedido mais a sobra da ficha), folhas de cartão previstas, quantas embalagens saem de cada folha, gramatura e formato. O cartão é o cadastrado na estrutura; sem ele, o já requisitado para a OP. As observações da ficha não aparecem: ficam numa tabela que o sistema não tem permissão de ler.",
    });
}

function htmlInformacao(rotulo, valor, { destaque = "", ajuda = "", detalhe = "", detalhe2 = "", origem = "", aviso = "" } = {}) {
    return `<div class="cartao informacao ${destaque}">
        ${htmlLogoOrigem(origem)}
        <div class="rotulo">${rotulo}${ajuda ? htmlAjuda(ajuda) : ""}</div>
        <div class="valor">${escapar(valor)}</div>
        ${detalhe ? `<div class="origem">${escapar(detalhe)}</div>` : ""}
        ${detalhe2 ? `<div class="origem">${escapar(detalhe2)}</div>` : ""}
        ${aviso ? `<div class="aviso-informacao">${escapar(aviso)}</div>` : ""}
    </div>`;
}

/**
 * Barra de uma máquina: peças boas em relação ao planejado. A faixa sombreada é a margem
 * aceitável da OP (mg = op.margem) e a linha escura marca o planejado (100%).
 */
function htmlBarraMaquina(m, mg) {
    if (m.percentual === null || m.percentual === undefined) return "";
    const teto = Math.max(100 + mg.acima * 2, m.percentual);
    const pos = (valor) => (Math.max(valor, 0) / teto) * 100;
    const inicioMargem = pos(100 - mg.abaixo);
    const larguraMargem = pos(100 + mg.acima) - inicioMargem;
    return `<div class="barra" role="img" aria-label="Peças boas: ${formatarPercentual(m.percentual)} do planejado">
        <div class="barra-preenchimento informativa" data-largura="${pos(m.percentual).toFixed(2)}"></div>
        <div class="barra-margem" style="left:${inicioMargem.toFixed(2)}%;width:${larguraMargem.toFixed(2)}%" title="Margem aceitável: ${textoMargem(mg)}"></div>
        <div class="barra-marcador" style="left:${pos(100).toFixed(2)}%" title="Quantidade planejada"></div>
    </div>`;
}

function htmlCartaoMaquina(m, mg) {
    const comPlano = m.status !== "SEM PLANEJAMENTO";
    const equipe = [
        m.operadores.length ? `Operador: ${m.operadores.slice(0, 3).join(", ")}${m.operadores.length > 3 ? ` +${m.operadores.length - 3}` : ""}` : "",
        m.turnos.length ? `Turno ${m.turnos.join("/")}` : "",
        m.turmas.length ? `Turma ${m.turmas.join("/")}` : "",
    ].filter(Boolean).join(" · ");
    const aviso = (texto) => `<div class="maquina-conferencia">${ICONES.aviso}<span>${texto}</span></div>`;
    const rodapeFontes = m.alerta ? aviso(escapar(m.alerta.texto))
        : m.sem_apontamento ? aviso(`Há produção no sistema de produção (<b>${formatarNumero(m.sem_apontamento.producao)}</b>), mas nenhum apontamento desta máquina.`)
        : `<div class="maquina-apontamentos texto-suave">${logoMini("apontamentos")} Quantidade apontada: ${formatarNumero(m.qtd_apontada)}</div>`;

    return `<div class="cartao cartao-maquina">
        <div class="maquina-topo">
            <div class="maquina-nome">${escapar(m.maquina)}${htmlEtiquetaPlanta(m.planta)}</div>
            ${logoMini("producao")}
        </div>
        ${m.operacao ? `<div class="maquina-operacao">${escapar(m.operacao)}</div>` : ""}
        <div class="maquina-numeros">
            <div><small>Planejado</small><b>${comPlano ? formatarNumero(m.qtd_planejada) : "-"}</b></div>
            <div><small>Peças boas</small><b>${formatarNumero(m.pecas_boas)}</b></div>
            <div><small>% do planejado</small><b>${formatarPercentual(m.percentual)}</b></div>
            ${m.faltam === 0 && m.diferenca > 0
                ? `<div><small>A mais</small><b>${formatarSinal(m.diferenca)}</b></div>`
                : `<div><small>Faltam</small><b>${m.faltam === null ? "-" : formatarNumero(m.faltam)}</b></div>`}
        </div>
        ${htmlBarraMaquina(m, mg)}
        <div class="maquina-rodape">
            <span>Produzido <b>${formatarNumero(m.producao_producao)}</b>${m.unidade ? ` ${nomeDaUnidade(m.unidade)}` : ""}</span>
            <span>Perda <b>${formatarNumero(m.perda)}</b>${m.perda_pct === null ? "" : ` (${formatarPercentual(m.perda_pct)})`}</span>
        </div>
        ${rodapeFontes}
        ${equipe ? `<div class="maquina-equipe">${escapar(equipe)}</div>` : ""}
    </div>`;
}

/** Avisos sobre os dados (conferência entre bases, nomes de máquina), num bloco que abre e fecha. */
function htmlAvisosDados(avisos) {
    if (!avisos.length) return "";
    return `<details class="cartao secao avisos-dados">
        <summary>${ICONES.aviso} ${avisos.length === 1 ? "1 aviso" : `${avisos.length} avisos`} sobre os dados desta OP</summary>
        <ul>${avisos.map((a) => `<li>${escapar(a.texto)}</li>`).join("")}</ul>
    </details>`;
}

/**
 * Tabela que mostra só as primeiras linhas e tem "Mostrar todos". O CSS esconde
 * as linhas .linha-extra até a seção ganhar a classe .expandida (ver app.js).
 */
function htmlTabelaExpansivel(colunas, linhas, vazio, limite = 8, id = "") {
    const cabecalho = colunas.map((c) => `<th class="${c.numerica ? "numero" : ""}" ${c.semFiltro ? "data-sem-filtro" : ""}>${c.titulo}</th>`).join("");
    const corpo = linhas.length
        ? linhas.map((linha, i) => (i < limite ? linha : linha.replace("<tr", '<tr class="linha-extra"'))).join("")
        : `<tr><td colspan="${colunas.length}">${vazio}</td></tr>`;
    const botao = linhas.length > limite
        ? `<div class="cartao-rodape"><button class="botao-link" data-acao="expandir" data-total="${linhas.length}">Mostrar todos (${formatarNumero(linhas.length)})</button></div>`
        : "";
    return `<div class="tabela-expansivel">
        <div class="tabela-rolagem"><table class="tabela-compacta" ${id ? `data-tabela="${id}"` : ""}><thead><tr>${cabecalho}</tr></thead><tbody>${corpo}</tbody></table></div>
        ${botao}
    </div>`;
}

/** Texto pronto para colar no WhatsApp / e-mail (botão "Copiar resumo"). */
function textoResumoOP(op) {
    const linhas = [
        `OP ${op.numero} — ${op.cliente}`,
        [op.produto !== "-" ? op.produto : "", op.faca !== "-" ? `Faca ${op.faca}` : ""].filter(Boolean).join(" | "),
        op.frase_resumo,
        `Produzida: ${formatarNumero(op.producao_producao)} | Peças boas: ${formatarNumero(op.pecas_boas)} | Perda: ${formatarNumero(op.perda_total)}${op.perda_pct === null ? "" : ` (${formatarPercentual(op.perda_pct)})`} | Solicitada: ${formatarNumero(op.quantidade_solicitada)} | CPA: ${op.quantidade_entregue === null ? "-" : formatarNumero(op.quantidade_entregue)}${op.status_op.rotulo ? ` | OP ${op.status_op.rotulo.toLowerCase()}` : ""}`,
    ].filter(Boolean);
    op.maquinas.forEach((m) => {
        const plano = m.qtd_planejada === null ? "sem planejado" : `planejado ${formatarNumero(m.qtd_planejada)}`;
        linhas.push(`• ${m.maquina}${m.operacao ? ` (${m.operacao})` : ""}: ${plano} | boas ${formatarNumero(m.pecas_boas)}${m.percentual === null ? "" : ` (${formatarPercentual(m.percentual)})`}`);
    });
    return linhas.join("\n");
}

/* ------------------------------ Registros da OP ------------------------------ */
/*
 * Uma lista só, do mais recente para o mais antigo, separada por dia: cada lançamento diz o que foi
 * (produção ou perda no sistema de produção, apontamento ou entrega de CPA no Apontamentos), quando, em que máquina, quem
 * e quanto. Filtros opcionais por tipo e máquina. As entregas chegam depois (pedido próprio, lidas na carga).
 */

const TIPOS_REGISTRO = {
    producao: { rotulo: "Produção", origem: "producao", sinal: "", total: "Produção" },
    perda: { rotulo: "Perda", origem: "producao", sinal: "", total: "Perda" },   // positiva, como no resto do sistema
    apontamento: { rotulo: "Apontamento", origem: "apontamentos", sinal: "", total: "Apontado" },
    entrega: { rotulo: "Entrega (CPA)", origem: "apontamentos", sinal: "", total: "CPA" },
};
const DIAS_SEMANA = ["dom", "seg", "ter", "qua", "qui", "sex", "sáb"];
const REGISTROS_POR_VEZ = 50;

/** Estado inicial dos filtros dos registros (o app.js guarda um por OP aberta). */
function registrosEstadoInicial() {
    return { tipo: "", maquina: "", limite: REGISTROS_POR_VEZ };
}

/** Registros da OP + entregas (se já chegaram), todos no mesmo formato, do mais recente ao mais antigo. */
function todosRegistros(op, entregas) {
    const lista = op.registros.slice();
    if (entregas && entregas.disponivel && !entregas.erro) {
        entregas.lancamentos.forEach((l) => lista.push({
            tipo: "entrega", origem: "apontamentos", quando: l.quando, maquina: null, maquina_original: null,
            lote: l.lote, palete: l.palete, nf: l.nf, sem_nf: l.sem_nf, turno: null, operador: l.usuario,
            quantidade: l.quantidade, cancelado: l.cancelado }));
    }
    return lista.sort((a, b) => (b.quando || "").localeCompare(a.quando || ""));
}

/** "2026-09-30T06:00:00" -> { dia: "2026-09-30", rotulo: "ter, 30/09/2026", hora: "06:00" } (sem hora se meia-noite). */
function partesDaData(iso) {
    if (!iso) return { dia: "", rotulo: "Sem data", hora: "" };
    const [data, horario = ""] = iso.split("T");
    const [a, m, d] = data.split("-");
    const semana = DIAS_SEMANA[new Date(Number(a), Number(m) - 1, Number(d)).getDay()];
    const hora = horario.slice(0, 5);
    return { dia: data, rotulo: `${semana}, ${d}/${m}/${a}`, hora: hora === "00:00" ? "" : hora };
}

function htmlRegistro(r) {
    const t = TIPOS_REGISTRO[r.tipo];
    const { hora } = partesDaData(r.quando);
    const onde = r.tipo === "entrega"
        ? `Estoque${r.lote ? ` <small>lote ${escapar(r.lote)}</small>` : ""}${r.palete ? ` <small>palete ${escapar(r.palete)}</small>` : ""}${r.nf ? ` <small>NF ${escapar(r.nf)}</small>` : ""}`
        : `${escapar(r.maquina || "-")}${r.maquina_original ? ` <small title="Nome da máquina no apontamento">${escapar(r.maquina_original)}</small>` : ""}`;
    const quem = [r.turno ? `Turno ${escapar(r.turno)}` : "", r.operador ? escapar(r.operador) : ""].filter(Boolean).join(" · ");
    return `<div class="registro registro-${r.tipo} ${r.cancelado || r.sem_nf ? "registro-cancelado" : ""}" role="row">
        <span class="registro-hora" role="cell">${hora}</span>
        <span class="registro-tipo" role="cell">${logoMini(t.origem)}<b>${t.rotulo}</b>${r.cancelado ? "<small>cancelada</small>"
            : r.sem_nf ? '<small title="Palete sem nota fiscal, ainda no estoque: não entregue, fora do CPA">sem NF</small>' : ""}</span>
        <span class="registro-onde" role="cell">${onde}</span>
        <span class="registro-quem" role="cell">${quem || '<span class="texto-suave">—</span>'}</span>
        <span class="registro-qtd" role="cell">${t.sinal}${formatarNumero(r.quantidade)}</span>
    </div>`;
}

/** Totais de um dia (todos os tipos, sem os cancelados e os paletes sem NF): "Produção 14.500 · Perda 1.135 · Apontado 9.000". */
function htmlTotaisDoDia(registros) {
    const somas = {};
    registros.forEach((r) => { if (!r.cancelado && !r.sem_nf) somas[r.tipo] = (somas[r.tipo] || 0) + r.quantidade; });
    return Object.keys(TIPOS_REGISTRO).filter((t) => somas[t])
        .map((t) => `<span class="total-${t}">${TIPOS_REGISTRO[t].total} <b>${formatarNumero(somas[t])}</b></span>`).join("");
}

/** A seção inteira. "entregas" = resposta de /api/ops/<n>/entregas (null enquanto carrega). */
function htmlRegistrosOP(op, entregas, estado) {
    const todos = todosRegistros(op, entregas);
    const contagem = (tipo) => todos.filter((r) => r.tipo === tipo).length;
    const comEntregas = entregas && entregas.disponivel && !entregas.erro;
    // Tipo sem nenhum registro não vira chip (seria um filtro que só leva a uma lista vazia).
    const chip = (tipo, rotulo, n) => tipo && !n && estado.tipo !== tipo ? "" : `<button type="button" class="chip-registro ${estado.tipo === tipo ? "ativo" : ""}" data-registro-tipo="${tipo}"
        title="${tipo ? "" : "Produção, perda e apontamentos (as entregas de CPA ficam no chip delas)"}"
        aria-pressed="${estado.tipo === tipo}">${tipo ? logoMini(TIPOS_REGISTRO[tipo].origem) : ""}${rotulo} <small>${n}</small></button>`;
    const maquinas = [...new Set(op.registros.map((r) => r.maquina).filter(Boolean))];
    const seletor = maquinas.length > 1
        ? `<label class="filtro-maquina-registros"><span class="visualmente-oculto">Máquina</span>
            <select data-registro-maquina><option value="">Todas as máquinas</option>${maquinas.map((m) =>
                `<option value="${escapar(m)}" ${m === estado.maquina ? "selected" : ""}>${escapar(m)}</option>`).join("")}</select></label>` : "";
    const situacaoEntregas = entregas === null ? '<span class="texto-suave">Carregando entregas (CPA)…</span>'
        : entregas.erro ? `<span class="chip-aviso-texto">Entregas (CPA) indisponíveis agora: ${escapar(entregas.erro)}</span>`
        : comEntregas && entregas.anteriores && entregas.desde
            ? `<span class="texto-suave">Entregas lançadas desde ${dataBr(entregas.desde)}: as anteriores não aparecem aqui (o total do CPA, no topo, conta todas).</span>` : "";

    // "Tudo" = os apontamentos de produção (Produção e Apontamentos). As entregas (CPA) são muitas e têm o chip delas;
    // o total de CPA de cada dia continua no cabeçalho do dia.
    const filtrados = todos.filter((r) => (estado.tipo ? r.tipo === estado.tipo : r.tipo !== "entrega")
        && (!estado.maquina || r.maquina === estado.maquina));
    const visiveis = filtrados.slice(0, estado.limite);
    const porDia = new Map();
    visiveis.forEach((r) => {
        const dia = partesDaData(r.quando).dia;
        if (!porDia.has(dia)) porDia.set(dia, []);
        porDia.get(dia).push(r);
    });
    const todosPorDia = (dia) => todos.filter((r) => partesDaData(r.quando).dia === dia);
    const dias = [...porDia.entries()].map(([dia, lista]) => `
        <div class="registro-dia" role="rowgroup">
            <div class="registro-dia-topo"><b>${escapar(partesDaData(lista[0].quando).rotulo)}</b><span class="registro-dia-totais">${htmlTotaisDoDia(todosPorDia(dia))}</span></div>
            ${lista.map(htmlRegistro).join("")}
        </div>`).join("");
    const restantes = filtrados.length - visiveis.length;

    return `<div class="registros-filtros">
            <div class="chips-registro" role="group" aria-label="Tipo de registro">
                ${chip("", "Tudo", todos.length - contagem("entrega"))}${chip("producao", "Produção", contagem("producao"))}${chip("perda", "Perda", contagem("perda"))}
                ${chip("apontamento", "Apontamento", contagem("apontamento"))}${comEntregas ? chip("entrega", "Entregas (CPA)", contagem("entrega")) : ""}
            </div>
            ${seletor}
        </div>
        ${situacaoEntregas ? `<p class="registros-aviso">${situacaoEntregas}</p>` : ""}
        ${filtrados.length ? `<div class="registros" role="table" aria-label="Registros da OP">
            <div class="registros-cabecalho" role="row"><span role="columnheader">Hora</span><span role="columnheader">O quê</span>
                <span role="columnheader">Onde</span><span role="columnheader">Turno · quem</span><span role="columnheader">Quantidade</span></div>
            ${dias}
        </div>` : '<p class="registros-vazio">Nenhum registro com esse filtro.</p>'}
        ${restantes > 0 ? `<div class="registros-mais"><button type="button" class="botao-link" data-acao="registros-mais">Mostrar mais (${formatarNumero(restantes)})</button></div>` : ""}`;
}

/**
 * A página da OP enquanto os dados chegam: o título já é o número (vem da rota). É para ele que o número clicado
 * na lista "voa" (view-transition-name op-titulo, js/movimento.js comTransicao), sem esperar o servidor.
 */
function htmlEsqueletoOp(numero) {
    return `<div class="tela tela-op">
        <div class="cartao cabecalho-op"><div class="cabecalho-op-info"><div class="linha-titulo">
            <h1 style="view-transition-name: op-titulo">OP ${escapar(numero)}</h1></div>
            <div class="esqueleto esqueleto-linha" style="width: 40%; height: 18px; margin-top: 10px"></div></div></div>
        <div class="esqueleto esqueleto-tabela" style="margin-top: 14px"></div>
    </div>`;
}

/** "Mais ações" da OP: o que não é das três principais, num menu de vidro que nasce do botão. */
function htmlMaisAcoesOp(op) {
    const n = encodeURIComponent(op.numero);
    const link = (href, icone, rotulo, dica) => `<a href="${href}" title="${escapar(dica)}">${icone} ${rotulo}</a>`;
    const botao = (acao, icone, rotulo, dica) => `<button type="button" data-acao="${acao}" title="${escapar(dica)}">${icone} ${rotulo}</button>`;
    return `<details class="menu-visual menu-mais-acoes">
        <summary class="botao botao-contorno botao-pequeno" aria-label="Mais ações da OP">Mais ações <span aria-hidden="true">▾</span></summary>
        <div class="menu-visual-itens" role="menu">
            ${link(`#/setup?op=${n}&periodo=tudo${sufixoTodasAsPlantas()}`, ICONES.setup, "Analisar setup", "Tempo de setup desta OP em cada máquina, por tipo")}
            ${link(`#/paradas?op=${n}&periodo=tudo${sufixoTodasAsPlantas()}`, ICONES.paradas, "Analisar paradas", "Paradas das máquinas enquanto rodavam esta OP, por motivo")}
            ${link(`#/turno?planta=1&op=${n}${sufixoTodasAsPlantas()}`, ICONES_FABRICA.fabrica, "Ver na planta", "O caminho da OP pelas máquinas, na planta da fábrica")}
            ${link(`#/comparar?tipo=op&itens=${n}`, ICONES.comparar, "Comparar", "Esta OP lado a lado com outras")}
            ${botao("copiar-resumo", ICONES.copiar, "Copiar resumo", "Texto pronto para WhatsApp ou e-mail")}
            ${botao("copiar-link", ICONES.link, "Copiar link", "Endereço desta OP para mandar a alguém")}
            ${botao("imprimir", ICONES.imprimir, "Imprimir", "Imprimir a página da OP")}
        </div>
    </details>`;
}

/** Página completa de uma OP. "op" é a resposta de /api/ops/<numero>. */
function htmlOP(op, fixada) {
    const rel = op.relacionadas || {};
    const cliente = textoUtil(op.cliente);
    const produto = textoUtil(op.produto);

    const maquinasOrdenadas = op.maquinas;   // ordem do sistema de produção: as máquinas são só informação
    const mg = op.margem;
    const faixa = mg.acima === mg.abaixo ? `±${textoMargem(mg)}` : textoMargem(mg);
    const cpaSobreSolicitada = op.quantidade_entregue !== null && op.quantidade_solicitada
        ? `${formatarPercentual((op.quantidade_entregue / op.quantidade_solicitada) * 100)} da solicitada` : "";

    return `<div class="tela tela-op">

        <div class="cartao cabecalho-op">
            <div class="cabecalho-op-info">
                <div class="linha-titulo">
                    <h1 style="view-transition-name: op-titulo">OP ${escapar(op.numero)}</h1>
                    ${htmlStatusOp(op.status_op)}
                    <button class="botao-icone" data-copiar="${escapar(op.numero)}" title="Copiar número da OP" aria-label="Copiar número da OP">${ICONES.copiar}</button>
                    <button class="botao-icone botao-estrela ${fixada ? "ativa" : ""}" data-acao="fixar" aria-pressed="${fixada}"
                        title="${fixada ? "Remover das fixadas" : "Fixar esta OP no início"}" aria-label="Fixar OP">${ICONES.estrela}</button>
                </div>
                <div class="cliente">${cliente ? `<a href="#/busca?cliente=${encodeURIComponent(cliente)}" title="Ver OPs deste cliente">${escapar(cliente)}</a>${op.cliente_apontamentos ? ` ${logoMini("apontamentos")}` : ""}` : "Cliente não informado"}</div>
                ${op.cliente_producao && op.cliente_apontamentos && normalizarBusca(op.cliente_producao) !== normalizarBusca(op.cliente_apontamentos)
                    ? `<div class="cliente-grupo">Grupo no sistema de produção: <a href="#/busca?cliente=${encodeURIComponent(op.cliente_producao)}" title="Ver OPs deste grupo">${escapar(op.cliente_producao)}</a> ${logoMini("producao")}</div>` : ""}
                ${produto ? `<div class="produto-op"><span class="copiavel" data-copiar="${escapar(produto)}" title="Clique para copiar" tabindex="0">${escapar(produto)}</span></div>` : ""}
                <div class="chips-relacionadas">
                    ${rel.faca ? `<a class="chip" href="#/busca?faca=${encodeURIComponent(rel.faca.valor)}" title="Ver OPs com esta faca">Faca ${escapar(rel.faca.valor)}${rel.faca.outras ? ` · +${formatarNumero(rel.faca.outras)} OPs` : ""}</a>` : ""}
                    ${op.plantas && op.plantas.length ? `<span class="chip chip-planta" title="Plantas por onde a OP passou">${op.plantas.length > 1 ? "Plantas" : "Planta"}: ${escapar(textoPlantas(op.plantas))}</span>` : ""}
                    ${op.ultima_atividade ? `<span class="texto-suave">Último registro: ${escapar(op.ultima_atividade)}</span>` : ""}
                </div>
            </div>
            <div class="cabecalho-op-lateral">
                <div class="acoes-op">
                    ${op.perda_total ? `<a class="botao botao-pequeno" href="#/perdas?op=${encodeURIComponent(op.numero)}&periodo=tudo${sufixoTodasAsPlantas()}" title="Motivos, máquinas e dias da perda desta OP">${ICONES.analisePerdas} Analisar perdas</a>` : ""}
                    <a class="botao botao-contorno botao-pequeno" href="#/rastreio?op=${encodeURIComponent(op.numero)}" title="De onde veio cada lote desta OP e para onde foram os que ela produziu">${ICONES.rastreio} Rastrear lotes</a>
                    ${op.materiais && op.materiais.arte ? `<button type="button" class="botao botao-contorno botao-pequeno" data-acao="ver-arte" title="Imagem da arte desta OP (a mesma do Apontamentos)">${ICONE_ARTE} Ver arte</button>` : ""}
                    ${htmlMaisAcoesOp(op)}
                </div>
            </div>
        </div>

        <div class="grade-pedido">
            ${htmlInformacao("Quantidade solicitada", op.tem_solicitada ? formatarNumero(op.quantidade_solicitada) : "-", { destaque: "pedido",
                detalhe: op.quantidade_minima === null ? "" : `Margem ${faixa}: ${formatarNumero(op.quantidade_minima)} a ${formatarNumero(op.quantidade_maxima)}`,
                ajuda: `Quantidade pedida na OP, no ERP. A margem de ${textoMargem(mg)} é só uma referência, igual para todas as OPs: na dúvida, vale a ficha de produção. Pode estar numa unidade diferente do planejado das máquinas.` })}
            ${htmlInformacao("Quantidade entregue", op.quantidade_entregue === null ? "-" : formatarNumero(op.quantidade_entregue), { origem: "apontamentos",
                destaque: op.quantidade_entregue === null ? "pedido em-breve" : "pedido",
                detalhe: op.quantidade_entregue === null ? "Sem CPA lançado ainda"
                    : ["CPA (entrada no estoque)", cpaSobreSolicitada, op.situacao === "PENDENTE" ? "" : situacao(op.situacao).rotulo].filter(Boolean).join(" · "),
                aviso: op.quantidade_sem_nf ? `${formatarNumero(op.quantidade_sem_nf)} em palete sem nota fiscal (no estoque): fora do CPA` : "",
                ajuda: `CPA: soma das entradas de produto acabado desta OP no estoque. Ficam de fora os lançamentos cancelados e os paletes sem nota fiscal que ainda estão no estoque (não entregues). ${op.frase_resumo}` })}
            ${htmlFichaOP(op)}
        </div>

        <div class="grade-informacoes">
            ${htmlInformacao("Produzida", formatarNumero(op.producao_producao), { origem: "producao",
                ajuda: AJUDA_NUMEROS.produzida + " Soma de todas as máquinas desta OP." })}
            ${htmlInformacao("Peças boas", formatarNumero(op.pecas_boas), { destaque: "principal", origem: "producao",
                detalhe: op.producao_producao ? `${formatarPercentual((op.pecas_boas / op.producao_producao) * 100)} do produzido` : "",
                ajuda: AJUDA_NUMEROS.pecasBoas + " Soma de todas as máquinas desta OP." })}
            ${htmlInformacao("Perda", formatarNumero(op.perda_total), { destaque: op.perda_total ? "tem-perda" : "", origem: "producao",
                detalhe: op.perda_pct === null ? "" : `${formatarPercentual(op.perda_pct)} da produção`,
                ajuda: AJUDA_NUMEROS.perda })}
            ${htmlInformacao("Apontada", formatarNumero(op.quantidade_apontada), { origem: "apontamentos",
                detalhe: "só para conferência",
                ajuda: "Soma da quantidade apontada em todas as máquinas desta OP. Serve só para conferência." })}
        </div>

        ${htmlAvisosDados(op.avisos)}

        <div class="titulo-secao"><h2>Máquinas${htmlAjuda("Planejado e produzido de cada máquina estão na unidade dela (folhas na impressora, cartuchos na máquina de colagem, que podem sair várias de uma folha): não dá para comparar direto com a quantidade solicitada nem somar entre máquinas. O % do planejado é só informação: quem diz se a OP fechou é a quantidade entregue (CPA).")}</h2></div>
        ${maquinasOrdenadas.length
            ? `<div class="grade-maquinas">${maquinasOrdenadas.map((m) => htmlCartaoMaquina(m, op.margem)).join("")}</div>`
            : '<div class="cartao secao"><p class="vazio">Nenhuma máquina encontrada para esta OP.</p></div>'}

        ${htmlRendimentoOP(op)}

        ${htmlIrmasOP(op)}

        ${htmlArteTintasLotes(op)}

        ${htmlCartaoAtendidoOP(op)}

        <div id="op-paletes"></div>

        <div class="cartao secao secao-registros">
            <div class="cartao-titulo"><span>Registros da OP ${htmlAjuda("Tudo o que foi lançado nesta OP, do mais recente para o mais antigo: produção e perda do sistema de produção, apontamentos e entregas (CPA) do Apontamentos. O logo mostra de onde veio cada linha.")}</span></div>
            <div id="op-registros" class="registros-corpo">${htmlRegistrosOP(op, null, registrosEstadoInicial())}</div>
        </div>
    </div>`;
}

/** Depois de a página existir, define a largura das barras (o CSS anima a transição). */
function animarBarras() {
    const barras = document.querySelectorAll("[data-largura]");
    if (!barras.length) return;
    // Ler offsetWidth obriga o navegador a calcular a largura 0 agora; assim a mudança abaixo anima.
    // (Antes eram dois requestAnimationFrame, que o navegador pode pausar e deixar a barra vazia.)
    void document.body.offsetWidth;
    barras.forEach((barra) => { barra.style.width = `${barra.dataset.largura}%`; });
}

/* ---------------------------------- Máquinas ---------------------------------- */

/** Lista de máquinas; com uma planta escolhida (`planta`), só as dela. */
function htmlMaquinas(dados, planta = "") {
    const maquinas = dados.maquinas.filter((m) => !planta || m.planta === planta);
    const cartoes = maquinas.map((m) => `<a class="cartao cartao-lista-maquina" href="${hrefFichaMaquina(m.nome)}" title="Abrir a ficha da ${escapar(m.nome)}">
            <div class="maquina-nome">${escapar(m.nome)}${planta ? "" : htmlEtiquetaPlanta(m.planta)}</div>
            <div class="maquina-numeros maquina-numeros-3">
                <div><small>OPs</small><b>${formatarNumero(m.n_ops)}</b></div>
                <div><small>Abertas</small><b>${formatarNumero(m.n_abertas)}</b></div>
                <div><small>Encerradas</small><b>${formatarNumero(m.n_encerradas)}</b></div>
            </div>
        </a>`).join("");

    return `<div class="tela">
        <div class="titulo-pagina"><h1>Máquinas</h1></div>
        <div class="grade-maquinas grade-maquinas-larga">${cartoes || '<div class="cartao secao"><p class="vazio">Nenhuma máquina encontrada.</p></div>'}</div>
    </div>`;
}

/**
 * Aprofundar a partir de uma máquina (I1 da evolução estratégica): os destinos que o cargo abre, com a máquina e o
 * período já aplicados. Fonte única dos caminhos "máquina → perdas, paradas, setup, performance, OPs".
 */
function destinosDaMaquina(nome, periodo = "30d") {
    const m = encodeURIComponent(nome);
    const p = `&periodo=${encodeURIComponent(periodo)}${sufixoTodasAsPlantas()}`;
    return [
        ["perdas", "Perdas", `#/perdas?maquina=${m}${p}`, ICONES.analisePerdas],
        ["paradas", "Paradas", `#/paradas?maquina=${m}${p}`, ICONES.paradas],
        ["setup", "Setup", `#/setup?maquina=${m}${p}`, ICONES.setup],
        ["performance", "Performance", `#/performance?maquina=${m}${p}`, ICONES.performance],
        ["busca", "OPs que rodaram nela", `#/busca?maquina=${m}${sufixoTodasAsPlantas()}`, ICONES.lista],
        ["turno", "Agora na fábrica", `#/turno?q=${m}`, ICONES.turno],
    ].filter(([tela]) => podeVerTela(tela));
}

/**
 * As OPs que mais pesaram num item de ranking ou alerta (I3 da evolução estratégica: a evidência sem recomeçar a
 * busca). `ops` = [{op, valor}] da API; `texto(valor)` formata o quanto (peças, minutos).
 */
function htmlOpsEnvolvidas(ops, texto = formatarNumero) {
    if (!ops || !ops.length) return "";
    return `<span class="ops-envolvidas">OPs: ${ops.map((o) => `<a href="#/op/${encodeURIComponent(o.op)}" title="${escapar(`OP ${o.op}: ${texto(o.valor)}`)}">${escapar(o.op)}</a>`).join(" · ")}</span>`;
}

/** Link para a ficha da máquina (todas as plantas: a máquina é uma só). */
function hrefFichaMaquina(nome) {
    return `#/maquinas?maquina=${encodeURIComponent(nome)}${sufixoTodasAsPlantas()}`;
}

const PERIODOS_FICHA = [["7d", "7 dias"], ["30d", "30 dias"], ["90d", "90 dias"]];

/**
 * Ficha da máquina (N3): tudo de UMA máquina numa página, a partir das telas que já existem (mesmos números delas).
 * `d` = { maquina, periodo, setor, unidade, painel, paradas, setup, performance } (cada análise pode faltar: sem
 * permissão ou fonte indisponível, o cartão diz por quê, nunca mostra zero).
 */
function htmlFichaMaquina(d) {
    const nome = d.maquina;
    const etapa = d.painel && d.painel.kpis ? d.painel.kpis.atual : null;
    const pa = d.paradas && d.paradas.kpis ? d.paradas.kpis.atual : null;
    const st = d.setup && d.setup.kpis ? d.setup.kpis.atual : null;
    const pf = d.performance && d.performance.kpis ? d.performance.kpis.atual : null;
    const semDado = (r) => `<p class="texto-suave">${escapar(r && r.indisponivel ? r.indisponivel : "Sem acesso ou sem dado nesta tela.")}</p>`;
    const cartao = (titulo, corpo, href) => `<section class="cartao ficha-cartao"><h3>${titulo}</h3>${corpo}
        ${href ? `<a class="botao-link" href="${href}">Abrir com esta máquina</a>` : ""}</section>`;
    const destinos = destinosDaMaquina(nome, d.periodo);
    const hrefDe = (tela) => (destinos.find(([t]) => t === tela) || [])[2];
    const unidade = d.unidade ? nomeDaUnidade(d.unidade) : "unidade não definida";
    const periodos = `<div class="segmentos" aria-label="Período da ficha">${PERIODOS_FICHA.map(([v, r]) =>
        `<a class="segmento ${v === d.periodo ? "ativo" : ""}" href="${hrefFichaMaquina(nome)}&periodo=${v}">${r}</a>`).join("")}</div>`;
    return `<div class="tela tela-ficha-maquina">
        <div class="titulo-pagina"><h1>${escapar(nome)}</h1>${periodos}</div>
        <p class="ficha-contexto">${d.setor ? `${iconeMini(iconeDoSetor(d.setor))}${escapar(d.setor)} · ` : ""}conta em ${escapar(unidade)} ${htmlEtiquetaPlanta(d.planta)}</p>
        <div class="ficha-grade">
            ${cartao(`Perda ${logoMini("producao")}`, etapa ? `<b class="ficha-numero">${etapa.perda_pct === null || etapa.perda_pct === undefined ? "-" : `${numeroBr(etapa.perda_pct, 2)}%`}</b>
                <span class="texto-suave">${formatarNumero(etapa.perda)} de ${formatarNumero(etapa.producao)} ${escapar(unidade)} produzidas · ${contagem(etapa.ops, "OP", "OPs")}</span>` : semDado(d.painel), hrefDe("perdas"))}
            ${cartao(`Paradas ${logoMini("producao")}`, pa ? `<b class="ficha-numero">${horasMinutos(pa.minutos / 60)}</b>
                <span class="texto-suave">${contagem(pa.paradas, "parada", "paradas")} dentro do turno${pa.nao_identificada && pa.nao_identificada.minutos ? ` · ${duracao(pa.nao_identificada.minutos)} sem motivo` : ""}</span>` : semDado(d.paradas), hrefDe("paradas"))}
            ${cartao(`Setup ${logoMini("producao")}`, st ? `<b class="ficha-numero">${horasMinutos(st.minutos / 60)}</b>
                <span class="texto-suave">${contagem(st.trocas, "bloco", "blocos")}${st.media_troca ? ` · média ${duracao(st.media_troca)}` : ""}</span>` : semDado(d.setup), hrefDe("setup"))}
            ${cartao(`Performance ${logoMini("producao")}`, pf && pf.performance !== null && pf.performance !== undefined ? `<b class="ficha-numero">${numeroBr(pf.performance, 1)}%</b>
                <span class="texto-suave">em ${horasMinutos(pf.horas)} de produção ${htmlNatureza("premissa", "Velocidade do sistema de produção × o fator de ajuste.")}</span>` : semDado(d.performance), hrefDe("performance"))}
        </div>
        <nav class="ficha-destinos" aria-label="Aprofundar nesta máquina"><h2>Aprofundar</h2>
            ${destinos.map(([, rotulo, href, icone]) => `<a class="botao botao-contorno" href="${href}">${icone}<span>${escapar(rotulo)}</span></a>`).join("")}
        </nav>
    </div>`;
}

/** Área técnica (Ctrl+Shift+M): para quem mantém o sistema, não aparece no menu. */
function htmlManutencao(maquinas, colunas, desempenho) {
    return `<div class="tela">
        <div class="titulo-pagina"><h1>Área técnica</h1><a class="botao-link" href="#/ajuda?grupo=ti">Perguntas frequentes da TI</a>
            <button type="button" class="botao-link" data-acao="efeitos-completos" title="Este computador entrou no modo leve (sem a lente do vidro) por ter travado animações. Volta aos efeitos completos; se travar de novo, ele volta sozinho ao modo leve.">Efeitos completos neste computador</button></div>
        ${desempenho && desempenho.login_sem_https ? `<div class="cartao secao"><div class="maquina-conferencia" role="alert">${ICONES.aviso}<span>Sem HTTPS: a senha passa sem criptografia na rede. Veja <code>docs/OPERACAO.md</code> (Login e usuários).</span></div></div>` : ""}
        <div class="cartao secao"><div class="diagnostico-corpo">
            <h2 class="subtitulo-diagnostico">Desempenho do servidor <small class="texto-suave">(atualiza a cada 5 s)</small></h2>
            <div id="desempenho-servidor">${htmlDesempenhoServidor(desempenho)}</div></div></div>
        <div class="cartao secao"><div class="diagnostico-corpo">${htmlDiagnostico(maquinas, colunas)}</div></div>
    </div>`;
}

/** Números de /api/diagnostico/desempenho: o servidor agora (processador, memória, tempo de resposta, filas). */
function htmlDesempenhoServidor(d) {
    if (!d) return '<p class="vazio">Sem informação.</p>';
    const t = d.tempo_resposta_ms || {};
    const calculos = (d.protecao && d.protecao.filas && d.protecao.filas.calculos) || {};
    const r = d.respostas || {};
    const prontas = (r.prontas || 0) + (r.nao_modificadas || 0) + (r.esperaram || 0);
    const servidasProntas = prontas + (r.calculadas || 0) ? (prontas / (prontas + (r.calculadas || 0))) * 100 : null;
    const ligado = d.ligado_ha_s >= 86400 ? `${numeroBr(d.ligado_ha_s / 86400, 1)} dias`
        : d.ligado_ha_s >= 3600 ? horasMinutos(d.ligado_ha_s / 3600) : `${Math.round(d.ligado_ha_s / 60)} min`;
    const recusados = (calculos.recusados || 0) + (d.protecao ? d.protecao.pedidos_recusados_por_pessoa : 0);
    return `<div class="kpis-painel" aria-label="Desempenho do servidor">
        ${grafKpi({ rotulo: "Processador da máquina", valor: d.cpu_maquina, formato: "pct",
            observacao: `${numeroBr(d.cpu_processo, 1)}% de 1 núcleo, de ${d.nucleos} núcleos · prioridade ${escapar(d.protecao ? d.protecao.prioridade : "-")}`,
            ajuda: "Quanto do processador da máquina o OPTracker usou nos últimos segundos. O Python calcula uma tela de cada vez, então o máximo que o sistema consegue usar é cerca de 1 núcleo." })}
        ${grafKpi({ rotulo: "Memória", valor: d.memoria_mb, formato: "decimal1", unidade: "MB",
            observacao: d.memoria_pico_mb ? `maior valor: ${numeroBr(d.memoria_pico_mb, 1)} MB` : "",
            ajuda: "Memória em uso pelo OPTracker. Os dados ficam carregados uma vez só e servem a todos; as respostas prontas têm limite próprio." })}
        ${grafKpi({ rotulo: "Tempo de resposta médio", valor: t.media, formato: "decimal1", unidade: "ms",
            observacao: t.pedidos ? `95% em até ${numeroBr(t.p95, 1)} ms · ${formatarNumero(t.pedidos)} pedidos no último minuto` : "nenhum pedido no último minuto",
            ajuda: "Tempo médio dos pedidos do último minuto, do servidor receber até terminar de responder. Embaixo: 95 de cada 100 pedidos saíram em até esse tempo." })}
        ${grafKpi({ rotulo: "Pedidos por minuto", valor: d.pedidos_por_minuto, formato: "decimal1",
            observacao: `${formatarNumero(d.em_andamento)} em andamento agora · maior pico: ${formatarNumero(d.maior_em_andamento)}`,
            ajuda: "Média dos últimos minutos." })}
        ${grafKpi({ rotulo: "Telas servidas prontas", valor: servidasProntas, formato: "pct",
            observacao: `${formatarNumero(r.respostas || 0)} guardadas (${numeroBr(r.mb || 0, 1)} de ${r.limite_mb || 0} MB)`,
            ajuda: "Pedidos que receberam uma tela já calculada (sem gastar processador). Cada tela é calculada uma vez por atualização dos dados." })}
        ${grafKpi({ rotulo: "Fila de cálculos", valor: calculos.esperando || 0,
            observacao: `${calculos.ocupadas || 0} de ${calculos.vagas || "-"} vagas em uso · maior fila: ${calculos.maior_fila || 0} · recusados: ${formatarNumero(recusados)}`,
            ajuda: "Telas novas esperando para serem calculadas. A fila tem limite: passou dele, a tela de quem pediu tenta de novo sozinha em instantes, e a máquina nunca acumula trabalho." })}
    </div>
    <p class="texto-suave">Ligado há ${ligado} · ${formatarNumero((d.pedidos || {}).total || 0)} pedidos atendidos · ${d.threads} threads.</p>`;
}

function htmlDiagnosticoColunas(colunas) {
    const nomes = { op: "OP", qtd_solicitada: "Qtd solicitada", qtd_apontada: "Qtd apontada", qtd_produzida: "Qtd produzida",
        qtd_planejada: "Qtd planejada", maquina: "Máquina", data: "Data", cliente: "Cliente", produto: "Produto", operacao: "Operação",
        faca: "Faca", turno: "Turno", turma: "Turma", operador: "Operador", qtd_refugo: "Refugo", status_detalhe: "Detalhe (Scrap)",
        motivo_refugo: "Motivo do refugo" };
    const blocos = Object.entries(colunas || {}).map(([fonte, c]) => {
        const linhas = Object.entries(c.usadas).map(([interno, original]) => {
            const aprox = (c.aproximadas || []).includes(interno);
            const estado = original === null ? '<span class="chip-aviso-texto">não encontrada</span>'
                : `${escapar(original)}${aprox ? ' <small class="chip-aviso-texto">(escolhida por aproximação: confira)</small>' : ""}`;
            return `<tr><td>${escapar(nomes[interno] || interno)}</td><td>${estado}</td></tr>`;
        }).join("");
        const usadas = new Set(Object.values(c.usadas).filter(Boolean));
        const ignoradas = c.lidas.filter((n) => !usadas.has(n));
        const data = c.linhas_com_data === null ? "" : `<p class="texto-suave">Linhas com data preenchida: <b>${formatarNumero(c.linhas_com_data)}</b> de ${formatarNumero(c.linhas)}.</p>`;
        return `<h3>${escapar(fonte)}</h3>${data}
            <div class="tabela-rolagem"><table class="tabela-compacta" data-tabela="diag-colunas-${escapar(fonte)}"><thead><tr><th>O sistema usa</th><th>Coluna da base</th></tr></thead><tbody>${linhas}</tbody></table></div>
            <p class="texto-suave"><b>Colunas da base que o sistema não usa:</b> ${ignoradas.length ? escapar(ignoradas.join(", ")) : "nenhuma"}.</p>`;
    }).join("");
    return `<hr><h2 class="subtitulo-diagnostico">Colunas lidas de cada base</h2>${blocos || '<p class="vazio">Sem informação.</p>'}`;
}

function htmlDiagnostico(d, colunas) {
    const tabela = (colunas, linhas, vazio) => linhas.length
        ? `<div class="tabela-rolagem"><table class="tabela-compacta" data-tabela="diag-${escapar(colunas[0])}"><thead><tr>${colunas.map((c) => `<th>${c}</th>`).join("")}</tr></thead><tbody>${linhas.join("")}</tbody></table></div>`
        : `<p class="vazio">${vazio}</p>`;
    return `
        <p class="texto-suave">O sistema <b>não adivinha</b> equivalências: só usa as confirmadas em <code>backend/services/maquinas.py</code>.
        As listas abaixo mostram o que sobrou de cada lado, para ajudar a confirmar novos casos.</p>
        <p><a href="#/busca?divergencia=1">Ver as OPs com divergência de máquina</a></p>
        <h3>No Produção, sem nenhum apontamento com o nome equivalente</h3>
        ${tabela(["Recurso no sistema de produção", "Nome procurado nos apontamentos", "OPs"],
            d.producao_sem_par_no_apontamentos.map((m) => `<tr><td>${escapar(m.nome)}</td><td>${escapar(m.procurado_no_apontamentos)}${m.mapeado ? "" : ' <small class="texto-suave">(sem equivalência cadastrada)</small>'}</td><td class="numero">${formatarNumero(m.ops)}</td></tr>`),
            "Todos os recursos do sistema de produção têm apontamentos.")}
        <h3>Nos apontamentos (SQL Apontamentos), sem nenhum recurso do sistema de produção correspondente</h3>
        ${tabela(["Nome nos apontamentos", "OPs"],
            d.apontamentos_sem_par_no_producao.map((m) => `<tr><td>${escapar(m.nome)}${m.conhecida ? ' <small class="texto-suave">(só existe nos apontamentos, já registrada)</small>' : ' <small class="chip-aviso-texto">(pendente)</small>'}</td><td class="numero">${formatarNumero(m.ops)}</td></tr>`),
            "Todos os nomes dos apontamentos têm correspondente no sistema de produção.")}
        <h3>Máquinas sem planta cadastrada</h3>
        <p class="texto-suave">As OPs que só passaram por elas aparecem só em "Ambas". Cadastre a planta em <code>PLANTA_DA_MAQUINA</code> (mesmo arquivo).</p>
        ${tabela(["Máquina", "OPs"], (d.sem_planta || []).map((m) => `<tr><td>${escapar(m.nome)}</td><td class="numero">${formatarNumero(m.ops)}</td></tr>`),
            "Todas as máquinas têm planta.")}
        <h3>Máquinas do sistema de produção sem setor</h3>
        <p class="texto-suave">O Produção não traz o setor (<code>CodSetor</code>) delas: ficam fora de qualquer filtro de setor. O setor nunca é deduzido do nome.</p>
        ${tabela(["Máquina", "OPs"], (d.sem_setor || []).map((m) => `<tr><td>${escapar(m.nome)}</td><td class="numero">${formatarNumero(m.ops)}</td></tr>`),
            "Todas as máquinas do sistema de produção têm setor.")}
        <h3>Equivalências confirmadas (${formatarNumero(d.equivalencias_cadastradas.length)})</h3>
        ${tabela(["Produção", "Apontamentos"], d.equivalencias_cadastradas.map((e) => `<tr><td>${escapar(e.producao)}</td><td>${escapar(e.apontamentos)}</td></tr>`), "Nenhuma.")}
        ${htmlDiagnosticoColunas(colunas)}`;
}

/* ----------------------------------- Rodapé ----------------------------------- */

function formatarDataHora(iso) {
    // Fuso explícito (BRT): sem ele, um ISO com "Z" é convertido de UTC e um sem "Z" é lido como
    // hora local do PC/TV, e as horas passam a mentir em 3 h. Data inválida vira "-" (antes, "Invalid Date").
    if (!iso) return "-";
    const data = new Date(iso);
    if (Number.isNaN(data.getTime())) return "-";
    const fuso = "America/Sao_Paulo";
    const dia = data.toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit", timeZone: fuso });
    const hora = data.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit", timeZone: fuso });
    const hoje = new Date().toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit", year: "numeric", timeZone: fuso });
    const diaComAno = data.toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit", year: "numeric", timeZone: fuso });
    return diaComAno === hoje ? `${dia} às ${hora}` : `${diaComAno} às ${hora}`;
}

/** Rodapé: quando os dados foram atualizados e o botão de atualizar. "s" é a resposta de /api/status. */
/** O servidor parou de responder: os números da tela são os da última vez que ele respondeu. */
function htmlRodapeSemServidor() {
    return `<span class="pilula pilula-erro" role="status" title="A tela continua mostrando o que já tinha sido carregado. Assim que o servidor responder, o rodapé volta ao normal sozinho.">Sem resposta do servidor · tentando de novo...</span>`;
}

function htmlRodape(s) {
    if (!s) return "";
    const atualizando = s.estado === "recarregando" || s.estado === "carregando";
    const novos = Boolean(s.desatualizado && s.desatualizado.length);
    return `${s.modo_demo ? '<span class="pilula">Demonstração</span>' : ""}
        ${s.origem === "sql" ? '<span class="pilula" title="Os dados vêm direto do banco, não das bases">Banco SQL</span>' : ""}
        <span>${atualizando ? '<span class="roda roda-pequena" aria-hidden="true"></span> Atualizando...' : `Atualizado em ${escapar(formatarDataHora(s.atualizado_em))}`}</span>
        ${s.proxima_atualizacao && !atualizando ? `<span title="O sistema se atualiza sozinho algumas vezes por dia">Próxima: ${escapar(formatarDataHora(s.proxima_atualizacao))}</span>` : ""}
        ${novos && !atualizando ? '<span class="pilula pilula-aviso">Há informações novas</span>' : ""}
        ${s.completando && s.completando.length && !atualizando ? `<span title="${escapar(`Ainda chegando do banco: ${s.completando.join(", ")}. O resto do sistema já pode ser usado; essa parte entra sozinha quando a leitura terminar.`)}"><span class="roda roda-pequena" aria-hidden="true"></span> Completando ${s.completando.length === 1 ? "1 parte" : `${s.completando.length} partes`}...</span>` : ""}
        ${s.erro && !atualizando ? `<span class="pilula pilula-erro" tabindex="0" title="${escapar(`${typeof s.erro === "string" ? `Motivo: ${s.erro}\n\n` : ""}Os dados de ${formatarDataHora(s.atualizado_em)} continuam valendo.${s.proxima_atualizacao ? ` O sistema tenta de novo sozinho (próxima: ${formatarDataHora(s.proxima_atualizacao)}).` : ""}`)}">Não foi possível atualizar${s.erro_em ? ` às ${escapar(new Date(s.erro_em).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" }))}` : ""} · mostrando os dados anteriores</span>` : ""}
        <button class="botao-link" data-acao="atualizar" ${atualizando ? "disabled" : ""}>${ICONES.atualizar} ${novos ? "Atualizar agora" : "Atualizar"}</button>`;
}
