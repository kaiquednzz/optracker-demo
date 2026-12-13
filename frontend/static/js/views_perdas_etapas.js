/*
 * views_perdas_etapas.js - aba "Etapas" da tela Perdas: em que etapa a máquina estava quando a perda foi lançada.
 *
 * Usa o motor de telas de análise do app.js (TELAS_ANALISE.perdas_etapas): filtros e visuais na URL
 * (#/perdas/etapas?periodo=30d&etapa=Setup...), filtro cruzado por clique e o menu "⋯" de cada visual.
 * A resposta vem de /api/analise/perdas/etapas.
 *
 * Regra dos números (backend/services/perdas_etapa.py): cada perda lançada ganha o código de status que a
 * máquina estava rodando naquele instante (só o banco tem esse horário). Setup = grupo SETUP ou o código
 * SETUP; Produção = classificação "Produção" do sistema de produção; Paradas = o resto. O total é a mesma perda da aba Motivos.
 */

const PERDAS_ETAPAS_PADRAO = {
    planta: "", periodo: "30d", periodo_de: "", periodo_ate: "",
    op: "", faca: "", maquina: "", setor: "", cliente: "", produto: "", turno: "", operador: "", etapa: "", codigo: "", codigo_excluir: "", status: "",
    tendencia_agrupar: "auto", matriz_dimensao: "maquina",
    ranking_dimensao: "maquina", ranking_medida: "perda", ranking_ordem: "pior", ranking_limite: "",
};
const PERDAS_ETAPAS_FILTROS = ["planta", "periodo", "periodo_de", "periodo_ate", "op", "faca", "maquina", "setor", "cliente", "produto",
    "turno", "operador", "etapa", "codigo", "codigo_excluir", "status"];
const CAMPOS_PERDAS_ETAPAS = ["maquina", "setor", "faca", "cliente", "produto", "op", "turno", "operador", "etapa", "codigo"];

/** Filtros que as duas abas da tela Perdas têm em comum (vão junto ao trocar de aba). */
const FILTROS_COMUNS_PERDAS = ["planta", "periodo", "periodo_de", "periodo_ate", "op", "faca", "maquina", "setor", "cliente", "produto", "turno", "operador", "status"];

/** Cor fixa de cada etapa (a mesma em todos os visuais). */
const CORES_ETAPA = { "Setup": "m-cor-setup", "Produção": "m-cor-producao", "Paradas": "m-cor-parada", "Não identificada": "m-cor-sem" };   // os estados da fábrica (convenção da empresa)
const AJUDA_ETAPAS = "Etapa = o que a máquina estava fazendo no instante em que a perda foi lançada (o operador lança a perda em cima do código que está rodando). Setup = os códigos do grupo SETUP e o código SETUP; Produção = PRODUCAO e afins; Paradas = os demais (manutenção, limpeza, falta de material...).";

const MEDIDAS_PERDAS_ETAPAS = {
    perda: { rotulo: "peças perdidas" },
    setup: { rotulo: "peças perdidas no setup" },
};

/** Último resultado desenhado (para "Exportar" e "Ver como tabela"). */
let perdasEtapasDesenhadas = { d: null, p: null };

function corDaEtapa(etapa) {
    return CORES_ETAPA[etapa] || "m-cor-outros";
}

/** "2026-09-29T03:43" -> "29/09/2026 03:43". */
function quandoLancou(iso) {
    return iso ? `${dataBr(iso.slice(0, 10))} ${iso.slice(11, 16)}` : "-";
}

/* --------------------------------- Abas da tela Perdas --------------------------------- */

