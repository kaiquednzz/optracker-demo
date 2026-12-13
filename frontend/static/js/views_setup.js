/*
 * views_setup.js - tela "Setup": análise do tempo de setup (a mesma pegada das Perdas).
 *
 * Usa o motor de telas de análise do app.js (TELAS_ANALISE): filtros e visuais na URL
 * (#/setup?periodo=30d&maquina=Impressora 03...), filtro cruzado por clique (Ctrl+clique soma) e o menu "⋯"
 * de cada visual. Aqui só se monta o HTML; a resposta vem de /api/analise/setup.
 *
 * Regra dos números (backend/services/setup.py): cada CÓDIGO lançado no sistema de produção (trecho de status SETUP)
 * tem início e fim; um BLOCO DE SETUP é a soma dos códigos de uma OP numa máquina, e as médias são por
 * bloco. Na API os nomes continuam "trechos" (códigos) e "trocas" (blocos).
 */

const SETUP_PADRAO = {
    planta: "", periodo: "30d", periodo_de: "", periodo_ate: "",
    op: "", faca: "", maquina: "", setor: "", tipo: "", tipo_excluir: "", turno_producao: "", cliente: "", produto: "", turno: "", operador: "", status: "",
    pareto_medida: "minutos", tendencia_agrupar: "auto", matriz_dimensao: "maquina",
    ranking_dimensao: "maquina", ranking_medida: "media", ranking_ordem: "pior", ranking_limite: "", lista: "trocas",
    bloco_op: "", bloco_maquina: "",
};
const SETUP_FILTROS = ["planta", "periodo", "periodo_de", "periodo_ate", "op", "faca", "maquina", "setor", "tipo", "tipo_excluir", "turno_producao",
    "cliente", "produto", "turno", "operador", "status", "bloco_op", "bloco_maquina"];
const CAMPOS_SETUP = ["maquina", "setor", "faca", "cliente", "produto", "op", "turno", "operador", "tipo", "turno_producao"];

const MEDIDAS_SETUP = {
    media: { rotulo: "média por bloco", formato: (v) => duracao(v) },
    total: { rotulo: "tempo total", formato: (v) => duracao(v) },
    trocas: { rotulo: "nº de blocos", formato: (v) => formatarNumero(v) },
};
/** Linhas das listas visíveis antes de "Mostrar todos". */
const SETUP_LISTA_VISIVEIS = 15;

/** Último resultado desenhado (para "Exportar" e "Ver como tabela"). */
let setupDesenhado = { d: null, p: null };

/** "1 bloco" / "3 blocos" (e o mesmo para códigos e tipos). */
function contagem(n, singular, plural) {
    return `${formatarNumero(n)} ${n === 1 ? singular : plural}`;
}

/**
 * Minutos -> texto curto: "8 min", "1h05", "1.032h10". Com menos de 10 min, uma casa ("4,5 min").
 * Os números da API são minutos; horas só aparecem na leitura (horasMinutos).
 */
function duracao(minutos) {
    if (minutos === null || minutos === undefined) return "-";
    const v = Number(minutos);
    if (v > 0 && v < 1) return "menos de 1 min";         // nunca minuto decimal ("4,5 min")
    if (v < 60) return `${Math.round(v)} min`;
    return horasMinutos(v / 60);
}

/** "2026-09-30T09:18" -> "30/09/2026 09:18". */
function dataHoraCurta(iso) {
    // Data ou hora fora do formato vira "-": antes, "2026-09" virava "undefined/09/2026 09:1".
    if (!iso) return "-";
    const data = dataBr(String(iso).slice(0, 10));
    const hora = String(iso).slice(11, 16);
    if (data === "-" || data === "" || !/^\d{2}:\d{2}$/.test(hora)) return "-";
    return `${data} ${hora}`;
}

/** "2026-09-30T09:18" -> "09:18". */
function horaCurta(iso) {
    return iso ? iso.slice(11, 16) : "-";
}

/** Cor de cada tipo, igual em todos os visuais (a ordem é a geral, para não mudar de cor ao filtrar). */
function coresDosTipos(d) {
    const geral = (typeof opcoesSetupCache !== "undefined" && opcoesSetupCache && opcoesSetupCache.tipos) || [];
    const base = geral.length ? geral : [...((d.pareto && d.pareto.itens) || [])].sort((a, b) => b.minutos - a.minutos);
    const mapa = {};
    base.map((t) => t.nome).forEach((t, i) => { mapa[t] = i < CORES_MOTIVO ? `m-cor-${i + 1}` : "m-cor-outros"; });
    mapa["Outros tipos"] = "m-cor-outros";
    return (tipo) => mapa[tipo] || "m-cor-outros";
}

/** Botão que abre (ou fecha) o Raio-X de um bloco, pelo mecanismo genérico de "pergunta" do painel. */
function atributosBloco(op, maquina) {
    return `data-pergunta="${escapar(JSON.stringify({ bloco_op: op || "", bloco_maquina: maquina || "" }))}"`;
}

/* --------------------------------- Tela --------------------------------- */

/** Esqueleto da tela (os visuais chegam depois, em #painel-visuais). */
function htmlSetup(p, opcoes) {
    return `<div class="tela tela-perdas tela-setup">
        <header class="perdas-topo">
            <h1>Setup</h1>
        </header>
        <section class="painel" aria-label="Tempo de setup">
            ${htmlPainelFiltros(p, opcoes, CAMPOS_SETUP)}
            <div id="painel-visuais"><div class="esqueleto esqueleto-tabela"></div></div>
        </section>
    </div>`;
}

/* --------------------------------- Veredito --------------------------------- */

function htmlSeletorTipos(p) {
    const todos = (typeof opcoesSetupCache !== "undefined" && opcoesSetupCache && opcoesSetupCache.tipos) || [];
    return htmlSeletorNaAnalise(p, todos, { campo: "tipo", excluir: "tipo_excluir", singular: "tipo", titulo: "Tipos na análise" });
}

