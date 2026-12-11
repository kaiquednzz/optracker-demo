/*
 * views_dia.js - "Como foi o dia" no Resumo do dia: Fita do dia, Relógio 6h–6h, Ponte dos cartuchos e Ganho possível
 * (modelo aprovado pelo usuário: docs/ideias/2026-11-10-visuais-chefias.html). Os números vêm prontos de
 * /api/resumo/visuais (backend/services/visuais_dia.py); aqui só se desenha. SVG à mão, cores = tokens --etapa-*,
 * legenda sempre com texto, dica ao passar o mouse (data-dia-dica). A Fita também aparece em Agora na fábrica.
 */

let pedidoVisuaisDia = 0;
const TURNOS_DO_DIA = [[0, "06:00"], [500, "14:20"], [995, "22:35"]];   // minutos desde as 06:00 (só referência)
const NOMES_ETAPA_DIA = { producao: "Produção", setup: "Setup", parada: "Parada", manutencao: "Manutenção", fora_turno: "Fora do turno" };

function horaDoDia(minutos) {
    const total = (Math.round(minutos) + 360) % 1440;
    return `${String(Math.floor(total / 60)).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`;
}

function compactoDia(n) {
    if (n === null || n === undefined) return "-";
    const a = Math.abs(n);
    if (a >= 1e6) return `${numeroBr(n / 1e6, 1)} mi`;
    if (a >= 1e4) return `${numeroBr(n / 1e3, 0)} mil`;
    return formatarNumero(Math.round(n));
}

function legendaDia(itens) {
    return `<div class="dia-legenda">${itens.map(([classe, texto]) => `<span><i class="dia-cor dia-${classe}" aria-hidden="true"></i>${escapar(texto)}</span>`).join("")}</div>`;
}

// ------------------------------------------------------------------ apontamentos (estilo da lista do sistema de produção)

const GRUPOS_APONTAMENTO = { producao: "Produção", setup: "Setup", parada: "Paradas", manutencao: "Manutenção", fora_turno: "Fora do turno" };

/**
 * Lista de apontamentos de status no jeito do sistema de produção (pedido do usuário, 2026-11-12: "mais fiel ao sistema de produção, estamos
 * familiarizados", com a cara do OPTracker): uma faixa colorida por código, inteira na cor do tipo, nome como no Produção
 * (maiúsculas), início, fim, duração e a observação à direita. Sem horas decimais e sem o número do código.
 * Separador por turno (o do Produção). `trechos` = [{de, ate ("HH:MM"), minutos, classe, tipo, turno, nota, perda,
 * quantidade}]; perda/quantidade só aparecem se vierem.
 */
function htmlApontamentos(trechos, { titulo = "" } = {}) {
    if (!trechos.length) return '<p class="vazio">Nenhum código lançado.</p>';
    const totais = {};
    let turno;
    const linhas = trechos.map((t) => {
        const semMotivo = semMotivoTurno(t);
        const grupo = GRUPOS_APONTAMENTO[t.classe] ? t.classe : "parada";
        totais[grupo] = (totais[grupo] || 0) + t.minutos;
        const sep = t.turno && t.turno !== turno
            ? `<li class="apont-turno">${/^turno/i.test(t.turno) ? escapar(t.turno) : `Turno ${escapar(t.turno)}`}</li>` : "";
        if (t.turno) turno = t.turno;
        const obs = [
            t.nota ? escapar(t.nota) : "",
            t.quantidade ? `${formatarNumero(t.quantidade)} peças` : "",
            t.perda ? `<b>${formatarNumero(t.perda)} perdidas</b>` : "",
        ].filter(Boolean).join(" · ");
        return `${sep}<li class="apont-linha apont-${grupo}${semMotivo ? " apont-sem-motivo" : ""}">
            <span class="apont-nome">${escapar(t.tipo || NOMES_ETAPA_DIA[t.classe] || t.classe)}</span>
            <span class="apont-hora">${escapar(t.de)}</span><span class="apont-hora">${escapar(t.ate)}</span>
            <span class="apont-dur">${duracao(t.minutos)}</span>
            <span class="apont-obs">${obs}</span></li>`;
    }).join("");
    const cabeca = Object.keys(GRUPOS_APONTAMENTO).filter((g) => totais[g])
        .map((g) => `<span class="apont-total apont-${g}">${GRUPOS_APONTAMENTO[g]} <b>${duracao(totais[g])}</b></span>`).join("");
    return `<div class="apontamentos">${titulo ? `<h4 class="raio-x-titulo">${escapar(titulo)}</h4>` : ""}
        <div class="apont-totais">${cabeca}</div>
        <ol class="apont-lista"><li class="apont-cab" aria-hidden="true"><span>Código</span><span>Início</span><span>Fim</span><span>Duração</span><span>Observação</span></li>${linhas}</ol></div>`;
}

