/*
 * views_performance.js - tela "Performance": as máquinas produziram na velocidade que o Produção planejou?
 *
 * Usa o motor de telas de análise do app.js (TELAS_ANALISE): filtros e visuais na URL
 * (#/performance?periodo=30d&setor=OFFSET...), filtro cruzado por clique (Ctrl+clique soma) e o menu "⋯" de cada
 * visual. Aqui só se monta o HTML; a resposta vem de /api/analise/performance.
 *
 * Regra dos números (backend/services/performance.py; design em docs/superpowers/specs/2026-10-16-performance-design.md):
 * por OP × máquina, horas padrão = peças boas ÷ velocidade planejada do Produção (RunSpeed). Performance = Σ horas padrão
 * ÷ Σ horas em produção; saldo = Σ horas padrão − Σ horas em produção. Somar horas (e não peças por hora) é o que
 * deixa comparar impressora (folhas) com máquina de colagem (cartuchos). O que não é confiável fica fora da conta, com o motivo.
 */

const PERFORMANCE_PADRAO = {
    planta: "", periodo: "30d", periodo_de: "", periodo_ate: "",
    op: "", faca: "", maquina: "", maquina_excluir: "", setor: "", turma: "", cliente: "", produto: "", turno: "", status: "",
    tendencia_agrupar: "auto", ranking_dimensao: "maquina", ranking_medida: "performance", ranking_ordem: "pior", ranking_limite: "",
};
const PERFORMANCE_FILTROS = ["planta", "periodo", "periodo_de", "periodo_ate", "op", "faca", "maquina", "maquina_excluir", "setor", "turma",
    "cliente", "produto", "turno", "status"];
// Sem operador: as peças e as horas do Produção vêm com operadores diferentes (performance.DIMENSOES).
const CAMPOS_PERFORMANCE = ["maquina", "setor", "faca", "cliente", "produto", "op", "turno", "turma"];

const MEDIDAS_PERFORMANCE = {
    performance: { rotulo: "performance", formato: (v) => pctPerformance(v) },
    saldo: { rotulo: "saldo de horas", formato: (v) => saldoHoras(v) },
};
const DIMENSOES_PERFORMANCE = {
    maquina: { singular: "máquina", plural: "máquinas" }, setor: { singular: "setor", plural: "setores" },
    turma: { singular: "turma", plural: "turmas" }, turno: { singular: "turno", plural: "turnos" },
    faca: { singular: "faca", plural: "facas" },
    cliente: { singular: "cliente", plural: "clientes" }, produto: { singular: "produto", plural: "produtos" },
    op: { singular: "OP", plural: "OPs" },
};
const PERFORMANCE_LISTA_VISIVEIS = 15;
const SERIE_HORAS = "Horas em produção";

/** Último resultado desenhado (para "Exportar" e "Ver como tabela"). */
let performanceDesenhado = { d: null, p: null };

function pctPerformance(v) {
    return v === null || v === undefined ? "-" : `${numeroBr(v, 1)}%`;
}

function horasPerformance(h) {
    return horasMinutos(h);
}

/** +12,3 h (ganhou) / −4,0 h (perdeu). */
function saldoHoras(h) {
    if (h === null || h === undefined) return "-";
    const minutos = Math.round(h * 60);
    return `${minutos > 0 ? "+" : minutos < 0 ? "−" : ""}${horasMinutos(Math.abs(minutos) / 60)}`;
}

function velocidadePerformance(v) {
    return v === null || v === undefined ? "-" : `${formatarNumero(v)}/h`;
}

/** O fator usado na velocidade planejada, em texto (1,1 = o do BI Dash Operação). */
function textoFatorPerformance(regras) {
    return regras.fator === 1.1
        ? "A velocidade planejada é o RunSpeed do Produção × 1,1: fator definido pela diretoria (o mesmo do BI Dash Operação), editável em Configurações."
        : regras.fator === 1
        ? "A velocidade planejada é o RunSpeed do Produção, sem ajuste. O BI Dash Operação multiplica o RunSpeed por 1,1: lá o mesmo resultado aparece 10% menor."
        : regras.fator === 1.1
        ? "A velocidade planejada é o RunSpeed do Produção × 1,1, como no BI Dash Operação: o mesmo % nos dois."
        : `A velocidade planejada é o RunSpeed do Produção × ${numeroBr(regras.fator, 2)}.`;
}

/* --------------------------------- Tela --------------------------------- */

function htmlPerformance(p, opcoes) {
    return `<div class="tela tela-perdas tela-performance">
        <header class="perdas-topo">
            <h1>Performance</h1>
            <a class="botao botao-contorno botao-pequeno performance-como" href="#/performance/conta">Como é feita a conta</a>
        </header>
        <section class="painel" aria-label="Performance">
            ${htmlPainelFiltros(p, opcoes, CAMPOS_PERFORMANCE)}
            <div id="painel-visuais"><div class="esqueleto esqueleto-tabela"></div></div>
        </section>
    </div>`;
}

/* --------------------------------- Veredito --------------------------------- */

function htmlVereditoPerformance(d, p) {
    const a = d.kpis.atual;
    if (!a.horas) {
        return `<section class="cartao veredito" aria-label="Resumo">
            <p class="veredito-frase">Nenhuma hora em produção com estes filtros.</p>
            <p class="texto-suave">Amplie o período ou tire algum filtro.${d.desde ? ` Os trechos de produção do Produção foram lidos a partir de ${dataBr(d.desde)}.` : ""}</p></section>`;
    }
    const perde = d.principal && d.principal.perde, ganha = d.principal && d.principal.ganha;
    let frase;
    if (perde && (!ganha || Math.abs(perde.saldo) >= Math.abs(ganha.saldo))) {
        frase = `${perde.nome} é a máquina que mais perdeu tempo: ${saldoHoras(perde.saldo)} (performance ${pctPerformance(perde.performance)} em ${horasPerformance(perde.horas)} de produção).`;
    } else if (ganha) {
        frase = `${ganha.nome} é a máquina que mais ganhou tempo: ${saldoHoras(ganha.saldo)} (performance ${pctPerformance(ganha.performance)} em ${horasPerformance(ganha.horas)} de produção).`;
    } else {
        frase = `As máquinas produziram ${pctPerformance(a.performance)} do que a velocidade planejada previa.`;
    }
    const apoio = [];
    if (d.desde && d.periodo.inicio && d.periodo.inicio < d.desde) apoio.push(`Os trechos de produção do Produção foram lidos a partir de ${dataBr(d.desde)}: antes disso não há horas para comparar.`);
    if (a.fora.horas) apoio.push(`${horasPerformance(a.fora.horas)} ficaram fora da conta por dado não confiável (veja "Fora da conta").`);
    const tiradas = listaDoFiltro(p.maquina_excluir);
    if (tiradas.length) apoio.unshift(`Análise sem ${tiradas.length === 1 ? tiradas[0] : `${tiradas.slice(0, -1).join(", ")} e ${tiradas[tiradas.length - 1]}`}: a conta é só das outras máquinas.`);
    apoio.push(textoFatorPerformance(d.regras));
    const todas = (opcoesPerformanceCache && opcoesPerformanceCache.maquinas_na_analise) || [];
    return `<section class="cartao veredito" aria-label="Resumo da performance">
        <p class="veredito-frase">${escapar(frase)}</p>
        <p class="veredito-apoio">${escapar(apoio.join(" "))}</p>
        <div class="veredito-rodape"><div class="veredito-legenda"></div>${htmlSeletorNaAnalise(p, todas, { campo: "maquina", excluir: "maquina_excluir", singular: "máquina", titulo: "Máquinas na análise" })}</div>
    </section>`;
}