/**
 * A resposta em uma frase (o tipo que mais consome) + o tempo inteiro numa faixa, repartido por tipo.
 * Totais, médias e a variação ficam só nos indicadores, logo abaixo (antes a frase repetia os quatro).
 */
function htmlVereditoSetup(d, p, cor) {
    const a = d.kpis.atual;
    const itens = [...d.pareto.itens].sort((x, y) => y.minutos - x.minutos);
    const seletor = htmlSeletorTipos(p);
    if (!a.minutos || !itens.length) {
        return `<section class="cartao veredito" aria-label="Resumo">
            <p class="veredito-frase">Nenhum setup registrado no sistema de produção com estes filtros.</p>
            <p class="texto-suave">Amplie o período ou tire algum filtro.</p><div class="veredito-rodape">${seletor}</div></section>`;
    }
    const principal = itens[0];
    let frase;
    if (!a.trocas) frase = `${duracao(a.minutos)} de setup, todo com a máquina sem OP.`;
    else if (itens.length === 1 || principal.pct >= 99.95) frase = `Todo o setup deste recorte é ${principal.nome}: ${duracao(principal.minutos)}.`;
    else frase = `${principal.nome} é o tipo que mais consome: ${formatarPercentual(principal.pct)} do tempo de setup (${duracao(principal.minutos)} de ${duracao(a.minutos)}).`;
    const complementos = [];
    const tirados = listaDoFiltro(p.tipo_excluir);
    if (tirados.length) complementos.push(`Análise sem ${tirados.length === 1 ? tirados[0] : `${tirados.length} tipos`}: as porcentagens são do tempo que sobrou.`);
    const partes = itens.map((t) => ({
        nome: t.nome, pct: t.pct || 0, cor: cor(t.nome), ativo: filtroTem(p.tipo, t.nome),
        titulo: `${t.nome}: ${duracao(t.minutos)} (${formatarPercentual(t.pct)} do tempo de setup) em ${contagem(t.trechos, "código", "códigos")}`,
        atributos: `data-painel-filtro="tipo" data-valor="${escapar(t.nome)}"`,
    }));
    const legenda = itens.slice(0, 5).map((t) => `<button type="button" class="legenda-item ${filtroTem(p.tipo, t.nome) ? "ativo" : ""}" data-painel-filtro="tipo" data-valor="${escapar(t.nome)}" title="Ver só ${escapar(t.nome)}">
            <span class="legenda-cor ${cor(t.nome)}" aria-hidden="true"></span>${escapar(t.nome)} <b>${formatarPercentual(t.pct)}</b></button>`).join("");
    const resto = itens.length > 5 ? `<span class="texto-suave">+ ${contagem(itens.length - 5, "tipo", "tipos")}</span>` : "";
    return `<section class="cartao veredito" aria-label="Resumo do tempo de setup">
        <p class="veredito-frase">${escapar(frase)}</p>
        ${complementos.length ? `<p class="veredito-apoio">${escapar(complementos.join(" "))}</p>` : ""}
        ${grafComposicao(partes)}
        <div class="veredito-rodape"><div class="veredito-legenda">${legenda}${resto}</div>${seletor}</div>
    </section>`;
}

/* --------------------------------- Indicadores --------------------------------- */

function kpiTextoSetup({ rotulo, nome, observacao, campo, p, ajuda }) {
    if (!nome) return `<div class="cartao kpi kpi-painel"><div class="rotulo">${rotulo}${htmlAjuda(ajuda)}</div><div class="valor">-</div></div>`;
    const ativo = filtroTem(p[campo], nome);
    return `<div class="cartao kpi kpi-painel kpi-texto kpi-clicavel ${ativo ? "ativo" : ""}" data-painel-filtro="${campo}" data-valor="${escapar(nome)}" role="button" tabindex="0">
        <div class="rotulo">${rotulo}${htmlAjuda(ajuda)}</div>
        <div class="valor" title="${escapar(nome)}">${escapar(nome)}</div>
        <div class="kpi-observacao">${escapar(observacao)}</div>
    </div>`;
}

function htmlKpisSetup(d, p) {
    const a = d.kpis.atual, b = d.kpis.anterior || {};
    const horas = (k) => (k && k.minutos !== undefined ? k.minutos / 60 : null);
    const m = a.maquina_maior_media;
    return `<div class="kpis-painel kpis-perdas" aria-label="Indicadores">
        ${grafKpi({ rotulo: `Tempo de setup ${logoMini("producao")}`, valor: horas(a), anterior: b.minutos === undefined ? null : horas(b),
            formato: "horas", menorMelhor: true, classe: "tem-perda",
            observacao: `${contagem(a.trechos, "código", "códigos")} de ${contagem(a.tipos, "tipo", "tipos")} em ${contagem(a.dias_com_setup, "dia", "dias")}`,
            ajuda: "Soma da duração (fim − início) de todos os códigos de setup lançados no sistema de produção no recorte, inclusive com a máquina sem OP e fora do horário do turno." })}
        ${grafKpi({ rotulo: "Blocos de Setup", valor: a.trocas, anterior: b.trocas,
            observacao: `${contagem(a.ops, "OP", "OPs")} em ${contagem(a.maquinas, "máquina", "máquinas")}`,
            ajuda: "Bloco de Setup = todo o setup de uma OP numa máquina (a soma dos seus códigos). Uma OP que passa por 3 máquinas tem 3 blocos." })}
        ${grafKpi({ rotulo: "Média por bloco", valor: a.media_troca, anterior: b.media_troca, formato: "minutos", menorMelhor: true,
            ajuda: "Tempo de setup dos blocos ÷ número de blocos. O setup com a máquina sem OP não entra na média." })}
        ${kpiTextoSetup({ rotulo: "Maior média por bloco", nome: m && m.nome, campo: "maquina", p,
            observacao: m ? `${duracao(m.media)} por bloco em ${contagem(m.trocas, "bloco", "blocos")}` : "",
            ajuda: `A máquina com a maior média por bloco, entre as que tiveram pelo menos ${contagem(d.setup_trocas_minimas, "bloco", "blocos")}. Clique para filtrar.` })}
    </div>`;
}

