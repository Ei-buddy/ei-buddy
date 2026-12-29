import { gravarTrilha } from './audit-repository.js'
import { inLockOrder } from '@na-regua/core'
import type {
  NewSale,
  QuoteToSell,
  RegisteredSale,
  RegisteredSaleContent,
  SaleProductSnapshot,
  SaleTransaction,
  StockMovementOrigin,
  UnitOfWork,
} from '@na-regua/core'
import type { Sql, TransactionSql } from 'postgres'
import { withTenant } from './tenant.js'

/**
 * Converte o que o driver devolve para o tipo que a porta declara.
 *
 * Coluna `bigint` volta como STRING no postgres.js — de proposito, para nao
 * perder precisao em valores acima de 2^53. Mas as portas de `core` declaram
 * `number`, e `Money.fromCents` aceita `bigint | number`: uma string entra por
 * ali, e o primeiro calculo estoura com "Cannot mix BigInt and other types".
 *
 * Foi exatamente o que a CI mostrou. E o mesmo tipo de erro que o adapter de
 * pagamento tem com decimal do provedor: a representacao do mundo externo tem
 * de virar a do sistema na BORDA, e nao no meio do calculo.
 *
 * Centavo cabe com folga em `number` — 2^53 centavos sao noventa trilhoes de
 * reais — entao a conversao aqui nao perde nada.
 */
const numero = (valor: unknown): number => Number(valor)

/**
 * Implementacao da `UnitOfWork` da venda — RNF-046.
 *
 * A seta aponta para dentro: `core` declara a porta, `db` implementa. Por isso
 * este pacote importa `core`, e nao o contrario — a dependencia inversa
 * (`core` -> `db`) existia so no `package.json`, sem nenhum import de codigo, e
 * foi removida: era o unico caminho para um ciclo entre os dois.
 *
 * Tudo dentro de `transaction` roda na MESMA transacao do Postgres, com
 * `app.company_id` definido. Se qualquer passo falhar, o banco desfaz — nao
 * sobra venda sem estoque baixado, nem estoque baixado sem venda.
 */
export function createSaleUnitOfWork(sql: Sql): UnitOfWork {
  return {
    transaction: (companyId, fn) => withTenant(sql, companyId, (tx) => fn(escopo(tx, companyId))),
  }
}

