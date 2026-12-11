/*
 * graficos.js - peças de gráfico reutilizáveis (estilo Power BI), sem biblioteca externa.
 *
 * Cada função devolve HTML (texto). Elementos clicáveis levam atributos data-* que o app.js
 * entende (ex.: data-painel-filtro="maquina" data-valor="Impressora 03" liga/desliga um filtro).
 * As cores vêm do CSS (variáveis do tema), então tudo funciona no tema claro, escuro e na impressão.
 */

/** 1234.5 -> "1.234,5" (para CSV e rótulos). */
function numeroBr(valor, casas = 0) {
    // Number.isNaN("abc") é false: texto inválido passava e virava "NaN" na tela.
    if (valor === null || valor === undefined || valor === "" || !Number.isFinite(Number(valor))) return "";
    return Number(valor).toLocaleString("pt-BR", { minimumFractionDigits: casas, maximumFractionDigits: casas });
}

/* --------------------------------- KPI com variação --------------------------------- */

/**
 * Cartão de KPI. "anterior" é o valor do período anterior (ou null).
 *
 * Cor da variação (convenção da empresa: verde = resultado favorável, vermelho = desfavorável): o padrão é NEUTRO
 * (seta cinza). Só pinta quando o indicador declara uma regra de avaliação em "avaliar":
 *   - "taxa": um indicador normalizado pelo volume (perda %, performance), com a direção em "menorMelhor";
 *   - "meta": comparado com uma meta (OEE), também com "menorMelhor".
 * Volume, contagem e tempo bruto (produção, perda em peças, horas de setup/parada, prazos) NÃO têm regra: subir ou
 * descer depende da demanda e dos dias trabalhados, então ficam neutros (docs/OPTRACKER_Impressora 24LUCAO_ESTRATEGICA.md, C4).
 * "neutro: true" força o neutro mesmo com regra. Com cor, o texto diz "favorável"/"desfavorável" (cor nunca sozinha).
 */
