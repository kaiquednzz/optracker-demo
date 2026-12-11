/*
 * views_oee.js - tela "OEE": as duas planilhas de OEE que iam por e-mail, calculadas pelo sistema.
 *
 * Usa o motor de telas de análise do app.js (TELAS_ANALISE): filtros e base na URL (#/oee?modelo=apontamentos&periodo=mes),
 * o menu "⋯" de cada visual e o Exportar para Excel. A resposta vem de /api/analise/oee.
 *
 * Regra dos números (backend/services/oee.py; design em docs/superpowers/specs/2026-10-21-oee-design.md): as contas de
 * cada planilha, linha a linha. OEE = Disponibilidade × Performance × Qualidade. Cada base é uma aba, com as máquinas,
 * as linhas (turma na base Produção, turno na base Apontamentos) e as metas da planilha dela.
 */

const OEE_PADRAO = { planta: "", periodo: "mes", periodo_de: "", periodo_ate: "", maquina: "", setor: "", modelo: "producao" };
// "modelo" (a aba) fica fora: Limpar filtros não troca de base.
const OEE_FILTROS = ["planta", "periodo", "periodo_de", "periodo_ate", "maquina", "setor"];
const CAMPOS_OEE = ["maquina", "setor"];
const OEE_BASES = [["producao", "Base Produção"], ["apontamentos", "Base Apontamentos"]];
const OEE_PARTES = [
    ["produtivo", "Produtivo", "oee-p-produtivo"], ["setup", "Setup", "oee-p-setup"],
    ["improdutivo", "Improdutivo", "oee-p-improdutivo"], ["ociosidade", "Ociosidade", "oee-p-ociosidade"],
    ["informativo", "Informativo", "oee-p-informativo"],
];

/** Último resultado desenhado (para "Exportar", "Ver como tabela" e a dica do gráfico). */
let oeeDesenhado = { d: null, p: null };

function pctOee(v, casas = 1) {
    return v === null || v === undefined ? "–" : `${numeroBr(v * 100, casas)}%`;
}

/** Horas em decimal (só no OEE, pedido do usuário, 2026-11-23: como nas planilhas de OEE). */
function horasDecimaisOee(h, casas = 1) {
    return h === null || h === undefined ? "–" : numeroBr(h, casas);
}

function horasOee(h) {
    return h === null || h === undefined ? "–" : `${horasDecimaisOee(h)} h`;
}

function numeroOee(v) {
    return v === null || v === undefined ? "–" : formatarNumero(Math.round(v));
}

function farolOee(farol) {
    return farol ? `oee-farol-${farol}` : "";
}

/** O farol por extenso (a cor nunca vai sozinha): bom = atingiu a meta; atenção = abaixo da meta, dentro do limite. */
const TEXTO_FAROL_OEE = { bom: "atingiu a meta", atencao: "abaixo da meta, dentro do limite", ruim: "abaixo da meta" };

function nomeDaLinhaOee(d, rotulo) {
    if (rotulo === "Sem turma") return d.linha === "turma" ? "Sem turma" : "Sem turno";
    return d.linha === "turma" ? `Turma ${rotulo}` : `${rotulo}º turno`;
}

/* --------------------------------- Tela --------------------------------- */

function htmlOee(p, opcoes) {
    return `<div class="tela tela-perdas tela-oee">
        <header class="perdas-topo oee-topo">
            <h1>OEE</h1>
            <div class="segmentos oee-bases" role="group" aria-label="Base de dados">${OEE_BASES.map(([valor, rotulo]) =>
                `<button type="button" class="segmento ${valor === p.modelo ? "ativo" : ""}" data-painel-param="modelo" data-valor="${valor}" aria-pressed="${valor === p.modelo}">${rotulo}</button>`).join("")}</div>
        </header>
        <section class="painel" aria-label="OEE">
            ${htmlPainelFiltros(p, opcoes, CAMPOS_OEE)}
            <div id="painel-visuais"><div class="esqueleto esqueleto-tabela"></div></div>
        </section>
    </div>`;
}

/* --------------------------------- Resumo --------------------------------- */

function htmlVereditoOee(d) {
    const comMeta = d.setores.filter((s) => s.total && s.total.oee !== null && s.metas.oee !== null);
    let frase;
    if (!d.setores.some((s) => s.total)) {
        frase = "Nenhuma hora apontada no período selecionado.";
    } else if (!comMeta.length) {
        frase = "Os setores selecionados não têm meta de OEE.";
    } else {
        const acima = comMeta.filter((s) => s.total.oee >= s.metas.oee).length;
        const longe = comMeta.slice().sort((a, b) => (a.total.oee - a.metas.oee) - (b.total.oee - b.metas.oee))[0];
        frase = acima === comMeta.length
            ? `Todos os ${comMeta.length} setores atingiram a meta de OEE.`
            : `${acima} de ${comMeta.length} setores atingiram a meta de OEE. Maior distância: ${longe.nome}, com ${pctOee(longe.total.oee)} (meta ${pctOee(longe.metas.oee)}).`;
    }
    return `<section class="cartao veredito" aria-label="Resumo do OEE"><p class="veredito-frase">${escapar(frase)}</p></section>`;
}

/* --------------------------------- Setores --------------------------------- */

