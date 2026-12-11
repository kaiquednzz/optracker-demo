/*
 * views_resumo.js - tela "Resumo do dia" (#/resumo?dia=2026-10-12&setor=Colagem): como foi um dia de produção (ontem,
 * por padrão), por setor ou de todos, com links para ver os detalhes em cada tela. Pedido do usuário (2026-10-28):
 * "apenas mostrar o resumo do dia de ontem, com links para ver detalhes: quantidade produzida, boa, perda, por setor
 * ou todos, horas paradas, setup total, maiores motivos de perda... com as informações mais claras e relevantes".
 * O fato do dia do GGD (Programa Impressora 24) saiu daqui ("tira de vez, depois revemos"); o código está no Git (commit e0de54e).
 *
 * Redesenho no Prelo (2026-11-21, "compreender rapidamente a situação do dia e decidir onde prestar atenção"):
 *   1. Leitura do dia: o dia numa frase + "Onde olhar" (o que saiu do normal, o motivo que mais pesou, a máquina
 *      que mais parou, as OPs encerradas), cada pista abrindo a tela já filtrada no dia.
 *   2. O dia no processo: a jornada da folha (etapas na ordem do processo, cada uma na sua unidade) com o instrumento
 *      comparando a perda % com a média dos 7 dias DO SETOR, e o tempo parado e de setup de cada etapa.
 *   3. Fora do normal: cada máquina × a própria faixa normal, numa régua (htmlForaDoNormal, views_chefias.js).
 *   4. Perdas do dia: motivos lançados e máquinas com mais perda %.
 *   5. Tempo de máquina: o tempo lançado (produção, setup, parada), a fita hora a hora com a soma de todas as
 *      máquinas na primeira linha, e as listas de paradas e setup (views_dia.js preenche o que vem de /resumo/visuais).
 *   6. O que o dia deixou de fazer: as estimativas (ponte e "se cada máquina estivesse na média do setor").
 * Cada fato aparece uma vez. A resposta vem de /api/resumo (backend/services/resumo.py, com as regras das telas de
 * origem: nada é recalculado aqui). Planta = a do cabeçalho (ou planta= no link). Setor = setor= no link.
 */

let resumoAtual = null;
let pedidoResumo = 0;      // número do último pedido ao /api/resumo (carregarResumo)

function htmlResumoEsqueleto(dia) {
    return `<div class="tela tela-resumo">
        <header class="resumo-topo">
            <h1>Resumo do dia</h1>
            <div class="resumo-dia-pilula" role="group" aria-label="Dia do resumo">
                <button type="button" class="botao-icone" data-acao="resumo-dia" data-passo="-1" title="Dia anterior" aria-label="Dia anterior">‹</button>
                <span class="resumo-dia-semana" id="resumo-dia-semana"></span>
                <input type="date" id="resumo-dia" class="resumo-dia" aria-label="Dia" value="${escapar(dia || "")}" min="${DATA_MINIMA_FILTRO}" max="${dataIsoLocal()}">
                <button type="button" class="botao-icone" data-acao="resumo-dia" data-passo="1" title="Dia seguinte" aria-label="Dia seguinte">›</button>
            </div>
            ${htmlImprimirPauta()}
        </header>
        <div id="resumo-setores" class="resumo-setores"></div>
        <div id="resumo-conteudo"><div class="esqueleto esqueleto-tabela"></div></div>
    </div>`;
}

/** Links do resumo: as telas de detalhe no dia, com a planta e o setor do resumo. */
function linksDoResumo(r) {
    const planta = r.planta ? `&planta=${encodeURIComponent(Planta.efetiva(""))}` : "";
    const setor = r.setor ? `&setor=${encodeURIComponent(r.setor)}` : "";
    const periodo = `periodo=dia&periodo_de=${r.dia}&periodo_ate=${r.dia}`;
    return {
        doDia: (rota, extra = "") => `#/${rota}?${periodo}${planta}${setor}${extra}`,
        // Uma máquina: sem o setor (a máquina já diz) e em todas as plantas (nada some).
        daMaquina: (rota, maquina, extra = "") => `#/${rota}?${periodo}&maquina=${encodeURIComponent(maquina)}${sufixoTodasAsPlantas()}${extra}`,
    };
}