function grafKpi({ rotulo, valor, anterior = null, formato = "numero", menorMelhor = false, ajuda = "", classe = "", filtro = null, observacao = "", unidade = "", neutro = false, semRelativa = false, avaliar = null }) {
    // "pct" = percentual com 1 casa; "pct2" = com 2 casas (perdas pequenas, como 0,35%);
    // "decimal1" = número com 1 casa e a unidade ao lado (tempo médio: "63,4 min");
    // "horas" = valor em horas mostrado como "995h24" (nunca "995,4 h"; horasMinutos); "minutos" = em minutos, como
    // "1h03" ou "4,5 min" (duracao).
    const ehPct = formato === "pct" || formato === "pct2";
    const ehDecimal = formato === "decimal1";
    const ehHoras = formato === "horas", ehMinutos = formato === "minutos";
    const casas = formato === "pct2" ? 2 : 1;
    const comUnidade = (texto) => (unidade ? `${texto} ${unidade}` : texto);
    const mostrar = (v) => (v === null || v === undefined ? "-" : ehPct ? `${numeroBr(v, casas)}%`
        : ehHoras ? horasMinutos(v) : ehMinutos ? duracao(v) : ehDecimal ? comUnidade(numeroBr(v, 1)) : comUnidade(formatarNumero(v)));
    let variacao = "";
    if (anterior !== null && anterior !== undefined && valor !== null && valor !== undefined) {
        const diferenca = ehHoras ? Math.round((valor - anterior) * 60) / 60 : Math.round((valor - anterior) * 10 ** casas) / 10 ** casas;
        // semRelativa: valor que pode ser negativo (saldo de horas), em que "% de variação" não quer dizer nada.
        const relativa = ehPct || semRelativa ? null : (anterior ? (diferenca / anterior) * 100 : null);
        if (diferenca === 0) {
            variacao = '<span class="kpi-variacao neutra" title="Igual ao período anterior">= igual</span>';
        } else if (valor === 0 && anterior > 0) {
            // Zerou: quase sempre o período sem dados (o dia ainda não apontado), não um resultado ótimo/péssimo.
            variacao = `<span class="kpi-variacao neutra" title="Nada registrado neste período (antes: ${escapar(mostrar(anterior))}). Confira se o período já foi apontado.">sem registro</span>`;
        } else {
            const subiu = diferenca > 0;
            const bom = subiu !== menorMelhor;
            const texto = ehPct
                ? `${subiu ? "+" : "−"}${numeroBr(Math.abs(diferenca), casas)} p.p.`
                : ehHoras || ehMinutos
                ? `${subiu ? "+" : "−"}${ehHoras ? horasMinutos(Math.abs(diferenca)) : duracao(Math.abs(diferenca))}${relativa === null ? "" : ` (${subiu ? "+" : "−"}${numeroBr(Math.abs(relativa), 1)}%)`}`
                : ehDecimal
                ? `${subiu ? "+" : "−"}${comUnidade(numeroBr(Math.abs(diferenca), 1))}${relativa === null ? "" : ` (${subiu ? "+" : "−"}${numeroBr(Math.abs(relativa), 1)}%)`}`
                : `${subiu ? "+" : "−"}${formatarNumero(Math.abs(Math.round(diferenca)))}${relativa === null ? "" : ` (${subiu ? "+" : "−"}${numeroBr(Math.abs(relativa), 1)}%)`}`;
            const avalia = !neutro && (avaliar === "taxa" || avaliar === "meta");
            const veredito = avalia ? (bom ? "favorável" : "desfavorável") : "";
            variacao = `<span class="kpi-variacao ${avalia ? (bom ? "boa" : "ruim") : "neutra"}" title="Antes: ${escapar(mostrar(anterior))}${ehPct ? " · p.p. = pontos percentuais (de 2% para 3% é +1 p.p.)" : ""}${avalia ? "" : " · sem regra de avaliação: a variação não é boa nem ruim por si"}">${subiu ? "▲" : "▼"} ${texto}${veredito ? ` <span class="kpi-veredito">${veredito}</span>` : ""}</span>`;
        }
    }
    const atributos = filtro ? `data-painel-filtro="${filtro.campo}" data-valor="${escapar(filtro.valor)}" role="button" tabindex="0"` : "";
    return `<div class="cartao kpi kpi-painel ${classe} ${filtro ? "kpi-clicavel" : ""} ${filtro && filtro.ativo ? "ativo" : ""}" ${atributos}>
        <div class="rotulo">${rotulo}${ajuda ? htmlAjuda(ajuda) : ""}</div>
        <div class="valor">${mostrar(valor)}</div>
        ${variacao}
        ${observacao ? `<div class="kpi-observacao">${escapar(observacao)}</div>` : ""}
    </div>`;
}

/* --------------------------------- Barras horizontais --------------------------------- */

/**
 * Barras horizontais. itens: [{nome, valor, texto, titulo, atributos, evidencia}] — "atributos" é o HTML extra
 * do item clicável (filtro ou link). classe: cor da barra (perda, quebra, excedida...). "evidencia" = HTML logo
 * embaixo da barra (as OPs que mais pesaram, com link: htmlOpsEnvolvidas), fora do botão.
 */
function grafBarras(itens, { classe = "perda", vazio = "Nada para mostrar com estes filtros." } = {}) {
    if (!itens.length) return `<p class="vazio">${vazio}</p>`;
    const maior = Math.max(...itens.map((i) => Math.abs(i.valor || 0)), 0.0001);
    return `<div class="grafico-barras">${itens.map((i) => `<${i.href ? `a href="${i.href}"` : "button type=\"button\""} class="grafico-linha ${i.ativo ? "ativo" : ""}" ${i.atributos || ""} title="${escapar(i.titulo || "")}">
            <span class="grafico-rotulo">${escapar(i.nome)}${i.detalhe ? `<small>${escapar(i.detalhe)}</small>` : ""}</span>
            <span class="grafico-trilho"><span class="grafico-barra ${classe}" data-largura="${((Math.abs(i.valor || 0) / maior) * 100).toFixed(2)}"></span></span>
            <span class="grafico-valor">${i.texto}</span>
        </${i.href ? "a" : "button"}>${i.evidencia ? `<div class="grafico-evidencia">${i.evidencia}</div>` : ""}`).join("")}</div>`;
}

/* --------------------------------- Dispersão --------------------------------- */

