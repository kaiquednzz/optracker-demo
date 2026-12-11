/*
 * views_atendimento.js - tela "Cartão atendido" (#/atendimento; motor de telas de análise do app.js, TELAS_ANALISE)
 * e o cartão "Cartão atendido" da página da OP.
 * Folhas de cartão (FL) que o almoxarifado atendeu para cada OP, por OP, faca, máquina, cliente, produto, cartão e
 * período. Regras em backend/services/atendimento.py.
 */

const ATENDIMENTO_PADRAO = {
    planta: "", periodo: "30d", periodo_de: "", periodo_ate: "", maquina: "", setor: "", faca: "", cliente: "", produto: "", op: "",
    cartao: "", extra: "", status: "", tendencia_agrupar: "auto", ranking_dimensao: "faca", ranking_medida: "folhas", ranking_limite: "",
};
const ATENDIMENTO_FILTROS = ["planta", "periodo", "periodo_de", "periodo_ate", "maquina", "setor", "faca", "cliente", "produto", "op", "cartao", "extra", "status"];
const CAMPOS_ATENDIMENTO = ["maquina", "setor", "faca", "cliente", "produto", "op", "cartao", "extra"];
// Filtro "Requisição extra" (RME): as OPs com (ou sem) requisição extra no período, com todos os lançamentos delas.
const FILTRO_EXTRA = [["", "Todas"], ["com", "Com extra"], ["sem", "Sem extra"]];
const AJUDA_EXTRA = "Requisição extra (RME no ERP): cartão pedido além da requisição normal (RMP) da OP. Já está somada nas folhas atendidas.";
const DIMENSOES_ATENDIMENTO = { faca: "facas", maquina: "máquinas", cliente: "clientes", produto: "produtos", cartao: "cartões" };
const MEDIDAS_ATENDIMENTO = {
    folhas: { rotulo: "folhas atendidas", formato: (v) => formatarNumero(v) },
    emb: { rotulo: "embalagens (pela estrutura)", formato: (v) => formatarNumero(v) },
    ops: { rotulo: "nº de OPs", formato: (v) => formatarNumero(v) },
    extras: { rotulo: "folhas de requisição extra", formato: (v) => formatarNumero(v) },
};
const TRANSACOES_ATENDIMENTO = { RMP: "Requisição", RME: "Requisição extra", DMP: "Devolução", DPCI: "Devolução" };

/** Célula da transação: o nome por extenso e o código ao lado (como no ERP). A extra fica em destaque. */
function htmlTransacaoAtendimento(transacao) {
    const nome = TRANSACOES_ATENDIMENTO[transacao];
    if (!nome) return escapar(transacao);
    return `${transacao === "RME" ? `<b>${nome}</b>` : nome} <span class="texto-suave">${escapar(transacao)}</span>`;
}
const AJUDA_EMB = "Embalagens = folhas × quantas embalagens saem de uma folha no processo da OP (cadastro da estrutura no ERP). "
    + "Quando o cartão lançado não diz o processo e a OP tem mais de um, fica \"sem conversão\": o sistema não escolhe no escuro.";

let atendimentoDesenhado = { d: null, p: null };

function htmlAtendimento(p, opcoes) {
    return `<div class="tela tela-perdas tela-atendimento">
        <header class="perdas-topo">
            <h1>Cartão atendido</h1>
        </header>
        <section class="painel" aria-label="Cartão atendido">
            ${htmlPainelFiltros(p, opcoes, CAMPOS_ATENDIMENTO)}
            <div id="painel-visuais"><div class="esqueleto esqueleto-tabela"></div></div>
        </section>
    </div>`;
}

/** "84.500" ou "-" (sem conversão). */
function textoEmbalagens(emb) {
    return emb === null || emb === undefined ? '<span class="texto-suave" title="Sem conversão: a estrutura não diz qual processo usou este cartão">sem conversão</span>' : formatarNumero(emb);
}

function textoFatores(fatores) {
    return fatores && fatores.length ? fatores.map((f) => numeroBr(f, f % 1 ? 2 : 0)).join(" e ") : "-";
}

