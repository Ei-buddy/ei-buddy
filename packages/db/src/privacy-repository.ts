import type { ExportCollection } from '@na-regua/contracts'
import type {
  AnonymizationCounts,
  DataSubjectRepository,
  ExportPage,
  ExportSource,
} from '@na-regua/core'
import type { Sql } from 'postgres'
import { withTenant } from './tenant.js'

/**
 * Exportacao completa e anonimizacao no banco — NR-086, RF-125, RF-127, RF-128.
 *
 * ## O que faltava
 *
 * `core` tinha os dois casos de uso desde a NR-031, com teste contra falso, e
 * `packages/db` nao tinha implementacao nenhuma. Sem ela nao havia rota, e sem
 * rota o lojista nao conseguia exercer o direito de portabilidade nem atender
 * um pedido de exclusao — dois direitos com codigo escrito e sem caminho.
 *
 * ## Uma tabela por colecao, declarada e nao inferida
 *
 * O mapa abaixo e explicito de proposito. A alternativa — varrer
 * `information_schema` e exportar o que achar — parece mais segura contra
 * esquecimento e e pior: exportaria `sessions`, `login_throttle` e as
 * credenciais fiscais cifradas, ou seja, entregaria segredo junto com dado. E
 * um `SELECT *` sobre tabela desconhecida quebra na primeira coluna que nao
 * existe mais.
 *
 * O que protege contra esquecimento e outra coisa: `privacidade.test.ts`
 * compara este mapa E o contrato com as tabelas que existem no banco.
 */

/**
 * Como cada colecao e lida.
 *
 * `escopo` existe porque nem toda tabela se filtra igual. A maioria tem
 * `company_id`; `companies` E a propria empresa, e `users` nao tem coluna de
 * empresa nenhuma — o vinculo mora em `company_users`.
 */
type Fonte = {
  readonly tabela: string
  /**
   * Como a linha e restringida a esta empresa.
   *
   * `company_id` e a maioria. `id` e a propria `companies`. `vinculo` e so
   * `users`, que nao tem coluna de empresa — e tem funcao de leitura propria,
   * porque tambem traz o papel.
   */
  readonly escopo: 'company_id' | 'id' | 'vinculo'
}

const FONTES: Readonly<Record<ExportCollection, Fonte>> = {
  /* A propria empresa: uma linha, e o filtro e o `id`. */
  company: { tabela: 'companies', escopo: 'id' },
  /*
   * `users` nao tem `company_id`: a mesma pessoa opera mais de uma loja
   * (0002). Quem pertence a esta empresa sai de `company_users`, e e por isso
   * que o escopo e proprio.
   */
  users: { tabela: 'users', escopo: 'vinculo' },
  customers: { tabela: 'customers', escopo: 'company_id' },
  products: { tabela: 'products', escopo: 'company_id' },
  categories: { tabela: 'categories', escopo: 'company_id' },
  sales: { tabela: 'sales', escopo: 'company_id' },
  sale_items: { tabela: 'sale_items', escopo: 'company_id' },
  payments: { tabela: 'payments', escopo: 'company_id' },
  receivables: { tabela: 'receivables', escopo: 'company_id' },
  payables: { tabela: 'payables', escopo: 'company_id' },
  settlements: { tabela: 'settlements', escopo: 'company_id' },
  inventory_movements: { tabela: 'inventory_movements', escopo: 'company_id' },
  purchases: { tabela: 'purchases', escopo: 'company_id' },
  purchase_items: { tabela: 'purchase_items', escopo: 'company_id' },
  suppliers: { tabela: 'suppliers', escopo: 'company_id' },
  quotes: { tabela: 'quotes', escopo: 'company_id' },
  quote_items: { tabela: 'quote_items', escopo: 'company_id' },
  appointments: { tabela: 'appointments', escopo: 'company_id' },
  ledger_accounts: { tabela: 'ledger_accounts', escopo: 'company_id' },
  bank_transactions: { tabela: 'bank_transactions', escopo: 'company_id' },
  audit_logs: { tabela: 'audit_logs', escopo: 'company_id' },
  invoices: { tabela: 'invoices', escopo: 'company_id' },
  sale_returns: { tabela: 'sale_returns', escopo: 'company_id' },
  sale_return_items: { tabela: 'sale_return_items', escopo: 'company_id' },
  support_tickets: { tabela: 'support_tickets', escopo: 'company_id' },
  ticket_messages: { tabela: 'ticket_messages', escopo: 'company_id' },
  /* Cobranca mandada ao cliente e dado DELE: quanto lhe foi cobrado, quando e
     por qual link. Deixar de fora faria a portabilidade entregar os titulos
     sem as cobrancas que os acompanharam. */
  customer_contacts: { tabela: 'customer_contacts', escopo: 'company_id' },
  customer_charges: { tabela: 'customer_charges', escopo: 'company_id' },
  customer_charge_receivables: {
    tabela: 'customer_charge_receivables',
    escopo: 'company_id',
  },
  cash_sessions: { tabela: 'cash_sessions', escopo: 'company_id' },
  cash_movements: { tabela: 'cash_movements', escopo: 'company_id' },
  /* NFS-e nacional da venda — NR-241: documento fiscal da empresa, como `invoices`. */
  service_invoices: { tabela: 'service_invoices', escopo: 'company_id' },
  attachments: { tabela: 'attachments', escopo: 'company_id' },
}

