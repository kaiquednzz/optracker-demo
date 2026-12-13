/*
 * views_paradas.js - tela "Paradas": quanto tempo as máquinas ficaram paradas, por quê, onde e quando.
 *
 * Usa o motor de telas de análise do app.js (TELAS_ANALISE): filtros e visuais na URL
 * (#/paradas?periodo=30d&maquina=Impressora 03...), filtro cruzado por clique (Ctrl+clique soma) e o menu "⋯"
 * de cada visual. Aqui só se monta o HTML; a resposta vem de /api/analise/paradas.
 *
 * Regra dos números (backend/services/paradas.py): cada parada é um código de status lançado no sistema de produção que não é
 * produção nem setup (o setup tem a tela dele), com início e fim. Por padrão, só as paradas dentro do turno:
 * "fora do turno" (máquina sem turno programado) aparece só quando escolhido no filtro "Classe".
 * Duração, minutos e horas usam as funções da tela Setup (duracao, contagem, dataHoraCurta).
 */

const PARADAS_PADRAO = {
    planta: "", periodo: "30d", periodo_de: "", periodo_ate: "",
    op: "", faca: "", maquina: "", setor: "", parada: "", parada_excluir: "", grupo: "", classe: "", cliente: "", produto: "", turno: "", operador: "", status: "",
    pareto_medida: "minutos", tendencia_agrupar: "auto", matriz_dimensao: "maquina",
    ranking_dimensao: "maquina", ranking_medida: "total", ranking_ordem: "pior", ranking_limite: "",
};
const PARADAS_FILTROS = ["planta", "periodo", "periodo_de", "periodo_ate", "op", "faca", "maquina", "setor", "parada", "parada_excluir", "grupo", "classe",
    "cliente", "produto", "turno", "operador", "status"];
const CAMPOS_PARADAS = ["maquina", "setor", "faca", "cliente", "produto", "op", "turno", "operador", "parada", "grupo", "classe"];

/** Classe da parada (Classificacao do sistema de produção). "" = as paradas dentro do turno (o padrão). */
const CLASSES_PARADA = [["", "Paradas no turno"], ["nao_planejada", "Não planejadas"], ["planejada", "Planejadas"],
    ["fora_turno", "Fora do turno"], ["todas", "Tudo (com fora do turno)"]];
const NOME_CLASSE = { nao_planejada: "Não planejada", planejada: "Planejada", fora_turno: "Fora do turno", outra: "Sem classificação" };

const MEDIDAS_PARADAS = {
    total: { rotulo: "tempo total", formato: (v) => duracao(v) },
    paradas: { rotulo: "nº de paradas", formato: (v) => formatarNumero(v) },
    media: { rotulo: "média por parada", formato: (v) => duracao(v) },
    nao_identificada: { rotulo: "tempo não identificado", formato: (v) => duracao(v) },
};
const DIMENSOES_PARADAS = { ...DIMENSOES_PERDAS, grupo: { singular: "grupo", plural: "grupos" } };
const PARADAS_LISTA_VISIVEIS = 15;

/** Último resultado desenhado (para "Exportar" e "Ver como tabela"). */
let paradasDesenhado = { d: null, p: null };

/** Cor de cada tipo de parada, igual em todos os visuais (pela ordem geral, para não mudar ao filtrar). */
function coresDasParadas(d) {
    const geral = (typeof opcoesParadasCache !== "undefined" && opcoesParadasCache && opcoesParadasCache.paradas) || [];
    const base = geral.length ? geral : [...((d.pareto && d.pareto.itens) || [])].sort((a, b) => b.minutos - a.minutos);
    const mapa = {};
    base.map((t) => t.nome).forEach((t, i) => { mapa[t] = i < CORES_MOTIVO ? `m-cor-${i + 1}` : "m-cor-outros"; });
    mapa["Outros tipos"] = "m-cor-outros";
    return (tipo) => mapa[tipo] || "m-cor-outros";
}

