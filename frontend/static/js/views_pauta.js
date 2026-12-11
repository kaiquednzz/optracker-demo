/*
 * views_pauta.js - a pauta da reunião diária dentro do Resumo do dia (pedido do usuário, 2026-11-30, a partir da
 * sugestão do Anderson; design em docs/superpowers/specs/2026-11-30-resumo-do-dia-pauta-design.md).
 * Os blocos vêm de /api/resumo/pauta (backend/services/pauta.py: as análises das telas com o período = o dia):
 *   nível 1 · medidores do OEE Base Produção por setor, velocidade e setup médio × meta, horas improdutivas, problemas
 *             recorrentes no mês;
 *   nível 3 · "Onde olhar?" (pior performance, disponibilidade, setup, perda %) e a performance de cada máquina;
 *   nível 4 · as piores OPs em performance e os maiores setups por máquina.
 * Cor só no farol (meta declarada no cadastro do OEE) e nas setas de meta; o resto é neutro. "Imprimir pauta" =
 * window.print() com os blocos escolhidos (localStorage["optracker.pauta"]), folha A4 deitada (pauta.css).
 */

let pedidoPauta = 0;

const BLOCOS_DA_PAUTA = [
    ["geral", "Análise geral"], ["potencial", "Potencial produtivo"], ["onde", "Onde olhar?"],
    ["perdas", "Perdas do dia"], ["tempo", "Tempo de máquina"], ["detalhe", "Detalhe: OPs e setups"],
];

function blocosDaPautaEscolhidos() {
    try {
        const guardado = JSON.parse(localStorage.getItem("optracker.pauta") || "null");
        if (Array.isArray(guardado)) return guardado;
    } catch (_) { /* sem armazenamento: todos */ }
    return BLOCOS_DA_PAUTA.map(([b]) => b);
}

/** Cabeçalho de um nível da reunião (a ordem é a da reunião: os números são uma sequência). */
function htmlNivelPauta(numero, titulo) {
    return `<h2 class="pauta-nivel"><span class="pauta-nivel-numero" aria-hidden="true">${numero}</span>${escapar(titulo)}</h2>`;
}

// ------------------------------------------------------------------ nível 1

/** Seta e texto de uma comparação com a meta (a cor só vai junto do texto). */
function comMetaPauta(real, meta, maiorMelhor) {
    if (real === null || real === undefined || meta === null || meta === undefined) return { classe: "", texto: "sem meta" };
    const bom = maiorMelhor ? real >= meta : real <= meta;
    return { classe: bom ? "pauta-favoravel" : "pauta-desfavoravel", texto: `${bom ? "▲" : "▼"} ${bom ? "na meta" : "fora da meta"}` };
}

/**
 * Um mostrador (pedido do usuário, 2026-12-02: "mais visual"): arco de 270° até o valor, o tique da meta no arco e
 * o número no meio; embaixo só "▲/▼ meta X%". O farol por extenso fica no balão e no leitor de tela.
 */
