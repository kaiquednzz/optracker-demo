/*
 * views_turno.js - tela "Turno" (#/turno): agora na fábrica, para o chão de fábrica (celular e TV).
 *
 * Cada máquina num cartão: o que ela está fazendo agora (produzindo, setup, parada e qual, há quanto tempo), a OP,
 * a produção e a perda do dia de produção (desde as 06:00) e o tempo do dia em produção/setup/parada.
 * A resposta vem de /api/turno: ao vivo com o banco (a leitura vale alguns minutos para todos; a tela pede de novo
 * sozinha), ou o último dia com dados quando o sistema lê as planilhas (demonstração). Regras em
 * backend/services/turno.py. "Modo TV" esconde o menu e o cabeçalho e aumenta as letras.
 */

// Os dois limites abaixo são os de antes, usados enquanto o servidor não disse os valores da regra (telas.*).
const TURNO_RECARREGAR_SEG_PADRAO = 120;   // a tela pede de novo a cada 2 min (o servidor só lê o banco quando a leitura venceu)
const TURNO_PARADA_LONGA_MIN_PADRAO = 30;  // parada aberta há mais que isto ganha destaque
let turnoRegrasDaTela = null;              // {turno_parada_longa_min, turno_recarregar_seg} vindos de /api/status
const STATUS_TURNO = {
    parada: { rotulo: "Parada", ordem: 0 },
    setup: { rotulo: "Setup", ordem: 1 },
    produzindo: { rotulo: "Produzindo", ordem: 2 },
    fora_turno: { rotulo: "Fora do turno", ordem: 3 },
    sem_registro: { rotulo: "Sem registro", ordem: 4 },
};

let turnoAtual = null;          // última resposta (para redesenhar ao trocar o filtro)
let turnoConferidaEm = "";   // hora em que a tela conferiu o servidor pela última vez (htmlTurnoSub)
let turnoBuscando = false;      // há um pedido a /api/turno em andamento
let turnoFiltro = "";
let turnoPesquisa = "";         // texto da pesquisa (máquina, OP, cliente, operador)
let turnoSetores = new Set();   // setores escolhidos (vazio = todos)
let turnoListaSetores = [];     // [{nome, maquinas}] do /api/facetas
let temporizadorTurno = null;

/** "há 3h26" / "há 12 min". */
function haQuanto(minutos) {
    if (minutos === null || minutos === undefined) return "";
    return `há ${duracao(minutos)}`;
}

function htmlTurnoEsqueleto() {
    return `<div class="tela tela-turno" id="tela-turno">
        <header class="turno-topo">
            <div class="turno-titulo"><h1>Agora na fábrica</h1><p class="turno-estado" id="turno-sub">Carregando...</p></div>
            <div class="turno-acoes">
                <button type="button" class="botao botao-contorno botao-pequeno" data-acao="turno-atualizar" title="Buscar de novo">Atualizar</button>
                <button type="button" class="botao botao-contorno botao-pequeno" data-acao="modo-tv" title="Tela cheia, sem menu, letras grandes (para TV)">Modo TV</button>
            </div>
        </header>
        <div id="turno-status"></div>
        <div class="turno-busca">
            <label class="campo campo-pesquisa turno-pesquisa"><span>Pesquisar</span>
                <input type="search" id="turno-pesquisa" placeholder="Máquina, OP, cliente..." value="${escapar(turnoPesquisa)}" autocomplete="off" spellcheck="false"></label>
            <div class="campo turno-campo-setores"><span>Setor</span>
                <div id="turno-setores" class="turno-setores" role="group" aria-label="Setores"></div></div>
            <nav class="segmentos turno-vistas" id="turno-vistas" aria-label="Ver as máquinas em">${htmlVistasTurno()}</nav>
        </div>
        <div id="turno-conteudo"><div class="esqueleto esqueleto-tabela"></div></div>
    </div>`;
}

/**
 * Linha de estado do Agora na fábrica: separa as três coisas que o "Ao vivo" misturava (decisão do usuário, 2026-11-20).
 * 1) a consulta ao Produção: quando foi feita (lido_em) e por quanto tempo ela vale para todos (cache_valido_min);
 * 2) a tela: de quanto em quanto ela confere o servidor e quando conferiu pela última vez;
 * 3) sem consulta: o último dia com dados da carga, nunca chamado de "agora".
 * Nada de "próxima leitura às HH:MM": depois da validade, quem pedir primeiro dispara outra consulta, sem hora certa.
 */
function htmlTurnoSub(d) {
    const planta = Planta.efetiva("");
    const ondePlanta = planta ? ` · ${Planta.nome(planta)}` : "";
    const tela = `esta tela confere o servidor a cada ${duracao(recarregarSegTurno() / 60)}`
        + (turnoConferidaEm ? ` (última vez às ${turnoConferidaEm})` : "");
    if (!d.ao_vivo) {
        return `<span class="chip chip-pequeno chip-fonte chip-sem-consulta">Sem consulta ao Produção agora</span> `
            + `Mostrando o último dia com dados (${dataBr(d.dia)}), da última carga do sistema · ${tela}${ondePlanta}`;
    }
    const validade = d.cache_valido_min ?? d.proxima_leitura_min;
    const ajuda = "A consulta ao Produção é feita uma vez e guardada no servidor para todas as telas (TVs e celulares não "
        + "multiplicam o acesso ao banco). Recarregar a tela antes do prazo mostra a mesma consulta. Depois do prazo, a "
        + "próxima tela que pedir dispara uma consulta nova, que pode demorar se o banco estiver lento.";
    return `<span class="chip chip-pequeno chip-fonte">Consulta ao Produção às ${escapar(d.lido_em.slice(11, 16))}</span> `
        + `Dia de produção desde as 06:00`
        + (validade ? ` · a consulta vale por até ${duracao(Number(validade))} para todas as telas` : "")
        + ` · ${tela} ${htmlAjuda(ajuda)}${ondePlanta}`;
}

function htmlCartaoTurno(m, aoVivo) {
    const s = m.status;
    const info = STATUS_TURNO[s.classe] || STATUS_TURNO.sem_registro;
    const longa = s.classe === "parada" && s.aberto && s.minutos >= paradaLongaTurno();
    const agora = !s.tipo ? "Sem registro no dia"
        : s.aberto ? `${escapar(s.tipo)} <b>${haQuanto(s.minutos)}</b>`
            : `Último registro: ${escapar(s.tipo)}, até ${escapar((s.ate || "").slice(11, 16))}`;
    const total = m.minutos.produzindo + m.minutos.setup + m.minutos.parada;
    const parte = (c, v) => (v ? `<span class="turno-faixa-parte turno-${c}" style="flex-grow:${v}" title="${STATUS_TURNO[c].rotulo}: ${duracao(v)}"></span>` : "");
    return `<article class="cartao turno-cartao turno-${s.classe}${s.manutencao ? " turno-manutencao" : ""} ${semMotivoTurno(s) ? "turno-sem-motivo" : ""} ${longa ? "turno-longa" : ""}" aria-label="${escapar(m.maquina)}: ${info.rotulo}" data-maquina="${escapar(m.maquina)}">
        <div class="turno-cartao-topo">
            <h2>${escapar(m.maquina)}</h2>
            <span class="turno-selo turno-${s.classe}${s.manutencao ? " turno-manutencao" : ""}${semMotivoTurno(s) ? " turno-sem-motivo" : ""}">${s.manutencao ? "Manutenção" : info.rotulo}</span>
        </div>
        <div class="turno-agora">${agora}</div>
        <div class="turno-linha">${m.op ? `OP ${linkOp(m.op)}` : '<span class="texto-suave">sem OP</span>'}${m.cliente ? ` · ${escapar(m.cliente)}` : ""}</div>
        <div class="turno-numeros">
            <div><span>Produzido hoje ${logoMini("producao")}</span><b>${formatarNumero(m.producao)}</b></div>
            <div><span>Perda</span><b class="${m.perda_pct > 3 ? "texto-perda" : ""}">${m.perda_pct === null ? "-" : pct2(m.perda_pct)}</b></div>
        </div>
        ${total ? `<div class="turno-faixa" aria-label="Tempo do dia">${parte("produzindo", m.minutos.produzindo)}${parte("setup", m.minutos.setup)}${parte("parada", m.minutos.parada)}</div>
        <div class="turno-linha texto-suave turno-legenda">Produção ${duracao(m.minutos.produzindo)} · Setup ${duracao(m.minutos.setup)} · Parada ${duracao(m.minutos.parada)}</div>` : ""}
        ${m.operador || m.turno ? `<div class="turno-linha texto-suave">${m.turno ? `Turno ${escapar(m.turno)}` : ""}${m.turno && m.operador ? " · " : ""}${escapar(m.operador || "")}</div>` : ""}
    </article>`;
}

const ACENTOS_TURNO = new RegExp(`[${String.fromCharCode(0x300)}-${String.fromCharCode(0x36f)}]`, "g");

/** Sem acento e em minúsculas, para a pesquisa achar "acaraiguama" e "Impressora 03" do mesmo jeito. */
function textoTurno(v) {
    return String(v || "").normalize("NFD").replace(ACENTOS_TURNO, "").toLowerCase();
}

/** A máquina passa pela pesquisa e pelos setores escolhidos? (o filtro de status é à parte) */
function maquinaNoRecorteTurno(m) {
    if (turnoSetores.size) {
        const dosSetores = turnoListaSetores.filter((s) => turnoSetores.has(s.nome)).some((s) => s.maquinas.includes(m.maquina));
        if (!dosSetores) return false;
    }
    const termos = textoTurno(turnoPesquisa).split(/\s+/).filter(Boolean);
    if (!termos.length) return true;
    // A OP do caminho "bate" nas máquinas por onde ela passou (não só onde está aberta agora).
    const passou = [...(plantaCaminho?.paradas || []), ...(plantaCaminho?.fora || [])].some((p) => p.maquina === m.maquina);
    const alvo = textoTurno([m.maquina, m.op, m.cliente, m.operador, m.produto, passou ? plantaCaminho.op : ""].join(" "));
    return termos.every((t) => alvo.includes(t));
}

function htmlSetoresTurno() {
    if (!turnoListaSetores.length) return "";
    return turnoListaSetores.map((s) => `<button type="button" class="chip turno-setor ${turnoSetores.has(s.nome) ? "ativo" : ""}" data-acao="turno-setor" data-valor="${escapar(s.nome)}" aria-pressed="${turnoSetores.has(s.nome)}" title="${escapar(s.detalhe || "")}">${iconeMini(iconeDoSetor(s.nome))}${escapar(s.nome)}</button>`).join("")
        + (turnoSetores.size ? '<button type="button" class="botao botao-texto botao-pequeno" data-acao="turno-setor" data-valor="">Todos os setores</button>' : "");
}

function htmlVistasTurno() {
    return [["cartoes", "Cartões"], ["planta", "Planta"], ["3d", "3D"]].map(([v, r]) =>
        `<button type="button" class="segmento ${turnoVista === v ? "ativo" : ""}" data-acao="turno-vista" data-valor="${v}">${r}</button>`).join("");
}

/** Minutos desde o começo do dia de produção (06:00 de d.inicio) até um instante "AAAA-MM-DDTHH:MM". */
function minutosNoDiaTurno(d, instante) {
    if (!instante || !d.inicio) return null;
    return Math.round((new Date(instante) - new Date(d.inicio)) / 60000);
}

/**
 * A régua do dia de produção (temporalidade, linguagem de instrumento): 06:00 → 06:00 graduada por hora, as trocas de
 * turno tracejadas (só referência: o turno é o que o Produção grava), o trecho do dia já percorrido até o instante dos
 * dados (agora, ao vivo; o fim do último dia com dados, sem consulta) e, ao vivo, a consulta ao Produção com a faixa em
 * que ela vale para todas as telas. Nenhum horário de "próxima leitura".
 */
function htmlReguaTurno(d) {
    const fim = minutosNoDiaTurno(d, d.agora);
    if (fim === null) return "";
    const pos = (m) => `${(Math.max(0, Math.min(1440, m)) / 1440 * 100).toFixed(2)}%`;
    const horas = [];
    for (let h = 0; h <= 24; h += 2) horas.push(`<span class="regua-hora" style="--x:${pos(h * 60)}">${String((6 + h) % 24).padStart(2, "0")}h</span>`);
    const turnos = TURNOS_DO_DIA.slice(1).map(([m, nome]) => `<span class="regua-turno" style="--x:${pos(m)}" title="Troca de turno ${nome} (referência; o turno é o do Produção)"></span>`).join("");
    const consulta = d.ao_vivo && d.lido_em ? minutosNoDiaTurno(d, d.lido_em) : null;
    const validade = Number(d.cache_valido_min ?? d.proxima_leitura_min) || 0;
    const rotuloFim = d.ao_vivo ? `agora ${escapar((d.agora || "").slice(11, 16))}` : `dados até ${escapar((d.agora || "").slice(11, 16))}`;
    return `<div class="turno-regua" role="img" aria-label="${escapar(`Dia de produção de ${dataBr(d.dia)}, das 6h às 6h: ${rotuloFim}`)}">
        <div class="regua-topo"><span class="regua-rotulo">Dia de produção · ${escapar(dataBr(d.dia))}</span>
            <span class="regua-agora-texto">${rotuloFim}</span></div>
        <div class="regua-trilho" style="--passo:${(60 / 1440 * 100).toFixed(4)}%">
            <span class="regua-percorrido" style="--x:${pos(fim)}"></span>
            ${consulta !== null && validade ? `<span class="regua-validade" style="--de:${pos(consulta)}; --ate:${pos(consulta + validade)}" title="A consulta vale por até ${duracao(validade)} para todas as telas"></span>` : ""}
            ${turnos}
            ${consulta !== null ? `<span class="regua-consulta" style="--x:${pos(consulta)}" title="Consulta ao Produção às ${escapar(d.lido_em.slice(11, 16))}"></span>` : ""}
            <span class="regua-agora" style="--x:${pos(fim)}"></span>
        </div>
        <div class="regua-horas" aria-hidden="true">${horas.join("")}</div>
    </div>`;
}

/**
 * O painel de instrumentos do topo (AGORA): a régua do dia; o estado das máquinas numa barra dividida (quantas em
 * cada estado) com as três linhas que filtram (clicar de novo tira); e a produção do dia por etapa, cada uma na sua
 * unidade (R1: a soma de folhas com cartuchos saiu). As contagens seguem a pesquisa e o setor.
 */
function htmlStatusTurno(d) {
    if (d.erro) return "";
    const k = d.kpis, noRecorte = d.maquinas.filter(maquinaNoRecorteTurno);
    const contar = (c) => noRecorte.filter((m) => m.status.classe === c).length;
    const outras = noRecorte.length - contar("produzindo") - contar("setup") - contar("parada");
    const linha = (c, rotulo, icone) => {
        const n = contar(c);
        const minutos = noRecorte.reduce((t, m) => t + (m.minutos?.[c] || 0), 0);
        return `<button type="button" class="turno-status-cartao turno-${c} ${turnoFiltro === c ? "ativo" : ""}" data-acao="turno-filtro" data-valor="${c}" aria-pressed="${turnoFiltro === c}">
            <span class="turno-status-rotulo"><i class="turno-ponto turno-${c}" aria-hidden="true"></i>${iconeMini(icone)}${rotulo}</span>
            <b>${formatarNumero(n)}</b><span class="turno-status-linha">${duracao(minutos)} no dia</span></button>`;
    };
    const segmento = (c, n, rotulo) => (n ? `<span class="turno-medidor-parte turno-${c}" style="flex-grow:${n}" title="${escapar(`${rotulo}: ${n}`)}"></span>` : "");
    const etapas = (k.por_etapa || []).filter((e) => e.setor);
    const htmlEtapas = etapas.length ? `<ol class="turno-etapas">${etapas.map((e) => `<li>
            <span class="turno-etapa-nome">${iconeMini(iconeDoSetor(e.setor))}${escapar(e.setor)}</span>
            <span class="turno-etapa-qtd"><b>${formatarNumero(e.producao)}</b> ${escapar(nomeDaUnidade(e.unidade))}</span>
            <span class="turno-etapa-perda">${e.perda_pct === null || e.perda_pct === undefined ? "-" : pct2(e.perda_pct)} <small>perda</small></span></li>`).join("")}</ol>`
        : '<p class="texto-suave">Sem produção lançada no dia.</p>';
    return `<section class="cartao turno-painel" aria-label="Agora na fábrica">
        ${htmlReguaTurno(d)}
        <div class="turno-painel-baixo">
            <div class="turno-estado-maquinas">
                <div class="turno-painel-titulo">Máquinas agora <b>${formatarNumero(noRecorte.length)}</b>
                    ${htmlAjuda(`O status é o último código lançado no Produção para a máquina. ${formatarNumero(k.maquinas)} máquinas com registro no dia, ${formatarNumero(k.ops)} OPs. Clique num status para ver só essas máquinas; clique de novo para ver todas. A pesquisa e os setores também valem aqui.`)}</div>
                <div class="turno-medidor" aria-hidden="true">${segmento("produzindo", contar("produzindo"), "Produzindo")}${segmento("setup", contar("setup"), "Setup")}${segmento("parada", contar("parada"), "Parada")}${segmento("sem_registro", outras, "Fora do turno ou sem registro")}</div>
                <div class="turno-status" role="group" aria-label="Status das máquinas (clique para filtrar)">
                    ${linha("produzindo", "Produzindo", ICONES_FABRICA.producao)}${linha("setup", "Setup", ICONES_FABRICA.setup)}${linha("parada", "Parada", ICONES_FABRICA.parada)}
                </div>
            </div>
            <div class="turno-producao-etapas">
                <div class="turno-painel-titulo">Produção do dia por etapa ${logoMini("producao")}
                    ${htmlAjuda("Desde as 06:00 do dia de produção, somando as máquinas de cada setor do Produção. Cada etapa na sua unidade: a mesma folha passa por várias etapas, então não existe um total da fábrica.")}</div>
                ${htmlEtapas}
            </div>
        </div>
    </section>`;
}