/* --------------------------------- Tela --------------------------------- */

function htmlParadas(p, opcoes) {
    return `<div class="tela tela-perdas tela-paradas">
        <header class="perdas-topo">
            <h1>Paradas</h1>
        </header>
        <section class="painel" aria-label="Paradas">
            ${htmlPainelFiltros(p, opcoes, CAMPOS_PARADAS)}
            <div id="painel-visuais"><div class="esqueleto esqueleto-tabela"></div></div>
        </section>
    </div>`;
}

/* --------------------------------- Veredito --------------------------------- */

function htmlVereditoParadas(d, p, cor) {
    const a = d.kpis.atual;
    const itens = [...d.pareto.itens].sort((x, y) => y.minutos - x.minutos);
    const todos = (typeof opcoesParadasCache !== "undefined" && opcoesParadasCache && opcoesParadasCache.paradas) || [];
    const seletor = htmlSeletorNaAnalise(p, todos, { campo: "parada", excluir: "parada_excluir", singular: "tipo de parada", titulo: "Paradas na análise" });
    if (!a.minutos || !itens.length) {
        return `<section class="cartao veredito" aria-label="Resumo">
            <p class="veredito-frase">Nenhuma parada registrada no sistema de produção com estes filtros.</p>
            <p class="texto-suave">Amplie o período ou tire algum filtro.</p><div class="veredito-rodape">${seletor}</div></section>`;
    }
    const principal = itens[0];
    const frase = itens.length === 1 || principal.pct >= 99.95
        ? `Todo o tempo parado deste recorte é ${principal.nome}: ${duracao(principal.minutos)}.`
        : `${principal.nome} é o que mais parou as máquinas: ${formatarPercentual(principal.pct)} do tempo parado (${duracao(principal.minutos)} de ${duracao(a.minutos)}).`;
    const complementos = [];
    const tirados = listaDoFiltro(p.parada_excluir);
    if (tirados.length) complementos.push(`Análise sem ${tirados.length === 1 ? tirados[0] : `${tirados.length} tipos`}: as porcentagens são do tempo que sobrou.`);
    const partes = itens.map((t) => ({
        nome: t.nome, pct: t.pct || 0, cor: cor(t.nome), ativo: filtroTem(p.parada, t.nome),
        titulo: `${t.nome}: ${duracao(t.minutos)} (${formatarPercentual(t.pct)} do tempo parado) em ${contagem(t.paradas, "parada", "paradas")}`,
        atributos: `data-painel-filtro="parada" data-valor="${escapar(t.nome)}"`,
    }));
    const legenda = itens.slice(0, 5).map((t) => `<button type="button" class="legenda-item ${filtroTem(p.parada, t.nome) ? "ativo" : ""}" data-painel-filtro="parada" data-valor="${escapar(t.nome)}" title="Ver só ${escapar(t.nome)}">
            <span class="legenda-cor ${cor(t.nome)}" aria-hidden="true"></span>${escapar(t.nome)} <b>${formatarPercentual(t.pct)}</b></button>`).join("");
    const resto = itens.length > 5 ? `<span class="texto-suave">+ ${contagem(itens.length - 5, "tipo", "tipos")}</span>` : "";
    return `<section class="cartao veredito" aria-label="Resumo das paradas">
        <p class="veredito-frase">${escapar(frase)}</p>
        ${complementos.length ? `<p class="veredito-apoio">${escapar(complementos.join(" "))}</p>` : ""}
        ${grafComposicao(partes)}
        <div class="veredito-rodape"><div class="veredito-legenda">${legenda}${resto}</div>${seletor}</div>
    </section>`;
}

/* --------------------------------- Indicadores --------------------------------- */

