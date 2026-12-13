/*
 * app.js - o "maestro": decide qual tela mostrar, cuida da pesquisa e dos atalhos.
 *
 * Navegação: usamos o "#" da URL, sem recarregar a página.
 *     #/                              -> início
 *     #/op/900001                     -> página da OP
 *     #/busca?maquina=Impressora 03&faca=F1   -> lista de OPs com filtros (o link pode ser compartilhado)
 *     #/maquinas                      -> lista de máquinas
 *     #/comparar?tipo=op&itens=1,2    -> comparar OPs, facas, máquinas ou clientes
 *     #/configuracoes                 -> configurações (regras por grupo, usuários, registro)
 *     #/?periodo=30d&maquina=Impressora 03    -> início com o painel já filtrado
 *     #/perdas?motivo=SETUP&turno=2   -> análise de perdas, já filtrada
 *     #/perdas/etapas?etapa=Setup     -> aba "Etapas" da tela Perdas (em que etapa a perda foi lançada)
 *     #/setup?maquina=Impressora 03           -> tempo de setup, já filtrado
 *     #/paradas?grupo=MANUTENCAO      -> paradas de máquina, já filtradas
 *     #/entregas?periodo=mes          -> OPs encerradas e lead time; #/entregas/sem-nf -> paletes sem nota fiscal
 *     #/atendimento?faca=F5835        -> folhas de cartão atendidas para as OPs
 *     #/tintas?cliente=EMS            -> tintas e artes das OPs (galeria das artes)
 *     #/turno                         -> agora na fábrica (status de cada máquina; para celular e TV)
 *     #/resumo?dia=2026-10-12         -> resumo do dia (sem dia = ontem)
 *     #/ajuda?grupo=ti                -> perguntas frequentes (de onde vêm os dados, cálculos, para a TI)
 *     ...&planta=filial              -> a tela numa planta (sem planta=, vale a do cabeçalho, que mostra a da tela)
 * Assim o botão "voltar" do navegador e links diretos funcionam, e dá para mandar o link de
 * uma pesquisa pronta para um colega.
 */

const conteudo = document.getElementById("conteudo");
const rodape = document.getElementById("rodape");
const avisoToast = document.getElementById("aviso");

/* ---------------------------------- Utilidades ---------------------------------- */

