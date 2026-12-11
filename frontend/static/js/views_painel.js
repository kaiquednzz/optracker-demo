/*
 * views_painel.js - painel do Início, no estilo Power BI.
 *
 * - Filtros (período, máquina, faca, cliente, produto, OP, status da OP) valem para todos os visuais. A planta é a
 *   do cabeçalho (ou a do link, planta=, que o cabeçalho mostra): não há um segundo seletor de planta na tela.
 * - Clicar numa barra, fatia, ponto ou célula liga/desliga o filtro correspondente (filtro cruzado).
 * - Cada visual tem "⋯": exportar para Excel (.xlsx), ver como tabela e ampliar.
 * - Leitura de cima para baixo: filtros -> indicadores -> OPs do filtro -> ranking -> motivos e volume × perda
 *   -> máquina × faca.
 * O estado fica na URL (#/?periodo=30d&maquina=Impressora 03...), então o link pode ser compartilhado.
 * Quem liga os cliques é o app.js; aqui só se monta o HTML.
 */

/** Parâmetros do painel e seus valores padrão (os mesmos nomes da API /api/analise/painel). */
const PAINEL_PADRAO = {
    planta: "", periodo: "30d", periodo_de: "", periodo_ate: "", maquina: "", setor: "", op: "", cliente: "", faca: "", produto: "", status: "",
    turno: "", operador: "", turma: "", material: "", lote: "",
    ranking_dimensao: "faca", ranking_medida: "perda_pct", ranking_ordem: "pior", ranking_limite: "",
    dispersao_dimensao: "maquina", lista_por: "op", comparar: "",
};
/** A lista "OPs do filtro" vista por OP ou por OP × Máquina (planejado × peças boas de cada máquina). */
const LISTA_POR = [["op", "OP"], ["maquina", "OP × Máquina"]];
/** Onde cada máquina está em relação ao planejado (só informação: sem cor de alerta, como na página da OP). */
const ANDAMENTO = {
    nao_produziu: "Não produziu", abaixo: "Abaixo do planejado", dentro: "Dentro do planejado",
    acima: "Acima do planejado", sem_planejado: "Sem planejado",
};
/** Quantos itens o ranking mostra quando a pessoa clica em "Ver mais" (máximo da API). */
const RANKING_EXPANDIDO = "50";
const PAINEL_FILTROS = ["planta", "periodo", "periodo_de", "periodo_ate", "maquina", "setor", "op", "cliente", "faca", "produto", "status",
    "turno", "operador", "turma", "material", "lote"];

/** Filtros de vários valores (como no Power BI). Na URL e na API os valores vão separados por "|". */
const FILTROS_MULTIPLOS = {
    maquina: { rotulo: "Máquina", todos: "Todas", opcoes: "maquinas" },
    maquina_excluir: { rotulo: "Sem as máquinas", todos: "Nenhuma", opcoes: "maquinas" },
    faca: { rotulo: "Faca", todos: "Todas", opcoes: "facas" },
    cliente: { rotulo: "Cliente", todos: "Todos", opcoes: "clientes" },
    produto: { rotulo: "Produto", todos: "Todos", opcoes: "produtos" },
    op: { rotulo: "OP", todos: "Todas", opcoes: null },
    motivo: { rotulo: "Motivo", todos: "Todos", opcoes: "motivos" },
    motivo_excluir: { rotulo: "Sem os motivos", todos: "Nenhum", opcoes: "motivos" },
    turno: { rotulo: "Turno", todos: "Todos", opcoes: "turnos" },
    operador: { rotulo: "Operador", todos: "Todos", opcoes: "operadores" },
    tipo: { rotulo: "Tipo de setup", todos: "Todos", opcoes: "tipos" },
    tipo_excluir: { rotulo: "Sem os tipos", todos: "Nenhum", opcoes: "tipos" },
    etapa: { rotulo: "Etapa", todos: "Todas", opcoes: "etapas" },
    codigo: { rotulo: "Código", todos: "Todos", opcoes: "codigos" },
    codigo_excluir: { rotulo: "Sem os códigos", todos: "Nenhum", opcoes: "codigos" },
    parada: { rotulo: "Tipo de parada", todos: "Todos", opcoes: "paradas" },
    parada_excluir: { rotulo: "Sem as paradas", todos: "Nenhuma", opcoes: "paradas" },
    grupo: { rotulo: "Grupo", todos: "Todos", opcoes: "grupos" },
    cartao: { rotulo: "Cartão", todos: "Todos", opcoes: "cartoes" },
    tinta: { rotulo: "Tinta", todos: "Todas", opcoes: "tintas" },
    setor: { rotulo: "Setor", todos: "Todos", opcoes: "setores" },
    turma: { rotulo: "Turma", todos: "Todas", opcoes: "turmas" },
    // A OP tem o material na arte ou consumiu (tinta, verniz, cartão...); o lote, ela produziu ou consumiu.
    material: { rotulo: "Material", todos: "Tinta, verniz, cartão...", opcoes: "materiais" },
    lote: { rotulo: "Lote", todos: "Digite o lote", opcoes: null },
};
/** Turno do Produção (tela Setup): trecho feito dentro ou fora do horário do turno. */
const TURNO_PRODUCAO = [["", "Todos"], ["dentro", "Dentro do turno"], ["fora", "Fora do turno"]];
/**
 * Filtros múltiplos que o painel do início mostra (Perdas e Setup têm os seus). A ordem é a mesma nas três
 * telas: do que mais se usa ao mais específico (máquina, faca, cliente, produto, OP), depois os da tela.
 */
const CAMPOS_PAINEL = ["maquina", "setor", "faca", "cliente", "produto", "op"];
/** Os do "Mais filtros" do Início (pedido do usuário, 2026-10-16: "filtrar TUDO o que for possível"): turno,
 *  operador e turma cortam as linhas do Produção; material e lote escolhem as OPs (as regras da lista de OPs). */
const CAMPOS_PAINEL_MAIS = ["turno", "operador", "turma", "material", "lote"];

/** "Impressora 02|Impressora 01" -> ["Impressora 02", "Impressora 01"]. */
function listaDoFiltro(texto) {
    return [...new Set(String(texto || "").split("|").map((v) => v.trim()).filter(Boolean))];
}

function filtroTem(texto, valor) {
    return listaDoFiltro(texto).includes(valor);
}

/** Liga/desliga um valor, como no BI (pedido do usuário, 2026-11-11: "clicou e seleciona, podendo selecionar vários"):
 *  o 1º clique filtra só ele; com o campo já filtrado, o clique soma o valor ou tira o que já estava (o Ctrl+clique,
 *  "somar", faz o mesmo). Recomeçar do zero = "Limpar filtros", o × do chip ou o "Limpar" da barra de seleção. */
function alternarNoFiltro(texto, valor, somar) {
    const lista = listaDoFiltro(texto);
    if (!somar && !lista.length) return valor;
    return (lista.includes(valor) ? lista.filter((v) => v !== valor) : [...lista, valor]).join("|");
}

/**
 * O que foi digitado/colado num filtro múltiplo vira valores das opções conhecidas.
 * Aceita vários de uma vez ("Impressora 02; Impressora 01; 9006", ou uma coluna de OPs colada do Excel).
 * Um pedaço do nome acha o nome inteiro, em qualquer campo com lista: "9006" -> Impressora 03, "lima" -> R. Lima,
 * "acerto de cor" -> ACERTO DE COR E REGISTRO; um pedaço que bate em vários ("kba") traz todos.
 * A API só aceita o nome exato: sem isso, o pedaço virava um filtro que não acha nada.
 */