function escopo(tx: TransactionSql, companyId: string): SaleTransaction {
  return {
    /*
     * A trilha entra NA transacao — NR-087.
     *
     * O INSERT mora em `gravarTrilha`, e nao aqui: duas copias dele
     * divergiriam no primeiro campo novo, e a errada seria a que ninguem le.
     * Fora da transacao, a entrada sobreviveria ao rollback e a trilha passaria
     * a registrar o que nao aconteceu — ver `TransactionalAuditTrail`.
     */
    record: (entrada) => gravarTrilha(tx, entrada),
    products: {
      findManyByIds: async (ids) => {
        if (ids.length === 0) return []

        /*
         * Uma consulta para todos os ids, e nao uma por item. Trinta itens no
         * carrinho seriam trinta idas ao banco com a transacao aberta — e
         * transacao aberta por mais tempo e lock por mais tempo.
         *
         * Sem filtro por `company_id`: a politica de RLS ja restringe, e
         * repetir o filtro aqui daria a impressao de que ele e o que protege.
         */
        const linhas = await tx<Record<string, unknown>[]>`
          SELECT id,
                 description,
                 unit_of_measure  AS "unitOfMeasure",
                 sale_price_cents AS "salePriceCents",
                 cost_price_cents AS "costPriceCents",
                 stock   AS "stockQuantity",
                 tax_rate         AS "taxRate"
            FROM products
           WHERE id = ANY(${ids as unknown as string[]}::uuid[])
             AND deleted_at IS NULL
             /* Inativo nao se vende — NR-151. Cai no "nao encontrado" da venda. */
             AND is_active
        `

        return linhas.map((l): SaleProductSnapshot => ({
          id: l.id as string,
          description: l.description as string,
          unitOfMeasure: l.unitOfMeasure as string,
          salePriceCents: numero(l.salePriceCents),
          costPriceCents: numero(l.costPriceCents),
          stockQuantity: numero(l.stockQuantity),
          /* `numeric` tambem volta string, e `null` tem de continuar `null`:
               produto sem aliquota propria herda a do regime. */
          taxRate: l.taxRate === null ? null : numero(l.taxRate),
        }))
      },
    },

    insertSale: async (venda) => inserirVenda(tx, companyId, venda),

    decreaseStock: async (itens, origem) => baixarEstoque(tx, companyId, itens, origem),

    findByIdempotencyKey: async (key) => {
      /* Dois envios da mesma chave ao mesmo tempo viam a chave livre os dois, e o
         segundo morria no indice unico, com erro 500. Agora ele espera e encontra
         a venda. */
      await tx`SELECT pg_advisory_xact_lock(hashtextextended(${`sale:${companyId}:${key}`}, 0))`
      const [linha] = await tx<Record<string, unknown>[]>`
        SELECT id,
               number,
               gross_amount_cents   AS "grossAmountCents",
               discount_cents       AS "discountCents",
               cost_amount_cents    AS "costAmountCents",
               tax_amount_cents     AS "taxAmountCents",
               card_fee_amount_cents AS "cardFeeAmountCents",
               net_amount_cents     AS "netAmountCents",
               change_cents       AS "changeCents",
               created_at         AS "createdAt"
          FROM sales
         WHERE idempotency_key = ${key}
      `
      return linha === undefined ? undefined : vendaGravada(linha)
    },

    readSaleContent: async (saleId) => lerConteudo(tx, companyId, saleId),

    lockQuote: async (quoteId) => {
      const [orcamento] = await tx<{ status: QuoteToSell['status']; saleId: string | null }[]>`
        SELECT status, sale_id AS "saleId"
          FROM quotes
         WHERE company_id = ${companyId} AND id = ${quoteId}
           FOR UPDATE
      `
      if (orcamento === undefined) return undefined
      /* Consulta separada, e nao JOIN: quem esperou a trava le o orcamento novo,
         mas o JOIN continuaria sem enxergar a venda que acabou de entrar. */
      const [venda] = await tx<{ id: string; number: string }[]>`
        SELECT id, number FROM sales
         WHERE company_id = ${companyId} AND id = ${orcamento.saleId}
      `
      return {
        status: orcamento.status,
        sale: venda === undefined ? null : { id: venda.id, number: numero(venda.number) },
      }
    },

    markQuoteSold: async (quoteId, venda) => {
      const fechados = await tx`
        UPDATE quotes
           SET status = 'converted', sale_id = ${venda.id}, closed_at = ${venda.closedAt}
         WHERE company_id = ${companyId} AND id = ${quoteId} AND status = 'open'
        RETURNING id
      `
      /* `lockQuote` ja conferiu e travou. Falhar desfaz a venda. */
      if (fechados.length === 0) {
        throw new Error(`Orcamento ${quoteId} mudou no meio da transacao da venda ${venda.id}.`)
      }
    },

    /**
     * Soma no que o cliente deve — RF-013.
     *
     * Incremento no proprio UPDATE, e nao ler-somar-gravar: duas vendas no
     * fiado ao mesmo tempo, para o mesmo cliente, gravariam o saldo de uma so.
     * A condicao do limite fica no mesmo UPDATE pela mesma razao.
     */
    chargeCustomerWallet: async (customerId, deltaCents) => {
      const somou = await tx`
        UPDATE customers
           SET wallet_balance_cents = wallet_balance_cents + ${deltaCents},
               updated_at = now()
         WHERE id = ${customerId}
           AND deleted_at IS NULL
           AND wallet_balance_cents + ${deltaCents} <= wallet_limit_cents
        RETURNING id
      `
      if (somou.length > 0) return { outcome: 'charged' }

      const [cliente] = await tx<{ wallet_limit_cents: string; wallet_balance_cents: string }[]>`
        SELECT wallet_limit_cents, wallet_balance_cents
          FROM customers
         WHERE id = ${customerId} AND deleted_at IS NULL
      `
      if (cliente === undefined) return { outcome: 'customer_not_found' }
      return {
        outcome: 'over_limit',
        limitCents: Number(cliente.wallet_limit_cents),
        balanceCents: Number(cliente.wallet_balance_cents),
      }
    },
  }
}

/**
 * Grava venda, itens, pagamentos e recebiveis.
 *
 * Junto, porque nao existe estado intermediario valido: venda sem item nao e
 * venda, e recebivel sem venda e divida de ninguem.
 */