/** Produzida (x, escala log) × perda % (y). Pontos grandes e altos = muito volume e muita perda. */
function grafDispersao(pontos, { atributosPonto = () => "", ativo = () => false, minimo = 0 } = {}) {
    // Itens com produção muito pequena esmagariam a escala (e a perda % deles não diz muito).
    const validos = pontos.filter((p) => p.producao > 0 && p.producao >= minimo && p.perda_pct !== null);
    if (validos.length < 2) return '<p class="vazio">Poucos dados para comparar volume e perda.</p>';
    const largura = 640, altura = 240, topo = 16, base = 34, lado = 48;
    const xs = validos.map((p) => Math.log10(p.producao));
    const xMin = Math.min(...xs), xMax = Math.max(...xs) + 0.0001;
    const yMax = Math.max(...validos.map((p) => p.perda_pct), 0.1) * 1.15;
    const x = (v) => lado + ((Math.log10(v) - xMin) / (xMax - xMin)) * (largura - lado * 2);
    const y = (v) => altura - base - (v / yMax) * (altura - topo - base);
    const mediaPerda = validos.reduce((s, p) => s + p.perda, 0) / Math.max(validos.reduce((s, p) => s + p.producao, 0), 1) * 100;
    const marcas = validos.map((p) => `<g class="ponto ${ativo(p) ? "ativo" : ""}" ${atributosPonto(p)} tabindex="0" role="button">
            <circle cx="${x(p.producao).toFixed(1)}" cy="${y(p.perda_pct).toFixed(1)}" r="6"><title>${escapar(p.nome)}: ${formatarPercentual(p.perda_pct)} de perda em ${formatarNumero(p.producao)} produzidas (${formatarNumero(p.ops)} OPs)</title></circle>
        </g>`).join("");
    const destaque = validos.slice().sort((a, b) => b.perda_pct - a.perda_pct).slice(0, 3);
    const rotulos = destaque.map((p) => `<text x="${(x(p.producao) + 8).toFixed(1)}" y="${(y(p.perda_pct) + 4).toFixed(1)}" class="rotulo-ponto">${escapar(p.nome)}</text>`).join("");
    return `<svg class="grafico-dispersao" viewBox="0 0 ${largura} ${altura}" role="img" aria-label="Produzida e perda por item">
        <line class="eixo" x1="${lado}" x2="${largura - lado}" y1="${altura - base}" y2="${altura - base}"/>
        <line class="eixo" x1="${lado}" x2="${lado}" y1="${topo}" y2="${altura - base}"/>
        <line class="media" x1="${lado}" x2="${largura - lado}" y1="${y(mediaPerda).toFixed(1)}" y2="${y(mediaPerda).toFixed(1)}"><title>Perda média: ${formatarPercentual(mediaPerda)}</title></line>
        <text x="${largura / 2}" y="${altura - 6}" text-anchor="middle">Produzida (escala logarítmica) →</text>
        <text x="6" y="${topo + 4}">${formatarPercentual(yMax / 1.15)}</text>
        <text x="6" y="${altura - base}">0%</text>
        ${marcas}${rotulos}
    </svg>`;
}

/* --------------------------------- Mapa de calor --------------------------------- */

/**
 * Mapa de calor (linhas × colunas). Cor mais forte = valor maior. Célula clicável filtra as duas.
 * Por padrão mostra a perda % (máquina × faca do painel); "valor", "texto" e "titulo" trocam isso.
 */
