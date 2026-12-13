/*
 * views_perdas.js - tela "Perdas": análise de perdas por motivo.
 *
 * Usa o mesmo motor do painel do início (app.js, TELAS_ANALISE): filtros e visuais na URL
 * (#/perdas?periodo=30d&motivo=SETUP...), filtro cruzado por clique (Ctrl+clique soma) e o menu "⋯"
 * de cada visual. Aqui só se monta o HTML; a resposta vem de /api/analise/perdas.
 *
 * Regra dos números (backend/services/perdas.py): a perda é a soma dos motivos lançados no sistema de produção (SETUP,
 * VIRANDO...), como no sistema de produção; o Scrap sem motivo não é perda (só desconta das peças boas).
 */

const PERDAS_PADRAO = {
    planta: "", periodo: "30d", periodo_de: "", periodo_ate: "",
    op: "", faca: "", maquina: "", setor: "", motivo: "", motivo_excluir: "", cliente: "", produto: "", turno: "", operador: "", status: "",
    turma: "", material: "", lote: "",   // vêm do Início ("Analisar perdas"): sem campo aqui, aparecem como chips
    pareto_medida: "perda", tendencia_agrupar: "auto", matriz_dimensao: "maquina",
    ranking_dimensao: "maquina", ranking_medida: "perda", ranking_ordem: "pior", ranking_limite: "", comparar: "",
};
const PERDAS_FILTROS = ["planta", "periodo", "periodo_de", "periodo_ate", "op", "faca", "maquina", "setor", "motivo", "motivo_excluir", "cliente", "produto", "turno", "operador", "status",
    "turma", "material", "lote"];
const CAMPOS_PERDAS = ["maquina", "setor", "faca", "cliente", "produto", "op", "turno", "operador"];

const SEM_MOTIVO = "Sem motivo informado";
/** Motivos com cor própria; os demais ficam cinza ("outros"). */
const CORES_MOTIVO = 5;

const DIMENSOES_PERDAS = {
    maquina: { singular: "máquina", plural: "máquinas" }, faca: { singular: "faca", plural: "facas" },
    op: { singular: "OP", plural: "OPs" }, cliente: { singular: "cliente", plural: "clientes" },
    produto: { singular: "produto", plural: "produtos" }, turno: { singular: "turno", plural: "turnos" },
    operador: { singular: "operador", plural: "operadores" },
};
const MEDIDAS_PERDAS = {
    perda: { rotulo: "peças perdidas", formato: (v) => formatarNumero(v) },
    perda_pct: { rotulo: "perda %", formato: (v) => pct2(v) },
};
const DIMENSOES_MAPA = [["maquina", "Máquina"], ["faca", "Faca"], ["turno", "Turno"], ["operador", "Operador"], ["cliente", "Cliente"]];
const AGRUPAMENTOS = [["auto", "Automático"], ["dia", "Dia"], ["semana", "Semana"], ["mes", "Mês"]];
const NOME_AGRUPAMENTO = { dia: "dia", semana: "semana", mes: "mês" };

/** Lançamentos visíveis antes de "Mostrar todos". */
const LANCAMENTOS_VISIVEIS = 15;

/** Perda % com duas casas (perdas costumam ser pequenas: 0,35%). */
function pct2(valor) {
    return valor === null || valor === undefined ? "-" : `${numeroBr(valor, 2)}%`;
}

/** Último resultado desenhado (para "Exportar" e "Ver como tabela"). */
let perdasDesenhadas = { d: null, p: null };

/**
 * Cor de cada motivo, igual em todos os visuais: os 5 que mais perderam ganham uma cor; o resto é
 * cinza; "Sem motivo informado" tem a sua (é falta de informação, não um motivo). A ordem é a geral
 * (de /api/analise/perdas/opcoes), para o motivo manter a cor ao filtrar ou tirar outros da análise.
 */
function coresDosMotivos(d, geral = (typeof opcoesPerdasCache !== "undefined" && opcoesPerdasCache && opcoesPerdasCache.motivos) || null) {
    const base = geral && geral.length ? geral : [...d.pareto.itens].sort((a, b) => b.perda - a.perda);
    const ordem = base.map((m) => m.nome).filter((m) => m !== SEM_MOTIVO);
    const mapa = {};
    ordem.forEach((m, i) => { mapa[m] = i < CORES_MOTIVO ? `m-cor-${i + 1}` : "m-cor-outros"; });
    mapa[SEM_MOTIVO] = "m-cor-sem";
    mapa["Outros motivos"] = "m-cor-outros";
    return (motivo) => mapa[motivo] || "m-cor-outros";
}

