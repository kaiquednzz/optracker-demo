/*
 * views_chefias.js - os visuais para as chefias (modelo aprovado em docs/ideias/2026-11-10-visuais-chefias.html):
 *   Rendimento da OP e OP entre as irmãs (página da OP), Fora do normal (Resumo do dia) e Problemas que voltam
 *   (telas Perdas e Paradas). SVG/HTML feitos à mão; a dica é o title de cada marca; cores só por token (chefias.css).
 * Os números vêm prontos da API (analisador._rendimento/_irmas, resumo.fora_do_normal, perdas.recorrencia):
 * aqui só se desenha. Nunca somar unidades diferentes; sem mediana.
 */

/** "1.135 folhas" (unidade não definida = só o número). */
function qtdNaUnidade(valor, unidade) {
    return `${formatarNumero(valor)}${unidade ? ` ${nomeDaUnidade(unidade)}` : ""}`;
}

/* ------------------------------------------------------------ Rendimento da OP */

function htmlPassagemRendimento(ps, unidade) {
    if (!ps) return "";
    const seta = (texto, dica) => `<div class="rend-passagem" title="${escapar(dica)}"><span aria-hidden="true">→</span><small>${texto}</small></div>`;
    if (ps.tipo === "mesma_unidade") {
        return seta(`${ps.diferenca >= 0 ? "+" : "−"}${formatarNumero(Math.abs(ps.diferenca))}`,
            `Saíram ${qtdNaUnidade(ps.saiu, unidade)} boas da etapa anterior e entraram ${qtdNaUnidade(ps.entrou, unidade)} nesta.`);
    }
    if (ps.tipo === "conversao") {
        return seta(`× ${numeroBr(ps.fator, ps.fator % 1 ? 2 : 0)}`,
            `${formatarNumero(ps.saiu_folhas)} folhas boas × ${numeroBr(ps.fator, 2)} cartuchos por folha (cadastro da estrutura) = ${formatarNumero(ps.saiu)} cartuchos; entraram ${formatarNumero(ps.entrou)} na colagem (${ps.diferenca >= 0 ? "+" : "−"}${formatarNumero(Math.abs(ps.diferenca))}).`);
    }
    if (ps.tipo === "sem_fator") {
        return seta("sem fator", `${formatarNumero(ps.saiu_folhas)} folhas boas e ${formatarNumero(ps.entrou)} cartuchos na entrada: sem o fator de cartuchos por folha desta OP, as duas pontas não são ligadas.`);
    }
    return seta("·", "Unidades ou formatos diferentes (Guilhotina, Cortadeira, kg ou unidade não definida): as duas etapas não são ligadas.");
}

function htmlRendimentoOP(op) {
    const r = op.rendimento;
    if (!r || !r.etapas.length) return "";
    const etapas = r.etapas.map((e) => {
        const boasPct = e.entrou ? Math.max(0, Math.min(100, (e.boas / e.entrou) * 100)) : 0;
        const nome = e.setor || e.maquinas[0];
        return `${htmlPassagemRendimento(e.passagem, e.unidade)}<div class="rend-etapa">
            <div class="rend-nome">${iconeMini(e.setor ? iconeDoSetor(e.setor) : ICONES_FABRICA.maquina)}<b>${escapar(nome)}</b></div>
            <small class="texto-suave">${escapar(e.maquinas.join(", "))} · ${escapar(nomeDaUnidade(e.unidade))}</small>
            <div class="rend-numero" title="Entrou (produzida no sistema de produção)">${formatarNumero(e.entrou)}<small> entrou</small></div>
            <div class="rend-barra" role="img" aria-label="${escapar(`${nome}: ${numeroBr(boasPct, 1)}% boas`)}"
                title="${escapar(`${formatarNumero(e.boas)} boas e ${formatarNumero(e.perda)} perdidas de ${qtdNaUnidade(e.entrou, e.unidade)}`)}"><i style="width:${boasPct}%"></i></div>
            <div class="rend-linha"><span>${formatarNumero(e.boas)} boas</span><span class="rend-perda">−${formatarNumero(e.perda)}${e.perda_pct === null ? "" : ` (${numeroBr(e.perda_pct, 1)}%)`}</span></div>
        </div>`;
    }).join("");
    const regua = r.perda_cartuchos === null ? ""
        : `<p class="rend-regua">Perda da OP inteira: <b>≈ ${formatarNumero(r.perda_cartuchos)} cartuchos</b> ${htmlAjuda(`Cada perda em folhas vezes os cartuchos por folha da OP${r.fator ? ` (${numeroBr(r.fator, 2)})` : ""}, mais a perda em cartuchos.${r.etapas_sem_conversao.length ? ` Fora da conta: ${r.etapas_sem_conversao.join(", ")}.` : ""}`)}</p>`;
    const naPlanta = typeof PLANTA_MATRIZ !== "undefined" && (op.maquinas || []).some((m) => PLANTA_MATRIZ.maquinas.some((d) => d.producao === m.maquina));
    const atalho = naPlanta ? `<a class="botao botao-texto botao-pequeno" href="#/turno?planta=1&op=${encodeURIComponent(op.numero)}${sufixoTodasAsPlantas()}">Ver o caminho na planta</a>` : "";
    return `<div class="titulo-secao"><h2>Rendimento da OP${htmlAjuda("Uma etapa por setor, na ordem do processo: o que entrou (produzida no sistema de produção), o que saiu bom e a perda, na unidade do setor. Entre etapas, só se liga a mesma unidade, ou folha → cartucho com o fator da estrutura (o mesmo do Cartão atendido); Guilhotina, Cortadeira e kg ficam sem ligação e fora da conversão. Unidades diferentes nunca são subtraídas.")}</h2>${atalho}</div>
        <section class="cartao secao rendimento-op" aria-label="Rendimento da OP"><div class="rend-trilho">${etapas}</div>${regua}</section>`;
}