function grafMatriz(m, {
    atributosCelula = () => "",
    valor = (c) => c.perda_pct || 0,
    texto = (c) => numeroBr(c.perda_pct, 1),
    titulo = (linha, coluna, c) => `${linha} × ${coluna}: ${formatarPercentual(c.perda_pct)} de perda (${formatarNumero(c.perda)} de ${formatarNumero(c.producao)})`,
    vazio = "Sem combinações de máquina e faca com estes filtros.",
} = {}) {
    if (!m.linhas.length || !m.colunas.length) return `<p class="vazio">${vazio}</p>`;
    const maior = Math.max(...m.celulas.flat().filter(Boolean).map(valor), 0.1);
    const cabecalho = m.colunas.map((f) => `<th scope="col">${escapar(f)}</th>`).join("");
    const corpo = m.linhas.map((linha, i) => `<tr><th scope="row">${escapar(linha)}</th>${m.celulas[i].map((c, j) => {
        if (!c) return '<td class="vazia">·</td>';
        const intensidade = Math.min(valor(c) / maior, 1);
        // Acima de 0,6 o fundo em degradê fica cinza médio e o texto some (3,75:1 no claro, 2,48:1
        // no escuro na intensidade máxima): a célula vira "quente" e o CSS inverte o texto.
        const quente = intensidade >= 0.6 ? ' class="quente"' : "";
        return `<td${quente} style="--intensidade:${intensidade.toFixed(2)}" ${atributosCelula(linha, m.colunas[j])} tabindex="0" role="button"
            title="${escapar(titulo(linha, m.colunas[j], c))}">${texto(c)}</td>`;
    }).join("")}</tr>`).join("");
    return `<div class="tabela-rolagem"><table class="matriz-calor"><thead><tr><th></th>${cabecalho}</tr></thead><tbody>${corpo}</tbody></table></div>`;
}

/* --------------------------------- Pareto --------------------------------- */

/** "VINCO ESTOURADO NA DOBRA" -> "VINCO ESTOURADO N…" (rótulos de eixo). */
function encurtar(texto, maximo = 18) {
    const t = String(texto);
    return t.length > maximo ? `${t.slice(0, maximo - 1)}…` : t;
}

/**
 * Pareto: colunas do maior para o menor e a linha do acumulado (com a marca dos 80%).
 * itens: [{nome, valor, acumulado, titulo, atributos, ativo, cor}]. Sem "acumulado", não há linha.
 */
function grafPareto(itens, { texto = formatarNumero, acumulado = true, limite = 15 } = {}) {
    if (!itens.length) return '<p class="vazio">Sem perda com estes filtros.</p>';
    const barras = itens.slice(0, limite);
    const largura = 760, altura = 290, topo = 18, base = 86, esquerda = 56, direita = acumulado ? 46 : 16;
    const area = largura - esquerda - direita, alturaUtil = altura - topo - base;
    const faixa = area / barras.length;
    const maior = Math.max(...barras.map((b) => b.valor), 1) * 1.1;
    const y = (v) => topo + alturaUtil - (v / maior) * alturaUtil;
    const yPct = (p) => topo + alturaUtil - (p / 100) * alturaUtil;
    const grade = [0.25, 0.5, 0.75, 1].map((f) => `<line class="grade" x1="${esquerda}" x2="${largura - direita}" y1="${y(maior / 1.1 * f).toFixed(1)}" y2="${y(maior / 1.1 * f).toFixed(1)}"/>
        <text class="eixo-texto" x="${esquerda - 6}" y="${(y(maior / 1.1 * f) + 4).toFixed(1)}" text-anchor="end">${texto(Math.round(maior / 1.1 * f))}</text>`).join("");
    const colunas = barras.map((b, i) => {
        const x = esquerda + i * faixa, w = Math.max(faixa * 0.66, 2), cx = x + faixa / 2;
        const rotulo = faixa >= 34 ? `<text class="valor-barra" x="${cx.toFixed(1)}" y="${(y(b.valor) - 5).toFixed(1)}" text-anchor="middle">${texto(b.valor)}</text>` : "";
        return `<g class="pareto-coluna ${b.ativo ? "ativo" : ""}" ${b.atributos || ""} tabindex="0" role="button">
            <rect class="alvo" x="${x.toFixed(1)}" y="${topo}" width="${faixa.toFixed(1)}" height="${alturaUtil}"/>
            <rect class="coluna-svg ${b.cor || ""}" x="${(cx - w / 2).toFixed(1)}" y="${y(b.valor).toFixed(1)}" width="${w.toFixed(1)}" height="${(topo + alturaUtil - y(b.valor)).toFixed(1)}" rx="3"/>
            ${rotulo}
            <text class="eixo-texto rotulo-x" transform="translate(${cx.toFixed(1)} ${topo + alturaUtil + 12}) rotate(-38)" text-anchor="end">${escapar(encurtar(b.nome))}</text>
            <title>${escapar(b.titulo || b.nome)}</title>
        </g>`;
    }).join("");
    let linha = "";
    if (acumulado) {
        const pontos = barras.map((b, i) => `${(esquerda + i * faixa + faixa / 2).toFixed(1)},${yPct(b.acumulado).toFixed(1)}`);
        linha = `<line class="marca-80" x1="${esquerda}" x2="${largura - direita}" y1="${yPct(80).toFixed(1)}" y2="${yPct(80).toFixed(1)}"><title>80% da perda</title></line>
            <text class="eixo-texto" x="${largura - direita + 6}" y="${(yPct(80) + 4).toFixed(1)}">80%</text>
            <text class="eixo-texto" x="${largura - direita + 6}" y="${(yPct(100) + 4).toFixed(1)}">100%</text>
            <polyline class="linha-acumulado" points="${pontos.join(" ")}"/>
            ${barras.map((b, i) => `<circle class="ponto-acumulado" cx="${(esquerda + i * faixa + faixa / 2).toFixed(1)}" cy="${yPct(b.acumulado).toFixed(1)}" r="3"><title>Acumulado: ${formatarPercentual(b.acumulado)}</title></circle>`).join("")}`;
    }
    return `<svg class="grafico-pareto" viewBox="0 0 ${largura} ${altura}" role="img" aria-label="${escapar(barras.map((b) => `${b.nome}: ${texto(b.valor)}`).join(", "))}">
        ${grade}
        <line class="eixo" x1="${esquerda}" x2="${largura - direita}" y1="${topo + alturaUtil}" y2="${topo + alturaUtil}"/>
        ${colunas}${linha}
    </svg>`;
}