/* --------------------------------- Pareto --------------------------------- */

function htmlParetoSetup(d, p, cor) {
    const porCodigos = p.pareto_medida === "trechos";
    const itens = d.pareto.itens.map((t) => ({
        nome: t.nome, valor: porCodigos ? t.trechos : t.minutos, acumulado: t.acumulado, cor: cor(t.nome),
        ativo: filtroTem(p.tipo, t.nome),
        atributos: `data-painel-filtro="tipo" data-valor="${escapar(t.nome)}"`,
        titulo: `${t.nome}: ${duracao(t.minutos)} (${formatarPercentual(t.pct)} do tempo) em ${contagem(t.trechos, "código", "códigos")}, ${contagem(t.trocas, "bloco", "blocos")} e ${contagem(t.maquinas, "máquina", "máquinas")}; ${duracao(t.media_trecho)} por código, o maior com ${duracao(t.maior_trecho)}`,
    }));
    const grafico = grafPareto(itens, { acumulado: !porCodigos, texto: porCodigos ? formatarNumero : duracao });
    const notas = [];
    const principais = d.pareto.itens.filter((t) => t.acumulado <= 80.05).length;
    if (!porCodigos && principais && d.pareto.itens.length > 2) notas.push(`${principais === 1 ? "1 tipo concentra" : `${principais} tipos concentram`} ${formatarPercentual(d.pareto.itens[principais - 1].acumulado)} do tempo de setup.`);
    if (d.pareto.itens.length > 15) notas.push(`O gráfico mostra os 15 maiores de ${d.pareto.itens.length} tipos; a tabela "Tempo de cada tipo" traz todos.`);
    return htmlVisual("pareto", "Tempo por tipo de setup (Pareto)",
        "Cada tipo de setup lançado no sistema de produção (DescStatus), do maior para o menor. A linha é o acumulado: onde ela cruza os 80% estão os poucos tipos que explicam quase todo o tempo. Clique numa coluna para filtrar.",
        `${grafico}${notas.length ? `<p class="grafico-dica texto-suave">${notas.map(escapar).join(" ")}</p>` : ""}`,
        { classe: "visual-largo", origem: "producao", dados: dadosDoVisualSetup,
            controles: htmlSegmentosPainel("pareto_medida", [["minutos", "Tempo"], ["trechos", "Nº de códigos"]], p.pareto_medida) });
}

/* --------------------------------- Tempo de cada tipo --------------------------------- */

/**
 * Tabela certeira por tipo, para qualquer recorte (ex.: um dia + uma máquina + uma OP): quantos códigos,
 * tempo total, média por código e o maior código. Ordenável e filtrável como no Excel.
 */
function htmlTiposSetup(d, p, cor) {
    const itens = d.pareto.itens;
    const maiorCodigo = itens.length ? itens.reduce((x, y) => (y.maior_trecho > x.maior_trecho ? y : x)) : null;
    const maiorMedia = itens.length ? itens.reduce((x, y) => (y.media_trecho > x.media_trecho ? y : x)) : null;
    const colunas = [{ titulo: "Tipo de setup" }, { titulo: "Códigos", numerica: true }, { titulo: `Tempo total ${logoMini("producao")}`, numerica: true },
        { titulo: "% do tempo", numerica: true }, { titulo: "Média por código", numerica: true }, { titulo: "Maior código", numerica: true },
        { titulo: "Blocos", numerica: true }, { titulo: "Máquinas", numerica: true }];
    const linhas = itens.map((t) => `<tr>
        <td data-valor="${escapar(t.nome)}"><button type="button" class="botao-link ${filtroTem(p.tipo, t.nome) ? "ativo" : ""}" data-painel-filtro="tipo" data-valor="${escapar(t.nome)}" title="Filtrar a tela por ${escapar(t.nome)}">
            <span class="legenda-cor ${cor(t.nome)}" aria-hidden="true"></span>${escapar(t.nome)}</button></td>
        <td class="numero" data-valor="${t.trechos}">${formatarNumero(t.trechos)}</td>
        <td class="numero" data-valor="${t.minutos}"><b>${duracao(t.minutos)}</b></td>
        <td class="numero" data-valor="${t.pct}">${formatarPercentual(t.pct)}</td>
        <td class="numero" data-valor="${t.media_trecho}">${duracao(t.media_trecho)}</td>
        <td class="numero" data-valor="${t.maior_trecho}">${duracao(t.maior_trecho)}</td>
        <td class="numero" data-valor="${t.trocas}">${formatarNumero(t.trocas)}</td>
        <td class="numero" data-valor="${t.maquinas}">${formatarNumero(t.maquinas)}</td></tr>`);
    const resumo = itens.length
        ? `<p class="grafico-dica texto-suave">${escapar([
            `Mais demorado por código, em média: ${maiorMedia.nome} (${duracao(maiorMedia.media_trecho)}).`,
            `Código mais longo: ${maiorCodigo.nome} (${duracao(maiorCodigo.maior_trecho)}).`,
        ].join(" "))}</p>` : "";
    return htmlVisual("tipos", `Tempo de cada tipo <span class="contagem-titulo">${formatarNumero(itens.length)}</span>`,
        "Para o recorte dos filtros (por exemplo: um dia, uma máquina e uma OP): quantos códigos de cada tipo foram lançados, quanto tempo somaram, a média por código e o código mais longo. Clique no título de uma coluna para ordenar.",
        `${resumo}${htmlTabelaExpansivel(colunas, linhas, "Nenhum setup com estes filtros.", 12, "setup-tipos")}`,
        { classe: "visual-largo visual-lista-ops", origem: "producao", dados: dadosDoVisualSetup });
}

/* --------------------------------- Tendência --------------------------------- */