/** A régua do tempo de carga: produtivo, setup, improdutivo, ociosidade (de onde sai a Disponibilidade). */
function htmlReguaOee(t) {
    if (!t || !t.carga) return "";
    const partes = OEE_PARTES.filter(([chave]) => t[chave] && !(chave === "ociosidade" && t.ociosidade_fora_da_carga)).map(([chave, rotulo, classe]) =>
        ({ rotulo, classe, horas: t[chave], pct: t[chave] / t.carga }));
    return `<div class="oee-regua" role="img" aria-label="${escapar(`Tempo de carga de ${horasOee(t.carga)}: ${partes.map((x) => `${x.rotulo} ${pctOee(x.pct, 0)}`).join(", ")}`)}">${partes.map((x) =>
        `<span class="${x.classe}" style="flex-grow:${Math.max(x.pct, 0.0001)}" title="${escapar(`${x.rotulo}: ${horasOee(x.horas)} (${pctOee(x.pct)} do tempo de carga)`)}"></span>`).join("")}</div>`;
}

function htmlFatorOee(rotulo, valor, meta, farol, ajuda) {
    return `<span class="oee-fator ${farolOee(farol)}" title="${escapar(`${ajuda}${meta !== null && meta !== undefined ? ` Meta: ${pctOee(meta)}.` : ""}${TEXTO_FAROL_OEE[farol] ? ` Resultado: ${TEXTO_FAROL_OEE[farol]}.` : ""}`)}">
        <small>${rotulo}</small><b>${pctOee(valor)}</b></span>`;
}

function htmlCartaoSetorOee(s, d, i) {
    const t = s.total;
    const ant = d.anterior && d.anterior.setores ? d.anterior.setores[s.nome] : null;
    const delta = t && t.oee !== null && ant && ant.oee !== null && ant.oee !== undefined ? Math.round((t.oee - ant.oee) * 1000) / 10 : null;
    const seta = delta === null || delta === 0 ? ""
        : `<span class="oee-delta ${delta > 0 ? "boa" : "ruim"}" title="Período anterior: ${pctOee(ant.oee)}">${delta > 0 ? "▲" : "▼"} ${numeroBr(Math.abs(delta), 1)} p.p.</span>`;
    const maquinas = contagem(s.maquinas.length, "máquina", "máquinas");
    const abrir = `data-oee-ir="${i}" role="button" tabindex="0" title="Ver as máquinas de ${escapar(s.nome)}"`;
    if (!t) {
        return `<article class="oee-setor" ${abrir}><header><h4>${escapar(s.nome)}</h4><span class="texto-suave">${maquinas}</span></header>
            <p class="texto-suave">Sem horas apontadas no período.</p></article>`;
    }
    const semOee = t.oee === null;
    const motivo = s.sem_performance ? "Performance não calculada: padrão de velocidade em m/min."
        : t.performance === null ? "Sem padrão de velocidade cadastrado." : "";
    return `<article class="oee-setor ${farolOee(t.farol.oee)}" ${abrir}>
        <header><h4>${escapar(s.nome)}</h4><span class="texto-suave">${maquinas}</span></header>
        <div class="oee-resultado">
            <b class="oee-valor">${semOee ? "–" : pctOee(t.oee)}</b>
            <span class="oee-meta">${semOee ? escapar(motivo) : `OEE${s.metas.oee !== null ? ` · meta ${pctOee(s.metas.oee)}` : ""}${TEXTO_FAROL_OEE[t.farol.oee] ? ` · ${TEXTO_FAROL_OEE[t.farol.oee]}` : ""}`}</span>
            ${seta}
        </div>
        <p class="oee-conta">
            ${htmlFatorOee("Disponibilidade", t.disponibilidade, s.metas.disponibilidade, t.farol.disponibilidade, "Horas produtivas ÷ tempo de carga.")}
            <span class="oee-sinal" aria-hidden="true">×</span>
            ${htmlFatorOee("Performance", t.performance, s.metas.performance, t.farol.performance, "Velocidade real ÷ velocidade padrão (Standard) da planilha de OEE. Não é o mesmo número da tela Performance, que usa a velocidade do Produção × o fator da diretoria e as horas em produção.")}
            <span class="oee-sinal" aria-hidden="true">×</span>
            ${htmlFatorOee("Qualidade", t.qualidade, s.metas.qualidade, t.farol.qualidade, d.modelo === "producao" ? "Peças boas ÷ (peças boas + Scrap)." : "1 − (acerto + virando) ÷ (produção + acerto + virando).")}
        </p>
        ${htmlReguaOee(t)}
    </article>`;
}

function htmlSetoresOee(d) {
    const legenda = `<div class="veredito-legenda oee-legenda">${OEE_PARTES.filter(([chave]) => !["informativo", "ociosidade"].includes(chave) || d.modelo === "apontamentos").map(([, rotulo, classe]) =>
        `<span class="legenda-item"><span class="legenda-cor ${classe}" aria-hidden="true"></span>${rotulo}</span>`).join("")}</div>`;
    const cores = d.modelo === "apontamentos" ? "verde = acima da meta, sem cor = entre o limite e a meta (escrito \"abaixo da meta, dentro do limite\"), vermelho = abaixo do limite"
        : "verde = na meta ou acima, vermelho = abaixo da meta";
    return htmlVisual("setores", "OEE por setor",
        `OEE = Disponibilidade × Performance × Qualidade. Cores: ${cores}. A barra divide o tempo de carga (horas tripuladas − paradas planejadas${d.modelo === "producao" ? " − ociosidade" : ""}); a parte azul é a Disponibilidade. A seta compara com o período anterior de mesma duração. Clique num setor para ver as máquinas.`,
        `<div class="oee-setores">${d.setores.map((s, i) => htmlCartaoSetorOee(s, d, i)).join("")}</div>${legenda}`,
        { classe: "visual-largo", origem: d.modelo === "producao" ? "producao" : "", dados: dadosDoVisualOee });
}