/** "Precisa de atenção" (POR QUÊ): as paradas, das mais longas às mais curtas, e o que mais parou hoje em barrinhas. */
function htmlAtencaoTurno(d, noRecorte) {
    const MAX = 8;
    const paradas = noRecorte.filter((m) => m.status.classe === "parada")
        .sort((a, b) => (b.status.aberto ? b.status.minutos || 0 : -1) - (a.status.aberto ? a.status.minutos || 0 : -1));
    // Cada parada numa régua de tempo comum (até a mais longa, nunca menos que 2× o limite da parada longa), com um
    // traço no limite da regra (telas.turno_parada_longa_min): o que passou do traço é parada longa.
    const limite = paradaLongaTurno();
    const fundo = Math.max(limite * 2, ...paradas.slice(0, MAX).map((m) => m.status.minutos || 0));
    const lista = paradas.slice(0, MAX).map((m) => {
        const min = m.status.minutos || 0;
        const tempo = m.status.aberto ? haQuanto(min) : duracao(min);
        const quando = m.status.aberto ? `desde ${escapar((m.status.desde || "").slice(11, 16))}` : `até ${escapar((m.status.ate || "").slice(11, 16))}`;
        return `<li><button type="button" class="turno-atencao-item${semMotivoTurno(m.status) ? " turno-sem-motivo" : ""}${m.status.aberto && min >= limite ? " turno-longa" : ""}" data-acao="turno-atencao" data-valor="${escapar(m.maquina)}">
        <b>${escapar(m.maquina)}</b><span>${escapar(m.status.tipo || "")}${semMotivoTurno(m.status) ? ' <span class="turno-sem-motivo-marca">sem motivo</span>' : ""}</span>
        <span class="turno-atencao-tempo">${tempo}</span><span class="turno-atencao-quando">${quando}</span>
        <span class="turno-atencao-regua" style="--parte:${(Math.min(1, min / fundo) * 100).toFixed(1)}%; --limite:${(limite / fundo * 100).toFixed(1)}%" aria-hidden="true"></span></button></li>`;
    }).join("");
    const maior = Math.max(1, ...d.maiores_paradas.map((p) => p.minutos));
    const barras = d.maiores_paradas.map((p) => `<a class="turno-barra" href="#/paradas?parada=${encodeURIComponent(p.tipo)}&periodo=hoje" title="Ver na tela Paradas">
        <span class="turno-barra-nome">${escapar(p.tipo)}</span><span class="turno-barra-valor">${duracao(p.minutos)}</span>
        <i style="--parte:${Math.round(100 * p.minutos / maior)}%" aria-hidden="true"></i></a>`).join("");
    return `<aside class="cartao turno-atencao" aria-label="Precisa de atenção">
        <h2>Precisa de atenção ${htmlAjuda(`As paradas, da mais longa à mais curta. A barra é o tempo da parada; o traço marca ${duracao(limite)} (parada longa, regra das Configurações). Sem consulta ao Produção agora, mostra o último registro de cada máquina e até que horas foi.`)}</h2>
        ${lista ? `<ul>${lista}</ul>` : '<p class="texto-suave">Nenhuma máquina parada.</p>'}
        ${paradas.length > MAX ? `<p class="texto-suave turno-atencao-mais">+${paradas.length - MAX} paradas</p>` : ""}
        ${barras ? `<h2>O que mais parou hoje</h2><div class="turno-barras">${barras}</div>` : ""}
    </aside>`;
}

function htmlTurno(d) {
    if (d.erro) {   // sem dados, a planta continua lá (todas as máquinas em cinza) com o aviso em cima
        return htmlMensagem({ titulo: "Não foi possível carregar o status das máquinas", texto: "O banco não respondeu. A tela tenta de novo sozinha em alguns minutos.",
            botao: "Tentar novamente", acao: "turno-atualizar", detalhe: d.erro }) + htmlPlantaTurno({ maquinas: [] });
    }
    const ordem = (m) => [(STATUS_TURNO[m.status.classe] || STATUS_TURNO.sem_registro).ordem, -(m.status.aberto ? m.status.minutos || 0 : 0), m.maquina];
    const noRecorte = d.maquinas.filter(maquinaNoRecorteTurno);
    const maquinas = noRecorte
        .filter((m) => !turnoFiltro || m.status.classe === turnoFiltro)
        .sort((a, b) => { const x = ordem(a), y = ordem(b); return x[0] - y[0] || x[1] - y[1] || x[2].localeCompare(y[2]); });
    return `${d.aviso ? `<div class="aviso-erro" role="status">${escapar(d.aviso)}</div>` : ""}
        <div class="turno-principal">
            <div class="turno-vista">${vistaEfetivaTurno() !== "cartoes" ? htmlPlantaTurno(d)
            : `<div class="turno-grade">${maquinas.map((m) => htmlCartaoTurno(m, d.ao_vivo)).join("") || '<p class="vazio">Nenhuma máquina nesta pesquisa ou filtro.</p>'}</div>`}</div>
            ${plantaCaminho && vistaEfetivaTurno() !== "cartoes" ? htmlCaminhoListaTurno() : htmlAtencaoTurno(d, noRecorte)}
        </div>
        ${maquinas.some((m) => (m.fita || []).length) ? `<details class="cartao dia-cartao turno-fita"><summary><b>Fita do dia</b>: o que cada máquina fez desde as 6h</summary>
            ${legendaDia([["producao", "Produção"], ["setup", "Setup"], ["parada", "Parada"], ["manutencao", "Manutenção"], ["fora_turno", "Fora do turno"]])}
            ${svgFitaDia(maquinas.map((m) => ({ maquina: m.maquina, trechos: m.fita || [], perdas: { marcas: [] }, minutos: { producao: m.minutos.produzindo } })), { comSetor: false, dia: d.dia, agregado: agregadoDaFitaTurno(maquinas) })}
        </details>` : ""}`;
}

/**
 * A soma das máquinas, hora a hora, a partir dos trechos da fita (a mesma linha "Todas" do Resumo do dia): cada trecho
 * é repartido entre as horas que ele cobre; manutenção conta como parada (é parada; só muda a cor).
 */
function agregadoDaFitaTurno(maquinas) {
    const horas = Array.from({ length: 24 }, () => ({ producao: 0, setup: 0, parada: 0 }));
    const minutos = { producao: 0, setup: 0, parada: 0 };
    maquinas.forEach((m) => (m.fita || []).forEach(([de, ate, classe]) => {
        const c = classe === "manutencao" ? "parada" : classe;
        if (!(c in minutos)) return;
        for (let h = Math.max(0, Math.floor(de / 60)); h < Math.min(24, Math.ceil(ate / 60)); h += 1) {
            const parte = Math.min(ate, (h + 1) * 60) - Math.max(de, h * 60);
            if (parte > 0) { horas[h][c] += parte; minutos[c] += parte; }
        }
    }));
    return { horas, minutos };
}

/** Busca /api/turno e redesenha (sem piscar a tela). Um pedido de cada vez: com o banco lento, o temporizador e o
 * "Atualizar" não empilham pedidos (o navegador só abre 6 conexões por servidor; presas, travam as outras telas). */
async function carregarTurno() {
    const area = document.getElementById("turno-conteudo");
    if (!area) return pararTurno();
    if (turnoBuscando) return;
    turnoBuscando = true;
    try {
        const d = await Api.turno(Planta.efetiva(""));
        if (!document.getElementById("turno-conteudo")) return;
        zerarTentativasCarregando("turno");
        turnoAtual = d;
        turnoConferidaEm = new Date().toTimeString().slice(0, 5);   // a tela conferiu o servidor (não é a consulta ao Produção)
        if (d.setores) {   // a lista de setores vem junto (a tela abre sem login; o /api/facetas exige)
            turnoListaSetores = d.setores;
            const nomes = new Set(turnoListaSetores.map((s) => s.nome));
            turnoSetores = new Set([...turnoSetores].filter((n) => nomes.has(n)));
            desenharSetoresTurno();
        }
        document.getElementById("turno-sub").innerHTML = d.erro ? "" : htmlTurnoSub(d);
        desenharConteudoTurno(area, d);
    } catch (erro) {
        if (erro.carregando) {
            const sub = document.getElementById("turno-sub");
            if (sub) sub.textContent = erro.message;
            // Tenta de novo sozinho até 10 vezes (com backoff); esgotou, mostra o erro com
            // "Tentar novamente" — o intervalo da tela (120 s) e o botão Atualizar tentam de novo.
            if (tentarDeNovoCarregando("turno", carregarTurno)) return;
        }
        desenharConteudoTurno(area, { erro: erro.message, maquinas: [] });
    } finally {
        turnoBuscando = false;
    }
}

/** Parada "longa", em minutos: a regra do servidor (telas.turno_parada_longa_min) ou, sem ela, os 30 de sempre. */
function paradaLongaTurno() {
    return (turnoRegrasDaTela && Number(turnoRegrasDaTela.turno_parada_longa_min)) || TURNO_PARADA_LONGA_MIN_PADRAO;
}

/** De quanto em quanto tempo a tela recarrega, em segundos (regra telas.turno_recarregar_seg; sem ela, 120). */
function recarregarSegTurno() {
    return (turnoRegrasDaTela && Number(turnoRegrasDaTela.turno_recarregar_seg)) || TURNO_RECARREGAR_SEG_PADRAO;
}

/** Guarda o `regras_da_tela` do /api/status. Se o ritmo mudou com a tela aberta, o relógio é refeito na hora. */
function guardarRegrasDaTelaTurno(regras) {
    if (!regras) return;
    const antes = recarregarSegTurno();
    turnoRegrasDaTela = regras;
    if (temporizadorTurno && recarregarSegTurno() !== antes) {
        clearInterval(temporizadorTurno);
        temporizadorTurno = setInterval(carregarTurno, recarregarSegTurno() * 1000);
    }
    if (turnoAtual) redesenharGradeTurno();
}

function iniciarTurno() {
    pararTurno();
    lerCaminhoDoLinkPlanta();
    if (!plantaCaminho) caminhoDaPesquisaTurno();   // voltou à tela com uma OP na pesquisa
    carregarTurno();
    temporizadorTurno = setInterval(carregarTurno, recarregarSegTurno() * 1000);
    // Os limites vêm do servidor (a tela de regras pode mudá-los); até chegarem valem os de sempre.
    Api.status().then((s) => guardarRegrasDaTelaTurno(s.regras_da_tela)).catch(() => {});
}

function pararTurno() {
    if (temporizadorTurno) clearInterval(temporizadorTurno);
    temporizadorTurno = null;
    pararDeTocarPlanta();
    pararPasseioTv();
}

function filtrarTurno(valor) {
    turnoFiltro = turnoFiltro === valor ? "" : valor;
    const area = document.getElementById("turno-conteudo");
    if (area && turnoAtual) desenharConteudoTurno(area, turnoAtual);
}

function desenharSetoresTurno() {
    const area = document.getElementById("turno-setores");
    if (area) area.innerHTML = htmlSetoresTurno();
}

function redesenharGradeTurno() {
    const area = document.getElementById("turno-conteudo");
    if (area && turnoAtual && !turnoAtual.erro) desenharConteudoTurno(area, turnoAtual);
}

/** Liga/desliga um setor (vazio = todos). */
function alternarSetorTurno(nome) {
    if (!nome) turnoSetores.clear();
    else if (turnoSetores.has(nome)) turnoSetores.delete(nome);
    else turnoSetores.add(nome);
    desenharSetoresTurno();
    redesenharGradeTurno();
}

document.addEventListener("input", (e) => {
    if (e.target.id !== "turno-pesquisa") return;
    turnoPesquisa = e.target.value;
    redesenharGradeTurno();
    clearTimeout(turnoEsperaOp);
    turnoEsperaOp = setTimeout(caminhoDaPesquisaTurno, 400);
});

/** Pesquisa com um número de OP: carrega o caminho dela (as máquinas por onde passou ficam destacadas, na planta com a
 * faixa); outra pesquisa tira o caminho que veio da pesquisa (o do link "Ver na planta" fica). */
let turnoEsperaOp = 0;
function caminhoDaPesquisaTurno() {
    const op = turnoPesquisa.trim().replace(/\./g, "");
    if (/^\d{5,7}$/.test(op)) {
        if (plantaCaminho?.op !== op) carregarCaminhoPlanta(op, true);
    } else if (plantaCaminho?.daPesquisa) {
        plantaCaminho = null;
        redesenharGradeTurno();
    }
}

/** Modo TV: tela cheia, sem menu e cabeçalho, letras maiores. Esc (ou o botão de novo) sai. */
function alternarModoTv() {
    const ligar = !document.body.classList.contains("modo-tv");
    document.body.classList.toggle("modo-tv", ligar);
    if (ligar && document.documentElement.requestFullscreen) document.documentElement.requestFullscreen().catch(() => {});
    if (!ligar && document.fullscreenElement) document.exitFullscreen().catch(() => {});
    if (ligar) iniciarPasseioTv(); else pararPasseioTv();
}

document.addEventListener("fullscreenchange", () => {
    if (!document.fullscreenElement) { document.body.classList.remove("modo-tv"); pararPasseioTv(); }
});

/* Passeio do Modo TV (pedido do usuário, 2026-11-24): na TV, a planta passeia sozinha de setor em setor, para na máquina
 * parada há mais tempo e volta à planta inteira. Mexer (mouse, toque, teclado) pausa por 1 min. Só aproxima e afasta a
 * vista que já existe (focarVistaTurno / encaixarVistaTurno): nenhum pedido a mais ao servidor. */
const PASSEIO_TV_SEG = 9;
const PASSEIO_TV_PAUSA_SEG = 60;
let passeioTv = null;      // temporizador
let passeioTvPasso = 0;
let passeioTvPausaAte = 0;

function passosDoPasseioTv() {
    const p = plantaDoDesenho(), desenhadas = new Set(p.maquinas.map((m) => m.producao));
    const passos = [{ nomes: null }];   // a planta inteira
    if (p.fileiras) p.fileiras.forEach((f) => passos.push({ nomes: p.maquinas.filter((m) => m.setor === f.setor).map((m) => m.producao) }));
    else turnoListaSetores.forEach((st) => {
        const nomes = st.maquinas.filter((n) => desenhadas.has(n));
        if (nomes.length > 1) passos.push({ nomes });
    });
    const parada = (turnoAtual?.maquinas || []).filter((m) => desenhadas.has(m.maquina) && m.status.aberto && m.status.classe === "parada")
        .sort((a, b) => (b.status.minutos || 0) - (a.status.minutos || 0))[0];
    if (parada) passos.push({ nomes: [parada.maquina], destaque: true });
    return passos;
}

function passoDoPasseioTv() {
    if (!document.body.classList.contains("modo-tv") || document.hidden || Date.now() < passeioTvPausaAte) return;
    if (vistaEfetivaTurno() === "cartoes" || !document.getElementById("turno-planta")) return;
    const passos = passosDoPasseioTv();
    const passo = passos[passeioTvPasso % passos.length];
    passeioTvPasso++;
    document.querySelectorAll(".turno-destaque").forEach((el) => el.classList.remove("turno-destaque"));
    if (!passo.nomes) { encaixarVistaTurno(); return; }
    focarVistaTurno(passo.nomes);
    if (passo.destaque) document.querySelector(`#turno-planta [data-maquina="${CSS.escape(passo.nomes[0])}"]`)?.classList.add("turno-destaque");
}

function iniciarPasseioTv() {
    pararPasseioTv();
    passeioTvPasso = 1;   // começa pela planta inteira (já na tela) e segue para o 1º setor
    passeioTv = setInterval(passoDoPasseioTv, PASSEIO_TV_SEG * 1000);
}

function pararPasseioTv() {
    clearInterval(passeioTv);
    passeioTv = null;
    document.querySelectorAll(".turno-destaque").forEach((el) => el.classList.remove("turno-destaque"));
}

["pointerdown", "wheel", "keydown"].forEach((tipo) => document.addEventListener(tipo, () => {
    if (passeioTv) passeioTvPausaAte = Date.now() + PASSEIO_TV_PAUSA_SEG * 1000;
}, { passive: true }));

/* ----------------------------- Planta da fábrica (3D isométrico) ----------------------------- */
// Cada máquina na posição do layout do galpão (planta_matriz.js). O desenho é montado uma vez; a cada resposta só
// mudam as classes, as cores e os balões. Três modos: Agora (status do /api/turno), Perda % e Horas paradas do período
// (os rankings por máquina que as telas Início e Paradas já calculam). Com ?op=N, o caminho da OP por cima (registros
// da OP). Planta Filial (2026-11-24): as posições do PDF, sem os nomes das máquinas (planta_filial.js): blocos neutros com o
// setor da fileira e, no chão de cada fileira, quantas máquinas do setor estão em cada estado (dado do Produção, sem dizer qual é qual).

const PLANTA_COS = Math.cos(Math.PI / 6);   // projeção isométrica: 30°
const PLANTA_ALTURA_IMPRESSORA = 260;       // a peça mais alta + o rótulo (folga do alto do desenho)
// Alturas reais (≈ 70 unidades do desenho = 1 m; catálogos dos fabricantes), pelo SETOR do Produção (nunca pelo nome da
// máquina) e pelo papel da peça no desenho: [nas pontas (alimentador/saída), no meio (torres/corpo)].
const PLANTA_ALTURAS = { Impressoras: [126, 154], "Corte e vinco": [112, 189], Colagem: [133, 77], Guilhotina: [70, 119],
    Cortadeira: [140, 84], Laminadora: [140, 84] };
const PLANTA_ALTURA_OUTRAS = 84;            // demais máquinas e sem setor: ~1,2 m

/** Peças 3D da máquina: as do desenho do layout (plantaDoDesenho().modelos), cada uma com a altura do papel dela; sem
 * peças no desenho, bancada com caixa. Peça = {x, y, w, h, z0, z1, tom}; tom c = corpo (cor do status), e = detalhe
 * (o mesmo tom mais escuro). */
/* Laboratório de tintas (Prep. Tintas 01; pedido do usuário, 2026-11-12: "um laboratório de tintas mesmo, fofinho"): uma salinha
 * aberta como maquete (piso claro, duas paredes baixas na cor do status), bancada, estante, mesa e misturador; as latas e
 * baldes coloridos ficam no detalhesPlanta (por cima de tudo, em ordem de profundidade). Unidades relativas à sala. */
const PLANTA_LAB_TINTAS = "Prep. Tintas 01";
function pecasLabTintasPlanta(m) {
    const R = (x, y, w, h, z0, z1, tom) => ({ x: m.x + x, y: m.y + y, w, h, z0, z1, tom });
    return [
        R(0, 0, m.w, m.h, 0, 6, "p"),                                         // piso
        R(0, 0, m.w, 16, 0, 95, "c"), R(0, 16, 16, m.h - 16, 0, 95, "c"),     // paredes do fundo e da esquerda
        R(30, 22, 420, 70, 6, 46, "e"), R(26, 18, 428, 78, 46, 52, "p"),      // bancada com tampo claro
        R(16, 130, 8, 220, 6, 125, "e"),                                       // estante: fundo,
        R(22, 130, 56, 6, 6, 121, "e"), R(22, 344, 56, 6, 6, 121, "e"),       // montantes
        ...[40, 78, 116].map((z) => R(22, 130, 56, 220, z, z + 5, "e")),       // e prateleiras
        R(170, 180, 200, 110, 6, 44, "e"), R(166, 176, 208, 118, 44, 49, "p"), // mesa
        R(470, 40, 80, 80, 6, 60, "c"), R(535, 48, 12, 12, 60, 160, "e"),     // misturador: base e coluna
        R(497, 48, 50, 12, 150, 160, "e"), R(504, 84, 6, 6, 95, 150, "e"),     // braço e haste
    ];
}

