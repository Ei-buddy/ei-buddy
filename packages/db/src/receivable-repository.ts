import { gravarTrilha } from './audit-repository.js'
import type { ReceivableOutput } from '@na-regua/contracts'
import type {
  ChargeLog,
  ManualReceivableTransaction,
  ManualReceivableUnitOfWork,
  NewManualReceivable,
  ReceivableQueries,
} from '@na-regua/core'
import type { Sql, TransactionSql } from 'postgres'
import { withTenant } from './tenant.js'

/**
 * Recebiveis — NR-074, RF-064 a RF-066.
 *
 * `createReceivableRepository` e so leitura. Quem cria recebivel de VENDA e o
 * `sale-unit-of-work`, e quem o baixa e o `settlement-repository` — os dois
 * escrevem em mais de uma tabela na mesma transacao, e essa responsabilidade
 * ja tem dono.
 *
 * `createManualReceivableUnitOfWork` e o recebivel AVULSO (RF-065) — uma linha
 * so, sem venda por tras, gravada com `origin = 'manual'`.
 */

type Linha = {
  id: string
  sale_id: string | null
  customer_id: string | null
  customer_name: string | null
  description: string
  /* `bigint` volta como STRING no postgres.js, para nao perder precisao acima
     de 2^53. As portas declaram `number`, e a conversao acontece na BORDA — um
     valor em string entrando num calculo estoura com "Cannot mix BigInt". */
  amount_cents: string | number
  net_amount_cents: string | number
  settled_amount_cents: string | number
  due_date: string
  installment_number: number
  installment_count: number
  status: string
  created_at: Date
  last_charged_at: Date | null
  last_charge_channel: string | null
}

const numero = (valor: unknown): number => Number(valor)

const paraSaida = (l: Linha): ReceivableOutput => ({
  id: l.id,
  saleId: l.sale_id,
  customerId: l.customer_id,
  customerName: l.customer_name,
  description: l.description,
  amountCents: numero(l.amount_cents),
  netAmountCents: numero(l.net_amount_cents),
  settledAmountCents: numero(l.settled_amount_cents),
  dueDate: l.due_date,
  installmentNumber: l.installment_number,
  installmentCount: l.installment_count,
  status: l.status as ReceivableOutput['status'],
  createdAt: l.created_at.toISOString(),
  lastChargedAt: l.last_charged_at?.toISOString() ?? null,
  lastChargeChannel: l.last_charge_channel as ReceivableOutput['lastChargeChannel'],
})

/**
 * Duas coisas que o SQL abaixo faz de propósito, ditas aqui fora.
 *
 * **`to_char` no vencimento.** O postgres.js converte `date` para meia-noite
 * UTC, e em America/Sao_Paulo isso vira o dia ANTERIOR na formatacao — uma
 * conta que vence dia 10 apareceria vencendo dia 9. Devolver texto corta o
 * problema na origem.
 *
 * **`LEFT JOIN customers`, e nao INNER.** Venda sem identificar o cliente e
 * caminho normal no balcao (RF-009), e um INNER faria esses recebiveis sumirem
 * da lista — dinheiro a receber que a tela nao mostra.
 *
 * (Os comentarios ficam aqui e nao dentro do template: crase dentro de template
 * literal fecha a string, e o esbuild reclama de um erro que nao esta onde
 * parece.)
 */
export function createReceivableRepository(sql: Sql): ReceivableQueries {
  return {
    list: async (companyId, criterio) => {
      const linhas = await withTenant(
        sql,
        companyId,
        (tx) => tx<Linha[]>`
          SELECT r.id,
                 r.sale_id,
                 r.customer_id,
                 c.name AS customer_name,
                 r.description,
                 r.amount_cents,
                 r.net_amount_cents,
                 r.settled_amount_cents,
                 to_char(r.due_date, 'YYYY-MM-DD') AS due_date,
                 r.installment_number,
                 r.installment_count,
                 r.status,
                 r.created_at,
                 r.last_charged_at,
                 r.last_charge_channel
          FROM receivables r
          LEFT JOIN customers c ON c.id = r.customer_id
          WHERE TRUE
          ${
            criterio.status.length === 0
              ? tx``
              : tx`AND r.status = ANY(${criterio.status as string[]})`
          }
          ${criterio.customerId === undefined ? tx`` : tx`AND r.customer_id = ${criterio.customerId}`}
          ${
            criterio.maisRecentes === undefined
              ? tx`ORDER BY r.due_date`
              : tx`ORDER BY r.due_date DESC, r.created_at DESC LIMIT ${criterio.maisRecentes}`
          }
        `,
      )

      return linhas.map(paraSaida)
    },
  }
}

/**
 * A ultima cobranca do titulo — RF-069.
 *
 * Um UPDATE so para todos os titulos da mensagem: carimbar metade deles faria a
 * lista dizer que parte da mesma conversa nao aconteceu. O filtro por empresa e
 * da RLS, e id de outra loja simplesmente nao casa.
 */
