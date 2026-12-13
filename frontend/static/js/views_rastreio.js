/*
 * views_rastreio.js - tela "Rastreabilidade" (#/rastreio): de onde veio e para onde foi cada lote.
 *
 *   #/rastreio                      -> pesquisa + indicadores (cobertura, lotes com perda acima, fornecedores, divergências)
 *   #/rastreio?q=00748945           -> pesquisa: abre direto se só uma coisa casa; senão, as opções
 *   #/rastreio?lote= | nf= | material= | op= | palete= | divergencia=
 *   #/rastreio?tintas=abertas         -> tintas da arte das OPs abertas (as que vão rodar), OP × tinta
 * Tudo vem de /api/rastreio/... (backend/services/rastreio.py). Só dado lançado no ERP: o que o ERP não registra
 * (a OP da cola que sai para a máquina) aparece como fato ("rodaram na máquina"), nunca como uso.
 * "Imprimir" monta o cabeçalho do relatório (emitido em, dados de, tempo de montagem) e chama a impressão.
 */

const RASTREIO_TIPOS = ["lote", "nf", "material", "op", "palete", "divergencia", "tintas"];
let rastreioAtual = null;     // { tipo, valor, dados, ms } da página desenhada (para o relatório impresso)

function linkRastreio(tipo, valor) {
    return `#/rastreio?${tipo}=${encodeURIComponent(valor)}`;
}

function linkOpRastreio(op) {
    return `<a href="#/op/${encodeURIComponent(op)}" title="Abrir a OP"><b>${escapar(op)}</b></a>`;
}

function linkLoteRastreio(lote) {
    return `<a href="${linkRastreio("lote", lote)}" title="Rastrear este lote"><b>${escapar(lote)}</b></a>`;
}

function qtdRastreio(quantidade, unidade) {
    if (quantidade === null || quantidade === undefined) return "-";
    return `${formatarNumero(quantidade)}${unidade ? ` <small>${escapar(unidade.toLowerCase())}</small>` : ""}`;
}

/** "COL 01-A" ou "Colagem 04 (COL 01-A no ERP)"; centro sem máquina = "centro de custo 599". */
function textoMaquinasRastreio(maquinas, centro) {
    if (!maquinas || !maquinas.length) return `centro de custo ${escapar(centro || "-")}`;
    return maquinas.map((m) => (m.maquina_producao && m.maquina_producao !== m.maquina
        ? `${escapar(m.maquina_producao)} <small class="texto-suave">(${escapar(m.maquina)} no ERP)</small>` : escapar(m.maquina))).join(", ");
}

function htmlRastreioEsqueleto(params) {
    const termo = params.get("q") || RASTREIO_TIPOS.map((t) => params.get(t)).find(Boolean) || "";
    return `<div class="tela tela-rastreio">
        <div class="rastreio-relatorio so-impressao" id="rastreio-relatorio"></div>
        <header class="rastreio-topo">
            <div><h1>Rastreabilidade</h1>
                </div>
            <form class="rastreio-busca" data-rastreio-busca role="search">
                <input type="search" id="rastreio-termo" value="${escapar(params.get("divergencia") || params.get("tintas") ? "" : termo)}"
                    placeholder="Lote, NF, palete, OP ou material" aria-label="O que rastrear" autocomplete="off" spellcheck="false">
                <button type="submit" class="botao">Rastrear</button>
            </form>
        </header>
        <div id="rastreio-conteudo"><div class="esqueleto esqueleto-tabela"></div></div>
    </div>`;
}

/* ------------------------------ Indicadores (sem pesquisa) ------------------------------ */

function htmlRastreioIndicadores(ind) {
    const planta = Planta.efetiva(lerRota().params.get("planta") || "");
    const divergencias = ind.divergencias.map((d) => `<a class="cartao rastreio-divergencia ${d.n ? "tem" : ""} ${d.n === null ? "sem-dado" : ""}"
            href="${linkRastreio("divergencia", d.tipo)}${planta ? `&planta=${planta}` : ""}"
            ${d.n === null ? `title="${escapar(ind.indisponivel_lotes || "")}"` : ""}>
        <span class="valor">${d.n === null ? "–" : formatarNumero(d.n)}</span>
        <span class="rotulo">${escapar(d.titulo)} ${htmlAjuda(d.explicacao)}</span>
    </a>`).join("");
    const cobertura = ind.cobertura.slice(0, 12).map((c) => {
        const pct = c.pct_quantidade_op ?? c.pct_op;
        const base = c.pct_quantidade_op !== null ? "da quantidade" : "dos lotes";
        return `<li class="rastreio-cobertura-linha" title="${escapar(c.exemplo || "")}">
            <span class="rastreio-cobertura-grupo">${escapar(c.grupo)}<small>${escapar(c.exemplo || "")}</small></span>
            <span class="rastreio-barra" role="img" aria-label="${formatarPercentual(pct)} ${base} com OP">
                <span style="width:${Math.max(pct, 0.6)}%"></span></span>
            <span class="rastreio-cobertura-pct ${pct < 50 ? "baixa" : ""}">${formatarPercentual(pct)}</span>
        </li>`;
    }).join("");
    const lotesPerda = ind.lotes_perda.map((l) => `<tr>
        <td data-valor="${escapar(l.lote)}">${linkLoteRastreio(l.lote)}<small class="sub">${escapar(l.item || "")} ${escapar(l.descricao || "")}</small></td>
        <td>${escapar(l.grupo || "-")}</td>
        <td>${escapar(l.fornecedor || "-")}</td>
        <td class="numero" data-valor="${l.perda_pct}"><b>${formatarPercentual(l.perda_pct)}</b> <small class="texto-suave">${contagem(l.ops, "OP", "OPs")}</small></td>
        <td class="numero" data-valor="${l.perda_pct_outros}">${formatarPercentual(l.perda_pct_outros)} <small class="texto-suave">${contagem(l.ops_outros, "OP", "OPs")}</small></td>
        <td class="numero rastreio-acima" data-valor="${l.diferenca_pp}">+${formatarNumero(l.diferenca_pp)} p.p.</td>
    </tr>`);
    const fornecedores = ind.fornecedores.map((f) => `<tr>
        <td>${escapar(f.fornecedor)}</td><td class="numero">${formatarNumero(f.ops)}</td>
        <td class="numero" data-valor="${f.producao}">${formatarNumero(f.producao)}</td>
        <td class="numero" data-valor="${f.perda_pct}"><b>${formatarPercentual(f.perda_pct)}</b></td></tr>`);
    const desde = ind.desde ? `desde ${dataBr(ind.desde)}` : "";
    return `${ind.indisponivel_lotes ? `<div class="aviso-erro" role="status">${escapar(ind.indisponivel_lotes)}</div>` : ""}
    <p class="rastreio-atalhos">Consultas prontas:
        <a class="chip" href="${linkRastreio("tintas", "abertas")}" title="Quais tintas e vernizes estão na arte das OPs abertas (as que vão rodar), OP por OP, com torre e lado">Tintas das OPs abertas</a></p>
    <section class="rastreio-bloco">
        <h2>Divergências para auditoria <small class="texto-suave">${desde}</small></h2>
        <div class="rastreio-divergencias">${divergencias}</div>
    </section>
    <div class="rastreio-grade">
        <section class="cartao rastreio-bloco-cartao">
            <div class="cartao-titulo">Quanto de cada material dá para rastrear até a OP
                ${htmlAjuda("Das saídas com lote de cada grupo de material, quanto foi requisitado para uma OP (rastreável: lote → OP → cliente) e quanto saiu para o centro de custo da máquina, sem dizer a OP. Em % da quantidade quando todas as saídas do grupo estão na mesma unidade; senão, em % dos lotes. Para rastrear cola e verniz por OP, eles teriam de sair por requisição da OP.")}</div>
            <ul class="rastreio-cobertura">${cobertura || '<li class="vazio">Sem saídas com lote no período.</li>'}</ul>
        </section>
        <section class="cartao rastreio-bloco-cartao">
            <div class="cartao-titulo">Perda por fornecedor do cartão ${logoMini("producao")}
                ${htmlAjuda("Perda % das OPs cujo cartão veio todo do mesmo fornecedor (pelo lote: requisição da OP → entrada do lote). OP com cartão de dois fornecedores fica de fora. Comparação, não causa.")}</div>
            ${htmlTabelaExpansivel([{ titulo: "Fornecedor" }, { titulo: "OPs", numerica: true }, { titulo: "Produção", numerica: true }, { titulo: "Perda", numerica: true }],
                fornecedores, "Sem OPs suficientes para comparar.", 8, "rastreio-fornecedores")}
        </section>
    </div>
    <section class="cartao rastreio-bloco-cartao">
        <div class="cartao-titulo">Lotes com perda acima dos outros lotes do mesmo material ${logoMini("producao")}
            ${htmlAjuda("Perda % das OPs que receberam o lote × perda % das OPs que receberam outros lotes do mesmo material (OP inteira, Produção). Só com pelo menos 2 OPs de cada lado e a produção mínima das Configurações. É uma pista para investigar, não a causa.")}</div>
        ${htmlTabelaExpansivel([{ titulo: "Lote" }, { titulo: "Grupo" }, { titulo: "Fornecedor" }, { titulo: "Perda das OPs do lote", numerica: true },
            { titulo: "Perda com outros lotes", numerica: true }, { titulo: "Acima", numerica: true }],
            lotesPerda, "Nenhum lote acima dos outros do mesmo material.", 10, "rastreio-lotes-perda")}
    </section>`;
}

