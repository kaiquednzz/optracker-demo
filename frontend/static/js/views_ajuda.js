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
const FAQ_BANCOS_PADRAO = { erp: "MT_Fábrica Modelo", producao: "Produção4", apontamentos: "MT_Fábrica Modelo" };

/** O nome do banco (preenchido ao abrir a tela por preencherBancosDoFaq). */
function faqBanco(chave) {
    return `<code class="faq-banco" data-banco="${chave}">${FAQ_BANCOS_PADRAO[chave]}</code>`;
}

/** "Banco · View/tabela · Colunas": a linha de origem de uma resposta. `colunas` = lista de nomes (ou texto livre). */
function faqOrigem(banco, objetos, colunas = [], filtro = "") {
    const codigos = (lista) => lista.map((c) => `<code>${c}</code>`).join(", ");
    return `<p class="faq-origem"><span class="faq-origem-rotulo">Banco</span> ${faqBanco(banco)}
        <span class="faq-origem-rotulo">${objetos.length > 1 ? "Views / tabelas" : "View / tabela"}</span> ${codigos(objetos)}
        ${colunas.length ? `<span class="faq-origem-rotulo">Colunas</span> ${codigos(colunas)}` : ""}
        ${filtro ? `<span class="faq-origem-rotulo">Filtro</span> ${filtro}` : ""}</p>`;
}

/** Tabela "dado → banco → view/tabela → colunas" (a resposta-mapa). */
function faqMapaDasOrigens() {
    const linhas = [
        ["Quantidade solicitada, faca", "erp", "dbo.view_usr_trafego", "qtdtotal, faca (por numordem)"],
        ["Status da OP (aberta, encerrada, cancelada)", "erp", "dbo.view_usr_trafego", "situacao (A/E), cancelado"],
        ["Cliente, emissão, encerramento, arte", "erp", "dbo.OrdensProducao", "NomeCliente, DtEmissao, dtencerramento, CodEstrutura"],
        ["Quantidade entregue (CPA)", "erp", "dbo.EstLancamentosEstoque", "Quantidade com Transacao = 'EPA', Status = 'P', DocumentoOrigem1 = OP"],
        ["Paletes, NF do palete, saldo", "erp", "dbo.VIEW_USR_LISTAPALETES", "IdPallet, numnota, qtdatual, ProductionDt, NumOrdem"],
        ["Tintas e verniz da arte", "erp", "dbo.EstrMateriais + dbo.ItensEstoque", "CodItem, usr_posicaotint, Usr_FrenteVerso; CodGrupo TIN, TIN_INT, VERN"],
        ["Materiais e lotes consumidos pela OP", "erp", "dbo.EstLancamentosEstoque", "RMP + RME − DMP, DocumentoOrigem2 = OP, CodItem, Lote"],
        ["Lotes produzidos pela OP", "erp", "dbo.EstLancamentosEstoque", "EPA por Lote, DocumentoOrigem1 = OP"],
        ["Entrada do lote: fornecedor e NF de compra", "erp", "dbo.EstLancamentosEstoque", "ENT: DocumentoOrigem1 = NF, Obs1 = fornecedor"],
        ["Lote que saiu para a máquina (sem OP)", "erp", "dbo.EstLancamentosEstoque + dbo.Recursos", "RMC/DMI: CentroCusto → Recursos.IdCCusto"],
        ["NF de venda, cliente, OC", "erp", "dbo.EstLancamentosEstoque", "REM: DocumentoOrigem1 = NF, Obs1 = cliente, Obs2 = OC"],
        ["Cartão atendido (folhas)", "erp", "dbo.EstLancamentosEstoque + dbo.ItensEstoque", "RMP/RME somam, DMP/DPCI subtraem; TipoDeMaterial = 'PF'"],
        ["Embalagens pela estrutura", "erp", "dbo.OrdProgProcessos, dbo.EstrSaidas, dbo.EstrProcessos, dbo.EstrMateriais", "QtdPorUnidBase × QtdRepetDif × PQtdPedacos ÷ PCadPorGiro"],
        ["Produção, peças boas, perda, motivos, planejado", "producao", "dbo.view_usr_consulta_eventos_PRODUCAO", "QtdeProduzida por DescDet (GoodPieces, Scrap, motivos), QtdPlanejada"],
        ["Máquina, operador, turno, dia", "producao", "dbo.view_usr_consulta_eventos_PRODUCAO", "CodRecurso, NomeOperador, Turno, Turma, dia/mes/ano (dia de produção)"],
        ["Setup, paradas, Agora na fábrica", "producao", "dbo.view_usr_consulta_eventos_PRODUCAO", "DescStatus, GrupoStatus, Classificacao, dtinicio, dtfim"],
        ["Performance: horas em produção e velocidade planejada", "producao", "dbo.view_usr_consulta_eventos_PRODUCAO", "Classificacao = Produção, dtinicio, dtfim; RunSpeed (peças/h = TBLWODet.StdSpeed × 3600)"],
        ["OEE, base Produção: horas e peças por turma", "producao", "dbo.view_usr_consulta_eventos_PRODUCAO", "dia/mes/ano (dia de produção), Turma, DescStatus, GrupoStatus, Classificacao, dtfim − dtinicio, RunSpeed, GoodPieces, Scrap"],
        ["OEE, base Apontamentos: horas e produção por turno", "apontamentos", "dbo.apontamentos, dbo.codigosapontamento, dbo.plnTMProcessAtv", "QtdHoras, QtdProduzida, DesperdicioAcerto, DesperdicioVirando, classificacao3 do código, RunSpeed × 1,167 ÷ 1,1"],
        ["Etapa em que a perda foi lançada", "producao", "dbo.TBLGoodPiecesEv, dbo.TBLResourceStatusEv, dbo.TBLProductionEv", "DtProduction dentro de RealDtStart–RealDtEnd da mesma máquina"],
        ["Quantidade apontada", "apontamentos", "dbo.apontamentos", "QtdProduzida, CodRecurso, HoraInicio, Turno"],
    ];
    return `<div class="tabela-rolagem"><table class="tabela-compacta faq-mapa"><thead><tr><th>Dado</th><th>Banco</th><th>View / tabela</th><th>Colunas / regra</th></tr></thead>
        <tbody>${linhas.map(([dado, banco, objeto, colunas]) => `<tr><td>${dado}</td><td>${faqBanco(banco)}</td><td>${objeto.split(/\s*[,+]\s*/).map((o) => `<code>${o}</code>`).join("<br>")}</td><td>${colunas}</td></tr>`).join("")}</tbody></table></div>`;
}