/** "Motivos" | "Etapas": links que levam os filtros comuns da aba aberta. */
function htmlAbasPerdas(ativa, p) {
    const query = new URLSearchParams();
    FILTROS_COMUNS_PERDAS.forEach((c) => {
        const valor = p[c];
        if (valor && !(c === "periodo" && valor === PERDAS_PADRAO.periodo)) query.set(c, valor);
    });
    const sufixo = query.toString() ? `?${query}` : "";
    const aba = (id, rotulo, rota, dica) => `<a class="segmento ${ativa === id ? "ativo" : ""}" href="${rota}${sufixo}" title="${escapar(dica)}"
        ${ativa === id ? 'aria-current="page"' : ""}>${rotulo}</a>`;
    return `<nav class="segmentos abas-perdas" aria-label="Análises de perda">
        ${aba("motivos", "Motivos", "#/perdas", "Por qual motivo se perdeu (o motivo que o operador informou)")}
        ${aba("etapas", "Etapas", "#/perdas/etapas", "Em que etapa a máquina estava quando a perda foi lançada (setup, produção, paradas)")}
    </nav>`;
}

/* --------------------------------- Tela --------------------------------- */

function htmlPerdasEtapas(p, opcoes) {
    return `<div class="tela tela-perdas">
        <header class="perdas-topo">
            <h1>Perdas</h1>
            ${htmlAbasPerdas("etapas", p)}
        </header>
        <section class="painel" aria-label="Perdas por etapa">
            ${htmlPainelFiltros(p, opcoes, CAMPOS_PERDAS_ETAPAS)}
            <div id="painel-visuais"><div class="esqueleto esqueleto-tabela"></div></div>
        </section>
    </div>`;
}

/* --------------------------------- Veredito --------------------------------- */

function htmlVereditoEtapas(d, p) {
    const a = d.kpis.atual;
    const itens = d.composicao.itens;
    const seletor = htmlSeletorNaAnalise(p, (typeof opcoesPerdasEtapasCache !== "undefined" && opcoesPerdasEtapasCache && opcoesPerdasEtapasCache.codigos) || [],
        { campo: "codigo", excluir: "codigo_excluir", singular: "código", titulo: "Códigos na análise" });
    if (!a.perda || !itens.length) {
        return `<section class="cartao veredito" aria-label="Resumo">
            <p class="veredito-frase">Nenhuma perda lançada com estes filtros.</p>
            <p class="texto-suave">Amplie o período ou tire algum filtro.</p><div class="veredito-rodape">${seletor}</div></section>`;
    }
    const setup = a.etapas["Setup"];
    const principal = a.codigo_principal;
    let frase;
    if (listaDoFiltro(p.codigo).length === 1 && principal) {
        frase = `${formatarNumero(a.perda)} peças foram perdidas durante ${principal.nome} (${principal.etapa.toLowerCase()}).`;
    } else if (setup.perda && setup.pct < 99.95) {
        const codigoSetup = a.codigo_setup_principal;
        frase = `${formatarPercentual(setup.pct)} da perda foi lançada no setup${codigoSetup ? `; o código que mais pesa nele é ${codigoSetup.nome}` : ""}.`;
    } else if (setup.perda) {
        frase = `Toda a perda deste recorte foi lançada no setup${principal ? `, principalmente em ${principal.nome}` : ""}.`;
    } else {
        frase = `Nenhuma perda deste recorte foi lançada no setup${principal ? `; o código que mais pesa é ${principal.nome}` : ""}.`;
    }
    const partes = itens.map((e) => ({
        nome: e.nome, pct: e.pct || 0, cor: corDaEtapa(e.nome), ativo: filtroTem(p.etapa, e.nome),
        titulo: `${e.nome}: ${formatarNumero(e.perda)} peças (${formatarPercentual(e.pct)} da perda) em ${formatarNumero(e.lancamentos)} lançamentos`,
        atributos: `data-painel-filtro="etapa" data-valor="${escapar(e.nome)}"`,
    }));
    const legenda = itens.map((e) => `<button type="button" class="legenda-item ${filtroTem(p.etapa, e.nome) ? "ativo" : ""}" data-painel-filtro="etapa" data-valor="${escapar(e.nome)}" title="Ver só ${escapar(e.nome)}">
            <span class="legenda-cor ${corDaEtapa(e.nome)}" aria-hidden="true"></span>${escapar(e.nome)} <b>${formatarPercentual(e.pct)}</b></button>`).join("");
    const apoio = listaDoFiltro(p.codigo_excluir).length ? "Análise sem alguns códigos: as porcentagens são da perda que sobrou." : "";
    return `<section class="cartao veredito" aria-label="Resumo da perda por etapa">
        <p class="veredito-frase">${escapar(frase)}${htmlAjuda(AJUDA_ETAPAS)}</p>
        ${apoio ? `<p class="veredito-apoio">${escapar(apoio)}</p>` : ""}
        ${grafComposicao(partes)}
        <div class="veredito-rodape"><div class="veredito-legenda">${legenda}</div>${seletor}</div>
    </section>`;
}