function htmlKpisParadas(d, p) {
    const a = d.kpis.atual, b = d.kpis.anterior || {};
    const horas = (k) => (k && k.minutos !== undefined ? k.minutos / 60 : null);
    const ni = a.nao_identificada, niAnterior = b.nao_identificada;
    const codigoNi = (d.pareto.itens.find((t) => t.nao_identificada) || {}).nome;
    return `<div class="kpis-painel kpis-perdas" aria-label="Indicadores">
        ${grafKpi({ rotulo: `Tempo parado ${logoMini("producao")}`, valor: horas(a), anterior: b.minutos === undefined ? null : horas(b),
            formato: "horas", menorMelhor: true, classe: "tem-perda",
            observacao: `em ${contagem(a.dias, "dia", "dias")} e ${contagem(a.maquinas, "máquina", "máquinas")}`,
            ajuda: "Soma do tempo de todas as paradas lançadas no sistema de produção (não conta produção nem setup)." })}
        ${grafKpi({ rotulo: "Paradas", valor: a.paradas, anterior: b.paradas, menorMelhor: true,
            ajuda: "Quantas vezes uma máquina parou e a parada foi lançada no sistema de produção." })}
        ${grafKpi({ rotulo: "Tempo médio de cada parada", valor: a.media_parada, anterior: b.media_parada, formato: "minutos", menorMelhor: true,
            ajuda: "Tempo parado dividido pelo número de paradas." })}
        ${grafKpi({ rotulo: "Parado sem motivo", valor: ni.minutos ? ni.minutos / 60 : 0,
            anterior: niAnterior ? niAnterior.minutos / 60 : null, formato: "horas", menorMelhor: true, classe: "tem-perda",
            observacao: ni.minutos ? `${formatarPercentual(ni.pct)} do tempo parado` : "nenhuma",
            filtro: codigoNi ? { campo: "parada", valor: codigoNi, ativo: filtroTem(p.parada, codigoNi) } : null,
            ajuda: `A máquina parou e ninguém informou o motivo no sistema de produção (código ${codigoNi || "de parada não identificada"}). Clique para ver só essas paradas.` })}
    </div>`;
}

/* --------------------------------- Pareto e grupos --------------------------------- */

function htmlParetoParadas(d, p, cor) {
    const porQuantidade = p.pareto_medida === "paradas";
    const itens = d.pareto.itens.map((t) => ({
        nome: t.nome, valor: porQuantidade ? t.paradas : t.minutos, acumulado: t.acumulado, cor: cor(t.nome),
        ativo: filtroTem(p.parada, t.nome),
        atributos: `data-painel-filtro="parada" data-valor="${escapar(t.nome)}"`,
        titulo: `${t.nome} (${t.grupo}, ${NOME_CLASSE[t.classe] || ""}): ${duracao(t.minutos)} (${formatarPercentual(t.pct)} do tempo) em ${contagem(t.paradas, "parada", "paradas")} e ${contagem(t.maquinas, "máquina", "máquinas")}; ${duracao(t.media)} por parada, a maior com ${duracao(t.maior)}`,
    }));
    const grafico = grafPareto(itens, { acumulado: !porQuantidade, texto: porQuantidade ? formatarNumero : duracao });
    const notas = [];
    const principais = d.pareto.itens.filter((t) => t.acumulado <= 80.05).length;
    if (!porQuantidade && principais && d.pareto.itens.length > 2) notas.push(`${principais === 1 ? "1 tipo concentra" : `${principais} tipos concentram`} ${formatarPercentual(d.pareto.itens[principais - 1].acumulado)} do tempo parado.`);
    if (d.pareto.itens.length > 15) notas.push(`O gráfico mostra os 15 maiores de ${d.pareto.itens.length} tipos; a tabela "Cada tipo de parada" traz todos.`);
    return htmlVisual("pareto", "Tempo por tipo de parada (Pareto)",
        "Os motivos de parada, do que mais para o que menos tempo tomou. A linha mostra o total acumulado: poucos motivos costumam explicar a maior parte do tempo. Clique numa coluna para filtrar.",
        `${grafico}${notas.length ? `<p class="grafico-dica texto-suave">${notas.map(escapar).join(" ")}</p>` : ""}`,
        { classe: "visual-largo", origem: "producao", dados: dadosDoVisualParadas,
            controles: htmlSegmentosPainel("pareto_medida", [["minutos", "Tempo"], ["paradas", "Nº de paradas"]], p.pareto_medida) });
}

