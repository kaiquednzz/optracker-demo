/*
 * views_entregas.js - tela "Entregas", com duas abas (motor de telas de análise do app.js, TELAS_ANALISE):
 *   #/entregas         -> Encerradas: OPs encerradas no período e quanto tempo levaram (emissão -> encerramento)
 *   #/entregas/sem-nf  -> Paletes sem NF: OPs com palete sem nota fiscal ainda no estoque (foto de agora)
 * Regras em backend/services/entregas.py. Lead time é medida, não status: nada vira "atraso".
 */

const ENTREGAS_PADRAO = {
    planta: "", periodo: "30d", periodo_de: "", periodo_ate: "", maquina: "", setor: "", faca: "", cliente: "", produto: "", op: "", status: "",
    tendencia_agrupar: "auto", ranking_dimensao: "cliente", ranking_medida: "media", ranking_ordem: "pior", ranking_limite: "",
};
const ENTREGAS_FILTROS = ["planta", "periodo", "periodo_de", "periodo_ate", "maquina", "setor", "faca", "cliente", "produto", "op", "status"];
const CAMPOS_ENTREGAS = ["maquina", "setor", "faca", "cliente", "produto", "op"];
const SEM_NF_PADRAO = {
    planta: "", periodo: "tudo", periodo_de: "", periodo_ate: "", maquina: "", setor: "", faca: "", cliente: "", produto: "", op: "", status: "",
    ranking_dimensao: "cliente",
};
const DIMENSOES_ENTREGAS = { cliente: "clientes", faca: "facas", maquina: "máquinas", produto: "produtos" };
const MEDIDAS_ENTREGAS = {
    media: { rotulo: "prazo médio", formato: (v) => dias(v) },
    encerradas: { rotulo: "nº de OPs encerradas", formato: (v) => formatarNumero(v) },
};
const NOME_STATUS = { ABERTA: "Aberta", ENCERRADA: "Encerrada", CANCELADA: "Cancelada" };

let entregasDesenhado = { d: null, p: null, aba: "encerradas" };

/** 12.4 -> "12,4 dias"; 1 -> "1 dia". */
function dias(v) {
    // Sem guarda, NaN virava " dias" e "abc" virava "NaN dias" (numeroBr devolvia "").
    if (v === null || v === undefined || v === "" || !Number.isFinite(Number(v))) return "-";
    const n = Number(v);
    return `${numeroBr(n, n % 1 && n < 10 ? 1 : 0)} ${Math.round(n) === 1 && n < 1.05 ? "dia" : "dias"}`;
}

function htmlAbasEntregas(ativa, p) {
    const query = new URLSearchParams();
    ["planta", "maquina", "faca", "cliente", "produto", "op", "status"].forEach((c) => { if (p[c]) query.set(c, p[c]); });
    const sufixo = query.toString() ? `?${query}` : "";
    const aba = (id, rotulo, rota, dica) => `<a class="segmento ${ativa === id ? "ativo" : ""}" href="${rota}${sufixo}" title="${escapar(dica)}"
        ${ativa === id ? 'aria-current="page"' : ""}>${rotulo}</a>`;
    return `<nav class="segmentos abas-perdas" aria-label="Ciclo da OP">
        ${aba("encerradas", "OPs encerradas", "#/entregas", "OPs encerradas no período e quantos dias levaram")}
        ${aba("sem_nf", "Paletes sem NF", "#/entregas/sem-nf", "OPs com palete no estoque sem nota fiscal")}
    </nav>`;
}

function htmlEntregas(p, opcoes, aba = "encerradas") {
    return `<div class="tela tela-perdas tela-entregas">
        <header class="perdas-topo">
            <h1>Ciclo da OP</h1>
            ${htmlAbasEntregas(aba, p)}
        </header>
        <section class="painel" aria-label="Ciclo da OP">
            ${htmlPainelFiltros(p, opcoes, CAMPOS_ENTREGAS)}
            <div id="painel-visuais"><div class="esqueleto esqueleto-tabela"></div></div>
        </section>
    </div>`;
}

