/**
 * Início (2026-12-13): o OEE da Base Produção de um setor no centro, em HORAS, e onde olhar primeiro.
 * Pedido do usuário: "a home ser um hub simples, que cumprimenta o user, e convida ele às telas de acordo com o
 * problema da fábrica no momento... usando o OEE como principal da tela". Os números vêm de /api/inicio
 * (services/inicio.py), que usa a mesma conta da tela OEE; nada é calculado aqui.
 * O painel antigo do Início continua em #/visao-geral ("Painel do período").
 */

const PERIODOS_INICIO = [["7d", "7 dias"], ["30d", "30 dias"], ["mes", "Este mês"], ["mes_passado", "Mês passado"]];

/** Cada fator do OEE dito do jeito de quem está na fábrica, com o nome técnico embaixo. */
const FATORES_INICIO = {
    disponibilidade: { titulo: "Paradas e setup", nome: "Disponibilidade" },
    performance: { titulo: "Velocidade abaixo do padrão", nome: "Performance" },
    qualidade: { titulo: "Peças perdidas", nome: "Qualidade" },
};

/** O que fica guardado entre as visitas: o período e o setor escolhidos. */
const EstadoInicio = {
    ler() {
        try { return JSON.parse(localStorage.getItem("optracker.inicio") || "{}") || {}; } catch { return {}; }
    },
    guardar(valor) {
        try { localStorage.setItem("optracker.inicio", JSON.stringify({ ...EstadoInicio.ler(), ...valor })); } catch { /* sem armazenamento: vale só nesta visita */ }
    },
};

/** "IMPRESSÃO OFFSET 3B · Itapevi" -> "Impressão offset 3B · Itapevi" (o nome vem do cadastro do OEE em maiúsculas). */
function nomeSetorInicio(nome) {
    const texto = String(nome || "").toLocaleLowerCase("pt-BR")
        .replace(/\b(\d+)b\b/g, "$1B").replace(/\bvlf\b/g, "VLF").replace(/\bitapevi\b/g, "Itapevi");
    return texto.charAt(0).toLocaleUpperCase("pt-BR") + texto.slice(1);
}

function saudacaoInicio() {
    const hora = new Date().getHours();
    const bom = hora < 12 ? "Bom dia" : hora < 18 ? "Boa tarde" : "Boa noite";
    const nome = (typeof Sessao !== "undefined" && Sessao.usuario && Sessao.usuario.nome || "").trim().split(/\s+/)[0];
    return nome ? `${bom}, ${nome}` : bom;
}

/** "13,3 p.p. abaixo da meta" / "1,1 p.p. acima da meta". */
function distanciaDaMetaInicio(real, meta) {
    if (real === null || real === undefined || meta === null || meta === undefined) return "";
    const pp = (real - meta) * 100;
    if (Math.abs(pp) < 0.05) return "na meta";
    return `${numeroBr(Math.abs(pp), 1)} p.p. ${pp < 0 ? "abaixo" : "acima"} da meta`;
}

function htmlEsqueletoInicio() {
    const estado = EstadoInicio.ler();
    return `<div class="tela tela-inicio">
        <header class="inicio-topo">
            <h1>${escapar(saudacaoInicio())}</h1>
            ${htmlPeriodosInicio(estado.periodo || "30d")}
        </header>
        <div id="inicio-conteudo" aria-live="polite"><p class="inicio-carregando">Carregando o OEE dos setores…</p></div>
    </div>`;
}

function htmlPeriodosInicio(atual) {
    return `<div class="segmentos" role="group" aria-label="Período">${PERIODOS_INICIO.map(([valor, rotulo]) =>
        `<button type="button" class="segmento ${valor === atual ? "ativo" : ""}" data-inicio-periodo="${valor}" aria-pressed="${valor === atual}">${rotulo}</button>`).join("")}</div>`;
}