function htmlMedidorPauta(rotulo, valor, meta, farol) {
    if (valor === null || valor === undefined) {
        return `<div class="pauta-medidor sem-valor"><svg class="pauta-anel" viewBox="0 0 100 100" aria-hidden="true"><circle class="pauta-anel-trilho" r="38" cx="50" cy="50" pathLength="100" stroke-dasharray="75 100" transform="rotate(135 50 50)"/>
            <text class="pauta-anel-valor" x="50" y="56" text-anchor="middle">–</text></svg><span class="pauta-medidor-rotulo">${rotulo}</span><span class="pauta-medidor-meta">sem conta</span></div>`;
    }
    const classe = farol === "bom" ? "pauta-favoravel" : farol === "ruim" ? "pauta-desfavoravel" : "";
    const lim = (v) => Math.max(0, Math.min(1, v));
    const texto = TEXTO_FAROL_OEE[farol] || "";
    const temMeta = meta !== null && meta !== undefined;
    const dica = `${rotulo}: ${pctOee(valor)}${temMeta ? ` · meta ${pctOee(meta)}` : ""}${texto ? ` · ${texto}` : ""}`;
    // O tique da meta: um traço radial no ângulo da meta (o arco começa em 135° e anda 270°).
    const ang = ((135 + 270 * lim(meta || 0)) * Math.PI) / 180;
    const tique = temMeta ? `<line class="pauta-anel-meta" x1="${(50 + 30 * Math.cos(ang)).toFixed(1)}" y1="${(50 + 30 * Math.sin(ang)).toFixed(1)}" x2="${(50 + 46 * Math.cos(ang)).toFixed(1)}" y2="${(50 + 46 * Math.sin(ang)).toFixed(1)}"/>` : "";
    return `<div class="pauta-medidor ${classe}" title="${escapar(dica)}" role="img" aria-label="${escapar(dica)}">
        <svg class="pauta-anel" viewBox="0 0 100 100" aria-hidden="true">
            <circle class="pauta-anel-trilho" r="38" cx="50" cy="50" pathLength="100" stroke-dasharray="75 100" transform="rotate(135 50 50)"/>
            <circle class="pauta-anel-valor-arco" r="38" cx="50" cy="50" pathLength="100" stroke-dasharray="${(75 * lim(valor)).toFixed(1)} 100" transform="rotate(135 50 50)"/>
            ${tique}<text class="pauta-anel-valor" x="50" y="56" text-anchor="middle">${escapar(pctOee(valor))}</text></svg>
        <span class="pauta-medidor-rotulo">${rotulo}</span>
        <span class="pauta-medidor-meta">${temMeta ? `${farol === "bom" ? "▲ " : farol === "ruim" ? "▼ " : ""}meta ${pctOee(meta)}` : "sem meta"}</span>
    </div>`;
}

function htmlSetorDaPauta(s, links) {
    const vel = s.velocidade, st = s.setup_medio;
    const mesmaUnidade = vel.unidade === vel.unidade_meta;
    const cv = mesmaUnidade ? comMetaPauta(vel.real, vel.meta, true) : { classe: "", texto: "" };
    const cs = comMetaPauta(st.real_min, st.meta_min, false);
    const fmtVel = (v, u = vel.unidade) => (v === null || v === undefined ? "–" : `${formatarNumero(Math.round(v))} ${u}`);
    return `<article class="pauta-setor">
        <header><h3>${iconeMini(iconeDoSetor(s.setor))} ${escapar(s.setor)}</h3>
            <a class="resumo-bloco-link" href="${links.doDia("oee")}">Abrir o OEE <span aria-hidden="true">→</span></a></header>
        <div class="pauta-medidores">
            ${htmlMedidorPauta("OEE", s.oee, s.metas.oee, s.farol && s.farol.oee)}
            ${htmlMedidorPauta("Performance", s.sem_performance ? null : s.performance, s.metas.performance, s.farol && s.farol.performance)}
            ${htmlMedidorPauta("Disponib.", s.disponibilidade, s.metas.disponibilidade, s.farol && s.farol.disponibilidade)}
            ${htmlMedidorPauta("Qualidade", s.qualidade, s.metas.qualidade, s.farol && s.farol.qualidade)}
        </div>
        <dl class="pauta-numeros">
            <div title="${escapar(`Velocidade: meta ${fmtVel(vel.meta, vel.unidade_meta)}${mesmaUnidade ? "" : " (outra unidade: sem comparação)"}`)}"><dt>Velocidade</dt><dd><b>${fmtVel(vel.real)}</b>${cv.texto ? ` <em class="${cv.classe}">${cv.texto}</em>` : ""}</dd></div>
            <div title="${escapar(`Setup médio: meta ${st.meta_min ? duracao(st.meta_min) : "–"}${st.setups ? ` · ${contagem(st.setups, "setup", "setups")}` : ""} · ${cs.texto}`)}"><dt>Setup médio</dt><dd><b>${st.real_min === null || st.real_min === undefined ? "–" : duracao(st.real_min)}</b>${cs.classe ? ` <em class="${cs.classe}">${cs.texto}</em>` : ""}</dd></div>
            <div><dt>Improdutivas</dt><dd><b>${s.improdutivo_h === null || s.improdutivo_h === undefined ? "–" : horasMinutos(s.improdutivo_h)}</b></dd></div>
        </dl>
    </article>`;
}

