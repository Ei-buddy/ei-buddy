/**
 * Conteudo da landing.
 *
 * REGRA DESTE ARQUIVO: nada aqui pode ser inventado. Numero, depoimento ou
 * selo so entra quando existir dado real por tras. Enquanto nao existir, a
 * pagina fala do que o produto FAZ — que e verificavel — em vez de quanto ele
 * ja vendeu, que nao e.
 *
 * O primeiro escopo usou metricas e depoimentos ficticios para dar forma ao
 * layout. Eles sairam. Os pontos onde dado real entra estao marcados com TODO.
 *
 * "Usuarios ilimitados" e "papel para dono, equipe e contador" sairam porque a
 * gestao de equipe foi cancelada (RF-005, RF-006, RF-008, RF-012, RF-042):
 * cada loja e operada por quem a cadastrou.
 *
 * NFS-e e importacao de XML de compra sairam pelo mesmo motivo: NFS-e e
 * pos-MVP (escopo-mvp.md) e o emissor da loja so faz NFC-e (DEC-004); o XML
 * de compra saiu do produto antes de ficar pronto.
 *
 * A integracao com Google Agenda saiu junto, aqui e nos dois apps: ela nao
 * aparecia em requisito, user story nem decisao — os RF-089 a RF-093 descrevem
 * agenda propria com lembrete, sem integracao externa. Anunciar o que nao esta
 * no roadmap e a mesma falha das metricas inventadas, so que mais dificil de
 * perceber, porque desta vez havia codigo por tras.
 */

/**
 * Nome do produto. Todo lugar que exibe a marca le daqui — header da
 * landing, painel de login, sidebar do app, rodape e titulos de pagina —
 * entao trocar o nome continua sendo uma linha so.
 */
export const BRAND = 'EiBuddy'

/**
 * O nome na ABA do navegador — "Ei Buddy", com espaco, como o lojista fala.
 *
 * Separado de `BRAND` de proposito: o pedido foi so a aba. A marca escrita na
 * tela (sidebar, login, textos legais) continua `BRAND`. O layout raiz usa
 * este nome no modelo de titulo (`%s — Ei Buddy`), e cada tela declara so o
 * proprio nome.
 */
export const NOME_NA_ABA = 'Ei Buddy'

/**
 * Liga o modo pre-lancamento da landing.
 *
 * O app ainda nao tem partes essenciais prontas (integracoes de API, agente,
 * WhatsApp) para abrir cadastro ao publico. Enquanto isto for `true`: sem
 * botao de Entrar/Cadastrar, sem secao de Planos, e o topo da pagina convida
 * para a lista de espera (`/lista-vip`) em vez de criar conta.
 *
 * Nada foi apagado por causa disto — `Pricing.tsx`, os links de conta no
 * rodape e os CTAs de cadastro continuam no codigo. Virar `false` restaura
 * tudo, porque e exatamente esse o dia que esta flag antecipa.
 */
export const PRE_LANCAMENTO = true

/**
 * Convite do grupo VIP no WhatsApp — aparece depois de salvar a pesquisa.
 *
 * Fica aqui, e nao dentro do formulario, porque e conteudo: trocar o grupo e
 * editar esta linha, sem abrir componente. Um convite do WhatsApp caduca
 * quando o dono o revoga — se o grupo mudar, e este o lugar.
 */
export const GRUPO_VIP_WHATSAPP = 'https://chat.whatsapp.com/HdmK0OLT9qCL7IIwE5dCEo'

export const nav = [
  { label: 'Módulos', href: '#modulos' },
  { label: 'Como funciona', href: '#como-funciona' },
  { label: 'Painel', href: '#painel' },
  ...(PRE_LANCAMENTO ? [] : [{ label: 'Planos', href: '#planos' }]),
  { label: 'Dúvidas', href: '#duvidas' },
]

/**
 * Barra que corre abaixo do hero.
 *
 * Eram metricas ficticias ("+12 mil negocios", "R$ 4,2 bi movimentados").
 * Agora sao capacidades do produto: cada item corresponde a uma tela que
 * existe no app.
 *
 * TODO: quando houver numero real de empresas ativas ou volume processado,
 * uma barra de metricas pode voltar — com dado apurado, nao estimado.
 */