/* --------------------------------- Indicadores --------------------------------- */

function htmlKpisPerformance(d) {
    const a = d.kpis.atual, b = d.kpis.anterior || {};
    const vel = a.velocidade ? `real ${velocidadePerformance(a.velocidade.real)} × planejada ${velocidadePerformance(a.velocidade.planejada)}` : "";
    return `<div class="kpis-painel kpis-perdas" aria-label="Indicadores">
        ${grafKpi({ rotulo: `Performance ${logoMini("producao")}`, valor: a.performance, anterior: b.performance, formato: "pct", avaliar: "taxa",
            observacao: vel || `em ${contagem(a.maquinas, "máquina", "máquinas")} e ${contagem(a.pares, "OP × máquina", "OPs × máquina")}`,
            ajuda: `Quanto as máquinas produziram comparado com a velocidade planejada no Produção (RunSpeed), nas horas em produção: horas que a velocidade planejada levaria para fazer as peças boas ÷ horas em produção. 100% = na velocidade planejada. ${textoFatorPerformance(d.regras)}` })}
        ${grafKpi({ rotulo: "Saldo de horas", valor: a.saldo, anterior: b.saldo, formato: "horas", semRelativa: true,
            observacao: a.saldo > 0 ? "ganhas" : a.saldo < 0 ? "perdidas" : "",
            ajuda: "Horas que a velocidade planejada levaria para fazer as peças boas, menos as horas em produção. Positivo = as máquinas foram mais rápidas que o planejado (ganharam tempo); negativo = mais lentas (perderam)." })}
        ${grafKpi({ rotulo: `Horas em produção ${logoMini("producao")}`, valor: a.horas, anterior: b.horas, formato: "horas", neutro: true,
            observacao: `em ${contagem(a.dias, "dia", "dias")}`,
            ajuda: "Soma dos códigos de status de produção lançados no Produção (classificação Produção), só dos pares OP × máquina na conta." })}
        ${grafKpi({ rotulo: `Peças boas ${logoMini("producao")}`, valor: a.boas, anterior: b.boas, neutro: true,
            ajuda: `${AJUDA_NUMEROS.pecasBoas} Só dos pares OP × máquina na conta. Somam folhas e cartuchos: compare a performance, não as peças, entre setores.` })}
        ${grafKpi({ rotulo: "Fora da conta", valor: a.fora.horas || 0, anterior: b.fora ? b.fora.horas || 0 : null, formato: "horas", menorMelhor: true,
            observacao: a.fora.pares ? `${contagem(a.fora.pares, "OP × máquina", "OPs × máquina")}; ${pctPerformance(a.pct_horas_na_conta)} das horas na conta` : "nada",
            ajuda: "Horas de pares OP × máquina com dado não confiável (sem velocidade, trecho absurdo, cadastro em outra unidade, acima do máximo, peças sem horas). Ficam fora para não distorcer a performance; o quadro \"Fora da conta\" diz por quê." })}
    </div>${htmlPremissaPerformance(a.performance, d.regras)}`;
}

/**
 * A premissa da conta, visível (R4 da evolução estratégica): o fator sobre o RunSpeed muda o resultado na mesma
 * proporção, então a linha mostra o fator, de onde ele vem e quanto daria sem ele. Performance = Σ boas ÷ (RunSpeed ×
 * fator) ÷ Σ horas: com fator 1,0 o resultado é o atual × fator.
 */
function htmlPremissaPerformance(performance, regras) {
    const fator = regras && regras.fator;
    if (!fator) return "";
    const sem = performance === null || performance === undefined || fator === 1 ? "" : ` Com fator 1,0, a mesma produção daria ${pctPerformance(performance * fator)}.`;
    return `<p class="premissa-linha">${htmlNatureza("premissa", "Muda o resultado na mesma proporção do fator.")}
        Velocidade planejada = RunSpeed do Produção × <b>${numeroBr(fator, 2)}</b>${fator === 1.1 ? " (fator definido pela diretoria)" : ""}.${sem}
        Não é o mesmo número do fator Performance da tela OEE (lá, o Standard da planilha).</p>`;
}

/* --------------------------------- Ranking --------------------------------- */