const MAXIMO_PARECIDOS = 25;
function resolverValores(campo, texto, opcoes) {
    const separador = campo === "op" || campo === "lote" ? /[|;,\s]+/ : /[|;\n\t]+/;
    const pedacos = texto.split(separador).map((v) => v.trim()).filter(Boolean);
    const itens = FILTROS_MULTIPLOS[campo].opcoes && opcoes[FILTROS_MULTIPLOS[campo].opcoes] || [];
    const nomes = itens.map((o) => o.nome);
    // Material: o código ("AZUL044") ou a descrição ("PMS 280") acham o item; o filtro guarda o código.
    const descricao = Object.fromEntries(itens.filter((o) => o.detalhe).map((o) => [o.nome, o.detalhe]));
    const chave = (v) => normalizarBusca(v).replace(/\s+/g, "");
    const resultado = [];
    pedacos.forEach((pedaco) => {
        const exato = nomes.find((n) => chave(n) === chave(pedaco));
        if (exato || !nomes.length) { resultado.push(exato || pedaco); return; }
        // Do mais certeiro ao mais solto: palavras inteiras ("kba 10" -> Impressora 02, e não Impressora 01),
        // fim do nome ("9006" -> Impressora 03) e, por último, qualquer pedaço.
        const palavras = (v) => normalizarBusca(v).split(/[^a-z0-9]+/).filter(Boolean);
        const buscadas = palavras(pedaco);
        const completo = (n) => (descricao[n] ? `${n} ${descricao[n]}` : n);
        const niveis = [
            (n) => buscadas.every((p) => palavras(completo(n)).includes(p)),
            (n) => chave(n).endsWith(chave(pedaco)),
            (n) => chave(completo(n)).includes(chave(pedaco)),
        ];
        let parecidos = [];
        for (const nivel of niveis) { parecidos = nomes.filter(nivel); if (parecidos.length) break; }
        const rotulo = FILTROS_MULTIPLOS[campo].rotulo.toLowerCase();
        if (parecidos.length > MAXIMO_PARECIDOS) avisar(`${formatarNumero(parecidos.length)} opções de ${rotulo} com "${pedaco}": escolha na lista ou digite mais`);
        else if (parecidos.length) resultado.push(...parecidos);
        // Máquina sem par: o nome não existe. Nos outros, o texto vale como veio (ex.: o cliente pelo grupo
        // do Produção, "JBS", que não está na lista mas a API aceita).
        else if (campo === "maquina") avisar(`Nenhuma máquina com "${pedaco}"`);
        else resultado.push(pedaco);
    });
    return resultado;
}

/** Sem acentos e em minúsculas, para comparar o que foi digitado com as opções. */
function normalizarBusca(texto) {
    return String(texto).normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().trim();
}

/** Opções do filtro "Período", em grupos. Hoje/ontem/semana/mês passado contam pelo calendário; os
 * "últimos N dias" e "Este mês", a partir do último dia com dados no Produção. "dia" e "livre" usam as datas. */
const PERIODOS_GRUPOS = [
    ["Dia", [["hoje", "Hoje"], ["ontem", "Ontem"], ["anteontem", "Anteontem"], ["dia", "Dia específico..."]]],
    ["Semana e mês", [["semana", "Esta semana"], ["semana_passada", "Semana passada"], ["mes", "Este mês"], ["mes_passado", "Mês passado"]]],
    ["Últimos dias", [["7d", "Últimos 7 dias"], ["30d", "Últimos 30 dias"], ["90d", "Últimos 90 dias"]]],
    ["Outros", [["tudo", "Tudo"], ["livre", "Escolher datas..."]]],
];
const PERIODOS = PERIODOS_GRUPOS.flatMap(([, lista]) => lista);

/** O período vem das datas (De/Até ou um dia só), e não de um nome como "30d". */
function periodoPorDatas(p) {
    return p.periodo === "livre" || p.periodo === "dia";
}

/** "AAAA-MM-DD" de hoje menos N dias, no horário local (toISOString seria em UTC). */
/** Primeira data aceita nos filtros (a mesma do servidor, analises.DATA_MINIMA). */
const DATA_MINIMA_FILTRO = "2000-01-01";

/** A data do campo já está completa? Digitando o ano, o navegador entrega 0002, 0020, 0202... antes de 2026:
 *  cada um virava um pedido inválido (e uma tela de erro piscando). Só data completa e a partir de 2000 vale. */
function dataDigitadaCompleta(valor) {
    return /^\d{4}-\d{2}-\d{2}$/.test(valor || "") && valor >= DATA_MINIMA_FILTRO;
}

function dataIsoLocal(diasAtras = 0) {
    const d = new Date();
    d.setDate(d.getDate() - diasAtras);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
const STATUS_FILTRO = [["", "Todos"], ["abertas", "Abertas"], ["encerradas", "Encerradas"], ["canceladas", "Canceladas"]];

/** Dimensões do ranking: nome no plural e se dá para filtrar por ela clicando. */
const DIMENSOES_PAINEL = {
    faca: { plural: "facas", filtro: true }, op: { plural: "OPs", filtro: false },
    maquina: { plural: "máquinas", filtro: true }, cliente: { plural: "clientes", filtro: true },
    produto: { plural: "produtos", filtro: true },
    // Sem operador: no Produção a perda e as peças boas vêm lançadas por operadores diferentes (analises.DIMENSOES).
    turno: { plural: "turnos", filtro: false },
    turma: { plural: "turmas", filtro: false },
};
const MEDIDAS_PAINEL = {
    perda_pct: { rotulo: "perda %", menorMelhor: true, classe: "perda", formato: (v) => formatarPercentual(v) },
    perda: { rotulo: "perda (peças)", menorMelhor: true, classe: "perda", formato: (v) => formatarNumero(v) },
    producao: { rotulo: "produção", menorMelhor: false, classe: "producao", formato: (v) => formatarNumero(v) },
    pecas_boas: { rotulo: "peças boas", menorMelhor: false, classe: "producao", formato: (v) => formatarNumero(v) },
};

/** Perguntas prontas: cada uma ajusta o ranking (e, às vezes, pede um filtro). */
const PERGUNTAS = [
    ["Qual faca teve a pior perda?", { ranking_dimensao: "faca", ranking_medida: "perda_pct", ranking_ordem: "pior" }],
    ["Qual faca teve a melhor perda?", { ranking_dimensao: "faca", ranking_medida: "perda_pct", ranking_ordem: "melhor" }],
    ["Quais OPs perderam mais?", { ranking_dimensao: "op", ranking_medida: "perda_pct", ranking_ordem: "pior" }],
    ["Quais OPs perderam menos?", { ranking_dimensao: "op", ranking_medida: "perda_pct", ranking_ordem: "melhor" }],
    ["Qual máquina foi melhor numa faca?", { ranking_dimensao: "maquina", ranking_medida: "perda_pct", ranking_ordem: "melhor" }, "faca"],
    ["Que cliente perdeu mais peças?", { ranking_dimensao: "cliente", ranking_medida: "perda", ranking_ordem: "pior" }],
];

/** "2026-09-30" -> "30/09/2026". */
function dataBr(iso) {
    // Só aceita "AAAA-MM-DD" com mês e dia válidos: antes, "2026-09" virava "undefined/09/2026"
    // e "2026-13-40" virava "40/13/2026". Vazio continua "" (sem dado); inválido vira "-".
    if (!iso) return "";
    const partes = String(iso).match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!partes) return "-";
    const [, a, m, d] = partes;
    if (Number(m) < 1 || Number(m) > 12 || Number(d) < 1 || Number(d) > 31) return "-";
    return `${d}/${m}/${a}`;
}

/** "30/09/2026", ou "01/09/2026 a 30/09/2026" quando são dias diferentes. */
function faixaBr(inicio, fim) {
    return inicio === fim ? dataBr(inicio) : `${dataBr(inicio)} a ${dataBr(fim)}`;
}

/* --------------------------------- Segmentadores --------------------------------- */

/**
 * Barra de filtros do painel. "opcoes" vem de /api/facetas (máquinas, clientes, facas) e, na tela
 * Perdas, também de /api/analise/perdas/opcoes (motivos, turnos, operadores). "campos" = quais
 * filtros múltiplos mostrar, na ordem. Embaixo dela, a linha do período (#painel-chips, preenchida quando os
 * dados chegam) com as ações da tela: Limpar filtros e Exportar para Excel.
 */
function htmlPainelFiltros(p, opcoes, campos = CAMPOS_PAINEL, mais = []) {
    return `${htmlFormFiltros(p, opcoes, campos, false, mais)}
    <div class="painel-linha">
        <div id="painel-chips" class="painel-chips" aria-live="polite"></div>
        <div class="painel-acoes">
            ${htmlBotaoMaisFiltros(p, mais)}
            <button type="button" class="botao-link painel-limpar" data-acao="limpar-painel">Limpar filtros</button>
            ${htmlBotaoExportar()}
        </div>
    </div>`;
}