function htmlGruposParadas(d, p) {
    const itens = d.grupos.itens.map((g) => ({
        nome: g.nome, detalhe: g.tipo_principal ? `${g.tipo_principal.nome} · ${formatarPercentual(g.tipo_principal.pct)}` : "",
        valor: g.minutos, texto: `${duracao(g.minutos)} (${formatarPercentual(g.pct)})`,
        titulo: `${g.nome}: ${duracao(g.minutos)} em ${contagem(g.paradas, "parada", "paradas")}`,
        atributos: `data-painel-filtro="grupo" data-valor="${escapar(g.nome)}"`, ativo: filtroTem(p.grupo, g.nome),
    }));
    return htmlVisual("grupos", "Tempo por grupo",
        "Os motivos agrupados por área (operacional, manutenção, qualidade, abastecimento). Embaixo de cada nome, o motivo que mais pesou. Clique para filtrar.",
        grafBarras(itens, { classe: "perda", vazio: "Nenhuma parada com estes filtros." }),
        { origem: "producao", dados: dadosDoVisualParadas });
}

/* --------------------------------- Ranking e distribuição --------------------------------- */

function htmlRankingParadas(d, p) {
    const dim = DIMENSOES_PARADAS[p.ranking_dimensao];
    const medida = MEDIDAS_PARADAS[p.ranking_medida];
    const selecionar = (param, lista, atual) => `<select data-painel-param="${param}" aria-label="${param}">${lista.map(([v, r]) =>
        `<option value="${v}" ${v === atual ? "selected" : ""}>${r}</option>`).join("")}</select>`;
    const frase = `<div class="frase-consulta">Mostrar
        ${selecionar("ranking_dimensao", Object.entries(DIMENSOES_PARADAS).map(([k, v]) => [k, v.plural]), p.ranking_dimensao)}
        ${selecionar("ranking_ordem", [["pior", "que mais param"], ["melhor", "que menos param"]], p.ranking_ordem)}
        por ${selecionar("ranking_medida", Object.entries(MEDIDAS_PARADAS).map(([k, v]) => [k, v.rotulo]), p.ranking_medida)}</div>`;
    const itens = d.ranking.itens.map((i) => ({
        nome: i.nome, detalhe: [i.detalhe, i.tipo_principal ? `${i.tipo_principal.nome} · ${formatarPercentual(i.tipo_principal.pct)}` : ""].filter(Boolean).join(" — "),
        valor: i[p.ranking_medida], texto: medida.formato(i[p.ranking_medida]),
        titulo: `${i.nome}: ${duracao(i.total)} parado em ${contagem(i.paradas, "parada", "paradas")} (média ${duracao(i.media)}); ${duracao(i.nao_identificada)} sem motivo`,
        atributos: `data-painel-filtro="${p.ranking_dimensao}" data-valor="${escapar(i.nome)}"`,
        ativo: filtroTem(p[p.ranking_dimensao], i.nome),
        evidencia: htmlOpsEnvolvidas(i.ops_envolvidas, (v) => `${duracao(v)} parado`),
    }));
    const total = d.ranking.total || 0;
    const expandido = Boolean(p.ranking_limite);
    const rodape = expandido
        ? '<button type="button" class="botao-link" data-painel-param="ranking_limite" data-valor="">Ver menos</button>'
        : total > itens.length
            ? `<button type="button" class="botao-link" data-painel-param="ranking_limite" data-valor="${RANKING_EXPANDIDO}">Ver mais (${formatarNumero(Math.min(total, Number(RANKING_EXPANDIDO)))} ${dim.plural})</button>`
            : "";
    const minimo = p.ranking_medida === "media" || p.ranking_ordem === "melhor"
        ? ` Na média e em "que menos param", só entra quem teve pelo menos ${contagem(d.paradas_minimas, "parada", "paradas")}.` : "";
    return htmlVisual("ranking", "Onde mais se para",
        `Escolha o que comparar. Embaixo de cada nome, o motivo que mais pesou.${minimo} Clique numa barra para filtrar.`,
        `${frase}<div class="ranking-barras ${expandido ? "expandido" : ""}">${grafBarras(itens, { classe: "perda", vazio: "Nenhuma parada com estes filtros." })}</div>
        <div class="ranking-rodape">${total ? `<span class="texto-suave">Mostrando ${formatarNumero(itens.length)} de ${formatarNumero(total)}</span>` : ""}${rodape}</div>`,
        { origem: "producao", dados: dadosDoVisualParadas });
}