/* --------------------------------- Indicadores --------------------------------- */

function kpiEtapa(d, p, nome, ajuda) {
    const a = d.kpis.atual.etapas[nome], b = d.kpis.anterior ? d.kpis.anterior.etapas[nome] : {};
    return grafKpi({ rotulo: `${iconeMini(iconeDaEtapa(nome))}% lançada ${nome === "Setup" ? "no setup" : nome === "Produção" ? "na produção" : "em paradas"}`,
        valor: a.pct, anterior: b.pct, formato: "pct", menorMelhor: nome !== "Produção",
        observacao: `${formatarNumero(a.perda)} peças`, ajuda, filtro: { campo: "etapa", valor: nome, ativo: filtroTem(p.etapa, nome) } });
}

function htmlKpisEtapas(d, p) {
    const a = d.kpis.atual, b = d.kpis.anterior || {};
    const codigo = a.codigo_principal;
    return `<div class="kpis-painel kpis-perdas" aria-label="Indicadores">
        ${grafKpi({ rotulo: `Perda ${logoMini("producao")}`, valor: a.perda, anterior: b.perda, menorMelhor: true, classe: "tem-perda",
            observacao: `${formatarNumero(a.lancamentos)} lançamentos`,
            ajuda: "Peças perdidas no recorte (a mesma perda da aba Motivos). Com etapas ou códigos escolhidos, só a perda deles." })}
        ${kpiEtapa(d, p, "Setup", "Parte da perda lançada enquanto a máquina estava num código de setup (ACERTO DE COR, LAVAGEM DE BORRACHA, SETUP...).")}
        ${kpiEtapa(d, p, "Produção", "Parte da perda lançada com a máquina produzindo (código PRODUCAO e afins).")}
        ${kpiEtapa(d, p, "Paradas", "Parte da perda lançada durante outras paradas (manutenção, limpeza, falta de material...).")}
        ${codigo ? `<div class="cartao kpi kpi-painel kpi-texto kpi-clicavel ${filtroTem(p.codigo, codigo.nome) ? "ativo" : ""}" data-painel-filtro="codigo" data-valor="${escapar(codigo.nome)}" role="button" tabindex="0">
            <div class="rotulo">Código que mais pesa${htmlAjuda("O código de status com mais peças perdidas lançadas nele. Clique para filtrar.")}</div>
            <div class="valor" title="${escapar(codigo.nome)}">${escapar(codigo.nome)}</div>
            <div class="kpi-observacao">${escapar(codigo.etapa)} · ${formatarNumero(codigo.perda)} peças · ${formatarPercentual(codigo.pct)}</div></div>`
            : '<div class="cartao kpi kpi-painel"><div class="rotulo">Código que mais pesa</div><div class="valor">-</div></div>'}
    </div>`;
}

/* --------------------------------- Pareto por código --------------------------------- */