function htmlTendenciaSetup(d, p, cor) {
    const t = d.tendencia;
    const noPeriodo = (ponto) => periodoPorDatas(p) && p.periodo_de === ponto.inicio && p.periodo_ate === ponto.fim;
    const grafico = grafTendencia(t, {
        cor, series: t.tipos, valor: (x) => x.minutos, linhaDe: (x) => x.media_troca,
        textoValor: duracao, textoLinha: (v) => `${numeroBr(v, 0)} min`,
        descrever: (x) => `${x.rotulo}: ${duracao(x.minutos)} de setup em ${contagem(x.trocas, "bloco", "blocos")}${x.media_troca === null ? "" : ` (média ${duracao(x.media_troca)} por bloco)`}`,
        vazio: "Sem setup no período escolhido.", rotulo: "Tempo de setup ao longo do tempo, por tipo",
        atributosPonto: (ponto) => `data-painel-periodo data-de="${ponto.inicio}" data-ate="${ponto.fim}"`,
        ativo: noPeriodo,
    });
    const legenda = t.tipos.length ? `<div class="veredito-legenda legenda-tendencia">${t.tipos.map((x) =>
        `<span class="legenda-item"><span class="legenda-cor ${cor(x)}" aria-hidden="true"></span>${escapar(x)}</span>`).join("")}
        <span class="legenda-item"><span class="legenda-linha" aria-hidden="true"></span>Média por bloco</span></div>` : "";
    const atual = p.tendencia_agrupar === "auto" ? `Automático (${NOME_AGRUPAMENTO[t.agrupar] || t.agrupar})` : null;
    const segmentos = htmlSegmentosPainel("tendencia_agrupar", AGRUPAMENTOS.map(([v, r]) => [v, v === "auto" && atual ? atual : r]), p.tendencia_agrupar);
    return htmlVisual("tendencia", "Setup ao longo do tempo",
        `Tempo de setup por ${NOME_AGRUPAMENTO[t.agrupar] || "período"}, empilhado pelos ${CORES_MOTIVO} tipos que mais consomem (o resto em "Outros tipos"). A linha é a média por Bloco de Setup (eixo da direita). Clique numa coluna para ver só aquele período.`,
        `${grafico}${legenda}`,
        { classe: "visual-largo", origem: "producao", controles: segmentos, dados: dadosDoVisualSetup });
}

/* --------------------------------- Mapa de calor --------------------------------- */

function htmlMapaSetup(d, p) {
    const m = d.matriz;
    const nome = (DIMENSOES_MAPA.find(([v]) => v === m.dimensao) || [, "Coluna"])[1];
    const grafico = grafMatriz(m, {
        valor: (c) => c.minutos, texto: (c) => duracao(c.minutos),
        titulo: (tipo, coluna, c) => `${tipo} × ${coluna}: ${duracao(c.minutos)} (${formatarPercentual(c.pct)} do tempo de setup)`,
        atributosCelula: (tipo, coluna) => `data-painel-par data-campo-a="tipo" data-valor-a="${escapar(tipo)}" data-campo-b="${m.dimensao}" data-valor-b="${escapar(coluna)}"`,
        vazio: "Sem setup com estes filtros.",
    });
    return htmlVisual("matriz", `Tipo × ${nome.toLowerCase()}`,
        `Tempo de setup em cada combinação (os tipos que mais consomem nas linhas e ${nome === "Máquina" ? "as máquinas" : `os itens de ${nome.toLowerCase()}`} com mais setup nas colunas). Quanto mais forte a cor, mais tempo. Clique numa célula para filtrar pelos dois.`,
        grafico, { classe: "visual-largo", origem: "producao", dados: dadosDoVisualSetup,
            controles: htmlSegmentosPainel("matriz_dimensao", DIMENSOES_MAPA, p.matriz_dimensao) });
}

/* --------------------------------- Ranking --------------------------------- */

function htmlRankingSetup(d, p) {
    const dim = DIMENSOES_PERDAS[p.ranking_dimensao];
    const medida = MEDIDAS_SETUP[p.ranking_medida];
    const selecionar = (param, lista, atual) => `<select data-painel-param="${param}" aria-label="${param}">${lista.map(([v, r]) =>
        `<option value="${v}" ${v === atual ? "selected" : ""}>${r}</option>`).join("")}</select>`;
    const frase = `<div class="frase-consulta">Mostrar
        ${selecionar("ranking_dimensao", Object.entries(DIMENSOES_PERDAS).map(([k, v]) => [k, v.plural]), p.ranking_dimensao)}
        ${selecionar("ranking_ordem", [["pior", "com mais setup"], ["melhor", "com menos setup"]], p.ranking_ordem)}
        por ${selecionar("ranking_medida", Object.entries(MEDIDAS_SETUP).map(([k, v]) => [k, v.rotulo]), p.ranking_medida)}</div>`;
    const itens = d.ranking.itens.map((i) => {
        const tipo = i.tipo_principal ? `${i.tipo_principal.nome} · ${formatarPercentual(i.tipo_principal.pct)}` : "";
        return {
            nome: i.nome, detalhe: [i.detalhe, tipo].filter(Boolean).join(" — "),
            valor: i[p.ranking_medida], texto: medida.formato(i[p.ranking_medida]),
            titulo: `${i.nome}: ${contagem(i.trocas, "bloco", "blocos")}, média ${duracao(i.media)}, total ${duracao(i.total)}`,
            atributos: `data-painel-filtro="${p.ranking_dimensao}" data-valor="${escapar(i.nome)}"`,
            ativo: filtroTem(p[p.ranking_dimensao], i.nome),
        };
    });
    const total = d.ranking.total || 0;
    const expandido = Boolean(p.ranking_limite);
    const rodape = expandido
        ? '<button type="button" class="botao-link" data-painel-param="ranking_limite" data-valor="">Ver menos</button>'
        : total > itens.length
            ? `<button type="button" class="botao-link" data-painel-param="ranking_limite" data-valor="${RANKING_EXPANDIDO}">Ver mais (${formatarNumero(Math.min(total, Number(RANKING_EXPANDIDO)))} ${dim.plural})</button>`
            : "";
    const minimo = p.ranking_medida === "media" || p.ranking_ordem === "melhor"
        ? ` Na média e em "com menos setup", só entra quem teve pelo menos ${contagem(d.setup_trocas_minimas, "bloco", "blocos")}.` : "";
    return htmlVisual("ranking", "Onde o setup demora",
        `Escolha o que comparar e a medida (por Bloco de Setup = uma OP numa máquina). Embaixo de cada nome, o tipo de setup que mais pesou nele.${minimo} Clique numa barra para filtrar a tela.`,
        `${frase}<div class="ranking-barras ${expandido ? "expandido" : ""}">${grafBarras(itens, { classe: "perda",
            vazio: d.kpis.atual.trocas && minimo
                ? `Nenhum item com pelo menos ${contagem(d.setup_trocas_minimas, "bloco", "blocos")} neste recorte (a média de poucos blocos não diz muito). Escolha "tempo total" ou "nº de blocos", ou amplie o período.`
                : "Nenhum bloco com estes filtros." })}</div>
        <div class="ranking-rodape">${total ? `<span class="texto-suave">Mostrando ${formatarNumero(itens.length)} de ${formatarNumero(total)}</span>` : ""}${rodape}</div>`,
        { origem: "producao", dados: dadosDoVisualSetup });
}