/* ------------------------------------------------------------ OP entre as irmãs */

function htmlIrmasOP(op) {
    const itens = op.irmas || [];
    if (!itens.length) return "";
    const com = itens.filter((i) => i.media !== undefined && i.media !== null);
    const X0 = 150, X1 = 600, alt = 54;
    const linhas = com.map((i, k) => {
        const valores = [...i.irmas.map((x) => x.perda_pct), i.esta];
        const lo = Math.min(...valores), hi = Math.max(...valores), folga = (hi - lo) * 0.1 || 0.5;
        const x = (v) => X0 + ((v - lo + folga) / (hi - lo + 2 * folga)) * (X1 - X0);
        const cy = 24 + k * alt;
        const pontos = i.irmas.map((x2) => `<a href="#/op/${encodeURIComponent(x2.op)}"><circle class="irma" cx="${x(x2.perda_pct)}" cy="${cy}" r="6"><title>OP ${escapar(x2.op)} · mesma faca: perda ${numeroBr(x2.perda_pct, 1)}% de ${qtdNaUnidade(x2.producao, i.unidade)}</title></circle></a>`).join("");
        return `<g>
            <text class="rotulo" x="0" y="${cy - 2}">${escapar(i.maquina)}</text>
            <text class="eixo" x="0" y="${cy + 14}">perda desta OP: ${numeroBr(i.esta, 1)}%</text>
            <rect class="faixa-irmas" x="${x(i.minimo)}" y="${cy - 9}" width="${Math.max(2, x(i.maximo) - x(i.minimo))}" height="18" rx="9"><title>Faixa das irmãs: ${numeroBr(i.minimo, 1)}% a ${numeroBr(i.maximo, 1)}%</title></rect>
            ${pontos}
            <line class="media-irmas" x1="${x(i.media)}" x2="${x(i.media)}" y1="${cy - 13}" y2="${cy + 13}"><title>Média das irmãs: ${numeroBr(i.media, 1)}%</title></line>
            <circle class="esta-op ${i.posicao}" cx="${x(i.esta)}" cy="${cy}" r="9"><title>Esta OP: perda ${numeroBr(i.esta, 1)}% (média das irmãs ${numeroBr(i.media, 1)}%)</title></circle>
        </g>`;
    }).join("");
    const grafico = com.length ? `<svg class="grafico-irmas" viewBox="0 0 610 ${com.length * alt + 6}" role="img" aria-label="Perda % desta OP e das irmãs da mesma faca, por máquina">${linhas}</svg>
        <p class="legenda-chefias"><span><i class="esta-op"></i>esta OP</span><span><i class="irma"></i>outras OPs da mesma faca (clique abre)</span><span><i class="media-irmas"></i>média delas</span></p>` : "";
    const frases = com.filter((i) => i.posicao !== "dentro").map((i) =>
        `${escapar(i.maquina)}: ${numeroBr(i.esta, 1)}%, ${i.posicao === "acima" ? "pior que todas" : "melhor que todas"} as ${i.irmas.length} outras (média delas ${numeroBr(i.media, 1)}%)`);
    const motivos = itens.filter((i) => i.motivo).map((i) => `<li>${escapar(i.maquina)}: ${escapar(i.motivo)}</li>`).join("");
    return `<div class="titulo-secao"><h2>Comparada com outras OPs da mesma faca${htmlAjuda(`Perda % desta OP em cada máquina (a mesma do cartão da máquina) comparada com as outras OPs da mesma faca na mesma máquina (as ${formatarNumero(20)} mais recentes). Só entra quem produziu pelo menos ${formatarNumero(itens[0].producao_minima)} na máquina (Configurações); com menos de 3 irmãs não há comparação.`)}</h2></div>
        <section class="cartao secao irmas-op" aria-label="Comparada com outras OPs da mesma faca">
            ${com.length ? `<p>${frases.length ? frases.join("; ") + "." : "Em todas as máquinas, a perda ficou dentro do que as outras OPs da faca costumam perder."}</p>` : ""}
            ${grafico}
            ${motivos ? `<ul class="texto-suave irmas-motivos">${motivos}</ul>` : ""}
        </section>`;
}

