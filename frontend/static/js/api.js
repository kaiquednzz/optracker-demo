/*
 * api.js - conversa com o servidor (backend Flask).
 *
 * Todas as chamadas passam por requisitarJson(), que já trata os erros e devolve
 * uma mensagem legível. O resto do código não precisa saber de fetch/HTTP.
 */

/** Erro da API. Guarda o status HTTP (404 = não encontrado, 503 = ainda carregando bases). */
class ErroApi extends Error {
    constructor(mensagem, status, extra = {}) {
        super(mensagem);
        this.status = status;
        this.carregando = Boolean(extra.carregando);
        this.detalhe = extra.mensagem || "";
        // Respostas da porta de entrada (backend/routes/sessao.py e o gate): o que a tela faz depende de qual foi.
        this.semPermissao = Boolean(extra.sem_permissao);
        this.aguardando = Boolean(extra.aguardando);
        this.trocarSenha = Boolean(extra.trocar_senha);
    }
}

/** Chamada quando o servidor diz que a sessão acabou (401 com "login"). O app.js troca por "mostrar a tela de entrar". */
let aoPerderSessao = () => {};
/** Chamada quando o servidor exige a troca da senha provisória (403 com "trocar_senha"). */
let aoExigirTrocaDeSenha = () => {};
/** Chamada com a mensagem quando falta permissão ou o acesso ainda aguarda aprovação (403). */
let aoFaltarPermissao = () => {};

/** Servidor ocupado (fila cheia ou muitos pedidos seguidos): quantas vezes a tela tenta de novo sozinha. */
const TENTATIVAS_SE_OCUPADO = 6;

/** "Carregando as bases" (503): quantas vezes cada tela tenta de novo sozinha, e com que espera
 *  (1,5 s, 1,5 s, 1,5 s, 3 s, 5 s, 5 s, 10 s, 15 s, 15 s, 15 s). Esgotou: a tela mostra o erro com
 *  "Tentar novamente", em vez de ficar no esqueleto para sempre. A contagem é por tela e zera quando
 *  ela carrega (zerarTentativasCarregando) ou quando esgota, para a próxima tentativa começar do zero. */
const TENTATIVAS_CARREGANDO = 10;
const ESPERAS_CARREGANDO_MS = [1500, 1500, 1500, 3000, 5000, 5000, 10000, 15000, 15000, 15000];
const tentativasCarregando = {};
function tentarDeNovoCarregando(chave, tentar) {
    const feitas = (tentativasCarregando[chave] || 0) + 1;
    if (feitas > TENTATIVAS_CARREGANDO) { delete tentativasCarregando[chave]; return false; }
    tentativasCarregando[chave] = feitas;
    setTimeout(tentar, ESPERAS_CARREGANDO_MS[Math.min(feitas - 1, ESPERAS_CARREGANDO_MS.length - 1)]);
    return true;
}
function zerarTentativasCarregando(chave) { delete tentativasCarregando[chave]; }

/** Faz uma requisição e devolve o JSON. Lança ErroApi se algo der errado. */
const TEMPO_LIMITE_DO_PEDIDO_MS = 120000;   // maior que a espera da fila de cálculos e que a leitura do Agora na fábrica