function linkResumo(href, texto) {
    return `<a href="${href}">${escapar(texto)}</a>`;
}

function horasDoDia(minutos) {
    return minutos === null || minutos === undefined ? "-" : horasMinutos(minutos / 60);
}

// ------------------------------------------------------------------ seletor de setor

/** Todos | Impressoras | Colagem...: setor sem produção no dia fica apagado (continua escolhível). */
function htmlSeletorSetores(r) {
    if (!r.setores || !r.setores.length) return "";
    const pedidos = r.setor ? r.setor.split("|") : [];
    const trabalhou = new Map((r.por_setor || []).map((s) => [s.setor, !!s.producao]));
    const botao = (valor, rotulo, ativo, dica = "") => {
        const parado = valor && trabalhou.has(valor) && !trabalhou.get(valor);
        return `<button type="button" class="segmento ${ativo ? "ativo" : ""} ${parado ? "sem-producao" : ""}" data-acao="resumo-setor"
        data-valor="${escapar(valor)}" aria-pressed="${ativo}" title="${escapar([dica, parado ? "sem produção neste dia" : ""].filter(Boolean).join(" · "))}">${iconeMini(iconeDoSetor(valor))}${escapar(rotulo)}</button>`;
    };
    return `<div class="segmentos" role="group" aria-label="Setor">
        ${botao("", "Todos", !r.setor)}
        ${r.setores.map((s) => botao(s.nome, s.nome, pedidos.includes(s.nome), s.detalhe)).join("")}
    </div>`;
}

// ------------------------------------------------------------------ 1. leitura do dia

/**
 * Comparação por extenso com a média dos 7 dias: "acima da média dos 7 dias (1,90%)". Só a taxa (pct: perda %) diz
 * se é favorável ou desfavorável; volume (produzida) depende da demanda e fica neutro (C4 da evolução estratégica).
 */
function compmatrizoDoDia(valor, media, { menorMelhor = false, pct = false } = {}) {
    if (valor === null || valor === undefined || media === null || media === undefined || !media) return null;
    if (pct) {
        const diferenca = Math.round((valor - media) * 100) / 100;
        if (!diferenca) return { texto: "igual à média dos 7 dias", classe: "" };
        const melhor = (diferenca < 0) === menorMelhor;
        return { texto: `${melhor ? "abaixo" : "acima"} da média dos 7 dias (${numeroBr(media, 2)}%)`, classe: melhor ? "bom" : "ruim" };
    }
    const rel = Math.round(((valor - media) / media) * 100);
    if (!rel) return { texto: "igual à média dos 7 dias", classe: "" };
    const subiu = rel > 0;
    return { texto: `${Math.abs(rel)}% ${subiu ? "acima" : "abaixo"} da média dos 7 dias`, classe: "" };
}

/** O número fora do normal que mais pesa numa máquina: o que mais se afastou, primeiro os "acima" (pior). */
function piorForaDoNormal(item) {
    const metricas = [["perda", "perda %", "perdas", (v) => `${numeroBr(v, 2)}%`], ["paradas", "horas paradas", "paradas", horasMinutos],
        ["setup", "horas de setup", "setup", horasMinutos]];
    return metricas.map(([chave, nome, rota, formato]) => ({ m: item[chave], nome, rota, formato }))
        .filter((x) => x.m && x.m.estado !== "dentro")
        .sort((a, b) => (a.m.estado === "acima" ? 0 : 1) - (b.m.estado === "acima" ? 0 : 1)
            || Math.abs(b.m.valor - b.m.media) / (b.m.desvio || 1) - Math.abs(a.m.valor - a.m.media) / (a.m.desvio || 1))[0] || null;
}