function htmlRecorrentesPauta(rec, p) {
    if (!rec) return "";
    if (rec.indisponivel) return `<p class="indisponivel">Problemas recorrentes: ${escapar(rec.indisponivel)}</p>`;
    if (!rec.itens.length) return '<p class="indisponivel">Nenhuma parada fora das planejadas neste mês.</p>';
    const media = rec.meses ? `a média dos ${contagem(rec.meses, "mês", "meses")} anteriores` : "sem meses anteriores na base";
    const ajuda = `Máquina × tipo de parada no mês até o dia (sem as paradas planejadas). Nota de 0 a 100: vezes no mês (${rec.pesos.frequencia_mes}%), horas no mês (${rec.pesos.horas_mes}%), horas acima da média mensal (${rec.pesos.horas_media}%) e vezes acima da média mensal (${rec.pesos.frequencia_media}%); cada critério comparado com o maior da lista. Média = ${media} (a base guarda os meses que tem; proporcional aos dias já passados do mês). Os pesos ficam em Configurações → Telas. Recorrência não é causa.`;
    const href = (i) => `#/paradas?periodo=livre&periodo_de=${rec.mes_inicio}&periodo_ate=${p.dia}&maquina=${encodeURIComponent(i.maquina)}&parada=${encodeURIComponent(i.tipo)}${sufixoTodasAsPlantas()}`;
    return `<div class="pauta-recorrentes"><h3>Problemas recorrentes neste mês ${htmlAjuda(ajuda)}</h3>
        <ol>${rec.itens.map((i) => `<li><a href="${href(i)}" title="${i.media_vezes !== null ? escapar(`Média: ${numeroBr(i.media_vezes, 1)} vezes · ${horasMinutos(i.media_horas)} por mês`) : ""}">
            <span class="pauta-rec-nome"><b>${escapar(i.maquina)}</b> ${escapar(i.tipo)}</span>
            <span class="pauta-rec-numeros">${contagem(i.vezes_mes, "vez", "vezes")} · ${horasMinutos(i.horas_mes)}</span>
            <span class="pauta-rec-nota" title="Nota ${numeroBr(i.nota, 0)} de 100"><i style="width:${Math.max(3, i.nota)}%"></i><b>${numeroBr(i.nota, 0)}</b></span>
        </a></li>`).join("")}</ol></div>`;
}

function htmlPautaGeral(p, links) {
    const m = p.medidores;
    const corpo = m.indisponivel ? `<p class="indisponivel">Medidores do OEE: ${escapar(m.indisponivel)}</p>`
        : `<div class="pauta-setores">${m.setores.map((s) => htmlSetorDaPauta(s, links)).join("")}</div>`;
    const aviso = p.turno_ignorado ? '<p class="dia-nota">O OEE é do dia inteiro: a base dele é por turma, então o filtro de turno não entra nos medidores.</p>' : "";
    return `<section class="cartao resumo-bloco pauta-geral"><header class="resumo-bloco-topo"><h2>Indicadores de referência (OEE Base Produção) ${htmlAjuda("Os totais de cada setor no OEE Base Produção do dia, os mesmos da tela OEE: o tique no mostrador é a meta da planilha (▲ atingiu, ▼ abaixo). Velocidade real = peças por hora produtiva; meta = a meta gerencial do setor.")}</h2></header>
        ${aviso}${corpo}${htmlRecorrentesPauta(p.recorrentes, p)}</section>`;
}

// ------------------------------------------------------------------ nível 3

const FRASES_ONDE_OLHAR = {
    performance: ["Pior performance", (v) => `${numeroBr(v, 1)}% da velocidade planejada`],
    disponibilidade: ["Pior disponibilidade", (v) => `${numeroBr(v, 1)}% do tempo de carga produzindo`],
    setup: ["Mais tempo em setup", (v) => duracao(v)],
    perda: ["Maior perda %", (v) => `${numeroBr(v, 2)}% de perda`],
};