let fitaDosApontamentos = { dia: "", maquinas: new Map() };

/** "Apontamentos da máquina no dia": a lista acima, com os trechos que a Fita já trouxe (sem pedido novo). */
function abrirApontamentosDaMaquina(maquina) {
    const m = fitaDosApontamentos.maquinas.get(maquina);
    const dialogo = document.getElementById("dialogo-apontamentos");
    if (!m || !dialogo) return;
    const trechos = m.trechos.map(([de, ate, classe, tipo, op, turno]) => ({
        de: horaDoDia(de), ate: horaDoDia(ate), minutos: ate - de, classe, tipo, turno, nota: op ? `OP ${op}` : "" }));
    const dia = fitaDosApontamentos.dia ? fitaDosApontamentos.dia.split("-").reverse().join("/") : "";
    dialogo.innerHTML = `<div class="dialogo-conteudo">
        <div class="apont-topo"><h2>${escapar(maquina)}${dia ? ` <span class="texto-suave">· ${dia}</span>` : ""}</h2>
            <form method="dialog"><a class="botao botao-contorno botao-pequeno" href="${hrefFichaMaquina(maquina)}">Ficha da máquina</a>
                <button class="botao botao-contorno botao-pequeno">Fechar</button></form></div>
        ${htmlApontamentos(trechos)}</div>`;
    dialogo.showModal();
}

document.addEventListener("click", (evento) => {
    const alvo = evento.target.closest && evento.target.closest("[data-apontamentos]");
    if (alvo) abrirApontamentosDaMaquina(alvo.getAttribute("data-apontamentos"));
});
window.addEventListener("hashchange", () => document.getElementById("dialogo-apontamentos")?.close());   // não atravessa telas
document.addEventListener("keydown", (evento) => {
    const alvo = (evento.key === "Enter" || evento.key === " ") && evento.target.closest && evento.target.closest("[data-apontamentos]");
    if (alvo) { evento.preventDefault(); abrirApontamentosDaMaquina(alvo.getAttribute("data-apontamentos")); }
});

// ------------------------------------------------------------------ fita

/** Uma faixa por máquina, das 06:00 às 06:00. `fita` = [{maquina, setor, trechos: [[de, ate, classe, tipo, op, turno]], perdas}].
 * O nome da máquina abre os "Apontamentos da máquina no dia" (abrirApontamentosDaMaquina). */