/** Até 4 pistas de "Onde olhar": só fatos do dia, cada uma abrindo a tela já filtrada. */
function pistasDoDia(r, links) {
    const pistas = [];
    const fn = r.fora_do_normal;
    (fn ? fn.fora : []).map((i) => ({ i, x: piorForaDoNormal(i) })).filter(({ x }) => x && x.m.estado === "acima").slice(0, 2)
        .forEach(({ i, x }) => pistas.push({ rotulo: `Fora do normal · ${x.nome}`, valor: i.maquina, codigo: true,
            detalhe: `${x.formato(x.m.valor)} · normal até ${x.formato(x.m.faixa[1])}`, href: links.daMaquina(x.rota, i.maquina) }));
    // Com vários setores: o motivo do setor de maior perda % (o mesmo da frase); com um setor, o maior dele.
    const porSetor = !r.setor && new Set((r.motivos || []).map((m) => m.setor)).size > 1;
    const comPct = (r.por_setor || []).filter((s) => s.producao && s.perda && s.perda_pct !== null);
    const setorMaior = porSetor && comPct.length ? comPct.reduce((a, b) => (b.perda_pct > a.perda_pct ? b : a)).setor : null;
    const motivo = (setorMaior && (r.motivos || []).find((m) => m.setor === setorMaior)) || (r.motivos || [])[0];
    if (motivo) {
        pistas.push({ rotulo: `Motivo que mais pesou${porSetor && motivo.setor ? ` · ${motivo.setor}` : ""}`, valor: motivo.nome, codigo: true,
            detalhe: `${formatarPercentual(motivo.pct || 0)} da perda${porSetor ? " do setor" : ""}`,
            href: links.doDia("perdas", `&motivo=${encodeURIComponent(motivo.nome)}${porSetor && motivo.setor ? `&setor=${encodeURIComponent(motivo.setor)}` : ""}`) });
    }
    const parou = r.paradas && r.paradas.maquinas[0];
    if (parou && !pistas.some((x) => x.valor === parou.nome && x.rotulo.includes("paradas"))) {
        pistas.push({ rotulo: "Mais tempo parada", valor: parou.nome, codigo: true, detalhe: `${duracao(parou.minutos)} dentro do turno`,
            href: links.daMaquina("paradas", parou.nome) });
    }
    const e = r.entregas;
    if (e && e.encerradas) {
        pistas.push({ rotulo: "OPs encerradas no ERP", valor: formatarNumero(e.encerradas),
            detalhe: e.lead_media !== null ? `${dias(e.lead_media)} da emissão ao encerramento, em média` : "no dia", href: links.doDia("entregas") });
    }
    return pistas.slice(0, 4);
}

/** Um número grande do placar: rótulo, valor e uma linha curta (a comparação com seta, quando há). */
function htmlPlacarResumo(rotulo, valor, sub = "", { classe = "", href = "", dica = "" } = {}) {
    const corpo = `<span class="placar-rotulo">${rotulo}</span><b class="placar-valor">${valor}</b>${sub ? `<span class="placar-sub ${classe}">${sub}</span>` : ""}`;
    return href ? `<a class="placar-item" href="${href}" title="${escapar(dica)}">${corpo}</a>` : `<div class="placar-item" title="${escapar(dica)}">${corpo}</div>`;
}

/**
 * O dia em números grandes (pedido do usuário, 2026-12-02: "menos texto, mais direto, mais visual"): o que era uma
 * frase longa virou um placar; só fatos da resposta. Ao lado/embaixo, os destaques do dia. Nível 1 (marcas de corte).
 */