function htmlParetoEtapas(d, p) {
    const itens = d.pareto.itens.map((c) => ({
        nome: c.nome, valor: c.perda, acumulado: c.acumulado, cor: corDaEtapa(c.etapa), ativo: filtroTem(p.codigo, c.nome),
        atributos: `data-painel-filtro="codigo" data-valor="${escapar(c.nome)}"`,
        titulo: `${c.nome} (${c.etapa}${c.grupo && c.etapa === "Paradas" ? ` · ${c.grupo}` : ""}): ${formatarNumero(c.perda)} peças (${formatarPercentual(c.pct)} da perda) em ${formatarNumero(c.lancamentos)} lançamentos, ${formatarNumero(c.ops)} OPs e ${formatarNumero(c.maquinas)} máquinas`,
    }));
    const legenda = `<div class="veredito-legenda legenda-tendencia">${Object.keys(CORES_ETAPA).map((e) =>
        `<span class="legenda-item"><span class="legenda-cor ${corDaEtapa(e)}" aria-hidden="true"></span>${escapar(e)}</span>`).join("")}</div>`;
    const notas = [];
    if (d.pareto.itens.length > 15) notas.push(`O gráfico mostra os 15 maiores de ${d.pareto.itens.length} códigos; "Ver como tabela" traz todos.`);
    if (d.qualidade.sem_codigo > 0) notas.push(`${formatarNumero(d.qualidade.sem_codigo)} peças foram lançadas num horário sem código no sistema de produção (etapa não identificada).`);
    return htmlVisual("pareto", "Perda por código lançado (Pareto)",
        "Cada código de status em que houve perda lançada, do maior para o menor; a cor é a etapa. A linha é o acumulado. Clique numa coluna para filtrar.",
        `${grafPareto(itens)}${legenda}${notas.length ? `<p class="grafico-dica texto-suave">${notas.map(escapar).join(" ")}</p>` : ""}`,
        { classe: "visual-largo", origem: "producao", dados: dadosDoVisualPerdasEtapas });
}

/* --------------------------------- Ranking --------------------------------- */

function htmlRankingEtapas(d, p) {
    const dim = DIMENSOES_PERDAS[p.ranking_dimensao];
    const selecionar = (param, lista, atual) => `<select data-painel-param="${param}" aria-label="${param}">${lista.map(([v, r]) =>
        `<option value="${v}" ${v === atual ? "selected" : ""}>${r}</option>`).join("")}</select>`;
    const frase = `<div class="frase-consulta">Mostrar as
        ${selecionar("ranking_ordem", [["pior", "piores"], ["melhor", "melhores"]], p.ranking_ordem)}
        ${selecionar("ranking_dimensao", Object.entries(DIMENSOES_PERDAS).map(([k, v]) => [k, v.plural]), p.ranking_dimensao)}
        por ${selecionar("ranking_medida", Object.entries(MEDIDAS_PERDAS_ETAPAS).map(([k, v]) => [k, v.rotulo]), p.ranking_medida)}</div>`;
    const noSetup = p.ranking_medida === "setup";
    const itens = d.ranking.itens.map((i) => ({
        nome: i.nome,
        detalhe: [i.detalhe, `${formatarPercentual(i.pct_setup)} no setup`, `${i.codigo_principal.nome} · ${formatarPercentual(i.codigo_principal.pct)}`].filter(Boolean).join(" — "),
        valor: noSetup ? i.setup : i.perda, texto: formatarNumero(noSetup ? i.setup : i.perda),
        titulo: `${i.nome}: ${formatarNumero(i.perda)} peças perdidas, ${formatarNumero(i.setup)} no setup (${formatarPercentual(i.pct_setup)}), em ${formatarNumero(i.lancamentos)} lançamentos`,
        atributos: `data-painel-filtro="${p.ranking_dimensao}" data-valor="${escapar(i.nome)}"`,
        ativo: filtroTem(p[p.ranking_dimensao], i.nome),
    }));
    const total = d.ranking.total || 0;
    const expandido = Boolean(p.ranking_limite);
    const rodape = expandido
        ? '<button type="button" class="botao-link" data-painel-param="ranking_limite" data-valor="">Ver menos</button>'
        : total > itens.length
            ? `<button type="button" class="botao-link" data-painel-param="ranking_limite" data-valor="${RANKING_EXPANDIDO}">Ver mais (${formatarNumero(Math.min(total, Number(RANKING_EXPANDIDO)))} ${dim.plural})</button>`
            : "";
    return htmlVisual("ranking", "Onde a perda é lançada",
        "Escolha o que comparar e a medida. Embaixo de cada nome, quanto da perda dele foi lançada no setup e o código que mais pesou. Clique numa barra para filtrar a tela.",
        `${frase}<div class="ranking-barras ${expandido ? "expandido" : ""}">${grafBarras(itens, { classe: "perda" })}</div>
        <div class="ranking-rodape">${total ? `<span class="texto-suave">Mostrando ${formatarNumero(itens.length)} de ${formatarNumero(total)}</span>` : ""}${rodape}</div>`,
        { classe: "visual-largo", origem: "producao", dados: dadosDoVisualPerdasEtapas });
}