/* ------------------------------------------------------------ Fora do normal (Resumo do dia) */

/**
 * Uma linha por número fora do normal (redesenho Prelo, 2026-11-21): máquina, o que saiu, o valor do dia e, no meio,
 * o instrumento: a régua com a faixa normal da própria máquina (média ± 2 desvios), um tique por dia do histórico e o
 * ponteiro no dia. A escala é a de cada linha (perda % e horas não se comparam entre si).
 */
function htmlLinhaForaDoNormal(maquina, m, rotulo, formato, href, mesma = false) {
    if (!m || m.estado === "dentro") return "";
    const valores = [...m.historico.map((h) => h.valor), m.valor, m.faixa[0], m.faixa[1]];
    const lo = Math.min(0, ...valores), hi = Math.max(...valores) * 1.08 || 1;
    const pos = (v) => `${(((v - lo) / (hi - lo)) * 100).toFixed(2)}%`;
    const pior = m.estado === "acima";      // perda % e horas paradas/setup: mais = pior
    const ops = m.ops && m.ops.length ? htmlOpsEnvolvidas(m.ops, (v) => (rotulo === "Perda %" ? `${formatarNumero(v)} perdidas no dia` : `${duracao(v)} no dia`)) : "";
    return `<li class="normal-linha ${m.estado} ${mesma ? "mesma-maquina" : ""}">
        ${mesma ? '<span class="normal-nome" aria-hidden="true"></span>' : `<a class="normal-nome" href="${hrefFichaMaquina(maquina)}" title="Abrir a ficha da máquina: perdas, paradas, setup, performance e OPs">${escapar(maquina)}</a>`}
        <span class="normal-metrica">${rotulo}</span>
        <span class="normal-valor"><b>${formato(m.valor)}</b><span class="normal-selo"><span aria-hidden="true">${pior ? "▲" : "▼"}</span> ${pior ? "pior" : "melhor"} que o normal</span></span>
        <span class="normal-instrumento" aria-hidden="true">
            <span class="normal-regua">
                <span class="normal-faixa" style="--de:${pos(m.faixa[0])}; --ate:${pos(m.faixa[1])}"></span>
                ${m.historico.map((h) => `<span class="normal-tique" style="--x:${pos(h.valor)}" title="${escapar(`${dataBr(h.dia)}: ${formato(h.valor)}`)}"></span>`).join("")}
                <span class="normal-ponteiro" style="--x:${pos(m.valor)}"></span>
            </span>
        </span>
        <span class="normal-detalhe">normal ${formato(m.faixa[0])} a ${formato(m.faixa[1])} <span class="texto-suave">· ${contagem(m.historico.length, "dia", "dias")}</span></span>
        <a class="normal-ir" href="${href}" title="${escapar(`${maquina}: ver ${rotulo.toLowerCase()} do dia`)}" aria-label="${escapar(`${maquina}: ver ${rotulo.toLowerCase()} do dia`)}">→</a>
        ${ops ? `<p class="normal-ops">${ops}</p>` : ""}
    </li>`;
}