/** "Exportar para Excel": nas telas com a exportação detalhada (detalhado: true em TELAS_ANALISE), um menu com as duas. */
function htmlBotaoExportar() {
    const dicaTela = "Baixa um arquivo do Excel com tudo o que esta tela mostra, já filtrado: uma aba por gráfico ou lista, e uma com os filtros";
    if (!telaAnalise?.detalhado) {
        return `<button type="button" class="botao botao-contorno botao-pequeno painel-exportar" data-acao="exportar-xlsx"
                title="${dicaTela}">${ICONES.baixar} Exportar para Excel</button>`;
    }
    return `<details class="menu-visual menu-mais-acoes">
        <summary class="botao botao-contorno botao-pequeno painel-exportar">${ICONES.baixar} Exportar para Excel <span aria-hidden="true">▾</span></summary>
        <div class="menu-visual-itens" role="menu">
            <button type="button" data-acao="exportar-xlsx" title="${dicaTela}">O que a tela mostra</button>
            <button type="button" data-acao="exportar-detalhado" title="Cada registro com todas as colunas (OP, máquina, faca, cliente, turno, operador, cartão, lotes, tintas...), numa tabela do Excel para filtrar, ordenar e montar tabela dinâmica. Mesmos filtros da tela.">Todos os dados detalhados</button>
        </div>
    </details>`;
}

/** Topo da folha de filtros do celular: alça (arrastar fecha), Limpar, título e Pronto. */
function htmlFolhaTopo(acaoLimpar) {
    return `<div class="folha-topo">
                <span class="folha-alca" aria-hidden="true"></span>
                <button type="button" class="botao-link" data-acao="${acaoLimpar}">Limpar</button>
                <b class="folha-titulo">Filtros</b>
                <button type="button" class="botao-link folha-pronto" data-acao="fechar-filtros">Pronto</button>
            </div>`;
}

/** Quantos dos filtros `campos` estão ligados. */
function filtrosLigados(p, campos) {
    return campos.filter((c) => (FILTROS_MULTIPLOS[c] ? listaDoFiltro(p[c]).length : p[c])).length;
}

/** "Mais filtros" / "Menos filtros" (Início). Some enquanto algum filtro de lá está ligado: aí eles ficam sempre à vista. */
function htmlBotaoMaisFiltros(p, mais) {
    if (!mais.length) return "";
    const abertos = filtrosMaisAbertos || filtrosLigados(p, mais) > 0;
    return `<button type="button" class="botao-link botao-mais-filtros" data-acao="mais-filtros" aria-controls="painel-filtros-extras"
        aria-expanded="${abertos}" ${filtrosLigados(p, mais) ? "hidden" : ""} title="Turno, operador, turma, material (tinta, verniz, cartão...) e lote">${ICONES.filtros}<span>${abertos ? "Menos filtros" : "Mais filtros"}</span></button>`;
}

/** Quantos filtros da barra estão ligados, fora o período (o número do botão "Filtros" no celular). */
function contarFiltrosDaBarra(p, campos) {
    return filtrosLigados(p, campos) + (p.status ? 1 : 0);
}

/** O "Mais filtros" (Início) fica aberto depois de aberto, até trocar de tela (app.js). */
let filtrosMaisAbertos = false;

/**
 * O formulário dos filtros (redesenhado a cada mudança, app.js mudarPainel). No computador, tudo numa grade.
 * No celular, fica só o período e o botão "Filtros": o resto (.painel-filtros-mais) vira uma folha que sobe de
 * baixo, como no iOS; `aberta` mantém a folha aberta quando o formulário é redesenhado com ela aberta.
 * `mais` = filtros que ficam atrás do "Mais filtros" (abre sozinho quando um deles está ligado).
 */
function htmlFormFiltros(p, opcoes, campos = CAMPOS_PAINEL, aberta = false, mais = []) {
    const livre = p.periodo === "livre";
    const umDia = p.periodo === "dia";
    const opcoesPeriodo = PERIODOS_GRUPOS.map(([grupo, lista]) =>
        `<optgroup label="${grupo}">${lista.map(([v, r]) => `<option value="${v}" ${v === p.periodo ? "selected" : ""}>${r}</option>`).join("")}</optgroup>`).join("");
    const selecionar = (lista, atual) => lista.map(([v, r]) => `<option value="${v}" ${v === atual ? "selected" : ""}>${r}</option>`).join("");
    // Um campo por filtro múltiplo: os valores escolhidos viram chips e o campo serve para adicionar mais.
    // É <div> e não <label>: num <label>, clicar no texto "clicaria" o primeiro chip (e o removeria).
    const multiplo = (campo) => {
        const def = FILTROS_MULTIPLOS[campo];
        const lista = listaDoFiltro(p[campo]);
        const nomes = def.opcoes ? (opcoes[def.opcoes] || []) : [];
        const dica = campo === "op" ? "Digite ou cole várias OPs" : campo === "maquina" ? 'Ex.: "Impressora 02; Impressora 01; 9006"'
            : campo === "setor" ? "Todas as máquinas do setor (o setor de cada máquina no Produção). Vale com a planta do cabeçalho: Impressoras + Planta Filial = só as impressoras de Planta Filial"
            : campo === "material" ? 'O código ou o nome: "PMS 280", "verniz", "AZUL044"' : campo === "lote" ? "Digite ou cole os lotes (com ou sem os zeros)"
            : "Escolha ou digite; Enter adiciona";
        // Material: o chip mostra o código e a descrição (o filtro guarda só o código).
        const detalhe = campo !== "material" ? {} : Object.fromEntries(nomes.filter((o) => o.detalhe).map((o) => [o.nome, o.detalhe]));
        const texto = (v) => (detalhe[v] ? `${v} · ${detalhe[v]}` : v);
        return `<div class="campo campo-multi"><span>${def.rotulo}</span>
            <div class="multi-valores">${lista.map((v) =>
                `<button type="button" class="chip chip-filtro" data-remover-valor="${campo}" data-valor="${escapar(v)}" title="Remover ${escapar(texto(v))}">${escapar(texto(v))} <span aria-hidden="true">×</span></button>`).join("")}
                <input type="search" data-painel-multi="${campo}" aria-label="${def.rotulo}: adicionar" title="${escapar(dica)}"
                    ${nomes.length ? `list="painel-${campo}s"` : ""} placeholder="${lista.length ? "+ adicionar" : def.todos}"></div>
            ${nomes.length ? `<datalist id="painel-${campo}s">${nomes.map((o) => `<option value="${escapar(o.nome)}">${o.detalhe ? escapar(o.detalhe) : ""}</option>`).join("")}</datalist>` : ""}</div>`;
    };
    const campoDoFiltro = (campo) => (campo === "turno_producao"
        ? `<label class="campo"><span>Horário${htmlAjuda("No Produção, o setup feito fora do horário do turno vem marcado como \"Tempo fora Turno\". Ele conta no tempo; aqui dá para ver só ele ou tirá-lo.")}</span><select data-painel-campo="turno_producao">${selecionar(TURNO_PRODUCAO, p.turno_producao)}</select></label>`
        : campo === "classe"
        ? `<label class="campo"><span>Classe${htmlAjuda("A classificação do código no Produção. Por padrão, só as paradas dentro do turno (planejadas e não planejadas); \"Fora do turno\" é a máquina sem turno programado (noites, fins de semana).")}</span><select data-painel-campo="classe">${selecionar(CLASSES_PARADA, p.classe)}</select></label>`
        : campo === "extra"
        ? `<label class="campo"><span>Requisição extra${htmlAjuda(AJUDA_EXTRA + " Aqui escolhe as OPs com (ou sem) requisição extra no período, com todos os lançamentos delas.")}</span><select data-painel-campo="extra">${selecionar(FILTRO_EXTRA, p.extra)}</select></label>`
        : multiplo(campo));
    // Material sem a fonte (planilhas, banco fora do ar): o campo some, a não ser que um link já traga o filtro.
    const extras = mais.filter((c) => c !== "material" || !opcoes.materiais_indisponivel || p.material);
    // Setor sem os trechos do Produção (de onde ele vem): o campo some, a não ser que um link já traga o filtro.
    campos = campos.filter((c) => c !== "setor" || (opcoes.setores || []).length || p.setor);
    const extrasAbertos = filtrosMaisAbertos || filtrosLigados(p, extras) > 0;
    const ligados = contarFiltrosDaBarra(p, [...campos, ...extras]);
    return `<form class="cartao painel-filtros ${aberta ? "aberto" : ""}" id="painel-filtros" autocomplete="off" onsubmit="return false" aria-label="Filtros do painel">
        <label class="campo"><span>Período</span><select data-painel-campo="periodo">${opcoesPeriodo}</select></label>
        ${umDia ? `<label class="campo campo-curto"><span>Dia</span><input type="date" data-painel-dia value="${escapar(p.periodo_de)}" min="${DATA_MINIMA_FILTRO}" max="${dataIsoLocal()}"></label>` : ""}
        ${livre ? `<label class="campo campo-curto"><span>De</span><input type="date" data-painel-campo="periodo_de" value="${escapar(p.periodo_de)}" min="${DATA_MINIMA_FILTRO}"></label>
        <label class="campo campo-curto"><span>Até</span><input type="date" data-painel-campo="periodo_ate" value="${escapar(p.periodo_ate)}" min="${DATA_MINIMA_FILTRO}"></label>` : ""}
        <button type="button" class="botao-filtros ${ligados ? "com-filtros" : ""}" data-acao="abrir-filtros" aria-controls="painel-filtros-mais" aria-expanded="${aberta}">
            ${ICONES.filtros} Filtros${ligados ? ` <span class="botao-filtros-contagem">${ligados}</span>` : ""}</button>
        <div class="painel-filtros-mais" id="painel-filtros-mais" role="group" aria-label="Mais filtros" tabindex="-1">
            ${htmlFolhaTopo("limpar-painel")}
            ${campos.map(campoDoFiltro).join("")}
            ${typeof telaAnalise !== "undefined" && telaAnalise.semStatus ? "" : `<label class="campo"><span>Status</span><select data-painel-campo="status">${selecionar(STATUS_FILTRO, p.status)}</select></label>`}
            ${extras.length ? `<div class="painel-filtros-extras ${extrasAbertos ? "aberto" : ""}" id="painel-filtros-extras">
                    <div class="painel-filtros-extras-grade">${extras.map(campoDoFiltro).join("")}</div>
                </div>` : ""}
        </div>
    </form>`;
}