function detalhesLabTintasPlanta(m, F) {
    const lata = (x, y, w, h, z0, z1, n) => ({ x: m.x + x, y: m.y + y, w, h, z0, z1, tom: `t${n}` });
    const pecas = [
        ...[50, 100, 150, 200, 250, 300, 350, 400].map((x, i) => lata(x, 40, 24, 24, 52, 80, (i % 4) + 1)),     // na bancada
        ...[40, 78, 116].flatMap((z, j) => [145, 195, 245, 295].map((y, i) => lata(38, y, 26, 26, z + 5, z + 30, ((i + j) % 4) + 1))),
        lata(485, 70, 44, 44, 60, 95, 2),                                                                        // balde do misturador
        lata(420, 300, 46, 46, 6, 46, 3), lata(472, 312, 46, 46, 6, 46, 4), lata(446, 306, 40, 40, 46, 80, 1),   // baldes no chão
        lata(290, 210, 24, 24, 49, 75, 2), lata(322, 244, 24, 24, 49, 75, 3),                                    // latas na mesa
        { x: m.x + 200, y: m.y + 200, w: 50, h: 40, z0: 49, z1: 58, tom: "p" },                                  // balança
    ];
    const fundo = (k) => { const [x, y] = F.gira([k.x + k.w / 2, k.y + k.h / 2, 0]); return x + y; };
    pecas.sort((a, b) => fundo(a) - fundo(b) || a.z0 - b.z0).forEach((k) => {
        F.caixa(k);
        if (k.tom !== "p") F.caixa({ x: k.x + 3, y: k.y + 3, w: k.w - 6, h: k.h - 6, z0: k.z1, z1: k.z1 + 3, tom: "p" });   // a tampa
    });
}

function pecasDoModeloPlanta(setor, m) {
    if (m.producao === PLANTA_LAB_TINTAS) return pecasLabTintasPlanta(m);
    const desenho = plantaDoDesenho().modelos[m.modelo];
    const cobre = desenho ? desenho.reduce((s, q) => s + (q[4] === "r" ? q[2] * q[3] : 0), 0) / (m.w * m.h) : 0;
    if (setor === "Guilhotina" && cobre < .25) {   // o desenho da Polar só tem miudezas: mesa + pórtico
        const comprida = m.w >= m.h, L = Math.max(m.w, m.h);
        const portico = comprida ? { x: m.x + L * .35, y: m.y, w: L * .14, h: m.h } : { x: m.x, y: m.y + L * .35, w: m.w, h: L * .14 };
        return [{ x: m.x, y: m.y, w: m.w, h: m.h, z0: 0, z1: 70, tom: "c" }, { ...portico, z0: 0, z1: 119, tom: "c" }];
    }
    if (!desenho || cobre < .25) return [{ x: m.x, y: m.y + m.h * .08, w: m.w, h: m.h * .84, z0: 0, z1: 60, tom: "c" },
        { x: m.x + m.w * .1, y: m.y + m.h * .2, w: m.w * .32, h: m.h * .6, z0: 60, z1: 112, tom: "e" }];
    const [ponta, meio] = PLANTA_ALTURAS[setor] || [PLANTA_ALTURA_OUTRAS, PLANTA_ALTURA_OUTRAS];
    const comprida = m.w >= m.h, L = Math.max(m.w, m.h), curto = Math.min(m.w, m.h);
    const area = (q) => q[2] * q[3];
    const maior = Math.max(...desenho.map(area));
    const pecas = desenho.map(([x, y, w, h, forma]) => {
        const u = ((comprida ? x + w / 2 : y + h / 2) / L);
        const fina = Math.min(w, h) < curto * .08;
        let z1 = fina ? 14 : forma === "p" ? 35 : forma === "c" ? 70 : forma === "o" ? 50 : (u < .15 || u > .85 ? ponta : meio);
        if (setor === "Guilhotina" && forma === "r") z1 = area([x, y, w, h]) === maior ? ponta : meio;   // mesa × pórtico
        return { x: m.x + x, y: m.y + y, w, h, z0: 0, z1, tom: forma === "r" && !fina ? "c" : "e" };
    });
    // Peça dentro de outra (tampa, painel): fica em cima dela, baixa e escura.
    pecas.forEach((k) => {
        const mae = pecas.find((o) => o !== k && o.z0 === 0 && o.w * o.h > k.w * k.h && k.x >= o.x && k.y >= o.y
            && k.x + k.w <= o.x + o.w && k.y + k.h <= o.y + o.h);
        if (mae) Object.assign(k, { z0: mae.z1, z1: mae.z1 + 12, tom: "e" });
    });
    return pecas;
}
const PLANTA_LEGENDA = [["produzindo", "Produzindo"], ["setup", "Setup"], ["parada", "Parada"], ["manutencao", "Manutenção"], ["sem-motivo", "Parada sem motivo"],
    ["sem_registro", "Fora do turno ou sem registro"], ["sem_dados", "Sem dados agora"]];
const PLANTA_MODOS = [["agora", "Agora"], ["perda", "Perda %"], ["paradas", "Horas paradas"]];
const PLANTA_PERIODOS = [["ontem", "Ontem"], ["7d", "7 dias"], ["30d", "30 dias"]];
let turnoVista = lerVistaTurno();
let plantaSvgs = {};             // "planta|giro" -> SVG, montada só quando pedida
let plantaLocal = lerPlantaLocal();   // com Ambas no cabeçalho: qual galpão a planta mostra
let plantaSvg = null;            // a da vista atual
let plantaGiro = lerGiroPlanta();
let plantaEntrando = false;      // acabou de girar: a vista nova aparece num esmaecer curto
let plantaBonecos = lerBonecosPlanta();
let plantaVisivel = true;        // a planta está na tela (IntersectionObserver)
let plantaModo = "agora";
let plantaPeriodo = "7d";
let plantaCalor = {};            // "modo|período|planta" -> {valores: {máquina: número}} ou {erro}
let plantaCaminho = null;        // {op, fator, paradas: [{maquina, quando, entrou, boas, perda_pct, unidade}], fora: [...]} ou {op, erro}
let plantaUltimoToque = "";      // "touch": o 1º toque num bloco mostra o balão, o 2º abre a OP
let plantaBalaoDe = null;        // o bloco cujo balão o toque abriu

/** A planta é a vista padrão; quem escolheu Cartões continua nos cartões. */
function lerVistaTurno() {
    try {
        const v = localStorage.getItem("optracker.turno_vista");
        return v === "cartoes" || v === "3d" ? v : "planta";
    } catch { return "planta"; }
}

function lerPlantaLocal() {
    try { return localStorage.getItem("optracker.planta_galpao") === "filial" ? "filial" : "matriz"; } catch { return "matriz"; }
}

/** O galpão que a planta desenha: o do cabeçalho; com Ambas, o escolhido na própria planta. */
function plantaDoDesenhoChave() {
    return Planta.efetiva("") || plantaLocal;
}

function plantaDoDesenho() {
    return plantaDoDesenhoChave() === "filial" ? PLANTA_FILIAL : PLANTA_MATRIZ;
}

function chaveSvgPlanta() {
    return `${plantaDoDesenhoChave()}|${plantaGiro}`;
}

function trocarPlantaLocal(valor) {
    plantaLocal = valor === "filial" ? "filial" : "matriz";
    try { localStorage.setItem("optracker.planta_galpao", plantaLocal); } catch { /* vale até fechar */ }
    plantaEntrando = true;
    fecharBalaoPlanta();
    redesenharGradeTurno();
}

function lerGiroPlanta() {
    try { return (Number(localStorage.getItem("optracker.planta_giro")) || 0) % 4; } catch { return 0; }
}

/** A vista que aparece de fato (sem WebGL, o 3D cai na planta em SVG). */
function vistaEfetivaTurno() {
    if (turnoVista === "3d" && !suporte3dTurno().ok) return "planta";   // sem WebGL ou sem placa de vídeo: a planta em SVG
    return turnoVista;
}

/** O 3D abre aqui? Medido uma vez; sem placa de vídeo só abre se a pessoa pediu ("Abrir o 3D mesmo assim"). */
let turnoSuporte3d = null;
function suporte3dTurno() {
    if (!turnoSuporte3d) turnoSuporte3d = typeof planta3dSuporte === "function" ? planta3dSuporte() : { ok: false, motivo: "" };
    const s = turnoSuporte3d;
    return { ok: s.ok && (!s.software || planta3dForcado()), motivo: s.motivo, software: s.software };
}

/** Bonecos são ilustração (não contam pessoas): DESLIGADOS por padrão, para não serem lidos como dado. */
function lerBonecosPlanta() {
    try { return localStorage.getItem("optracker.planta_bonecos") === "1"; } catch { return false; }
}

function trocarVistaTurno(vista) {
    turnoVista = vista === "planta" || vista === "3d" ? vista : "cartoes";
    fecharBalaoPlanta();
    const nav = document.getElementById("turno-vistas");
    if (nav) nav.innerHTML = htmlVistasTurno();
    try { localStorage.setItem("optracker.turno_vista", turnoVista); } catch { /* sem armazenamento: vale até fechar */ }
    redesenharGradeTurno();
}

/** #/turno?planta=1&op=N (botão "Ver na planta" da OP): abre a planta com o caminho da OP. */
function lerCaminhoDoLinkPlanta() {
    const params = new URLSearchParams(location.hash.split("?")[1] || "");
    if (params.get("planta") === "1" && turnoVista === "cartoes") turnoVista = "planta";   // quem usa o 3D continua nele
    if (params.get("q")) turnoPesquisa = params.get("q");   // a ficha da máquina abre o Agora já nela
    const op = params.get("op");
    if (params.get("limpar") === "1") {   // "Tirar o caminho" que veio da pesquisa: a pesquisa sai junto
        turnoPesquisa = "";
        const campo = document.getElementById("turno-pesquisa");
        if (campo) campo.value = "";
    }
    plantaCaminho = null;
    if (op && !Planta.efetiva("")) plantaLocal = "matriz";   // as máquinas com nome no desenho são as de Planta Matriz
    if (op) carregarCaminhoPlanta(op, false);
}

function carregarCaminhoPlanta(op, daPesquisa) {
    plantaCaminho = { op, carregando: true, daPesquisa };
    Api.op(op).then((d) => {
        if (plantaCaminho?.op !== op) return;   // a pesquisa já mudou
        // 1ª produção do Produção em cada máquina, na ordem; a data de cada parada é o dia dessa 1ª produção.
        const primeira = new Map();
        (d.registros || []).filter((r) => r.tipo === "producao" && r.maquina && r.quando).forEach((r) => {
            if (!primeira.has(r.maquina) || r.quando < primeira.get(r.maquina)) primeira.set(r.maquina, r.quando);
        });
        const desenhadas = new Set(plantaDoDesenho().maquinas.filter((m) => !m.sem_nome).map((m) => m.producao));
        const daOp = new Map((d.maquinas || []).map((m) => [m.maquina, m]));
        const paradas = [...primeira].sort((a, b) => a[1].localeCompare(b[1])).map(([maquina, quando]) => {
            const m = daOp.get(maquina);
            return { maquina, quando, entrou: m ? m.producao_producao : null, boas: m ? m.pecas_boas : null, perda_pct: m ? m.perda_pct : null, unidade: m ? m.unidade : null };
        });
        plantaCaminho = { op, daPesquisa, fator: d.rendimento?.fator || null,
            paradas: paradas.filter((p) => desenhadas.has(p.maquina)), fora: paradas.filter((p) => !desenhadas.has(p.maquina)) };
    }).catch((erro) => {
        if (plantaCaminho?.op === op) plantaCaminho = daPesquisa ? null : { op, erro: erro.message };   // número digitado que não é OP: nada
    }).finally(redesenharGradeTurno);
}

function trocarModoPlanta(modo) {
    plantaModo = modo;
    fecharBalaoPlanta();
    redesenharGradeTurno();
}

function trocarPeriodoPlanta(periodo) {
    plantaPeriodo = periodo;
    fecharBalaoPlanta();
    redesenharGradeTurno();
}

function chaveCalorPlanta() {
    return `${plantaModo}|${plantaPeriodo}|${Planta.efetiva("")}`;
}

/** Perda % (ranking do Início) ou minutos parados (ranking da tela Paradas) por máquina no período. Uma vez por chave. */
async function carregarCalorPlanta() {
    const chave = chaveCalorPlanta();
    if (plantaModo === "agora" || plantaCalor[chave]) return;
    plantaCalor[chave] = { carregando: true };
    const comum = { periodo: plantaPeriodo, planta: Planta.efetiva(""), ranking_dimensao: "maquina", ranking_limite: 50 };
    try {
        const valores = {};
        if (plantaModo === "perda") {
            const d = await Api.painel({ ...comum, ranking_medida: "perda_pct" });
            d.ranking.itens.forEach((i) => { if (i.perda_pct !== null) valores[i.nome] = i.perda_pct; });
        } else {
            const d = await Api.paradas({ ...comum, ranking_medida: "total" });
            d.ranking.itens.forEach((i) => { valores[i.nome] = i.total; });
        }
        plantaCalor[chave] = { valores };
    } catch (erro) {
        plantaCalor[chave] = { erro: erro.status === 401 || erro.status === 403 ? "Entre no sistema para ver o período." : erro.message };
    }
    redesenharGradeTurno();
}

function valorCalorPlanta(v) {
    return plantaModo === "perda" ? pct2(v) : duracao(v);
}

/** Ponto (x, y) do desenho, a z de altura, na tela: [sx, sy]. */
function pontoIso(x, y, z) {
    return [Math.round((x - y) * PLANTA_COS), Math.round((x + y) / 2 - z)];
}

function cantosPlanta(r) {
    return [[r.x, r.y], [r.x + r.w, r.y], [r.x + r.w, r.y + r.h], [r.x, r.y + r.h]];
}

function poligonoPlanta(pts) {
    return pts.map(([a, b, c]) => pontoIso(a, b, c).join(",")).join(" ");
}

/** Caixa {x, y, w, h, z0, z1, tom}: as três faces que o observador vê. */
function caixaSvgPlanta(k) {
    const { x, y, w, h, z0, z1 } = k;
    return `<g class="planta-peca planta-peca-${k.tom}">
        <polygon class="planta-lado planta-lado-frente" points="${poligonoPlanta([[x, y + h, z0], [x + w, y + h, z0], [x + w, y + h, z1], [x, y + h, z1]])}"/>
        <polygon class="planta-lado planta-lado-direito" points="${poligonoPlanta([[x + w, y, z0], [x + w, y + h, z0], [x + w, y + h, z1], [x + w, y, z1]])}"/>
        <polygon class="planta-topo" points="${poligonoPlanta(cantosPlanta(k).map(([a, b]) => [a, b, z1]))}"/></g>`;
}

/** Coleta as faces de uma vista da planta, para juntá-las depois em poucos <path> (juntarFacesPlanta). giro = quartos
 * de volta (0 a 3) em torno do centro do galpão: as coordenadas são giradas ANTES da projeção (as caixas continuam
 * alinhadas aos eixos), então as faces visíveis e a ordem de pintura valem em qualquer vista. */
function coletaPlanta(giro) {
    const g = plantaDoDesenho().galpao, cx = g.x + g.w / 2, cy = g.y + g.h / 2;
    const gira = ([x, y, z]) => {
        const dx = x - cx, dy = y - cy;
        const [a, b] = [[dx, dy], [-dy, dx], [-dx, -dy], [dy, -dx]][giro];
        return [cx + a, cy + b, z];
    };
    const ret = (r) => {
        const c = cantosPlanta(r).map(([x, y]) => gira([x, y, 0]));
        const x = Math.min(...c.map((q) => q[0])), y = Math.min(...c.map((q) => q[1]));
        return { x, y, w: Math.max(...c.map((q) => q[0])) - x, h: Math.max(...c.map((q) => q[1])) - y };
    };
    const faces = [];
    const face = (classe, pts, fechar = true) => {   // pts já girados
        const tela = pts.map(([x, y, z]) => pontoIso(x, y, z));
        const xs = tela.map((q) => q[0]), ys = tela.map((q) => q[1]);
        faces.push({ classe, d: `M${tela.map((q) => q.join(",")).join("L")}${fechar ? "Z" : ""}`,
            caixa: [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)] });
    };
    return {
        gira, ret, faces,
        /** Caixa {x, y, w, h, z0, z1, tom} do desenho: as três faces que o observador vê. */
        caixa(k) {
            const { x, y, w, h } = ret(k), { z0, z1 } = k, t = `planta-peca-${k.tom}`;
            face(`planta-lado-frente ${t}`, [[x, y + h, z0], [x + w, y + h, z0], [x + w, y + h, z1], [x, y + h, z1]]);
            face(`planta-lado-direito ${t}`, [[x + w, y, z0], [x + w, y + h, z0], [x + w, y + h, z1], [x + w, y, z1]]);
            face(`planta-topo ${t}`, cantosPlanta({ x, y, w, h }).map(([a, b]) => [a, b, z1]));
        },
        /** Cilindro deitado (rolo, bobina) de `a` a `b` ([x, y, z] do eixo), raio r: 8 faces, só as que olham para o
         * observador (direção (1, 1, 1) nesta projeção) e a tampa do lado dele. */
        cilindro(a, b, r, tom) {
            a = gira(a); b = gira(b);
            const dx = b[0] - a[0], dy = b[1] - a[1], len = Math.hypot(dx, dy) || 1, n = [-dy / len, dx / len], lados = 8;
            const anel = (c) => Array.from({ length: lados }, (_, i) => {
                const t = 2 * Math.PI * i / lados;
                return [c[0] + n[0] * r * Math.cos(t), c[1] + n[1] * r * Math.cos(t), c[2] + r * Math.sin(t)];
            });
            const A = anel(a), B = anel(b);
            for (let i = 0; i < lados; i++) {
                const t = 2 * Math.PI * (i + .5) / lados, j = (i + 1) % lados;
                if ((n[0] + n[1]) * Math.cos(t) + Math.sin(t) <= 0) continue;
                const classe = Math.sin(t) > .5 ? "planta-topo" : n[0] * Math.cos(t) > n[1] * Math.cos(t) ? "planta-lado-direito" : "planta-lado-frente";
                face(`${classe} planta-peca-${tom}`, [A[i], A[j], B[j], B[i]]);
            }
            face(`planta-topo planta-peca-${tom}`, dx + dy > 0 ? B : A);
        },
        linha(pts, classe) { face(classe, pts.map(gira), false); },
        poligono(pts, classe) { face(classe, pts.map(gira)); },
    };
}

/** Junta as faces da mesma classe num <path> só, sem mudar o que fica na frente: uma face só entra num <path> anterior
 * se nada pintado depois dele cruza com ela (pelos retângulos na tela). */