/* --------------------------------- Indicadores por máquina --------------------------------- */

/** Os grupos de colunas, na ordem da conta (Tempo → Disponibilidade → Performance → Qualidade; o OEE fica preso ao lado
 * do nome): a classe da faixa e a conta de cada um, escrita no cabeçalho. */
function gruposOee(d) {
    return {
        OEE: ["", ""],
        Tempo: ["oee-g-tempo", "horas"],
        Disponibilidade: ["oee-g-disp", "produtivas ÷ carga"],
        Performance: ["oee-g-perf", "real ÷ padrão"],
        Qualidade: ["oee-g-qual", d.modelo === "producao" ? "boas ÷ (boas + scrap)" : "1 − perdas ÷ total"],
    };
}

function colunasOee(d, paraExcel = false) {
    const apontamentos = d.modelo === "apontamentos";
    // Horas em decimal só no OEE (pedido do usuário, 2026-11-23: como nas planilhas de OEE); o setup médio fica em h:mm,
    // como as metas da planilha ("1:21").
    const hora = (h) => horasDecimaisOee(h, paraExcel ? 2 : 1);
    const minuto = (m) => (m === null || m === undefined ? "–" : horasMinutos(m / 60));
    const vazio = (v) => v === null || v === undefined;
    // Indicador: na tela, uma coluna com o real e a meta embaixo; no Excel, duas colunas (meta e real).
    const ind = (titulo, grupo, real, meta, farol, fmt = pctOee) => (paraExcel
        ? [[`${titulo} (meta)`, grupo, (n, m) => [fmt(meta(m))]], [titulo, grupo, (n) => [fmt(real(n))]]]
        : [[titulo, grupo, (n, m) => [fmt(real(n)), farolOee(n.farol && n.farol[farol]), vazio(meta(m)) ? null : fmt(meta(m))], "ind"]]);
    // [título, grupo, função (números da linha, metas, máquina ou setor) -> [texto, classe, meta], tipo]
    return [
        ...ind("OEE", "OEE", (n) => n.oee, (m) => m.oee, "oee"),
        [apontamentos ? "Fora do OEE" : "Fora de turno", "Tempo", (n) => [hora(apontamentos ? n.fora_oee : n.fora_turno)]],
        ["Tripuladas", "Tempo", (n) => [hora(n.tripuladas)]],
        [apontamentos ? "− Parada plan." : "− Parada plan. I", "Tempo", (n) => [hora(n.parada_planejada)]],
        ...(apontamentos ? [] : [["− Ociosidade", "Tempo", (n) => [hora(n.ociosidade)]]]),
        ["= Carga", "Tempo", (n) => [hora(n.carga), "oee-forte"]],
        ["Produtivas", "Disponibilidade", (n) => [hora(n.produtivo)]],
        ["Setup", "Disponibilidade", (n) => [hora(n.setup)]],
        ["Setup %", "Disponibilidade", (n) => [pctOee(n.setup_pct)]],
        ["Setups", "Disponibilidade", (n) => [n.setups ? formatarNumero(n.setups) : "–"]],
        ...ind("Setup médio", "Disponibilidade", (n) => n.setup_medio_min, (m) => m.setup_min, "setup", minuto),
        ["Improdutivo", "Disponibilidade", (n) => [hora(n.improdutivo)]],
        ["Improdutivo %", "Disponibilidade", (n) => [pctOee(n.improdutivo_pct)]],
        ...(apontamentos ? [["Ociosidade", "Disponibilidade", (n) => [hora(n.ociosidade)]]] : []),
        ...ind("Disponibilidade", "Disponibilidade", (n) => n.disponibilidade, (m) => m.disponibilidade, "disponibilidade"),
        ["Padrão", "Performance", (n, m, item) => [numeroOee(n.standard ?? item.standard)]],
        ["Previsto", "Performance", (n) => [numeroOee(n.previsto)]],
        ["Real", "Performance", (n) => [numeroOee(n.real)]],
        ["Cumprimento", "Performance", (n) => [pctOee(n.cumprimento)]],
        ...ind("Performance", "Performance", (n) => n.performance, (m) => m.performance, "performance"),
        [apontamentos ? "Produzida" : "Peças boas", "Qualidade", (n) => [numeroOee(n.producao)]],
        [apontamentos ? "Acerto + virando" : "Scrap", "Qualidade", (n) => [numeroOee(n.perdas)]],
        ...ind("Qualidade", "Qualidade", (n) => n.qualidade, (m) => m.qualidade, "qualidade"),
    ];
}

/** Uma célula: número à direita; o indicador leva a meta pequena embaixo do real. */
function htmlCelulaOee(coluna, n, metas, item) {
    const [, , f, tipo] = coluna;
    const classes = `numero ${coluna.faixa || ""}${coluna.inicio ? " oee-ini" : ""}`;
    if (!n) return `<td class="${classes} texto-suave">–</td>`;
    const [texto, classe, meta] = f(n, metas, item);
    if (tipo !== "ind") return `<td class="${classes} ${classe || ""}">${escapar(texto)}</td>`;
    return `<td class="${classes} oee-ind ${classe || ""}"><span class="oee-real">${escapar(texto)}</span>${meta === null || meta === undefined ? "" : `<small class="oee-meta-cel">meta ${escapar(meta)}</small>`}</td>`;
}