/* ------------------------------ Partes da página do lote ------------------------------ */

/** O destaque da tela: o caminho do lote, de onde veio até quem recebeu. */
function htmlRastreioCaminho(d) {
    const r = d.para_frente.resumo;
    const etapas = [];
    if (d.origem.entradas.length) {
        const e = d.origem.entradas[0];
        etapas.push({ titulo: "Entrada", principal: escapar(e.fornecedor || "Fornecedor não informado"),
            detalhe: `NF ${escapar(e.nf || "-")} · ${dataBr(e.data)} · ${qtdRastreio(e.quantidade, e.unidade)}${d.origem.entradas.length > 1 ? ` · +${d.origem.entradas.length - 1} NF` : ""}` });
    } else if (d.origem.producoes.length) {
        const p = d.origem.producoes[0];
        etapas.push({ titulo: "Produzido", principal: `OP ${linkOpRastreio(p.op)}`,
            detalhe: `${escapar(p.cliente || "")} · ${dataBr(p.data)} · ${qtdRastreio(p.quantidade, p.unidade)}` });
    } else if (d.indisponivel_lotes) {
        etapas.push({ titulo: "Entrada", principal: "Indisponível", detalhe: escapar(d.indisponivel_lotes) });
    } else {
        etapas.push({ titulo: "Entrada", principal: "Fora do período lido", detalhe: "A entrada deste lote é anterior aos dados do banco." });
    }
    const maquinas = new Set(d.maquinas.filter((m) => !m.devolucao).map((m) => m.centro_custo));
    if (d.para_ops.length || maquinas.size) {
        etapas.push({ titulo: "Usado", principal: [d.para_ops.length ? contagem(d.para_ops.length, "OP", "OPs") : "", maquinas.size ? contagem(maquinas.size, "máquina", "máquinas") : ""].filter(Boolean).join(" e "),
            detalhe: d.para_ops.length ? "requisitado para a OP" : "requisitado para a máquina, sem OP" });
    }
    if (r.lotes_produzidos > 0) {
        etapas.push({ titulo: "Virou", principal: contagem(r.lotes_produzidos, "lote", "lotes"), detalhe: "produzidos pelas OPs" });
    }
    if (r.nfs > 0) {
        etapas.push({ titulo: "Faturado", principal: contagem(r.clientes, "cliente", "clientes"),
            detalhe: contagem(r.nfs, "NF de venda", "NFs de venda") });
    }
    return `<ol class="rastreio-caminho" aria-label="Caminho do lote">
        ${etapas.map((e) => `<li><span class="rastreio-etapa">${e.titulo}</span><b>${e.principal}</b><small>${e.detalhe}</small></li>`).join("")}
    </ol>`;
}

function htmlRastreioBalanco(b) {
    const un = b.unidade;
    const partes = [["Para OPs", b.para_ops, "ops"], ["Para máquinas", b.para_maquinas, "maquinas"]];
    if (b.diferenca !== null && b.diferenca > 0) partes.push(["Diferença", b.diferenca, "diferenca"]);
    const total = b.entrou > 0 ? b.entrou : partes.reduce((s, p) => s + Math.max(p[1] || 0, 0), 0);
    const barra = b.diferenca !== null && total > 0
        ? `<div class="rastreio-balanco-barra" aria-hidden="true">${partes.filter((p) => p[1] > 0).map((p) =>
            `<span class="parte-${p[2]}" style="width:${Math.min(p[1] / total * 100, 100)}%"></span>`).join("")}</div>` : "";
    const valores = [["Entrou", b.entrou, "entrou"], ...partes.filter((p) => p[2] !== "diferenca")];
    const nfs = b.nfs ? `<div class="rastreio-balanco-valor faturado"><span>NFs de venda</span><b>${formatarNumero(b.nfs)}</b></div>` : "";
    const diferenca = b.diferenca === null ? "" : `<div class="rastreio-balanco-valor diferenca ${b.diferenca < 0 ? "negativa" : ""}">
        <span>Diferença ${htmlAjuda("Entrou − para OPs − para máquinas. O ERP não tem saldo por lote que o OPTracker leia: a diferença é o que ficou no estoque ou saiu por outros lançamentos (listados abaixo, sem sinal).")}</span>
        <b>${qtdRastreio(b.diferenca, un)}</b></div>`;
    return `<section class="cartao rastreio-balanco" aria-label="Balanço do lote">
        <div class="rastreio-balanco-valores">
            ${valores.map((v) => `<div class="rastreio-balanco-valor ${v[2]}"><span>${v[0]}</span><b>${qtdRastreio(v[1], un)}</b></div>`).join("")}
            ${nfs}
            ${diferenca}
        </div>
        ${barra}
        ${b.outros.length ? `<p class="texto-suave rastreio-balanco-outros">Outros lançamentos (sem sinal confirmado): ${b.outros.map((o) => `${escapar(o.transacao)} ${formatarNumero(o.quantidade)}`).join(", ")}</p>` : ""}
        ${b.aviso ? `<p class="texto-suave rastreio-balanco-outros">${escapar(b.aviso)}</p>` : ""}
    </section>`;
}