function htmlAtendimentoVisuais(d, p) {
    atendimentoDesenhado = { d: d.indisponivel ? null : d, p };
    if (d.indisponivel) {
        return `<section class="cartao secao setup-indisponivel" role="status">
            <h2>Estes dados vêm só do banco</h2>
            <p>${escapar(d.indisponivel)} Com o sistema ligado ao banco, a tela aparece completa.</p>
        </section>`;
    }
    const a = d.kpis.atual, b = d.kpis.anterior || {};
    const principal = d.cartao_principal;
    const frase = !a.lancamentos
        ? "Nenhum cartão atendido com estes filtros."
        : principal && principal.pct !== null && a.cartoes > 1
            ? `O cartão mais atendido foi ${principal.nome} (${formatarPercentual(principal.pct)} das folhas${principal.descricao ? `, ${principal.descricao}` : ""}).`
            : `${contagem(a.ops, "OP recebeu", "OPs receberam")} cartão ${principal ? principal.nome : ""} no período.`;
    const semConversao = a.folhas_sem_conversao
        ? `${formatarNumero(a.folhas_sem_conversao)} folhas (${formatarPercentual(a.pct_sem_conversao || 0)}) sem conversão` : "";
    const kpis = `<div class="kpis-painel kpis-perdas" aria-label="Indicadores">
        ${grafKpi({ rotulo: `Folhas atendidas ${logoMini("apontamentos")}`, valor: a.folhas, anterior: b.folhas, neutro: true, observacao: contagem(a.lancamentos, "lançamento", "lançamentos"),
            ajuda: "Folhas de cartão (FL) requisitadas para as OPs (requisição normal e extra) menos as devolvidas (DMP e DPCI), pela data do movimento." })}
        ${grafKpi({ rotulo: "Embalagens (pela estrutura)", valor: a.emb, anterior: b.emb, neutro: true, observacao: semConversao, ajuda: AJUDA_EMB })}
        ${grafKpi({ rotulo: "OPs atendidas", valor: a.ops, anterior: b.ops, neutro: true, observacao: contagem(a.cartoes, "cartão", "cartões"),
            ajuda: "OPs que receberam (ou devolveram) cartão em folha no período." })}
        ${grafKpi({ rotulo: `Requisição extra ${logoMini("apontamentos")}`, valor: a.extras, anterior: b.extras, neutro: true,
            observacao: a.extras ? `${formatarPercentual(a.pct_extra || 0)} do requisitado · ${contagem(a.ops_com_extra, "OP", "OPs")}` : "",
            ajuda: `${AJUDA_EXTRA} Clique para ver só as OPs com requisição extra.`,
            filtro: { campo: "extra", valor: "com", ativo: p.extra === "com" } })}
        ${grafKpi({ rotulo: `Devolvidas ${logoMini("apontamentos")}`, valor: a.devolvidas, observacao: a.atendidas ? `${formatarPercentual((a.devolvidas / a.atendidas) * 100)} do requisitado` : "",
            ajuda: "Folhas que voltaram ao estoque (DMP e DPCI). Já estão descontadas das folhas atendidas." })}
    </div>`;
    const pontos = d.tendencia.pontos.map((x) => ({ ...x, partes: { folhas: x.folhas } }));
    const tendencia = grafTendencia({ pontos }, {
        series: ["folhas"], cor: () => "m-cor-3", valor: (x) => Math.max(x.folhas, 0), linhaDe: (x) => x.ops,
        textoValor: formatarNumero, textoLinha: (v) => `${numeroBr(v, 0)} OPs`,
        descrever: (x) => `${x.rotulo}: ${formatarNumero(x.folhas)} folhas para ${contagem(x.ops, "OP", "OPs")}${x.extras ? `, ${formatarNumero(x.extras)} em requisição extra` : ""}${x.devolvidas ? ` (${formatarNumero(x.devolvidas)} devolvidas)` : ""}`,
        vazio: "Nenhum cartão atendido no período.", rotulo: "Folhas atendidas ao longo do tempo",
        atributosPonto: (x) => `data-painel-periodo data-de="${x.inicio}" data-ate="${x.fim}"`,
        ativo: (x) => periodoPorDatas(p) && p.periodo_de === x.inicio && p.periodo_ate === x.fim,
    });
    const atual = p.tendencia_agrupar === "auto" ? `Automático (${NOME_AGRUPAMENTO[d.tendencia.agrupar] || d.tendencia.agrupar})` : null;
    const selecionar = (param, lista, valor) => `<select data-painel-param="${param}" aria-label="${param}">${lista.map(([v, r]) =>
        `<option value="${v}" ${v === valor ? "selected" : ""}>${r}</option>`).join("")}</select>`;
    const medida = MEDIDAS_ATENDIMENTO[p.ranking_medida] || MEDIDAS_ATENDIMENTO.folhas;
    const ranking = d.ranking.itens.map((i) => ({
        nome: i.nome, detalhe: `${i.pct === null ? "" : `${formatarPercentual(i.pct)} das folhas · `}${contagem(i.ops, "OP", "OPs")}${i.descricao ? ` · ${i.descricao}` : ""}`,
        valor: i[p.ranking_medida], texto: medida.formato(i[p.ranking_medida]),
        titulo: `${i.nome}: ${formatarNumero(i.folhas)} folhas${i.extras ? ` (${formatarNumero(i.extras)} em requisição extra, ${contagem(i.ops_extra, "OP", "OPs")})` : ""}, ${formatarNumero(i.emb)} embalagens${i.sem_conversao ? ` (${formatarNumero(i.sem_conversao)} folhas sem conversão)` : ""}, ${contagem(i.ops, "OP", "OPs")}`,
        atributos: `data-painel-filtro="${p.ranking_dimensao}" data-valor="${escapar(i.nome)}"`, ativo: filtroTem(p[p.ranking_dimensao], i.nome),
    }));
    const notaMaquina = p.ranking_dimensao === "maquina"
        ? " Na máquina, cada OP conta com todo o cartão dela em todas as máquinas por onde passou (o ERP não diz em que máquina a folha entrou): as máquinas não somam o total." : "";
    const colunasOp = [{ titulo: "OP" }, { titulo: `Folhas atendidas ${logoMini("apontamentos")}`, numerica: true }, { titulo: "Requisição extra", numerica: true }, { titulo: "Devolvidas", numerica: true },
        { titulo: "Embalagens", numerica: true }, { titulo: "Por folha", numerica: true }, { titulo: `Entregue (CPA) ${logoMini("apontamentos")}`, numerica: true },
        { titulo: "Solicitada", numerica: true }, { titulo: "Cartão" }, { titulo: "Último movimento" }, { titulo: "Faca" }, { titulo: "Cliente" }, { titulo: "Planta" }];
    const linhasOp = d.lista.itens.map((i) => `<tr>
        <td data-valor="${escapar(i.op)}">${linkOp(i.op)}${i.status && i.status !== "ENCERRADA" ? ` <span class="chip chip-pequeno">${escapar(NOME_STATUS[i.status] || i.status)}</span>` : ""}</td>
        <td class="numero" data-valor="${i.folhas}"><b>${formatarNumero(i.folhas)}</b></td>
        <td class="numero" data-valor="${i.extras}">${i.extras ? formatarNumero(i.extras) : "-"}</td>
        <td class="numero" data-valor="${i.devolvidas}">${i.devolvidas ? formatarNumero(i.devolvidas) : "-"}</td>
        <td class="numero" data-valor="${i.emb ?? ""}">${textoEmbalagens(i.emb)}</td>
        <td class="numero" data-valor="${i.fatores.length ? i.fatores[0] : ""}">${textoFatores(i.fatores)}</td>
        <td class="numero" data-valor="${i.entregue ?? ""}">${i.entregue === null ? "-" : formatarNumero(i.entregue)}</td>
        <td class="numero" data-valor="${i.solicitada ?? ""}">${i.solicitada === null ? "-" : formatarNumero(i.solicitada)}</td>
        <td>${escapar(i.cartoes || "-")}</td>
        <td data-valor="${escapar(i.ultima || "")}">${escapar(dataBr(i.ultima) || "-")}</td>
        <td>${escapar(i.faca || "-")}</td><td>${escapar(i.cliente || "-")}</td><td>${escapar(i.planta || "-")}</td></tr>`);
    const colunasLanc = [{ titulo: "Data do movimento" }, { titulo: "OP" }, { titulo: "Requisição" }, { titulo: "Transação" },
        { titulo: `Folhas ${logoMini("apontamentos")}`, numerica: true }, { titulo: "Embalagens", numerica: true }, { titulo: "Cartão" }, { titulo: "Lote" },
        { titulo: "Faca" }, { titulo: "Cliente" }];
    const linhasLanc = d.lancamentos.itens.map((l) => `<tr>
        <td data-valor="${escapar(l.data || "")}">${escapar(dataBr(l.data) || "-")}</td>
        <td data-valor="${escapar(l.op)}">${linkOp(l.op)}</td>
        <td>${escapar(l.requisicao || "-")}</td>
        <td data-valor="${escapar(TRANSACOES_ATENDIMENTO[l.transacao] || l.transacao)}">${htmlTransacaoAtendimento(l.transacao)}</td>
        <td class="numero" data-valor="${l.folhas}"><b>${formatarNumero(l.folhas)}</b></td>
        <td class="numero" data-valor="${l.emb ?? ""}">${textoEmbalagens(l.emb)}</td>
        <td title="${escapar(l.descricao || "")}">${escapar(l.cartao)}</td>
        <td>${l.lote ? `<a href="${linkRastreio("lote", l.lote)}" title="Rastrear este lote">${escapar(l.lote)}</a>` : "-"}</td>
        <td>${escapar(l.faca || "-")}</td><td>${escapar(l.cliente || "-")}</td></tr>`);
    const limiteLista = d.lista.total > d.lista.itens.length ? ` Mostrando as ${formatarNumero(d.lista.itens.length)} mais recentes de ${formatarNumero(d.lista.total)}.` : "";
    const limiteLanc = d.lancamentos.total > d.lancamentos.itens.length ? ` Mostrando os ${formatarNumero(d.lancamentos.itens.length)} mais recentes de ${formatarNumero(d.lancamentos.total)}.` : "";
    return `<section class="cartao veredito" aria-label="Resumo"><p class="veredito-frase">${escapar(frase)}</p></section>
        ${htmlVisual("kpis", "Indicadores", "", kpis, { classe: "visual-kpis", dados: dadosDoVisualAtendimento })}
        <div class="grade-visuais">
            ${htmlVisual("tendencia", "Folhas atendidas ao longo do tempo",
                "As colunas são as folhas atendidas (menos as devolvidas) em cada período, pela data do movimento; a linha é quantas OPs receberam cartão (eixo da direita). Clique numa coluna para ver só aquele período.",
                tendencia, { classe: "visual-largo", dados: dadosDoVisualAtendimento,
                    controles: htmlSegmentosPainel("tendencia_agrupar", AGRUPAMENTOS.map(([v, r]) => [v, v === "auto" && atual ? atual : r]), p.tendencia_agrupar) })}
            ${htmlVisual("ranking", "Onde vai o cartão",
                `Folhas, embalagens, OPs ou requisição extra por faca, máquina, cliente, produto ou cartão. Clique para filtrar.${notaMaquina}`,
                `<div class="frase-consulta">Mostrar ${selecionar("ranking_dimensao", Object.entries(DIMENSOES_ATENDIMENTO), p.ranking_dimensao)}
                    por ${selecionar("ranking_medida", Object.entries(MEDIDAS_ATENDIMENTO).map(([k, v]) => [k, v.rotulo]), p.ranking_medida)}</div>
                <div class="ranking-barras">${grafBarras(ranking, { classe: "producao", vazio: "Nenhum cartão atendido com estes filtros." })}</div>
                <div class="ranking-rodape">${d.ranking.total ? `<span class="texto-suave">Mostrando ${formatarNumero(ranking.length)} de ${formatarNumero(d.ranking.total)}</span>` : ""}</div>`,
                { classe: "visual-largo", dados: dadosDoVisualAtendimento })}
            ${htmlVisual("lista", `Por OP <span class="contagem-titulo">${formatarNumero(d.lista.total)}</span>`,
                `Uma linha por OP: o cartão atendido no período escolhido. Entregue (CPA) e solicitada são da OP inteira. Embalagens: ${AJUDA_EMB}${limiteLista}`,
                htmlTabelaExpansivel(colunasOp, linhasOp, "Nenhuma OP com cartão atendido com estes filtros.", 15, "atendimento-ops"),
                { classe: "visual-largo visual-lista-ops", dados: dadosDoVisualAtendimento })}
            ${htmlVisual("lancamentos", `Lançamentos <span class="contagem-titulo">${formatarNumero(d.lancamentos.total)}</span>`,
                `Cada movimento de cartão para a OP: requisição (RMP) e requisição extra (RME) somam, devolução (DMP, DPCI) aparece negativa.${limiteLanc}`,
                htmlTabelaExpansivel(colunasLanc, linhasLanc, "Nenhum lançamento com estes filtros.", 10, "atendimento-lancamentos"),
                { classe: "visual-largo visual-lista-ops", dados: dadosDoVisualAtendimento })}
        </div>`;
}

