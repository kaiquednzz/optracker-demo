/*
 * views_ajuda.js - tela "Perguntas frequentes" (#/ajuda): de onde vêm os dados, como cada número é calculado e como o
 * sistema roda. Pensada para a TI e para especialistas (gestão, analistas): resposta curta, sem jargão de programação.
 * O grupo "Posso confiar?" serve para responder "de onde veio esse número?": cada resposta diz de onde (sistema e
 * tabela), como foi conferido (com números), quando pode não bater e como conferir. Só cite conferência que foi feita.
 * Cada pergunta é um <details> (clicar abre); a busca do topo esconde as que não têm o termo.
 * Ao mudar uma regra do sistema, atualize a resposta aqui também (os números citados vêm de backend/config.py).
 */

/*
 * Origem de cada dado: o banco, a view ou tabela e as colunas. O nome do banco é o escrito aqui (FAQ_BANCOS_PADRAO);
 * se o servidor estiver ligado a outro banco, /api/ajuda/bancos (o DATABASE= da conexão) corrige o nome na tela. O nome
 * do SERVIDOR nunca entra (o repositório é público). As views e
 * tabelas citadas aqui são conferidas contra a fonte de dados (test_pwa.TestePerguntasFrequentes).
 */
const FAQ_BANCOS_PADRAO = { erp: "ERP (fictício)", producao: "Produção (fictício)", apontamentos: "Apontamentos (fictício)" };

function faqBanco(chave) {
    return `<code class="faq-banco" data-banco="${chave}">${FAQ_BANCOS_PADRAO[chave]}</code>`;
}

const PERGUNTAS_FREQUENTES = [
    {
        id: "confianca", titulo: "Posso confiar nos números?",
        perguntas: [
            ['Os dados desta demonstração são reais?',
                `<p>Não. Empresa, máquinas, clientes, produtos, OPs, lotes e pessoas são <b>inventados</b> por um gerador. As regras de cálculo e as telas são as do sistema.</p>`],
            ['De onde vem cada número?',
                `<p>No uso real o sistema lê três fontes (ERP, sistema de produção e apontamentos). Aqui são bases sintéticas com a mesma estrutura.</p>`],
            ['O sistema altera os sistemas de origem?',
                `<p>Não. Ele só <b>lê</b>. Correções são feitas na origem e aparecem na próxima atualização.</p>`],
        ],
    },
    {
        id: "calculos", titulo: "Números e cálculos",
        perguntas: [
            ['O que são Produzida, Peças boas e Perda?',
                `<p><b>Peças boas</b> são as aproveitadas. <b>Perda</b> é a soma dos motivos lançados. <b>Produzida</b> = boas + perda.</p>`],
            ['Como é calculada a perda %?',
                `<p>Perda ÷ produzida, no mesmo recorte de período, máquina e filtros.</p>`],
            ['Quando começa o dia?',
                `<p>Às <b>6h</b>. O dia de produção vai das 6h às 6h do dia seguinte.</p>`],
            ['Unidades diferentes são somadas?',
                `<p>Nunca. Folhas, cartuchos e kg aparecem separados.</p>`],
            ['Como é a conta de Performance?',
                `<p>Horas padrão (peças boas ÷ velocidade planejada) ÷ horas em produção. Somam-se horas, nunca velocidades.</p>`],
            ['E o OEE?',
                `<p>Disponibilidade × Performance × Qualidade. As metas desta demonstração são fictícias.</p>`],
        ],
    },
    {
        id: "ti", titulo: "Para a TI",
        perguntas: [
            ['Como o sistema é construído?',
                `<p>Python, Flask e pandas no servidor; HTML, CSS e JavaScript puro na interface, sem etapa de build.</p>`],
            ['Muita gente usando pesa?',
                `<p>Cada tela é calculada uma vez por atualização dos dados e reaproveitada para todos.</p>`],
        ],
    },
];

/** Página inteira: busca, atalhos para os grupos e as perguntas (cada uma abre ao clicar). */
function htmlPerguntasFrequentes() {
    const atalhos = PERGUNTAS_FREQUENTES.map((g) => `<a class="chip" href="#/ajuda" data-faq-grupo="${g.id}">${escapar(g.titulo)}</a>`).join("");
    const grupos = PERGUNTAS_FREQUENTES.map((g) => `<section class="cartao secao faq-grupo" id="faq-${g.id}" aria-labelledby="faq-titulo-${g.id}">
            <h2 id="faq-titulo-${g.id}">${escapar(g.titulo)}</h2>
            ${g.perguntas.map(([pergunta, resposta]) => `<details class="faq-item">
                <summary>${escapar(pergunta)}</summary>
                <div class="faq-resposta ${resposta.includes("faq-mapa") ? "faq-resposta-larga" : ""}">${resposta}</div>
            </details>`).join("")}
        </section>`).join("");
    return `<div class="tela tela-faq">
        <div class="titulo-pagina">
            <h1>Perguntas frequentes</h1>
        </div>
        <div class="faq-busca">
            <input type="search" id="faq-termo" data-faq-busca placeholder="Procurar uma pergunta (ex.: perda, CPA, planta)" aria-label="Procurar uma pergunta" autocomplete="off">
            <div class="faq-atalhos">${atalhos}</div>
        </div>
        
        <p class="vazio" id="faq-nada" hidden>Nenhuma pergunta com esse termo.</p>
        ${grupos}
    </div>`;
}