/** Filtros ativos da tela: [[campo, rótulo, texto]]. Planta, status e os de vários valores (máquina, motivo...). */
function filtrosDoPainel(p) {
    const lista = [];
    const planta = Planta.efetiva(p.planta);
    if (planta) lista.push(["planta", "Planta", Planta.nome(planta)]);
    Object.entries(FILTROS_MULTIPLOS).forEach(([campo, def]) => {
        const valores = listaDoFiltro(p[campo]);
        if (!valores.length) return;
        const texto = valores.length <= 3 ? valores.join(", ") : `${valores.slice(0, 2).join(", ")} e mais ${valores.length - 2}`;
        lista.push([campo, def.rotulo, texto]);
    });
    if (p.status) lista.push(["status", "Status", FILTROS_STATUS_OP[p.status] || p.status]);
    if (p.turno_producao) lista.push(["turno_producao", "Horário", (TURNO_PRODUCAO.find(([v]) => v === p.turno_producao) || [, p.turno_producao])[1]]);
    if (p.extra) lista.push(["extra", "Requisição extra", (FILTRO_EXTRA.find(([v]) => v === p.extra) || [, p.extra])[1]]);
    if (p.classe) lista.push(["classe", "Classe", (CLASSES_PARADA.find(([v]) => v === p.classe) || [, p.classe])[1]]);
    return lista;
}

/** Todos os filtros ativos como [rótulo, valor] (aba "Filtros" do Excel exportado). */
function filtrosAtivosDoPainel(p) {
    return filtrosDoPainel(p).map(([, rotulo, texto]) => [rotulo, texto]);
}

/**
 * Linha logo abaixo dos filtros: o período (e com qual se compara) e, como chips removíveis, só os filtros que
 * NÃO aparecem nos campos da barra (ex.: o motivo escolhido clicando no gráfico). Um filtro já visível num campo
 * não se repete aqui; a planta está no cabeçalho. "campos" = os filtros de vários valores da barra desta tela.
 */
function htmlPainelChips(p, d, campos = CAMPOS_PAINEL, mais = []) {
    const naBarra = new Set(["planta", "status", "periodo", ...campos, ...mais]);
    const chips = filtrosDoPainel(p).filter(([campo]) => !naBarra.has(campo));
    // Período com o dia de hoje: os números de hoje estão pela metade, então o servidor não compara (analises.periodo_anterior).
    const comHoje = d && d.periodo && d.periodo.fim && d.periodo.fim >= dataIsoLocal(0);
    const compmatrizo = d && d.kpis && d.kpis.anterior ? ` · comparando com ${faixaBr(d.kpis.anterior.inicio, d.kpis.anterior.fim)}`
        : comHoje ? " · sem comparação: hoje ainda está em andamento" : "";
    const periodo = d && d.periodo && d.periodo.inicio ? `${faixaBr(d.periodo.inicio, d.periodo.fim)}${compmatrizo}` : "Todo o período disponível";
    const semBase = d && d.kpis && !d.kpis.anterior && !comHoje && d.periodo && d.periodo.inicio
        ? " · sem comparação: o período anterior não está todo na base lida" : "";
    const ajuda = `${d && d.kpis && d.kpis.anterior ? "As setas dos indicadores comparam com o mesmo número de dias logo antes, com os mesmos dias da semana (ontem = o mesmo dia da semana passada). Só a perda % e a performance ficam verdes (favorável) ou vermelhas (desfavorável): volume, contagem e tempo dependem da demanda e ficam neutros. Os \"últimos N dias\" terminam no último dia completo; o dia de hoje, pela metade, não entra na comparação. " : ""}O período corta os lançamentos pela data; o status da OP (aberta, encerrada...) é o atual no ERP.`;
    const herdados = typeof filtrosHerdados !== "undefined" && filtrosHerdados.length
        ? `<span class="filtros-herdados">Filtros trazidos da tela anterior (${escapar(filtrosHerdados.map((c) => (FILTROS_MULTIPLOS[c] || {}).rotulo || c).join(", "))})
            <button type="button" class="botao-link" data-acao="limpar-filtros">começar do zero</button></span>` : "";
    return `<span class="painel-periodo">${escapar(periodo + semBase)}${htmlAjuda(ajuda)}</span>${herdados}
        ${chips.map(([campo, rotulo, texto]) => `<button type="button" class="chip chip-filtro" data-remover-filtro="${campo}" title="Remover este filtro">${escapar(`${rotulo}: ${texto}`)} <span aria-hidden="true">×</span></button>`).join("")}`;
}

/* --------------------------------- Filtros fixos --------------------------------- */

/** O período escolhido em poucas palavras ("Últimos 30 dias", "12/10/2026", "01/10/2026 a 15/10/2026"). */
function nomeDoPeriodo(p) {
    if (!periodoPorDatas(p)) return (PERIODOS.find(([valor]) => valor === p.periodo) || [, p.periodo])[1];
    if (p.periodo_de && p.periodo_ate) return faixaBr(p.periodo_de, p.periodo_ate);
    return p.periodo_de ? `Desde ${dataBr(p.periodo_de)}` : p.periodo_ate ? `Até ${dataBr(p.periodo_ate)}` : "Escolher datas";
}

/**
 * Cápsula no canto da tela com os filtros que valem agora (pedido do usuário, 2026-10-19: "pra não ficar subindo pra
 * cima da página toda hora pra ver o que está filtrado"). Só aparece quando a barra de filtros sai da tela (app.js
 * vigiarFiltros), então nada se repete. `itens` = [[campo, rótulo, texto]]; cada chip tira o filtro com o atributo
 * `remover` (o mesmo clique dos chips da barra). `periodo` = [texto, título] ou null (lista de OPs). Até `limite`
 * filtros à vista; o resto fica no "+N", que abre a cápsula (`aberta`).
 */