function juntarFacesPlanta(faces) {
    const grupos = [];
    const cruza = (a, b) => a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3];
    faces.forEach((f) => {
        for (let i = grupos.length - 1; i >= 0; i--) {
            const g = grupos[i];
            if (g.classe === f.classe) {
                g.d += f.d;
                g.caixa = [Math.min(g.caixa[0], f.caixa[0]), Math.min(g.caixa[1], f.caixa[1]), Math.max(g.caixa[2], f.caixa[2]), Math.max(g.caixa[3], f.caixa[3])];
                return;
            }
            if (cruza(g.caixa, f.caixa)) break;
        }
        grupos.push({ ...f });
    });
    return grupos.map((g) => `<path class="${g.classe}" d="${g.d}"/>`).join("");
}

/** Detalhes que dão a cara de cada tipo de máquina, pelo SETOR do Produção (nunca pelo nome): rolos, pilhas de folhas,
 * passarela, tampa da platina, painel, correias, bobina, lâmina. Coordenadas locais: u ao longo do lado maior, v na largura.
 * F = coletaPlanta da vista. */
function detalhesPlanta(setor, m, pecas, F) {
    if (m.producao === PLANTA_LAB_TINTAS) return detalhesLabTintasPlanta(m, F);
    const comprida = m.w >= m.h, L = Math.max(m.w, m.h), S = Math.min(m.w, m.h);
    const P = (u, v, z) => (comprida ? [m.x + u, m.y + v, z] : [m.x + v, m.y + u, z]);
    const caixa = (u0, u1, v0, v1, z0, z1, tom) => {
        const [x1, y1] = P(u0, v0, 0), [x2, y2] = P(u1, v1, 0);
        F.caixa({ x: Math.min(x1, x2), y: Math.min(y1, y2), w: Math.abs(x2 - x1), h: Math.abs(y2 - y1), z0, z1, tom });
    };
    const local = pecas.filter((k) => k.tom === "c" && k.z0 === 0).map((k) => {
        const u0 = comprida ? k.x - m.x : k.y - m.y, v0 = comprida ? k.y - m.y : k.x - m.x;
        const u1 = u0 + (comprida ? k.w : k.h), v1 = v0 + (comprida ? k.h : k.w);
        return { u0, u1, v0, v1, uc: (u0 + u1) / 2, z1: k.z1, area: k.w * k.h };
    }).sort((a, b) => a.uc - b.uc);
    if (!local.length) return;
    const pilha = (k) => [0, 1, 2].forEach((i) => {
        const fu = (k.u1 - k.u0) * .18, fv = (k.v1 - k.v0) * .18;
        caixa(k.u0 + fu, k.u1 - fu, k.v0 + fv, k.v1 - fv, k.z1 + 2 + i * 10, k.z1 + 9 + i * 10, "p");
    });
    const rolo = (k, r, tom) => F.cilindro(P(k.uc, k.v0 + 12, k.z1 + r), P(k.uc, k.v1 - 12, k.z1 + r), r, tom);
    const pontas = local.filter((k) => k.uc < L * .15 || k.uc > L * .85), meio = local.filter((k) => !pontas.includes(k));
    const maior = local.reduce((a, b) => (b.area > a.area ? b : a));
    if (F.detalhado && setor !== "Impressoras") detalhesMaquina3d(setor, local, maior, L, S, caixa, P, F);
    if (setor === "Impressoras") {
        pontas.forEach(pilha);
        if (!meio.length) return;
        const u0 = Math.min(...meio.map((k) => k.u0)), u1 = Math.max(...meio.map((k) => k.u1)), v = S - 4;
        const vaos = Math.max(1, Math.round((u1 - u0) / 150));
        // Uma torre a cada ~2 m (~150 unidades): um rolo aparente no alto de cada uma.
        for (let i = 0; i < vaos; i++) {
            const u = u0 + (u1 - u0) * (i + .5) / vaos;
            const k = meio.filter((q) => q.u0 <= u && u <= q.u1).reduce((a, b) => (!a || b.z1 > a.z1 ? b : a), null);
            if (k) F.cilindro(P(u, k.v0 + 14, k.z1 + 20), P(u, k.v1 - 14, k.z1 + 20), 20, "e");
        }
        caixa(u0, u1, S - 26, S - 2, 60, 66, "e");
        F.linha([P(u0, v, 130), P(u1, v, 130)], "planta-corrimao");
        for (let i = 0; i <= Math.max(1, vaos); i++) F.linha([P(u0 + (u1 - u0) * i / Math.max(1, vaos), v, 66), P(u0 + (u1 - u0) * i / Math.max(1, vaos), v, 130)], "planta-corrimao");
        if (F.detalhado) detalhesImpressora3d(local, pontas, meio, u0, u1, vaos, L, S, caixa, P, F);
        return;
    }
    if (setor === "Corte e vinco") {
        const fu = (maior.u1 - maior.u0) * .15, fv = (maior.v1 - maior.v0) * .15, uc = maior.uc;
        pilha(local[0]);
        caixa(maior.u0 + fu, maior.u1 - fu, maior.v0 + fv, maior.v1 - fv, maior.z1, maior.z1 + 26, "c");
        caixa(maior.u0 + fu * .8, maior.u1 - fu * .8, maior.v0 + fv * .8, maior.v1 - fv * .8, maior.z1 + 26, maior.z1 + 32, "e");
        caixa(uc - 8, uc + 8, S - 22, S - 8, 0, 100, "e");
        F.poligono([P(uc - 32, S - 34, 132), P(uc + 32, S - 34, 132), P(uc + 32, S - 6, 104), P(uc - 32, S - 6, 104)], "planta-tela");
        return;
    }
    if (setor === "Colagem") {
        pilha(local[0]);
        local.filter((k) => k.uc > L * .55).forEach((k) => [.3, .5, .7].forEach((f) => {
            const v = k.v0 + (k.v1 - k.v0) * f;
            F.linha([P(k.u0 + 8, v, k.z1 + 1), P(k.u1 - 8, v, k.z1 + 1)], "planta-correia");
        }));
        return;
    }
    if (setor === "Laminadora" || setor === "Cortadeira") {
        const k = local[0], r = Math.min(70, S * .35);
        if (!F.detalhado) F.cilindro(P(k.uc, k.v0 + 6, k.z1 + r), P(k.uc, k.v1 - 6, k.z1 + r), r, "p");   // no 3D a bobina fica no desbobinador
        meio.slice(0, 3).forEach((q) => rolo(q, 14, "e"));
        pilha(local[local.length - 1]);
        return;
    }
    if (setor === "Guilhotina") {
        const portico = local.reduce((a, b) => (b.z1 > a.z1 ? b : a)), v = portico.v1 + 1, z = portico.z1;
        pilha(maior);
        F.poligono([P(portico.u0, v, z - 12), P(portico.u1, v, z - 42), P(portico.u1, v, z - 62), P(portico.u0, v, z - 32)], "planta-lamina");
    }
}

/** As outras máquinas em 3D (pedido do usuário, 2026-11-25: "bem fiel... para impressionar"): só no 3D (F.detalhado),
 * pelo SETOR do Produção (nunca pelo nome da máquina). Corte e vinco: alimentador e saída com pilha e cabeçote, volante de
 * acionamento, janelas de proteção e o painel com a tela. Colagem: blanks escalonados no alimentador, trilhos laterais,
 * coleiro, proteções da dobra, painel e os cartuchos saindo na prensa. Laminadora/Cortadeira: a bobina no desbobinador
 * (a ponta livre do desenho), rolos ao longo da máquina, a faca rotativa e a pilha de folhas cortadas (a laminadora
 * ganha a bobina do filme). Guilhotina: pórtico com a lâmina, mesas laterais e a tela. */
function detalhesMaquina3d(setor, local, maior, L, S, caixa, P, F) {
    const ini = local[0], fim = local[local.length - 1];
    const pilhaAlta = (k, n, base = k.z1) => {
        const fu = (k.u1 - k.u0) * .2, fv = (k.v1 - k.v0) * .2;
        for (let i = 0; i < n; i++) caixa(k.u0 + fu, k.u1 - fu, k.v0 + fv, k.v1 - fv, base + 2 + i * 10, base + 9 + i * 10, "p");
    };
    const painel = (u, v) => {   // coluna com a tela do operador
        caixa(u - 5, u + 5, v - 5, v + 5, 0, 105, "e");
        caixa(u - 26, u + 26, v - 4, v + 4, 105, 140, "g");
    };
    if (setor === "Corte e vinco") {
        pilhaAlta(ini, 6);
        caixa(ini.u0 + 6, ini.u1 - 6, ini.v0 + 6, ini.v1 - 6, ini.z1 + 72, ini.z1 + 82, "e");   // cabeçote do alimentador
        [ini.v0 + 6, ini.v1 - 12].forEach((v) => caixa(ini.u0 + 4, ini.u0 + 10, v, v + 6, ini.z1, ini.z1 + 82, "e"));
        if (fim !== ini) pilhaAlta(fim, 5);
        const z = maior.z1, du = maior.u1 - maior.u0;
        [.25, .5, .75].forEach((f) => caixa(maior.u0 + du * f - du * .1, maior.u0 + du * f + du * .1, maior.v1 - 1, maior.v1 + 4, z * .35, z * .7, "p"));   // janelas
        F.cilindro(P(maior.u0 + du * .62, maior.v0 - 10, z * .55), P(maior.u0 + du * .62, maior.v0 - 2, z * .55), Math.min(55, z * .3), "e");   // volante
        caixa(maior.u0 + du * .2, maior.u1 - du * .2, maior.v0 + 10, maior.v1 - 10, z + 32, z + 40, "g");   // tampa da platina
        painel(maior.u0 + du * .5, S - 15);
        return;
    }
    if (setor === "Colagem") {
        for (let i = 0; i < 7; i++) {   // blanks escalonados no alimentador
            const u = ini.u0 + 10 + i * ((ini.u1 - ini.u0 - 20) / 7);
            caixa(u, u + (ini.u1 - ini.u0) / 7 + 6, ini.v0 + 4, ini.v1 - 4, ini.z1, ini.z1 + 22 - i * 2.5, "p");
        }
        const dobra = local.filter((k) => k.uc > ini.u1 && k !== fim);
        if (dobra.length) {
            const u0 = Math.min(...dobra.map((k) => k.u0)), u1 = Math.max(...dobra.map((k) => k.u1));
            const v0 = Math.min(...dobra.map((k) => k.v0)), v1 = Math.max(...dobra.map((k) => k.v1)), z = Math.max(...dobra.map((k) => k.z1));
            [v0 - 6, v1].forEach((v) => caixa(u0, u1, v, v + 6, z, z + 8, "e"));   // trilhos laterais
            for (let u = u0 + 40; u < u1 - 20; u += 90) [v0 - 6, v1].forEach((v) => caixa(u, u + 6, v, v + 6, 0, z + 8, "e"));
            const uc = u0 + (u1 - u0) * .35;
            F.cilindro(P(uc, v1 + 18, z), P(uc, v1 + 18, z + 34), 14, "p");   // coleiro
            caixa(uc - 4, uc + 4, v1, v1 + 18, z + 18, z + 24, "e");
            caixa(u0 + (u1 - u0) * .5, u0 + (u1 - u0) * .85, v0 - 10, v0 - 6, z * .45, z + 20, "p");   // proteção da dobra
            painel(u0 + (u1 - u0) * .2, Math.min(S - 8, v1 + 40));
        }
        if (fim) for (let i = 0; i < 8; i++) {   // cartuchos saindo na prensa
            const u = fim.u0 + 8 + i * ((fim.u1 - fim.u0 - 16) / 8);
            caixa(u, u + 6, fim.v0 + 10, fim.v1 - 10, fim.z1, fim.z1 + 18, "p");
        }
        return;
    }
    if (setor === "Laminadora" || setor === "Cortadeira") {
        const r = Math.min(62, S * .38), u = Math.max(r + 6, ini.u0 - r - 12);   // a bobina na ponta livre, antes do corpo
        F.cilindro(P(u, 14, r + 4), P(u, S - 14, r + 4), r, "p");
        F.cilindro(P(u, 2, r + 4), P(u, S - 2, r + 4), 9, "e");   // eixo
        [6, S - 14].forEach((v) => caixa(u - 10, u + 10, v, v + 8, 0, r + 14, "e"));   // cavaletes
        if (setor === "Laminadora") {
            F.cilindro(P(ini.u0 + 40, 24, ini.z1 + 46), P(ini.u0 + 40, S - 24, ini.z1 + 46), 24, "p");   // bobina do filme
            [24, S - 32].forEach((v) => caixa(ini.u0 + 34, ini.u0 + 46, v, v + 8, ini.z1, ini.z1 + 52, "e"));
        }
        const corpo = local.filter((k) => k.z1 <= maior.z1 + 1 && k.u1 - k.u0 > 200);
        const c0 = corpo.length ? Math.min(...corpo.map((k) => k.u0)) : ini.u0, c1 = corpo.length ? Math.max(...corpo.map((k) => k.u1)) : fim.u1;
        const zc = corpo.length ? Math.max(...corpo.map((k) => k.z1)) : maior.z1;
        for (let x = c0 + 30; x < c1 - 120; x += 64) F.cilindro(P(x, 22, zc + 8), P(x, S - 22, zc + 8), 8, "e");   // rolos
        F.cilindro(P(c1 - 80, 18, zc + 22), P(c1 - 80, S - 18, zc + 22), 22, "g");   // faca rotativa
        caixa(c1 - 110, c1 - 50, 12, S - 12, zc + 22, zc + 46, "e");
        pilhaAlta({ u0: c1 - 50, u1: c1 + 10, v0: 20, v1: S - 20, z1: 0 }, 7, 0);   // folhas cortadas
        return;
    }
    if (setor === "Guilhotina") {
        const k = maior, z = k.z1, ub = k.u0 + (k.u1 - k.u0) * .42;
        [k.v0 + 8, k.v1 - 22].forEach((v) => caixa(ub - 14, ub + 14, v, v + 14, z, z + 110, "e"));   // colunas do pórtico
        caixa(ub - 16, ub + 16, k.v0 + 6, k.v1 - 6, z + 110, z + 136, "e");   // viga
        caixa(ub - 3, ub + 3, k.v0 + 22, k.v1 - 22, z + 30, z + 110, "g");    // lâmina
        caixa(k.u0 - 40, k.u0, k.v0 + 10, k.v1 - 10, z - 8, z, "c");          // mesas laterais
        caixa(k.u1, k.u1 + 40, k.v0 + 10, k.v1 - 10, z - 8, z, "c");
        caixa(ub + 24, ub + 70, k.v1 - 6, k.v1, z + 50, z + 90, "g");         // tela
        return;
    }
    // Destaque 01 e o que não tem setor no desenho: pilhas nas pontas e janelas de proteção, sem inventar o tipo.
    pilhaAlta(ini, 4);
    if (fim !== ini) pilhaAlta(fim, 4);
    const du = maior.u1 - maior.u0;
    [.3, .7].forEach((f) => caixa(maior.u0 + du * f - du * .12, maior.u0 + du * f + du * .12, maior.v1 - 1, maior.v1 + 4, maior.z1 * .35, maior.z1 * .7, "p"));
}

/** Impressora offset em 3D (pedido do usuário, 2026-11-24: "mais detalhes nas máquinas... partir pras impressoras"): só
 * no 3D (F.detalhado), a planta em SVG continua leve. Alimentador com o cabeçote de sucção sobre a pilha (u baixo, onde
 * fica o boneco "produzindo"), torres com o topo arredondado, a proteção dos rolos de tinta e o vão escuro entre elas,
 * passarela com pés e escada, saída com a pilha alta e a mesa de comando ao lado. Peças nos mesmos tons da máquina. */
function detalhesImpressora3d(local, pontas, meio, u0, u1, vaos, L, S, caixa, P, F) {
    const du = (u1 - u0) / vaos;
    const corpo = (u) => meio.filter((q) => q.u0 <= u && u <= q.u1).reduce((a, b) => (!a || b.z1 > a.z1 ? b : a), null);
    for (let i = 0; i < vaos; i++) {
        const uc = u0 + du * (i + .5), k = corpo(uc);
        if (!k) continue;
        const r = du * .4;
        F.cilindro(P(uc, k.v0 + 6, k.z1 - r * .5), P(uc, k.v1 - 6, k.z1 - r * .5), r, "c");   // o topo arredondado da torre
        caixa(uc - du * .3, uc + du * .3, k.v1 - 2, k.v1 + 5, k.z1 * .55, k.z1 * .9, "p");     // proteção dos rolos de tinta
        caixa(uc - du * .3, uc + du * .3, k.v0 - 5, k.v0 + 2, k.z1 * .55, k.z1 * .9, "p");
        if (i) {   // o vão escuro entre duas torres
            const ub = u0 + du * i;
            caixa(ub - 3, ub + 3, k.v0 - 3, k.v1 + 3, 16, k.z1 + 4, "g");
        }
    }
    for (let i = 0; i <= vaos; i++) caixa(u0 + du * i - 3, u0 + du * i + 3, S - 17, S - 11, 0, 60, "e");   // pés da passarela
    [0, 1, 2, 3].forEach((s) => caixa(u0 - 48 + s * 12, u0, S - 26, S - 2, 0, 15 * (s + 1), "e"));   // escada
    const alim = pontas.find((k) => k.uc < L / 2), saida = pontas.find((k) => k.uc > L / 2);
    if (alim) {   // alimentador: mais folhas e o cabeçote de sucção num pórtico
        const fu = (alim.u1 - alim.u0) * .18, fv = (alim.v1 - alim.v0) * .18;
        [3, 4].forEach((n) => caixa(alim.u0 + fu, alim.u1 - fu, alim.v0 + fv, alim.v1 - fv, alim.z1 + 2 + n * 10, alim.z1 + 9 + n * 10, "p"));
        caixa(alim.u0 + fu * .6, alim.u1 - fu * .6, alim.v0 + fv * .6, alim.v1 - fv * .6, alim.z1 + 58, alim.z1 + 70, "e");
        [alim.v0 + fv * .6, alim.v1 - fv * .6 - 6].forEach((v) => caixa(alim.u0 + 4, alim.u0 + 10, v, v + 6, alim.z1, alim.z1 + 70, "e"));
    }
    if (saida) {   // saída: a pilha alta e a mesa de comando ao lado, com a tela
        const fu = (saida.u1 - saida.u0) * .18, fv = (saida.v1 - saida.v0) * .18;
        [3, 4, 5].forEach((n) => caixa(saida.u0 + fu, saida.u1 - fu, saida.v0 + fv, saida.v1 - fv, saida.z1 + 2 + n * 10, saida.z1 + 9 + n * 10, "p"));
        const mu = Math.min(L - 20, saida.u1 - 10);
        caixa(mu - 90, mu, S - 44, S - 12, 0, 66, "e");
        caixa(mu - 80, mu - 10, S - 40, S - 34, 66, 104, "g");
    }
}

/* Bonecos: ilustração. Um por máquina com código ABERTO no Produção (produzindo = no alimentador, balançando; setup = anda
 * em volta; parada = parado ao lado) e alguns andando nos corredores. Não contam pessoas. */