export function createChargeLog(sql: Sql): ChargeLog {
  return {
    recordCharge: async ({ companyId, receivableIds, channel, at }) => {
      if (receivableIds.length === 0) return { previousAt: null }
      return withTenant(sql, companyId, async (tx) => {
        /* A trava faz o segundo clique esperar e ler o que o primeiro gravou. */
        const before = await tx<{ charged_at: Date | null }[]>`
          SELECT CASE WHEN last_charge_channel = ${channel} THEN last_charged_at END AS charged_at
            FROM receivables
           WHERE id = ANY(${receivableIds as string[]}::uuid[])
           ORDER BY id
             FOR UPDATE
        `
        await tx`
          UPDATE receivables
             SET last_charged_at = ${at},
                 last_charge_channel = ${channel},
                 updated_at = ${at}
           WHERE id = ANY(${receivableIds as string[]}::uuid[])
        `
        const charged = before.flatMap((r) => (r.charged_at === null ? [] : [r.charged_at]))
        const wereAllCharged = charged.length > 0 && charged.length === before.length
        return {
          previousAt: wereAllCharged ? new Date(Math.min(...charged.map(Number))) : null,
        }
      })
    },
  }
}

const colunas = (tx: TransactionSql) => tx`
  r.id, r.sale_id, r.customer_id, c.name AS customer_name, r.description,
  r.amount_cents, r.net_amount_cents, r.settled_amount_cents,
  to_char(r.due_date, 'YYYY-MM-DD') AS due_date,
  r.installment_number, r.installment_count, r.status, r.created_at,
  r.last_charged_at, r.last_charge_channel
`

async function relido(tx: TransactionSql, id: string): Promise<ReceivableOutput> {
  const [linha] = await tx<Linha[]>`
    SELECT ${colunas(tx)}
    FROM receivables r
    LEFT JOIN customers c ON c.id = r.customer_id
    WHERE r.id = ${id}
  `
  return paraSaida(linha!)
}

function escopo(tx: TransactionSql): ManualReceivableTransaction {
  return {
    /* A trilha entra NA transacao — NR-087. Ver `TransactionalAuditTrail`. */
    record: (entrada) => gravarTrilha(tx, entrada),

    insert: async (novo: NewManualReceivable) => {
      const [criado] = await tx<{ id: string }[]>`
        INSERT INTO receivables
          (company_id, customer_id, origin, description, amount_cents, net_amount_cents,
           due_date, account_id, is_customer_debt, created_by, created_at, updated_at)
        VALUES (${novo.companyId}, ${novo.customerId}, 'manual', ${novo.description},
                ${novo.amountCents}, ${novo.amountCents}, ${novo.dueDate}, ${novo.accountId},
                ${novo.isCustomerDebt},
                ${novo.createdBy}, ${novo.createdAt}, ${novo.createdAt})
        RETURNING id
      `

      /* Recebivel avulso nao tem tarifa de adquirente (ver a porta): liquido e
         bruto saem iguais no INSERT, sem precisar de um segundo calculo aqui. */
      const [linha] = await tx<Linha[]>`
        SELECT ${colunas(tx)}
        FROM receivables r
        LEFT JOIN customers c ON c.id = r.customer_id
        WHERE r.id = ${criado!.id}
      `
      return paraSaida(linha!)
    },

    /* `FOR UPDATE OF r`: trava o recebivel (e nao o cliente do JOIN) entre ler
       "sem baixa" e gravar a correcao — NR-150. */
    findForChange: async (_empresa, id) => {
      const [linha] = await tx<(Linha & { is_customer_debt: boolean })[]>`
        SELECT ${colunas(tx)}, r.is_customer_debt
        FROM receivables r
        LEFT JOIN customers c ON c.id = r.customer_id
        WHERE r.id = ${id}
        FOR UPDATE OF r
      `
      return linha === undefined
        ? null
        : { receivable: paraSaida(linha), isCustomerDebt: linha.is_customer_debt }
    },

    /* Avulso nao tem tarifa: o liquido acompanha o bruto. */
    update: async (_empresa, id, mudancas) => {
      const valor = mudancas.amountCents ?? null
      await tx`
        UPDATE receivables
        SET description = COALESCE(${mudancas.description ?? null}, description),
            amount_cents = COALESCE(${valor}::bigint, amount_cents),
            net_amount_cents = COALESCE(${valor}::bigint, net_amount_cents),
            due_date = COALESCE(${mudancas.dueDate ?? null}::date, due_date),
            updated_at = now()
        WHERE id = ${id}
      `
      return relido(tx, id)
    },

    cancel: async (_empresa, id) => {
      await tx`
        UPDATE receivables SET status = 'cancelled', updated_at = now() WHERE id = ${id}
      `
      return relido(tx, id)
    },

    /**
     * Soma no que o cliente deve — RF-013.
     *
     * Incremento no proprio UPDATE, e nao ler-somar-gravar: dois lancamentos
     * ao mesmo tempo para o mesmo cliente gravariam o saldo de um so.
     */
    adjustCustomerBalance: async (customerId, deltaCents) => {
      await tx`
        UPDATE customers
           SET wallet_balance_cents = wallet_balance_cents + ${deltaCents},
               updated_at = now()
         WHERE id = ${customerId}
      `
    },
  }
}

export function createManualReceivableUnitOfWork(sql: Sql): ManualReceivableUnitOfWork {
  return {
    transaction: (companyId, fn) => withTenant(sql, companyId, (tx) => fn(escopo(tx))),
  }
}