/**
 * Tabelas de negocio que ficam FORA da exportacao, de proposito.
 *
 * Exportada porque o teste compara o banco com esta lista mais as colecoes: uma
 * tabela nova que nao esteja em nenhuma das duas reprova o PR. Sem isso, a
 * ausencia por decisao e a ausencia por esquecimento seriam indistinguiveis.
 */
export const FORA_DA_EXPORTACAO: Readonly<Record<string, string>> = {
  /* Segredo, e nao dado. Exportar credencial cifrada de emissao fiscal seria
     entregar a chave da casa junto com o inventario dela — e o titular do
     direito de portabilidade nao pediu isso. */
  company_fiscal_credentials: 'Credenciais cifradas de terceiros. Segredo, nao dado do titular.',
  /* Mesma razao da linha acima, e o risco aqui e ainda mais direto: a chave da
     subconta de recebimento move dinheiro. Exportar seria entregar a conta
     bancaria da loja dentro de um pacote de portabilidade. */
  /* Indice DERIVADO, e nao dado novo: cada trecho e uma copia do nome de um
     produto ou cliente que ja sai na exportacao pela tabela de origem.
     Exporta-lo entregaria a mesma informacao duas vezes, em formato pior — e
     apagar a linha de origem reconstroi (ou remove) esta sozinha. */
  retrieval_chunks:
    'Copia normalizada do que ja e exportado pela tabela de origem. Indice, nao dado.',
  company_payment_credentials:
    'Chave cifrada da conta de recebimento. Segredo da loja, nao dado do titular.',
  /* Numeracao de nota fiscal. Controle interno, e nao dado de negocio: levar o
     contador para outro sistema faria a serie continuar de onde parou por
     acidente, o que e problema fiscal e nao portabilidade. */
  company_counters: 'Controle interno de numeracao fiscal.',
  /* Vinculo e papel saem dentro da colecao `users`, com o `role` junto. Tabela
     separada duplicaria a informacao no pacote. */
  company_users: 'Sai junto de `users`, com o papel na mesma linha.',
  /* Sessao viva e credencial, nao historico. E dura doze horas. */
  sessions: 'Credencial de acesso em vigor. Nao e dado do titular.',
  /* Contagem de tentativa de login por chave. Nao pertence a empresa nenhuma —
     a chave pode ser um IP compartilhado. */
  login_throttle: 'Controle de forca bruta, sem vinculo com empresa.',
  /* Link de redefinir senha: credencial de uso unico que vence em uma hora,
     como a sessao. Exportar seria entregar uma senha trocavel. */
  password_reset_tokens:
    'Link de redefinicao de senha (credencial temporaria). Nao e dado do titular.',
  /* Controle das migrations. */
  schema_migrations: 'Controle de versao do schema.',
  /* Satelite 1:0..1: metadata de provedor, nao dado do titular. Segredo fica no cofre. */
  company_integrations: 'Metadata de fiscal/pagamentos/billing. Token mora no cofre.',
  crm_cards:
    'Quadro de CRM (NR-109) — tem caso de uso ligado, mas a exportacao ainda nao foi conectada. Fast-follow.',
  crm_card_comments:
    'Comentarios do quadro de CRM (NR-109) — mesmo motivo de `crm_cards`: exportacao ainda nao conectada.',
  fixed_costs:
    'Previsao de gasto recorrente (NR-110), nao movimento — o gasto de verdade e a conta a pagar gerada, essa sim incluida na exportacao.',
  variable_costs:
    'Configuracao da loja (percentuais de tarifa, imposto, comissao), nao dado de pessoa nem movimento.',
  /* Mesma natureza de `variable_costs`: o percentual que a maquininha cobra.
     A taxa APLICADA em cada venda ja sai dentro dela (`receivables`). */
  payment_fee_settings:
    'Configuracao da loja (taxas de Pix, debito, credito e prazos — DEC-027), nao dado de pessoa. A taxa de cada venda sai em `receivables`.',
  bank_accounts:
    'Cadastro das contas da loja (nome, banco, saldo inicial), nao dado de pessoa. O movimento sai nas baixas, que sao exportadas.',
  conversations:
    'NR-062 ligou o historico do assistente (turnos do fio vigente, RLS). Exportacao LGPD ainda nao serializa o body (RNF-034 / sem PII no pacote).',
  messages:
    'NR-062 ligou o historico do assistente (turnos do fio vigente, RLS). Exportacao LGPD ainda nao serializa o body (RNF-034 / sem PII no pacote).',
  ai_turns:
    'Consumo e custo de IA por turno (NR-408) — controle interno da EiBuddy. Nao tem texto nem pessoa.',
  confirmations: 'Assistente ainda sem caso de uso ligado — tabela vazia no baseline.',
  partners:
    'Candidatura de Parceiro (ADR-0013) — mediada por Admin, nao e dado que o titular gerou operando o negocio.',
  coupons: 'Plataforma de cupom, sem tenant unico (ADR-0013).',
  coupon_redemptions:
    'Resgate de cupom no cadastro (ADR-0013) — cross-tenant como company_connections, exportacao ainda nao ligada, fast-follow.',
  lojista_free_month_credits:
    'Credito de mes gratis por indicacao (ADR-0013) — tenant normal, exportacao ainda nao ligada porque o caso de uso de leitura (NR-116) nao existe.',
  subscriptions:
    'Plano e vencimento da mensalidade da loja com a EiBuddy (NR-063) — a loja le na tela de Assinatura; exportacao ainda nao ligada, fast-follow.',
  subscription_notices:
    'Registro de que um aviso da mensalidade ja saiu (NR-262), para nao repetir. Nao tem texto nem destinatario.',
  subscription_status_changes:
    'Datas em que a assinatura mudou de situacao (NR-410), para medir cancelamento. Controle da EiBuddy, sem pessoa.',
  platform_test_companies:
    'Quais lojas sao do time da EiBuddy (NR-410). Marca da plataforma, fora do alcance da loja.',
  platform_usage_opt_outs:
    'Lojas que pediram para nao ter o uso medido (NR-412). Decisao da loja; o rastro dela ja sai na auditoria.',
  platform_usage_event_deletions:
    'Pedido para apagar os eventos de uso da loja encerrada (NR-416). Controle da plataforma; o rastro dele ja sai na auditoria.',
  platform_admin_reads:
    'Quem leu as metricas de todas as lojas (RF-131, NR-410). Trilha administrativa, sem loja nenhuma.',
  subscription_cycles:
    'Mensalidades que a loja pagou a EiBuddy (NR-279) — a loja le na tela de Assinatura; exportacao ainda nao ligada, fast-follow.',
  partner_commissions:
    'Comissao de Parceiro por mensalidade paga (NR-279) — cross-tenant; o Parceiro ve o total dele, sem saber quem pagou.',
  partner_payouts: 'Repasse feito a um Parceiro pela EiBuddy (NR-279) — registro da plataforma.',
  idempotency_keys: 'Controle de reenvio, nao dado do titular.',
  company_connections:
    'Pedido de conexao entre lojistas (ADR-0008) — exportacao ainda nao ligada, fast-follow.',
  outbox: 'Fila interna de publicacao.',
  webhook_events: 'Inbox de provedor; payload de terceiro, nao do titular.',
  /* Quem PODE entrar em qualquer empresa (ADR-0007). Nao e dado da empresa
     titular do pacote — e dado sobre a PLATAFORMA, sem tenant. */
  platform_admins: 'Quem e Super Admin (ADR-0007). Plataforma, sem tenant.',
  /* Aceite dos Termos e da Politica (RF-02/RF-03). Fora daqui porque esta
     exportacao e da EMPRESA, e o consentimento e da PESSOA: a mesma pessoa
     dona de duas lojas tem um aceite so, e ele nao pertence a nenhuma das
     duas. Nao some por isso — `legal_consent_history` devolve o historico
     completo do titular, para atender pedido de acesso (LGPD art. 18 II). */
  user_consents:
    'Aceite dos documentos legais — dado da PESSOA, nao da empresa. Historico sai por `legal_consent_history`.',
  /* Como `user_consents`: da pessoa, e quem tem duas lojas tem uma linha so. */
  policy_notice_views:
    'Quem viu o aviso de mudanca da politica (NR-415) — dado da PESSOA, nao da empresa. So a versao e a data.',
  /* RF-131: trilha de quando um Super Admin entrou em cada empresa, e por
     que. Fica de fora pela mesma razao de `audit_logs` ser INCLUIDA seria
     estranho aqui: isto e trilha SOBRE acesso administrativo, nao dado que o
     titular gerou operando o proprio negocio — exportar isso devolveria ao
     lojista um registro de quando a PLATAFORMA olhou os dados dele, que e
     transparencia legitima mas de natureza diferente do que a portabilidade
     do art. 18 pede. */
  platform_admin_access: 'Trilha de acesso administrativo (RF-131), nao dado gerado pelo titular.',
  /* NR-111: quem responde nao tem empresa ainda — nao ha titular-empresa para
     devolver o pacote. Mesma categoria de `partners`/`platform_admins`. */
  waitlist_entries: 'Lista de espera do pre-lancamento, sem tenant.',
}