/* --------------------------------- Mapa e tendência --------------------------------- */

function htmlMapaParadas(d, p) {
    const m = d.matriz;
    const nome = (DIMENSOES_MAPA.find(([v]) => v === m.dimensao) || [, "Coluna"])[1];
    const grafico = grafMatriz(m, {
        valor: (c) => c.minutos, texto: (c) => duracao(c.minutos),
        titulo: (tipo, coluna, c) => `${tipo} × ${coluna}: ${duracao(c.minutos)} (${formatarPercentual(c.pct)} do tempo parado)`,
        atributosCelula: (tipo, coluna) => `data-painel-par data-campo-a="parada" data-valor-a="${escapar(tipo)}" data-campo-b="${m.dimensao}" data-valor-b="${escapar(coluna)}"`,
        vazio: "Sem paradas com estes filtros.",
    });
    return htmlVisual("matriz", `Tipo × ${nome.toLowerCase()}`,
        `Tempo parado de cada motivo (linhas) em cada ${nome.toLowerCase()} (colunas). Quanto mais forte a cor, mais tempo. Clique numa célula para filtrar.`,
        grafico, { classe: "visual-largo", origem: "producao", dados: dadosDoVisualParadas,
            controles: htmlSegmentosPainel("matriz_dimensao", DIMENSOES_MAPA, p.matriz_dimensao) });
}

function htmlTendenciaParadas(d, p, cor) {
    const t = d.tendencia;
    const noPeriodo = (ponto) => periodoPorDatas(p) && p.periodo_de === ponto.inicio && p.periodo_ate === ponto.fim;
    const grafico = grafTendencia(t, {
        cor, series: t.tipos, valor: (x) => x.minutos, linhaDe: (x) => x.media_parada,
        textoValor: duracao, textoLinha: (v) => `${numeroBr(v, 0)} min`,
        descrever: (x) => `${x.rotulo}: ${duracao(x.minutos)} parado em ${contagem(x.paradas, "parada", "paradas")}${x.media_parada === null ? "" : ` (média ${duracao(x.media_parada)} por parada)`}`,
        vazio: "Sem paradas no período escolhido.", rotulo: "Tempo parado ao longo do tempo, por tipo",
        atributosPonto: (ponto) => `data-painel-periodo data-de="${ponto.inicio}" data-ate="${ponto.fim}"`,
        ativo: noPeriodo,
    });
    const legenda = t.tipos.length ? `<div class="veredito-legenda legenda-tendencia">${t.tipos.map((x) =>
        `<span class="legenda-item"><span class="legenda-cor ${cor(x)}" aria-hidden="true"></span>${escapar(x)}</span>`).join("")}
        <span class="legenda-item"><span class="legenda-linha" aria-hidden="true"></span>Média por parada</span></div>` : "";
    const atual = p.tendencia_agrupar === "auto" ? `Automático (${NOME_AGRUPAMENTO[t.agrupar] || t.agrupar})` : null;
    const segmentos = htmlSegmentosPainel("tendencia_agrupar", AGRUPAMENTOS.map(([v, r]) => [v, v === "auto" && atual ? atual : r]), p.tendencia_agrupar);
    return htmlVisual("tendencia", "Paradas ao longo do tempo",
        `Tempo parado por ${NOME_AGRUPAMENTO[t.agrupar] || "período"}, separado pelos ${CORES_MOTIVO} motivos que mais pesam. A linha é o tempo médio de cada parada (eixo da direita). Clique numa coluna para ver só aquele período.`,
        `${grafico}${legenda}`,
        { classe: "visual-largo", origem: "producao", controles: segmentos, dados: dadosDoVisualParadas });
}