/** Uma linha: o nome e o OEE presos à esquerda, depois os grupos. */
function htmlLinhaOee(classe, nome, colunas, n, metas, item, oculta = false) {
    const [oee, ...resto] = colunas;
    return `<tr class="${classe}"${oculta ? " hidden" : ""}><th scope="row" class="oee-fixa1">${nome}</th>${htmlCelulaOee(Object.assign([...oee], { faixa: "oee-fixa2" }), n, metas, item)}${resto.map((c) => htmlCelulaOee(c, n, metas, item)).join("")}</tr>`;
}

/** Um bloco (máquina ou total do setor): a linha do total e, ao abrir, as turmas/turnos. `nome` já vem escapado. */
function htmlBlocoOee(d, colunas, nome, item, classe, chave, extra = "") {
    const pode = item.linhas.some((l) => !l.vazia);
    const abrir = pode ? `<button type="button" class="oee-abrir" data-oee-abrir aria-expanded="false" title="${d.linha === "turma" ? "Abrir as turmas" : "Abrir os turnos"}">${nome}</button>` : nome;
    return `<tbody class="oee-bloco ${classe}" data-oee-bloco="${escapar(chave)}" ${extra}>
        ${htmlLinhaOee("oee-linha-total", abrir, colunas, item.total, item.metas, item)}
        ${item.linhas.map((l) => htmlLinhaOee("oee-linha-turno", escapar(nomeDaLinhaOee(d, l.rotulo)), colunas, l.vazia ? null : l, item.metas, item, true)).join("")}
    </tbody>`;
}

function htmlTabelaOee(d) {
    const grupos = gruposOee(d);
    // Cada coluna sabe a faixa do grupo e se abre o grupo (fio mais forte à esquerda).
    const colunas = colunasOee(d).map((c, i, todas) => Object.assign([...c], { faixa: grupos[c[1]][0], inicio: i > 1 && todas[i - 1][1] !== c[1] }));
    const resto = colunas.slice(1);
    const blocos = [];
    resto.forEach((c) => { const ultimo = blocos[blocos.length - 1]; if (ultimo && ultimo[0] === c[1]) ultimo[1] += 1; else blocos.push([c[1], 1]); });
    const cabecalho = `<thead>
        <tr class="oee-grupos"><th rowspan="2" scope="col" class="oee-fixa1">Máquina</th>
            <th rowspan="2" scope="col" class="numero oee-fixa2">OEE</th>
            ${blocos.map(([g, n]) => `<th colspan="${n}" scope="colgroup" class="${grupos[g][0]} oee-ini">${escapar(g)}<small>${escapar(grupos[g][1])}</small></th>`).join("")}</tr>
        <tr class="oee-colunas">${resto.map((c) => `<th scope="col" class="numero ${c.faixa}${c.inicio ? " oee-ini" : ""}">${escapar(c[0])}</th>`).join("")}</tr></thead>`;
    const corpo = d.setores.map((s, i) => {
        const resumoSetor = s.maquinas.length > 1 ? `Total do setor · ${contagem(s.maquinas.length, "máquina", "máquinas")}` : "1 máquina";
        // Uma linha só (a mesma altura das máquinas): só o nome; "Total do setor · N máquinas" fica no balão.
        const titulo = `<span class="oee-nome-setor" title="${escapar(`${s.nome} · ${resumoSetor}`)}">${escapar(s.nome)}${s.maquinas.length > 1 ? "" : "<small>1 máquina</small>"}</span>`;
        const setor = s.maquinas.length > 1
            ? htmlBlocoOee(d, colunas, titulo, s, "oee-bloco-setor oee-setor-titulo", `${i}-setor`, `data-oee-setor="${i}"`)
            : `<tbody class="oee-setor-titulo" data-oee-setor="${i}"><tr><th colspan="${colunas.length + 1}" scope="rowgroup" class="oee-fixa1">${titulo}</th></tr></tbody>`;
        return setor + s.maquinas.map((m) => htmlBlocoOee(d, colunas, escapar(m.nome), m, "", `${i}-${m.chave}`)).join("");
    }).join("");
    const maquinas = d.setores.reduce((t, s) => t + s.maquinas.length, 0);
    const fluxo = `<div class="oee-fluxo" aria-label="Ordem de leitura das colunas">
        <span class="oee-g-tempo"><b>1 · Tempo</b>${d.modelo === "producao" ? "tripuladas − plan. I − ociosidade = carga" : "tripuladas − parada plan. = carga"}</span>
        <span><b>2 · Disponibilidade</b>produtivas ÷ carga</span><span class="oee-g-perf"><b>3 · Performance</b>real ÷ padrão</span>
        <span><b>4 · Qualidade</b>${escapar(grupos.Qualidade[1])}</span><span class="oee-fluxo-oee"><b>= OEE</b>disp × perf × qual</span></div>`;
    return htmlVisual("tabela", `Indicadores por máquina <span class="contagem-titulo">${contagem(maquinas, "máquina", "máquinas")}</span>`,
        `Total de cada máquina e do setor no período; clique no nome para abrir ${d.linha === "turma" ? "as turmas" : "os turnos"}. As colunas seguem a ordem da conta. Horas em decimal; setup médio em h:mm. Embaixo de cada indicador fica a meta; a cor e a seta comparam o real com ela.`,
        `${fluxo}<div class="oee-tabela-rolagem"><table class="oee-tabela">${cabecalho}${corpo}</table></div>`,
        { classe: "visual-largo", origem: d.modelo === "producao" ? "producao" : "", dados: dadosDoVisualOee });
}