function htmlFiltrosFixos({ periodo, itens, remover, aberta, limite }) {
    const visiveis = aberta ? itens : itens.slice(0, limite);
    const escondidos = itens.slice(visiveis.length);
    const titulo = periodo ? periodo[0] : itens.length ? "Filtros" : "Nenhum filtro";
    const chip = ([campo, rotulo, texto]) => `<button type="button" class="chip chip-filtro filtros-fixos-chip" ${remover}="${campo}"
        title="${escapar(`${rotulo}: ${texto}`)}. Clique para remover este filtro"><small>${escapar(rotulo)}</small> ${escapar(texto)} <span aria-hidden="true">×</span></button>`;
    return `<button type="button" class="filtros-fixos-ir" data-acao="ir-aos-filtros"
            title="${escapar(periodo ? `${periodo[1]}. Clique para ver e mudar os filtros` : "Clique para ver e mudar os filtros")}">
            <span class="filtros-fixos-icone">${ICONES.filtros}</span><span class="filtros-fixos-titulo">${escapar(titulo)}</span></button>
        ${itens.length ? '<span class="filtros-fixos-divisor" aria-hidden="true"></span>' : ""}
        ${visiveis.map(chip).join("")}
        ${escondidos.length ? `<button type="button" class="chip filtros-fixos-mais" data-acao="filtros-fixos-mais" aria-expanded="false"
            title="${escapar(escondidos.map(([, rotulo, texto]) => `${rotulo}: ${texto}`).join("\n"))}">+${escondidos.length}</button>` : ""}
        ${aberta && itens.length > limite ? '<button type="button" class="botao-link filtros-fixos-mais" data-acao="filtros-fixos-mais" aria-expanded="true">Menos</button>' : ""}`;
}

/* --------------------------------- Visuais --------------------------------- */

/** Moldura de um visual: título, "?", controles e o menu "⋯". A versão em tabela fica escondida. */
/** Um visual das telas de análise. A tabela do "Ver como tabela" só é montada quando alguém pede (app.js): montada
 *  sempre, escondida, eram dezenas de milhares de células a mais em cada desenho das telas com listas grandes.
 *  (`dados` fica na assinatura: quem chama passa a função da tela; o clique usa telaAnalise.dados.) */
function htmlVisual(id, titulo, ajuda, corpo, { controles = "", classe = "", origem = "", dados = dadosDoVisual, natureza = null } = {}) {
    // natureza: [tipo, detalhe] (htmlNatureza): o que o número É, visível ao lado do título.
    return `<section class="cartao visual ${classe}" data-visual-id="${id}" aria-label="${escapar(titulo)}">
        <div class="visual-topo">
            <h3>${titulo}${origem ? ` ${logoMini(origem)}` : ""}${ajuda ? htmlAjuda(ajuda) : ""}${natureza ? ` ${htmlNatureza(...natureza)}` : ""}</h3>
            <div class="visual-controles">${controles}
                <details class="menu-visual">
                    <summary aria-label="Opções do visual">⋯</summary>
                    <div class="menu-visual-itens">
                        <button type="button" data-visual-acao="csv" data-visual="${id}">Exportar para Excel</button>
                        <button type="button" data-visual-acao="tabela" data-visual="${id}">Ver como tabela</button>
                        <button type="button" data-visual-acao="ampliar" data-visual="${id}">Ampliar</button>
                    </div>
                </details>
            </div>
        </div>
        <div class="visual-corpo">${corpo}</div>
        <div class="visual-tabela"></div>
    </section>`;
}

/** Botões segmentados que mudam um parâmetro do painel (dimensão da dispersão...). */
function htmlSegmentosPainel(param, opcoes, atual) {
    return `<div class="segmentos segmentos-pequenos" role="group">${opcoes.map(([valor, rotulo]) =>
        `<button type="button" class="segmento ${valor === atual ? "ativo" : ""}" data-painel-param="${param}" data-valor="${valor}" aria-pressed="${valor === atual}">${rotulo}</button>`).join("")}</div>`;
}

/** Último painel desenhado (usado por "Exportar" e "Ver como tabela"). */
let painelDesenhado = { d: null, p: null };

/** Cabeçalho e linhas de cada visual, para a tabela e para o CSV. */
function dadosDoVisual(id) {
    const { d, p } = painelDesenhado;
    if (!d) return { cabecalho: [], linhas: [] };
    const pct = (v) => (v === null || v === undefined ? "" : numeroBr(v, 1));
    if (id === "kpis") {
        const a = d.kpis.atual, b = d.kpis.anterior;
        // Por etapa, cada uma na sua unidade (R1): nada de "Produzida" somando etapas.
        const linhas = [];
        (a.por_etapa || []).forEach((e) => {
            const ant = b ? (b.por_etapa || []).find((x) => x.setor === e.setor) || {} : {};
            [["Produzida", "producao"], ["Peças boas", "pecas_boas"], ["Perda", "perda"], ["Perda %", "perda_pct"]].forEach(([r, k]) =>
                linhas.push([r, e.setor || "Sem setor", nomeDaUnidade(e.unidade), k === "perda_pct" ? pct(e[k]) : e[k], k === "perda_pct" ? pct(ant[k]) : ant[k] ?? ""]));
        });
        return { arquivo: "indicadores", cabecalho: ["Indicador", "Etapa", "Unidade", "Período", "Período anterior"], linhas };
    }
    if (id === "ranking") {
        const dim = DIMENSOES_PAINEL[p.ranking_dimensao];
        return { arquivo: `ranking-${dim.plural}`, cabecalho: [dim.plural, "Produzida", "Peças boas", "Perda", "Perda %", "OPs"],
            linhas: d.ranking.itens.map((i) => [i.nome, i.producao, i.pecas_boas, i.perda, pct(i.perda_pct), i.ops]) };
    }
    if (id === "motivos") {
        return { arquivo: "perda-por-motivo", cabecalho: ["Motivo", "Perda (peças)", "% da perda", "% acumulado"],
            linhas: d.motivos.itens.map((m) => [m.nome, m.perda, pct(m.pct), pct(m.acumulado)]) };
    }
    if (id === "dispersao") {
        return { arquivo: `volume-perda-${p.dispersao_dimensao}`, cabecalho: ["Nome", "Produzida", "Perda", "Perda %", "OPs"],
            linhas: d.dispersao.map((x) => [x.nome, x.producao, x.perda, pct(x.perda_pct), x.ops]) };
    }
    if (id === "matriz") {
        const m = d.matriz;
        return { arquivo: "maquina-x-faca", cabecalho: ["Máquina \\ Faca (perda %)", ...m.colunas],
            linhas: m.linhas.map((maq, i) => [maq, ...m.celulas[i].map((c) => (c ? pct(c.perda_pct) : ""))]) };
    }
    if (id === "lista_ops" && d.lista_ops.por === "maquina") {
        return { arquivo: "ops-por-maquina", cabecalho: ["OP", "Status", "Máquina", "Planejado", "Peças boas", "Diferença", "% do planejado", "Andamento", "Cliente", "Faca"],
            linhas: d.lista_ops.itens.map((o) => [o.op, STATUS_OP[o.status_op] ? STATUS_OP[o.status_op].rotulo : "", o.maquina, o.planejado ?? "", o.pecas_boas,
                o.diferenca ?? "", pct(o.percentual), ANDAMENTO[o.andamento] || "", o.cliente || "", o.faca || ""]) };
    }
    if (id === "lista_ops") {
        // Uma linha por OP × etapa (R1): a OP passa por várias etapas, cada uma na sua unidade.
        return { arquivo: "ops-do-filtro", cabecalho: ["OP", "Última produção", "Status", "Cliente", "Faca", "Etapa", "Unidade", "Produzida", "Peças boas", "Perda", "Perda %"],
            linhas: d.lista_ops.itens.flatMap((o) => (o.etapas || []).map((e) => [o.op, o.ultima_producao || "", STATUS_OP[o.status_op] ? STATUS_OP[o.status_op].rotulo : "",
                o.cliente || "", o.faca || "", e.setor || "Sem setor", nomeDaUnidade(e.unidade), e.producao, e.pecas_boas, e.perda, pct(e.perda_pct)])) };
    }
    return { cabecalho: [], linhas: [] };
}