function htmlForaDoNormal(r, links) {
    const fn = r.fora_do_normal;
    if (!fn) return "";
    const pct = (v) => `${numeroBr(v, 2)}%`;
    const horas = (v) => horasMinutos(v);
    const piores = (i) => [i.perda, i.paradas, i.setup].filter((m) => m && m.estado === "acima").length;
    // Uma máquina com mais de um número fora do normal: o nome só na primeira linha dela.
    const linhas = [...fn.fora].sort((a, b) => piores(b) - piores(a)).map((i) => [
        [i.perda, "Perda %", pct, "perdas"], [i.paradas, "Horas paradas", horas, "paradas"], [i.setup, "Horas de setup", horas, "setup"],
    ].filter(([m]) => m && m.estado !== "dentro")
        .map(([m, rotulo, formato, rota], k) => htmlLinhaForaDoNormal(i.maquina, m, rotulo, formato, links.daMaquina(rota, i.maquina), k > 0)).join("")).join("");
    const ini = dataBr(fn.dias_comparados[0]).slice(0, 5), fim = dataBr(fn.dias_comparados[fn.dias_comparados.length - 1]).slice(0, 5);
    const ajuda = `Cada máquina comparada com ela mesma nos ${fn.dias_comparados.length} dias anteriores (${ini} a ${fim}). Fora do normal = o dia saiu da faixa da própria máquina: mostra onde olhar, não a causa. As OPs são as que mais pesaram no dia; o motivo lançado pelo operador está em Perdas e Paradas.`;
    return `<section class="cartao resumo-bloco resumo-fora-do-normal" aria-labelledby="resumo-normal-titulo">
        <header class="resumo-bloco-topo"><h2 id="resumo-normal-titulo">Fora do normal${htmlAjuda(ajuda)}</h2>
            <span class="resumo-bloco-sub">cada máquina × ela mesma de ${ini} a ${fim} · onde olhar, não a causa</span></header>
        ${linhas ? `<ul class="normal-linhas">${linhas}</ul>` : '<p class="indisponivel">Nenhuma máquina saiu do próprio normal neste dia.</p>'}
        <div class="normal-rodape">
            ${fn.dentro.length ? `<details class="normal-dentro"><summary>${contagem(fn.dentro.length, "máquina dentro do normal", "máquinas dentro do normal")}</summary><p class="texto-suave">${escapar(fn.dentro.join(", "))}</p></details>` : ""}
            <details class="normal-como"><summary>Como o sistema decide o que é normal</summary><ol class="texto-suave">
                <li>Pega os ${fn.dias_comparados.length} dias antes do dia escolhido (${ini} a ${fim}). Só contam os dias em que a máquina trabalhou (produziu ou parou); domingo parado não entra.</li>
                <li>Em cada um desses dias, calcula a perda % (perda ÷ produzida, só nos dias com pelo menos ${formatarNumero(fn.producao_minima)} produzidas), as horas paradas dentro do turno e as horas de setup.</li>
                <li>Faz a média desses dias e mede quanto eles variam (desvio padrão).</li>
                <li>Normal = da média − 2 × variação até a média + 2 × variação. Uma máquina estável tem uma faixa estreita; uma que varia muito, larga.</li>
                <li>Se o dia ficou acima da faixa = pior que o normal; abaixo = melhor. Com menos de ${fn.minimo_dias} dias trabalhados, a máquina não é comparada.</li>
                <li>Na régua: a faixa cinza é o normal, cada tique é um dia anterior e o ponteiro é o dia.</li>
            </ol></details>
        </div>
    </section>`;
}

/* ------------------------------------------------------------ Problemas que voltam (Perdas e Paradas) */