function htmlRastreioOpNo(no) {
    const perda = no.perda_pct === null || no.perda_pct === undefined ? "" : ` · perda ${formatarPercentual(no.perda_pct)}`;
    return `<span class="rastreio-no-op">OP ${linkOpRastreio(no.op)} ${htmlStatusCodigo(no.status_op)}
        <small>${escapar(no.cliente || "")}${no.produto ? ` · ${escapar(no.produto)}` : ""}${perda}</small>
        ${no.quantidade !== null && no.quantidade !== undefined ? `<span class="rastreio-qtd">${qtdRastreio(no.quantidade, no.unidade)}</span>` : ""}</span>`;
}

function htmlRastreioNfs(faturado) {
    if (!faturado || !faturado.length) return "";
    return `<span class="rastreio-nfs">${faturado.map((f) => `<a class="chip" href="${linkRastreio("nf", f.nf)}" title="${escapar(f.cliente || "")}${f.oc ? ` · OC ${escapar(f.oc)}` : ""}">NF ${escapar(f.nf)} · ${escapar(f.cliente || "")} · ${qtdRastreio(f.quantidade, f.unidade)}</a>`).join("")}</span>`;
}

/** Para frente: lote -> OPs que receberam -> lotes que produziram (com NFs) -> ... */
function htmlRastreioFrente(no, raiz = true) {
    const ops = no.ops.map((op) => `<li>${htmlRastreioOpNo(op)}
        ${op.lotes.length ? `<ul>${op.lotes.map((l) => `<li>${htmlRastreioLoteFrente(l)}</li>`).join("")}</ul>` : ""}</li>`).join("");
    if (raiz) return ops ? `<ul class="rastreio-arvore">${ops}</ul>` : "";
    return ops;
}

function htmlRastreioLoteFrente(l) {
    const filhos = htmlRastreioFrente(l, false);
    return `<span class="rastreio-no-lote">Lote ${linkLoteRastreio(l.lote)} <small>${escapar(l.item || "")}${l.descricao ? ` · ${escapar(l.descricao)}` : ""}</small>
        ${l.quantidade !== null && l.quantidade !== undefined ? `<span class="rastreio-qtd">${qtdRastreio(l.quantidade, l.unidade)}</span>` : ""}</span>
        ${htmlRastreioNfs(l.faturado)}
        ${l.corte ? '<small class="texto-suave">(continua: abra o lote)</small>' : ""}
        ${filhos ? `<ul>${filhos}</ul>` : ""}`;
}

/** Para trás: lote -> OP que produziu -> lotes que entraram (com a entrada) -> ... */
function htmlRastreioTras(no) {
    const ops = no.produzido_por.map((op) => `<li>${htmlRastreioOpNo(op)}
        ${op.lotes.length ? `<ul>${op.lotes.map((l) => `<li>${htmlRastreioLoteTras(l)}</li>`).join("")}</ul>` : ""}</li>`).join("");
    return ops;
}

function htmlRastreioLoteTras(l) {
    const entrada = l.origem && l.origem.entradas.length ? l.origem.entradas[0] : null;
    const origem = entrada ? `<span class="rastreio-origem">${escapar(entrada.fornecedor || "")} · NF ${escapar(entrada.nf || "-")} · ${dataBr(entrada.data)}</span>` : "";
    const filhos = htmlRastreioTras(l);
    return `<span class="rastreio-no-lote">Lote ${linkLoteRastreio(l.lote)} <small>${escapar(l.item || "")}${l.descricao ? ` · ${escapar(l.descricao)}` : ""}</small>
        ${l.quantidade !== null && l.quantidade !== undefined ? `<span class="rastreio-qtd">${qtdRastreio(l.quantidade, l.unidade)}</span>` : ""}</span>
        ${origem}${l.corte ? '<small class="texto-suave">(continua: abra o lote)</small>' : ""}
        ${filhos ? `<ul>${filhos}</ul>` : ""}`;
}

function htmlRastreioMaquinas(d) {
    if (!d.maquinas.length) return "";
    const linhas = d.maquinas.map((m) => `<tr>
        <td data-valor="${escapar(m.data || "")}">${dataBr(m.data)}</td>
        <td>${textoMaquinasRastreio(m.maquinas, m.centro_custo)}</td>
        <td>${m.devolucao ? '<span class="texto-suave">Devolução</span>' : "Requisição"} <small class="texto-suave">${escapar(m.requisicao || "")}</small></td>
        <td class="numero" data-valor="${m.quantidade}">${m.devolucao ? "−" : ""}${qtdRastreio(m.quantidade, m.unidade)}</td></tr>`);
    const janelas = d.janelas.map((j) => {
        const nome = j.maquina_producao || textoMaquinasRastreio(j.maquinas, j.centro_custo);
        const periodos = j.intervalos.map((i) => (i.ate ? `${dataBr(i.de)} a ${dataBr(i.ate)}` : `desde ${dataBr(i.de)}`)).join("; ");
        if (j.ops === null) {
            return `<details class="rastreio-janela"><summary>${nome}: ${periodos}</summary>
                <p class="texto-suave">${j.maquinas.length ? "O centro de custo tem mais de uma máquina no cadastro do ERP: não dá para dizer em qual o lote estava." : "O centro de custo não tem máquina no cadastro do ERP."}</p></details>`;
        }
        const ops = j.ops.map((o) => `<li>OP ${linkOpRastreio(o.op)} <small>${escapar(o.cliente || "")}${o.produto ? ` · ${escapar(o.produto)}` : ""} · ${o.de === o.ate ? dataBr(o.de) : `${dataBr(o.de)} a ${dataBr(o.ate)}`}</small></li>`).join("");
        return `<details class="rastreio-janela"><summary><b>${escapar(nome)}</b>: ${contagem(j.ops.length, "OP rodou", "OPs rodaram")} enquanto este lote era o último requisitado (${periodos})</summary>
            <p class="texto-suave">O ERP não registra em qual OP o material foi usado: estas OPs tiveram produção no sistema de produção nesta máquina entre a requisição deste lote e a de outro lote do mesmo material.</p>
            ${ops ? `<ul class="rastreio-lista-ops">${ops}</ul>` : '<p class="vazio">Nenhuma produção no sistema de produção nesta máquina nesse período.</p>'}</details>`;
    }).join("");
    return `<section class="cartao rastreio-bloco-cartao">
        <div class="cartao-titulo">Requisitado para máquinas ${logoMini("apontamentos")}
            ${htmlAjuda("Saídas para o centro de custo da máquina (RMC) e devoluções (DMI). Não dizem a OP: é como sai quase toda a cola e boa parte da tinta. A máquina é a do cadastro do ERP (centro de custo).")}</div>
        ${htmlTabelaExpansivel([{ titulo: "Data" }, { titulo: "Máquina" }, { titulo: "Lançamento" }, { titulo: "Quantidade", numerica: true }],
            linhas, "", 8, "rastreio-maquinas")}
        ${janelas ? `<div class="rastreio-janelas">${janelas}</div>` : ""}
    </section>`;
}