/** Linhas da lista de OPs que aparecem antes de "Mostrar todas" (o resto fica a um clique). */
const LISTA_OPS_VISIVEIS = 6;

/** Tabela das OPs que passam nos filtros (as que mais produziram primeiro); cada número abre a OP. */
function htmlListaOps(d) {
    if (d.lista_ops.por === "maquina") return htmlListaOpMaquina(d);
    const { total, itens } = d.lista_ops;
    if (!itens.length) return '<p class="vazio">Nenhuma OP com esses filtros.</p>';
    // Uma OP passa por várias etapas e a mesma folha é contada em cada uma (R1): a lista mostra o que saiu bom da
    // ÚLTIMA etapa (na unidade dela) e a perda % de cada etapa, nunca a soma das etapas.
    const colunas = [{ titulo: "OP" }, { titulo: "Status" }, { titulo: "Cliente" }, { titulo: "Faca" },
        { titulo: `Saiu bom (última etapa) ${logoMini("producao")}`, numerica: true }, { titulo: "Perda % por etapa" }];
    const linhas = itens.map((o) => {
        const etapas = o.etapas || [];
        const ultima = etapas[etapas.length - 1];
        const saida = ultima ? `${formatarNumero(ultima.pecas_boas)} <small class="texto-suave">${escapar(nomeDaUnidade(ultima.unidade))}${ultima.setor ? ` · ${escapar(ultima.setor)}` : ""}</small>` : "-";
        const porEtapa = etapas.map((e) => `<span class="etapa-mini" title="${escapar(`${e.setor || "Sem setor"}: ${formatarNumero(e.perda)} de ${formatarNumero(e.producao)} ${nomeDaUnidade(e.unidade)}`)}">${escapar(e.setor || "Sem setor")} <b>${e.perda_pct === null ? "-" : `${numeroBr(e.perda_pct, 1)}%`}</b></span>`).join("");
        return `<tr>
        <td data-valor="${escapar(o.op)}"><a href="#/op/${encodeURIComponent(o.op)}"><strong>${escapar(o.op)}</strong></a>
            ${o.ultima_producao ? `<small class="data-sob-op" title="Última produção (Produção)">${escapar(o.ultima_producao)}</small>` : ""}</td>
        <td data-valor="${escapar(STATUS_OP[o.status_op] ? STATUS_OP[o.status_op].rotulo : "")}">${htmlStatusCodigo(o.status_op)}</td><td>${escapar(o.cliente || "")}</td><td>${escapar(o.faca || "")}</td>
        <td class="numero" data-valor="${ultima ? ultima.pecas_boas : ""}">${saida}</td>
        <td data-valor="${Math.max(-1, ...etapas.map((e) => e.perda_pct ?? -1))}"><span class="etapas-mini">${porEtapa || "-"}</span></td></tr>`;
    });
    const aviso = total > itens.length ? `<p class="grafico-dica texto-suave">A lista traz as ${formatarNumero(itens.length)} maiores, de ${formatarNumero(total)}. Use os filtros para afunilar.</p>` : "";
    return `${htmlTabelaExpansivel(colunas, linhas, "", LISTA_OPS_VISIVEIS, "ops-do-filtro")}${aviso}`;
}

/**
 * A mesma lista, uma linha por OP × máquina: planejado × peças boas (a comparação da página da OP), as que menos
 * fizeram do planejado primeiro. Sem total de planejado: cada máquina tem a sua unidade (folhas, caixas).
 */
function htmlListaOpMaquina(d) {
    const { total, itens } = d.lista_ops;
    if (!itens.length) return '<p class="vazio">Nenhuma máquina com esses filtros.</p>';
    const colunas = [{ titulo: "OP" }, { titulo: "Status" }, { titulo: "Máquina" },
        { titulo: `Planejado ${logoMini("producao")}`, numerica: true }, { titulo: `Peças boas ${logoMini("producao")}`, numerica: true },
        { titulo: "Diferença", numerica: true }, { titulo: "% do planejado", numerica: true }, { titulo: "Andamento" },
        { titulo: "Cliente" }, { titulo: "Faca" }];
    const sinal = (v) => (v > 0 ? `+${formatarNumero(v)}` : formatarNumero(v));
    const linhas = itens.map((o) => `<tr>
        <td data-valor="${escapar(o.op)}"><a href="#/op/${encodeURIComponent(o.op)}"><strong>${escapar(o.op)}</strong></a></td>
        <td data-valor="${escapar(STATUS_OP[o.status_op] ? STATUS_OP[o.status_op].rotulo : "")}">${htmlStatusCodigo(o.status_op)}</td>
        <td>${escapar(o.maquina)}</td>
        <td class="numero" data-valor="${o.planejado ?? ""}">${o.planejado === null ? "-" : formatarNumero(o.planejado)}</td>
        <td class="numero">${formatarNumero(o.pecas_boas)}</td>
        <td class="numero" data-valor="${o.diferenca ?? ""}">${o.diferenca === null ? "-" : sinal(o.diferenca)}</td>
        <td class="numero" data-valor="${o.percentual ?? ""}">${formatarPercentual(o.percentual)}</td>
        <td>${escapar(ANDAMENTO[o.andamento] || "")}</td>
        <td>${escapar(o.cliente || "")}</td><td>${escapar(o.faca || "")}</td></tr>`);
    const aviso = total > itens.length ? `<p class="grafico-dica texto-suave">A lista traz as ${formatarNumero(itens.length)} máquinas que menos fizeram do planejado, de ${formatarNumero(total)}. Use os filtros para afunilar.</p>` : "";
    return `${htmlTabelaExpansivel(colunas, linhas, "", LISTA_OPS_VISIVEIS, "ops-por-maquina")}${aviso}`;
}

/** Explicação "?" da lista do Início, conforme a visão escolhida. */
function ajudaListaOps(lista) {
    if (lista.por !== "maquina") return "As OPs com produção dentro dos filtros, as maiores primeiro. \"Saiu bom\" é o que saiu bom da última etapa por onde a OP passou, na unidade dela; a perda % vem etapa por etapa (somar as etapas contaria a mesma folha várias vezes). Com uma planta escolhida, aparecem as OPs que passaram por ela, com os números das duas plantas. Clique no número para abrir a OP.";
    return `Uma linha para cada máquina das OPs do filtro: o planejado do Produção para ela e as peças boas da OP inteira nessa máquina (não só do período), os mesmos números da página da OP. Os filtros escolhem quais máquinas aparecem; com uma planta escolhida, só as máquinas dela. As que menos fizeram do planejado vêm primeiro: "Não produziu" é máquina com planejado e nenhuma peça boa. "Dentro do planejado" usa a margem de referência de ${textoMargem(lista.margem)}. Cada máquina tem a sua unidade (folhas, caixas), por isso não há total. Clique no título de uma coluna para ordenar ou filtrar.`;
}

/** Pareto da perda: cada motivo (SETUP, VIRANDO...) com a sua parte da perda e o acumulado. */
function htmlMotivosPerda(d) {
    const { total, itens } = d.motivos;
    if (!itens.length) return '<p class="vazio">Sem perda com estes filtros.</p>';
    const barras = itens.map((m) => ({
        nome: m.nome, detalhe: `${formatarPercentual(m.pct)} da perda`, valor: m.perda,
        texto: formatarNumero(m.perda),
        titulo: `${m.nome}: ${formatarNumero(m.perda)} peças, ${formatarPercentual(m.pct)} da perda (acumulado ${formatarPercentual(m.acumulado)})`,
        atributos: "data-sem-acao",
    }));
    const principais = itens.filter((m) => m.acumulado <= 80.05).length || 1;
    return `${grafBarras(barras, { classe: "perda" })}
        <p class="grafico-dica texto-suave">${principais === 1 ? "Um motivo responde" : `${principais} motivos respondem`} por ${formatarPercentual(itens[principais - 1].acumulado)} das ${formatarNumero(total)} peças perdidas.</p>`;
}