function htmlLeituraDoDia(r, links) {
    const p = r.producao;
    const pctTxt = (v) => `${numeroBr(v, 2)}%`;
    const seta = (comp) => (comp && comp.classe ? `${comp.classe === "bom" ? "▼" : "▲"} ` : "");
    const placar = [];
    let contexto = "";
    if (!p.producao) {
        contexto = "Nenhuma produção lançada neste dia.";
    } else if (!r.setor) {
        const trab = (r.por_setor || []).filter((s) => s.producao);
        contexto = `${trab.length === 1 ? `Só ${escapar(trab[0].setor)} trabalhou` : `${trab.length} setores trabalharam`} · ${contagem(p.maquinas, "máquina", "máquinas")} · ${contagem(p.ops, "OP", "OPs")}`;
        const comPct = trab.filter((s) => s.perda_pct !== null && s.perda_pct !== undefined);
        if (comPct.length) {
            const maior = comPct.reduce((a, b) => (b.perda_pct > a.perda_pct ? b : a));
            const ref = maior.referencia && maior.referencia.perda_pct;
            const comp = ref !== null && ref !== undefined ? compmatrizoDoDia(maior.perda_pct, ref, { menorMelhor: true, pct: true }) : null;
            placar.push(htmlPlacarResumo(`Maior perda % · <b>${escapar(maior.setor)}</b>`, pctTxt(maior.perda_pct),
                comp ? `${seta(comp)}${escapar(comp.texto.replace("média dos 7 dias", "média dos 7 dias do setor"))}` : "", { classe: comp ? comp.classe : "" }));
        }
    } else {
        const unidade = p.por_etapa && p.por_etapa.length === 1 ? nomeDaUnidade(p.por_etapa[0].unidade) : "peças";
        const ref = r.referencia;
        const comp = ref ? compmatrizoDoDia(p.perda_pct, ref.perda_pct, { menorMelhor: true, pct: true }) : null;
        contexto = `<b>${escapar(r.setor)}</b> · ${contagem(p.maquinas, "máquina", "máquinas")} · ${contagem(p.ops, "OP", "OPs")}`;
        placar.push(htmlPlacarResumo(`Produzida · ${escapar(unidade)}`, compactoDia(p.producao), "", { dica: `${formatarNumero(p.producao)} ${unidade}` }));
        placar.push(htmlPlacarResumo("Perda", p.perda_pct === null ? "-" : pctTxt(p.perda_pct), comp ? `${seta(comp)}${escapar(comp.texto)}` : "", { classe: comp ? comp.classe : "" }));
    }
    const pa = r.paradas, st = r.setup;
    if (p.producao && pa) {
        placar.push(htmlPlacarResumo("Paradas no turno", horasDoDia(pa.minutos), pa.nao_identificada.minutos ? `${duracao(pa.nao_identificada.minutos)} sem motivo` : "",
            { href: links.doDia("paradas") }));
    }
    if (p.producao && st) placar.push(htmlPlacarResumo("Setup", horasDoDia(st.minutos), st.blocos ? contagem(st.blocos, "bloco", "blocos") : "", { href: links.doDia("setup") }));
    const fn = r.fora_do_normal;
    if (p.producao && fn && (fn.fora.length || fn.dentro.length)) {
        placar.push(htmlPlacarResumo("Fora do normal", String(fn.fora.length), fn.fora.length === 1 ? "máquina" : "máquinas", { dica: "Máquinas que saíram da faixa normal delas (7 dias anteriores)" }));
    }
    const pistas = pistasDoDia(r, links);
    const dia = `${r.dia_semana ? `${r.dia_semana}, ` : ""}${dataBr(r.dia).slice(0, 5)}`;
    return `<section class="cartao leitura leitura-dia" aria-label="Leitura do dia">
        <div class="leitura-texto">
            <span class="leitura-rotulo"><span class="marca-registro" aria-hidden="true"></span>Leitura · ${escapar(dia)}</span>
            <p class="leitura-frase leitura-contexto">${contexto}</p>
            ${placar.length ? `<div class="placar">${placar.join("")}</div>` : ""}
        </div>
        ${pistas.length ? `<nav class="leitura-pistas" aria-label="Destaque 01s do dia"><span class="leitura-subtitulo">Destaque 01s do dia</span>${pistas.map(htmlPistaLeitura).join("")}</nav>` : ""}
    </section>`;
}

// ------------------------------------------------------------------ 2. o dia no processo

/**
 * A jornada do dia: em "Todos", os setores que produziram, na ordem do processo (por_setor, os mesmos números do setor
 * pedido sozinho); com um setor, só ele. Cada etapa compara a perda % com a média dos 7 dias DO SETOR (a mesma
 * referência do setor escolhido sozinho) e traz o tempo parado e o de setup do dia.
 */