/** rec = perdas.recorrencia; campo = o filtro do motivo na tela ("motivo" ou "parada"); texto(v) = a quantidade. */
function htmlRecorrencia(rec, p, { campo, texto, cor, dados }) {
    if (!rec) return "";
    const dias = rec.dias;
    const C = 18, LX = 250, topo = 34, alt = 30, RX = LX + dias.length * C + 12;
    const maior = Math.max(1, ...rec.linhas.flatMap((l) => Object.values(l.valores)));
    const cabeca = dias.map((d, k) => {
        const dt = new Date(`${d}T12:00:00`);
        return `${dt.getDay() === 0 ? `<rect class="domingo" x="${LX + k * C}" y="${topo - 12}" width="${C}" height="${rec.linhas.length * alt + 8}"/>` : ""}
            ${(k % 7 === 0 && k < dias.length - 4) || k === dias.length - 1 ? `<text class="eixo" x="${LX + k * C + C / 2}" y="${topo - 18}" text-anchor="middle">${d.slice(8)}/${d.slice(5, 7)}</text>` : ""}`;
    }).join("");
    const linhas = rec.linhas.map((l, r) => {
        const cy = topo + r * alt + alt / 2 - 4;
        const trab = new Set(l.trabalhados);
        const bolas = dias.map((d, k) => {
            const cx = LX + k * C + C / 2;
            if (l.valores[d] !== undefined) {
                const forca = 0.3 + 0.7 * (l.valores[d] / maior);
                return `<circle class="tem ${cor}" cx="${cx}" cy="${cy}" r="7" style="opacity:${forca.toFixed(2)}"><title>${dataBr(d)} · ${escapar(l.maquina)} · ${escapar(l.nome)}: ${texto(l.valores[d])}</title></circle>`;
            }
            return trab.has(d) ? `<circle class="sem" cx="${cx}" cy="${cy}" r="2.5"><title>${dataBr(d)}: trabalhou sem este problema</title></circle>` : "";
        }).join("");
        return `<g class="linha-recorrencia ${filtroTem(p.maquina, l.maquina) && filtroTem(p[campo], l.nome) ? "ativo" : ""}" role="button" tabindex="0"
                data-painel-par data-campo-a="maquina" data-valor-a="${escapar(l.maquina)}" data-campo-b="${campo}" data-valor-b="${escapar(l.nome)}">
            <rect class="fundo-linha" x="0" y="${cy - alt / 2 + 1}" width="${RX + 200}" height="${alt - 2}" rx="8"/>
            <text class="rotulo" x="6" y="${cy + 4}">${escapar(encurtar(l.maquina, 14))} <tspan class="eixo">${escapar(encurtar(l.nome, 22))}</tspan></text>
            ${bolas}
            <text class="rotulo" x="${RX}" y="${cy + 4}">${l.dias_com} de ${l.dias_trabalhados} dias<tspan class="eixo"> · ${l.sequencia} seguidos</tspan></text>
            <title>${escapar(`${l.maquina} · ${l.nome}: em ${l.dias_com} de ${l.dias_trabalhados} dias trabalhados, ${l.sequencia} seguidos no máximo; total ${texto(l.total)}. Clique para filtrar os dois.`)}</title>
        </g>`;
    }).join("");
    const corpo = rec.linhas.length
        ? `<div class="rolagem-recorrencia"><svg class="grafico-recorrencia" width="${RX + 200}" height="${topo + rec.linhas.length * alt + 4}" viewBox="0 0 ${RX + 200} ${topo + rec.linhas.length * alt + 4}" role="img" aria-label="Problemas que voltam: máquina × motivo × dia">${cabeca}${linhas}</svg></div>
           <p class="legenda-chefias"><span><i class="tem ${cor}"></i>teve o problema (mais forte = mais)</span><span><i class="sem"></i>trabalhou sem ele</span><span><i class="domingo"></i>domingo</span>${rec.total > rec.linhas.length ? `<span>mostrando ${rec.linhas.length} de ${formatarNumero(rec.total)}</span>` : ""}</p>`
        : '<p class="vazio">Nenhum problema apareceu em 2 dias ou mais nesta máquina com estes filtros.</p>';
    const ajuda = `O mesmo ${campo === "motivo" ? "motivo de perda" : "tipo de parada"} na mesma máquina em vários dias${rec.cortado ? ` (os últimos ${dias.length} dias do período)` : ""}.${campo === "motivo" ? "" : " As paradas planejadas (refeição, manutenção preventiva) ficam fora: elas voltam todo dia de propósito."} "Dias trabalhados" = dias em que a máquina produziu (Produção) ou teve o problema; "seguidos" = a maior sequência de dias trabalhados com ele. Ordem: em mais dias primeiro. Clique numa linha para filtrar a máquina e o ${campo === "motivo" ? "motivo" : "tipo"} (Ctrl+clique soma). É um problema que volta, não a causa dele: o ${campo === "motivo" ? "motivo" : "tipo"} é o que o operador lançou no sistema de produção.`;
    return htmlVisual("recorrencia", "Problemas que voltam", ajuda, corpo, { classe: "visual-largo", origem: "producao", dados });
}

/** Linhas do "Ver como tabela" / Excel do visual "Problemas que voltam". */
function dadosDaRecorrencia(rec, nome) {
    return { arquivo: "problemas-que-voltam", cabecalho: ["Máquina", nome, "Dias com o problema", "Dias trabalhados", "Maior sequência", "Total", ...rec.dias.map(dataBr)],
        linhas: rec.linhas.map((l) => [l.maquina, l.nome, l.dias_com, l.dias_trabalhados, l.sequencia, l.total, ...rec.dias.map((d) => l.valores[d] ?? "")]) };
}