/**
 * Quantas linhas por ida ao banco.
 *
 * Igual ao `LINHAS_POR_PAGINA` do caso de uso. Repetido aqui porque o
 * repositorio nao importa `core` para constante — e se um dia divergirem, o
 * caso de uso continua correto: ele pagina pelo cursor que recebe, e nao pelo
 * tamanho que espera.
 */
const LIMITE = 1_000

/**
 * A leitura de uma pagina, por cursor de chave.
 *
 * `WHERE id > cursor ORDER BY id LIMIT n`, e nao `OFFSET`. Com `OFFSET`, o
 * banco le e descarta as linhas anteriores em cada pagina: a exportacao de uma
 * loja grande ficaria quadratica justamente no caso que este desenho existe
 * para atender. E `OFFSET` pula linha quando algo e inserido no meio da
 * varredura, o que aqui significa pacote incompleto sem nenhum sinal.
 *
 * Todas as tabelas tem `id uuid`, entao o cursor e um uuid em texto para
 * qualquer colecao. O caso de uso trata o cursor como opaco — e ele e.
 */
async function lerPagina(
  sql: Sql,
  companyId: string,
  fonte: Fonte,
  cursor: string | undefined,
): Promise<ExportPage> {
  const rows = await withTenant(sql, companyId, async (tx) => {
    /*
     * Nome de tabela vem do mapa `FONTES`, nunca de fora: e literal de codigo,
     * e o `unsafe` aqui nao alcanca entrada de usuario. O `companyId` e o
     * cursor vao como PARAMETRO, e e por isso que a interpolacao abaixo se
     * limita ao identificador.
     */
    const condicao = fonte.escopo === 'id' ? 't.id = $1' : 't.company_id = $1'
    const corte = cursor === undefined ? '' : 'AND t.id > $2'
    const parametros = cursor === undefined ? [companyId] : [companyId, cursor]

    return tx.unsafe<Record<string, unknown>[]>(
      `SELECT t.*
         FROM ${fonte.tabela} t
        WHERE ${condicao} ${corte}
        ORDER BY t.id
        LIMIT ${LIMITE}`,
      parametros,
    )
  })

  const ultima = rows.at(-1)

  return {
    rows,
    /*
     * Pagina cheia significa "talvez haja mais", e nao "ha mais". O caso de uso
     * pede a proxima, recebe vazia e para — uma ida a mais no caso exato em que
     * o total e multiplo de mil. O contrario, adivinhar que acabou, truncaria o
     * pacote.
     */
    nextCursor: rows.length === LIMITE ? (ultima?.['id'] as string | undefined) : undefined,
  }
}