/* --------------------------------- Tendência empilhada --------------------------------- */

/**
 * Colunas empilhadas por motivo ao longo do tempo + a linha da perda % (eixo da direita).
 * t: {motivos, pontos: [{rotulo, perda, perda_pct, partes}]}. cor(motivo) -> classe da cor.
 * Outras medidas (tempo de setup): "series", "valor", "linhaDe", os textos dos eixos e "descrever" (dica).
 */
function grafTendencia(t, { cor = () => "", atributosPonto = () => "", ativo = () => false, series = t.motivos,
    valor = (p) => p.perda, linhaDe = (p) => p.perda_pct, textoValor = formatarNumero, textoLinha = (v) => `${numeroBr(v, 2)}%`,
    descrever = (p) => `${p.rotulo}: ${formatarNumero(p.perda)} peças perdidas${p.perda_pct === null ? "" : ` (${numeroBr(p.perda_pct, 2)}% da produção)`}`,
    vazio = "Sem perda no período escolhido.", rotulo = "Perda ao longo do tempo, por motivo" } = {}) {
    if (!t.pontos.length || !t.pontos.some((p) => valor(p))) return `<p class="vazio">${escapar(vazio)}</p>`;
    const largura = 760, altura = 270, topo = 16, base = 34, esquerda = 56, direita = 52;
    const area = largura - esquerda - direita, alturaUtil = altura - topo - base;
    const n = t.pontos.length, faixa = area / n, w = Math.max(faixa * 0.7, 1.5);
    const maior = Math.max(...t.pontos.map((p) => valor(p)), 1) * 1.12;
    const pcts = t.pontos.map((p) => linhaDe(p)).filter((v) => v !== null && v !== undefined);
    const maiorPct = Math.max(...pcts, 0.1) * 1.25;
    const y = (v) => topo + alturaUtil - (v / maior) * alturaUtil;
    const yPct = (v) => topo + alturaUtil - (v / maiorPct) * alturaUtil;
    const passoRotulo = Math.ceil(n / 12);
    const grade = [0.25, 0.5, 0.75, 1].map((f) => {
        const v = (maior / 1.12) * f;
        return `<line class="grade" x1="${esquerda}" x2="${largura - direita}" y1="${y(v).toFixed(1)}" y2="${y(v).toFixed(1)}"/>
            <text class="eixo-texto" x="${esquerda - 6}" y="${(y(v) + 4).toFixed(1)}" text-anchor="end">${textoValor(Math.round(v))}</text>
            <text class="eixo-texto eixo-pct" x="${largura - direita + 6}" y="${(y(v) + 4).toFixed(1)}">${textoLinha((v / maior) * maiorPct)}</text>`;
    }).join("");
    const colunas = t.pontos.map((p, i) => {
        const x = esquerda + i * faixa, cx = x + faixa / 2;
        let acumulado = 0;
        const pilhas = series.map((m) => {
            const v = p.partes[m] || 0;
            if (!v) return "";
            const y1 = y(acumulado + v), y0 = y(acumulado);
            acumulado += v;
            return `<rect class="coluna-svg ${cor(m)}" x="${(cx - w / 2).toFixed(1)}" y="${y1.toFixed(1)}" width="${w.toFixed(1)}" height="${Math.max(y0 - y1, 0.5).toFixed(1)}"/>`;
        }).join("");
        const detalhe = series.filter((m) => p.partes[m]).map((m) => `\n${m}: ${textoValor(p.partes[m])}`).join("");
        const rotulo = i % passoRotulo === 0 ? `<text class="eixo-texto" x="${cx.toFixed(1)}" y="${altura - base + 16}" text-anchor="middle">${escapar(p.rotulo)}</text>` : "";
        return `<g class="tendencia-coluna ${ativo(p) ? "ativo" : ""}" ${atributosPonto(p)} tabindex="0" role="button">
            <rect class="alvo" x="${x.toFixed(1)}" y="${topo}" width="${faixa.toFixed(1)}" height="${alturaUtil}"/>
            ${pilhas}${rotulo}
            <title>${escapar(`${descrever(p)}${detalhe}`)}</title>
        </g>`;
    }).join("");
    // A linha só liga pontos vizinhos com produção (sem produção, a perda % não existe).
    const trechos = [];
    let atual = [];
    t.pontos.forEach((p, i) => {
        const v = linhaDe(p);
        if (v === null || v === undefined) { if (atual.length) trechos.push(atual); atual = []; return; }
        atual.push(`${(esquerda + i * faixa + faixa / 2).toFixed(1)},${yPct(v).toFixed(1)}`);
    });
    if (atual.length) trechos.push(atual);
    const linha = trechos.map((pts) => (pts.length > 1 ? `<polyline class="linha-pct" points="${pts.join(" ")}"/>` : `<circle class="ponto-pct" cx="${pts[0].split(",")[0]}" cy="${pts[0].split(",")[1]}" r="2.5"/>`)).join("");
    return `<svg class="grafico-tendencia" viewBox="0 0 ${largura} ${altura}" role="img" aria-label="${escapar(rotulo)}">
        ${grade}
        <line class="eixo" x1="${esquerda}" x2="${largura - direita}" y1="${topo + alturaUtil}" y2="${topo + alturaUtil}"/>
        ${colunas}${linha}
    </svg>`;
}