const FAQ_GRUPO_CONFIANCA = {
        id: "confianca", titulo: "Posso confiar? De onde vem cada dado",
        perguntas: [
            ["\"De onde vêm esse número?\"",
                `<p>Todo número da tela vem de um lançamento que já existe no ERP (Apontamentos) ou no sistema de produção. O OPTracker <b>não digita, não estima e não corrige</b> nada: só lê e soma. Para provar:</p>
                <ul><li>o <b>logo pequeno</b> ao lado do número diz de qual sistema ele veio; o quadro no topo desta página diz o <b>banco, a view e a coluna</b>;</li>
                <li>o <b>"?"</b> ao lado de cada título diz a regra da conta;</li>
                <li>na página da OP, <b>Registros da OP</b> lista lançamento por lançamento (data, máquina, turno, operador) e o chip <b>Entregas</b> lista cada entrada no estoque (data, palete, NF, quem lançou): é só abrir a mesma OP no sistema de produção ou no Apontamentos e comparar linha a linha;</li>
                <li><b>Exportar para Excel</b> leva os dados com o link da tela e a hora em que foram lidos.</li></ul>
                <p>Se o número estiver errado na origem, ele aparece errado aqui também — e a correção é feita lá.</p>`],
            ["\"Essa arte é mesmo a da OP?\"",
                `${faqOrigem("erp", ["dbo.OrdensProducao", "dbo.EstruturasOp"], ["CodEstrutura", "usr_status_arte"])}
                <p>O código da estrutura da OP é o nome do arquivo na pasta <code>data/demo/artes</code> (<code>&lt;CodEstrutura&gt;.jpg</code>). É a <b>mesma pasta e a mesma regra</b> do relatório "06 - Visualização da Arte" do Apontamentos.</p>
                <p><b>Confira:</b> o código da estrutura aparece no topo da imagem; abra a OP no Apontamentos e compare.</p>
                <p><b>Pode não bater quando:</b> alguém trocou o arquivo na pasta mantendo o mesmo nome — aparece a imagem nova (no relatório 06 também). Se o arquivo não existe, a tela diz "não encontrado": o sistema nunca mostra a arte de outra OP parecida.</p>`],
            ["\"Tem certeza que as tintas da OP são essas?\"",
                `${faqOrigem("erp", ["dbo.EstrMateriais", "dbo.ItensEstoque"], ["CodItem", "usr_posicaotint", "Usr_FrenteVerso", "CodGrupo"], "<code>EstrMateriais.CodEstrutura</code> = a estrutura da OP; <code>CodGrupo</code> TIN, TIN_INT (tinta) ou VERN (verniz)")}
                <p><b>Se comparar com o relatório 08 do Apontamentos:</b> ele filtra por <code>EstrMateriais.Tipo</code> (TIN, FORM) e deixa cerca de metade das tintas de fora (na OP 900001, mostra 3 das 6). A diferença é do relatório, não daqui.</p>
                <p><b>Limite:</b> é o <b>cadastro</b> da arte, não o que foi gasto. A lista de materiais da própria OP (<code>OrdMateriais</code>) não tem permissão de leitura para o usuário do OPTracker. Se a fábrica trocou uma tinta sem mudar o cadastro, o sistema não sabe. O ERP também não guarda quanto de cada tinta a OP vai gastar.</p>`],
            ["\"De onde vêm a produção, as peças boas e a perda?\"",
                `${faqOrigem("producao", ["dbo.view_usr_consulta_eventos_PRODUCAO"], ["QtdeProduzida", "DescDet", "QtdPlanejada", "CodRecurso", "NomeOperador", "Turno", "data"])}
                <p>Peças boas = linhas <code>DescDet = 'GoodPieces'</code> − linhas <code>'Scrap'</code>. Perda = soma, em módulo, das linhas de motivo (todo <code>DescDet</code> que não é GoodPieces, Scrap, Rework nem vazio), como o próprio sistema de produção faz. Planejado = <code>QtdPlanejada</code> da primeira linha da OP na máquina.</p>
                <p><b>Conferido:</b> a perda bate com o resumo do sistema de produção (<code>TBLProductionEv.WOShiftScrap</code>) em <b>8.342 de 8.401 OPs</b> (janeiro a outubro de 2026). Nas 59 restantes, o resumo do próprio sistema de produção está zerado ou menor que os motivos lançados.</p>
                <p><b>Confira:</b> abra a OP, veja <b>Registros da OP</b> e compare com a tela de eventos do sistema de produção no mesmo dia e máquina.</p>`],
            ["\"De onde vem a quantidade entregue (CPA)?\"",
                `${faqOrigem("erp", ["dbo.EstLancamentosEstoque", "dbo.VIEW_USR_LISTAPALETES"], ["Quantidade", "Transacao", "Status", "DocumentoOrigem1", "ObjId_Free_01", "numnota", "qtdatual"])}
                <p>Soma de <code>Quantidade</code> com <code>Transacao = 'EPA'</code> (entrada de produto acabado), <code>Status = 'P'</code> (o 'C' é cancelado) e <code>DocumentoOrigem1</code> = a OP. Saem os paletes (<code>ObjId_Free_01</code> = <code>IdPallet</code> da lista de paletes) com <code>numnota = 0</code> e <code>qtdatual &gt; 0</code>: sem nota fiscal e ainda no estoque.</p>
                <p><b>Exemplo:</b> OP 311545: 16.500 lançados, 13.860 no CPA (o resto em palete sem NF).</p>
                <p><b>Pode não bater quando:</b> o outro relatório conta todos os paletes (dá mais que aqui), ou a OP foi encerrada e o faturamento atrasou (o palete ainda está sem NF e a OP aparece abaixo do solicitado). É uma regra decidida em 09/10/2026 e pode ser revista.</p>
                <p><b>Confira:</b> chip <b>Entregas</b> na OP: cada lançamento com data, palete, NF e quem lançou (<code>Usuario</code>), lido junto com os dados (na mesma leitura do total).</p>`],
            ["\"E a quantidade solicitada, o status e o cliente?\"",
                `<ul><li><b>Solicitada</b> e <b>faca</b>: ${faqOrigem("erp", ["dbo.view_usr_trafego"], ["qtdtotal", "faca", "numordem"])} OP com mais de um item: vale a primeira (a menor) linha, como a planilha do Tráfego sempre fez.</li>
                <li><b>Status</b> (aberta, encerrada, cancelada): ${faqOrigem("erp", ["dbo.view_usr_trafego"], ["situacao", "cancelado"])} A = aberta, E = encerrada, cancelado = 1. O sistema não inventa status: nada de prazo nem de atraso.</li>
                <li><b>Cliente</b>: ${faqOrigem("erp", ["dbo.OrdensProducao"], ["NomeCliente"])} É a unidade que recebe ("Seara - Lages"). O sistema de produção traz o grupo ("JBS", coluna <code>Cliente</code> da view de eventos), que aparece na OP como "Grupo no Produção".</li></ul>`],
            ["\"E a quantidade apontada?\"",
                `${faqOrigem("apontamentos", ["dbo.apontamentos"], ["QtdProduzida", "NumOrdem", "CodRecurso", "HoraInicio", "DtProducao", "Turno"])}
                <p>É o que o operador apontou no Apontamentos. Só para <b>conferência</b>: não entra em nenhuma conta.</p>`],
            ["\"Como o sistema sabe que a máquina do sistema de produção é a mesma do Apontamentos?\"",
                `<p>O sistema de produção chama a máquina pelo <code>CodRecurso</code> da view de eventos (ex.: Impressora 03) e o apontamento pelo <code>CodRecurso</code> da tabela <code>dbo.apontamentos</code> (ex.: IMP 03-A). A ligação é uma lista fechada de <b><span data-faq-regra="pares">40</span> pares</b> confirmados pela produção, um a um (<code>backend/services/maquinas.py</code>; o administrador pode ligar ou desligar um par em Configurações, e vale na próxima atualização dos dados). Nome sem par <b>não é ligado</b> por semelhança: aparece só na Área técnica para alguém confirmar. A planta de cada uma das <span data-faq-regra="maquinas_com_planta">89</span> máquinas também foi confirmada máquina por máquina.</p>`],
            ["\"E o cartão atendido? Bate com o Apontamentos?\"",
                `${faqOrigem("erp", ["dbo.EstLancamentosEstoque", "dbo.ItensEstoque"], ["Transacao", "Quantidade", "DocumentoOrigem2", "Unidade", "TipoDeMaterial"], "<code>TipoDeMaterial = 'PF'</code> (cartão em folha), unidade FL; RMP e RME somam, DMP e DPCI subtraem")}
                <p><b>Folhas:</b> comparado com <b>2.370 relatórios do Apontamentos</b> das mesmas OPs: <b>2.360 iguais</b>. Nos outros 10, o próprio relatório do Apontamentos repete linhas (OP 900002: 12.477 no banco, 9.477 no relatório).</p>
                <p><b>Embalagens:</b> folhas × o rendimento da estrutura (<code>EstrSaidas.QtdPorUnidBase × QtdRepetDif × EstrProcessos.PQtdPedacos ÷ PCadPorGiro</code>, do processo programado na OP em <code>OrdProgProcessos</code>). 1.349 iguais, 11 diferentes (o almoxarifado escreveu outra conversão na requisição) e 93 "sem conversão", em que o sistema prefere não chutar.</p>
                <p><b>Requisição extra:</b> é a transação <code>RME</code> (confirmado no Apontamentos: requisição 900830 da OP 900907, por exemplo). Já está somada nas folhas atendidas e também aparece sozinha. No banco, em 2026: cada RME tem requisição própria, 98% vêm depois da requisição normal (RMP) da mesma OP e, em média, são ~11% dela.</p>`],
            ["\"Trocar as planilhas pelo banco mudou algum número?\"",
                `<p>Foi conferido OP por OP antes de trocar: <b>60.525 OPs</b>, cerca de <b>34 diferentes</b>, todas explicadas por lançamentos ou correções feitos no banco depois da última atualização da planilha. O planejado não teve nenhuma diferença. As consultas leem as mesmas views que alimentavam as planilhas (<code>dbo.view_usr_trafego</code>, <code>dbo.view_usr_consulta_eventos_PRODUCAO</code>, <code>dbo.apontamentos</code>).</p>`],
            ["\"Ontem o número era outro. Quem mexeu?\"",
                `<p>Ninguém mexe no OPTracker: se o número mudou, alguém lançou, corrigiu ou cancelou algo no ERP ou no sistema de produção (inclusive com data retroativa). O rodapé mostra a hora da última leitura; o Excel exportado e o relatório impresso registram quando os dados foram lidos. Para ver o que mudou, compare os <b>Registros da OP</b> com a exportação anterior.</p>`],
            ["\"O que o sistema NÃO sabe?\" (e não finge saber)",
                `<ul><li>Em qual OP foi usada a <b>cola, o verniz e a maior parte da tinta</b>: saem do estoque para a máquina (RMC, só com o centro de custo), sem dizer a OP.</li>
                <li><b>Quanto</b> de tinta a OP vai gastar e a quantidade <b>requisitada</b> (só a atendida): <code>OrdMateriais</code> e <code>EstItensRequisicao</code> não têm permissão de leitura.</li>
                <li>O <b>saldo físico</b> de um lote ou palete: o que existe são os lançamentos (ver "Quantos paletes estão na fábrica?").</li>
                <li>O <b>% aceitável da ficha</b> de produção: por isso a margem é fixa, 3%.</li>
                <li><b>Prazo de entrega e atraso</b>, e o <b>tempo por motivo de perda</b>.</li>
                <li>Por que o BI Dash Operação multiplica a velocidade planejada do cadastro por <b>1,1</b> (aqui, <b>× <span data-faq-regra="fator_planejado">1,1</span></b>): ninguém registrou a origem do número.</li>
                <li>O nome que o ERP dá ao código <code>Transacao</code> DPCI (é uma devolução: subtrai, como no Apontamentos). O RME é a <b>requisição extra</b>, confirmado no Apontamentos.</li></ul>
                <p>Nesses casos a tela diz que não sabe; nunca mostra um número inventado.</p>`],
        ],
    };