/** "Impressora 01 (01/10 a 03/10/2026)"; período de um dia só = a data. */
function textoPeriodoRastreio(de, ate) {
    return de === ate ? dataBr(de) : `${dataBr(de)} a ${dataBr(ate)}`;
}

/** As OPs que receberam o lote, com as máquinas em que cada uma rodou (Produção) e quando. */
function htmlRastreioOpsDoLote(paraOps) {
    if (!paraOps.length) return "";
    const linhas = paraOps.map((o) => {
        const maquinas = (o.maquinas || []).map((m) => `<span class="rastreio-maquina-op"><b>${escapar(m.maquina)}</b> <small class="texto-suave">${textoPeriodoRastreio(m.de, m.ate)}</small></span>`).join("");
        return `<tr><td data-valor="${escapar(o.op)}">${linkOpRastreio(o.op)}</td><td>${htmlStatusCodigo(o.status_op)}</td>
            <td data-valor="${escapar(o.data || "")}">${dataBr(o.data)}</td>
            <td class="numero" data-valor="${o.quantidade ?? ""}">${qtdRastreio(o.quantidade, o.unidade)}</td>
            <td data-valor="${escapar((o.maquinas || []).map((m) => m.maquina).join(", "))}"
                data-exportar="${escapar((o.maquinas || []).map((m) => `${m.maquina} (${textoPeriodoRastreio(m.de, m.ate)})`).join("; ") || "sem produção no sistema de produção")}">${maquinas || '<span class="texto-suave">sem produção no sistema de produção</span>'}</td>
            <td class="numero" data-valor="${o.perda_pct ?? ""}">${formatarPercentual(o.perda_pct)}</td>
            <td>${escapar(o.cliente || "-")}</td><td>${escapar(o.produto || "-")}</td></tr>`;
    });
    return `<section class="cartao rastreio-bloco-cartao">
        <div class="cartao-titulo">OPs que receberam este lote ${logoMini("apontamentos")}
            ${htmlAjuda("Requisição do lote para a OP no ERP (RMP/RME menos devolução DMP): a quantidade líquida e a data do 1º lançamento. As máquinas e os dias são os do sistema de produção: onde e quando a OP rodou. O ERP não diz em qual máquina o material entrou; o cartão passa por todas as etapas da OP.")}</div>
        ${htmlTabelaExpansivel([{ titulo: "OP" }, { titulo: "Status" }, { titulo: "1ª requisição" }, { titulo: "Quantidade", numerica: true },
            { titulo: "Máquinas em que a OP rodou (Produção)" }, { titulo: "Perda da OP", numerica: true }, { titulo: "Cliente" }, { titulo: "Produto" }],
            linhas, "", 15, "rastreio-ops-lote")}
    </section>`;
}

function htmlRastreioLancamentos(lancamentos) {
    const linhas = lancamentos.map((l) => `<tr>
        <td data-valor="${escapar(l.data || "")}">${dataBr(l.data)}</td><td>${escapar(l.tipo)} <small class="texto-suave">${escapar(l.transacao || "")}</small></td>
        <td>${escapar(l.documento || "")}</td><td>${escapar(l.quem || "")}</td>
        <td class="numero" data-valor="${l.quantidade ?? ""}">${qtdRastreio(l.quantidade, l.unidade)}</td></tr>`);
    return `<details class="cartao rastreio-lancamentos"><summary class="cartao-titulo">Todos os lançamentos do lote (${formatarNumero(lancamentos.length)})</summary>
        ${htmlTabelaExpansivel([{ titulo: "Data" }, { titulo: "Lançamento" }, { titulo: "Documento" }, { titulo: "Onde / quem" }, { titulo: "Quantidade", numerica: true }],
            linhas, "Nenhum lançamento.", 30, "rastreio-lancamentos")}
    </details>`;
}

function htmlRastreioCabecalho(titulo, subtitulo, extra = "") {
    return `<div class="rastreio-titulo">
        <div><h2>${titulo}</h2>${subtitulo ? `<p>${subtitulo}</p>` : ""}</div>
        <div class="rastreio-titulo-acoes">${extra}
            <button type="button" class="botao botao-contorno botao-pequeno" data-acao="rastreio-exportar" title="Baixa um arquivo do Excel com todas as tabelas desta página e o caminho do lote (para trás e para frente), nível por nível">${ICONES.baixar} Exportar para Excel</button>
            <button type="button" class="botao botao-contorno botao-pequeno" data-acao="rastreio-imprimir" title="Relatório de rastreabilidade para auditoria">${ICONES.imprimir} Imprimir</button></div>
    </div>`;
}