/* --------------------------------- Colunas lado a lado --------------------------------- */

/**
 * Duas colunas por item, lado a lado e na MESMA escala, com o valor em cima de cada uma (como o gráfico "planejado ×
 * real" do BI). itens: [{nome, a, b, classeB ("acima"/"abaixo": cor da coluna b), linha2, classeLinha2, titulo, atributos, ativo, vazio}]; "vazio" = texto no
 * lugar das colunas (ex.: por que o item ficou fora da conta). Muitos itens: o gráfico rola na horizontal.
 */
function grafColunasPareadas(itens, { texto = formatarNumero, rotulo = "Comparação", vazio = "Nada para mostrar com estes filtros." } = {}) {
    if (!itens.length) return `<p class="vazio">${escapar(vazio)}</p>`;
    // Tamanho natural (não estica para a largura do cartão: com 2 máquinas ficaria gigante); estreito = rola.
    const grupo = 118, altura = 250, topo = 24, base = 52, margem = 8, w = 40, folga = 3;
    const largura = itens.length * grupo + margem * 2;
    const util = altura - topo - base;
    const maior = Math.max(...itens.flatMap((i) => (i.vazio ? [] : [i.a || 0, i.b || 0])), 1);
    const y = (v) => topo + util - (v / maior) * util;
    const coluna = (v, x, classe) => (v === null || v === undefined ? "" : `
        <rect class="${classe}" x="${x.toFixed(1)}" y="${y(v).toFixed(1)}" width="${w}" height="${Math.max(topo + util - y(v), 1).toFixed(1)}" rx="2"/>
        <text class="pareadas-valor" x="${(x + w / 2).toFixed(1)}" y="${(y(v) - 5).toFixed(1)}" text-anchor="middle">${escapar(texto(v))}</text>`);
    const corte = (t, n) => (t.length > n ? `${t.slice(0, n - 1)}…` : t);
    // Texto em até 3 linhas de ~16 letras (o motivo de um item sem colunas).
    const linhas = (t) => t.split(" ").reduce((acc, palavra) => {
        const ultima = acc[acc.length - 1];
        if (ultima !== undefined && `${ultima} ${palavra}`.length <= 16) acc[acc.length - 1] = `${ultima} ${palavra}`;
        else acc.push(palavra);
        return acc;
    }, []).slice(0, 3);
    const grupos = itens.map((i, k) => {
        const cx = margem + k * grupo + grupo / 2;
        const corpo = i.vazio
            ? `<text class="pareadas-vazio" x="${cx}" y="${topo + util / 2 - 12}" text-anchor="middle">${linhas(i.vazio).map((l, n) =>
                `<tspan x="${cx}" dy="${n ? 15 : 0}">${escapar(l)}</tspan>`).join("")}</text>`
            : `${coluna(i.a, cx - w - folga, "pareada-a")}${coluna(i.b, cx + folga, `pareada-b ${i.classeB || ""}`)}`;
        return `<g class="pareadas-grupo ${i.ativo ? "ativo" : ""}" ${i.atributos || ""} role="button" tabindex="0">
            <rect class="alvo" x="${(cx - grupo / 2).toFixed(1)}" y="0" width="${grupo}" height="${altura}"/>
            ${corpo}
            <text class="eixo-texto pareadas-nome" x="${cx}" y="${altura - base + 18}" text-anchor="middle">${escapar(corte(i.nome, 15))}</text>
            ${i.linha2 ? `<text class="pareadas-linha2 ${i.classeLinha2 || ""}" x="${cx}" y="${altura - base + 36}" text-anchor="middle">${escapar(i.linha2)}</text>` : ""}
            <title>${escapar(i.titulo || i.nome)}</title>
        </g>`;
    }).join("");
    return `<div class="grafico-rolagem"><svg class="grafico-pareadas" viewBox="0 0 ${largura} ${altura}" width="${largura}" height="${altura}" role="img" aria-label="${escapar(rotulo)}">
        <line class="eixo" x1="${margem}" x2="${largura - margem}" y1="${topo + util}" y2="${topo + util}"/>
        ${grupos}
    </svg></div>`;
}