/* --------------------------------- Tela --------------------------------- */

/** Esqueleto da tela (os visuais chegam depois, em #painel-visuais). */
function htmlPerdas(p, opcoes) {
    return `<div class="tela tela-perdas">
        <header class="perdas-topo">
            <h1>Perdas</h1>
            ${htmlAbasPerdas("motivos", p)}
        </header>
        <section class="painel" aria-label="Análise de perdas">
            ${htmlPainelFiltros(p, opcoes, CAMPOS_PERDAS)}
            <div id="painel-visuais"><div class="esqueleto esqueleto-tabela"></div></div>
        </section>
    </div>`;
}

/* --------------------------------- Veredito --------------------------------- */

/**
 * A resposta em uma frase (o motivo que mais pesa) + a perda inteira numa faixa, repartida por motivo.
 * Números do recorte (perda %, variação, máquina) ficam só nos indicadores, logo abaixo.
 */
function htmlVeredito(d, p, cor) {
    const a = d.kpis.atual;
    const itens = [...d.pareto.itens].sort((x, y) => y.perda - x.perda);
    const seletor = htmlSeletorMotivos(p);
    if (!a.perda || !itens.length) {
        return `<section class="cartao veredito" aria-label="Resumo">
            <p class="veredito-frase">Nenhuma perda registrada no sistema de produção com estes filtros.</p>
            <p class="texto-suave">Amplie o período ou tire algum filtro.</p><div class="veredito-rodape">${seletor}</div></section>`;
    }
    const principal = itens.find((m) => m.nome !== SEM_MOTIVO) || itens[0];
    const so = listaDoFiltro(p.motivo);
    let frase;
    if (so.length === 1) {
        frase = d.compmatrizo && d.compmatrizo.etapa
            ? `${principal.nome} custou ${formatarNumero(principal.perda)} ${d.compmatrizo.unidade ? nomeDaUnidade(d.compmatrizo.unidade) : "peças"} em ${d.compmatrizo.etapa}.`
            : `${principal.nome} custou ${formatarNumero(a.perda)} peças${a.perda_pct === null ? "" : `, ${pct2(a.perda_pct)} da produção`}.`;
    } else if (principal.pct >= 99.95) {
        frase = `Toda a perda ${d.compmatrizo && d.compmatrizo.etapa ? `de ${d.compmatrizo.etapa}` : "deste recorte"} vem de ${principal.nome}: ${formatarNumero(principal.perda)} ${d.compmatrizo && d.compmatrizo.unidade ? nomeDaUnidade(d.compmatrizo.unidade) : "peças"}.`;
    } else {
        const naEtapa = d.compmatrizo && d.compmatrizo.etapa ? ` em ${d.compmatrizo.etapa}` : "";
        frase = `${principal.nome} responde por ${formatarPercentual(principal.pct)} da perda${naEtapa}: ${formatarNumero(principal.perda)} de ${formatarNumero(d.pareto.total)} ${d.compmatrizo && d.compmatrizo.unidade ? nomeDaUnidade(d.compmatrizo.unidade) : "peças"}.`;
    }
    const complementos = [];
    const tirados = listaDoFiltro(p.motivo_excluir);
    if (tirados.length) {
        const nomes = tirados.length === 1 ? tirados[0] : `${tirados.slice(0, -1).join(", ")} e ${tirados[tirados.length - 1]}`;
        complementos.push(`Análise sem ${nomes}: as porcentagens são da perda que sobrou.`);
    }
    const partes = itens.map((m) => ({
        nome: m.nome, pct: m.pct || 0, cor: cor(m.nome), ativo: filtroTem(p.motivo, m.nome),
        titulo: `${m.nome}: ${formatarNumero(m.perda)} peças (${formatarPercentual(m.pct)} da perda)`,
        atributos: `data-painel-filtro="motivo" data-valor="${escapar(m.nome)}"`,
    }));
    // Legenda curta (os 5 maiores); escolher quais motivos entram é no seletor ao lado.
    const legenda = itens.slice(0, 5).map((m) => `<button type="button" class="legenda-item ${filtroTem(p.motivo, m.nome) ? "ativo" : ""}" data-painel-filtro="motivo" data-valor="${escapar(m.nome)}" title="Ver só ${escapar(m.nome)}">
            <span class="legenda-cor ${cor(m.nome)}" aria-hidden="true"></span>${escapar(m.nome)} <b>${formatarPercentual(m.pct)}</b></button>`).join("");
    const resto = itens.length > 5 ? `<span class="texto-suave">+ ${itens.length - 5} ${itens.length - 5 === 1 ? "motivo" : "motivos"}</span>` : "";
    return `<section class="cartao veredito" aria-label="Resumo da perda">
        <p class="veredito-frase">${escapar(frase)}</p>
        ${complementos.length ? `<p class="veredito-apoio">${escapar(complementos.join(" "))}</p>` : ""}
        ${grafComposicao(partes)}
        <div class="veredito-rodape"><div class="veredito-legenda">${legenda}${resto}</div>${seletor}</div>
    </section>`;
}