function htmlRastreioLote(d) {
    const sub = [d.item ? `<b>${escapar(d.item)}</b>` : "", escapar(d.descricao || ""), d.grupo ? `<span class="chip chip-estatico">${escapar(d.grupo)}</span>` : ""].filter(Boolean).join(" ");
    const material = d.item ? `<a class="botao botao-contorno botao-pequeno" href="${linkRastreio("material", d.item)}" title="Todos os lotes deste material">Outros lotes</a>` : "";
    const frente = htmlRastreioFrente(d.para_frente.arvore);
    const nfsDoLote = d.faturado.length ? `<section class="cartao rastreio-bloco-cartao">
        <div class="cartao-titulo">NFs de venda deste lote ${logoMini("apontamentos")}</div>
        ${htmlTabelaExpansivel([{ titulo: "NF" }, { titulo: "Data" }, { titulo: "Cliente" }, { titulo: "OC do cliente" }, { titulo: "Quantidade", numerica: true }],
            d.faturado.map((f) => `<tr><td><a href="${linkRastreio("nf", f.nf)}"><b>${escapar(f.nf)}</b></a></td><td data-valor="${escapar(f.data || "")}">${dataBr(f.data)}</td>
                <td>${escapar(f.cliente || "-")}</td><td>${escapar(f.oc || "-")}</td><td class="numero" data-valor="${f.quantidade}">${qtdRastreio(f.quantidade, f.unidade)}</td></tr>`),
            "", 10, "rastreio-nfs-lote")}
    </section>` : "";
    // O mesmo número de lote em mais de um item (produto acabado): a página é de um item só, nunca a soma dos dois.
    const outrosItens = (d.itens_do_lote || []).filter((i) => !i.escolhido);
    const avisoItens = outrosItens.length ? `<div class="aviso-informacao" role="status">Este número de lote também existe em outro item:
        ${outrosItens.map((i) => `<a href="${linkRastreio("lote", d.lote)}&item=${encodeURIComponent(i.item)}"><b>${escapar(i.item)}</b>${i.descricao ? ` · ${escapar(i.descricao)}` : ""}</a>`).join(", ")}.
        Aqui está só o item ${escapar(d.item || "")}.</div>` : "";
    return `${d.indisponivel_lotes ? `<div class="aviso-erro" role="status">${escapar(d.indisponivel_lotes)}</div>` : ""}
        ${htmlRastreioCabecalho(`Lote ${escapar(d.lote)}`, sub, material)}
        ${avisoItens}
        ${htmlRastreioCaminho(d)}
        ${htmlRastreioBalanco(d.balanco)}
        ${d.para_tras ? `<section class="cartao rastreio-bloco-cartao"><div class="cartao-titulo">Para trás: o que entrou na OP que produziu este lote ${htmlAjuda("Os lotes requisitados para a OP que produziu este lote, com a entrada de cada um (fornecedor e NF de compra) ou a OP que os produziu, até o fornecedor.")}</div>
            <ul class="rastreio-arvore">${htmlRastreioTras(d.para_tras.arvore)}</ul></section>` : ""}
        ${htmlRastreioOpsDoLote(d.para_ops)}
        ${frente ? `<section class="cartao rastreio-bloco-cartao"><div class="cartao-titulo">Para frente: o que essas OPs produziram e para quem foi ${htmlAjuda("As OPs que requisitaram o lote, os lotes que elas produziram e as NFs de venda de cada um. Se um lote produzido virou insumo de outra OP, o caminho continua.")}</div>
            ${frente}</section>` : ""}
        ${nfsDoLote}
        ${htmlRastreioMaquinas(d)}
        ${htmlRastreioLancamentos(d.lancamentos)}`;
}

/* ------------------------------ NF, material, OP, palete, divergência ------------------------------ */

function htmlRastreioNf(d) {
    const vendas = d.vendas.map((v) => `<section class="cartao rastreio-bloco-cartao">
        <div class="cartao-titulo">NF de venda ${escapar(v.documento || v.nf)} <small>${escapar(v.cliente || "")} · ${dataBr(v.data)}</small></div>
        ${htmlTabelaExpansivel([{ titulo: "Lote" }, { titulo: "OP" }, { titulo: "OC do cliente" }, { titulo: "Quantidade", numerica: true }],
            v.itens.map((i) => `<tr><td>${linkLoteRastreio(i.lote)}</td><td>${i.op ? linkOpRastreio(i.op) : "-"}</td><td>${escapar(i.oc || "-")}</td>
                <td class="numero" data-valor="${i.quantidade}">${qtdRastreio(i.quantidade, i.unidade)}</td></tr>`), "", 20, "rastreio-nf-venda")}
    </section>`).join("");
    const compras = d.compras.map((c) => `<section class="cartao rastreio-bloco-cartao">
        <div class="cartao-titulo">NF de compra ${escapar(c.documento || c.nf)} <small>${escapar(c.fornecedor || "")} · ${dataBr(c.data)}</small></div>
        ${htmlTabelaExpansivel([{ titulo: "Lote" }, { titulo: "Material" }, { titulo: "Recebido", numerica: true }, { titulo: "OPs", numerica: true }, { titulo: "Máquinas", numerica: true }],
            c.itens.map((i) => `<tr><td>${linkLoteRastreio(i.lote)}</td><td>${escapar(i.item || "")} <small class="sub">${escapar(i.descricao || "")}</small></td>
                <td class="numero" data-valor="${i.quantidade}">${qtdRastreio(i.quantidade, i.unidade)}</td><td class="numero">${formatarNumero(i.ops)}</td><td class="numero">${formatarNumero(i.maquinas)}</td></tr>`), "", 20, "rastreio-nf-compra")}
    </section>`).join("");
    return `${htmlRastreioCabecalho(`NF ${escapar(d.nf)}`, "")}${vendas}${compras}`;
}

function htmlRastreioMaterial(d) {
    const m = d.material;
    const linhas = d.lotes.map((l) => {
        const acima = l.perda_pct !== null && l.perda_pct_outros !== null && l.perda_pct > l.perda_pct_outros;
        const origem = l.fornecedor ? `${escapar(l.fornecedor)} <small class="texto-suave">NF ${escapar(l.nf || "-")}</small>`
            : l.produzido_por ? `OP ${linkOpRastreio(l.produzido_por)}` : "-";
        return `<tr><td data-valor="${escapar(l.lote)}">${linkLoteRastreio(l.lote)}</td><td>${origem}</td>
            <td data-valor="${escapar(l.entrada || "")}">${dataBr(l.entrada)}</td>
            <td class="numero" data-valor="${l.recebido ?? ""}">${qtdRastreio(l.recebido, l.unidade)}</td>
            <td class="numero" data-valor="${l.para_ops ?? ""}">${qtdRastreio(l.para_ops, l.unidade)}</td>
            <td class="numero" data-valor="${l.para_maquinas ?? ""}">${qtdRastreio(l.para_maquinas, l.unidade)}</td>
            <td class="numero">${formatarNumero(l.ops)}</td>
            <td class="numero ${acima ? "rastreio-acima" : ""}" data-valor="${l.perda_pct ?? ""}">${formatarPercentual(l.perda_pct)}</td></tr>`;
    });
    return `${htmlRastreioCabecalho(`Material ${escapar(m.codigo || "")}`, `${escapar(m.descricao || "")} ${m.grupo ? `<span class="chip chip-estatico">${escapar(m.grupo)}</span>` : ""}`)}
        <p class="texto-suave">${contagem(d.total_lotes, "lote", "lotes")} · perda das OPs que usaram o material: <b>${formatarPercentual(d.perda_pct)}</b>
            ${htmlAjuda("Perda % (Produção, OP inteira) das OPs que receberam cada lote. Em vermelho, o lote cujas OPs perderam mais do que as que receberam outros lotes deste material.")}</p>
        <section class="cartao">${htmlTabelaExpansivel([{ titulo: "Lote" }, { titulo: "Origem" }, { titulo: "Entrada" }, { titulo: "Recebido", numerica: true },
            { titulo: "Para OPs", numerica: true }, { titulo: "Para máquinas", numerica: true }, { titulo: "OPs", numerica: true }, { titulo: "Perda das OPs", numerica: true }],
            linhas, "", 25, "rastreio-material")}</section>`;
}