const PERGUNTAS_FREQUENTES = [
    FAQ_GRUPO_CONFIANCA,
    {
        id: "dados", titulo: "De onde vêm os dados",
        perguntas: [
            ["De onde o OPTracker tira os números?",
                `<p>De três sistemas da empresa, lidos direto do banco de dados:</p>
                <ul><li><b>ERP (Apontamentos)</b>, ${faqBanco("erp")}: a OP em si — cliente, produto, quantidade solicitada, status (aberta, encerrada, cancelada), entregas no estoque (CPA), materiais, lotes e notas fiscais. Views e tabelas: <code>dbo.view_usr_trafego</code>, <code>dbo.OrdensProducao</code>, <code>dbo.EstLancamentosEstoque</code>, <code>dbo.VIEW_USR_LISTAPALETES</code>, <code>dbo.EstrMateriais</code>, <code>dbo.ItensEstoque</code>.</li>
                <li><b>sistema de produção</b>, ${faqBanco("producao")}: o chão de fábrica — produção, perdas e motivos, setup, paradas e o planejado de cada máquina. View: <code>dbo.view_usr_consulta_eventos_PRODUCAO</code> (e as tabelas <code>dbo.TBLGoodPiecesEv</code> e <code>dbo.TBLResourceStatusEv</code> para a etapa da perda).</li>
                <li><b>Apontamentos do Apontamentos</b>, ${faqBanco("apontamentos")}: a quantidade apontada em cada máquina, usada só para conferência. Tabela: <code>dbo.apontamentos</code>.</li></ul>
                <p>A lista completa, dado por dado, está no quadro "De qual banco e view vem cada dado", no topo desta página.</p>
                <p>O logo pequeno ao lado de um número mostra de qual sistema ele veio.</p>`],
            ["O OPTracker altera alguma coisa nesses sistemas?",
                `<p>Não. Ele só <b>lê</b>. Nada é gravado, apagado ou corrigido no ERP nem no sistema de produção. Se um número estiver errado lá, a correção é feita lá e aparece aqui na próxima atualização.</p>`],
            ["De quanto em quanto tempo os dados se atualizam?",
                `<p>O servidor relê o banco sozinho às <b><span data-faq-regra="horarios">7h, 12h e 15h</span></b>. Fora desses horários, qualquer pessoa pode clicar em <b>Atualizar</b>, no rodapé: leva alguns minutos e, enquanto isso, todos continuam vendo os dados anteriores. O rodapé mostra a hora da última leitura. Logo depois de uma leitura, o botão fica <b><span data-faq-regra="atualizacao_manual_min">5</span> minutos</b> sem reler, para não pesar no banco à toa (na máquina do servidor, não).</p>
                <p>Apertar F5 não relê o banco. Lê na hora só: <b>Agora na fábrica</b> (guardado por <span data-faq-regra="turno_minutos_cache">10</span> minutos). As entregas (CPA) e os paletes de cada OP vêm junto com os dados.</p>`],
            ["Desde quando há dados?",
                `<p>Produção, apontamentos, entregas, materiais, lotes e cartão: os <b>últimos <span data-faq-meses="historico">6</span> meses</b> (a janela anda sozinha: a memória do servidor fica sempre do mesmo tamanho). Setup, paradas e performance: os <b>últimos <span data-faq-meses="tempos">3</span> meses</b>, porque a consulta é mais pesada. Dá para mudar no servidor.</p>`],
            ["Por que um número não bate com o relatório que eu tirei agora?",
                `<p>Quase sempre por um destes motivos:</p>
                <ul><li>a última leitura foi <b>antes do lançamento</b> (veja a hora no rodapé);</li>
                <li>o <b>período</b> ou a <b>planta</b> escolhidos são diferentes;</li>
                <li>a <b>regra</b> é outra: por exemplo, a perda é a soma dos motivos, como no sistema de produção, e não o Scrap;</li>
                <li>o <b>relatório</b> tem um defeito conhecido (veja "Posso confiar?": tintas no relatório 08, linhas repetidas no cartão atendido).</li></ul>
                <p>Se nada disso explicar, abra a OP e confira lançamento a lançamento em <b>Registros da OP</b>.</p>`],
        ],
    },
    {
        id: "calculos", titulo: "Números e cálculos",
        perguntas: [
            ["O que são Produzida, Peças boas e Perda?",
                `<ul><li><b>Peças boas</b>: as aproveitadas, registradas no sistema de produção (as contadas menos o Scrap).</li>
                <li><b>Perda</b>: a soma dos motivos lançados (setup, virando, vinco estourado...), igual ao sistema de produção.</li>
                <li><b>Produzida</b> = peças boas + perda.</li></ul>`],
            ["Por que a perda não é o Scrap?",
                `<p>Porque o próprio sistema de produção não usa o Scrap: a perda dele é a soma das linhas de motivo. O Scrap só desconta das peças boas. Scrap lançado sem motivo não vira perda (a tela avisa quando acontece).</p>
                <p>Conferido no banco: bate com o sistema de produção em 8.342 de 8.401 OPs (janeiro a outubro de 2026).</p>`],
            ["Como é calculada a perda %?",
                `<p>Perda ÷ produzida, no mesmo recorte (período, planta, máquina...). Exemplo: 1.135 perdidas de 14.500 produzidas = <b>7,8%</b>.</p>`],
            ["Quando começa e termina o \"dia\"?",
                `<p>Às <b>6h</b>: o dia é o <b>dia de produção</b>, das 6h às 6h do dia seguinte, em todas as telas. A turma da noite (22h35–6h) conta inteira no dia em que começou: a produção das 2h de terça é de segunda. É o dia que o próprio sistema de produção dá a cada linha (colunas dia, mes e ano), o mesmo do OEE.</p>
                <p>O <b>turno</b> é sempre o que está lançado no sistema de produção, nunca deduzido do relógio.</p>`],
            ["O que é a quantidade entregue (CPA)?",
                `<p>O que a OP colocou no estoque como produto acabado: a soma das entradas no ERP, sem as canceladas. Ficam de fora os <b>paletes sem nota fiscal que ainda estão no estoque</b> (não foram entregues). Sem nenhuma entrada, aparece "-".</p>`],
            ["O que é a margem de 3%?",
                `<p>Uma <b>referência</b>, igual para todas as OPs: entregar até 3% a mais ou a menos que o solicitado está dentro do esperado. O percentual do cadastro do ERP não é usado porque não bate com a ficha de produção. Na dúvida, vale a ficha.</p>`],
            ["O que querem dizer Excedida, Quebra, Dentro da margem e Pendente?",
                `<p>Comparam a quantidade entregue (CPA) com a solicitada ± 3%:</p>
                <ul><li><b>Excedida</b>: entregou mais que o máximo.</li>
                <li><b>Quebra</b>: OP encerrada com entrega abaixo do mínimo.</li>
                <li><b>Dentro da margem</b>: entre os dois.</li>
                <li><b>Pendente</b>: ainda não dá para dizer (sem entrega, OP aberta abaixo do mínimo, cancelada ou sem solicitada).</li></ul>
                <p>Aparece como nota no cartão "Quantidade entregue" da OP. As listas e contagens usam o <b>status do ERP</b> (aberta, encerrada, cancelada), que é o dado concreto.</p>`],
            ["Em que unidade cada setor conta? Por que o total aparece por unidade?",
                `<p>Cada setor conta na unidade da máquina (o que o sistema de produção registra): <b>Impressoras, Corte e vinco, Guilhotina e Cortadeira em folhas</b>; <b>Colagem em cartuchos</b> (a contagem final); <b>Laminadora em kg</b>. Destaque 01 ainda não tem unidade definida e aparece separado. O setor vem do sistema de produção (nunca do nome da máquina); setor sem unidade confirmada fica "não definida", nunca é adivinhado.</p>
                <p><b>Unidades diferentes nunca são somadas.</b> Quando o recorte mistura setores (o Início e o Resumo em "Todos"), os indicadores mostram o total e a perda % de cada unidade: a perda % da fábrica inteira misturaria folhas com cartuchos e a colagem diluiria a das impressoras. Com um setor ou uma máquina, o número único continua, com o nome da unidade.</p>
                <p><b>Cartuchos-equivalentes</b> é uma segunda leitura: folhas × o fator "embalagens por folha" da estrutura da OP, o mesmo que o Cartão atendido usa. Só vale para a OP com fator único; sem a fonte do cartão ou sem fator, a quantidade fica de fora e é contada na cobertura, nunca estimada. Kg não converte.</p>`],
            ["Por que não se subtrai o planejado da solicitada?",
                `<p>Porque podem estar em <b>unidades diferentes</b>: a OP pede caixas, a impressão planeja folhas. Por isso cada máquina compara as peças boas com o planejado dela mesma, e a OP compara o entregue com o solicitado.</p>`],
            ["Para que serve a quantidade apontada?",
                `<p>Só para <b>conferência</b>. É o que o operador apontou no Apontamentos, máquina por máquina. Não entra em nenhuma conta; o sistema só avisa quando uma máquina tem produção no sistema de produção e nenhum apontamento.</p>`],
            ["O que são as setas verdes e vermelhas dos indicadores?",
                `<p>Comparam com o <b>período anterior de mesma duração</b> (por exemplo, os últimos 30 dias contra os 30 dias antes deles). Só ficam verdes (favorável) ou vermelhas (desfavorável) as setas de indicadores com regra: a perda % (cair é bom) e a performance (subir é bom). Volume, contagem, horas e prazos ficam cinza: subir ou descer depende da demanda e dos dias trabalhados, não é bom nem ruim por si. Quando o período anterior não está todo na base lida, não há seta.</p>`],
            ["Por que um item não aparece no ranking?",
                `<p>Na perda % e nos "melhores", só entra quem produziu pelo menos <b><span data-faq-regra="producao_minima">5.000</span> peças</b>. Sem isso, uma faca que fez 100 peças e perdeu 10 (10%) passaria na frente de quem produziu milhões. O mínimo pode ser mudado em <b>Configurações</b>.</p>`],
        ],
    },
    {
        id: "rastreio", titulo: "Rastreabilidade, lotes e paletes",
        perguntas: [
            ["Deu problema num lote de cartão: em que OPs, máquinas e datas ele foi usado?",
                `<p>Em <b>Rastreabilidade</b>, digite o lote (com ou sem os zeros). A página mostra:</p>
                <ul><li><b>OPs que receberam este lote</b>: a quantidade (requisição menos devolução), a data da 1ª requisição, e as <b>máquinas e os dias</b> em que cada OP rodou;</li>
                <li><b>Para frente</b>: os lotes que essas OPs produziram e as NFs de venda e clientes de cada um;</li>
                <li>a origem: fornecedor e NF de compra.</li></ul>
                ${faqOrigem("erp", ["dbo.EstLancamentosEstoque"], ["Lote", "DocumentoOrigem2", "DataLanc", "Quantidade"], "<code>Transacao</code> RMP + RME − DMP (a OP no <code>DocumentoOrigem2</code>); entrada = ENT")}
                ${faqOrigem("producao", ["dbo.view_usr_consulta_eventos_PRODUCAO"], ["NumOrdem", "CodRecurso", "data"], "as máquinas e os dias em que a OP rodou")}
                <p>O cartão sai do estoque com a OP: praticamente 100% rastreável. <b>Limite:</b> a data é a da requisição (ERP) e os dias de máquina são os do sistema de produção; o ERP não diz em qual máquina a folha entrou (o cartão passa por todas as etapas da OP).</p>
                <p><b>Exportar para Excel</b> baixa tudo, inclusive o caminho para trás e para frente, nível por nível. <b>Imprimir</b> gera o relatório com data de emissão e de leitura dos dados.</p>`],
            ["E se o problema for na cola, no verniz ou na tinta?",
                `<p>Nem sempre dá para dizer a OP. Cola, verniz e boa parte da tinta saem do estoque para a <b>máquina</b>, sem dizer a OP (o ERP registra assim).</p>
                ${faqOrigem("erp", ["dbo.EstLancamentosEstoque", "dbo.Recursos"], ["Lote", "CentroCusto", "IdCCusto"], "<code>Transacao</code> RMC (saída) e DMI (devolução), sem OP; o centro de custo vira máquina pelo cadastro <code>Recursos.IdCCusto</code>")}
                <p>Nesses casos a tela mostra as OPs que <b>rodaram na máquina</b> enquanto aquele lote era o último entregue a ela. É um fato (estavam lá), não a certeza de que usaram aquele lote. A tela inicial da Rastreabilidade mostra, por material, quanto dá para rastrear até a OP.</p>`],
            ["Quais tintas a OP vai usar? Dá para exportar?",
                `${faqOrigem("erp", ["dbo.EstrMateriais", "dbo.ItensEstoque"], ["CodItem", "usr_posicaotint", "Usr_FrenteVerso", "CodGrupo"])}
                <p>Sim. Na página da OP, o cartão <b>Arte, tintas e lotes</b> lista as tintas e o verniz da arte na ordem das torres, com o lado, e tem <b>Exportar para Excel</b>.</p>
                <p>Para várias OPs de uma vez: a tela <b>Tintas</b> (menu Análises) filtra por período (as OPs que rodaram nele), máquina, faca, cliente, produto, OP, status e tinta, e mostra as tintas mais usadas, a <b>galeria das artes com a imagem</b> e cada OP com as tintas por torre. O <b>Exportar para Excel</b> traz também a lista OP × tinta, uma linha por tinta de cada OP. Em "Tudo" com Status = Abertas, são as tintas do que ainda vai rodar.</p>
                <p>É o cadastro da arte: diz <b>quais</b> tintas, não <b>quanto</b>. "Requisitada" quer dizer que a OP tem requisição daquela tinta no ERP; como a maior parte da tinta sai para a máquina sem dizer a OP, não requisitada não quer dizer que não foi usada.</p>`],
            ["Quantos paletes estão na fábrica, de quando são e quanto tem em cada um?",
                `${faqOrigem("erp", ["dbo.VIEW_USR_LISTAPALETES", "dbo.EstLancamentosEstoque"], ["IdPallet", "numnota", "qtdatual", "ProductionDt", "ObjId_Free_01"])}
                <p>Hoje: <b>Entregas → Paletes sem NF</b> mostra, por OP, os paletes ainda no estoque sem nota fiscal, quantas peças e há quantos dias; o chip <b>Entregas</b> de cada OP lista palete a palete (data, NF, saldo); e a Rastreabilidade acha um palete pelo número.</p>
                <p><b>Cuidado com o "saldo do palete":</b> é o que o ERP registra, não uma contagem física. Em 16/10/2026, dos 4.956 paletes com saldo e sem NF nos últimos 12 meses, <b>1.747</b> eram de lotes que já tinham NF de venda e <b>601</b> não tinham a entrada no estoque ligada. Ou seja: parte do "saldo" pode já ter saído sem baixa. Para inventário, conte no chão e compare.</p>`],
            ["O relatório de rastreabilidade vale para auditoria?",
                `<p>Ele mostra o caminho do lote com os <b>lançamentos do ERP</b> (fornecedor, NF de compra, OPs, máquinas, NFs de venda), a data de emissão, a hora em que os dados foram lidos e quanto tempo levou para montar. Serve como evidência rápida do caminho; o registro oficial continua sendo o ERP, e cada número pode ser conferido nele.</p>`],
            ["Por que o relatório soma NF de venda e o OPTracker não?",
                `${faqOrigem("erp", ["dbo.EstLancamentosEstoque"], ["DocumentoOrigem1", "Obs1", "Obs2", "Lote"], "<code>Transacao = 'REM'</code>: NF, cliente e OC")}
                <p>Porque a mesma caixa aparece em mais de uma NF (remessa e venda). Conferido no banco: na OP 295681, 316.200 produzidas aparecem em NFs que somam 632.400. Por isso as NFs são listadas uma a uma, sem total.</p>`],
        ],
    },
    {
        id: "telas", titulo: "As telas",
        perguntas: [
            ["Como funciona a planta (Planta Matriz × Planta Filial)?",
                `<p>Escolhe-se no <b>cabeçalho</b> e vale para todas as telas.</p>
                <ul><li>Nas análises (Início, Perdas, Setup, Paradas...) entram <b>só as máquinas da planta</b>: uma OP que rodou nas duas entra só com a parte daquela planta.</li>
                <li>Na lista de OPs, aparecem as OPs que passaram pela planta.</li>
                <li>A página de uma OP e a de um lote mostram sempre tudo.</li></ul>
                <p>A planta de cada máquina foi confirmada máquina por máquina; o sistema nunca adivinha.</p>`],
            ["Como funciona o filtro Setor (Impressoras, Corte e vinco, Colagem...)?",
                `${faqOrigem("producao", ["dbo.view_usr_consulta_eventos_PRODUCAO"], ["CodSetor", "CodRecurso"], "o setor que mais aparece nos trechos de status de cada máquina")}
                <ul><li>Escolher um setor é o mesmo que escolher <b>todas as máquinas dele</b> de uma vez, em todas as telas.</li>
                <li>No Produção, o "2" no fim do setor é a planta (OFFSET2 = offset de Planta Matriz). Como a planta já é escolhida no cabeçalho, os dois viram um setor só: <b>Impressoras + Planta Filial</b> = só as impressoras de Planta Filial.</li>
                <li>Nomes na tela: OFFSET = Impressoras, CORTE E VINCO = Corte e vinco, COLAGEM = Colagem, Destaque 01 02 = Destaque 01; os outros aparecem como no Produção.</li>
                <li>Sem os trechos de status do Produção (a mesma leitura do Setup e das Paradas), o campo some.</li></ul>`],
            ["Setup: o que é \"código\" e \"bloco de setup\"?",
                `${faqOrigem("producao", ["dbo.view_usr_consulta_eventos_PRODUCAO"], ["DescStatus", "GrupoStatus", "dtinicio", "dtfim", "NumOrdem", "CodRecurso"], "<code>GrupoStatus = 'SETUP'</code> ou o código SETUP; minutos = <code>dtfim − dtinicio</code>")}
                <ul><li><b>Código</b>: cada setup lançado no sistema de produção (acerto de cor, troca de chapas...), com início e fim.</li>
                <li><b>Bloco de setup</b>: todo o setup de uma OP numa máquina (a soma dos códigos). As médias são por bloco.</li></ul>`],
            ["Paradas: por que o \"Tempo fora do turno\" não aparece?",
                `${faqOrigem("producao", ["dbo.view_usr_consulta_eventos_PRODUCAO"], ["DescStatus", "GrupoStatus", "Classificacao", "dtinicio", "dtfim"], "os trechos que não são produção nem setup")}
                <p>Porque é a máquina sem turno programado (noite, fim de semana): somaria mais horas que todo o resto e esconderia as paradas que importam. Para ver, escolha a classe "Fora do turno" ou "Todas". O setup tem tela própria e não entra em Paradas.</p>`],
            ["Performance: como é a conta? Por que não bate com o BI Dash Operação?",
                `${faqOrigem("producao", ["dbo.view_usr_consulta_eventos_PRODUCAO"], ["RunSpeed", "Classificacao", "dtinicio", "dtfim", "QtdeProduzida", "DescDet", "NumOrdem", "CodRecurso"], "a mesma view do BI; horas = os códigos de classificação <code>Produção</code>; peças boas = GoodPieces − Scrap")}
                <p>Para cada OP em cada máquina: <b>horas padrão</b> = peças boas ÷ velocidade planejada (o <code>RunSpeed</code> do sistema de produção, em peças por hora: a velocidade cadastrada na ordem, <code>TBLWODet.StdSpeed</code> × 3600). <b>Performance</b> = horas padrão ÷ horas em produção; <b>saldo</b> = horas padrão − horas em produção (positivo = ganhou tempo).</p>
                <p>Numa OP numa máquina, o número é o mesmo "Índice Perf. Pla. vs Prod." do BI (com o mesmo fator). O que muda (de propósito) e o fator:</p>
                <ul><li><b>Totais</b> (mês, turma, máquina, fábrica): o BI divide a média das velocidades planejadas pela produção por hora de todas as máquinas juntas, misturando folhas da impressora com cartuchos da máquina de colagem. Em set/2026 isso dava 51,5% para a fábrica, quando a conta por horas dá 82,5% (com o fator do BI). Aqui se somam horas, que valem para qualquer máquina.</li>
                <li><b>O fator</b>: a velocidade planejada é o RunSpeed × <span data-faq-regra="fator_planejado">1,1</span>. O padrão é o 1,1 do BI (decisão de 27/10/2026: o mesmo % nos dois); a origem do 1,1 não foi registrada. Pode ser mudado nas regras da Performance (Configurações), que mostram antes como fica a fábrica; o OEE, base Apontamentos, tem o 1,1 da planilha dele, à parte.</li>
                <li><b>Peças e horas</b>: as peças boas descontam o Scrap (o BI apaga as linhas de Scrap; ~0,6%) e as horas são fim − início (o BI usa um campo de hora do dia, que perde o que passa de 24 h).</li></ul>
                <p><b>Fora da conta</b> (a OP na máquina inteira, sempre com o motivo na tela): sem velocidade no Produção; peças sem horas em produção; código de produção com mais de <b><span data-faq-regra="trecho_max_h">16</span> h</b> (erro de apontamento: os códigos são cortados na troca de turno); máquina cuja mediana passa de <b><span data-faq-regra="maquina_max">200</span>%</b> com pelo menos <span data-faq-regra="maquina_pares_min">10</span> OPs na conta (o RunSpeed dela está em outra unidade; em 2026, a Impressora 06); e acima de <b><span data-faq-regra="maxima">300</span>%</b>. No lugar disso o BI tirava 15 máquinas por nome, inclusive máquinas normais. No ranking por performance, OPs, facas, clientes e produtos só entram com pelo menos <b><span data-faq-regra="horas_minimas">8</span> h</b> em produção; máquinas, setores, turmas e turnos entram sempre. <b>Não há performance por operador</b>: no Produção as peças vêm com um operador (nas linhas de produção, quase sempre o "Usuário padrão dos Monitors") e as horas com o operador do código de status, então a conta por pessoa daria um com as horas e outro com as peças.</p>
                <p>A conta inteira, passo a passo e com uma OP de verdade, está na página <a href="#/performance/conta">Como é feita a conta</a> (botão no topo da tela Performance; cada linha da lista tem "ver a conta").</p>`],
            ["OEE: de onde vêm os números? É igual à planilha?",
                `${faqOrigem("producao", ["dbo.view_usr_consulta_eventos_PRODUCAO"], ["CodRecurso", "Turma", "dia", "mes", "ano", "DescStatus", "GrupoStatus", "Classificacao", "dtinicio", "dtfim", "RunSpeed", "DescDet", "QtdeProduzida"], "aba Base Produção: horas e peças por máquina, turma e dia de produção")}
                ${faqOrigem("apontamentos", ["dbo.apontamentos", "dbo.codigosapontamento", "dbo.plnTMProcessAtv", "dbo.View_USR_M3_OrdAtividades", "dbo.EstrMateriais", "dbo.ItensEstoque", "dbo.OrdensProducao"], ["QtdHoras", "QtdProduzida", "DesperdicioAcerto", "DesperdicioVirando", "CodApont", "classificacao3", "RunSpeed", "FatorUnidade", "usr_GabEmbalagem", "usr_CompEmbalagem"], "aba Base Apontamentos: apontamentos por máquina, turno e dia")}
                <p>A tela tem as <b>duas planilhas de OEE</b> que iam por e-mail, cada uma numa aba, com as contas e as metas dela: a <b>Base Produção</b> (uma linha por turma, dados do sistema de produção; as turmas EA, EB, EC e ED contam como A, B, C e D) e a <b>Base Apontamentos</b> (uma linha por turno, apontamentos do Apontamentos), só com as máquinas que não estão na Base Produção. Hoje as duas planilhas são de Planta Matriz. <b>OEE = Disponibilidade × Performance × Qualidade</b>. Disponibilidade = horas produzindo ÷ tempo de carga (horas tripuladas − parada planejada; na Base Produção, a classificação Parada Planejada I e a ociosidade saem da carga). Performance = velocidade real ÷ Standard da máquina (nas máquinas de colagem do Apontamentos, em metros por minuto). Qualidade = peças boas ÷ (boas + Scrap) no Produção; 1 − (acerto + virando) ÷ (produção + acerto + virando) no Apontamentos. A página tem "Como é feita a conta" com cada passo.</p>
                <p><b>Conferido</b> (21/10/2026) com as planilhas, linha a linha: na base Apontamentos, as máquinas com fórmula na planilha bateram no dia 15/10; na base Produção, as 74 máquinas × turma do dia 15/10 bateram com a base da planilha, e o dia 19/10 bateu a não ser pelos códigos que mudaram de grupo no Produção e pelos lançamentos feitos depois.</p>
                <p><b>O que é diferente da planilha, de propósito</b> (erros corrigidos): os totais do setor somam horas e peças (a planilha fazia média de velocidades); os grupos dos códigos são os do Produção de hoje (a planilha tinha uma cópia antiga: a 0232 MANUTENCAO PREVENTIVA hoje é do grupo MANUTENCAO, não parada planejada); a meta de Qualidade das impressoras é a certa; a refeição e os outros códigos fora do OEE saem também das horas improdutivas; nada de mês digitado à mão.</p>
                <p><b>Ainda a confirmar</b>: o Standard da IMP 15-A e da IMP 06-A está trocado entre a aba mensal e a diária da planilha do Apontamentos (o sistema usa o da mensal). Metas e Standards ficam em <code>backend/services/oee_cadastro.py</code>; mudou na fábrica, muda lá.</p>`],
            ["Perdas > Etapas: o que é a etapa?",
                `${faqOrigem("producao", ["dbo.TBLGoodPiecesEv", "dbo.TBLResourceStatusEv", "dbo.TBLProductionEv", "dbo.TBLResourceStatus"], ["DtProduction", "Qty", "IDResource", "RealDtStart", "RealDtEnd"], "o instante da perda dentro do trecho de status da mesma máquina")}
                <p>Em que a máquina estava <b>quando a perda foi lançada</b>: setup, produção ou parada (pelo código de status aberto no sistema de produção naquele instante). Não é o motivo, é o momento.</p>`],
            ["Entregas: o que são o prazo médio e a espera para encerrar?",
                `${faqOrigem("erp", ["dbo.OrdensProducao"], ["DtEmissao", "dtencerramento"])}
                ${faqOrigem("producao", ["dbo.view_usr_consulta_eventos_PRODUCAO"], ["dia", "mes", "ano"], "o último dia de produção com peças")}
                <ul><li><b>Prazo</b>: dias da emissão da OP até o encerramento no ERP.</li>
                <li><b>Espera para encerrar</b>: dias entre o último dia de produção e o encerramento.</li></ul>
                <p>São medidas, não atraso: o sistema não tem prazo de entrega. A aba <b>Paletes sem NF</b> mostra o que está no estoque sem nota hoje.</p>`],
            ["Cartão atendido: o que são folhas e embalagens \"pela estrutura\"?",
                `${faqOrigem("erp", ["dbo.EstLancamentosEstoque", "dbo.OrdProgProcessos", "dbo.EstrSaidas", "dbo.EstrProcessos"], ["Transacao", "Quantidade", "QtdPorUnidBase", "QtdRepetDif", "PQtdPedacos", "PCadPorGiro"])}
                <ul><li><b>Folhas</b>: cartão que o almoxarifado entregou para a OP (requisições menos devoluções), no ERP.</li>
                <li><b>Embalagens</b>: folhas × quantas embalagens saem de uma folha, pelo cadastro da estrutura.</li></ul>
                <p>Quando a estrutura não diz qual processo usou o cartão, fica <b>"sem conversão"</b>: o sistema não chuta.</p>`],
            ["Dá para filtrar o Início por turno, operador, tinta ou lote?",
                `<p>Sim, em <b>Mais filtros</b> (embaixo dos filtros, à direita): turno, operador, turma, material e lote.</p>
                <ul><li><b>Turno, operador e turma</b> cortam os lançamentos do Produção: os números passam a ser só os deles.</li>
                <li><b>Material</b> (tinta, verniz, cartão...): as OPs que têm o material na arte ou que o consumiram. Dá para digitar o código ou o nome ("PMS 280").</li>
                <li><b>Lote</b>: as OPs que produziram ou consumiram o lote, com ou sem os zeros à esquerda.</li></ul>
                <p>Motivo de perda não está no Início: ele muda só a perda, não a produção. Para isso, <b>Analisar perdas</b> abre a tela Perdas com os mesmos filtros.</p>
                <p><b>Não há ranking por operador</b> (nem perda % por operador): no Produção a perda e as peças boas vêm lançadas por operadores diferentes (as boas, quase sempre, com o "Usuário padrão dos Monitors"; num teste de 7 dias no banco, 99,99% da perda estava com um operador sem nenhuma peça boa na mesma OP, máquina, dia e turno). Dividir uma pela outra daria um número sem sentido. Na tela Perdas, o ranking por operador mostra só as peças perdidas que cada um lançou, que é um fato.</p>`],
            ["Dá para filtrar a lista de OPs por data?",
                `<p>Sim, no filtro <b>Data</b> da tela OPs: hoje, ontem, anteontem, um dia específico, semanas, meses ou de/até. Ao lado, <b>Data de</b> diz qual data da OP conta:</p>
                <ul><li><b>Produção</b> (padrão): a OP teve produção ou perda no Produção no período, a mesma regra das análises.</li>
                <li><b>Emissão</b> e <b>Encerramento</b>: as datas da OP no ERP.</li></ul>
                <p>O Excel exportado e as contagens de Abertas/Encerradas/Canceladas seguem a data escolhida.</p>`],
            ["Dá para exportar o que estou vendo?",
                `<p>Sim. <b>Exportar para Excel</b>, logo abaixo dos filtros das análises (ao lado do período), baixa um arquivo com tudo o que a tela mostra, já filtrado: uma aba por gráfico ou lista e uma com os filtros e o link da tela. O "⋯" de cada gráfico exporta só ele. A Rastreabilidade (lote, NF, OP, material, tintas) e o cartão de tintas da OP também têm o botão.</p>`],
        ],
    },
    {
        id: "ti", titulo: "Para a TI",
        perguntas: [
            ["Onde o sistema roda e o que ele precisa?",
                `<p>Num servidor Windows da rede, com Python, como uma tarefa do Agendador de Tarefas: sobe junto com a máquina e volta sozinho se cair. Precisa de <b>leitura</b> nos bancos do ERP e do sistema de produção e de acesso à pasta das artes (unidade S:).</p>
                <p>As pessoas usam pelo navegador, no endereço do servidor (porta 5000). Passo a passo em <code>docs/OPERACAO.md</code>.</p>`],
            ["Com que usuário ele entra no banco? Ele pode gravar alguma coisa?",
                `<p>Entra com o <b>usuário do Windows</b> do servidor (autenticação integrada), sem senha guardada. Todas as consultas são <b>SELECT</b> com <code>WITH (NOLOCK)</code>; nenhuma tem INSERT, UPDATE ou DELETE. Algumas consultas grandes usam tabela temporária (<code>#tabela</code>), que o SQL Server cria só para a sessão e apaga sozinho no fim: nenhuma tabela da empresa é tocada.</p>
                <p>Todo o SQL está num arquivo só (<code>a fonte de dados</code>), comentado, para a TI revisar.</p>`],
            ["O NOLOCK não pode ler dado errado?",
                `<p>Pode ler um lançamento que está sendo gravado naquele segundo e que ainda pode ser desfeito. Foi escolhido para <b>nunca travar</b> o ERP nem o sistema de produção enquanto lê. Na prática, o efeito some na próxima leitura (<span data-faq-regra="horarios">7h, 12h e 15h</span> ou Atualizar); números de dias já fechados não mudam por isso.</p>`],
            ["Quanto isso pesa no banco?",
                `<ul><li><b><span data-faq-regra="leituras_por_dia">3 leituras por dia</span></b> (<span data-faq-regra="horarios">7h, 12h e 15h</span>), uma para todos os usuários. A mais pesada é a consulta do Tráfego: 2 a 8 minutos, porque só a view tem permissão de leitura (as tabelas por trás dela, não). As outras rodam juntas e levam segundos.</li>
                <li><b>Na hora</b>, só uma coisa, e no banco do Produção: "Agora na fábrica" (cerca de 5 s, no máximo uma vez a cada <span data-faq-regra="turno_minutos_cache">10</span> minutos para todos). O banco do ERP (Tráfego) <b>só é lido nas atualizações</b>: as entregas (CPA) e os paletes de cada OP vêm na mesma leitura (desde 20/10/2026: antes eram consultas na hora, uma por OP aberta e uma por palete pesquisado).</li>
                <li>Abrir telas, filtrar e exportar <b>não consulta o banco</b>: usa o que já foi lido.</li></ul>`],
            ["Muita gente usando ao mesmo tempo sobrecarrega a máquina?",
                `<ul><li>O banco é lido <b><span data-faq-regra="vezes_por_dia">3 vezes por dia</span>, uma vez para todos</b>: abrir uma tela não consulta o banco.</li>
                <li>Cada tela é calculada <b>uma vez por atualização</b> e entregue pronta para quem pedir depois.</li>
                <li>O servidor roda com <b>prioridade abaixo do normal</b> e usa no máximo cerca de 1 núcleo; a memória fica perto de 360 MB com os dados reais e não cresce com o número de pessoas nem de uma atualização para outra.</li>
                <li>No teste com 400 pessoas simuladas, nada caiu e nenhum pedido deu erro.</li></ul>
                <p>Números em <code>docs/CAPACIDADE.md</code>.</p>`],
            ["Por que às vezes falha perto das 8h?",
                `<p>Por volta das 8h o banco fica alguns minutos em restauração e recusa conexões. Se a leitura falhar, os dados anteriores continuam valendo e o sistema tenta de novo sozinho 10 minutos depois; se o servidor acabou de ligar e ainda não tem dados, ele repete a cada 10 minutos até conseguir. Se só uma parte falhar (por exemplo, paradas), só aquela tela fica indisponível. O rodapé mostra a hora e o motivo.</p>`],
            ["Como saber se está no ar?",
                `<p><code>http://&lt;servidor&gt;:5000/api/saude</code> responde <b>200</b> quando está no ar e com dados, e <b>503</b> enquanto lê ou sem dados. Não mostra nenhum dado da fábrica: serve para qualquer ferramenta de monitoramento.</p>`],
            ["Onde ficam os registros (log)?",
                `<p>Na pasta <code>.local\\logs</code> do servidor: uma linha por pedido (com o tempo e o computador que pediu) e o detalhe de qualquer erro. Pedidos lentos ficam marcados.</p>`],
            ["Como funciona o login?",
                `<p>Sem entrar, só a tela <b>Agora na fábrica</b> abre. Para o resto, a pessoa entra com o <b>usuário do Windows</b> (<code>nome.sobrenome</code>) e uma <b>senha do OPTracker</b>, guardada só como hash (scrypt). A senha do Windows ou do ERP <b>nunca é lida</b>. Quem ainda não tem acesso pede na tela de entrar; o administrador aprova e escolhe o cargo (Configurações, Pedidos de acesso).</p>
                <ul><li><b>Primeiro administrador:</b> a tela oferece "primeiro acesso" enquanto não há nenhum, e só no computador do servidor. Depois de criado, não é mais oferecido, até o dia em que não houver nenhum administrador ativo (por exemplo, se o arquivo de usuários for apagado): aí volta a ser oferecido, de novo só no servidor.</li>
                <li><b>Sessão:</b> <span data-faq-regra="horas_sessao">12</span> horas, ou <span data-faq-regra="dias_manter_conectado">30</span> dias com "Manter conectado neste computador". Cinco senhas erradas bloqueiam o usuário por 2 minutos.</li>
                <li><b>Arquivos</b> (<code>.local</code>): <code>usuarios.json</code>, <code>alteracoes.jsonl</code> (registro de mudanças, 1 ano, sem senhas) e <code>chave_sessao.txt</code>.</li>
                <li><b>HTTPS</b> é recomendado: em HTTP a senha passa sem criptografia na rede interna (a Área técnica avisa).</li></ul>
                <p>O cadastro de usuários do Apontamentos serve só para mostrar "Você é Fulano?" no pedido de acesso e buscar pessoas na tela do administrador. <b>Colunas de senha nunca são lidas.</b></p>
                ${faqOrigem("erp", ["dbo.basTCUser"], ["LogUser", "Name", "IsActv"], "só essas 3 colunas, lidas nas atualizações (nunca na hora do pedido)")}
                <p>Passo a passo, inclusive se o administrador esquecer a senha e o cuidado com proxy reverso: <code>docs/OPERACAO.md</code> (Login e usuários).</p>`],
            ["Quem pode ver e mudar o quê?",
                `<p>Cada pessoa tem um <b>cargo</b>, e o servidor confere a permissão em <b>todo</b> pedido (esconder um botão na tela é só conforto). Cargos prontos:</p>
                <ul><li><b>Admin:</b> tudo, inclusive atualizar os dados, a Área técnica, usuários e pedidos de acesso.</li>
                <li><b>Excelência operacional:</b> vê todas as telas, exporta e ajusta as regras de Rankings, Telas, Performance, Paradas e Setup e OEE (pela engrenagem ⚙ do título ou em Configurações). Máquinas e plantas e o Sistema são só do Admin.</li>
                <li><b>Liderança:</b> vê todas as telas e exporta para Excel.</li>
                <li><b>Operador:</b> só pesquisa e abre OPs.</li></ul>
                <p>"Atualizar dados" é só do Admin por padrão. Toda mudança de usuário, cargo e senha entra no registro de alterações.</p>`],
            ["Como mudo uma regra de cálculo (sem mexer no código)?",
                `<p>Em <b>Configurações</b> (uma aba por grupo) ou na <b>engrenagem ⚙</b> do título da tela. Cada regra mostra o valor atual, o padrão, a faixa permitida e <b>quando vale</b>: <i>na hora</i>, <i>recalcula em segundos</i> (sem ler o banco) ou <i>na próxima atualização dos dados</i>. Toda mudança pede um motivo e fica no Registro de alterações; "Voltar ao padrão" desfaz.</p>
                <p>Ficam de fora, de propósito, as regras que já foram decididas e conferidas (margem de 3%, o que conta como perda, entregue/CPA, códigos de setup). O fator da Performance muda só na tela de regras da Performance, com uma prévia do efeito; o OEE tem o seu 1,1, à parte, igual à planilha.</p>`],
            ["Onde ficam os endereços e as senhas dos bancos? O código é público?",
                `<p>Fora do código: num arquivo do próprio servidor (<code>.local\\conexao_sql.bat</code>) e em variáveis de ambiente. Estas Perguntas frequentes mostram só o <b>nome</b> de cada banco (o <code>DATABASE=</code> da conexão, por <code>/api/ajuda/bancos</code>), nunca o servidor, o usuário ou o resto da conexão. O código não tem nome de servidor, senha nem dado real da fábrica (o modo de demonstração usa dados inventados).</p>`],
            ["Como garantir que uma mudança não quebrou um número?",
                `<p>Há cerca de <b>470 testes automáticos</b>, rodados a cada mudança no Windows e no Linux. Eles travam casos reais conferidos no banco (OPs 900001, 900002, 900003 e 310215): se uma alteração mudar um desses números, o teste falha antes de chegar ao servidor. Cada regra está documentada com o motivo e a data da decisão.</p>`],
            ["O que é a Área técnica (Ctrl+Shift+M)?",
                `<p>A tela do servidor ao vivo: processador, memória, tempo de resposta e fila. Também lista as máquinas com nomes diferentes entre o sistema de produção e o Apontamentos: o sistema só liga as que a produção confirmou.</p>`],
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
        <details class="cartao secao faq-origens" open>
            <summary><h2>De qual banco e view vem cada dado</h2></summary>
            <p class="texto-suave">Bancos: <b>${FAQ_BANCOS_PADRAO.erp}</b> (ERP Apontamentos e apontamentos) e <b>${FAQ_BANCOS_PADRAO.producao}</b> (sistema de produção). Todas as consultas estão, comentadas, em <code>a fonte de dados</code>: a TI pode rodar a mesma consulta e comparar.</p>
            ${faqMapaDasOrigens()}
        </details>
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
