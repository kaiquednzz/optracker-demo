/*
 * tabelas.js - ordenar e filtrar qualquer tabela, como no Excel / Power BI.
 *
 * Como usar: basta a tabela ter o atributo data-tabela="nome-unico". Ao aparecer na tela ela ganha:
 *   - clique no título da coluna: ordena (crescente -> decrescente -> ordem original);
 *   - botão de funil em cada coluna: menu com ordenar, buscar, lista de valores com caixas de
 *     seleção ("Selecionar tudo") e, em colunas de números, uma faixa "de ... até";
 *   - uma linha "Mostrando X de Y · Limpar filtros" quando há filtro.
 * Ordem e filtros de cada tabela ficam guardados enquanto a página estiver aberta (o mesmo
 * data-tabela redesenhado volta com eles), igual a uma planilha.
 *
 * Opções por atributo:
 *   <th data-sem-filtro>     coluna sem ordenar/filtrar (ex.: botões de ação)
 *   <td data-valor="123">    valor usado para ordenar/filtrar no lugar do texto da célula
 * Texto auxiliar dentro da célula (<small>, .sub, "?") não entra no valor.
 *
 * Tabelas paginadas no servidor (lista de OPs) NÃO usam este arquivo: lá a ordem é pedida à API,
 * senão só a página visível seria ordenada.
 */