function lerRota() {
    const bruto = location.hash.replace(/^#/, "") || "/";
    const [caminho, query = ""] = bruto.split("?");
    return { caminho, params: new URLSearchParams(query) };
}

/** Muda a URL; o evento "hashchange" chama rotear() automaticamente. */
function navegar(caminho) {
    location.hash = `#${caminho}`;
}

/** Links sem "#": /busca, /op/900001... O Flask devolve a mesma página inicial, mas o roteador
 * só lê o "#", então sem converter o link caía no Início. Converte o caminho da barra de endereço
 * para "#..." antes de a sessão abrir (replaceState: não cria entrada no histórico nem dispara
 * "hashchange" antes da hora). Com "#" presente, ele vence; "/" e "/index.html" são o Início. */
function converterCaminhoSemHash() {
    if (location.hash && location.hash !== "#") return;
    const caminho = location.pathname.replace(/\/+$/, "");
    if (!caminho || caminho === "/" || caminho === "/index.html") return;
    history.replaceState(null, "", `#${caminho}${location.search}`);
}

let temporizadorAviso;
/** Mensagem rápida no pé da tela ("Copiado!"). Fica o tempo de ler: mais texto, mais tempo (de 2,2 s a 6 s). */
function avisar(texto) {
    avisoToast.textContent = texto;
    avisoToast.classList.add("visivel");
    clearTimeout(temporizadorAviso);
    const tempo = Math.min(6000, Math.max(2200, String(texto).length * 60));
    temporizadorAviso = setTimeout(() => avisoToast.classList.remove("visivel"), tempo);
}

/** Copia texto. Em páginas http (sem permissão de área de transferência) usa o método antigo. */
async function copiarTexto(texto) {
    try {
        await navigator.clipboard.writeText(texto);
        return true;
    } catch {
        const area = document.createElement("textarea");
        area.value = texto;
        area.style.cssText = "position:fixed;opacity:0";
        document.body.appendChild(area);
        area.select();
        let ok = false;
        try { ok = document.execCommand("copy"); } catch { /* sem permissão */ }
        area.remove();
        return ok;
    }
}

async function copiarComAviso(texto, mensagem) {
    avisar((await copiarTexto(texto)) ? mensagem : "Não foi possível copiar.");
}

/* ------------------------------------ Tema ------------------------------------ */

function aplicarTema(tema) {
    Memoria.guardarTema(tema);   // o tema vale na próxima abertura (store.js, localStorage)
    document.documentElement.dataset.tema = tema;   // o cabeçalho é azul nos dois temas: o logo é sempre o branco
    const botao = document.querySelector('[data-acao="tema"]');
    if (botao) {
        botao.setAttribute("aria-pressed", String(tema === "escuro"));
        botao.title = tema === "escuro" ? "Mudar para o tema claro" : "Mudar para o tema escuro";
    }
}

function temaInicial() {
    const guardado = Memoria.tema();
    if (guardado) return guardado;
    // Primeiro acesso: respeita o tema do sistema operacional/navegador.
    try { return window.matchMedia("(prefers-color-scheme: dark)").matches ? "escuro" : "claro"; } catch { return "claro"; }
}

/* ------------------------------------ Rotas ------------------------------------ */

// Cada navegação recebe um número. Se o usuário clicar em outra coisa antes de a
// resposta chegar, a resposta antiga é descartada (evita telas trocadas).
let numeroNavegacao = 0;
let navegacoesInternas = 0;     // para o botão "Voltar" saber se há para onde voltar
let entregasAtual = null;       // entregas (CPA) da OP aberta; null enquanto carregam
let registrosEstado = null;     // filtros dos "Registros da OP" (tipo, máquina, quantos mostrar)
let opAtual = null;             // dados da OP aberta (usados por "Copiar resumo", "Fixar"...)
let facetasCache = null;        // lista de máquinas/clientes dos filtros
let contagensLateral = null;    // kpis do dashboard (contagens da barra lateral)
let painelParams = { ...PAINEL_PADRAO };   // parâmetros da tela de análise aberta (também ficam na URL)
let numeroPainel = 0;
let opcoesPerdasCache = null;   // motivos, turnos e operadores (segmentadores da tela Perdas)
let opcoesSetupCache = null;    // tipos de setup, turnos e operadores (segmentadores da tela Setup)
let opcoesPerdasEtapasCache = null;   // etapas, códigos, turnos e operadores (aba Etapas da tela Perdas)
let opcoesParadasCache = null;  // tipos de parada, grupos, turnos e operadores (segmentadores da tela Paradas)
let opcoesAtendimentoCache = null;  // cartões que aparecem nos lançamentos (filtro "Cartão" da tela Atendimento)
let opcoesPerformanceCache = null;  // setores e turmas (segmentadores da tela Performance)
let opcoesTintasCache = null;   // tintas e vernizes das artes e requisições (filtro "Tinta" da tela Tintas)
let opcoesInicioCache = null;   // turnos, operadores, turmas e materiais (o "Mais filtros" do Início)

/** Os dados do servidor foram trocados: as listas dos filtros são lidas de novo na próxima vez (motivos, tipos,
 *  cartões e tintas novos aparecem sem precisar recarregar a página). */
function esquecerOpcoesDasTelas() {
    facetasCache = null;
    opcoesPerdasCache = opcoesSetupCache = opcoesPerdasEtapasCache = opcoesParadasCache = null;
    opcoesAtendimentoCache = opcoesPerformanceCache = opcoesTintasCache = opcoesInicioCache = null;
}

/**
 * Telas de análise que usam o mesmo motor: parâmetros na URL, segmentadores,
 * filtro cruzado e menu "⋯". Cada uma diz de onde vêm os dados e como se desenha.
 */
const TELAS_ANALISE = {
    inicio: {
        rota: "#/visao-geral", padrao: PAINEL_PADRAO, filtros: PAINEL_FILTROS, campos: CAMPOS_PAINEL, camposMais: CAMPOS_PAINEL_MAIS,
        buscar: (p) => Api.painel(p), visuais: htmlPainelVisuais, dados: dadosDoVisual,
        erro: "Não foi possível montar o painel",
        // Links antigos com medidas que saíram da tela (OPs em Quebra/Excedidas) voltam para a perda %.
        ajustar: (p) => {
            if (!MEDIDAS_PAINEL[p.ranking_medida]) p.ranking_medida = PAINEL_PADRAO.ranking_medida;
            if (!DIMENSOES_PAINEL[p.ranking_dimensao]) p.ranking_dimensao = PAINEL_PADRAO.ranking_dimensao;
            if (!LISTA_POR.some(([valor]) => valor === p.lista_por)) p.lista_por = PAINEL_PADRAO.lista_por;
        },
    },
    perdas: {
        rota: "#/perdas", padrao: PERDAS_PADRAO, filtros: PERDAS_FILTROS, campos: CAMPOS_PERDAS,
        buscar: (p) => Api.perdas(p), visuais: htmlPerdasVisuais, dados: dadosDoVisualPerdas,
        erro: "Não foi possível montar a análise de perdas",
        // Por operador, só as peças perdidas (a perda % dele não existe: as boas vêm com outro operador).
        ajustar: (p) => { if (p.ranking_dimensao === "operador") p.ranking_medida = "perda"; },
    },
    perdas_etapas: {
        rota: "#/perdas/etapas", padrao: PERDAS_ETAPAS_PADRAO, filtros: PERDAS_ETAPAS_FILTROS, campos: CAMPOS_PERDAS_ETAPAS,
        buscar: (p) => Api.perdasEtapas(p), visuais: htmlPerdasEtapasVisuais, dados: dadosDoVisualPerdasEtapas,
        erro: "Não foi possível montar as perdas por etapa",
        ajustar: (p) => { if (!MEDIDAS_PERDAS_ETAPAS[p.ranking_medida]) p.ranking_medida = PERDAS_ETAPAS_PADRAO.ranking_medida; },
    },
    setup: {
        rota: "#/setup", padrao: SETUP_PADRAO, filtros: SETUP_FILTROS, campos: CAMPOS_SETUP, detalhado: true,
        buscar: (p) => Api.setup(p), visuais: htmlSetupVisuais, dados: dadosDoVisualSetup,
        erro: "Não foi possível montar a análise de setup",
        ajustar: (p) => { if (!MEDIDAS_SETUP[p.ranking_medida]) p.ranking_medida = SETUP_PADRAO.ranking_medida; },
    },
    paradas: {
        rota: "#/paradas", padrao: PARADAS_PADRAO, filtros: PARADAS_FILTROS, campos: CAMPOS_PARADAS,
        buscar: (p) => Api.paradas(p), visuais: htmlParadasVisuais, dados: dadosDoVisualParadas,
        erro: "Não foi possível montar a análise de paradas",
        ajustar: (p) => {
            if (!MEDIDAS_PARADAS[p.ranking_medida]) p.ranking_medida = PARADAS_PADRAO.ranking_medida;
            if (!DIMENSOES_PARADAS[p.ranking_dimensao]) p.ranking_dimensao = PARADAS_PADRAO.ranking_dimensao;
        },
    },
    performance: {
        rota: "#/performance", padrao: PERFORMANCE_PADRAO, filtros: PERFORMANCE_FILTROS, campos: CAMPOS_PERFORMANCE,
        buscar: (p) => Api.performance(p), visuais: htmlPerformanceVisuais, dados: dadosDoVisualPerformance,
        erro: "Não foi possível montar a análise de performance",
        ajustar: (p) => {
            if (!MEDIDAS_PERFORMANCE[p.ranking_medida]) p.ranking_medida = PERFORMANCE_PADRAO.ranking_medida;
            if (!DIMENSOES_PERFORMANCE[p.ranking_dimensao]) p.ranking_dimensao = PERFORMANCE_PADRAO.ranking_dimensao;
        },
    },
    oee: {
        rota: "#/oee", padrao: OEE_PADRAO, filtros: OEE_FILTROS, campos: CAMPOS_OEE,
        buscar: (p) => Api.oee(p), visuais: htmlOeeVisuais, dados: dadosDoVisualOee,
        erro: "Não foi possível montar o OEE",
        semStatus: true,      // o OEE é da máquina: o status da OP não se aplica
        ajustar: (p) => { if (!["producao", "apontamentos"].includes(p.modelo)) p.modelo = OEE_PADRAO.modelo; },
    },
    entregas: {
        rota: "#/entregas", padrao: ENTREGAS_PADRAO, filtros: ENTREGAS_FILTROS, campos: CAMPOS_ENTREGAS,
        buscar: (p) => Api.entregas(p), visuais: htmlEncerradasVisuais, dados: dadosDoVisualEntregas,
        erro: "Não foi possível montar as entregas",
        ajustar: (p) => {
            if (!MEDIDAS_ENTREGAS[p.ranking_medida]) p.ranking_medida = ENTREGAS_PADRAO.ranking_medida;
            if (!DIMENSOES_ENTREGAS[p.ranking_dimensao]) p.ranking_dimensao = ENTREGAS_PADRAO.ranking_dimensao;
        },
    },
    entregas_sem_nf: {
        rota: "#/entregas/sem-nf", padrao: SEM_NF_PADRAO, filtros: ENTREGAS_FILTROS, campos: CAMPOS_ENTREGAS,
        buscar: (p) => Api.entregasSemNf(p), visuais: htmlSemNfVisuais, dados: dadosDoVisualEntregas,
        erro: "Não foi possível montar os paletes sem NF",
        ajustar: (p) => { if (!DIMENSOES_ENTREGAS[p.ranking_dimensao]) p.ranking_dimensao = SEM_NF_PADRAO.ranking_dimensao; },
    },
    tintas: {
        rota: "#/tintas", padrao: TINTAS_PADRAO, filtros: TINTAS_FILTROS, campos: CAMPOS_TINTAS,
        buscar: (p) => Api.tintas(p), visuais: htmlTintasVisuais, dados: dadosDoVisualTintas, abasExtras: abasExtrasDasTintas,
        depois: prepararGaleria, erro: "Não foi possível montar as tintas",
        ajustar: () => {},
    },
    atendimento: {
        rota: "#/atendimento", padrao: ATENDIMENTO_PADRAO, filtros: ATENDIMENTO_FILTROS, campos: CAMPOS_ATENDIMENTO,
        buscar: (p) => Api.atendimento(p), visuais: htmlAtendimentoVisuais, dados: dadosDoVisualAtendimento,
        erro: "Não foi possível montar o cartão atendido",
        ajustar: (p) => {
            if (!MEDIDAS_ATENDIMENTO[p.ranking_medida]) p.ranking_medida = ATENDIMENTO_PADRAO.ranking_medida;
            if (!DIMENSOES_ATENDIMENTO[p.ranking_dimensao]) p.ranking_dimensao = ATENDIMENTO_PADRAO.ranking_dimensao;
        },
    },
};
let telaAnalise = TELAS_ANALISE.inicio;

async function obterOpcoesPerdas() {
    if (!opcoesPerdasCache) opcoesPerdasCache = await Api.opcoesPerdas();
    return opcoesPerdasCache;
}

async function obterOpcoesPerdasEtapas() {
    if (!opcoesPerdasEtapasCache) opcoesPerdasEtapasCache = await Api.opcoesPerdasEtapas();
    return opcoesPerdasEtapasCache;
}

async function obterOpcoesSetup() {
    if (!opcoesSetupCache) opcoesSetupCache = await Api.opcoesSetup();
    return opcoesSetupCache;
}

async function obterOpcoesParadas() {
    if (!opcoesParadasCache) opcoesParadasCache = await Api.opcoesParadas();
    return opcoesParadasCache;
}

async function obterOpcoesPerformance() {
    if (!opcoesPerformanceCache) opcoesPerformanceCache = await Api.opcoesPerformance();
    return opcoesPerformanceCache;
}

async function obterOpcoesTintas() {
    if (!opcoesTintasCache) opcoesTintasCache = await Api.opcoesTintas();
    return opcoesTintasCache;
}

/** As listas do "Mais filtros" do Início. Se falharem, o Início abre assim mesmo (os campos aceitam o que for digitado). */
async function obterOpcoesInicio() {
    if (!opcoesInicioCache) opcoesInicioCache = await Api.opcoesInicio().catch(() => null);
    return opcoesInicioCache;
}

async function obterOpcoesAtendimento() {
    if (!opcoesAtendimentoCache) opcoesAtendimentoCache = await Api.opcoesAtendimento();
    return opcoesAtendimentoCache;
}
let compmatrizoAtual = null;              // resultado da comparação aberta (para o CSV)
const selecaoComparar = new Set();       // OPs marcadas na lista para comparar
let rotaDaSelecao = "";

async function obterFacetas() {
    if (!facetasCache) facetasCache = await Api.facetas();
    return facetasCache;
}

const TITULO_BASE = "OPTracker";

/** Lê a URL, busca os dados na API e desenha a tela correspondente. */
async function rotear(opcoes = {}) {
    esquecerSenhaProvisoria();   // a senha gerada vale só para a tela em que foi mostrada
    const { caminho, params } = lerRota();
    const minhaNavegacao = ++numeroNavegacao;
    navegacoesInternas++;
    // O painel antigo do Início mudou para #/visao-geral: link velho com filtros (#/?periodo=...) vai para lá.
    if (caminho === "/" && params.toString()) {
        history.replaceState(null, "", `#/visao-geral?${params}`);
        return rotear(opcoes);
    }
    const rotaOp = caminho.match(/^\/op\/([^/]+)/);
    const rotas = { "/": "hub", "/visao-geral": "inicio", "/busca": "busca", "/maquinas": "maquinas", "/perdas": "perdas", "/perdas/etapas": "perdas_etapas", "/setup": "setup", "/paradas": "paradas", "/performance": "performance", "/performance/conta": "performance_conta", "/oee": "oee", "/entregas": "entregas", "/entregas/sem-nf": "entregas_sem_nf", "/atendimento": "atendimento", "/tintas": "tintas", "/turno": "turno", "/resumo": "resumo", "/rastreio": "rastreio", "/ajuda": "ajuda", "/manutencao": "manutencao", "/comparar": "comparar", "/configuracoes": "configuracoes" };
    const tipo = rotaOp ? "op" : rotas[caminho] || "nao_encontrada";
    if (guardaDaSessao(tipo)) return;   // sem entrar, só o Agora na fábrica; senha provisória e aguardando também
    if (!podeVerTela(rotaOp ? "busca" : tipo)) {
        // O cargo não abre esta tela: mensagem com o caminho para a primeira que abre.
        document.body.dataset.tela = tipo;
        pararTurno();
        desenharPlantaCabecalho();
        desenharLateral();
        conteudo.classList.remove("saindo");
        conteudo.innerHTML = htmlSemAcesso();
        conteudo.focus({ preventScroll: true });
        return;
    }

    document.body.dataset.tela = tipo;
    desenharPlantaCabecalho();
    if (tipo !== "turno") { pararTurno(); document.body.classList.remove("modo-tv"); }
    fecharResultados();
    fecharMenu();
    fecharFiltros(true);
    if (!opcoes.silencioso) pararFiltrosFixos();
    desenharLateral();
    if (!contagensLateral && tipo !== "inicio" && document.body.dataset.sessao === "dentro") carregarContagensLateral();
    opAtual = null;
    const esqueletos = { busca: "busca", hub: "dashboard", inicio: "dashboard", perdas: "dashboard", perdas_etapas: "dashboard", setup: "dashboard", paradas: "dashboard", performance: "dashboard", oee: "dashboard", entregas: "dashboard", entregas_sem_nf: "dashboard", atendimento: "dashboard", tintas: "dashboard", manutencao: "maquinas", comparar: "busca", configuracoes: "busca" };
    // O esqueleto (blocos cinza) só aparece se a tela demorar: com a resposta já guardada no servidor, ela chega
    // em poucos milissegundos e trocar duas vezes só faria a tela piscar. Até lá, a antiga fica apagada e sem cliques.
    const esqueleto = esqueletos[tipo] || tipo;
    let temporizadorEsqueleto = null;
    const trocarConteudo = (html) => {
        clearTimeout(temporizadorEsqueleto);
        conteudo.classList.remove("saindo");
        conteudo.innerHTML = html;
        if (!opcoes.manterScroll) window.scrollTo(0, 0);
        const tela = conteudo.firstElementChild;
        if (tela && tipo !== "hub") {
            // Trilha "Início › Análises › Perdas" no topo (sem frase embaixo do título: requisito, "mais clean").
            // A OP fica embaixo de "OPs": Início › OPs › OP 900001.
            tela.insertAdjacentHTML("afterbegin", rotaOp ? htmlTrilha("busca", `OP ${decodeURIComponent(rotaOp[1])}`) : htmlTrilha(tipo));
        }
        inserirEngrenagemDeRegras(tela, tipo);
        // Foco na troca de tela: quem navega por teclado ou leitor de tela começa a ler a nova
        // tela pelo <main> (o h1 dela é o primeiro elemento). O aoFinal() de cada tela ainda pode
        // levar o foco a um campo específico (ex.: a busca), depois disto.
        conteudo.focus({ preventScroll: true });
        if (tela && !opcoes.silencioso) {
            // Os blocos da tela sobem em cascata (css/movimento.css); a classe sai depois, para o que for
            // redesenhado mais tarde (filtros, listas) não animar de novo.
            tela.classList.add("chegando");
            setTimeout(() => tela.classList.remove("chegando"), 900);
        }
    };
    if (!opcoes.silencioso) {
        conteudo.classList.add("saindo");
        temporizadorEsqueleto = setTimeout(() => {
            if (minhaNavegacao !== numeroNavegacao) return;
            conteudo.classList.remove("saindo");
            conteudo.innerHTML = htmlEsqueleto(esqueleto);
            if (!opcoes.manterScroll) window.scrollTo(0, 0);
        }, 140);
    }

    try {
        let html;
        let aoFinal = () => {};
        if (rotaOp) {
            const numero = decodeURIComponent(rotaOp[1]);
            if (!opcoes.silencioso) {
                // Na hora, sem esperar o servidor: o número clicado vira o título da OP (comTransicao).
                clearTimeout(temporizadorEsqueleto);
                await comTransicao(() => {
                    if (minhaNavegacao !== numeroNavegacao) return;   // já navegou para outra tela
                    conteudo.classList.remove("saindo");
                    conteudo.innerHTML = htmlEsqueletoOp(numero);
                    if (!opcoes.manterScroll) window.scrollTo(0, 0);
                });
                if (minhaNavegacao !== numeroNavegacao) return;
            }
            const op = await Api.op(numero);
            if (minhaNavegacao !== numeroNavegacao) return;
            opAtual = op;
            entregasAtual = null;
            registrosEstado = registrosEstadoInicial();
            Memoria.registrarVisita(op);
            html = htmlOP(op, Memoria.estaFixada(op.numero));
            document.title = `OP ${op.numero} | ${TITULO_BASE}`;
            aoFinal = () => { animarBarras(); carregarEntregas(op); };
        } else if (tipo === "busca") {
            const [facetas, opcoes] = await Promise.all([obterFacetas(), obterOpcoesInicio()]);
            if (minhaNavegacao !== numeroNavegacao) return;
            filtros = filtrosDaUrl(params);
            if (lerRota().caminho !== rotaDaSelecao) selecaoComparar.clear();
            rotaDaSelecao = "/busca";
            html = htmlPaginaBusca(filtros, facetas, opcoes || {});
            document.title = `OPs | ${TITULO_BASE}`;
            aoFinal = () => {
                carregarResultados();
                if (!temFiltro(filtros)) document.getElementById("f-q")?.focus();
            };
        } else if (tipo === "manutencao") {
            const [maquinas, colunas, desempenho] = await Promise.all([Api.diagnosticoMaquinas(), Api.diagnosticoColunas(),
                Api.diagnosticoDesempenho().catch(() => null)]);
            if (minhaNavegacao !== numeroNavegacao) return;
            html = htmlManutencao(maquinas, colunas, desempenho);
            document.title = `Área técnica | ${TITULO_BASE}`;
            aoFinal = acompanharDesempenho;
        } else if (tipo === "comparar") {
            const tipoComparar = ["op", "faca", "maquina", "cliente"].includes(params.get("tipo")) ? params.get("tipo") : "op";
            const itens = (params.get("itens") || "").split(",").map((i) => i.trim()).filter(Boolean).slice(0, 3);
            const planta = tipoComparar === "op" ? "" : Planta.efetiva(params.get("planta") || "");
            const [facetas, resultado] = await Promise.all([obterFacetas(), compararItens(tipoComparar, itens, planta)]);
            if (minhaNavegacao !== numeroNavegacao) return;
            compmatrizoAtual = resultado && !resultado.erro ? resultado : null;
            html = htmlComparar(tipoComparar, itens, facetas, resultado);
            document.title = `Comparar | ${TITULO_BASE}`;
            aoFinal = () => { if (itens.length < 2) document.getElementById(`cmp-${itens.length}`)?.focus(); };
        } else if (tipo === "configuracoes") {
            // Só chama o que o cargo pode usar: regras = alguma editar_*; usuários e pedidos = `usuarios`; o registro, só na aba dele.
            const aba = params.get("aba") || "";
            const [regras, usuarios, pedidos, historico] = await Promise.all([
                PERMISSOES_DE_REGRAS.some((p) => pode(p)) ? Api.regras() : null,
                pode("usuarios") ? Api.usuarios() : null,
                pode("usuarios") ? Api.pedidos() : null,
                pode("usuarios") && aba === "registro" ? Api.historicoDeRegras() : null,
            ]);
            if (minhaNavegacao !== numeroNavegacao) return;
            if (pedidos) { pedidosAguardando = pedidos.pedidos.length; desenharLateral(); }
            html = htmlConfiguracoes({ regras, usuarios, pedidos, historico, aba });
            document.title = `Configurações | ${TITULO_BASE}`;
            aoFinal = regrasDepoisDeDesenhar;
        } else if (tipo === "maquinas" && params.get("maquina")) {
            // Ficha da máquina (evolução estratégica, N3): as telas que já existem, com a máquina e o período aplicados.
            const maquina = params.get("maquina");
            const periodo = PERIODOS_FICHA.some(([v]) => v === params.get("periodo")) ? params.get("periodo") : "30d";
            const filtros = { maquina, periodo, planta: "ambas" };
            const tentar = (tela, pedido) => (podeVerTela(tela) ? pedido().catch((e) => ({ indisponivel: e.message })) : Promise.resolve(null));
            const [facetas, painel, paradas, setup, performance] = await Promise.all([
                obterFacetas().catch(() => null), tentar("inicio", () => Api.painel(filtros)), tentar("paradas", () => Api.paradas(filtros)),
                tentar("setup", () => Api.setup(filtros)), tentar("performance", () => Api.performance(filtros))]);
            if (minhaNavegacao !== numeroNavegacao) return;
            const daFaceta = facetas && (facetas.maquinas || []).find((m) => m.nome === maquina);
            const setor = facetas && (facetas.setores || []).find((s) => (s.maquinas || []).includes(maquina));
            const etapas = painel && painel.kpis ? painel.kpis.atual.por_etapa || [] : [];
            html = htmlFichaMaquina({ maquina, periodo, painel, paradas, setup, performance,
                setor: setor ? setor.nome : null, planta: daFaceta ? daFaceta.planta : null,
                unidade: etapas.length === 1 ? etapas[0].unidade : null });
            document.title = `${maquina} | ${TITULO_BASE}`;
        } else if (tipo === "maquinas") {
            const dados = await obterFacetas();
            if (minhaNavegacao !== numeroNavegacao) return;
            html = htmlMaquinas(dados, Planta.efetiva(params.get("planta") || ""));
            document.title = `Máquinas | ${TITULO_BASE}`;
        } else if (tipo === "perdas") {
            await Promise.all([obterFacetas(), obterOpcoesPerdas()]);
            if (minhaNavegacao !== numeroNavegacao) return;
            telaAnalise = TELAS_ANALISE.perdas;
            painelParams = paramsDoPainel(params);
            html = htmlPerdas(painelParams, opcoesDaTela());
            document.title = `Perdas | ${TITULO_BASE}`;
            aoFinal = carregarPainel;
        } else if (tipo === "perdas_etapas") {
            await Promise.all([obterFacetas(), obterOpcoesPerdasEtapas()]);
            if (minhaNavegacao !== numeroNavegacao) return;
            telaAnalise = TELAS_ANALISE.perdas_etapas;
            painelParams = paramsDoPainel(params);
            html = htmlPerdasEtapas(painelParams, opcoesDaTela());
            document.title = `Perdas por etapa | ${TITULO_BASE}`;
            aoFinal = carregarPainel;
        } else if (tipo === "setup") {
            await Promise.all([obterFacetas(), obterOpcoesSetup()]);
            if (minhaNavegacao !== numeroNavegacao) return;
            telaAnalise = TELAS_ANALISE.setup;
            painelParams = paramsDoPainel(params);
            html = htmlSetup(painelParams, opcoesDaTela());
            document.title = `Setup | ${TITULO_BASE}`;
            aoFinal = carregarPainel;
        } else if (tipo === "paradas") {
            await Promise.all([obterFacetas(), obterOpcoesParadas()]);
            if (minhaNavegacao !== numeroNavegacao) return;
            telaAnalise = TELAS_ANALISE.paradas;
            painelParams = paramsDoPainel(params);
            html = htmlParadas(painelParams, opcoesDaTela());
            document.title = `Paradas | ${TITULO_BASE}`;
            aoFinal = carregarPainel;
        } else if (tipo === "performance") {
            await Promise.all([obterFacetas(), obterOpcoesPerformance()]);
            if (minhaNavegacao !== numeroNavegacao) return;
            telaAnalise = TELAS_ANALISE.performance;
            painelParams = paramsDoPainel(params);
            html = htmlPerformance(painelParams, opcoesDaTela());
            document.title = `Performance | ${TITULO_BASE}`;
            aoFinal = carregarPainel;
        } else if (tipo === "oee") {
            await obterFacetas();
            if (minhaNavegacao !== numeroNavegacao) return;
            telaAnalise = TELAS_ANALISE.oee;
            painelParams = paramsDoPainel(params);
            html = htmlOee(painelParams, opcoesDaTela());
            document.title = `OEE | ${TITULO_BASE}`;
            aoFinal = carregarPainel;
        } else if (tipo === "performance_conta") {
            html = htmlContaPerformanceEsqueleto();
            document.title = `Como é feita a conta da Performance | ${TITULO_BASE}`;
            aoFinal = carregarContaPerformance;
        } else if (tipo === "entregas" || tipo === "entregas_sem_nf") {
            await obterFacetas();
            if (minhaNavegacao !== numeroNavegacao) return;
            telaAnalise = TELAS_ANALISE[tipo];
            painelParams = paramsDoPainel(params);
            html = htmlEntregas(painelParams, opcoesDaTela(), tipo === "entregas" ? "encerradas" : "sem_nf");
            document.title = `Entregas | ${TITULO_BASE}`;
            aoFinal = carregarPainel;
        } else if (tipo === "tintas") {
            await Promise.all([obterFacetas(), obterOpcoesTintas()]);
            if (minhaNavegacao !== numeroNavegacao) return;
            telaAnalise = TELAS_ANALISE.tintas;
            painelParams = paramsDoPainel(params);
            html = htmlTintas(painelParams, opcoesDaTela());
            document.title = `Tintas | ${TITULO_BASE}`;
            aoFinal = carregarPainel;
        } else if (tipo === "atendimento") {
            await Promise.all([obterFacetas(), obterOpcoesAtendimento()]);
            if (minhaNavegacao !== numeroNavegacao) return;
            telaAnalise = TELAS_ANALISE.atendimento;
            painelParams = paramsDoPainel(params);
            html = htmlAtendimento(painelParams, opcoesDaTela());
            document.title = `Cartão atendido | ${TITULO_BASE}`;
            aoFinal = carregarPainel;
        } else if (tipo === "resumo") {
            html = htmlResumoEsqueleto(params.get("dia") || "");   // a lista de setores vem no /api/resumo
            document.title = `Resumo do dia | ${TITULO_BASE}`;
            aoFinal = carregarResumo;
        } else if (tipo === "rastreio") {
            html = htmlRastreioEsqueleto(params);
            document.title = `Rastreabilidade | ${TITULO_BASE}`;
            aoFinal = carregarRastreio;
        } else if (tipo === "ajuda") {
            html = htmlPerguntasFrequentes();
            document.title = `Perguntas frequentes | ${TITULO_BASE}`;
            aoFinal = () => {
                preencherBancosDoFaq();
                document.getElementById(`faq-${params.get("grupo")}`)?.scrollIntoView({ block: "start" });
            };
        } else if (tipo === "hub") {
            html = htmlEsqueletoInicio();
            document.title = TITULO_BASE;
            aoFinal = carregarInicio;
        } else if (tipo === "turno") {
            html = htmlTurnoEsqueleto();
            document.title = `Agora na fábrica | ${TITULO_BASE}`;
            aoFinal = iniciarTurno;
        } else if (tipo === "nao_encontrada") {
            // Rota que não existe (#/qualquer-coisa): não cair no Início em silêncio, que faz
            // parecer que o sistema "perdeu" a tela. Mostra o caminho digitado.
            html = htmlMensagem({
                titulo: "Página não encontrada",
                texto: `Não existe uma tela em “${caminho}”. Confira o endereço ou volte ao início.`,
                botao: "Voltar ao início", acao: "inicio", detalhe: caminho,
            });
            document.title = `Página não encontrada | ${TITULO_BASE}`;
        } else {
            const [dados, facetas] = await Promise.all([Api.dashboard(Planta.doCabecalho()), obterFacetas(), obterOpcoesInicio()]);
            if (minhaNavegacao !== numeroNavegacao) return;
            contagensLateral = dados.kpis;
            desenharLateral();
            telaAnalise = TELAS_ANALISE.inicio;
            painelParams = paramsDoPainel(params);
            html = htmlDashboard({ recentes: Memoria.recentes(), pesquisas: Memoria.pesquisas() }, painelParams, opcoesDaTela());
            document.title = TITULO_BASE;
            aoFinal = carregarPainel;
        }
        trocarConteudo(html);
        aoFinal();
        desenharFiltrosFixos();
        vigiarFiltros();
        if (tipo === "inicio" && !opcoes.manterScroll && !lerRota().params.toString()) document.querySelector(".busca-grande [data-busca-campo]")?.focus();
    } catch (erro) {
        if (minhaNavegacao !== numeroNavegacao) return;
        clearTimeout(temporizadorEsqueleto);
        if (erro.status === 401 || erro.trocarSenha) return;   // a tela de entrar / troca de senha já tomou o lugar (api.js)
        pararFiltrosFixos();
        conteudo.classList.remove("saindo");
        if (!opcoes.manterScroll) window.scrollTo(0, 0);
        conteudo.focus({ preventScroll: true });
        if (erro.carregando) {
            // Primeira leitura das bases ainda em andamento: mostra o andamento e tenta de novo.
            conteudo.innerHTML = htmlCarregando(erro.detalhe);
            acompanharStatus();
            setTimeout(() => { if (minhaNavegacao === numeroNavegacao) rotear({ silencioso: true, manterScroll: true }); }, 1500);
            return;
        }
        if (erro.semPermissao || erro.aguardando) {
            conteudo.innerHTML = htmlMensagem({
                titulo: erro.aguardando ? "Acesso aguardando aprovação" : "Sem permissão",
                texto: erro.message, botao: "Voltar ao início", acao: "inicio",
            });
        } else if (erro.status === 404) {
            conteudo.innerHTML = htmlMensagem({
                titulo: "OP não encontrada",
                texto: "Não encontramos nenhuma OP com esse número. Confira o número ou pesquise pelo cliente, máquina ou faca.",
                botao: "Voltar ao início", acao: "inicio",
            });
        } else if (erro.status === 0) {
            conteudo.innerHTML = htmlMensagem({
                titulo: "O OPTracker perdeu a conexão",
                texto: "Feche o programa e abra novamente. Se o problema continuar, avise o suporte.",
                botao: "Tentar novamente", acao: "recarregar",
            });
        } else {
            conteudo.innerHTML = htmlMensagem({
                titulo: "Não foi possível carregar as informações",
                texto: "Verifique se a rede da empresa está conectada e tente novamente.",
                botao: "Tentar novamente", acao: "recarregar", detalhe: erro.message,
            });
        }
    }
}

/* ------------------------------ Lista de resultados ------------------------------ */

// planta: "" = a do cabeçalho; "ambas"/a planta = escolha desta tela (Planta.efetiva diz qual vale).
// material / lote: rastreio (a OP tem a tinta na arte ou consumiu o material; produziu ou consumiu o lote).
// periodo / periodo_de / periodo_ate / data_tipo: filtro de data (os períodos das análises; "dia" e "livre" usam as datas).
let filtros = { q: "", planta: "", maquina: "", setor: "", cliente: "", faca: "", material: "", lote: "", status: "", situacao: "", perda_min: "", periodo: "", periodo_de: "", periodo_ate: "", data_tipo: "", ordem: "", direcao: "", divergencia: false, pagina: 1 };
let numeroResultados = 0;
let temporizadorFiltro;
let temporizadorRegistro;

function filtrosDaUrl(params) {
    return {
        q: params.get("q") || "",
        planta: params.get("planta") || "",
        maquina: params.get("maquina") || "",
        setor: params.get("setor") || "",
        cliente: params.get("cliente") || "",
        faca: params.get("faca") || "",
        material: params.get("material") || "",
        lote: params.get("lote") || "",
        status: params.get("status") || "",
        situacao: params.get("situacao") || "",     // links antigos (a tela não tem mais esse filtro)
        perda_min: params.get("perda_min") || "",
        ...periodoDaUrl(params),
        ordem: params.get("ordem") || "",
        direcao: ["asc", "desc"].includes(params.get("direcao")) ? params.get("direcao") : "",
        divergencia: params.get("divergencia") === "1",
        pagina: Math.max(parseInt(params.get("pagina") || "1", 10) || 1, 1),
    };
}

/** Data da lista de OPs na URL: com datas, o período é "dia" (De = Até) ou "livre"; sem período, a data não vale. */
function periodoDaUrl(params) {
    const de = params.get("periodo_de") || "";
    const ate = params.get("periodo_ate") || "";
    const periodo = de || ate ? (de && de === ate ? "dia" : "livre") : (params.get("periodo") || "");
    return { periodo, periodo_de: de, periodo_ate: ate, data_tipo: periodo ? (params.get("data_tipo") || "") : "" };
}

/** O que vai para a API e para a URL: com datas, o nome do período ("dia"/"livre") fica de fora. */
function consultaDaData(f) {
    return periodoPorDatas(f) ? { ...f, periodo: "" } : f;
}

/** Texto do filtro de data ("Produção: ontem", "Emissão: 29/09/2026"). */
function textoDaData(f) {
    if (!f.periodo) return "";
    let nome;
    if (periodoPorDatas(f)) {
        nome = f.periodo_de && f.periodo_ate ? faixaBr(f.periodo_de, f.periodo_ate)
            : f.periodo_de ? `desde ${dataBr(f.periodo_de)}` : f.periodo_ate ? `até ${dataBr(f.periodo_ate)}` : "";
    } else {
        nome = (PERIODOS.find(([v]) => v === f.periodo) || [, f.periodo])[1].toLowerCase();
    }
    const tipo = (DATAS_DA_OP.find(([v]) => v === (f.data_tipo || "")) || [, "Produção"])[1];
    return nome ? `${tipo}: ${nome}` : "";
}

function temFiltro(f) {
    return Boolean(f.q || f.planta || f.maquina || f.setor || f.cliente || f.faca || f.material || f.lote || f.status || f.situacao || f.perda_min || f.periodo || f.divergencia);
}

function urlDosFiltros(f) {
    const query = montarQuery({ ...consultaDaData(f), pagina: f.pagina > 1 ? f.pagina : "" });
    return `#/busca${query ? `?${query}` : ""}`;
}

/** Situação pelo CPA: a tela não tem mais esse filtro, mas links antigos ainda trazem situacao=. */
const SITUACOES_DA_LISTA = { excedidas: "Excedidas", quebras: "Quebras", dentro: "Dentro da margem",
    pendentes: "Pendentes", sem_planejamento: "Pendentes", nao_excedidas: "Sem máquina excedida" };

function rotuloDosFiltros(f) {
    return [
        f.q && `“${f.q}”`, f.planta && `Planta: ${Planta.nome(Planta.efetiva(f.planta))}`, f.maquina, f.setor && `Setor: ${f.setor}`, f.cliente && `Cliente: ${f.cliente}`, f.faca && `Faca ${f.faca}`,
        f.material && `Material ${f.material}`, f.lote && `Lote ${f.lote}`,
        FILTROS_STATUS_OP[f.status], SITUACOES_DA_LISTA[f.situacao], f.perda_min && `Perda acima de ${f.perda_min}%`, textoDaData(f),
        f.divergencia && "Máquinas que não batem entre as bases",
    ].filter(Boolean).join(" · ");
}

/** Filtros ligados da lista de OPs, na ordem da barra: [[campo, rótulo, texto]] (cápsula dos filtros fixos). A planta
 *  fica de fora: o cabeçalho, sempre à vista, já mostra. */
function filtrosDaListaDeOps(f) {
    return [
        ["q", "Pesquisa", f.q && `“${f.q}”`], ["maquina", "Máquina", f.maquina], ["setor", "Setor", f.setor], ["faca", "Faca", f.faca],
        ["cliente", "Cliente", f.cliente], ["perda_min", "Perda", f.perda_min && `acima de ${f.perda_min}%`],
        ["periodo", "Data", textoDaData(f)],
        ["material", "Material", f.material], ["lote", "Lote", f.lote], ["status", "Status", FILTROS_STATUS_OP[f.status]],
        ["situacao", "Situação", SITUACOES_DA_LISTA[f.situacao]], ["divergencia", "Máquinas", f.divergencia && "não batem entre as bases"],
    ].filter(([, , texto]) => texto);
}

/** Pede a lista à API e redesenha só a área de resultados (os filtros não perdem o foco). */
async function carregarResultados() {
    const area = document.getElementById("lista-resultados");
    if (!area) return;
    const minha = ++numeroResultados;
    area.classList.add("recarregando");
    const csv = document.getElementById("exportar-csv");
    const consulta = { ...consultaDaData(filtros), planta: Planta.efetiva(filtros.planta) };
    if (csv) {
        const { pagina, ...semPagina } = consulta;
        csv.href = Api.urlExcel(semPagina);
    }
    try {
        const dados = await Api.buscar(consulta);
        if (minha !== numeroResultados || !document.getElementById("lista-resultados")) return;
        zerarTentativasCarregando("busca");
        // Página além do fim (ex.: link antigo): volta para a última.
        if (dados.pagina > dados.paginas) { filtros.pagina = dados.paginas; history.replaceState(null, "", urlDosFiltros(filtros)); return carregarResultados(); }
        area.innerHTML = htmlResultados(dados, filtros, selecaoComparar);
        const nomeMaterial = document.getElementById("nome-material");
        if (nomeMaterial) nomeMaterial.textContent = dados.material_nome || dicaDoMaterial;
        desenharBarraComparar();
        area.classList.remove("recarregando");
        document.getElementById("resumo-resultados").innerHTML = htmlResumoResultados(dados);
        // Cada botão de status diz quantas OPs traria com os outros filtros.
        document.querySelectorAll("[data-contagem-status]").forEach((el) => {
            const n = dados.por_status ? dados.por_status[el.dataset.contagemStatus] : null;
            el.textContent = n === null || n === undefined ? "" : formatarNumero(n);
        });
        const botaoMais = document.querySelector("#filtros-busca [data-acao='mais-filtros']");
        if (botaoMais) botaoMais.hidden = Boolean(filtros.material || filtros.lote);

        // Guarda a pesquisa no histórico só depois de o usuário "sossegar" nela.
        clearTimeout(temporizadorRegistro);
        if (temFiltro(filtros) && dados.total) {
            const rotulo = rotuloDosFiltros(filtros);
            const caminho = urlDosFiltros({ ...filtros, pagina: 1 });
            temporizadorRegistro = setTimeout(() => Memoria.registrarPesquisa(rotulo, caminho), 1500);
        }
    } catch (erro) {
        if (minha !== numeroResultados) return;
        if (erro.carregando && tentarDeNovoCarregando("busca", carregarResultados)) return;
        area.classList.remove("recarregando");
        area.innerHTML = htmlMensagem({ titulo: "Não foi possível carregar", texto: "Verifique se a rede da empresa está conectada e tente novamente.", botao: "Tentar novamente", acao: "recarregar", detalhe: erro.message });
    }
}

function ordenarResultados(coluna) {
    const primeira = PRIMEIRA_DIRECAO[coluna] || "desc";
    const outra = primeira === "asc" ? "desc" : "asc";
    let direcao = primeira;
    if (filtros.direcao && filtros.ordem === coluna) direcao = filtros.direcao === primeira ? outra : "";
    filtros = { ...filtros, ordem: direcao ? coluna : "", direcao, pagina: 1 };
    history.replaceState(null, "", urlDosFiltros(filtros));
    const select = document.getElementById("f-ordem");
    if (select) select.outerHTML = htmlSelectOrdem(filtros);
    carregarResultados();
}

/** O que foi digitado no campo Material vira o código do item: o código, ou um nome que só um material tem
 *  ("PMS 280"). Nome de vários materiais não filtra ainda: a dica pede para escolher na lista. */
let dicaDoMaterial = "";
function materialDoCampo(texto) {
    const lista = (opcoesInicioCache && opcoesInicioCache.materiais) || [];
    dicaDoMaterial = "";
    if (!texto || !lista.length) return texto;
    const exato = lista.find((m) => normalizarBusca(m.nome) === normalizarBusca(texto));
    if (exato) return exato.nome;
    const palavras = normalizarBusca(texto).split(/[^a-z0-9]+/).filter(Boolean);
    const achados = lista.filter((m) => {
        const tudo = normalizarBusca(`${m.nome} ${m.detalhe || ""}`);
        return palavras.every((p) => tudo.includes(p));
    });
    if (achados.length === 1) return achados[0].nome;
    if (achados.length > 1) {
        dicaDoMaterial = `${formatarNumero(achados.length)} materiais com "${texto}": escolha na lista`;
        // A dica aparece já (se o filtro não mudar, a lista não é recarregada e não a escreveria).
        const dica = document.getElementById("nome-material");
        if (dica) dica.textContent = dicaDoMaterial;
        return "";
    }
    return texto;   // código que a lista não tem: o servidor responde (nenhuma OP, se não existir)
}

/** Lê os campos do formulário de filtros. */
function lerFormularioFiltros() {
    const material = document.getElementById("f-material");
    const lote = document.getElementById("f-lote");
    return {
        q: document.getElementById("f-q").value.trim(),
        maquina: document.getElementById("f-maquina").value,
        setor: document.getElementById("f-setor") ? document.getElementById("f-setor").value : filtros.setor,
        cliente: document.getElementById("f-cliente").value.trim(),
        faca: document.getElementById("f-faca").value.trim(),
        planta: filtros.planta,
        material: material ? materialDoCampo(material.value.trim()) : filtros.material,
        lote: lote ? lote.value.trim() : filtros.lote,
        status: filtros.status,
        situacao: filtros.situacao,
        perda_min: document.getElementById("f-perda").value,
        ...lerDataDoFormulario(),
        // "__coluna" = a ordem escolhida clicando no título de uma coluna (continua valendo).
        ...(document.getElementById("f-ordem").value === "__coluna"
            ? { ordem: filtros.ordem, direcao: filtros.direcao }
            : { ordem: document.getElementById("f-ordem").value, direcao: "" }),
        divergencia: filtros.divergencia,
        pagina: 1,
    };
}

/** Filtro de data do formulário. Mostra só os campos do período escolhido (Dia; De e Até; Data de). */
function lerDataDoFormulario() {
    const periodo = document.getElementById("f-periodo")?.value || "";
    const dia = document.getElementById("f-dia");
    let de = "";
    let ate = "";
    if (periodo === "dia") {
        if (!dia.value) dia.value = filtros.periodo_ate || filtros.periodo_de || dataIsoLocal(1);   // começa em ontem
        de = dia.value;
        ate = dia.value;
    } else if (periodo === "livre") {
        de = document.getElementById("f-de").value;
        ate = document.getElementById("f-ate").value;
    }
    document.querySelectorAll("#filtros-busca [data-campo-data]").forEach((campo) => {
        const tipo = campo.dataset.campoData;
        campo.hidden = tipo === "tipo" ? !periodo : tipo !== periodo;
    });
    return { periodo, periodo_de: de, periodo_ate: ate, data_tipo: periodo ? document.getElementById("f-data-tipo").value : "" };
}

function aplicarFiltros(novos) {
    const mudou = urlDosFiltros(novos) !== urlDosFiltros(filtros);
    filtros = novos;
    if (!mudou) return;
    // replaceState muda a URL (e o link fica compartilhável) sem disparar um novo rotear().
    history.replaceState(null, "", urlDosFiltros(filtros));
    desenharLateral();
    desenharFiltrosFixos();
    carregarResultados();
}

/** Tira um filtro da lista de OPs pela cápsula dos filtros fixos: limpa o campo da barra (se ele tiver um) e recarrega. */
function removerFiltroDaLista(campo) {
    const ids = { q: "f-q", maquina: "f-maquina", setor: "f-setor", cliente: "f-cliente", faca: "f-faca", material: "f-material", lote: "f-lote", perda_min: "f-perda", periodo: "f-periodo" };
    const campoDaBarra = document.getElementById(ids[campo]);
    if (campoDaBarra) campoDaBarra.value = "";
    if (campo === "periodo") {
        lerDataDoFormulario();   // esconde Dia / De / Até / Data de
        return aplicarFiltros({ ...filtros, periodo: "", periodo_de: "", periodo_ate: "", data_tipo: "", pagina: 1 });
    }
    if (campo === "status") {
        document.querySelectorAll("[data-status-filtro]").forEach((b) => {
            const ativo = b.dataset.statusFiltro === "";
            b.classList.toggle("ativo", ativo);
            b.setAttribute("aria-pressed", String(ativo));
        });
    }
    aplicarFiltros({ ...filtros, [campo]: campo === "divergencia" ? false : "", pagina: 1 });
}

document.addEventListener("input", (evento) => {
    const alvo = evento.target;
    if (!alvo.closest || !alvo.closest("#filtros-busca")) return;
    // Digitando o ano, o navegador passa por 0002, 0020, 0202...: só pede com a data completa.
    if (alvo.type === "date" && alvo.value && !dataDigitadaCompleta(alvo.value)) return;
    const texto = alvo.matches('input[type="search"]');
    clearTimeout(temporizadorFiltro);
    temporizadorFiltro = setTimeout(() => aplicarFiltros(lerFormularioFiltros()), texto ? 250 : 0);
});

/* ------------------------------ Cliques na página ------------------------------ */

// Um único "ouvinte" no documento cobre todos os botões e linhas, mesmo os criados
// depois pelo JavaScript (técnica chamada delegação de eventos).
document.addEventListener("click", (evento) => {
    const alvo = evento.target;

    const copiavel = alvo.closest("[data-copiar]");
    if (copiavel) {
        evento.preventDefault();
        return copiarComAviso(copiavel.dataset.copiar, `Copiado: ${copiavel.dataset.copiar.slice(0, 40)}`);
    }

    const tipoRegistro = alvo.closest("[data-registro-tipo]");
    if (tipoRegistro && opAtual) {
        registrosEstado = { ...registrosEstado, tipo: tipoRegistro.dataset.registroTipo, limite: REGISTROS_POR_VEZ };
        desenharRegistros();
        if (tipoRegistro.hasAttribute("data-rolar-registros")) {
            const secao = document.querySelector(".secao-registros");
            if (secao) secao.scrollIntoView({ behavior: menosMovimento() ? "auto" : "smooth", block: "start" });
        }
        return;
    }
    if (alvo.closest('[data-acao="registros-mais"]') && opAtual) {
        registrosEstado = { ...registrosEstado, limite: registrosEstado.limite + REGISTROS_POR_VEZ };
        desenharRegistros();
        return;
    }

    const plantaGlobal = alvo.closest("[data-planta-global]");
    if (plantaGlobal) return mudarPlantaDoCabecalho(plantaGlobal.dataset.plantaGlobal);

    // Na ficha da arte, escolher uma tinta (filtra a tela) ou uma OP fecha a ficha antes.
    if (alvo.closest("#dialogo-arte [data-painel-filtro], #dialogo-arte a[href^='#/']")) document.getElementById("dialogo-arte").close();
    // Galeria e lista da tela Tintas: a ficha da arte (ou a arte em tamanho grande).
    const arteDaGaleria = alvo.closest("[data-arte-estrutura]");
    if (arteDaGaleria) return abrirArteDaGaleria(arteDaGaleria);

    if (cliqueNoPainel(alvo, evento.ctrlKey || evento.metaKey)) return;
    if (cliqueNoComparar(alvo)) return;

    // Diálogo da arte: clicar fora da caixa (no fundo escuro) fecha; clicar na imagem amplia/ajusta.
    if (alvo.id === "dialogo-arte") return alvo.close();
    if (alvo.matches("#dialogo-arte [data-arte-img]")) return alternarZoomDaArte();

    const status = alvo.closest("[data-status-filtro]");
    if (status) {
        document.querySelectorAll("[data-status-filtro]").forEach((b) => {
            const ativo = b === status;
            b.classList.toggle("ativo", ativo);
            b.setAttribute("aria-pressed", String(ativo));
        });
        return aplicarFiltros({ ...lerFormularioFiltros(), status: status.dataset.statusFiltro });
    }

    // Lista de OPs: clicar no título ordena TODAS as OPs no servidor (1º clique, 2º inverte, 3º volta ao padrão).
    const ordenar = alvo.closest("th[data-ordenar]");
    if (ordenar && !alvo.closest(".ajuda")) {
        ordenarResultados(ordenar.dataset.ordenar);
        return;
    }

    const pagina = alvo.closest("[data-pagina]");
    if (pagina && !pagina.disabled) {
        filtros.pagina = Number(pagina.dataset.pagina);
        history.replaceState(null, "", urlDosFiltros(filtros));
        carregarResultados();
        return document.querySelector(".filtros")?.scrollIntoView({ behavior: "smooth", block: "start" });
    }

    // Cápsula dos filtros fixos na lista de OPs (nas análises, o chip usa o data-remover-filtro de sempre).
    const removerDaLista = alvo.closest("[data-remover-filtro-lista]");
    if (removerDaLista) return removerFiltroDaLista(removerDaLista.dataset.removerFiltroLista);

    const botao = alvo.closest("[data-acao]");
    if (botao) return executarAcao(botao);

    // Linha clicável (tabelas). Links dentro da linha seguem o próprio caminho; a caixa "comparar" (e a
    // célula dela) só marca a OP: sem isto, marcar a caixa abria a página da OP.
    if (alvo.closest("a, input, label, select, .celula-selecao")) return;
    const linhaOp = alvo.closest("[data-op]");
    if (linhaOp) {
        const destino = `#/op/${encodeURIComponent(linhaOp.dataset.op)}`;
        if (evento.ctrlKey || evento.metaKey) return window.open(destino, "_blank");
        navegar(destino.slice(1));
    }
});

function executarAcao(botao) {
    switch (botao.dataset.acao) {
        case "inicio":
            // Se já está no início, a URL não muda; então recarregamos os dados na mão.
            lerRota().caminho === "/" ? rotear() : navegar("/");
            break;
        case "recarregar":
            rotear();
            break;
        case "voltar":
            navegacoesInternas > 1 ? history.back() : navegar("/busca");
            break;
        case "tema": {
            const novo = document.documentElement.dataset.tema === "escuro" ? "claro" : "escuro";
            trocarTemaComCirculo(botao, () => aplicarTema(novo));   // aplicarTema já guarda o tema (store.js)
            break;
        }
        case "fixar": {
            if (!opAtual) break;
            const fixada = Memoria.alternarFixada(opAtual);
            botao.classList.toggle("ativa", fixada);
            botao.setAttribute("aria-pressed", String(fixada));
            botao.title = fixada ? "Remover das fixadas" : "Fixar esta OP no início";
            avisar(fixada ? "OP fixada na barra lateral" : "OP removida das fixadas");
            desenharLateral();
            break;
        }
        case "copiar-resumo":
            if (opAtual) copiarComAviso(textoResumoOP(opAtual), "Resumo copiado");
            break;
        case "menu":
            if (menuEmTrilho()) fixarMenu(!document.documentElement.classList.contains("menu-fixo"));
            else document.body.classList.contains("menu-aberto") ? fecharMenu() : abrirMenu();
            break;
        case "fechar-menu":
            fecharMenu();
            break;
        case "copiar-link":
            copiarComAviso(location.href, "Link da OP copiado");
            break;
        case "imprimir":
            window.print();
            break;
        case "expandir": {
            botao.closest(".tabela-expansivel").classList.add("expandida");
            botao.closest(".cartao-rodape").remove();
            break;
        }
        case "limpar-historico":
            Memoria.limparRecentes();
            Memoria.limparPesquisas();
            rotear({ manterScroll: true, silencioso: true });
            break;
        case "limpar-filtros":
            history.replaceState(null, "", "#/busca");
            rotear();
            break;
        case "atualizar":
            atualizarDados();
            break;
        case "limpar-painel":
            FiltrosComuns.limpar();       // limpa os comuns em todas as telas, não só nesta
            mudarPainel(Object.fromEntries(telaAnalise.filtros.map((c) => [c, c === "periodo" ? telaAnalise.padrao.periodo : ""])));
            break;
        case "exportar-xlsx":
            exportarTelaExcel(botao);
            break;
        case "exportar-detalhado": {
            const tela = Object.keys(TELAS_ANALISE).find((k) => TELAS_ANALISE[k] === telaAnalise);
            const consulta = { ...painelParams, planta: Planta.efetiva(painelParams.planta), tela, link: location.href };
            if (periodoPorDatas(consulta)) delete consulta.periodo;
            baixarExcel(botao, (aoTentar) => Api.exportarDetalhado(consulta, aoTentar));
            break;
        }
        case "abrir-filtros":
            abrirFiltros();
            break;
        case "mais-filtros": {
            // Abre/fecha a segunda linha de filtros do Início (a altura anima no CSS); fica como a pessoa deixou.
            filtrosMaisAbertos = !filtrosMaisAbertos;
            document.getElementById("painel-filtros-extras")?.classList.toggle("aberto", filtrosMaisAbertos);
            botao.setAttribute("aria-expanded", String(filtrosMaisAbertos));
            botao.querySelector("span").textContent = filtrosMaisAbertos ? "Menos filtros" : "Mais filtros";
            break;
        }
        case "fechar-filtros":
            fecharFiltros();
            break;
        case "ir-aos-filtros":
            irAosFiltros();
            break;
        case "filtros-fixos-mais":
            filtrosFixosAberta = !filtrosFixosAberta;
            desenharFiltrosFixos();
            caixaFiltrosFixos.querySelector("[data-acao='filtros-fixos-mais']")?.focus({ preventScroll: true });
            break;
        case "comparar":
            enviarCompmatrizo();
            break;
        case "csv-comparar":
            if (compmatrizoAtual) {
                const { cabecalho, linhas } = csvComparar(compmatrizoAtual);
                baixarExcel(botao, { titulo: "Comparar", arquivo: `comparar-${compmatrizoAtual.tipo}`,
                    filtros: [["Link da tela", location.href]], abas: [{ nome: "Comparação", cabecalho, linhas }] });
            }
            break;
        case "comparar-selecionadas":
            navegar(`/comparar?tipo=op&itens=${[...selecaoComparar].map(encodeURIComponent).join(",")}`);
            break;
        case "limpar-selecao":
            selecaoComparar.clear();
            document.querySelectorAll("[data-comparar-op]").forEach((c) => { c.checked = false; c.closest("tr")?.classList.remove("selecionada"); });
            desenharBarraComparar();
            break;
        case "conta":
            abrirMinhaConta();
            break;
        case "fechar-dialogo-conta":
            document.getElementById("dialogo-conta").close();
            break;
        case "sair":
            sairDaConta();
            break;
        case "ir-entrar":
            irParaEntrar();
            break;
        case "pedir-acesso":
            mostrarTelaDeEntrada(htmlPedirAcesso());
            break;
        case "primeiro-acesso":
            mostrarTelaDeEntrada(htmlPrimeiroAcesso());
            break;
        case "ver-turno":
            history.replaceState(null, "", "#/turno");
            rotear();
            acompanharStatus();
            break;
        case "preencher-demo": {
            const form = document.getElementById("form-login");
            if (!form) break;
            form.elements.login.value = botao.dataset.login;
            form.elements.senha.value = "demo";
            form.elements.senha.focus();
            break;
        }
        case "fechar-dialogo-instalar":
            document.getElementById("dialogo-instalar").close();
            break;
        case "instalar-app":
            instalarAplicativo();
            break;
        case "turno-atualizar":
            carregarTurno();
            break;
        case "turno-setor":
            alternarSetorTurno(botao.dataset.valor);
            break;
        case "turno-filtro":
            filtrarTurno(botao.dataset.valor);
            break;
        case "turno-vista":
            trocarVistaTurno(botao.dataset.valor);
            break;
        case "planta-modo":
            trocarModoPlanta(botao.dataset.valor);
            break;
        case "planta-tocar":
            tocarDiaPlanta();
            break;
        case "planta-agora":
            pararDeTocarPlanta();
            reverDiaPlanta(Infinity);
            break;
        case "planta-galpao":
            trocarPlantaLocal(botao.dataset.valor);
            break;
        case "planta-periodo":
            trocarPeriodoPlanta(botao.dataset.valor);
            break;
        case "turno-atencao":
            irParaMaquinaTurno(botao.dataset.valor);
            break;
        case "planta-girar":
            girarPlanta(botao.dataset.valor);
            break;
        case "planta-bonecos":
            alternarBonecosPlanta();
            break;
        case "planta-zoom":
            zoomBotaoPlanta(botao.dataset.valor);
            break;
        case "planta-encaixar":
            encaixarPlanta();
            break;
        case "planta-tela-cheia":
            telaCheiaPlanta();
            break;
        case "planta3d-zoom":
            zoomPlanta3d(Number(botao.dataset.valor));
            break;
        case "planta3d-vista":
            vistaPlanta3d(botao.dataset.valor);
            break;
        case "planta3d-andar":
            alternarAndarPlanta3d();
            break;
        case "planta3d-girar":
            girarPlanta3d(Number(botao.dataset.valor));
            break;
        case "planta3d-forcar":
            try { localStorage.setItem("optracker.planta_3d_forcar", "1"); } catch { /* vale até fechar */ }
            if (typeof turnoSuporte3d === "object" && turnoSuporte3d) turnoSuporte3d = { ...turnoSuporte3d };
            redesenharGradeTurno();
            break;
        case "modo-tv":
            alternarModoTv();
            break;
        case "efeitos-completos":
            // Desfaz o modo leve guardado neste computador (lente.js) e recarrega com os efeitos.
            ligarModoLeve(0);
            location.reload();
            break;
        case "resumo-dia":
            passoDoResumo(Number(botao.dataset.passo));
            break;
        case "pauta-imprimir":
            imprimirPauta();
            break;
        case "resumo-setor":
            irParaSetorDoResumo(botao.dataset.valor || "");
            break;
        case "ver-arte":
            abrirArte();
            break;
        case "tintas-abertas":
            mudarPainel({ periodo: "tudo", periodo_de: "", periodo_ate: "", status: "abertas" });
            break;
        case "arte-zoom":
            alternarZoomDaArte();
            break;
        case "fechar-arte":
            document.getElementById("dialogo-arte").close();
            break;
        case "rastreio-imprimir":
            imprimirRastreio();
            break;
        case "rastreio-exportar":
            exportarRastreio(botao);
            break;
        case "materiais-exportar":
            exportarMateriaisDaOp(botao);
            break;
    }
}

/* ------------------------------ Arte da OP ------------------------------ */

/** "Ver arte": a imagem da arte da OP aberta (a mesma do Apontamentos) num diálogo; Esc, "Fechar" ou clicar fora fecha. */
function abrirArte() {
    if (!opAtual || !opAtual.materiais || !opAtual.materiais.arte) return;
    const { estrutura, status } = opAtual.materiais.arte;
    abrirVisualizadorArte({ titulo: `Arte da OP ${opAtual.numero}`, estrutura, status,
        url: `/api/ops/${encodeURIComponent(opAtual.numero)}/arte` });
}

/** O diálogo da arte em tamanho grande (página da OP e galeria da tela Tintas). */
function abrirVisualizadorArte(arte, html = htmlVisualizadorArte(arte)) {
    const dialogo = document.getElementById("dialogo-arte");
    dialogo.innerHTML = html;
    dialogo.classList.toggle("com-ficha", html.includes("arte-ficha"));
    const img = dialogo.querySelector("[data-arte-img]");
    const aviso = dialogo.querySelector("[data-arte-aviso]");
    const url = img.getAttribute("src");
    img.addEventListener("load", () => aviso.remove());
    img.addEventListener("error", async () => {
        // A imagem não diz o motivo: a mesma URL em JSON diz (arquivo não encontrado, banco fora do ar...).
        img.remove();
        dialogo.querySelectorAll('[data-acao="arte-zoom"], .arte-acoes a').forEach((el) => el.remove());
        let motivo = "Não foi possível abrir a arte.";
        try { await requisitarJson(url); } catch (erro) { motivo = erro.message; }
        aviso.textContent = motivo;
        aviso.classList.add("arte-falhou");
    });
    dialogo.showModal();
}

/** Ajustar à tela × tamanho real (com rolagem), pelo botão ou clicando na imagem. */
function alternarZoomDaArte() {
    const area = document.querySelector("#dialogo-arte [data-arte-area]");
    if (!area || !area.querySelector("[data-arte-img]")) return;
    const real = area.classList.toggle("tamanho-real");
    const botao = document.querySelector('#dialogo-arte [data-acao="arte-zoom"]');
    if (botao) {
        botao.textContent = real ? "Ajustar à tela" : "Tamanho real";
        botao.setAttribute("aria-pressed", String(real));
    }
}

// Linhas da tabela são focáveis com Tab; Enter abre; setas ↑ ↓ percorrem a lista.
document.addEventListener("keydown", (evento) => {
    const alvo = evento.target;
    const digitando = alvo.matches("input, textarea, select") || alvo.isContentEditable;

    if (evento.key === "Enter" && alvo.matches("[data-op]")) {
        const destino = `/op/${encodeURIComponent(alvo.dataset.op)}`;
        return evento.ctrlKey || evento.metaKey ? window.open(`#${destino}`, "_blank") : navegar(destino);
    }
    if (evento.key === "Enter" && alvo.matches("th[data-ordenar]")) return ordenarResultados(alvo.dataset.ordenar);
    if (evento.key === "Enter" && alvo.matches("[data-copiar]")) {
        return copiarComAviso(alvo.dataset.copiar, `Copiado: ${alvo.dataset.copiar.slice(0, 40)}`);
    }
    if ((evento.key === "ArrowDown" || evento.key === "ArrowUp") && alvo.matches("tr[data-op]")) {
        evento.preventDefault();
        const vizinha = evento.key === "ArrowDown" ? alvo.nextElementSibling : alvo.previousElementSibling;
        if (vizinha) vizinha.focus();
        return;
    }
    // Área técnica, fora do menu: Ctrl+Shift+M.
    if (evento.key.toLowerCase() === "m" && evento.ctrlKey && evento.shiftKey) {
        evento.preventDefault();
        if (!pode("area_tecnica")) return;
        return navegar("/manutencao");
    }
    // Atalho: "/" foca a pesquisa visível (como em vários sites); Ctrl+K (ou ⌘K) também, mesmo digitando.
    const ctrlK = evento.key.toLowerCase() === "k" && (evento.ctrlKey || evento.metaKey) && !evento.shiftKey && !evento.altKey;
    if (ctrlK || (evento.key === "/" && !digitando && !evento.ctrlKey && !evento.metaKey && !evento.altKey)) {
        const campo = [...document.querySelectorAll("[data-busca-campo]")].find((c) => c.offsetParent !== null);
        if (campo) { evento.preventDefault(); campo.focus(); campo.select(); }
    }
});

/* ---------------------------------- Pesquisa ---------------------------------- */

const busca = { campo: null, caixa: null, itens: [], selecionado: -1, termo: "", total: 0, temporizador: null, numero: 0 };

function caixaDoCampo(campo) {
    return campo.closest(".busca").querySelector("[data-busca-caixa]");
}

function fecharResultados() {
    if (busca.caixa) busca.caixa.classList.remove("aberto");
    if (busca.campo) {
        busca.campo.setAttribute("aria-expanded", "false");
        busca.campo.removeAttribute("aria-activedescendant");
    }
    busca.itens = [];
    busca.selecionado = -1;
}

function desenharSugestoes() {
    busca.caixa.innerHTML = htmlSugestoes(busca.itens, busca.selecionado, busca.termo, busca.total);
    busca.caixa.classList.add("aberto");
    busca.campo.setAttribute("aria-expanded", "true");
    if (busca.selecionado >= 0) {
        busca.campo.setAttribute("aria-activedescendant", `sugestao-${busca.selecionado}`);
        busca.caixa.querySelector(".selecionado")?.scrollIntoView({ block: "nearest" });
    }
}

/** Consulta a API com o texto digitado e mostra as sugestões agrupadas. */
async function pesquisar() {
    const campo = busca.campo;
    if (!campo) return;
    const termo = campo.value.trim();
    if (!termo) return fecharResultados();

    const minha = ++busca.numero;
    try {
        const resposta = await Api.sugestoes(termo, Planta.doCabecalho());
        if (minha !== busca.numero || campo !== busca.campo) return;
        busca.termo = termo;
        busca.total = resposta.total;
        const itens = [];
        resposta.grupos.forEach((g) => g.itens.forEach((i) => itens.push({ ...i, tipo: g.tipo })));
        if (resposta.total > 0) itens.push({ tipo: "todos" });
        busca.itens = itens;
        busca.selecionado = itens.length ? 0 : -1;
        desenharSugestoes();
    } catch (erro) {
        if (minha !== busca.numero) return;
        busca.itens = [];
        busca.caixa.innerHTML = `<div class="busca-vazia">${escapar(erro.carregando ? "Carregando as bases... tente de novo em instantes." : erro.message)}</div>`;
        busca.caixa.classList.add("aberto");
    }
}

/** Abre a sugestão escolhida: uma OP vai direto à página; o resto abre a lista já filtrada. */
function abrirSugestao(indice) {
    const item = busca.itens[indice];
    if (!item) return;
    const termo = busca.termo;
    const campo = busca.campo;
    campo.value = "";
    campo.blur();
    fecharResultados();

    const paraLista = (f, rotulo) => {
        const caminho = urlDosFiltros({ ...filtros, q: "", planta: "", maquina: "", cliente: "", faca: "", material: "", lote: "", status: "", situacao: "", ordem: "", divergencia: false, pagina: 1, ...f });
        Memoria.registrarPesquisa(rotulo, caminho);
        navegar(caminho.slice(1));
    };
    switch (item.tipo) {
        case "op": return navegar(`/op/${encodeURIComponent(item.numero)}`);
        case "maquina": return paraLista({ maquina: item.valor }, item.valor);
        case "cliente": return paraLista({ cliente: item.valor }, `Cliente: ${item.valor}`);
        case "faca": return paraLista({ faca: item.valor }, `Faca ${item.valor}`);
        case "produto": return paraLista({ q: item.valor }, `“${item.valor}”`);
        case "material": return paraLista({ material: item.valor }, `Material ${item.valor}`);
        case "lote": return paraLista({ lote: item.valor }, `Lote ${item.valor}`);
        default: return paraLista({ q: termo }, `“${termo}”`);
    }
}

document.addEventListener("input", (evento) => {
    const campo = evento.target;
    if (!campo.matches || !campo.matches("[data-busca-campo]")) return;
    busca.campo = campo;
    busca.caixa = caixaDoCampo(campo);
    clearTimeout(busca.temporizador);
    if (!campo.value.trim()) return fecharResultados();
    busca.temporizador = setTimeout(pesquisar, 120); // logo depois da última tecla
});

document.addEventListener("focusin", (evento) => {
    const campo = evento.target;
    if (!campo.matches || !campo.matches("[data-busca-campo]")) return;
    busca.campo = campo;
    busca.caixa = caixaDoCampo(campo);
    if (campo.value.trim()) pesquisar();
});

document.addEventListener("focusout", (evento) => {
    if (evento.target.matches && evento.target.matches("[data-busca-campo]")) fecharResultados();
});

document.addEventListener("keydown", async (evento) => {
    const campo = evento.target;
    if (!campo.matches || !campo.matches("[data-busca-campo]")) return;
    busca.campo = campo;
    busca.caixa = caixaDoCampo(campo);

    if (evento.key === "Escape") {
        if (campo.value) campo.value = ""; else campo.blur();
        return fecharResultados();
    }
    if (evento.key === "Enter") {
        evento.preventDefault();
        const termo = campo.value.trim();
        if (!termo) return;
        // Digitou e deu Enter antes de as sugestões chegarem: espera a resposta e abre a melhor.
        if (busca.termo !== termo || !busca.itens.length) {
            clearTimeout(busca.temporizador);
            await pesquisar();
        }
        // Shift+Enter sempre abre a lista completa em vez da primeira sugestão.
        if (evento.shiftKey) {
            const indiceTodos = busca.itens.findIndex((i) => i.tipo === "todos");
            return abrirSugestao(indiceTodos);
        }
        return abrirSugestao(busca.selecionado);
    }
    if (!busca.itens.length) return;
    if (evento.key === "ArrowDown" || evento.key === "ArrowUp") {
        evento.preventDefault();
        const passo = evento.key === "ArrowDown" ? 1 : -1;
        busca.selecionado = (busca.selecionado + passo + busca.itens.length) % busca.itens.length;
        desenharSugestoes();
    }
});

// "mousedown" (e não "click") porque ele acontece ANTES do campo perder o foco;
// senão o blur fecharia a lista antes de o clique ser registrado.
document.addEventListener("mousedown", (evento) => {
    const item = evento.target.closest && evento.target.closest("[data-busca-caixa] .busca-item");
    if (!item) return;
    evento.preventDefault();
    busca.caixa = item.closest("[data-busca-caixa]");
    busca.campo = busca.caixa.closest(".busca").querySelector("[data-busca-campo]");
    abrirSugestao(Number(item.dataset.indice));
});

/* ----------------------------- Rodapé e atualização ----------------------------- */

let temporizadorStatus;
let falhasDoStatus = 0;             // pedidos de status seguidos sem resposta
let ultimaAtualizacaoVista = null;   // "atualizado_em" dos dados que a tela está mostrando

/** Mostra a "idade" dos dados e acompanha a leitura das bases enquanto ela acontece. */
async function acompanharStatus(recarregarTelaAoTerminar = false) {
    clearTimeout(temporizadorStatus);
    // Na tela de entrar não há o que redesenhar (e redesenhar apagaria o que a pessoa digitou): quem sair dela recomeça.
    if (document.body.dataset.sessao === "fora") return;
    let status;
    try {
        status = await Api.status();
        if (document.body.dataset.sessao === "fora") return;
    } catch {
        // Uma falha só pode ser a rede piscando; na segunda seguida o rodapé deixa de dizer "Atualizado em...".
        if (++falhasDoStatus >= 2) rodape.innerHTML = htmlRodapeSemServidor();
        temporizadorStatus = setTimeout(() => acompanharStatus(recarregarTelaAoTerminar), 5000);
        return;
    }
    falhasDoStatus = 0;
    rodape.innerHTML = htmlRodape(status);
    guardarRegrasDaTelaTurno(status.regras_da_tela);

    if (status.estado === "carregando" || status.estado === "recarregando") {
        temporizadorStatus = setTimeout(() => acompanharStatus(recarregarTelaAoTerminar), 1200);
        return;
    }
    // Só no ritmo normal (não a cada 1,2 s enquanto os dados carregam).
    if (document.body.dataset.sessao === "dentro" && pode("usuarios")) carregarContagemDePedidos();
    // Dados trocados no servidor (atualização automática, ou alguém clicou em Atualizar): redesenha a tela.
    // A versão também sobe quando uma parte que chegou atrasada do banco (setup, perdas por etapa...) entra no ar.
    const versaoDosDados = `${status.atualizado_em}|${status.versao ?? ""}`;
    const trocou = status.estado === "pronto" && ultimaAtualizacaoVista && versaoDosDados !== ultimaAtualizacaoVista;
    if (status.estado === "pronto") ultimaAtualizacaoVista = versaoDosDados;
    if (recarregarTelaAoTerminar || trocou) {
        if (status.estado === "pronto") {
            esquecerOpcoesDasTelas();
            contagensLateral = null;
            rotear({ manterScroll: true, silencioso: true });
            avisar("Dados atualizados");
        } else if (status.erro) {
            avisar("Falha ao atualizar. Os dados anteriores continuam valendo.");
        }
    }
    // Verificação tranquila a cada minuto: avisa quando alguma base mudou. Com uma parte ainda chegando do
    // banco, a cada 15 s, para a tela se completar logo que ela entrar.
    const completando = Boolean(status.completando && status.completando.length);
    temporizadorStatus = setTimeout(() => acompanharStatus(false), completando ? 15000 : 60000);
}

async function atualizarDados() {
    try {
        await Api.recarregar();
    } catch (erro) {
        return avisar(erro.message);
    }
    avisar("Atualizando os dados...");
    acompanharStatus(true);
}

/* ------------------------------------ Planta ------------------------------------ */
// A planta se escolhe num lugar só: o cabeçalho. Ele mostra a que vale na tela aberta (a do link, planta=, ou a
// escolhida no cabeçalho); trocar ali vale para todas as telas (até fechar a aba) e larga a do link.

function desenharPlantaCabecalho() {
    const area = document.getElementById("planta-cabecalho");
    if (area) area.innerHTML = htmlPlantaCabecalho(Planta.efetiva(lerRota().params.get("planta") || ""));
}

/** Troca a planta do cabeçalho. A tela aberta larga a do link (segue o cabeçalho) e é redesenhada. */
function mudarPlantaDoCabecalho(escolha) {
    Planta.definirDoCabecalho(escolha === "ambas" ? "" : escolha);
    const { caminho, params } = lerRota();
    if (params.has("planta")) {
        params.delete("planta");
        params.delete("pagina");
        history.replaceState(null, "", `#${caminho}${params.toString() ? `?${params}` : ""}`);
    }
    desenharPlantaCabecalho();
    contagensLateral = null;
    rotear({ manterScroll: true, silencioso: true });
}

/* -------------------------------- Barra lateral -------------------------------- */

/** Qual item da barra lateral corresponde à tela atual (para marcá-lo). */
function itemAtivoDaLateral() {
    const { caminho, params } = lerRota();
    const op = caminho.match(/^\/op\/([^/]+)/);
    if (op) return `op:${decodeURIComponent(op[1])}`;
    if (caminho === "/maquinas") return "maquinas";
    if (caminho === "/perdas" || caminho === "/perdas/etapas") return "perdas";
    if (caminho === "/setup") return "setup";
    if (caminho === "/paradas") return "paradas";
    if (caminho === "/performance" || caminho === "/performance/conta") return "performance";
    if (caminho === "/oee") return "oee";
    if (caminho === "/entregas" || caminho === "/entregas/sem-nf") return "entregas";
    if (caminho === "/atendimento") return "atendimento";
    if (caminho === "/tintas") return "tintas";
    if (caminho === "/turno") return "turno";
    if (caminho === "/resumo") return "resumo";
    if (caminho === "/rastreio") return "rastreio";
    if (caminho === "/comparar") return "comparar";
    if (caminho === "/configuracoes") return "configuracoes";
    if (caminho === "/ajuda") return "ajuda";
    if (caminho === "/manutencao") return "";
    if (caminho === "/") return "hub";
    if (caminho !== "/busca") return "inicio";
    const outrosFiltros = ["q", "planta", "maquina", "setor", "cliente", "faca", "material", "lote", "perda_min", "divergencia", "situacao", "periodo", "periodo_de", "periodo_ate"].some((k) => params.get(k));
    const statusUrl = params.get("status");
    if (statusUrl && !outrosFiltros) return `status:${statusUrl}`;
    if (!statusUrl && !outrosFiltros && params.get("ordem") === "perda_pct") return "perda";
    return "busca";
}

function desenharLateral() {
    const antes = posicaoDoItemAtivo();
    document.getElementById("lateral").innerHTML = htmlLateral({
        ativo: itemAtivoDaLateral(), contagens: contagensLateral, fixadas: Memoria.fixadas(),
    });
    deslizarItemAtivo(antes);   // o fundo do item ativo desliza do item antigo até o novo (movimento.js)
}

/**
 * Busca as contagens (kpis) uma vez, sem travar a tela; enquanto as bases carregam, tenta de novo depois.
 * São as da planta do cabeçalho (os atalhos da barra levam à lista de OPs, que segue o cabeçalho).
 */
async function carregarContagensLateral() {
    try {
        const dados = await Api.dashboard(Planta.doCabecalho());
        contagensLateral = dados.kpis;
        desenharLateral();
    } catch (erro) {
        // 401/403: a sessão acabou ou falta permissão; repetir só gastaria pedidos (e apagaria a tela de entrar).
        if (erro.status === 401 || erro.status === 403) return;
        setTimeout(() => {
            if (!contagensLateral && document.body.dataset.sessao === "dentro") carregarContagensLateral();
        }, 3000);
    }
}

/* Menu lateral no computador (≥ 1001 px): trilho de ícones que abre por cima com o mouse; o ☰ do cabeçalho o
   mantém aberto (a escolha fica guardada neste navegador). No celular, o ☰ abre a gaveta. */
const LARGURA_DO_TRILHO = window.matchMedia("(min-width: 1001px)");

function menuEmTrilho() {
    return LARGURA_DO_TRILHO.matches;
}

function fixarMenu(fixo, guardar = true) {
    document.documentElement.classList.toggle("menu-fixo", fixo);
    if (guardar) {
        try { localStorage.setItem("optracker.menu_fixo", fixo ? "1" : "0"); } catch (_) { /* sem armazenamento: só nesta tela */ }
    }
    estadoDoBotaoMenu();
}

/** O ☰ diz o que faz: no computador, manter aberto / recolher; no celular, abrir o menu. */
function estadoDoBotaoMenu() {
    const botao = document.querySelector('[data-acao="menu"]');
    if (!botao) return;
    if (menuEmTrilho()) {
        const fixo = document.documentElement.classList.contains("menu-fixo");
        botao.setAttribute("aria-expanded", String(fixo));
        botao.setAttribute("aria-label", fixo ? "Recolher o menu" : "Manter o menu aberto");
        botao.title = fixo ? "Recolher o menu" : "Manter o menu aberto";
    } else {
        botao.setAttribute("aria-expanded", String(document.body.classList.contains("menu-aberto")));
        botao.setAttribute("aria-label", "Abrir menu");
        botao.removeAttribute("title");
    }
}

try { fixarMenu(localStorage.getItem("optracker.menu_fixo") === "1", false); } catch (_) { estadoDoBotaoMenu(); }
LARGURA_DO_TRILHO.addEventListener("change", () => { fecharMenu(false); estadoDoBotaoMenu(); });

function abrirMenu() {
    document.body.classList.add("menu-aberto");
    document.querySelector('[data-acao="menu"]').setAttribute("aria-expanded", "true");
    document.querySelector(".lateral-item")?.focus();
}

function fecharMenu(devolverFoco = true) {
    if (!document.body.classList.contains("menu-aberto")) return;
    document.body.classList.remove("menu-aberto");
    const botaoMenu = document.querySelector('[data-acao="menu"]');
    botaoMenu.setAttribute("aria-expanded", "false");
    // Quem fechou o menu (Esc, fundo, botão) volta ao botão do menu, em vez de perder o foco.
    // Na troca de tela o rotear foca o conteúdo depois disto; no redimensionar, não se devolve.
    if (devolverFoco) botaoMenu.focus({ preventScroll: true });
}

document.addEventListener("keydown", (evento) => {
    if (evento.key === "Escape") { fecharMenu(); fecharFiltros(); fecharMenusAbertos(); }
});

// Clique num número de OP: ele ganha o nome "op-titulo" para virar o título da página da OP (rotear + comTransicao).
document.addEventListener("click", (evento) => {
    const link = evento.target.closest('a[href^="#/op/"]');
    if (!link || evento.ctrlKey || evento.metaKey || evento.shiftKey || evento.button) return;
    document.querySelectorAll('[style*="op-titulo"]').forEach((el) => { el.style.viewTransitionName = ""; });
    link.style.viewTransitionName = "op-titulo";
}, true);

/** Fecha os menus "⋯" / "Mais ações" (details.menu-visual) abertos, menos o que tiver `exceto`. */
function fecharMenusAbertos(exceto = null) {
    document.querySelectorAll(".menu-visual[open]").forEach((menu) => { if (!exceto || !menu.contains(exceto)) menu.removeAttribute("open"); });
}

// Menus fecham com clique fora deles ou ao escolher uma opção (o clique da opção roda antes, no app.js).
document.addEventListener("click", (evento) => {
    const escolheu = evento.target.closest(".menu-visual-itens a, .menu-visual-itens button");
    fecharMenusAbertos(escolheu ? null : evento.target);
});

// Tocar no fundo escurecido atrás da folha de filtros fecha a folha (o fundo é o ::before do formulário).
document.addEventListener("click", (evento) => {
    if (filtrosAbertos && evento.target.id === "painel-filtros") fecharFiltros();
});

/* ----------------------------- Balão das explicações "?" ----------------------------- */

// Um único balão preso ao <body> (position: fixed): nenhum cartão com overflow: hidden consegue
// cortá-lo, e ele é reposicionado para sempre caber na tela (abre embaixo se não houver espaço acima).
const balaoAjuda = document.getElementById("balao-ajuda");
const COM_BALAO = ".ajuda, [data-balao]";     // o "?" e marcas de desenho com o texto no aria-label (paletes da OP)

/** html (opcional, já escapado): balão empilhado (planta da fábrica); sem ele, o texto do aria-label. */
function mostrarBalao(alvo, html) {
    if (html) balaoAjuda.innerHTML = html;
    else balaoAjuda.textContent = alvo.getAttribute("aria-label");
    balaoAjuda.classList.toggle("balao-rico", !!html);
    balaoAjuda.style.left = "0px";
    balaoAjuda.style.top = "0px";
    balaoAjuda.hidden = false;
    const margem = 8;
    const icone = alvo.getBoundingClientRect();
    const balao = balaoAjuda.getBoundingClientRect();
    const esquerda = Math.max(margem, Math.min(icone.left + icone.width / 2 - balao.width / 2, window.innerWidth - balao.width - margem));
    const topo = icone.top - balao.height - margem >= margem ? icone.top - balao.height - margem : icone.bottom + margem;
    balaoAjuda.style.left = `${esquerda}px`;
    balaoAjuda.style.top = `${topo}px`;
}

function esconderBalao() {
    balaoAjuda.hidden = true;
}

document.addEventListener("mouseover", (evento) => {
    const ajuda = evento.target.closest?.(COM_BALAO);
    if (ajuda) mostrarBalao(ajuda);
});
document.addEventListener("mouseout", (evento) => {
    if (evento.target.closest?.(COM_BALAO) && !evento.relatedTarget?.closest?.(COM_BALAO)) esconderBalao();
});
document.addEventListener("focusin", (evento) => {
    if (evento.target.matches?.(COM_BALAO)) mostrarBalao(evento.target);
});
document.addEventListener("focusout", (evento) => {
    if (evento.target.matches?.(COM_BALAO)) esconderBalao();
});
window.addEventListener("scroll", esconderBalao, { passive: true });
window.addEventListener("hashchange", esconderBalao);

/* ------------------------- Telas de análise (início e Perdas) ------------------------- */

/** Parâmetros da tela de análise aberta a partir da URL (o que faltar fica no padrão). */
function paramsDoPainel(params) {
    const padrao = telaAnalise.padrao;
    const p = { ...padrao };
    // Link sem nenhum filtro comum (o menu, por exemplo) = os filtros da tela anterior; link com filtros vale sozinho.
    const guardados = FiltrosComuns.CAMPOS.some((c) => params.get(c)) ? {} : FiltrosComuns.daTela(padrao);
    Object.assign(p, guardados);
    Object.keys(padrao).forEach((chave) => { if (params.has(chave)) p[chave] = params.get(chave); });
    if (p.periodo_de || p.periodo_ate) p.periodo = p.periodo_de && p.periodo_de === p.periodo_ate ? "dia" : "livre";
    telaAnalise.ajustar(p);
    FiltrosComuns.guardar(p, padrao);
    if (Object.keys(guardados).length) history.replaceState(null, "", urlDoPainel(p));
    // I2 da evolução estratégica: a tela diz quando os filtros vieram da tela anterior (htmlPainelChips).
    filtrosHerdados = Object.keys(guardados).filter((c) => !["periodo", "periodo_de", "periodo_ate"].includes(c));
    return p;
}

/** Filtros comuns (sem o período) que a tela aberta trouxe da anterior; [] quando o link trouxe os seus. */
let filtrosHerdados = [];

/** URL da tela com só o que difere do padrão (link curto e compartilhável). */
function urlDoPainel(p) {
    const query = new URLSearchParams();
    Object.entries(p).forEach(([chave, valor]) => {
        if (valor !== telaAnalise.padrao[chave]) query.set(chave, valor);
    });
    if (periodoPorDatas(p)) query.delete("periodo");
    const texto = query.toString();
    return `${telaAnalise.rota}${texto ? `?${texto}` : ""}`;
}

/** Busca os dados da tela e redesenha só os visuais (os filtros continuam onde estão). */
/**
 * "Exportar para Excel" das telas de análise: cada visual da tela vira uma aba (os mesmos dados do "Ver como tabela",
 * já filtrados) e a primeira aba diz a tela, os filtros e o link. O .xlsx é montado no servidor
 * (POST /api/exportar.xlsx), que não recalcula nada.
 */
async function exportarTelaExcel(botao) {
    const visuais = [...document.querySelectorAll("#painel-visuais [data-visual-id]")];
    if (!visuais.length) {
        avisar("Espere a tela terminar de carregar.");
        return;
    }
    const semAjuda = (elemento) => {
        const copia = elemento.cloneNode(true);
        copia.querySelectorAll(".ajuda, .contagem-titulo, img").forEach((e) => e.remove());
        return copia.textContent.replace(/\s+/g, " ").trim();
    };
    const abas = visuais.map((v) => {
        const { cabecalho, linhas } = telaAnalise.dados(v.dataset.visualId);
        const titulo = v.querySelector(".visual-topo h3");
        return { nome: titulo ? semAjuda(titulo) : v.dataset.visualId, cabecalho, linhas };
    }).filter((a) => a.cabecalho.length);
    abas.push(...(telaAnalise.abasExtras ? telaAnalise.abasExtras() : []));
    const filtros = [];
    const periodo = document.querySelector("#painel-chips .painel-periodo");
    if (periodo) filtros.push(["Período", semAjuda(periodo)]);
    filtros.push(...filtrosAtivosDoPainel(painelParams));
    filtros.push(["Link da tela", location.href]);
    const nome = Object.keys(TELAS_ANALISE).find((k) => TELAS_ANALISE[k] === telaAnalise) || "optracker";
    await baixarExcel(botao, { titulo: document.title.split(" | ")[0], arquivo: nome, filtros, abas });
}

/** Texto de um título de cartão sem o "?" e os logos. */
function textoDoTitulo(elemento) {
    if (!elemento) return "";
    const copia = elemento.cloneNode(true);
    copia.querySelectorAll(".ajuda, .contagem-titulo, .th-controles, img, small").forEach((e) => e.remove());
    return copia.textContent.replace(/\s+/g, " ").trim();
}

/**
 * As tabelas de um pedaço da tela (Rastreabilidade, cartão de tintas da OP) viram abas do Excel: uma por tabela, com
 * todas as linhas (também as do "Mostrar todos"), menos as escondidas pelo filtro da coluna. Nome da aba = o
 * data-exportar-nome mais próximo ou o título do cartão. Célula numérica com data-valor vai como número; data-exportar
 * substitui o texto da célula. `extras` = abas já prontas (genealogia).
 */
function abasDasTabelas(raiz) {
    return [...raiz.querySelectorAll("table")].map((tabela) => {
        const nomeado = tabela.closest("[data-exportar-nome]");
        const cartao = tabela.closest(".cartao, section");
        const titulo = nomeado ? nomeado.dataset.exportarNome
            : cartao ? textoDoTitulo(cartao.querySelector(".cartao-titulo")) : "";
        const cabecalho = [...tabela.querySelectorAll("thead th")].map((th) => textoDoTitulo(th));
        const linhas = [...tabela.querySelectorAll("tbody tr")].filter((tr) => !tr.hidden && tr.cells.length === cabecalho.length)
            .map((tr) => [...tr.cells].map((td) => {
                if (td.dataset.exportar !== undefined) return td.dataset.exportar;
                if (td.classList.contains("numero") && td.dataset.valor !== undefined && td.dataset.valor !== "" && Number.isFinite(Number(td.dataset.valor))) {
                    return Number(td.dataset.valor);
                }
                return td.textContent.replace(/\s+/g, " ").trim();
            }));
        return { nome: titulo || "Tabela", cabecalho, linhas };
    }).filter((a) => a.cabecalho.length && a.linhas.length);
}

async function exportarTabelasExcel(botao, raiz, titulo, arquivo, filtros = [], extras = []) {
    const abas = [...extras.filter((a) => a.linhas.length), ...abasDasTabelas(raiz)];
    if (!abas.length) {
        avisar("Nada para exportar nesta tela.");
        return;
    }
    await baixarExcel(botao, { titulo, arquivo, filtros: [...filtros, ["Link da tela", location.href]], abas });
}

/** Manda o pedido ao servidor (/api/exportar.xlsx, ou a função que baixa) e baixa o arquivo; o botão mostra
 * "Gerando…" enquanto isso. */
async function baixarExcel(botao, pedido) {
    const conteudoBotao = botao.innerHTML;
    botao.disabled = true;
    botao.textContent = "Gerando…";
    // O botão mostra em qual tentativa está ("Gerando… tentativa 2 de 7"); o finally abaixo
    // restaura o botão quando a exportação termina, falha ou estoura o tempo-limite.
    const aoTentar = (n, total) => { botao.textContent = n > 1 ? `Gerando… tentativa ${n} de ${total}` : "Gerando…"; };
    try {
        const { blob, arquivo } = await (typeof pedido === "function" ? pedido(aoTentar) : Api.exportarExcel(pedido, aoTentar));
        const url = URL.createObjectURL(blob);
        const link = document.createElement("a");
        link.href = url;
        link.download = arquivo;
        document.body.appendChild(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(url), 2000);
    } catch (erro) {
        avisar(`Não foi possível exportar: ${erro.message}`);
    } finally {
        botao.disabled = false;
        botao.innerHTML = conteudoBotao;
    }
}

/* Seleção: o visual com uma marca selecionada ganha `.com-selecao` (o CSS esmaece as outras marcas) e a
   linha do período ganha "Seleção: Máquina (3) · Limpar", que tira só os campos escolhidos clicando nos visuais. */
const MARCAS_DO_PAINEL = "[data-painel-filtro], [data-painel-periodo], [data-painel-celula], [data-painel-par]";
function marcarSelecaoDosVisuais(area, jaSelecionados) {
    area.querySelectorAll("[data-visual-id]").forEach((v) => {
        if (![...v.querySelectorAll(MARCAS_DO_PAINEL)].some((m) => m.classList.contains("ativo"))) return;
        // O visual foi redesenhado: só o que acabou de ganhar seleção esmaece com a transição (o reflow faz ela rodar).
        if (!jaSelecionados.has(v.dataset.visualId)) void v.offsetWidth;
        v.classList.add("com-selecao");
    });
    // Só os campos da barra de filtros: os outros já aparecem como chip com × (htmlPainelChips), e não se repete.
    const naBarra = new Set([...(telaAnalise.campos || CAMPOS_PAINEL), ...(telaAnalise.camposMais || [])]);
    const campos = [...new Set([...area.querySelectorAll("[data-painel-filtro]")].map((m) => m.dataset.painelFiltro))]
        .filter((c) => naBarra.has(c) && FILTROS_MULTIPLOS[c] && listaDoFiltro(painelParams[c]).length);
    if (!campos.length) return "";
    const partes = campos.map((c) => `${escapar(FILTROS_MULTIPLOS[c].rotulo)} (${listaDoFiltro(painelParams[c]).length})`).join(" · ");
    return `<span class="painel-selecao"><span>Seleção: <b>${partes}</b></span>
        <button type="button" class="botao-link" data-limpar-selecao-painel="${campos.join(" ")}" title="Tirar a seleção feita nos gráficos">Limpar</button></span>`;
}

/** Na 1ª seleção da pessoa, uma vez só, ensina a somar. */
function dicaDaSelecao() {
    const chave = "optracker.dica_selecao";
    try {
        if (localStorage.getItem(chave)) return;
        localStorage.setItem(chave, "1");
    } catch { return; /* sem armazenamento: melhor não repetir a dica a cada clique */ }
    setTimeout(() => avisar("Clique em outra barra para somar à seleção"), 400);
}

async function carregarPainel() {
    const area = document.getElementById("painel-visuais");
    if (!area) return;
    const tela = telaAnalise;
    const meu = ++numeroPainel;
    area.classList.add("recarregando");
    const consulta = { ...painelParams, planta: Planta.efetiva(painelParams.planta) };
    if (periodoPorDatas(consulta)) delete consulta.periodo;
    try {
        const d = await tela.buscar(consulta);
        if (meu !== numeroPainel || tela !== telaAnalise || !document.getElementById("painel-visuais")) return;
        zerarTentativasCarregando("painel");
        // 1ª vez nesta tela: os visuais entram em cascata. Depois (só mudou um filtro), os indicadores contam do
        // número antigo até o novo (movimento.js).
        const numerosAntes = lembrarNumeros(area);
        const jaSelecionados = new Set([...area.querySelectorAll(".com-selecao")].map((v) => v.dataset.visualId));
        area.classList.toggle("primeira-vez", !area.dataset.desenhado);
        area.dataset.desenhado = "1";
        area.innerHTML = tela.visuais(d, painelParams);
        animarNumeros(area, numerosAntes);
        document.getElementById("painel-chips").innerHTML = htmlPainelChips(painelParams, d, tela.campos, tela.camposMais || [])
            + marcarSelecaoDosVisuais(area, jaSelecionados);
        periodoDesenhado = d.periodo || {};
        desenharFiltrosFixos();
        area.classList.remove("recarregando");
        animarBarras();
        if (tela.depois) tela.depois(area);   // o que a tela monta depois de estar na página (a galeria da tela Tintas)
    } catch (erro) {
        if (meu !== numeroPainel) return;
        if (erro.carregando && tentarDeNovoCarregando("painel", carregarPainel)) return;
        area.classList.remove("recarregando");
        area.innerHTML = htmlMensagem({ titulo: tela.erro, texto: erro.message, botao: "Limpar filtros", acao: "limpar-painel" });
    }
}

/** Muda parâmetros da tela, atualiza a URL (sem recarregar a tela) e os visuais. */
function mudarPainel(novos) {
    filtrosHerdados = [];   // a pessoa mexeu: os filtros agora são dela
    painelParams = { ...painelParams, ...novos };
    if (!periodoPorDatas(painelParams)) { painelParams.periodo_de = ""; painelParams.periodo_ate = ""; }
    FiltrosComuns.guardar(painelParams, telaAnalise.padrao);
    history.replaceState(null, "", urlDoPainel(painelParams));
    const filtrosForm = document.getElementById("painel-filtros");
    if (filtrosForm && obterFacetasCache()) {
        // A folha de filtros do celular continua aberta (e no mesmo ponto da rolagem) se estava aberta.
        const rolagem = filtrosForm.querySelector(".painel-filtros-mais")?.scrollTop || 0;
        filtrosForm.outerHTML = htmlFormFiltros(painelParams, opcoesDaTela(), telaAnalise.campos, filtrosAbertos, telaAnalise.camposMais || []);
        const botaoMais = document.querySelector("[data-acao='mais-filtros']");
        if (botaoMais) botaoMais.outerHTML = htmlBotaoMaisFiltros(painelParams, telaAnalise.camposMais || []);
        if (filtrosAbertos) {
            const folha = document.querySelector("#painel-filtros .painel-filtros-mais");
            folha.scrollTop = rolagem;
            prepararArrasteDaFolha(folha);
        }
    }
    desenharFiltrosFixos();
    carregarPainel();
}

function obterFacetasCache() {
    return facetasCache;
}

/* Folha de filtros (celular): o período fica na tela; o resto sobe numa folha, como no iOS. Fecha no "Pronto",
   tocando fora, com Esc ou arrastando a alça para baixo. Mudar um filtro não fecha (dá para mudar vários). */
let filtrosAbertos = false;

function abrirFiltros() {
    const form = document.getElementById("painel-filtros");
    if (!form || filtrosAbertos) return;
    filtrosAbertos = true;
    form.classList.add("aberto", "abrindo");
    form.classList.remove("fechando");
    form.querySelector("[data-acao='abrir-filtros']")?.setAttribute("aria-expanded", "true");
    document.body.classList.add("folha-aberta");
    const folha = form.querySelector(".painel-filtros-mais");
    prepararArrasteDaFolha(folha);
    folha.focus({ preventScroll: true });
    setTimeout(() => form.classList.remove("abrindo"), 600);
}

/** Fecha a folha; `naHora` = sem animação (trocar de tela). */
function fecharFiltros(naHora = false) {
    if (!filtrosAbertos) return;
    filtrosAbertos = false;
    document.body.classList.remove("folha-aberta");
    const form = document.getElementById("painel-filtros");
    if (!form) return;
    form.querySelector("[data-acao='abrir-filtros']")?.setAttribute("aria-expanded", "false");
    const terminar = () => {
        form.classList.remove("aberto", "abrindo", "fechando");
        const folha = form.querySelector(".painel-filtros-mais");
        if (folha) folha.style.transform = "";
    };
    if (naHora || menosMovimento() || !window.matchMedia("(max-width: 760px)").matches) { terminar(); return; }
    form.classList.add("fechando");
    setTimeout(terminar, 320);
}

function prepararArrasteDaFolha(folha) {
    if (folha) arrastarParaFechar(folha, folha.querySelector(".folha-topo"), () => fecharFiltros());
}

/* Filtros fixos: a cápsula no canto de cima (views_painel.js htmlFiltrosFixos) com os filtros que valem agora. Aparece
   quando a barra de filtros some por cima ao rolar e sai quando ela volta: com a barra à vista, nada se repete.
   Vale em toda tela com a barra (#painel-filtros + .painel-linha): as análises e a lista de OPs. */
const caixaFiltrosFixos = document.getElementById("filtros-fixos");
let filtrosFixosAberta = false;      // "+N": mostrando todos os filtros (volta a fechar ao trocar de tela)
let periodoDesenhado = null;         // datas do período da última resposta da tela (o título da cápsula)
let vigiaDosFiltros = null;          // IntersectionObserver da barra de filtros da tela aberta

/** O que a cápsula mostra na tela aberta, ou null se a tela não tem barra de filtros. */
function dadosDosFiltrosFixos() {
    if (!document.querySelector("#painel-filtros + .painel-linha")) return null;
    if (document.body.dataset.tela === "busca") return { periodo: null, itens: filtrosDaListaDeOps(filtros), remover: "data-remover-filtro-lista" };
    const datas = !periodoDesenhado ? "Período escolhido nos filtros"
        : periodoDesenhado.inicio ? `Período: ${faixaBr(periodoDesenhado.inicio, periodoDesenhado.fim)}` : "Período: todo o disponível";
    return {
        periodo: [nomeDoPeriodo(painelParams), datas],
        itens: filtrosDoPainel(painelParams).filter(([campo]) => campo !== "planta"),
        remover: "data-remover-filtro",
    };
}

function desenharFiltrosFixos() {
    const dados = dadosDosFiltrosFixos();
    if (!dados) {
        mostrarFiltrosFixos(false);
        return;
    }
    const limite = window.matchMedia("(max-width: 760px)").matches ? 1 : 3;
    caixaFiltrosFixos.innerHTML = htmlFiltrosFixos({ ...dados, aberta: filtrosFixosAberta, limite });
    caixaFiltrosFixos.classList.toggle("aberta", filtrosFixosAberta);
}

function mostrarFiltrosFixos(mostrar) {
    caixaFiltrosFixos.classList.toggle("visivel", mostrar);
}

/** Passa a vigiar a barra de filtros da tela nova. A margem de cima é o cabeçalho: a barra embaixo dele já não se vê. */
function vigiarFiltros() {
    if (vigiaDosFiltros) vigiaDosFiltros.disconnect();
    vigiaDosFiltros = null;
    const barra = document.querySelector("#painel-filtros + .painel-linha");
    if (!barra || !("IntersectionObserver" in window)) {
        mostrarFiltrosFixos(false);
        return;
    }
    // A cápsula fica logo abaixo do cabeçalho, medido aqui: a altura dele muda de tela para tela (no celular, a
    // pesquisa do cabeçalho some no Início e volta nas outras telas, numa segunda linha).
    const topo = Math.round(document.querySelector(".cabecalho").getBoundingClientRect().bottom);
    caixaFiltrosFixos.style.setProperty("--fim-do-cabecalho", `${topo}px`);
    vigiaDosFiltros = new IntersectionObserver(([registro]) => {
        mostrarFiltrosFixos(!registro.isIntersecting && registro.boundingClientRect.bottom <= topo + 1);
    }, { rootMargin: `-${topo}px 0px 0px 0px` });
    vigiaDosFiltros.observe(barra);
}

/** Troca de tela: a cápsula some na hora (e volta fechada e sem as datas da tela anterior). */
function pararFiltrosFixos() {
    if (vigiaDosFiltros) vigiaDosFiltros.disconnect();
    vigiaDosFiltros = null;
    filtrosFixosAberta = false;
    periodoDesenhado = null;
    mostrarFiltrosFixos(false);
}

/** Clique no título da cápsula: no computador, volta até a barra de filtros; no celular, abre a folha de filtros. */
function irAosFiltros() {
    if (window.matchMedia("(max-width: 760px)").matches) {
        abrirFiltros();
        return;
    }
    document.getElementById("painel-filtros")?.scrollIntoView({ behavior: menosMovimento() ? "auto" : "smooth", block: "start" });
}

/** Opções dos segmentadores da tela aberta (Perdas: motivos, turnos e operadores; Setup: tipos, turnos e operadores). */
function opcoesDaTela() {
    if (telaAnalise === TELAS_ANALISE.perdas) return { ...(facetasCache || {}), ...(opcoesPerdasCache || {}) };
    if (telaAnalise === TELAS_ANALISE.setup) return { ...(facetasCache || {}), ...(opcoesSetupCache || {}) };
    if (telaAnalise === TELAS_ANALISE.perdas_etapas) return { ...(facetasCache || {}), ...(opcoesPerdasEtapasCache || {}) };
    if (telaAnalise === TELAS_ANALISE.paradas) return { ...(facetasCache || {}), ...(opcoesParadasCache || {}) };
    if (telaAnalise === TELAS_ANALISE.atendimento) return { ...(facetasCache || {}), ...(opcoesAtendimentoCache || {}) };
    if (telaAnalise === TELAS_ANALISE.tintas) return { ...(facetasCache || {}), ...(opcoesTintasCache || {}) };
    if (telaAnalise === TELAS_ANALISE.performance) return { ...(facetasCache || {}), ...(opcoesPerformanceCache || {}) };
    if (telaAnalise === TELAS_ANALISE.inicio) return { ...(facetasCache || {}), ...(opcoesInicioCache || {}) };
    return facetasCache || {};
}

/**
 * Cliques do painel (filtro cruzado, perguntas, menus). Devolve true se tratou o clique.
 * "somar" (Ctrl+clique) junta o valor aos que já estão no filtro.
 */
function cliqueNoPainel(alvo, somar = false) {
    const filtro = alvo.closest("[data-painel-filtro]");
    if (filtro) {
        const campo = filtro.dataset.painelFiltro;
        const valor = filtro.dataset.valor;
        if (FILTROS_MULTIPLOS[campo]) {
            if (!listaDoFiltro(painelParams[campo]).length) dicaDaSelecao();
            mudarPainel({ [campo]: alternarNoFiltro(painelParams[campo], valor, somar) });
        }
        else mudarPainel({ [campo]: painelParams[campo] === valor ? "" : valor });
        return true;
    }
    const limparSelecao = alvo.closest("[data-limpar-selecao-painel]");
    if (limparSelecao) {
        mudarPainel(Object.fromEntries(limparSelecao.dataset.limparSelecaoPainel.split(" ").map((c) => [c, ""])));
        return true;
    }
    // Célula de mapa de calor: filtra os dois campos (máquina × faca no início; motivo × outro na tela Perdas).
    const celula = alvo.closest("[data-painel-celula], [data-painel-par]");
    if (celula) {
        const c = celula.dataset;
        const [a, va, b, vb] = c.painelPar !== undefined ? [c.campoA, c.valorA, c.campoB, c.valorB] : ["maquina", c.maquina, "faca", c.faca];
        if (somar) {
            const junta = (texto, v) => (filtroTem(texto, v) ? texto : listaDoFiltro(texto).concat(v).join("|"));
            mudarPainel({ [a]: junta(painelParams[a], va), [b]: junta(painelParams[b], vb) });
        } else {
            const mesma = painelParams[a] === va && painelParams[b] === vb;
            mudarPainel(mesma ? { [a]: "", [b]: "" } : { [a]: va, [b]: vb });
        }
        return true;
    }
    // Tela Perdas, "Motivos na análise": Todos/Nenhum e Aplicar (desmarcados vão para motivo_excluir).
    const marcar = alvo.closest("[data-motivos-marcar]");
    if (marcar) {
        marcar.closest(".seletor-motivos").querySelectorAll(".seletor-motivos-lista label:not([hidden]) input")
            .forEach((c) => { c.checked = marcar.dataset.motivosMarcar === "1"; });
        return true;
    }
    if (alvo.closest("[data-motivos-aplicar]")) {
        const seletor = alvo.closest(".seletor-motivos");
        const { campo = "motivo", excluir = "motivo_excluir", singular = "motivo" } = seletor.dataset;
        const caixas = [...seletor.querySelectorAll(".seletor-motivos-lista input")];
        if (!caixas.some((c) => c.checked)) { avisar(`Marque pelo menos um ${singular}`); return true; }
        mudarPainel({ [campo]: "", [excluir]: caixas.filter((c) => !c.checked).map((c) => c.value).join("|") });
        return true;
    }
    // Coluna da tendência: mostra só aquele dia/semana/mês (clicar de novo volta ao período padrão).
    const periodo = alvo.closest("[data-painel-periodo]");
    if (periodo) {
        const { de, ate } = periodo.dataset;
        const mesmo = periodoPorDatas(painelParams) && painelParams.periodo_de === de && painelParams.periodo_ate === ate;
        mudarPainel(mesmo ? { periodo: telaAnalise.padrao.periodo } : { periodo: de === ate ? "dia" : "livre", periodo_de: de, periodo_ate: ate });
        return true;
    }
    const removerValor = alvo.closest("[data-remover-valor]");
    if (removerValor) {
        const campo = removerValor.dataset.removerValor;
        mudarPainel({ [campo]: listaDoFiltro(painelParams[campo]).filter((v) => v !== removerValor.dataset.valor).join("|") });
        setTimeout(() => document.querySelector(`[data-painel-multi="${campo}"]`)?.focus(), 30);
        return true;
    }
    const parametro = alvo.closest("button[data-painel-param]");
    if (parametro) {
        mudarPainel({ [parametro.dataset.painelParam]: parametro.dataset.valor });
        return true;
    }
    const pergunta = alvo.closest("[data-pergunta]");
    if (pergunta) {
        mudarPainel(JSON.parse(pergunta.dataset.pergunta));
        if (pergunta.dataset.foco && !painelParams[pergunta.dataset.foco]) {
            setTimeout(() => document.querySelector(`[data-painel-multi="${pergunta.dataset.foco}"]`)?.focus(), 50);
            avisar("Escolha a faca nos filtros acima");
        }
        return true;
    }
    const remover = alvo.closest("[data-remover-filtro]");
    if (remover) {
        mudarPainel({ [remover.dataset.removerFiltro]: "" });
        return true;
    }
    const acaoVisual = alvo.closest("[data-visual-acao]");
    if (acaoVisual) {
        const id = acaoVisual.dataset.visual;
        const cartao = acaoVisual.closest(".visual");
        acaoVisual.closest("details")?.removeAttribute("open");
        if (acaoVisual.dataset.visualAcao === "csv") {
            // Um visual só, em .xlsx.
            const { arquivo, cabecalho, linhas } = telaAnalise.dados(id);
            const nome = textoDoTitulo(cartao.querySelector(".visual-topo h3")) || id;
            const filtros = [...filtrosAtivosDoPainel(painelParams), ["Link da tela", location.href]];
            baixarExcel(acaoVisual, { titulo: nome, arquivo: arquivo || id, filtros, abas: [{ nome, cabecalho, linhas }] });
        } else if (acaoVisual.dataset.visualAcao === "tabela") {
            // A tabela é montada na hora (e solta ao voltar ao gráfico): ninguém paga por ela sem pedir.
            const area = cartao.querySelector(".visual-tabela");
            if (cartao.classList.contains("como-tabela")) {
                area.innerHTML = "";
            } else {
                const { cabecalho, linhas } = telaAnalise.dados(id);
                area.innerHTML = grafTabela(cabecalho, linhas, `visual-${id}`);
            }
            cartao.classList.toggle("como-tabela");
        } else {
            cartao.classList.toggle("ampliado");
            document.body.classList.toggle("visual-ampliado", cartao.classList.contains("ampliado"));
        }
        return true;
    }
    if (alvo.closest("[data-sem-acao]")) return true;
    return false;
}

// Segmentadores (selects e campos) e selects da frase do ranking.
/** Redesenha a lista de registros da OP aberta (filtros, entregas que chegaram, "Mostrar mais"). */
function desenharRegistros() {
    const area = document.getElementById("op-registros");
    if (area && opAtual) area.innerHTML = htmlRegistrosOP(opAtual, entregasAtual, registrosEstado);
}

/** Entregas (CPA) da OP aberta: lidas na carga (com o Tráfego), pedidas depois da página (não atrasam a abertura). */
async function carregarEntregas(op) {
    let entregas;
    try {
        entregas = await Api.entregasDaOp(op.numero);
    } catch (erro) {
        entregas = { disponivel: true, erro: erro.message, lancamentos: [], por_dia: [], total: null };
    }
    if (!opAtual || opAtual.numero !== op.numero) return;    // a pessoa já saiu desta OP
    entregasAtual = entregas;
    desenharRegistros();
    const paletes = document.getElementById("op-paletes");
    if (paletes) paletes.innerHTML = htmlPaletesOP(opAtual, entregas);
}

document.addEventListener("change", (evento) => {
    const alvo = evento.target;
    if (alvo.matches("[data-planta-global-select]")) return mudarPlantaDoCabecalho(alvo.value);
    if (alvo.matches("[data-registro-maquina]") && opAtual) {
        registrosEstado = { ...registrosEstado, maquina: alvo.value, limite: REGISTROS_POR_VEZ };
        desenharRegistros();
        return;
    }
    if (alvo.matches("[data-painel-multi]")) {
        // Escolher na lista, Enter ou colar: soma ao que já está no filtro.
        const campo = alvo.dataset.painelMulti;
        const novos = resolverValores(campo, alvo.value, opcoesDaTela());
        alvo.value = "";
        if (!novos.length) return;
        mudarPainel({ [campo]: listaDoFiltro(painelParams[campo]).concat(novos).filter((v, i, a) => a.indexOf(v) === i).join("|") });
        setTimeout(() => document.querySelector(`[data-painel-multi="${campo}"]`)?.focus(), 30);
    } else if (alvo.matches("[data-painel-campo]")) {
        const campo = alvo.dataset.painelCampo;
        // Data ainda sendo digitada (ano 0002, 0020...): espera ela ficar completa. Apagar o campo vale.
        if (alvo.type === "date" && alvo.value && !dataDigitadaCompleta(alvo.value)) return;
        const novos = { [campo]: alvo.value.trim() };
        if (campo === "periodo" && alvo.value === "livre") {
            novos.periodo_de = painelParams.periodo_de || "";
            novos.periodo_ate = painelParams.periodo_ate || "";
        } else if (campo === "periodo" && alvo.value === "dia") {
            // Um dia só = De e Até iguais. Começa no dia que já estava escolhido ou em ontem.
            const dia = painelParams.periodo_ate || painelParams.periodo_de || dataIsoLocal(1);
            novos.periodo_de = dia;
            novos.periodo_ate = dia;
        }
        mudarPainel(novos);
    } else if (alvo.matches("[data-painel-dia]")) {
        if (dataDigitadaCompleta(alvo.value)) mudarPainel({ periodo: "dia", periodo_de: alvo.value, periodo_ate: alvo.value });
    } else if (alvo.matches("select[data-painel-param]")) {
        mudarPainel({ [alvo.dataset.painelParam]: alvo.value });
    } else if (alvo.matches("[data-comparar-op]")) {
        marcarParaComparar(alvo);
    }
});

// Escolher uma opção da lista (datalist) com o mouse: o Chrome só manda "change" quando o campo perde o
// foco, então o filtro parecia não funcionar. A escolha chega como "insertReplacementText" (ou sem tipo).
document.addEventListener("input", (evento) => {
    const alvo = evento.target;
    if (!alvo.matches || !alvo.matches("[data-painel-multi]") || !alvo.list) return;
    if (evento.inputType && evento.inputType !== "insertReplacementText") return;
    if (![...alvo.list.options].some((o) => o.value === alvo.value)) return;
    alvo.dispatchEvent(new Event("change", { bubbles: true }));
});

// Busca dentro do seletor de motivos da tela Perdas.
document.addEventListener("input", (evento) => {
    if (!evento.target.matches("[data-motivos-busca]")) return;
    const termo = evento.target.value.trim().toLowerCase();
    evento.target.closest(".seletor-motivos").querySelectorAll(".seletor-motivos-lista label")
        .forEach((l) => { l.hidden = Boolean(termo) && !l.dataset.texto.includes(termo); });
});

// Colar uma coluna do Excel num filtro múltiplo: o campo de uma linha engoliria as quebras de linha
// ("309273\n309274" viraria "309273309274"), então os valores são separados aqui.
document.addEventListener("paste", (evento) => {
    const alvo = evento.target;
    if (!alvo.matches || !alvo.matches("[data-painel-multi]")) return;
    const texto = evento.clipboardData?.getData("text") || "";
    if (!/[\r\n\t]/.test(texto)) return;
    evento.preventDefault();
    alvo.value = texto.replace(/[\r\n\t]+/g, ";");
    alvo.dispatchEvent(new Event("change", { bubbles: true }));
});

// Elementos de gráfico (SVG, células, cartões) com role="button": Enter e Espaço também clicam.
document.addEventListener("keydown", (evento) => {
    const alvo = evento.target;
    if ((evento.key === "Enter" || evento.key === " ") && alvo.matches('[role="button"]:not(button):not(a)')) {
        evento.preventDefault();
        alvo.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    }
    if (evento.key === "Escape" && document.body.classList.contains("visual-ampliado")) {
        document.querySelector(".visual.ampliado")?.classList.remove("ampliado");
        document.body.classList.remove("visual-ampliado");
    }
});

/* ---------------------------------- Comparar ---------------------------------- */

/** Busca a comparação (ou devolve null se ainda faltam itens, ou {erro} se a API recusar). */
async function compararItens(tipo, itens, planta = "") {
    if (itens.length < 2) return null;
    try {
        return await Api.comparar(tipo, itens, planta);
    } catch (erro) {
        if (erro.carregando) throw erro;
        return { erro: erro.message };
    }
}

function enviarCompmatrizo() {
    const tipo = document.querySelector("[data-comparar-tipo].ativo")?.dataset.compararTipo || "op";
    const digitados = [0, 1, 2].map((i) => document.getElementById(`cmp-${i}`)?.value.trim()).filter(Boolean);
    if (digitados.length < 2) return avisar("Preencha pelo menos dois itens");
    // Máquina, faca e cliente: um pedaço do nome ("kba 10") acha o nome inteiro, como nos filtros.
    const itens = [];
    for (const texto of digitados) {
        const achados = tipo === "op" ? [texto] : resolverValores(tipo, texto, facetasCache || {});
        if (!achados.length) return;                       // resolverValores já avisou
        if (achados.length > 1) {
            return avisar(`"${texto}" combina com ${achados.slice(0, 3).join(", ")}${achados.length > 3 ? "..." : ""}: escolha um na lista`);
        }
        itens.push(achados[0]);
    }
    navegar(`/comparar?tipo=${tipo}&itens=${itens.map(encodeURIComponent).join(",")}${parametroPlantaDaTela()}`);
}

/** "&planta=..." da tela aberta (a escolha própria dela), para não perdê-la ao refazer o link. */
function parametroPlantaDaTela() {
    const planta = lerRota().params.get("planta");
    return planta ? `&planta=${encodeURIComponent(planta)}` : "";
}

function cliqueNoComparar(alvo) {
    const tipo = alvo.closest("[data-comparar-tipo]");
    if (tipo) {
        navegar(`/comparar?tipo=${tipo.dataset.compararTipo}${parametroPlantaDaTela()}`);
        return true;
    }
    return false;
}

// Enter num campo do formulário de comparação = Comparar.
document.addEventListener("keydown", (evento) => {
    if (evento.key === "Enter" && evento.target.closest?.("#form-comparar") && evento.target.matches("input")) {
        evento.preventDefault();
        enviarCompmatrizo();
    }
});

/** Marca/desmarca uma OP da lista para comparar (no máximo 3). */
function marcarParaComparar(caixa) {
    const numero = caixa.dataset.compararOp;
    if (caixa.checked) {
        if (selecaoComparar.size >= 3) {
            caixa.checked = false;
            return avisar("Dá para comparar no máximo 3 OPs");
        }
        selecaoComparar.add(numero);
    } else {
        selecaoComparar.delete(numero);
    }
    caixa.closest("tr")?.classList.toggle("selecionada", caixa.checked);
    desenharBarraComparar();
}

/** Barra fixa no rodapé da lista: "2 OPs selecionadas · Comparar". */
function desenharBarraComparar() {
    let barra = document.getElementById("barra-comparar");
    if (!selecaoComparar.size || lerRota().caminho !== "/busca") { barra?.remove(); return; }
    if (!barra) {
        barra = document.createElement("div");
        barra.id = "barra-comparar";
        barra.className = "barra-comparar";
        barra.setAttribute("role", "region");
        barra.setAttribute("aria-label", "OPs selecionadas para comparar");
        document.body.appendChild(barra);
    }
    const n = selecaoComparar.size;
    barra.innerHTML = `<span><b>${n}</b> ${n === 1 ? "OP selecionada" : "OPs selecionadas"}: ${[...selecaoComparar].map(escapar).join(", ")}</span>
        <button type="button" class="botao botao-pequeno" data-acao="comparar-selecionadas" ${n < 2 ? "disabled title=\"Selecione pelo menos 2\"" : ""}>${ICONES.comparar} Comparar</button>
        <button type="button" class="botao-link" data-acao="limpar-selecao">Limpar</button>`;
}
window.addEventListener("hashchange", () => { if (lerRota().caminho !== "/busca") document.getElementById("barra-comparar")?.remove(); });

/* ------------------------------ Aplicativo (PWA) ------------------------------ */
// O service worker (sw.js) guarda a "casca" do sistema para abrir rápido e mesmo sem rede.
// Os dados (/api) nunca ficam guardados: vêm sempre do servidor.

let pedidoDeInstalacao = null;   // evento do navegador que abre a janela "Instalar OPTracker"

if ("serviceWorker" in navigator && window.isSecureContext) {
    navigator.serviceWorker.register("/sw.js").catch(() => { /* sem PWA: o sistema funciona igual */ });
}
window.addEventListener("beforeinstallprompt", (evento) => { pedidoDeInstalacao = evento; });
window.addEventListener("appinstalled", () => {
    pedidoDeInstalacao = null;
    avisar("OPTracker instalado");
    desenharLateral();
});

async function instalarAplicativo() {
    const dialogo = document.getElementById("dialogo-instalar");
    if (pedidoDeInstalacao) {
        if (dialogo.open) dialogo.close();
        pedidoDeInstalacao.prompt();
        const { outcome } = await pedidoDeInstalacao.userChoice;
        if (outcome === "accepted") pedidoDeInstalacao = null;
        return;
    }
    // Sem o botão do navegador (iPhone, http na rede, já instalado...): explica o caminho manual.
    dialogo.innerHTML = htmlComoInstalar();
    if (!dialogo.open) dialogo.showModal();
}

/** Área técnica aberta: redesenha o "Desempenho do servidor" a cada 5 s (para quando a pessoa sai da tela). */
let temporizadorDesempenho = null;
function acompanharDesempenho() {
    clearInterval(temporizadorDesempenho);
    temporizadorDesempenho = setInterval(async () => {
        const area = document.getElementById("desempenho-servidor");
        if (!area || document.hidden) {
            if (!area) clearInterval(temporizadorDesempenho);
            return;
        }
        try {
            area.innerHTML = htmlDesempenhoServidor(await Api.diagnosticoDesempenho());
        } catch { /* a próxima volta tenta de novo */ }
    }, 5000);
}

/* ------------------------------------ Sessão ------------------------------------ */
// Quem está usando é decidido pelo servidor (cookie de sessão). body[data-sessao] (login.css):
//   verificando / fora = só a tela de entrada · anonimo = só o Agora na fábrica · dentro = o sistema inteiro.

let Sessao = { logado: false, usuario: null, exige_login: false, primeiro_acesso: false, modo_demo: false,
    usuarios_demo: [], cadastro_conferido: false };
let rotaPedida = "";             // a rota que a pessoa queria quando o sistema pediu para entrar
let perdendoSessao = false;
let pedidosAguardando = 0;       // pedidos de acesso esperando (só quem tem `usuarios` vê; a contagem do item Configurações)

/** Busca quantos pedidos de acesso aguardam (só para quem administra os usuários). */
async function carregarContagemDePedidos() {
    if (!Sessao.exige_login || !pode("usuarios") || aguardandoAprovacao()) { pedidosAguardando = 0; return; }
    try {
        pedidosAguardando = (await Api.pedidos()).pedidos.length;
        desenharLateral();
    } catch { /* a contagem é só um aviso: sem ela o menu continua certo */ }
}

/**
 * O que a tela esconde do cargo, por classes no body (css/login.css): pesquisa do cabeçalho (ver_ops), botões de
 * exportar (exportar) e de atualizar (atualizar). Esconder é conforto; o servidor confere em toda chamada.
 */
function aplicarPermissoesNaTela() {
    const corpo = document.body.classList;
    corpo.toggle("sem-pesquisa", !pode("ver_ops"));
    corpo.toggle("sem-exportar", !pode("exportar"));
    corpo.toggle("sem-atualizar", !pode("atualizar"));
}

/** Se a pessoa pode fazer isto. Com o login desligado (`exige_login` falso), pode tudo. O servidor confere de novo. */
function pode(permissao) {
    if (!Sessao.exige_login) return true;
    return Boolean(Sessao.usuario?.permissoes?.includes(permissao));
}

function aguardandoAprovacao() {
    return Boolean(Sessao.exige_login && Sessao.logado && Sessao.usuario?.situacao === "aguardando");
}

/** Mostra uma das telas de entrada no lugar do sistema. */
function mostrarTelaDeEntrada(html) {
    document.body.dataset.sessao = "fora";
    clearTimeout(temporizadorStatus);
    pararTurno();
    document.getElementById("faixa-sessao").hidden = true;
    for (const id of ["dialogo-conta", "dialogo-arte", "dialogo-instalar", "dialogo-apontamentos"]) {
        const dialogo = document.getElementById(id);
        if (dialogo?.open) dialogo.close();
    }
    const tela = document.getElementById("tela-login");
    tela.innerHTML = html;
    tela.hidden = false;
    tela.querySelector("input")?.focus();
}

/** Deixa o cabeçalho e as faixas no modo certo: "dentro" ou "anonimo" (só o Agora na fábrica). */
function prepararModoDaSessao(modo) {
    document.body.dataset.sessao = modo;
    aplicarPermissoesNaTela();
    const tela = document.getElementById("tela-login");
    tela.hidden = true;
    tela.innerHTML = "";
    const faixa = document.getElementById("faixa-sessao");
    faixa.innerHTML = aguardandoAprovacao() ? htmlAguardandoAprovacao(Sessao.usuario) : "";
    faixa.hidden = !aguardandoAprovacao();
    document.getElementById("botao-entrar").hidden = Sessao.logado || !Sessao.exige_login;
    const chip = document.getElementById("chip-usuario");
    chip.hidden = !Sessao.exige_login;
    if (Sessao.usuario) {
        chip.querySelector("span").textContent = Sessao.usuario.nome;
        chip.title = `${Sessao.usuario.nome}: minha conta e sair`;
    }
    medirCabecalho();
}

/**
 * Chamada no começo de toda navegação. Devolve true quando a rota não pode abrir e outra tela tomou o lugar:
 * senha provisória = só a troca; sem entrar = só o Agora na fábrica (o resto pede a entrada e volta depois);
 * aguardando aprovação = só o Agora na fábrica.
 */
function guardaDaSessao(tipo) {
    if (!Sessao.exige_login) {
        if (document.body.dataset.sessao !== "dentro") prepararModoDaSessao("dentro");
        return false;
    }
    if (Sessao.logado && Sessao.usuario.trocar_senha) {
        mostrarTelaDeEntrada(htmlTrocarSenhaObrigatoria());
        return true;
    }
    if (!Sessao.logado) {
        if (tipo === "turno") {
            if (document.body.dataset.sessao !== "anonimo") prepararModoDaSessao("anonimo");
            return false;
        }
        rotaPedida = location.hash;
        mostrarTelaDeEntrada(htmlEntrar(Sessao));
        return true;
    }
    if (aguardandoAprovacao()) {
        if (tipo !== "turno") {
            history.replaceState(null, "", "#/turno");
            rotear();
            return true;
        }
        if (document.body.dataset.sessao !== "anonimo") prepararModoDaSessao("anonimo");
    } else if (document.body.dataset.sessao !== "dentro") {
        prepararModoDaSessao("dentro");
    }
    return false;
}

/** A sessão já é conhecida: desenha o que a pessoa pode ver (o rotear decide entre sistema, Agora na fábrica e entrada). */
function abrirSistema(sessao) {
    Sessao = sessao;
    facetasCache = null;
    contagensLateral = null;
    esquecerOpcoesDasTelas();
    aplicarPermissoesNaTela();
    pedidosAguardando = 0;
    const h = location.hash;
    if (!h || h === "#" || h === "#/") {
        // Quem não pode entrar (ou o cargo sem Início) abre na primeira tela que existe para ele.
        if (Sessao.exige_login && !Sessao.logado) history.replaceState(null, "", "#/turno");
        else if (Sessao.logado && !aguardandoAprovacao() && !podeVerTela("inicio")) {
            history.replaceState(null, "", TELAS_DO_MENU[primeiraTelaPermitida()].href);
        }
    }
    carregarContagemDePedidos();
    desenharPlantaCabecalho();
    medirCabecalho();
    desenharLateral();
    rotear();
    acompanharStatus();
}

/** Depois de entrar: volta para a rota pedida (ou o Início) e abre o sistema. */
function entrouNoSistema(sessao) {
    history.replaceState(null, "", rotaPedida || "#/");
    rotaPedida = "";
    abrirSistema(sessao);
    if (sessao.usuario && !sessao.usuario.trocar_senha) {
        avisar(sessao.usuario.situacao === "aguardando" ? "Pedido enviado. O administrador vai analisar." : `Olá, ${sessao.usuario.nome}!`);
    }
}

async function iniciarSessao() {
    try {
        const sessao = await Api.sessao();
        if (sessao.erro && sessao.exige_login && !sessao.logado) {
            Sessao = sessao;
            return mostrarTelaDeEntrada(htmlEntrar(sessao, sessao.erro));
        }
        abrirSistema(sessao);
    } catch (erro) {
        document.body.dataset.sessao = "fora";
        const tela = document.getElementById("tela-login");
        tela.hidden = false;
        const motivo = erro.status ? escapar(erro.message) : "Sem conexão com o servidor";
        tela.innerHTML = `<div class="cartao cartao-login"><h1>${motivo}</h1><p class="texto-suave">Tentando de novo...</p></div>`;
        setTimeout(iniciarSessao, 3000);
    }
}

// Qualquer chamada que receba 401 (sessão expirada, conta desativada) volta para a tela de entrar,
// lembrando a rota; 403 com troca de senha leva à troca; 403 sem permissão só avisa.
aoPerderSessao = () => {
    if (perdendoSessao) return;
    perdendoSessao = true;
    Api.sessao().then((sessao) => {
        if (sessao.logado || !sessao.exige_login) return;   // a sessão está valida: o 401 foi de outra coisa
        Sessao = sessao;
        if (lerRota().caminho === "/turno") {
            prepararModoDaSessao("anonimo");
            acompanharStatus();
            return rotear();
        }
        rotaPedida = location.hash;
        mostrarTelaDeEntrada(htmlEntrar(sessao, "Sua sessão terminou. Entre novamente."));
    }).catch(iniciarSessao).finally(() => { perdendoSessao = false; });
};
aoExigirTrocaDeSenha = () => {
    if (document.body.dataset.sessao === "fora") return;
    Api.sessao().then((sessao) => {
        Sessao = sessao;
        mostrarTelaDeEntrada(htmlTrocarSenhaObrigatoria());
    }).catch(() => {});
};
aoFaltarPermissao = (mensagem) => avisar(mensagem);

function irParaEntrar() {
    rotaPedida = "";
    mostrarTelaDeEntrada(htmlEntrar(Sessao));
}

function abrirMinhaConta() {
    const dialogo = document.getElementById("dialogo-conta");
    dialogo.innerHTML = htmlDialogoConta(Sessao);
    dialogo.showModal();
}

/** Sair: volta para o Agora na fábrica sem entrar (a única tela aberta). */
async function sairDaConta() {
    try {
        const sessao = await Api.sair();
        const dialogo = document.getElementById("dialogo-conta");
        if (dialogo.open) dialogo.close();
        rotaPedida = "";
        history.replaceState(null, "", "#/turno");
        abrirSistema(sessao);
    } catch (erro) {
        avisar(erro.message);
    }
}

/** Mostra o erro dentro do formulário, ou no aviso rápido se ele não tem a área de erro. */
function erroNoFormulario(form, mensagem) {
    const area = form.querySelector("#login-erro");
    if (!area) return avisar(mensagem);
    area.textContent = mensagem;
    area.hidden = false;
}

function confirmarSenhas(a, b) {
    if (a !== b) throw new Error("As duas senhas não são iguais.");
}

const ENVIO_FORMULARIOS = {
    async "form-login"(form, v) {
        const sessao = await Api.entrar(v.login, v.senha, v.manter === "on");
        setTimeout(() => entrouNoSistema(sessao));   // fora do try do envio: um erro ao desenhar não vira "login falhou"
    },
    async "form-pedir-acesso"(form, v) {
        confirmarSenhas(v.senha, v.confirmar);
        const sessao = await Api.pedirAcesso(v.login, v.senha);
        setTimeout(() => entrouNoSistema(sessao));   // fora do try do envio: um erro ao desenhar não vira erro do formulário
    },
    async "form-primeiro-acesso"(form, v) {
        confirmarSenhas(v.senha, v.confirmar);
        const sessao = await Api.primeiroAcesso({ login: v.login, nome: v.nome, senha: v.senha });
        setTimeout(() => entrouNoSistema(sessao));
    },
    async "form-senha-obrigatoria"(form, v) {
        confirmarSenhas(v.nova, v.confirmar);
        await Api.trocarMinhaSenha(v.atual, v.nova);
        const sessao = await Api.sessao();
        setTimeout(() => entrouNoSistema(sessao));
    },
    async "form-minha-senha"(form, v) {
        confirmarSenhas(v.nova, v.confirmar);
        await Api.trocarMinhaSenha(v.atual, v.nova);
        document.getElementById("dialogo-conta").close();
        avisar("Senha alterada.");
    },
};

document.addEventListener("submit", async (evento) => {
    const enviar = ENVIO_FORMULARIOS[evento.target.id];
    if (!enviar) return;
    evento.preventDefault();
    const form = evento.target;
    const botao = form.querySelector('[type="submit"]');
    botao.disabled = true;
    try {
        await enviar(form, Object.fromEntries(new FormData(form)));
    } catch (erro) {
        erroNoFormulario(form, erro.message);
    } finally {
        botao.disabled = false;
    }
});

// Pedir acesso: ao sair do campo do usuário, mostra o nome do cadastro do Apontamentos ("Você é Fulano?").
let pedidoDeNome = 0;
document.addEventListener("change", async (evento) => {
    const campo = evento.target;
    if (!campo.matches("#form-pedir-acesso input[name=login]")) return;
    const area = document.getElementById("pedir-nome");
    const login = campo.value.trim();
    const minha = ++pedidoDeNome;
    if (!login) { area.hidden = true; return; }
    let nome = null;
    try {
        nome = (await Api.nomeDoLogin(login)).nome;
    } catch { /* sem resposta: vale o aviso de que o administrador confere */ }
    if (minha !== pedidoDeNome) return;
    area.innerHTML = htmlNomeDoPedido(nome);
    area.hidden = false;
});

/* ---------------------------------- Início ---------------------------------- */

document.getElementById("busca-cabecalho").innerHTML = htmlCampoBusca({ idLista: "lista-busca-cabecalho" });
aplicarTema(temaInicial());
// Sinal de vida: permite ao launcher fechar o servidor sozinho se a janela sumir (modo de reserva). Só serve ao
// modo aplicativo, que roda nesta mesma máquina: quem abre pela rede não manda nada (com a fábrica inteira
// aberta, seriam milhares de pedidos por hora à toa).
if (["127.0.0.1", "localhost", "[::1]"].includes(location.hostname)) {
    Api.ping();
    setInterval(Api.ping, 20000);
}
window.addEventListener("hashchange", () => rotear());
// A barra lateral gruda logo abaixo do cabeçalho, cuja altura muda com a largura da janela.
function medirCabecalho() {
    document.documentElement.style.setProperty("--altura-cabecalho", `${document.querySelector(".cabecalho").offsetHeight}px`);
}
window.addEventListener("resize", medirCabecalho);
// A cápsula dos filtros fixos depende da altura do cabeçalho (onde a barra de filtros some) e da largura (quantos
// filtros cabem à vista): refeita quando a largura muda. Só a altura não conta: no celular, a barra do navegador
// some e volta ao rolar, e cada vez seria um "resize".
let temporizadorJanela;
let larguraDaJanela = window.innerWidth;
window.addEventListener("resize", () => {
    clearTimeout(temporizadorJanela);
    temporizadorJanela = setTimeout(() => {
        if (window.innerWidth === larguraDaJanela) return;
        larguraDaJanela = window.innerWidth;
        desenharFiltrosFixos();
        vigiarFiltros();
    }, 150);
});
converterCaminhoSemHash();   // /busca, /op/900001... viram #/busca, #/op/900001 antes de abrir
iniciarSessao();   // primeiro a porta de entrada; abrirSistema() desenha as telas