/* --------------------------------- Distribuição --------------------------------- */

function htmlDistribuicaoSetup(d) {
    const dist = d.distribuicao;
    const barras = dist.faixas.map((f) => ({
        nome: f.rotulo, detalhe: `${duracao(f.minutos)} no total`, valor: f.trocas,
        texto: `${formatarNumero(f.trocas)} (${formatarPercentual(f.pct || 0)})`,
        titulo: `${f.rotulo}: ${contagem(f.trocas, "bloco", "blocos")}, ${formatarPercentual(f.pct || 0)} dos blocos, ${duracao(f.minutos)} de setup`,
        atributos: "data-sem-acao",
    }));
    const longas = dist.faixas.filter((f) => f.de >= 120).reduce((s, f) => s + f.trocas, 0);
    const nota = dist.total && longas
        ? `<p class="grafico-dica texto-suave">${longas === 1 ? "1 bloco passou" : `${formatarNumero(longas)} blocos passaram`} de 2 h. Ordene a lista de blocos pela duração para ver quais.</p>` : "";
    return htmlVisual("distribuicao", "Quanto dura um Bloco de Setup",
        "Quantos blocos caíram em cada faixa de duração. Mostra se o tempo vem de todos os blocos um pouco longos ou de alguns fora da curva.",
        `${dist.total ? grafBarras(barras, { classe: "producao" }) : '<p class="vazio">Nenhum bloco com estes filtros.</p>'}${nota}`,
        { origem: "producao", dados: dadosDoVisualSetup });
}

/* --------------------------------- Raio-X do bloco --------------------------------- */

/** Minutos entre dois horários ISO ("2026-09-01T11:26"). */
function minutosEntre(de, ate) {
    return (new Date(ate) - new Date(de)) / 60000;
}

/**
 * Um Bloco de Setup por dentro: cada código na ordem em que aconteceu (com o que não foi setup no meio),
 * o tempo de cada tipo, o tipo que mais consumiu e o código mais longo.
 */