function htmlPautaOnde(p, links) {
    const pistas = p.onde_olhar.map((x) => ({
        rotulo: FRASES_ONDE_OLHAR[x.chave][0], valor: x.maquina, codigo: true, detalhe: FRASES_ONDE_OLHAR[x.chave][1](x.valor),
        href: links.daMaquina(x.rota, x.maquina),
    }));
    // Da pior para a melhor: a reunião ataca as de baixo; as 8 piores na tela, o resto recolhido.
    const itens = (p.performance_maquinas.itens || []).filter((m) => m.performance !== null).sort((a, b) => a.performance - b.performance);
    const maior = Math.max(100, ...itens.map((m) => m.performance));
    const seta = (m) => (m.performance_anterior === null ? "" : `<span class="texto-suave" title="${escapar(`Mesmo dia da semana passada: ${numeroBr(m.performance_anterior, 1)}%`)}">${m.performance >= m.performance_anterior ? "▲" : "▼"} ${numeroBr(m.performance_anterior, 1)}%</span>`);
    const linha = (m) => `<li><a href="${links.daMaquina("performance", m.nome)}" title="${escapar(m.setor || "")}">
            <span class="pauta-perf-nome">${escapar(m.nome)}</span>
            <span class="pauta-perf-barra ${m.performance < 100 ? "abaixo" : ""}" aria-hidden="true"><i style="width:${(m.performance / maior) * 100}%"></i><s style="left:${(100 / maior) * 100}%"></s></span>
            <span class="pauta-perf-valor"><b>${numeroBr(m.performance, 1)}%</b> ${seta(m)}</span></a></li>`;
    const VISIVEIS = 8;
    const perf = itens.length ? `<h3>Performance por máquina · da pior para a melhor ${htmlAjuda("Horas padrão ÷ horas em produção no dia, a conta da tela Performance. O traço é 100% (a velocidade planejada). O número cinza é o mesmo dia da semana passada: variação, não meta.")}</h3>
        <ul class="pauta-perf">${itens.slice(0, VISIVEIS).map(linha).join("")}</ul>
        ${itens.length > VISIVEIS ? `<details class="pauta-mais"><summary>Ver as outras ${itens.length - VISIVEIS} máquinas</summary><ul class="pauta-perf">${itens.slice(VISIVEIS).map(linha).join("")}</ul></details>` : ""}` : "";
    return `<section class="cartao resumo-bloco pauta-onde">
        ${pistas.length ? `<nav class="leitura-pistas pauta-pistas" aria-label="Onde olhar">${pistas.map(htmlPistaLeitura).join("")}</nav>` : '<p class="indisponivel">Sem dados de performance, OEE, setup ou perda neste dia.</p>'}
        ${perf}</section>`;
}

// ------------------------------------------------------------------ nível 4

function htmlPautaDetalhe(p, links) {
    const ops = p.piores_ops.itens || [];
    const opsHtml = ops.length ? `<h3>OPs com menor performance ${htmlAjuda("As OPs do dia abaixo da velocidade planejada (saldo negativo), da pior para a melhor. A velocidade real fica marcada só quando está abaixo da planejada.")}</h3>
        <table class="tabela pauta-ops"><thead><tr><th>OP</th><th>Máquina</th><th>Produto</th><th class="num">Boas</th><th class="num">Vel. planejada</th><th class="num">Vel. real</th><th class="num">Performance</th></tr></thead>
        <tbody>${ops.map((o, i) => `<tr class="${i >= 3 ? "pauta-so-na-tela" : ""}"><td><a href="#/op/${encodeURIComponent(o.op)}">${escapar(o.op)}</a></td><td>${escapar(o.maquina)}</td>
            <td class="pauta-ops-produto" title="${escapar([o.produto, o.cliente].filter(Boolean).join(" · "))}">${escapar(o.produto || "")}</td><td class="num">${formatarNumero(o.boas)}</td>
            <td class="num">${formatarNumero(o.planejada)}/h</td><td class="num ${o.real < o.planejada ? "pauta-desfavoravel" : ""}">${formatarNumero(o.real)}/h</td>
            <td class="num"><b>${numeroBr(o.performance, 1)}%</b></td></tr>`).join("")}</tbody></table>`
        : `<p class="indisponivel">${escapar(p.piores_ops.indisponivel || "Nenhuma OP abaixo da velocidade planejada neste dia.")}</p>`;
    const st = p.maiores_setups.itens || [];
    const stHtml = st.length ? `<h3>Maiores setups por máquina</h3>
        <ul class="pauta-setups">${st.map((m) => `<li><a href="${links.daMaquina("setup", m.maquina)}"><span class="pauta-setup-nome"><b>${escapar(m.maquina)}</b> ${duracao(m.minutos)}</span></a>
            <span class="pauta-setup-barra" role="img" aria-label="${escapar(m.tipos.map((t) => `${t.nome} ${duracao(t.minutos)}`).join(", "))}">${m.tipos.map((t, i) => `<i class="pauta-tom-${Math.min(i, 4)}" style="flex-grow:${t.minutos}" title="${escapar(`${t.nome}: ${duracao(t.minutos)} (${numeroBr(t.pct, 0)}%)`)}"></i>`).join("")}</span>
            <span class="pauta-setup-tipos">${m.tipos.slice(0, 3).map((t) => `${escapar(t.nome)} ${numeroBr(t.pct, 0)}%`).join(" · ")}${m.tipos.length > 3 ? ` · +${m.tipos.length - 3}` : ""}</span></li>`).join("")}</ul>`
        : `<p class="indisponivel">${escapar(p.maiores_setups.indisponivel || "Nenhum setup neste dia.")}</p>`;
    return `<section class="cartao resumo-bloco pauta-detalhe"><div class="resumo-colunas"><div class="resumo-coluna pauta-col-larga">${opsHtml}</div><div class="resumo-coluna">${stHtml}</div></div></section>`;
}