/** Cabeçalho e linhas de cada visual, para a tabela ("Ver como tabela"), o CSV e o Excel. */
function dadosDoVisualAtendimento(id) {
    const { d, p } = atendimentoDesenhado;
    if (!d) return { cabecalho: [], linhas: [] };
    const num = (v) => (v === null || v === undefined ? "" : v);
    if (id === "kpis") {
        const a = d.kpis.atual, b = d.kpis.anterior;
        const itens = [["Folhas atendidas (líquido)", "folhas"], ["Folhas requisitadas", "atendidas"], ["Folhas de requisição extra", "extras"], ["OPs com requisição extra", "ops_com_extra"], ["Folhas devolvidas", "devolvidas"],
            ["Embalagens (pela estrutura)", "emb"], ["Folhas sem conversão", "folhas_sem_conversao"], ["OPs atendidas", "ops"], ["Cartões", "cartoes"], ["Lançamentos", "lancamentos"]];
        return { arquivo: "atendimento-indicadores", cabecalho: ["Indicador", "Período", "Período anterior"], linhas: itens.map(([r, k]) => [r, num(a[k]), b ? num(b[k]) : ""]) };
    }
    if (id === "tendencia") return { arquivo: `atendimento-por-${d.tendencia.agrupar}`, cabecalho: ["Início", "Fim", "Folhas atendidas", "Folhas de requisição extra", "Folhas devolvidas", "OPs"],
        linhas: d.tendencia.pontos.map((x) => [dataBr(x.inicio), dataBr(x.fim), x.folhas, x.extras, x.devolvidas, x.ops]) };
    if (id === "ranking") return { arquivo: `atendimento-por-${p.ranking_dimensao}`, cabecalho: ["Nome", "Folhas atendidas", "Folhas requisitadas", "Folhas de requisição extra", "OPs com requisição extra", "Folhas devolvidas", "% das folhas", "Embalagens", "Folhas sem conversão", "OPs"],
        linhas: d.ranking.itens.map((i) => [i.nome, i.folhas, i.atendidas, i.extras, i.ops_extra, i.devolvidas, i.pct === null ? "" : numeroBr(i.pct, 1), i.emb, i.sem_conversao, i.ops]) };
    if (id === "lista") return { arquivo: "atendimento-por-op", cabecalho: ["OP", "Status", "Folhas atendidas", "Folhas requisitadas", "Folhas de requisição extra", "Folhas devolvidas", "Embalagens (pela estrutura)",
        "Folhas sem conversão", "Embalagens por folha", "Entregue (CPA)", "Solicitada", "Cartão", "Primeiro movimento", "Último movimento", "Faca", "Cliente", "Produto", "Planta"],
        linhas: d.lista.itens.map((i) => [i.op, NOME_STATUS[i.status] || i.status || "", i.folhas, i.atendidas, i.extras, i.devolvidas, i.emb ?? "", i.sem_conversao,
            i.fatores.map((f) => numeroBr(f, f % 1 ? 2 : 0)).join(" e "), i.entregue ?? "", i.solicitada ?? "", i.cartoes || "", dataBr(i.primeira), dataBr(i.ultima),
            i.faca || "", i.cliente || "", i.produto || "", i.planta || ""]) };
    if (id === "lancamentos") return { arquivo: "atendimento-lancamentos", cabecalho: ["Data do movimento", "OP", "Requisição", "Transação", "Folhas", "Embalagens por folha",
        "Embalagens", "Cartão", "Descrição", "Lote", "Faca", "Cliente"],
        linhas: d.lancamentos.itens.map((l) => [dataBr(l.data), l.op, l.requisicao || "", `${l.transacao} - ${TRANSACOES_ATENDIMENTO[l.transacao] || ""}`, l.folhas, l.fator ?? "", l.emb ?? "", l.cartao,
            l.descricao || "", l.lote || "", l.faca || "", l.cliente || ""]) };
    return { cabecalho: [], linhas: [] };
}