/* --------------------------------- Lista --------------------------------- */

function marcasDaParada(i) {
    const marcas = [];
    if (i.nao_identificada) marcas.push('<span class="chip chip-pequeno chip-alerta" title="A máquina parou e ninguém informou o motivo no sistema de produção">sem motivo</span>');
    if (i.classe === "fora_turno") marcas.push('<span class="chip chip-pequeno" title="Máquina sem turno programado (Tempo fora Turno no sistema de produção)">fora do turno</span>');
    if (i.suspeito) marcas.push('<span class="chip chip-pequeno chip-alerta" title="Parada muito longa: confira no sistema de produção">longa demais?</span>');
    return marcas.join(" ");
}

function htmlListaParadas(d, p, cor) {
    const l = d.lista;
    const colunas = [{ titulo: "Início" }, { titulo: "Fim" }, { titulo: "Máquina" }, { titulo: "Tipo" }, { titulo: `Duração ${logoMini("producao")}`, numerica: true },
        { titulo: "OP" }, { titulo: "Grupo" }, { titulo: "Detalhe" }, { titulo: "Turno" }, { titulo: "Operador" }];
    const linhas = l.itens.map((i) => `<tr>
        <td data-valor="${escapar(i.inicio || "")}">${escapar(dataHoraCurta(i.inicio))}</td>
        <td data-valor="${escapar(i.fim || "")}">${escapar(dataHoraCurta(i.fim))}</td>
        <td>${escapar(i.maquina || "-")}</td>
        <td data-valor="${escapar(i.tipo || "")}"><span class="legenda-cor ${cor(i.tipo)}" aria-hidden="true"></span>${escapar(i.tipo || "-")}</td>
        <td class="numero" data-valor="${i.minutos}"><b>${duracao(i.minutos)}</b> ${marcasDaParada(i)}</td>
        <td data-valor="${escapar(i.op || "")}">${linkOp(i.op)}</td>
        <td>${escapar(i.grupo || "-")}</td><td>${escapar(i.detalhe || "")}</td>
        <td>${escapar(i.turno || "-")}</td><td>${escapar(i.operador || "-")}</td></tr>`);
    const avisos = [];
    if (l.total > l.itens.length) avisos.push(`Mostrando as ${formatarNumero(l.itens.length)} paradas mais recentes de ${formatarNumero(l.total)}. Use os filtros para afunilar.`);
    const q = d.qualidade;
    if (q.minutos_sem_op > 0) avisos.push(`${duracao(q.minutos_sem_op)} de parada foram lançados com a máquina sem OP: contam no tempo da máquina.`);
    if (q.paradas_suspeitas > 0) avisos.push(`${q.paradas_suspeitas === 1 ? "1 parada passou" : `${formatarNumero(q.paradas_suspeitas)} paradas passaram`} de ${duracao(q.limite_suspeito)} (marcadas como "longa demais?"): entram na conta, mas vale conferir no sistema de produção.`);
    if (q.sem_fim || q.duracao_invalida) avisos.push(`${formatarNumero(q.sem_fim + q.duracao_invalida)} códigos ficaram fora por estarem em andamento ou com fim antes do início.`);
    return htmlVisual("lista", `Paradas lançadas <span class="contagem-titulo">${formatarNumero(l.total)}</span>`,
        "Cada parada lançada, da mais recente para a mais antiga. Clique no título de uma coluna para ordenar (pela duração, por exemplo).",
        `${htmlTabelaExpansivel(colunas, linhas, "Nenhuma parada com estes filtros.", PARADAS_LISTA_VISIVEIS, "paradas-lista")}
        ${avisos.length ? `<p class="grafico-dica texto-suave">${avisos.map(escapar).join(" ")}</p>` : ""}`,
        { classe: "visual-largo visual-lista-ops", origem: "producao", dados: dadosDoVisualParadas });
}