/** A frase do topo: o setor, a distância da meta e o fator que mais tirou horas. */
function fraseInicio(s) {
    const nome = nomeSetorInicio(s.nome);
    const maior = [...s.fatores].filter((f) => f.horas_perdidas).sort((a, b) => b.horas_perdidas - a.horas_perdidas)[0];
    const onde = maior ? ` O que mais tirou tempo foi ${FATORES_INICIO[maior.fator].titulo.toLowerCase()}: ${horasMinutos(maior.horas_perdidas)}.` : "";
    if (s.oee === null || s.oee === undefined) return `${nome} não tem OEE: sem Performance neste setor.${onde}`;
    const dist = distanciaDaMetaInicio(s.oee, s.meta);
    return `${nome} está com OEE de ${pctOee(s.oee)}${dist ? `, ${dist}` : ""}.${onde}`;
}

function htmlSetoresInicio(setores, escolhido) {
    // O mais abaixo da meta primeiro; os sem OEE (colagem, sem Performance) no fim.
    const ordem = [...setores].sort((a, b) => (b.distancia ?? -Infinity) - (a.distancia ?? -Infinity));
    return `<nav class="inicio-setores" aria-label="Setores da Base Produção">${ordem.map((s) => {
        const ativo = s.nome === escolhido;
        const abaixo = s.distancia !== null && s.distancia > 0;
        const valor = s.oee === null ? "sem OEE" : pctOee(s.oee);
        const titulo = s.oee === null ? "Sem OEE: sem Performance neste setor (padrão em m/min)"
            : `OEE ${pctOee(s.oee)}${s.meta !== null ? `, meta ${pctOee(s.meta)} (${distanciaDaMetaInicio(s.oee, s.meta)})` : ""}`;
        return `<button type="button" class="inicio-setor ${ativo ? "ativo" : ""}" data-inicio-setor="${escapar(s.nome)}" aria-pressed="${ativo}" title="${escapar(titulo)}">
            <span class="inicio-setor-nome">${escapar(nomeSetorInicio(s.nome))}</span>
            <span class="inicio-setor-valor">${valor}${s.meta !== null && s.oee !== null ? ` <span class="${abaixo ? "aval-ruim" : "aval-bom"}" aria-label="${abaixo ? "abaixo" : "acima"} da meta">${abaixo ? "▼" : "▲"}</span>` : ""}</span>
        </button>`;
    }).join("")}</nav>`;
}

/** As horas de carga do setor, divididas em: efetivas, paradas, setup, velocidade e qualidade. */
function htmlHorasInicio(h, semPerformance) {
    const partes = [
        ["efetivas", "Produção boa", h.efetivas],
        ["paradas", "Paradas", h.paradas],
        ["setup", "Setup", h.setup],
        ["velocidade", "Velocidade baixa", h.velocidade],
        ["qualidade", "Peças perdidas", h.qualidade],
    ].filter(([, , v]) => v !== null && v !== undefined && v > 0);
    const total = h.carga || 0;
    if (!total) return "";
    const barra = partes.map(([classe, rotulo, v]) =>
        `<span class="inicio-horas-parte inicio-horas-${classe}" style="flex-grow:${v}" title="${escapar(`${rotulo}: ${horasMinutos(v)}`)}"></span>`).join("");
    const legenda = partes.map(([classe, rotulo, v]) => `<li><span class="inicio-horas-marca inicio-horas-${classe}" aria-hidden="true"></span>
        <span>${rotulo}</span><b>${horasMinutos(v)}</b><small>${numeroBr(v / total * 100, 0)}%</small></li>`).join("");
    const nota = semPerformance
        ? "Sem Performance neste setor (o padrão de velocidade da colagem é em m/min): a velocidade fica fora da conta."
        : h.performance_acima ? "A Performance passou de 100%: aqui ela conta como 100%." : "";
    return `<div class="inicio-horas">
        <div class="inicio-horas-barra" role="img" aria-label="${escapar(partes.map(([, r, v]) => `${r} ${horasMinutos(v)}`).join(", "))}">${barra}</div>
        <ul class="inicio-horas-legenda">${legenda}</ul>
        <p class="inicio-horas-nota">De ${horasMinutos(total)} de carga, sem as paradas planejadas, o fora de turno e a ociosidade.${nota ? ` ${nota}` : ""}
            ${htmlAjuda("Carga = as horas em que a máquina deveria produzir (a mesma da tela OEE, Base Produção). Paradas + setup = carga − horas produtivas (Disponibilidade). Velocidade = horas produtivas × (1 − Performance). Peças perdidas = horas produtivas × Performance × (1 − Qualidade). O que sobra é a produção boa no ritmo padrão (= carga × OEE).")}</p>
    </div>`;
}