/**
 * "Motivos na análise": lista com caixas de marcar (como o filtro do Excel). Marcado = entra.
 * Aplicar grava os desmarcados em motivo_excluir (app.js, data-motivos-aplicar).
 */
function htmlSeletorMotivos(p) {
    const todos = (typeof opcoesPerdasCache !== "undefined" && opcoesPerdasCache && opcoesPerdasCache.motivos) || [];
    return htmlSeletorNaAnalise(p, todos, { campo: "motivo", excluir: "motivo_excluir", singular: "motivo", titulo: "Motivos na análise" });
}

/**
 * Seletor "X na análise" (motivos de perda, tipos de setup): caixas de marcar; os desmarcados vão para
 * o parâmetro "excluir" e "campo" (só estes) é limpo ao aplicar (app.js, data-motivos-aplicar).
 */
function htmlSeletorNaAnalise(p, todos, { campo, excluir, singular, titulo }) {
    if (!todos.length) return "";
    const so = listaDoFiltro(p[campo]), fora = listaDoFiltro(p[excluir]);
    const entra = (m) => (!so.length || so.includes(m)) && !fora.includes(m);
    const marcados = todos.filter((m) => entra(m.nome)).length;
    const resumo = marcados === todos.length ? `Todos (${todos.length})` : `${marcados} de ${todos.length}`;
    return `<details class="seletor-motivos" data-campo="${campo}" data-excluir="${excluir}" data-singular="${escapar(singular)}">
        <summary>${escapar(titulo)}: <b>${resumo}</b></summary>
        <div class="seletor-motivos-painel">
            <input type="search" data-motivos-busca placeholder="Buscar ${escapar(singular)}..." aria-label="Buscar ${escapar(singular)}">
            <div class="seletor-motivos-atalhos"><button type="button" class="botao-link" data-motivos-marcar="1">Todos</button><button type="button" class="botao-link" data-motivos-marcar="0">Nenhum</button></div>
            <div class="seletor-motivos-lista">${todos.map((m) => `<label data-texto="${escapar(`${m.nome} ${m.grupo || ""}`.toLowerCase())}">
                <input type="checkbox" value="${escapar(m.nome)}" ${entra(m.nome) ? "checked" : ""}> <span>${escapar(m.nome)}${m.grupo ? ` <small class="texto-suave">${escapar(m.grupo)}</small>` : ""}</span></label>`).join("")}</div>
            <button type="button" class="botao botao-pequeno" data-motivos-aplicar>Aplicar</button>
        </div>
    </details>`;
}

/* --------------------------------- Indicadores --------------------------------- */

/** Indicador com texto (motivo, máquina), clicável para filtrar. */
function kpiTexto({ rotulo, item, campo, p, ajuda }) {
    if (!item) return `<div class="cartao kpi kpi-painel"><div class="rotulo">${rotulo}${htmlAjuda(ajuda)}</div><div class="valor">-</div></div>`;
    const ativo = filtroTem(p[campo], item.nome);
    return `<div class="cartao kpi kpi-painel kpi-texto kpi-clicavel ${ativo ? "ativo" : ""}" data-painel-filtro="${campo}" data-valor="${escapar(item.nome)}" role="button" tabindex="0">
        <div class="rotulo">${rotulo}${htmlAjuda(ajuda)}</div>
        <div class="valor" title="${escapar(item.nome)}">${escapar(item.nome)}</div>
        <div class="kpi-observacao">${formatarNumero(item.perda)} peças · ${formatarPercentual(item.pct)} da perda</div>
    </div>`;
}