function htmlProcessoDoDia(r) {
    const p = r.producao;
    if (!p.producao) return "";
    const tempo = (e) => [["Horas paradas", horasDoDia(e.paradas_min)], ["Setup", horasDoDia(e.setup_min)]];
    const acao = (setor) => `data-acao="resumo-setor" data-valor="${escapar(setor)}" title="Ver só ${escapar(setor)}"`;
    if (r.setor) {
        const etapa = (p.por_etapa && p.por_etapa[0]) || {};
        const e = { setor: r.setor, unidade: etapa.unidade, producao: p.producao, pecas_boas: p.pecas_boas, perda: p.perda, perda_pct: p.perda_pct,
            paradas_min: r.paradas ? r.paradas.minutos : null, setup_min: r.setup ? r.setup.minutos : null };
        const ref = r.referencia;
        return `<section class="cartao resumo-bloco resumo-processo">${htmlPorEtapa([e], {
            titulo: "O dia no processo", anteriores: [{ setor: r.setor, perda_pct: ref ? ref.perda_pct : null }], nomeAntes: "a média dos 7 dias",
            extras: (x) => [...tempo(x), ...(ref ? [["Produzida (média 7 dias)", formatarNumero(ref.producao_media)]] : [])],
            acaoSetor: () => 'data-acao="resumo-setor" data-valor="" title="Voltar para todos os setores"' })}</section>`;
    }
    const itens = (r.por_setor || []).slice().sort((a, b) => (a.ordem ?? 99) - (b.ordem ?? 99) || b.producao - a.producao);
    const trab = itens.filter((s) => s.producao);
    if (!trab.length) return "";
    const parados = itens.filter((s) => !s.producao).map((s) => s.setor);
    return `<section class="cartao resumo-bloco resumo-processo">${htmlPorEtapa(trab, {
        titulo: "O dia no processo", anteriores: trab.map((s) => ({ setor: s.setor, perda_pct: s.referencia ? s.referencia.perda_pct : null })),
        nomeAntes: "a média dos 7 dias", extras: tempo, acaoSetor: acao,
        rodape: parados.length ? `Sem produção neste dia: ${parados.join(", ")}.` : "" })}</section>`;
}

// ------------------------------------------------------------------ 4. perdas do dia

/** Barrinhas: nome (link), valor e uma barra proporcional ao maior da lista. */
function htmlBarrasResumo(itens, { valor, texto, href, cor = "perda" }) {
    const maior = Math.max(0, ...itens.map(valor)) || 1;
    return `<ul class="resumo-barras">${itens.map((i) => `<li>
        <span class="resumo-barra-nome">${linkResumo(href(i), i.nome)}</span><span class="resumo-barra-valor">${texto(i)}</span>
        <span class="resumo-barra cor-${cor}" aria-hidden="true"><i style="--w:${Math.max(0.03, valor(i) / maior).toFixed(3)}"></i></span>
    </li>`).join("")}</ul>`;
}

/**
 * Rosca: a parte de cada item no total (só para itens que se somam, na mesma unidade). Tons neutros do mais escuro
 * (o que mais pesa) ao mais claro; o 6º em diante vira "Outros". A legenda ao lado leva o nome, o número e o link.
 */
function htmlRoscaResumo(itens, total, centro, rotuloCentro) {
    const ordenados = itens.filter((i) => i.valor > 0).sort((a, b) => b.valor - a.valor);
    if (!ordenados.length) return "";
    const fatias = ordenados.slice(0, 5).map((i, n) => ({ ...i, cor: `m-cor-${n + 1}` }));
    // A API manda só os maiores: o resto até o total (a perda do dia) é "Outros", para a rosca não mentir a parte.
    const resto = Math.max(0, total - fatias.reduce((s, i) => s + i.valor, 0));
    if (resto > total * 0.005) fatias.push({ nome: "Outros", valor: resto, cor: "m-cor-outros", texto: formatarNumero(resto) });
    const soma = fatias.reduce((s, i) => s + i.valor, 0), R = 42, C = 2 * Math.PI * R;
    let andado = 0;
    const arcos = fatias.map((f) => {
        const t = (f.valor / soma) * C, d = `<circle class="rosca-fatia ${f.cor}" r="${R}" cx="60" cy="60" stroke-dasharray="${Math.max(t - 1.2, 0.5).toFixed(2)} ${C.toFixed(2)}" stroke-dashoffset="${(-andado).toFixed(2)}"><title>${escapar(`${f.nome}: ${f.texto}`)}</title></circle>`;
        andado += t;
        return d;
    }).join("");
    return `<div class="rosca"><svg viewBox="0 0 120 120" role="img" aria-label="${escapar(fatias.map((f) => `${f.nome} ${f.texto}`).join(", "))}">
            <g transform="rotate(-90 60 60)">${arcos}</g>
            <text class="rosca-centro" x="60" y="60" text-anchor="middle">${escapar(centro)}</text><text class="rosca-centro-rotulo" x="60" y="76" text-anchor="middle">${escapar(rotuloCentro)}</text></svg>
        <ul class="rosca-legenda">${fatias.map((f) => `<li><i class="${f.cor}" aria-hidden="true"></i><span class="rosca-nome">${f.href ? linkResumo(f.href, f.nome) : escapar(f.nome)}</span><span class="rosca-valor">${escapar(f.texto)}</span></li>`).join("")}</ul>
    </div>`;
}

