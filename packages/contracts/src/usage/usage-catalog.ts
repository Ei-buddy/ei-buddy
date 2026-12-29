/**
 * O catalogo dos eventos de uso — spec 014, FR-028 e FR-029.
 *
 * E a lista que a Politica de Privacidade publica. NADA entra aqui sem mudar o
 * texto e a versao dela no mesmo commit: `politica-e-eventos.test.ts`, no web,
 * compara os dois.
 *
 * Sem import nenhum e com entrada propria no `package.json`, como o
 * `declared-processors.ts`: o site e o app usam isto em tempo de execucao.
 */

/**
 * De onde o evento pode vir:
 * - `anonymous`: a tela, antes do login, sem identificar ninguem (FR-031);
 * - `screen`: a tela, com a sessao aberta;
 * - `server`: so a api, porque ela sabe o que aconteceu e conta tambem o que
 *   veio do WhatsApp (FR-030). A tela que mandar um destes e recusada, senao a
 *   mesma venda contaria duas vezes.
 */
export type UsageEventOrigin = 'anonymous' | 'screen' | 'server'

export type UsageJourney =
  'screens' | 'first_sale' | 'point_of_sale' | 'customer_charge' | 'invoice' | 'buddy' | 'error'

type UsageEventDefinition = {
  readonly journey: UsageJourney
  readonly origin: UsageEventOrigin
}

export const USAGE_EVENTS = {
  screen_viewed: { journey: 'screens', origin: 'screen' },

  signup_started: { journey: 'first_sale', origin: 'anonymous' },
  signup_completed: { journey: 'first_sale', origin: 'server' },
  company_completed: { journey: 'first_sale', origin: 'server' },
  product_created: { journey: 'first_sale', origin: 'server' },
  tutorial_skipped: { journey: 'first_sale', origin: 'screen' },

  sale_started: { journey: 'point_of_sale', origin: 'screen' },
  sale_item_added: { journey: 'point_of_sale', origin: 'screen' },
  sale_payment_chosen: { journey: 'point_of_sale', origin: 'screen' },
  sale_completed: { journey: 'point_of_sale', origin: 'server' },
  sale_abandoned: { journey: 'point_of_sale', origin: 'screen' },

  charge_started: { journey: 'customer_charge', origin: 'screen' },
  charge_sent: { journey: 'customer_charge', origin: 'server' },
  charge_declined: { journey: 'customer_charge', origin: 'server' },

  invoice_requested: { journey: 'invoice', origin: 'server' },
  invoice_authorized: { journey: 'invoice', origin: 'server' },
  invoice_rejected: { journey: 'invoice', origin: 'server' },
  invoice_corrected: { journey: 'invoice', origin: 'server' },

  buddy_opened: { journey: 'buddy', origin: 'screen' },
  proposal_accepted: { journey: 'buddy', origin: 'server' },
  proposal_declined: { journey: 'buddy', origin: 'server' },

  error_screen_viewed: { journey: 'error', origin: 'screen' },
  error_ticket_opened: { journey: 'error', origin: 'screen' },
} as const satisfies Readonly<Record<string, UsageEventDefinition>>

type Catalog = typeof USAGE_EVENTS
export type UsageEventName = keyof Catalog
export type UsageEventNameFrom<Origin extends UsageEventOrigin> = {
  [Name in UsageEventName]: Catalog[Name]['origin'] extends Origin ? Name : never
}[UsageEventName]

export const USAGE_EVENT_NAMES = Object.keys(USAGE_EVENTS) as UsageEventName[]

export const usageEventNamesFrom = <Origin extends UsageEventOrigin>(
  origin: Origin,
): UsageEventNameFrom<Origin>[] =>
  USAGE_EVENT_NAMES.filter(
    (name): name is UsageEventNameFrom<Origin> => USAGE_EVENTS[name].origin === origin,
  )

/**
 * As telas do site, como rota MODELO. A URL de verdade tem o id do cliente, o que
 * foi digitado na busca e, num endereco errado, qualquer coisa: por isso a tela e
 * escolhida de uma lista, e nao descrita por um formato.
 *
 * `route-model.test.ts`, no web, compara a lista com as pastas de `src/app`.
 */
export const WEB_SCREENS = [
  '/',
  '/app',
  '/app/agenda',
  '/app/assinatura',
  '/app/assistente-ia',
  '/app/auditoria',
  '/app/auditoria/:actorId',
  '/app/cadastros/fornecedores',
  '/app/caixa',
  '/app/clientes',
  '/app/clientes/:id',
  '/app/clientes/:id/editar',
  '/app/clientes/novo',
  '/app/compras',
  '/app/conexoes',
  '/app/crm',
  '/app/empresa',
  '/app/financeiro',
  '/app/financeiro/conciliacao',
  '/app/financeiro/contas-a-pagar',
  '/app/financeiro/contas-a-receber',
  '/app/financeiro/contas-bancarias',
  '/app/financeiro/dre',
  '/app/financeiro/plano-de-contas',
  '/app/financeiro/relatorios',
  '/app/financeiro/taxas-de-recebimento',
  '/app/fornecedores',
  '/app/orcamentos',
  '/app/orcamentos/:id',
  '/app/perfil',
  '/app/plataforma/assinaturas',
  '/app/plataforma/auditoria',
  '/app/plataforma/auditoria/:actorId',
  '/app/plataforma/cargos',
  '/app/plataforma/chamados',
  '/app/plataforma/contas-encerradas',
  '/app/plataforma/email',
  '/app/plataforma/filas',
  '/app/plataforma/lista-vip',
  '/app/plataforma/metricas',
  '/app/plataforma/parceiros',
  '/app/privacidade-e-termos',
  '/app/produtos',
  '/app/produtos/:id',
  '/app/produtos/:id/editar',
  '/app/produtos/novo',
  '/app/suporte',
  '/app/vendas',
  '/app/vendas/:id',
  '/app/vendas/:id/comprovante',
  '/app/vendas/nova',
  '/criar-conta',
  '/encerrar-conta',
  '/lista-vip',
  '/login',
  '/politica-de-cookies',
  '/politica-de-privacidade',
  '/recuperar-senha',
  '/redefinir-senha',
  '/termos-de-uso',
] as const

/**
 * As telas do app, pelas pastas do expo-router. `usage-screens.test.ts`, no
 * mobile, compara a lista com as pastas de `app`.
 */
export const MOBILE_SCREENS = [
  '/',
  '/agenda',
  '/assinatura',
  '/assistente',
  '/auditoria',
  '/cadastro-fornecedores',
  '/caixa',
  '/catalogo',
  '/cliente',
  '/cliente-form',
  '/clientes',
  '/compras',
  '/compromisso-novo',
  '/conciliacao',
  '/conexoes',
  '/contas-a-pagar',
  '/contas-a-receber',
  '/contas-bancarias',
  '/criar-conta',
  '/crm',
  '/dre',
  '/empresa',
  '/fornecedores',
  '/inicio',
  '/login',
  '/orcamentos',
  '/pdv',
  '/perfil',
  '/plano-de-contas',
  '/plataforma',
  '/privacidade-e-termos',
  '/produto',
  '/produto-novo',
  '/recuperar-senha',
  '/relatorios',
  '/suporte',
  '/taxas-de-recebimento',
  '/vendas',
] as const