function svgFitaDia(fita, { comSetor = true, dia = "", agregado = null } = {}) {
    if (!fita.length) return '<p class="indisponivel">Nenhum trecho de status no dia.</p>';
    fitaDosApontamentos = { dia, maquinas: new Map(fita.map((m) => [m.maquina, m])) };
    const LX = 130, PX1 = 880, W = 940, alt = 34, x = (m) => LX + (m / 1440) * (PX1 - LX);
    const linhas = [];
    let setor = null;
    fita.forEach((m) => {
        if (comSetor && m.setor !== setor) { setor = m.setor; linhas.push({ setor: setor || "Sem setor" }); }
        linhas.push(m);
    });
    const ALT_SOMA = 46, topo = 30 + (agregado ? ALT_SOMA + 16 : 0);
    const H = topo + linhas.reduce((s, l) => s + (l.setor !== undefined && !l.maquina ? 24 : alt), 0) + 8;
    let y = topo;
    const corpo = [];
    for (let h = 0; h <= 24; h += 2) corpo.push(`<line class="dia-grade" x1="${x(h * 60)}" x2="${x(h * 60)}" y1="24" y2="${H - 6}"/><text class="dia-eixo" x="${x(h * 60)}" y="18" text-anchor="middle">${(6 + h) % 24}h</text>`);
    TURNOS_DO_DIA.slice(1).forEach(([m, nome]) => corpo.push(`<line class="dia-turno" x1="${x(m)}" x2="${x(m)}" y1="24" y2="${H - 6}"><title>Troca de turno ${nome}</title></line>`));
    corpo.push(`<text class="dia-eixo" x="${W}" y="18" text-anchor="end">% prod.</text>`);
    if (agregado) {
        // A soma de todas as máquinas, hora a hora (os dados do antigo relógio): a mesma régua de tempo da fita.
        const base = 30 + ALT_SOMA, total = (h) => h.producao + h.setup + h.parada;
        const maior = Math.max(1, ...agregado.horas.map(total));
        corpo.push(`<text class="dia-rotulo dia-soma-rotulo" x="0" y="${base - ALT_SOMA / 2 + 4}">Todas</text>`);
        agregado.horas.forEach((h, i) => {
            const dica = `<b>Todas as máquinas · ${horaDoDia(i * 60)}–${horaDoDia((i + 1) * 60)}</b><br>Produção ${duracao(h.producao)}<br>Setup ${duracao(h.setup)}<br>Parada ${duracao(h.parada)}`;
            const x0 = x(i * 60) + 1, larg = x((i + 1) * 60) - x(i * 60) - 2;
            corpo.push(`<rect class="dia-soma-fundo" x="${x0.toFixed(1)}" y="${30}" width="${larg.toFixed(1)}" height="${ALT_SOMA}" data-dia-dica="${escapar(dica)}"/>`);
            let topoBarra = base;
            ["producao", "setup", "parada"].forEach((c) => {
                if (!h[c]) return;
                const a = (h[c] / maior) * ALT_SOMA;
                topoBarra -= a;
                corpo.push(`<rect class="dia-${c} dia-soma-barra" x="${x0.toFixed(1)}" y="${topoBarra.toFixed(1)}" width="${larg.toFixed(1)}" height="${a.toFixed(1)}" data-dia-dica="${escapar(dica)}"/>`);
            });
        });
        const t = agregado.minutos, soma = t.producao + t.setup + t.parada;
        corpo.push(`<text class="dia-rotulo dia-valor" x="${W}" y="${base - ALT_SOMA / 2 + 4}" text-anchor="end">${soma ? Math.round((t.producao / soma) * 100) : 0}%</text>
            <line class="dia-soma-linha" x1="0" x2="${W}" y1="${base + 8}" y2="${base + 8}"/>`);
    }
    linhas.forEach((l) => {
        if (!l.maquina) {
            corpo.push(`<text class="dia-setor" x="0" y="${y + 16}">${escapar(l.setor)}</text>`);
            y += 24; return;
        }
        const yb = y + 9;
        corpo.push(`<g class="dia-maquina-link" data-apontamentos="${escapar(l.maquina)}" tabindex="0" role="button" aria-label="Ver os apontamentos da ${escapar(l.maquina)} no dia"><rect x="0" y="${y}" width="${LX - 6}" height="${alt}" fill="transparent"/><text class="dia-rotulo" x="0" y="${yb + 13}">${escapar(l.maquina)}</text><title>Ver os apontamentos do dia</title></g>`);
        l.trechos.forEach(([de, ate, classe, tipo, op]) => {
            const dica = `<b>${escapar(l.maquina)}</b> · ${escapar(NOMES_ETAPA_DIA[classe] || classe)}${tipo ? ` · ${escapar(tipo)}` : ""}<br>${horaDoDia(de)}–${horaDoDia(ate)} (${duracao(ate - de)})${op ? `<br>OP ${escapar(op)}` : ""}`;
            corpo.push(`<rect class="dia-${classe}" x="${x(de).toFixed(1)}" y="${yb}" width="${Math.max(x(ate) - x(de) - 0.6, 0.8).toFixed(1)}" height="18" rx="2" data-dia-dica="${escapar(dica)}"/>`);
        });
        (l.perdas.marcas || []).forEach(([m, pecas, codigo]) => {
            const xm = x(m).toFixed(1);
            corpo.push(`<path class="dia-marca-perda" d="M${xm - 4} ${yb - 8}h8l-4 6.5z" data-dia-dica="${escapar(`<b>${escapar(l.maquina)}</b> · perda lançada às ${horaDoDia(m)}<br>${formatarNumero(pecas)} peças${codigo ? ` · no código ${escapar(codigo)}` : ""}`)}"/>`);
        });
        const pct = Math.round((l.minutos.producao / 1440) * 100);
        corpo.push(`<text class="dia-rotulo dia-valor" x="${W}" y="${yb + 13}" text-anchor="end">${pct}%</text>`);
        y += alt;
    });
    return `<div class="dia-rolagem"><svg class="dia-svg dia-fita" viewBox="0 0 ${W} ${H}" role="img" aria-label="Linha do tempo do dia por máquina, das 6h às 6h">${corpo.join("")}</svg></div>`;
}

// ------------------------------------------------------------------ em que hora do dia (Paradas e Setup)