/** Um bloco da tela: título, o link "ver tudo" à direita do título e as colunas. */
function htmlBlocoResumo(titulo, link, rotulo, colunas, { classe = "", ajuda = "" } = {}) {
    return `<section class="cartao resumo-bloco ${classe}">
        <header class="resumo-bloco-topo"><h2>${titulo}${ajuda ? htmlAjuda(ajuda) : ""}</h2>${link ? `<a class="resumo-bloco-link" href="${link}">${rotulo} <span aria-hidden="true">→</span></a>` : ""}</header>
        <div class="resumo-colunas">${colunas.filter(Boolean).map((c) => `<div class="resumo-coluna">${c}</div>`).join("")}</div>
    </section>`;
}

function htmlPerdasDoDia(r, links) {
    const p = r.producao;
    if (!p.producao) return "";
    const doDia = links.doDia;
    const subtitulo = (texto, ajuda = "") => `<h3>${texto}${ajuda ? htmlAjuda(ajuda) : ""}</h3>`;
    // Vários setores no dia (R1): o maior motivo de CADA setor, comparado pela % da perda do próprio setor (peças de
    // setores diferentes não se somam nem se comparam).
    const porSetor = new Set(r.motivos.map((m) => m.setor)).size > 1;
    const unidadeDe = (m) => (m.unidade ? nomeDaUnidade(m.unidade) : "peças");
    const hrefMotivo = (m) => doDia("perdas", `&motivo=${encodeURIComponent(m.motivo || m.nome)}${porSetor && m.setor ? `&setor=${encodeURIComponent(m.setor)}` : ""}`);
    // Um setor: os motivos somam a perda dele, então cabem numa rosca. Vários: % de setores diferentes = barras.
    const motivos = !r.motivos.length ? '<p class="indisponivel">Sem perda registrada neste dia.</p>' : !porSetor
        ? `${subtitulo("Maiores motivos de perda", "O motivo é o que o operador lançou no Produção, não a causa.")}
        ${htmlRoscaResumo(r.motivos.map((m) => ({ nome: m.nome, valor: m.perda, href: hrefMotivo(m),
            texto: `${formatarNumero(m.perda)} ${unidadeDe(m)} · ${formatarPercentual(m.pct || 0)}` })), p.perda, compactoDia(p.perda), "perdidas")}`
        : `${subtitulo("Maior motivo lançado de cada setor", "O motivo é o que o operador lançou no Produção, não a causa.")}
        ${htmlBarrasResumo(r.motivos.map((m) => ({ ...m, nome: porSetor ? `${m.setor} · ${m.nome}` : m.nome, motivo: m.nome })), {
            valor: (m) => (porSetor ? m.pct || 0 : m.perda),
            texto: (m) => `${formatarNumero(m.perda)} ${unidadeDe(m)} · ${formatarPercentual(m.pct || 0)}${porSetor ? " do setor" : ""}`,
            href: hrefMotivo })}`;
    const maquinas = r.piores_maquinas.length ? `${subtitulo("Máquinas com mais perda %", `Só as que produziram pelo menos ${formatarNumero(r.producao_minima)} peças no dia (Configurações).`)}
        ${htmlBarrasResumo(r.piores_maquinas, { valor: (m) => m.perda_pct, texto: (m) => `${pct2(m.perda_pct)} · ${formatarNumero(m.perda)} perdidas`,
            href: (m) => links.daMaquina("perdas", m.nome) })}` : "";
    return htmlBlocoResumo("Perdas do dia", p.perda ? doDia("perdas") : "", "Ver as perdas do dia", [motivos, maquinas]);
}