async function inserirVenda(
  tx: TransactionSql,
  companyId: string,
  venda: NewSale,
): Promise<RegisteredSale> {
  /* Sequencial por empresa, atomico — a funcao da migration 0003 trava a
     linha do contador no proprio UPDATE. */
  const [contador] = await tx<{ next_counter: string }[]>`SELECT next_counter('sale')`
  const numero = Number(contador!.next_counter)

  const [gravada] = await tx<Record<string, unknown>[]>`
    INSERT INTO sales ${tx({
      company_id: companyId,
      number: numero,
      customer_id: venda.customerId ?? null,
      channel: venda.channel,
      status: venda.receivables.some((r) => r.settledAt === undefined) ? 'open' : 'settled',
      gross_amount_cents: venda.grossAmountCents,
      discount_cents: venda.discountCents,
      tax_amount_cents: venda.taxAmountCents,
      card_fee_amount_cents: venda.cardFeeAmountCents,
      cost_amount_cents: venda.costAmountCents,
      net_amount_cents: venda.netAmountCents,
      change_cents: venda.changeCents,
      notes: venda.notes ?? null,
      idempotency_key: venda.idempotencyKey ?? null,
      created_by: venda.createdBy,
      created_at: venda.createdAt,
      updated_at: venda.createdAt,
    })}
    RETURNING id,
              number,
              gross_amount_cents   AS "grossAmountCents",
              discount_cents       AS "discountCents",
              cost_amount_cents    AS "costAmountCents",
              tax_amount_cents     AS "taxAmountCents",
              card_fee_amount_cents AS "cardFeeAmountCents",
              net_amount_cents     AS "netAmountCents",
              change_cents       AS "changeCents",
              created_at         AS "createdAt"
  `

  const venda_gravada = vendaGravada(gravada!)
  const saleId = venda_gravada.id

  if (venda.items.length > 0) {
    await tx`
      INSERT INTO sale_items ${tx(
        venda.items.map((item) => ({
          company_id: companyId,
          sale_id: saleId,
          product_id: item.productId,
          description: item.description,
          unit_of_measure: item.unitOfMeasure,
          quantity: item.quantity,
          unit_price_cents: item.unitPriceCents,
          cost_price_cents: item.costPriceCents,
          discount_cents: item.discountCents,
          total_cents: item.totalCents,
          created_at: venda.createdAt,
        })),
      )}
    `
  }

  if (venda.payments.length > 0) {
    await tx`
      INSERT INTO payments ${tx(
        venda.payments.map((pagamento) => ({
          company_id: companyId,
          sale_id: saleId,
          method: pagamento.method,
          amount_cents: pagamento.amountCents,
          installments: pagamento.installments ?? null,
          brand: pagamento.brand ?? null,
          card_fee_cents: pagamento.cardFeeCents,
          created_at: venda.createdAt,
        })),
      )}
    `
  }

  if (venda.receivables.length > 0) {
    await tx`
      INSERT INTO receivables ${tx(
        venda.receivables.map((recebivel) => ({
          company_id: companyId,
          sale_id: saleId,
          customer_id: recebivel.customerId ?? null,
          origin: 'sale',
          description: recebivel.description,
          amount_cents: recebivel.amountCents,
          net_amount_cents: recebivel.netAmountCents,
          settled_amount_cents: recebivel.settledAt === undefined ? 0 : recebivel.amountCents,
          due_date: recebivel.dueDate,
          installment_number: recebivel.installmentNumber,
          installment_count: recebivel.installmentCount,
          is_customer_debt: recebivel.isCustomerDebt,
          /* `settled_at` e `status` andam juntos — o CHECK
             `receivables_liquidado_completo` recusa um sem o outro. */
          status: recebivel.settledAt === undefined ? 'open' : 'settled',
          settled_at: recebivel.settledAt ?? null,
          created_by: venda.createdBy,
          created_at: venda.createdAt,
          updated_at: venda.createdAt,
        })),
      )}
    `
  }

  return venda_gravada
}