function htmlIndisponivelEntregas(d) {
    return `<section class="cartao secao setup-indisponivel" role="status">
        <h2>Estes dados vêm só do banco</h2>
        <p>${escapar(d.indisponivel)} Com o sistema ligado ao banco, a tela aparece completa.</p>
    </section>`;
}

/**
 * Os momentos da OP têm nomes diferentes de propósito (R6 da evolução estratégica): encerrar no ERP é um ato
 * administrativo, não a entrega ao cliente; e o CPA ("quantidade entregue") é o que ENTROU no estoque, não o que saiu.
 */
const AJUDA_MOMENTOS_OP = "Momentos da OP: última produção (Produção) → entrada no estoque (CPA, a \"quantidade entregue\") → encerrada no ERP. Encerrar é um ato administrativo: não quer dizer que foi entregue ao cliente (o faturamento fica na Rastreabilidade, nota a nota).";

/* --------------------------------- OPs encerradas --------------------------------- */

function htmlEncerradasVisuais(d, p) {
    entregasDesenhado = { d: d.indisponivel ? null : d, p, aba: "encerradas" };
    if (d.indisponivel) return htmlIndisponivelEntregas(d);
    const a = d.kpis.atual, b = d.kpis.anterior || {};
    const frase = !a.encerradas
        ? "Nenhuma OP encerrada com estes filtros."
        : a.lead_media === null
            ? `${contagem(a.encerradas, "OP encerrada", "OPs encerradas")} no período.`
            : `${formatarNumero(a.encerradas)} OPs encerradas, em média ${dias(a.lead_media)} da emissão ao encerramento.`;
    const kpis = `<div class="kpis-painel kpis-perdas" aria-label="Indicadores">
        ${grafKpi({ rotulo: "OPs encerradas no ERP", valor: a.encerradas, anterior: b.encerradas,
            ajuda: `OPs com status Encerrada no ERP cujo encerramento caiu no período. ${AJUDA_MOMENTOS_OP}` })}
        ${grafKpi({ rotulo: "Da emissão ao encerramento", valor: a.lead_media, anterior: b.lead_media, formato: "decimal1", unidade: "dias",
            ajuda: `Dias entre a emissão da OP no ERP e o encerramento no ERP, em média. É medida, não avaliação: depende do tamanho e do tipo de cada OP. ${AJUDA_MOMENTOS_OP}` })}
        ${grafKpi({ rotulo: "Da última produção ao encerramento", valor: a.espera_media, anterior: b.espera_media, formato: "decimal1", unidade: "dias",
            ajuda: `Dias entre o último dia de produção no sistema de produção e o encerramento no ERP, em média. ${AJUDA_MOMENTOS_OP}` })}
    </div>`;
    const pontos = d.tendencia.pontos.map((x) => ({ ...x, partes: { encerradas: x.encerradas } }));
    const tendencia = grafTendencia({ pontos }, {
        series: ["encerradas"], cor: () => "m-cor-1", valor: (x) => x.encerradas, linhaDe: (x) => x.lead_media,
        textoValor: formatarNumero, textoLinha: (v) => `${numeroBr(v, 0)} d`,
        descrever: (x) => `${x.rotulo}: ${contagem(x.encerradas, "OP encerrada", "OPs encerradas")}${x.lead_media === null ? "" : `, prazo médio ${dias(x.lead_media)}`}`,
        vazio: "Nenhuma OP encerrada no período.", rotulo: "OPs encerradas ao longo do tempo",
        atributosPonto: (x) => `data-painel-periodo data-de="${x.inicio}" data-ate="${x.fim}"`,
        ativo: (x) => periodoPorDatas(p) && p.periodo_de === x.inicio && p.periodo_ate === x.fim,
    });
    const atual = p.tendencia_agrupar === "auto" ? `Automático (${NOME_AGRUPAMENTO[d.tendencia.agrupar] || d.tendencia.agrupar})` : null;
    const selecionar = (param, lista, valor) => `<select data-painel-param="${param}" aria-label="${param}">${lista.map(([v, r]) =>
        `<option value="${v}" ${v === valor ? "selected" : ""}>${r}</option>`).join("")}</select>`;
    const medida = MEDIDAS_ENTREGAS[p.ranking_medida] || MEDIDAS_ENTREGAS.media;
    const ranking = d.ranking.itens.map((i) => ({
        nome: i.nome, detalhe: contagem(i.encerradas, "OP", "OPs"),
        valor: i[p.ranking_medida], texto: medida.formato(i[p.ranking_medida]),
        titulo: `${i.nome}: ${contagem(i.encerradas, "OP encerrada", "OPs encerradas")}, prazo médio ${dias(i.media)}`,
        atributos: `data-painel-filtro="${p.ranking_dimensao}" data-valor="${escapar(i.nome)}"`, ativo: filtroTem(p[p.ranking_dimensao], i.nome),
    }));
    const dist = d.distribuicao.faixas.map((f) => ({
        nome: f.rotulo, valor: f.ops, texto: `${formatarNumero(f.ops)} (${formatarPercentual(f.pct || 0)})`,
        titulo: `${f.rotulo}: ${contagem(f.ops, "OP", "OPs")}`, atributos: "data-sem-acao",
    }));
    const colunas = [{ titulo: "OP" }, { titulo: "Encerrada em" }, { titulo: "Prazo", numerica: true }, { titulo: "Emissão" },
        { titulo: "Última produção" }, { titulo: "Espera", numerica: true }, { titulo: "Solicitada", numerica: true },
        { titulo: `Entrada no estoque (CPA) ${logoMini("apontamentos")}`, numerica: true }, { titulo: "Cliente" }, { titulo: "Planta" }];
    const linhas = d.lista.itens.map((i) => `<tr>
        <td data-valor="${escapar(i.op)}">${linkOp(i.op)}${i.status !== "ENCERRADA" ? ` <span class="chip chip-pequeno">${escapar(NOME_STATUS[i.status] || i.status || "")}</span>` : ""}</td>
        <td data-valor="${escapar(i.encerramento || "")}">${escapar(dataHoraCurta(i.encerramento))}</td>
        <td class="numero" data-valor="${i.lead ?? ""}"><b>${dias(i.lead)}</b></td>
        <td data-valor="${escapar(i.emissao || "")}">${escapar(i.emissao ? dataBr(i.emissao.slice(0, 10)) : "-")}</td>
        <td data-valor="${escapar(i.ultima_producao || "")}">${escapar(dataBr(i.ultima_producao) || "-")}</td>
        <td class="numero" data-valor="${i.espera ?? ""}">${dias(i.espera)}</td>
        <td class="numero" data-valor="${i.solicitada}">${formatarNumero(i.solicitada)}</td>
        <td class="numero" data-valor="${i.entregue ?? ""}">${i.entregue === null ? "-" : formatarNumero(i.entregue)}</td>
        <td>${escapar(i.cliente || "-")}</td><td>${escapar(i.planta || "-")}</td></tr>`);
    const minimo = p.ranking_medida === "media" || p.ranking_ordem === "melhor"
        ? ` Só entra quem teve pelo menos ${contagem(d.minimo_ops, "OP encerrada", "OPs encerradas")}.` : "";
    return `<section class="cartao veredito" aria-label="Resumo"><p class="veredito-frase">${escapar(frase)}</p></section>
        ${htmlVisual("kpis", "Indicadores", "", kpis, { classe: "visual-kpis", dados: dadosDoVisualEntregas })}
        <div class="grade-visuais">
            ${htmlVisual("tendencia", "OPs encerradas ao longo do tempo",
                "As colunas são as OPs encerradas em cada período; a linha é o prazo médio delas (eixo da direita). Clique numa coluna para ver só aquele período.",
                tendencia, { classe: "visual-largo", dados: dadosDoVisualEntregas,
                    controles: htmlSegmentosPainel("tendencia_agrupar", AGRUPAMENTOS.map(([v, r]) => [v, v === "auto" && atual ? atual : r]), p.tendencia_agrupar) })}
            ${htmlVisual("ranking", "Onde as OPs demoram mais",
                `Prazo médio por cliente, faca, máquina ou produto.${minimo} Clique para filtrar.`,
                `<div class="frase-consulta">Mostrar ${selecionar("ranking_dimensao", Object.entries(DIMENSOES_ENTREGAS), p.ranking_dimensao)}
                    ${selecionar("ranking_ordem", [["pior", "mais demorados"], ["melhor", "mais rápidos"]], p.ranking_ordem)}
                    por ${selecionar("ranking_medida", Object.entries(MEDIDAS_ENTREGAS).map(([k, v]) => [k, v.rotulo]), p.ranking_medida)}</div>
                <div class="ranking-barras">${grafBarras(ranking, { classe: "producao", vazio: "Nenhum item com OPs suficientes neste recorte." })}</div>
                <div class="ranking-rodape">${d.ranking.total ? `<span class="texto-suave">Mostrando ${formatarNumero(ranking.length)} de ${formatarNumero(d.ranking.total)}</span>` : ""}</div>`,
                { dados: dadosDoVisualEntregas })}
            ${htmlVisual("distribuicao", "Quantos dias leva uma OP",
                "Quantas OPs encerradas caíram em cada faixa de prazo.",
                d.distribuicao.total ? grafBarras(dist, { classe: "producao" }) : '<p class="vazio">Nenhuma OP com data de emissão neste recorte.</p>',
                { dados: dadosDoVisualEntregas })}
            ${htmlVisual("lista", `OPs encerradas <span class="contagem-titulo">${formatarNumero(d.lista.total)}</span>`,
                "Da mais recente para a mais antiga. Clique no título de uma coluna para ordenar (pelo prazo, por exemplo).",
                htmlTabelaExpansivel(colunas, linhas, "Nenhuma OP encerrada com estes filtros.", 15, "entregas-encerradas"),
                { classe: "visual-largo visual-lista-ops", dados: dadosDoVisualEntregas })}
        </div>`;
}