export function createExportSource(sql: Sql): ExportSource {
  return {
    collections: () => Object.keys(FONTES) as ExportCollection[],

    readPage: async (companyId, collection, cursor) => {
      const fonte = FONTES[collection]

      if (collection === 'users') return lerUsuarios(sql, companyId, cursor)
      if (collection === 'settlements') return lerBaixas(sql, companyId, cursor)

      return lerPagina(sql, companyId, fonte, cursor)
    },
  }
}

/**
 * Usuarios com o PAPEL na mesma linha.
 *
 * `company_users` nao entra como colecao propria: ela e a unica tabela de
 * negocio sem `id` simples, e paginar por chave composta pediria um cursor
 * diferente das outras vinte. E, mais importante, papel sem pessoa nao diz nada
 * — quem le o pacote quer "Ana, dona" e nao dois arquivos para cruzar.
 *
 * `auth_subject` sai de fora: e o identificador da pessoa NO PROVEDOR de
 * identidade, nao um dado dela. Exporta-lo entregaria uma referencia interna
 * que so serve para amarrar a conta, sem utilidade para quem recebe o pacote.
 */
async function lerUsuarios(
  sql: Sql,
  companyId: string,
  cursor: string | undefined,
): Promise<ExportPage> {
  const rows = await withTenant(sql, companyId, async (tx) => {
    const corte = cursor === undefined ? '' : 'AND u.id > $2'
    const parametros = cursor === undefined ? [companyId] : [companyId, cursor]

    return tx.unsafe<Record<string, unknown>[]>(
      `SELECT u.id, u.name, u.email, u.phone, u.is_active, u.created_at, u.updated_at,
              cu.role, cu.is_active AS access_active, cu.created_at AS access_since
         FROM users u
         JOIN company_users cu ON cu.user_id = u.id
        WHERE cu.company_id = $1 ${corte}
        ORDER BY u.id
        LIMIT ${LIMITE}`,
      parametros,
    )
  })

  return {
    rows,
    nextCursor: rows.length === LIMITE ? (rows.at(-1)?.['id'] as string | undefined) : undefined,
  }
}