// ------------------------------------------------------------------ 5. tempo de máquina

/** As listas de paradas e setup (do /api/resumo); o tempo lançado e a fita chegam depois em #resumo-tempo-visual. */
function htmlTempoDoDia(r, links) {
    if (!r.producao.producao && !(r.paradas && r.paradas.minutos)) return "";
    const doDia = links.doDia;
    const pa = r.paradas, st = r.setup;
    const vazio = (texto) => `<p class="indisponivel">${texto}</p>`;
    const colParadas = pa ? (pa.tipos.length ? `<h3>Maiores motivos de parada</h3>${htmlBarrasResumo(pa.tipos, { valor: (t) => t.minutos, texto: (t) => duracao(t.minutos), cor: "parada",
        href: (t) => doDia("paradas", `&parada=${encodeURIComponent(t.nome)}`) })}` : vazio("Nenhuma parada registrada neste dia.")) : "";
    const colMaquinas = pa && pa.maquinas.length ? `<h3>Máquinas que mais pararam</h3>${htmlBarrasResumo(pa.maquinas, { valor: (m) => m.minutos,
        texto: (m) => duracao(m.minutos), cor: "parada", href: (m) => links.daMaquina("paradas", m.nome) })}` : "";
    const colSetup = st ? (st.minutos ? `<h3>Setup por tipo</h3>${htmlBarrasResumo(st.tipos || [], { valor: (t) => t.minutos, texto: (t) => duracao(t.minutos), cor: "setup",
        href: (t) => doDia("setup", `&tipo=${encodeURIComponent(t.nome)}`) })}
        <a class="resumo-bloco-link resumo-coluna-link" href="${doDia("setup")}">Ver o setup do dia <span aria-hidden="true">→</span></a>` : vazio("Nenhum setup registrado neste dia.")) : "";
    return `<section class="cartao resumo-bloco resumo-tempo">
        <header class="resumo-bloco-topo"><h2>Tempo de máquina</h2>${pa && pa.minutos ? `<a class="resumo-bloco-link" href="${doDia("paradas")}">Ver as paradas do dia <span aria-hidden="true">→</span></a>` : ""}</header>
        <div id="resumo-tempo-visual">${r.producao.producao ? '<div class="esqueleto esqueleto-tabela"></div>' : ""}</div>
        <div class="resumo-colunas resumo-colunas-3">${[colParadas, colMaquinas, colSetup].filter(Boolean).map((c) => `<div class="resumo-coluna">${c}</div>`).join("")}</div>
    </section>`;
}

// ------------------------------------------------------------------ a tela