/**
 * As perguntas que giram no titulo do hero — NR-125.
 *
 * Ficam aqui, e nao dentro do componente, pelo mesmo motivo do resto deste
 * arquivo: sao CONTEUDO. Trocar o que o titulo promete e editar esta lista.
 *
 * Cada uma corresponde a algo que o assistente responde de verdade hoje —
 * faturamento, contas a receber, reposicao e vencimentos. Sao as mesmas
 * quatro capacidades que a secao do assistente lista logo abaixo, ditas do
 * jeito que a lojista pergunta. Promessa que a tela nao cumpre nao entra.
 *
 * Todas completam a frase "Pergunte pelo WhatsApp ___".
 */
export const perguntasDoHero = [
  'quanto vendi hoje',
  'quem está devendo',
  'o que falta repor',
  'o que vence sexta',
]

export const highlights = [
  'Gestão completa do negócio',
  'Assistente por WhatsApp',
  'Emissão de NFC-e',
  'Contas a pagar e a receber',
  'Controle de estoque',
  'CRM e agenda integrados',
]

/** Cards de modulos — os sete modulos que o app tem hoje. */
export const modules = [
  {
    id: 'empresa',
    icon: 'store',
    name: 'Empresa',
    tag: 'Cadastro e fiscal',
    description:
      'Cadastro completo do negócio, com busca automática de CNPJ e CEP e envio do certificado digital para emitir nota.',
  },
  {
    id: 'clientes',
    icon: 'users',
    name: 'Clientes',
    tag: 'Histórico e contatos',
    description:
      'Histórico de compras, pendências e contatos de cada cliente, com busca por CPF ou CNPJ e importação por planilha.',
  },
  {
    id: 'produtos',
    icon: 'box',
    name: 'Produtos',
    tag: 'Catálogo e estoque',
    description:
      'Catálogo com controle de estoque, importação por planilha, leitura do código de barras e histórico de movimentação.',
  },
  {
    id: 'financeiro',
    icon: 'wallet',
    name: 'Financeiro',
    tag: 'Contas e plano de contas',
    description:
      'Plano de contas com contas a pagar e a receber, baixa total ou parcial e estorno de lançamento.',
  },
  {
    id: 'vendas',
    icon: 'bag',
    name: 'Vendas',
    tag: 'PDV e nota fiscal',
    description:
      'Catálogo, carrinho e pagamento em Pix, cartão, dinheiro ou carteira — com NFC-e emitida no fechamento.',
  },
  {
    id: 'crm',
    icon: 'calendar',
    name: 'CRM e Agenda',
    tag: 'Pendências e compromissos',
    description:
      'Pendências e contatos em quadro estilo Kanban, com agenda de compromissos e lembrete antes da hora.',
  },
  {
    id: 'assistente',
    icon: 'sparkles',
    name: 'Assistente de IA',
    tag: 'Pelo WhatsApp',
    description:
      'Faturamento, rankings, DRE, contas em aberto e cadastros — perguntando em texto, sem abrir relatório.',
  },
]

/**
 * Secao que substituiu a prova social.
 *
 * Depoimentos e metricas ficticios sairam. Ate existir cliente real disposto a
 * dar depoimento, a pagina fala de beneficio concreto, ligado a uma tela que
 * existe.
 *
 * TODO: reativar a secao de depoimentos quando houver citacao real, com nome
 * (ou iniciais autorizadas), negocio e permissao de uso.
 */
export const benefits = [
  {
    icon: 'sparkles',
    title: 'Pergunte em vez de procurar',
    text: 'O número que você precisa vem por mensagem, sem abrir relatório nem montar filtro.',
  },
  {
    icon: 'receipt',
    title: 'A nota sai junto com a venda',
    text: 'NFC-e emitida no fechamento, com imposto e taxa de cartão já calculados.',
  },
  {
    icon: 'wallet',
    title: 'O caixa deixa de ser estimativa',
    text: 'Valor líquido da venda cai em contas a receber sozinho, já descontada a taxa da maquininha.',
  },
  {
    icon: 'box',
    title: 'Reposição antes da falta',
    text: 'Estoque mínimo por produto e aviso de quando repor, antes de o cliente pedir o que acabou.',
  },
  {
    icon: 'users',
    title: 'O histórico do cliente na mão',
    text: 'O que comprou, quando comprou e o que deve — na hora do atendimento, não depois.',
  },
  {
    icon: 'shield',
    title: 'Cada empresa vê só o que é dela',
    text: 'Os dados de cada empresa ficam isolados, e cada acesso e alteração fica registrado.',
  },
]

/**
 * Os planos — QST-002 (2026-11-15), NR-075.
 *
 * Os precos repetem os do contrato (`PLANOS`, em `@na-regua/contracts`): o
 * bundler do Next nao resolve o pacote, e o teste `site.test.ts` amarra os
 * dois. Todos os planos tem todos os modulos e o assistente; o que muda e a
 * nota fiscal.
 */
