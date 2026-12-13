/*
 * views_comparar.js - comparar 2 ou 3 OPs, facas, máquinas ou clientes lado a lado.
 * Rota: #/comparar?tipo=op&itens=900001,900002
 */

const TIPOS_COMPARAR = [["op", "OPs"], ["faca", "Facas"], ["maquina", "Máquinas"], ["cliente", "Clientes"]];
const NOME_TIPO = { op: "OP", faca: "Faca", maquina: "Máquina", cliente: "Cliente" };

/** Linhas da comparação que são dado bruto do sistema de produção (levam o logo de origem). */
const ORIGEM_LINHA_COMPARAR = { "Produzida": "producao", "Peças boas": "producao", "Perda": "producao", "Perda %": "producao" };

/** Formata um valor da tabela de comparação conforme o tipo da linha. */
function valorComparado(valor, formato) {
    if (valor === null || valor === undefined) return "-";
    if (formato === "pct") return formatarPercentual(valor);
    if (formato === "situacao") return htmlSelo(valor);
    if (formato === "status") return htmlStatusCodigo(valor);
    return formatarNumero(valor);
}

/** Formulário de escolha (tipo + até 3 itens). "opcoes" vem de /api/facetas. A planta é a do cabeçalho. */
function htmlFormComparar(tipo, itens, opcoes) {
    const listas = { maquina: opcoes.maquinas || [], cliente: opcoes.clientes || [], faca: opcoes.facas || [] };
    const lista = listas[tipo] || [];
    const campos = [0, 1, 2].map((i) => `<label class="campo"><span>${NOME_TIPO[tipo]} ${i + 1}${i === 2 ? " (opcional)" : ""}</span>
        <input type="search" id="cmp-${i}" value="${escapar(itens[i] || "")}" ${lista.length ? 'list="cmp-lista"' : ""}
            placeholder="${tipo === "op" ? "Número da OP" : `Escolha ${tipo === "maquina" ? "a máquina" : tipo === "faca" ? "a faca" : "o cliente"}`}"></label>`).join("");
    return `<form class="cartao filtros form-comparar" id="form-comparar" autocomplete="off" onsubmit="return false">
        <div class="campo"><span>Comparar</span>
            <div class="segmentos" role="group" aria-label="O que comparar">${TIPOS_COMPARAR.map(([v, r]) =>
                `<button type="button" class="segmento ${v === tipo ? "ativo" : ""}" data-comparar-tipo="${v}" aria-pressed="${v === tipo}">${r}</button>`).join("")}</div></div>
        ${campos}
        ${lista.length ? `<datalist id="cmp-lista">${lista.map((x) => `<option value="${escapar(x.nome)}">`).join("")}</datalist>` : ""}
        <div class="filtros-rodape"><span class="espaco"></span>
            <button type="submit" class="botao" data-acao="comparar">Comparar</button></div>
    </form>`;
}

/** Tabela "por máquina": peças boas e perda % de cada item em cada máquina. */
function htmlCompmatrizoPorMaquina(r) {
    const maquinas = [...new Set(r.itens.flatMap((i) => i.por_maquina.map((m) => m.maquina)))];
    if (!maquinas.length) return "";
    const maiorPerda = Math.max(...r.itens.flatMap((i) => i.por_maquina.map((m) => m.perda_pct || 0)), 0.1);
    const linhas = maquinas.map((maquina) => `<tr><th scope="row">${escapar(maquina)}</th>${r.itens.map((item) => {
        const m = item.por_maquina.find((x) => x.maquina === maquina);
        if (!m) return '<td class="texto-suave">-</td>';
        const barra = m.perda_pct === null ? "" : `<span class="mini-barra"><span style="width:${((m.perda_pct / maiorPerda) * 100).toFixed(1)}%"></span></span>`;
        return `<td><div class="celula-comparada"><span><b>${formatarNumero(m.pecas_boas)}</b> boas</span>
            <small>${formatarPercentual(m.perda_pct)} de perda</small>${barra}</div></td>`;   // máquina: só informação (a situação é da OP, pelo CPA)
    }).join("")}</tr>`).join("");
    return `<div class="cartao secao">
        <div class="cartao-titulo">Por máquina ${htmlAjuda("Peças boas e perda % de cada item em cada máquina. A barra mostra a perda: quanto maior, pior.")}</div>
        <div class="tabela-rolagem"><table class="tabela-compacta tabela-comparar">
            <thead><tr><th>Máquina</th>${r.itens.map((i) => `<th>${escapar(i.nome)}</th>`).join("")}</tr></thead>
            <tbody>${linhas}</tbody></table></div>
    </div>`;
}