/* --------------------------------- Paletes sem NF --------------------------------- */

function htmlSemNfVisuais(d, p) {
    entregasDesenhado = { d: d.indisponivel ? null : d, p, aba: "sem_nf" };
    if (d.indisponivel) return htmlIndisponivelEntregas(d);
    const a = d.kpis.atual;
    const frase = !a.ops
        ? "Nenhum palete sem nota fiscal no estoque com estes filtros."
        : `${formatarNumero(a.pecas)} peças em ${contagem(a.paletes, "palete", "paletes")} de ${contagem(a.ops, "OP", "OPs")} estão no estoque sem nota fiscal.`;
    const kpis = `<div class="kpis-painel kpis-perdas" aria-label="Indicadores">
        ${grafKpi({ rotulo: `Peças sem NF ${logoMini("apontamentos")}`, valor: a.pecas, classe: "tem-perda",
            ajuda: "Peças em paletes que estão no estoque com nota fiscal zerada. Não entram na quantidade entregue da OP." })}
        ${grafKpi({ rotulo: "Paletes", valor: a.paletes, observacao: contagem(a.ops, "OP", "OPs") })}
        ${grafKpi({ rotulo: "Mais antigo", valor: a.idade_maxima, unidade: "dias",
            ajuda: "Há quantos dias foi lançado o palete sem nota fiscal mais antigo." })}
    </div>`;
    const ranking = d.ranking.itens.map((i) => ({
        nome: i.nome, detalhe: `${contagem(i.ops, "OP", "OPs")} · mais antigo há ${dias(i.idade)}`,
        valor: i.pecas, texto: formatarNumero(i.pecas), titulo: `${i.nome}: ${formatarNumero(i.pecas)} peças sem NF`,
        atributos: `data-painel-filtro="${p.ranking_dimensao}" data-valor="${escapar(i.nome)}"`, ativo: filtroTem(p[p.ranking_dimensao], i.nome),
    }));
    const dist = d.distribuicao.faixas.map((f) => ({
        nome: f.rotulo, valor: f.ops, texto: `${formatarNumero(f.ops)} (${formatarPercentual(f.pct || 0)})`,
        titulo: `${f.rotulo}: ${contagem(f.ops, "OP", "OPs")}`, atributos: "data-sem-acao",
    }));
    const colunas = [{ titulo: "OP" }, { titulo: "Peças sem NF", numerica: true }, { titulo: "Paletes", numerica: true },
        { titulo: "Desde" }, { titulo: "Dias", numerica: true }, { titulo: "Status da OP" },
        { titulo: `Entrada no estoque (CPA) ${logoMini("apontamentos")}`, numerica: true }, { titulo: "Cliente" }, { titulo: "Planta" }];
    const linhas = d.lista.itens.map((i) => `<tr>
        <td data-valor="${escapar(i.op)}">${linkOp(i.op)}</td>
        <td class="numero" data-valor="${i.pecas}"><b>${formatarNumero(i.pecas)}</b></td>
        <td class="numero" data-valor="${i.paletes ?? ""}">${i.paletes === null ? "-" : formatarNumero(i.paletes)}</td>
        <td data-valor="${escapar(i.desde || "")}">${escapar(i.desde ? dataBr(i.desde.slice(0, 10)) : "-")}</td>
        <td class="numero" data-valor="${i.idade ?? ""}">${i.idade === null ? "-" : formatarNumero(i.idade)}</td>
        <td>${escapar(NOME_STATUS[i.status] || i.status || "-")}</td>
        <td class="numero" data-valor="${i.entregue ?? ""}">${i.entregue === null ? "-" : formatarNumero(i.entregue)}</td>
        <td>${escapar(i.cliente || "-")}</td><td>${escapar(i.planta || "-")}</td></tr>`);
    return `<section class="cartao veredito" aria-label="Resumo"><p class="veredito-frase">${escapar(frase)}</p></section>
        ${htmlVisual("kpis", "Indicadores", `Situação de hoje (${dataBr(d.hoje)}): o que está no estoque agora.`, kpis, { classe: "visual-kpis", dados: dadosDoVisualEntregas })}
        <div class="grade-visuais">
            ${htmlVisual("ranking", "Onde estão",
                "Peças sem nota fiscal por cliente, faca, máquina ou produto. Clique para filtrar.",
                `<div class="frase-consulta">Agrupar por <select data-painel-param="ranking_dimensao" aria-label="Agrupar por">${Object.entries(DIMENSOES_ENTREGAS).map(([v, r]) =>
                    `<option value="${v}" ${v === p.ranking_dimensao ? "selected" : ""}>${r}</option>`).join("")}</select></div>
                <div class="ranking-barras">${grafBarras(ranking, { classe: "perda", vazio: "Nenhum palete sem NF com estes filtros." })}</div>`,
                { dados: dadosDoVisualEntregas })}
            ${htmlVisual("distribuicao", "Há quantos dias",
                "Quantas OPs têm o palete sem nota fiscal mais antigo em cada faixa de idade.",
                d.distribuicao.total ? grafBarras(dist, { classe: "perda" }) : '<p class="vazio">Nenhum palete sem NF com estes filtros.</p>',
                { dados: dadosDoVisualEntregas })}
            ${htmlVisual("lista", `OPs com palete sem NF <span class="contagem-titulo">${formatarNumero(d.lista.total)}</span>`,
                "Da mais antiga para a mais recente. Na página da OP, o chip Entregas mostra palete por palete.",
                htmlTabelaExpansivel(colunas, linhas, "Nenhum palete sem NF com estes filtros.", 20, "entregas-sem-nf"),
                { classe: "visual-largo visual-lista-ops", dados: dadosDoVisualEntregas })}
        </div>`;
}