function htmlResumo(r) {
    const links = linksDoResumo(r);
    const p = r.producao;
    const aviso = r.ultimo_dia_com_dados < r.dia
        ? `<div class="aviso-erro" role="status">O Produção ainda não tem dados de ${escapar(dataBr(r.dia))}: vai até ${escapar(dataBr(r.ultimo_dia_com_dados))}. Escolha outro dia nas setas.</div>`
        : !p.producao ? '<div class="aviso-erro" role="status">Nenhuma produção lançada neste dia (sem dados, ou o dia ainda não foi apontado). Escolha outro dia nas setas.</div>' : "";
    // A ordem da reunião diária (pauta do Anderson, 2026-11-30): geral → potencial → onde olhar → detalhe. Cada bloco
    // com data-pauta-bloco pode ficar fora do papel (Imprimir pauta, views_pauta.js).
    const bloco = (nome, html) => `<div class="pauta-bloco" data-pauta-bloco="${nome}">${html}</div>`;
    if (!p.producao) return `${aviso}${htmlLeituraDoDia(r, links)}${htmlTempoDoDia(r, links)}`;
    return `${aviso}
        ${bloco("geral", `${htmlNivelPauta(1, "Análise geral")}${htmlLeituraDoDia(r, links)}${htmlProcessoDoDia(r)}<div id="pauta-geral"><div class="esqueleto esqueleto-tabela"></div></div>`)}
        ${bloco("potencial", `${htmlNivelPauta(2, "Potencial produtivo")}<div id="resumo-visuais"><div class="esqueleto esqueleto-tabela"></div></div>`)}
        ${bloco("onde", `${htmlNivelPauta(3, "Onde olhar?")}<div id="pauta-onde"></div>${htmlForaDoNormal(r, links)}
            ${bloco("perdas", htmlPerdasDoDia(r, links))}${bloco("tempo", htmlTempoDoDia(r, links))}`)}
        ${bloco("detalhe", `${htmlNivelPauta(4, "Detalhe")}<div id="pauta-detalhe"></div>`)}
        <p class="pauta-pe" id="pauta-pe" aria-hidden="true"></p>`;
}

/** Busca o resumo e desenha (o seletor de setor fica fora do conteúdo: a pílula desliza sem ser apagada). */
async function carregarResumo() {
    const { params } = lerRota();
    const area = document.getElementById("resumo-conteudo");
    if (!area) return;
    // Cada pedido ganha um número: trocando de setor rápido, a resposta mais lenta de um setor anterior não
    // pode desenhar por cima da do setor escolhido por último.
    const meuPedido = ++pedidoResumo;
    try {
        const r = await Api.resumo(params.get("dia") || "", Planta.efetiva(params.get("planta") || ""), params.get("setor") || "");
        if (meuPedido !== pedidoResumo || !area.isConnected) return;
        zerarTentativasCarregando("resumo");
        resumoAtual = r;
        document.getElementById("resumo-dia").value = r.dia;
        document.getElementById("resumo-dia-semana").textContent = r.dia_semana || "";
        document.getElementById("resumo-setores").innerHTML = htmlSeletorSetores(r);
        area.innerHTML = htmlResumo(r);
        if (r.producao.producao) {
            carregarVisuaisDia(r, Planta.efetiva(params.get("planta") || ""));
            carregarPauta(r, Planta.efetiva(params.get("planta") || ""));
        }
    } catch (erro) {
        if (meuPedido !== pedidoResumo) return;
        if (erro.carregando && tentarDeNovoCarregando("resumo", carregarResumo)) return;
        area.innerHTML = htmlMensagem({ titulo: "Não foi possível montar o resumo", texto: erro.message, botao: "Tentar novamente", acao: "recarregar" });
    }
}

/** Troca o dia (pelo campo ou pelos botões ‹ ›): fica no link, para mandar o resumo de um dia a um colega. */
function irParaDiaDoResumo(dia) {
    const { params } = lerRota();
    if (dia) params.set("dia", dia); else params.delete("dia");
    navegar(`/resumo${params.toString() ? `?${params}` : ""}`);
}

/**
 * Troca o setor (seletor ou nome na jornada): fica no link, sem redesenhar a tela inteira (sem esqueleto): o hash
 * muda pelo histórico e só o conteúdo é trocado. Voltar no navegador refaz pelo roteador.
 */
function irParaSetorDoResumo(setor) {
    const { params } = lerRota();
    if (setor) params.set("setor", setor); else params.delete("setor");
    if (resumoAtual && !params.get("dia")) params.set("dia", resumoAtual.dia);
    history.pushState(null, "", `#/resumo${params.toString() ? `?${params}` : ""}`);
    carregarResumo();
}

function passoDoResumo(passo) {
    const atual = (resumoAtual && resumoAtual.dia) || dataIsoLocal(1);
    const d = new Date(`${atual}T12:00:00`);
    d.setDate(d.getDate() + passo);
    irParaDiaDoResumo(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`);
}

document.addEventListener("change", (evento) => {
    if (evento.target.id === "resumo-dia" && dataDigitadaCompleta(evento.target.value)) irParaDiaDoResumo(evento.target.value);
});