function htmlRastreioOp(d) {
    const tras = d.para_tras.lotes.map((l) => `<li>${htmlRastreioLoteTras(l)}</li>`).join("");
    const frente = d.para_frente.lotes.map((l) => `<li>${htmlRastreioLoteFrente(l)}</li>`).join("");
    const maquinas = d.maquinas.filter((m) => m.lotes.length).map((m) => `<li><b>${escapar(m.maquina_producao)}</b>
        <small class="texto-suave">${m.de === m.ate ? dataBr(m.de) : `${dataBr(m.de)} a ${dataBr(m.ate)}`}</small>
        <span class="rastreio-nfs">${m.lotes.map((l) => `<a class="chip" href="${linkRastreio("lote", l.lote)}" title="${escapar(l.descricao || "")}">${escapar(l.item || "")} · lote ${escapar(l.lote)}</a>`).join("")}</span></li>`).join("");
    return `${htmlRastreioCabecalho(`OP ${linkOpRastreio(d.op)}`, `${escapar(d.cliente || "")}${d.produto ? ` · ${escapar(d.produto)}` : ""} ${htmlStatusCodigo(d.status_op)}`)}
        <section class="cartao rastreio-bloco-cartao"><div class="cartao-titulo">Entrou na OP ${htmlAjuda("Os lotes requisitados para a OP (RMP/RME − DMP) e a origem de cada um: o fornecedor e a NF de compra, ou a OP que o produziu.")}</div>
            ${tras ? `<ul class="rastreio-arvore">${tras}</ul>` : '<p class="vazio">Nenhum lote requisitado para esta OP.</p>'}</section>
        <section class="cartao rastreio-bloco-cartao"><div class="cartao-titulo">Saiu da OP ${htmlAjuda("Os lotes que a OP produziu, as NFs de venda e, se viraram insumo, as OPs seguintes.")}</div>
            ${frente ? `<ul class="rastreio-arvore">${frente}</ul>` : '<p class="vazio">A OP ainda não produziu nenhum lote.</p>'}</section>
        <section class="cartao rastreio-bloco-cartao"><div class="cartao-titulo">Cola e tinta nas máquinas enquanto a OP rodava ${htmlAjuda("Lotes requisitados para o centro de custo das máquinas da OP (sem OP) que eram os últimos requisitados nos dias em que a OP rodou ali (Produção). O ERP não registra o uso pela OP: é o que estava na máquina.")}</div>
            ${maquinas ? `<ul class="rastreio-maquinas-op">${maquinas}</ul>` : '<p class="vazio">Nenhum lote requisitado para as máquinas desta OP no período.</p>'}</section>`;
}

function htmlRastreioPalete(d) {
    if (!d.disponivel) return `<p class="vazio">${escapar(d.indisponivel)}</p>`;
    if (d.erro) return `<div class="aviso-erro" role="alert">${escapar(d.erro)}</div>`;
    if (!d.lancamentos.length) return `<p class="vazio">Nenhuma entrada de produto acabado com o palete ${escapar(d.palete)}.</p>`;
    return `${htmlRastreioCabecalho(`Palete ${escapar(d.palete)}`, "")}
        <section class="cartao">${htmlTabelaExpansivel([{ titulo: "Lote" }, { titulo: "OP" }, { titulo: "Entrada" }, { titulo: "Quantidade", numerica: true }],
            d.lancamentos.map((l) => `<tr><td>${l.lote ? linkLoteRastreio(l.lote) : "-"}</td><td>${l.op ? linkOpRastreio(l.op) : "-"}</td>
                <td>${dataBr(l.data)}</td><td class="numero">${qtdRastreio(l.quantidade, l.unidade)}</td></tr>`), "", 20, "rastreio-palete")}</section>`;
}

function htmlRastreioDivergencia(d) {
    if (d.n === null) {
        return `${htmlRastreioCabecalho(escapar(d.titulo), escapar(d.explicacao))}<p class="vazio">${escapar(d.indisponivel || "")}</p>`;
    }
    let colunas, linhas;
    if (d.tipo === "uso_antes_da_entrada") {
        colunas = [{ titulo: "Lote" }, { titulo: "Material" }, { titulo: "Fornecedor" }, { titulo: "Entrada" }, { titulo: "1º uso" }, { titulo: "Onde" }];
        linhas = d.itens.map((i) => `<tr><td>${linkLoteRastreio(i.lote)}</td><td>${escapar(i.item || "")} <small class="sub">${escapar(i.descricao || "")}</small></td>
            <td>${escapar(i.fornecedor || "-")}</td><td data-valor="${escapar(i.entrada || "")}">${dataBr(i.entrada)}</td>
            <td data-valor="${escapar(i.primeiro_uso || "")}">${dataBr(i.primeiro_uso)}</td><td>${escapar(i.onde || "")}</td></tr>`);
    } else {
        colunas = [{ titulo: "OP" }, { titulo: "Cliente" }, { titulo: "Produto" }, { titulo: "Emissão" }, { titulo: "Status" }];
        linhas = d.itens.map((i) => `<tr><td>${linkOpRastreio(i.op)}</td><td>${escapar(i.cliente || "")}</td><td>${escapar(i.produto || "")}</td>
            <td data-valor="${escapar(i.emissao || "")}">${dataBr(i.emissao)}</td><td>${htmlStatusCodigo(i.status_op)}</td></tr>`);
    }
    return `${htmlRastreioCabecalho(escapar(d.titulo), `${escapar(d.explicacao)} <b>${contagem(d.n, "ocorrência", "ocorrências")}</b>`)}
        <section class="cartao">${htmlTabelaExpansivel(colunas, linhas, "Nenhuma ocorrência.", 50, `rastreio-div-${d.tipo}`)}</section>`;
}

const STATUS_TINTAS = { abertas: "abertas", encerradas: "encerradas", canceladas: "canceladas", sem_status: "sem status" };

function tituloRastreio(tipo, valor, d) {
    if (tipo === "divergencia") return d.titulo;
    if (tipo === "tintas") return `Tintas das OPs ${STATUS_TINTAS[valor] || valor}`;
    return `${tipo === "nf" ? "NF" : tipo[0].toUpperCase() + tipo.slice(1)} ${valor}`;
}