function htmlRaioXBloco(d, p, cor) {
    const fechar = `<button type="button" class="botao botao-contorno botao-pequeno" ${atributosBloco("", "")}>Fechar</button>`;
    const b = d.bloco;
    if (!b) {
        return htmlVisual("bloco", "Raio-X do Bloco de Setup", "",
            `<p class="vazio">A OP ${escapar(p.bloco_op)} não tem setup na máquina ${escapar(p.bloco_maquina)} com estes filtros (período, tipos, horário).</p>`,
            { classe: "visual-largo", controles: fechar, dados: dadosDoVisualSetup });
    }
    // Linha do tempo: os códigos e, entre eles, o tempo que não foi setup (produção, paradas...).
    const partes = [];
    b.linha.forEach((x, i) => {
        const vazio = i ? minutosEntre(b.linha[i - 1].fim, x.inicio) : 0;
        if (vazio >= 1) {
            partes.push({ nome: "fora do setup", pct: vazio, cor: "setup-intervalo", atributos: "data-sem-acao",
                titulo: `${horaCurta(b.linha[i - 1].fim)} → ${horaCurta(x.inicio)}: ${duracao(vazio)} sem setup (produção ou outra parada)` });
        }
        partes.push({ nome: x.tipo, pct: x.minutos, cor: cor(x.tipo), ativo: filtroTem(p.tipo, x.tipo),
            atributos: `data-painel-filtro="tipo" data-valor="${escapar(x.tipo)}"`,
            titulo: `${i + 1}º código · ${horaCurta(x.inicio)} → ${horaCurta(x.fim)} · ${x.tipo}${x.detalhe ? ` (${x.detalhe})` : ""}: ${duracao(x.minutos)}` });
    });
    const resumo = `<div class="kpis-painel kpis-perdas raio-x-kpis">
        ${grafKpi({ rotulo: `Tempo do bloco ${logoMini("producao")}`, valor: b.minutos, formato: "decimal1", unidade: "min", observacao: `${horaCurta(b.inicio)} → ${horaCurta(b.fim)} (${duracao(b.janela)} do 1º início ao último fim)` })}
        ${grafKpi({ rotulo: "Códigos lançados", valor: b.trechos, observacao: b.minutos_fora_turno ? `${duracao(b.minutos_fora_turno)} fora do turno` : "" })}
        ${b.perda === null || b.perda === undefined
            ? grafKpi({ rotulo: "Tipos diferentes", valor: b.tipos })
            : grafKpi({ rotulo: `Perda lançada ${logoMini("producao")}`, valor: b.perda, classe: "tem-perda", observacao: `${contagem(b.tipos, "tipo", "tipos")} de código`,
                ajuda: "Peças perdidas que o operador lançou na máquina enquanto ela estava nos códigos deste bloco (a hora de cada lançamento cai dentro do código). Detalhe na aba Etapas da tela Perdas." })}
        ${kpiTextoSetup({ rotulo: "Tipo que mais consumiu", nome: b.tipo_principal.nome, campo: "tipo", p,
            observacao: `${duracao(b.tipo_principal.minutos)} · ${formatarPercentual(b.tipo_principal.pct)} do bloco`, ajuda: "O tipo com mais tempo somado neste bloco." })}
        ${kpiTextoSetup({ rotulo: "Código mais longo", nome: b.maior_trecho.tipo, campo: "tipo", p,
            observacao: `${duracao(b.maior_trecho.minutos)}, começou às ${horaCurta(b.maior_trecho.inicio)}`, ajuda: "O código (lançamento) que durou mais, sozinho." })}
    </div>`;
    const porTipo = grafBarras(b.por_tipo.map((t) => ({
        nome: t.nome, detalhe: `${contagem(t.trechos, "código", "códigos")} · maior ${duracao(t.maior)}`, valor: t.minutos,
        texto: `${duracao(t.minutos)} (${formatarPercentual(t.pct)})`,
        titulo: `${t.nome}: ${duracao(t.minutos)} em ${contagem(t.trechos, "código", "códigos")}`,
        atributos: `data-painel-filtro="tipo" data-valor="${escapar(t.nome)}"`, ativo: filtroTem(p.tipo, t.nome),
    })), { classe: "perda" });
    // Os códigos no estilo da lista de apontamentos do sistema de produção (htmlApontamentos, views_dia.js), com a perda lançada em cada um.
    const apontamentos = htmlApontamentos(b.linha.map((x) => ({
        de: horaCurta(x.inicio), ate: horaCurta(x.fim), minutos: x.minutos, classe: x.fora_turno ? "fora_turno" : "setup",
        tipo: x.tipo, turno: x.turno, perda: x.perda,
        nota: [x.detalhe, x.operador, x.suspeito ? "longo demais?" : ""].filter(Boolean).join(" · ") })));
    const titulo = `Raio-X do Bloco de Setup: OP ${b.op} na ${b.maquina}`;
    const sub = [b.cliente, b.faca && `faca ${b.faca}`, b.produto].filter(Boolean).join(" · ");
    return htmlVisual("bloco", escapar(titulo),
        "Todo o setup desta OP nesta máquina, código por código, na ordem em que aconteceu. Na faixa, o cinza listrado é o tempo entre um código e outro que não foi setup (produção ou outra parada): ele não entra na conta.",
        `<p class="raio-x-sub"><a href="#/op/${encodeURIComponent(b.op)}">Abrir a OP ${escapar(b.op)}</a>${sub ? ` · ${escapar(sub)}` : ""}</p>
        ${resumo}
        <h4 class="raio-x-titulo">Linha do tempo</h4>
        ${grafComposicao(partes)}
        <div class="raio-x-grade">
            <div><h4 class="raio-x-titulo">Tempo de cada tipo</h4>${porTipo}</div>
            <div><h4 class="raio-x-titulo">Códigos lançados</h4>${apontamentos}</div>
        </div>`,
        { classe: "visual-largo visual-raio-x", origem: "producao", controles: fechar, dados: dadosDoVisualSetup });
}

/* --------------------------------- Blocos e códigos --------------------------------- */

function marcasDoSetup(i) {
    const marcas = [];
    if (i.fora_turno) marcas.push('<span class="chip chip-pequeno" title="Setup feito fora do horário do turno (Tempo fora Turno no sistema de produção)">fora do turno</span>');
    if (i.suspeito) marcas.push('<span class="chip chip-pequeno chip-alerta" title="Código muito longo: confira no sistema de produção">longo demais?</span>');
    return marcas.join(" ");
}

function linkOp(op) {
    return op ? `<a href="#/op/${encodeURIComponent(op)}"><strong>${escapar(op)}</strong></a>` : '<span class="texto-suave">sem OP</span>';
}