function linkInicio(href, rotulo) {
    return `<a class="inicio-link" href="${href}">${escapar(rotulo)} <span aria-hidden="true">→</span></a>`;
}

/** Uma linha de "Onde olhar primeiro": o fator, as horas que tirou e a máquina mais longe da meta nele. */
function htmlFatorInicio(f, periodo) {
    const info = FATORES_INICIO[f.fator];
    const q = (extra) => `periodo=${encodeURIComponent(periodo)}${extra}`;
    let detalhe = "", acao = "";
    if (f.sem_performance) {
        detalhe = '<p class="inicio-fator-vazio">Sem Performance neste setor: o padrão de velocidade da colagem é em m/min, como na planilha.</p>';
    } else if (!f.maquina) {
        detalhe = '<p class="inicio-fator-vazio">Todas as máquinas do setor estão na meta.</p>';
    } else {
        const m = f.maquina;
        const maq = `&maquina=${encodeURIComponent(m.nome_producao)}`;
        let lancado = "";
        if (f.fator === "disponibilidade" && m.codigo) {
            lancado = `<div><dt>Mais lançado nela</dt><dd>${escapar(m.codigo.nome)} <small>${horasMinutos(m.codigo.horas)}</small></dd></div>`;
            acao = m.codigo.categoria === "Setup"
                ? linkInicio(`#/setup?${q(maq)}`, `Ver o setup da ${m.nome}`)
                : linkInicio(`#/paradas?${q(maq)}`, `Ver as paradas da ${m.nome}`);
        } else if (f.fator === "disponibilidade") {
            acao = linkInicio(`#/paradas?${q(maq)}`, `Ver as paradas da ${m.nome}`);
        } else if (f.fator === "performance") {
            acao = linkInicio(`#/performance?${q(maq)}`, `Ver a performance da ${m.nome}`);
        } else {
            if (m.motivo) lancado = `<div><dt>Mais lançado nela</dt><dd>${escapar(m.motivo.nome)} <small>${formatarNumero(m.motivo.pecas)} peças</small></dd></div>`;
            acao = linkInicio(`#/perdas?${q(maq)}`, `Ver as perdas da ${m.nome}`);
        }
        detalhe = `<dl class="inicio-fator-maquina">
            <div><dt>Mais longe da meta</dt><dd><b>${escapar(m.nome)}</b> ${pctOee(m.real)} <small>meta ${pctOee(m.meta)}</small></dd></div>
            ${lancado}
        </dl>`;
    }
    return `<li class="inicio-fator">
        <div class="inicio-fator-cab">
            <h3>${info.titulo}</h3>
            <p>${info.nome} ${pctOee(f.real)}${f.meta !== null && f.meta !== undefined ? ` <small>meta ${pctOee(f.meta)}</small>` : ""}</p>
        </div>
        <div class="inicio-fator-horas">${f.horas_perdidas ? `<b>${horasMinutos(f.horas_perdidas)}</b><small>perdidas</small>` : "<b>–</b>"}</div>
        ${detalhe}
        <div class="inicio-fator-acao">${acao}</div>
    </li>`;
}