/** Link da tela Perdas com os mesmos filtros do painel (período, máquina, OP, cliente, faca, produto, status). */
function linkAnalisePerdas(p) {
    const query = new URLSearchParams();
    PAINEL_FILTROS.forEach((campo) => { if (p[campo] && !(campo === "periodo" && periodoPorDatas(p))) query.set(campo, p[campo]); });
    const texto = query.toString();
    return `#/perdas${texto ? `?${texto}` : ""}`;
}

function htmlRankingPainel(d, p) {
    const dim = DIMENSOES_PAINEL[p.ranking_dimensao];
    const medida = MEDIDAS_PAINEL[p.ranking_medida];
    const opcoesSelect = (param, lista, atual) => `<select data-painel-param="${param}" aria-label="${param}">${lista.map(([v, r]) =>
        `<option value="${v}" ${v === atual ? "selected" : ""}>${r}</option>`).join("")}</select>`;
    const frase = `<div class="frase-consulta">Mostrar as
        ${opcoesSelect("ranking_ordem", [["pior", "piores"], ["melhor", "melhores"]], p.ranking_ordem)}
        ${opcoesSelect("ranking_dimensao", Object.entries(DIMENSOES_PAINEL).map(([k, v]) => [k, v.plural]), p.ranking_dimensao)}
        por ${opcoesSelect("ranking_medida", Object.entries(MEDIDAS_PAINEL).map(([k, v]) => [k, v.rotulo]), p.ranking_medida)}</div>`;
    const perguntas = `<div class="perguntas-rapidas" aria-label="Perguntas rápidas">${PERGUNTAS.map(([texto, params, foco]) =>
        `<button type="button" class="chip" data-pergunta='${escapar(JSON.stringify(params))}' ${foco ? `data-foco="${foco}"` : ""}>${escapar(texto)}</button>`).join("")}</div>`;
    const itens = d.ranking.itens.map((i) => {
        const filtravel = dim.filtro;
        return {
            nome: i.nome, detalhe: i.detalhe, valor: i.valor, texto: medida.formato(i.valor),
            titulo: `${i.nome}: ${formatarNumero(i.producao)}${i.unidade ? ` ${nomeDaUnidade(i.unidade)}` : ""} produzidas, ${formatarNumero(i.perda)} perdidas (${formatarPercentual(i.perda_pct)}) em ${formatarNumero(i.ops)} OPs`,
            href: p.ranking_dimensao === "op" ? `#/op/${encodeURIComponent(i.nome)}` : "",
            atributos: filtravel ? `data-painel-filtro="${p.ranking_dimensao}" data-valor="${escapar(i.nome)}"` : "data-sem-acao",
            ativo: filtravel && filtroTem(p[p.ranking_dimensao], i.nome),
        };
    });
    const minimo = p.ranking_medida === "perda_pct" ? ` Só entra quem produziu pelo menos ${formatarNumero(d.ranking_producao_minima)} peças.` : "";
    const total = d.ranking.total || 0;
    const expandido = Boolean(p.ranking_limite);
    const rodape = expandido
        ? `<button type="button" class="botao-link" data-painel-param="ranking_limite" data-valor="">Ver menos</button>`
        : total > itens.length
            ? `<button type="button" class="botao-link" data-painel-param="ranking_limite" data-valor="${RANKING_EXPANDIDO}">Ver mais (${formatarNumero(Math.min(total, Number(RANKING_EXPANDIDO)))} ${dim.plural})</button>`
            : "";
    const nAbaixo = d.ranking.abaixo_do_minimo || 0;
    const nomesAbaixo = (d.ranking.abaixo_do_minimo_nomes || []).join(", ");
    const abaixo = nAbaixo ? ` · <span title="Produziram menos que ${escapar(formatarNumero(d.ranking_producao_minima))} peças (Configurações): a perda % de poucas peças não diz muito.">${formatarNumero(nAbaixo)} fora pela produção mínima${nAbaixo <= 5 && nomesAbaixo ? ` (${escapar(nomesAbaixo)})` : ""}</span>` : "";
    const contagem = total || nAbaixo ? `<span class="texto-suave">Mostrando ${formatarNumero(itens.length)} de ${formatarNumero(total)}${abaixo}</span>` : "";
    const clique = dim.filtro ? " Clique numa barra para filtrar o painel inteiro; Ctrl+clique soma mais de uma." : p.ranking_dimensao === "op" ? " Clique numa OP para abri-la." : "";
    return htmlVisual("ranking", "Ranking",
        `Comece por uma pergunta pronta ou monte a sua na frase. Na perda e na produção, "piores" e "melhores" seguem o bom senso: pior = mais perda ou menos produção.${minimo}${clique}`,
        `${perguntas}${frase}<div class="ranking-barras ${expandido ? "expandido" : ""}">${grafBarras(itens, { classe: medida.classe })}</div>
        ${rodape || contagem ? `<div class="ranking-rodape">${contagem}${rodape}</div>` : ""}`,
        { classe: "visual-largo" });
}

/** " (−0,1 p.p.)" comparando com o período anterior; vazio se não houver com o que comparar. */
function variacaoPp(atual, anterior) {
    if (anterior === null || anterior === undefined || atual === null || atual === undefined) return "";
    const diferenca = Math.round((atual - anterior) * 10) / 10;
    if (!diferenca) return " (igual)";
    return ` (${diferenca > 0 ? "+" : "−"}${numeroBr(Math.abs(diferenca), 1)} p.p.)`;
}

/** Uma pista de "Onde investigar"/"Onde olhar" (Início e Resumo): rótulo, valor, detalhe e a seta; link ou botão. */
function htmlPistaLeitura(x) {
    const conteudo = `<span class="pista-rotulo">${escapar(x.rotulo)}</span><span class="pista-valor ${x.codigo ? "pista-codigo" : ""}">${escapar(x.valor)}</span><span class="pista-detalhe">${escapar(x.detalhe)}</span><span class="pista-seta" aria-hidden="true">→</span>`;
    if (x.href) return `<a class="pista" href="${x.href}">${conteudo}</a>`;
    if (x.atributos) return `<button type="button" class="pista" ${x.atributos}>${conteudo}</button>`;
    return `<div class="pista">${conteudo}</div>`;
}

/**
 * A leitura do Início (piloto Prelo, 2026-11-21): o recorte numa frase e, ao lado, onde investigar. Só fatos que a
 * tela já tem: a etapa de maior perda %, quantas etapas ficaram acima do período anterior, o motivo LANÇADO que mais
 * pesou na etapa dos gráficos e o primeiro do ranking. Cada pista abre a análise já filtrada. Nada de "causa".
 */