function htmlListaSetup(d, p, cor) {
    const codigos = p.lista === "trechos";
    const l = codigos ? d.trechos : d.trocas;
    let colunas, linhas;
    if (codigos) {
        colunas = [{ titulo: "Início" }, { titulo: "Fim" }, { titulo: "OP" }, { titulo: "Máquina" }, { titulo: "Tipo" },
            { titulo: `Duração ${logoMini("producao")}`, numerica: true }, { titulo: "Detalhe" }, { titulo: "Turno" }, { titulo: "Operador" }];
        linhas = l.itens.map((i) => `<tr>
            <td data-valor="${escapar(i.inicio || "")}">${escapar(dataHoraCurta(i.inicio))}</td>
            <td data-valor="${escapar(i.fim || "")}">${escapar(dataHoraCurta(i.fim))}</td>
            <td data-valor="${escapar(i.op || "")}">${linkOp(i.op)}</td>
            <td>${escapar(i.maquina || "-")}</td>
            <td data-valor="${escapar(i.tipo || "")}"><span class="legenda-cor ${cor(i.tipo)}" aria-hidden="true"></span>${escapar(i.tipo || "-")}</td>
            <td class="numero" data-valor="${i.minutos}">${duracao(i.minutos)} ${marcasDoSetup(i)}</td>
            <td>${escapar(i.detalhe || "")}</td><td>${escapar(i.turno || "-")}</td><td>${escapar(i.operador || "-")}</td></tr>`);
    } else {
        colunas = [{ titulo: "", semFiltro: true }, { titulo: "Início" }, { titulo: "OP" }, { titulo: "Máquina" }, { titulo: `Duração ${logoMini("producao")}`, numerica: true },
            { titulo: "Tipo que mais consumiu" }, { titulo: "Códigos", numerica: true }, { titulo: "Tipos", numerica: true },
            { titulo: "Maior código", numerica: true }, { titulo: "Turno" }, { titulo: "Faca" }, { titulo: "Cliente" }];
        linhas = l.itens.map((i) => {
            const aberto = p.bloco_op === i.op && p.bloco_maquina === i.maquina;
            return `<tr class="${aberto ? "linha-ativa" : ""}">
            <td><button type="button" class="botao-link" ${atributosBloco(aberto ? "" : i.op, aberto ? "" : i.maquina)} title="Ver este bloco código por código">${aberto ? "Fechar" : "Raio-X"}</button></td>
            <td data-valor="${escapar(i.inicio || "")}">${escapar(dataHoraCurta(i.inicio))}</td>
            <td data-valor="${escapar(i.op || "")}">${linkOp(i.op)}</td>
            <td>${escapar(i.maquina || "-")}</td>
            <td class="numero" data-valor="${i.minutos}"><b>${duracao(i.minutos)}</b> ${marcasDoSetup(i)}</td>
            <td data-valor="${escapar(i.tipo_principal || "")}"><span class="legenda-cor ${cor(i.tipo_principal)}" aria-hidden="true"></span>${escapar(i.tipo_principal || "-")}</td>
            <td class="numero" data-valor="${i.trechos}">${formatarNumero(i.trechos)}</td>
            <td class="numero" data-valor="${i.tipos}">${formatarNumero(i.tipos)}</td>
            <td class="numero" data-valor="${i.maior_trecho.minutos}" title="${escapar(i.maior_trecho.tipo || "")}">${duracao(i.maior_trecho.minutos)}</td>
            <td>${escapar(i.turno || "-")}</td><td>${escapar(i.faca || "-")}</td><td>${escapar(i.cliente || "-")}</td></tr>`;
        });
    }
    const nome = codigos ? "códigos" : "blocos";
    const avisos = [];
    if (l.total > l.itens.length) avisos.push(`Mostrando os ${formatarNumero(l.itens.length)} ${nome} mais recentes de ${formatarNumero(l.total)}. Use os filtros para afunilar.`);
    const q = d.qualidade;
    if (q.minutos_sem_op > 0) avisos.push(`${duracao(q.minutos_sem_op)} de setup foram lançados com a máquina sem OP: contam no tempo total, mas não formam bloco.`);
    if (q.trechos_suspeitos > 0) avisos.push(`${q.trechos_suspeitos === 1 ? "1 código passou" : `${formatarNumero(q.trechos_suspeitos)} códigos passaram`} de ${duracao(q.limite_suspeito)} (marcados como "longo demais?"): entram na conta, mas vale conferir no sistema de produção.`);
    if (q.sem_fim || q.duracao_invalida) avisos.push(`${formatarNumero(q.sem_fim + q.duracao_invalida)} códigos ficaram fora por estarem em andamento ou com fim antes do início.`);
    const segmentos = htmlSegmentosPainel("lista", [["trocas", "Blocos de Setup"], ["trechos", "Códigos"]], p.lista);
    return htmlVisual("lista", `${codigos ? "Códigos de setup lançados" : "Blocos de Setup"} <span class="contagem-titulo">${formatarNumero(l.total)}</span>`,
        codigos
            ? "Cada código de setup lançado no sistema de produção (tipo, início e fim), do mais recente para o mais antigo. Clique no título de uma coluna para ordenar; o funil filtra, como no Excel."
            : "Cada Bloco de Setup (todo o setup de uma OP numa máquina), do mais recente para o mais antigo. \"Raio-X\" mostra o bloco código por código. Clique no título de uma coluna para ordenar; o funil filtra, como no Excel.",
        `${htmlTabelaExpansivel(colunas, linhas, "Nenhum setup com estes filtros.", SETUP_LISTA_VISIVEIS, `setup-${nome}`)}
        ${avisos.length ? `<p class="grafico-dica texto-suave">${avisos.map(escapar).join(" ")}</p>` : ""}`,
        { classe: "visual-largo visual-lista-ops", origem: "producao", controles: segmentos, dados: dadosDoVisualSetup });
}

/* --------------------------------- Montagem --------------------------------- */

/** Todos os visuais. "d" é a resposta de /api/analise/setup; "p" são os parâmetros da tela. */
function htmlSetupVisuais(d, p) {
    setupDesenhado = { d: d.indisponivel ? null : d, p };
    if (d.indisponivel) {
        return `<section class="cartao secao setup-indisponivel" role="status">
            <h2>Os tempos de setup não estão disponíveis agora</h2>
            <p>A leitura dos códigos de setup do sistema de produção falhou na última atualização; o resto do sistema continua normal. Para tentar de novo, clique em "Atualizar", no rodapé.</p>
            <p class="texto-suave">Motivo: ${escapar(d.indisponivel)}</p>
        </section>`;
    }
    const cor = coresDosTipos(d);
    return `${htmlVereditoSetup(d, p, cor)}
        ${htmlVisual("kpis", "Indicadores", "", htmlKpisSetup(d, p), { classe: "visual-kpis", dados: dadosDoVisualSetup })}
        <div class="grade-visuais">
            ${htmlParetoSetup(d, p, cor)}
            ${htmlTiposSetup(d, p, cor)}
            ${htmlRankingSetup(d, p)}
            ${htmlDistribuicaoSetup(d)}
            ${htmlMapaSetup(d, p)}
            ${htmlTendenciaSetup(d, p, cor)}
            ${htmlVisualHorasDoDia(d.horas, { classe: "setup", rotulo: "setup", dados: dadosDoVisualSetup })}
            ${p.bloco_op && p.bloco_maquina ? htmlRaioXBloco(d, p, cor) : ""}
            ${htmlListaSetup(d, p, cor)}
        </div>`;
}