/** 24 barras, das 6h às 6h: o tempo do recorte somado por hora do dia de produção (analises.horas_do_dia). */
function svgHorasDoDia(h, classe, rotulo) {
    const W = 760, base = 150, topo = 18, esq = 8, larg = (W - esq * 2) / 24;
    const max = Math.max(1, ...h.minutos), total = h.minutos.reduce((a, b) => a + b, 0) || 1;
    const barras = h.minutos.map((m, i) => {
        const alt = (m / max) * (base - topo), x = esq + i * larg;
        const hora = (6 + i) % 24;
        return `<rect class="dia-${classe}" x="${(x + 2).toFixed(1)}" y="${(base - alt).toFixed(1)}" width="${(larg - 4).toFixed(1)}" height="${Math.max(alt, m ? 2 : 0).toFixed(1)}" rx="3"
            data-dia-dica="${escapar(`<b>${hora}h às ${(hora + 1) % 24}h</b><br>${duracao(m)} de ${rotulo} nesta hora, somando todas as máquinas e todos os dias do período · ${numeroBr((m / total) * 100, 0)}% do total`)}"/>
            ${i % 2 === 0 ? `<text class="dia-eixo" x="${(x + larg / 2).toFixed(1)}" y="${base + 18}" text-anchor="middle">${hora}h</text>` : ""}`;
    }).join("");
    const turno = (horas, nome) => { const x = esq + (horas - 6) * larg; return `<line class="dia-turno" x1="${x.toFixed(1)}" x2="${x.toFixed(1)}" y1="${topo - 6}" y2="${base}"><title>Troca de turno ${nome}</title></line>`; };
    return `<svg class="dia-svg dia-horas" viewBox="0 0 ${W} ${base + 26}" role="img" aria-label="${escapar(`${rotulo} em cada hora do dia, das 6h às 6h`)}">
        ${turno(14 + 20 / 60, "14h20")}${turno(22 + 35 / 60, "22h35")}${barras}<line class="dia-base" x1="${esq}" x2="${W - esq}" y1="${base}" y2="${base}"/></svg>`;
}

/** O visual pronto para Paradas e Setup: só aparece com tempo no recorte. */
function htmlVisualHorasDoDia(h, { classe, rotulo, dados }) {
    if (!h || !h.minutos.some((m) => m > 0)) return "";
    const pico = h.minutos.indexOf(Math.max(...h.minutos)), hora = (6 + pico) % 24;
    return htmlVisual("horas", "Em que hora do dia acontece?",
        `Cada barra soma o tempo daquela hora em todas as máquinas do filtro e em todos os dias do período (ex.: 30 máquinas × 12 dias = até 360 h numa barra). Das 6h às 6h. As linhas tracejadas são as trocas de turno (14h20 e 22h35).${h.alem ? ` ${duracao(h.alem)} passaram das 6h do dia seguinte e ficaram fora.` : ""}`,
        `<p class="dia-nota">Mais ${escapar(rotulo)} entre <b>${hora}h e ${(hora + 1) % 24}h</b>.</p>${svgHorasDoDia(h, classe, rotulo)}`,
        { classe: "visual-largo", origem: "producao", dados });
}

/** Linhas da tabela / Excel do visual "Em que hora do dia". */
function dadosDasHorasDoDia(h) {
    return { cabecalho: ["Hora", "Minutos"], linhas: h.minutos.map((m, i) => [`${(6 + i) % 24}h às ${(7 + i) % 24}h`, Math.round(m)]) };
}

// ------------------------------------------------------------------ ponte dos cartuchos