export const planos = {
  badge: 'Todos os módulos e o assistente em todos os planos',
  period: '/mês por empresa',
  note: 'Cobrança mensal, sem fidelidade. Cancele quando quiser.',
  itens: [
    {
      code: 'completo',
      name: 'Completo',
      priceCents: 8900,
      description: 'Emite NFC-e e NFS-e',
    },
    {
      code: 'uma-nota',
      name: 'Com nota fiscal',
      priceCents: 7900,
      description: 'Emite NFC-e ou NFS-e',
    },
    {
      code: 'sem-nota',
      name: 'Sem nota fiscal',
      priceCents: 6900,
      description: 'Sem emissão de nota fiscal',
    },
  ],
  features: [
    'Empresa, clientes, produtos e estoque',
    'Vendas, caixa e financeiro completo',
    'CRM em quadro Kanban e agenda com lembrete de compromisso',
    'Assistente de IA pelo WhatsApp',
    'Importação de clientes e produtos por planilha',
    'Exportação completa dos seus dados quando quiser',
  ],
} as const

/** "R$ 89,00" a partir de centavos — os precos da pagina de planos. */
export function precoDoPlano(centavos: number): string {
  return (centavos / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })
}

export const faq = [
  {
    question: 'Como funciona o assistente de IA pelo WhatsApp?',
    answer:
      'Você pergunta em texto e ele responde com o dado do seu negócio: faturamento mês a mês, ranking de clientes e produtos, DRE, o que há para pagar hoje. Também executa cadastro de cliente e lançamento de pendência — e pede confirmação antes de qualquer ação que altere dado.',
  },
  {
    question: 'Preciso de certificado digital para usar o app?',
    answer:
      'Só para emitir nota fiscal. Vendas, financeiro, estoque, clientes e o assistente funcionam sem ele. O certificado A1 é enviado na tela de Empresa e fica guardado cifrado.',
  },
  {
    question: 'O app emite nota fiscal?',
    answer:
      'Sim, NFC-e para venda de produto, emitida no mesmo passo do fechamento da venda. O imposto e a taxa de cartão entram no cálculo e o valor líquido vai para contas a receber. NFS-e, para quem presta serviço, vem depois.',
  },
  {
    question: 'Posso importar meus clientes e produtos de uma planilha?',
    answer:
      'Sim. Clientes e produtos aceitam importação por planilha em CSV, com mapeamento das colunas do seu arquivo. No Excel ou no Google Planilhas, é só salvar como CSV.',
  },
  {
    question: 'Como funciona o pagamento da mensalidade?',
    answer:
      'Assinatura mensal por empresa, cobrada no cartão ou por Pix. A fatura fica na tela de Assinatura, com o histórico das anteriores.',
  },
  {
    question: 'Posso cancelar quando quiser?',
    answer:
      'Sim, pela tela Assinatura, sem fidelidade nem multa. Você usa até o fim do período já pago e, depois, continua podendo ler e exportar seus dados.',
  },
]

export const footerColumns = [
  {
    title: 'Produto',
    links: [
      { label: 'Módulos', href: '/#modulos' },
      { label: 'Como funciona', href: '/#como-funciona' },
      { label: 'Painel', href: '/#painel' },
      ...(PRE_LANCAMENTO ? [] : [{ label: 'Planos', href: '/#planos' }]),
      { label: 'Dúvidas', href: '/#duvidas' },
    ],
  },
  /* Sem conta para entrar ou criar em pre-lancamento — ver PRE_LANCAMENTO. */
  ...(PRE_LANCAMENTO
    ? []
    : [
        {
          title: 'Conta',
          links: [
            { label: 'Entrar', href: '/login' },
            { label: 'Criar conta', href: '/criar-conta' },
            { label: 'Recuperar senha', href: '/recuperar-senha' },
          ],
        },
      ]),
  {
    /*
     * Suporte publico ainda nao existe como pagina: /app/suporte fica atras do
     * login. Enquanto nao houver pagina de contato aberta, os links levam para
     * onde ha resposta de verdade — as duvidas na propria landing e o login.
     *
     * TODO: apontar para a pagina publica de contato quando ela existir, e
     * incluir o canal de atendimento (e-mail ou WhatsApp) quando definido.
     */
    title: 'Suporte',
    links: [
      { label: 'Dúvidas frequentes', href: '/#duvidas' },
      { label: 'Falar com o suporte', href: '/login' },
    ],
  },
]