/* --------------------------------- Evolução --------------------------------- */

/** Uma linha de OEE por setor. Cada dia (ou semana) é uma coluna: passar o mouse mostra os números, clicar filtra. */
function grafLinhasOee(t, p) {
    const series = t.setores.filter((s) => t.pontos.some((x) => x.setores[s] && x.setores[s].oee !== null));
    if (!series.length) return '<p class="vazio">Sem OEE no período: os setores selecionados não têm padrão de velocidade.</p>';
    const largura = 760, altura = 260, topo = 14, base = 30, esquerda = 44, direita = 14;
    const area = largura - esquerda - direita, util = altura - topo - base;
    const n = t.pontos.length, faixa = area / n;
    const valores = t.pontos.flatMap((x) => series.map((s) => x.setores[s] && x.setores[s].oee).filter((v) => v !== null && v !== undefined));
    const maior = Math.min(Math.max(...valores, 0.1) * 1.15, 1.5);
    const cx = (i) => esquerda + faixa * i + faixa / 2;
    const y = (v) => topo + util - (v / maior) * util;
    const grade = [0.25, 0.5, 0.75, 1].map((f) => maior * f).map((v) => `<line class="grade" x1="${esquerda}" x2="${largura - direita}" y1="${y(v).toFixed(1)}" y2="${y(v).toFixed(1)}"/>
        <text class="eixo-texto" x="${esquerda - 6}" y="${(y(v) + 4).toFixed(1)}" text-anchor="end">${numeroBr(v * 100, 0)}%</text>`).join("");
    const passoRotulo = Math.ceil(n / 12);
    const selecionado = (x) => periodoPorDatas(p) && p.periodo_de === x.inicio && p.periodo_ate === x.fim;
    const colunas = t.pontos.map((x, i) => `<g class="tendencia-coluna ${selecionado(x) ? "ativo" : ""}" data-painel-periodo data-de="${x.inicio}" data-ate="${x.fim}"
            data-oee-ponto="${i}" tabindex="0" role="button" aria-label="${escapar(`${x.rotulo}: ${series.map((s) => `${s} ${pctOee(x.setores[s] && x.setores[s].oee)}`).join(", ")}. Clique para ver só este período.`)}">
            <rect class="alvo" x="${(esquerda + faixa * i).toFixed(1)}" y="${topo}" width="${faixa.toFixed(1)}" height="${util}"/>
            ${i % passoRotulo === 0 ? `<text class="eixo-texto" x="${cx(i).toFixed(1)}" y="${altura - 10}" text-anchor="middle">${escapar(x.rotulo)}</text>` : ""}
        </g>`).join("");
    const linhas = series.map((s, k) => {
        const pts = t.pontos.map((x, i) => (x.setores[s] && x.setores[s].oee !== null ? [cx(i), y(x.setores[s].oee)] : null));
        const trechos = [];
        let atual = [];
        pts.forEach((pt) => { if (!pt) { if (atual.length) trechos.push(atual); atual = []; } else atual.push(pt); });
        if (atual.length) trechos.push(atual);
        return `<g class="oee-serie-${(k % 5) + 1}">${trechos.map((tr) => (tr.length > 1
            ? `<polyline class="oee-linha" points="${tr.map(([a, b]) => `${a.toFixed(1)},${b.toFixed(1)}`).join(" ")}"/>` : "")).join("")}
            ${pts.filter(Boolean).map(([a, b]) => `<circle class="oee-ponto" cx="${a.toFixed(1)}" cy="${b.toFixed(1)}" r="3"/>`).join("")}</g>`;
    }).join("");
    const legenda = `<div class="veredito-legenda">${series.map((s, k) => `<span class="legenda-item"><span class="legenda-linha oee-serie-${(k % 5) + 1}" aria-hidden="true"></span>${escapar(s)}</span>`).join("")}</div>`;
    return `<div class="oee-grafico-area">
        <svg class="grafico-tendencia oee-grafico" viewBox="0 0 ${largura} ${altura}" role="img" aria-label="Evolução do OEE por setor">
            ${grade}<line class="eixo" x1="${esquerda}" x2="${largura - direita}" y1="${topo + util}" y2="${topo + util}"/>${colunas}
            <g class="oee-linhas">${linhas}</g></svg>
        <div class="oee-dica" role="status" hidden></div>
    </div>${legenda}`;
}

function htmlTendenciaOee(d, p) {
    return htmlVisual("tendencia", "Evolução do OEE",
        `OEE de cada setor por ${d.tendencia.agrupar === "dia" ? "dia" : "semana"}. Passe o mouse sobre o gráfico para ver os indicadores; clique para filtrar o período (clique de novo para voltar).`,
        grafLinhasOee(d.tendencia, p), { classe: "visual-largo", dados: dadosDoVisualOee });
}