function htmlKpisPerdas(d, p) {
    const a = d.kpis.atual, b = d.kpis.anterior || {};
    // Com mais de uma etapa, a perda e a perda % "da fábrica" misturam etapas: viram a tabela Por etapa (R1).
    const misturado = variasEtapas(a.por_etapa);
    return `<div class="kpis-painel kpis-perdas" aria-label="Indicadores">
        ${misturado ? "" : `${grafKpi({ rotulo: `Perda ${logoMini("producao")}`, valor: a.perda, anterior: b.perda, menorMelhor: true, classe: "tem-perda",
            ajuda: `${AJUDA_NUMEROS.perda} Com motivos escolhidos ou tirados da análise, só a perda dos que ficaram.` })}
        ${grafKpi({ rotulo: "Perda % da produção", valor: a.perda_pct, anterior: b.perda_pct, formato: "pct2", menorMelhor: true, avaliar: "taxa",
            observacao: `de ${formatarNumero(a.producao)} produzidas`,
            ajuda: "Perda ÷ produzida (peças boas + perda) do mesmo recorte. O filtro de motivo não muda a produção. A seta só fica verde ou vermelha porque a perda % é uma taxa: compara o mesmo tipo de coisa entre os períodos." })}`}
        ${grafKpi({ rotulo: "OPs com perda", valor: a.ops_com_perda, anterior: b.ops_com_perda, menorMelhor: true,
            observacao: `de ${formatarNumero(a.ops)} OPs no recorte`, ajuda: "OPs com alguma perda registrada no recorte." })}
        ${misturado ? "" : grafKpi({ rotulo: "Perda média por dia", valor: a.media_dia, anterior: b.media_dia, menorMelhor: true,
            observacao: `${formatarNumero(a.dias_com_perda)} ${a.dias_com_perda === 1 ? "dia" : "dias"} com perda`,
            ajuda: "Peças perdidas ÷ dias que tiveram alguma perda no recorte." })}
        ${misturado ? "" : kpiTexto({ rotulo: "Máquina que mais perdeu", item: a.maquina_principal, campo: "maquina", p, ajuda: "A máquina com mais peças perdidas. Clique para filtrar." })}
        ${misturado ? htmlPorEtapa(a.por_etapa, { titulo: "Perda por etapa", anteriores: b.por_etapa }) : ""}
    </div>${p.motivo || p.motivo_excluir || misturado ? "" : htmlSucataPerdas(a.perda, d.qualidade.fora_da_perda, d.qualidade.mala)}`;
}

/**
 * Quanto do que foi descartado o sistema consegue explicar (R8 da evolução estratégica): a perda (lançada com motivo)
 * × o Scrap sem motivo (no sistema de produção não é perda, só desconta das peças boas). Visível, não numa nota do Pareto.
 */
function htmlSucataPerdas(perda, semMotivo, mala) {
    const total = (perda || 0) + (semMotivo || 0);
    if (!total) return "";
    const pctCom = (perda / total) * 100;
    return `<div class="sucata-barra" aria-label="Descarte com e sem motivo">
        <div class="sucata-texto"><b>${formatarPercentual(pctCom)}</b> do descarte tem motivo lançado
            ${htmlAjuda("Descarte = perda (as linhas de motivo do sistema de produção) + Scrap lançado sem motivo. Só a parte com motivo é perda, como no sistema de produção; a sem motivo só desconta das peças boas e não aparece no Pareto. Quanto maior a parte sem motivo, menos o Pareto explica.")}</div>
        <div class="sucata-trilho" role="img" aria-label="${formatarNumero(perda)} com motivo, ${formatarNumero(semMotivo)} sem motivo">
            <span class="sucata-com" style="width:${pctCom.toFixed(2)}%"></span><span class="sucata-sem" style="width:${(100 - pctCom).toFixed(2)}%"></span></div>
        <div class="sucata-legenda"><span><i class="sucata-com"></i>Com motivo (perda): ${formatarNumero(perda)}</span>
            <span><i class="sucata-sem"></i>Scrap sem motivo: ${formatarNumero(semMotivo || 0)}</span>
            ${mala ? `<span title="Folha separada passando pela máquina: não é perda e não entra em nenhuma %">Mala (fora da conta): ${formatarNumero(mala)}</span>` : ""}</div>
    </div>`;
}