function svgPonteDia(p, W = 760) {
    const passos = [{ nome: "Potencial", v: p.potencial, tipo: "total", classe: "estimativa", dica: "ESTIMATIVA: produzido + o que o tempo parado e de setup teria feito na velocidade planejada" }];
    if (p.parada.cartuchos !== null) passos.push({ nome: "Paradas", v: -p.parada.cartuchos, classe: "parada", dica: `${duracao(p.parada.convertidos_min)} parados convertidos pela velocidade${p.parada.sem_velocidade_min ? `; ${duracao(p.parada.sem_velocidade_min)} sem OP ou sem velocidade ficaram fora` : ""}` });
    if (p.setup.cartuchos !== null) passos.push({ nome: "Setup", v: -p.setup.cartuchos, classe: "setup", dica: `${duracao(p.setup.convertidos_min)} de setup convertidos pela velocidade${p.setup.sem_velocidade_min ? `; ${duracao(p.setup.sem_velocidade_min)} sem OP ou sem velocidade ficaram fora` : ""}` });
    passos.push({ nome: "Produzido", v: p.produzido, tipo: "total", dica: "Tudo o que as máquinas fizeram (boas + perda)" });
    passos.push({ nome: "Perda", v: -p.perda, classe: "perda", dica: "Soma dos motivos de perda" });
    passos.push({ nome: "Peças boas", v: p.boas, tipo: "total", dica: "O que saiu bom" });
    const base = 250, topo = 34, esq = 10, max = Math.max(1, p.potencial), y = (v) => base - (v / max) * (base - topo);
    const faixa = (W - esq) / passos.length, larg = Math.min(86, faixa - 20);
    let acumulado = 0;
    const partes = [];
    passos.forEach((s, i) => {
        const x = esq + i * faixa + (faixa - larg) / 2;
        let y0, y1;
        if (s.tipo) { y0 = y(s.v); y1 = base; acumulado = s.v; } else { y0 = y(acumulado); y1 = y(acumulado + s.v); acumulado += s.v; }
        const dica = `<b>${s.nome}</b><br>${s.v < 0 ? "−" : ""}${formatarNumero(Math.abs(s.v))} cartuchos-equivalentes<br>${escapar(s.dica)}`;
        partes.push(`<rect class="dia-${s.classe || "total"}" x="${x.toFixed(1)}" y="${Math.min(y0, y1).toFixed(1)}" width="${larg.toFixed(1)}" height="${Math.max(Math.abs(y1 - y0), 1).toFixed(1)}" rx="3" data-dia-dica="${escapar(dica)}"/>`);
        if (i < passos.length - 1) partes.push(`<line class="dia-grade" x1="${(x + larg).toFixed(1)}" x2="${(x + faixa).toFixed(1)}" y1="${y(acumulado).toFixed(1)}" y2="${y(acumulado).toFixed(1)}"/>`);
        partes.push(`<text class="dia-rotulo dia-valor" x="${(x + larg / 2).toFixed(1)}" y="${(Math.min(y0, y1) - 8).toFixed(1)}" text-anchor="middle">${s.v < 0 ? "−" : ""}${compactoDia(Math.abs(s.v))}</text>
            <text class="dia-eixo" x="${(x + larg / 2).toFixed(1)}" y="${base + 20}" text-anchor="middle">${s.nome}</text>`);
    });
    partes.push(`<line class="dia-base" x1="${esq}" x2="${W}" y1="${base}" y2="${base}"/>`);
    return `<div class="dia-rolagem"><svg class="dia-svg dia-ponte" viewBox="0 0 ${W} 280" role="img" aria-label="Do potencial às peças boas, em cartuchos-equivalentes">${partes.join("")}</svg></div>`;
}

/**
 * O que ficou fora da régua, SEMPRE visível (R2 da evolução estratégica: o que muda se o número é confiável não fica
 * escondido no "?"). A primeira linha diz a cobertura; cada exclusão vem numa linha.
 */
function textoCoberturaDia(p) {
    const c = p.cobertura || {};
    const partes = [];
    if (c.folhas_sem_fator) partes.push(`${formatarNumero(c.folhas_sem_fator)} folhas sem fator de conversão`);
    if (c.guilhotina_cortadeira) partes.push(`${formatarNumero(c.guilhotina_cortadeira)} folhas da Guilhotina e da Cortadeira (não se sabe se o fator vale para folha cortada)`);
    if (c.kg) partes.push(`${formatarNumero(c.kg)} kg da Laminadora (kg não vira cartucho)`);
    if (c.indefinida) partes.push(`${formatarNumero(c.indefinida)} peças de setor sem unidade definida`);
    ["parada", "setup"].forEach((k) => {
        const t = p[k];
        if (t.cartuchos === null) partes.push(`${k === "parada" ? "Paradas" : "Setup"}: sem velocidade do Produção, a barra não aparece`);
        else if (t.sem_velocidade_min) partes.push(`${duracao(t.sem_velocidade_min)} de ${k === "parada" ? "parada" : "setup"} sem OP ou sem velocidade`);
    });
    const pct = c.pct_folhas !== undefined && c.pct_folhas !== null ? `${numeroBr(c.pct_folhas, 1)}% das folhas` : "";
    if (!partes.length) return pct ? `<p class="fora-da-conta"><b>Cobertura:</b> ${pct}, nada fora.</p>` : "";
    // A cobertura fica sempre à vista numa linha (R2); a lista do que ficou fora abre sozinha só na visão parcial.
    const parcial = c.pct_folhas !== undefined && c.pct_folhas !== null && c.pct_folhas < 80;
    return `<details class="fora-da-conta${parcial ? " parcial" : ""}" ${parcial ? "open" : ""}><summary><b>${parcial ? "Visão parcial · " : ""}Cobertura:</b> ${pct || "parcial"} · ${partes.length} ${partes.length === 1 ? "item fora" : "itens fora"}</summary>
        <ul>${partes.map((x) => `<li>${x}</li>`).join("")}</ul></details>`;
}