/** "7h, 12h e 15h" a partir de ["7", "12", "15"]. */
function textoDosHorariosDoFaq(horas) {
    const itens = horas.map((h) => `${h}h`);
    return itens.length > 1 ? `${itens.slice(0, -1).join(", ")} e ${itens[itens.length - 1]}` : itens.join("");
}

/** Os números das regras que a tela de regras pode mudar (o texto fixo é só o reserva, se o servidor não responder). */
function preencherRegrasDoFaq(regras) {
    const horas = Array.isArray(regras.atualizacao_automatica) ? regras.atualizacao_automatica : null;
    const textos = {
        producao_minima: regras.producao_minima != null ? formatarNumero(regras.producao_minima) : null,
        horas_minimas: regras.horas_minimas,
        // Performance: números com vírgula (1,1), como no texto.
        fator_planejado: regras.fator_planejado != null ? String(regras.fator_planejado).replace(".", ",") : null,
        trecho_max_h: regras.trecho_max_h,
        maquina_max: regras.maquina_max != null ? String(regras.maquina_max).replace(".", ",") : null,
        maquina_pares_min: regras.maquina_pares_min,
        maxima: regras.maxima != null ? String(regras.maxima).replace(".", ",") : null,
        turno_minutos_cache: regras.turno_minutos_cache,
        atualizacao_manual_min: regras.atualizacao_manual_min,
        horarios: horas && horas.length ? textoDosHorariosDoFaq(horas) : null,
        horas_sessao: regras.horas_sessao,
        dias_manter_conectado: regras.dias_manter_conectado,
        // Máquinas: as do cadastro dos dados no ar (código + regras da tela).
        pares: regras.pares,
        maquinas_com_planta: regras.maquinas_com_planta,
        vezes_por_dia: horas && horas.length ? `${horas.length} ${horas.length === 1 ? "vez" : "vezes"} por dia` : null,
        leituras_por_dia: horas && horas.length ? `${horas.length} ${horas.length === 1 ? "leitura" : "leituras"} por dia` : null,
    };
    Object.entries(textos).forEach(([chave, texto]) => {
        if (texto == null) return;
        document.querySelectorAll(`.tela-faq [data-faq-regra="${chave}"]`).forEach((el) => { el.textContent = texto; });
    });
}

/** Troca "banco do ERP"... pelo nome real de cada banco (só o nome; sem o modo banco, fica o texto genérico). */
async function preencherBancosDoFaq() {
    try {
        const r = await Api.bancosDaAjuda();
        // Meses de histórico dos dados no ar (regra sistema.meses_de_historico, vale na próxima leitura do banco).
        Object.entries(r.meses || {}).forEach(([chave, meses]) => document.querySelectorAll(`.tela-faq [data-faq-meses="${chave}"]`)
            .forEach((el) => { el.textContent = meses; }));
        preencherRegrasDoFaq(r.regras || {});
        if (!r.banco) return;
        document.querySelectorAll(".tela-faq [data-banco]").forEach((el) => {
            const nome = r.bancos[el.dataset.banco];
            if (nome) {
                el.textContent = nome;
                el.title = FAQ_BANCOS_PADRAO[el.dataset.banco];
            }
        });
    } catch (erro) {
        // Sem o nome, fica o texto genérico ("banco do ERP").
    }
}

/** Esconde as perguntas sem o termo (sem acento e sem diferença de maiúsculas) e abre as que sobraram. */
function filtrarPerguntasFrequentes(termo) {
    const t = normalizarBusca(termo || "");
    let visiveis = 0;
    document.querySelectorAll(".tela-faq .faq-grupo").forEach((grupo) => {
        let noGrupo = 0;
        grupo.querySelectorAll(".faq-item").forEach((item) => {
            const casa = !t || normalizarBusca(item.textContent).includes(t);
            item.hidden = !casa;
            item.open = Boolean(t) && casa;
            if (casa) noGrupo++;
        });
        grupo.hidden = !noGrupo;
        visiveis += noGrupo;
    });
    const nada = document.getElementById("faq-nada");
    if (nada) nada.hidden = visiveis > 0;
}

document.addEventListener("input", (evento) => {
    if (evento.target.matches && evento.target.matches("[data-faq-busca]")) filtrarPerguntasFrequentes(evento.target.value);
});

// Atalhos dos grupos: rolam até o grupo sem mudar a rota (o "#" da URL é o da tela).
document.addEventListener("click", (evento) => {
    const atalho = evento.target.closest && evento.target.closest("[data-faq-grupo]");
    if (!atalho) return;
    evento.preventDefault();
    document.getElementById(`faq-${atalho.dataset.faqGrupo}`)?.scrollIntoView({ behavior: "smooth", block: "start" });
});