function htmlRankingPerformance(d, p) {
    const dim = DIMENSOES_PERFORMANCE[p.ranking_dimensao];
    const medida = MEDIDAS_PERFORMANCE[p.ranking_medida];
    const selecionar = (param, lista, atual) => `<select data-painel-param="${param}" aria-label="${param}">${lista.map(([v, r]) =>
        `<option value="${v}" ${v === atual ? "selected" : ""}>${r}</option>`).join("")}</select>`;
    const frase = `<div class="frase-consulta">Mostrar
        ${selecionar("ranking_dimensao", Object.entries(DIMENSOES_PERFORMANCE).map(([k, v]) => [k, v.plural]), p.ranking_dimensao)}
        ${selecionar("ranking_ordem", [["pior", p.ranking_medida === "saldo" ? "que mais perdem tempo" : "mais lentas"], ["melhor", p.ranking_medida === "saldo" ? "que mais ganham tempo" : "mais rápidas"]], p.ranking_ordem)}
        por ${selecionar("ranking_medida", Object.entries(MEDIDAS_PERFORMANCE).map(([k, v]) => [k, v.rotulo]), p.ranking_medida)}</div>`;
    const itens = d.ranking.itens.map((i) => {
        return {
            nome: i.nome, detalhe: i.detalhe || "",
            valor: p.ranking_medida === "saldo" ? i.saldo : i.performance, texto: medida.formato(i[p.ranking_medida]),
            titulo: `${i.nome}: performance ${pctPerformance(i.performance)}, saldo ${saldoHoras(i.saldo)} em ${horasPerformance(i.horas)} de produção; ${formatarNumero(i.boas)} peças boas em ${contagem(i.pares, "OP × máquina", "OPs × máquina")}`,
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
    const minimo = d.ranking.horas_minimas && (p.ranking_medida === "performance" || p.ranking_ordem === "melhor")
        ? ` Por performance, ${dim.plural} com menos de ${formatarNumero(d.ranking.horas_minimas)} h em produção não entram na ordem (são pedaços pequenos demais para comparar).` : "";
    const avisos = [];
    if (d.ranking.abaixo_do_minimo) avisos.push(`${contagem(d.ranking.abaixo_do_minimo, dim.singular, dim.plural)} com menos de ${formatarNumero(d.ranking.horas_minimas)} h em produção ${d.ranking.abaixo_do_minimo === 1 ? "ficou" : "ficaram"} fora da ordem.`);
    if (d.ranking.so_fora_total) {
        const nomes = d.ranking.so_fora.slice(0, 4).map((x) => `${x.nome}${x.motivo ? ` (${x.motivo.toLowerCase()})` : ""}`).join(", ");
        avisos.push(`Sem performance (tudo fora da conta): ${nomes}${d.ranking.so_fora_total > 4 ? ` e mais ${d.ranking.so_fora_total - 4}` : ""}.`);
    }
    return htmlVisual("ranking", "Onde se ganha e se perde tempo",
        `Escolha o que comparar e em que ordem. Embaixo do nome, o setor (máquina) ou o cliente (OP).${minimo} Clique numa barra para filtrar.`,
        `${frase}<div class="ranking-barras ${expandido ? "expandido" : ""}">${grafBarras(itens, { classe: p.ranking_medida === "saldo" ? "perda" : "producao", vazio: "Nada com estes filtros." })}</div>
        <div class="ranking-rodape">${total ? `<span class="texto-suave">Mostrando ${formatarNumero(itens.length)} de ${formatarNumero(total)}</span>` : ""}${rodape}</div>
        ${avisos.length ? `<p class="grafico-dica texto-suave">${avisos.map(escapar).join(" ")}</p>` : ""}`,
        { origem: "producao", dados: dadosDoVisualPerformance });
}

/* --------------------------------- Planejado × real por máquina --------------------------------- */

function linkContaPerformance(op, maquina) {
    return `#/performance/conta?op=${encodeURIComponent(op || "")}&maquina=${encodeURIComponent(maquina || "")}`;
}

/** Todas as máquinas do recorte, um bloco por setor (dentro do setor a unidade das peças é a mesma). */
function htmlCompmatrizoPerformance(d, p) {
    const setores = [];
    d.maquinas.itens.forEach((m) => {
        const nome = m.setor || "Sem setor";
        let g = setores.find((x) => x.nome === nome);
        if (!g) { g = { nome, itens: [] }; setores.push(g); }
        g.itens.push(m);
    });
    const blocos = setores.map((s) => {
        const horas = s.itens.reduce((t, m) => t + (m.horas || 0), 0);
        const padrao = s.itens.reduce((t, m) => t + (m.horas_padrao || 0), 0);
        const colunas = s.itens.map((m) => {
            const delta = m.performance !== null && m.performance_anterior !== null ? Math.round((m.performance - m.performance_anterior) * 10) / 10 : null;
            const anterior = m.performance_anterior === null ? "" : `; no período anterior, ${pctPerformance(m.performance_anterior)}`;
            return {
                nome: m.nome, a: m.velocidade ? m.velocidade.planejada : null, b: m.velocidade ? m.velocidade.real : null,
                vazio: m.velocidade ? "" : m.motivo_fora ? m.motivo_fora : "sem horas",
                linha2: m.performance === null ? "fora da conta" : `${pctPerformance(m.performance)}${delta === null ? "" : delta === 0 ? " =" : ` ${delta > 0 ? "▲" : "▼"}${numeroBr(Math.abs(delta), 1)}`}`,
                classeLinha2: delta === null || delta === 0 ? "" : delta > 0 ? "boa" : "ruim",
                classeB: !m.velocidade || m.velocidade.planejada === null ? "" : m.velocidade.real >= m.velocidade.planejada ? "acima" : "abaixo",
                titulo: m.velocidade
                    ? `${m.nome} (${s.nome}): planejada ${velocidadePerformance(m.velocidade.planejada)}, real ${velocidadePerformance(m.velocidade.real)} = performance ${pctPerformance(m.performance)}${anterior}. Saldo ${saldoHoras(m.saldo)} em ${horasPerformance(m.horas)} de produção.${m.pares_fora ? ` ${contagem(m.pares_fora, "OP ficou", "OPs ficaram")} fora da conta (${m.motivo_fora}).` : ""}`
                    : `${m.nome} (${s.nome}): nenhuma OP na conta${m.motivo_fora ? ` (${m.motivo_fora})` : ""}.`,
                atributos: `data-painel-filtro="maquina" data-valor="${escapar(m.nome)}"`, ativo: filtroTem(p.maquina, m.nome),
            };
        });
        const resumo = horas ? ` · performance do setor ${pctPerformance(Math.round((padrao / horas) * 1000) / 10)}` : "";
        return `<div class="pareadas-setor">
            <h4>${escapar(s.nome)} <span class="texto-suave">· ${contagem(s.itens.length, "máquina", "máquinas")}${resumo}</span></h4>
            ${grafColunasPareadas(colunas, { texto: formatarNumero, rotulo: `Velocidade planejada × real por máquina, ${s.nome}` })}
        </div>`;
    }).join("");
    const legenda = `<div class="veredito-legenda legenda-pareadas">
        <span class="legenda-item"><span class="legenda-cor pareada-a" aria-hidden="true"></span>Planejada (RunSpeed do Produção)</span>
        <span class="legenda-item"><span class="legenda-cor pareada-acima" aria-hidden="true"></span>Real, igual ou acima do planejado</span>
        <span class="legenda-item"><span class="legenda-cor pareada-abaixo" aria-hidden="true"></span>Real, abaixo do planejado</span>
        <span class="legenda-item texto-suave">Embaixo: a performance e quanto ela mudou contra o período anterior (pontos percentuais)</span></div>`;
    return htmlVisual("maquinas", "Planejado × real por máquina",
        "Peças por hora de cada máquina: a velocidade planejada no Produção (a das OPs que ela fez, pesada pelas peças) ao lado da real. Um bloco por setor, porque dentro do setor a unidade é a mesma (folhas na offset, cartuchos na máquina de colagem) e as alturas se comparam; entre setores, compare a performance. As offsets vêm primeiro: é o setor em que o cadastro de velocidade é mais certeiro. Máquina com todas as OPs fora da conta aparece com o motivo. Clique numa máquina para filtrar.",
        d.maquinas.itens.length ? `${legenda}<div class="pareadas-setores">${blocos}</div>` : '<p class="vazio">Nenhuma máquina com estes filtros.</p>',
        { classe: "visual-largo", origem: "producao", dados: dadosDoVisualPerformance });
}

/* --------------------------------- Fora da conta --------------------------------- */

function htmlForaPerformance(d) {
    const f = d.kpis.atual.fora;
    const itens = f.itens.map((m) => ({
        nome: m.rotulo, detalhe: `${contagem(m.pares, "OP × máquina", "OPs × máquina")} · ${formatarNumero(m.boas)} peças`,
        valor: m.horas, texto: horasPerformance(m.horas), titulo: `${m.rotulo}: ${m.explicacao}`,
    }));
    const r = d.regras;
    return htmlVisual("fora", "Fora da conta",
        `Pares OP × máquina com dado que não dá para confiar, deixados fora para não distorcer a performance (a lista mostra cada um, marcado). Decidido sobre todos os dados lidos: um filtro não tira nem põe ninguém. Trecho de produção com mais de ${r.trecho_max_h} h é erro de apontamento (os códigos são cortados na troca de turno); máquina cuja mediana passa de ${r.maquina_max}% tem o RunSpeed em outra unidade; acima de ${r.maxima}% é apontamento ou cadastro furado.`,
        grafBarras(itens, { classe: "neutra", vazio: "Nada ficou fora da conta com estes filtros." }),
        { origem: "producao", dados: dadosDoVisualPerformance });
}

/* --------------------------------- Tendência --------------------------------- */

function htmlTendenciaPerformance(d, p) {
    const t = { ...d.tendencia, pontos: d.tendencia.pontos.map((x) => ({ ...x, partes: { [SERIE_HORAS]: x.horas } })) };
    const noPeriodo = (ponto) => periodoPorDatas(p) && p.periodo_de === ponto.inicio && p.periodo_ate === ponto.fim;
    const grafico = grafTendencia(t, {
        cor: () => "m-cor-producao", series: [SERIE_HORAS], valor: (x) => x.horas, linhaDe: (x) => x.performance,
        textoValor: (v) => horasMinutos(v), textoLinha: (v) => `${numeroBr(v, 0)}%`,
        descrever: (x) => `${x.rotulo}: performance ${pctPerformance(x.performance)}, saldo ${saldoHoras(x.saldo)} em ${horasPerformance(x.horas)} de produção`,
        vazio: "Sem horas em produção no período escolhido.", rotulo: "Performance ao longo do tempo",
        atributosPonto: (ponto) => `data-painel-periodo data-de="${ponto.inicio}" data-ate="${ponto.fim}"`,
        ativo: noPeriodo,
    });
    const legenda = `<div class="veredito-legenda legenda-tendencia">
        <span class="legenda-item"><span class="legenda-cor m-cor-producao" aria-hidden="true"></span>${SERIE_HORAS}</span>
        <span class="legenda-item"><span class="legenda-linha" aria-hidden="true"></span>Performance (eixo da direita)</span></div>`;
    const atual = p.tendencia_agrupar === "auto" ? `Automático (${NOME_AGRUPAMENTO[t.agrupar] || t.agrupar})` : null;
    const segmentos = htmlSegmentosPainel("tendencia_agrupar", AGRUPAMENTOS.map(([v, r]) => [v, v === "auto" && atual ? atual : r]), p.tendencia_agrupar);
    return htmlVisual("tendencia", "Performance ao longo do tempo",
        `Horas em produção por ${NOME_AGRUPAMENTO[t.agrupar] || "período"} (colunas) e a performance (linha, eixo da direita). Clique numa coluna para ver só aquele período.`,
        `${grafico}${legenda}`,
        { classe: "visual-largo", origem: "producao", controles: segmentos, dados: dadosDoVisualPerformance });
}

/* --------------------------------- Lista --------------------------------- */

function htmlListaPerformance(d) {
    const l = d.lista;
    const colunas = [{ titulo: "OP" }, { titulo: "Máquina" }, { titulo: "Performance", numerica: true }, { titulo: "Saldo", numerica: true },
        { titulo: `Horas em produção ${logoMini("producao")}`, numerica: true }, { titulo: `Peças boas ${logoMini("producao")}`, numerica: true },
        { titulo: "Real", numerica: true }, { titulo: `Planejada ${logoMini("producao")}`, numerica: true }, { titulo: "Setor" },
        { titulo: "Dias" }, { titulo: "Cliente" }, { titulo: "Produto" }, { titulo: "Faca" }, { titulo: "Conta", semFiltro: true }];
    const linhas = l.itens.map((i) => `<tr${i.fora ? ' class="linha-fora"' : ""}>
        <td data-valor="${escapar(i.op || "")}">${linkOp(i.op)}</td>
        <td>${escapar(i.maquina || "-")}</td>
        <td class="numero" data-valor="${i.performance ?? ""}"><b>${pctPerformance(i.performance)}</b>${i.fora ? ` <span class="chip chip-pequeno chip-alerta" title="Fora da conta">${escapar(i.fora)}</span>` : ""}</td>
        <td class="numero" data-valor="${i.saldo ?? ""}">${i.saldo === null ? "-" : saldoHoras(i.saldo)}</td>
        <td class="numero" data-valor="${i.horas}">${horasMinutos(i.horas)}</td>
        <td class="numero" data-valor="${i.boas}">${formatarNumero(i.boas)}</td>
        <td class="numero ${i.real === null || i.planejada === null ? "" : i.real >= i.planejada ? "real-acima" : "real-abaixo"}" data-valor="${i.real ?? ""}">${i.real === null ? "-" : formatarNumero(i.real)}</td>
        <td class="numero" data-valor="${i.planejada ?? ""}">${i.planejada === null ? "-" : formatarNumero(i.planejada)}</td>
        <td>${escapar(i.setor || "-")}</td>
        <td data-valor="${escapar(i.inicio || "")}">${escapar(i.inicio === i.fim ? dataBr(i.inicio) : `${dataBr(i.inicio)} a ${dataBr(i.fim)}`)}</td>
        <td>${escapar(i.cliente || "-")}</td><td>${escapar(i.produto || "-")}</td><td>${escapar(i.faca || "-")}</td>
        <td><a href="${linkContaPerformance(i.op, i.maquina)}" title="A conta desta OP nesta máquina, passo a passo">ver a conta</a></td></tr>`);
    const avisos = [];
    if (l.total > l.itens.length) avisos.push(`Mostrando ${formatarNumero(l.itens.length)} de ${formatarNumero(l.total)} OPs × máquina. Use os filtros para afunilar.`);
    const q = d.qualidade;
    if (q.horas_sem_op > 0) avisos.push(`${horasPerformance(q.horas_sem_op)} de produção foram lançadas com a máquina sem OP: sem OP não há velocidade planejada, e elas não entram.`);
    if (q.sem_fim || q.duracao_invalida) avisos.push(`${formatarNumero(q.sem_fim + q.duracao_invalida)} códigos de produção ficaram fora por estarem em andamento ou com fim antes do início.`);
    return htmlVisual("lista", `Cada OP em cada máquina <span class="contagem-titulo">${formatarNumero(l.total)}</span>`,
        "Peças por hora (real e planejada) de cada OP em cada máquina, da que mais perdeu tempo para a que mais ganhou; as que ficaram fora da conta vêm no fim, com o motivo. Clique no título de uma coluna para ordenar.",
        `${htmlTabelaExpansivel(colunas, linhas, "Nada com estes filtros.", PERFORMANCE_LISTA_VISIVEIS, "performance-lista")}
        ${avisos.length ? `<p class="grafico-dica texto-suave">${avisos.map(escapar).join(" ")}</p>` : ""}`,
        { classe: "visual-largo visual-lista-ops", origem: "producao", dados: dadosDoVisualPerformance });
}

/* --------------------------------- Montagem --------------------------------- */

/** Todos os visuais. "d" é a resposta de /api/analise/performance; "p" são os parâmetros da tela. */
function htmlPerformanceVisuais(d, p) {
    performanceDesenhado = { d: d.indisponivel ? null : d, p };
    if (d.indisponivel) {
        return `<section class="cartao secao setup-indisponivel" role="status">
            <h2>A performance não está disponível agora</h2>
            <p>A leitura dos códigos de status do Produção falhou na última atualização; o resto do sistema continua normal. Para tentar de novo, clique em "Atualizar", no rodapé.</p>
            <p class="texto-suave">Motivo: ${escapar(d.indisponivel)}</p>
        </section>`;
    }
    return `${htmlVereditoPerformance(d, p)}
        ${htmlVisual("kpis", "Indicadores", "", htmlKpisPerformance(d), { classe: "visual-kpis", dados: dadosDoVisualPerformance })}
        <div class="grade-visuais">
            ${htmlCompmatrizoPerformance(d, p)}
            ${htmlRankingPerformance(d, p)}
            ${htmlForaPerformance(d)}
            ${htmlTendenciaPerformance(d, p)}
            ${htmlListaPerformance(d)}
        </div>`;
}

/** Cabeçalho e linhas de cada visual, para a tabela ("Ver como tabela"), o CSV e o Excel. */
function dadosDoVisualPerformance(id) {
    const { d, p } = performanceDesenhado;
    if (!d) return { cabecalho: [], linhas: [] };
    const num = (v, casas = 1) => (v === null || v === undefined ? "" : numeroBr(v, casas));
    if (id === "kpis") {
        const a = d.kpis.atual, b = d.kpis.anterior;
        // [rótulo, valor, é tempo em horas]: tempo sai em h:mm (tempoHoras), nunca decimal.
        const itens = [["Performance (%)", (k) => k.performance], ["Saldo de horas", (k) => k.saldo, true],
            ["Horas em produção", (k) => k.horas, true], ["Horas padrão", (k) => k.horas_padrao, true], ["Peças boas", (k) => k.boas],
            ["OPs × máquina na conta", (k) => k.pares], ["Máquinas", (k) => k.maquinas], ["Dias", (k) => k.dias],
            ["Fora da conta (horas)", (k) => k.fora.horas, true], ["Fora da conta (OPs × máquina)", (k) => k.fora.pares],
            ["% das horas na conta", (k) => k.pct_horas_na_conta]];
        const v = (k, f, tempo) => (!k ? "" : tempo ? tempoHoras(f(k)) : num(f(k)));
        const linhas = itens.map(([r, f, tempo]) => [r, v(a, f, tempo), v(b, f, tempo)]);
        if (a.velocidade) linhas.push(["Velocidade real (peças/h)", a.velocidade.real, ""], ["Velocidade planejada (peças/h)", a.velocidade.planejada, ""]);
        linhas.push(["Fator sobre o RunSpeed", num(d.regras.fator, 2), ""]);
        return { arquivo: "performance-indicadores", cabecalho: ["Indicador", "Período", "Período anterior"], linhas };
    }
    if (id === "ranking") {
        const dim = DIMENSOES_PERFORMANCE[p.ranking_dimensao];
        return { arquivo: `performance-por-${dim.plural}`, cabecalho: [dim.singular, "Performance (%)", "Saldo", "Horas em produção", "Horas padrão", "Peças boas", "OPs × máquina", "Detalhe", "Velocidade real (peças/h)", "Velocidade planejada (peças/h)"],
            linhas: d.ranking.itens.map((i) => [i.nome, num(i.performance), tempoHoras(i.saldo), tempoHoras(i.horas), tempoHoras(i.horas_padrao), i.boas, i.pares, i.detalhe || "",
                i.velocidade ? i.velocidade.real : "", i.velocidade ? i.velocidade.planejada ?? "" : ""]) };
    }
    if (id === "maquinas") {
        return { arquivo: "performance-planejado-x-real", cabecalho: ["Setor", "Máquina", "Velocidade planejada (peças/h)", "Velocidade real (peças/h)", "Performance (%)",
            "Performance no período anterior (%)", "Saldo", "Horas em produção", "Peças boas", "OPs × máquina na conta", "OPs × máquina fora", "Fora da conta"],
            linhas: d.maquinas.itens.map((m) => [m.setor || "", m.nome, m.velocidade ? m.velocidade.planejada ?? "" : "", m.velocidade ? m.velocidade.real : "",
                num(m.performance), num(m.performance_anterior), tempoHoras(m.saldo), tempoHoras(m.horas), m.boas ?? "", m.pares, m.pares_fora, m.motivo_fora || ""]) };
    }
    if (id === "fora") {
        return { arquivo: "performance-fora-da-conta", cabecalho: ["Motivo", "OPs × máquina", "Horas", "Peças boas", "Explicação"],
            linhas: d.kpis.atual.fora.itens.map((m) => [m.rotulo, m.pares, tempoHoras(m.horas), m.boas, m.explicacao]) };
    }
    if (id === "tendencia") {
        const t = d.tendencia;
        return { arquivo: `performance-por-${t.agrupar}`, cabecalho: ["Início", "Fim", "Performance (%)", "Saldo", "Horas em produção", "Horas padrão", "Peças boas"],
            linhas: t.pontos.map((x) => [dataBr(x.inicio), dataBr(x.fim), num(x.performance), tempoHoras(x.saldo), tempoHoras(x.horas), tempoHoras(x.horas_padrao), x.boas]) };
    }
    if (id === "lista") {
        return { arquivo: "performance-op-maquina", cabecalho: ["OP", "Máquina", "Performance (%)", "Saldo", "Horas em produção", "Peças boas",
            "Velocidade real (peças/h)", "Velocidade planejada (peças/h)", "Setor", "Primeiro dia", "Último dia", "Cliente", "Produto", "Faca", "Fora da conta"],
            linhas: d.lista.itens.map((i) => [i.op || "", i.maquina || "", num(i.performance), tempoHoras(i.saldo), tempoHoras(i.horas), i.boas,
                i.real ?? "", i.planejada ?? "", i.setor || "", dataBr(i.inicio), dataBr(i.fim), i.cliente || "", i.produto || "", i.faca || "", i.fora || ""]) };
    }
    return { cabecalho: [], linhas: [] };
}

/* --------------------------------- Página "Como é feita a conta" --------------------------------- */
/*
 * #/performance/conta?op=&maquina= : o raciocínio da Performance passo a passo, com uma OP de verdade (a escolhida em
 * "ver a conta" na lista, ou um exemplo). Pedido do usuário, 2026-10-19: "preciso saber como estão feitos os cálculos,
 * a linha de raciocínio... numa página separada, coerente e de fácil leitura". Resposta de /api/analise/performance/conta.
 */

function htmlContaPerformanceEsqueleto() {
    return `<div class="tela tela-conta-performance">
        <header class="perdas-topo">
            <a class="botao-link" href="#/performance">← Voltar para a Performance</a>
            <h1>Como é feita a conta da Performance</h1>
        </header>
        <div id="conta-performance"><div class="esqueleto esqueleto-tabela"></div></div>
    </div>`;
}

async function carregarContaPerformance() {
    const area = document.getElementById("conta-performance");
    if (!area) return;
    const { params } = lerRota();
    try {
        const c = await Api.contaPerformance(params.get("op") || "", params.get("maquina") || "");
        if (!document.getElementById("conta-performance")) return;
        area.innerHTML = htmlContaPerformance(c);
    } catch (erro) {
        if (!document.getElementById("conta-performance")) return;
        area.innerHTML = `<section class="cartao secao conta-secao" role="status"><h2>Não foi possível montar a conta</h2>
            <p>${escapar(erro.message)}</p><p><a href="#/performance/conta">Ver a conta de uma OP de exemplo</a></p></section>`;
    }
}

/** Formulário "ver a conta de outra OP": vai para a página com a OP e a máquina digitadas. */
function irParaContaPerformance(form) {
    const op = form.elements.op.value.trim(), maquina = form.elements.maquina.value.trim();
    if (op && maquina) location.hash = linkContaPerformance(op, maquina);
    return false;
}

function htmlFormulaConta(rotulo, conta, resultado) {
    return `<div class="conta-formula"><span class="conta-formula-rotulo">${rotulo}</span>
        <span class="conta-formula-conta">${conta}</span><span class="conta-formula-igual">=</span>
        <b class="conta-formula-resultado">${resultado}</b></div>`;
}

/** Tabela simples da página da conta; as últimas `numericas` colunas alinham à direita. */
function htmlTabelaConta(cabecalho, linhas, numericas = 0) {
    return `<div class="tabela-rolagem"><table class="tabela-compacta"><thead><tr>${cabecalho.map((t, i) =>
        `<th class="${i >= cabecalho.length - numericas ? "numero" : ""}">${t}</th>`).join("")}</tr></thead><tbody>${linhas.join("")}</tbody></table></div>`;
}

function htmlPassosContaPerformance(c) {
    const r = c.resultado, v = c.velocidade;
    const fmt = (x, casas = 2) => numeroBr(x, casas);
    const pecas = c.pecas.itens.map((x) => `<tr><td>${escapar(dataBr(x.dia))}</td><td>${escapar(x.turno || "-")}</td>
        <td class="numero">${formatarNumero(x.goodpieces)}</td><td class="numero">${formatarNumero(x.scrap)}</td><td class="numero"><b>${formatarNumero(x.boas)}</b></td></tr>`);
    const horas = c.horas.itens.map((x) => `<tr><td>${escapar(dataBr(x.dia))}</td><td>${escapar(dataHoraCurta(x.inicio))}</td><td>${escapar(dataHoraCurta(x.fim))}</td>
        <td>${escapar(x.codigo || "-")}</td><td>${escapar(x.turno || "-")}</td><td>${escapar(x.operador || "-")}</td><td class="numero">${horasMinutos(x.horas)}</td></tr>`);
    const valores = v.valores.map((x) => `${velocidadePerformance(x.runspeed)} em ${contagem(x.codigos, "código", "códigos")}`).join("; ");
    // Horas sempre em h e min (pedido do usuário, 2026-11-17), também aqui: a divisão continua visível ("7h30 ÷ 8h15").
    const hp = r.horas_padrao === null ? "-" : horasMinutos(r.horas_padrao);
    const hr = horasMinutos(c.horas.total);
    const ganhou = r.saldo === null ? "" : r.saldo >= 0
        ? "Saldo positivo: a máquina foi mais rápida que o planejado e ganhou esse tempo."
        : "Saldo negativo: a máquina foi mais lenta que o planejado e perdeu esse tempo.";
    return `<ol class="conta-passos">
        <li class="conta-passo"><h3>Peças boas</h3>
            <p>As peças que a máquina fez nesta OP, no sistema de produção: as contadas (GoodPieces) menos o Scrap, a mesma regra de todas as telas.</p>
            ${htmlFormulaConta("Peças boas", `${formatarNumero(c.pecas.goodpieces)} − ${formatarNumero(c.pecas.scrap)}`, formatarNumero(c.pecas.boas))}
            <details><summary>Ver por dia e turno (${contagem(c.pecas.itens.length, "linha", "linhas")})</summary>${htmlTabelaConta(["Dia", "Turno", "GoodPieces", "Scrap", "Peças boas"], pecas, 3)}</details>
            ${faqOrigem("producao", ["dbo.view_usr_consulta_eventos_PRODUCAO"], ["QtdeProduzida", "DescDet", "NumOrdem", "CodRecurso", "data"], "<code>DescDet</code> GoodPieces menos Scrap")}</li>
        <li class="conta-passo"><h3>Horas em produção</h3>
            <p>A soma dos códigos de status de produção que o operador lançou no sistema de produção para esta OP nesta máquina (fim − início de cada um).</p>
            ${htmlFormulaConta("Horas em produção", `soma de ${contagem(c.horas.codigos, "código", "códigos")}`, hr)}
            <details><summary>Ver os códigos${c.horas.codigos > c.horas.itens.length ? ` (os ${c.horas.itens.length} primeiros de ${c.horas.codigos})` : ""}</summary>${htmlTabelaConta(["Dia", "Início", "Fim", "Código", "Turno", "Operador", "Horas"], horas, 1)}</details>
            ${faqOrigem("producao", ["dbo.view_usr_consulta_eventos_PRODUCAO"], ["DescStatus", "Classificacao", "dtinicio", "dtfim"], "<code>Classificacao</code> = Produção")}</li>
        <li class="conta-passo"><h3>Velocidade planejada</h3>
            <p>Quantas peças por hora o sistema de produção planejou para esta OP nesta máquina: o <code>RunSpeed</code>, a velocidade cadastrada na ordem (<code>TBLWODet.StdSpeed</code>, guardada por segundo, × 3600).${v.fator === 1 ? " Usada como está, sem ajuste." : ` Multiplicada por ${numeroBr(v.fator, 2)}.`}</p>
            ${v.fator === 1 ? htmlFormulaConta("Velocidade planejada", "RunSpeed", velocidadePerformance(v.planejada))
                : htmlFormulaConta("Velocidade planejada", `${velocidadePerformance(v.runspeed)} × ${numeroBr(v.fator, 2)}`, velocidadePerformance(v.planejada))}
            <p class="texto-suave">RunSpeed que vieram nos códigos desta OP nesta máquina: ${valores ? escapar(valores) : "nenhum"}. Quando vem mais de um, vale o maior (no banco, é um só em 99,8% dos casos).</p>
            ${faqOrigem("producao", ["dbo.view_usr_consulta_eventos_PRODUCAO"], ["RunSpeed"], "o maior valor dos códigos da OP na máquina")}</li>
        <li class="conta-passo"><h3>Resultado</h3>
            <p>Quanto tempo a máquina levaria na velocidade planejada (as horas padrão), comparado com o tempo que ela levou.</p>
            ${htmlFormulaConta("Horas padrão", `${formatarNumero(c.pecas.boas)} peças ÷ ${velocidadePerformance(v.planejada)}`, hp)}
            ${htmlFormulaConta("Performance", `${hp} ÷ ${hr}`, pctPerformance(r.performance))}
            ${htmlFormulaConta("Saldo", `${hp} − ${hr}`, r.saldo === null ? "-" : saldoHoras(r.saldo))}
            <div class="conta-resultado"><p>${escapar(ganhou)} É o mesmo que comparar as velocidades: real <b>${velocidadePerformance(r.real)}</b> (${formatarNumero(c.pecas.boas)} ÷ ${hr}) ÷ planejada <b>${velocidadePerformance(v.planejada)}</b> = <b>${pctPerformance(r.performance)}</b>.</p></div></li>
    </ol>`;
}

function htmlContaPerformance(c) {
    if (c.indisponivel) {
        return `<section class="cartao conta-bloco" role="status"><h2>A performance não está disponível agora</h2>
            <p>A leitura dos códigos de status do Produção falhou na última atualização.</p><p class="texto-suave">Motivo: ${escapar(c.indisponivel)}</p></section>`;
    }
    if (c.vazio) return '<section class="cartao conta-bloco"><p>Ainda não há nenhuma OP na conta para servir de exemplo.</p></section>';
    const r = c.resultado, v = c.velocidade, m = c.maquina_inteira, q = c.qualidade || {};
    const fmt = (x, casas = 1) => numeroBr(x, casas);
    const pos = r.performance === null ? 0 : Math.min(r.performance, 150) / 150 * 100;
    const outra = `<form class="conta-outra filtros" onsubmit="return irParaContaPerformance(this)">
        <label class="campo campo-curto"><span>OP</span><input name="op" type="search" inputmode="numeric" placeholder="Ex.: 900001" aria-label="OP" value="${escapar(c.op)}"></label>
        <label class="campo"><span>Máquina</span><input name="maquina" type="search" placeholder="Ex.: Impressora 03" aria-label="Máquina" value="${escapar(c.maquina)}"></label>
        <button type="submit" class="botao botao-contorno">Ver outra OP</button></form>`;
    const fora = r.na_conta ? "" : `<div class="aviso-erro conta-fora" role="status"><b>Esta OP nesta máquina ficou fora da conta: ${escapar(r.motivo ? r.motivo.rotulo : "")}.</b>
        ${escapar(r.motivo ? r.motivo.explicacao : "")} Os números abaixo mostram por quê; eles não entram em nenhum total.</div>`;
    const maiores = m.maiores.map((x) => `<tr><td>${linkOp(x.op)}</td><td class="numero">${horasMinutos(x.horas)}</td><td class="numero">${horasMinutos(x.horas_padrao)}</td><td class="numero">${pctPerformance(x.performance)}</td></tr>`);
    maiores.push(`<tr class="conta-total"><td><b>Máquina inteira (${contagem(m.pares, "OP", "OPs")})</b></td><td class="numero"><b>${horasMinutos(m.horas)}</b></td>
        <td class="numero"><b>${horasMinutos(m.horas_padrao)}</b></td><td class="numero"><b>${pctPerformance(m.performance)}</b></td></tr>`);
    const motivos = c.regras.motivos.map((x) => `<div class="conta-mini"><b>${escapar(x.rotulo)}</b><span>${escapar(x.explicacao)}</span></div>`).join("");
    return `
        <section class="cartao conta-heroi">
            <div>
                <p class="conta-heroi-titulo">OP ${linkOp(c.op)} na ${escapar(c.maquina)}</p>
                <p class="conta-heroi-sub">${c.setor ? `${escapar(c.setor)}` : ""}${c.cliente ? ` · ${escapar(c.cliente)}` : ""} · dados lidos desde ${escapar(dataBr(c.desde))}</p>
                <p>A máquina produziu na velocidade que o sistema de produção planejou? A conta compara <b>o tempo que ela levou</b> com <b>o tempo que levaria na velocidade planejada</b>.</p>
                ${outra}
            </div>
            <div>
                <div class="conta-numero">${pctPerformance(r.performance)}<small>performance${r.saldo === null ? "" : ` · saldo ${saldoHoras(r.saldo)}`}</small></div>
                <div class="conta-barra" aria-hidden="true"><span style="width:${pos.toFixed(1)}%"></span><i style="left:${(100 / 150 * 100).toFixed(1)}%"></i></div>
                <div class="conta-barra-legenda"><span>0%</span><span>100% = velocidade planejada</span><span>150%</span></div>
            </div>
        </section>
        ${fora ? `<div class="conta-fora-externo">${fora}</div>` : ""}
        <section class="cartao conta-bloco"><h2>A conta, passo a passo</h2>
            <p class="texto-suave">Com os lançamentos reais desta OP. Os números são os mesmos da tela Performance.</p>
            ${htmlPassosContaPerformance(c)}</section>
        <section class="cartao conta-bloco"><h2>Como as OPs se somam</h2>
            <p>Uma máquina faz várias OPs. A performance dela <b>não é a média das porcentagens</b> (uma OP de 10 minutos pesaria igual a uma de 10 horas): somam-se as horas padrão e as horas em produção de todas as OPs e divide-se uma soma pela outra. Assim cada OP pesa o tempo que ocupou a máquina.</p>
            ${htmlTabelaConta(["OP (as 5 com mais horas)", "Horas em produção", "Horas padrão", "Performance"], maiores, 3)}
            <p class="texto-suave">A ${escapar(c.maquina)} em todos os dados lidos: ${horasMinutos(m.horas_padrao)} padrão ÷ ${horasMinutos(m.horas)} em produção = ${pctPerformance(m.performance)}; saldo ${saldoHoras(m.saldo)}.</p>
            <p>Entre máquinas e setores vale a mesma soma, porque <b>horas valem para qualquer máquina</b>. Peças por hora não se somam entre máquinas diferentes: a impressora conta folhas e a máquina de colagem conta cartuchos. Por isso as velocidades (peças/h) só aparecem para uma máquina por vez, e o gráfico "Planejado × real por máquina" separa os setores.</p></section>
        <section class="cartao conta-bloco"><h2>O que fica fora da conta</h2>
            <p>Uma OP numa máquina sai <b>inteira</b> da conta quando o dado não é confiável. Isso é decidido com todos os dados lidos (um filtro não tira nem põe ninguém), e tudo o que fica fora aparece na tela, com o motivo.</p>
            <div class="conta-grade">${motivos}</div>
            <p class="texto-suave">Nos dados lidos agora: ${formatarNumero(q.pares_na_conta || 0)} de ${formatarNumero(q.pares || 0)} OPs × máquina na conta.${q.horas_sem_op ? ` ${horasPerformance(q.horas_sem_op)} de produção foram lançadas sem OP e não entram (sem OP não há velocidade planejada).` : ""}</p></section>
        <section class="cartao conta-bloco"><h2>Diferenças para o BI Dash Operação</h2>
            <p>A base é a mesma do BI. Numa OP numa máquina o número é o mesmo "Índice Perf. Pla. vs Prod." do BI (com o mesmo fator): conferido nos dados do próprio BI de agosto e setembro de 2026, <b>96,15% das OPs × máquina dão exatamente o mesmo índice</b>; as diferenças são todas das guilhotinas. O que muda, de propósito:</p>
            <div class="tabela-rolagem"><table class="tabela-compacta"><thead><tr><th>Ponto</th><th>BI</th><th>OPTracker</th><th>Por quê</th></tr></thead><tbody>
                <tr><td><b>Totais</b> (mês, turma, setor, fábrica)</td><td>A média do maior RunSpeed de cada OP dividindo as peças por hora de todas as máquinas juntas</td><td>Soma das horas padrão ÷ soma das horas em produção</td><td>O BI mistura folhas e cartuchos: em set/2026 mostrava a fábrica a 51,5%, quando a conta por horas dá 82,5% (com o fator do BI)</td></tr>
                <tr><td><b>Velocidade planejada</b></td><td>RunSpeed × 1,1</td><td>RunSpeed${v.fator === 1 ? ", sem ajuste" : ` × ${numeroBr(v.fator, 2)}`}</td><td>${v.fator === 1.1 ? "Igual ao BI (decisão de 27/10/2026): o mesmo % nos dois. A origem do 1,1 não foi registrada" : `Com o fator ${numeroBr(v.fator, 2)}, o mesmo resultado aparece ${numeroBr(Math.abs(v.fator / 1.1 - 1) * 100, 1)}% ${v.fator < 1.1 ? "menor" : "maior"} no BI`}</td></tr>
                <tr><td><b>Horas em produção</b></td><td>Só o código PRODUCAO, num campo de hora do dia</td><td>Todos os códigos de classificação Produção, fim − início</td><td>As guilhotinas lançam a produção com outros códigos (o BI chegava a mostrar 2.127 vezes o planejado), e o campo de hora do dia perde o que passa de 24 h</td></tr>
                <tr><td><b>Peças boas</b></td><td>GoodPieces (o Scrap é apagado antes da conta)</td><td>GoodPieces − Scrap</td><td>A mesma regra do resto do sistema (diferença de ~0,6%)</td></tr>
                <tr><td><b>Máquinas fora</b></td><td>15 máquinas tiradas pelo nome</td><td>As regras de "fora da conta", pelos dados</td><td>A lista do BI tirava também máquinas normais (Máquina 04, Máquina 37)</td></tr>
            </tbody></table></div></section>
        <section class="cartao conta-bloco"><h2>Quanto confiar, setor por setor</h2>
            <p>A performance é tão boa quanto a velocidade cadastrada no sistema de produção para cada máquina.</p>
            <div class="conta-grade">
                <div class="conta-mini"><b>Offsets</b><span>O cadastro de velocidade é o mais certeiro, pela experiência da produção. Por isso elas vêm primeiro no gráfico.</span></div>
                <div class="conta-mini"><b>Demais máquinas</b><span>Use com mais cuidado e desconfie de números muito acima de 100%: costumam ser velocidade cadastrada baixa demais.</span></div>
            </div>
            <p><b>Como conferir no sistema de produção:</b> abra a OP na máquina, some as peças boas e o tempo em produção, e divida as peças pela velocidade padrão da ordem. O resultado são as horas padrão; divididas pelo tempo em produção, dão a performance desta página.</p></section>`;
}