/* --------------------------------- Mapa de calor --------------------------------- */

function htmlMapaEtapas(d, p) {
    const m = d.matriz;
    const nome = (DIMENSOES_MAPA.find(([v]) => v === m.dimensao) || [, "Coluna"])[1];
    const grafico = grafMatriz(m, {
        valor: (c) => c.perda, texto: (c) => formatarNumero(c.perda),
        titulo: (codigo, coluna, c) => `${codigo} × ${coluna}: ${formatarNumero(c.perda)} peças (${formatarPercentual(c.pct)} da perda)`,
        atributosCelula: (codigo, coluna) => `data-painel-par data-campo-a="codigo" data-valor-a="${escapar(codigo)}" data-campo-b="${m.dimensao}" data-valor-b="${escapar(coluna)}"`,
        vazio: "Sem perdas com estes filtros.",
    });
    return htmlVisual("matriz", `Código × ${nome.toLowerCase()}`,
        `Peças perdidas em cada combinação (os códigos com mais perda nas linhas e ${nome === "Máquina" ? "as máquinas" : `os itens de ${nome.toLowerCase()}`} que mais perderam nas colunas). Clique numa célula para filtrar pelos dois.`,
        grafico, { classe: "visual-largo", origem: "producao", dados: dadosDoVisualPerdasEtapas,
            controles: htmlSegmentosPainel("matriz_dimensao", DIMENSOES_MAPA, p.matriz_dimensao) });
}

/* --------------------------------- Tendência --------------------------------- */

function htmlTendenciaEtapas(d, p) {
    const t = d.tendencia;
    const noPeriodo = (ponto) => periodoPorDatas(p) && p.periodo_de === ponto.inicio && p.periodo_ate === ponto.fim;
    const grafico = grafTendencia(t, {
        cor: corDaEtapa, series: t.etapas, linhaDe: (x) => x.pct_setup, textoLinha: (v) => `${numeroBr(v, 0)}%`,
        atributosPonto: (ponto) => `data-painel-periodo data-de="${ponto.inicio}" data-ate="${ponto.fim}"`,
        ativo: noPeriodo,
        descrever: (x) => `${x.rotulo}: ${formatarNumero(x.perda)} peças perdidas em ${formatarNumero(x.lancamentos)} lançamentos${x.pct_setup === null ? "" : ` (${numeroBr(x.pct_setup, 0)}% no setup)`}`,
        rotulo: "Perda ao longo do tempo, por etapa",
    });
    const legenda = t.etapas.length ? `<div class="veredito-legenda legenda-tendencia">${t.etapas.map((e) =>
        `<span class="legenda-item"><span class="legenda-cor ${corDaEtapa(e)}" aria-hidden="true"></span>${escapar(e)}</span>`).join("")}
        <span class="legenda-item"><span class="legenda-linha" aria-hidden="true"></span>% lançada no setup</span></div>` : "";
    const atual = p.tendencia_agrupar === "auto" ? `Automático (${NOME_AGRUPAMENTO[t.agrupar] || t.agrupar})` : null;
    const segmentos = htmlSegmentosPainel("tendencia_agrupar", AGRUPAMENTOS.map(([v, r]) => [v, v === "auto" && atual ? atual : r]), p.tendencia_agrupar);
    return htmlVisual("tendencia", "Perda ao longo do tempo, por etapa",
        `Peças perdidas por ${NOME_AGRUPAMENTO[t.agrupar] || "período"}, empilhadas pela etapa em que foram lançadas. A linha é a % lançada no setup (eixo da direita). Clique numa coluna para ver só aquele período.`,
        `${grafico}${legenda}`, { classe: "visual-largo", origem: "producao", controles: segmentos, dados: dadosDoVisualPerdasEtapas });
}

