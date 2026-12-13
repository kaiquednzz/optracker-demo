/*
 * sw.js - "service worker" do aplicativo instalado (PWA).
 *
 * O que ele faz:
 * - Guarda a "casca" do sistema (HTML, CSS, JS, ícones) para o aplicativo abrir mesmo sem rede;
 *   sem conexão, a tela abre e avisa "Sem conexão com o servidor".
 * - Sempre tenta a rede primeiro: quando o sistema é atualizado, a versão nova aparece na hora.
 * - NUNCA guarda dados (/api): OPs e números vêm sempre frescos do servidor.
 *
 * Servido em /sw.js (ver app.py) para valer para o site inteiro. Ao mudar a lista de arquivos
 * abaixo, aumente VERSAO para o cache antigo ser apagado.
 */
const VERSAO = "optracker-v35";  // v35: a casca ganhou as 9 fontes woff2 que faltavam
const CASCA = [
    "/",
    "/static/css/styles.css",
    "/static/css/painel.css",
    "/static/css/operacao.css",
    "/static/css/materiais.css",
    "/static/css/oee.css",
    "/static/css/inicio.css",
    "/static/css/rastreio.css",
    "/static/css/login.css",
    "/static/css/regras.css",
    "/static/css/chefias.css",
    "/static/css/pauta.css",
    "/static/css/prelo.css",
    "/static/css/vidro.css",
    "/static/css/movimento.css",
    "/static/js/api.js",
    "/static/js/store.js",
    "/static/js/views.js",
    "/static/js/graficos.js",
    "/static/js/tabelas.js",
    "/static/js/movimento.js",
    "/static/js/lente.js",
    "/static/js/views_painel.js",
    "/static/js/views_perdas.js",
    "/static/js/views_perdas_etapas.js",
    "/static/js/views_setup.js",
    "/static/js/views_paradas.js",
    "/static/js/views_performance.js",
    "/static/js/views_oee.js",
    "/static/js/views_inicio.js",
    "/static/js/views_entregas.js",
    "/static/js/views_atendimento.js",
    "/static/js/views_tintas.js",
    "/static/js/planta_matriz.js",
    "/static/js/planta_filial.js",
    "/static/js/planta_navegacao.js",
    "/static/js/planta_3d.js",
    "/static/js/views_turno.js",
    "/static/js/views_resumo.js",
    "/static/js/views_chefias.js",
    "/static/js/views_dia.js",
    "/static/js/views_pauta.js",
    "/static/js/views_comparar.js",
    "/static/js/views_config.js",
    "/static/js/views_materiais.js",
    "/static/js/views_rastreio.js",
    "/static/js/views_login.js",
    "/static/js/views_usuarios.js",
    "/static/js/views_regras.js",
    "/static/js/views_ajuda.js",
    "/static/js/app.js",
    "/static/assets/fontes-texto/ibm-plex-sans-latin-400-normal.woff2",
    "/static/assets/fontes-texto/ibm-plex-sans-latin-500-normal.woff2",
    "/static/assets/fontes-texto/ibm-plex-sans-latin-600-normal.woff2",
    "/static/assets/fontes-texto/ibm-plex-sans-latin-700-normal.woff2",
    "/static/assets/fontes-texto/ibm-plex-sans-latin-ext-400-normal.woff2",
    "/static/assets/fontes-texto/ibm-plex-sans-latin-ext-500-normal.woff2",
    "/static/assets/fontes-texto/ibm-plex-sans-latin-ext-600-normal.woff2",
    "/static/assets/fontes-texto/ibm-plex-sans-latin-ext-700-normal.woff2",
    "/static/assets/fontes-texto/ibm-plex-mono-latin-400-normal.woff2",
    "/static/assets/fontes-texto/ibm-plex-mono-latin-500-normal.woff2",
    "/static/assets/fontes-texto/ibm-plex-mono-latin-600-normal.woff2",
    "/static/assets/fontes-texto/ibm-plex-mono-latin-ext-400-normal.woff2",
    "/static/assets/fontes-texto/ibm-plex-mono-latin-ext-500-normal.woff2",
    "/static/assets/fontes-texto/ibm-plex-mono-latin-ext-600-normal.woff2",
    "/static/assets/logo.svg",
    "/static/assets/logo-branco.svg",
    "/static/assets/favicon.svg",
];

self.addEventListener("install", (evento) => {
    // Se algum arquivo falhar, instala mesmo assim (o cache vai sendo preenchido no uso).
    evento.waitUntil(caches.open(VERSAO).then((cache) => Promise.all(CASCA.map((url) => cache.add(url).catch(() => {}))))
        .then(() => self.skipWaiting()));
});

self.addEventListener("activate", (evento) => {
    evento.waitUntil(caches.keys()
        .then((nomes) => Promise.all(nomes.filter((n) => n !== VERSAO).map((n) => caches.delete(n))))
        .then(() => self.clients.claim()));
});

self.addEventListener("fetch", (evento) => {
    const pedido = evento.request;
    const url = new URL(pedido.url);
    // Só a casca do próprio sistema: dados (/api), outros sites e envios (POST/PUT) vão direto à rede.
    if (pedido.method !== "GET" || url.origin !== self.location.origin || url.pathname.startsWith("/api/")) return;

    const navegacao = pedido.mode === "navigate";
    evento.respondWith(
        fetch(pedido)
            .then((resposta) => {
                if (resposta.ok) {
                    const copia = resposta.clone();
                    caches.open(VERSAO).then((cache) => cache.put(navegacao ? "/" : pedido, copia));
                }
                return resposta;
            })
            .catch(() => caches.match(navegacao ? "/" : pedido).then((guardada) => guardada || Response.error())),
    );
});