const PLANTA_BONECOS_MAX = 40;
const PLANTA_BONECOS_CORREDOR = 6;
/* Unidades do desenho por segundo: um passo (perna ±18°, ~50 unidades) a cada 0,7 s, igual ao ciclo do CSS (1,4 s = 2 passos). */
const PLANTA_BONECO_VELOCIDADE = 70;

/* O boneco (todos os <use> reaproveitam um símbolo): de 3/4, olhando para a direita; uniforme azul com a GOLA na cor do
 * setor (pedido do usuário, 2026-11-24: colagem laranja, corte e vinco vermelha, impressoras verde; ilustração, exceção da
 * convenção de cores como a pele), calça azul, botina e a touca branca (sem capacete nem boné: pedido do usuário, 2026-11-24). Pernas e braços são grupos que o CSS gira pela variável
 * que o <use> herda (--perna, --braco, --gesto): o passo custa zero elementos a mais. Variantes: `careca` (o rapaz do
 * laboratório de tintas: moreno, de óculos, cavanhaque e jaleco azul claro) e `manco` (a canela de trás torta e o corpo que afunda num
 * passo, --manca). */
function svgBonecoPlanta(id, { careca = false, manco = false, jaleco = careca, gordinho = false, papel = false, barba = false } = {}) {
    const botina = `<path class="planta-boneco-botina" d="M-8 -9h13a6 6 0 0 1 6 6v3h-19z"/>`;
    const pernaB = manco
        ? `<rect class="planta-boneco-calca-tras" x="-7" y="-64" width="11" height="34" rx="4"/><g transform="rotate(28 -1.5 -33)"><rect class="planta-boneco-calca-tras" x="-7" y="-37" width="11" height="31" rx="4"/>${botina}</g>`
        : `<rect class="planta-boneco-calca-tras" x="-7" y="-64" width="11" height="58" rx="4"/>${botina}`;
    // Touca branca em todos (pedido do usuário, 2026-11-24: "andamos com aquelas touquinhas brancas... para não cair pelo")
    // e a barbeira, que só aparece em quem tem a classe planta-com-barbeira (--barbeira: 1).
    const cabeca = `<ellipse class="planta-boneco-pele" cx="4" cy="-135" rx="9" ry="10"/>
        ${gordinho ? `<g class="planta-boneco-oculos-claro"><rect x="-4" y="-139" width="8" height="6" rx="2"/><rect x="5" y="-139" width="8" height="6" rx="2"/><path d="M4 -137h1M-4 -137l-3 -1M13 -137l3 -1"/></g>` : careca ? `<rect class="planta-boneco-oculos" x="5" y="-137" width="10" height="3.5" rx="1.5"/><path class="planta-boneco-oculos" d="M4 -130q5 5 10 -1v4q-5 5 -10 0z"/>` : ""}
        <path class="planta-boneco-barbeira" d="M1 -133q7 2 14 -1q0 9 -7 10q-6 0 -7 -9z"/>
        ${barba ? `<path class="planta-boneco-barba" d="M-4 -132q8 3 17 0q2 6 -1 11l-6 6q-2 2-5 0l-5-6q-3-5 0-11z"/>` : ""}
        <path class="planta-boneco-touca" d="M-7 -137q-1 -12 11 -13q13 1 12 13q-11 3 -23 0z"/>`;
    const corpo = `<path class="planta-boneco-camisa" d="${gordinho ? "M-13 -112q0-8 8-8h12q8 0 8 8v8q18 6 18 20q0 20-26 20h-20z" : `M-13 -112q0-8 8-8h12q8 0 8 8v${jaleco ? "78h-30l2-2" : "50h-28"}z`}"/>
        ${jaleco ? `<path class="planta-boneco-abertura" d="M1 -112v76"/>` : `<rect class="planta-boneco-botina" x="-13" y="-66" width="28" height="4"/>`}<rect class="planta-boneco-pele" x="-1" y="-127" width="8" height="9" rx="2"/>
        <path class="planta-boneco-gola" d="M-10 -122h24l-5 9-7-5-7 5z"/>${cabeca}
        <g class="planta-boneco-parte planta-boneco-braco planta-boneco-braco-a"><rect class="planta-boneco-pele" x="0" y="-100" width="7" height="28" rx="3.5"/><rect class="planta-boneco-manga" x="-1" y="-114" width="9" height="18" rx="4.5"/><circle class="planta-boneco-pele" cx="3.5" cy="-70" r="4.5"/>${papel ? `<g class="planta-boneco-papel"><path d="M4 -86h12v15H4zM12 -86v4h4"/><path d="M6 -80h7M6 -77h7"/></g>` : ""}</g>`;
    return `<g id="${id}" transform="scale(1.4)"><ellipse class="planta-boneco-sombra" cx="2" rx="22" ry="7"/>
    <g class="planta-boneco-parte planta-boneco-perna planta-boneco-perna-b">${pernaB}</g>
    <g class="planta-boneco-parte planta-boneco-braco planta-boneco-braco-b"><rect class="planta-boneco-pele-tras" x="-8" y="-98" width="7" height="26" rx="3.5"/><rect class="planta-boneco-manga-tras" x="-9" y="-112" width="9" height="17" rx="4.5"/><circle class="planta-boneco-pele" cx="-4.5" cy="-70" r="4.5"/></g>
    <g class="planta-boneco-parte planta-boneco-perna planta-boneco-perna-a"><rect class="planta-boneco-calca" x="-3" y="-64" width="11" height="58" rx="4"/>${botina.replace("M-8", "M-4")}</g>
    ${manco ? `<g class="planta-boneco-parte planta-boneco-corpo">${corpo}</g>` : corpo}</g>`;
}
const SVG_BONECO_PLANTA = svgBonecoPlanta("planta-boneco") + svgBonecoPlanta("planta-boneco-careca", { careca: true })
    + svgBonecoPlanta("planta-boneco-manco", { manco: true }) + svgBonecoPlanta("planta-boneco-jaleco", { jaleco: true })
    + svgBonecoPlanta("planta-boneco-lider-corte", { gordinho: true })
    + svgBonecoPlanta("planta-boneco-lider-colagem", { barba: true })
    + svgBonecoPlanta("planta-boneco-jaleco-pcp", { jaleco: true, papel: true });

/** Classe da gola pelo nome do setor do Produção (as palavras do nome, nunca o nome da máquina); outro setor = gola azul. */
function golaPlanta(setor) {
    const t = textoTurno(setor);
    return /colag/.test(t) ? " planta-gola-colagem" : /corte/.test(t) ? " planta-gola-corte" : /impress|offset/.test(t) ? " planta-gola-impressora" : "";
}

/* Empilhadeiras e paletes (pedido do usuário, 2026-11-24: "empilhadeiras andando na área de trás das impressoras... paletes
 * nos bolsões"). Ilustração, como os bonecos: não vêm do Produção. Empilhadeira = um símbolo só (amarela a pedido do usuário,
 * 2026-11-24: exceção da convenção de cores, como a pele dos bonecos), em isometria com os garfos para +x; anda ida e volta nos trechos de `empilhadeiras` do
 * layout, leva a carga num sentido e volta vazia. Paletes = pilhas fixas (base cinza, carga em filme) nos bolsões. */
const PLANTA_EMPILHADEIRA_VELOCIDADE = 110;   // unidades do desenho por segundo (~1,6 m/s)

/** Caixas {x, y, w, h, z0, z1, tom} em volta de (0, 0) projetadas sem giro, de trás para a frente: os <path> juntados. */
function facesSoltasPlanta(caixas) {
    const F = coletaPlanta(0), g = plantaDoDesenho().galpao, cx = g.x + g.w / 2, cy = g.y + g.h / 2;
    [...caixas].sort((a, b) => a.x + a.w / 2 + a.y + a.h / 2 - (b.x + b.w / 2 + b.y + b.h / 2) || a.z0 - b.z0)
        .forEach((k) => F.caixa({ ...k, x: k.x + cx, y: k.y + cy }));   // giro 0 = identidade; o centro só desfaz a conta do giro
    const [ox, oy] = pontoIso(cx, cy, 0);
    return `<g transform="translate(${-ox} ${-oy})">${juntarFacesPlanta(F.faces)}</g>`;
}

/** As peças da empilhadeira em volta de (0, 0), garfos para +x (o SVG e o 3D usam as mesmas). */
const PECAS_EMPILHADEIRA_PLANTA = (() => {
    const c = (x, y, w, h, z0, z1, tom) => ({ x, y, w, h, z0, z1, tom });
    const maquina = [
        c(-70, -38, 20, 76, 14, 78, "e"),                          // contrapeso
        c(-50, -38, 100, 76, 14, 62, "c"),                         // corpo
        c(-30, -26, 36, 52, 62, 84, "g"),                          // banco
        ...[[-44, -36], [-44, 30], [22, -36], [22, 30]].map(([x, y]) => c(x, y, 6, 6, 62, 148, "g")),   // colunas da proteção
        c(-46, -38, 76, 76, 148, 154, "g"),                        // teto
        ...[[-56, -40], [-56, 34], [26, -40], [26, 34]].map(([x, y]) => c(x, y, 28, 6, 0, 26, "g")),    // rodas
        c(56, -34, 8, 10, 6, 170, "e"), c(56, 24, 8, 10, 6, 170, "e"),   // torre
        c(64, -30, 6, 60, 8, 56, "g"),                             // placa dos garfos
        c(70, -26, 80, 9, 6, 11, "g"), c(70, 17, 80, 9, 6, 11, "g"),     // garfos
    ];
    const carga = [c(72, -40, 76, 80, 11, 23, "g"), c(76, -36, 68, 72, 23, 92, "p")];   // palete + carga em filme
    return { maquina, carga };
})();

const SVG_EMPILHADEIRA_PLANTA = (() => {
    const { maquina, carga } = PECAS_EMPILHADEIRA_PLANTA;
    return `<g id="planta-empilhadeira"><ellipse class="planta-boneco-sombra" cx="0" cy="8" rx="120" ry="46"/>${facesSoltasPlanta(maquina)}
        <g class="planta-empilhadeira-carga">${facesSoltasPlanta(carga)}</g></g>`;
})();

function htmlEmpilhadeiraPlanta([a, b], giro, i) {
    const F = coletaPlanta(giro);
    const [x, y] = pontoIso(...F.gira([...a, 0])), [x2, y2] = pontoIso(...F.gira([...b, 0]));
    const dx = x2 - x, dy = y2 - y, f = Math.sign(dx) === Math.sign(dy) ? 1 : -1;   // pelo eixo y do desenho = espelhado
    const dur = 2 * Math.hypot(a[0] - b[0], a[1] - b[1]) / PLANTA_EMPILHADEIRA_VELOCIDADE / .76;   // 24% do ciclo parado nas pontas
    const atraso = (i * 7.7) % dur;
    return `<use class="planta-empilhadeira" href="#planta-empilhadeira" style="--bx:${x}px;--by:${y}px;--x1:${dx}px;--y1:${dy}px;--f1:${f};--dur:${dur.toFixed(1)}s;--atraso:-${atraso.toFixed(1)}s"/>`;
}

/** Paletes de um bolsão: grade fixa (sempre a mesma), ~85% das vagas, 1 a 3 cargas; nunca em cima de máquina
 * (o nome do bolsão é escrito por cima deles, com contorno). */
function paletesDoBolsaoPlanta(area, F) {
    const p = plantaDoDesenho(), W = 84, H = 70, passo = [96, 82], folga = 30;
    const livre = (x, y) => !p.maquinas.some((m) => x + W > m.x - folga && x < m.x + m.w + folga && y + H > m.y - folga && y < m.y + m.h + folga);
    const nx = Math.floor((area.w - 16 + passo[0] - W) / passo[0]), ny = Math.floor((area.h - 16 + passo[1] - H) / passo[1]);
    const x0 = area.x + (area.w - (nx * passo[0] - passo[0] + W)) / 2, y0 = area.y + (area.h - (ny * passo[1] - passo[1] + H)) / 2;
    for (let i = 0; i < nx; i++) for (let j = 0; j < ny; j++) {
        const sorte = (Math.sin((area.x + i * 31) * 12.9898 + (area.y + j * 17) * 78.233) * 43758.5453) % 1;
        const r = Math.abs(sorte), x = x0 + i * passo[0], y = y0 + j * passo[1];
        if (r > .85 || !livre(x, y)) continue;
        const niveis = 1 + Math.floor(r * 7) % 3;
        F.caixa({ x, y, w: W, h: H, z0: 0, z1: 12, tom: "e" });
        F.caixa({ x: x + 4, y: y + 4, w: W - 8, h: H - 8, z0: 12, z1: 12 + niveis * 30, tom: "p" });
    }
}

/* Cenário (pedido do usuário, 2026-11-24, com a planta marcada): o estoque de paletes empilhados bem alto, a sala em cima
 * do descarte (o andar de cima meio transparente, para não tapar as NovaCut) e as bobinas grandes empilhadas. Ilustração,
 * como os paletes dos bolsões; posições em `cenario` do layout. Cada peça é desenhada de trás para a frente nesta vista. */
function cenarioPlanta(p) {
    const c = p.cenario || {};
    return [
        ...(c.paletes || []).map((r) => ({ ...r, alto: 9 * 52, titulo: "Estoque de paletes", desenhar: (F) => pilhasDePaletesPlanta(r, F) })),
        ...(c.sala ? [{ ...c.sala, alto: 420, titulo: "Sala (em cima) e descarte (embaixo)", desenhar: (F, giro) => salaPlanta(c.sala, F, giro) }] : []),
        ...(c.bobinas || []).map((r) => ({ ...r, alto: 4 * r.raio, titulo: "Bobinas", desenhar: (F) => bobinasPlanta(r, F) })),
    ];
}

/** Desenha as caixas na ordem desta vista (de trás para a frente, de baixo para cima). */
function caixasEmOrdemPlanta(caixas, F) {
    const fundo = (k) => { const [x, y] = F.gira([k.x + k.w / 2, k.y + k.h / 2, 0]); return x + y; };
    [...caixas].sort((a, b) => fundo(a) - fundo(b) || a.z0 - b.z0).forEach((k) => F.caixa(k));
}

function pilhasDePaletesPlanta(r, F) {
    const W = 84, H = 70, passo = 100, caixas = [];
    for (let i = 0; i < Math.floor((r.w + passo - W) / passo); i++) {
        const x = r.x + i * passo, y = r.y + (r.h - H) / 2;
        const niveis = 6 + Math.floor(Math.abs(Math.sin((x + r.y) * 12.9898) * 43758.5453) % 4);   // 6 a 9, sempre os mesmos
        for (let n = 0; n < niveis; n++) {
            caixas.push({ x, y, w: W, h: H, z0: n * 52, z1: n * 52 + 10, tom: "e" }, { x: x + 4, y: y + 4, w: W - 8, h: H - 8, z0: n * 52 + 10, z1: n * 52 + 52, tom: "p" });
        }
    }
    caixasEmOrdemPlanta(caixas, F);
    return juntarFacesPlanta(F.faces);
}

function salaPlanta(r, F, giro) {
    const k = (x, y, w, h, z0, z1, tom) => ({ x: r.x + x, y: r.y + y, w, h, z0, z1, tom });
    const T = 230, P = 248, teto = 400;   // laje, piso da sala e teto
    // Embaixo: o descarte (caçambas com o refugo por cima) e os pilares.
    caixasEmOrdemPlanta([
        ...[40, 250, 460].flatMap((x) => [k(x, 60, 170, 120, 0, 70, "e"), k(x + 8, 68, 154, 104, 70, 82, "p")]),
        ...[[0, 0], [r.w - 16, 0], [0, r.h - 16], [r.w - 16, r.h - 16]].map(([x, y]) => k(x, y, 16, 16, 0, T, "g")),
    ], F);
    const embaixo = juntarFacesPlanta(F.faces);
    // Em cima: laje, duas mesas com monitor, paredes com a faixa das janelas (vidro escuro) e o teto.
    const G = F.nova ? F.nova() : coletaPlanta(giro), e = 10;
    caixasEmOrdemPlanta([
        k(0, 0, r.w, r.h, T, P, "c"),
        k(80, 60, 160, 70, P, P + 40, "c"), k(140, 70, 40, 8, P + 40, P + 72, "g"),
        k(380, 60, 160, 70, P, P + 40, "c"), k(440, 70, 40, 8, P + 40, P + 72, "g"),
        ...[[0, 0, r.w, e], [0, 0, e, r.h], [0, r.h - e, r.w, e], [r.w - e, 0, e, r.h]].flatMap(([x, y, w, h]) => [
            k(x, y, w, h, P, P + 50, "p"), k(x, y, w, h, P + 50, P + 120, "g"), k(x, y, w, h, P + 120, teto, "p")]),
        k(-10, -10, r.w + 20, r.h + 20, teto, teto + 10, "e"),
    ], G);
    return `${embaixo}<g class="planta-sala-alto">${juntarFacesPlanta(G.faces)}</g>`;
}

function bobinasPlanta(r, F) {
    const cx = r.x + r.w / 2, a = r.y + 10, b = r.y + r.h - 10, R = r.raio;
    const soma = (y) => { const [x, yy] = F.gira([cx, y, 0]); return x + yy; };
    const ponta = soma(b) > soma(a) ? b : a, fora = ponta === b ? 4 : -4;   // a tampa que o observador vê
    [R, 3 * R].forEach((z) => {   // uma em cima da outra
        F.cilindro([cx, a, z], [cx, b, z], R, "p");
        F.cilindro([cx, ponta, z], [cx, ponta + fora, z], R * .22, "e");   // a ponta do tubete
    });
    return juntarFacesPlanta(F.faces);
}

/** O rapaz do laboratório de tintas (careca, moreno, de óculos, mexendo na bancada) e o operador que anda mancando pelas
 * impressoras (pedido do usuário, 2026-11-24). Ilustração: aparecem com os bonecos, como os do corredor. */