/* --------------------------------- Pareto --------------------------------- */

function htmlParetoPerdas(d, p, cor) {
    const porOps = p.pareto_medida === "ops";
    const itens = d.pareto.itens.map((m) => ({
        nome: m.nome, valor: porOps ? m.ops : m.perda, acumulado: m.acumulado, cor: cor(m.nome),
        ativo: filtroTem(p.motivo, m.nome),
        atributos: `data-painel-filtro="motivo" data-valor="${escapar(m.nome)}"`,
        titulo: `${m.nome}: ${formatarNumero(m.perda)} peças (${formatarPercentual(m.pct)} da perda; ${pct2(m.pct_producao)} da produção) em ${formatarNumero(m.ops)} OPs e ${formatarNumero(m.maquinas)} máquinas`,
    }));
    const grafico = grafPareto(itens, { acumulado: !porOps });
    const notas = [];
    if (d.pareto.itens.length > 15) notas.push(`O gráfico mostra os 15 maiores de ${d.pareto.itens.length} motivos; "Ver como tabela" traz todos.`);
    const principais = d.pareto.itens.filter((m) => m.acumulado <= 80.05).length;
    if (!porOps && principais && d.pareto.itens.length > 2) notas.unshift(`${principais === 1 ? "1 motivo concentra" : `${principais} motivos concentram`} ${formatarPercentual(d.pareto.itens[principais - 1].acumulado)} da perda.`);
    return htmlVisual("pareto", "Perda por motivo (Pareto)",
        "Cada motivo registrado no sistema de produção, do maior para o menor. A linha é o acumulado: onde ela cruza os 80% estão os poucos motivos que explicam quase toda a perda. Clique numa coluna para filtrar.",
        `${grafico}${notas.length ? `<p class="grafico-dica texto-suave">${notas.map(escapar).join(" ")}</p>` : ""}`,
        { classe: "visual-largo", origem: "producao", dados: dadosDoVisualPerdas,
            controles: htmlSegmentosPainel("pareto_medida", [["perda", "Peças"], ["ops", "OPs afetadas"]], p.pareto_medida) });
}

/* --------------------------------- Tendência --------------------------------- */

function htmlTendenciaPerdas(d, p, cor) {
    const t = d.tendencia;
    const noPeriodo = (ponto) => periodoPorDatas(p) && p.periodo_de === ponto.inicio && p.periodo_ate === ponto.fim;
    const grafico = grafTendencia(t, {
        cor,
        atributosPonto: (ponto) => `data-painel-periodo data-de="${ponto.inicio}" data-ate="${ponto.fim}"`,
        ativo: noPeriodo,
    });
    const legenda = t.motivos.length ? `<div class="veredito-legenda legenda-tendencia">${t.motivos.map((m) =>
        `<span class="legenda-item"><span class="legenda-cor ${cor(m)}" aria-hidden="true"></span>${escapar(m)}</span>`).join("")}
        <span class="legenda-item"><span class="legenda-linha" aria-hidden="true"></span>Perda % da produção</span></div>` : "";
    const atual = p.tendencia_agrupar === "auto" ? `Automático (${NOME_AGRUPAMENTO[t.agrupar] || t.agrupar})` : null;
    const segmentos = htmlSegmentosPainel("tendencia_agrupar", AGRUPAMENTOS.map(([v, r]) => [v, v === "auto" && atual ? atual : r]), p.tendencia_agrupar);
    return htmlVisual("tendencia", "Perda ao longo do tempo",
        `Peças perdidas por ${NOME_AGRUPAMENTO[t.agrupar] || "período"}, empilhadas pelos ${CORES_MOTIVO} maiores motivos (o resto em "Outros motivos"). A linha é a perda % da produção (eixo da direita). Clique numa coluna para ver só aquele período.`,
        `${grafico}${legenda}`,
        { classe: "visual-largo", origem: "producao", controles: segmentos, dados: dadosDoVisualPerdas });
}

/* --------------------------------- Mapa de calor --------------------------------- */