/** Com "Todos", uma ponte por setor (nunca a soma deles); com um setor, a ponte dele. */
function htmlPontesDia(v) {
    const varias = v.pontes_por_setor || [];
    if (!varias.length) return svgPonteDia(v.ponte) + textoCoberturaDia(v.ponte);
    return `<div class="dia-pontes">${varias.map((s) => `<div><h4 class="dia-subtitulo">${iconeMini(iconeDoSetor(s.setor))} ${escapar(s.setor)}</h4>${svgPonteDia(s.ponte, 400)}${textoCoberturaDia(s.ponte)}</div>`).join("")}</div>`;
}

// ------------------------------------------------------------------ ganho possível

function htmlGanhoDia(grupos, links) {
    if (!grupos.length) return '<p class="indisponivel">Nenhuma máquina acima da média do setor neste dia (ou setor com uma máquina só).</p>';
    return grupos.map((g) => {
        const unidade = nomeDaUnidade(g.unidade);
        const maior = Math.max(1, ...g.itens.map((i) => i.ganho));
        // A conta de cada máquina vai no balão (pedido do usuário, 2026-12-02: menos texto); a barra se divide em
        // "pela perda" e "pela parada", e só as 5 maiores ficam à vista.
        const linha = (i) => {
            const partes = [];
            if (i.pela_perda) partes.push(`Perda: perdeu ${formatarNumero(i.perda)} (${pct2(i.perda_pct)}); com a % do setor (${pct2(i.perda_pct_setor)}) perderia ${formatarNumero(i.perda - i.pela_perda)} → +${formatarNumero(i.pela_perda)}`);
            if (i.pela_parada) partes.push(`Parada: parou ${duracao(i.parada_min)}, média do setor ${duracao(i.parada_min_setor)} → ${duracao(i.parada_min - i.parada_min_setor)} a mais × ${formatarNumero(i.ritmo)} ${unidade}/h = +${formatarNumero(i.pela_parada)}`);
            const w = (v) => Math.max(0, (v || 0) / maior).toFixed(3);
            return `<li title="${escapar(partes.join("\n"))}">
                <span class="resumo-barra-nome">${linkResumo(hrefFichaMaquina(i.maquina), i.maquina)} <span class="texto-suave">${escapar(i.setor)}</span></span>
                <span class="resumo-barra-valor">+${formatarNumero(i.ganho)}</span>
                <span class="ganho-barra" aria-hidden="true"><i class="ganho-perda" style="--w:${w(i.pela_perda)}"></i><i class="ganho-parada" style="--w:${w(i.pela_parada)}"></i></span></li>`;
        };
        return `<h4 class="dia-subtitulo">≈ +${formatarNumero(g.total)} ${escapar(unidade)} no dia (estimativa)</h4>
        <ul class="resumo-barras">${g.itens.slice(0, 5).map(linha).join("")}</ul>
        ${g.itens.length > 5 ? `<details class="pauta-mais"><summary>Ver as outras ${g.itens.length - 5}</summary><ul class="resumo-barras">${g.itens.slice(5).map(linha).join("")}</ul></details>` : ""}`;
    }).join("");
}

// ------------------------------------------------------------------ as duas seções do Resumo

/**
 * O tempo lançado no dia (soma de todas as máquinas do recorte): uma régua dividida nos estados, com as horas e a %
 * de cada um. Os totais são os mesmos do relógio antigo (= Setup, Paradas dentro do turno e as horas da Performance).
 */
function htmlTempoLancadoDia(rel) {
    const t = rel.minutos, soma = t.producao + t.setup + t.parada;
    if (!soma) return "";
    const partes = [["producao", "Produção"], ["setup", "Setup"], ["parada", "Parada"]].filter(([c]) => t[c] > 0);
    const alem = rel.alem_das_6h, temAlem = alem.producao + alem.setup + alem.parada;
    return `<div class="tempo-lancado">
        <div class="tempo-barra" role="img" aria-label="${escapar(partes.map(([c, nome]) => `${nome} ${horasDoDia(t[c])}`).join(", "))}">
            ${partes.map(([c, nome]) => `<span class="dia-cor dia-${c}" style="flex-grow:${t[c]}" title="${escapar(`${nome}: ${horasDoDia(t[c])}`)}"></span>`).join("")}
        </div>
        <dl class="tempo-legenda">${partes.map(([c, nome]) => `<div class="tempo-${c}"><dt><i class="dia-cor dia-${c}" aria-hidden="true"></i>${nome}</dt>
            <dd><b>${horasDoDia(t[c])}</b> <span>${numeroBr((t[c] / soma) * 100, 0)}%</span></dd></div>`).join("")}</dl>
        ${temAlem ? `<p class="dia-nota">${duracao(temAlem)} passaram das 6h do dia seguinte: contam aqui e ficam fora da fita.</p>` : ""}
    </div>`;
}