function personagensPlanta(F) {
    const p = plantaDoDesenho(), lab = p.maquinas.find((m) => m.producao === PLANTA_LAB_TINTAS), saida = [];
    if (lab) {
        const [x, y] = pontoIso(...F.gira([lab.x + 240, lab.y + 125, 6])), [bx] = pontoIso(...F.gira([lab.x + 240, lab.y + 57, 0]));
        saida.push(htmlBonecoPlanta(x, y, "produzindo planta-boneco-moreno planta-com-barbeira", null, 1.3, bx < x ? -1 : 1, "planta-boneco-careca"));
    }
    if (p.manco) {
        const [a, b] = p.manco, [x, y] = pontoIso(...F.gira([...a, 0])), [x2, y2] = pontoIso(...F.gira([...b, 0]));
        saida.push(htmlBonecoPlanta(x, y, "corredor planta-boneco-manco planta-gola-impressora planta-com-barbeira", [[x2 - x, y2 - y]], 2.2, 1, "planta-boneco-manco"));
    }
    if (p.liderCorte) {
        const [x, y] = pontoIso(...F.gira([...p.liderCorte.de, 0])), [x2, y2] = pontoIso(...F.gira([...p.liderCorte.ate, 0]));
        saida.push(htmlBonecoPlanta(x, y, "corredor planta-boneco-lider-corte planta-gola-corte", [[x2 - x, y2 - y]], 2.5, 1, "planta-boneco-lider-corte", { devagar: true }));
    }
    if (p.liderColagem) {
        const [x, y] = pontoIso(...F.gira([...p.liderColagem.de, 0])), [x2, y2] = pontoIso(...F.gira([...p.liderColagem.ate, 0]));
        saida.push(htmlBonecoPlanta(x, y, "corredor planta-boneco-lider-colagem planta-gola-colagem", [[x2 - x, y2 - y]], 3.7, 1, "planta-boneco-lider-colagem"));
    }
    // Os rapazes de jaleco azul e barbeira (pedido do usuário, 2026-11-24): dois juntos no corredor entre a Colagem e o
    // Corte e vinco (um maior, outro menor e moreno; o mesmo atraso = andam no mesmo passo) e um apressado atrás da Impressora 01.
    (p.jalecos || []).forEach((j) => {
        const [x, y] = pontoIso(...F.gira([...j.de, 0])), [x2, y2] = pontoIso(...F.gira([...j.ate, 0]));
        saida.push(htmlBonecoPlanta(x, y, `corredor planta-boneco-de-jaleco planta-com-barbeira${j.moreno ? " planta-boneco-moreno" : ""}${j.rapido ? " planta-boneco-pcp" : ""}`,
            [[x2 - x, y2 - y]], j.rapido ? 1.7 : 3.1, 1, j.rapido ? "planta-boneco-jaleco-pcp" : "planta-boneco-jaleco", { tam: j.tam || 1, rapido: !!j.rapido }));
    });
    return saida.join("");
}

/** Trechos livres de corredor (longe das máquinas), no desenho sem giro: [[início], [fim]]. Sempre os mesmos. */
function corredoresPlanta() {
    const p = plantaDoDesenho(), g = p.galpao, folga = 120, passo = 250, comp = 600;
    const livre = (x, y) => x > g.x + 100 && x < g.x + g.w - 100 && y > g.y + 100 && y < g.y + g.h - 100
        && ![...p.maquinas, ...cenarioPlanta(p)].some((m) => x > m.x - folga && x < m.x + m.w + folga && y > m.y - folga && y < m.y + m.h + folga);
    const escolhidos = [];
    for (let y = g.y + 200; y < g.y + g.h && escolhidos.length < PLANTA_BONECOS_CORREDOR; y += passo) {
        for (let x = g.x + 200; x < g.x + g.w && escolhidos.length < PLANTA_BONECOS_CORREDOR; x += passo) {
            const fim = (x / passo + y / passo) % 2 < 1 ? [x + comp, y] : [x, y + comp];
            const passa = Array.from({ length: 13 }, (_, i) => [x + (fim[0] - x) * i / 12, y + (fim[1] - y) * i / 12]).every(([a, b]) => livre(a, b));
            if (passa && escolhidos.every(([a]) => Math.hypot(a[0] - x, a[1] - y) > 1400)) escolhidos.push([[x, y], fim]);
        }
    }
    return escolhidos;
}

/** f = para que lado olha (1 = direita da tela, -1 = espelhado); quem anda olha para onde vai em cada trecho (--f1, --f2).
 * A posição vai no transform (--bx/--by), não em x/y do <use>: o x/y fica DENTRO do transform e o espelho o levava para
 * o outro lado da planta (boneco fora do piso). A duração sai do comprimento do trecho e da velocidade do passo: o pé não desliza. */
function htmlBonecoPlanta(x, y, classe, passos, atraso, f = 1, simbolo = "planta-boneco", { tam = 1, rapido = false, devagar = false } = {}) {
    const q = passos || [];
    const lado = (d) => (d < 0 ? -1 : 1);
    const viradas = q.length ? [lado(q[0][0]), ...(q[1] ? [lado(q[1][0] - q[0][0])] : [])] : [f];
    const vars = [`--bx:${x.toFixed(0)}px;--by:${y.toFixed(0)}px`, ...q.map(([a, b], i) => `--x${i + 1}:${a.toFixed(0)}px;--y${i + 1}:${b.toFixed(0)}px`),
        ...viradas.map((v, i) => `--f${i + 1}:${v}`)].join(";");
    const ritmo = (.85 + (atraso * 7.3) % .3) * (rapido ? .6 : 1) * (devagar ? 1.6 : 1);   // cada um no seu passo
    const dur = q.length ? `;--dur:${(2 * Math.hypot(...q[0]) / PLANTA_BONECO_VELOCIDADE / .96 * ritmo * (rapido ? .6 : 1)).toFixed(1)}s` : "";
    return `<use class="planta-boneco planta-boneco-${classe}" href="#${simbolo}" style="animation-delay:-${atraso}s;--ritmo:${ritmo.toFixed(2)};${tam === 1 ? "" : `--tam:${tam};`}--fase:-${(atraso % 1.4).toFixed(2)}s;${vars}${dur}"/>`;
}

/** Boneco da máquina nesta vista, ou "" (sem código aberto = sem boneco). */
function bonecoDaMaquinaPlanta(m, s, giro, i, setor) {
    if (!s || !s.aberto || !["produzindo", "setup", "parada"].includes(s.classe) || m.producao === PLANTA_LAB_TINTAS) return "";   // o laboratório tem o rapaz dele
    const gola = golaPlanta(setor || m.setor) + (i % 3 === 1 ? " planta-com-barbeira" : "");   // alguns de barbeira
    const F = coletaPlanta(giro);
    if (s.classe === "setup") {   // anda ao longo do lado comprido que o observador vê, ida e volta
        const r = F.ret(m);
        const q = (r.w >= r.h ? [[r.x - 45, r.y + r.h + 45], [r.x + r.w + 45, r.y + r.h + 45]] : [[r.x + r.w + 45, r.y - 45], [r.x + r.w + 45, r.y + r.h + 45]])
            .map(([x, y]) => pontoIso(x, y, 0));
        return htmlBonecoPlanta(q[0][0], q[0][1], `setup${gola}`, [[q[1][0] - q[0][0], q[1][1] - q[0][1]]], i * 1.7);
    }
    const comprida = m.w >= m.h, L = Math.max(m.w, m.h), S = Math.min(m.w, m.h);
    const P = (u, v) => F.gira(comprida ? [m.x + u, m.y + v, 0] : [m.x + v, m.y + u, 0]);
    const u = s.classe === "produzindo" ? L * .08 : L * .5;   // alimentador × meio da máquina
    const a = P(u, -45), b = P(u, S + 45), lado = a[0] + a[1] > b[0] + b[1] ? a : b;   // o lado de frente para o observador
    const [x, y] = pontoIso(...lado), [cx] = pontoIso(...P(L / 2, S / 2));
    return htmlBonecoPlanta(x, y, `${s.classe}${gola}`, null, i * .9, cx < x ? -1 : 1);   // de frente para a máquina
}

function montarPlantaSvg(giro) {
    const p = plantaDoDesenho();
    const F0 = coletaPlanta(giro);
    const pontos = [p.galpao, ...p.maquinas, ...p.areas].flatMap((r) => cantosPlanta(F0.ret(r)).map(([x, y]) => pontoIso(x, y, 0)));
    const folga = 30;
    const cenario = cenarioPlanta(p);
    const topos = cenario.flatMap((r) => cantosPlanta(F0.ret(r)).map(([x, y]) => pontoIso(x, y, r.alto)[1]));
    const x0 = Math.min(...pontos.map((q) => q[0])) - folga;
    const y0 = Math.min(...pontos.map((q) => q[1] - PLANTA_ALTURA_IMPRESSORA), ...topos) - folga;
    const largura = Math.max(...pontos.map((q) => q[0])) + folga - x0, altura = Math.max(...pontos.map((q) => q[1])) + folga - y0;
    const piso = (r) => poligonoPlanta(cantosPlanta(F0.ret(r)).map(([a, b]) => [a, b, 0]));
    const centro = (r, z) => { const q = F0.gira([r.x + r.w / 2, r.y + r.h / 2, z]); return pontoIso(...q); };
    const somaGirada = (r) => { const q = F0.gira([r.x + r.w / 2, r.y + r.h / 2, 0]); return q[0] + q[1]; };
    const setorDe = new Map(turnoListaSetores.flatMap((s) => s.maquinas.map((n) => [n, s.nome])));
    const setorDaMaquina = (m) => setorDe.get(m.producao) || m.setor;   // sem nome: o setor da fileira
    const modelos = new Map(p.maquinas.map((m) => [m.producao, pecasDoModeloPlanta(setorDaMaquina(m), m)]));
    const alto = (m) => Math.max(...modelos.get(m.producao).map((k) => k.z1)) + 40;
    // Onde fica o nome de cada máquina: o nome de bolsão que cairia em cima dele não é escrito (o tracejado tem o nome no balão).
    const nomes = p.maquinas.map((m) => {
        const [cx, cy] = centro(m, alto(m));
        return [cx - m.rotulo.length * 30, cy - 60, cx + m.rotulo.length * 30, cy + 60];   // sem nome = largura 0
    });
    const comPaletes = (a) => /^Bolsão/.test(a.nome);   // as outras áreas (bobinas, virador...) não guardam paletes
    const rotulos = new Map();   // bolsão -> o nome, escrito depois dos paletes
    const areas = p.areas.map((a) => {
        const [cx, cy] = centro(a, 0);
        const meia = a.nome.length * 23;
        const cabe = (a.w + a.h) * PLANTA_COS > a.nome.length * 48 && Math.min(a.w, a.h) > 150
            && !nomes.some(([x1, y1, x2, y2]) => cx + meia > x1 && cx - meia < x2 && cy + 45 > y1 && cy - 45 < y2);
        if (cabe && comPaletes(a)) rotulos.set(a, `<text class="planta-area-nome planta-area-nome-sobre" x="${cx}" y="${cy - 40}">${escapar(a.nome)}</text>`);
        if (!a.nome) return `<polygon class="planta-area planta-area-sem-nome" points="${piso(a)}"/>`;
        return `<polygon class="planta-area" points="${piso(a)}"><title>${escapar(a.nome)}</title></polygon>`
            + (cabe && !comPaletes(a) ? `<text class="planta-area-nome" x="${cx}" y="${cy}">${escapar(a.nome)}</text>` : "");
    }).join("");
    // De trás para a frente NESTA vista: quem tem o centro girado mais perto do canto (0, 0) é pintado antes.
    const bolsoes = p.areas.filter(comPaletes).map((a) => ({ ...a, bolsao: a }));
    const blocos = [...p.maquinas, ...bolsoes, ...cenario].sort((a, b) => somaGirada(a) - somaGirada(b)).map((m) => {
        if (m.desenhar) return `<g class="planta-cenario" aria-hidden="true"><title>${m.titulo}</title>${m.desenhar(coletaPlanta(giro), giro)}</g>`;
        if (m.bolsao) {
            const F = coletaPlanta(giro);
            paletesDoBolsaoPlanta(m, F);
            return `<g class="planta-paletes" aria-hidden="true">${juntarFacesPlanta(F.faces)}${rotulos.get(m.bolsao) || ""}</g>`;
        }
        const pecas = modelos.get(m.producao);
        const [cx, cy] = centro(m, alto(m));
        const F = coletaPlanta(giro);
        // Dentro da máquina, também de trás para a frente (e de baixo para cima).
        [...pecas].sort((a, b) => somaGirada(a) - somaGirada(b) || a.z0 - b.z0).forEach((k) => F.caixa(k));
        detalhesPlanta(setorDaMaquina(m), m, pecas, F);
        return `<g class="planta-maquina planta-sem_dados" data-maquina="${escapar(m.producao)}" data-rotulo="${escapar(m.rotulo)}" data-cx="${cx}" data-cy="${cy}" tabindex="0" role="button">
            ${juntarFacesPlanta(F.faces)}<text class="planta-rotulo" x="${cx}" y="${cy}">${escapar(m.rotulo)}<tspan class="planta-valor"></tspan></text></g>`;
    }).join("");
    // Planta Filial: o nome do setor no chão, na frente de cada fileira, e quantas máquinas dele estão em cada estado.
    const fileiras = (p.fileiras || []).map((f) => {
        const [x, y] = pontoIso(...F0.gira([f.x + f.w / 2, f.y + f.h + 200, 0]));
        return `<text class="planta-fileira" data-setor="${escapar(f.setor)}" x="${x}" y="${y}">${escapar(f.setor)}<tspan class="planta-fileira-estado" x="${x}" dy="110"></tspan></text>`;
    }).join("");
    // Acabamento (pedido do usuário, 2026-11-24, "luz e sombra mais caprichadas"): sombra de contato em duas camadas
    // (sem filtro: dois contornos maiores e transparentes) e a faixa demarcada no piso em volta de cada máquina.
    const contorno = (m, folga) => `M${cantosPlanta(F0.ret({ x: m.x - folga, y: m.y - folga, w: m.w + 2 * folga, h: m.h + 2 * folga }))
        .map(([a, b]) => pontoIso(a, b, 0).join(",")).join("L")}Z`;
    const desenho = p.maquinas.filter((m) => m.producao !== PLANTA_LAB_TINTAS);
    const pisoMaquinas = `<path class="planta-demarcacao" d="${desenho.map((m) => contorno(m, 70)).join("")}"/>
        <path class="planta-sombra planta-sombra-1" d="${desenho.map((m) => contorno(m, 34)).join("")}"/>
        <path class="planta-sombra planta-sombra-2" d="${desenho.map((m) => contorno(m, 14)).join("")}"/>`;
    const corredor = corredoresPlanta().map(([a, b], i) => {
        const [x, y] = pontoIso(...F0.gira([...a, 0])), [x2, y2] = pontoIso(...F0.gira([...b, 0]));
        return htmlBonecoPlanta(x, y, `corredor${[" planta-gola-impressora", " planta-gola-corte", " planta-gola-colagem"][i % 3]}${i % 2 ? " planta-com-barbeira" : ""}`, [[x2 - x, y2 - y]], i * 3.1);
    }).join("");
    const empilhadeiras = (p.empilhadeiras || []).map((t, i) => htmlEmpilhadeiraPlanta(t, giro, i)).join("");
    const caixa = document.createElement("div");
    caixa.innerHTML = `<svg class="planta-svg" viewBox="${x0} ${y0} ${largura} ${altura}" role="group" aria-label="Planta de ${plantaDoDesenhoChave() === "filial" ? "Planta Filial" : "Planta Matriz"}" data-giro="${giro}">
        <defs><linearGradient id="planta-luz" x1="0" y1="0" x2=".35" y2="1"><stop class="planta-luz-alto" offset="0"/><stop class="planta-luz-baixo" offset="1"/></linearGradient>
            <pattern id="planta-hachura" width="44" height="44" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
                <rect class="planta-hachura-fundo" width="44" height="44"/><rect class="planta-hachura-risco" width="16" height="44"/></pattern>
</defs>
        <polygon class="planta-chao" points="${piso(p.galpao)}"/>${areas}${pisoMaquinas}${blocos}${fileiras}<g class="planta-camada"></g></svg>
        <svg class="planta-svg-bonecos" viewBox="${x0} ${y0} ${largura} ${altura}" aria-hidden="true"><defs>${SVG_BONECO_PLANTA}${SVG_EMPILHADEIRA_PLANTA}</defs>
        <g class="planta-bonecos"><g class="planta-bonecos-maquinas"></g>${corredor}${personagensPlanta(F0)}${empilhadeiras}</g></svg>`;
    // Desempenho (2026-11-24, "cuidado com queda de frame"): bonecos e empilhadeiras ficam num SVG à parte, por cima e
    // numa camada própria do navegador. Animar qualquer coisa DENTRO do SVG da planta repintava os milhares de faces a
    // cada quadro; assim só a camada leve é repintada. Mesma viewBox (planta_navegacao.js copia o zoom para ela).
    const [svg, bonecos] = caixa.children;
    svg.__bonecos = bonecos;
    return svg;
}

/** Texto do bloco para leitores de tela (o balão desenhado é o htmlBalaoPlanta): só o que a resposta já traz. */
function textoBalaoPlanta(rotulo, m, calor) {
    if (calor) {
        const v = calor.valores?.[rotulo.maquina];
        return `${rotulo.maquina}: ${v === undefined ? "sem dado no período" : `${plantaModo === "perda" ? "perda" : "parada"} ${valorCalorPlanta(v)}`}`;
    }
    if (!m) return `${rotulo.maquina} (${rotulo.curto}): sem dados agora`;
    const s = m.status;
    const partes = [`${m.maquina}: ${(STATUS_TURNO[s.classe] || STATUS_TURNO.sem_registro).rotulo}`];
    if (s.tipo) partes.push(s.aberto ? `${s.tipo} ${haQuanto(s.minutos)}` : `último registro ${s.tipo}`);
    if (m.op) partes.push(`OP ${m.op}${m.cliente ? ` (${m.cliente})` : ""}`);
    partes.push(`Produzido hoje ${formatarNumero(m.producao)}`, `Perda ${m.perda_pct === null ? "-" : pct2(m.perda_pct)}`);
    return partes.join(" · ");
}

/** "Parada sem motivo": o código aberto é o PARADA NAO IDENTIFICADA. */
function semMotivoTurno(s) {
    return s.classe === "parada" && textoTurno(s.tipo).includes("nao identificada");
}

/** Balão da máquina, empilhado: nome, selo do status com o código aberto e uma linha por dado (só os que existem). */
function htmlBalaoPlanta(nome, m, calor) {
    const linha = (r, v) => (v === null || v === undefined || v === "" ? "" : `<dt>${r}</dt><dd>${escapar(String(v))}</dd>`);
    let selo = "", linhas = "";
    if (calor) {
        const v = calor.valores?.[nome];
        linhas = linha(plantaModo === "perda" ? "Perda no período" : "Parada no período", v === undefined ? "sem dado" : valorCalorPlanta(v));
    } else if (!m) {
        selo = '<span class="turno-selo turno-sem_dados">Sem dados agora</span>';
    } else {
        const s = m.status, info = STATUS_TURNO[s.classe] || STATUS_TURNO.sem_registro;
        selo = `<span class="turno-selo turno-${s.classe}${s.manutencao ? " turno-manutencao" : ""}${semMotivoTurno(s) ? " turno-sem-motivo" : ""}">${s.manutencao ? "Manutenção" : info.rotulo}${s.tipo ? ` · ${escapar(s.tipo)}` : ""}</span>`;
        linhas = (s.aberto ? linha("Há quanto tempo", s.minutos == null ? null : duracao(s.minutos))
            : linha("Último registro", s.ate ? `até ${s.ate.slice(11, 16)}` : null))
            + linha("OP", m.op) + linha("Cliente", m.cliente) + linha("Produto", m.produto) + linha("Operador", m.operador)
            + linha("Produzido hoje", formatarNumero(m.producao))
            + linha("Perda hoje", m.perda_pct == null ? null : `${pct2(m.perda_pct)}${m.perda != null ? ` (${formatarNumero(m.perda)})` : ""}`);
    }
    return `<b class="balao-titulo">${escapar(nome)}</b>${selo}${linhas ? `<dl class="balao-linhas">${linhas}</dl>` : ""}`;
}