/** Cabeçalho e linhas de cada visual, para a tabela ("Ver como tabela") e o CSV. */
function dadosDoVisualEntregas(id) {
    const { d, p, aba } = entregasDesenhado;
    if (!d) return { cabecalho: [], linhas: [] };
    const num = (v, casas = 1) => (v === null || v === undefined ? "" : numeroBr(v, casas));
    if (aba === "sem_nf") {
        if (id === "kpis") {
            const a = d.kpis.atual;
            return { arquivo: "sem-nf-indicadores", cabecalho: ["Indicador", "Hoje"], linhas: [["Peças sem NF", a.pecas], ["Paletes", a.paletes], ["OPs", a.ops],
                ["Clientes", a.clientes], ["Mais antigo (dias)", a.idade_maxima ?? ""], ["OPs já encerradas", a.encerradas]] };
        }
        if (id === "ranking") return { arquivo: `sem-nf-por-${p.ranking_dimensao}`, cabecalho: ["Nome", "Peças sem NF", "OPs", "Paletes", "Mais antigo (dias)"],
            linhas: d.ranking.itens.map((i) => [i.nome, i.pecas, i.ops, i.paletes, i.idade]) };
        if (id === "distribuicao") return { arquivo: "sem-nf-idade", cabecalho: ["Faixa", "OPs", "%"], linhas: d.distribuicao.faixas.map((f) => [f.rotulo, f.ops, num(f.pct)]) };
        if (id === "lista") return { arquivo: "ops-com-palete-sem-nf", cabecalho: ["OP", "Peças sem NF", "Paletes", "Desde", "Dias", "Status", "Entregue (CPA)", "Solicitada", "Cliente", "Faca", "Produto", "Planta"],
            linhas: d.lista.itens.map((i) => [i.op, i.pecas, i.paletes ?? "", i.desde ? dataHoraCurta(i.desde) : "", i.idade ?? "", NOME_STATUS[i.status] || i.status || "",
                i.entregue ?? "", i.solicitada, i.cliente || "", i.faca || "", i.produto || "", i.planta || ""]) };
        return { cabecalho: [], linhas: [] };
    }
    if (id === "kpis") {
        const a = d.kpis.atual, b = d.kpis.anterior;
        const itens = [["OPs encerradas", "encerradas"], ["Prazo médio (dias)", "lead_media"], ["Espera para encerrar, média (dias)", "espera_media"],
            ["Solicitada", "solicitada"], ["Entregue (CPA)", "entregue"], ["Clientes", "clientes"]];
        return { arquivo: "encerradas-indicadores", cabecalho: ["Indicador", "Período", "Período anterior"], linhas: itens.map(([r, k]) => [r, num(a[k]), b ? num(b[k]) : ""]) };
    }
    if (id === "tendencia") return { arquivo: `encerradas-por-${d.tendencia.agrupar}`, cabecalho: ["Início", "Fim", "OPs encerradas", "Prazo médio (dias)"],
        linhas: d.tendencia.pontos.map((x) => [dataBr(x.inicio), dataBr(x.fim), x.encerradas, num(x.lead_media)]) };
    if (id === "ranking") return { arquivo: `prazo-por-${p.ranking_dimensao}`, cabecalho: ["Nome", "OPs encerradas", "Prazo médio (dias)", "Espera para encerrar (dias)"],
        linhas: d.ranking.itens.map((i) => [i.nome, i.encerradas, num(i.media), num(i.espera)]) };
    if (id === "distribuicao") return { arquivo: "prazo-faixas", cabecalho: ["Faixa", "OPs", "%"], linhas: d.distribuicao.faixas.map((f) => [f.rotulo, f.ops, num(f.pct)]) };
    if (id === "lista") return { arquivo: "ops-encerradas", cabecalho: ["OP", "Status", "Encerrada em", "Prazo (dias)", "Emissão", "Última produção",
        "Espera para encerrar (dias)", "Solicitada", "Entregue (CPA)", "Cliente", "Faca", "Produto", "Planta"],
        linhas: d.lista.itens.map((i) => [i.op, NOME_STATUS[i.status] || i.status || "", dataHoraCurta(i.encerramento), num(i.lead), i.emissao ? dataHoraCurta(i.emissao) : "",
            dataBr(i.ultima_producao), num(i.espera), i.solicitada, i.entregue ?? "", i.cliente || "", i.faca || "", i.produto || "", i.planta || ""]) };
    return { cabecalho: [], linhas: [] };
}