/** Tempo de máquina (dentro do bloco do Resumo): a régua do tempo lançado e a fita com a soma na 1ª linha. */
function htmlTempoVisualDia(v) {
    const faltam = Object.keys(v.faltam || {}).length
        ? `<p class="dia-nota">Sem ${Object.keys(v.faltam).map((c) => NOMES_ETAPA_DIA[c] || c).join(", ")}: ${escapar(Object.values(v.faltam)[0])}</p>` : "";
    // Com muitas máquinas a fita virava uma parede: ficam à vista as 8 que mais tempo perderam (parada + setup), na
    // ordem de sempre; as outras abrem embaixo. Os apontamentos (clique no nome) valem para todas.
    const VISIVEIS = 8;
    const perdeu = (m) => (m.minutos.parada || 0) + (m.minutos.setup || 0) + (m.minutos.manutencao || 0);
    const destaque = new Set([...v.fita].sort((a, b) => perdeu(b) - perdeu(a)).slice(0, VISIVEIS).map((m) => m.maquina));
    const resto = v.fita.filter((m) => !destaque.has(m.maquina));
    const htmlResto = resto.length ? `<details class="pauta-mais dia-fita-resto"><summary>Ver as outras ${resto.length} máquinas</summary>${svgFitaDia(resto, { dia: v.dia })}</details>` : "";
    const htmlFita = svgFitaDia(v.fita.filter((m) => destaque.has(m.maquina)), { dia: v.dia, agregado: v.relogio });
    fitaDosApontamentos = { dia: v.dia, maquinas: new Map(v.fita.map((m) => [m.maquina, m])) };
    const ajudaFita = `${resto.length ? `Aqui ficam as ${VISIVEIS} máquinas que mais tempo ficaram em parada ou setup; as outras abrem embaixo. ` : ""}A primeira linha soma todas as máquinas em cada hora (a altura é o tempo lançado naquela hora). Depois, uma linha por máquina, das 6h às 6h: verde = produção, azul = setup, vermelho = parada, verde-escuro = manutenção (parada do grupo Manutenção do Produção). Vazio = fora do turno ou sem código lançado. As linhas tracejadas são as trocas de turno (14h20 e 22h35), só como referência: o turno é o que o Produção grava. Clique no nome da máquina para ver os apontamentos dela no dia.${v.perdas_lancadas ? " Triângulo = perda lançada naquele instante (aba Etapas)." : ""}`;
    return `${faltam}${htmlTempoLancadoDia(v.relogio)}
        <div class="dia-fita-topo"><h3>O que cada máquina fez, hora a hora ${htmlAjuda(ajudaFita)}</h3>
            ${legendaDia([["producao", "Produção"], ["setup", "Setup"], ["parada", "Parada"], ["manutencao", "Manutenção"], ...(v.perdas_lancadas ? [["marca-perda", "Perda lançada"]] : [])])}</div>
        ${htmlFita}${htmlResto}`;
}