function htmlLeituraInicio(d, p) {
    const a = d.kpis.atual;
    const b = d.kpis.anterior || null;
    const etapas = (a.por_etapa || []).filter((e) => e.setor && e.perda_pct !== null && e.perda_pct !== undefined);
    if (!a.ops) return "";
    const antes = new Map(((b && b.por_etapa) || []).map((e) => [e.setor, e]));
    const pct = (v) => `${numeroBr(v, 2)}%`;
    const frases = [];
    const pistas = [];
    if (etapas.length > 1) {
        const maior = etapas.reduce((x, y) => (y.perda_pct > x.perda_pct ? y : x));
        frases.push(`A maior perda % foi em <b>${escapar(maior.setor)}</b> (${pct(maior.perda_pct)}).`);
        const comparaveis = etapas.filter((e) => antes.has(e.setor) && antes.get(e.setor).perda_pct !== null);
        const acima = comparaveis.filter((e) => e.perda_pct - antes.get(e.setor).perda_pct >= 0.005);
        if (comparaveis.length) {
            frases.push(!acima.length ? `Nenhuma etapa ficou acima do período anterior.`
                : `${acima.length === comparaveis.length ? "Todas as" : `${acima.length} de ${comparaveis.length}`} etapas ficaram acima do período anterior.`);
            const subiu = acima.reduce((x, y) => (y.perda_pct - antes.get(y.setor).perda_pct > x.perda_pct - antes.get(x.setor).perda_pct ? y : x), acima[0]);
            if (subiu) {
                const dif = subiu.perda_pct - antes.get(subiu.setor).perda_pct;
                pistas.push({ rotulo: "Etapa que mais subiu", valor: subiu.setor, detalhe: `+${numeroBr(dif, 2)} p.p. · ${pct(subiu.perda_pct)}`,
                    href: linkAnalisePerdas({ ...p, setor: subiu.setor }) });
            }
        }
        if (!pistas.length && !p.setor) {
            pistas.push({ rotulo: "Etapa de maior perda %", valor: maior.setor, detalhe: pct(maior.perda_pct), href: linkAnalisePerdas({ ...p, setor: maior.setor }) });
        }
    } else if (a.perda_pct !== null && a.perda_pct !== undefined) {
        frases.push(`A perda foi de <b>${pct(a.perda_pct)}</b> da produção${b && b.perda_pct !== null && b.perda_pct !== undefined ? `${escapar(variacaoPp(a.perda_pct, b.perda_pct))} em relação ao período anterior` : ""}.`);
    }
    const motivo = (d.motivos.itens || [])[0];
    const etapa = d.compmatrizo && d.compmatrizo.etapa;
    if (motivo) {
        frases.push(`${etapa ? `Em ${escapar(etapa)}, o` : "O"} motivo lançado que mais pesou foi <b>${escapar(motivo.nome)}</b> (${formatarPercentual(motivo.pct)} da perda).`);
        const q = new URLSearchParams(linkAnalisePerdas(etapa && !p.setor ? { ...p, setor: etapa } : p).split("?")[1] || "");
        q.set("motivo", motivo.nome);
        pistas.push({ rotulo: `Motivo que mais pesou${etapa ? ` · ${etapa}` : ""}`, valor: motivo.nome, codigo: true, detalhe: `${formatarPercentual(motivo.pct)} da perda`, href: `#/perdas?${q}` });
    }
    const primeiro = (d.ranking.itens || [])[0];
    const dim = DIMENSOES_PAINEL[p.ranking_dimensao];
    const medida = MEDIDAS_PAINEL[p.ranking_medida];
    if (primeiro && dim && medida) {
        const filtro = dim.filtro ? `data-painel-filtro="${p.ranking_dimensao}" data-valor="${escapar(primeiro.nome)}"` : "";
        pistas.push({ rotulo: `Ranking · ${p.ranking_ordem === "melhor" ? "melhores" : "piores"} ${dim.plural}`, valor: primeiro.nome,
            codigo: ["faca", "op", "maquina"].includes(p.ranking_dimensao), detalhe: `${medida.rotulo} ${medida.formato(primeiro.valor)}`,
            href: p.ranking_dimensao === "op" ? `#/op/${encodeURIComponent(primeiro.nome)}` : "", atributos: filtro });
    }
    return `<section class="cartao leitura" aria-label="Leitura do período">
        <div class="leitura-texto">
            <span class="leitura-rotulo"><span class="marca-registro" aria-hidden="true"></span>Leitura · ${escapar(nomeDoPeriodo(p))}</span>
            <p class="leitura-frase">${frases.join(" ")}</p>
        </div>
        ${pistas.length ? `<nav class="leitura-pistas" aria-label="Onde investigar"><span class="leitura-subtitulo">Onde investigar</span>${pistas.map(htmlPistaLeitura).join("")}</nav>` : ""}
    </section>`;
}

/** Painel completo (KPIs + visuais). "d" é a resposta de /api/analise/painel; "p" são os parâmetros. */
function htmlPainelVisuais(d, p) {
    painelDesenhado = { d, p };
    const a = d.kpis.atual;
    const b = d.kpis.anterior || {};
    // R1 da evolução estratégica: com mais de uma etapa no recorte, Produzida/Peças boas/Perda viram a tabela Por etapa
    // (a mesma folha passa por várias etapas; um total misturaria folhas contadas várias vezes, cartuchos e kg).
    const misturado = variasEtapas(a.por_etapa);
    const totais = misturado ? "" : `
        ${grafKpi({ rotulo: `Produzida ${logoMini("producao")}`, valor: a.producao, anterior: b.producao, observacao: textoPorUnidade(a.por_unidade, "producao"),
            ajuda: AJUDA_NUMEROS.produzida + AJUDA_UNIDADES })}
        ${grafKpi({ rotulo: `Peças boas ${logoMini("producao")}`, valor: a.pecas_boas, anterior: b.pecas_boas, classe: "principal", observacao: textoPorUnidade(a.por_unidade, "pecas_boas"),
            ajuda: AJUDA_NUMEROS.pecasBoas + AJUDA_UNIDADES })}
        ${grafKpi({ rotulo: `Perda ${logoMini("producao")}`, valor: a.perda, anterior: b.perda, menorMelhor: true, classe: "tem-perda",
            observacao: a.perda_pct === null || a.perda_pct === undefined ? "" : `${formatarPercentual(a.perda_pct)} da produção${variacaoPp(a.perda_pct, b.perda_pct)}`,
            ajuda: AJUDA_NUMEROS.perda })}`;
    const kpis = `<div class="kpis-painel" aria-label="Indicadores">
        ${totais}
        ${misturado ? htmlPorEtapa(a.por_etapa, { titulo: "Produção e perda por etapa", anteriores: b.por_etapa }) : ""}
    </div>`;

    const dimDispersao = p.dispersao_dimensao;
    const dispersao = grafDispersao(d.dispersao, {
        atributosPonto: (x) => `data-painel-filtro="${dimDispersao}" data-valor="${escapar(x.nome)}"`,
        ativo: (x) => filtroTem(p[dimDispersao], x.nome),
        minimo: d.ranking_producao_minima,
    });
    const matriz = grafMatriz(d.matriz, {
        atributosCelula: (maquina, faca) => `data-painel-celula data-maquina="${escapar(maquina)}" data-faca="${escapar(faca)}"`,
    });

    // Ordem de leitura: filtros (acima) -> a leitura em uma frase e onde investigar -> números do recorte -> QUAIS OPs são -> quem perde mais (ranking)
    // -> por que (motivos) e quem foge da média (volume × perda) -> o cruzamento máquina × faca.
    return `${htmlLeituraInicio(d, p)}
        ${htmlVisual("kpis", "Indicadores", "", kpis, { classe: "visual-kpis" })}
        ${htmlVisual("lista_ops", `OPs do filtro <span class="contagem-titulo">${formatarNumero(d.lista_ops.por === "maquina" ? d.lista_ops.ops : d.lista_ops.total)}</span>`, ajudaListaOps(d.lista_ops), htmlListaOps(d),
            { classe: "visual-lista-ops", controles: htmlSegmentosPainel("lista_por", LISTA_POR, p.lista_por) })}
        ${htmlCompmatrizoEtapa(d.compmatrizo)}
        <div class="grade-visuais">
            ${htmlRankingPainel(d, p)}
            ${htmlVisual("motivos", "Perda por motivo", "Cada motivo registrado no Produção (SETUP, VIRANDO...), do maior para o menor, com a parte da perda e o acumulado.", htmlMotivosPerda(d), { origem: "producao",
                controles: `<a class="botao-link" href="${linkAnalisePerdas(p)}">Analisar perdas</a>` })}
            ${htmlVisual("dispersao", "Volume × perda", `Cada ponto é um item: mais à direita, mais produção; mais alto, mais perda. A linha tracejada é a perda média. Só entra quem produziu pelo menos ${formatarNumero(d.ranking_producao_minima)} peças. Clique para filtrar.`, dispersao,
                { origem: "producao", controles: htmlSegmentosPainel("dispersao_dimensao", [["maquina", "Máquinas"], ["faca", "Facas"], ["cliente", "Clientes"]], dimDispersao) })}
            ${htmlVisual("matriz", "Perda % por máquina e faca", "As máquinas e facas que mais produziram. Quanto mais forte a cor, maior a perda. Clique numa célula para filtrar pelas duas.", matriz, { classe: "visual-largo", origem: "producao" })}
        </div>`;
}