function htmlMapaPerdas(d, p) {
    const m = d.matriz;
    const nome = (DIMENSOES_MAPA.find(([v]) => v === m.dimensao) || [, "Coluna"])[1];
    const grafico = grafMatriz(m, {
        valor: (c) => c.perda, texto: (c) => formatarNumero(c.perda),
        titulo: (motivo, coluna, c) => `${motivo} × ${coluna}: ${formatarNumero(c.perda)} peças (${formatarPercentual(c.pct)} da perda)`,
        atributosCelula: (motivo, coluna) => `data-painel-par data-campo-a="motivo" data-valor-a="${escapar(motivo)}" data-campo-b="${m.dimensao}" data-valor-b="${escapar(coluna)}"`,
        vazio: "Sem perdas com estes filtros.",
    });
    return htmlVisual("matriz", `Motivo × ${nome.toLowerCase()}`,
        `Peças perdidas em cada combinação (os maiores motivos nas linhas e ${nome === "Máquina" ? "as máquinas" : `os itens de ${nome.toLowerCase()}`} que mais perderam nas colunas). Quanto mais forte a cor, mais perda. Clique numa célula para filtrar pelos dois.`,
        grafico, { classe: "visual-largo", origem: "producao", dados: dadosDoVisualPerdas,
            controles: htmlSegmentosPainel("matriz_dimensao", DIMENSOES_MAPA, p.matriz_dimensao) });
}

/* --------------------------------- Ranking --------------------------------- */

function htmlRankingPerdas(d, p) {
    const dim = DIMENSOES_PERDAS[p.ranking_dimensao];
    const medida = MEDIDAS_PERDAS[p.ranking_medida];
    // Por operador, só a perda lançada: as peças boas vêm com outro operador, então não há produção nem perda % dele.
    const semProducao = p.ranking_dimensao === "operador";
    const selecionar = (param, lista, atual) => `<select data-painel-param="${param}" aria-label="${param}">${lista.map(([v, r]) =>
        `<option value="${v}" ${v === atual ? "selected" : ""}>${r}</option>`).join("")}</select>`;
    const frase = `<div class="frase-consulta">Mostrar as
        ${selecionar("ranking_ordem", [["pior", "piores"], ["melhor", "melhores"]], p.ranking_ordem)}
        ${selecionar("ranking_dimensao", Object.entries(DIMENSOES_PERDAS).map(([k, v]) => [k, v.plural]), p.ranking_dimensao)}
        por ${selecionar("ranking_medida", Object.entries(MEDIDAS_PERDAS)
            .filter(([k]) => !(semProducao && k === "perda_pct")).map(([k, v]) => [k, v.rotulo]), p.ranking_medida)}</div>`;
    const itens = d.ranking.itens.map((i) => {
        const motivo = i.motivo_principal ? `${i.motivo_principal.nome} · ${formatarPercentual(i.motivo_principal.pct)} da perda` : "sem perda";
        return {
            nome: i.nome, detalhe: [i.detalhe, motivo].filter(Boolean).join(" — "),
            valor: p.ranking_medida === "perda" ? i.perda : i.perda_pct, texto: medida.formato(p.ranking_medida === "perda" ? i.perda : i.perda_pct),
            titulo: semProducao ? `${i.nome}: ${formatarNumero(i.perda)} peças perdidas lançadas em ${formatarNumero(i.ops)} OPs`
                : `${i.nome}: ${formatarNumero(i.perda)} peças perdidas de ${formatarNumero(i.producao)} produzidas (${pct2(i.perda_pct)}) em ${formatarNumero(i.ops)} OPs com perda`,
            atributos: `data-painel-filtro="${p.ranking_dimensao}" data-valor="${escapar(i.nome)}"`,
            ativo: filtroTem(p[p.ranking_dimensao], i.nome),
            evidencia: htmlOpsEnvolvidas(i.ops_envolvidas, (v) => `${formatarNumero(v)} peças perdidas`),
        };
    });
    const total = d.ranking.total || 0;
    const expandido = Boolean(p.ranking_limite);
    const rodape = expandido
        ? '<button type="button" class="botao-link" data-painel-param="ranking_limite" data-valor="">Ver menos</button>'
        : total > itens.length
            ? `<button type="button" class="botao-link" data-painel-param="ranking_limite" data-valor="${RANKING_EXPANDIDO}">Ver mais (${formatarNumero(Math.min(total, Number(RANKING_EXPANDIDO)))} ${dim.plural})</button>`
            : "";
    const minimo = semProducao ? " Por operador, só as peças perdidas que ele lançou: as peças boas vêm lançadas por outro operador no sistema de produção."
        : p.ranking_medida === "perda_pct" || p.ranking_ordem === "melhor"
        ? ` Na perda % e nos "melhores", só entra quem produziu pelo menos ${formatarNumero(d.ranking_producao_minima)} peças.` : "";
    return htmlVisual("ranking", "Onde a perda acontece",
        `Escolha o que comparar e a medida. Embaixo de cada nome, o motivo que mais pesou nele.${minimo} Clique numa barra para filtrar a tela.`,
        `${frase}<div class="ranking-barras ${expandido ? "expandido" : ""}">${grafBarras(itens, { classe: "perda" })}</div>
        <div class="ranking-rodape">${total ? `<span class="texto-suave">Mostrando ${formatarNumero(itens.length)} de ${formatarNumero(total)}</span>` : ""}${rodape}</div>`,
        { classe: "visual-largo", origem: "producao", dados: dadosDoVisualPerdas });
}