/** O que o dia deixou de fazer: as estimativas, por último (calculado com premissa e estimativa, sempre com o selo). */
function htmlPotencialDia(v, links) {
    const ajudaPonte = `Da esquerda para a direita: o que daria para fazer (potencial), o que se perdeu parado e em setup, o que foi produzido, a perda e o que saiu bom. Tudo em cartuchos: folhas × cartuchos por folha da OP (o fator do Cartão atendido); o tempo vira cartuchos pela velocidade planejada da OP na máquina (a da Performance).${(v.pontes_por_setor || []).length ? " Um gráfico por setor: somar os setores contaria o mesmo cartucho em cada máquina." : ""}`;
    const ajudaGanho = `Se cada máquina tivesse a perda % e as horas paradas da média do setor no dia, quanto faria a mais. Perda: produzida × (perda % da máquina − a do setor), só com pelo menos ${formatarNumero(v.producao_minima)} peças. Parada: minutos acima da média do setor × o ritmo da máquina no dia. Cada unidade separada. Estimativa, não produção recuperável: a média do setor junta OPs e facas diferentes, então mostra onde olhar, não quanto se ganharia. Passe o mouse numa máquina para ver a conta dela.`;
    return `<section class="dia-visuais resumo-potencial" aria-labelledby="dia-titulo">
        <h2 id="dia-titulo" class="dia-titulo">O que o dia deixou de fazer</h2>
        <section class="cartao resumo-bloco dia-cartao"><h3>Da capacidade às peças boas ${htmlAjuda(ajudaPonte)} ${htmlNatureza("premissa", "Folhas viram cartuchos pelo fator do Cartão atendido; o tempo vira peças pela velocidade planejada (com o fator da diretoria). O potencial é estimativa.")}</h3>${htmlPontesDia(v)}
            ${legendaDia([["estimativa", "Potencial (estimativa)"], ["total", "Produzido e boas"], ["parada", "Parada"], ["setup", "Setup"], ["perda", "Perda"]])}</section>
        <section class="cartao resumo-bloco dia-cartao"><h3>Se cada máquina estivesse na média do setor ${htmlAjuda(ajudaGanho)} ${htmlNatureza("estimativa", "Quanto sairia a mais se a perda % e o tempo parado de cada máquina fossem os da média do setor no dia.")}</h3>
            ${legendaDia([["ganho-perda", "Pela perda"], ["ganho-parada", "Pela parada"]])}
            <details class="normal-como"><summary>Como a conta é feita</summary><ol class="texto-suave">
                <li>As máquinas são comparadas só com as do mesmo setor, no mesmo dia (setor com uma máquina só fica fora).</li>
                <li><b>Pela perda</b>: perda % do setor = perda do setor ÷ produzida do setor. Se a máquina perdeu mais que isso, o ganho = a perda dela − o que ela perderia com a % do setor (produzida dela × % do setor). Só máquinas com pelo menos ${formatarNumero(v.producao_minima)} produzidas.</li>
                <li><b>Pela parada</b>: média do setor = minutos parados dentro do turno ÷ máquinas do setor que trabalharam. Se a máquina parou mais, os minutos a mais × o ritmo dela no dia (produzida ÷ horas em produção) viram peças.</li>
                <li>Ganho = pela perda + pela parada. Máquina abaixo da média não entra (não tem "ganho negativo").</li>
                <li>Cada unidade separada (folhas, cartuchos, kg): nunca se somam.</li>
            </ol></details>
            ${htmlGanhoDia(v.ganho, links)}</section>
    </section>`;
}

/** Busca e desenha os visuais do dia no Resumo (`r` = a resposta do /api/resumo já desenhada). */
async function carregarVisuaisDia(r, planta) {
    const tempo = document.getElementById("resumo-tempo-visual");
    const area = document.getElementById("resumo-visuais");
    if (!area) return;
    const meu = ++pedidoVisuaisDia;
    try {
        const v = await Api.resumoVisuais(r.dia, planta, r.setor || "");
        if (meu !== pedidoVisuaisDia || !area.isConnected) return;
        zerarTentativasCarregando("dia-visuais");
        if (tempo) tempo.innerHTML = htmlTempoVisualDia(v);
        area.innerHTML = htmlPotencialDia(v, { ...linksDoResumo(r), temTodos: !r.setor });
    } catch (erro) {
        if (meu !== pedidoVisuaisDia) return;
        if (erro.carregando && tentarDeNovoCarregando("dia-visuais", () => carregarVisuaisDia(r, planta))) return;
        const texto = `<p class="indisponivel">Os visuais do dia não puderam ser montados: ${escapar(erro.message)}</p>`;
        if (tempo) tempo.innerHTML = texto;
        area.innerHTML = "";
    }
}

// Dica única que segue o mouse sobre qualquer [data-dia-dica] (o conteúdo já vem escapado).
document.addEventListener("pointermove", (evento) => {
    let dica = document.getElementById("dia-dica");
    const alvo = evento.target.closest && evento.target.closest("[data-dia-dica]");
    if (!alvo) { if (dica) dica.hidden = true; return; }
    if (!dica) {
        dica = document.createElement("div");
        dica.id = "dia-dica"; dica.className = "dia-dica"; dica.setAttribute("role", "status");
        document.body.appendChild(dica);
    }
    dica.innerHTML = alvo.getAttribute("data-dia-dica");
    dica.hidden = false;
    let x = evento.clientX + 14, y = evento.clientY + 14;
    if (x + dica.offsetWidth > innerWidth - 8) x = evento.clientX - dica.offsetWidth - 14;
    if (y + dica.offsetHeight > innerHeight - 8) y = evento.clientY - dica.offsetHeight - 14;
    dica.style.transform = `translate(${x}px, ${y}px)`;
});