const Tabelas = (() => {
    const estados = new Map();   // data-tabela -> { coluna, direcao, filtros: {indice: {valores:Set|null, de, ate}} }
    const LIMITE_VALORES = 400;  // valores distintos mostrados no menu (o resto é achado pela busca)
    let menuAberto = null;       // { tabela, coluna, distintos, botao (o funil) }

    /* ------------------------------ valores das células ------------------------------ */

    function textoDaCelula(celula) {
        if (!celula) return "";
        if (celula.dataset.valor !== undefined) {
            // O data-valor numérico vem no formato do JavaScript ("27.6"): vira o brasileiro ("27,6"), senão
            // o ponto era lido como milhar (276) e a coluna ordenava e filtrava errado.
            const v = celula.dataset.valor;
            if (v === "null" || v === "undefined") return "";
            return /^-?\d+\.\d+$/.test(v) ? v.replace(".", ",") : v;
        }
        const copia = celula.cloneNode(true);
        copia.querySelectorAll("small, .sub, .ajuda, button, input").forEach((e) => e.remove());
        return copia.textContent.replace(/\s+/g, " ").trim();
    }

    /** "1.234.567" -> 1234567; "0,1%" -> 0.1; "−33.518" -> -33518; "-" ou "" -> null. */
    function numeroBrasileiro(texto) {
        const limpo = String(texto).replace(/[%\s]|p\.p\./g, "").replace("−", "-");
        if (!/^-?[\d.]+(,\d+)?$/.test(limpo) || limpo === "-") return null;
        const n = Number(limpo.replace(/\./g, "").replace(",", "."));
        return Number.isFinite(n) ? n : null;
    }

    const DATA_ISO = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2}))?/;

    /** Atalhos do filtro de data: quantos dias antes de hoje e o nome. */
    const ATALHOS_DE_DATA = [[0, "Hoje"], [1, "Ontem"], [2, "Anteontem"]];

    /** "AAAA-MM-DD" de hoje menos N dias, no horário local. */
    function diaIso(diasAtras) {
        const d = new Date();
        d.setDate(d.getDate() - diasAtras);
        return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    }

    /** "30/09/2026 06:00" ou "2026-09-30T06:00" (data-valor) -> número que ordena por data; null se não for data. */
    function dataBrasileira(texto) {
        const iso = String(texto).match(DATA_ISO);
        if (iso) return Number(`${iso[1]}${iso[2]}${iso[3]}${iso[4] || "00"}${iso[5] || "00"}`);
        const m = String(texto).match(/^(\d{2})\/(\d{2})\/(\d{4})(?:\s+(\d{2}):(\d{2}))?/);
        return m ? Number(`${m[3]}${m[2]}${m[1]}${m[4] || "00"}${m[5] || "00"}`) : null;
    }

    /** Valor como aparece na lista do menu: a data ISO do data-valor vira "30/09/2026 06:00". */
    function textoParaMostrar(texto) {
        const iso = String(texto).match(DATA_ISO);
        return iso ? `${iso[3]}/${iso[2]}/${iso[1]}${iso[4] ? ` ${iso[4]}:${iso[5]}` : ""}` : texto;
    }

    const vazio = (t) => t === "" || t === "-";

    /** Tipo da coluna pelos valores: "numero", "data" ou "texto". */
    function tipoDaColuna(textos) {
        const cheios = textos.filter((t) => !vazio(t));
        if (!cheios.length) return "texto";
        if (cheios.every((t) => dataBrasileira(t) !== null)) return "data";
        if (cheios.filter((t) => numeroBrasileiro(t) !== null).length >= cheios.length * 0.9) return "numero";
        return "texto";
    }

    function chaveDeOrdem(texto, tipo) {
        if (tipo === "numero") return numeroBrasileiro(texto);
        if (tipo === "data") return dataBrasileira(texto);
        return vazio(texto) ? null : texto.toLocaleLowerCase("pt-BR");
    }

    /* ------------------------------ estrutura da tabela ------------------------------ */

    function cabecalhos(tabela) {
        const linha = tabela.tHead && tabela.tHead.rows[0];
        return linha ? [...linha.cells] : [];
    }

    /** Linhas de dados (ignora a linha "nenhum registro" com colspan). */
    function linhas(tabela) {
        const corpo = tabela.tBodies[0];
        return corpo ? [...corpo.rows].filter((l) => !(l.cells.length === 1 && l.cells[0].colSpan > 1)) : [];
    }

    function colunas(tabela) {
        const todas = linhas(tabela);
        return cabecalhos(tabela).map((th, i) => {
            const textos = todas.map((l) => textoDaCelula(l.cells[i]));
            return { th, i, textos, tipo: tipoDaColuna(textos), titulo: textoDaCelula(th) || `Coluna ${i + 1}` };
        });
    }

    function estado(tabela) {
        const id = tabela.dataset.tabela;
        if (!estados.has(id)) estados.set(id, { coluna: null, direcao: null, filtros: {} });
        return estados.get(id);
    }

    /* ------------------------------ aplicar ordem e filtros ------------------------------ */

    function passaNoFiltro(texto, tipo, filtro) {
        if (filtro.valores && !filtro.valores.has(texto)) return false;
        if ((tipo === "numero" || tipo === "data") && (filtro.de !== null || filtro.ate !== null)) {
            const n = tipo === "data" ? dataBrasileira(texto) : numeroBrasileiro(texto);
            if (n === null) return false;
            if (filtro.de !== null && n < filtro.de) return false;
            if (filtro.ate !== null && n > filtro.ate) return false;
        }
        return true;
    }

    function aplicar(tabela) {
        const st = estado(tabela);
        const cols = colunas(tabela);
        const todas = linhas(tabela);
        const corpo = tabela.tBodies[0];
        if (!corpo || !todas.length) return;

        // Ordem: guarda a posição original uma vez, para "voltar à ordem original".
        todas.forEach((l, n) => { if (l.dataset.ordemOriginal === undefined) l.dataset.ordemOriginal = n; });
        let ordenadas = [...todas].sort((a, b) => a.dataset.ordemOriginal - b.dataset.ordemOriginal);
        if (st.coluna !== null && cols[st.coluna]) {
            const { tipo } = cols[st.coluna];
            const fator = st.direcao === "desc" ? -1 : 1;
            ordenadas = ordenadas.map((l) => ({ l, k: chaveDeOrdem(textoDaCelula(l.cells[st.coluna]), tipo) }))
                .sort((a, b) => {
                    if (a.k === null && b.k === null) return 0;
                    if (a.k === null) return 1;      // vazios sempre no fim (como no Excel)
                    if (b.k === null) return -1;
                    if (tipo === "texto") return a.k.localeCompare(b.k, "pt-BR", { numeric: true }) * fator;
                    return (a.k - b.k) * fator;
                })
                .map((x) => x.l);
        }
        ordenadas.forEach((l) => corpo.appendChild(l));

        // Filtros: todos ao mesmo tempo (E entre colunas, OU entre os valores marcados de uma coluna).
        const ativos = Object.entries(st.filtros);
        let visiveis = 0;
        todas.forEach((l) => {
            const passa = ativos.every(([i, f]) => passaNoFiltro(textoDaCelula(l.cells[i]), cols[i] ? cols[i].tipo : "texto", f));
            l.hidden = !passa;
            if (passa) visiveis++;
        });

        // Tabelas que mostram só as primeiras linhas: ordenando/filtrando, mostra tudo.
        const mexeu = st.coluna !== null || ativos.length > 0;
        const expansivel = tabela.closest(".tabela-expansivel");
        if (expansivel && mexeu) {
            expansivel.classList.add("expandida");
            expansivel.querySelector(":scope > .cartao-rodape")?.remove();
        }
        desenharCabecalhos(tabela, cols);
        desenharResumo(tabela, visiveis, todas.length, ativos.length);
    }

    /* ------------------------------ desenho ------------------------------ */

    const ICONE_FUNIL = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 5h18l-7 8v6l-4 2v-8z"/></svg>';

    function desenharCabecalhos(tabela, cols) {
        const st = estado(tabela);
        cols.forEach(({ th, i, titulo }) => {
            if (th.hasAttribute("data-sem-filtro") || !titulo.trim()) return;
            if (!th.querySelector(":scope > .th-controles")) {
                th.classList.add("th-interativo");
                th.setAttribute("aria-sort", "none");
                th.insertAdjacentHTML("beforeend", `<span class="th-controles">
                    <span class="th-seta" aria-hidden="true"></span>
                    <button type="button" class="th-funil" data-tabela-menu="${i}" aria-label="Ordenar e filtrar: ${titulo.replace(/"/g, "")}" title="Ordenar e filtrar">${ICONE_FUNIL}</button>
                </span>`);
            }
            const ordenada = st.coluna === i;
            th.setAttribute("aria-sort", ordenada ? (st.direcao === "asc" ? "ascending" : "descending") : "none");
            th.querySelector(".th-seta").textContent = ordenada ? (st.direcao === "asc" ? "▲" : "▼") : "";
            th.classList.toggle("th-filtrada", Boolean(st.filtros[i]));
        });
    }

    function desenharResumo(tabela, visiveis, total, nFiltros) {
        const rolagem = tabela.closest(".tabela-rolagem") || tabela;
        let resumo = rolagem.nextElementSibling;
        if (!resumo || !resumo.classList.contains("tabela-resumo-filtro")) {
            resumo = document.createElement("div");
            resumo.className = "tabela-resumo-filtro";
            rolagem.after(resumo);
        }
        resumo.hidden = !nFiltros;
        resumo.innerHTML = nFiltros
            ? `<span>Mostrando <b>${visiveis.toLocaleString("pt-BR")}</b> de ${total.toLocaleString("pt-BR")} ${nFiltros === 1 ? "(1 coluna filtrada)" : `(${nFiltros} colunas filtradas)`}</span>
               <button type="button" class="botao-link" data-tabela-limpar="${tabela.dataset.tabela}">Limpar filtros</button>`
            : "";
    }

    /* ------------------------------ menu da coluna ------------------------------ */

    function menuEl() {
        let el = document.getElementById("menu-coluna");
        if (!el) {
            el = document.createElement("div");
            el.id = "menu-coluna";
            el.className = "menu-coluna";
            el.setAttribute("role", "dialog");
            el.hidden = true;
            document.body.appendChild(el);
        }
        return el;
    }

    function abrirMenu(tabela, i, botao) {
        const st = estado(tabela);
        const col = colunas(tabela)[i];
        const filtro = st.filtros[i] || { valores: null, de: null, ate: null };
        // Valores distintos com quantas linhas têm cada um, em ordem (números pelo valor, texto A-Z).
        const contagem = new Map();
        col.textos.forEach((t) => contagem.set(t, (contagem.get(t) || 0) + 1));
        const distintos = [...contagem.keys()].sort((a, b) => {
            const ka = chaveDeOrdem(a, col.tipo), kb = chaveDeOrdem(b, col.tipo);
            if (ka === null) return 1;
            if (kb === null) return -1;
            return col.tipo === "texto" ? ka.localeCompare(kb, "pt-BR", { numeric: true }) : ka - kb;
        });
        const nomeVazio = (t) => (vazio(t) ? "(vazio)" : textoParaMostrar(t));
        const marcado = (t) => !filtro.valores || filtro.valores.has(t);
        const rotulos = col.tipo === "texto" ? ["Ordenar de A a Z", "Ordenar de Z a A"]
            : col.tipo === "data" ? ["Mais antigo primeiro", "Mais recente primeiro"] : ["Menor para o maior", "Maior para o menor"];
        const el = menuEl();
        el.innerHTML = `<div class="menu-coluna-titulo">${escaparMenu(col.titulo)}</div>
            <button type="button" class="menu-coluna-ordem ${st.coluna === i && st.direcao === "asc" ? "ativo" : ""}" data-menu-ordem="asc">↑ ${rotulos[0]}</button>
            <button type="button" class="menu-coluna-ordem ${st.coluna === i && st.direcao === "desc" ? "ativo" : ""}" data-menu-ordem="desc">↓ ${rotulos[1]}</button>
            ${col.tipo === "numero" ? `<div class="menu-coluna-faixa"><span>Entre</span>
                <input type="number" step="any" data-menu-de placeholder="mínimo" value="${filtro.de ?? ""}" aria-label="Valor mínimo">
                <span>e</span>
                <input type="number" step="any" data-menu-ate placeholder="máximo" value="${filtro.ate ?? ""}" aria-label="Valor máximo"></div>` : ""}
            ${col.tipo === "data" ? `<div class="menu-coluna-faixa menu-coluna-datas"><span>De</span>
                <input type="date" data-menu-de-data value="${filtro.deIso || ""}" aria-label="Data inicial">
                <span>até</span>
                <input type="date" data-menu-ate-data value="${filtro.ateIso || ""}" aria-label="Data final"></div>
            <div class="menu-coluna-atalhos" aria-label="Atalhos de data">${ATALHOS_DE_DATA.map(([dias, rotulo]) =>
                `<button type="button" class="botao-link" data-menu-dia="${dias}">${rotulo}</button>`).join("")}</div>` : ""}
            <input type="search" class="menu-coluna-busca" data-menu-busca placeholder="Buscar valor..." aria-label="Buscar valor">
            <label class="menu-coluna-valor menu-coluna-todos"><input type="checkbox" data-menu-todos ${filtro.valores ? "" : "checked"}> (Selecionar tudo)</label>
            <div class="menu-coluna-lista">${distintos.slice(0, LIMITE_VALORES).map((t) =>
                `<label class="menu-coluna-valor" data-texto="${escaparMenu(nomeVazio(t).toLocaleLowerCase("pt-BR"))}">
                    <input type="checkbox" data-menu-valor="${escaparMenu(t)}" ${marcado(t) ? "checked" : ""}>
                    <span>${escaparMenu(nomeVazio(t))}</span><small>${contagem.get(t)}</small></label>`).join("")}
                ${distintos.length > LIMITE_VALORES ? `<p class="texto-suave">Mais ${distintos.length - LIMITE_VALORES} valores: use a busca.</p>` : ""}</div>
            <div class="menu-coluna-acoes">
                <button type="button" class="botao-link" data-menu-limpar>Limpar filtro</button>
                <button type="button" class="botao botao-pequeno" data-menu-aplicar>Aplicar</button>
            </div>`;
        el.hidden = false;
        menuAberto = { tabela, coluna: i, distintos, botao };
        posicionar(el, botao);
        el.querySelector("[data-menu-busca]").focus();
    }

    function escaparMenu(t) {
        return String(t).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
    }

    function posicionar(el, ancora) {
        const r = ancora.getBoundingClientRect();
        const largura = Math.min(300, window.innerWidth - 16);
        el.style.width = `${largura}px`;
        el.style.left = `${Math.max(8, Math.min(r.right - largura, window.innerWidth - largura - 8))}px`;
        // A altura máxima é o espaço do lado em que o menu abre. Com o maior dos dois lados, o menu aberto
        // para baixo passava da borda da janela: o "Aplicar" ficava fora da tela, e rolar a página fecha o menu.
        const abaixo = window.innerHeight - r.bottom;
        const paraBaixo = abaixo >= 320 || abaixo >= r.top;
        el.style.maxHeight = `${Math.max(120, (paraBaixo ? abaixo : r.top) - 16)}px`;
        if (paraBaixo) {
            el.style.top = `${r.bottom + 4}px`;
            el.style.bottom = "";
        } else {
            el.style.top = "";
            el.style.bottom = `${window.innerHeight - r.top + 4}px`;
        }
    }

    function fecharMenu() {
        const el = document.getElementById("menu-coluna");
        if (el) el.hidden = true;
        menuAberto = null;
    }

    function aplicarMenu() {
        if (!menuAberto) return;
        const { tabela, coluna, distintos } = menuAberto;
        const el = menuEl();
        const st = estado(tabela);
        // Com algo na busca, vale só o que ela mostrou (como o OK do Excel): as caixas escondidas pela busca
        // continuam marcadas, e sem isto "Aplicar" filtrava tudo de novo.
        const termo = (el.querySelector("[data-menu-busca]")?.value || "").trim().toLocaleLowerCase("pt-BR");
        const casa = (t) => !termo || (vazio(t) ? "(vazio)" : textoParaMostrar(t)).toLocaleLowerCase("pt-BR").includes(termo);
        const marcados = new Set([...el.querySelectorAll(".menu-coluna-lista label")]
            .filter((l) => !(termo && l.hidden))
            .map((l) => l.querySelector("[data-menu-valor]"))
            .filter((c) => c && c.checked).map((c) => c.dataset.menuValor));
        // Valores além do limite do menu (não listados) continuam valendo, se a busca os aceita.
        distintos.slice(LIMITE_VALORES).filter(casa).forEach((t) => marcados.add(t));
        const numero = (sel) => { const v = el.querySelector(sel)?.value; return v === "" || v === undefined ? null : Number(v); };
        let de = numero("[data-menu-de]");
        let ate = numero("[data-menu-ate]");
        // Datas: "2026-09-01" -> 202609010000 (a mesma chave de dataBrasileira); o "até" vale o dia inteiro.
        const deIso = el.querySelector("[data-menu-de-data]")?.value || "";
        const ateIso = el.querySelector("[data-menu-ate-data]")?.value || "";
        if (deIso) de = Number(`${deIso.replace(/-/g, "")}0000`);
        if (ateIso) ate = Number(`${ateIso.replace(/-/g, "")}2359`);
        const todos = marcados.size === distintos.length;
        if (todos && de === null && ate === null) delete st.filtros[coluna];
        else st.filtros[coluna] = { valores: todos ? null : marcados, de, ate, deIso, ateIso };
        fecharMenu();
        aplicar(tabela);
    }

    /* ------------------------------ eventos ------------------------------ */

    function tabelaDoId(id) {
        return document.querySelector(`table[data-tabela="${CSS.escape(id)}"]`);
    }

    function ordenarPor(tabela, i, direcao) {
        const st = estado(tabela);
        st.coluna = direcao ? i : null;
        st.direcao = direcao;
        aplicar(tabela);
    }

    document.addEventListener("click", (evento) => {
        const alvo = evento.target;
        const menu = document.getElementById("menu-coluna");

        const funil = alvo.closest("[data-tabela-menu]");
        if (funil) {
            evento.preventDefault();
            evento.stopPropagation();
            const tabela = funil.closest("table");
            const i = Number(funil.dataset.tabelaMenu);
            if (menuAberto && menuAberto.tabela === tabela && menuAberto.coluna === i) return fecharMenu();
            return abrirMenu(tabela, i, funil);
        }
        if (menu && !menu.hidden && menu.contains(alvo)) {
            const ordem = alvo.closest("[data-menu-ordem]");
            if (ordem) { const { tabela, coluna } = menuAberto; fecharMenu(); return ordenarPor(tabela, coluna, ordem.dataset.menuOrdem); }
            if (alvo.closest("[data-menu-aplicar]")) return aplicarMenu();
            const atalho = alvo.closest("[data-menu-dia]");
            if (atalho) {
                // Um dia só: De e Até no mesmo dia, já aplicado.
                const dia = diaIso(Number(atalho.dataset.menuDia));
                menu.querySelector("[data-menu-de-data]").value = dia;
                menu.querySelector("[data-menu-ate-data]").value = dia;
                return aplicarMenu();
            }
            if (alvo.closest("[data-menu-limpar]")) {
                const { tabela, coluna } = menuAberto;
                delete estado(tabela).filtros[coluna];
                fecharMenu();
                return aplicar(tabela);
            }
            return;
        }
        if (menu && !menu.hidden) fecharMenu();

        const limpar = alvo.closest("[data-tabela-limpar]");
        if (limpar) {
            const tabela = tabelaDoId(limpar.dataset.tabelaLimpar);
            if (tabela) { estado(tabela).filtros = {}; aplicar(tabela); }
            return;
        }
        // Clique no título da coluna (fora de links/botões dele): crescente -> decrescente -> original.
        const th = alvo.closest("th.th-interativo");
        if (th && !alvo.closest("a, button, input, .ajuda")) {
            const tabela = th.closest("table");
            const i = th.cellIndex;
            const st = estado(tabela);
            const proxima = st.coluna !== i ? "asc" : st.direcao === "asc" ? "desc" : null;
            ordenarPor(tabela, i, proxima);
        }
    }, true);

    document.addEventListener("change", (evento) => {
        if (!menuAberto) return;
        const el = menuEl();
        if (evento.target.matches("[data-menu-todos]")) {
            el.querySelectorAll(".menu-coluna-lista label:not([hidden]) [data-menu-valor]").forEach((c) => { c.checked = evento.target.checked; });
        } else if (evento.target.matches("[data-menu-valor]")) {
            const caixas = [...el.querySelectorAll("[data-menu-valor]")];
            el.querySelector("[data-menu-todos]").checked = caixas.every((c) => c.checked);
        }
    });

    // Busca dentro do menu: mostra só os valores que contêm o texto (como no Excel).
    document.addEventListener("input", (evento) => {
        if (!menuAberto || !evento.target.matches("[data-menu-busca]")) return;
        const termo = evento.target.value.trim().toLocaleLowerCase("pt-BR");
        menuEl().querySelectorAll(".menu-coluna-lista label").forEach((l) => { l.hidden = Boolean(termo) && !l.dataset.texto.includes(termo); });
    });

    document.addEventListener("keydown", (evento) => {
        if (!menuAberto) return;
        if (evento.key === "Escape") { fecharMenu(); return; }
        if (evento.key === "Enter" && menuEl().contains(evento.target)) {
            evento.preventDefault();
            // Enter na busca: fica só com o que apareceu (atalho do Excel).
            if (evento.target.matches("[data-menu-busca]") && evento.target.value.trim()) {
                menuEl().querySelectorAll(".menu-coluna-lista label").forEach((l) => { l.querySelector("input").checked = !l.hidden; });
            }
            aplicarMenu();
        }
    });
    window.addEventListener("resize", fecharMenu);
    // Rolar a página leva o menu junto com o funil; só fecha se o funil sair da tela. Fechar a cada rolagem
    // fazia o menu sumir logo ao abrir: o navegador entrega a rolagem um quadro depois, e qualquer rolagem
    // pouco antes do clique (rodinha, inércia do touchpad) chegava com o menu já aberto.
    document.addEventListener("scroll", (e) => {
        if (!menuAberto || menuEl().contains(e.target)) return;
        const r = menuAberto.botao.getBoundingClientRect();
        if (!menuAberto.botao.isConnected || r.bottom < 0 || r.top > window.innerHeight) return fecharMenu();
        posicionar(menuEl(), menuAberto.botao);
    }, true);

    /** Prepara as tabelas novas que aparecerem na tela (as telas são redesenhadas via innerHTML). */
    function preparar(raiz) {
        const tabelas = raiz.matches?.("table[data-tabela]") ? [raiz] : [...(raiz.querySelectorAll?.("table[data-tabela]") || [])];
        tabelas.forEach((t) => { if (!t.dataset.tabelaPronta) { t.dataset.tabelaPronta = "1"; aplicar(t); } });
    }
    new MutationObserver((mudancas) => mudancas.forEach((m) => m.addedNodes.forEach((n) => { if (n.nodeType === 1) preparar(n); })))
        .observe(document.body, { childList: true, subtree: true });

    return { preparar, numeroBrasileiro, dataBrasileira, tipoDaColuna };
})();