/* --------------------------------- Lançamentos --------------------------------- */

function htmlLancamentosPerdas(d, cor) {
    const l = d.lancamentos;
    const colunas = [{ titulo: "Data" }, { titulo: "OP" }, { titulo: "Máquina" }, { titulo: "Motivo" }, { titulo: `Peças ${logoMini("producao")}`, numerica: true },
        { titulo: "Turno" }, { titulo: "Operador" }, { titulo: "Faca" }, { titulo: "Cliente" }];
    const linhas = l.itens.map((i) => `<tr>
        <td>${escapar(i.data ? dataBr(i.data) : "-")}</td>
        <td data-valor="${escapar(i.op || "")}"><a href="#/op/${encodeURIComponent(i.op || "")}"><strong>${escapar(i.op || "-")}</strong></a></td>
        <td>${escapar(i.maquina || "-")}</td>
        <td data-valor="${escapar(i.motivo)}"><span class="legenda-cor ${cor(i.motivo)}" aria-hidden="true"></span>${escapar(i.motivo)}</td>
        <td class="numero" data-valor="${i.perda}">${formatarNumero(i.perda)}</td>
        <td>${escapar(i.turno || "-")}</td><td>${escapar(i.operador || "-")}</td><td>${escapar(i.faca || "-")}</td><td>${escapar(i.cliente || "-")}</td></tr>`);
    const aviso = l.total > l.itens.length
        ? `<p class="grafico-dica texto-suave">Mostrando os ${formatarNumero(l.itens.length)} lançamentos mais recentes de ${formatarNumero(l.total)}. Use os filtros para afunilar.</p>` : "";
    return htmlVisual("lancamentos", `Lançamentos de perda <span class="contagem-titulo">${formatarNumero(l.total)}</span>`,
        "Cada perda registrada no sistema de produção, já separada por motivo, da mais recente para a mais antiga. Clique no título de uma coluna para ordenar; o funil filtra, como no Excel. O número da OP abre a OP.",
        `${htmlTabelaExpansivel(colunas, linhas, "Nenhuma perda com estes filtros.", LANCAMENTOS_VISIVEIS, "perdas-lancamentos")}${aviso}`,
        { classe: "visual-largo visual-lista-ops", origem: "producao", dados: dadosDoVisualPerdas });
}

/* --------------------------------- Montagem --------------------------------- */

/** Todos os visuais. "d" é a resposta de /api/analise/perdas; "p" são os parâmetros da tela. */
function htmlPerdasVisuais(d, p) {
    perdasDesenhadas = { d, p };
    const cor = coresDosMotivos(d);
    return `${htmlCompmatrizoEtapa(d.compmatrizo)}
        ${htmlVeredito(d, p, cor)}
        ${htmlVisual("kpis", "Indicadores", "", htmlKpisPerdas(d, p), { classe: "visual-kpis", dados: dadosDoVisualPerdas })}
        <div class="grade-visuais">
            ${htmlParetoPerdas(d, p, cor)}
            ${htmlRankingPerdas(d, p)}
            ${htmlMapaPerdas(d, p)}
            ${htmlTendenciaPerdas(d, p, cor)}
            ${htmlRecorrencia(d.recorrencia, p, { campo: "motivo", texto: (v) => `${formatarNumero(v)} peças`, cor: "cor-perda", dados: dadosDoVisualPerdas })}
            ${htmlLancamentosPerdas(d, cor)}
        </div>`;
}