async function requisitarJson(url, opcoes = {}, tentativa = 0) {
    let resposta;
    try {
        // Servidor travado: sem o limite a tela ficava no esqueleto para sempre.
        resposta = await fetch(url, { signal: AbortSignal.timeout(TEMPO_LIMITE_DO_PEDIDO_MS), ...opcoes, credentials: "same-origin" });
    } catch (erro) {
        if (erro && erro.name === "TimeoutError") throw new ErroApi("O servidor demorou demais para responder. Tente de novo.", 0);
        throw new ErroApi("Não foi possível conectar ao servidor.", 0);
    }

    // Mesmo nos erros o backend responde JSON no formato {"erro": "mensagem"}.
    const corpo = await resposta.json().catch(() => ({}));
    // "ocupado" (503/429, services/protecao.py): espera o tempo pedido pelo servidor, com um pouco de sorteio
    // para as telas de todo mundo não voltarem no mesmo instante, e pede de novo. Vale também para envios
    // (salvar): o servidor só responde "ocupado" ANTES de fazer qualquer coisa, então repetir é seguro.
    if (corpo.ocupado && tentativa < TENTATIVAS_SE_OCUPADO) {
        const segundos = Number(resposta.headers.get("Retry-After")) || corpo.tentar_em || 2;
        await new Promise((pronto) => setTimeout(pronto, (segundos + Math.random() * segundos) * 1000));
        return requisitarJson(url, opcoes, tentativa + 1);
    }
    if (!resposta.ok) {
        if (resposta.status === 401 && corpo.login) aoPerderSessao();
        else if (resposta.status === 403 && corpo.trocar_senha) aoExigirTrocaDeSenha();
        else if (resposta.status === 403 && (corpo.sem_permissao || corpo.aguardando)) aoFaltarPermissao(corpo.erro || "Sem permissão.");
        throw new ErroApi(corpo.erro || "Erro inesperado no servidor.", resposta.status, corpo);
    }
    return corpo;
}

/** Baixa um arquivo (.xlsx): devolve {blob, arquivo}. Erro = Error com a mensagem do servidor.
 *  `aoTentar(n, total)` é chamado antes de cada tentativa, para o botão mostrar o progresso
 *  ("Gerando… tentativa 2 de 7"). Sem o limite, a exportação ficava em "Gerando…" para sempre. */
async function baixarArquivo(url, opcoes = {}, aoTentar) {
    let resposta;
    for (let tentativa = 0; ; tentativa++) {
        if (aoTentar) aoTentar(tentativa + 1, TENTATIVAS_SE_OCUPADO + 1);
        try {
            resposta = await fetch(url, { signal: AbortSignal.timeout(TEMPO_LIMITE_DO_PEDIDO_MS), ...opcoes, credentials: "same-origin" });
        } catch (erro) {
            if (erro && erro.name === "TimeoutError") throw new Error("O servidor demorou demais para gerar o Excel. Tente de novo.");
            throw erro;
        }
        if (resposta.ok) break;
        const corpo = await resposta.json().catch(() => ({}));
        // "ocupado" (fila de cálculos cheia): espera e tenta de novo, como as outras chamadas (requisitarJson).
        if (corpo.ocupado && tentativa < TENTATIVAS_SE_OCUPADO) {
            const segundos = Number(resposta.headers.get("Retry-After")) || corpo.tentar_em || 2;
            await new Promise((pronto) => setTimeout(pronto, (segundos + Math.random() * segundos) * 1000));
            continue;
        }
        throw new Error(corpo.erro || (corpo.ocupado ? "O servidor está ocupado; tente de novo em instantes." : `Erro ${resposta.status}`));
    }
    const nome = (resposta.headers.get("Content-Disposition") || "").match(/filename="([^"]+)"/);
    return { blob: await resposta.blob(), arquivo: nome ? nome[1] : "optracker.xlsx" };
}

/** {q: "ems", maquina: "", pagina: 2} -> "q=ems&pagina=2" (ignora valores vazios). */
function montarQuery(filtros) {
    const params = new URLSearchParams();
    Object.entries(filtros).forEach(([chave, valor]) => {
        if (valor !== "" && valor !== null && valor !== undefined && valor !== false) params.set(chave, valor === true ? "1" : valor);
    });
    return params.toString();
}