/** Dica do gráfico: os números de cada setor no dia (ou semana) sob o mouse ou o foco. */
function mostrarDicaOee(coluna) {
    const area = coluna.closest(".oee-grafico-area");
    const dica = area && area.querySelector(".oee-dica");
    const d = oeeDesenhado.d;
    if (!dica || !d) return;
    const ponto = d.tendencia.pontos[Number(coluna.dataset.oeePonto)];
    if (!ponto) return;
    const series = d.tendencia.setores.filter((s) => ponto.setores[s]);
    dica.innerHTML = `<b>${escapar(ponto.inicio === ponto.fim ? dataBr(ponto.inicio) : faixaBr(ponto.inicio, ponto.fim))}</b>
        <table><thead><tr><th></th><th>OEE</th><th>D</th><th>P</th><th>Q</th></tr></thead><tbody>${series.map((s) => {
            const k = d.tendencia.setores.indexOf(s);
            const v = ponto.setores[s];
            return `<tr><th><span class="legenda-linha oee-serie-${(k % 5) + 1}" aria-hidden="true"></span>${escapar(s)}</th>
                <td><b>${pctOee(v.oee)}</b></td><td>${pctOee(v.disponibilidade)}</td><td>${pctOee(v.performance)}</td><td>${pctOee(v.qualidade)}</td></tr>`;
        }).join("")}</tbody></table>`;
    dica.hidden = false;
    const caixa = area.getBoundingClientRect(), alvo = coluna.getBoundingClientRect();
    const meio = alvo.left + alvo.width / 2 - caixa.left;
    dica.style.left = `${Math.min(Math.max(meio - dica.offsetWidth / 2, 0), caixa.width - dica.offsetWidth)}px`;
}

/* --------------------------------- Horas não produtivas --------------------------------- */

function htmlEstratificacaoOee(d) {
    const e = d.estratificacao;
    const itens = e.itens.map((i) => ({
        nome: i.codigo, detalhe: [i.categoria, i.grupo && i.grupo !== i.codigo ? i.grupo : ""].filter(Boolean).join(" · "),
        valor: i.horas, texto: `${horasOee(i.horas)}`,
        titulo: `${i.codigo}: ${horasOee(i.horas)} (${pctOee(i.pct_carga)} do tempo de carga). Máquinas: ${i.maquinas.map((m) => `${m.nome} ${horasOee(m.horas)}`).join(", ")}`,
    }));
    const categorias = e.categorias.map((c) => `${c.nome} ${horasOee(c.horas)}`).join(" · ");
    return htmlVisual("estratificacao", "Horas não produtivas por código",
        `Setup, paradas planejadas, horas improdutivas e ociosidade, por código ${d.modelo === "producao" ? "de status do Produção" : "de apontamento"}. Passe o mouse sobre uma barra para ver as máquinas.`,
        `${grafBarras(itens, { classe: "perda", vazio: "Nenhuma hora não produtiva no período." })}
        ${categorias ? `<p class="grafico-dica texto-suave">${escapar(`Total: ${categorias}.`)}${e.total > e.itens.length ? escapar(` ${e.itens.length} de ${e.total} códigos.`) : ""}</p>` : ""}`,
        { dados: dadosDoVisualOee });
}

/* --------------------------------- Metodologia --------------------------------- */

function htmlContaOee(d) {
    const producao = d.modelo === "producao";
    const passos = producao ? [
        ["Horas tripuladas", "Horas de todos os códigos de status, menos Fora de turno."],
        ["Tempo de carga", `Horas tripuladas menos a Parada Planejada I (classificação do código no Produção, ex.: manutenção preventiva) e a ociosidade (${(d.regras && d.regras.codigos_fora_da_carga || []).join(", ") || "nenhum código"}). A Parada Planejada II (setup, refeição) continua na carga.`],
        ["Improdutivo", "Horas que não são parada planejada, fora de turno, ociosidade, setup nem produção."],
        ["Disponibilidade", "Horas produtivas (classificação Produção) ÷ tempo de carga."],
        ["Performance", "(GoodPieces + Scrap) ÷ horas produtivas ÷ velocidade padrão da máquina. Máquinas de colagem: não calculada (padrão em m/min)."],
        ["Qualidade", "GoodPieces ÷ (GoodPieces + Scrap)."],
        ["Cumprimento de parâmetros", "Velocidade real ÷ média da velocidade planejada (RunSpeed) do Produção."],
    ] : [
        ["Horas tripuladas", `Horas apontadas, menos as dos códigos fora do OEE (${d.regras.codigos_fora_do_oee.join(", ")}), que vão só para o total do fechamento de custos.`],
        ["Tempo de carga", "Horas tripuladas menos as paradas planejadas (classificação do código de apontamento)."],
        ["Disponibilidade", "Horas produtivas ÷ tempo de carga. Quantidade de setups = apontamentos com o código QA."],
        ["Performance", "(Produção + virando) ÷ horas produtivas ÷ velocidade padrão. Máquinas de colagem: metros (gabarito + comprimento da embalagem × produção) ÷ minutos produtivos ÷ padrão em m/min."],
        ["Qualidade", "1 − (acerto + virando) ÷ (produção + acerto + virando)."],
        ["Cumprimento de parâmetros", `Velocidade real ÷ velocidade prevista; parâmetro = ${d.regras.fator_parametro}, ponderado pela produção.`],
    ];
    const diferencas = [
        "Totais de máquina e setor somam horas e peças: a Performance do setor é Σ horas padrão ÷ Σ horas produtivas, sem média de velocidades.",
        "O período é o do filtro; não há data digitada manualmente.",
        "Máquinas desativadas (Impressora 25, Máquina 04) não aparecem.",
        ...(producao ? [
            "Grupos dos códigos conforme o cadastro atual do Produção (ex.: 0232 MANUTENCAO PREVENTIVA é do grupo Manutenção).",
            "Meta de Qualidade das impressoras corrigida (a planilha exibia a meta de Disponibilidade).",
            "Dia de produção do Produção: a turma da noite conta no dia em que começou.",
        ] : [
            "Apenas as máquinas que não estão na Base Produção.",
            "Códigos fora do OEE (refeição etc.) também ficam fora das horas improdutivas.",
        ]),
    ];
    return htmlVisual("conta", "Metodologia de cálculo",
        "Fórmulas aplicadas e diferenças em relação às planilhas de OEE.",
        `<div class="oee-conta-texto">
            <dl>${passos.map(([t, txt]) => `<dt>${escapar(t)}</dt><dd>${escapar(txt)}</dd>`).join("")}
                <dt>OEE</dt><dd>Disponibilidade × Performance × Qualidade.</dd></dl>
            <h4>Diferenças em relação às planilhas</h4>
            <ul>${diferencas.map((m) => `<li>${escapar(m)}</li>`).join("")}</ul>
        </div>`, { classe: "visual-largo", dados: dadosDoVisualOee });
}