function htmlLegendaPlanta(calor, d) {
    if (plantaModo === "agora" && plantaCaminho?.paradas) {
        return `<span class="planta-legenda-item"><i class="planta-amostra planta-no-caminho" aria-hidden="true"></i>Máquinas da OP</span>
            <span class="planta-legenda-item"><i class="planta-amostra planta-amostra-faixa" aria-hidden="true"></i>Caminho da OP</span>`;
    }
    if (plantaModo === "agora" && plantaInstante !== null) {   // rever o dia: os estados possíveis (o "agora" não vale)
        return PLANTA_LEGENDA.filter(([c]) => c !== "sem_dados").map(([c, r]) => `<span class="planta-legenda-item"><i class="planta-amostra planta-${c}" aria-hidden="true"></i>${r}</span>`).join("");
    }
    if (plantaModo === "agora") {
        const desenhadas = new Set(plantaDoDesenho().maquinas.filter((m) => !m.sem_nome).map((m) => m.producao));
        const porNome = new Map((d.maquinas || []).map((m) => [m.maquina, m]));
        const presentes = new Set([...desenhadas].map((n) => {
            const m = porNome.get(n);
            if (!m) return "sem_dados";
            return semMotivoTurno(m.status) ? "sem-motivo" : m.status.manutencao ? "manutencao" : m.status.classe === "fora_turno" ? "sem_registro" : m.status.classe;
        }));
        const semNome = plantaDoDesenho().maquinas.some((m) => m.sem_nome)
            ? `<span class="planta-legenda-item"><i class="planta-amostra planta-sem-nome" aria-hidden="true"></i>Máquina sem nome no layout${htmlAjuda("O layout de Planta Filial não diz qual máquina está em cada lugar. Os blocos são as máquinas do desenho, com o setor da fileira; no chão de cada fileira, quantas máquinas do setor estão em cada estado agora (do Produção).")}</span>` : "";
        return PLANTA_LEGENDA.filter(([c]) => presentes.has(c)).map(([c, r]) => `<span class="planta-legenda-item"><i class="planta-amostra planta-${c}" aria-hidden="true"></i>${r}</span>`).join("") + semNome;
    }
    if (!calor || calor.carregando) return '<span class="planta-legenda-item">Carregando o período...</span>';
    if (calor.erro) return `<span class="planta-legenda-item">${escapar(calor.erro)}</span>`;
    const numeros = Object.values(calor.valores);
    const maximo = numeros.length ? Math.max(...numeros) : 0;
    return `<span class="planta-legenda-item">${plantaModo === "perda" ? "Perda %" : "Horas paradas"}:
            <b>${valorCalorPlanta(0)}</b><i class="planta-escala planta-escala-${plantaModo}" aria-hidden="true"></i><b>${valorCalorPlanta(maximo)}</b></span>
        <span class="planta-legenda-item"><i class="planta-amostra planta-sem_dados" aria-hidden="true"></i>Sem dado no período</span>`;
}

function htmlPlantaTurno(d) {
    const desenhadas = new Set(plantaDoDesenho().maquinas.filter((m) => !m.sem_nome).map((m) => m.producao));
    const galpao = plantaDoDesenhoChave();
    // Planta Filial: nenhuma máquina tem nome no desenho, então não há "sem lugar" a listar (a nota diz o porquê).
    const fora = galpao === "filial" ? [] : d.maquinas.filter((m) => m.planta === galpao && !desenhadas.has(m.maquina)).map((m) => m.maquina);
    const seg = (lista, atual, acao, rotulo) => `<nav class="segmentos" aria-label="${rotulo}">${lista.map(([v, r]) =>
        `<button type="button" class="segmento ${atual === v ? "ativo" : ""}" data-acao="${acao}" data-valor="${v}">${r}</button>`).join("")}</nav>`;
    // Em cima: O QUE a cor mostra (modo, período) e as opções de vista. No palco, flutuando sobre o desenho: a legenda
    // (embaixo à esquerda) e a navegação (embaixo à direita: aproximar, encaixar, girar, tela cheia), como os
    // controles de um mapa; o desenho fica com a largura toda.
    const em3d = vistaEfetivaTurno() === "3d";
    const sem3d = turnoVista === "3d" && !em3d ? suporte3dTurno() : null;
    const palco = em3d
        ? `<div id="turno-planta" class="planta-desenho planta-3d" tabindex="0" role="group" aria-label="Planta em 3D. Arraste para mover; botão direito ou Shift + arrastar para girar; roda com Ctrl, pinça ou + e − para aproximar; 0 encaixa; C vista de cima; F tela cheia; Andar = primeira pessoa com W A S D." title="Arraste para mover · botão direito para girar · Ctrl + roda para aproximar · Andar: W A S D">
            <ul class="visualmente-oculto planta-3d-lista">${plantaDoDesenho().maquinas.map((m) => `<li><button type="button" class="planta-3d-item" data-maquina="${escapar(m.producao)}">${escapar(m.producao)}</button></li>`).join("")}</ul></div>`
        : `<div id="turno-planta" class="planta-desenho" tabindex="0" aria-label="Planta. Arraste para mover quando aproximada; Ctrl + roda, pinça, + e − para aproximar; 0 encaixa; F tela cheia." title="Ctrl + roda (ou clique no piso e use a roda) para aproximar; arraste para mover"></div>`;
    const hud = em3d ? htmlNavegacaoPlanta3d() : `${htmlNavegacaoPlanta(plantaSvgs[chaveSvgPlanta()])}
                <div class="planta-giro" role="group" aria-label="Girar a planta">
                    <button type="button" class="botao botao-contorno botao-pequeno" data-acao="planta-girar" data-valor="-1" aria-label="Girar a planta para a esquerda" title="Girar a planta para a esquerda">↺</button>
                    <button type="button" class="botao botao-contorno botao-pequeno" data-acao="planta-girar" data-valor="1" aria-label="Girar a planta para a direita" title="Girar a planta para a direita">↻</button>
                </div>`;
    return `<div class="cartao turno-planta${em3d ? " turno-planta-3d" : ""}">
        ${sem3d ? `<div class="aviso-erro planta-3d-aviso" role="status">${escapar(sem3d.motivo || "O 3D não abriu neste navegador.")} Mostrando a planta.
            ${sem3d.software ? '<button type="button" class="botao botao-contorno botao-pequeno" data-acao="planta3d-forcar">Abrir o 3D mesmo assim</button>' : ""}</div>` : ""}
        <div class="planta-controles"><div class="planta-ferramentas">${Planta.efetiva("") ? "" : seg([["matriz", "Planta Matriz"], ["filial", "Planta Filial"]], galpao, "planta-galpao", "Qual galpão")}
            ${seg(PLANTA_MODOS, plantaModo, "planta-modo", "O que a cor mostra")}
            ${plantaModo === "agora" ? "" : seg(PLANTA_PERIODOS, plantaPeriodo, "planta-periodo", "Período")}</div>
            <div class="planta-opcoes">
            <button type="button" class="botao botao-contorno botao-pequeno" data-acao="planta-bonecos" aria-pressed="${plantaBonecos}">Bonecos</button>
            ${htmlAjuda("Bonecos e empilhadeiras são ilustração: os bonecos mostram onde há código aberto no Produção, não quantas pessoas existem (produzindo: no alimentador; setup: andando em volta; parada: parado ao lado). As empilhadeiras e os paletes dos bolsões são só cenário.")}</div></div>
        ${plantaModo === "agora" && !plantaCaminho?.paradas ? htmlReverDiaPlanta(d) : ""}
        <div class="planta-palco">
            ${palco}
            <div class="planta-legenda planta-flutuante" aria-label="Legenda">${htmlLegendaPlanta(plantaCalor[chaveCalorPlanta()], d)}</div>
            <div class="planta-hud planta-flutuante">
                ${hud}
            </div>
        </div>
        ${fora.length ? `<p class="texto-suave planta-nota">Sem lugar no desenho: ${escapar(fora.join(", "))}.</p>` : ""}
        ${galpao === "filial" ? '<p class="texto-suave planta-nota">Planta Filial: o layout não diz qual máquina está em cada lugar. Os blocos mostram o setor da fileira; o estado de cada máquina está nos cartões e no "Precisa de atenção".</p>' : ""}
    </div>`;
}

/** Gira a planta um quarto de volta (passo = 1 ou -1). Cada vista é montada só quando pedida (no máximo 4 guardadas). */
function girarPlanta(passo) {
    plantaGiro = (plantaGiro + Number(passo) + 4) % 4;
    try { localStorage.setItem("optracker.planta_giro", String(plantaGiro)); } catch { /* sem armazenamento: vale até fechar */ }
    plantaEntrando = true;
    fecharBalaoPlanta();
    redesenharGradeTurno();
}

function alternarBonecosPlanta() {
    plantaBonecos = !plantaBonecos;
    try { localStorage.setItem("optracker.planta_bonecos", plantaBonecos ? "1" : "0"); } catch { /* idem */ }
    redesenharGradeTurno();
}

/** Bonecos parados quando a planta sai da tela ou a aba fica escondida (nada animando sem ninguém ver). */
function pausarBonecosPlanta() {
    if (plantaSvg) plantaSvg.__bonecos.classList.toggle("planta-pausada", !plantaVisivel || document.hidden);
}
const plantaObservador = typeof IntersectionObserver === "function"
    ? new IntersectionObserver((es) => { plantaVisivel = es[es.length - 1].isIntersecting; pausarBonecosPlanta(); }) : null;
document.addEventListener("visibilitychange", pausarBonecosPlanta);

/** Põe a resposta na tela; na vista Planta, encaixa o desenho da vista (montado uma vez) e pinta os blocos. */
function desenharConteudoTurno(area, d) {
    area.innerHTML = htmlTurno(d);
    const status = document.getElementById("turno-status");
    if (status) status.innerHTML = htmlStatusTurno(d);
    const lugar = document.getElementById("turno-planta");
    if (!lugar) return;
    d = { ...d, maquinas: d.maquinas || [] };   // com erro, todas ficam "sem dados agora"
    if (plantaModo !== "agora" && !plantaCalor[chaveCalorPlanta()]) carregarCalorPlanta();   // a planta do cabeçalho mudou
    const calor = plantaModo === "agora" ? null : plantaCalor[chaveCalorPlanta()];
    const doCaminho = !calor && plantaCaminho?.paradas ? new Set(plantaCaminho.paradas.map((p) => p.maquina)) : null;
    const estados = estadosPlantaTurno(d, calor, doCaminho);
    if (vistaEfetivaTurno() === "3d") { desenharPlanta3dTurno(d, estados, doCaminho); return; }
    const svg = plantaSvgs[chaveSvgPlanta()] || (plantaSvgs[chaveSvgPlanta()] = montarPlantaSvg(plantaGiro));
    if (svg !== plantaSvg && plantaObservador) { plantaObservador.disconnect(); plantaObservador.observe(svg); }
    plantaSvg = svg;
    plantaSvg.classList.toggle("planta-entrando", plantaEntrando);   // troca de vista: aparece num esmaecer curto
    plantaEntrando = false;
    lugar.replaceChildren(plantaSvg, plantaSvg.__bonecos);
    aplicarVistaPlanta(plantaSvg, plantaSvg.__vista || vistaInteiraPlanta(plantaSvg));   // o zoom da vista sobrevive à atualização
    pausarBonecosPlanta();
    pintarBlocosPlanta(d, estados, calor, doCaminho);
    plantaSvg.querySelector(".planta-camada").innerHTML = doCaminho ? svgCaminhoPlanta(plantaCaminho, plantaGiro) : "";
    focarRecortePlanta(d, doCaminho);
}

/** Pinta os blocos da planta em SVG (classes, valor, balão, bonecos, contagem das fileiras) com os estados dados. */
function pintarBlocosPlanta(d, estados, calor, doCaminho) {
    const porNome = new Map(d.maquinas.map((m) => [m.maquina, m]));
    const geometria = new Map(plantaDoDesenho().maquinas.map((m) => [m.producao, m]));
    const bonecos = [];
    const revendo = plantaInstante !== null && !calor && !doCaminho;   // rever o dia: os bonecos são do agora, saem
    plantaSvg.__bonecos.classList.toggle("planta-sem-bonecos", !plantaBonecos || !!calor || !!doCaminho || revendo);
    plantaSvg.querySelectorAll(".planta-maquina").forEach((g) => {
        const nome = g.dataset.maquina;
        const e = estados.get(nome);
        const m = porNome.get(nome);
        if (!calor && !doCaminho && !revendo && m && !e.fora && plantaBonecos && bonecos.length < PLANTA_BONECOS_MAX) {
            const b = bonecoDaMaquinaPlanta(geometria.get(nome), m.status, plantaGiro, bonecos.length, m.setor);
            if (b) bonecos.push(b);
        }
        if (e.intensidade !== undefined) g.style.setProperty("--intensidade", e.intensidade);
        g.setAttribute("class", `planta-maquina ${e.classes}${e.fora ? " planta-fora" : ""}`);
        g.querySelector(".planta-valor").textContent = e.valor ? ` ${e.valor}` : "";   // na mesma linha: as fileiras são próximas
        g.setAttribute("aria-label", e.aria);
        g.balao = e.balao;
        g.dataset.op = e.op;
    });
    plantaSvg.__bonecos.querySelector(".planta-bonecos-maquinas").innerHTML = bonecos.join("");
    // Planta Filial: na frente de cada fileira, quantas máquinas do setor estão em cada estado (do Produção; sem dizer qual é qual).
    plantaSvg.querySelectorAll(".planta-fileira").forEach((t) => {
        const doSetor = d.maquinas.filter((m) => m.planta === "filial" && m.setor === t.dataset.setor);
        const conta = (c) => doSetor.filter((m) => (revendo ? estadoNoInstantePlanta(m, plantaInstante).classe : m.status.classe) === c).length;
        const partes = [[conta("produzindo"), "produzindo", "produzindo"], [conta("setup"), "em setup", "em setup"], [conta("parada"), "parada", "paradas"]]
            .filter(([n]) => n).map(([n, um, varios]) => `${n} ${n === 1 ? um : varios}`);
        t.querySelector(".planta-fileira-estado").textContent = doSetor.length ? partes.join(" · ") || "nenhuma com código aberto" : "";
    });
}

/**
 * O estado de cada máquina desenhada, o MESMO para a planta em SVG e a em 3D: classes de cor (as do CSS da planta),
 * intensidade do mapa de calor, se está fora do recorte (apagada), o valor do período, o texto para leitor de tela,
 * o balão e a OP. Map(nome -> {nome, classes, intensidade, fora, valor, aria, balao, op}).
 */
function estadosPlantaTurno(d, calor, doCaminho) {
    const valores = calor?.valores;
    const maximo = valores ? Math.max(0, ...Object.values(valores)) : 0;
    const porNome = new Map(d.maquinas.map((m) => [m.maquina, m]));
    const estados = new Map();
    plantaDoDesenho().maquinas.forEach((geo) => {
        const nome = geo.producao;
        if (geo.sem_nome) {   // Planta Filial: o layout não diz qual máquina é; só o setor da fileira (nunca um estado inventado)
            const noRecorte = !doCaminho && !turnoFiltro && !turnoPesquisa.trim() && (!turnoSetores.size || turnoSetores.has(geo.setor));
            estados.set(nome, {
                nome, classes: "planta-sem-nome", fora: !noRecorte, valor: "",
                aria: `Posição ${geo.posicao}${geo.setor ? `, fileira de ${geo.setor}` : ""}: o layout não diz qual máquina fica aqui`,
                balao: `<b class="balao-titulo">Posição ${escapar(geo.posicao)}</b>${geo.setor ? `<span class="turno-selo turno-sem_dados">${escapar(geo.setor)} (pela fileira)</span>` : ""}
                    <dl class="balao-linhas"><dt>Máquina</dt><dd>o layout não diz qual é</dd></dl>`,
                op: "",
            });
            return;
        }
        const m = porNome.get(nome);
        // Máquina do caminho nunca é apagada por pesquisa, setor ou status: o caminho fica por cima dos filtros.
        const noRecorte = doCaminho?.has(nome) || (maquinaNoRecorteTurno(m || { maquina: nome }) && (!turnoFiltro || (m && m.status.classe === turnoFiltro)));
        let classes, intensidade;
        const v = valores?.[nome];
        if (calor) {
            classes = v === undefined ? "planta-sem_dados" : `planta-calor planta-calor-${plantaModo}${maximo && v / maximo > 0.45 ? "" : " planta-claro"}`;
            intensidade = `${v === undefined || !maximo ? 0 : Math.round(15 + 85 * v / maximo)}%`;
        } else if (doCaminho) {
            classes = doCaminho.has(nome) ? "planta-no-caminho" : "planta-sem_dados";
        } else if (plantaInstante !== null) {   // rever o dia: o trecho da fita que contém o instante
            const st = m ? estadoNoInstantePlanta(m, plantaInstante) : { classe: "sem_dados", rotulo: "Sem dados" };
            const extra = `${st.manutencao ? " planta-manutencao" : ""}${semMotivoTurno(st) ? " planta-sem-motivo" : ""}`;
            const hora = horaDoInstantePlanta(plantaInstante);
            estados.set(nome, {
                nome, classes: `planta-${st.classe}${extra}`, fora: !noRecorte, valor: "",
                aria: `${nome} às ${hora}: ${st.rotulo}${st.tipo ? ` (${st.tipo})` : ""}${st.op ? `, OP ${st.op}` : ""}`,
                balao: `<b class="balao-titulo">${escapar(nome)}</b><span class="turno-selo turno-${st.classe}${extra.replaceAll("planta-", "turno-")}">${escapar(st.rotulo)}${st.tipo ? ` · ${escapar(st.tipo)}` : ""}</span>
                    <dl class="balao-linhas"><dt>Às</dt><dd>${hora}</dd>${st.op ? `<dt>OP</dt><dd>${escapar(st.op)}</dd>` : ""}</dl>`,
                op: st.op || "",
            });
            return;
        } else {
            const classe = m ? (m.status.classe === "fora_turno" ? "sem_registro" : m.status.classe) : "sem_dados";
            classes = `planta-${classe}${m && m.status.manutencao ? " planta-manutencao" : ""}${m && semMotivoTurno(m.status) ? " planta-sem-motivo" : ""}`;
        }
        estados.set(nome, {
            nome, classes, intensidade, fora: !noRecorte,
            valor: v === undefined ? "" : valorCalorPlanta(v),
            aria: textoBalaoPlanta({ maquina: nome, curto: geo.rotulo }, m, calor),
            balao: htmlBalaoPlanta(nome, m, calor),
            op: (m && m.op) || "",
        });
    });
    return estados;
}