/** Cabeçalho e linhas de cada visual, para a tabela ("Ver como tabela") e o CSV. */
function dadosDoVisualPerdas(id) {
    const { d, p } = perdasDesenhadas;
    if (!d) return { cabecalho: [], linhas: [] };
    const pct = (v) => (v === null || v === undefined ? "" : numeroBr(v, 2));
    if (id === "kpis") {
        const a = d.kpis.atual, b = d.kpis.anterior;
        // Por etapa (R1): perda e produção nunca somadas entre etapas.
        const linhas = [["OPs no recorte", "", "", a.ops, b ? b.ops : ""], ["OPs com perda", "", "", a.ops_com_perda, b ? b.ops_com_perda : ""],
            ["Dias com perda", "", "", a.dias_com_perda, b ? b.dias_com_perda : ""]];
        (a.por_etapa || []).forEach((e) => {
            const ant = b ? (b.por_etapa || []).find((x) => x.setor === e.setor) || {} : {};
            [["Produzida", "producao"], ["Perda", "perda"], ["Perda %", "perda_pct"]].forEach(([r, k]) =>
                linhas.push([r, e.setor || "Sem setor", nomeDaUnidade(e.unidade), k === "perda_pct" ? pct(e[k]) : e[k], k === "perda_pct" ? pct(ant[k]) : ant[k] ?? ""]));
        });
        linhas.push(["Motivo principal", "", "", a.motivo_principal ? a.motivo_principal.nome : "", b && b.motivo_principal ? b.motivo_principal.nome : ""]);
        linhas.push(["Máquina que mais perdeu", "", "", a.maquina_principal ? a.maquina_principal.nome : "", b && b.maquina_principal ? b.maquina_principal.nome : ""]);
        return { arquivo: "perdas-indicadores", cabecalho: ["Indicador", "Etapa", "Unidade", "Período", "Período anterior"], linhas };
    }
    if (id === "pareto") {
        return { arquivo: "perdas-por-motivo", cabecalho: ["Motivo", "Peças", "% da perda", "% acumulado", "% da produção", "OPs", "Máquinas"],
            linhas: d.pareto.itens.map((m) => [m.nome, m.perda, numeroBr(m.pct, 1), numeroBr(m.acumulado, 1), pct(m.pct_producao), m.ops, m.maquinas]) };
    }
    if (id === "tendencia") {
        const t = d.tendencia;
        return { arquivo: `perdas-por-${t.agrupar}`, cabecalho: ["Início", "Fim", "Peças perdidas", "Produzida", "Perda %", ...t.motivos],
            linhas: t.pontos.map((x) => [dataBr(x.inicio), dataBr(x.fim), x.perda, x.producao, pct(x.perda_pct), ...t.motivos.map((m) => x.partes[m] || 0)]) };
    }
    if (id === "matriz") {
        const m = d.matriz;
        return { arquivo: `perdas-motivo-x-${m.dimensao}`, cabecalho: ["Motivo \\ " + m.dimensao + " (peças)", ...m.colunas],
            linhas: m.linhas.map((motivo, i) => [motivo, ...m.celulas[i].map((c) => (c ? c.perda : ""))]) };
    }
    if (id === "ranking") {
        const dim = DIMENSOES_PERDAS[p.ranking_dimensao];
        return { arquivo: `perdas-por-${dim.plural}`, cabecalho: [dim.singular, "Peças perdidas", "Produzida", "Perda %", "OPs com perda", "Motivo principal", "% do motivo"],
            linhas: d.ranking.itens.map((i) => [i.nome, i.perda, i.producao, pct(i.perda_pct), i.ops,
                i.motivo_principal ? i.motivo_principal.nome : "", i.motivo_principal ? numeroBr(i.motivo_principal.pct, 1) : ""]) };
    }
    if (id === "recorrencia") return dadosDaRecorrencia(d.recorrencia, "Motivo");
    if (id === "lancamentos") {
        return { arquivo: "perdas-lancamentos", cabecalho: ["Data", "OP", "Máquina", "Faca", "Cliente", "Produto", "Turno", "Operador", "Motivo", "Peças"],
            linhas: d.lancamentos.itens.map((i) => [i.data ? dataBr(i.data) : "", i.op || "", i.maquina || "", i.faca || "", i.cliente || "",
                i.produto || "", i.turno || "", i.operador || "", i.motivo, i.perda]) };
    }
    return { cabecalho: [], linhas: [] };
}