/* --------------------------------- Lançamentos --------------------------------- */

function htmlLancamentosEtapas(d) {
    const l = d.lancamentos;
    const colunas = [{ titulo: "Lançada em" }, { titulo: "OP" }, { titulo: `Peças ${logoMini("producao")}`, numerica: true }, { titulo: "Etapa" }, { titulo: "Código" },
        { titulo: "Máquina" }, { titulo: "Turno" }, { titulo: "Operador" }, { titulo: "Faca" }, { titulo: "Cliente" }];
    const linhas = l.itens.map((i) => `<tr>
        <td data-valor="${escapar(i.lancado_em)}">${escapar(quandoLancou(i.lancado_em))}</td>
        <td data-valor="${escapar(i.op || "")}"><a href="#/op/${encodeURIComponent(i.op || "")}"><strong>${escapar(i.op || "-")}</strong></a></td>
        <td class="numero" data-valor="${i.perda}">${formatarNumero(i.perda)}</td>
        <td data-valor="${escapar(i.etapa)}"><span class="legenda-cor ${corDaEtapa(i.etapa)}" aria-hidden="true"></span>${escapar(i.etapa)}</td>
        <td>${escapar(i.codigo || "-")}</td>
        <td>${escapar(i.maquina || "-")}</td><td>${escapar(i.turno || "-")}</td><td>${escapar(i.operador || "-")}</td>
        <td>${escapar(i.faca || "-")}</td><td>${escapar(i.cliente || "-")}</td></tr>`);
    const aviso = l.total > l.itens.length
        ? `<p class="grafico-dica texto-suave">Mostrando os ${formatarNumero(l.itens.length)} lançamentos mais recentes de ${formatarNumero(l.total)}. Use os filtros para afunilar.</p>` : "";
    return htmlVisual("lancamentos", `Lançamentos de perda <span class="contagem-titulo">${formatarNumero(l.total)}</span>`,
        "Cada perda lançada no sistema de produção, com a hora do lançamento e o código que a máquina estava rodando, da mais recente para a mais antiga. Clique no título de uma coluna para ordenar; o funil filtra, como no Excel.",
        `${htmlTabelaExpansivel(colunas, linhas, "Nenhuma perda com estes filtros.", LANCAMENTOS_VISIVEIS, "perdas-etapas-lancamentos")}${aviso}`,
        { classe: "visual-largo visual-lista-ops", origem: "producao", dados: dadosDoVisualPerdasEtapas });
}

/* --------------------------------- Montagem --------------------------------- */

function htmlPerdasEtapasVisuais(d, p) {
    perdasEtapasDesenhadas = { d: d.indisponivel ? null : d, p };
    if (d.indisponivel) {
        return `<section class="cartao secao setup-indisponivel" role="status">
            <h2>A etapa de cada perda não está disponível agora</h2>
            <p>Ela vem do horário de cada lançamento no sistema de produção, que só o banco tem. O resto do sistema (inclusive a aba Motivos) continua normal.</p>
            <p class="texto-suave">Motivo: ${escapar(d.indisponivel)}</p>
        </section>`;
    }
    return `${htmlVereditoEtapas(d, p)}
        ${htmlVisual("kpis", "Indicadores", "", htmlKpisEtapas(d, p), { classe: "visual-kpis", dados: dadosDoVisualPerdasEtapas })}
        <div class="grade-visuais">
            ${htmlParetoEtapas(d, p)}
            ${htmlRankingEtapas(d, p)}
            ${htmlMapaEtapas(d, p)}
            ${htmlTendenciaEtapas(d, p)}
            ${htmlLancamentosEtapas(d)}
        </div>`;
}