/** Resultado da comparação. "r" é a resposta de /api/comparar. */
function htmlResultadoComparar(r) {
    const cabecalho = r.itens.map((i) => `<th scope="col">
        ${r.tipo === "op" ? `<a href="#/op/${encodeURIComponent(i.nome)}">OP ${escapar(i.nome)}</a>` : escapar(i.nome)}
        ${i.detalhe ? `<small class="sub">${escapar(i.detalhe)}</small>` : ""}</th>`).join("");
    const linhas = r.linhas.map((l) => `<tr><th scope="row">${escapar(l.rotulo)}${ORIGEM_LINHA_COMPARAR[l.rotulo] ? ` ${logoMini(ORIGEM_LINHA_COMPARAR[l.rotulo])}` : ""}${l.melhor ? htmlAjuda("Em verde, o melhor valor (menor).") : ""}</th>
        ${l.valores.map((v, n) => `<td class="${["situacao", "status"].includes(l.formato) ? "" : "numero"} ${l.destaque === n ? "melhor-valor" : ""}">${valorComparado(v, l.formato)}</td>`).join("")}</tr>`).join("");
    return `<div class="cartao secao">
        <div class="cartao-titulo cartao-titulo-abas"><span>Lado a lado</span>
            <button type="button" class="botao botao-contorno botao-pequeno" data-acao="csv-comparar">${ICONES.baixar} Exportar para Excel</button></div>
        <div class="tabela-rolagem"><table class="tabela-compacta tabela-comparar">
            <thead><tr><th></th>${cabecalho}</tr></thead><tbody>${linhas}</tbody></table></div>
    </div>
    ${htmlCompmatrizoPorMaquina(r)}`;
}

/** Página inteira. "resultado" pode ser null (ainda faltam itens) ou {erro}. */
function htmlComparar(tipo, itens, opcoes, resultado) {
    let corpo = `<div class="cartao mensagem-estado"><h2>Escolha o que comparar</h2>
        <p>Selecione o tipo e preencha pelo menos dois itens. Você também pode marcar OPs na lista de OPs e clicar em "Comparar".</p></div>`;
    if (resultado && resultado.erro) {
        corpo = `<div class="cartao mensagem-estado"><h2>Não foi possível comparar</h2><p>${escapar(resultado.erro)}</p></div>`;
    } else if (resultado) {
        corpo = htmlResultadoComparar(resultado);
    }
    return `<div class="tela">
        <div class="titulo-pagina"><h1>Comparar</h1></div>
        ${htmlFormComparar(tipo, itens, opcoes)}
        <div id="resultado-comparar">${corpo}</div>
    </div>`;
}

/** Linhas do CSV da comparação. */
function csvComparar(r) {
    const cabecalho = ["", ...r.itens.map((i) => i.nome)];
    const linhas = r.linhas.map((l) => [l.rotulo, ...l.valores.map((v) => (l.formato === "situacao" ? situacao(v).rotulo : l.formato === "status" ? (STATUS_OP[v] ? STATUS_OP[v].rotulo : "") : v ?? ""))]);
    return { cabecalho, linhas };
}