/* --------------------------------- Montagem --------------------------------- */

/** Todos os visuais. "d" é a resposta de /api/analise/paradas; "p" são os parâmetros da tela. */
function htmlParadasVisuais(d, p) {
    paradasDesenhado = { d: d.indisponivel ? null : d, p };
    if (d.indisponivel) {
        return `<section class="cartao secao setup-indisponivel" role="status">
            <h2>As paradas não estão disponíveis agora</h2>
            <p>A leitura dos códigos de status do sistema de produção falhou na última atualização; o resto do sistema continua normal. Para tentar de novo, clique em "Atualizar", no rodapé.</p>
            <p class="texto-suave">Motivo: ${escapar(d.indisponivel)}</p>
        </section>`;
    }
    const cor = coresDasParadas(d);
    return `${htmlVereditoParadas(d, p, cor)}
        ${htmlVisual("kpis", "Indicadores", "", htmlKpisParadas(d, p), { classe: "visual-kpis", dados: dadosDoVisualParadas })}
        <div class="grade-visuais">
            ${htmlParetoParadas(d, p, cor)}
            ${htmlRankingParadas(d, p)}
            ${htmlGruposParadas(d, p)}
            ${htmlMapaParadas(d, p)}
            ${htmlTendenciaParadas(d, p, cor)}
            ${htmlVisualHorasDoDia(d.horas, { classe: "parada", rotulo: "parada", dados: dadosDoVisualParadas })}
            ${htmlRecorrencia(d.recorrencia, p, { campo: "parada", texto: duracao, cor: "cor-parada", dados: dadosDoVisualParadas })}
            ${htmlListaParadas(d, p, cor)}
        </div>`;
}