/* --------------------------------- Montagem --------------------------------- */

/** Todos os visuais. "d" é a resposta de /api/analise/oee; "p" são os parâmetros da tela. */
function htmlOeeVisuais(d, p) {
    oeeDesenhado = { d: d.indisponivel ? null : d, p };
    if (d.indisponivel) {
        const base = (d.modelos || []).find((m) => m.chave === p.modelo) || {};
        return `<section class="cartao secao setup-indisponivel" role="status">
            <h2>${escapar(base.nome || "Esta base")} indisponível</h2>
            <p>A última leitura desta base falhou; o restante do sistema segue normal. Para tentar de novo, use "Atualizar", no rodapé.</p>
            <p class="texto-suave">Motivo: ${escapar(d.indisponivel)}</p>
        </section>`;
    }
    if (!d.setores.length) {
        return '<section class="cartao secao" role="status"><p>Nenhuma máquina desta base com os filtros selecionados.</p></section>';
    }
    return `${htmlVereditoOee(d)}
        <div class="grade-visuais">
            ${htmlSetoresOee(d)}
            ${htmlTabelaOee(d)}
            ${htmlTendenciaOee(d, p)}
            ${htmlEstratificacaoOee(d)}
            ${htmlContaOee(d)}
        </div>`;
}

/** Cabeçalho e linhas de cada visual, para a tabela ("Ver como tabela"), o CSV e o Excel. */
function dadosDoVisualOee(id) {
    const { d } = oeeDesenhado;
    if (!d) return { cabecalho: [], linhas: [] };
    const pct = (v) => (v === null || v === undefined ? "" : numeroBr(v * 100, 1));
    const num = (v, casas = 2) => (v === null || v === undefined ? "" : numeroBr(v, casas));
    if (id === "setores") {
        return { arquivo: `oee-setores-${d.modelo}`, cabecalho: ["Setor", "OEE (%)", "Meta OEE (%)", "Disponibilidade (%)", "Performance (%)", "Qualidade (%)", "OEE no período anterior (%)", "Tempo de carga (horas)", "Horas produtivas (horas)"],
            linhas: d.setores.map((s) => {
                const t = s.total || {};
                const ant = d.anterior && d.anterior.setores ? d.anterior.setores[s.nome] || {} : {};
                return [s.nome, pct(t.oee), pct(s.metas.oee), pct(t.disponibilidade), pct(t.performance), pct(t.qualidade), pct(ant.oee), horasDecimaisOee(t.carga, 2), horasDecimaisOee(t.produtivo, 2)];
            }) };
    }
    if (id === "tabela") {
        const colunas = colunasOee(d, true);
        const titulo = (t) => t.replace(/^[−=]\s/, "");
        const cabecalho = ["Setor", "Máquina", d.linha === "turma" ? "Turma" : "Turno", ...colunas.map(([t, g]) => (titulo(t).startsWith(g) ? titulo(t) : `${g}: ${titulo(t)}`))];
        const linhas = [];
        const linha = (setor, nome, rotulo, n, metas, item) => linhas.push([setor, nome, rotulo,
            ...colunas.map(([, , f]) => (n ? f(n, metas, item)[0].replace("–", "") : ""))]);
        d.setores.forEach((s) => {
            const blocos = [...s.maquinas.map((m) => [m.nome, m]), ...(s.maquinas.length > 1 ? [["Total do setor", s]] : [])];
            blocos.forEach(([nome, item]) => {
                linha(s.nome, nome, "Total", item.total, item.metas, item);
                item.linhas.filter((l) => !l.vazia).forEach((l) => linha(s.nome, nome, nomeDaLinhaOee(d, l.rotulo), l, item.metas, item));
            });
        });
        return { arquivo: `oee-maquinas-${d.modelo}`, cabecalho, linhas };
    }
    if (id === "tendencia") {
        const t = d.tendencia;
        return { arquivo: `oee-por-${t.agrupar}-${d.modelo}`, cabecalho: ["Início", "Fim", "Setor", "OEE (%)", "Disponibilidade (%)", "Performance (%)", "Qualidade (%)", "Tempo de carga (horas)"],
            linhas: t.pontos.flatMap((x) => Object.entries(x.setores).map(([s, v]) => [dataBr(x.inicio), dataBr(x.fim), s, pct(v.oee), pct(v.disponibilidade), pct(v.performance), pct(v.qualidade), horasDecimaisOee(v.carga, 2)])) };
    }
    if (id === "estratificacao") {
        return { arquivo: `oee-horas-nao-produtivas-${d.modelo}`, cabecalho: ["Código", "Categoria", "Grupo", "Tempo (horas)", "% do tempo de carga", "Máquinas (horas)"],
            linhas: d.estratificacao.itens.map((i) => [i.codigo, i.categoria, i.grupo || "", horasDecimaisOee(i.horas, 2), pct(i.pct_carga),
                i.maquinas.map((m) => `${m.nome} ${horasOee(m.horas)}`).join("; ")]) };
    }
    if (id === "conta") {
        return { arquivo: "oee-metodologia", cabecalho: ["Texto"],
            linhas: [...document.querySelectorAll(".oee-conta-texto dt, .oee-conta-texto dd, .oee-conta-texto li")].map((el) => [el.textContent.trim()]) };
    }
    return { cabecalho: [], linhas: [] };
}