/**
 * As baixas, numa colecao so.
 *
 * `kind` na linha diz se a baixa e de recebivel ou de pagavel — as duas
 * moram em `settlements` (NR-092), com `receivable_id` XOR `payable_id`.
 */
async function lerBaixas(
  sql: Sql,
  companyId: string,
  cursor: string | undefined,
): Promise<ExportPage> {
  const rows = await withTenant(sql, companyId, async (tx) => {
    const corte = cursor === undefined ? '' : 'AND id > $2'
    const parametros = cursor === undefined ? [companyId] : [companyId, cursor]

    return tx.unsafe<Record<string, unknown>[]>(
      `SELECT id, company_id,
              CASE WHEN payable_id IS NOT NULL THEN 'payable' ELSE 'receivable' END AS kind,
              COALESCE(payable_id, receivable_id) AS titulo_id,
              amount_cents, method, bank_account,
              COALESCE(settled_on, settled_at::date) AS settled_on,
              notes, reverses_id, created_at, created_by
         FROM settlements
        WHERE company_id = $1 ${corte}
        ORDER BY id
        LIMIT ${LIMITE}`,
      parametros,
    )
  })

  return {
    rows,
    nextCursor: rows.length === LIMITE ? (rows.at(-1)?.['id'] as string | undefined) : undefined,
  }
}

