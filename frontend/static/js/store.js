/*
 * store.js - memória do navegador (localStorage).
 *
 * Guarda, só neste computador/navegador: OPs fixadas, OPs vistas recentemente, últimas
 * pesquisas e o tema (claro/escuro, em localStorage); a planta do cabeçalho fica no sessionStorage (até fechar a
 * aba). Se o navegador bloquear o armazenamento, o sistema continua funcionando normalmente, só não
 * lembra dessas coisas.
 */
const Memoria = (() => {
    const CHAVES = {
        fixadas: "optracker.fixadas",
        recentes: "optracker.recentes",
        pesquisas: "optracker.pesquisas",
        tema: "optracker.tema",
    };
    const LIMITE_RECENTES = 12;
    const LIMITE_PESQUISAS = 8;

    function ler(chave, padrao) {
        try {
            const texto = localStorage.getItem(chave);
            return texto ? JSON.parse(texto) : padrao;
        } catch {
            return padrao;
        }
    }

    function gravar(chave, valor) {
        try { localStorage.setItem(chave, JSON.stringify(valor)); } catch { /* sem armazenamento: tudo bem */ }
    }

    /** Guarda só o essencial de uma OP (o resto vem sempre fresco da API). */
    function resumir(op) {
        const util = (v) => (v && v !== "-" ? v : "");
        return { numero: op.numero, cliente: util(op.cliente), produto: util(op.produto) };
    }

    return {
        /** Tema guardado ("claro"/"escuro"); "" = nunca escolhido (vale o do sistema, no app.js). */
        tema: () => { const t = ler(CHAVES.tema, ""); return t === "claro" || t === "escuro" ? t : ""; },
        guardarTema(tema) { if (tema === "claro" || tema === "escuro") gravar(CHAVES.tema, tema); },

        fixadas: () => ler(CHAVES.fixadas, []),
        estaFixada: (numero) => ler(CHAVES.fixadas, []).some((o) => o.numero === numero),
        /** Fixa/desafixa e devolve true se agora está fixada. */
        alternarFixada(op) {
            const lista = ler(CHAVES.fixadas, []);
            const existe = lista.some((o) => o.numero === op.numero);
            gravar(CHAVES.fixadas, existe ? lista.filter((o) => o.numero !== op.numero) : [resumir(op), ...lista]);
            return !existe;
        },

        recentes: () => ler(CHAVES.recentes, []),
        registrarVisita(op) {
            const lista = ler(CHAVES.recentes, []).filter((o) => o.numero !== op.numero);
            gravar(CHAVES.recentes, [resumir(op), ...lista].slice(0, LIMITE_RECENTES));
        },
        limparRecentes: () => gravar(CHAVES.recentes, []),

        pesquisas: () => ler(CHAVES.pesquisas, []),
        registrarPesquisa(rotulo, caminho) {
            if (!rotulo) return;
            const lista = ler(CHAVES.pesquisas, []).filter((p) => p.caminho !== caminho);
            gravar(CHAVES.pesquisas, [{ rotulo, caminho }, ...lista].slice(0, LIMITE_PESQUISAS));
        },
        limparPesquisas: () => gravar(CHAVES.pesquisas, []),
    };
})();

/*
 * Filtros que viajam entre as telas de análise (pedido do usuário, 2026-11-09: "ao filtrar em setup, quando eu for
 * para perdas, os filtros continuarem aplicados"). Só os comuns (CAMPOS); os próprios de cada tela (tipo de setup,
 * motivo...) não viajam. sessionStorage, como a planta: valem enquanto a aba estiver aberta. Valor igual ao padrão da
 * tela não é guardado; campo que a tela não tem é ignorado nela, mas continua guardado para a próxima.
 */
const FiltrosComuns = (() => {
    const CHAVE = "optracker.filtros";
    const CAMPOS = ["periodo", "periodo_de", "periodo_ate", "maquina", "setor", "faca", "cliente", "produto", "op",
        "turno", "operador", "status"];
    let guardados = {};
    try { guardados = JSON.parse(sessionStorage.getItem(CHAVE) || "{}") || {}; } catch { /* sem armazenamento */ }
    const gravar = () => { try { sessionStorage.setItem(CHAVE, JSON.stringify(guardados)); } catch { /* tudo bem */ } };

    return {
        CAMPOS,
        /** Os guardados que esta tela tem (padrao = o padrão da tela). */
        daTela: (padrao) => Object.fromEntries(CAMPOS.filter((c) => c in padrao && guardados[c]).map((c) => [c, guardados[c]])),
        guardar(p, padrao) {
            CAMPOS.forEach((c) => {
                if (!(c in padrao)) return;
                if (p[c] && p[c] !== padrao[c]) guardados[c] = p[c];
                else delete guardados[c];
            });
            gravar();
        },
        limpar() { guardados = {}; gravar(); },
    };
})();

/*
 * Planta (Planta Matriz, Planta Filial ou as duas). Escolhe-se no cabeçalho, que vale para todas as telas e só enquanto a
 * aba estiver aberta (sessionStorage): o sistema sempre abre em "Ambas" (decisão do usuário). Um link pode trazer
 * a planta da tela (planta=; "ambas" quando o cabeçalho tem uma e o link quer as duas), e o cabeçalho mostra essa.
 * Na lista de OPs, a OP entra se passou pela planta; nas análises, só as máquinas da planta.
 */
const Planta = (() => {
    const CHAVE = "optracker.planta";
    const NOMES = { matriz: "Planta Matriz", filial: "Planta Filial" };
    let doCabecalho = "";
    try {
        const salva = sessionStorage.getItem(CHAVE) || "";
        doCabecalho = NOMES[salva] ? salva : "";
    } catch { /* sem armazenamento: abre em Ambas */ }

    return {
        NOMES,
        /** [["ambas", "Ambas"], ["matriz", "Planta Matriz"], ...] para os seletores. */
        OPCOES: [["ambas", "Ambas"], ...Object.entries(NOMES)],
        /** Planta do cabeçalho ("" = as duas). */
        doCabecalho: () => doCabecalho,
        definirDoCabecalho(valor) {
            doCabecalho = NOMES[valor] ? valor : "";
            try { sessionStorage.setItem(CHAVE, doCabecalho); } catch { /* tudo bem */ }
        },
        /** A planta que vale numa tela: a do link (planta=) ou, sem ela, a do cabeçalho. "" = as duas. */
        efetiva(daTela) {
            if (daTela === "ambas") return "";
            return NOMES[daTela] ? daTela : doCabecalho;
        },
        /** Planta para um link ("ambas" ou a planta) -> valor de planta= ("" = seguir o cabeçalho). */
        paraLink(escolha) {
            const valor = NOMES[escolha] ? escolha : "";
            return valor === doCabecalho ? "" : (valor || "ambas");
        },
        /** "filial" -> "Planta Filial"; "" -> "Ambas". */
        nome: (chave) => NOMES[chave] || "Ambas",
    };
})();