// ------------------------------------------------------------------ carga e impressão

/** Busca a pauta e preenche os três lugares (#pauta-geral, #pauta-onde, #pauta-detalhe). */
async function carregarPauta(r, planta) {
    const lugares = ["geral", "onde", "detalhe"].map((n) => document.getElementById(`pauta-${n}`));
    if (!lugares[0]) return;
    const meu = ++pedidoPauta;
    try {
        const p = await Api.pauta(r.dia, planta, r.setor || "");
        if (meu !== pedidoPauta || !lugares[0].isConnected) return;
        zerarTentativasCarregando("pauta");
        const links = linksDoResumo(r);
        lugares[0].innerHTML = htmlPautaGeral(p, links);
        lugares[1].innerHTML = htmlPautaOnde(p, links);
        lugares[2].innerHTML = htmlPautaDetalhe(p, links);
    } catch (erro) {
        if (meu !== pedidoPauta) return;
        if (erro.carregando && tentarDeNovoCarregando("pauta", () => carregarPauta(r, planta))) return;
        lugares[0].innerHTML = `<p class="indisponivel">A pauta não pôde ser montada: ${escapar(erro.message)}</p>`;
    }
}

/** O botão e a escolha dos blocos que vão para o papel (ficam guardados para a próxima reunião). */
function htmlImprimirPauta() {
    const escolhidos = blocosDaPautaEscolhidos();
    return `<details class="menu-visual pauta-imprimir"><summary class="botao botao-contorno">Imprimir pauta</summary>
        <div class="menu-visual-itens pauta-imprimir-lista"><p class="texto-suave">O que vai para o papel (A4 deitado):</p>
        ${BLOCOS_DA_PAUTA.map(([b, nome]) => `<label><input type="checkbox" data-pauta-escolha="${b}" ${escolhidos.includes(b) ? "checked" : ""}> ${escapar(nome)}</label>`).join("")}
        <button type="button" class="botao" data-acao="pauta-imprimir">Imprimir</button></div></details>`;
}

function imprimirPauta() {
    const escolhidos = [...document.querySelectorAll("[data-pauta-escolha]")].filter((c) => c.checked).map((c) => c.dataset.pautaEscolha);
    try { localStorage.setItem("optracker.pauta", JSON.stringify(escolhidos)); } catch (_) { /* sem armazenamento */ }
    document.querySelectorAll(".tela-resumo [data-pauta-bloco]").forEach((el) => el.classList.toggle("pauta-fora-do-papel", !escolhidos.includes(el.dataset.pautaBloco)));
    const pe = document.getElementById("pauta-pe");
    if (pe && resumoAtual) pe.textContent = `Resumo do dia · ${dataBr(resumoAtual.dia)}${resumoAtual.setor ? ` · ${resumoAtual.setor}` : " · todos os setores"} · impresso em ${new Date().toLocaleString("pt-BR")} · OPTracker`;
    fecharMenusAbertos();
    window.print();
}