/* -------------------------------------------------------------------------- */
/* Anonimizacao — RF-127, RF-128                                              */
/* -------------------------------------------------------------------------- */

type LinhaDeCliente = {
  id: string
  name: string
  phone: string | null
  email: string | null
  document: string | null
  address: string | null
  wallet_balance_cents: string | number
  anonymized_at: Date | null
}

export function createDataSubjectRepository(sql: Sql): DataSubjectRepository {
  return {
    findCustomer: async (companyId, customerId) => {
      /*
       * O endereco vem concatenado num campo.
       *
       * A porta pede `address: string | null`, e quem le o comprovante quer ver
       * o que sera removido — nao sete colunas soltas. O `nullif` de fora
       * impede que endereco vazio vire uma linha de virgulas, e o de dentro
       * evita "rua sem numero" virar " ".
       */
      const [linha] = await withTenant(
        sql,
        companyId,
        (tx) => tx<LinhaDeCliente[]>`
          SELECT id, name, phone, email, document,
                 nullif(
                   concat_ws(', ',
                     nullif(concat_ws(' ', street, street_number), ''),
                     complement, neighborhood, city, state, postal_code
                   ), ''
                 ) AS address,
                 wallet_balance_cents, anonymized_at
            FROM customers
           WHERE id = ${customerId}
             AND deleted_at IS NULL
        `,
      )

      if (linha === undefined) return undefined

      return {
        id: linha.id,
        name: linha.name,
        phone: linha.phone,
        email: linha.email,
        taxId: linha.document,
        address: linha.address,
        /* O driver devolve `bigint` como STRING. Comparar string com zero em
           `recusaSeDeve` daria falso para "1000" — e a recusa de anonimizar
           quem deve deixaria de funcionar sem nada falhar. */
        walletBalanceCents: Number(linha.wallet_balance_cents),
        anonymizedAt: linha.anonymized_at?.toISOString() ?? null,
      }
    },

    /**
     * Substitui os campos pessoais e conta o que ficou — numa transacao.
     *
     * ## Por que uma transacao, e nao tres UPDATEs
     *
     * Cliente meio anonimizado e o pior estado possivel: responde ao titular
     * que foi atendido e continua com o telefone dele na base, e a segunda
     * tentativa recusa por causa do `anonymized_at` ja gravado — deixando o
     * resto para sempre. `withTenant` ja abre a transacao.
     *
     * ## As contagens sao lidas, e nao estimadas
     *
     * O comprovante que o caso de uso devolve afirma "12 vendas preservadas".
     * Numero inventado num comprovante de atendimento a titular e pior que
     * numero nenhum.
     *
     * ## As conversas
     *
     * `messagesDeleted` volta zero, e nao e omissao: nao existe tabela de
     * mensagem de WhatsApp — a tabela espera a NR-046. Quando ela
     * existir, o apagamento entra aqui, e o comprovante ja tem o campo.
     */
    anonymizeCustomer: async (pedido) =>
      withTenant(sql, pedido.companyId, async (tx): Promise<AnonymizationCounts> => {
        /*
         * Cada campo vem da lista que `core` montou, e nao de nomes escritos
         * aqui. Se um dia o caso de uso parar de mandar `street`, a coluna
         * deixa de ser limpa e o teste que compara as colunas pessoais com a
         * lista reprova — em vez de o endereco sobreviver em silencio, que foi
         * exatamente o que aconteceu antes da NR-086.
         */
        const s = pedido.substitutes

        const [alterada] = await tx<{ id: string }[]>`
          UPDATE customers
             SET name = ${s['name'] ?? ''},
                 trade_name = ${s['trade_name'] ?? null},
                 document = ${s['document'] ?? null},
                 phone = ${s['phone'] ?? null},
                 email = ${s['email'] ?? null},
                 notes = ${s['notes'] ?? null},
                 postal_code = ${s['postal_code'] ?? null},
                 street = ${s['street'] ?? null},
                 street_number = ${s['street_number'] ?? null},
                 complement = ${s['complement'] ?? null},
                 neighborhood = ${s['neighborhood'] ?? null},
                 city = ${s['city'] ?? null},
                 state = ${s['state'] ?? null},
                 anonymized_at = ${pedido.anonymizedAt},
                 anonymized_by = ${pedido.anonymizedBy},
                 updated_at = now()
           WHERE id = ${pedido.customerId}
             AND anonymized_at IS NULL
          RETURNING id
        `

        if (alterada === undefined) {
          /*
           * O caso de uso ja conferiu que existe e que nao foi anonimizado.
           * Chegar aqui e outra chamada ter passado no meio — falhar alto e
           * melhor que devolver um comprovante de uma operacao que nao
           * aconteceu.
           */
          throw new Error(
            `Cliente ${pedido.customerId} nao foi anonimizado: ja estava anonimizado ou desapareceu.`,
          )
        }

        /*
         * O DIARIO DE CONTATOS tambem carrega dado pessoal — NR-072.
         *
         * Cada linha e texto livre que o lojista escreveu sobre esta pessoa:
         * "ligou reclamando", "pediu para cobrar no numero novo". Deixar isso
         * de pe responderia ao titular que os dados dele foram removidos com o
         * relato dos contatos dele intacto na mesma ficha.
         *
         * A DESCRICAO some; a linha fica. Que houve uma ligacao no dia 12 nao
         * identifica ninguem depois que o cliente virou "Cliente anonimizado",
         * e apagar as linhas faria a loja perder a contagem de atendimentos
         * sem ganho nenhum para o titular.
         *
         * O CHECK da coluna exige tres caracteres, entao o substituto e um
         * texto e nao vazio — e ele diz o que aconteceu, para quem abrir a
         * ficha depois nao achar que o registro se perdeu.
         */
        await tx`
          UPDATE customer_contacts
             SET description = 'Conteudo removido a pedido do titular.'
           WHERE customer_id = ${pedido.customerId}
        `

        /*
         * O ORCAMENTO grava o nome do cliente como estava na proposta. Ligado
         * ao cadastro, ele recebe o mesmo substituto: o titular nao pode
         * sumir da ficha e continuar com nome e sobrenome na lista de
         * orcamentos.
         */
        await tx`
          UPDATE quotes
             SET customer_name = ${s['name'] ?? ''}
           WHERE customer_id = ${pedido.customerId}
        `

        const [contagens] = await tx<{ vendas: string; recebiveis: string; notas: string }[]>`
          SELECT
            (SELECT count(*) FROM sales WHERE customer_id = ${pedido.customerId})::text AS vendas,
            (SELECT count(*) FROM receivables WHERE customer_id = ${pedido.customerId})::text
              AS recebiveis,
            (SELECT count(*) FROM invoices i
              JOIN sales s ON s.id = i.sale_id
             WHERE s.customer_id = ${pedido.customerId} AND i.status <> 'processing')::text AS notas
        `

        return {
          salesPreserved: Number(contagens?.vendas ?? 0),
          receivablesPreserved: Number(contagens?.recebiveis ?? 0),
          fiscalDocumentsPreserved: Number(contagens?.notas ?? 0),
          /* Ver o cabecalho: a tabela nao existe ate a NR-046. */
          messagesDeleted: 0,
        }
      }),
  }
}