/** Tintas da arte das OPs com um status (padrão: abertas): por tinta e OP × tinta, as duas exportáveis. */
function htmlRastreioTintas(d) {
    const status = STATUS_TINTAS[d.status] || d.status;
    const trocas = Object.entries(STATUS_TINTAS).filter(([k]) => k !== d.status)
        .map(([k, rotulo]) => `<a class="chip" href="${linkRastreio("tintas", k)}">OPs ${rotulo}</a>`).join("");
    const avisos = [
        d.ops_antes_do_inicio ? `${contagem(d.ops_antes_do_inicio, "OP emitida", "OPs emitidas")} antes de ${dataBr(d.lido_desde)} (a data inicial lida do banco) não ${d.ops_antes_do_inicio === 1 ? "tem" : "têm"} as tintas carregadas` : "",
        d.ops_sem_tintas ? `${contagem(d.ops_sem_tintas, "OP", "OPs")} sem tinta cadastrada na arte` : "",
    ].filter(Boolean).join(" · ");
    const porTinta = d.tintas.map((t) => `<tr>
        <td data-valor="${escapar(t.item)}"><a href="#/busca?status=${encodeURIComponent(d.status)}&material=${encodeURIComponent(t.item)}" title="Ver estas OPs na lista de OPs"><b>${escapar(t.item)}</b></a></td>
        <td>${escapar(t.descricao || "")}</td><td>${t.tipo === "verniz" ? "Verniz" : "Tinta"}</td>
        <td class="numero" data-valor="${t.ops}">${formatarNumero(t.ops)}</td>
        <td class="numero" data-valor="${t.requisitadas}">${formatarNumero(t.requisitadas)}</td></tr>`);
    const porOp = d.linhas.map((l) => `<tr>
        <td data-valor="${escapar(l.op)}">${linkOpRastreio(l.op)}</td><td data-valor="${escapar(l.emissao || "")}">${dataBr(l.emissao)}</td>
        <td>${l.tipo === "verniz" ? '<span class="texto-suave">Verniz</span>' : escapar(l.posicao || "-")}</td>
        <td data-valor="${escapar(l.item)}"><b>${escapar(l.item)}</b> <small class="sub">${escapar(l.descricao || "")}</small></td>
        <td>${escapar(LADOS_DA_TINTA[l.lado] || l.lado || "-")}</td>
        <td>${l.requisitada ? "Sim" : '<span class="texto-suave">Não</span>'}</td>
        <td>${escapar(l.arte || "-")}</td><td>${escapar(l.cliente || "-")}</td><td>${escapar(l.produto || "-")}</td><td>${escapar(l.planta || "-")}</td></tr>`);
    return `${htmlRastreioCabecalho(`Tintas das OPs ${escapar(status)}`,
            `${contagem(d.ops_com_tintas, "OP", "OPs")} com tinta na arte, de ${formatarNumero(d.ops)} ${escapar(status)} · ${contagem(d.tintas.length, "tinta ou verniz", "tintas e vernizes")}`)}
        <p class="texto-suave rastreio-atalhos">Ver também: ${trocas}</p>
        <p class="texto-suave rastreio-nota">É o <b>cadastro da arte</b> no ERP (a estrutura da OP): quais tintas, em que torre e lado. O ERP não guarda <b>quanto</b> de cada tinta a OP vai gastar.
            "Requisitada" = a OP já tem requisição dessa tinta; "Não" não quer dizer que não foi usada: a maior parte da tinta sai para a máquina, sem dizer a OP.${avisos ? ` ${escapar(avisos)}.` : ""}</p>
        <section class="cartao rastreio-bloco-cartao"><div class="cartao-titulo">Por tinta ${logoMini("apontamentos")}
            ${htmlAjuda("Quantas OPs têm a tinta na arte. Clique no código para abrir essas OPs na lista de OPs (com o filtro de material).")}</div>
            ${htmlTabelaExpansivel([{ titulo: "Tinta / verniz" }, { titulo: "Descrição" }, { titulo: "Tipo" }, { titulo: "OPs", numerica: true }, { titulo: "Já requisitada em", numerica: true }],
                porTinta, "Nenhuma tinta cadastrada nestas OPs.", 15, "rastreio-tintas")}</section>
        <section class="cartao rastreio-bloco-cartao"><div class="cartao-titulo">OP × tinta ${logoMini("apontamentos")}
            ${htmlAjuda("Uma linha por tinta de cada OP, na ordem das torres. Use o funil das colunas para filtrar (por tinta, cliente, planta...) e Exportar para Excel para levar o que filtrou.")}</div>
            ${d.total_linhas > d.linhas.length ? `<p class="texto-suave">Mostrando ${formatarNumero(d.linhas.length)} de ${formatarNumero(d.total_linhas)} linhas (as OPs mais recentes).</p>` : ""}
            ${htmlTabelaExpansivel([{ titulo: "OP" }, { titulo: "Emissão" }, { titulo: "Torre" }, { titulo: "Tinta / verniz" }, { titulo: "Lado" }, { titulo: "Requisitada" },
                { titulo: "Arte" }, { titulo: "Cliente" }, { titulo: "Produto" }, { titulo: "Planta" }], porOp, "Nenhuma tinta cadastrada nestas OPs.", 30, "rastreio-tintas-op")}</section>`;
}

function htmlRastreioResultados(r) {
    if (!r.resultados.length) {
        return `<p class="vazio">Nada encontrado para <b>${escapar(r.termo)}</b>. Confira o número: lote (com ou sem os zeros), NF, OP, código do material ou palete.</p>`;
    }
    return `<p class="texto-suave">Mais de uma coisa com <b>${escapar(r.termo)}</b>:</p>
        <ul class="rastreio-opcoes">${r.resultados.map((x) => `<li><a class="cartao" href="${linkRastreio(x.tipo, x.valor)}">
            <b>${escapar(x.titulo)}</b><small>${escapar(x.detalhe || "")}</small></a></li>`).join("")}</ul>`;
}

/* ------------------------------ Carregar e imprimir ------------------------------ */