/* Rever o dia (pedido do usuário, 2026-11-24): arrastar na régua e ver a planta naquele instante. Só os trechos da fita
 * que a resposta já traz ([de, até, classe, tipo, op, turno] em minutos desde as 06:00); nada de banco. null = agora. */
let plantaInstante = null;
let plantaTocando = null;   // temporizador do ▶
const PLANTA_PASSO_TOCAR = 6;   // minutos do dia por quadro do ▶ (o dia inteiro em ~30 s)

function fimDoDiaPlanta(d) {
    return Math.max(0, minutosNoDiaTurno(d, d.agora) || 0);
}

function horaDoInstantePlanta(t) {
    const m = (360 + Math.round(t)) % 1440;
    return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
}

/** {classe (a da planta), rotulo, tipo, op, manutencao} da máquina no instante t (minutos desde as 06:00). */
function estadoNoInstantePlanta(m, t) {
    const tr = (m.fita || []).find(([a, b]) => a <= t && t < b);
    if (!tr) return { classe: "sem_registro", rotulo: "Sem registro" };
    const classe = { producao: "produzindo", fora_turno: "sem_registro", manutencao: "parada" }[tr[2]] || tr[2];
    const rotulo = tr[2] === "manutencao" ? "Manutenção" : (STATUS_TURNO[classe] || STATUS_TURNO.sem_registro).rotulo;
    return { classe, rotulo, tipo: tr[3], op: tr[4], manutencao: tr[2] === "manutencao" };
}

function htmlReverDiaPlanta(d) {
    const fim = fimDoDiaPlanta(d);
    if (!fim) return "";
    const t = plantaInstante === null ? fim : Math.min(plantaInstante, fim);
    return `<div class="planta-rever" role="group" aria-label="Rever o dia">
        <button type="button" class="botao botao-contorno botao-pequeno planta-tocar" data-acao="planta-tocar" aria-pressed="${!!plantaTocando}"
            title="${plantaTocando ? "Pausar" : "Ver o dia passar desde as 06:00"}">${plantaTocando ? "❚❚" : "▶"}</button>
        <span class="planta-rever-rotulo">Rever o dia</span>
        <input type="range" class="planta-instante" min="0" max="${Math.round(fim)}" step="5" value="${Math.round(t)}" aria-label="Instante do dia de produção"
            style="--x:${(t / Math.max(1, fim) * 100).toFixed(2)}%">
        <span class="planta-instante-hora">${plantaInstante === null ? "agora" : `às ${horaDoInstantePlanta(t)}`}</span>
        <button type="button" class="botao botao-texto botao-pequeno" data-acao="planta-agora" ${plantaInstante === null ? "hidden" : ""}>Voltar para agora</button>
        ${htmlAjuda("Arraste para ver a planta em qualquer momento do dia de produção (desde as 06:00): a cor é o código que estava aberto no Produção naquele instante. ▶ passa o dia sozinho.")}
    </div>`;
}

/** Repinta só os blocos no instante novo (o controle continua o mesmo: arrastar não perde o foco). */
function reverDiaPlanta(valor) {
    const d = turnoAtual && { ...turnoAtual, maquinas: turnoAtual.maquinas || [] };
    if (!d) return;
    const fim = fimDoDiaPlanta(d);
    plantaInstante = Number(valor) >= fim ? null : Math.max(0, Number(valor));
    const caixa = document.querySelector(".planta-rever");
    if (caixa) {
        const t = plantaInstante === null ? fim : plantaInstante;
        const barra = caixa.querySelector(".planta-instante");
        barra.value = Math.round(t);
        barra.style.setProperty("--x", `${(t / Math.max(1, fim) * 100).toFixed(2)}%`);
        caixa.querySelector(".planta-instante-hora").textContent = plantaInstante === null ? "agora" : `às ${horaDoInstantePlanta(t)}`;
        caixa.querySelector("[data-acao='planta-agora']").hidden = plantaInstante === null;
    }
    fecharBalaoPlanta();
    const legenda = document.querySelector(".planta-legenda");
    if (legenda) legenda.innerHTML = htmlLegendaPlanta(null, d);
    const estados = estadosPlantaTurno(d, null, null);
    if (vistaEfetivaTurno() === "3d") { if (planta3d.pronto) pintarPlanta3d([...estados.values()], null); }
    else if (plantaSvg) pintarBlocosPlanta(d, estados, null, null);
}

function tocarDiaPlanta() {
    if (plantaTocando) { pararDeTocarPlanta(); return; }
    if (!turnoAtual) return;
    if (plantaInstante === null) reverDiaPlanta(0);
    plantaTocando = setInterval(() => {
        reverDiaPlanta((plantaInstante ?? 0) + PLANTA_PASSO_TOCAR);
        if (plantaInstante === null) pararDeTocarPlanta();   // chegou no agora
    }, 120);
    atualizarBotaoTocarPlanta();
}

function pararDeTocarPlanta() {
    clearInterval(plantaTocando);
    plantaTocando = null;
    atualizarBotaoTocarPlanta();
}

function atualizarBotaoTocarPlanta() {
    const b = document.querySelector("[data-acao='planta-tocar']");
    if (!b) return;
    b.textContent = plantaTocando ? "❚❚" : "▶";
    b.setAttribute("aria-pressed", String(!!plantaTocando));
    b.title = plantaTocando ? "Pausar" : "Ver o dia passar desde as 06:00";
}

document.addEventListener("input", (e) => {
    if (e.target.matches?.(".planta-instante")) { pararDeTocarPlanta(); reverDiaPlanta(e.target.value); }
});

/** Vista 3D: carrega a biblioteca (uma vez), monta a cena (uma vez por setores) e pinta com os mesmos estados. */
function desenharPlanta3dTurno(d, estados, doCaminho) {
    const caminho = doCaminho ? plantaCaminho.paradas.map((p) => p.maquina) : null;
    const setorDe = new Map(turnoListaSetores.flatMap((s) => s.maquinas.map((n) => [n, s.nome])));
    const lugar = document.getElementById("turno-planta");
    lugar.querySelectorAll(".planta-3d-item").forEach((b) => { b.setAttribute("aria-label", estados.get(b.dataset.maquina)?.aria || b.dataset.maquina); });
    if (!planta3d.pronto) lugar.insertAdjacentHTML("beforeend", '<p class="planta-3d-carregando"><span class="marca-registro girando" aria-hidden="true"></span>Montando a planta em 3D...</p>');
    carregarPlanta3d().then(() => {
        const atual = document.getElementById("turno-planta");
        if (!atual || !atual.matches(".planta-3d")) return;   // trocou de vista enquanto carregava
        montarPlanta3d(atual, setorDe);
        atual.querySelector(".planta-3d-carregando")?.remove();
        pintarPlanta3d([...estados.values()], caminho);
        focarRecortePlanta(d, doCaminho);
    }).catch(() => {
        const atual = document.getElementById("turno-planta");
        if (atual) atual.innerHTML = '<p class="vazio">Não deu para carregar o desenho 3D. Use a vista Planta.</p>';
    });
}

/** Pesquisa, setor ou caminho novos: a planta aproxima as máquinas que sobraram (as outras continuam, apagadas).
 * Só quando o recorte MUDA (a leitura a cada 2 min não mexe no zoom de quem está olhando); recorte vazio = encaixa. */
let plantaRecorteFocado = "";
let plantaRecorteFiltrava = false;   // o recorte anterior aproximou a planta (para voltar ao inteiro quando sair)
function focarRecortePlanta(d, doCaminho) {
    const chave = `${plantaGiro}|${turnoPesquisa}|${[...turnoSetores].sort().join(",")}|${plantaCaminho?.op || ""}|${doCaminho ? doCaminho.size : 0}`;
    if (chave === plantaRecorteFocado) return;
    plantaRecorteFocado = chave;
    const filtrando = !!(doCaminho || turnoPesquisa.trim() || turnoSetores.size);
    const filtrava = plantaRecorteFiltrava;
    plantaRecorteFiltrava = filtrando;
    if (!filtrando) {
        if (filtrava) encaixarVistaTurno();   // tirou a pesquisa, o setor ou o caminho: volta à planta inteira
        return;
    }
    const desenhadas = new Set(plantaDoDesenho().maquinas.filter((m) => !m.sem_nome).map((m) => m.producao));
    const nomes = doCaminho ? [...doCaminho]
        : d.maquinas.filter((m) => desenhadas.has(m.maquina) && maquinaNoRecorteTurno(m)).map((m) => m.maquina);
    // Planta Filial: com setor escolhido, aproxima a fileira dele (as posições não têm nome).
    if (!doCaminho && turnoSetores.size) nomes.push(...plantaDoDesenho().maquinas.filter((m) => m.sem_nome && turnoSetores.has(m.setor)).map((m) => m.producao));
    const todas = plantaDoDesenho().maquinas.length;
    if (nomes.length && nomes.length < todas) focarVistaTurno(nomes.filter((n) => desenhadas.has(n) || n.startsWith("Planta Filial ")));
    else encaixarVistaTurno();
}

/** Aproximar / encaixar valem para a vista aberta (SVG ou 3D). */
function focarVistaTurno(nomes) {
    if (vistaEfetivaTurno() === "3d") focarPlanta3d(nomes);
    else focarMaquinasPlanta(nomes);
}

function encaixarVistaTurno() {
    if (vistaEfetivaTurno() === "3d") vistaPlanta3d("encaixar");
    else encaixarPlanta();
}

// Lista das máquinas da planta 3D (para teclado e leitor de tela): Enter voa até a máquina.
document.addEventListener("click", (e) => {
    const b = e.target.closest?.(".planta-3d-item");
    if (b) focarPlanta3d([b.dataset.maquina]);
});

function abrirBlocoPlanta(g) {
    if (g.dataset.op) location.hash = `#/op/${encodeURIComponent(g.dataset.op)}`;
}

document.addEventListener("pointerdown", (e) => { plantaUltimoToque = e.pointerType; });
document.addEventListener("mouseover", (e) => {
    const g = e.target.closest?.(".planta-maquina");
    if (g && plantaUltimoToque !== "touch") mostrarBalao(g, g.balao);
});
/** Fecha o balão da planta (o "balao-rico"); os balões "?" seguem as regras deles. */
function fecharBalaoPlanta() {
    plantaBalaoDe = null;
    if (!balaoAjuda.hidden && balaoAjuda.classList.contains("balao-rico")) esconderBalao();
}
// Saiu do bloco (para fora ou para outra máquina): fecha; o mouseover da outra abre o dela.
document.addEventListener("pointerout", (e) => {
    const g = e.target.closest?.(".planta-maquina");
    if (g && e.pointerType !== "touch" && e.relatedTarget?.closest?.(".planta-maquina") !== g) fecharBalaoPlanta();
});
document.addEventListener("pointerleave", (e) => { if (e.target.matches?.(".planta-svg") && e.pointerType !== "touch") fecharBalaoPlanta(); }, true);
window.addEventListener("scroll", fecharBalaoPlanta, { passive: true, capture: true });
document.addEventListener("keydown", (e) => { if (e.key === "Escape") fecharBalaoPlanta(); });
// O foco do clique ficava na máquina e mantinha o balão aberto: pelo foco, só com o teclado.
document.addEventListener("focusin", (e) => { if (e.target.matches?.(".planta-maquina:focus-visible")) mostrarBalao(e.target, e.target.balao); });
document.addEventListener("focusout", (e) => { if (e.target.matches?.(".planta-maquina")) fecharBalaoPlanta(); });
document.addEventListener("click", (e) => {
    const g = e.target.closest?.(".planta-maquina");
    if (!g) { if (!e.target.closest?.("[data-acao='turno-atencao']")) fecharBalaoPlanta(); return; }
    if (plantaUltimoToque === "touch" && plantaBalaoDe !== g) { plantaBalaoDe = g; mostrarBalao(g, g.balao); return; }
    plantaBalaoDe = null;
    abrirBlocoPlanta(g);
});
document.addEventListener("keydown", (e) => {
    if ((e.key === "Enter" || e.key === " ") && e.target.matches?.(".planta-maquina")) { e.preventDefault(); abrirBlocoPlanta(e.target); }
});

/** Clique numa máquina de "Precisa de atenção". */
function irParaMaquinaTurno(nome) {
    const alvo = document.querySelector(`#turno-conteudo [data-maquina="${CSS.escape(nome)}"]`);
    if (!alvo) return;
    document.querySelectorAll(".turno-destaque").forEach((el) => el.classList.remove("turno-destaque"));
    alvo.classList.add("turno-destaque");
    if (alvo.matches(".planta-3d-item")) {
        focarPlanta3d([nome]);   // a planta em 3D voa até a máquina
        document.getElementById("turno-planta")?.scrollIntoView({ block: "nearest", behavior: menosMovimento() ? "auto" : "smooth" });
    } else if (alvo.matches(".planta-maquina")) {
        focarMaquinasPlanta([nome]);   // aproxima a máquina na planta (Factory Explorer)
        alvo.scrollIntoView({ block: "nearest", behavior: menosMovimento() ? "auto" : "smooth" });   // o balão só abre com o mouse em cima
    } else {
        alvo.scrollIntoView({ block: "center", behavior: menosMovimento() ? "auto" : "smooth" });
    }
}

/* Caminho da OP: uma faixa plana suspensa de máquina em máquina, na ordem da 1ª produção (os números ficam na lista). */
const PLANTA_FAIXA_Z = 240;   // acima da máquina mais alta (~190 com a tampa da platina)
const PLANTA_FAIXA_LARGURA = 40;   // fixa: ~1/3 da faixa antiga, ainda visível em 1440 px

/** Texto "entrou → boas unidade" de uma parada do caminho (números da OP inteira na máquina). */
function textoVolumeCaminho(p) {
    if (p.entrou == null) return "sem produção no Produção";
    return `${formatarNumero(p.entrou)} → ${formatarNumero(p.boas)}${p.unidade ? ` ${p.unidade}` : ""}`;
}

/** A troca de unidade entre duas máquinas: o fator só aparece quando existe (folha → cartucho com cartuchos_por_folha). */
function textoTrocaDeUnidade(antes, depois, fator) {
    if (antes.unidade === depois.unidade) return "";
    if (antes.unidade === "folhas" && depois.unidade === "cartuchos" && fator) return `× ${numeroBr(fator, 2)} por folha`;
    return `${antes.unidade || "sem unidade"} → ${depois.unidade || "sem unidade"}`;
}

/** SVG do caminho (na vista girada): uma faixa fina de largura FIXA de máquina em máquina (pedido do usuário, 2026-11-12:
 * a largura não muda com a perda) e o número de cada parada; os números ficam na lista ao lado e no title. */
function svgCaminhoPlanta(c, giro) {
    const geo = new Map(plantaDoDesenho().maquinas.map((m) => [m.producao, m]));
    const F = coletaPlanta(giro), Z = PLANTA_FAIXA_Z;
    const centro = (p) => { const m = geo.get(p.maquina); return F.gira([m.x + m.w / 2, m.y + m.h / 2, Z]); };
    const w = PLANTA_FAIXA_LARGURA;
    let faixas = "", marcas = "";
    c.paradas.forEach((p, i) => {
        const a = centro(p);
        const proxima = c.paradas[i + 1];
        if (proxima) {
            const b = centro(proxima);
            const dx = b[0] - a[0], dy = b[1] - a[1], L = Math.hypot(dx, dy) || 1, nx = -dy / L / 2, ny = dx / L / 2;
            faixas += `<polygon class="planta-faixa" points="${poligonoPlanta([[a[0] + nx * w, a[1] + ny * w, Z], [b[0] + nx * w, b[1] + ny * w, Z],
                [b[0] - nx * w, b[1] - ny * w, Z], [a[0] - nx * w, a[1] - ny * w, Z]])}"/>`;
        }
        const [x, y] = pontoIso(a[0], a[1], Z + 90);
        const troca = i ? textoTrocaDeUnidade(c.paradas[i - 1], p, c.fator) : "";
        // Na planta, só o número (o mesmo da lista ao lado); os números ficam na lista e no title (texto sobre a planta encavalava nos nomes).
        const titulo = `${i + 1} · ${p.maquina || ""}: ${textoVolumeCaminho(p)} · perda ${p.perda_pct == null ? "-" : `${numeroBr(p.perda_pct, 1)}%`}${troca ? ` · ${troca}` : ""}`;
        marcas += `<g class="planta-caminho-marca"><title>${escapar(titulo)}</title><circle class="planta-caminho-ponto" cx="${x}" cy="${y}" r="62"/><text class="planta-caminho-numero" x="${x}" y="${y}">${i + 1}</text></g>`;
    });
    return faixas + marcas;
}

/** Lista do caminho (no lugar de "Precisa de atenção" quando a planta mostra uma OP). */
function htmlCaminhoListaTurno() {
    const c = plantaCaminho;
    const item = (p, i, desenhada) => `<li>${desenhada ? `<button type="button" class="turno-atencao-item turno-caminho-item" data-acao="turno-atencao" data-valor="${escapar(p.maquina)}">` : '<div class="turno-atencao-item turno-caminho-item turno-caminho-fora">'}
        <b>${i}${escapar(p.maquina)}</b><span>${escapar(textoVolumeCaminho(p))}</span>
        <span class="turno-atencao-tempo">${p.perda_pct == null ? "" : `${numeroBr(p.perda_pct, 1)}%`}</span>${desenhada ? "</button>" : "</div>"}</li>`;
    const corpo = c.carregando ? '<p class="texto-suave">Carregando...</p>' : c.erro ? `<p>${escapar(c.erro)}</p>`
        : `${c.paradas.length ? `<ul>${c.paradas.map((p, i) => item(p, `${i + 1} · `, true)).join("")}</ul>` : '<p class="texto-suave">Nenhuma máquina da OP está no desenho.</p>'}
           ${c.fora.length ? `<h2>Fora do desenho</h2><ul>${c.fora.map((p) => item(p, "", false)).join("")}</ul>` : ""}`;
    return `<aside class="cartao turno-atencao" aria-label="Caminho da OP">
        <h2>Caminho da OP ${linkOp(c.op)}${htmlAjuda("Na ordem da 1ª produção no Produção em cada máquina. Em cada uma: o que entrou (produzida) → as peças boas, na unidade da máquina, e a perda %, da OP inteira na máquina (os números da página da OP). Na planta, a faixa liga as máquinas na ordem; quando a unidade muda, a lista diz.")}</h2>
        ${corpo}
        <a href="#/turno?planta=1${c.daPesquisa ? "&limpar=1" : ""}" class="botao botao-texto botao-pequeno">Tirar o caminho</a></aside>`;
}