/** Cabeçalho e linhas de cada visual, para a tabela ("Ver como tabela") e o CSV. */
function dadosDoVisualPerdasEtapas(id) {
    const { d, p } = perdasEtapasDesenhadas;
    if (!d) return { cabecalho: [], linhas: [] };
    const pct = (v) => (v === null || v === undefined ? "" : numeroBr(v, 1));
    if (id === "kpis") {
        const a = d.kpis.atual, b = d.kpis.anterior;
        const linhas = [["Perda (peças)", a.perda, b ? b.perda : ""], ["Lançamentos", a.lancamentos, b ? b.lancamentos : ""]];
        Object.keys(CORES_ETAPA).forEach((e) => {
            linhas.push([`${e} (peças)`, a.etapas[e].perda, b ? b.etapas[e].perda : ""]);
            linhas.push([`${e} (% da perda)`, pct(a.etapas[e].pct), b ? pct(b.etapas[e].pct) : ""]);
        });
        linhas.push(["Código que mais pesa", a.codigo_principal ? a.codigo_principal.nome : "", b && b.codigo_principal ? b.codigo_principal.nome : ""]);
        return { arquivo: "perdas-etapas-indicadores", cabecalho: ["Indicador", "Período", "Período anterior"], linhas };
    }
    if (id === "pareto") {
        return { arquivo: "perdas-por-codigo", cabecalho: ["Código", "Etapa", "Grupo no sistema de produção", "Peças", "% da perda", "% acumulado", "Lançamentos", "OPs", "Máquinas"],
            linhas: d.pareto.itens.map((c) => [c.nome, c.etapa, c.grupo || "", c.perda, pct(c.pct), pct(c.acumulado), c.lancamentos, c.ops, c.maquinas]) };
    }
    if (id === "tendencia") {
        const t = d.tendencia;
        return { arquivo: `perdas-etapas-por-${t.agrupar}`, cabecalho: ["Início", "Fim", "Peças perdidas", "Lançamentos", "% no setup", ...t.etapas],
            linhas: t.pontos.map((x) => [dataBr(x.inicio), dataBr(x.fim), x.perda, x.lancamentos, pct(x.pct_setup), ...t.etapas.map((e) => x.partes[e] || 0)]) };
    }
    if (id === "matriz") {
        const m = d.matriz;
        return { arquivo: `perdas-codigo-x-${m.dimensao}`, cabecalho: ["Código \\ " + m.dimensao + " (peças)", ...m.colunas],
            linhas: m.linhas.map((codigo, i) => [codigo, ...m.celulas[i].map((c) => (c ? c.perda : ""))]) };
    }
    if (id === "ranking") {
        const dim = DIMENSOES_PERDAS[p.ranking_dimensao];
        return { arquivo: `perdas-etapas-por-${dim.plural}`, cabecalho: [dim.singular, "Peças perdidas", "No setup", "% no setup", "Lançamentos", "Código principal", "% do código"],
            linhas: d.ranking.itens.map((i) => [i.nome, i.perda, i.setup, pct(i.pct_setup), i.lancamentos, i.codigo_principal.nome, pct(i.codigo_principal.pct)]) };
    }
    if (id === "lancamentos") {
        return { arquivo: "perdas-etapas-lancamentos", cabecalho: ["Lançada em", "OP", "Peças", "Etapa", "Código", "Grupo no sistema de produção", "Máquina", "Turno", "Operador", "Faca", "Cliente", "Produto"],
            linhas: d.lancamentos.itens.map((i) => [quandoLancou(i.lancado_em), i.op || "", i.perda, i.etapa, i.codigo || "", i.grupo || "", i.maquina || "",
                i.turno || "", i.operador || "", i.faca || "", i.cliente || "", i.produto || ""]) };
    }
    return { cabecalho: [], linhas: [] };
}