/** Funções de alto nível: uma para cada rota da API. */
const Api = {
    // planta = "matriz" / "filial"; vazio = as duas (montarQuery deixa de fora).
    dashboard: (planta = "") => requisitarJson(`/api/dashboard?${montarQuery({ planta })}`),
    op: (numero) => requisitarJson(`/api/ops/${encodeURIComponent(numero)}`),
    entregasDaOp: (numero) => requisitarJson(`/api/ops/${encodeURIComponent(numero)}/entregas`),
    // Rastreabilidade: tipo = lote | nf | material | op | palete | divergencia (esta com a planta).
    // item = o item do lote quando o mesmo número de lote está em mais de um item.
    rastreio: (tipo, valor, planta = "", item = "") => requisitarJson(tipo === "divergencia"
        ? `/api/rastreio/divergencias/${encodeURIComponent(valor)}?${montarQuery({ planta })}`
        : tipo === "tintas" ? `/api/rastreio/tintas?${montarQuery({ status: valor })}`
        : `/api/rastreio/${tipo}/${encodeURIComponent(valor)}${item ? `?${montarQuery({ item })}` : ""}`),
    bancosDaAjuda: () => requisitarJson("/api/ajuda/bancos"),
    rastreioBusca: (termo) => requisitarJson(`/api/rastreio/busca?${montarQuery({ q: termo })}`),
    rastreioIndicadores: (planta = "") => requisitarJson(`/api/rastreio/indicadores?${montarQuery({ planta })}`),
    buscar: (filtros) => requisitarJson(`/api/busca?${montarQuery(filtros)}`),
    sugestoes: (termo, planta = "") => requisitarJson(`/api/sugestoes?${montarQuery({ q: termo, planta })}`),
    facetas: () => requisitarJson("/api/facetas"),
    status: () => requisitarJson("/api/status"),
    recarregar: () => requisitarJson("/api/recarregar", { method: "POST" }),
    diagnosticoMaquinas: () => requisitarJson("/api/diagnostico/maquinas"),
    diagnosticoColunas: () => requisitarJson("/api/diagnostico/colunas"),
    diagnosticoDesempenho: () => requisitarJson("/api/diagnostico/desempenho"),
    ping: () => fetch("/api/ping").catch(() => {}),
    urlExcel: (filtros) => `/api/busca.xlsx?${montarQuery(filtros)}`,
    painel: (params) => requisitarJson(`/api/analise/painel?${montarQuery(params)}`),
    inicio: (params) => requisitarJson(`/api/inicio?${montarQuery(params)}`),
    opcoesInicio: () => requisitarJson("/api/analise/painel/opcoes"),
    perdas: (params) => requisitarJson(`/api/analise/perdas?${montarQuery(params)}`),
    opcoesPerdas: () => requisitarJson("/api/analise/perdas/opcoes"),
    perdasEtapas: (params) => requisitarJson(`/api/analise/perdas/etapas?${montarQuery(params)}`),
    opcoesPerdasEtapas: () => requisitarJson("/api/analise/perdas/etapas/opcoes"),
    setup: (params) => requisitarJson(`/api/analise/setup?${montarQuery(params)}`),
    opcoesSetup: () => requisitarJson("/api/analise/setup/opcoes"),
    paradas: (params) => requisitarJson(`/api/analise/paradas?${montarQuery(params)}`),
    opcoesParadas: () => requisitarJson("/api/analise/paradas/opcoes"),
    performance: (params) => requisitarJson(`/api/analise/performance?${montarQuery(params)}`),
    opcoesPerformance: () => requisitarJson("/api/analise/performance/opcoes"),
    oee: (params) => requisitarJson(`/api/analise/oee?${montarQuery(params)}`),
    contaPerformance: (op, maquina) => requisitarJson(`/api/analise/performance/conta?${montarQuery({ op, maquina })}`),
    entregas: (params) => requisitarJson(`/api/analise/entregas?${montarQuery(params)}`),
    entregasSemNf: (params) => requisitarJson(`/api/analise/entregas/sem-nf?${montarQuery(params)}`),
    atendimento: (params) => requisitarJson(`/api/analise/atendimento?${montarQuery(params)}`),
    opcoesAtendimento: () => requisitarJson("/api/analise/atendimento/opcoes"),
    tintas: (params) => requisitarJson(`/api/analise/tintas?${montarQuery(params)}`),
    opcoesTintas: () => requisitarJson("/api/analise/tintas/opcoes"),
    /** O que a tela mostra, em .xlsx: devolve {blob, arquivo}. Erro = Error com a mensagem do servidor. */
    exportarExcel: (pedido, aoTentar) => baixarArquivo("/api/exportar.xlsx", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(pedido) }, aoTentar),
    /** Todos os dados detalhados da tela (params = os da tela + tela=setup...), em .xlsx: devolve {blob, arquivo}. */
    exportarDetalhado: (params, aoTentar) => baixarArquivo(`/api/exportar/detalhado.xlsx?${montarQuery(params)}`, {}, aoTentar),
    turno: (planta = "") => requisitarJson(`/api/turno?${montarQuery({ planta })}`),
    resumo: (dia = "", planta = "", setor = "") => requisitarJson(`/api/resumo?${montarQuery({ dia, planta, setor })}`),
    pauta: (dia = "", planta = "", setor = "") => requisitarJson(`/api/resumo/pauta?${montarQuery({ dia, planta, setor })}`),
    resumoVisuais: (dia = "", planta = "", setor = "") => requisitarJson(`/api/resumo/visuais?${montarQuery({ dia, planta, setor })}`),
    comparar: (tipo, itens, planta = "") => requisitarJson(`/api/comparar?${montarQuery({ tipo, itens: itens.join(","), planta })}`),
    // Regras editáveis (views_regras.js): o catálogo com os valores, as alterações por grupo e a prévia da Performance
    regras: () => requisitarJson("/api/regras"),
    alterarRegras: (grupo, mudancas, motivo) => enviarJson(`/api/regras/${encodeURIComponent(grupo)}`, "PUT", { mudancas, motivo }),
    regraPadrao: (id, motivo) => enviarJson(`/api/regras/${encodeURIComponent(id)}/padrao`, "POST", { motivo }),
    regraAnterior: (id, motivo) => enviarJson(`/api/regras/${encodeURIComponent(id)}/anterior`, "POST", { motivo }),
    regrasPadrao: (ids, motivo) => enviarJson("/api/regras/padrao", "POST", { ids, motivo }),
    historicoDeRegras: (limite = 500) => requisitarJson(`/api/regras/historico?${montarQuery({ limite })}`),
    previaPerformance: (params) => requisitarJson(`/api/regras/previa/performance?${montarQuery(params)}`),

    // Entrada: sessão, login, pedido de acesso e a própria senha
    sessao: () => requisitarJson("/api/sessao"),
    entrar: (login, senha, manter) => enviarJson("/api/login", "POST", { login, senha, manter: Boolean(manter) }),
    sair: () => requisitarJson("/api/logout", { method: "POST" }),
    primeiroAcesso: (dados) => enviarJson("/api/primeiro-acesso", "POST", dados),
    nomeDoLogin: (login) => requisitarJson(`/api/pedir-acesso/nome?${montarQuery({ login })}`),
    pedirAcesso: (login, senha) => enviarJson("/api/pedir-acesso", "POST", { login, senha }),
    trocarMinhaSenha: (atual, nova) => enviarJson("/api/minha-senha", "POST", { atual, nova }),

    // Administração (permissão `usuarios`): usuários, cargos e pedidos de acesso
    usuarios: () => requisitarJson("/api/usuarios"),
    criarUsuario: (dados) => enviarJson("/api/usuarios", "POST", dados),
    alterarUsuario: (login, campos) => enviarJson(`/api/usuarios/${encodeURIComponent(login)}`, "PUT", campos),
    redefinirSenha: (login, senha) => enviarJson(`/api/usuarios/${encodeURIComponent(login)}/senha`, "POST", { senha }),
    pedidos: () => requisitarJson("/api/pedidos"),
    aprovarPedido: (login, cargo) => enviarJson(`/api/pedidos/${encodeURIComponent(login)}/aprovar`, "POST", { cargo }),
    recusarPedido: (login) => enviarJson(`/api/pedidos/${encodeURIComponent(login)}/recusar`, "POST", {}),
    procurarNoCadastro: (texto) => requisitarJson(`/api/cadastro-windows?${montarQuery({ q: texto })}`),
};

function enviarJson(url, metodo, corpo) {
    return requisitarJson(url, { method: metodo, headers: { "Content-Type": "application/json" }, body: JSON.stringify(corpo) });
}