/* --------------------------------- Interação --------------------------------- */

/** Clique num setor: rola até as máquinas dele na tabela e abre as turmas/turnos. */
function irAoSetorOee(i) {
    const titulo = document.querySelector(`[data-oee-setor="${i}"]`);
    if (!titulo) return;
    titulo.scrollIntoView({ behavior: menosMovimento() ? "auto" : "smooth", block: "start" });
    titulo.classList.remove("destaque");
    void titulo.offsetWidth;          // recomeça o destaque se clicar de novo
    titulo.classList.add("destaque");
}

document.addEventListener("click", (evento) => {
    const botao = evento.target.closest("[data-oee-abrir]");
    if (botao) {
        const bloco = botao.closest("[data-oee-bloco]");
        const aberto = botao.getAttribute("aria-expanded") === "true";
        botao.setAttribute("aria-expanded", String(!aberto));
        bloco.classList.toggle("aberto", !aberto);
        bloco.querySelectorAll(".oee-linha-turno").forEach((tr) => { tr.hidden = aberto; });
        return;
    }
    const setor = evento.target.closest("[data-oee-ir]");
    if (setor) irAoSetorOee(setor.dataset.oeeIr);
});

document.addEventListener("keydown", (evento) => {
    const setor = evento.target.closest && evento.target.closest("[data-oee-ir]");
    if (setor && (evento.key === "Enter" || evento.key === " ")) {
        evento.preventDefault();
        irAoSetorOee(setor.dataset.oeeIr);
    }
});

["mouseover", "focusin"].forEach((tipo) => document.addEventListener(tipo, (evento) => {
    const coluna = evento.target.closest && evento.target.closest("[data-oee-ponto]");
    if (coluna) mostrarDicaOee(coluna);
}));

["mouseout", "focusout"].forEach((tipo) => document.addEventListener(tipo, (evento) => {
    const coluna = evento.target.closest && evento.target.closest("[data-oee-ponto]");
    if (!coluna || (evento.relatedTarget && evento.relatedTarget.closest && evento.relatedTarget.closest("[data-oee-ponto]"))) return;
    const dica = coluna.closest(".oee-grafico-area")?.querySelector(".oee-dica");
    if (dica) dica.hidden = true;
}));

/* Coluna sob o mouse: marca a coluna inteira (cabeçalho e linhas), além da linha que o CSS já marca. */
let colunaMarcadaOee = null;   // {tabela, indice}

function limparColunaOee() {
    if (!colunaMarcadaOee) return;
    colunaMarcadaOee.tabela.querySelectorAll(".oee-coluna-marcada").forEach((c) => c.classList.remove("oee-coluna-marcada"));
    colunaMarcadaOee = null;
}

function marcarColunaOee(celula) {
    const tabela = celula.closest(".oee-tabela");
    // O nome da máquina (1ª coluna) não marca coluna; a linha única do setor (colspan) também não.
    if (!tabela || celula.cellIndex < 1 || celula.colSpan > 1) return limparColunaOee();
    const indice = celula.cellIndex;
    if (colunaMarcadaOee && colunaMarcadaOee.tabela === tabela && colunaMarcadaOee.indice === indice) return;
    limparColunaOee();
    tabela.querySelectorAll("tbody tr").forEach((linha) => { const c = linha.cells[indice]; if (c) c.classList.add("oee-coluna-marcada"); });
    // Cabeçalho: o OEE ocupa as duas linhas (1ª linha); as demais colunas estão na 2ª, começando no índice 2.
    const cab = indice === 1 ? tabela.querySelector("thead .oee-fixa2") : tabela.querySelector("thead .oee-colunas")?.cells[indice - 2];
    if (cab) cab.classList.add("oee-coluna-marcada");
    colunaMarcadaOee = { tabela, indice };
}

document.addEventListener("mouseover", (evento) => {
    const celula = evento.target.closest && evento.target.closest(".oee-tabela tbody td");
    if (celula) marcarColunaOee(celula);
    else if (colunaMarcadaOee && !(evento.target.closest && evento.target.closest(".oee-tabela"))) limparColunaOee();
});