function htmlInicio(d, periodo) {
    if (d.indisponivel) {
        return `<div class="cartao inicio-vazio"><p>O OEE da Base Produção não está disponível agora: ${escapar(d.indisponivel)}</p>
            <p>${linkInicio("#/visao-geral", "Abrir o painel do período")}</p></div>`;
    }
    if (!d.setor) {
        return `<div class="cartao inicio-vazio"><p>Nenhuma máquina da Base Produção trabalhou neste período.</p></div>`;
    }
    const s = d.setor;
    const fatores = [...s.fatores].sort((a, b) => (b.horas_perdidas || 0) - (a.horas_perdidas || 0));
    const antes = s.anterior !== null && s.anterior !== undefined && s.oee !== null
        ? `<p class="inicio-oee-antes">Era ${pctOee(s.anterior)} no período anterior</p>` : "";
    return `<p class="inicio-achado">${escapar(fraseInicio(s))}</p>
        ${htmlSetoresInicio(d.setores, s.nome)}
        <section class="cartao inicio-oee" aria-labelledby="inicio-oee-titulo">
            <div class="inicio-oee-numero">
                <h2 id="inicio-oee-titulo">OEE de ${escapar(nomeSetorInicio(s.nome))}</h2>
                <p class="inicio-oee-valor">${s.oee === null ? "–" : pctOee(s.oee)}</p>
                ${s.meta !== null && s.oee !== null ? `<p class="inicio-oee-meta ${s.distancia > 0 ? "aval-ruim" : "aval-bom"}">${s.distancia > 0 ? "▼" : "▲"} ${distanciaDaMetaInicio(s.oee, s.meta)} <small>(meta ${pctOee(s.meta)})</small></p>` : ""}
                ${antes}
            </div>
            ${htmlHorasInicio(s.horas, s.sem_performance)}
        </section>
        <section class="inicio-onde" aria-labelledby="inicio-onde-titulo">
            <h2 id="inicio-onde-titulo">Onde olhar primeiro</h2>
            <ol class="cartao inicio-fatores">${fatores.map((f) => htmlFatorInicio(f, periodo)).join("")}</ol>
        </section>
        <nav class="inicio-mais" aria-label="Mais">
            ${podeVerTela("oee") ? linkInicio(`#/oee?periodo=${encodeURIComponent(periodo)}`, "OEE completo, máquina por máquina") : ""}
            ${podeVerTela("inicio") ? linkInicio(`#/visao-geral?periodo=${encodeURIComponent(periodo)}`, "Painel do período") : ""}
            ${linkInicio("#/turno", "Agora na fábrica")}
        </nav>`;
}

let pedidoInicio = 0;

/** Busca e desenha o Início. Chamada pelo rotear (aoFinal) e ao trocar período ou setor. */
async function carregarInicio() {
    const tela = document.querySelector(".tela-inicio");
    if (!tela) return;
    if (!tela.dataset.ligada) {
        tela.dataset.ligada = "1";
        tela.addEventListener("click", (e) => {
            const periodo = e.target.closest("[data-inicio-periodo]");
            const setor = e.target.closest("[data-inicio-setor]");
            if (periodo) {
                EstadoInicio.guardar({ periodo: periodo.dataset.inicioPeriodo });
                tela.querySelector(".inicio-topo .segmentos").outerHTML = htmlPeriodosInicio(periodo.dataset.inicioPeriodo);
                carregarInicio();
            } else if (setor) {
                EstadoInicio.guardar({ setor: setor.dataset.inicioSetor });
                carregarInicio();
            }
        });
    }
    const estado = EstadoInicio.ler();
    const periodo = PERIODOS_INICIO.some(([v]) => v === estado.periodo) ? estado.periodo : "30d";
    const meu = ++pedidoInicio;
    const lugar = document.getElementById("inicio-conteudo");
    lugar.classList.add("atualizando");
    try {
        const d = await Api.inicio({ periodo, setor_oee: estado.setor || "", planta: Planta.doCabecalho() });
        if (meu !== pedidoInicio || !document.body.contains(lugar)) return;
        lugar.innerHTML = htmlInicio(d, periodo);
    } catch (erro) {
        if (meu !== pedidoInicio || erro.status === 401 || erro.trocarSenha) return;
        if (erro.carregando) { setTimeout(() => { if (meu === pedidoInicio) carregarInicio(); }, 1500); return; }
        lugar.innerHTML = `<div class="cartao inicio-vazio"><p>Não foi possível carregar o OEE agora.</p><p class="texto-suave">${escapar(erro.message || "")}</p></div>`;
    } finally {
        if (meu === pedidoInicio) lugar.classList.remove("atualizando");
    }
}