/* --------------------------------- Faixa de composição --------------------------------- */

/** Uma barra só, de ponta a ponta, repartida em partes (cada parte clicável). partes: [{nome, pct, cor, atributos, ativo, titulo}]. */
function grafComposicao(partes) {
    if (!partes.length) return "";
    return `<div class="faixa-composicao" role="group" aria-label="Composição">${partes.map((p) =>
        `<button type="button" class="faixa-parte ${p.cor || ""} ${p.ativo ? "ativo" : ""}" style="flex-grow:${Math.max(p.pct, 0.0001)}" ${p.atributos || ""}
            title="${escapar(p.titulo || p.nome)}" aria-label="${escapar(p.titulo || p.nome)}"></button>`).join("")}</div>`;
}

/* --------------------------------- Tabela --------------------------------- */

/** Tabela simples (versão acessível de qualquer gráfico: "Ver como tabela"). */
function grafTabela(cabecalho, linhas, id = "") {
    if (!linhas.length) return '<p class="vazio">Sem dados.</p>';
    return `<div class="tabela-rolagem"><table class="tabela-compacta" ${id ? `data-tabela="${id}"` : ""}><thead><tr>${cabecalho.map((c) => `<th>${escapar(c)}</th>`).join("")}</tr></thead>
        <tbody>${linhas.map((l) => `<tr>${l.map((v) => `<td>${escapar(v)}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`;
}