/** O que foi informado numa venda ja gravada, para comparar com o reenvio — TRI-017. */
async function lerConteudo(
  tx: TransactionSql,
  companyId: string,
  saleId: string,
): Promise<RegisteredSaleContent> {
  const [venda] = await tx<Omit<RegisteredSaleContent, 'items' | 'payments'>[]>`
    SELECT s.customer_id AS "customerId",
           s.notes,
           (SELECT q.id FROM quotes q
             WHERE q.company_id = s.company_id AND q.sale_id = s.id
             LIMIT 1) AS "quoteId"
      FROM sales s
     WHERE s.company_id = ${companyId} AND s.id = ${saleId}
  `
  const itens = await tx<RegisteredSaleContent['items'][number][]>`
    SELECT product_id AS "productId", description, quantity,
           unit_price_cents AS "unitPriceCents", discount_cents AS "discountCents"
      FROM sale_items
     WHERE company_id = ${companyId} AND sale_id = ${saleId}
     ORDER BY description, id
  `
  const pagamentos = await tx<RegisteredSaleContent['payments'][number][]>`
    SELECT method, amount_cents AS "amountCents", installments, brand
      FROM payments
     WHERE company_id = ${companyId} AND sale_id = ${saleId}
  `

  return {
    ...venda!,
    items: itens.map((i) => ({
      ...i,
      unitPriceCents: numero(i.unitPriceCents),
      discountCents: numero(i.discountCents),
    })),
    payments: pagamentos.map((p) => ({ ...p, amountCents: numero(p.amountCents) })),
  }
}

/**
 * Uma linha de `sales` no tipo que a porta declara.
 *
 * `number` tambem e `bigint` na tabela, entao tambem volta string. O numero da
 * venda passa por tela e por conversa ao telefone; string aqui vazaria para o
 * JSON da API como `"1"` em vez de `1`.
 */
function vendaGravada(linha: Record<string, unknown>): RegisteredSale {
  return {
    id: linha.id as string,
    number: numero(linha.number),
    grossAmountCents: numero(linha.grossAmountCents),
    discountCents: numero(linha.discountCents),
    costAmountCents: numero(linha.costAmountCents),
    taxAmountCents: numero(linha.taxAmountCents),
    cardFeeAmountCents: numero(linha.cardFeeAmountCents),
    netAmountCents: numero(linha.netAmountCents),
    changeCents: numero(linha.changeCents),
    createdAt:
      linha.createdAt instanceof Date ? linha.createdAt.toISOString() : String(linha.createdAt),
  }
}

/**
 * Baixa o estoque e deixa rastro na trilha — RF-024.
 *
 * O `UPDATE ... RETURNING` devolve o saldo que passou a valer, e e ele que vai
 * para `balance_after`. Ler o saldo antes e subtrair na aplicacao daria o valor
 * errado sob concorrencia: duas vendas do mesmo produto no mesmo instante
 * leriam o mesmo saldo inicial e gravariam a mesma "sobra".
 *
 * Permite negativo de proposito: RF-028 deixa o operador prosseguir sem saldo,
 * porque o produto esta na mao do cliente e a contagem do sistema atrasa.
 */
async function baixarEstoque(
  tx: TransactionSql,
  companyId: string,
  itens: readonly { productId: string; quantity: number }[],
  origem: StockMovementOrigin,
): Promise<void> {
  for (const item of inLockOrder(itens)) {
    const [produto] = await tx<{ stock: number }[]>`
      UPDATE products
         SET stock = stock - ${item.quantity},
             updated_at = ${origem.createdAt}
       WHERE id = ${item.productId}
      RETURNING stock
    `

    if (!produto) {
      /* A politica de RLS esconde produto de outra empresa, e o caso de uso ja
         conferiu que todos existem. Chegar aqui significa que algo mudou entre
         a leitura e a escrita — dentro da mesma transacao, o que nao deveria
         acontecer. Falhar alto e melhor que gravar movimento sem saldo. */
      throw new Error(
        `Produto ${item.productId} desapareceu no meio da transacao da venda ${origem.saleId}.`,
      )
    }

    await tx`
      INSERT INTO inventory_movements ${tx({
        company_id: companyId,
        product_id: item.productId,
        kind: 'sale',
        quantity_delta: -item.quantity,
        balance_after: produto.stock,
        reason: null,
        sale_id: origem.saleId,
        created_by: origem.createdBy,
        created_at: origem.createdAt,
      })}
    `
  }
}