/** Cabeçalho e linhas de cada visual, para a tabela ("Ver como tabela") e o CSV. Tempos em minutos. */
function dadosDoVisualSetup(id) {
    const { d, p } = setupDesenhado;
    if (!d) return { cabecalho: [], linhas: [] };
    const num = (v, casas = 1) => (v === null || v === undefined ? "" : numeroBr(v, casas));
    if (id === "kpis") {
        const a = d.kpis.atual, b = d.kpis.anterior;
        // [rótulo, chave, é tempo em minutos]: tempo sai em h:mm (tempoMinutos), nunca decimal.
        const itens = [["Tempo de setup", "minutos", true], ["Códigos lançados", "trechos"], ["Tipos diferentes", "tipos"],
            ["Blocos de Setup", "trocas"], ["Média por bloco", "media_troca", true], ["OPs", "ops"],
            ["Máquinas", "maquinas"], ["Dias com setup", "dias_com_setup"], ["Média por dia", "media_dia", true], ["Sem OP", "minutos_sem_op", true],
            ["Fora do turno", "minutos_fora_turno", true]];
        const v = (k, campo, tempo) => (!k ? "" : tempo ? tempoMinutos(k[campo]) : num(k[campo]));
        const linhas = itens.map(([r, k, tempo]) => [r, v(a, k, tempo), v(b, k, tempo)]);
        linhas.push(["Tipo que mais consome", a.tipo_principal ? a.tipo_principal.nome : "", b && b.tipo_principal ? b.tipo_principal.nome : ""]);
        linhas.push(["Maior média por bloco", a.maquina_maior_media ? a.maquina_maior_media.nome : "", b && b.maquina_maior_media ? b.maquina_maior_media.nome : ""]);
        return { arquivo: "setup-indicadores", cabecalho: ["Indicador", "Período", "Período anterior"], linhas };
    }
    if (id === "pareto" || id === "tipos") {
        return { arquivo: "setup-por-tipo", cabecalho: ["Tipo", "Códigos", "Tempo", "% do tempo", "% acumulado", "Tempo por código", "Maior código", "Blocos", "Máquinas"],
            linhas: d.pareto.itens.map((t) => [t.nome, t.trechos, tempoMinutos(t.minutos), num(t.pct), num(t.acumulado), tempoMinutos(t.media_trecho), tempoMinutos(t.maior_trecho), t.trocas, t.maquinas]) };
    }
    if (id === "horas") return dadosDasHorasDoDia(d.horas);
    if (id === "tendencia") {
        const t = d.tendencia;
        return { arquivo: `setup-por-${t.agrupar}`, cabecalho: ["Início", "Fim", "Tempo", "Blocos", "Média por bloco", ...t.tipos],
            linhas: t.pontos.map((x) => [dataBr(x.inicio), dataBr(x.fim), tempoMinutos(x.minutos), x.trocas, tempoMinutos(x.media_troca), ...t.tipos.map((m) => tempoMinutos(x.partes[m] || 0))]) };
    }
    if (id === "matriz") {
        const m = d.matriz;
        return { arquivo: `setup-tipo-x-${m.dimensao}`, cabecalho: ["Tipo \\ " + m.dimensao + " (tempo)", ...m.colunas],
            linhas: m.linhas.map((tipo, i) => [tipo, ...m.celulas[i].map((c) => (c ? tempoMinutos(c.minutos) : ""))]) };
    }
    if (id === "ranking") {
        const dim = DIMENSOES_PERDAS[p.ranking_dimensao];
        return { arquivo: `setup-por-${dim.plural}`, cabecalho: [dim.singular, "Blocos", "Média por bloco", "Total", "Tipo principal", "% do tipo"],
            linhas: d.ranking.itens.map((i) => [i.nome, i.trocas, tempoMinutos(i.media), tempoMinutos(i.total),
                i.tipo_principal ? i.tipo_principal.nome : "", i.tipo_principal ? num(i.tipo_principal.pct) : ""]) };
    }
    if (id === "distribuicao") {
        return { arquivo: "setup-duracao-dos-blocos", cabecalho: ["Faixa", "Blocos", "% dos blocos", "Duração"],
            linhas: d.distribuicao.faixas.map((f) => [f.rotulo, f.trocas, num(f.pct), tempoMinutos(f.minutos)]) };
    }
    if (id === "bloco") {
        const b = d.bloco;
        if (!b) return { cabecalho: [], linhas: [] };
        return { arquivo: `setup-bloco-op-${b.op}-${b.maquina}`, cabecalho: ["#", "Início", "Fim", "Tipo", "Detalhe", "Turno", "Operador", "Duração", "Fora do turno", "Perda lançada"],
            linhas: b.linha.map((x, i) => [i + 1, dataHoraCurta(x.inicio), dataHoraCurta(x.fim), x.tipo || "", x.detalhe || "", x.turno || "",
                x.operador || "", tempoMinutos(x.minutos), x.fora_turno ? "sim" : "", x.perda === null || x.perda === undefined ? "" : x.perda]) };
    }
    if (id === "lista") {
        if (p.lista === "trechos") {
            return { arquivo: "setup-codigos", cabecalho: ["Início", "Fim", "OP", "Máquina", "Faca", "Cliente", "Tipo", "Detalhe", "Turno", "Operador", "Duração", "Fora do turno", "Longo demais"],
                linhas: d.trechos.itens.map((i) => [dataHoraCurta(i.inicio), dataHoraCurta(i.fim), i.op || "", i.maquina || "", i.faca || "", i.cliente || "",
                    i.tipo || "", i.detalhe || "", i.turno || "", i.operador || "", tempoMinutos(i.minutos), i.fora_turno ? "sim" : "", i.suspeito ? "sim" : ""]) };
        }
        return { arquivo: "setup-blocos", cabecalho: ["Início", "Fim", "OP", "Máquina", "Faca", "Cliente", "Produto", "Turno", "Operador", "Códigos", "Tipos",
            "Tipo que mais consumiu", "Maior código", "Tipo do maior código", "Duração", "Fora do turno"],
            linhas: d.trocas.itens.map((i) => [dataHoraCurta(i.inicio), dataHoraCurta(i.fim), i.op || "", i.maquina || "", i.faca || "", i.cliente || "",
                i.produto || "", i.turno || "", i.operador || "", i.trechos, i.tipos, i.tipo_principal || "", tempoMinutos(i.maior_trecho.minutos),
                i.maior_trecho.tipo || "", tempoMinutos(i.minutos), i.fora_turno ? "sim" : ""]) };
    }
    return { cabecalho: [], linhas: [] };
}