async function carregarRastreio() {
    const { params } = lerRota();
    const area = document.getElementById("rastreio-conteudo");
    if (!area) return;
    const tipo = RASTREIO_TIPOS.find((t) => params.get(t));
    const inicio = performance.now();
    try {
        let html;
        if (params.get("q")) {
            const r = await Api.rastreioBusca(params.get("q"));
            if (!r.disponivel) { zerarTentativasCarregando("rastreio"); area.innerHTML = `<p class="vazio">${escapar(r.indisponivel)}</p>`; return; }
            if (r.resultados.length === 1) {
                history.replaceState(null, "", linkRastreio(r.resultados[0].tipo, r.resultados[0].valor));
                rotear({ silencioso: true, manterScroll: true });
                return;
            }
            html = htmlRastreioResultados(r);
            rastreioAtual = null;
        } else if (tipo) {
            const valor = params.get(tipo);
            const d = await Api.rastreio(tipo, valor, Planta.efetiva(params.get("planta") || ""), params.get("item") || "");
            if (d.disponivel === false) { zerarTentativasCarregando("rastreio"); area.innerHTML = `<p class="vazio">${escapar(d.indisponivel)}</p>`; return; }
            const desenhar = { lote: htmlRastreioLote, nf: htmlRastreioNf, material: htmlRastreioMaterial, op: htmlRastreioOp,
                palete: htmlRastreioPalete, divergencia: htmlRastreioDivergencia, tintas: htmlRastreioTintas }[tipo];
            html = desenhar(d);
            rastreioAtual = { tipo, valor, dados: d, ms: Math.round(performance.now() - inicio) };
            document.title = `${tituloRastreio(tipo, valor, d)} | Rastreabilidade | ${TITULO_BASE}`;
        } else {
            const ind = await Api.rastreioIndicadores(Planta.efetiva(params.get("planta") || ""));
            if (!ind.disponivel) { zerarTentativasCarregando("rastreio"); area.innerHTML = `<p class="vazio">${escapar(ind.indisponivel)}</p>`; return; }
            html = htmlRastreioIndicadores(ind);
            rastreioAtual = null;
        }
        if (!document.getElementById("rastreio-conteudo")) return;
        zerarTentativasCarregando("rastreio");
        area.innerHTML = html;
    } catch (erro) {
        if (erro.carregando && tentarDeNovoCarregando("rastreio", carregarRastreio)) return;
        if (erro.status === 404) {
            area.innerHTML = `<p class="vazio">${escapar(erro.message)} Confira o número ou pesquise de outro jeito (lote, NF, OP ou material).</p>`;
            return;
        }
        area.innerHTML = htmlMensagem({ titulo: "Não foi possível rastrear", texto: erro.message, botao: "Tentar novamente", acao: "recarregar" });
    }
}

/**
 * O caminho do lote (as árvores "para trás" e "para frente") em linhas, para o Excel: uma linha por lote ou OP, com o
 * nível (1 = ligado direto ao que foi pesquisado) e a origem (fornecedor e NF de compra) ou as NFs de venda.
 */
function linhasGenealogiaRastreio(d, tipo) {
    const linhas = [];
    const nfs = (faturado) => (faturado || []).map((f) => `NF ${f.nf} ${f.cliente || ""}`.trim()).join("; ");
    const op = (sentido, nivel, no) => linhas.push([sentido, nivel, "OP", no.op, no.cliente || "", no.produto || "", no.quantidade ?? "", no.unidade || "", no.status_op || ""]);
    const lote = (sentido, nivel, no, origem) => linhas.push([sentido, nivel, "Lote", no.lote, no.item || "", no.descricao || "", no.quantidade ?? "", no.unidade || "", origem]);
    const frente = (no, nivel) => {
        (no.ops || []).forEach((o) => {
            op("Para frente", nivel, o);
            (o.lotes || []).forEach((l) => { lote("Para frente", nivel + 1, l, nfs(l.faturado)); frente(l, nivel + 2); });
        });
    };
    const origemTras = (l) => {
        const e = l.origem && l.origem.entradas.length ? l.origem.entradas[0] : null;
        return e ? `${e.fornecedor || ""} · NF ${e.nf || "-"} · ${dataBr(e.data)}` : "";
    };
    const tras = (no, nivel) => {
        (no.produzido_por || []).forEach((o) => {
            op("Para trás", nivel, o);
            (o.lotes || []).forEach((l) => { lote("Para trás", nivel + 1, l, origemTras(l)); tras(l, nivel + 2); });
        });
    };
    if (tipo === "lote") {
        if (d.para_tras) tras(d.para_tras.arvore, 1);
        frente(d.para_frente.arvore, 1);
    } else if (tipo === "op") {
        d.para_tras.lotes.forEach((l) => { lote("Entrou na OP", 1, l, origemTras(l)); tras(l, 2); });
        d.para_frente.lotes.forEach((l) => { lote("Saiu da OP", 1, l, nfs(l.faturado)); frente(l, 2); });
    }
    return linhas;
}

function exportarRastreio(botao) {
    const area = document.getElementById("rastreio-conteudo");
    if (!area || !rastreioAtual) return;
    const { tipo, valor, dados } = rastreioAtual;
    const nome = tituloRastreio(tipo, valor, dados);
    const filtros = [["Pesquisado", nome]];
    if (ultimaAtualizacaoVista) filtros.push(["Dados do ERP lidos em", dadosDoErpLidosEm(ultimaAtualizacaoVista)]);
    const extras = ["lote", "op"].includes(tipo) ? [{ nome: "Caminho (genealogia)",
        cabecalho: ["Sentido", "Nível", "Tipo", "Lote / OP", "Material / cliente", "Descrição / produto", "Quantidade", "Unidade", "Origem / NFs / status"],
        linhas: linhasGenealogiaRastreio(dados, tipo) }] : [];
    exportarTabelasExcel(botao, area, `Rastreabilidade · ${nome}`, `rastreio-${tipo}-${String(valor).replace(/[^\w-]+/g, "_")}`, filtros, extras);
}

/** "2026-11-10T11:19:04|3" (atualizado_em|versão, como o app.js guarda) -> "10/11/2026, 11:19". */
function dadosDoErpLidosEm(versao) {
    return new Date(String(versao).split("|")[0]).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" });
}

/** Cabeçalho do relatório impresso (evidência para auditoria) e a impressão. */
function imprimirRastreio() {
    const relatorio = document.getElementById("rastreio-relatorio");
    if (relatorio) {
        const agora = new Date();
        const oque = rastreioAtual ? `${rastreioAtual.tipo === "nf" ? "NF" : rastreioAtual.tipo} ${rastreioAtual.valor}` : "indicadores";
        relatorio.innerHTML = `<h1>Relatório de rastreabilidade</h1>
            <p><b>${escapar(oque)}</b> · emitido em ${agora.toLocaleDateString("pt-BR")} ${agora.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })}
            ${ultimaAtualizacaoVista ? ` · dados do ERP lidos em ${escapar(dadosDoErpLidosEm(ultimaAtualizacaoVista))}` : ""}
            ${rastreioAtual ? ` · montado em ${formatarNumero(rastreioAtual.ms / 1000)} s` : ""}</p>`;
    }
    document.querySelectorAll(".tela-rastreio details").forEach((d) => { d.dataset.estavaAberto = d.open ? "1" : ""; d.open = true; });
    document.querySelectorAll(".tela-rastreio .tabela-expansivel").forEach((t) => t.classList.add("expandida"));
    window.print();
}

window.addEventListener("afterprint", () => {
    document.querySelectorAll(".tela-rastreio details").forEach((d) => { if (d.dataset.estavaAberto !== undefined) d.open = d.dataset.estavaAberto === "1"; });
});

document.addEventListener("submit", (evento) => {
    if (!evento.target.matches("[data-rastreio-busca]")) return;
    evento.preventDefault();
    const termo = document.getElementById("rastreio-termo").value.trim();
    if (termo) navegar(`/rastreio?q=${encodeURIComponent(termo)}`);
});