/* --------------------------------- Página da OP --------------------------------- */

/** O cartão "Cartão atendido" da página da OP (vem junto com a OP: op.atendimento). */
function htmlCartaoAtendidoOP(op) {
    const at = op.atendimento;
    if (!at) return "";
    const titulo = `<div class="cartao-titulo"><span>Cartão atendido ${logoMini("apontamentos")} ${htmlAjuda("Folhas de cartão (FL) que o almoxarifado atendeu para esta OP: requisições (normal e extra) menos devoluções. " + AJUDA_EXTRA + " " + AJUDA_EMB)}</span>
        ${at.tem ? `<a class="botao-link" href="#/atendimento?op=${encodeURIComponent(op.numero)}&periodo=tudo${sufixoTodasAsPlantas()}">Ver na tela Atendimento</a>` : ""}</div>`;
    if (!at.disponivel) return `<div class="cartao secao secao-atendimento">${titulo}<p class="vazio">${escapar(at.indisponivel)}</p></div>`;
    if (!at.tem) return `<div class="cartao secao secao-atendimento">${titulo}<p class="vazio">Nenhum cartão em folha atendido para esta OP.</p></div>`;
    const resumo = [`<b>${formatarNumero(at.folhas)}</b> folhas atendidas`];
    if (at.devolvidas || at.extras) {
        const partes = [`${formatarNumero(at.atendidas)} requisitadas`];
        if (at.extras) partes.push(`<b>${formatarNumero(at.extras)}</b> em requisição extra (${contagem(at.requisicoes_extras, "requisição", "requisições")})`);
        if (at.devolvidas) partes.push(`${formatarNumero(at.devolvidas)} devolvidas`);
        resumo.push(partes.join(", "));
    }
    resumo.push(at.emb === null
        ? `embalagens <span class="texto-suave">sem conversão</span>`
        : `≈ <b>${formatarNumero(at.emb)}</b> embalagens pela estrutura (${textoFatores(at.fatores)} por folha)`);
    const linhas = at.lancamentos.map((l) => `<tr>
        <td data-valor="${escapar(l.data || "")}">${escapar(dataBr(l.data) || "-")}</td>
        <td>${escapar(l.requisicao || "-")}</td>
        <td data-valor="${escapar(TRANSACOES_ATENDIMENTO[l.transacao] || l.transacao)}">${htmlTransacaoAtendimento(l.transacao)}</td>
        <td class="numero" data-valor="${l.folhas}"><b>${formatarNumero(l.folhas)}</b></td>
        <td class="numero" data-valor="${l.emb ?? ""}">${textoEmbalagens(l.emb)}</td>
        <td title="${escapar(l.descricao || "")}">${escapar(l.cartao)}</td>
        <td>${l.lote ? `<a href="${linkRastreio("lote", l.lote)}" title="Rastrear este lote">${escapar(l.lote)}</a>` : "-"}</td></tr>`);
    return `<div class="cartao secao secao-atendimento">
        ${titulo}
        <p class="atendimento-resumo">${resumo.join(" · ")}</p>
        ${htmlTabelaExpansivel([{ titulo: "Data do movimento" }, { titulo: "Requisição" }, { titulo: "Transação" }, { titulo: "Folhas", numerica: true },
            { titulo: "Embalagens", numerica: true }, { titulo: "Cartão" }, { titulo: "Lote" }], linhas, "Nenhum lançamento.", 6, "op-atendimento")}
    </div>`;
}