/** Cabeçalho e linhas de cada visual, para a tabela ("Ver como tabela") e o CSV. Tempos em minutos. */
function dadosDoVisualParadas(id) {
    const { d, p } = paradasDesenhado;
    if (!d) return { cabecalho: [], linhas: [] };
    const num = (v, casas = 1) => (v === null || v === undefined ? "" : numeroBr(v, casas));
    if (id === "kpis") {
        const a = d.kpis.atual, b = d.kpis.anterior;
        // [rótulo, valor, é tempo em minutos]: tempo sai em h:mm (tempoMinutos), nunca decimal.
        const itens = [["Tempo parado", (k) => k.minutos, true], ["Paradas", (k) => k.paradas],
            ["Média por parada", (k) => k.media_parada, true],
            ["Não identificada", (k) => k.nao_identificada.minutos, true], ["Não identificada (% do tempo)", (k) => k.nao_identificada.pct],
            ["Não planejada", (k) => k.por_classe.nao_planejada, true], ["Planejada", (k) => k.por_classe.planejada, true],
            ["Fora do turno", (k) => k.por_classe.fora_turno, true], ["Máquinas", (k) => k.maquinas], ["Dias", (k) => k.dias],
            ["Média por dia", (k) => k.media_dia, true], ["Sem OP", (k) => k.minutos_sem_op, true]];
        const v = (k, f, tempo) => (!k ? "" : tempo ? tempoMinutos(f(k)) : num(f(k)));
        const linhas = itens.map(([r, f, tempo]) => [r, v(a, f, tempo), v(b, f, tempo)]);
        linhas.push(["Tipo que mais para", a.tipo_principal ? a.tipo_principal.nome : "", b && b.tipo_principal ? b.tipo_principal.nome : ""]);
        linhas.push(["Máquina mais parada", a.maquina_principal ? a.maquina_principal.nome : "", b && b.maquina_principal ? b.maquina_principal.nome : ""]);
        return { arquivo: "paradas-indicadores", cabecalho: ["Indicador", "Período", "Período anterior"], linhas };
    }
    if (id === "pareto") {
        return { arquivo: "paradas-por-tipo", cabecalho: ["Tipo", "Grupo", "Classe", "Paradas", "Duração", "% do tempo", "% acumulado", "Tempo por parada", "Maior parada", "Máquinas"],
            linhas: d.pareto.itens.map((t) => [t.nome, t.grupo, NOME_CLASSE[t.classe] || "", t.paradas, tempoMinutos(t.minutos), num(t.pct), num(t.acumulado), tempoMinutos(t.media), tempoMinutos(t.maior), t.maquinas]) };
    }
    if (id === "grupos") {
        return { arquivo: "paradas-por-grupo", cabecalho: ["Grupo", "Paradas", "Duração", "% do tempo", "Tipo principal", "% do tipo"],
            linhas: d.grupos.itens.map((g) => [g.nome, g.paradas, tempoMinutos(g.minutos), num(g.pct), g.tipo_principal ? g.tipo_principal.nome : "", g.tipo_principal ? num(g.tipo_principal.pct) : ""]) };
    }
    if (id === "tendencia") {
        const t = d.tendencia;
        return { arquivo: `paradas-por-${t.agrupar}`, cabecalho: ["Início", "Fim", "Duração", "Paradas", "Média por parada", ...t.tipos],
            linhas: t.pontos.map((x) => [dataBr(x.inicio), dataBr(x.fim), tempoMinutos(x.minutos), x.paradas, tempoMinutos(x.media_parada), ...t.tipos.map((m) => tempoMinutos(x.partes[m] || 0))]) };
    }
    if (id === "matriz") {
        const m = d.matriz;
        return { arquivo: `paradas-tipo-x-${m.dimensao}`, cabecalho: ["Tipo \\ " + m.dimensao + " (tempo)", ...m.colunas],
            linhas: m.linhas.map((tipo, i) => [tipo, ...m.celulas[i].map((c) => (c ? tempoMinutos(c.minutos) : ""))]) };
    }
    if (id === "ranking") {
        const dim = DIMENSOES_PARADAS[p.ranking_dimensao];
        return { arquivo: `paradas-por-${dim.plural}`, cabecalho: [dim.singular, "Duração", "Paradas", "Média por parada", "Não identificada", "Tipo principal", "% do tipo"],
            linhas: d.ranking.itens.map((i) => [i.nome, tempoMinutos(i.total), i.paradas, tempoMinutos(i.media), tempoMinutos(i.nao_identificada),
                i.tipo_principal ? i.tipo_principal.nome : "", i.tipo_principal ? num(i.tipo_principal.pct) : ""]) };
    }
    if (id === "recorrencia") return dadosDaRecorrencia(d.recorrencia, "Tipo de parada");
    if (id === "horas") return dadosDasHorasDoDia(d.horas);
    if (id === "lista") {
        return { arquivo: "paradas", cabecalho: ["Início", "Fim", "Máquina", "Tipo", "Grupo", "Classe", "Detalhe", "OP", "Faca", "Cliente", "Turno", "Operador", "Duração", "Sem motivo", "Longa demais"],
            linhas: d.lista.itens.map((i) => [dataHoraCurta(i.inicio), dataHoraCurta(i.fim), i.maquina || "", i.tipo || "", i.grupo || "", NOME_CLASSE[i.classe] || "",
                i.detalhe || "", i.op || "", i.faca || "", i.cliente || "", i.turno || "", i.operador || "", tempoMinutos(i.minutos), i.nao_identificada ? "sim" : "", i.suspeito ? "sim" : ""]) };
    }
    return { cabecalho: [], linhas: [] };
}
